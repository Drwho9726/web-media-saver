/**
 * Web Media Saver service worker.
 *
 * Responsibilities:
 *  - observe HTTP(S) requests and keep a per-tab list of media candidates
 *  - keep that list in chrome.storage.session (memory, cleared on browser exit)
 *  - route downloads to the browser (direct files) or the offscreen document
 *    (HLS assembly), then save via chrome.downloads
 *
 * No page content is read, nothing is injected into pages, and there are no
 * remote endpoints other than the media URLs the page itself requested.
 */

import {
  DEFAULT_SETTINGS,
  MAX_ITEMS_PER_TAB,
  MAX_JOBS,
  MAX_TABS,
  MSG,
  STORAGE_KEYS,
  TARGET,
  normalizeSettings,
} from './lib/shared.js';
import {
  contentRangeTotal,
  extensionForMime,
  extensionFromUrl,
  guessKindFromMime,
  guessKindFromUrl,
  isHttpUrl,
  joinDownloadPath,
  mediaId,
  normalizeUrl,
  parseContentDispositionFilename,
  suggestBaseName,
} from './lib/util.js';

const REQUEST_TYPES = ['media', 'xmlhttprequest', 'other', 'object', 'sub_frame', 'main_frame'];
const URL_FILTERS = { urls: ['http://*/*', 'https://*/*'], types: REQUEST_TYPES };
const ACTIVE_STATES = new Set(['starting', 'resolving', 'downloading', 'saving', 'waiting']);
const TERMINAL_STATES = new Set(['done', 'error', 'canceled']);

/** @type {Map<number, {pageUrl:string,pageTitle:string,updated:number,items:Map<string,object>}>} */
const mediaByTab = new Map();
/** @type {Map<number, {url:string,title:string,at:number}>} */
const tabMeta = new Map();
/** @type {Map<string, object>} */
const jobs = new Map();
/** @type {Map<number, string>} downloadId -> jobId for direct downloads */
const directDownloads = new Map();
/** @type {Map<number, {jobId:string, blobUrl:string}>} */
const blobDownloads = new Map();

let settings = { ...DEFAULT_SETTINGS };
let epoch = '';
let readyResolve;
const ready = new Promise((resolve) => {
  readyResolve = resolve;
});

let persistTimer = null;
let offscreenCreating = null;
const notifyTimers = new Map();

void bootstrap();

async function bootstrap() {
  try {
    const [storedSettings, storedMedia, storedEpoch] = await Promise.all([
      chrome.storage.local.get(STORAGE_KEYS.SETTINGS),
      chrome.storage.session.get(STORAGE_KEYS.MEDIA),
      chrome.storage.session.get(STORAGE_KEYS.EPOCH),
    ]);
    settings = normalizeSettings(storedSettings[STORAGE_KEYS.SETTINGS]);
    hydrateMedia(storedMedia[STORAGE_KEYS.MEDIA]);

    const savedEpoch = storedEpoch[STORAGE_KEYS.EPOCH];
    epoch = typeof savedEpoch === 'string' && savedEpoch ? savedEpoch : crypto.randomUUID();
    if (savedEpoch !== epoch) {
      await chrome.storage.session.set({ [STORAGE_KEYS.EPOCH]: epoch }).catch(() => {});
    }

    await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' }).catch(() => {});
    for (const tabId of mediaByTab.keys()) updateBadge(tabId);
  } catch (error) {
    console.warn('[Web Media Saver] init failed:', error?.message || error);
  } finally {
    readyResolve();
  }
}

function hydrateMedia(raw) {
  if (!raw || raw.version !== 1 || !raw.tabs || typeof raw.tabs !== 'object') return;
  for (const [rawTabId, entry] of Object.entries(raw.tabs)) {
    const tabId = Number(rawTabId);
    if (!Number.isInteger(tabId) || !entry || !Array.isArray(entry.items)) continue;
    const items = new Map();
    for (const item of entry.items.slice(0, MAX_ITEMS_PER_TAB)) {
      if (!item || typeof item.url !== 'string' || !isHttpUrl(item.url)) continue;
      items.set(item.id || mediaId(item.url), item);
    }
    mediaByTab.set(tabId, {
      pageUrl: typeof entry.pageUrl === 'string' ? entry.pageUrl : '',
      pageTitle: typeof entry.pageTitle === 'string' ? entry.pageTitle : '',
      updated: Number(entry.updated) || 0,
      items,
    });
  }
}

