# Vendored dependencies

## Mediabunny 1.66.5

- Upstream: https://github.com/Vanilagy/mediabunny
- Package: https://www.npmjs.com/package/mediabunny/v/1.66.5
- File: `mediabunny.min.mjs`
- License: Mozilla Public License 2.0 — see `mediabunny.LICENSE`
- SHA256: `42d6f069c9a96836f97be3a93a5c4fdceb3695217e04a07bf345ae597c0dc9c4`
- Runtime use: local MP4 remuxing in the offscreen document only. The bundle is
  imported as an ES module from the extension package and makes no network
  requests.

The file is the unmodified official minified ESM build. It is intentionally not
edited. To update it, install the pinned version from npm, copy
`node_modules/mediabunny/dist/bundles/mediabunny.min.mjs`, update the SHA256 and
version here, and refresh `mediabunny.LICENSE` from the same package.

MPL-2.0 is file-level copyleft: the rest of this project remains MIT; this
vendored file (and any modified version of it) stays under MPL-2.0. The upstream
source is available at the link above.
