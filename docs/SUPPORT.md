# 支持范围与“所有视频”的边界

这个项目**不能保证下载所有网页视频**。这不是实现偷懒，而是浏览器安全模型、DRM 和站点传输方式决定的。本文把“能下 / 部分能下 / 不能下 / 明确拒绝”讲清楚，避免误解。

## “离线”的准确含义

| 说法 | 是否成立 | 说明 |
|---|---|---|
| 不依赖本项目自己的服务器 | ✅ 是 | 没有后端、CDN、账号、遥测、远程配置或远程代码 |
| 检测阶段不产生额外网络请求 | ✅ 是 | 只读浏览器已有的 `webRequest` 元数据 |
| 下载时不访问任何网络 | ❌ 否 | 媒体本身在远程服务器上，下载必须访问该媒体的 URL |
| 断网后还能下载网页视频 | ❌ 否 | 除非视频已经在浏览器/本地缓存中 |
| 嗅探、解密、合并、混流、保存都在本机 | ✅ 是 | HLS 拉流、DASH 分片、AES-128 解密、本地混流、Blob 合并、落盘都由本机完成 |

下载阶段只会请求**页面已经请求过的播放列表、分片和密钥地址**（携带该站点的 cookie，行为与页面一致），不会把 URL 发往任何第三方服务。DASH 混流库 Mediabunny 已打包在扩展内，不联网、不加载 CDN。

## 支持矩阵

| 媒体类型 | 状态 | 说明 |
|---|---|---|
| 直链 MP4 / WebM / MKV / MOV / MP3 / M4A / AAC / FLAC / OGG / OPUS / WAV | ✅ 支持 | 交给 Chrome 原生下载器，大文件不受扩展内存限制 |
| HLS VOD，MPEG-TS 分片，音视频复用 | ✅ 支持 | 合并为 `.ts`，VLC/ffmpeg 可播放或转封装 |
| HLS VOD，fMP4 分片（`EXT-X-MAP`） | ✅ 支持 | H.264/AAC 输出 `.mp4`；VP9/Opus 等按编码输出 `.webm` |
| HLS AES-128（CBC/PKCS#7） | ✅ 支持 | 本机 WebCrypto 解密 |
| HLS `EXT-X-BYTERANGE` | ✅ 支持 | 单文件分片范围请求 |
| HLS 独立音轨（`EXT-X-MEDIA` 分离音频） | ✅ 支持 | 下载独立音轨并与 fMP4 视频本地混流；YouTube 多语言音轨优先 original |
| HLS 独立音轨 + MPEG-TS 视频 | ⚠️ 可能失败 | 容器/编码无法混流时明确报错，不生成无声文件 |
| HLS 直播 | ⚠️ 仅快照 | 保存点击时播放列表窗口，不持续录制 |
| LL-HLS（部分分片/阻塞播放列表） | ⚠️ 部分支持 | 取决于播放列表是否包含完整分片 |
| DASH 静态 VOD（`.mpd`） | ✅ 支持 | `SegmentTemplate` / `SegmentList` / `SegmentBase`，fMP4 或 TS 分片 |
| DASH 分离音视频（video/audio 两个 Representation） | ✅ 支持 | 视频/音频分别下载，本地混流为一个 MP4 |
| Bilibili 普通视频（playurl JSON，非 DRM） | ✅ 支持 | 捕获页面 playurl + 最高 qn 请求；面板只列出实际返回轨道（真实宽×高/码率/编码）并可逐条选择；分离 DASH 本地混流；未登录通常 480P，登录 720P/1080P，大会员更高；站点改版可能失效 |
| YouTube HLS（`hls_variant` / `hls_playlist`） | ⚠️ 条件支持 | 仅在页面实际请求标准 HLS 时可用；下载 master，自动选原始音轨并本地混流；媒体播放列表会重定向到同一 master；SABR/MSE-only 会话不支持 |
| DASH 直播（`type="dynamic"`） | ❌ 不支持 | 需要持续录制/时间轴同步，当前明确拒绝 |
| Bilibili 付费/DRM/地区限制内容 | 🚫 不绕过 | 只使用页面当前账号本来就能获取的 playurl；不破解签名、不绕过付费 |
| 多 Period DASH | ❌ 不支持 | 当前只支持单 Period |
| DASH `ContentProtection` / CENC | 🚫 明确拒绝 | 包括 Widevine / PlayReady / FairPlay 等；不绕过访问控制 |
| MSE-only 播放器（SABR-only YouTube、Netflix 等） | ❌ 不支持 | 没有可直接下载的完整媒体清单/单一文件，常与 DRM 或自定义协议绑定 |
| DRM：Widevine / PlayReady / FairPlay / SAMPLE-AES | 🚫 明确拒绝 | 不绕过访问控制，不抓屏，不提取密钥 |
| `blob:` / MediaRecorder 生成流 | ❌ 不支持 | 数据在页面上下文内，扩展不注入脚本读取 |
| 微信视频号分享链接（`weixin.qq.com/sph/...` / `channels.weixin.qq.com/finder-preview/...`） | ❌ 不支持 | 普通桌面浏览器打开仅返回静态封面图与扫码弹窗，不请求视频流与 `decodeKey`；且视频号客户端流前 128 KB 使用 Isaac64 XOR 加密，需在电脑版微信内配合本机抓包解密工具 |
| 需要 `Referer` / 自定义请求头 / 特殊签名的站点 | ⚠️ 可能失败 | 扩展无法设置任意 Referer；可复制 URL 用其他工具 |
| 需要登录且仅靠 cookie 的媒体 | ⚠️ 通常可用 | 下载请求携带该站点 cookie；不确定时可先用浏览器播放验证 |

