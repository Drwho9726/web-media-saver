import { MSG } from '../lib/shared.js';
import {
  basenameFromUrl,
  cleanPageTitle,
  formatBytes,
  isOpaqueMediaName,
} from '../lib/util.js';

const el = {
  tabTitle: document.getElementById('tab-title'),
  openOptions: document.getElementById('open-options'),
  privacyLink: document.getElementById('privacy-link'),
  pausedBanner: document.getElementById('paused-banner'),
  resumeDetection: document.getElementById('resume-detection'),
  jobs: document.getElementById('jobs'),
  countLabel: document.getElementById('count-label'),
  clearTab: document.getElementById('clear-tab'),
  mediaList: document.getElementById('media-list'),
  empty: document.getElementById('empty'),
  toast: document.getElementById('toast'),
};

const TERMINAL_JOB_STATES = new Set(['error', 'done', 'canceled']);

let tabId = -1;
let current = { items: [], jobs: [], settings: null, pageTitle: '', pageUrl: '' };
let refreshTimer = null;
let deferredMediaRefresh = false;
let toastTimer = null;
const jobStates = new Map();
const dismissedErrors = new Set();
/** item id -> {status:'loading'|'ready'|'error', qualities:Array, selected:number, error:string} */
const qualityState = new Map();
/** HLS item id -> {status, qualities, selected (variantKey), error} */
const hlsQualityState = new Map();
/** DASH item id -> {status, qualities, selected (representationId), error} */
const dashQualityState = new Map();

void init();

async function init() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = Number.isInteger(tab?.id) ? tab.id : -1;
  } catch {
    tabId = -1;
  }

  el.openOptions.addEventListener('click', () => {
    void chrome.runtime.openOptionsPage();
  });
  el.privacyLink.addEventListener('click', async (event) => {
    event.preventDefault();
    try {
      await chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#data') });
    } catch {
      void chrome.runtime.openOptionsPage();
    }
  });
  el.clearTab.addEventListener('click', clearTab);
  el.resumeDetection.addEventListener('click', resumeDetection);
  el.mediaList.addEventListener('click', onMediaClick);
  el.mediaList.addEventListener('change', onQualityChange);
  el.mediaList.addEventListener('focusout', onMediaFocusOut);
  el.jobs.addEventListener('click', onJobsClick);

  chrome.runtime.onMessage.addListener(onMessage);

  if (tabId < 0) {
    render();
    return;
  }
  await refresh();
}

function onMessage(message) {
  if (!message || typeof message !== 'object') return;
  // Messages addressed to another context (offscreen/background) are not UI.
  if (message.target) return;

  if (message.type === MSG.MEDIA_UPDATED && message.tabId === tabId) {
    scheduleRefresh(150);
  } else if (message.type === MSG.JOB && message.job?.tabId === tabId) {
    applyIncomingJob(message.job);
  } else if (
    message.type === MSG.SETTINGS_UPDATED ||
    message.type === MSG.DATA_CLEARED
  ) {
    scheduleRefresh(70);
  }
}

function noteJob(job) {
  const previous = jobStates.get(job.id);
  if (job.state === 'done' && previous !== 'done') {
    showToast(`Saved ${job.filename || job.name || 'file'}.`);
  } else if (job.state === 'error' && previous !== 'error') {
    showToast(job.error || 'Download failed.', true);
  }
  jobStates.set(job.id, job.state);
}

function applyIncomingJob(job) {
  noteJob(job);
  const hadActive = Boolean(activeJobForItem(job.itemId));
  upsertLocalJob(job);
  const hasActive = Boolean(activeJobForItem(job.itemId));

  renderJobs();
  if (job.itemId && hadActive !== hasActive) {
    syncItemActions(job.itemId);
  }
  syncEmptyState();
}

