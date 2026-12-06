# Contributing to Web Media Saver

Thanks for helping improve Web Media Saver. This project is a local-only Chrome extension for detecting and saving non-DRM HLS, DASH and direct media.

## Scope

We welcome:

- Bug fixes for detection, HLS/DASH parsing, downloads, filenames, storage and UI.
- Support for additional **non-DRM** standard delivery patterns (for example HLS separate audio tracks or more DASH manifests).
- Privacy, security and performance improvements.
- Documentation, translations and test coverage.

We will not accept:

- DRM/CENC circumvention, key extraction, EME capture or screen recording.
- Site-specific signature/anti-bot bypasses.
- Telemetry, analytics, remote configuration or remote code.
- Committing real media, cookies, tokens, download output or personal paths.

## Development

Requirements: Node.js 24+ for tests, Chrome/Edge 116+ for the extension.

```bash
npm run check     # syntax checks + unit tests (no install needed)
npm test          # unit tests only
npm run icons     # regenerate PNG icons (pure Node)
npm run package   # build dist/web-media-saver-<version>.zip
```

Optional full end-to-end test (Chrome 136+; uses a temporary profile and a real ffmpeg-generated DASH stream):

```bash
npm install --include=dev     # ffmpeg-static is a dev-only dependency
npm run test:e2e
# or, with an existing ffmpeg:
FFMPEG_PATH=/path/to/ffmpeg npm run test:e2e
```

The E2E skips the DASH part if ffmpeg is unavailable; direct and HLS checks still run.

## Project layout

- `background.js` — read-only `webRequest` detection, per-tab session state, job routing.
- `lib/hls.js`, `lib/dash.js` — pure parsers and selection logic (unit-tested).
- `offscreen/` — hidden page for fetching, AES-128 decryption, assembly and DASH muxing.
- `vendor/mediabunny.min.mjs` — vendored MPL-2.0 muxer; do not edit it.
- `popup/`, `options/`, `ui/` — UI.
- `tests/` — `node:test` unit tests and optional Chrome E2E.

## Guidelines

- Keep runtime dependencies at zero. The extension must work offline, without a CDN or server.
- New third-party code must be vendored, pinned, licensed, and documented in `vendor/README.md` and `NOTICE.md` with a SHA256.
- Pure logic belongs in `lib/` so it can be tested in Node without a browser.
- Preserve the privacy model: no page content injection, no cookie-store access, no telemetry, session-only detection data.
- Add tests for new parsing/selection logic and update the E2E when a download path changes.
- Update `CHANGELOG.md` and the relevant docs (`README`, `docs/SUPPORT.md`, `docs/PRIVACY.md`) for user-visible changes.
- Keep commits focused and describe the user-visible behavior in the PR.

## Security

Please report vulnerabilities privately; see [SECURITY.md](SECURITY.md). Do not open a public issue with live media URLs, tokens or cookies.
