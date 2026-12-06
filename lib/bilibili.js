/**
 * Bilibili playurl JSON adapter.
 *
 * Bilibili UGC videos are not served as .m3u8/.mpd. The page requests
 * `api.bilibili.com/.../playurl`, which returns a JSON document with separate
 * DASH video/audio base URLs. This module parses that payload and selects a
 * compatible video + audio pair. Pure functions only; no chrome.* or fetch.
 */

const CODEC_RANK = [
  [/^avc[1-9]/i, 40],
  [/^hvc[1-9]/i, 30],
  [/^hev[1-9]/i, 30],
  [/^av01/i, 20],
  [/^vp0?[89]/i, 10],
  [/^vp8/i, 10],
];

export function isBilibiliPlayurl(value) {
  try {
    const url = new URL(value);
    if (!/(^|\.)bilibili\.com$/i.test(url.hostname)) return false;
    return (
      /^\/(?:x\/player\/(?:wbi\/)?playurl|pgc\/player\/web\/playurl)\/?$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function extractBilibiliKey(value) {
  try {
    const url = new URL(value);
    const query = url.searchParams;
    return {
      bvid: query.get('bvid') || '',
      cid: query.get('cid') || '',
      epId: query.get('ep_id') || '',
      avid: query.get('avid') || '',
      part: query.get('p') || '',
      key:
        query.get('cid') ||
        query.get('ep_id') ||
        query.get('bvid') ||
        query.get('avid') ||
        url.href,
    };
  } catch {
    return { bvid: '', cid: '', epId: '', avid: '', part: '', key: String(value) };
  }
}

/**
 * Build a legacy playurl request that asks for the highest quality the current
 * browser session is entitled to. Bilibili caps guests at 480p; logged-in users
 * get 720p/1080p and VIP accounts may get higher. No try_look/high_quality
 * bypass parameters are used.
 */
export function buildBilibiliPlayurlUrl(sourceUrl, qn = 127) {
  let source;
  try {
    source = new URL(sourceUrl);
  } catch {
    return sourceUrl;
  }
  const isPgc = source.pathname.includes('/pgc/');
  const target = new URL(
    isPgc ? '/pgc/player/web/playurl' : '/x/player/playurl',
    source.origin,
  );
  for (const key of ['bvid', 'avid', 'cid', 'ep_id', 'season_id', 'p']) {
    const value = source.searchParams.get(key);
    if (value) target.searchParams.set(key, value);
  }
  target.searchParams.set('qn', String(qn));
  target.searchParams.set('fnval', '4048');
  target.searchParams.set('fnver', '0');
  target.searchParams.set('fourk', '1');
  return target.href;
}

export function parseBilibiliPlayurl(payload, baseUrl = "") {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Bilibili returned an invalid playurl response.');
  }
  if (Number(payload.code) !== 0) {
    const message = payload.message || payload.msg || 'unknown error';
    throw new Error(`Bilibili playurl error ${payload.code}: ${message}`);
  }
  const data = payload.data || {};
  const dash = data.dash;

  if (dash) {
    const videos = (Array.isArray(dash.video) ? dash.video : [])
      .map((track) => normalizeTrack(track, baseUrl))
      .filter((track) => track.url);
    const audios = (Array.isArray(dash.audio) ? dash.audio : [])
      .map((track) => normalizeTrack(track, baseUrl))
      .filter((track) => track.url);
    if (!videos.length) {
      throw new Error('Bilibili DASH response contains no video track.');
    }
    return {
      mode: 'dash',
      videos,
      audios,
      duration: Number(dash.duration) || Number(data.timelength) / 1000 || 0,
      quality: Number(data.quality) || 0,
      acceptQuality: Array.isArray(data.accept_quality)
        ? data.accept_quality.map(Number).filter((value) => Number.isFinite(value))
        : [],
      format: data.format || '',
    };
  }

  if (Array.isArray(data.durl) && data.durl.length) {
    return {
      mode: 'durl',
      segments: data.durl
        .map((segment) => ({
          url: absolutize(segment.url || "", baseUrl),
          length: Number(segment.length) || 0,
        }))
        .filter((segment) => segment.url),
      duration: Number(data.timelength) / 1000 || 0,
      quality: Number(data.quality) || 0,
      format: data.format || '',
    };
  }

  throw new Error('Bilibili response has neither DASH nor durl tracks.');
}

const QUALITY_NAMES = new Map([
  [127, '8K'],
  [126, 'Dolby Vision'],
  [125, 'HDR'],
  [120, '4K'],
  [116, '1080P60'],
  [112, '1080P+'],
  [80, '1080P'],
  [74, '720P60'],
  [64, '720P'],
  [32, '480P'],
  [16, '360P'],
]);

/**
 * List the video qualities that are actually present in a playurl response.
 *
 * This deliberately does NOT use `accept_quality`: that field lists qualities
 * the account may request, not tracks Bilibili returned. Every option here has
 * a real width/height/bitrate/codec from `dash.video`.
 */
export function listBilibiliQualities(playurl) {
  if (!playurl || playurl.mode !== 'dash') return [];
  const groups = new Map();
  for (const track of playurl.videos || []) {
    if (!track?.url) continue;
    const key = track.id
      ? `id:${track.id}`
      : `${track.width}x${track.height}:${track.bandwidth || 0}`;
    const current = groups.get(key);
    if (!current || compareVideo(track, current) < 0) groups.set(key, track);
  }

  return [...groups.values()]
    .sort(compareVideo)
    .map((track) => {
      const name = QUALITY_NAMES.get(Number(track.id)) || (track.height ? `${track.height}P` : 'Video');
      const resolution =
        track.width && track.height ? `${track.width}×${track.height}` : track.height ? `${track.height}p` : '';
      const bitrate = track.bandwidth ? `${formatBitrate(track.bandwidth)}` : '';
      const codec = shortCodec(track.codecs);
      return {
        qualityId: Number(track.id) || 0,
        width: Number(track.width) || 0,
        height: Number(track.height) || 0,
        bandwidth: Number(track.bandwidth) || 0,
        codecs: track.codecs || '',
        name,
        label: [name, resolution, bitrate, codec].filter(Boolean).join(' · '),
      };
    });
}

export function selectBilibiliTracks(playurl, maxHeight = 0, qualityId = 0) {
  if (playurl?.mode === 'durl') {
    if (!playurl.segments.length) throw new Error('Bilibili durl response has no segments.');
    if (playurl.segments.length > 1) {
      throw new Error(
        'This Bilibili video uses multi-segment durl instead of DASH; it is not supported yet.',
      );
    }
    return { mode: 'durl', video: null, audio: null, segment: playurl.segments[0] };
  }

  const videos = (playurl?.videos || []).slice().sort(compareVideo);
  if (!videos.length) throw new Error('Bilibili response contains no selectable video track.');

  let video = videos[0];
  const wantedQuality = Number(qualityId) || 0;
  if (wantedQuality > 0) {
    const exact = videos.filter((track) => Number(track.id) === wantedQuality);
    if (!exact.length) {
      throw new Error(
        'The selected Bilibili quality is not available with the current account/session. Reopen the panel and pick an available track.',
      );
    }
    // Same quality id can exist as AVC/HEVC/AV1; compareVideo prefers AVC.
    video = exact[0];
  } else if (Number(maxHeight) > 0) {
    const capped = videos.filter(
      (track) => Number(track.height) > 0 && Number(track.height) <= Number(maxHeight),
    );
    if (capped.length) {
      video = capped[0];
    } else {
      const lowestHeight = Math.min(
        ...videos.map((track) => Number(track.height) || Number.MAX_SAFE_INTEGER),
      );
      video =
        videos
          .filter((track) => Number(track.height) === lowestHeight)
          .sort(compareVideo)[0] || videos[videos.length - 1];
    }
  }

  const audio = (playurl?.audios || [])
    .slice()
    .sort((a, b) => (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0))[0] || null;

  return {
    mode: 'dash',
    video,
    audio,
    muxed: false,
    audioOnly: !video && Boolean(audio),
    width: Number(video?.width) || 0,
    height: Number(video?.height) || 0,
    qualityId: Number(video?.id) || 0,
  };
}

function normalizeTrack(track, baseUrl) {
  const url = absolutize(track.baseUrl || track.base_url || '', baseUrl);
  const backup = track.backupUrl || track.backup_url || [];
  const backupUrls = (Array.isArray(backup) ? backup : [backup])
    .map((candidate) => absolutize(candidate, baseUrl))
    .filter((candidate) => candidate && candidate !== url);
  return {
    id: Number(track.id) || 0,
    url,
    backupUrls,
    bandwidth: Number(track.bandwidth) || 0,
    width: Number(track.width) || 0,
    height: Number(track.height) || 0,
    codecs: track.codecs || '',
    mimeType: track.mimeType || track.mime_type || 'video/mp4',
    segmentBase: track.segmentBase || track.segment_base || null,
  };
}

function absolutize(value, baseUrl) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(raw, baseUrl || undefined).href;
  } catch {
    return raw;
  }
}

function codecRank(codecs) {
  const value = String(codecs || '');
  for (const [pattern, rank] of CODEC_RANK) {
    if (pattern.test(value)) return rank;
  }
  return 0;
}

function shortCodec(codecs) {
  const value = String(codecs || '').toLowerCase();
  if (/^avc|^h264/.test(value)) return 'H.264';
  if (/^hvc|^hev|^h265/.test(value)) return 'H.265';
  if (/^av01/.test(value)) return 'AV1';
  if (/^vp0?9/.test(value)) return 'VP9';
  if (/^vp8/.test(value)) return 'VP8';
  return value.split('.')[0].toUpperCase() || '';
}

function formatBitrate(bits) {
  const value = Number(bits) || 0;
  if (!value) return '';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(value / 1000)} kbps`;
}

function compareVideo(a, b) {
  return (
    (Number(b.height) || 0) - (Number(a.height) || 0) ||
    codecRank(b.codecs) - codecRank(a.codecs) ||
    (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0)
  );
}
