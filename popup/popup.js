import { MSG } from '../lib/shared.js';
import { basenameFromUrl, formatBytes } from '../lib/util.js';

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

let tabId = -1;
let current = { items: [], jobs: [], settings: null, pageTitle: '', pageUrl: '' };
let refreshTimer = null;
let toastTimer = null;
const jobStates = new Map();
const dismissedErrors = new Set();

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
    scheduleRefresh(80);
  } else if (message.type === MSG.JOB && message.job?.tabId === tabId) {
    noteJob(message.job);
    scheduleRefresh(70);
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
  renderItems();

  const hasJobs = current.jobs.length > 0;
  el.empty.hidden = count > 0 || hasJobs;
  if (!el.empty.hidden) {
    const strong = el.empty.querySelector('strong');
    const hint = el.empty.querySelector('.muted');
    if (tabId < 0) {
      strong.textContent = 'No active tab';
      hint.textContent = 'Open a page with a video or audio player and click the toolbar icon again.';
    } else {
      strong.textContent = 'No media detected yet';
      hint.textContent =
        'Start playback on this page, then reopen this panel. HLS playlists, DASH manifests and direct audio/video requests are detected automatically.';
    }
  }
}

function renderItems() {
  el.mediaList.replaceChildren();
  for (const item of current.items) {
    el.mediaList.appendChild(buildItem(item));
  }
}

function buildItem(item) {
  const li = document.createElement('li');
  li.className = 'media-item';

  const head = document.createElement('div');
  head.className = 'media-head';

  const main = document.createElement('div');
  main.className = 'media-main';

  const title = document.createElement('div');
  title.className = 'media-title';
  title.textContent =
    item.serverFilename || basenameFromUrl(item.url) || item.pageTitle || 'Media file';
  title.title = title.textContent;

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
  url.textContent = item.url;
  url.title = item.url;
  main.appendChild(url);

  head.append(main);
  li.appendChild(head);

  const actions = document.createElement('div');
  actions.className = 'media-actions';

  const activeJob = current.jobs.find(
    (job) => job.itemId === item.id && !['error', 'done', 'canceled'].includes(job.state),
  );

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
    }
  }

  const copy = document.createElement('button');
  copy.className = 'btn btn-secondary';
  copy.type = 'button';
  copy.dataset.action = 'copy';
  copy.dataset.id = item.id;
  copy.textContent = 'Copy URL';

  const remove = document.createElement('button');
  remove.className = 'btn btn-ghost';
  remove.type = 'button';
  remove.dataset.action = 'remove';
  remove.dataset.id = item.id;
  remove.title = 'Remove from this list';
  remove.setAttribute('aria-label', 'Remove from list');
  remove.textContent = '×';

  actions.append(download, copy, remove);
  li.appendChild(actions);
  return li;
}

function itemDetails(item) {
  if (item.kind === 'hls') return item.size ? `playlist · ${formatBytes(item.size)}` : 'playlist';
  if (item.kind === 'dash') return 'DASH stream';
  return item.size ? formatBytes(item.size) : 'size unknown';
}

function kindLabel(kind) {
  if (kind === 'hls') return 'HLS';
  if (kind === 'dash') return 'DASH';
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

function renderJobs() {
  el.jobs.replaceChildren();
  const visible = current.jobs
    .filter((job) => (job.state === 'error' ? !dismissedErrors.has(job.id) : true))
    .slice(0, 3);

  el.jobs.hidden = visible.length === 0;
  for (const job of visible) el.jobs.appendChild(buildJob(job));
}

function buildJob(job) {
  const card = document.createElement('div');
  card.className = `job-card${job.state === 'error' ? ' is-error' : ''}`;

  const top = document.createElement('div');
  top.className = 'job-top';

  const left = document.createElement('div');
  left.style.minWidth = '0';
  const name = document.createElement('div');
  name.className = 'job-name';
  name.textContent = job.filename || job.name || 'Download';
  name.title = name.textContent;
  const phase = document.createElement('div');
  phase.className = 'job-phase';
  phase.textContent = job.state === 'error' ? job.error : job.phase || job.state;
  left.append(name, phase);
  top.appendChild(left);

  if (job.state !== 'error' && job.percent > 0) {
    const pct = document.createElement('span');
    pct.className = 'muted';
    pct.style.fontSize = '11px';
    pct.textContent = `${Math.min(100, Math.round(job.percent))}%`;
    top.appendChild(pct);
  }
  card.appendChild(top);

  if (job.state !== 'error') {
    const progress = document.createElement('div');
    progress.className = 'progress';
    if (!job.total && !job.percent) progress.classList.add('is-indeterminate');
    const bar = document.createElement('span');
    bar.className = 'progress-bar';
    bar.style.setProperty('--progress', `${Math.max(0, Math.min(100, job.percent || 0))}%`);
    progress.appendChild(bar);
    card.appendChild(progress);
  }

  const foot = document.createElement('div');
  foot.className = 'job-foot';
  const stats = document.createElement('span');
  if (job.state === 'error') {
    stats.textContent = job.phase || 'Failed';
  } else {
    const bits = [];
    if (job.total) bits.push(`${job.done}/${job.total} segments`);
    if (job.bytes) bits.push(formatBytes(job.bytes));
    if (!bits.length) bits.push(job.phase || 'Starting');
    stats.textContent = bits.join(' · ');
  }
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
    cancel.className = 'link';
    cancel.type = 'button';
    cancel.dataset.action = 'cancel';
    cancel.dataset.jobId = job.id;
    cancel.textContent = 'Cancel';
    foot.appendChild(cancel);
  }
  card.appendChild(foot);
  return card;
}

async function onMediaClick(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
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
    const response = await chrome.runtime.sendMessage({
      type: MSG.DOWNLOAD,
      tabId,
      id: item.id,
    });
    if (!response?.ok) {
      showToast(response?.error || 'Download failed.', true);
      button.disabled = false;
      button.textContent = original;
      return;
    }
    showToast('Download started.');
    scheduleRefresh(0);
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
    dismissedErrors.add(button.dataset.jobId);
    render();
    return;
  }
  if (button.dataset.action === 'cancel') {
    button.disabled = true;
    try {
      await chrome.runtime.sendMessage({ type: MSG.CANCEL, jobId: button.dataset.jobId });
      showToast('Download canceled.');
      scheduleRefresh(0);
    } catch {
      showToast('Could not cancel the download.', true);
    }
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
