import assert from 'node:assert/strict';
import test from 'node:test';

import {
  describeVariant,
  parseAttributes,
  parseByteRange,
  parseIvHex,
  parseMasterPlaylist,
  parseMediaPlaylist,
  pickAudioRendition,
  pickVariant,
  sequenceToIv,
  variantKey,
} from '../lib/hls.js';

const MASTER = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2800000,AVERAGE-BANDWIDTH=2500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
high/index.m3u8
`;

const MEDIA = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:42
#EXTINF:9.5,
seg-42.ts
#EXTINF:9.0,
seg-43.ts
#EXT-X-ENDLIST
`;

test('parseAttributes handles quoted commas and unquoted values', () => {
  const attrs = parseAttributes(
    'BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2",NAME="Main"',
  );
  assert.equal(attrs.BANDWIDTH, '800000');
  assert.equal(attrs.RESOLUTION, '640x360');
  assert.equal(attrs.CODECS, 'avc1.4d401e,mp4a.40.2');
  assert.equal(attrs.NAME, 'Main');
});

test('parseMasterPlaylist resolves variants and metadata', () => {
  const { variants } = parseMasterPlaylist(MASTER, 'https://cdn.example.com/hls/master.m3u8');
  assert.equal(variants.length, 2);
  assert.equal(variants[0].url, 'https://cdn.example.com/hls/low/index.m3u8');
  assert.equal(variants[0].height, 360);
  assert.equal(variants[1].width, 1920);
  assert.equal(variants[1].bandwidth, 2800000);
  assert.equal(variants[1].averageBandwidth, 2500000);
  assert.match(describeVariant(variants[1]), /1080p/);
});

test('parseMasterPlaylist and pickAudioRendition expose alternate audio', () => {
  const text = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Audio Description",LANGUAGE="en",DEFAULT=YES,CHARACTERISTICS="public.accessibility.describes-video",URI="audio/desc.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Music",LANGUAGE="und",URI="audio/music.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,CODECS="vp09.00.10.08,opus",AUDIO="aud"
video/index.m3u8
`;
  const parsed = parseMasterPlaylist(text, 'https://cdn.example.com/master.m3u8');
  assert.equal(parsed.media.length, 3);
  assert.equal(parsed.media[0].default, true);
  assert.equal(parsed.media[2].uri, 'https://cdn.example.com/audio/music.m3u8');
  assert.equal(parsed.variants[0].audioGroup, 'aud');
  const rendition = pickAudioRendition(parsed.media, parsed.variants[0].audioGroup);
  assert.equal(rendition.name, 'Music');
  assert.equal(rendition.uri, 'https://cdn.example.com/audio/music.m3u8');
  assert.equal(
    variantKey(parsed.variants[0]),
    '1920|1080|3000000|vp09.00.10.08,opus|ag=aud',
  );
});

test('pickVariant keeps the highest real bitrate at the same resolution', () => {
  const text = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS="vp09.00.40.08,mp4a.40.2"
vp9.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
avc.m3u8
`;
  const { variants } = parseMasterPlaylist(text, 'https://cdn.example.com/master.m3u8');
  assert.equal(pickVariant(variants).codecs, 'vp09.00.40.08,mp4a.40.2');
  assert.equal(pickVariant(variants).url, 'https://cdn.example.com/vp9.m3u8');
  assert.equal(variants[0].bandwidth, 4000000);
  assert.equal(
    variantKey(variants[0]),
    '1920|1080|4000000|vp09.00.40.08,mp4a.40.2',
  );
});

test('pickVariant prefers highest bandwidth and respects maxHeight', () => {
  const { variants } = parseMasterPlaylist(MASTER, 'https://cdn.example.com/master.m3u8');
  assert.equal(pickVariant(variants).height, 1080);
  assert.equal(pickVariant(variants, 720).height, 360);
  assert.equal(pickVariant(variants, 360).height, 360);
  assert.equal(pickVariant([], 720), null);
});

test('parseMediaPlaylist parses segments, sequence numbers and ENDLIST', () => {
  const playlist = parseMediaPlaylist(MEDIA, 'https://cdn.example.com/hls/index.m3u8');
  assert.equal(playlist.live, false);
  assert.equal(playlist.endList, true);
  assert.equal(playlist.mediaSequence, 42);
  assert.equal(playlist.segments.length, 2);
  assert.equal(playlist.segments[0].sequence, 42);
  assert.equal(playlist.segments[1].sequence, 43);
  assert.equal(playlist.segments[1].url, 'https://cdn.example.com/hls/seg-43.ts');
  assert.equal(playlist.totalDuration, 18.5);
  assert.deepEqual(playlist.unsupportedEncryption, []);
});

test('parseMediaPlaylist marks live playlists', () => {
  const live = MEDIA.replace('#EXT-X-ENDLIST\n', '');
  const playlist = parseMediaPlaylist(live, 'https://cdn.example.com/live.m3u8');
  assert.equal(playlist.live, true);
  assert.equal(playlist.endList, false);
  assert.ok(playlist.warnings.some((warning) => /live/i.test(warning)));
});