function upsertLocalJob(job) {
  const index = current.jobs.findIndex((candidate) => candidate.id === job.id);
  if (job.state === 'done' || job.state === 'canceled') {
    if (index >= 0) current.jobs.splice(index, 1);
    return;
  }
  if (index >= 0) {
    current.jobs[index] = job;
  } else {
    current.jobs.unshift(job);
  }
}

function activeJobForItem(itemId) {
  if (!itemId) return null;
  return (
    current.jobs.find(
      (job) => job.itemId === itemId && !TERMINAL_JOB_STATES.has(job.state),
    ) || null
  );
}

function isInteractingWithSelect() {
  const active = document.activeElement;
  return Boolean(active && active.tagName === 'SELECT' && el.mediaList.contains(active));
}

function onMediaFocusOut() {
  if (!deferredMediaRefresh) return;
  queueMicrotask(() => {
    if (!isInteractingWithSelect() && deferredMediaRefresh) {
      deferredMediaRefresh = false;
      renderItems();
    }
  });
}

function scheduleRefresh(delay = 120) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refresh();
  }, delay);
}

async function refresh() {
  if (tabId < 0) return;
  try {
    const response = await chrome.runtime.sendMessage({ type: MSG.GET_STATE, tabId });
    if (!response?.ok) {
      showToast(response?.error || 'Could not load this tab.', true);
      return;
    }
    current = response;
    for (const job of response.jobs) {
      if (!jobStates.has(job.id)) jobStates.set(job.id, job.state);
    }
    render();
  } catch {
    showToast('The background worker is unavailable. Reopen this panel.', true);
  }
}

function render() {
  const pageTitle =
    current.pageTitle || hostOf(current.pageUrl) || (tabId < 0 ? 'No active tab' : 'This tab');
  el.tabTitle.textContent = pageTitle;
  el.tabTitle.title = current.pageUrl || pageTitle;

  const detectionPaused = current.settings?.detectionEnabled === false;
  el.pausedBanner.hidden = !detectionPaused;

  const count = current.items.length;
  el.countLabel.textContent =
    count === 0 ? 'Detected media' : `${count} item${count === 1 ? '' : 's'}`;
  el.clearTab.hidden = count === 0 || tabId < 0;

  renderJobs();
  if (isInteractingWithSelect()) {
    deferredMediaRefresh = true;
  } else {
    deferredMediaRefresh = false;
    renderItems();
  }
  syncEmptyState();
}

function syncEmptyState() {
  const count = current.items.length;
  const hasJobs = !el.jobs.hidden;
  el.empty.hidden = count > 0 || hasJobs;
  if (!el.empty.hidden) {
    const strong = el.empty.querySelector('strong');
    const hint = el.empty.querySelector('.muted');
    if (tabId < 0) {
      strong.textContent = 'No active tab';
      hint.textContent = 'Open a page with a video or audio player and click the toolbar icon again.';
    } else if (isWeChatChannelsPage(current.pageUrl)) {
      strong.textContent = 'WeChat Channels preview page';
      hint.textContent =
        'WeChat Channels (weixin.qq.com/sph) only serves a static cover and QR code in desktop browsers — no video stream or decodeKey is requested here. Open the link in PC WeChat with a local sniffer/decryption tool instead.';
    } else {
      strong.textContent = 'No media detected yet';
      hint.textContent =
        'Start playback on this page, then reopen this panel. HLS playlists, DASH manifests, Bilibili playurl responses and direct audio/video requests are detected automatically.';
    }
  }
}

function renderItems() {
  el.mediaList.replaceChildren();
  for (const item of current.items) {
    el.mediaList.appendChild(buildItem(item));
  }
}

function rerenderItem(itemId) {
  const item = current.items.find((candidate) => candidate.id === itemId);
  if (!item) return;
  const existing = [...el.mediaList.children].find((node) => node.dataset.itemId === itemId);
  if (!existing) return;
  const active = existing.querySelector('select');
  if (active && document.activeElement === active) {
    deferredMediaRefresh = true;
    return;
  }
  existing.replaceWith(buildItem(item));
}