function serializeMedia() {
  pruneTabs();
  const tabs = {};
  for (const [tabId, entry] of mediaByTab) {
    if (!entry.items.size && !entry.pageUrl) continue;
    tabs[tabId] = {
      pageUrl: entry.pageUrl,
      pageTitle: entry.pageTitle,
      updated: entry.updated,
      items: [...entry.items.values()],
    };
  }
  return { version: 1, savedAt: Date.now(), tabs };
}

function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistMedia();
  }, 300);
}

async function persistMedia() {
  let data = serializeMedia();
  let payload;
  try {
    payload = JSON.stringify(data);
    // chrome.storage.session has a 10 MB quota. Drop the oldest tabs rather
    // than failing the whole write.
    while (payload.length > 8_000_000 && mediaByTab.size > 1) {
      const oldest = [...mediaByTab.entries()].sort((a, b) => a[1].updated - b[1].updated)[0];
      if (!oldest) break;
      mediaByTab.delete(oldest[0]);
      data = serializeMedia();
      payload = JSON.stringify(data);
    }
    await chrome.storage.session.set({ [STORAGE_KEYS.MEDIA]: data });
  } catch (error) {
    console.warn('[Web Media Saver] could not persist the session list:', error?.message || error);
  }
}

function pruneTabs() {
  if (mediaByTab.size <= MAX_TABS) return;
  const entries = [...mediaByTab.entries()].sort((a, b) => a[1].updated - b[1].updated);
  while (mediaByTab.size > MAX_TABS && entries.length) {
    mediaByTab.delete(entries.shift()[0]);
  }
}

function getTabState(tabId) {
  let state = mediaByTab.get(tabId);
  if (!state) {
    state = { pageUrl: '', pageTitle: '', updated: Date.now(), items: new Map() };
    mediaByTab.set(tabId, state);
  }
  return state;
}

async function getTabMeta(tabId, fallbackUrl) {
  const cached = tabMeta.get(tabId);
  const now = Date.now();
  if (cached && now - cached.at < 3000) return cached;

  let meta;
  try {
    const tab = await chrome.tabs.get(tabId);
    meta = { url: tab.url || fallbackUrl || '', title: tab.title || '', at: now };
  } catch {
    meta = { url: fallbackUrl || '', title: '', at: now };
  }
  tabMeta.set(tabId, meta);
  return meta;
}

function headersToMap(headers) {
  const map = new Map();
  for (const header of headers || []) {
    if (header?.name) map.set(String(header.name).toLowerCase(), String(header.value ?? ''));
  }
  return map;
}

function finiteInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : 0;
}

