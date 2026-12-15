/** Pure helpers shared by the extension contexts. No chrome.* here. */

const RESERVED_WINDOWS_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

const VIDEO_EXTENSIONS = new Set([
  'mp4', 'm4v', 'webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'mpeg', 'mpg',
]);
const AUDIO_EXTENSIONS = new Set([
  'mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wav', 'wma',
]);
const SEGMENT_EXTENSIONS = new Set(['ts', 'm4s', 'cmfv', 'cmfa']);
const KNOWN_MEDIA_EXTENSIONS = new Set([
  ...VIDEO_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
  'ts',
  'm3u8',
  'mpd',
]);

const HLS_MIME_TYPES = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'application/mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl',
]);
const DASH_MIME_TYPES = new Set(['application/dash+xml']);

const MIME_EXTENSION_MAP = new Map([
  ['video/mp4', '.mp4'],
  ['video/x-m4v', '.m4v'],
  ['video/webm', '.webm'],
  ['video/quicktime', '.mov'],
  ['video/x-matroska', '.mkv'],
  ['video/x-msvideo', '.avi'],
  ['video/x-flv', '.flv'],
  ['video/x-ms-wmv', '.wmv'],
  ['video/mpeg', '.mpg'],
  ['audio/mpeg', '.mp3'],
  ['audio/mp3', '.mp3'],
  ['audio/mp4', '.m4a'],
  ['audio/x-m4a', '.m4a'],
  ['audio/aac', '.aac'],
  ['audio/aacp', '.aac'],
  ['audio/flac', '.flac'],
  ['audio/x-flac', '.flac'],
  ['audio/ogg', '.ogg'],
  ['application/ogg', '.ogg'],
  ['audio/opus', '.opus'],
  ['audio/webm', '.webm'],
  ['audio/wav', '.wav'],
  ['audio/x-wav', '.wav'],
]);

export function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Remove the fragment; keep query parameters (they are often signed). */
export function normalizeUrl(value) {
  const url = new URL(value);
  url.hash = '';
  return url.href;
}

const EPHEMERAL_COMMON_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
];
const EPHEMERAL_YOUTUBE_PARAMS = ['t', 'start', 'time_continue', 'feature', 'pp', 'si'];
const EPHEMERAL_BILIBILI_PARAMS = [
  't',
  'start_progress',
  'spm_id_from',
  'vd_source',
  'from_source',
  'share_source',
  'share_medium',
  'from',
];

/**
 * Canonical page identity for deciding whether a tab navigated to a new page.
 * Ignores `#hash` changes and ephemeral playback/tracking query params on SPA
 * players so `history.replaceState` does not wipe detected media.
 */
export function pageIdentity(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    for (const key of EPHEMERAL_COMMON_PARAMS) url.searchParams.delete(key);
    const host = url.hostname.toLowerCase();
    if (host === 'youtu.be' || /(^|\.)youtube\.com$/.test(host)) {
      for (const key of EPHEMERAL_YOUTUBE_PARAMS) url.searchParams.delete(key);
    } else if (/(^|\.)bilibili\.com$/.test(host)) {
      for (const key of EPHEMERAL_BILIBILI_PARAMS) url.searchParams.delete(key);
    }
    return url.href;
  } catch {
    return String(value ?? '');
  }
}