function syncItemActions(itemId) {
  const item = current.items.find((candidate) => candidate.id === itemId);
  if (!item) return;
  const existing = [...el.mediaList.children].find((node) => node.dataset.itemId === itemId);
  if (!existing) return;
  const actions = existing.querySelector('.media-actions');
  if (!actions) return;
  populateItemActions(actions, item);
}

function buildItem(item) {
  const li = document.createElement('li');
  li.className = 'media-item';
  li.dataset.itemId = item.id;

  const head = document.createElement('div');
  head.className = 'media-head';

  const main = document.createElement('div');
  main.className = 'media-main';

  const title = document.createElement('div');
  title.className = 'media-title';
  title.textContent = readableItemTitle(item);
  title.title = item.pageTitle
    ? `${cleanPageTitle(item.pageTitle, item.pageUrl) || item.pageTitle}${item.serverFilename ? ` (${item.serverFilename})` : ''}`
    : title.textContent;

  const meta = document.createElement('div');
  meta.className = 'media-meta';
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = kindLabel(item.kind);
  meta.appendChild(badge);
  meta.appendChild(dot());
  meta.appendChild(text(hostOf(item.url)));

  const details = itemDetails(item);
  if (details) {
    meta.appendChild(dot());
    meta.appendChild(text(details));
  }

  main.append(title, meta);

  const url = document.createElement('div');
  url.className = 'media-url';
  url.textContent =
    item.kind === 'bilibili'
      ? 'Bilibili playurl · DASH video + audio'
      : item.url;
  url.title = item.kind === 'bilibili' ? item.pageUrl || item.url : item.url;
  main.appendChild(url);

  if (item.kind === 'bilibili') {
    main.appendChild(buildQualityRow(item));
  } else if (item.kind === 'hls') {
    const row = buildManifestQualityRow(item, {
      stateMap: hlsQualityState,
      msgType: MSG.HLS_QUALITIES,
      idKey: 'key',
      datasetAttr: 'hlsItemId',
      prefix: 'hls-quality',
      ariaLabel: 'Actual HLS video quality',
      errorText: 'Could not read HLS qualities.',
    });
    if (row) main.appendChild(row);
  } else if (item.kind === 'dash') {
    const row = buildManifestQualityRow(item, {
      stateMap: dashQualityState,
      msgType: MSG.DASH_QUALITIES,
      idKey: 'id',
      datasetAttr: 'dashItemId',
      prefix: 'dash-quality',
      ariaLabel: 'Actual DASH video quality',
      errorText: 'Could not read DASH qualities.',
    });
    if (row) main.appendChild(row);
  }

  head.append(main);
  li.appendChild(head);

  const actions = document.createElement('div');
  actions.className = 'media-actions';
  populateItemActions(actions, item);
  li.appendChild(actions);
  return li;
}

function populateItemActions(actions, item) {
  actions.replaceChildren();
  const activeJob = activeJobForItem(item.id);

  const download = document.createElement('button');
  download.className = 'btn btn-primary';
  download.type = 'button';
  download.dataset.action = 'download';
  download.dataset.id = item.id;
  if (activeJob) {
    download.disabled = true;
    download.textContent = 'Downloading…';
  } else {
    download.textContent = 'Download';
    if (item.kind === 'dash') {
      download.title = 'Video and audio tracks are muxed locally into one MP4.';
    } else if (item.kind === 'bilibili') {
      download.title = 'Bilibili video and audio are downloaded and muxed locally into one MP4.';
    }
  }
  actions.append(download);

  if (activeJob) {
    const cancel = document.createElement('button');
    cancel.className = 'btn btn-danger';
    cancel.type = 'button';
    cancel.dataset.action = 'cancel';
    cancel.dataset.jobId = activeJob.id;
    cancel.textContent = 'Cancel';
    cancel.title = 'Stop this download';
    actions.append(cancel);
  }

  if (item.kind !== 'bilibili') {
    const copy = document.createElement('button');
    copy.className = 'btn btn-secondary';
    copy.type = 'button';
    copy.dataset.action = 'copy';
    copy.dataset.id = item.id;
    copy.textContent = 'Copy URL';
    actions.append(copy);
  }

  const remove = document.createElement('button');
  remove.className = 'btn btn-ghost';
  remove.type = 'button';
  remove.dataset.action = 'remove';
  remove.dataset.id = item.id;
  remove.title = 'Remove from this list';
  remove.setAttribute('aria-label', 'Remove from list');
  remove.textContent = '×';
  actions.append(remove);
}