async function considerRequest(details, headers) {
  try {
    await ready;
    if (!settings.detectionEnabled) return;
    if (!details || !Number.isInteger(details.tabId) || details.tabId < 0) return;
    if (typeof details.url !== 'string') return;
    if (details.url.startsWith('chrome-extension://')) return;
    if (String(details.initiator || '').startsWith('chrome-extension://')) return;
    if (!isHttpUrl(details.url)) return;

    const url = normalizeUrl(details.url);
    const headerMap = headersToMap(headers);
    const rawContentType = headerMap.get('content-type') || '';
    const mime = rawContentType.split(';')[0].trim().toLowerCase() || '';

    if (
      mime === 'video/mp2t' ||
      mime === 'video/iso.segment' ||
      mime === 'text/html' ||
      mime === 'application/xhtml+xml' ||
      mime === 'application/json'
    ) {
      // A URL that looked like media can return an error/login page. Remove
      // the optimistic entry created by onBeforeRequest.
      if (headers) removeCandidate(details.tabId, url);
      return;
    }

    const kind = guessKindFromMime(mime) || guessKindFromUrl(url);
    if (!kind) return;

    const rangeTotal = headerMap.get('content-range')
      ? contentRangeTotal(headerMap.get('content-range'))
      : null;
    const contentLength = finiteInt(headerMap.get('content-length'));
    const size = rangeTotal || contentLength;
    if (headers && headerMap.has('content-length') && contentLength === 0) return;

    const id = mediaId(url);
    const now = Date.now();
    const tab = getTabState(details.tabId);
    const existing = tab.items.get(id);
    const meta = await getTabMeta(details.tabId, details.documentUrl);
    const serverFilename = parseContentDispositionFilename(
      headerMap.get('content-disposition') || '',
    );

    if (existing) {
      let changed = false;
      if (kind !== existing.kind) {
        existing.kind = kind;
        changed = true;
      }
      if (size && size > (existing.size || 0)) {
        existing.size = size;
        changed = true;
      }
      if (mime && mime !== existing.mime) {
        existing.mime = mime;
        changed = true;
      }
      if (serverFilename && !existing.serverFilename) {
        existing.serverFilename = serverFilename;
        changed = true;
      }
      existing.lastSeen = now;
      tab.updated = now;
      applyTabMetadata(tab, meta);
      if (changed) {
        schedulePersist();
        notifyMedia(details.tabId);
      }
      return;
    }

    if (tab.items.size >= MAX_ITEMS_PER_TAB) evictOldestItem(tab);
    const item = {
      id,
      url,
      kind,
      mime,
      size: size || 0,
      pageUrl: meta.url || details.documentUrl || '',
      pageTitle: meta.title || '',
      serverFilename,
      firstSeen: now,
      lastSeen: now,
    };
    tab.items.set(id, item);
    tab.updated = now;
    applyTabMetadata(tab, meta);
    // New items matter; write them through immediately instead of waiting for
    // the debounce timer, which may not survive service-worker suspension.
    void persistMedia();
    updateBadge(details.tabId);
    notifyMedia(details.tabId);
  } catch (error) {
    // Never log URLs: they can contain tokens.
    console.warn('[Web Media Saver] request skipped:', error?.message || error);
  }
}

function applyTabMetadata(tab, meta) {
  if (meta.title && !tab.pageTitle) {
    tab.pageTitle = meta.title;
    for (const item of tab.items.values()) {
      if (!item.pageTitle) item.pageTitle = meta.title;
    }
  }
  if (meta.url && !tab.pageUrl) tab.pageUrl = meta.url;
}

function removeCandidate(tabId, url) {
  const tab = mediaByTab.get(tabId);
  if (!tab) return;
  const id = mediaId(url);
  if (!tab.items.delete(id)) return;
  tab.updated = Date.now();
  schedulePersist();
  updateBadge(tabId);
  notifyMedia(tabId);
}

function evictOldestItem(tab) {
  let oldest = null;
  for (const item of tab.items.values()) {
    if (!oldest || item.lastSeen < oldest.lastSeen) oldest = item;
  }
  if (oldest) tab.items.delete(oldest.id);
}

function notifyMedia(tabId) {
  if (notifyTimers.has(tabId)) return;
  notifyTimers.set(
    tabId,
    setTimeout(() => {
      notifyTimers.delete(tabId);
      broadcast({
        type: MSG.MEDIA_UPDATED,
        tabId,
        count: mediaByTab.get(tabId)?.items.size || 0,
      });
    }, 250),
  );
}

function updateBadge(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  const active = [...jobs.values()].find(
    (job) => job.tabId === tabId && ACTIVE_STATES.has(job.state),
  );
  const count = mediaByTab.get(tabId)?.items.size || 0;

  let text = '';
  if (active) {
    text = active.percent > 0 ? `${Math.min(100, Math.floor(active.percent))}%` : '…';
  } else if (count > 0) {
    text = count > 99 ? '99+' : String(count);
  }
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}

