# dsh-pollinations-image

给 DeepSeek Harness (DSH) 用的 Cordis 插件：把 Hermes 的 `pollinations-image` 技能与 `scripts/dewatermark.py` 移植成 Node 版。

- 工具名：`pollinations_draw_image`
- 上游：`GET https://image.pollinations.ai/prompt/<encoded>?width=&height=&model=&seed=`（Classic 免费端，免 key、免登录、不拦提示词；当前模型列表只有 `sana`）
- 去水印：右下角 `⬢ pollinations.ai` 是固定像素贴图，先做多尺度模板 NCC（0.70–1.50，阈值 0.75）精确定位，置信度不足时按几何带裁掉底部 `max(34px, 3% 高度)`；单次裁剪超过 15% 高度会拒绝。
- 落盘：`~/.dsh/pollinations-images/pollinations_<ts>_<hash>.jpg`（原图）与 `..._clean.jpg`（无水印），返回 `path` + `url` + 裁剪测量值。
- 依赖：`sharp`（DSH desktop profile 自带，零新增包依赖）。

## 安装到 desktop profile

```sh
dsh plugin --profile desktop add file:C:/Users/20603/.dsh/dsh-pollinations-image
```

在 `C:\Users\20603\.dsh\profiles\desktop\cordis.patch.yml` 末尾追加：

```yaml
- insert:
    - id: dsh-pollinations-image
      name: dsh-pollinations-image
```

重启 DSH 进程后生效。

## 参数

| 参数 | 说明 |
|---|---|
| `prompt` | 必填，画面描述（英文更稳） |
| `width` / `height` | 256–1536，默认 768；上游可能按自身档位缩放 |
| `model` | 默认 `sana` |
| `seed` | 可选，固定后可复现 |
| `count` | 1–3，默认 1，串行请求 |
| `strip_watermark` | 默认 `true` |
| `crop_pixels` | 手动保留顶部 N 像素，覆盖自动检测 |
| `pad` | 模板匹配时水印上方多留像素，默认 4 |
| `keep_size` | 裁剪后缩放回原宽高，默认 `false` |
| `out_dir` | 输出目录，默认 `~/.dsh/pollinations-images` |

## 已知限制

- 免费接口按 IP 限流（HTTP 402），402 响应体可能是 JPEG 而非 JSON；插件会明确报「限流，等 45–60 秒」，不要立刻连发。
- `nologo=true` 之类参数上游静默忽略，水印靠本地裁剪去掉。
- 风格词里光线/配色类有效，要求换渲染管线的词（anime、watercolor、pixel art）会被忽略。
