# Web Media Saver — open-source media detection & download extension

[简体中文](README.md) | [English](README_EN.md)

[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-2563eb)](manifest.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Privacy: local only](https://img.shields.io/badge/Privacy-local%20only-success)](docs/PRIVACY.md)

An independent, open-source, local-only Chrome extension. Once a page has already requested an HLS/DASH playlist or a direct media file, Web Media Saver lists it and saves it to your machine. It covers the core **detect → choose → download** workflow of tools like Video DownloadHelper, but it is not a copy of its code, brand, or services (see [NOTICE.md](NOTICE.md)).

| 🔍 Detect | ⬇️ Download | 🔒 Privacy |
|---|---|---|
| HLS (`.m3u8`), DASH (`.mpd`) and direct video/audio | HLS segment assembly, AES-128, local DASH muxing, progress/cancel | No uploads, no telemetry, no remote code |
| Per-tab session list | Direct files go to Chrome's downloader | Detection data is cleared when Chrome exits |

> Web Media Saver is a standalone project: its code, docs, license, tests and build scripts live in this directory, and it has no server-side component of its own. It can be published as its own GitHub repository.

## Features

- **Automatic detection** using read-only `webRequest` URL / response-header metadata:
  - HLS: `.m3u8`, `application/vnd.apple.mpegurl`, etc.
  - DASH: `.mpd`, `application/dash+xml`
  - Direct: `.mp4` / `.webm` / `.mkv` / `.mov` / `.mp3` / `.m4a` / `.aac` / `.flac` / `.ogg` / `.opus` / `.wav`, etc.
- **HLS download**:
  - master playlists: automatically selects the highest-bandwidth variant; optional quality cap (2160p / 1440p / 1080p / 720p / 480p / 360p)
  - MPEG-TS and fMP4 (`EXT-X-MAP`)
  - `EXT-X-BYTERANGE`, sequence-number IVs, standard AES-128 (CBC/PKCS#7)
  - per-segment retries, live progress, cancellation
- **DASH download (non-DRM static VOD)**:
  - `SegmentTemplate` (`$Number$` / `$Time$` / `SegmentTimeline`), `SegmentList`, `SegmentBase`
  - `BaseURL` inheritance, separate video/audio `Representation`s, best-quality selection with an optional cap
  - video and audio tracks are downloaded and **muxed locally** into one MP4 by Mediabunny (bundled in the extension; no server, no remote code)
  - refuses `ContentProtection` (Widevine / PlayReady / FairPlay, etc.), live (dynamic) and multi-Period manifests
- **Saving**: files go to `Downloads/Web Media Saver/` (folder configurable), optional Save As dialog, automatic `-1` / `-2` suffixes instead of silent overwrite.
- **Per-tab isolation**: each browser tab has its own list; navigating the tab clears stale entries.
- **Transparent data**: the options page shows storage locations and current-session counts, and can export JSON or clear everything. Nothing is reported to any server.
- **No page injection**: no content scripts, no DOM reads, no page modification, no request blocking.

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

> Empty list? Play a few seconds and reopen the panel. Sites that use MSE/blob or DRM (YouTube, Netflix, etc.) are not supported by design.

## Output

| Source | Output | Notes |
|---|---|---|
| HLS + MPEG-TS | `.ts` | Segments are concatenated; VLC / ffmpeg can play or remux |
| HLS + fMP4 (`EXT-X-MAP`) | `.mp4` | Init segment + media segments |
| HLS with all `.aac` / `.mp3` segments | `.aac` / `.mp3` | Audio-only streams |
| DASH with video + separate audio | `.mp4` | Locally muxed into one MP4 with audio |
| DASH single/muxed representation | `.mp4` / `.m4a` / `.ts` | Saved directly |
| Direct file | Original extension | Handled by Chrome's native downloader; no memory limit |

HLS/DASH data is assembled in memory, which is fine for clips, lectures and podcasts. **Multi-GB videos may run out of memory**; use a desktop tool such as yt-dlp/ffmpeg for those. The extension reports the failure instead of crashing silently.

## Permissions

| Permission | Why | What it does not do |
|---|---|---|
| `webRequest` + HTTP(S) host access | Read request URLs and response headers to identify media | Does not read page content, inject scripts, block/modify requests, or access `file://` / `chrome://` |
| `downloads` | Save the file you explicitly click | Does not call `downloads.search` or read download history |
| `storage` | Local settings + current-session detection list | No sync storage, no remote sync |
| `offscreen` | Local hidden page that assembles HLS/DASH segments and muxes tracks | Contacts no server other than the media URLs the page already used |

No `tabs`, `cookies`, `history`, `scripting`, or `webRequestBlocking` permission. Full details: [docs/PRIVACY.md](docs/PRIVACY.md).

## Data & privacy

- **Local only**: no accounts, telemetry, analytics, ads, remote config, or remote code.
- The extension only accesses media URLs the page already requested. When you download, it re-requests the same playlist/segments/key (with the site's cookies, exactly like the page). URLs never go to any other server.
- **Local muxing**: DASH video/audio tracks are combined by Mediabunny (MPL-2.0), bundled with the extension. The library makes no network requests and is not loaded from a CDN.
- **Detection data lives only in `chrome.storage.session`** (memory) and is cleared when Chrome exits. Settings use `chrome.storage.local`.
- **No DRM bypass**: SAMPLE-AES, FairPlay, Widevine, `ContentProtection` and MSE-only players are rejected with a clear error. No screen capture and no key extraction.
- Exported JSON includes current-session media URLs (which may contain signed tokens); store it carefully.

See [docs/PRIVACY.md](docs/PRIVACY.md) and [docs/SCOPE.md](docs/SCOPE.md). Chrome Web Store notes: [docs/STORE.md](docs/STORE.md).

## Limitations

- Chrome / Edge 116+ only; Firefox is not supported (`chrome.offscreen` is unavailable).
- DASH supports **non-DRM, single-Period static VOD** only; live (dynamic), multi-Period and non-fMP4/TS packaging are rejected with an error.
- No DRM / SAMPLE-AES / FairPlay / Widevine; no MSE-only players (YouTube, Netflix, etc.).
- Live HLS saves a one-time snapshot of the playlist window at click time; it does not record continuously.
- Separate HLS audio renditions (`EXT-X-MEDIA`) are not muxed back into the video; DASH separate audio/video **is** muxed locally.
- HLS/DASH data is assembled in memory; very long videos may exceed available memory. DASH copies the original codecs (no transcoding).
- Some sites require a `Referer` or custom headers; the extension cannot set those, so downloads may fail. Copy the URL and use another tool in that case.
- DASH edge cases such as `$Time$` with a duration-only template and complex `<SegmentBase>` indexes may be unsupported; failures are reported instead of writing a broken file.
- Signed media URLs expire; reload the page to detect fresh ones.
- The extension follows requests the page already made; media built only in JS without a recognizable request will not be listed.

The full support matrix ("works / partial / unsupported / refused") and the exact meaning of "offline" are in [docs/SUPPORT.md](docs/SUPPORT.md). **This project does not promise to download every web video**: DRM, MSE-only players and strongly authenticated sites cannot be supported within a legal, extension-only design.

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
├─ lib/                   # pure functions: HLS/DASH parsers, helpers, constants
├─ offscreen/             # hidden page: fetch/decrypt/assemble HLS, download DASH, local muxing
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

Code is licensed under the [MIT License](LICENSE). Local DASH muxing uses [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.5 (MPL-2.0), bundled with the extension; see [vendor/README.md](vendor/README.md) and [NOTICE.md](NOTICE.md). This project is not affiliated with Video DownloadHelper, Google, or any streaming service, and is not endorsed by them. Names and trademarks belong to their respective owners.

Only download content you have the right to save, and follow each site's terms and copyright rules.