## 为什么不能“所有视频”

1. **DRM 的设计目的就是阻止下载和解密。** 绕过它是一种访问控制规避，可能违反法律和平台条款；本项目明确不做。
2. **MSE-only 站点没有单一媒体 URL。** 播放器用 JS 把分片喂给 MediaSource，分片可能动态生成、加密或依赖签名；纯扩展无法稳定还原成完整文件。
3. **站点差异是无限的。** 自定义鉴权、短期签名、Referer 校验、反盗链、限速、并发限制等，需要逐站适配，而且随时会失效。
4. **即使是 Video DownloadHelper 也并非支持所有站点/所有视频。** 它大量依赖站点适配、伴随程序和 ffmpeg 转封装/混流，且同样无法处理 DRM。

## 覆盖率现状与下一步

已落地：直链、HLS（TS/fMP4/AES-128/`EXT-X-MEDIA` 独立音轨）、非 DRM 单 Period DASH（`SegmentTemplate` / `SegmentList` / `SegmentBase`，本地混流）、Bilibili 普通视频 playurl（真实清晰度选择 + 分离音视频 + 临时 Referer 规则）、YouTube 标准 HLS（master 配对 + 原始音轨 + 本地混流）。

| 方案 | 覆盖率提升 | 代价 | 状态 |
|---|---|---|---|
| DASH VOD 解析 + 本地混流器 | 高，覆盖大量非 DRM 的点播站 | 包体增大、混流实现复杂 | ✅ 已完成（Mediabunny） |
| Bilibili playurl 适配器 | 中，覆盖 B 站普通 UGC | 依赖站点接口/CDN Referer，可能失效 | ✅ 已完成（v1.1） |
| HLS 独立音轨混流 | 中 | 可复用现有混流器 | ✅ 已完成（v1.2） |
| YouTube 标准 HLS 适配器 | 中，仅 HLS 会话 | 依赖页面实际请求的 HLS master；SABR 会话无效 | ✅ 已完成（v1.2，条件支持） |
| 多 Period DASH | 中 | 时间轴拼接/广告段处理 | 未实现 |
| 可选 Referer（declarativeNetRequest） | 中 | 新权限、隐私面变大、逐站规则 | 视目标站点 |
| LL-HLS 完整支持 | 低-中 | 部分分片/阻塞播放列表 | 依赖清单实现 |
| MSE 分片启发式抓取 | 低且不稳定 | 难以还原顺序/初始化段，误判多 | 不建议 |
| 标签页录制兜底 | 低 | 实时录制、重编码、DRM 仍黑屏 | 不建议当作“下载” |

## 本项目能承诺的事

- 不调用本项目自己的服务器，不加载远程代码，不做遥测。
- 对支持的媒体，检测、解密、合并、混流、保存全部在本机完成。
- Bilibili 下载期间只对 `upgcxcode`/`bilivideo` 媒体请求临时补 Referer；任务结束或取消后立即移除会话规则。
- 对不支持的情况**明确报错**，不伪造成功、不静默生成损坏文件。
- 不绕过 DRM，不抓屏，不提取密钥，不破解签名。
- 支持范围变化会更新本文档和 [SCOPE.md](SCOPE.md)。
