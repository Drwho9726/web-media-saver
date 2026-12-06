import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildBilibiliPlayurlUrl,
  extractBilibiliKey,
  isBilibiliPlayurl,
  listBilibiliQualities,
  parseBilibiliPlayurl,
  selectBilibiliTracks,
} from '../lib/bilibili.js';

const PAYLOAD = {
  code: 0,
  message: '0',
  data: {
    quality: 64,
    accept_quality: [112, 80, 64, 32, 16],
    format: 'flv720',
    timelength: 976175,
    dash: {
      duration: 976,
      video: [
        {
          id: 32,
          baseUrl: 'https://upos.example.com/upgcxcode/1-30032.m4s?token=1',
          backupUrl: ['https://backup.example.com/upgcxcode/1-30032.m4s?token=2'],
          bandwidth: 307531,
          width: 852,
          height: 480,
          codecs: 'avc1.640033',
          mimeType: 'video/mp4',
        },
        {
          id: 32,
          baseUrl: 'https://upos.example.com/upgcxcode/1-30033.m4s',
          bandwidth: 187069,
          width: 852,
          height: 480,
          codecs: 'hvc1.1.6.L120.90',
          mimeType: 'video/mp4',
        },
        {
          id: 16,
          baseUrl: 'https://upos.example.com/upgcxcode/1-30016.m4s',
          bandwidth: 206180,
          width: 640,
          height: 360,
          codecs: 'avc1.640033',
          mimeType: 'video/mp4',
        },
      ],
      audio: [
        {
          id: 30280,
          baseUrl: 'https://upos.example.com/upgcxcode/audio-30280.m4s',
          bandwidth: 139669,
          codecs: 'mp4a.40.2',
          mimeType: 'audio/mp4',
        },
        {
          id: 30216,
          baseUrl: 'https://upos.example.com/upgcxcode/audio-30216.m4s',
          bandwidth: 65734,
          codecs: 'mp4a.40.2',
          mimeType: 'audio/mp4',
        },
      ],
    },
  },
};

test('isBilibiliPlayurl recognizes UGC and PGC playurl endpoints only', () => {
  assert.equal(isBilibiliPlayurl('https://api.bilibili.com/x/player/wbi/playurl?cid=1&bvid=BV1'), true);
  assert.equal(isBilibiliPlayurl('https://api.bilibili.com/x/player/playurl?cid=1'), true);
  assert.equal(isBilibiliPlayurl('https://api.bilibili.com/pgc/player/web/playurl?ep_id=1'), true);
  assert.equal(isBilibiliPlayurl('https://api.bilibili.com/x/web-interface/view?bvid=BV1'), false);
  assert.equal(isBilibiliPlayurl('https://evilbilibili.com/x/player/playurl?cid=1'), false);
  assert.equal(isBilibiliPlayurl('not a url'), false);
});

test('extractBilibiliKey reads bvid, cid, ep_id and part', () => {
  assert.deepEqual(
    extractBilibiliKey('https://api.bilibili.com/x/player/wbi/playurl?cid=42&bvid=BV1x&p=2'),
    { bvid: 'BV1x', cid: '42', epId: '', avid: '', part: '2', key: '42' },
  );
});

test('parseBilibiliPlayurl normalizes DASH tracks and backups', () => {
  const parsed = parseBilibiliPlayurl(PAYLOAD);
  assert.equal(parsed.mode, 'dash');
  assert.equal(parsed.videos.length, 3);
  assert.equal(parsed.audios.length, 2);
  assert.equal(parsed.videos[0].height, 480);
  assert.equal(parsed.videos[0].backupUrls.length, 1);
  assert.equal(parsed.videos[0].mimeType, 'video/mp4');
  assert.equal(parsed.duration, 976);
  assert.deepEqual(parsed.acceptQuality, [112, 80, 64, 32, 16]);
});

