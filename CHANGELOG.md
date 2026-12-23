# Changelog

## 0.1.1

- 注册 `pollinations_draw_image`：免 key 调用 Pollinations Classic（模型 `sana`），支持 `width`/`height`/`seed`/`count`/`strip_watermark`/`crop_pixels`/`pad`/`keep_size`/`out_dir`。
- 去水印从 Hermes `pollinations-image` 技能的 `dewatermark.py` 移植到 Node + `sharp`：多尺度 NCC 模板匹配（0.70–1.50，阈值 0.75）+ 底部 `max(34px, 3%)` 几何兜底，超过 15% 高度拒绝裁剪。
- 完善错误提示：402 按 IP 限流、429 上游限流、5xx 上游暂时不可用，以及非图片响应体校验。
- 从 `~/.dsh/profiles/*` 自动解析 `sharp`，`file:` 本地安装无需额外依赖。
