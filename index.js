/**
 * dsh-pollinations-image — keyless Pollinations Classic text-to-image + watermark
 * removal as a DeepSeek Harness (Cordis) plugin.
 *
 * Mirrors the Hermes `pollinations-image` skill:
 *   - GET https://image.pollinations.ai/prompt/<encoded>?width=&height=&model=&seed=
 *   - no API key, no login, no prompt censorship
 *   - burned-in `⬢ pollinations.ai` wordmark is cropped off before delivery
 *   - raw JSON Schema ToolDefinition (zero peer deps, same convention as
 *     dsh-connect-workbuddy/src/image-tool.ts); `sharp` comes from the profile.
 */
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strip } from './lib/dewatermark.js'
import { loadSharp } from './lib/sharp-loader.js'

export const name = 'dsh-pollinations-image'
export const inject = ['tools']

const ENDPOINT = 'https://image.pollinations.ai/prompt/'
const DEFAULT_MODEL = 'sana'
const MIN_BYTES = 2000
const REQUEST_TIMEOUT_MS = 120_000
const TOOL_TIMEOUT_MS = 180_000

function text(value) {
  return [{ type: 'text', text: value }]
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function intIn(value, name, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} 必须是 ${min}–${max} 之间的整数，收到 ${JSON.stringify(value)}`)
  }
  return n
}

function boolOf(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function responseFailure(status, body) {
  let detail = ''
  try {
    const parsed = JSON.parse(body)
    const raw = parsed.error || parsed.message || parsed.detail || ''
    detail = typeof raw === 'string' ? raw : (raw ? JSON.stringify(raw) : '')
  } catch {
    // The 402 body is often a JPEG, not JSON.
    if (/^\s*</.test(body)) detail = ''
  }
  if (status === 402) {
    return new Error('Pollinations 免费接口按 IP 限流（HTTP 402）：请串行调用，等约 45–60 秒后重试。'
      + (detail ? ` 上游信息：${detail}` : ''))
  }
  if (status === 429) {
    return new Error('Pollinations 上游限流（HTTP 429），稍后重试。' + (detail ? ` 上游信息：${detail}` : ''))
  }
  if (status >= 500) {
    return new Error(`Pollinations 上游暂时不可用（HTTP ${status}），稍后重试。${detail ? ' 上游信息：' + detail : ''}`)
  }
  return new Error(`Pollinations 请求失败（HTTP ${status}）${detail ? '：' + detail : ''}`)
}

async function fetchOne(prompt, { width, height, model, seed }, signal) {
  const params = new URLSearchParams({
    width: String(width),
    height: String(height),
    model,
    seed: String(seed),
  })
  const url = ENDPOINT + encodeURIComponent(prompt) + '?' + params.toString()
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const res = await fetch(url, { signal: combined, redirect: 'follow' })
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 4096)
    throw responseFailure(res.status, body)
  }
  const contentType = res.headers.get('content-type') || ''
  const buf = Buffer.from(await res.arrayBuffer())
  if (!contentType.startsWith('image/') || buf.length < MIN_BYTES) {
    throw new Error(`Pollinations 返回的不是有效图片（content-type=${contentType}, ${buf.length} 字节）；`
      + '可能是错误响应被当图片保存。')
  }
  return { buf, url }
}

export function createTool(options = {}) {
  const outDir = options.outDir || join(homedir(), '.dsh', 'pollinations-images')
  const defaultStrip = options.stripWatermark !== false
  const defaultPad = options.pad ?? 4
  const defaultKeepSize = options.keepSize === true
  const defaultModel = options.model || DEFAULT_MODEL

  return {
    name: 'pollinations_draw_image',
    description: [
      '用 Pollinations Classic 免费接口文生图，免 key、免登录、不拦提示词；出图后自动裁掉右下角 pollinations.ai 水印。',
      '每次调用默认出 1 张（count 最多 3 张，串行请求以免触发按 IP 限流）。',
      '参数：prompt 写主体、材质、光线、风格；width/height 给像素（免费端不一定严格遵守，以返回的 size 为准）；',
      'model 当前免费端只有 sana；seed 固定后可复现；strip_watermark 默认 true，裁掉底部约 34px 水印带，',
      'crop_pixels 可手动指定保留顶部像素数，keep_size 可在裁剪后拉回原尺寸。',
      '返回的 path 是落盘的无水印文件绝对路径，url 是它的 file:// 地址；把图片展示给用户时用 markdown 图片语法引用 path/url，',
      '并在回复里如实说明做过水印裁剪。若遇 HTTP 402 是按 IP 限流，等约 45–60 秒再试，不要立刻连发。',
      '风格可控性：光线/配色类词（如 cyberpunk、油画打光）会被执行；要求换渲染管线的词（anime、watercolor、pop art、pixel art）大多被忽略，只变色温。',
    ].join(''),
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', minLength: 1, description: '画面描述（英文效果最好）：主体、材质、光线、构图、风格。' },
        width: { type: 'integer', description: '请求宽度，256–1536，默认 768。上游可能按自身档位缩放。' },
        height: { type: 'integer', description: '请求高度，256–1536，默认 768。上游可能按自身档位缩放。' },
        model: { type: 'string', description: '模型 id，免费端当前只有 sana，一般留空。' },
        seed: { type: 'integer', description: '可选随机种子，同 prompt + seed 可复现。' },
        count: { type: 'integer', description: '生成张数 1–3，默认 1；多张串行请求。' },
        strip_watermark: { type: 'boolean', description: '是否裁掉右下角 pollinations.ai 水印，默认 true。' },
        crop_pixels: { type: 'integer', description: '手动指定保留顶部多少像素（覆盖自动检测）。' },
        pad: { type: 'integer', description: '模板匹配时在水印上方多留的像素，默认 4。' },
        keep_size: { type: 'boolean', description: '裁剪后是否缩放回原宽高，默认 false。' },
        out_dir: { type: 'string', description: '输出目录，默认 ~/.dsh/pollinations-images。' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          images: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: '落盘图片绝对路径（已裁水印时是 _clean 文件）。' },
                url: { type: 'string', description: 'path 对应的 file:// URL。' },
                width: { type: 'integer', description: '最终图片宽度。' },
                height: { type: 'integer', description: '最终图片高度。' },
                originalWidth: { type: 'integer', description: '裁剪前宽度。' },
                originalHeight: { type: 'integer', description: '裁剪前高度。' },
                crop: { type: 'integer', description: '从底部裁掉的像素数，0 表示未裁。' },
                method: { type: 'string', description: '去水印方式：template / band / manual / none。' },
                how: { type: 'string', description: '裁剪判据详情。' },
                bytes: { type: 'integer', description: '最终文件字节数。' },
                seed: { type: 'integer', description: '本次使用的 seed。' },
              },
              required: ['path', 'url', 'width', 'height', 'crop', 'method', 'bytes'],
              additionalProperties: false,
            },
          },
          prompt: { type: 'string' },
          model: { type: 'string' },
          requestedSize: { type: 'string', description: '请求的宽x高，未必等于实际尺寸。' },
          hint: { type: 'string', description: '给模型的后续提示（如何展示、水印裁剪说明、失败原因）。' },
        },
        required: ['images', 'prompt', 'model', 'hint'],
        additionalProperties: false,
      },
      render(_args, value) {
        const record = asRecord(value)
        const images = Array.isArray(record.images) ? record.images : []
        const hint = typeof record.hint === 'string' ? record.hint : ''
        const lines = []
        for (const image of images) {
          const r = asRecord(image)
          const path = typeof r.path === 'string' ? r.path : ''
          const url = typeof r.url === 'string' ? r.url : path
          if (!url) continue
          lines.push(`![Pollinations](${url})`, '')
          lines.push(`尺寸 ${r.width}x${r.height} · 本地文件：${path}`)
          if (typeof r.crop === 'number' && r.crop > 0) lines.push(`已裁掉底部 ${r.crop}px 水印带（${r.method}）`)
          lines.push('')
        }
        if (hint) lines.push(hint)
        return text(lines.join('\n').trim())
      },
    },
    timeoutMs: TOOL_TIMEOUT_MS,
    async execute(args, exec) {
      const a = asRecord(args)
      for (const key of Object.keys(a)) {
        if (!['prompt', 'width', 'height', 'model', 'seed', 'count', 'strip_watermark', 'crop_pixels', 'pad', 'keep_size', 'out_dir'].includes(key)) {
          throw new Error(`pollinations_draw_image: 未知参数 ${key}`)
        }
      }
      const prompt = typeof a.prompt === 'string' ? a.prompt.trim() : ''
      if (!prompt || prompt.length > 2000) {
        throw new Error('pollinations_draw_image: prompt 必填，长度 1–2000 字符。')
      }
      const width = intIn(a.width, 'width', 256, 1536, 768)
      const height = intIn(a.height, 'height', 256, 1536, 768)
      const model = typeof a.model === 'string' && a.model.trim() ? a.model.trim() : defaultModel
      const count = intIn(a.count, 'count', 1, 3, 1)
      const stripWatermark = boolOf(a.strip_watermark, defaultStrip)
      const pad = intIn(a.pad, 'pad', 0, 40, defaultPad)
      const cropPixels = a.crop_pixels === undefined ? undefined : intIn(a.crop_pixels, 'crop_pixels', 64, 4096, undefined)
      const keepSize = boolOf(a.keep_size, defaultKeepSize)
      const dir = typeof a.out_dir === 'string' && a.out_dir.trim()
        ? (isAbsolute(a.out_dir) ? resolve(a.out_dir) : resolve(homedir(), a.out_dir))
        : outDir
      await mkdir(dir, { recursive: true })

      const images = []
      const notes = []
      for (let i = 0; i < count; i++) {
        if (i > 0) {
          await new Promise((r) => setTimeout(r, 1500))
          if (exec?.signal?.aborted) throw new Error('pollinations_draw_image: 已取消')
        }
        const seed = a.seed === undefined || a.seed === null
          ? Math.floor(Math.random() * 2 ** 31)
          : intIn(a.seed, 'seed', 0, 2 ** 31 - 1, 0)
        const { buf } = await fetchOne(prompt, { width, height, model, seed }, exec?.signal)
        const hash = createHash('sha256').update(`${prompt}|${seed}|${width}x${height}|${i}`).digest('hex').slice(0, 8)
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '')
        const base = `pollinations_${stamp}_${hash}`
        const rawExt = (buf.subarray(0, 3).toString('hex') === 'ffd8ff') ? 'jpg' : 'png'
        const rawPath = join(dir, `${base}.${rawExt}`)
        await writeFile(rawPath, buf)

        // Read true dimensions without assuming what the upstream served.
        const S = await loadSharp()
        const meta = await S(buf).metadata()
        const originalWidth = meta.width
        const originalHeight = meta.height

        let finalPath = rawPath
        let finalBuf = buf
        let widthOut = originalWidth
        let heightOut = originalHeight
        let crop = 0
        let method = 'none'
        let how = 'watermark not stripped'

        if (stripWatermark) {
          const result = await strip(buf, { pad, pixels: cropPixels, keepSize })
          finalBuf = result.buffer
          finalPath = join(dir, `${base}_clean.${result.ext}`)
          await writeFile(finalPath, finalBuf)
          widthOut = result.outWidth
          heightOut = result.outHeight
          crop = result.cut
          method = result.method
          how = result.how
          notes.push(`已裁掉底部 ${crop}px 水印带（${method}）`)
        } else {
          notes.push('未裁水印（strip_watermark=false），图片右下角带 pollinations.ai 标记')
        }

        images.push({
          path: finalPath,
          url: pathToFileURL(finalPath).href,
          width: widthOut,
          height: heightOut,
          originalWidth,
          originalHeight,
          crop,
          method,
          how,
          bytes: finalBuf.length,
          seed,
        })
      }

      const hint = [
        notes.join('；'),
        '展示时用 markdown 图片语法引用 path/url 并说明做过水印裁剪；上游返回的尺寸可能与请求不同。',
        'Pollinations 免费端按 IP 限流，402 时请等约 45–60 秒再试。',
      ].filter(Boolean).join(' ')

      return { images, prompt, model, requestedSize: `${width}x${height}`, hint }
    },
  }
}

export function apply(ctx, config = {}) {
  const tool = createTool(config || {})
  const dispose = ctx.tools.register(tool)
  ctx.on('dispose', dispose)
}
