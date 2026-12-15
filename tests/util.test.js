import assert from 'node:assert/strict';
import test from 'node:test';

import {
  basenameFromUrl,
  cleanPageTitle,
  contentRangeTotal,
  extensionForMime,
  extensionFromUrl,
  formatBytes,
  formatDuration,
  guessKindFromFilename,
  guessKindFromMime,
  guessKindFromUrl,
  hashString,
  isHttpUrl,
  isOpaqueMediaName,
  joinDownloadPath,
  mediaId,
  normalizeUrl,
  pageIdentity,
  parseContentDispositionFilename,
  sanitizeFilename,
  sanitizeFolderPath,
  suggestBaseName,
} from '../lib/util.js';

test('isHttpUrl accepts only http(s)', () => {
  assert.equal(isHttpUrl('https://example.com/a.mp4'), true);
  assert.equal(isHttpUrl('http://example.com/a.mp4'), true);
  assert.equal(isHttpUrl('file:///C:/a.mp4'), false);
  assert.equal(isHttpUrl('chrome-extension://abc/a.mp4'), false);
  assert.equal(isHttpUrl('not a url'), false);
});

test('normalizeUrl removes the fragment but keeps the query', () => {
  assert.equal(
    normalizeUrl('https://example.com/a.m3u8?token=abc#t=10'),
    'https://example.com/a.m3u8?token=abc',
  );
});

test('pageIdentity ignores hash changes and SPA tracking params', () => {
  assert.equal(
    pageIdentity('https://example.com/watch?id=1#t=30'),
    pageIdentity('https://example.com/watch?id=1#comments'),
  );
  assert.equal(
    pageIdentity('https://www.bilibili.com/video/BV1abc?spm_id_from=333.1007&vd_source=xyz'),
    pageIdentity('https://www.bilibili.com/video/BV1abc'),
  );
  assert.notEqual(
    pageIdentity('https://www.bilibili.com/video/BV1abc?p=1'),
    pageIdentity('https://www.bilibili.com/video/BV1abc?p=2'),
  );
  assert.equal(
    pageIdentity('https://www.youtube.com/watch?v=abc123&t=45s&feature=youtu.be'),
    pageIdentity('https://www.youtube.com/watch?v=abc123'),
  );
  assert.notEqual(
    pageIdentity('https://www.youtube.com/watch?v=abc123'),
    pageIdentity('https://www.youtube.com/watch?v=xyz789'),
  );
});

test('hashString / mediaId are stable and URL-specific', () => {
  assert.equal(hashString('abc'), hashString('abc'));
  assert.notEqual(hashString('abc'), hashString('abd'));
  assert.equal(mediaId('https://a.example/x'), mediaId('https://a.example/x'));
  assert.notEqual(mediaId('https://a.example/x'), mediaId('https://a.example/y'));
});

test('basenameFromUrl decodes and tolerates malformed values', () => {
  assert.equal(basenameFromUrl('https://example.com/a%20b.mp4'), 'a b.mp4');
  assert.equal(basenameFromUrl('https://example.com/path/'), 'path');
  assert.equal(basenameFromUrl('nope'), '');
});

test('sanitizeFilename strips unsafe characters and reserved names', () => {
  assert.equal(sanitizeFilename('a<b>c:d"e/f\\g|h?i*j'), 'a b c d e f g h i j');
  assert.equal(sanitizeFilename('  ..name..  '), 'name');
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename('con.txt'), '_con.txt');
  assert.equal(sanitizeFilename('', 'fallback'), 'fallback');
  assert.equal(sanitizeFilename('...', 'fallback'), 'fallback');
  assert.equal(sanitizeFilename('x'.repeat(200), 'fallback', 10).length, 10);
});

test('sanitizeFolderPath blocks traversal and absolute paths', () => {
  assert.equal(sanitizeFolderPath('Web Media Saver'), 'Web Media Saver');
  assert.equal(sanitizeFolderPath('../../etc/passwd'), 'etc/passwd');
  assert.equal(sanitizeFolderPath('C:\\Users\\me\\Videos'), 'C/Users/me');
  assert.equal(sanitizeFolderPath(''), 'Web Media Saver');
  assert.equal(sanitizeFolderPath('a/b/c/d'), 'a/b/c');
});

test('joinDownloadPath always produces a relative path', () => {
  assert.equal(joinDownloadPath('Web Media Saver', 'clip.mp4'), 'Web Media Saver/clip.mp4');
  assert.equal(joinDownloadPath('/abs/../x', 'a/b.mp4'), 'abs/x/a b.mp4');
});

