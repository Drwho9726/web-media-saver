/**
 * Offscreen downloader.
 *
 * Lifecycle: created by the service worker with reason BLOBS. It fetches HLS
 * playlists/segments (with cookies, like the page), decrypts standard AES-128
 * HLS, assembles a Blob, and hands the blob URL to the service worker for
 * chrome.downloads. It never touches DRM-protected streams.
 */

import {
  isMasterPlaylist,
  isMediaPlaylist,
  parseIvHex,
  parseMasterPlaylist,
  parseMediaPlaylist,
  pickVariant,
  sequenceToIv,
} from '../lib/hls.js';
import { parseMpd, selectDashTracks } from '../lib/dash.js';
import { MSG, TARGET } from '../lib/shared.js';
import { isHttpUrl, sanitizeFilename, suggestBaseName } from '../lib/util.js';
import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
} from '../vendor/mediabunny.min.mjs';

const MAX_ACTIVE_JOBS = 2;
const ACTIVE_STATES = new Set(['resolving', 'downloading', 'saving']);

/** @type {Map<string, object>} */
const jobs = new Map();

function sendToBackground(message) {
  chrome.runtime.sendMessage({ target: TARGET.BACKGROUND, ...message }).catch(() => {});
}

async function sendAndWait(message) {
  return chrome.runtime.sendMessage({ target: TARGET.BACKGROUND, ...message });
}

async function startJob(message) {
  const jobId = message?.job?.id;
  const item = message?.item;
  const tabId = message?.job?.tabId;

  if (typeof jobId !== 'string' || !jobId) throw new Error('Missing job id.');
  if (!item || typeof item.url !== 'string' || !isHttpUrl(item.url)) {
    throw new Error('This media URL is not an HTTP(S) URL.');
  }
  if (!Number.isInteger(tabId) || tabId < 0) throw new Error('Invalid tab id.');
  if (jobs.has(jobId)) return;

  const active = [...jobs.values()].filter((job) => ACTIVE_STATES.has(job.state)).length;
  if (active >= MAX_ACTIVE_JOBS) {
    throw new Error(`Too many active downloads (max ${MAX_ACTIVE_JOBS}). Wait for one to finish.`);
  }

  const job = {
    id: jobId,
    epoch: typeof message.epoch === 'string' ? message.epoch : '',
    itemId: typeof item.id === 'string' ? item.id : '',
    tabId,
    kind: item.kind === 'dash' ? 'dash' : 'hls',
    url: item.url,
    pageTitle: typeof item.pageTitle === 'string' ? item.pageTitle : '',
    serverFilename: typeof item.serverFilename === 'string' ? item.serverFilename : '',
    name: typeof item.pageTitle === 'string' && item.pageTitle ? item.pageTitle : 'media',
    state: 'resolving',
    phase: item.kind === 'dash' ? 'Reading DASH manifest' : 'Reading playlist',
    done: 0,
    total: 0,
    bytes: 0,
    percent: 0,
    blobUrl: '',
    canceled: false,
    controller: new AbortController(),
    createdAt: Date.now(),
    lastProgressAt: 0,
  };
  jobs.set(jobId, job);

  const runner = job.kind === 'dash' ? runDashJob : runJob;
  void runner(job, message.settings || {}).catch((error) => finishError(job, error));
}

