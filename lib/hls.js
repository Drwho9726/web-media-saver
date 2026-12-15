/**
 * Minimal HLS (RFC 8216) playlist parser for VOD playlists.
 *
 * Scope:
 *  - master playlists -> variants (bandwidth / resolution) and alternate
 *    audio renditions (EXT-X-MEDIA)
 *  - media playlists -> segments, byte ranges, EXT-X-MAP, AES-128 keys
 *  - refuses SAMPLE-AES, FairPlay/Widevine key formats and other DRM
 *
 * Not implemented: LL-HLS partial segments, I-frame playlists, DASH, live
 * recording. See docs/SCOPE.md.
 */

const HLS_PLAYLIST_TAG = /^#EXTM3U\s*$/i;

export function parseAttributes(input) {
  const attributes = {};
  let index = 0;
  const text = String(input ?? '');

  while (index < text.length) {
    while (text[index] === ',' || text[index] === ' ') index += 1;
    if (index >= text.length) break;

    const equals = text.indexOf('=', index);
    if (equals === -1) break;
    const key = text.slice(index, equals).trim();
    index = equals + 1;

    let value = '';
    if (text[index] === '"') {
      index += 1;
      while (index < text.length && text[index] !== '"') {
        value += text[index];
        index += 1;
      }
      index += 1;
    } else {
      let end = text.indexOf(',', index);
      if (end === -1) end = text.length;
      value = text.slice(index, end).trim();
      index = end;
    }

    if (key) attributes[key] = value;
    if (text[index] === ',') index += 1;
  }

  return attributes;
}

export function resolveUrl(uri, baseUrl) {
  const raw = String(uri ?? '').trim();
  if (!raw) return '';
  try {
    return new URL(raw, baseUrl).href;
  } catch {
    return raw;
  }
}

export function detectPlaylistType(text) {
  const content = stripBom(text);
  if (!HLS_PLAYLIST_TAG.test(firstMeaningfulLine(content))) return null;
  if (/^#EXT-X-STREAM-INF:/m.test(content)) return 'master';
  if (
    /^#EXTINF:/m.test(content) ||
    /^#EXT-X-TARGETDURATION:/m.test(content) ||
    /^#EXT-X-PART(?:-INF)?:/m.test(content)
  ) {
    return 'media';
  }
  return null;
}

export function isMasterPlaylist(text) {
  return detectPlaylistType(text) === 'master';
}

export function isMediaPlaylist(text) {
  return detectPlaylistType(text) === 'media';
}

/**
 * @returns {{variants: Array<{url:string,bandwidth:number,averageBandwidth:number,
 *   width:number|null,height:number|null,codecs:string,frameRate:number|null,attrs:object}>}}
 */
export function parseMasterPlaylist(text, baseUrl) {
  const lines = stripBom(text).split(/\r?\n/);
  const variants = [];
  const media = [];
  let pendingAttributes = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      media.push({
        type: String(attrs.TYPE || '').toUpperCase(),
        groupId: attrs['GROUP-ID'] || '',
        name: attrs.NAME || '',
        language: attrs.LANGUAGE || '',
        default: String(attrs.DEFAULT || '').toUpperCase() === 'YES',
        autoselect: String(attrs.AUTOSELECT || '').toUpperCase() === 'YES',
        channels: attrs.CHANNELS || '',
        characteristics: attrs.CHARACTERISTICS || '',
        uri: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : '',
        attrs,
      });
      continue;
    }
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      pendingAttributes = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      continue;
    }
    if (line.startsWith('#') || !pendingAttributes) continue;

    const resolution = /^(\d+)x(\d+)$/i.exec(pendingAttributes.RESOLUTION || '');
    variants.push({
      url: resolveUrl(line, baseUrl),
      bandwidth: toFiniteInt(pendingAttributes.BANDWIDTH),
      averageBandwidth: toFiniteInt(pendingAttributes['AVERAGE-BANDWIDTH']),
      width: resolution ? Number(resolution[1]) : null,
      height: resolution ? Number(resolution[2]) : null,
      codecs: pendingAttributes.CODECS || '',
      frameRate: Number(pendingAttributes['FRAME-RATE']) || null,
      audioGroup: pendingAttributes.AUDIO || '',
      attrs: pendingAttributes,
    });
    pendingAttributes = null;
  }

  return { variants, media };
}

/**
 * Pick an alternate audio rendition for a variant. YouTube HLS marks every
 * language as AUTOSELECT=YES and leaves DEFAULT=NO, so prefer the rendition
 * explicitly named "original" before falling back to DEFAULT/AUTOSELECT.
 */