function publicJob(job) {
  return {
    id: job.id,
    itemId: job.itemId,
    tabId: job.tabId,
    kind: job.kind,
    name: job.name,
    filename: job.filename || '',
    state: job.state,
    phase: job.phase || '',
    done: job.done || 0,
    total: job.total || 0,
    bytes: job.bytes || 0,
    percent: job.percent || 0,
    error: job.error || '',
    createdAt: job.createdAt || 0,
  };
}

function broadcastJob(job) {
  broadcast({ type: MSG.JOB, job: publicJob(job) });
}

function broadcast(message) {
  chrome.runtime.sendMessage(message).catch(() => {});
}

function trimJobs() {
  if (jobs.size <= MAX_JOBS) return;
  const terminal = [...jobs.values()]
    .filter((job) => TERMINAL_STATES.has(job.state))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  while (jobs.size > MAX_JOBS && terminal.length) {
    jobs.delete(terminal.shift().id);
  }
}

async function offscreenExists() {
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
    });
    return contexts.length > 0;
  } catch {
    return false;
  }
}

async function ensureOffscreen() {
  if (await offscreenExists()) return;
  if (offscreenCreating) {
    await offscreenCreating;
    return;
  }
  offscreenCreating = chrome.offscreen
    .createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['BLOBS'],
      justification: 'Assemble HLS segments into a local downloadable file.',
    })
    .catch((error) => {
      if (!String(error?.message || error).includes('Only a single offscreen document')) {
        throw error;
      }
    })
    .finally(() => {
      offscreenCreating = null;
    });
  await offscreenCreating;
}

async function sendToOffscreen(message) {
  await ensureOffscreen();
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const response = await chrome.runtime.sendMessage({
        target: TARGET.OFFSCREEN,
        ...message,
      });
      if (response && response.ok === true) return response;
      if (response && response.ok === false) {
        const error = new Error(
          response.error || 'The offscreen downloader reported an error.',
        );
        error.fatal = true;
        throw error;
      }
      lastError = new Error('The offscreen downloader did not respond.');
    } catch (error) {
      if (error?.fatal) throw error;
      lastError = error;
    }
    await sleep(120);
  }
  throw lastError || new Error('The offscreen downloader did not respond.');
}

