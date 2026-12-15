# Changelog

All notable changes to Web Media Saver are documented here.

## v1.2.2 — 2026-12-15

- **DASH quality selection & SegmentBase `sidx`**: list real DASH video representations with dimensions, bitrate and codec in the popup (`listDashQualities`), allow explicit selection, support single clear Period inside multi-Period MPDs, and parse ISO BMFF `sidx` boxes for `SegmentBase` range expansion.
- **LL-HLS partial segments**: support `EXT-X-PART` in media playlists without duplicating published segments.
- **OPFS muxing & adaptive throttling**: stream Mediabunny mux outputs through Origin Private File System (OPFS) temporary targets with stale-file cleanup, plus adaptive download concurrency and `Retry-After` jittered backoff.
- **Per-job temporary Referer & job persistence**: scope temporary `declarativeNetRequest` Referer rules to active download hosts and persist job snapshots in `chrome.storage.session` (`wms:jobs:v1`) across Service Worker restarts.
- **Popup UX & naming**: normalize page identity/readable titles (`cleanPageTitle`, `isOpaqueMediaName`), add Cancel All / job dismiss actions, clarify WeChat Channels share-link limitations in popup & `docs/SUPPORT.md`, and update permission documentation in `docs/PRIVACY.md` and `options/options.html`.
- **Tests**: expanded to 78 unit tests covering DASH quality selection, `sidx` parsing, LL-HLS `EXT-X-PART`, page title/identity normalization, and E2E coverage.

## v1.2.1 — 2026-12-06

- **HLS quality selector**: when a master exposes multiple real variants, the panel lists each one with actual resolution, bitrate and codec (for example `1920×1080 · 3.90 Mbps · VP9` vs `1920×1080 · 2.00 Mbps · H.264`). The selected variant key is passed to the downloader and matched exactly.
- **No silent quality drop**: the default HLS variant is again the highest real resolution/bitrate instead of preferring a lower-bitrate AVC variant. Codec compatibility is now an explicit user choice.
- **YouTube high quality + audio**: selecting the high-bitrate 1080P VP9 variant still includes the original audio track and is muxed locally into MP4/WebM; the old 1080P VP9 video-only file can be replaced by a new download with sound.
- Max-height settings are now only the default; an explicit variant choice overrides the cap.

## v1.2.0 — 2026-12-06

- **Cancel fix**: cancellation now marks the job before any await, aborts offscreen fetches, closes the hidden document, and guards the `chrome.downloads.download()` saving race. A canceled job can no longer leave a file behind.
- **Bilibili real quality selection**: the popup lists only actual `dash.video` tracks with real `width×height`, bitrate and codec; choose one before downloading and that exact quality id is fetched. No `accept_quality` fake labels.
- **Bilibili duplicate suppression**: raw `.m4s` video/audio fragments are no longer listed as separate items, preventing accidental silent video downloads.
- **HLS alternate audio**: parse `EXT-X-MEDIA` audio renditions, download the matching playlist and mux it locally. Original-language audio is preferred over dubs (YouTube marks every language `AUTOSELECT=YES` with no `DEFAULT`).
- **YouTube HLS**: recognize `manifest.googlevideo.com/.../hls_variant` and `hls_playlist` URLs; redirect a media-playlist job to the sibling master so audio is included. Standard HLS only; SABR/MSE-only sessions are unchanged.
- **Browser-compatible output**: choose the container from actual codecs — AVC/AAC → MP4, VP9/Opus → WebM. HLS quality defaults to the highest real resolution/bitrate, and the panel lists every actual variant (including codec and bitrate) so compatibility is an explicit choice. DASH still prefers AVC at the same resolution. Filenames use real `width×height` instead of misleading `${height}p` labels.
- **YouTube companion audio**: if a YouTube HLS/DASH video and a separate audio request were both detected, the audio is fetched and muxed even when the manifest itself has no audio rendition.
- **Reliability**: transient CDN HTTP 403 is retried with backoff; 54-minute YouTube HLS master tested end-to-end with video + original AAC audio.
- **Tests**: now 70 unit tests, including AVC-over-VP9 selection, HLS alternate-audio parsing, real Bilibili quality selection and YouTube HLS master pairing; headless HLS tests cover AVC/AAC MP4 and VP9/Opus WebM, plus slow-HLS cancellation.

## v1.1.0 — 2026-12-06