export function pickAudioRendition(media, groupId = '') {
  const candidates = (media || []).filter(
    (item) => item.type === 'AUDIO' && item.uri,
  );
  if (!candidates.length) return null;
  const grouped = groupId
    ? candidates.filter((item) => item.groupId === groupId)
    : candidates;
  const scoped = grouped.length ? grouped : candidates;
  const nonDescriptive = scoped.filter(
    (item) => !/describes-video/i.test(item.characteristics || ''),
  );
  const pool = nonDescriptive.length ? nonDescriptive : scoped;
  return (
    pool.find((item) => /original/i.test(item.name || '')) ||
    pool.find((item) => item.default) ||
    pool.find((item) => /^en(?:-|$)/i.test(item.language || '')) ||
    pool.find((item) => item.autoselect) ||
    pool[0]
  );
}

/**
 * @returns {{
 *   mediaSequence:number,targetDuration:number,endList:boolean,live:boolean,
 *   totalDuration:number,segments:Array<object>,initSegment:object|null,
 *   hasMap:boolean,encrypted:boolean,keyMethods:string[],
 *   unsupportedEncryption:string[],warnings:string[]
 * }}
 */
export function parseMediaPlaylist(text, baseUrl) {
  const content = stripBom(text);
  const lines = content.split(/\r?\n/);
  const segments = [];
  const warnings = [];
  const keyMethods = new Set();
  const unsupported = new Set();

  let mediaSequence = 0;
  let targetDuration = 0;
  let endList = false;
  let currentKey = null;
  let currentMap = null;
  let pendingDuration = null;
  let pendingRange = null;
  let pendingGap = false;
  let pendingDiscontinuity = false;
  let pendingParts = [];
  let previousRangeEnd = 0;
  let sequenceIndex = 0;
  let totalDuration = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = toFiniteInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length));
      continue;
    }
    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      targetDuration = Number(line.slice('#EXT-X-TARGETDURATION:'.length)) || 0;
      continue;
    }
    if (line === '#EXT-X-ENDLIST') {
      endList = true;
      continue;
    }
    if (line === '#EXT-X-DISCONTINUITY') {
      pendingDiscontinuity = true;
      continue;
    }
    if (line === '#EXT-X-GAP') {
      pendingGap = true;
      continue;
    }
    if (line.startsWith('#EXT-X-PART:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-PART:'.length));
      if (attrs.URI) {
        const partRange = attrs.BYTERANGE
          ? parseByteRange(attrs.BYTERANGE, previousRangeEnd)
          : null;
        if (partRange) {
          previousRangeEnd = partRange.offset + partRange.length;
        } else {
          previousRangeEnd = 0;
        }
        pendingParts.push({
          url: resolveUrl(attrs.URI, baseUrl),
          duration: Number.parseFloat(attrs.DURATION) || 0,
          byterange: partRange,
          key: currentKey,
          map: currentMap,
          discontinuity: pendingDiscontinuity,
          gap: String(attrs.GAP || '').toUpperCase() === 'YES',
          isPart: true,
        });
        pendingGap = false;
        pendingDiscontinuity = false;
      }
      continue;
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      const method = String(attrs.METHOD || '').toUpperCase();
      if (!method || method === 'NONE') {
        currentKey = null;
      } else {
        currentKey = {
          method,
          uri: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : '',
          ivHex: attrs.IV || '',
          keyFormat: attrs.KEYFORMAT || 'identity',
        };
      }
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      currentMap = {
        url: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : '',
        byterange: attrs.BYTERANGE ? parseByteRange(attrs.BYTERANGE, 0) : null,
        key: currentKey,
      };
      continue;
    }
    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = parseByteRange(line.slice('#EXT-X-BYTERANGE:'.length), previousRangeEnd);
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      pendingDuration = Number.parseFloat(line.slice('#EXTINF:'.length)) || 0;
      continue;
    }
    if (line.startsWith('#')) continue;

    // URI line supersedes any partial segments queued for this full segment.
    pendingParts = [];
    const segment = {
      url: resolveUrl(line, baseUrl),
      duration: pendingDuration ?? 0,
      sequence: mediaSequence + sequenceIndex,
      byterange: pendingRange,
      key: currentKey,
      map: currentMap,
      discontinuity: pendingDiscontinuity,
      gap: pendingGap,
    };

    if (segment.byterange) {
      previousRangeEnd = segment.byterange.offset + segment.byterange.length;
    } else {
      previousRangeEnd = 0;
    }
    if (segment.key) noteKey(segment.key);
    if (segment.map?.key) noteKey(segment.map.key);

    segments.push(segment);
    totalDuration += segment.duration;
    sequenceIndex += 1;
    pendingDuration = null;
    pendingRange = null;
    pendingGap = false;
    pendingDiscontinuity = false;
  }

  if (pendingParts.length && (!endList || !segments.length)) {
    for (const part of pendingParts) {
      const segment = {
        ...part,
        sequence: mediaSequence + sequenceIndex,
      };
      if (segment.key) noteKey(segment.key);
      if (segment.map?.key) noteKey(segment.map.key);
      segments.push(segment);
      totalDuration += segment.duration;
      sequenceIndex += 1;
    }
  }

  if (!segments.length) warnings.push('Playlist contains no media segments.');
  if (!endList) warnings.push('Playlist has no EXT-X-ENDLIST (live or event stream).');
  if (segments.some((segment) => segment.isPart)) {
    warnings.push('Playlist includes LL-HLS partial segments.');
  }
  if (segments.some((segment) => segment.gap)) warnings.push('Playlist contains gaps.');

  return {
    mediaSequence,
    targetDuration,
    endList,
    live: !endList,
    totalDuration,
    segments,
    initSegment: segments.find((segment) => segment.map)?.map || null,
    hasMap: segments.some((segment) => segment.map),
    encrypted: keyMethods.size > 0,
    keyMethods: [...keyMethods],
    unsupportedEncryption: [...unsupported],
    warnings,
  };

  function noteKey(key) {
    keyMethods.add(key.method);
    const keyFormat = key.keyFormat && key.keyFormat !== 'identity' ? key.keyFormat : '';
    if (key.method !== 'AES-128' || keyFormat) {
      unsupported.add(`${key.method}${keyFormat ? ` (${keyFormat})` : ''}`);
    }
  }
}