/** Close the hidden document once no HLS job can still need it. */
async function maybeCloseOffscreen() {
  const busy = [...jobs.values()].some(
    (job) =>
      (job.kind === 'hls' || job.kind === 'dash') &&
      (ACTIVE_STATES.has(job.state) || job.state === 'saving'),
  );
  if (busy) return;
  if (!(await offscreenExists())) return;
  await chrome.offscreen.closeDocument().catch(() => {});
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startDownload(tabId, itemId) {
  const tab = mediaByTab.get(tabId);
  const item = tab?.items.get(itemId);
  if (!item) throw new Error('This media item is no longer in the list. Reload the page.');

  const activeForTab = [...jobs.values()].filter(
    (job) => job.tabId === tabId && ACTIVE_STATES.has(job.state),
  );
  if (activeForTab.length >= 3) {
    throw new Error('Too many active downloads for this tab. Wait for one to finish.');
  }

  const job = {
    id: crypto.randomUUID(),
    itemId: item.id,
    tabId,
    kind: item.kind,
    name:
      suggestBaseName({
        pageTitle: item.pageTitle,
        serverFilename: item.serverFilename,
        url: item.url,
      }) || 'media',
    url: item.url,
    state: 'starting',
    phase: 'Starting',
    done: 0,
    total: 0,
    bytes: 0,
    percent: 0,
    error: '',
    createdAt: Date.now(),
  };
  jobs.set(job.id, job);
  trimJobs();
  updateBadge(tabId);
  broadcastJob(job);

  try {
    if (item.kind === 'hls' || item.kind === 'dash') {
      await sendToOffscreen({
        type: MSG.START,
        epoch,
        job: { id: job.id, tabId },
        item: {
          id: item.id,
          kind: item.kind,
          url: item.url,
          pageTitle: item.pageTitle,
          serverFilename: item.serverFilename,
          mime: item.mime,
        },
        settings: { maxHeight: settings.maxHeight },
      });
      job.state = 'resolving';
      job.phase = item.kind === 'dash' ? 'Reading DASH manifest' : 'Reading playlist';
      broadcastJob(job);
    } else {
      await startDirectDownload(job, item);
    }
  } catch (error) {
    job.state = 'error';
    job.error = humanError(error);
    broadcastJob(job);
    updateBadge(tabId);
    return { ok: false, error: job.error };
  }

  return { ok: true, job: publicJob(job) };
}

async function startDirectDownload(job, item) {
  const extension =
    extensionFromUrl(item.url) || extensionForMime(item.mime) || (item.kind === 'audio' ? '.m4a' : '.mp4');
  const base = suggestBaseName({
    pageTitle: item.pageTitle,
    serverFilename: item.serverFilename,
    url: item.url,
  });
  const filename = `${base}${extension}`;
  job.filename = filename;
  job.state = 'saving';
  job.phase = 'Starting browser download';
  broadcastJob(job);

  const downloadId = await chrome.downloads.download({
    url: item.url,
    filename: joinDownloadPath(settings.folder, filename),
    conflictAction: 'uniquify',
    saveAs: settings.saveAs,
  });

  job.downloadId = downloadId;
  job.phase = 'Browser download in progress';
  directDownloads.set(downloadId, job.id);
  broadcastJob(job);
}

function isExtensionBlobUrl(value) {
  return (
    typeof value === 'string' &&
    value.startsWith(`blob:chrome-extension://${chrome.runtime.id}/`)
  );
}

function getOrCreateJob(message) {
  let job = jobs.get(message.jobId);
  if (job) return job;
  if (typeof message.jobId !== 'string' || !Number.isInteger(message.tabId)) return null;

  job = {
    id: message.jobId,
    itemId: typeof message.itemId === 'string' ? message.itemId : '',
    tabId: message.tabId,
    kind: message.kind === 'dash' ? 'dash' : 'hls',
    name: typeof message.name === 'string' ? message.name : 'media',
    state: 'resolving',
    phase: '',
    done: 0,
    total: 0,
    bytes: 0,
    percent: 0,
    error: '',
    createdAt: Date.now(),
  };
  jobs.set(job.id, job);
  trimJobs();
  return job;
}

function handleProgress(message) {
  const job = getOrCreateJob(message);
  if (!job || TERMINAL_STATES.has(job.state)) return;
  if (typeof message.name === 'string' && message.name) job.name = message.name;
  job.state = typeof message.state === 'string' ? message.state : job.state;
  job.phase = typeof message.phase === 'string' ? message.phase : job.phase;
  job.done = finiteInt(message.done);
  job.total = finiteInt(message.total);
  job.bytes = finiteInt(message.bytes);
  job.percent = Math.max(0, Math.min(100, Number(message.percent) || 0));
  broadcastJob(job);
  updateBadge(job.tabId);
}

async function handleComplete(message) {
  if (!isExtensionBlobUrl(message.blobUrl)) {
    throw new Error('The downloader returned an invalid blob URL.');
  }
  const job = getOrCreateJob(message);
  if (!job) throw new Error('Unknown download job.');
  // Idempotent: the offscreen document retries this message if the worker
  // was suspended mid-call.
  if (job.saveAttempted || job.downloadId || job.state === 'done') {
    return { ok: true };
  }
  job.saveAttempted = true;
  const filename = String(message.filename || job.filename || 'media.ts');
  job.filename = filename;
  job.state = 'saving';
  job.phase = 'Saving to Downloads';
  job.percent = 100;
  job.bytes = finiteInt(message.size) || job.bytes;
  broadcastJob(job);
  updateBadge(job.tabId);

  const path = joinDownloadPath(settings.folder, filename);
  try {
    const downloadId = await chrome.downloads.download({
      url: message.blobUrl,
      filename: path,
      conflictAction: 'uniquify',
      saveAs: settings.saveAs,
    });
    job.downloadId = downloadId;
    job.phase = 'Writing file';
    blobDownloads.set(downloadId, { jobId: job.id, blobUrl: message.blobUrl });
    broadcastJob(job);
    updateBadge(job.tabId);
  } catch (error) {
    // chrome.downloads may reject blob URLs on some platforms. Fall back to
    // an anchor click inside the offscreen document.
    try {
      await sendToOffscreen({
        type: MSG.ANCHOR_DOWNLOAD,
        blobUrl: message.blobUrl,
        filename,
      });
      job.state = 'done';
      job.phase = 'Saved via browser';
      broadcastJob(job);
      updateBadge(job.tabId);
    } catch (fallbackError) {
      job.state = 'error';
      job.error = humanError(fallbackError || error);
      broadcastJob(job);
      updateBadge(job.tabId);
      void sendToOffscreen({
        type: MSG.REVOKE,
        blobUrl: message.blobUrl,
      }).catch(() => {});
    }
  }
}

function handleOffscreenError(message) {
  const job = getOrCreateJob(message);
  if (!job) return;
  job.state = message.canceled ? 'canceled' : 'error';
  job.phase = message.canceled ? 'Canceled' : 'Failed';
  job.error = typeof message.error === 'string' ? message.error : 'Download failed.';
  broadcastJob(job);
  updateBadge(job.tabId);
}

function handleJobSnapshot(message) {
  if (!Array.isArray(message.jobs)) return;
  const touchedTabs = new Set();
  for (const snapshot of message.jobs) {
    if (!snapshot || typeof snapshot.id !== 'string') continue;
    if (snapshot.epoch !== epoch) continue;
    let job = jobs.get(snapshot.id);
    if (!job) {
      job = getOrCreateJob({ ...snapshot, jobId: snapshot.id });
      if (!job) continue;
    }
    if (TERMINAL_STATES.has(job.state)) continue;
    job.state = typeof snapshot.state === 'string' ? snapshot.state : job.state;
    job.phase = typeof snapshot.phase === 'string' ? snapshot.phase : job.phase;
    job.done = finiteInt(snapshot.done);
    job.total = finiteInt(snapshot.total);
    job.bytes = finiteInt(snapshot.bytes);
    job.percent = Number(snapshot.percent) || 0;
    job.name = snapshot.name || job.name;
    broadcastJob(job);
    touchedTabs.add(job.tabId);
  }
  for (const tabId of touchedTabs) updateBadge(tabId);
}

async function cancelJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return { ok: false, error: 'Unknown download.' };
  if (job.downloadId) await chrome.downloads.cancel(job.downloadId).catch(() => {});
  if ((job.kind === 'hls' || job.kind === 'dash') && (await offscreenExists())) {
    await sendToOffscreen({ type: MSG.CANCEL, jobId }).catch(() => {});
  }
  job.state = 'canceled';
  job.phase = 'Canceled';
  broadcastJob(job);
  updateBadge(job.tabId);
  return { ok: true };
}

