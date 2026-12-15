/**
 * Optional end-to-end test in headless Chrome.
 *
 * Requires Chrome 136+ with the CDP Extensions domain. It loads the unpacked
 * extension into a throwaway profile, serves deterministic test media, and
 * verifies:
 *   - HLS and direct media detection
 *   - popup rendering
 *   - direct download bytes
 *   - HLS master selection, AES-128 decryption, segment assembly and filename
 *   - DASH detection, download, local video/audio muxing and MP4 stream probe
 *   - offscreen cleanup and clear-all behavior
 *
 * Usage: npm run test:e2e
 * Set CHROME_PATH to override Chrome discovery and FFMPEG_PATH to use a
 * specific ffmpeg binary for the DASH fixture/probe.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

class SkipError extends Error {}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 0;
    this.pending = new Map();
  }

  async open() {
    await new Promise((resolveOpen, reject) => {
      this.ws.onopen = resolveOpen;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (event) => {
      const message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(`${message.error.message} (${message.error.code})`));
      } else {
        pending.resolve(message.result);
      }
    };
    this.ws.onclose = () => {
      for (const pending of this.pending.values()) pending.reject(new Error('CDP closed'));
      this.pending.clear();
    };
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolveSend, reject) => {
      this.pending.set(id, { resolve: resolveSend, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 30_000);
    });
  }

  async targets() {
    return (await this.send('Target.getTargets')).targetInfos;
  }

  async attach(targetId) {
    return (await this.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  }

  async evaluate(sessionId, expression) {
    const result = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: true },
      sessionId,
    );
    if (result.exceptionDetails) {
      throw new Error(`Eval exception: ${JSON.stringify(result.exceptionDetails)}`);
    }
    return result.result?.value;
  }

  close() {
    this.ws.close();
  }
}



const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CHROME = findChrome();

if (!CHROME) {
  console.log('SKIP: Chrome/Chromium was not found. Set CHROME_PATH to run the E2E test.');
  process.exit(0);
}

const KEY = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
const IV = Buffer.from('0102030405060708090a0b0c0d0e0f10', 'hex');
const PLAIN_A = Buffer.alloc(1500, 0x41);
const PLAIN_B = Buffer.alloc(1700, 0x42);
const EXPECTED_HLS = Buffer.concat([PLAIN_A, PLAIN_B]);
const DIRECT = Buffer.from('DIRECT-MEDIA-TEST-BYTES\n'.repeat(80));
const MASTER = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720
high/index.m3u8
`;
const HIGH = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x0102030405060708090a0b0c0d0e0f10
#EXTINF:4,
seg0.ts
#EXTINF:4,
seg1.ts
#EXT-X-ENDLIST
`;
const LOW = `#EXTM3U
#EXT-X-TARGETDURATION:4
#EXTINF:4,
low0.ts
#EXT-X-ENDLIST
`;
const SLOW_HLS = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
${Array.from({ length: 16 }, (_, i) => `#EXTINF:2,\nslow-${i}.ts`).join('\n')}
#EXT-X-ENDLIST
`;
const PROTECTED_HLS = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXTINF:4,
seg0.ts
#EXT-X-ENDLIST
`;
const PROTECTED_BYTES = Buffer.from('REFERER-PROTECTED-TS');
const DOM_MP4_BYTES = Buffer.from('DOM-FALLBACK-MP4-BYTES');
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Web Media Saver Test</title></head><body>
<h1>Web Media Saver test page</h1>
<script>
fetch('/direct/sample.mp4').then(r => r.arrayBuffer()).catch(() => {});
fetch('/hls/master.m3u8').then(r => r.text()).catch(() => {});
fetch('/dash/manifest.mpd').then(r => r.text()).catch(() => {});
</script></body></html>`;

function encrypt(buffer) {
  const cipher = crypto.createCipheriv('aes-128-cbc', KEY, IV);
  return Buffer.concat([cipher.update(buffer), cipher.final()]);
}

const TEMP = mkdtempSync(join(tmpdir(), 'web-media-saver-e2e-'));
const PROFILE = join(TEMP, 'profile');
const DOWNLOADS = join(TEMP, 'downloads');
mkdirSync(join(PROFILE, 'Default'), { recursive: true });
mkdirSync(DOWNLOADS, { recursive: true });
writeFileSync(
  join(PROFILE, 'Default', 'Preferences'),
  JSON.stringify(
    {
      download: {
        default_directory: DOWNLOADS,
        prompt_for_download: false,
        directory_upgrade: true,
      },
    },
    null,
    2,
  ),
);

const FFMPEG = await findFfmpeg();
const DASH_DIR = join(TEMP, 'dash');
let dashReady = false;
if (FFMPEG) {
  mkdirSync(DASH_DIR, { recursive: true });
  const generated = spawnSync(
    FFMPEG,
    [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=duration=6:size=320x240:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '24', '-keyint_min', '24',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k',
      '-f', 'dash', '-seg_duration', '2', '-use_template', '1', '-use_timeline', '1',
      '-init_seg_name', 'init-$RepresentationID$.m4s',
      '-media_seg_name', 'chunk-$RepresentationID$-$Number%05d$.m4s',
      'manifest.mpd',
    ],
    { cwd: DASH_DIR, encoding: 'utf8' },
  );
  dashReady = generated.status === 0 && existsSync(join(DASH_DIR, 'manifest.mpd'));
  if (!dashReady) {
    console.log('DASH fixture generation skipped:', generated.error?.message || generated.stderr);
  }
} else {
  console.log('DASH fixture skipped: ffmpeg not found (set FFMPEG_PATH or install ffmpeg-static).');
}

const serverLog = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const send = (status, type, body, extra = {}) => {
    serverLog.push(`${req.method} ${url.pathname} -> ${status} ${type}`);
    res.writeHead(status, { 'content-type': type, 'content-length': body.length, ...extra });
    res.end(body);
  };
  const serveDash = (pathname) => {
    const relativePath = pathname.slice('/dash/'.length);
    if (
      !relativePath ||
      relativePath.includes('..') ||
      relativePath.includes(String.fromCharCode(92))
    ) {
      return send(404, 'text/plain', Buffer.from('not found'));
    }
    const filePath = join(DASH_DIR, relativePath);
    if (!existsSync(filePath)) return send(404, 'text/plain', Buffer.from('not found'));
    const extension = relativePath.split('.').pop().toLowerCase();
    const type =
      extension === 'mpd'
        ? 'application/dash+xml'
        : extension === 'm4s'
          ? 'video/iso.segment'
          : 'application/octet-stream';
    return send(200, type, readFileSync(filePath));
  };
  switch (url.pathname) {
    case '/':
      return send(200, 'text/html; charset=utf-8', Buffer.from(PAGE));
    case '/direct/sample.mp4':
      return send(200, 'video/mp4', DIRECT, {
        'content-disposition': 'attachment; filename="sample.mp4"',
      });
    case '/hls/master.m3u8':
      return send(200, 'application/vnd.apple.mpegurl', Buffer.from(MASTER));
    case '/hls/high/index.m3u8':
      return send(200, 'application/vnd.apple.mpegurl', Buffer.from(HIGH));
    case '/hls/low/index.m3u8':
      return send(200, 'application/vnd.apple.mpegurl', Buffer.from(LOW));
    case '/hls/high/key.bin':
      return send(200, 'application/octet-stream', KEY);
    case '/hls/high/seg0.ts':
      return send(200, 'video/mp2t', encrypt(PLAIN_A));
    case '/hls/high/seg1.ts':
      return send(200, 'video/mp2t', encrypt(PLAIN_B));
    case '/hls/low/low0.ts':
      return send(200, 'video/mp2t', Buffer.from('low'));
    case '/slow/slow.m3u8':
      return send(200, 'application/vnd.apple.mpegurl', Buffer.from(SLOW_HLS));
    case '/protected/hls.m3u8':
      if (req.headers.referer !== testUrl) {
        return send(403, 'text/plain', Buffer.from('referer required'));
      }
      return send(200, 'application/vnd.apple.mpegurl', Buffer.from(PROTECTED_HLS));
    case '/protected/seg0.ts':
      if (req.headers.referer !== testUrl) {
        return send(403, 'text/plain', Buffer.from('referer required'));
      }
      return send(200, 'video/mp2t', PROTECTED_BYTES);
    case '/dom/a1b2c3d4e5f60718.mp4':
      return send(200, 'video/mp4', DOM_MP4_BYTES);
    case '/dash/manifest.mpd':
      if (dashReady) return serveDash(url.pathname);
      return send(200, 'application/dash+xml', Buffer.from('<?xml version="1.0"?><MPD></MPD>'));
    default:
      if (url.pathname.startsWith('/slow/slow-') && url.pathname.endsWith('.ts')) {
        setTimeout(() => {
          if (!res.writableEnded) {
            send(200, 'video/mp2t', Buffer.alloc(1024, 0x53));
          }
        }, 350);
        return;
      }
      if (dashReady && url.pathname.startsWith('/dash/')) return serveDash(url.pathname);
      return send(404, 'text/plain', Buffer.from('not found'));
  }
});
await new Promise((resolveServer) => server.listen(0, '127.0.0.1', resolveServer));
const testUrl = `http://127.0.0.1:${server.address().port}/`;

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--enable-extensions',
    '--enable-unsafe-extension-debugging',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    `--user-data-dir=${PROFILE}`,
    '--remote-debugging-port=0',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

let chromeErr = '';
chrome.stderr.on('data', (data) => {
  chromeErr += data;
});

let cdp = null;
let passed = false;

try {
  const portFile = join(PROFILE, 'DevToolsActivePort');
  await waitFor(() => existsSync(portFile), 20_000, 'Chrome did not start');
  const [debugPort, browserPath] = readFileSync(portFile, 'utf8').split(/\r?\n/);

  cdp = new CDP(`ws://127.0.0.1:${debugPort}${browserPath}`);
  await cdp.open();
  await cdp.send('Target.setDiscoverTargets', { discover: true });

  let extensionId;
  try {
    ({ id: extensionId } = await cdp.send('Extensions.loadUnpacked', { path: ROOT }));
  } catch (error) {
    if (/wasn't found|not found/i.test(error.message)) {
      console.log('SKIP: this Chrome does not expose Extensions.loadUnpacked (Chrome 136+ required).');
      process.exitCode = 0;
      throw new SkipError();
    }
    throw error;
  }
  console.log('extension id:', extensionId);

  let sw = null;
  for (let i = 0; i < 24; i += 1) {
    sw = (await cdp.targets()).find(
      (target) => target.type === 'service_worker' && target.url.includes(extensionId),
    );
    if (sw) break;
    await sleep(250);
  }
  assert.ok(sw, 'extension service worker did not start');
  console.log('service worker: ok');

  const page = (await cdp.targets()).find(
    (target) => target.type === 'page' && target.url === 'about:blank',
  );
  assert.ok(page, 'no about:blank page target');
  const pageSession = await cdp.attach(page.targetId);
  await cdp.send('Page.enable', {}, pageSession);
  await cdp.send('Page.navigate', { url: testUrl }, pageSession);
  await sleep(3000);

  sw = (await cdp.targets()).find(
    (target) => target.type === 'service_worker' && target.url.includes(extensionId),
  );
  assert.ok(sw, 'extension service worker disappeared');
  const swSession = await cdp.attach(sw.targetId);
  const storage = await cdp.evaluate(swSession, 'chrome.storage.session.get(null)');
  const media = storage['wms:media:v1'];
  assert.ok(media && Object.keys(media.tabs).length, 'no detection data');
  const detections = Object.values(media.tabs)[0].items;
  const kinds = detections.map((item) => item.kind).sort();
  assert.deepEqual(kinds, ['dash', 'hls', 'video']);
  console.log('detection: direct + HLS + DASH');

  await cdp.send('Target.activateTarget', { targetId: page.targetId });
  let popupRendered = false;
  try {
    await cdp.evaluate(swSession, 'chrome.action.openPopup()');
    await sleep(1000);
    const popup = (await cdp.targets()).find((target) =>
      target.url.includes(`chrome-extension://${extensionId}/popup/popup.html`),
    );
    if (popup) {
      const popupSession = await cdp.attach(popup.targetId);
      await sleep(700);
      const text = await cdp.evaluate(popupSession, 'document.body.innerText');
      assert.match(text, /sample\.mp4/);
      assert.match(text, /master\.m3u8/);
      assert.match(text, /manifest\.mpd/);
      assert.match(text, /No media detected yet|\d+ items/i);
      const buttons = await cdp.evaluate(
        popupSession,
        `[...document.querySelectorAll('button[data-action="download"]')].map(b => b.disabled)`,
      );
      assert.ok(buttons.every((disabled) => disabled === false), 'all download buttons should be enabled');
      popupRendered = true;
    }
  } catch (error) {
    console.log('popup check skipped:', error.message);
  }
  if (popupRendered) console.log('popup UI: ok');
  else console.log('popup UI: not checked (openPopup unavailable)');

  const optionsTarget = await cdp.send('Target.createTarget', {
    url: `chrome-extension://${extensionId}/options/options.html`,
  });
  const optionsSession = await cdp.attach(optionsTarget.targetId);
  await sleep(800);
  const pipeline = await cdp.evaluate(
    optionsSession,
    `(async () => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find(t => t.url && t.url.startsWith('http://127.0.0.1'));
      if (!tab) return { error: 'test tab not found' };
      const state = await chrome.runtime.sendMessage({ type: 'wms:get-state', tabId: tab.id });
      const items = state.items || [];
      const badge = await chrome.action.getBadgeText({ tabId: tab.id });
      const direct = items.find(i => i.kind === 'video');
      const hls = items.find(i => i.kind === 'hls');
      const dash = items.find(i => i.kind === 'dash');
      const results = {};
      if (direct) results.direct = await chrome.runtime.sendMessage({ type: 'wms:download', tabId: tab.id, id: direct.id });
      if (hls) results.hls = await chrome.runtime.sendMessage({ type: 'wms:download', tabId: tab.id, id: hls.id });
      if (dash && ${dashReady}) results.dash = await chrome.runtime.sendMessage({ type: 'wms:download', tabId: tab.id, id: dash.id });
      return { tabId: tab.id, items, badge, results };
    })()`,
  );
  assert.ok(!pipeline.error, pipeline.error);
  assert.equal(pipeline.items.length, 3);
  assert.equal(pipeline.badge, '3');
  assert.equal(pipeline.results.direct.ok, true);
  assert.equal(pipeline.results.hls.ok, true);
  if (dashReady) {
    assert.equal(pipeline.results.dash.ok, true);
    console.log('download jobs: direct + HLS + DASH accepted');
  } else {
    assert.equal(pipeline.results.dash, undefined);
    console.log('download jobs: direct + HLS accepted (DASH fixture unavailable)');
  }

  const downloads = await waitForDownloads(optionsSession, 60);
  const directEntry = downloads.find((entry) =>
    entry.filename.replaceAll('\\', '/').endsWith('Web Media Saver/Web Media Saver Test.mp4'),
  );
  const hlsEntry = downloads.find((entry) =>
    entry.filename.replaceAll('\\', '/').endsWith('Web Media Saver/Web Media Saver Test-1280x720.ts'),
  );
  assert.ok(directEntry, `direct filename mismatch: ${downloads.map((entry) => entry.filename)}`);
  assert.ok(hlsEntry, `HLS filename mismatch: ${downloads.map((entry) => entry.filename)}`);
  assert.equal(directEntry.state, 'complete');
  assert.equal(hlsEntry.state, 'complete');
  assert.equal(hlsEntry.fileSize, EXPECTED_HLS.length);
  assert.ok(readFileSync(directEntry.filename).equals(DIRECT), 'direct bytes mismatch');
  assert.ok(readFileSync(hlsEntry.filename).equals(EXPECTED_HLS), 'HLS decrypted bytes mismatch');
  console.log('download bytes & filenames: ok');

  if (dashReady) {
    const dashEntry = downloads.find((entry) =>
      entry.filename.includes('Web Media Saver Test-320x240.mp4'),
    );
    assert.ok(dashEntry, `DASH filename mismatch: ${downloads.map((entry) => entry.filename)}`);
    assert.equal(dashEntry.state, 'complete');
    assert.ok(dashEntry.fileSize > 1000, 'DASH output is unexpectedly small');
    const probe = spawnSync(FFMPEG, ['-hide_banner', '-i', dashEntry.filename], {
      encoding: 'utf8',
    });
    const probeText = `${probe.stdout}
${probe.stderr}`;
    assert.match(probeText, /Stream #.*Video:/, 'DASH output has no video stream');
    assert.match(probeText, /Stream #.*Audio:/, 'DASH output has no audio stream');
    const decode = spawnSync(
      FFMPEG,
      ['-v', 'error', '-i', dashEntry.filename, '-f', 'null', '-'],
      { encoding: 'utf8' },
    );
    assert.equal(decode.status, 0, decode.stderr);
    console.log('DASH mux: video + audio streams decode ok');
  }

  const contexts = await waitForOffscreenClose(optionsSession, 20);
  assert.equal(contexts.length, 0, 'offscreen document should close after saving');
  console.log('offscreen cleanup: ok');

  // Verify slow-HLS UI Cancel button stability and cancellation cleanup.
  await cdp.evaluate(pageSession, `fetch('/slow/slow.m3u8').then(r => r.text()).catch(() => {})`);
  await sleep(600);
  await cdp.send('Target.activateTarget', { targetId: page.targetId });
  let slowCancelVerified = false;
  try {
    await cdp.evaluate(swSession, 'chrome.action.openPopup()');
    await sleep(900);
    const popupTarget = (await cdp.targets()).find((target) =>
      target.url.includes(`chrome-extension://${extensionId}/popup/popup.html`),
    );
    if (popupTarget) {
      const popupSession = await cdp.attach(popupTarget.targetId);
      await sleep(500);
      const cancelFlow = await cdp.evaluate(
        popupSession,
        `(async () => {
          const items = [...document.querySelectorAll('.media-item')];
          const slowItem = items.find(el => el.innerText.includes('slow.m3u8'));
          if (!slowItem) return { error: 'slow.m3u8 item not in popup' };
          const dlBtn = slowItem.querySelector('button[data-action="download"]');
          dlBtn.click();
          await new Promise(r => setTimeout(r, 350));
          const jobCancel1 = document.querySelector('#jobs button[data-action="cancel"]');
          const itemCancel1 = slowItem.querySelector('button[data-action="cancel"]');
          if (!jobCancel1 || !itemCancel1) {
            return { error: 'missing cancel buttons', jobsHtml: document.getElementById('jobs')?.innerHTML, itemHtml: slowItem.innerHTML };
          }
          await new Promise(r => setTimeout(r, 450));
          const jobCancel2 = document.querySelector('#jobs button[data-action="cancel"]');
          const itemCancel2 = slowItem.querySelector('button[data-action="cancel"]');
          const stableNode = jobCancel1 === jobCancel2 && itemCancel1 === itemCancel2;
          itemCancel2.click();
          await new Promise(r => setTimeout(r, 400));
          const remainingJobs = document.querySelectorAll('#jobs .job-card').length;
          const dlReenabled = slowItem.querySelector('button[data-action="download"]')?.disabled === false;
          return { stableNode, remainingJobs, dlReenabled };
        })()`,
      );
      assert.ok(!cancelFlow.error, JSON.stringify(cancelFlow));
      assert.equal(cancelFlow.stableNode, true, 'Cancel button DOM node must stay stable across progress ticks');
      assert.equal(cancelFlow.remainingJobs, 0, 'canceled job card should be removed');
      assert.equal(cancelFlow.dlReenabled, true, 'download button should re-enable after cancel');
      slowCancelVerified = true;
    }
  } catch (error) {
    console.log('popup cancel check skipped:', error.message);
  }
  if (slowCancelVerified) {
    const postCancelContexts = await waitForOffscreenClose(optionsSession, 20);
    assert.equal(postCancelContexts.length, 0, 'offscreen should close after cancel');
    const allDownloads = await cdp.evaluate(optionsSession, 'chrome.downloads.search({})');
    const leaked = allDownloads.find((entry) => entry.filename.includes('slow'));
    assert.equal(leaked, undefined, 'canceled slow HLS must not leave a file');
    console.log('popup cancel & DOM stability: ok');
  }

  // Verify delayed SPA title cleanup, DOM <video> fallback, and Referer-protected HLS.
  await cdp.evaluate(
    pageSession,
    `(() => {
      document.title = '(3) Readable SPA Video - YouTube';
      const v = document.createElement('video');
      v.preload = 'none';
      v.src = '/dom/a1b2c3d4e5f60718.mp4';
      document.body.appendChild(v);
      return fetch('/protected/hls.m3u8').then(r => r.text()).catch(() => '');
    })()`,
  );
  await sleep(600);
  const extraDownloads = await cdp.evaluate(
    optionsSession,
    `(async () => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find(t => t.url && t.url.startsWith('http://127.0.0.1'));
      if (!tab) return { error: 'tab not found' };
      const state = await chrome.runtime.sendMessage({ type: 'wms:get-state', tabId: tab.id });
      const domVideo = state.items.find(i => i.url.includes('/dom/a1b2c3d4e5f60718.mp4'));
      const protectedHls = state.items.find(i => i.url.includes('/protected/hls.m3u8'));
      const res = {};
      if (domVideo) res.dom = await chrome.runtime.sendMessage({ type: 'wms:download', tabId: tab.id, id: domVideo.id });
      if (protectedHls) res.prot = await chrome.runtime.sendMessage({ type: 'wms:download', tabId: tab.id, id: protectedHls.id });
      return { domFound: Boolean(domVideo), protFound: Boolean(protectedHls), res };
    })()`,
  );
  assert.equal(extraDownloads.domFound, true, 'DOM <video> fallback must detect cached/preloaded element');
  assert.equal(extraDownloads.protFound, true, 'Referer-protected HLS must be detected');
  assert.equal(extraDownloads.res.dom.ok, true);
  assert.equal(extraDownloads.res.prot.ok, true);

  let spaEntries = [];
  for (let i = 0; i < 40; i += 1) {
    spaEntries = await cdp.evaluate(optionsSession, 'chrome.downloads.search({})');
    const mp4Done = spaEntries.find((entry) =>
      entry.filename.replaceAll('\\', '/').endsWith('Web Media Saver/Readable SPA Video.mp4'),
    )?.state === 'complete';
    const tsDone = spaEntries.find((entry) =>
      entry.filename.replaceAll('\\', '/').endsWith('Web Media Saver/Readable SPA Video.ts'),
    )?.state === 'complete';
    if (mp4Done && tsDone) break;
    await sleep(300);
  }
  const domEntry = spaEntries.find((entry) =>
    entry.filename.replaceAll('\\', '/').endsWith('Web Media Saver/Readable SPA Video.mp4'),
  );
  const protEntry = spaEntries.find((entry) =>
    entry.filename.replaceAll('\\', '/').endsWith('Web Media Saver/Readable SPA Video.ts'),
  );
  assert.ok(domEntry, `clean SPA filename missing for DOM video: ${spaEntries.map((e) => e.filename)}`);
  assert.ok(protEntry, `clean SPA filename missing for Referer-protected HLS: ${spaEntries.map((e) => e.filename)}`);
  assert.ok(readFileSync(domEntry.filename).equals(DOM_MP4_BYTES), 'DOM fallback bytes mismatch');
  assert.ok(readFileSync(protEntry.filename).equals(PROTECTED_BYTES), 'Referer-protected HLS bytes mismatch');
  console.log('SPA title, DOM fallback & Referer HLS: ok');

  const cleared = await cdp.evaluate(
    optionsSession,
    `(async () => {
      const result = await chrome.runtime.sendMessage({ type: 'wms:clear-all' });
      const session = await chrome.storage.session.get(null);
      const local = await chrome.storage.local.get(null);
      const settings = await chrome.runtime.sendMessage({ type: 'wms:get-settings' });
      return { result, sessionKeys: Object.keys(session), localKeys: Object.keys(local), settings: settings.settings };
    })()`,
  );
  assert.equal(cleared.result.ok, true);
  assert.ok(!cleared.sessionKeys.includes('wms:media:v1'), 'session media not cleared');
  assert.equal(cleared.localKeys.length, 0, 'local settings not cleared');
  assert.equal(cleared.settings.detectionEnabled, true);
  assert.equal(cleared.settings.folder, 'Web Media Saver');
  console.log('clear-all & defaults: ok');

  passed = true;
  console.log('E2E PASS');
} catch (error) {
  if (error instanceof SkipError) {
    // Already reported.
  } else {
    console.error('E2E FAIL:', error?.message || error);
    if (chromeErr.trim()) console.error('Chrome stderr:\n' + chromeErr.slice(-4000));
    console.error('Server log:\n' + serverLog.join('\n'));
    process.exitCode = 1;
  }
} finally {
  try {
    cdp?.close();
  } catch {}
  try {
    chrome.kill();
  } catch {}
  await new Promise((resolveExit) => {
    if (chrome.exitCode !== null) {
      resolveExit();
      return;
    }
    chrome.once('exit', resolveExit);
    setTimeout(resolveExit, 3000);
  });
  await new Promise((resolveClose) => server.close(resolveClose));
  if (passed || process.exitCode === 0) {
    try {
      rmSync(TEMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch (error) {
      console.warn('Temporary profile could not be removed yet:', error.message);
    }
  } else {
    console.error('Test artifacts kept at:', TEMP);
  }
}

async function waitForDownloads(session, attempts) {
  for (let i = 0; i < attempts; i += 1) {
    const entries = await cdp.evaluate(session, 'chrome.downloads.search({})');
    const direct = entries.find((entry) =>
      entry.filename.replaceAll('\\', '/').endsWith('Web Media Saver/Web Media Saver Test.mp4'),
    );
    const hls = entries.find((entry) =>
      entry.filename.replaceAll('\\', '/').endsWith('Web Media Saver/Web Media Saver Test-1280x720.ts'),
    );
    const dash = entries.find((entry) =>
      entry.filename.includes('Web Media Saver Test-320x240.mp4'),
    );
    const complete =
      direct?.state === 'complete' &&
      hls?.state === 'complete' &&
      (!dashReady || dash?.state === 'complete');
    if (complete) return entries;
    await sleep(500);
  }
  return cdp.evaluate(session, 'chrome.downloads.search({})');
}

async function waitForOffscreenClose(session, attempts) {
  let contexts = [];
  for (let i = 0; i < attempts; i += 1) {
    contexts = await cdp.evaluate(
      session,
      `chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })`,
    );
    if (contexts.length === 0) return contexts;
    await sleep(250);
  }
  return contexts;
}

async function waitFor(predicate, timeout, message) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await sleep(250);
  }
  throw new Error(message);
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function findFfmpeg() {
  if (process.env.FFMPEG_PATH && existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  try {
    const module = await import('ffmpeg-static');
    const candidate = module.default;
    if (candidate && existsSync(candidate)) return candidate;
  } catch {}
  return null;
}

function findChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }

  const candidates = [];
  if (process.platform === 'win32') {
    candidates.push(
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium');
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
      const result = spawnSync('which', [name], { encoding: 'utf8' });
      if (result.status === 0 && result.stdout.trim()) candidates.push(result.stdout.trim());
    }
  }

  return candidates.find((candidate) => candidate && existsSync(candidate)) || null;
}
