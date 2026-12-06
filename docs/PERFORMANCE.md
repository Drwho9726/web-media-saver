# 性能与 Rust/WASM 评估

## 当前流水线

```text
检测（webRequest 元数据）
  -> 解析 playurl / MPD / m3u8（纯 JS，毫秒级）
  -> 下载媒体轨道（网络，绝对瓶颈）
  -> AES-128 解密（WebCrypto，硬件加速）
  -> Mediabunny 强制复制混流（CPU/内存）
  -> chrome.downloads 写盘
```

### 实测参考

Bilibili BV1bBse6rE5u（16 分 16 秒）无登录测试：

- 输出：55 MB MP4，H.264 852×480 + AAC 48 kHz
- 解析/WBI 签名：毫秒级
- 下载：约 55 MB 网络传输，主要耗时
- 混流：Mediabunny 只复制编码帧，不做转码
- 结果：ffmpeg 解码无错误

YouTube 标准 HLS master（同一 54:23 视频，未登录，`hls_variant` 实测）：

- 选择：真实 640×360 变体 + 原始英语音轨（master 中所有语言都标 `AUTOSELECT=YES`，按名称 `original` 选择）
- 输出：约 99 MB，视频 + AAC 音轨（实测为 VP9/AAC；默认现在选真实最高码率变体，面板也可手动切到 H.264）
- 下载：1252 个分片（视频 + 音频），网络耗时约 1.5 分钟（实测网络波动较大）
- 结果：ffprobe 识别到 54:23 的视频 + 音频双轨；没有再出现无声的纯视频文件

本地 HLS 端到端测试：

- H.264/AAC + `EXT-X-MEDIA` 独立音轨 → 带音轨的 MP4
- VP9/Opus + 独立音轨 → WebM，ffmpeg 可解码
- 慢速 HLS 下载中取消：后台立即标记 canceled、停止分片请求、offscreen 关闭、无残留文件

网络带宽和 CDN 距离决定大部分耗时，解析和签名的 CPU 成本可以忽略。

## 已经做的优化

- HLS/DASH 分片按顺序下载；Bilibili 的视频轨和音频轨**并行**下载；YouTube/Bilibili 的独立音轨与视频最终本地混流。
- 混流使用 `copy: { mode: 'forced' }`：只重封装，不转码；不支持复制的编码会明确失败，而不是偷偷转码。
- HLS/DASH 分片只保留在内存；下载完成/取消后释放 Blob URL。
- 进度消息节流，避免每读一个块就跨进程发消息。
- 取消采用“先置标记、再中止 AbortController、最后取消 downloadId”的顺序，并堵住保存阶段的竞态；取消后不会留下文件。
- 对 CDN 的瞬态 403 也做有限重试（YouTube CDN 在持续请求下可能短时限流）；真正过期的 URL 仍会明确失败。
- Bilibili 质量列表只来自实际返回的轨道，避免请求不存在的清晰度；YouTube media playlist 自动重定向到 master，避免无声视频。
- YouTube 多语言音轨按 `original` 优先，避免把第一个 `AUTOSELECT` 音轨（可能是配音）当成原声。

## 为什么暂时不引入 Rust/WASM

1. **瓶颈不在 CPU**：Bilibili 测试中 55 MB 网络传输占主导，WBI/JSON 解析是毫秒级；Rust 不能加速 CDN。
2. **混流是复制而非转码**：Mediabunny 的复制路径已经很快；Rust 重封装器需要重新实现 MP4 track/sample 处理，风险高。
3. **扩展约束**：Rust→WASM 需要工具链、`wasm-unsafe-eval` CSP、额外包体和加载时间；Chrome Web Store 审核也更复杂。
4. **当前 `cargo` 未安装**：引入 Rust 会显著增加本地/CI 构建复杂度。

## 什么情况下值得上 Rust/WASM

- 需要**转码**（分辨率/码率/编码转换）而不是复制；
- 需要处理超大文件、流式写到磁盘而不是内存 Blob；
- profiling 显示混流/解析确实成为主要耗时（例如数小时 4K 视频）；
- 需要更复杂的容器/字幕/章节处理。

届时可以把“MP4 重封装/转码”做成独立的 Rust→WASM 模块，保留现有 JS 适配器接口；而不是现在为了“看起来更快”而重写。

## 后续可选优化

- HLS/DASH 分片有界并发下载（注意 CDN 限速/顺序/内存）。
- 用流式文件写入（File System Access API 或 OPFS）降低大文件内存占用。
- 为任务增加分阶段计时（网络/解析/混流/写盘），用数据决定下一步优化。
- DASH/Bilibili 镜像/备份 URL 自动重试已有，可继续完善 CDN 选择。