async function cancelAllJobs() {
  for (const job of jobs.values()) {
    if (job.downloadId) await chrome.downloads.cancel(job.downloadId).catch(() => {});
    if (ACTIVE_STATES.has(job.state)) {
      job.state = 'canceled';
      job.phase = 'Canceled';
      broadcastJob(job);
      updateBadge(job.tabId);
    }
  }
  if (await offscreenExists()) {
    await sendToOffscreen({ type: MSG.CANCEL_ALL }).catch(() => {});
  }
}

async function clearAllData() {
  await ready;
  // Rotate the epoch first so in-flight offscreen messages from the old
  // session are ignored instead of repopulating the list after the clear.
  epoch = crypto.randomUUID();
  await chrome.storage.session.set({ [STORAGE_KEYS.EPOCH]: epoch }).catch(() => {});

  const tabIds = [...mediaByTab.keys()];
  mediaByTab.clear();
  tabMeta.clear();
  await cancelAllJobs().catch(() => {});
  jobs.clear();
  await chrome.storage.session.remove(STORAGE_KEYS.MEDIA).catch(() => {});
  await chrome.storage.local.remove(STORAGE_KEYS.SETTINGS).catch(() => {});
  settings = { ...DEFAULT_SETTINGS };
  for (const tabId of tabIds) {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    notifyMedia(tabId);
  }
  broadcast({ type: MSG.DATA_CLEARED });
  broadcast({ type: MSG.SETTINGS_UPDATED, settings });
  return { ok: true };
}

