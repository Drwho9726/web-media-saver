import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildBilibiliWbiPlayurlUrl,
  buildMixinKey,
  extractWbiKeys,
  signedWbiQuery,
} from '../lib/wbi.js';

const NAV = {
  code: 0,
  data: {
    wbi_img: {
      img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
      sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
    },
  },
};

test('extractWbiKeys reads the key filenames from nav', () => {
  assert.deepEqual(extractWbiKeys(NAV), {
    imgKey: '7cd084941338484aae1ad9425b84077c',
    subKey: '4932caff0ff746eab6f01bf08b70ac45',
  });
  assert.equal(extractWbiKeys({ data: {} }), null);
});

test('buildMixinKey follows the public 64-entry permutation table', () => {
  const { imgKey, subKey } = extractWbiKeys(NAV);
  const key = buildMixinKey(imgKey, subKey);
  assert.equal(key.length, 32);
  assert.match(key, /^[0-9a-f]+$/);
});

test('signedWbiQuery is deterministic for a fixed timestamp', () => {
  const { imgKey, subKey } = extractWbiKeys(NAV);
  const mixinKey = buildMixinKey(imgKey, subKey);
  const query = signedWbiQuery({ cid: '42', bvid: 'BV1x', qn: '127' }, mixinKey, 1700000000);
  assert.match(query, /(?:^|&)bvid=BV1x(?:&|$)/);
  assert.match(query, /(?:^|&)cid=42(?:&|$)/);
  assert.match(query, /(?:^|&)qn=127(?:&|$)/);
  assert.match(query, /(?:^|&)wts=1700000000(?:&|$)/);
  assert.match(query, /&w_rid=[0-9a-f]{32}$/);
  assert.equal(
    query,
    signedWbiQuery({ cid: '42', bvid: 'BV1x', qn: '127' }, mixinKey, 1700000000),
  );
});

test('buildBilibiliWbiPlayurlUrl builds a signed wbi playurl request', () => {
  const { imgKey, subKey } = extractWbiKeys(NAV);
  const url = new URL(
    buildBilibiliWbiPlayurlUrl(
      'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1x&cid=42&qn=64',
      imgKey,
      subKey,
      { now: 1700000000 },
    ),
  );
  assert.equal(url.pathname, '/x/player/wbi/playurl');
  assert.equal(url.searchParams.get('bvid'), 'BV1x');
  assert.equal(url.searchParams.get('cid'), '42');
  assert.equal(url.searchParams.get('qn'), '127');
  assert.equal(url.searchParams.get('fnval'), '4048');
  assert.equal(url.searchParams.get('fourk'), '1');
  assert.equal(url.searchParams.get('wts'), '1700000000');
  assert.match(url.searchParams.get('w_rid') || '', /^[0-9a-f]{32}$/);
});

test('PGC sources are left to the legacy/page-context fallback', () => {
  const { imgKey, subKey } = extractWbiKeys(NAV);
  assert.equal(
    buildBilibiliWbiPlayurlUrl(
      'https://api.bilibili.com/pgc/player/web/playurl?ep_id=1',
      imgKey,
      subKey,
    ),
    null,
  );
});