test('media kind detection uses pathname and ignores HLS segments', () => {
  assert.equal(guessKindFromUrl('https://x.test/v.m3u8?token=1'), 'hls');
  assert.equal(guessKindFromUrl('https://x.test/v.mpd'), 'dash');
  assert.equal(guessKindFromUrl('https://x.test/v.mp4#t=3'), 'video');
  assert.equal(guessKindFromUrl('https://x.test/a.mp3'), 'audio');
  assert.equal(guessKindFromUrl('https://x.test/s1.ts'), null);
  assert.equal(guessKindFromUrl('https://x.test/s1.m4s'), null);
  assert.equal(guessKindFromUrl('https://x.test/page.html'), null);
  assert.equal(guessKindFromFilename('lecture.mp4'), 'video');
  assert.equal(guessKindFromFilename('master.m3u8'), 'hls');
  assert.equal(guessKindFromFilename('seg0.m4s'), null);
});

test('MIME detection maps HLS/DASH and excludes TS segments', () => {
  assert.equal(guessKindFromMime('application/vnd.apple.mpegurl'), 'hls');
  assert.equal(guessKindFromMime('application/x-mpegURL; charset=utf-8'), 'hls');
  assert.equal(guessKindFromMime('application/dash+xml'), 'dash');
  assert.equal(guessKindFromMime('video/mp4'), 'video');
  assert.equal(guessKindFromMime('audio/mpeg'), 'audio');
  assert.equal(guessKindFromMime('video/mp2t'), null);
});

test('extension helpers use known media extensions only', () => {
  assert.equal(extensionFromUrl('https://x.test/a.MP4?x=1'), '.mp4');
  assert.equal(extensionFromUrl('https://x.test/a.php'), '');
  assert.equal(extensionForMime('video/mp4; codecs="avc1"'), '.mp4');
  assert.equal(extensionForMime('video/x-flv'), '.flv');
  assert.equal(extensionForMime('audio/webm'), '.webm');
  assert.equal(extensionForMime('audio/mpeg'), '.mp3');
  assert.equal(extensionForMime('application/octet-stream'), '');
});

test('cleanPageTitle strips platform suffixes and unread prefixes', () => {
  assert.equal(cleanPageTitle('(12) My Tutorial - YouTube'), 'My Tutorial');
  assert.equal(cleanPageTitle('番剧第1话_哔哩哔哩_bilibili'), '番剧第1话');
  assert.equal(cleanPageTitle('https://example.com/watch'), '');
  assert.equal(cleanPageTitle('Lecture 1'), 'Lecture 1');
});

test('isOpaqueMediaName flags hashes, numeric IDs, and generic names', () => {
  assert.equal(isOpaqueMediaName('e3b0c44298fc1c14.mp4'), true);
  assert.equal(isOpaqueMediaName('550e8400-e29b-41d4-a716-446655440000.mp4'), true);
  assert.equal(isOpaqueMediaName('1234567890.mp4'), true);
  assert.equal(isOpaqueMediaName('index.m3u8'), true);
  assert.equal(isOpaqueMediaName('v1a9f3e2k1m7x4p0.mp4'), true);
  assert.equal(isOpaqueMediaName('Lecture 1.mp4'), false);
  assert.equal(isOpaqueMediaName('sample.mp4'), false);
});

test('suggestBaseName prefers title, then non-opaque filename, then URL', () => {
  assert.equal(
    suggestBaseName({
      pageTitle: 'Lecture 1 - YouTube',
      serverFilename: 'file.mp4',
      url: 'https://x.test/video.mp4',
    }),
    'Lecture 1',
  );
  assert.equal(
    suggestBaseName({
      serverFilename: 'e3b0c44298fc1c14.mp4',
      url: 'https://x.test/readable-clip.mp4',
    }),
    'readable-clip',
  );
  assert.equal(
    suggestBaseName({ serverFilename: 'file.mp4', url: 'https://x.test/video.mp4' }),
    'file',
  );
  assert.equal(suggestBaseName({ url: 'https://x.test/video.mp4' }), 'video');
  assert.equal(suggestBaseName({ url: 'https://x.test/' }), 'media');
});

test('contentRangeTotal reads the total size', () => {
  assert.equal(contentRangeTotal('bytes 0-1023/2048'), 2048);
  assert.equal(contentRangeTotal('bytes */2048'), 2048);
  assert.equal(contentRangeTotal('bytes 0-1/*'), null);
  assert.equal(contentRangeTotal(''), null);
});

test('parseContentDispositionFilename supports plain and RFC 5987 names', () => {
  assert.equal(
    parseContentDispositionFilename('attachment; filename="my video.mp4"'),
    'my video.mp4',
  );
  assert.equal(
    parseContentDispositionFilename("attachment; filename*=UTF-8''my%20video.mp4"),
    'my video.mp4',
  );
  assert.equal(parseContentDispositionFilename(''), '');
});

test('formatBytes and formatDuration are human readable', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(10 * 1024 * 1024), '10.0 MB');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3661), '1:01:01');
});