function dataSummary() {
  const tabs = [...mediaByTab.entries()]
    .map(([tabId, tab]) => ({
      tabId,
      pageUrl: tab.pageUrl,
      pageTitle: tab.pageTitle,
      count: tab.items.size,
    }))
    .filter((tab) => tab.count > 0);
  return {
    settings,
    tabs,
    totalItems: tabs.reduce((sum, tab) => sum + tab.count, 0),
    activeJobs: [...jobs.values()].filter((job) => ACTIVE_STATES.has(job.state)).length,
    storageKeys: { ...STORAGE_KEYS },
    version: chrome.runtime.getManifest().version,
  };
}

function exportData() {
  return {
    app: 'web-media-saver',
    version: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    settings,
    detections: serializeMedia(),
    jobs: [...jobs.values()].map(publicJob),
  };
}

async function getState(tabId) {
  const tab = mediaByTab.get(tabId);
  const items = tab
    ? [...tab.items.values()].sort((a, b) => (b.firstSeen || 0) - (a.firstSeen || 0))
    : [];
  const tabJobs = [...jobs.values()]
    .filter(
      (job) =>
        job.tabId === tabId &&
        (ACTIVE_STATES.has(job.state) || job.state === 'error'),
    )
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .map(publicJob);

  if (await offscreenExists()) {
    void sendToOffscreen({ type: MSG.STATUS_QUERY }).catch(() => {});
  }

  return {
    ok: true,
    tabId,
    pageUrl: tab?.pageUrl || '',
    pageTitle: tab?.pageTitle || '',
    items,
    jobs: tabJobs,
    settings,
  };
}

async function saveSettings(raw) {
  const next = normalizeSettings(raw);
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  settings = next;
  broadcast({ type: MSG.SETTINGS_UPDATED, settings });
  if (!next.detectionEnabled) {
    for (const tabId of mediaByTab.keys()) {
      chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    }
  } else {
    for (const tabId of mediaByTab.keys()) updateBadge(tabId);
  }
  return { ok: true, settings: next };
}

async function handleMessage(message, sender) {
  if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
    return { ok: false, error: 'Invalid message.' };
  }
  // Commands addressed to the offscreen document are handled there.
  if (message.target === TARGET.OFFSCREEN) return undefined;

  await ready;

  const fromOffscreen =
    typeof sender?.url === 'string' && sender.url.includes('/offscreen/offscreen.html');
  const fromCurrentSession = message.epoch === epoch;

  switch (message.type) {
    case MSG.PROGRESS:
      if (fromOffscreen && fromCurrentSession) handleProgress(message);
      return { ok: true };
    case MSG.COMPLETE:
      if (fromOffscreen && fromCurrentSession) await handleComplete(message);
      return { ok: true };
    case MSG.ERROR:
      if (fromOffscreen && fromCurrentSession) handleOffscreenError(message);
      return { ok: true };
    case MSG.JOB_SNAPSHOT:
      if (fromOffscreen) handleJobSnapshot(message);
      return { ok: true };
    case MSG.GET_STATE: {
      if (!Number.isInteger(message.tabId) || message.tabId < 0) {
        return { ok: false, error: 'Invalid tab.' };
      }
      return await getState(message.tabId);
    }
    case MSG.DOWNLOAD:
      if (!Number.isInteger(message.tabId) || message.tabId < 0 || typeof message.id !== 'string') {
        return { ok: false, error: 'Invalid download request.' };
      }
      return await startDownload(message.tabId, message.id);
    case MSG.CANCEL:
      if (typeof message.jobId !== 'string') return { ok: false, error: 'Invalid job.' };
      return await cancelJob(message.jobId);
    case MSG.CANCEL_ALL:
      await cancelAllJobs();
      return { ok: true };
    case MSG.REMOVE_ITEM: {
      const tab = mediaByTab.get(message.tabId);
      if (!tab || typeof message.id !== 'string') return { ok: false, error: 'Unknown item.' };
      tab.items.delete(message.id);
      tab.updated = Date.now();
      schedulePersist();
      updateBadge(message.tabId);
      notifyMedia(message.tabId);
      return { ok: true };
    }
    case MSG.CLEAR_TAB: {
      if (!Number.isInteger(message.tabId)) return { ok: false, error: 'Invalid tab.' };
      mediaByTab.delete(message.tabId);
      tabMeta.delete(message.tabId);
      schedulePersist();
      updateBadge(message.tabId);
      notifyMedia(message.tabId);
      return { ok: true };
    }
    case MSG.CLEAR_ALL:
      return await clearAllData();
    case MSG.GET_SETTINGS:
      return { ok: true, settings };
    case MSG.SAVE_SETTINGS:
      return await saveSettings(message.settings);
    case MSG.GET_DATA_SUMMARY:
      return { ok: true, summary: dataSummary() };
    case MSG.EXPORT_DATA:
      return { ok: true, data: exportData() };
    default:
      return { ok: false, error: 'Unknown request.' };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (!message || typeof message !== 'object') return false;
  if (message.target === TARGET.OFFSCREEN) return false;

  handleMessage(message, sender)
    .then((result) => sendResponse(result ?? { ok: true }))
    .catch((error) => {
      console.warn('[Web Media Saver] request failed:', error?.message || error);
      sendResponse({ ok: false, error: humanError(error) });
    });
  return true;
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    void considerRequest(details, null);
  },
  URL_FILTERS,
);

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    void considerRequest(details, details.responseHeaders || []);
  },
  URL_FILTERS,
  ['responseHeaders'],
);