async function runJob(job, requestedSettings) {
  sendProgress(job, 'resolving', 'Reading playlist', true, true);

  let playlistUrl = job.url;
  let text = '';
  let variant = null;

  for (let depth = 0; depth < 3; depth += 1) {
    const response = await fetchText(playlistUrl, job.controller.signal);
    text = response.text;
    playlistUrl = response.url;

    if (!isMasterPlaylist(text)) break;
    const { variants } = parseMasterPlaylist(text, playlistUrl);
    if (!variants.length) throw new Error('The HLS master playlist contains no playable variants.');

    variant = pickVariant(variants, Number(requestedSettings.maxHeight) || 0);
    if (!variant) throw new Error('Could not select an HLS variant.');
    playlistUrl = variant.url;
    sendProgress(
      job,
      'resolving',
      variant.height ? `Selected ${variant.height}p variant` : 'Selected variant',
      true,
      true,
    );
  }

  if (isMasterPlaylist(text)) throw new Error('Nested HLS master playlists are too deep.');
  if (!isMediaPlaylist(text)) {
    throw new Error('The URL did not return an HLS playlist. The stream may be protected or unsupported.');
  }

  const playlist = parseMediaPlaylist(text, playlistUrl);
  if (!playlist.segments.length) throw new Error('The HLS playlist contains no media segments.');
  if (playlist.unsupportedEncryption.length) {
    throw new Error(
      `Unsupported encryption: ${playlist.unsupportedEncryption.join(', ')}. Web Media Saver does not bypass DRM or SAMPLE-AES.`,
    );
  }

  if (playlist.live) {
    sendProgress(job, 'resolving', 'Live playlist: saving a one-time snapshot', true, true);
  }

  const extension = chooseOutputExtension(playlist);
  const mime = mimeForExtension(extension);
  const base = suggestBaseName({
    pageTitle: job.pageTitle,
    serverFilename: job.serverFilename,
    url: job.url,
  });
  const quality = variant?.height ? `-${variant.height}p` : '';
  const filename = `${sanitizeFilename(`${base}${quality}`, 'media', 100)}${extension}`;

  job.name = filename;
  job.total = playlist.segments.length;
  job.state = 'downloading';
  job.phase = `Downloading 0/${job.total} segments`;
  sendProgress(job, 'downloading', job.phase, false, true);

  const chunks = [];
  const keyCache = new Map();
  let bytes = 0;
  let currentMapKey = null;

  for (let index = 0; index < playlist.segments.length; index += 1) {
    throwIfAborted(job);
    const segment = playlist.segments[index];

    if (segment.map) {
      const mapIdentity = `${segment.map.url}|${
        segment.map.byterange
          ? `${segment.map.byterange.offset}:${segment.map.byterange.length}`
          : '-'
      }`;
      if (mapIdentity !== currentMapKey) {
        const init = await fetchResource(
          job,
          {
            url: segment.map.url,
            byterange: segment.map.byterange,
            key: segment.map.key || segment.key,
            sequence: null,
          },
          keyCache,
        );
        chunks.push(init);
        bytes += init.byteLength;
        currentMapKey = mapIdentity;
      }
    }

    const data = await fetchResource(job, segment, keyCache);
    chunks.push(data);
    bytes += data.byteLength;

    job.done = index + 1;
    job.bytes = bytes;
    job.percent = Math.floor(((index + 1) / playlist.segments.length) * 100);
    sendProgress(
      job,
      'downloading',
      `Downloading ${job.done}/${job.total} segments`,
      false,
      false,
    );
  }

  throwIfAborted(job);
  job.state = 'saving';
  job.phase = 'Assembling file';
  sendProgress(job, 'saving', 'Assembling file', true, true);

  let blob;
  try {
    blob = new Blob(chunks, { type: mime });
  } catch {
    throw new Error('Could not assemble the file in memory. Try a shorter video.');
  }
  chunks.length = 0;
  const blobUrl = URL.createObjectURL(blob);
  job.blobUrl = blobUrl;
  job.percent = 100;

  await sendComplete({
    type: MSG.COMPLETE,
    epoch: job.epoch,
    kind: job.kind,
    jobId: job.id,
    itemId: job.itemId,
    tabId: job.tabId,
    name: filename,
    filename,
    blobUrl,
    size: blob.size,
    mime,
    live: playlist.live,
    variant: variant ? { height: variant.height, bandwidth: variant.bandwidth } : null,
  });
}