function buildQualityRow(item) {
  const row = document.createElement('div');
  row.className = 'quality-row';

  const label = document.createElement('label');
  label.className = 'quality-label';
  label.textContent = 'Quality';
  label.htmlFor = `quality-${item.id}`;

  const select = document.createElement('select');
  select.className = 'quality-select';
  select.id = `quality-${item.id}`;
  select.dataset.itemId = item.id;
  select.setAttribute('aria-label', 'Actual Bilibili video quality');

  const state = qualityState.get(item.id);
  if (!state) {
    qualityState.set(item.id, {
      status: 'loading',
      qualities: [],
      selected: 0,
      error: '',
    });
    select.disabled = true;
    select.appendChild(new Option('Reading actual tracks…', ''));
    // Defer until the current render pass has finished.
    queueMicrotask(() => void loadQualities(item));
  } else if (state.status === 'loading') {
    select.disabled = true;
    select.appendChild(new Option('Reading actual tracks…', ''));
  } else if (state.status === 'error') {
    select.disabled = true;
    const option = new Option('Best available (automatic)', '');
    option.title = state.error || '';
    select.appendChild(option);
    select.title = state.error || '';
  } else if (!state.qualities.length) {
    select.disabled = true;
    select.appendChild(new Option('Single file · quality not selectable', ''));
  } else {
    for (const quality of state.qualities) {
      select.appendChild(new Option(quality.label, String(quality.qualityId)));
    }
    const selected = state.qualities.some(
      (quality) => Number(quality.qualityId) === Number(state.selected),
    )
      ? Number(state.selected)
      : Number(state.qualities[0].qualityId);
    state.selected = selected;
    select.value = String(selected);
    select.disabled = false;
    select.title = state.qualities
      .map((quality) => quality.label)
      .join('\n');
  }

  row.append(label, select);
  return row;
}

async function loadQualities(item) {
  const state = qualityState.get(item.id);
  if (!state || state.status !== 'loading') return;
  try {
    const response = await chrome.runtime.sendMessage({
      type: MSG.BILI_QUALITIES,
      tabId,
      id: item.id,
    });
    if (!current.items.some((candidate) => candidate.id === item.id)) return;
    if (response?.ok) {
      const qualities = Array.isArray(response.qualities) ? response.qualities : [];
      const cap = Number(current.settings?.maxHeight) || 0;
      const preferred =
        (cap && qualities.find((quality) => Number(quality.height) <= cap)) ||
        qualities[0];
      qualityState.set(item.id, {
        status: 'ready',
        qualities,
        selected: Number(preferred?.qualityId) || 0,
        error: '',
      });
    } else {
      qualityState.set(item.id, {
        status: 'error',
        qualities: [],
        selected: 0,
        error: response?.error || 'Could not read Bilibili qualities.',
      });
    }
  } catch {
    qualityState.set(item.id, {
      status: 'error',
      qualities: [],
      selected: 0,
      error: 'Could not read Bilibili qualities.',
    });
  }
  rerenderItem(item.id);
}

function readableItemTitle(item) {
  const cleanedTitle = cleanPageTitle(item.pageTitle, item.pageUrl);
  if (item.kind === 'bilibili') return cleanedTitle || 'Bilibili video';
  const fileLabel = item.serverFilename || basenameFromUrl(item.url);
  if (cleanedTitle && (!fileLabel || isOpaqueMediaName(fileLabel))) {
    return cleanedTitle;
  }
  return fileLabel || cleanedTitle || 'Media file';
}

