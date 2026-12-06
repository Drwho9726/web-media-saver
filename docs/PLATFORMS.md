# 平台适配与 VDH 研究

本文回答两个问题：Video DownloadHelper（VDH）为什么能覆盖很多站点，以及 Web Media Saver 如何在不依赖云端的前提下扩大覆盖。

## VDH 的实际架构

根据其公开说明，VDH 不是“把视频上传到云端解析”，而是：

1. **浏览器扩展**：观察页面的网络请求，识别 HLS/DASH/直链，展示可下载条目。
2. **Companion App（CoApp）**：本机运行的桌面程序，负责合并分离音视频、HLS/DASH 分片、转封装/转码、写盘等浏览器沙箱做不了的重活。扩展把媒体 URL 交给本机 CoApp，媒体不经过 VDH 服务器。
3. **站点规则/适配器**：官方称支持 1000+ 站点，靠的是通用协议检测 + 针对特定站点的规则/专用处理，而不是一个能理解所有网站的通用算法。
4. **明确边界**：YouTube 的支持不稳定（平台主动限制）；Netflix、Prime Video、Disney+ 等 DRM 流不支持；部分站点需要登录、Cookie 或 CoApp。

参考：

- https://videodownloadhelper.world/companion-app
- https://videodownloadhelper.world/chrome
- https://github.com/aclap-dev/video-downloadhelper/wiki/CoApp-Installation
- https://videodownloadhelper.world/zh/video-downloadhelper-drm

结论：**不存在“所有网站都能下载”的通用扩展**。VDH 也有大量不支持/不稳定的站点，且不能绕过 DRM。我们可以在纯扩展、本地处理的前提下复刻它的分层思路，但不能复制它的闭源站点规则库。

## Web Media Saver 的分层

| 层级 | 负责内容 | 覆盖 |
|---|---|---|
| 通用协议层 | HLS（`.m3u8`）、DASH（`.mpd`）、直链媒体、AES-128、byterange | 大多数标准点播站点 |
| 本地混流层 | Mediabunny（打包在扩展内）把独立音轨/分离音视频合并为 MP4 或 WebM | HLS / DASH / Bilibili / YouTube HLS |
| 站点适配层 | 识别站点自己的 JSON/API/清单，解析出媒体轨道 | 目前：Bilibili playurl、YouTube 标准 HLS |
| 明确拒绝 | DRM/CENC、SAMPLE-AES、SABR-only/MSE-only、付费/地区绕过 | 不做 |

### Bilibili 适配器

Bilibili 普通视频不是 `.mpd`，而是页面先请求 `playurl` JSON，再拿分离的视频/音频 DASH 地址喂给 MSE。适配器流程：

1. `webRequest` 捕获页面的 `api.bilibili.com/.../playurl` 请求（只读 URL）。
2. 下载时在 **B 站页面上下文**执行一次性 `fetch`：
   - 请求 `/x/web-interface/nav` 获取 WBI key；
   - 用公开 WBI 算法签名一个**最高 qn** 的 `/x/player/wbi/playurl`（`qn=127&fnval=4048&fourk=1`）；
   - 同时重新请求页面实际使用的原始 playurl。
3. 两个响应都解析；面板只列出实际返回的 `dash.video` 轨道，每项显示真实 `宽×高`、码率、编码。`accept_quality` 只表示“账号可能请求”，不作为清晰度选项，避免虚标。
4. 用户选中的 quality id 直接传给下载器；下载该 id 对应的视频轨 + 最佳音轨，用 Mediabunny 本地混流。未选择时，同分辨率优先 AVC/H.264，其次 HEVC/AV1。
5. 页面上下文 fetch 使用页面自己的登录会话（同站 Cookie），扩展不读取/导出 cookie 值。
6. Bilibili CDN 要求 `Referer: https://www.bilibili.com/`；仅在下载期间通过临时 `declarativeNetRequest` 会话规则为 `upgcxcode`/`bilivideo` 请求补上，任务结束/取消后移除。B 站原始 `.m4s` 分片不再作为独立条目列出，避免误下无声视频。

## 为什么未登录只有 480P，原版能 1080P

Bilibili 的清晰度门槛（见 Bilibili-API-collect）：

| 清晰度 | 游客 | 登录 | 大会员 |
|---|---|---|---|
| 360P / 480P | ✅ | ✅ | ✅ |
| 720P | — | ✅ | ✅ |
| 1080P / 1080P+ | — | ✅ | ✅ |
| 4K / HDR / Dolby | — | — | ✅（部分视频） |

原版工具能拿 1080P，通常是因为它请求了**登录态下的高 qn**，而不是只下载播放器当前显示的 480P；它可能通过浏览器会话/Cookie 或 CoApp 完成。关键是“带着用户自己的登录态请求”，不是破解。

我们的实现：