async function runDashJob(job, requestedSettings) {
  sendProgress(job, 'resolving', 'Reading DASH manifest', true, true);

  const manifest = await fetchText(job.url, job.controller.signal);
  const mpd = parseMpd(manifest.text, manifest.url);
  const selection = selectDashTracks(mpd, Number(requestedSettings.maxHeight) || 0);
  if (selection.warnings.length) {
    sendProgress(job, 'resolving', selection.warnings.join(' '), true, true);
  }

  const tracks = [];
  if (selection.video) tracks.push({ role: 'video', representation: selection.video });
  if (selection.audio) tracks.push({ role: 'audio', representation: selection.audio });
  if (!tracks.length) throw new Error('The DASH manifest has no downloadable tracks.');

  const totalSegments = tracks.reduce(
    (sum, track) =>
      sum + track.representation.segments.length + (track.representation.initialization ? 1 : 0),
    0,
  );
  if (totalSegments > 40_000) throw new Error('DASH stream has too many segments.');

  job.total = totalSegments;
  job.done = 0;
  job.bytes = 0;
  job.percent = 0;
  job.state = 'downloading';
  job.phase = 'Downloading DASH tracks';
  sendProgress(job, 'downloading', job.phase, false, true);

  const blobs = [];
  for (const track of tracks) {
    throwIfAborted(job);
    const blob = await downloadDashTrack(job, track.representation, track.role);
    blobs.push({ ...track, blob });
  }

  const video = blobs.find((track) => track.role === 'video') || null;
  const audio = blobs.find((track) => track.role === 'audio') || null;
  if (!video && !audio) throw new Error('No DASH media was downloaded.');

  let outputBlob;
  let extension;
  let mime;
  if (video && audio) {
    sendProgress(job, 'saving', 'Muxing video + audio locally', true, true);
    outputBlob = await muxDashTracks(job, video.blob, audio.blob);
    extension = '.mp4';
    mime = 'video/mp4';
  } else if (video) {
    outputBlob = video.blob;
    const isTs = /mp2t/i.test(video.representation.mimeType || '');
    extension = isTs ? '.ts' : '.mp4';
    mime = isTs ? 'video/mp2t' : 'video/mp4';
  } else {
    outputBlob = audio.blob;
    const isTs = /mp2t/i.test(audio.representation.mimeType || '');
    extension = isTs ? '.ts' : '.m4a';
    mime = isTs ? 'video/mp2t' : 'audio/mp4';
  }

  const base = suggestBaseName({ pageTitle: job.pageTitle, url: job.url });
  const quality = selection.video?.height
    ? `-${selection.video.height}p`
    : selection.audioOnly
      ? '-audio'
      : '';
  const filename = `${sanitizeFilename(`${base}${quality}`, 'media', 100)}${extension}`;
  job.name = filename;
  job.percent = 100;
  job.state = 'saving';
  job.phase = 'Assembling file';
  sendProgress(job, 'saving', 'Assembling file', true, true);

  const blobUrl = URL.createObjectURL(outputBlob);
  job.blobUrl = blobUrl;
  await sendComplete({
    type: MSG.COMPLETE,
    epoch: job.epoch,
    kind: job.kind,
    jobId: job.id,
    itemId: job.itemId,
    tabId: job.tabId,
    name: filename,
    filename,
    blobUrl,
    size: outputBlob.size,
    mime,
    dash: true,
  });
}

async function downloadDashTrack(job, representation, role) {
  const chunks = [];
  const fetchOne = async (resource) => {
    throwIfAborted(job);
    if (!isHttpUrl(resource.url)) {
      throw new Error('The DASH manifest references a non-HTTP(S) media URL.');
    }
    const data = await fetchResource(
      job,
      { url: resource.url, byterange: resource.range },
      new Map(),
    );
    chunks.push(data);
    job.bytes += data.byteLength;
    job.done += 1;
    job.percent = job.total ? Math.floor((job.done / job.total) * 100) : 0;
    sendProgress(
      job,
      'downloading',
      `Downloading ${role} ${job.done}/${job.total}`,
      false,
      false,
    );
  };

  if (representation.initialization) await fetchOne(representation.initialization);
  for (const segment of representation.segments) await fetchOne(segment);

  const type =
    representation.mimeType || (role === 'audio' ? 'audio/mp4' : 'video/mp4');
  return new Blob(chunks, { type });
}

