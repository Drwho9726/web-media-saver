# Web Media Saver — open-source media detection & download extension

[简体中文](README.md) | [English](README_EN.md)

[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-2563eb)](manifest.json)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![Privacy: local only](https://img.shields.io/badge/Privacy-local%20only-success)](docs/PRIVACY.md)

An independent, open-source, local-only Chrome extension. Once a page has already requested an HLS/DASH playlist, a Bilibili playurl response, a YouTube HLS manifest or a direct media file, Web Media Saver lists it and saves it to your machine. It covers the core **detect → choose → download** workflow of tools like Video DownloadHelper, but it is not a copy of its code, brand, or services (see [NOTICE.md](NOTICE.md)).

| 🔍 Detect | ⬇️ Download | 🔒 Privacy |
|---|---|---|
| HLS (`.m3u8`), DASH (`.mpd`), Bilibili playurl, YouTube HLS and direct video/audio | HLS assembly, separate-audio muxing, AES-128, local DASH muxing, real quality selection, progress/cancel | No uploads, no telemetry, no remote code |
| Per-tab session list | Direct files go to Chrome's downloader | Detection data is cleared when Chrome exits |

> Web Media Saver is a standalone project: its code, docs, license, tests and build scripts live in this directory, and it has no server-side component of its own. It can be published as its own GitHub repository.

## Features

- **Automatic detection** using read-only `webRequest` URL / response-header metadata:
  - HLS: `.m3u8`, `application/vnd.apple.mpegurl`, etc.
  - DASH: `.mpd`, `application/dash+xml`
  - Bilibili: the page's `playurl` JSON (separate video/audio DASH)
  - YouTube: the page's actual HLS master (`hls_variant`) and media playlists (`hls_playlist`); standard HLS only, not SABR/MSE-only sessions
  - Direct: `.mp4` / `.webm` / `.mkv` / `.mov` / `.mp3` / `.m4a` / `.aac` / `.flac` / `.ogg` / `.opus` / `.wav`, etc.
- **HLS download**:
  - master playlists: the default is the highest real resolution/bitrate; when the master exposes multiple real variants (for example 1080P VP9 3.9 Mbps vs 1080P H.264 2.0 Mbps), the panel lists each one so you can choose — it no longer silently drops to a lower-bitrate codec for compatibility
  - optional default quality cap (2160p / 1440p / 1080p / 720p / 480p / 360p); an explicit variant choice overrides the cap
  - `EXT-X-MEDIA` alternate audio is downloaded and muxed locally; for YouTube's multilingual audio, the rendition named "original" is preferred
  - fMP4 video + alternate audio is written as MP4 (H.264/AAC) or WebM (VP9/Opus) instead of mislabeling a video-only track as `.mp4`
  - MPEG-TS and fMP4 (`EXT-X-MAP`)
  - `EXT-X-BYTERANGE`, sequence-number IVs, standard AES-128 (CBC/PKCS#7)
  - per-segment retries, live progress, cancellation
- **DASH download (non-DRM static VOD)**:
  - `SegmentTemplate` (`$Number$` / `$Time$` / `SegmentTimeline`), `SegmentList`, `SegmentBase`
  - `BaseURL` inheritance, separate video/audio `Representation`s, best-quality selection with an optional cap
  - video and audio tracks are downloaded and **muxed locally** into one MP4 by Mediabunny (bundled in the extension; no server, no remote code)
  - refuses `ContentProtection` (Widevine / PlayReady / FairPlay, etc.), live (dynamic) and multi-Period manifests
- **Bilibili UGC videos (non-DRM)**:
  - capture the page's `playurl` JSON request; use WBI signing to request the highest qn, plus a one-off fetch in the Bilibili page context so the page's own login session is used
  - also request the page's original playurl and list only the `dash.video` tracks that were actually returned; each option shows its real width×height, bitrate and codec, never a fabricated `accept_quality` label
  - pick a quality in the panel before downloading; the selected quality id is passed to the downloader and that exact representation is fetched
  - prefer AVC/H.264 over HEVC/AV1 at the same resolution; without an explicit selection, respect the max-height setting
  - download both tracks in parallel and mux them locally into one MP4 with Mediabunny
  - raw Bilibili `.m4s` video/audio fragments are hidden as separate items, preventing an accidental silent video download
  - the CDN requires a Bilibili Referer; a temporary `declarativeNetRequest` session rule adds it only while a Bilibili download is running and is removed afterwards
  - guests usually get 480p only; signing in unlocks 720p/1080p, while 1080p+/4K usually needs a membership
  - details and platform boundaries: [docs/PLATFORMS.md](docs/PLATFORMS.md)
- **Saving**: files go to `Downloads/Web Media Saver/` (folder configurable), optional Save As dialog, automatic `-1` / `-2` suffixes instead of silent overwrite.
- **Per-tab isolation**: each browser tab has its own list; navigating the tab clears stale entries.
- **Transparent data**: the options page shows storage locations and current-session counts, and can export JSON or clear everything. Nothing is reported to any server.
- **No persistent page injection**: no content scripts, no DOM reads, no page modification. A one-off `scripting` fetch runs only during a Bilibili download so the request uses the page's login session.

## Quick start

Requires Chrome / Edge 116+ (Manifest V3 with `chrome.offscreen`).

```bash
git clone https://github.com/Drwho9726/web-media-saver.git
```

1. Open `chrome://extensions/`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the cloned **`web-media-saver/`** directory.
4. Open a page with video/audio and start playback.
5. Click the Web Media Saver toolbar icon. Detected media appears in the list; click **Download**.

> Empty list? Play a few seconds and reopen the panel. YouTube is supported only when the page actually requests standard HLS (`manifest.googlevideo.com/.../hls_variant`); SABR/MSE-only sessions will not appear. DRM services such as Netflix and Disney+ are not supported by design.

## Output

| Source | Output | Notes |
|---|---|---|
| HLS + MPEG-TS | `.ts` | Segments are concatenated; VLC / ffmpeg can play or remux |
| HLS + fMP4 (`EXT-X-MAP`) | `.mp4` / `.webm` | H.264/AAC → MP4; VP9/Opus and similar → WebM |
| HLS + alternate audio (`EXT-X-MEDIA`) | `.mp4` / `.webm` | Video and alternate audio are muxed locally, no silent output |
| HLS with all `.aac` / `.mp3` segments | `.aac` / `.mp3` | Audio-only streams |
| DASH with video + separate audio | `.mp4` / `.webm` | Locally muxed; container follows the actual codecs |
| DASH single/muxed representation | `.mp4` / `.m4a` / `.ts` | Saved directly |
| Bilibili UGC (playurl DASH) | `.mp4` | Separate video/audio tracks, muxed locally; filename uses real width×height |
| YouTube HLS (`hls_variant` master) | `.mp4` / `.webm` | Selects the master's original audio and muxes locally; media playlists redirect to the matching master |
| Direct file | Original extension | Handled by Chrome's native downloader; no memory limit |

HLS/DASH data is assembled in memory, which is fine for clips, lectures and podcasts. **Multi-GB videos may run out of memory**; use a desktop tool such as yt-dlp/ffmpeg for those. The extension reports the failure instead of crashing silently.

## Permissions

| Permission | Why | What it does not do |
|---|---|---|
| `webRequest` + HTTP(S) host access | Read request URLs and response headers to identify media | Does not read page content, inject scripts, block/modify requests, or access `file://` / `chrome://` |
| `declarativeNetRequest` | Only during a Bilibili download, set `Referer: https://www.bilibili.com/` for media CDN requests | Does not block or redirect; session rules are removed when the job ends |
| `scripting` | Only during a Bilibili download, run a one-off `fetch` in the page context for nav/playurl (using the page's login session) | Does not read/write DOM, inject permanently or modify the page; only `api.bilibili.com` nav/playurl paths |
| `downloads` | Save the file you explicitly click | Does not call `downloads.search` or read download history |
| `storage` | Local settings + current-session detection list | No sync storage, no remote sync |
| `offscreen` | Local hidden page that assembles HLS/DASH segments and muxes tracks | Contacts no server other than the media URLs the page already used |

No `tabs`, `cookies`, `history`, or `webRequestBlocking` permission. `scripting` is used only for the one-off Bilibili page-context fetch. Full details: [docs/PRIVACY.md](docs/PRIVACY.md).

## Data & privacy

- **Local only**: no accounts, telemetry, analytics, ads, remote config, or remote code.
- The extension only accesses media URLs the page already requested. When you download, it re-requests the same playlist/segments/key (with the site's cookies, exactly like the page). URLs never go to any other server.
- **Local muxing**: HLS alternate audio, DASH and Bilibili video/audio tracks are combined by Mediabunny (MPL-2.0), bundled with the extension. The library makes no network requests and is not loaded from a CDN.
- **Bilibili**: the extension re-requests the page's `playurl` API and uses WBI signing to ask for the highest qn. A one-off page-context fetch uses the browser's existing Bilibili login session. The CDN requires a Bilibili Referer, so the temporary session rule above is active only during the download.
- **Detection data lives only in `chrome.storage.session`** (memory) and is cleared when Chrome exits. Settings use `chrome.storage.local`.
- **No DRM bypass**: SAMPLE-AES, FairPlay, Widevine, `ContentProtection` and MSE-only players are rejected with a clear error. No screen capture and no key extraction.
- Exported JSON includes current-session media URLs (which may contain signed tokens); store it carefully.

See [docs/PRIVACY.md](docs/PRIVACY.md) and [docs/SCOPE.md](docs/SCOPE.md). Chrome Web Store notes: [docs/STORE.md](docs/STORE.md).

## Limitations

- Chrome / Edge 116+ only; Firefox is not supported (`chrome.offscreen` is unavailable).
- DASH supports **non-DRM, single-Period static VOD** only; live (dynamic), multi-Period and non-fMP4/TS packaging are rejected with an error.
- No DRM / SAMPLE-AES / FairPlay / Widevine; Netflix and other DRM services are not supported.
- YouTube coverage is limited to sessions where the page actually requests standard HLS (`hls_variant` / `hls_playlist`). SABR/MSE-only sessions have no complete downloadable manifest and remain unsupported. YouTube signed URLs can be rate-limited/expire; refresh the page and re-detect on failure.
- Live HLS saves a one-time snapshot of the playlist window at click time; it does not record continuously.
- HLS alternate audio is now muxed locally. MPEG-TS video plus alternate audio can still fail with a clear error when the container/codecs cannot be combined, rather than writing a silent file.
- HLS/DASH only remuxes; it does not transcode. Unusual VP9/AAC combinations may not play in older players, and the actual tracks are reflected in the filename and metadata.
- Bilibili depends on the page's `playurl` API and the CDN Referer rule; site changes, risk control or API changes may break it.
- No Bilibili high-quality/paid-access bypass. Availability depends on your own account (guests usually 480p; logged-in 720p/1080p; membership for higher). Multi-part videos appear as separate playurl items.
- HLS/DASH data is assembled in memory; very long videos may exceed available memory. DASH copies the original codecs (no transcoding).
- Some sites require a `Referer` or custom headers; the extension cannot set those, so downloads may fail. Copy the URL and use another tool in that case.
- DASH edge cases such as `$Time$` with a duration-only template and complex `<SegmentBase>` indexes may be unsupported; failures are reported instead of writing a broken file.
- Signed media URLs expire; reload the page to detect fresh ones.
- The extension follows requests the page already made; media built only in JS without a recognizable request will not be listed.

The full support matrix ("works / partial / unsupported / refused") and the exact meaning of "offline" are in [docs/SUPPORT.md](docs/SUPPORT.md). **This project does not promise to download every web video**: DRM, MSE-only players and strongly authenticated sites cannot be supported within a legal, extension-only design.

Performance notes and the Rust/WASM evaluation are in [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

## Development & tests

No build step. Node 24+ is used for tests and helper scripts:

```bash
cd web-media-saver

npm test          # parsers, helpers, manifest security constraints
npm run check     # syntax checks + all tests
npm install --include=dev  # only the E2E needs ffmpeg-static (DASH fixture)
npm run test:e2e  # optional headless-Chrome E2E (Chrome 136+, temp profile)
npm run icons     # regenerate icons (pure Node, no dependencies)
npm run package   # build dist/web-media-saver-<version>.zip
```

The E2E uses ffmpeg to generate a real DASH stream with separate video/audio, then verifies detection, download, local muxing, both MP4 tracks, offscreen cleanup and clear-all. Without ffmpeg, the DASH part is skipped and the direct/HLS checks still run.

Layout:

```text
web-media-saver/
├─ manifest.json          # MV3 manifest
├─ background.js          # detection, per-tab state, job routing, saving
├─ lib/                   # pure functions: HLS/DASH/Bilibili parsers, helpers, constants
├─ offscreen/             # hidden page: fetch/decrypt/assemble HLS, download DASH/Bilibili, local muxing
├─ vendor/                # bundled Mediabunny (MPL-2.0), license and SHA256
├─ popup/                 # toolbar panel
├─ options/               # settings, data transparency, permissions
├─ ui/                    # shared theme
├─ icons/                 # 16/32/48/128 PNG (generated)
├─ tests/                 # node:test + optional Chrome E2E
├─ scripts/               # icon and packaging scripts
└─ docs/                  # PRIVACY / SCOPE / SUPPORT / STORE
```

## Contributing & security

Issues and PRs are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for development, tests and scope; report security issues privately as described in [SECURITY.md](SECURITY.md).

## License & trademarks

First-party code is licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) (`LicenseRef-MITNC-1.0`). Local DASH muxing uses [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.5 (MPL-2.0), bundled with the extension; see [vendor/README.md](vendor/README.md) and [NOTICE.md](NOTICE.md). This project is not affiliated with Video DownloadHelper, Google, or any streaming service, and is not endorsed by them. Names and trademarks belong to their respective owners.

Only download content you have the right to save, and follow each site's terms and copyright rules.