- 用 `fetch(..., { credentials: 'include' })` 重新请求 playurl，由浏览器自动附带**该站点已有的 Cookie**（包括 HttpOnly）。
- 不读取、不导出、不持久化 Cookie 值，不申请 `cookies` 权限。
- 明确请求最高 qn，但只拿当前账号本来有权的清晰度；不使用 `try_look`、`high_quality=1` 等绕过登录/会员门槛的参数。
- 如果当前未登录，Bilibili 只返回 480P，这是平台行为；登录后重新打开视频/扩展即可。

参考：https://github.com/SocialSisterYi/bilibili-API-collect/blob/master/video/videostream_url.md

### YouTube HLS 适配器（条件支持）

YouTube 桌面端常见的 MSE/SABR 路径没有单一可下载清单，本项目不处理。但在页面实际请求标准 HLS 的会话里会出现：

- `manifest.googlevideo.com/api/manifest/hls_variant/...`：master，带 `EXT-X-MEDIA` 多语言音轨；
- `.../hls_playlist/...`：单个视频或音频的媒体播放列表。

处理流程：

1. `webRequest` 识别 HLS master/media playlist（即使 URL 没有 `.m3u8` 后缀，也按 `hls_variant`/`hls_playlist` 路径识别）。
2. 用户若点了 media playlist，下载时自动找同一 `id` 的 `hls_variant` master，避免只下视频轨。
3. 解析 master：默认按真实分辨率/码率选最高变体；面板列出所有实际变体（如 1080P VP9 3.9 Mbps、1080P H.264 2.0 Mbps），可手动选择兼容性更好的 H.264 或码率更高的 VP9。音轨优先名称含 `original` 的 rendition（YouTube 把所有语言都标为 `AUTOSELECT=YES`，不能只取第一个）。
4. 下载视频 + 独立音轨，本地混流：H.264/AAC → `.mp4`，VP9/Opus 等 → `.webm`。文件名带真实 `宽x高`。
5. 不解析 SABR/签名，不绕过登录/地区/付费限制；签名 URL 过期或 CDN 限速时明确失败，刷新页面重新嗅探。

实测：用页面缓存的 `hls_variant` master 下载同一 54:23 视频，得到 640×360、视频 + 原始英语 AAC 音轨，结构可被 ffprobe 识别；这是标准 HLS 路径，不代表所有 YouTube 会话都可用。

## 对 VDH 本机版本的观察

在本机 Chrome 中查看 VDH 的 `manifest.json` 和 `injected/` 目录（只做行为分析，不复制代码）可以看到：

- VDH 没有申请 `cookies` 权限，而是申请了 `scripting`、`declarativeNetRequest`、`webRequest`、`offscreen`；
- 对 YouTube、Vimeo、Meta、VK、Bilibili 等站点注入站点专用脚本；B 站对应 `injected/bilibili.js` + `bilibili_untrusted.js`；
- B 站页面桥通过 `BroadcastChannel` 从 `__INITIAL_STATE__` 取 `cid/bvid`，主脚本请求 `x/web-interface/nav` 获取 WBI key，再请求 `x/player/wbi/playurl`，使用 `credentials: include`；
- 这验证了正确路径是“页面会话 + WBI 签名 + 站点适配”，不是读取 Chrome 的 cookie 数据库，也不是云端解析。

我们的实现独立使用公开 WBI 算法和一次性页面上下文 fetch，达到同样的会话/签名思路，但不复制 VDH 代码。

## 为什么不能一次适配“所有平台”

1. **DRM**：Netflix/Disney+/Prime 等无法也不应绕过。
2. **MSE-only / 签名 API**：YouTube 的 SABR 路径、抖音/TikTok 等使用自定义分片/签名/风控，纯扩展无法稳定还原。YouTube 仅在其实际请求标准 HLS 时可用。
3. **站点自定义 JSON**：每个站点的字段、签名、画质门槛都不同，需要单独研究、实现和持续维护；VDH 的 1000+ 也是长期积累的规则库。
4. **小众站点**：如果使用标准 HLS/DASH/直链，通用层通常已经覆盖；只有自定义 API 的站点才需要适配器。

因此本项目采用“通用协议 + 可插拔适配器”的策略，而不是承诺“全网站”。新增适配器的位置：

- 检测：`background.js` 的 `considerRequest`
- 解析/选择：`lib/<site>.js`（纯函数 + 单元测试）
- 下载/混流：`offscreen/offscreen.js`
- 权限/Referer 规则：`background.js` 的会话规则管理
- 文档/测试：`tests/<site>.test.js`、`docs/SUPPORT.md`

## 当前支持矩阵

见 [SUPPORT.md](SUPPORT.md)。简单说：

- ✅ 标准 HLS/DASH/直链（HLS 支持 `EXT-X-MEDIA` 独立音轨）
- ✅ Bilibili 普通 UGC（面板列出实际清晰度并可选择；登录后按账号权限取更高画质）
- ⚠️ Bilibili 高画质依赖登录/大会员；接口改版可能失效
- ⚠️ YouTube 仅在页面实际请求标准 HLS 时可用；SABR/MSE-only 不支持
- ❌ DRM、付费/地区绕过
