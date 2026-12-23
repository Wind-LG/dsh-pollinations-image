# dsh-pollinations-image

给 DeepSeek Harness (DSH) 用的 Cordis 插件：把 Hermes 的 `pollinations-image` 技能与 `scripts/dewatermark.py` 移植成 Node 版。

- 工具名：`pollinations_draw_image`
- 上游：`GET https://image.pollinations.ai/prompt/<encoded>?width=&height=&model=&seed=`（Classic 免费端，免 key、免登录、不拦提示词；当前模型列表只有 `sana`）
- 去水印：右下角 `⬢ pollinations.ai` 是固定像素贴图，先做多尺度模板 NCC（0.70–1.50，阈值 0.75）精确定位，置信度不足时按几何带裁掉底部 `max(34px, 3% 高度)`；单次裁剪超过 15% 高度会拒绝。
- 落盘：`~/.dsh/pollinations-images/pollinations_<ts>_<hash>.jpg`（原图）与 `..._clean.jpg`（无水印），返回 `path` + `url` + 裁剪测量值。
- 依赖：`sharp`（DSH desktop profile 自带，零新增包依赖）。

## 安装

**首选：DSH 设置面板 → 插件**，按源码仓库或 npm 包名安装。

**手动安装到本地 profile**（`desktop` profile 由 Electron 独占，`dsh plugin --profile desktop add ...` 会被 CLI 直接拒绝：`profile "desktop" is managed exclusively by the Electron application`）：

用 DSH 自带的 pnpm 11（不要用全局 pnpm 10，store 版本不同会报 `ERR_PNPM_UNEXPECTED_STORE`）：

```sh
cd ~/.dsh/profiles/desktop
node "<DSH 安装目录>/resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.cjs" add file:<插件目录>
```

例如 Windows 上 DSH 装在 `D:\dsh`、插件源码在 `C:\Users\<user>\.dsh\dsh-pollinations-image` 时：

```sh
cd C:\Users\<user>\.dsh\profiles\desktop
node "D:\dsh\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.cjs" add file:C:/Users/<user>/.dsh/dsh-pollinations-image
```

然后在 `C:\Users\<user>\.dsh\profiles\desktop\cordis.patch.yml` 末尾追加：

```yaml
- insert:
    - id: dsh-pollinations-image
      name: dsh-pollinations-image
```

重启 DSH 主进程后生效（HMR 可能自动应用 patch，但对话里出现工具以重启为准）。

> `file:` 依赖是复制式安装：改完插件源码后，`pnpm install` / `pnpm add` / `--force` 都可能仍用旧副本，需要 `pnpm remove dsh-pollinations-image` 再 `pnpm add file:<插件目录>` 才会刷新。

## 参数

| 参数 | 说明 |
|---|---|
| `prompt` | 必填，画面描述（英文更稳） |
| `width` / `height` | 256–1536，默认 768；上游可能按自身档位缩放 |
| `model` | 默认 `sana` |
| `seed` | 可选，固定后可复现 |
| `count` | 1–3，默认 1，串行请求 |
| `strip_watermark` | 默认 `true` |
| `crop_pixels` | 手动保留顶部多少像素，覆盖自动检测 |
| `pad` | 模板匹配时水印上方多留像素，默认 4 |
| `keep_size` | 裁剪后是否缩放回原宽高，默认 `false` |
| `out_dir` | 输出目录，默认 `~/.dsh/pollinations-images` |

## 已知限制

- 免费接口按 IP 限流（HTTP 402），402 响应体可能是 JPEG 而非 JSON；插件会明确报「限流，等 45–60 秒」，不要立刻连发。
- `nologo=true` 之类参数上游静默忽略，水印靠本地裁剪去掉。
- 风格词里光线/配色类有效，要求换渲染管线的词（anime、watercolor、pixel art）会被忽略。