chrome.tabs.onRemoved.addListener((tabId) => {
  void ready.then(() => {
    mediaByTab.delete(tabId);
    tabMeta.delete(tabId);
    schedulePersist();
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  void ready.then(() => {
    const tab = mediaByTab.get(tabId);
    if (tab) {
      mediaByTab.delete(tabId);
      updateBadge(tabId);
      notifyMedia(tabId);
      schedulePersist();
    }
    tabMeta.delete(tabId);
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[STORAGE_KEYS.SETTINGS]) return;
  settings = normalizeSettings(changes[STORAGE_KEYS.SETTINGS].newValue);
  broadcast({ type: MSG.SETTINGS_UPDATED, settings });
});

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state) return;
  const state = delta.state.current;
  if (state !== 'complete' && state !== 'interrupted') return;

  const directJobId = directDownloads.get(delta.id);
  const blobInfo = blobDownloads.get(delta.id);
  if (!directJobId && !blobInfo) return;

  directDownloads.delete(delta.id);
  blobDownloads.delete(delta.id);
  if (blobInfo) {
    void (async () => {
      if (await offscreenExists()) {
        await sendToOffscreen({ type: MSG.REVOKE, blobUrl: blobInfo.blobUrl }).catch(() => {});
      }
      await maybeCloseOffscreen();
    })();
  }

  const job = jobs.get(directJobId || blobInfo?.jobId);
  if (!job) return;
  if (state === 'complete') {
    job.state = 'done';
    job.phase = 'Saved';
    job.percent = 100;
    job.error = '';
  } else {
    job.state = 'error';
    job.phase = 'Failed';
    job.error = delta.error?.current
      ? `Download interrupted (${delta.error.current}).`
      : 'Download interrupted.';
  }
  broadcastJob(job);
  updateBadge(job.tabId);
});

chrome.runtime.onInstalled.addListener(() => {
  void ready.then(async () => {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS).catch(() => ({}));
    if (!stored[STORAGE_KEYS.SETTINGS]) {
      await chrome.storage.local
        .set({ [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS })
        .catch(() => {});
    }
  });
});

function humanError(error) {
  const raw = String(error?.message || error || 'Unknown error');
  if (/Failed to fetch|NetworkError|Load failed/i.test(raw)) {
    return 'Network request failed. The media URL may have expired or the server blocked the request. Reload the page and try again.';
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
