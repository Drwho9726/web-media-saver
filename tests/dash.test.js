import assert from 'node:assert/strict';
import test from 'node:test';

import {
  listDashQualities,
  parseIsoDuration,
  parseMpd,
  parseSidxBox,
  parseXml,
  selectDashTracks,
  substituteTemplate,
} from '../lib/dash.js';

const MPD_URL = 'https://cdn.example.com/path/manifest.mpd';

function mpd(body, attributes = 'mediaPresentationDuration="PT6S"') {
  return `<?xml version="1.0" encoding="utf-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" ${attributes}>
  <Period id="p0">
    ${body}
  </Period>
</MPD>`;
}

test('parseXml handles namespaces, attributes, text and comments', () => {
  const root = parseXml(`<?xml version="1.0"?>
<mpd:MPD xmlns:mpd="urn:mpeg:dash:schema:mpd:2011" mediaPresentationDuration="PT6S">
  <!-- comment -->
  <mpd:Period id="p0">
    <mpd:BaseURL>https://cdn.example.com/v/</mpd:BaseURL>
    <mpd:AdaptationSet contentType="video" mimeType="video/mp4"></mpd:AdaptationSet>
  </mpd:Period>
</mpd:MPD>`);
  assert.equal(root.name, 'MPD');
  assert.equal(root.attrs.mediaPresentationDuration, 'PT6S');
  const period = root.children.find((node) => node.name === 'Period');
  assert.equal(period.attrs.id, 'p0');
  assert.equal(period.children[0].text, 'https://cdn.example.com/v/');
  assert.equal(period.children[1].name, 'AdaptationSet');
});

test('parseIsoDuration parses common MPD durations', () => {
  assert.equal(parseIsoDuration('PT6S'), 6);
  assert.equal(parseIsoDuration('PT1H2M3.5S'), 3723.5);
  assert.equal(parseIsoDuration('P1DT1H'), 90000);
  assert.equal(parseIsoDuration('P0D'), 0);
  assert.equal(parseIsoDuration(''), null);
  assert.equal(parseIsoDuration('6'), null);
});

test('substituteTemplate supports formatting, variables and $$', () => {
  assert.equal(
    substituteTemplate('$RepresentationID$/$Number%05d$.m4s', {
      RepresentationID: 'v0',
      Number: 7,
    }),
    'v0/00007.m4s',
  );
  assert.equal(substituteTemplate('cost$$5', {}), 'cost$5');
  assert.throws(() => substituteTemplate('$Unknown$', {}), /Unsupported DASH URL template/);
});

test('parseMpd handles duration-based SegmentTemplate and BaseURL inheritance', () => {
  const xml = mpd(`
    <BaseURL>https://media.example.com/dash/</BaseURL>
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
      <SegmentTemplate timescale="24000" duration="48000" startNumber="1"
        initialization="$RepresentationID$/init.mp4"
        media="$RepresentationID$/chunk-$Number%05d$.m4s"/>
      <Representation id="v0" bandwidth="500000" width="640" height="360"/>
    </AdaptationSet>`);
  const parsed = parseMpd(xml, MPD_URL);
  assert.equal(parsed.periodDuration, 6);
  assert.equal(parsed.representations.length, 1);
  const video = parsed.representations[0];
  assert.equal(video.contentType, 'video');
  assert.equal(video.segmentType, 'template');
  assert.equal(video.segments.length, 3);
  assert.equal(video.initialization.url, 'https://media.example.com/dash/v0/init.mp4');
  assert.equal(
    video.segments[0].url,
    'https://media.example.com/dash/v0/chunk-00001.m4s',
  );
  assert.equal(video.segments[2].number, 3);
});

test('parseMpd handles SegmentTimeline with $Time$ and r=-1', () => {
  const xml = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
      <SegmentTemplate timescale="24000" initialization="init.mp4" media="seg-$Time$.m4s">
        <SegmentTimeline>
          <S t="0" d="48000" r="1"/>
          <S d="24000" r="-1"/>
        </SegmentTimeline>
      </SegmentTemplate>
      <Representation id="v" bandwidth="1000000" width="1280" height="720"/>
    </AdaptationSet>`);
  const video = parseMpd(xml, MPD_URL).representations[0];
  // First S: t=0, d=48000, r=1 -> 0, 48000.
  // Second S: starts at 96000, d=24000, r=-1 until period end 144000 -> 96000, 120000.
  assert.deepEqual(
    video.segments.map((segment) => segment.time),
    [0, 48000, 96000, 120000],
  );
  assert.equal(video.segments[2].url, 'https://cdn.example.com/path/seg-96000.m4s');
});

test('parseMpd handles SegmentList with initialization and byte ranges', () => {
  const xml = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
      <Representation id="v" bandwidth="800000" width="640" height="360">
        <BaseURL>video/</BaseURL>
        <SegmentList timescale="90000">
          <Initialization sourceURL="init.mp4" range="0-999"/>
          <SegmentURL media="seg1.m4s" mediaRange="1000-1999"/>
          <SegmentURL media="seg2.m4s"/>
        </SegmentList>
      </Representation>
    </AdaptationSet>`);
  const video = parseMpd(xml, MPD_URL).representations[0];
  assert.equal(video.segmentType, 'list');
  assert.deepEqual(video.initialization, {
    url: 'https://cdn.example.com/path/video/init.mp4',
    range: { offset: 0, length: 1000 },
  });
  assert.deepEqual(video.segments[0].range, { offset: 1000, length: 1000 });
  assert.equal(video.segments[1].url, 'https://cdn.example.com/path/video/seg2.m4s');
});

