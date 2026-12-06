# Chrome Web Store notes

This document collects the statements reviewers usually ask for. It applies to the `web-media-saver` extension in this directory.

## Single purpose

> Web Media Saver detects HLS/DASH playlists, Bilibili playurl responses, YouTube HLS manifests and direct video/audio requests that the current page has already made, downloads the selected media, muxes separate tracks locally when needed, and saves the result to the user's Downloads folder.

This is the only purpose. The extension does not modify pages, block requests, scrape content, or perform any unrelated function.

## Permission justifications

### `webRequest`

Used only to observe request URLs and response headers (`Content-Type`, `Content-Length`, `Content-Range`, `Content-Disposition`) on HTTP(S) pages. This is how HLS playlists (`.m3u8` or YouTube `hls_variant`/`hls_playlist` paths), DASH manifests (`.mpd`), Bilibili `playurl` responses and direct media files are identified. The listener is observational only; there is no blocking, redirecting, or request modification.

### Host permissions (`http://*/*`, `https://*/*`)

Media can be hosted on any domain a page chooses, so the extension needs to observe requests on the pages the user visits and later fetch the same playlist/segment URLs when the user clicks Download. It does not match `file://`, `chrome://`, or other extensions' pages.

### `downloads`

Used to save the file the user explicitly requested, with a controlled filename and optional subfolder. The extension does not call `downloads.search`, enumerate history, or open files.

### `storage`

Used for:
- `chrome.storage.local`: four user settings (detection on/off, quality cap, Save As, subfolder).
- `chrome.storage.session`: a per-tab detection list for the current browser session, cleared when Chrome exits.

No sync storage and no remote storage.

### `declarativeNetRequest`

Used only while a Bilibili download is running. Bilibili's media CDN rejects requests without a Bilibili Referer, so a session rule sets `Referer: https://www.bilibili.com/` for requests whose URL contains `upgcxcode` or `bilivideo`. The rules do not block or redirect requests, are not used for other sites, and are removed when no Bilibili job is active.

### `scripting`

Used only during a Bilibili download. The extension runs a one-off fetch in the Bilibili tab's page context so the request uses the user's existing Bilibili login session (including cookies the extension cannot read directly). It does not read or modify the DOM, injects no persistent script, and the fetch URL is restricted to `api.bilibili.com` nav/playurl paths. The refresh happens only after the user clicks Download.

### `offscreen`

Used to run a hidden extension page that fetches HLS/DASH/Bilibili/YouTube HLS segments, decrypts standard AES-128 HLS, assembles Blobs, and muxes alternate audio or separate video/audio into one MP4/WebM with Mediabunny (bundled locally, MPL-2.0). Without it, a Manifest V3 service worker cannot create blob URLs for `chrome.downloads`. The hidden page contacts only the media URLs already used by the page; the muxer never uses the network.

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
- No SABR/MSE-only YouTube sessions and no DRM services such as Netflix; no screen capture, no EME frame capture. Standard YouTube HLS manifests can be downloaded when the page actually requests them.
- No page content injection or DOM reading.
- No cookie-store access (`chrome.cookies`), no history access, no tab-content scraping.
- No live-stream recording; a live HLS playlist is saved as a one-time snapshot, and DASH live manifests are rejected.
- No DASH multi-Period or DRM/CENC streams.
- No Bilibili paid/region-locked bypass; only the playurl already granted to the current browser session is used.

## Reviewer test plan

1. Load the unpacked extension from `web-media-saver/`.
2. Open a page with a direct `.mp4` or `.mp3` file and start playback.
3. Open the popup; the file appears under Detected media. Click Download; the file is saved under `Downloads/Web Media Saver/`.
4. Use a local HLS test page (for example a public Big Buck Bunny `.m3u8` VOD) and repeat: the popup lists the playlist; Download fetches segments and saves a `.ts` or `.mp4` file.
5. Use a local DASH VOD with separate video/audio AdaptationSets (ffmpeg can generate one). Download it: the popup lists the `.mpd`; the extension downloads both tracks, muxes locally, and saves an `.mp4`/`.webm` with both video and audio.
6. Use a local HLS master with `EXT-X-MEDIA` alternate audio. Download it: video and the alternate audio track are muxed locally; the output is not video-only.
7. For Bilibili, open any public UGC video, play it, open the popup, and choose one of the listed real tracks (width×height, bitrate, codec); the chosen id is fetched and muxed. The extension uses the reviewer's existing Bilibili session for quality; guests usually get 480p, while 720p/1080p need login and higher tiers need membership. It does not bypass those limits.
8. For YouTube, test only a session where the page requests standard `manifest.googlevideo.com/.../hls_variant` or `hls_playlist` URLs. Download the item: media playlists redirect to the master, the original audio rendition is selected, and video+audio are muxed. SABR/MSE-only sessions are intentionally unsupported.
9. Open Settings → Data & privacy: confirm the storage table, session counts, Export JSON, and Clear all data work.

No account, API key, or server is required.

## Trademark

The extension is named **Web Media Saver** and is not affiliated with Video DownloadHelper, Google, or any streaming service. See [NOTICE.md](../NOTICE.md).
