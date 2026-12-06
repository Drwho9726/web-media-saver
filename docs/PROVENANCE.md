# 独立实现与代码来源说明（Provenance）

本项目是 MIT 开源的独立实现。我们**没有**把 Video DownloadHelper（VDH）或其他闭源项目的源代码复制进本仓库。VDH 只用于本机行为分析（阅读其 manifest、注入脚本的调用路径和网络行为），以理解“站点适配、页面会话、请求头、合并”这些通用思路；具体实现由本项目重新编写，并通过单元测试和真实端到端测试验证。

## Bilibili 适配器的来源

| 内容 | 来源 | 说明 |
|---|---|---|
| `lib/bilibili.js` | 本项目原创 | playurl JSON 解析、轨道选择、分辨率/编码偏好、durl 处理 |
| `lib/wbi.js` | 公开算法 + 本项目实现 | Bilibili 社区公开的 WBI mixin-key 表和签名流程；MD5 为本项目按 RFC 1321 实现 |
| `lib/md5.js` | RFC 1321 算法 | 仅用于 WBI 请求校验，不用于密码/安全存储 |
| `background.js` 的页面上下文 fetch | 本项目原创 | 通过 `chrome.scripting.executeScript` 在 Bilibili 页面执行一次性 fetch，使用页面自身会话；仅允许 `api.bilibili.com` 的 nav/playurl 路径 |
| `background.js` 的临时 Referer 规则 | 本项目原创 | 使用 `declarativeNetRequest` 会话规则，仅 Bilibili 下载期间生效 |
| 视频/音频混流 | Mediabunny 1.66.5 | 独立第三方库，MPL-2.0，已本地打包；见 `vendor/` |

## HLS 独立音轨与 YouTube

| 内容 | 来源 | 说明 |
|---|---|---|
| `lib/hls.js` 的 `EXT-X-MEDIA` 解析 | RFC 8216 + 本项目实现 | 标准 HLS 的 alternate audio；没有复制第三方播放器代码 |
| `lib/youtube.js` | 本项目原创 | 只识别页面已请求的 `hls_variant`/`hls_playlist` URL 并做同一 `id` 配对；不包含签名解密或 SABR 解析 |
| YouTube 多语言音轨选择 | 本项目原创 | 按 `NAME` 中的 `original`、`DEFAULT`、语言和 `AUTOSELECT` 排序；不使用封闭规则库 |
| MP4/WebM 容器选择 | 本项目原创 | 根据实际 codec/MIME 选择 Mediabunny 输出格式；只重封装，不转码 |

## 没有做的事

- 没有复制 VDH 的 `injected/bilibili.js`、`bilibili_untrusted.js` 或其他闭源代码；
- 没有复制 VDH 的站点规则、UI、图标或品牌素材；
- 没有读取或导出 Chrome 的 Cookie 数据库；Bilibili 请求通过页面上下文和 `credentials: include` 使用浏览器已有会话；
- 没有使用 `try_look`、`high_quality=1` 等绕过登录/会员门槛的参数；
- 没有解析 YouTube SABR、解密签名或复制 YouTube 播放器脚本；只复用页面已请求的标准 HLS 清单；
- 没有绕过 DRM、付费、地区限制或签名风控。

## 公开参考

- Bilibili-API-collect（WBI、playurl、qn/fnval 语义）：https://github.com/SocialSisterYi/bilibili-API-collect
- WBI 算法说明（公开社区文档）：https://github.com/SocialSisterYi/bilibili-API-collect/blob/master/docs/misc/sign/wbi.md
- VDH 公开架构说明：https://videodownloadhelper.world/companion-app
- Mediabunny：https://github.com/Vanilagy/mediabunny（MPL-2.0）

## 商标

Video DownloadHelper、Bilibili/哔哩哔哩、Google Chrome 等名称和商标归各自权利人所有。本项目与其无关联，也未获得其背书。
