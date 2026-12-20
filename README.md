# Web Media Saver（开源媒体嗅探下载扩展）

[简体中文](README.md) | [English](README_EN.md)

[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-2563eb)](manifest.json)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![Privacy: local only](https://img.shields.io/badge/Privacy-local%20only-success)](docs/PRIVACY.md)

一个独立、开源、纯本地的 Chrome 扩展：在网页已经请求过 HLS / DASH 播放列表、Bilibili playurl、YouTube HLS 或直链媒体后，把它们列出来并保存到本机。它覆盖 **Video DownloadHelper 类工具的核心“嗅探 → 选择 → 下载”工作流**，但不是其代码、品牌或服务的复制品（见 [NOTICE.md](NOTICE.md)）。

| 🔍 嗅探 | ⬇️ 下载 | 🔒 隐私 |
|---|---|---|
| HLS（`.m3u8`）、DASH（`.mpd`）、Bilibili playurl、YouTube HLS 与直链视频/音频 | HLS 分片合并、独立音轨混流、AES-128 解密、DASH 本地混流、真实清晰度选择、进度/取消 | 不上传、无遥测、无远程代码 |
| 按标签页隔离的会话列表 | 直链交给 Chrome 原生下载器 | 关闭浏览器即清空嗅探记录 |

> Web Media Saver 是一个独立项目：代码、文档、许可、测试和构建脚本都在本目录内，运行时不依赖本项目自己的服务器，可以单独发布为一个 GitHub 仓库。

## 功能

- **自动嗅探**：通过 `webRequest` 只读请求 URL / 响应头，识别：
  - HLS：`.m3u8`、`application/vnd.apple.mpegurl` 等
  - DASH：`.mpd`、`application/dash+xml`
  - Bilibili：普通视频的 `playurl` JSON（分离的视频/音频 DASH）
  - YouTube：页面实际请求的 HLS master（`hls_variant`）和媒体播放列表（`hls_playlist`）；仅限标准 HLS，不支持 SABR/MSE-only
  - 直链：`.mp4` / `.webm` / `.mkv` / `.mov` / `.mp3` / `.m4a` / `.aac` / `.flac` / `.ogg` / `.opus` / `.wav` 等
- **HLS 下载**：
  - master playlist 默认按真实分辨率/码率选择最高变体；如果同一 master 有多个真实变体（例如 1080P VP9 3.9 Mbps、1080P H.264 2.0 Mbps），面板会逐项列出，由你选择，不再为了兼容性自动降码率
  - 可在设置里限制默认最高画质（2160p / 1440p / 1080p / 720p / 480p / 360p）；手动选择某个变体时以选择为准
  - 支持 `EXT-X-MEDIA` 独立音频轨：下载后与视频本地混流；YouTube 的多语言音频优先选择标记为 “original” 的音轨
  - fMP4 视频 + 独立音频会按编码封装为 MP4（H.264/AAC）或 WebM（VP9/Opus）；不再把 VP9 裸轨直接叫 `.mp4`
  - 支持 MPEG-TS 与 fMP4（`EXT-X-MAP`）
  - 支持 `EXT-X-BYTERANGE`、分片序列号 IV、标准 AES-128（CBC/PKCS#7）
  - 分片级重试、进度显示、随时取消
- **DASH 下载（非 DRM 静态 VOD）**：
  - 支持 `SegmentTemplate`（`$Number$` / `$Time$` / `SegmentTimeline`）、`SegmentList`、`SegmentBase`
  - 支持 `BaseURL` 继承、分离的视频/音频 `Representation`、最高画质/画质上限选择
  - 视频与音频下载到本地后，用**打包进扩展的 Mediabunny** 在 offscreen 内混流为一个 MP4；不经过服务器，也不加载远程代码
  - 拒绝 `ContentProtection`（Widevine / PlayReady / FairPlay 等）、直播（dynamic）和多 Period 清单
- **Bilibili 普通视频（非 DRM）**：
  - 捕获页面 `playurl` JSON 请求；使用 WBI 签名请求最高 qn，并在 B 站页面上下文执行一次性 fetch 使用页面自己的登录态
  - 同时请求页面原始 playurl，只列出**实际返回的** `dash.video` 轨道；每项显示真实 `宽×高`、码率、编码，不使用 `accept_quality` 虚标清晰度
  - 下载前可在面板里逐条选择清晰度；选中的 `quality id` 直接传给下载器，下载对应轨道
  - 同分辨率优先 AVC/H.264，其次 HEVC/AV1；未选择时尊重设置里的最高画质
  - 视频/音频轨道并行下载，然后用 Mediabunny 本地混流为 MP4
  - B 站原始 `.m4s` 视频/音频分片不再作为独立条目列出，避免误下无声视频
  - Bilibili CDN 要求 Referer；仅在 Bilibili 下载期间添加临时 `declarativeNetRequest` 会话规则，任务结束/取消后移除
  - 未登录通常只有 480P；登录后 720P/1080P，1080P+/4K 等通常需要大会员
  - 详细原理和平台边界见 [docs/PLATFORMS.md](docs/PLATFORMS.md)
- **保存**：统一保存到 `下载/Web Media Saver/`（可改子目录），可选用“另存为”对话框；同名文件自动加后缀，不静默覆盖。
- **按标签页隔离**：每个 tab 独立列表，互不混合；页面导航时清空旧列表。
- **数据透明**：设置页展示存储位置、当前会话数据量，支持导出 JSON、一键清空；不对任何服务器上报。
- **无常驻页面注入**：不安装 content script、不读 DOM、不修改页面。仅 Bilibili 下载时用 `scripting` 执行一次 `fetch`，让请求使用页面自己的登录会话；执行完即结束。

## 快速开始

要求 Chrome / Edge 116+（Manifest V3，使用 `chrome.offscreen`）。

```bash
git clone https://github.com/Drwho9726/web-media-saver.git
```

1. 打开 `chrome://extensions/`。
2. 打开右上角“开发者模式”。
3. 点击“加载已解压的扩展程序”，选择克隆下来的 **`web-media-saver/`** 目录。
4. 打开一个带视频/音频的网页，开始播放。
5. 点击工具栏中的 Web Media Saver 图标，列表里会出现已嗅探到的媒体；点击 **Download**。

> 如果列表为空：先播放几秒，再重新打开扩展面板。YouTube 只有在页面实际请求标准 HLS（`manifest.googlevideo.com/.../hls_variant`）时才能处理；使用 SABR/MSE-only 的会话不会出现在列表里。Netflix、Disney+ 等 DRM 流明确不支持。

## 输出格式

| 来源 | 输出 | 说明 |
|---|---|---|
| HLS + MPEG-TS | `.ts` | 分片直接拼接，VLC / ffmpeg 可播放或转封装 |
| HLS + fMP4（`EXT-X-MAP`） | `.mp4` / `.webm` | H.264/AAC 输出 MP4；VP9/Opus 等输出 WebM |
| HLS + 独立音频（`EXT-X-MEDIA`） | `.mp4` / `.webm` | 视频与独立音轨在本地混流，不再得到无声视频 |
| HLS + 全 `.aac` / `.mp3` 分片 | `.aac` / `.mp3` | 纯音频流 |
| DASH，视频 + 分离音频 | `.mp4` / `.webm` | 本地混流为一个带音轨的文件；按编码选择容器 |
| DASH，单轨/复用 Representation | `.mp4` / `.m4a` / `.ts` | 单文件直接保存 |
| Bilibili 普通视频（playurl DASH） | `.mp4` | 视频/音频分别下载，本地混流；文件名使用真实 `宽x高` |
| YouTube HLS（`hls_variant` master） | `.mp4` / `.webm` | 自动选择 master 中的原始音轨并本地混流；媒体播放列表会重定向到同一 master |
| 直链视频/音频 | 原扩展名 | 交给 Chrome 原生下载器，大文件不受内存限制 |

HLS/DASH 文件在内存中组装，适合短片、课程、播客等常见场景。**数 GB 的超长视频可能耗尽内存**，此时请改用 yt-dlp/ffmpeg 等桌面工具；扩展会在失败时给出提示。

## 权限

| 权限 | 用途 | 不做的事 |
|---|---|---|
| `webRequest` + HTTP(S) 主机访问 | 读取请求 URL 和响应头以识别媒体 | 不读页面正文、不注入脚本、不拦截/修改请求、不访问 `file://` 或 `chrome://` |
| `declarativeNetRequest` | 仅在 Bilibili 下载期间，给媒体 CDN 请求补 `Referer: https://www.bilibili.com/` | 不拦截/重定向请求；会话规则在任务结束后移除 |
| `scripting` | 仅在 Bilibili 下载时，在页面上下文执行一次性 `fetch` 读取 playurl/nav（使用页面自己的登录会话） | 不读写 DOM、不常驻注入、不改页面；只允许 `api.bilibili.com` 的 nav/playurl 路径 |
| `downloads` | 保存你点击下载的文件 | 不调用 `downloads.search`、不读取下载历史 |
| `storage` | 本地设置 + 当前会话嗅探列表 | 不使用 sync、不联网同步 |
| `offscreen` | 本地隐藏页面组装 HLS/DASH 分片并在本地混流 | 不访问本项目自己的服务器 |

没有 `tabs`、`cookies`、`history`、`webRequestBlocking` 权限。`scripting` 仅用于 Bilibili 下载时的一次性页面上下文 `fetch`。完整说明和存储键见 [docs/PRIVACY.md](docs/PRIVACY.md)。

## 数据与隐私

- **纯本地**：没有账号、遥测、统计、广告、远程配置或远程代码。
- **只访问页面已经请求过的媒体地址**；下载时扩展会重新请求同一播放列表/分片/密钥（携带该站点的 cookie，与页面行为一致），不会把 URL 发往其他服务器。
- **本地混流**：HLS 独立音轨、DASH 和 Bilibili 的视频/音频轨用随扩展打包的 Mediabunny（MPL-2.0）在 offscreen 内合并，库文件不联网、不加载 CDN。
- **Bilibili**：扩展会重新请求页面已调用过的 `playurl` API，并用 WBI 签名请求最高 qn；页面上下文一次性 `fetch` 使用浏览器现有的 B 站登录会话。媒体 CDN 需要 Bilibili Referer，因此下载期间会临时启用上述会话规则。
- **嗅探列表只在 `chrome.storage.session` 内存中**，浏览器关闭即清空；设置保存在 `chrome.storage.local`。
- **不绕过 DRM**：遇到 SAMPLE-AES、FairPlay、Widevine、`ContentProtection` 或 MSE-only 播放器会明确报错，不尝试抓屏、不破解密钥。
- 导出的 JSON 会包含当前会话的媒体 URL（可能含签名 token），请自行保管。

详见 [docs/PRIVACY.md](docs/PRIVACY.md) 和 [docs/SCOPE.md](docs/SCOPE.md)。Chrome Web Store 发布说明见 [docs/STORE.md](docs/STORE.md)。

## 限制

- 只支持 **Chrome / Edge 116+**；不支持 Firefox（MV3 `offscreen` 不可用）。
- DASH 仅支持**非 DRM、单 Period 的静态 VOD**；直播（dynamic）、多 Period、fMP4/TS 之外的封装会明确报错。
- 不支持 DRM / SAMPLE-AES / FairPlay / Widevine；不处理 Netflix 等 DRM 流。
- YouTube 仅覆盖页面实际发出标准 HLS 请求的会话（`hls_variant` / `hls_playlist`）；SABR/MSE-only 会话没有可下载的完整清单，仍不支持。YouTube 的签名 URL 可能限速/过期，失败后需刷新页面重新嗅探。
- 直播 HLS 只保存点击时播放列表窗口的一次性快照，不做持续录制。
- HLS 独立音轨已支持本地混流；但 MPEG-TS 视频 + 独立音频仍可能因容器/编码不兼容而报错，而不是输出无声文件。
- HLS/DASH 只做复制/重封装，不做转码；极少数 VP9/AAC 等组合在旧播放器上可能不兼容，会在文件名和实际轨道中如实体现。
- Bilibili 依赖页面 `playurl` 接口和 CDN Referer 规则；站点改版、风控或接口变更可能导致失效。
- Bilibili 高画质/付费内容不做绕过；能否下载取决于当前账号权限（未登录通常 480P，登录 720P/1080P，大会员更高）。多 P 视频会按各自的 playurl 分别列出。
- HLS/DASH 在内存中合并，超长视频可能内存不足；不能转码（DASH 复制原编码）。
- 部分站点校验 `Referer` 或自定义请求头，扩展无法设置这些头，可能下载失败；可复制 URL 用其他工具处理。
- DASH 的 `$Time$` + `duration`、复杂 `<SegmentBase>` 索引等边缘清单可能不受支持；失败时会报错而不是生成损坏文件。
- 下载临时 URL 可能过期，失败后请刷新页面重新嗅探。
- 扩展跟随页面已有请求，不主动扫描 DOM，因此通过 JS 动态构造、未产生可识别请求的媒体不会被列出。

完整的“能下 / 部分能下 / 不能下 / 明确拒绝”矩阵，以及“离线”的准确含义，见 [docs/SUPPORT.md](docs/SUPPORT.md)。**本项目不承诺下载所有网页视频**：DRM、MSE-only 播放器和部分强鉴权站点无法在合法、纯扩展的范围内支持。

性能与 Rust/WASM 评估见 [docs/PERFORMANCE.md](docs/PERFORMANCE.md)。

## 开发与测试

无需构建步骤，直接加载目录即可。Node 24+ 用于测试和辅助脚本：

```bash
cd web-media-saver

npm test          # 解析器 / 工具函数 / manifest 安全约束
npm run check     # 语法检查 + 全部测试
npm install --include=dev  # 仅 E2E 需要 ffmpeg-static（生成 DASH 测试流）
npm run test:e2e  # 可选：headless Chrome 端到端（Chrome 136+，临时 profile）
npm run icons     # 重新生成图标（纯 Node，无依赖）
npm run package   # 生成 dist/web-media-saver-<version>.zip
```

E2E 会用 ffmpeg 生成一段真实的 DASH（分离视频/音频），验证嗅探、下载、本地混流、MP4 双轨探测、offscreen 清理和清空数据。没有 ffmpeg 时会自动跳过 DASH 部分，仍会跑直链和 HLS。

目录：

```text
web-media-saver/
├─ manifest.json          # MV3 清单
├─ background.js          # 嗅探、按 tab 状态、任务调度、下载保存
├─ lib/                   # 纯函数：HLS/DASH/Bilibili 解析、工具、常量（可在 Node 中测试）
├─ offscreen/             # 隐藏页面：拉取/解密/合并 HLS、下载 DASH/Bilibili、本地混流
├─ vendor/                # 打包的 Mediabunny（MPL-2.0）及许可/SHA256
├─ popup/                 # 工具栏面板
├─ options/               # 设置、数据透明、权限说明
├─ ui/                    # 共享主题
├─ icons/                 # 16/32/48/128 PNG（脚本生成）
├─ tests/                 # node:test + 可选 Chrome E2E
├─ scripts/               # 图标、打包脚本
└─ docs/                  # PRIVACY / SCOPE / SUPPORT / STORE
```

## 贡献与安全

欢迎提交 Issue/PR。开发、测试和范围约定见 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 许可与商标


自有代码使用 [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)（`LicenseRef-MITNC-1.0`）。DASH 本地混流使用随扩展打包的 [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.5（MPL-2.0，见 [vendor/README.md](vendor/README.md) 和 [NOTICE.md](NOTICE.md)）。本项目与 Video DownloadHelper、Google、各流媒体平台均无关联，未获得其背书；相关名称和商标归各自权利人所有。

请只下载你有权保存的内容，并遵守目标网站的服务条款和版权要求。