function buildManifestQualityRow(item, config) {
  const state = config.stateMap.get(item.id);
  if (!state) {
    config.stateMap.set(item.id, {
      status: 'loading',
      qualities: [],
      selected: '',
      error: '',
    });
    queueMicrotask(() => void loadManifestQualities(item, config));
    return null;
  }
  if (state.status !== 'ready' || !state.qualities.length) return null;

  const row = document.createElement('div');
  row.className = 'quality-row';

  const label = document.createElement('label');
  label.className = 'quality-label';
  label.textContent = 'Quality';
  label.htmlFor = `${config.prefix}-${item.id}`;

  const select = document.createElement('select');
  select.className = 'quality-select';
  select.id = `${config.prefix}-${item.id}`;
  select.dataset[config.datasetAttr] = item.id;
  select.setAttribute('aria-label', config.ariaLabel);

  for (const quality of state.qualities) {
    select.appendChild(new Option(quality.label, String(quality[config.idKey])));
  }
  const selected = state.qualities.some(
    (quality) => quality[config.idKey] === state.selected,
  )
    ? state.selected
    : state.qualities[0][config.idKey];
  state.selected = selected;
  select.value = String(selected);
  select.title = state.qualities.map((quality) => quality.label).join('\n');

  row.append(label, select);
  return row;
}

async function loadManifestQualities(item, config) {
  const state = config.stateMap.get(item.id);
  if (!state || state.status !== 'loading') return;
  try {
    const response = await chrome.runtime.sendMessage({
      type: config.msgType,
      tabId,
      id: item.id,
    });
    if (!current.items.some((candidate) => candidate.id === item.id)) return;
    if (response?.ok) {
      const qualities = Array.isArray(response.qualities) ? response.qualities : [];
      const cap = Number(current.settings?.maxHeight) || 0;
      const preferred =
        (cap && qualities.find((quality) => Number(quality.height) <= cap)) ||
        qualities[0];
      config.stateMap.set(item.id, {
        status: 'ready',
        qualities,
        selected: preferred?.[config.idKey] || '',
        error: '',
      });
    } else {
      config.stateMap.set(item.id, {
        status: 'error',
        qualities: [],
        selected: '',
        error: response?.error || config.errorText,
      });
    }
  } catch {
    config.stateMap.set(item.id, {
      status: 'error',
      qualities: [],
      selected: '',
      error: config.errorText,
    });
  }
  rerenderItem(item.id);
}

function onQualityChange(event) {
  const biliSelect = event.target.closest('select[data-item-id]');
  if (biliSelect) {
    const state = qualityState.get(biliSelect.dataset.itemId);
    if (state?.status === 'ready') state.selected = Number(biliSelect.value) || 0;
    return;
  }
  const hlsSelect = event.target.closest('select[data-hls-item-id]');
  if (hlsSelect) {
    const state = hlsQualityState.get(hlsSelect.dataset.hlsItemId);
    if (state?.status === 'ready') state.selected = String(hlsSelect.value);
    return;
  }
  const dashSelect = event.target.closest('select[data-dash-item-id]');
  if (!dashSelect) return;
  const state = dashQualityState.get(dashSelect.dataset.dashItemId);
  if (state?.status === 'ready') state.selected = String(dashSelect.value);
}

function itemDetails(item) {
  if (item.kind === 'hls') return item.size ? `playlist · ${formatBytes(item.size)}` : 'playlist';
  if (item.kind === 'dash') return 'DASH stream';
  if (item.kind === 'bilibili') return 'Bilibili · DASH video + audio';
  return item.size ? formatBytes(item.size) : 'size unknown';
}

function kindLabel(kind) {
  if (kind === 'hls') return 'HLS';
  if (kind === 'dash') return 'DASH';
  if (kind === 'bilibili') return 'Bilibili';
  if (kind === 'audio') return 'Audio';
  return 'Video';
}