async function muxDashTracks(job, videoBlob, audioBlob) {
  let output = null;
  try {
    const videoInput = new Input({ source: new BlobSource(videoBlob), formats: ALL_FORMATS });
    const audioInput = new Input({ source: new BlobSource(audioBlob), formats: ALL_FORMATS });
    output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });

    const videoPart = await Conversion.init({
      input: videoInput,
      output,
      audio: { discard: true },
      copy: { mode: 'forced' },
      composable: true,
    });
    const audioPart = await Conversion.init({
      input: audioInput,
      output,
      video: { discard: true },
      copy: { mode: 'forced' },
      composable: true,
    });

    if (!videoPart.isValid || !audioPart.isValid) {
      const reasons = [...videoPart.discardedTracks, ...audioPart.discardedTracks]
        .map((item) => item?.reason || item?.track?.type || 'unsupported track')
        .slice(0, 3)
        .join('; ');
      throw new Error(`Local video/audio muxing failed${reasons ? `: ${reasons}` : '.'}`);
    }

    await output.start();
    for (let until = 1; until <= 200_000; until += 1) {
      throwIfAborted(job);
      await Promise.all([
        videoPart.execute({ until }),
        audioPart.execute({ until }),
      ]);
      if (videoPart.state === 'done' && audioPart.state === 'done') break;
      if (until % 10 === 0) {
        sendProgress(job, 'saving', 'Muxing video + audio locally', true, true);
      }
      if (until === 200_000) throw new Error('Local muxing did not finish.');
    }
    await output.finalize();
    return new Blob([output.target.buffer], { type: 'video/mp4' });
  } catch (error) {
    if (output && typeof output.cancel === 'function') {
      await output.cancel().catch(() => {});
    }
    throw error;
  }
}

async function sendComplete(message) {  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await sendAndWait(message);
      if (!response || response.ok !== false) return;
      throw new Error(response.error || 'The browser could not save the file.');
    } catch (error) {
      lastError = error;
      await delay(500, null);
    }
  }
  throw lastError || new Error('The browser could not save the file.');
}

async function fetchText(url, signal) {
  const response = await fetchWithRetry(url, {
    credentials: 'include',
    cache: 'no-store',
    signal,
  });
  const text = (await response.text()).replace(/^\uFEFF/, '');
  return { text, url: response.url || url };
}

async function fetchResource(job, resource, keyCache) {
  const headers = {};
  if (resource.byterange) {
    const { offset, length } = resource.byterange;
    headers.Range = `bytes=${offset}-${offset + length - 1}`;
  }

  const response = await fetchWithRetry(resource.url, {
    credentials: 'include',
    cache: 'no-store',
    headers,
    signal: job.controller.signal,
  });

  let data = new Uint8Array(await response.arrayBuffer());
  if (resource.byterange) data = applyByteRange(data, response, resource.byterange);
  if (resource.key) data = await decryptResource(data, resource, job, keyCache);
  return data;
}

function applyByteRange(data, response, range) {
  if (response.status === 206) {
    if (data.byteLength < range.length) {
      throw new Error('The server returned a short byte-range response.');
    }
    return data.subarray(0, range.length);
  }
  // Some servers ignore Range and send the whole file; slice locally.
  if (response.status === 200) {
    if (range.offset + range.length > data.byteLength) {
      throw new Error('The server returned an incomplete byte-range response.');
    }
    return data.subarray(range.offset, range.offset + range.length);
  }
  throw new Error(`Unexpected HTTP ${response.status} for a byte-range request.`);
}

