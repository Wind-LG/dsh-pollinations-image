/**
 * Pollinations watermark removal — Node port of the Hermes `pollinations-image`
 * skill's scripts/dewatermark.py.
 *
 * Facts carried over from the measured Python implementation:
 *   - the `⬢ pollinations.ai` glyphs sit ~3px from the right edge and their top
 *     edge is 26–31px above the bottom edge at every served size; the overlay is
 *     a FIXED pixel size, so cropping ~34px off the bottom removes it.
 *   - artwork is rendered slightly differently per size, so template matching
 *     is only a high-confidence refinement, never the sole decision path.
 *
 * No Python, no Pillow/numpy: uses `sharp`, already present in the DSH profile.
 */
import { readFile } from 'node:fs/promises'
import { loadSharp } from './sharp-loader.js'

const BAND_PX = 34
const BAND_PCT = 0.03
const ROI_H = 46
const ROI_W = 380
const CONFIDENT = 0.75
const SCALES = Array.from({ length: 17 }, (_, i) => Math.round((0.7 + 0.05 * i) * 100) / 100)

let sharpPromise
function sharp() {
  if (!sharpPromise) sharpPromise = loadSharp()
  return sharpPromise
}

let templatePromise
function templateBuffer() {
  if (!templatePromise) {
    templatePromise = readFile(new URL('../assets/watermark_template.png', import.meta.url))
  }
  return templatePromise
}

async function grayscale(buf) {
  const S = await sharp()
  const { data, info } = await S(buf).greyscale().raw().toBuffer({ resolveWithObject: true })
  return { gray: Float64Array.from(data), width: info.width, height: info.height }
}

/** Best normalized cross-correlation of tpl over roi -> {score, y, x}. */
function ncc(roi, roiW, roiH, tpl, tplW, tplH) {
  if (tplH > roiH || tplW > roiW) return { score: -1, y: 0, x: 0 }
  const n = tplW * tplH
  // Integral images for window sums (variance stays numerically stable).
  const stride = roiW + 1
  const sum = new Float64Array((roiH + 1) * stride)
  const sq = new Float64Array((roiH + 1) * stride)
  for (let y = 0; y < roiH; y++) {
    const row = y * roiW
    const out = (y + 1) * stride
    for (let x = 0; x < roiW; x++) {
      const v = roi[row + x]
      sum[out + x + 1] = v + sum[out + x] + sum[y * stride + x + 1] - sum[y * stride + x]
      sq[out + x + 1] = v * v + sq[out + x] + sq[y * stride + x + 1] - sq[y * stride + x]
    }
  }
  let mean = 0
  for (let i = 0; i < n; i++) mean += tpl[i]
  mean /= n
  const zero = new Float64Array(n)
  let tNorm = 0
  for (let i = 0; i < n; i++) {
    zero[i] = tpl[i] - mean
    tNorm += zero[i] * zero[i]
  }
  tNorm = Math.sqrt(tNorm)
  if (tNorm < 1e-6) return { score: -1, y: 0, x: 0 }

  let best = { score: -2, y: 0, x: 0 }
  for (let y = 0; y <= roiH - tplH; y++) {
    for (let x = 0; x <= roiW - tplW; x++) {
      const s1 = sum[(y + tplH) * stride + x + tplW] - sum[y * stride + x + tplW]
        - sum[(y + tplH) * stride + x] + sum[y * stride + x]
      const s2 = sq[(y + tplH) * stride + x + tplW] - sq[y * stride + x + tplW]
        - sq[(y + tplH) * stride + x] + sq[y * stride + x]
      let dot = 0
      for (let ty = 0; ty < tplH; ty++) {
        const roiRow = (y + ty) * roiW + x
        const tplRow = ty * tplW
        for (let tx = 0; tx < tplW; tx++) dot += roi[roiRow + tx] * zero[tplRow + tx]
      }
      const variance = Math.max(s2 - (s1 * s1) / n, 1e-9)
      const score = dot / (Math.sqrt(variance) * tNorm)
      if (score > best.score) best = { score, y, x }
    }
  }
  return best
}

