# 开源范围说明

Web Media Saver 是一个**独立的浏览器媒体检测/下载扩展**。它只做“页面已经请求过的媒体 → 保存到本机”这一件事，不是 Video DownloadHelper 的代码副本，也不是任何上层项目、平台或服务的官方客户端。

## 包含

- `manifest.json`：MV3 清单、最小权限、CSP。
- `background.js`：只读 `webRequest` 嗅探、按标签页会话列表、任务调度、`chrome.downloads` 保存。
- `lib/hls.js`：master/media playlist 解析、变体选择、byterange、AES-128 密钥信息。
- `lib/dash.js`：MPD 解析、BaseURL/SegmentTemplate/SegmentList/SegmentBase、Representation 选择、DRM/直播/多 Period 拒绝。
- `vendor/`：打包的 Mediabunny 1.66.5（MPL-2.0），只用于本地 DASH 音视频混流；附许可和 SHA256。
- `offscreen/`：隐藏页面，负责重新请求 HLS/DASH、AES-128-CBC 解密、分片合并、DASH 本地混流、Blob URL。
- `popup/`：检测列表、下载、复制 URL、进度、取消。
- `options/`：检测/画质/保存设置，数据透明、导出、清空、权限说明。
- `ui/`、`icons/`：本地主题与图标。
- 测试、文档、隐私说明与许可。

## 不包含

- 任何真实视频/音频、下载文件、播放列表、观看记录、站点凭据。
- Cookie、token、API key、浏览器配置、代理凭据。
- DRM 解密、密钥提取、EME 抓帧、屏幕录制。
- 页面注入脚本、内容采集器、自动登录、批量爬取。
- 远程配置、遥测 SDK、广告 SDK、第三方统计。
- 本机绝对路径、虚拟环境、缓存、日志。
- Video DownloadHelper 或任何第三方的源代码、图标、品牌素材。
- 除 `vendor/mediabunny.min.mjs`（MPL-2.0）外，没有打包其他第三方 JavaScript 代码；该文件仅用于本地混流，不联网。

## 明确不做

| 类别 | 原因 |
|---|---|
| DRM / SAMPLE-AES / FairPlay / Widevine / `ContentProtection` | 绕过访问控制可能违法，也违背项目“只保存页面正常可播放内容”的边界 |
| MSE-only 播放器（YouTube、Netflix 等） | 媒体不在可下载的 URL 中，需破解播放器或 DRM |
| 直播持续录制 | HLS 仅保存点击时的 playlist 快照；DASH 直播（dynamic）直接拒绝 |
| 多 Period DASH | 当前只实现单 Period，避免广告/时间轴拼接产生错误文件 |
| 转码 | 只复制原编码；不做分辨率/码率/编码转换 |
| HLS 独立音轨混流 | 当前未实现；DASH 分离音视频已支持本地混流 |
| 移动端 / Firefox | `chrome.offscreen` 等 MV3 API 的平台差异 |

## 设计边界

- **无 content script**：不读 DOM、不改页面，减少权限与攻击面。
- **只读 webRequest**：不阻塞、不修改、不重定向请求。
- **会话内存存储**：嗅探列表放 `chrome.storage.session`，浏览器关闭即清空，降低隐私风险。
- **显式用户动作**：只有点击 Download 才重新请求媒体并写盘。
- **Blob 保存**：HLS/DASH 在 offscreen 内合并；DASH 分离音视频用本地 Mediabunny 混流，再交给 `chrome.downloads`；不引入本地 helper 程序。
- **失败即报错**：加密不支持、分片 4xx、内存不足、URL 过期、DRM/直播/多 Period 都会显示原因，不静默跳过。

## 对外部内容的立场

使用者需要自行确认：

- 对目标媒体拥有访问和保存权利；
- 遵守目标平台的服务条款、robots 规则和版权要求；
- 不将下载内容用于侵权、绕过付费或其他违法用途。

本项目与 Video DownloadHelper、Google、Chrome、各流媒体平台均无关联，未获得其背书。

## 独立性与文件边界

Web Media Saver 可以独立成一个 GitHub 仓库，也可以放在综合仓库的子目录中：

- 不共享代码、依赖或运行时；
- 不读取其他项目的 `models/`、`outputs/`、`data/`；
- 有自己的 `package.json`、`package-lock.json`、`.gitignore`、`LICENSE`、`NOTICE.md`、`CHANGELOG.md`、`vendor/`、docs 和测试；
- 删除本目录不会影响其他项目，反之亦然。