test('parseMpd handles SegmentBase single-file Representations', () => {
  const xml = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
      <Representation id="v" bandwidth="1200000" width="1280" height="720">
        <BaseURL>video.mp4</BaseURL>
        <SegmentBase indexRange="0-500"/>
      </Representation>
    </AdaptationSet>`);
  const video = parseMpd(xml, MPD_URL).representations[0];
  assert.equal(video.segmentType, 'base');
  assert.equal(video.segments.length, 1);
  assert.equal(video.segments[0].url, 'https://cdn.example.com/path/video.mp4');
});

test('selectDashTracks picks video quality and separate audio', () => {
  const xml = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
      <SegmentTemplate timescale="24000" duration="48000" initialization="v/init.mp4" media="v/$Number$.m4s"/>
      <Representation id="v720" bandwidth="2200000" width="1280" height="720"/>
      <Representation id="v360" bandwidth="600000" width="640" height="360"/>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4" codecs="mp4a.40.2">
      <SegmentTemplate timescale="48000" duration="96000" initialization="a/init.mp4" media="a/$Number$.m4s"/>
      <Representation id="a128" bandwidth="128000"/>
    </AdaptationSet>`);
  const parsed = parseMpd(xml, MPD_URL);
  const best = selectDashTracks(parsed);
  assert.equal(best.video.id, 'v720');
  assert.equal(best.audio.id, 'a128');
  assert.equal(best.muxed, false);

  const capped = selectDashTracks(parsed, 480);
  assert.equal(capped.video.id, 'v360');
});

test('selectDashTracks prefers AVC over VP9 at the same resolution', () => {
  const xml = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <SegmentTemplate timescale="24000" duration="48000" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/$Number$.m4s"/>
      <Representation id="vp9" bandwidth="4000000" width="1920" height="1080" codecs="vp09.00.40.08"/>
      <Representation id="avc" bandwidth="2000000" width="1920" height="1080" codecs="avc1.640028"/>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4" codecs="mp4a.40.2">
      <SegmentTemplate timescale="48000" duration="96000" initialization="a/init.mp4" media="a/$Number$.m4s"/>
      <Representation id="a128" bandwidth="128000"/>
    </AdaptationSet>`);
  const selection = selectDashTracks(parseMpd(xml, MPD_URL));
  assert.equal(selection.video.id, 'avc');
});

test('selectDashTracks treats video with audio codecs as muxed', () => {
  const xml = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e,mp4a.40.2">
      <SegmentTemplate timescale="24000" duration="48000" initialization="v/init.mp4" media="v/$Number$.m4s"/>
      <Representation id="muxed" bandwidth="900000" width="640" height="360"/>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4" codecs="mp4a.40.2">
      <SegmentTemplate timescale="48000" duration="96000" initialization="a/init.mp4" media="a/$Number$.m4s"/>
      <Representation id="a" bandwidth="128000"/>
    </AdaptationSet>`);
  const selection = selectDashTracks(parseMpd(xml, MPD_URL));
  assert.equal(selection.video.id, 'muxed');
  assert.equal(selection.audio, null);
  assert.equal(selection.muxed, true);
});

test('selectDashTracks refuses DRM, live and multi-Period manifests', () => {
  const drm = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
      <ContentProtection schemeIdUri="urn:uuid:EDEF8BA9-79D6-4ACE-A3C8-27DCD51D21ED"/>
      <SegmentTemplate timescale="24000" duration="48000" initialization="v/init.mp4" media="v/$Number$.m4s"/>
      <Representation id="v" bandwidth="1000000" width="640" height="360"/>
    </AdaptationSet>`);
  assert.throws(() => selectDashTracks(parseMpd(drm, MPD_URL)), /DRM-protected/);

  const live = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
      <SegmentTemplate timescale="24000" duration="48000" initialization="v/init.mp4" media="v/$Number$.m4s"/>
      <Representation id="v" bandwidth="1000000" width="640" height="360"/>
    </AdaptationSet>`, 'type="dynamic" mediaPresentationDuration="PT6S"');
  assert.throws(() => selectDashTracks(parseMpd(live, MPD_URL)), /Live DASH/);

  const multi = `<MPD mediaPresentationDuration="PT6S">
    <Period id="p0"><AdaptationSet contentType="video"><Representation id="v" bandwidth="1"><BaseURL>v.mp4</BaseURL><SegmentBase/></Representation></AdaptationSet></Period>
    <Period id="p1"><AdaptationSet contentType="video"><Representation id="v2" bandwidth="1"><BaseURL>v2.mp4</BaseURL><SegmentBase/></Representation></AdaptationSet></Period>
  </MPD>`;
  assert.throws(() => selectDashTracks(parseMpd(multi, MPD_URL)), /Multi-Period/);
});

