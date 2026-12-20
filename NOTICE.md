# 第三方组件、商标与许可说明

本目录的自有代码使用 [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)（`LicenseRef-MITNC-1.0`）。除 Chrome 扩展 API 外，仓库只额外打包了一个本地混流库 **Mediabunny**（见下文）。没有打包任何二进制、字体、图标素材或媒体文件，也没有运行时远程加载。

## 运行环境

| 组件 | 用途 | 许可 / 说明 |
|---|---|---|
| Chrome / Edge 扩展平台 | MV3 API、下载、offscreen、存储 | 浏览器自带；本仓库不再分发 |
| Web Crypto API | HLS AES-128-CBC 解密 | 浏览器内置标准 API |
| **Mediabunny 1.66.5** | DASH 分离音视频的本地 MP4 混流 | MPL-2.0；文件已打包在 `vendor/mediabunny.min.mjs`，不访问网络 |
| `node:test`（仅开发） | 单元测试 | Node.js 自带，不随扩展分发 |
| `ffmpeg-static`（仅开发/E2E） | 生成真实 DASH 测试流、探测输出文件 | 独立的 ffmpeg 构建，不随扩展分发 |

扩展运行时**不依赖** ffmpeg、yt-dlp、Native Messaging helper 或任何本地可执行文件；DASH 混流完全由打包的 JavaScript 完成。

## 本地混流器 Mediabunny

- 版本：1.66.5
- 上游：https://github.com/Vanilagy/mediabunny
- 文件：`vendor/mediabunny.min.mjs`（未修改的官方压缩 ESM 构建）
- 许可：Mozilla Public License 2.0，全文见 `vendor/mediabunny.LICENSE`
- SHA256：`42d6f069c9a96836f97be3a93a5c4fdceb3695217e04a07bf345ae597c0dc9c4`
- 用途：仅在 offscreen 文档中把下载到本地的视频轨/音频轨重新封装为一个 MP4；不参与网络请求，不上传数据。
- MPL-2.0 是文件级弱 copyleft：本项目自己的代码适用 MITNC-1.0；该 vendored 文件及其修改（如有）继续适用 MPL-2.0。上游源代码可通过上述仓库获取。

## 独立实现声明

本项目的 Bilibili 适配器是独立实现，未复制 Video DownloadHelper 的源代码。VDH 仅用于本机行为分析；WBI 签名使用 Bilibili 社区公开算法并由本项目实现，MD5 按 RFC 1321 实现。详见 [docs/PROVENANCE.md](docs/PROVENANCE.md)。

## 商标与平台

- **Video DownloadHelper** 是其权利人的产品与商标。本项目是一个独立的开源实现，覆盖类似的“嗅探 → 下载”工作流，但**没有**使用其源代码、图标、品牌素材或服务，也与其无关联、未获其背书。
- **Google Chrome**、**Chrome Web Store** 是 Google LLC 的商标。
- **哔哩哔哩 / Bilibili** 是其权利人的商标。本项目与哔哩哔哩无关联；Bilibili 适配器只使用用户浏览器页面已经获得的 playurl 数据，不包含其客户端代码，也不破解签名、付费或 DRM。
- 文中出现的站点名称、平台名称和流媒体格式名称归各自权利人所有。
- 本项目不隶属于任何流媒体平台，也不代表其立场。

## 媒体与内容

仓库不包含任何真实视频、音频、播放列表、下载文件、截图或受版权保护的媒体内容。测试与文档只使用格式描述和虚构示例。

使用者应只下载自己有权保存的内容，并遵守目标网站的服务条款和版权要求。

## 引用与致谢

格式行为参考以下公开规范：

- RFC 8216 — HTTP Live Streaming
- ISO/IEC 23009-1 — Dynamic Adaptive Streaming over HTTP (DASH)
- DASH-IF Guidelines for Implementation
- RFC 6266 — Use of the Content-Disposition Header Field in HTTP
- WHATWG URL / Fetch / Encoding 标准
- Chrome Extensions Manifest V3 文档（`webRequest`、`downloads`、`offscreen`、`storage.session`）

这些规范与文档不随本仓库分发。