async function decryptResource(data, resource, job, keyCache) {
  const key = resource.key;
  if (key.method !== 'AES-128') {
    throw new Error(`Unsupported encryption: ${key.method}.`);
  }
  if (key.keyFormat && key.keyFormat !== 'identity') {
    throw new Error(`Unsupported HLS key format: ${key.keyFormat}.`);
  }
  if (!key.uri) throw new Error('The HLS playlist did not provide a key URI.');

  const keyBytes = await getKeyBytes(key.uri, job.controller.signal, keyCache);
  let iv;
  if (key.ivHex) {
    iv = parseIvHex(key.ivHex);
    if (!iv) throw new Error('The HLS playlist contains an invalid AES-128 IV.');
  } else if (resource.sequence === null || resource.sequence === undefined) {
    throw new Error('An encrypted HLS init segment is missing its required IV.');
  } else {
    iv = sequenceToIv(resource.sequence);
  }

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      keyBytes,
      { name: 'AES-CBC' },
      false,
      ['decrypt'],
    );
    const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, data);
    return new Uint8Array(plain);
  } catch {
    throw new Error('AES-128 decryption failed. The key or segment may be corrupt.');
  }
}

async function getKeyBytes(uri, signal, cache) {
  if (cache.has(uri)) return cache.get(uri);

  const promise = (async () => {
    const response = await fetchWithRetry(uri, {
      credentials: 'include',
      cache: 'no-store',
      signal,
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== 16) {
      throw new Error('An HLS AES-128 key must be exactly 16 bytes.');
    }
    return bytes;
  })();

  cache.set(uri, promise);
  try {
    return await promise;
  } catch (error) {
    cache.delete(uri);
    throw error;
  }
}

async function fetchWithRetry(url, init, attempts = 3) {
  if (!isHttpUrl(url)) throw new Error('Unsupported media URL scheme.');
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (init.signal?.aborted) throw abortError();

    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      lastError = new Error(`Network request failed: ${error?.message || error}`);
      await delay(400 * (attempt + 1), init.signal);
      continue;
    }

    if (response.ok) return response;
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      lastError = new Error(`HTTP ${response.status}`);
      await delay(500 * (attempt + 1), init.signal);
      continue;
    }
    throw new Error(`HTTP ${response.status}`);
  }
  throw lastError || new Error('Network request failed.');
}

function sendProgress(job, state, phase, indeterminate, force) {
  job.state = state;
  job.phase = phase;
  const now = Date.now();
  if (!force && now - job.lastProgressAt < 250 && job.done < job.total) return;
  job.lastProgressAt = now;

  sendToBackground({
    type: MSG.PROGRESS,
    epoch: job.epoch,
    kind: job.kind,
    jobId: job.id,
    itemId: job.itemId,
    tabId: job.tabId,
    name: job.name,
    state: job.state,
    phase: job.phase,
    done: job.done,
    total: job.total,
    bytes: job.bytes,
    percent: indeterminate ? 0 : job.percent,
    indeterminate: Boolean(indeterminate),
  });
}

function finishError(job, error) {
  if (job.state === 'canceled') return;
  const canceled = job.canceled || error?.name === 'AbortError';
  if (job.blobUrl) {
    URL.revokeObjectURL(job.blobUrl);
    job.blobUrl = '';
  }
  job.state = canceled ? 'canceled' : 'error';
  sendToBackground({
    type: MSG.ERROR,
    epoch: job.epoch,
    kind: job.kind,
    jobId: job.id,
    itemId: job.itemId,
    tabId: job.tabId,
    name: job.name,
    error: canceled ? 'Download canceled.' : friendlyError(error),
    canceled,
  });
  jobs.delete(job.id);
}

function friendlyError(error) {
  const raw = String(error?.message || error || 'Download failed.');
  if (/Failed to fetch|NetworkError|Load failed/i.test(raw)) {
    return 'Network request failed. The media URL may have expired or the server blocked the request.';
  }
  if (/HTTP 403|status(?: code)? 403/i.test(raw)) {
    return 'The server refused the request (HTTP 403). Reload the page and try again.';
  }
  if (/HTTP 404|status(?: code)? 404/i.test(raw)) {
    return 'The server returned HTTP 404. The media URL may have expired.';
  }
  if (/HTTP 429/i.test(raw)) {
    return 'The server is rate-limiting requests (HTTP 429). Wait a moment and retry.';
  }
  return raw.length > 320 ? `${raw.slice(0, 320)}…` : raw;
}