test('buildBilibiliPlayurlUrl asks for the highest entitled quality via the legacy endpoint', () => {
  const built = buildBilibiliPlayurlUrl(
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1x&cid=42&qn=64&w_rid=old&wts=1',
  );
  const url = new URL(built);
  assert.equal(url.pathname, '/x/player/playurl');
  assert.equal(url.searchParams.get('bvid'), 'BV1x');
  assert.equal(url.searchParams.get('cid'), '42');
  assert.equal(url.searchParams.get('qn'), '127');
  assert.equal(url.searchParams.get('fnval'), '4048');
  assert.equal(url.searchParams.get('fnver'), '0');
  assert.equal(url.searchParams.get('fourk'), '1');
  assert.equal(url.searchParams.has('w_rid'), false);
  const pgc = new URL(
    buildBilibiliPlayurlUrl('https://api.bilibili.com/pgc/player/web/playurl?ep_id=99'),
  );
  assert.equal(pgc.pathname, '/pgc/player/web/playurl');
  assert.equal(pgc.searchParams.get('ep_id'), '99');
});

test('selectBilibiliTracks prefers highest resolution, then AVC, then bandwidth', () => {
  const parsed = parseBilibiliPlayurl(PAYLOAD);
  const selected = selectBilibiliTracks(parsed);
  assert.equal(selected.video.height, 480);
  assert.equal(selected.video.codecs, 'avc1.640033');
  assert.equal(selected.audio.bandwidth, 139669);
  assert.equal(selected.height, 480);
});

test('selectBilibiliTracks respects maxHeight and falls back to the lowest available', () => {
  const parsed = parseBilibiliPlayurl(PAYLOAD);
  assert.equal(selectBilibiliTracks(parsed, 360).video.height, 360);
  assert.equal(selectBilibiliTracks(parsed, 240).video.height, 360);
});

test('listBilibiliQualities exposes only real returned tracks, with dimensions and bitrate', () => {
  const parsed = parseBilibiliPlayurl(PAYLOAD);
  const qualities = listBilibiliQualities(parsed);
  assert.equal(qualities.length, 2);
  assert.equal(qualities[0].qualityId, 32);
  assert.equal(qualities[0].width, 852);
  assert.equal(qualities[0].height, 480);
  assert.equal(qualities[0].bandwidth, 307531);
  assert.match(qualities[0].label, /480P/);
  assert.match(qualities[0].label, /852×480/);
  assert.match(qualities[0].label, /H\.264/);
  assert.doesNotMatch(qualities[0].label, /1080/);
  assert.equal(qualities[1].height, 360);
});

test('selectBilibiliTracks downloads the exact requested quality', () => {
  const parsed = parseBilibiliPlayurl(PAYLOAD);
  const selected = selectBilibiliTracks(parsed, 0, 16);
  assert.equal(selected.video.id, 16);
  assert.equal(selected.video.height, 360);
  assert.equal(selected.qualityId, 16);
  assert.throws(
    () => selectBilibiliTracks(parsed, 0, 80),
    /not available with the current account\/session/,
  );
});

test('parseBilibiliPlayurl rejects API errors and empty responses', () => {
  assert.throws(
    () => parseBilibiliPlayurl({ code: -404, message: '啥都木有' }),
    /Bilibili playurl error -404/,
  );
  assert.throws(() => parseBilibiliPlayurl({ code: 0, data: {} }), /neither DASH nor durl/);
  assert.throws(() => parseBilibiliPlayurl(null), /invalid playurl/);
});

test('selectBilibiliTracks handles single-segment durl', () => {
  const parsed = parseBilibiliPlayurl({
    code: 0,
    data: { timelength: 10000, durl: [{ url: 'https://cdn.example.com/video.flv', length: 1000 }] },
  });
  assert.equal(parsed.mode, 'durl');
  const selected = selectBilibiliTracks(parsed);
  assert.equal(selected.mode, 'durl');
  assert.equal(selected.segment.url, 'https://cdn.example.com/video.flv');
});

test('selectBilibiliTracks refuses multi-segment durl', () => {
  const parsed = parseBilibiliPlayurl({
    code: 0,
    data: { durl: [{ url: 'https://cdn.example.com/a.flv' }, { url: 'https://cdn.example.com/b.flv' }] },
  });
  assert.throws(() => selectBilibiliTracks(parsed), /multi-segment durl/);
});
