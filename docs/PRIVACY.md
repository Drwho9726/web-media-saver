# 隐私与数据安全

Web Media Saver 的目标是**媒体检测与下载全程在本机完成**。下面说明数据流、存储位置、默认行为和发布前检查。

## 数据流

| 阶段 | 数据 | 网络 | 落盘 |
|---|---|---|---|
| 页面请求媒体 | URL、响应头（Content-Type、Content-Length、Content-Disposition） | 扩展不发起请求，只观察页面已有请求 | 无 |
| 嗅探列表 | 上述元数据 + 标签页标题/URL | 无 | `chrome.storage.session`（内存） |
| 直链下载 | 文件字节 | Chrome 原生下载器访问媒体 URL | `下载/Web Media Saver/`（可配置） |
| HLS 解析 | playlist 文本（含 `EXT-X-MEDIA` 音轨 URI） | 隐藏页面重新请求同一 playlist / 音轨 playlist | 无 |
| HLS 分片 | 分片字节、AES-128 密钥（如使用） | 隐藏页面请求同一分片/密钥地址 | 无（仅内存 Blob） |
| HLS 混流 | 视频 + 独立音轨字节 | 无（本地 Mediabunny，不联网） | 混流后 Blob，随后保存 |
| HLS 保存 | 合并/混流后的 Blob | 不经过网络 | `下载/Web Media Saver/`（可配置） |
| DASH 解析 | MPD 文本 | 隐藏页面重新请求同一 MPD | 无 |
| DASH 分片 | 视频/音频 init 与分片字节 | 隐藏页面请求同一媒体地址 | 无（仅内存 Blob） |
| DASH 混流 | 两轨 fMP4 字节 | 无（本地 Mediabunny，不联网） | 混流后 Blob，随后保存 |
| DASH 保存 | 混流后的 MP4 | 不经过网络 | `下载/Web Media Saver/`（可配置） |
| Bilibili 解析 | 页面 playurl JSON（含视频/音频 DASH 地址） | 隐藏页面重新请求同一 playurl API（带该站点 cookie） | 无 |
| Bilibili 媒体 | 视频/音频轨道字节 | 隐藏页面请求 playurl 返回的媒体 CDN 地址 | 无（仅内存 Blob） |
| Bilibili 混流/保存 | 混流后的 MP4 | 混流不联网；仅保存 | `下载/Web Media Saver/`（可配置） |
| YouTube HLS 解析 | 页面已请求的 `hls_variant` / `hls_playlist` 文本与音轨 URI | 隐藏页面重新请求同一 HLS 地址 | 无 |
| YouTube HLS 媒体/混流/保存 | 视频/音频分片字节、混流后的 MP4/WebM | 隐藏页面请求同一媒体地址；混流不联网 | `下载/Web Media Saver/`（可配置） |
| 设置 | 开关、画质上限、目录、Save As | 无 | `chrome.storage.local` |
| 导出 | 设置 + 当前会话列表 + 任务状态 | 无 | 用户选择的 JSON 文件 |

扩展**没有自己的服务器**，不发送遥测、统计、崩溃报告或远程配置，也不加载远程代码。

## 存储键

| 键 | 区域 | 内容 | 生命周期 |
|---|---|---|---|
| `wms:settings` | `chrome.storage.local` | `detectionEnabled` / `maxHeight` / `saveAs` / `folder` | 直到清空或卸载 |
| `wms:media:v1` | `chrome.storage.session` | 每个标签页的页面标题/URL 与媒体条目（含媒体 URL、类型、大小、服务器文件名） | 浏览器关闭即清空；最多 20 个标签页 × 100 条；可在设置页清空 |
| `wms:epoch:v1` | `chrome.storage.session` | 随机 UUID，用于在“清空数据”后丢弃旧的下载进度消息 | 浏览器关闭即清空 |
| `wms:jobs:v1` | `chrome.storage.session` | 进行中/近期下载任务的状态、进度与文件名（用于在 Worker 休眠唤醒后保留取消与进度能力） | 浏览器关闭即清空；可在设置页清空 |
| Blob | Offscreen 页面内存 | HLS 合并后的文件；DASH 视频/音频两轨及混流结果 | 保存完成或取消后回收；超长/多轨视频更易内存不足 |

下载完成后，文件由 Chrome 下载系统管理；扩展不读取 Chrome 的下载历史，也不调用 `downloads.search`。

## 权限与边界

| 权限 | 用途 | 边界 |
|---|---|---|
| `webRequest` | 只读观察请求 URL | 不阻塞、不修改、不重定向 |
| `host_permissions`（仅 `http://*/*`、`https://*/*`） | 读取这些请求的响应头 | 不匹配 `file://`、`chrome://`、其他扩展页面 |
| `downloads` | 保存用户点击的文件 | 不查询/遍历下载记录 |
| `storage` | 本地设置与会话列表 | 不使用 `storage.sync` |
| `offscreen` | 本地隐藏页面组装 HLS/DASH/Bilibili/YouTube HLS、混流音视频 | 不访问第三方服务；请求目标仍是页面已使用的媒体地址；混流库已打包在扩展内 |
| `declarativeNetRequest` | 在活跃下载期间，仅为扩展自身的媒体抓取请求（以及 Bilibili CDN 请求）临时补充源页面 `Referer` | 不阻塞/重定向，不影响普通网页浏览；会话规则在任务结束/取消后立即移除 |
| `scripting` | 在打开弹窗或发起下载时只读获取 `<video>`/`<audio>` 的 HTTP(S) 地址与当前页面标题；并在 Bilibili 下载时执行一次性 `fetch` | 不常驻注入 content script、不修改网页、不导出 cookie 或表单内容 |