function hostOf(url) {
  try {
    return new URL(url).hostname || 'unknown host';
  } catch {
    return 'unknown host';
  }
}

function text(value) {
  return document.createTextNode(String(value));
}

function dot() {
  const span = document.createElement('span');
  span.className = 'dot';
  span.setAttribute('aria-hidden', 'true');
  return span;
}

function visibleJobsList() {
  const active = current.jobs.filter((job) => !TERMINAL_JOB_STATES.has(job.state));
  const errors = current.jobs.filter(
    (job) => job.state === 'error' && !dismissedErrors.has(job.id),
  );
  // Active jobs must never be crowded out by error cards.
  return [...active, ...errors].slice(0, 5);
}

function renderJobs() {
  const visible = visibleJobsList();
  el.jobs.hidden = visible.length === 0;
  if (visible.length === 0) {
    el.jobs.replaceChildren();
    return;
  }

  const activeCount = visible.filter((job) => !TERMINAL_JOB_STATES.has(job.state)).length;
  const existingHead = el.jobs.querySelector('.jobs-head');
  if (activeCount > 1) {
    if (!existingHead) {
      el.jobs.prepend(buildJobsHead(activeCount));
    } else {
      const label = existingHead.querySelector('.jobs-head-label');
      if (label) label.textContent = `${activeCount} active downloads`;
    }
  } else if (existingHead) {
    existingHead.remove();
  }

  const existingCards = new Map();
  for (const node of [...el.jobs.querySelectorAll('.job-card[data-job-id]')]) {
    existingCards.set(node.dataset.jobId, node);
  }

  const visibleIds = new Set(visible.map((job) => job.id));
  for (const [id, card] of existingCards) {
    if (!visibleIds.has(id)) card.remove();
  }

  // Reconcile cards in place so <button data-action="cancel"> is never
  // destroyed and recreated during progress updates.
  for (const job of visible) {
    const existing = existingCards.get(job.id);
    const isError = job.state === 'error';
    if (existing && existing.classList.contains('is-error') === isError) {
      updateJobCard(existing, job);
      el.jobs.appendChild(existing);
    } else {
      const card = buildJob(job);
      if (existing) existing.replaceWith(card);
      else el.jobs.appendChild(card);
    }
  }
}

function buildJobsHead(activeCount) {
  const head = document.createElement('div');
  head.className = 'jobs-head';

  const label = document.createElement('span');
  label.className = 'jobs-head-label';
  label.textContent = `${activeCount} active downloads`;

  const cancelAll = document.createElement('button');
  cancelAll.className = 'link';
  cancelAll.type = 'button';
  cancelAll.dataset.action = 'cancel-all';
  cancelAll.textContent = 'Cancel all';

  head.append(label, cancelAll);
  return head;
}

function buildJob(job) {
  const card = document.createElement('div');
  card.className = `job-card${job.state === 'error' ? ' is-error' : ''}`;
  card.dataset.jobId = job.id;

  const top = document.createElement('div');
  top.className = 'job-top';

  const left = document.createElement('div');
  left.style.minWidth = '0';
  const name = document.createElement('div');
  name.className = 'job-name';
  const phase = document.createElement('div');
  phase.className = 'job-phase';
  left.append(name, phase);
  top.appendChild(left);

  const pct = document.createElement('span');
  pct.className = 'muted job-percent';
  pct.style.fontSize = '11px';
  top.appendChild(pct);
  card.appendChild(top);

  if (job.state !== 'error') {
    const progress = document.createElement('div');
    progress.className = 'progress';
    const bar = document.createElement('span');
    bar.className = 'progress-bar';
    progress.appendChild(bar);
    card.appendChild(progress);
  }

  const foot = document.createElement('div');
  foot.className = 'job-foot';
  const stats = document.createElement('span');
  stats.className = 'job-stats';
  foot.appendChild(stats);

  if (job.state === 'error') {
    const dismiss = document.createElement('button');
    dismiss.className = 'link';
    dismiss.type = 'button';
    dismiss.dataset.action = 'dismiss';
    dismiss.dataset.jobId = job.id;
    dismiss.textContent = 'Dismiss';
    foot.appendChild(dismiss);
  } else {
    const cancel = document.createElement('button');
    cancel.className = 'btn btn-danger btn-compact';
    cancel.type = 'button';
    cancel.dataset.action = 'cancel';
    cancel.dataset.jobId = job.id;
    cancel.textContent = 'Cancel';
    foot.appendChild(cancel);
  }
  card.appendChild(foot);

  updateJobCard(card, job);
  return card;
}

