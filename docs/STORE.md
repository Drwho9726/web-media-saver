# Chrome Web Store notes

This document collects the statements reviewers usually ask for. It applies to the `web-media-saver` extension in this directory.

## Single purpose

> Web Media Saver detects HLS/DASH playlists and direct video/audio requests that the current page has already made, downloads the selected media, muxes DASH video/audio locally when needed, and saves the result to the user's Downloads folder.

This is the only purpose. The extension does not modify pages, block requests, scrape content, or perform any unrelated function.

## Permission justifications

### `webRequest`

Used only to observe request URLs and response headers (`Content-Type`, `Content-Length`, `Content-Range`, `Content-Disposition`) on HTTP(S) pages. This is how HLS playlists (`.m3u8`), DASH manifests (`.mpd`) and direct media files are identified. The listener is observational only; there is no blocking, redirecting, or request modification.

### Host permissions (`http://*/*`, `https://*/*`)

Media can be hosted on any domain a page chooses, so the extension needs to observe requests on the pages the user visits and later fetch the same playlist/segment URLs when the user clicks Download. It does not match `file://`, `chrome://`, or other extensions' pages.

### `downloads`

Used to save the file the user explicitly requested, with a controlled filename and optional subfolder. The extension does not call `downloads.search`, enumerate history, or open files.

### `storage`

Used for:
- `chrome.storage.local`: four user settings (detection on/off, quality cap, Save As, subfolder).
- `chrome.storage.session`: a per-tab detection list for the current browser session, cleared when Chrome exits.

No sync storage and no remote storage.

### `offscreen`

Used to run a hidden extension page that fetches HLS/DASH segments, decrypts standard AES-128 HLS, assembles Blobs, and muxes DASH video/audio into one MP4 with Mediabunny (bundled locally, MPL-2.0). Without it, a Manifest V3 service worker cannot create blob URLs for `chrome.downloads`. The hidden page contacts only the media URLs already used by the page; the muxer never uses the network.

## Data usage disclosure

- **No data collection**: no analytics, telemetry, crash reporting, advertising, or remote configuration.
- **No sale or transfer** of user data.
- **No remote code**: all JavaScript, HTML, CSS and the DASH muxer are packaged in the extension. The content security policy is `script-src 'self'; object-src 'self'`.
- **Local muxer**: Mediabunny 1.66.5 (MPL-2.0) is vendored under `vendor/`; it makes no network requests and is not loaded from a CDN.
- Detection metadata stays in `chrome.storage.session` (memory) and is cleared when the browser exits.
- Media URLs may contain signed tokens; they are stored only in session memory and in a JSON export the user explicitly requests.
- Downloaded media is written by Chrome to the user's Downloads folder.

## Limited use

The extension uses request metadata solely to provide its single purpose. It does not use or transfer data for personalized advertising, creditworthiness, lending, or any unrelated purpose.

## What the extension explicitly does not do

- No DRM circumvention. `SAMPLE-AES`, FairPlay, Widevine, and other key formats are rejected with an error.
- No MSE-only player support (for example YouTube or Netflix), no screen capture, no EME frame capture.
- No page content injection or DOM reading.
- No cookie-store access (`chrome.cookies`), no history access, no tab-content scraping.
- No live-stream recording; a live HLS playlist is saved as a one-time snapshot, and DASH live manifests are rejected.
- No DASH multi-Period or DRM/CENC streams.

## Reviewer test plan

1. Load the unpacked extension from `web-media-saver/`.
2. Open a page with a direct `.mp4` or `.mp3` file and start playback.
3. Open the popup; the file appears under Detected media. Click Download; the file is saved under `Downloads/Web Media Saver/`.
4. Use a local HLS test page (for example a public Big Buck Bunny `.m3u8` VOD) and repeat: the popup lists the playlist; Download fetches segments and saves a `.ts` or `.mp4` file.
5. Use a local DASH VOD with separate video/audio AdaptationSets (ffmpeg can generate one). Download it: the popup lists the `.mpd`; the extension downloads both tracks, muxes locally, and saves an `.mp4` with both video and audio.
6. Open Settings → Data & privacy: confirm the storage table, session counts, Export JSON, and Clear all data work.

No account, API key, or server is required.

## Trademark

The extension is named **Web Media Saver** and is not affiliated with Video DownloadHelper, Google, or any streaming service. See [NOTICE.md](../NOTICE.md).
