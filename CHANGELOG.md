# Changelog

All notable changes to Web Media Saver are documented here.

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