test('parseMediaPlaylist handles AES-128 keys and IVs', () => {
  const text = `#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-KEY:METHOD=AES-128,URI="keys/k1.bin",IV=0x000102030405060708090a0b0c0d0e0f
#EXTINF:6,
a.ts
#EXT-X-KEY:METHOD=NONE
#EXTINF:6,
b.ts
#EXT-X-ENDLIST
`;
  const playlist = parseMediaPlaylist(text, 'https://cdn.example.com/x/index.m3u8');
  assert.equal(playlist.encrypted, true);
  assert.deepEqual(playlist.keyMethods, ['AES-128']);
  assert.equal(playlist.segments[0].key.method, 'AES-128');
  assert.equal(playlist.segments[0].key.uri, 'https://cdn.example.com/x/keys/k1.bin');
  assert.deepEqual(Array.from(parseIvHex(playlist.segments[0].key.ivHex)), [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  ]);
  assert.equal(playlist.segments[1].key, null);
  assert.deepEqual(playlist.unsupportedEncryption, []);
});

test('parseMediaPlaylist refuses SAMPLE-AES / FairPlay key formats', () => {
  const text = `#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key",KEYFORMAT="com.apple.streamingkeydelivery"
#EXTINF:6,
a.ts
#EXT-X-ENDLIST
`;
  const playlist = parseMediaPlaylist(text, 'https://cdn.example.com/index.m3u8');
  assert.equal(playlist.unsupportedEncryption.length, 1);
  assert.match(playlist.unsupportedEncryption[0], /SAMPLE-AES/);
});

test('parseMediaPlaylist handles fMP4 init segments and byte ranges', () => {
  const text = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:4
#EXT-X-MAP:URI="init.mp4",BYTERANGE="800@0"
#EXT-X-BYTERANGE:1000@800
#EXTINF:4,
media.mp4
#EXT-X-BYTERANGE:2000
#EXTINF:4,
media.mp4
#EXT-X-ENDLIST
`;
  const playlist = parseMediaPlaylist(text, 'https://cdn.example.com/fmp4/index.m3u8');
  assert.equal(playlist.hasMap, true);
  assert.equal(playlist.initSegment.url, 'https://cdn.example.com/fmp4/init.mp4');
  assert.deepEqual(playlist.initSegment.byterange, { length: 800, offset: 0 });
  assert.deepEqual(playlist.segments[0].byterange, { length: 1000, offset: 800 });
  // Omitted @offset continues after the previous range.
  assert.deepEqual(playlist.segments[1].byterange, { length: 2000, offset: 1800 });
  assert.equal(playlist.segments[1].map, playlist.initSegment);
});

test('parseByteRange defaults to previous end and rejects bad input', () => {
  assert.deepEqual(parseByteRange('1000@500'), { length: 1000, offset: 500 });
  assert.deepEqual(parseByteRange('1000', 900), { length: 1000, offset: 900 });
  assert.equal(parseByteRange('0@0'), null);
  assert.equal(parseByteRange('abc'), null);
});

test('sequenceToIv builds a big-endian 128-bit IV', () => {
  const iv = Array.from(sequenceToIv(0x0102));
  assert.equal(iv.length, 16);
  assert.deepEqual(iv.slice(0, 14), new Array(14).fill(0));
  assert.deepEqual(iv.slice(14), [1, 2]);
});

test('parseIvHex pads short values and rejects malformed input', () => {
  assert.deepEqual(Array.from(parseIvHex('0x0102')), [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2,
  ]);
  assert.equal(parseIvHex('0xzz'), null);
  assert.equal(parseIvHex('0x' + 'a'.repeat(34)), null);
});

test('parsers tolerate a UTF-8 BOM', () => {
  const playlist = parseMediaPlaylist(`\uFEFF${MEDIA}`, 'https://cdn.example.com/a.m3u8');
  assert.equal(playlist.segments.length, 2);
});

test('parseMediaPlaylist supports LL-HLS EXT-X-PART without duplicating published segments', () => {
  const llhls = `#EXTM3U
#EXT-X-TARGETDURATION:4
#EXT-X-PART-INF:PART-TARGET=1.0
#EXT-X-MAP:URI="init.mp4"
#EXT-X-PART:DURATION=1.0,URI="seg0-p0.m4s"
#EXT-X-PART:DURATION=1.0,URI="seg0-p1.m4s"
#EXTINF:2.0,
seg0.m4s
#EXT-X-PART:DURATION=1.0,URI="seg1-p0.m4s"
#EXT-X-PART:DURATION=1.0,URI="seg1-p1.m4s"
`;
  const playlist = parseMediaPlaylist(llhls, 'https://cdn.example.com/ll/index.m3u8');
  assert.deepEqual(
    playlist.segments.map((segment) => segment.url),
    [
      'https://cdn.example.com/ll/seg0.m4s',
      'https://cdn.example.com/ll/seg1-p0.m4s',
      'https://cdn.example.com/ll/seg1-p1.m4s',
    ],
  );
  assert.equal(playlist.segments[1].isPart, true);
  assert.equal(playlist.live, true);
});
