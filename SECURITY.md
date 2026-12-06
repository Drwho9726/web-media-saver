# Security policy

## Supported versions

Security fixes are applied to the latest `main` branch and the latest release.

## Reporting a vulnerability

Please report security issues **privately** through GitHub's
[Security Advisories](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/about-reporting-vulnerabilities)
for this repository. If private advisories are not available, contact the
maintainer through the GitHub profile listed on the repository.

Do not include live media URLs, cookies, tokens or personal data in a public
issue. A minimal reproducer and the affected version are enough.

## Security model

- The extension has no backend, no telemetry, no remote configuration and no
  remote code. All scripts, styles and the DASH muxer are packaged.
- It observes HTTP(S) request metadata with the read-only `webRequest` API. It
  does not inject content scripts, read page content, block requests or access
  the cookie store.
- Downloads re-request media URLs the page already used, with the site's cookies
  (`credentials: 'include'`), exactly like the page. Temporary data stays in the
  browser session or offscreen memory.
- User-controlled strings (page titles, filenames, URLs) are sanitized before
  becoming download paths. URLs are restricted to HTTP(S).
- DASH manifests are treated as untrusted XML: no external entity resolution and
  a per-track segment cap.
- DRM is deliberately unsupported. Requests to implement DRM circumvention are
  out of scope.

## Relevant areas for reports

- Path traversal or unsafe filename handling in `chrome.downloads`.
- SSRF-like URL handling or unexpected schemes in HLS/DASH fetch paths.
- Blob URL lifetime/leaks, offscreen document lifecycle bugs.
- Extension CSP bypasses, message-sender validation issues.
- Private data appearing in logs, exports or storage beyond the documented
  `chrome.storage.session` list.

## Out of scope

- DRM/CENC, Widevine, PlayReady, FairPlay or SAMPLE-AES bypass requests.
- YouTube/Netflix and other MSE-only site requests.
- Site-specific `Referer`, signature or anti-bot bypasses.
- Social engineering or physical access attacks.