function updateJobCard(card, job) {
  const name = card.querySelector('.job-name');
  const displayName = job.filename || job.name || 'Download';
  if (name) {
    name.textContent = displayName;
    name.title = displayName;
  }

  const phase = card.querySelector('.job-phase');
  if (phase) {
    phase.textContent = job.state === 'error' ? job.error : job.phase || job.state;
  }

  const pct = card.querySelector('.job-percent');
  if (pct) {
    const showPct = job.state !== 'error' && job.percent > 0;
    pct.hidden = !showPct;
    pct.textContent = showPct ? `${Math.min(100, Math.round(job.percent))}%` : '';
  }

  const progress = card.querySelector('.progress');
  const bar = card.querySelector('.progress-bar');
  if (progress && bar) {
    const indeterminate = !job.total && !job.percent;
    progress.classList.toggle('is-indeterminate', indeterminate);
    bar.style.setProperty('--progress', `${Math.max(0, Math.min(100, job.percent || 0))}%`);
  }

  const stats = card.querySelector('.job-stats');
  if (stats) {
    if (job.state === 'error') {
      stats.textContent = job.phase || 'Failed';
    } else {
      const bits = [];
      if (job.total) bits.push(`${job.done}/${job.total} segments`);
      if (job.bytes) bits.push(formatBytes(job.bytes));
      if (!bits.length) bits.push(job.phase || 'Starting');
      stats.textContent = bits.join(' · ');
    }
  }
}

async function onMediaClick(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  if (button.dataset.action === 'cancel') {
    await cancelJob(button.dataset.jobId, button);
    return;
  }

  const item = current.items.find((candidate) => candidate.id === button.dataset.id);
  if (!item) return;

  if (button.dataset.action === 'download') await downloadItem(item, button);
  else if (button.dataset.action === 'copy') await copyUrl(item.url);
  else if (button.dataset.action === 'remove') await removeItem(item.id);
}

async function downloadItem(item, button) {
  button.disabled = true;
  const original = button.textContent;
  button.textContent = 'Starting…';
  try {
    const quality = qualityState.get(item.id);
    const qualityId =
      item.kind === 'bilibili' && quality?.status === 'ready' && quality.qualities.length
        ? Number(quality.selected) || 0
        : 0;
    const hlsQuality = hlsQualityState.get(item.id);
    const variantKey =
      item.kind === 'hls' && hlsQuality?.status === 'ready' && hlsQuality.qualities.length
        ? String(hlsQuality.selected || '')
        : '';
    const dashQuality = dashQualityState.get(item.id);
    const representationId =
      item.kind === 'dash' && dashQuality?.status === 'ready' && dashQuality.qualities.length
        ? String(dashQuality.selected || '')
        : '';
    const response = await chrome.runtime.sendMessage({
      type: MSG.DOWNLOAD,
      tabId,
      id: item.id,
      qualityId,
      variantKey,
      representationId,
    });
    if (!response?.ok) {
      showToast(response?.error || 'Download failed.', true);
      button.disabled = false;
      button.textContent = original;
      return;
    }
    if (response.job) {
      applyIncomingJob(response.job);
    }
    showToast('Download started.');
  } catch {
    showToast('Could not reach the background worker.', true);
    button.disabled = false;
    button.textContent = original;
  }
}