/** FNV-1a 32-bit; used only for stable in-session item ids. */
export function hashString(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function mediaId(url) {
  return `${hashString(url)}-${url.length.toString(36)}`;
}

export function basenameFromUrl(value) {
  try {
    const pathname = new URL(value).pathname;
    const last = pathname.split('/').filter(Boolean).pop() || '';
    try {
      return decodeURIComponent(last);
    } catch {
      return last;
    }
  } catch {
    return '';
  }
}

function truncateCodePoints(value, maxLength) {
  const points = Array.from(value);
  return points.length > maxLength ? points.slice(0, maxLength).join('') : value;
}

/**
 * Make a name safe for a browser download path segment on Windows/macOS/Linux.
 * Empty or fully-stripped input falls back to `fallback` (pass '' to get '').
 */
export function sanitizeFilename(name, fallback = 'media', maxLength = 120) {
  let out = String(name ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+/, '')
    .replace(/[. ]+$/g, '');

  if (!out) out = fallback;
  out = truncateCodePoints(out, maxLength).replace(/[. ]+$/g, '');
  if (!out) out = fallback;
  if (!out) return '';

  const stem = out.split('.')[0].trim().toUpperCase();
  if (RESERVED_WINDOWS_NAMES.has(stem)) out = `_${out}`;
  return out;
}

/** Never allows absolute paths, `..`, or more than three folder levels. */
export function sanitizeFolderPath(folder, fallback = 'Web Media Saver') {
  const parts = String(folder ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .map((part) => sanitizeFilename(part, '', 60))
    .filter((part) => part && part !== '.' && part !== '..')
    .slice(0, 3);
  return parts.join('/') || fallback;
}

export function joinDownloadPath(folder, filename) {
  return `${sanitizeFolderPath(folder)}/${sanitizeFilename(filename, 'media', 150)}`;
}

export function stripMediaExtension(name) {
  return String(name ?? '').replace(
    /\.(mp4|m4v|webm|mkv|mov|avi|flv|wmv|mpeg|mpg|mp3|m4a|aac|flac|ogg|oga|opus|wav|wma|ts|m3u8|mpd)$/i,
    '',
  );
}

const TITLE_PLATFORM_SUFFIXES = [
  /\s*[-–—_|·]\s*YouTube$/i,
  /\s*_?哔哩哔哩_?bilibili$/i,
  /\s*[-–—_|·]\s*哔哩哔哩$/i,
  /\s*[-–—_|·]\s*bilibili$/i,
  /\s*[-–—_|·]\s*抖音$/i,
  /\s*[-–—_|·]\s*Vimeo$/i,
  /\s*[-–—_|·]\s*Twitch$/i,
];

/**
 * Strip boilerplate platform suffixes and unread notification counts from a
 * page title while leaving genuine video titles intact.
 */
export function cleanPageTitle(value, pageUrl = '') {
  let title = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!title) return '';
  if (/^https?:\/\//i.test(title)) return '';
  if (pageUrl) {
    const stripped = pageUrl.replace(/^https?:\/\//i, '').replace(/\/$/, '');
    if (title === stripped) return '';
  }
  title = title.replace(/^\(\d+\+?\)\s+/, '');
  for (const suffix of TITLE_PLATFORM_SUFFIXES) {
    const candidate = title.replace(suffix, '').trim();
    if (candidate) title = candidate;
  }
  return title;
}

const GENERIC_MEDIA_STEMS = new Set([
  'index',
  'master',
  'playlist',
  'manifest',
  'playurl',
  'videoplayback',
  'chunklist',
  'stream',
  'media',
  'video',
  'audio',
  'download',
  'file',
  'output',
]);

/**
 * Return true when a stem looks like an opaque CDN hash, UUID, numeric ID, or
 * generic playlist name rather than a human-readable title.
 */
export function isOpaqueMediaName(name) {
  const stem = stripMediaExtension(String(name ?? '').trim());
  if (!stem) return true;
  const lower = stem.toLowerCase();
  if (GENERIC_MEDIA_STEMS.has(lower)) return true;
  if (/^\d{5,}$/.test(stem)) return true;
  if (/^[0-9a-f]{12,}$/i.test(stem)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stem)) return true;
  // Long mixed alphanumeric token with no spaces or CJK characters (e.g. CDN object key).
  if (
    stem.length >= 14 &&
    !/[\s\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(stem) &&
    /[a-z]/i.test(stem) &&
    /\d/.test(stem) &&
    /^[a-z0-9._-]+$/i.test(stem)
  ) {
    return true;
  }
  return false;
}

function urlPathname(value) {
  try {
    return new URL(value).pathname.toLowerCase();
  } catch {
    return '';
  }
}

export function extensionFromUrl(value) {
  const pathname = urlPathname(value);
  const match = /\.([a-z0-9]{1,5})$/.exec(pathname);
  if (!match) return '';
  return KNOWN_MEDIA_EXTENSIONS.has(match[1]) ? `.${match[1]}` : '';
}

export function extensionForMime(value) {
  const mime = String(value ?? '').split(';')[0].trim().toLowerCase();
  return MIME_EXTENSION_MAP.get(mime) || '';
}

function guessKindFromExtension(extension) {
  if (!extension) return null;
  if (extension === 'm3u8') return 'hls';
  if (extension === 'mpd') return 'dash';
  if (SEGMENT_EXTENSIONS.has(extension)) return null;
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio';
  return null;
}

export function guessKindFromUrl(value) {
  const pathname = urlPathname(value);
  if (!pathname) return null;

  const extension = /\.([a-z0-9]{1,5})$/.exec(pathname)?.[1] || '';
  return guessKindFromExtension(extension);
}

export function guessKindFromFilename(value) {
  const name = String(value ?? '').trim().toLowerCase();
  if (!name) return null;
  const extension = /\.([a-z0-9]{1,5})$/.exec(name)?.[1] || '';
  return guessKindFromExtension(extension);
}

export function guessKindFromMime(value) {
  const mime = String(value ?? '').split(';')[0].trim().toLowerCase();
  if (!mime) return null;
  if (HLS_MIME_TYPES.has(mime)) return 'hls';
  if (DASH_MIME_TYPES.has(mime)) return 'dash';
  // MPEG-TS is usually an HLS segment, not a standalone download.
  if (mime === 'video/mp2t' || mime === 'video/iso.segment') return null;
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return null;
}

/**
 * Derive a human-meaningful base name. Page title wins, then a non-opaque
 * Content-Disposition filename or URL basename, avoiding random CDN hashes when
 * a readable name is available.
 */
export function suggestBaseName({
  pageTitle = '',
  serverFilename = '',
  url = '',
  pageUrl = '',
  fallback = 'media',
} = {}) {
  const cleanedTitle = sanitizeFilename(
    stripMediaExtension(cleanPageTitle(pageTitle, pageUrl)),
    '',
    100,
  );
  if (cleanedTitle) return cleanedTitle;

  const urlBase = basenameFromUrl(url);
  const candidates = [serverFilename, urlBase].filter(Boolean);
  for (const raw of candidates) {
    const base = sanitizeFilename(stripMediaExtension(String(raw)), '', 100);
    if (base && !isOpaqueMediaName(base)) return base;
  }

  for (const raw of candidates) {
    const base = sanitizeFilename(stripMediaExtension(String(raw)), '', 100);
    if (base) return base;
  }
  return fallback;
}

export function formatBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = n / 1024;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size >= 100 ? Math.round(size) : size.toFixed(1)} ${units[index]}`;
}

export function formatDuration(value) {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Parse `Content-Range: bytes 0-1023/2048` and return the total size. */
export function contentRangeTotal(value) {
  const match = /^bytes\s+(?:\d+-\d+|\*)\/(\d+)$/i.exec(String(value ?? '').trim());
  return match ? Number(match[1]) : null;
}

/** Parse RFC 6266/5987 Content-Disposition filename parameters. */
export function parseContentDispositionFilename(value) {
  const header = String(value ?? '');
  if (!header) return '';

  const extended = /filename\*\s*=\s*(?:utf-8|UTF-8)''([^;]+)/.exec(header);
  if (extended) {
    try {
      return decodeURIComponent(extended[1].trim());
    } catch {
      return extended[1].trim();
    }
  }

  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  return (plain?.[1] ?? plain?.[2] ?? '').trim();
}