- Bilibili UGC adapter: capture the page's `playurl` JSON request, re-fetch it with the browser session, and extract separate DASH video/audio tracks.
- Bilibili video/audio tracks are downloaded in parallel to reduce wall time.
- Bilibili WBI signing + page-context fetch: a one-off `scripting` call in the Bilibili tab uses the page's own login session; the extension requests the highest entitled `qn` without reading/exporting cookie values.
- Prefer the highest available resolution (respecting the max-height setting), with AVC/H.264 preferred over HEVC/AV1 at the same resolution.
- Download both Bilibili tracks and mux them locally into one MP4 with Mediabunny; no server-side processing.
- Temporary `declarativeNetRequest` session rules add the Bilibili Referer for CDN requests containing `upgcxcode` or `bilivideo`; rules are removed when no Bilibili job is active.
- Quality: requests the highest entitled `qn` via the legacy playurl and the page's original playurl, then picks the best returned track; uses the browser login session through `credentials: include` (no cookie read/export).
- Verified end-to-end against BV1bBse6rE5u: 480p H.264 + AAC MP4, ffmpeg decode clean (no login used); logged-in sessions can receive 720p/1080p according to the account.
- Refuses Bilibili DRM/paid access bypasses; high resolutions may require the user's own login/VIP cookies.
- New unit tests for playurl parsing, quality/codec selection, durl handling and API errors.

## v1.0.0 — 2026-12-05

- First public release as **Web Media Saver** (developed earlier under the working name "Media Fetch").
- Chrome MV3 extension with read-only webRequest detection for HLS, DASH and direct media.
- HLS: master variant selection, MPEG-TS/fMP4, AES-128, byterange, progress/cancel.
- DASH: static non-DRM VOD, SegmentTemplate/List/Base, separate video/audio, local MP4 muxing with vendored Mediabunny.
- Local-only architecture: no accounts, telemetry, remote config or remote code; detection data in chrome.storage.session.
- Explicit refusal of DRM/CENC, SAMPLE-AES, live DASH and multi-Period manifests.
- 47 unit tests + optional headless-Chrome E2E with a real ffmpeg-generated DASH stream.
- Docs: README/README_EN, PRIVACY, SCOPE, SUPPORT, STORE, NOTICE, CONTRIBUTING, SECURITY, vendor license/SHA256.
- GitHub Actions workflow for syntax checks and unit tests.

## v0.2.0 — 2026-12-05

- DASH static VOD download: MPD parser with BaseURL inheritance, `SegmentTemplate` (`$Number$` / `$Time$` / `SegmentTimeline`), `SegmentList` and `SegmentBase`.
- Separate video/audio `Representation`s are downloaded and muxed locally into one MP4 using Mediabunny 1.66.5 (MPL-2.0, vendored under `vendor/`, no CDN or network access).
- DASH download enabled in the popup; quality selection honours the existing maximum-height setting.
- Refuse DASH `ContentProtection`/CENC (Widevine, PlayReady, FairPlay, etc.), live (`type="dynamic"`) and multi-Period manifests.
- Offscreen cleanup and cancellation cover DASH jobs as well as HLS.
- Unit tests: 47 total, including 12 DASH parser/selection tests.
- Optional Chrome E2E now generates a real ffmpeg DASH stream with separate video/audio, verifies the local mux and probes the output MP4 for both streams.
- Documentation: `docs/SUPPORT.md`, Mediabunny license/SHA256 under `vendor/`, updated PRIVACY/SCOPE/STORE/README.

## v0.1.0 — 2026-12-05

- Initial internal prototype release.
- MV3 Chrome extension with read-only webRequest media detection.
- Per-tab detection list stored in `chrome.storage.session`; settings in `chrome.storage.local`.
- HLS download: master variant selection, quality cap, MPEG-TS, fMP4 (`EXT-X-MAP`), `EXT-X-BYTERANGE`, standard AES-128-CBC, retries, progress and cancellation.
- Direct media downloads via `chrome.downloads` with configurable subfolder and Save As.
- Popup UI: list, download, copy URL, remove, clear tab, live progress, cancel.
- Options UI: detection switch, quality cap, folder, Save As, data summary, JSON export, clear-all, permission table.
- Offscreen Blob assembly with `chrome.offscreen`; download completion triggers URL revocation and offscreen cleanup.
- Session epoch to discard stale messages after clearing data.
- DASH detection (copy-only), live HLS snapshot, and clear DRM/SAMPLE-AES refusals.
- Tests: HLS parser, URL/kind/filename helpers, manifest permission and no-remote-code checks.
- Optional headless-Chrome E2E test covering detection, popup UI, direct and AES-128 HLS downloads, filename handling, offscreen cleanup and clear-all.
- Documentation: README, README_EN, docs/PRIVACY, docs/SCOPE, docs/STORE, NOTICE, LICENSE.