async function copyUrl(url) {
  try {
    await navigator.clipboard.writeText(url);
    showToast('URL copied.');
    return;
  } catch {
    // Fall through to the legacy path.
  }
  const area = document.createElement('textarea');
  area.value = url;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  showToast(ok ? 'URL copied.' : 'Copy failed.', !ok);
}

async function removeItem(id) {
  try {
    await chrome.runtime.sendMessage({ type: MSG.REMOVE_ITEM, tabId, id });
    scheduleRefresh(0);
  } catch {
    showToast('Could not update the list.', true);
  }
}

async function clearTab() {
  try {
    await chrome.runtime.sendMessage({ type: MSG.CLEAR_TAB, tabId });
    showToast('Cleared for this tab.');
    scheduleRefresh(0);
  } catch {
    showToast('Could not clear the list.', true);
  }
}

async function resumeDetection() {
  const settings = { ...(current.settings || {}), detectionEnabled: true };
  try {
    await chrome.runtime.sendMessage({ type: MSG.SAVE_SETTINGS, settings });
    showToast('Detection resumed.');
    scheduleRefresh(0);
  } catch {
    showToast('Could not update settings.', true);
  }
}

async function onJobsClick(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  if (button.dataset.action === 'dismiss') {
    dismissJob(button.dataset.jobId);
    return;
  }
  if (button.dataset.action === 'cancel') {
    await cancelJob(button.dataset.jobId, button);
    return;
  }
  if (button.dataset.action === 'cancel-all') {
    await cancelAllJobs(button);
  }
}

function dismissJob(jobId) {
  if (!jobId) return;
  dismissedErrors.add(jobId);
  current.jobs = current.jobs.filter((job) => job.id !== jobId);
  renderJobs();
  syncEmptyState();
  void chrome.runtime.sendMessage({ type: MSG.DISMISS_JOB, jobId }).catch(() => {});
}

async function cancelJob(jobId, button) {
  if (!jobId) return;
  const previousText = button.textContent;
  button.disabled = true;
  button.textContent = 'Canceling…';
  try {
    const response = await chrome.runtime.sendMessage({ type: MSG.CANCEL, jobId });
    if (!response?.ok) {
      button.disabled = false;
      button.textContent = previousText;
      showToast(response?.error || 'Could not cancel the download.', true);
      return;
    }
    const target = current.jobs.find((job) => job.id === jobId);
    current.jobs = current.jobs.filter((job) => job.id !== jobId);
    renderJobs();
    if (target?.itemId) syncItemActions(target.itemId);
    syncEmptyState();
    showToast('Download canceled.');
  } catch {
    button.disabled = false;
    button.textContent = previousText;
    showToast('Could not cancel the download.', true);
  }
}

async function cancelAllJobs(button) {
  const previousText = button.textContent;
  button.disabled = true;
  button.textContent = 'Canceling…';
  try {
    const response = await chrome.runtime.sendMessage({ type: MSG.CANCEL_ALL });
    if (!response?.ok) {
      button.disabled = false;
      button.textContent = previousText;
      showToast(response?.error || 'Could not cancel downloads.', true);
      return;
    }
    const affectedItemIds = new Set(
      current.jobs.map((job) => job.itemId).filter(Boolean),
    );
    current.jobs = current.jobs.filter((job) => job.state === 'error');
    renderJobs();
    for (const itemId of affectedItemIds) syncItemActions(itemId);
    syncEmptyState();
    showToast('All downloads canceled.');
  } catch {
    button.disabled = false;
    button.textContent = previousText;
    showToast('Could not cancel downloads.', true);
  }
}

function showToast(message, isError = false) {
  el.toast.textContent = message;
  el.toast.classList.toggle('is-error', isError);
  el.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
    toastTimer = null;
  }, 3400);
}

function isWeChatChannelsPage(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === 'channels.weixin.qq.com' ||
      (parsed.hostname === 'weixin.qq.com' && parsed.pathname.startsWith('/sph/'))
    );
  } catch {
    return false;
  }
}