没有 `tabs`、`cookies`、`history`、`webRequestBlocking` 权限；没有常驻 content script，不修改网页、不导出 cookie 或表单内容。`scripting` 仅在打开弹窗/发起下载时只读获取 `<video>`/`<audio>` 的 HTTP(S) 地址与页面标题，并在 Bilibili 下载时执行一次性页面上下文 `fetch`。

## 网络与 Cookie

- 检测阶段：**零额外请求**，只读取浏览器已经发出的请求元数据。
- 下载阶段：
  - 直链：交给 `chrome.downloads`，由 Chrome 发起下载。
  - HLS：offscreen 页面使用 `fetch(..., { credentials: 'include' })` 请求页面已使用的 playlist、独立音轨 playlist、分片和 AES-128 密钥。请求会携带目标站点的 cookie，行为与页面自身一致。
  - DASH：offscreen 页面重新请求同一 MPD，再请求选中的视频/音频 init、分片和（如为 TS）对应的媒体地址；同样携带目标站点 cookie。
  - YouTube HLS：只重新请求页面已请求过的 `hls_variant`/`hls_playlist` 及其音轨/分片地址；不解析 SABR，不新增站点 API 请求，也不读取 `ytInitialPlayerResponse` 或页面 DOM。
  - DASH 混流：使用打包在 `vendor/mediabunny.min.mjs` 的 Mediabunny 在本机内存中完成，不发起任何网络请求，也不加载 CDN。
  - Bilibili：offscreen 重新请求页面已调用过的 playurl API，以及一个带 WBI 签名的最高 qn playurl。请求优先在 B 站页面上下文执行一次性 `fetch`，由页面自己的会话携带登录 cookie（包括 HttpOnly）；扩展不读取、不导出、不持久化 cookie 值，也没有申请 `cookies` 权限。Bilibili CDN 要求 Referer，因此下载期间临时启用 `upgcxcode`/`bilivideo` 的 Referer 会话规则。
  - 扩展不读取 `document.cookie`，也不调用 `chrome.cookies`；不会把 cookie 写入磁盘。
- 部分站点依赖 `Referer` 或自定义请求头。扩展无法设置这些头，可能下载失败；请复制 URL 用其他工具处理，或使用桌面工具。
- 签名 URL 可能包含临时 token。它们只会出现在以下位置：
  - `chrome.storage.session` 的会话列表（内存）
  - 扩展 UI（本机）
  - 你主动导出的 JSON
  - 浏览器下载请求

## 默认不会做的事

- 不上传 URL、媒体、设置或使用数据。
- 不收集统计、设备信息、浏览行为或崩溃报告。
- 不加载远程代码、不执行 `eval`、不注入页面脚本。
- 不读取页面正文、表单、密码、cookie 存储或下载历史。
- 不绕过 DRM：SAMPLE-AES、FairPlay、Widevine、DASH `ContentProtection`、MSE-only 播放器一律拒绝。
- 不做屏幕录制、不抓取 EME 解密后的帧、不提取 DRM 密钥。
- 不在仓库中存放真实媒体、下载文件、cookie、token 或本机路径。

## 用户控制

- **暂停检测**：弹窗内的 Resume/Pause，或设置页的开关。已有列表保留，直到你清空。
- **清空当前标签页**：弹窗中的 Clear。
- **清空全部数据**：设置页 → Data & privacy → Clear all data。会删除设置与会话列表，并取消进行中的任务；**不会删除已经下载的文件**。
- **导出**：设置页 → Export data as JSON。导出内容包含当前会话的媒体 URL，请妥善保管。
- **卸载扩展**：Chrome 会删除扩展的 local/session 存储；已下载文件仍在你的下载目录。

## 已知边界

- HLS/DASH/Bilibili/YouTube HLS 在内存中合并；独立音轨/分离音视频还需要同时持有视频轨、音频轨和混流结果，超长视频可能耗尽内存，扩展会报错而不是静默损坏文件。
- Bilibili 适配依赖站点 playurl 接口和 CDN Referer；接口改版、风控、地区限制或付费内容可能导致失败。高画质取决于当前账号权限，扩展不做绕过。
- Offscreen 文档在下载期间存在；保存完成且没有其他 HLS/DASH 任务时会关闭。浏览器内存压力下可能提前回收，导致任务失败。
- 浏览器关闭会终止进行中的任务，并清空会话列表；已保存的文件不受影响。
- 直播 HLS 只保存点击时窗口的快照；DASH 直播（dynamic）直接拒绝，不是持续录制。
- Chrome 原生下载器可能对 HLS 合并后的 Blob 使用临时文件名/来源显示；这是浏览器行为，扩展不额外记录。
- 站点使用动态请求头、MSE/blob、DRM 或服务端限流时，检测/下载可能失败。

## 发布前检查清单

在把仓库推到公开远程之前，建议运行：

```bash
cd web-media-saver

# 1. 检查个人路径、凭据关键词
grep -rInE 'C:\\Users\\|/home/|SESSDATA|bili_jct|access_key|api[_-]?key|secret|password|Bearer ' . \
  --exclude-dir=.git --exclude-dir=dist --exclude-dir=icons

# 2. 检查被忽略但可能误加的文件
git status --ignored

# 3. 检查实际跟踪的文件清单
git ls-files web-media-saver

# 4. 确认没有媒体、压缩包、密钥被跟踪
git ls-files web-media-saver | grep -E '\.(mp4|m4a|mp3|ts|m3u8|mpd|zip|crx|pem)$'

# 5. 运行测试与 manifest 约束检查
npm run check
```

如果第 1 步命中示例占位符以外的真实路径/凭据，先删除并清理 git 历史再推送。