test('parseMpd keeps clear representations when other reps are protected', () => {
  const xml = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
      <SegmentTemplate timescale="24000" duration="48000" initialization="v/init.mp4" media="v/$Number$.m4s"/>
      <Representation id="clear" bandwidth="500000" width="640" height="360"/>
      <Representation id="drm" bandwidth="2000000" width="1280" height="720">
        <ContentProtection schemeIdUri="urn:uuid:EDEF8BA9-79D6-4ACE-A3C8-27DCD51D21ED"/>
      </Representation>
    </AdaptationSet>`);
  const selection = selectDashTracks(parseMpd(xml, MPD_URL));
  assert.equal(selection.video.id, 'clear');
});

test('parseMpd rejects Representations without segment information and BaseURL', () => {
  const xml = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
      <Representation id="v" bandwidth="500000" width="640" height="360"/>
    </AdaptationSet>`);
  assert.throws(() => parseMpd(xml, MPD_URL), /no segment information/);
});

test('parseMpd applies presentationTimeOffset to duration-based $Time$ templates', () => {
  const xml = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
      <SegmentTemplate timescale="1000" duration="2000" presentationTimeOffset="10000"
        initialization="init.mp4" media="seg-$Time$.m4s"/>
      <Representation id="v" bandwidth="500000" width="640" height="360"/>
    </AdaptationSet>`);
  const video = parseMpd(xml, MPD_URL).representations[0];
  assert.deepEqual(
    video.segments.map((segment) => segment.time),
    [10000, 12000, 14000],
  );
  assert.equal(video.segments[0].url, 'https://cdn.example.com/path/seg-10000.m4s');
});

test('listDashQualities and selectDashTracks support explicit DASH representation selection', () => {
  const xml = mpd(`
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <SegmentTemplate timescale="24000" duration="48000" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/$Number$.m4s"/>
      <Representation id="vp9-1080" bandwidth="4000000" width="1920" height="1080" codecs="vp09.00.40.08"/>
      <Representation id="avc-720" bandwidth="2000000" width="1280" height="720" codecs="avc1.640028"/>
    </AdaptationSet>`);
  const parsed = parseMpd(xml, MPD_URL);
  const qualities = listDashQualities(parsed);
  assert.equal(qualities.length, 2);
  assert.equal(qualities[0].id, 'vp9-1080');
  assert.match(qualities[0].label, /1920×1080/);
  const chosen = selectDashTracks(parsed, 0, 'avc-720');
  assert.equal(chosen.video.id, 'avc-720');
});

test('multi-Period MPD with a single clear playable Period is supported', () => {
  const xml = `<MPD mediaPresentationDuration="PT6S">
    <Period id="ad" duration="PT2S">
      <AdaptationSet contentType="video">
        <ContentProtection schemeIdUri="urn:uuid:EDEF8BA9-79D6-4ACE-A3C8-27DCD51D21ED"/>
        <Representation id="ad-drm" bandwidth="1"><BaseURL>ad.mp4</BaseURL><SegmentBase/></Representation>
      </AdaptationSet>
    </Period>
    <Period id="main" duration="PT4S">
      <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.4d401e">
        <Representation id="main-clear" bandwidth="1000000" width="1280" height="720"><BaseURL>main.mp4</BaseURL><SegmentBase/></Representation>
      </AdaptationSet>
    </Period>
  </MPD>`;
  const selected = selectDashTracks(parseMpd(xml, MPD_URL));
  assert.equal(selected.video.id, 'main-clear');
});

test('parseSidxBox extracts byte ranges from a flat ISO BMFF sidx box', () => {
  const buf = new Uint8Array(44);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 44, false);
  buf.set([0x73, 0x69, 0x64, 0x78], 4); // 'sidx'
  view.setUint32(12, 1, false);
  view.setUint32(16, 1000, false);
  view.setUint32(24, 0, false); // first_offset
  view.setUint16(30, 1, false); // reference_count
  view.setUint32(32, 5000, false); // ref type 0, size 5000
  view.setUint32(36, 2000, false);
  assert.deepEqual(parseSidxBox(buf, 1400), [{ offset: 1400, length: 5000 }]);
});