export function parseByteRange(value, previousEnd = 0) {
  const match = /^(\d+)(?:@(\d+))?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const length = Number(match[1]);
  const offset = match[2] === undefined ? previousEnd : Number(match[2]);
  if (!Number.isSafeInteger(length) || !Number.isSafeInteger(offset)) return null;
  if (length <= 0 || offset < 0) return null;
  return { length, offset };
}

export function parseIvHex(value) {
  const hex = String(value ?? '').replace(/^0x/i, '');
  if (!hex || !/^[0-9a-f]+$/i.test(hex) || hex.length > 32) return null;
  const padded = hex.padStart(32, '0');
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** Default IV for AES-128: the segment sequence number as a 128-bit integer. */
export function sequenceToIv(sequence) {
  let value = BigInt(Math.max(0, Math.trunc(Number(sequence) || 0)));
  const bytes = new Uint8Array(16);
  for (let i = 15; i >= 0; i -= 1) {
    bytes[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return bytes;
}

/**
 * Pick the highest-bandwidth variant, optionally capped by height.
 * If the cap excludes every variant, pick the lowest-bandwidth one instead
 * (closest to the requested cap from above).
 */
export function pickVariant(variants, maxHeight = 0) {
  const usable = (variants || []).filter((variant) => variant && variant.url);
  if (!usable.length) return null;

  // Resolution first, then the real bitrate. Codec preference is a UI choice
  // for the explicit quality selector; the default maximizes actual quality.
  const score = (variant) =>
    (Number(variant.height) || 0) * 1e15 +
    (Number(variant.width) || 0) * 1e12 +
    (Number(variant.bandwidth) || Number(variant.averageBandwidth) || 0);

  if (Number(maxHeight) > 0) {
    const capped = usable.filter(
      (variant) => Number(variant.height) > 0 && Number(variant.height) <= Number(maxHeight),
    );
    if (capped.length) return capped.slice().sort((a, b) => score(b) - score(a))[0];
    return usable.slice().sort((a, b) => score(a) - score(b))[0];
  }

  return usable.slice().sort((a, b) => score(b) - score(a))[0];
}

export function variantKey(variant) {
  if (!variant) return '';
  const parts = [
    Number(variant.width) || 0,
    Number(variant.height) || 0,
    Number(variant.bandwidth) || 0,
    variant.codecs || '',
  ];
  if (variant.frameRate) parts.push(`fps=${variant.frameRate}`);
  if (variant.audioGroup) parts.push(`ag=${variant.audioGroup}`);
  return parts.join('|');
}

export function describeVariant(variant) {
  if (!variant) return '';
  const parts = [];
  if (variant.height) parts.push(`${variant.height}p`);
  const bandwidth = Number(variant.bandwidth) || Number(variant.averageBandwidth) || 0;
  if (bandwidth) parts.push(`${(bandwidth / 1_000_000).toFixed(1)} Mbps`);
  if (variant.codecs) parts.push(variant.codecs);
  return parts.join(' · ') || 'variant';
}

function stripBom(text) {
  return String(text ?? '').replace(/^\uFEFF/, '');
}

function firstMeaningfulLine(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

function toFiniteInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : 0;
}
