import assert from 'node:assert/strict';
import test from 'node:test';

import {
  findYouTubeHlsMaster,
  isYouTubeHlsMediaPlaylist,
  isYouTubeHlsVariant,
  youtubeManifestId,
  youtubeManifestKind,
} from '../lib/youtube.js';

const BASE = 'https://manifest.googlevideo.com/api/manifest';
const MASTER =
  `${BASE}/hls_variant/expire/1/ei/x/ip/127.0.0.1/id/abc123/source/youtube/file/index.m3u8`;
const MEDIA =
  `${BASE}/hls_playlist/expire/1/ei/x/ip/127.0.0.1/id/abc123/itag/616/source/youtube/file/index.m3u8`;
const OTHER_MEDIA =
  `${BASE}/hls_playlist/expire/1/ei/x/ip/127.0.0.1/id/other/itag/616/source/youtube/file/index.m3u8`;

test('YouTube manifest helpers identify HLS master/media playlists', () => {
  assert.equal(youtubeManifestKind(MASTER), 'hls');
  assert.equal(youtubeManifestKind(MEDIA), 'hls');
  assert.equal(youtubeManifestKind(`${BASE}/dash/expire/1/id/abc123/file.mpd`), 'dash');
  assert.equal(youtubeManifestKind('https://example.com/master.m3u8'), null);
  assert.equal(youtubeManifestId(MASTER), 'abc123');
  assert.equal(youtubeManifestId(MEDIA), 'abc123');
  assert.equal(youtubeManifestId('not a url'), '');
  assert.equal(isYouTubeHlsVariant(MASTER), true);
  assert.equal(isYouTubeHlsVariant(MEDIA), false);
  assert.equal(isYouTubeHlsMediaPlaylist(MEDIA), true);
  assert.equal(isYouTubeHlsMediaPlaylist(MASTER), false);
});

test('findYouTubeHlsMaster pairs a media playlist with the same video id', () => {
  assert.equal(findYouTubeHlsMaster([MEDIA, MASTER], MEDIA), MASTER);
  assert.equal(findYouTubeHlsMaster([MASTER, OTHER_MEDIA], MEDIA), MASTER);
  assert.equal(findYouTubeHlsMaster([MEDIA, OTHER_MEDIA], MEDIA), null);
  assert.equal(findYouTubeHlsMaster([MASTER], MASTER), null);
});