function chooseOutputExtension(playlist) {
  if (playlist.hasMap) return '.mp4';
  const paths = playlist.segments.map((segment) => {
    try {
      return new URL(segment.url).pathname.toLowerCase();
    } catch {
      return '';
    }
  });
  if (paths.length && paths.every((path) => path.endsWith('.aac'))) return '.aac';
  if (paths.length && paths.every((path) => path.endsWith('.mp3'))) return '.mp3';
  if (
    paths.length &&
    paths.every((path) => path.endsWith('.m4s') || path.endsWith('.mp4'))
  ) {
    return '.mp4';
  }
  return '.ts';
}

function mimeForExtension(extension) {
  if (extension === '.mp4') return 'video/mp4';
  if (extension === '.aac') return 'audio/aac';
  if (extension === '.mp3') return 'audio/mpeg';
  return 'video/mp2t';
}

function throwIfAborted(job) {
  if (job.controller.signal.aborted) throw abortError();
}

function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function snapshotJob(job) {
  return {
    id: job.id,
    epoch: job.epoch,
    kind: job.kind,
    itemId: job.itemId,
    tabId: job.tabId,
    name: job.name,
    state: job.state,
    phase: job.phase,
    done: job.done,
    total: job.total,
    bytes: job.bytes,
    percent: job.percent,
    createdAt: job.createdAt,
  };
}

function isExtensionBlobUrl(value) {
  return (
    typeof value === 'string' &&
    value.startsWith(`blob:chrome-extension://${chrome.runtime.id}/`)
  );
}

async function anchorDownload(blobUrl, filename) {
  if (!isExtensionBlobUrl(blobUrl)) throw new Error('Invalid blob URL.');
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = sanitizeFilename(filename, 'media', 150);
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
    for (const [id, job] of jobs) {
      if (job.blobUrl === blobUrl) jobs.delete(id);
    }
  }, 60_000);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (!message || message.target !== TARGET.OFFSCREEN) return false;

  switch (message.type) {
    case MSG.START:
      startJob(message)
        .then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({ ok: false, error: friendlyError(error) }));
      return true;

    case MSG.CANCEL: {
      const job = jobs.get(message.jobId);
      if (job) {
        job.canceled = true;
        job.controller.abort();
        if (job.blobUrl) {
          URL.revokeObjectURL(job.blobUrl);
          job.blobUrl = '';
          jobs.delete(job.id);
        }
      }
      sendResponse({ ok: true });
      return false;
    }

    case MSG.CANCEL_ALL:
      for (const job of jobs.values()) {
        job.canceled = true;
        job.controller.abort();
        if (job.blobUrl) {
          URL.revokeObjectURL(job.blobUrl);
          job.blobUrl = '';
        }
      }
      jobs.clear();
      sendResponse({ ok: true });
      return false;

    case MSG.REVOKE:
      if (isExtensionBlobUrl(message.blobUrl)) {
        URL.revokeObjectURL(message.blobUrl);
        for (const [id, job] of jobs) {
          if (job.blobUrl === message.blobUrl) jobs.delete(id);
        }
      }
      sendResponse({ ok: true });
      return false;

    case MSG.STATUS_QUERY:
      sendToBackground({
        type: MSG.JOB_SNAPSHOT,
        jobs: [...jobs.values()].map(snapshotJob),
      });
      sendResponse({ ok: true });
      return false;

    case MSG.ANCHOR_DOWNLOAD:
      anchorDownload(message.blobUrl, message.filename)
        .then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({ ok: false, error: friendlyError(error) }));
      return true;

    default:
      return false;
  }
});

window.addEventListener('pagehide', () => {
  for (const job of jobs.values()) {
    if (job.blobUrl) URL.revokeObjectURL(job.blobUrl);
    job.controller.abort();
  }
  jobs.clear();
});