/** Locate the glyph in the bottom-right band. Mirrors dewatermark.py::locate. */
export async function locate(buf) {
  const { gray, width, height } = await grayscale(buf)
  const y0 = Math.max(0, height - ROI_H)
  const x0 = Math.max(0, width - ROI_W)
  const roiW = width - x0
  const roiH = height - y0
  const roi = new Float64Array(roiW * roiH)
  for (let y = 0; y < roiH; y++) {
    roi.set(gray.subarray((y0 + y) * width + x0, (y0 + y) * width + x0 + roiW), y * roiW)
  }
  const tplRaw = await templateBuffer()
  const S = await sharp()
  const baseInfo = await S(tplRaw).metadata()
  let best = { score: -2, scale: 1, x: 0, y: 0 }
  for (const scale of SCALES) {
    const tw = Math.max(3, Math.round(baseInfo.width * scale))
    const th = Math.max(3, Math.round(baseInfo.height * scale))
    if (th > roiH || tw > roiW) continue
    const resized = await S(tplRaw).resize(tw, th, { kernel: 'lanczos3' }).greyscale().raw().toBuffer()
    const hit = ncc(roi, roiW, roiH, Float64Array.from(resized), tw, th)
    if (hit.score > best.score) best = { score: hit.score, scale, x: x0 + hit.x, y: y0 + hit.y }
  }
  return best
}

/**
 * Crop the burned-in watermark band. Returns the cleaned buffer plus measurements.
 * `pixels`/`percent` force a manual cut, same semantics as the Python CLI.
 */
export async function strip(buf, options = {}) {
  const { pad = 4, pixels, percent, keepSize = false, force = false } = options
  const S = await sharp()
  const meta = await S(buf).metadata()
  const width = meta.width
  const height = meta.height
  if (!width || !height) throw new Error('dsh-pollinations-image: 无法读取图片尺寸')

  let cut
  let how
  let score = -1
  if (Number.isInteger(pixels) && pixels > 0) {
    cut = Math.max(1, height - pixels)
    how = `manual ${pixels}px`
  } else if (typeof percent === 'number' && percent > 0 && percent < 100) {
    cut = Math.max(1, Math.round(height * (1 - percent / 100)))
    how = `manual ${percent}%`
  } else {
    const hit = await locate(buf)
    score = hit.score
    const geometric = height - Math.max(BAND_PX, Math.ceil(height * BAND_PCT))
    if (hit.score >= CONFIDENT && hit.y - pad > height * 0.5) {
      cut = hit.y - pad
      how = `matched (score=${hit.score.toFixed(2)}, scale=${hit.scale})`
    } else {
      cut = geometric
      how = `band (template score ${hit.score.toFixed(2)} < ${CONFIDENT}, geometric ${height - geometric}px)`
    }
  }
  if (cut >= height) throw new Error('dsh-pollinations-image: 没有需要裁剪的水印带')
  if ((height - cut) / height > 0.15 && !force) {
    throw new Error(`dsh-pollinations-image: 拒绝裁掉 ${(((height - cut) / height) * 100).toFixed(0)}% 的画面（超过 15%）`)
  }

  let pipeline = S(buf).extract({ left: 0, top: 0, width, height: cut })
  if (keepSize) pipeline = pipeline.resize(width, height, { kernel: 'lanczos3' })
  const ext = meta.format === 'jpeg' || meta.format === 'jpg' ? 'jpg' : 'png'
  const out = ext === 'jpg'
    ? await pipeline.jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer()
    : await pipeline.png().toBuffer()

  return {
    buffer: out,
    ext,
    width,
    height,
    outWidth: width,
    outHeight: keepSize ? height : cut,
    cut: height - cut,
    how,
    score,
    method: how.startsWith('matched') ? 'template' : how.startsWith('band') ? 'band' : 'manual',
  }
}
