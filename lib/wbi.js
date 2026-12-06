/**
 * Bilibili WBI request signing.
 *
 * Public algorithm documented by the bilibili-API-collect community:
 *  - fetch /x/web-interface/nav with the browser session
 *  - take the img/sub keys from wbi_img URLs
 *  - mix them with the public permutation table
 *  - sort + URL-encode the parameters, add wts, and append w_rid = md5(query + key)
 *
 * This is a request checksum for the user's own session, not a DRM/access-control
 * bypass. No `try_look`/`high_quality` bypass parameters are used.
 */

import { md5 } from './md5.js';

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

export function extractWbiKeys(payload) {
  const image = payload?.data?.wbi_img || payload?.wbi_img;
  const imgUrl = image?.img_url;
  const subUrl = image?.sub_url;
  if (typeof imgUrl !== 'string' || typeof subUrl !== 'string') return null;
  const imgKey = filenameKey(imgUrl);
  const subKey = filenameKey(subUrl);
  if (!imgKey || !subKey) return null;
  return { imgKey, subKey };
}

export function buildMixinKey(imgKey, subKey) {
  const raw = `${imgKey}${subKey}`;
  if (raw.length < 64) return '';
  return MIXIN_KEY_ENC_TAB.map((index) => raw[index]).join('').slice(0, 32);
}

export function signedWbiQuery(params, mixinKey, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!mixinKey) throw new Error('Missing Bilibili WBI mixin key.');
  const values = { ...params, wts: String(nowSeconds) };
  const query = Object.keys(values)
    .sort()
    .map((key) => {
      const value = encodeURIComponent(String(values[key])).replace(
        /[!'()*]/g,
        (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
      );
      return `${encodeURIComponent(key)}=${value}`;
    })
    .join('&');
  const wRid = md5(`${query}${mixinKey}`);
  return `${query}&w_rid=${wRid}`;
}

export function buildBilibiliWbiPlayurlUrl(
  sourceUrl,
  imgKey,
  subKey,
  { qn = 127, now } = {},
) {
  let source;
  try {
    source = new URL(sourceUrl);
  } catch {
    return null;
  }
  // PGC/bangumi uses a different endpoint; legacy playurl + page-context fetch
  // remains the fallback for those.
  if (source.pathname.includes('/pgc/')) return null;

  const mixinKey = buildMixinKey(imgKey, subKey);
  if (!mixinKey) return null;

  const params = {
    qn: String(qn),
    fnval: '4048',
    fnver: '0',
    fourk: '1',
  };
  for (const key of ['bvid', 'avid', 'cid', 'season_id', 'p']) {
    const value = source.searchParams.get(key);
    if (value) params[key] = value;
  }
  if (!params.cid && !params.ep_id) return null;

  const query = signedWbiQuery(params, mixinKey, now);
  return `${source.origin}/x/player/wbi/playurl?${query}`;
}

function filenameKey(url) {
  try {
    const pathname = new URL(url).pathname;
    const name = pathname.slice(pathname.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return dot === -1 ? name : name.slice(0, dot);
  } catch {
    return '';
  }
}
