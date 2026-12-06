/**
 * YouTube HLS helpers.
 *
 * YouTube exposes a standard HLS master (`hls_variant`) plus one media playlist
 * (`hls_playlist`) per video/audio track. The master carries the alternate-audio
 * renditions, so a media-playlist download should be redirected to its sibling
 * master. Pure functions only; no fetch or chrome.*.
 */

export function youtubeManifestKind(value) {
  try {
    const url = new URL(value);
    if (url.hostname !== 'manifest.googlevideo.com') return null;
    if (
      url.pathname.includes('/hls_variant/') ||
      url.pathname.includes('/hls_playlist/')
    ) {
      return 'hls';
    }
    if (url.pathname.includes('/dash/')) return 'dash';
  } catch {
    // Not a URL.
  }
  return null;
}

export function youtubeManifestId(value) {
  try {
    const parts = new URL(value).pathname.split('/');
    const index = parts.indexOf('id');
    return index >= 0 ? parts[index + 1] || '' : '';
  } catch {
    return '';
  }
}

export function isYouTubeHlsVariant(value) {
  try {
    const url = new URL(value);
    return (
      url.hostname === 'manifest.googlevideo.com' &&
      url.pathname.includes('/hls_variant/')
    );
  } catch {
    return false;
  }
}

export function isYouTubeHlsMediaPlaylist(value) {
  try {
    const url = new URL(value);
    return (
      url.hostname === 'manifest.googlevideo.com' &&
      url.pathname.includes('/hls_playlist/')
    );
  } catch {
    return false;
  }
}

/**
 * Find the `hls_variant` master matching a YouTube `hls_playlist` URL.
 * `urls` may contain any other tab items; only manifest.googlevideo.com URLs
 * with the same opaque media id are considered.
 */
export function findYouTubeHlsMaster(urls, itemUrl) {
  if (!isYouTubeHlsMediaPlaylist(itemUrl)) return null;
  const id = youtubeManifestId(itemUrl);
  if (!id) return null;
  for (const candidate of urls || []) {
    if (
      candidate !== itemUrl &&
      isYouTubeHlsVariant(candidate) &&
      youtubeManifestId(candidate) === id
    ) {
      return candidate;
    }
  }
  return null;
}
