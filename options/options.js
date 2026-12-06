import { MAX_HEIGHT_OPTIONS, MSG } from '../lib/shared.js';

const el = {
  version: document.getElementById('version'),
  detection: document.getElementById('detection-enabled'),
  maxHeight: document.getElementById('max-height'),
  folder: document.getElementById('folder'),
  saveAs: document.getElementById('save-as'),
  saveStatus: document.getElementById('save-status'),
  summary: document.getElementById('data-summary'),
  exportData: document.getElementById('export-data'),
  clearData: document.getElementById('clear-data'),
  toast: document.getElementById('toast'),
};

let currentSettings = null;
let toastTimer = null;
let statusTimer = null;

void init();

async function init() {
  el.version.textContent = `v${chrome.runtime.getManifest().version}`;
  buildQualityOptions();
  bindEvents();
  await loadSettings();
  await refreshSummary();
  if (location.hash === '#data') {
    document.getElementById('data')?.scrollIntoView({ block: 'start' });
  }
}

function buildQualityOptions() {
  const auto = new Option('Auto (best available)', '0');
  el.maxHeight.add(auto);
  for (const height of MAX_HEIGHT_OPTIONS) {
    el.maxHeight.add(new Option(`${height}p or lower`, String(height)));
  }
}

function bindEvents() {
  for (const input of [el.detection, el.maxHeight, el.saveAs]) {
    input.addEventListener('change', () => void saveSettings());
  }
  el.folder.addEventListener('change', () => void saveSettings());
  el.exportData.addEventListener('click', () => void exportData());
  el.clearData.addEventListener('click', () => void clearData());
}

async function loadSettings() {
  try {
    const response = await chrome.runtime.sendMessage({ type: MSG.GET_SETTINGS });
    if (response?.ok) applySettings(response.settings);
  } catch {
    showToast('Could not load settings.', true);
  }
}

function applySettings(settings) {
  currentSettings = settings;
  el.detection.checked = settings.detectionEnabled !== false;
  el.maxHeight.value = String(settings.maxHeight || 0);
  el.folder.value = settings.folder || 'Web Media Saver';
  el.saveAs.checked = settings.saveAs === true;
}

function readSettings() {
  return {
    detectionEnabled: el.detection.checked,
    maxHeight: Number(el.maxHeight.value) || 0,
    saveAs: el.saveAs.checked,
    folder: el.folder.value,
  };
}

async function saveSettings() {
  const settings = readSettings();
  try {
    const response = await chrome.runtime.sendMessage({
      type: MSG.SAVE_SETTINGS,
      settings,
    });
    if (!response?.ok) {
      showToast(response?.error || 'Could not save settings.', true);
      return;
    }
    applySettings(response.settings);
    setSaveStatus('Saved');
  } catch {
    showToast('Could not save settings.', true);
  }
}

function setSaveStatus(message) {
  el.saveStatus.textContent = message;
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    el.saveStatus.textContent = '';
    statusTimer = null;
  }, 1600);
}

async function refreshSummary() {
  try {
    const response = await chrome.runtime.sendMessage({ type: MSG.GET_DATA_SUMMARY });
    if (!response?.ok) {
      showToast(response?.error || 'Could not load data summary.', true);
      return;
    }
    renderSummary(response.summary);
  } catch {
    showToast('Could not load data summary.', true);
  }
}

function renderSummary(summary) {
  el.summary.replaceChildren();
  if (!summary.tabs.length) {
    const empty = document.createElement('div');
    empty.className = 'summary-empty';
    empty.textContent = 'No media has been detected in this browser session.';
    el.summary.appendChild(empty);
    return;
  }

  const total = document.createElement('p');
  total.className = 'summary-total';
  total.textContent = `${summary.totalItems} item${summary.totalItems === 1 ? '' : 's'} across ${
    summary.tabs.length
  } tab${summary.tabs.length === 1 ? '' : 's'}${
    summary.activeJobs ? ` · ${summary.activeJobs} active download(s)` : ''
  }`;
  el.summary.appendChild(total);

  for (const tab of summary.tabs) {
    const row = document.createElement('div');
    row.className = 'tab-row';

    const main = document.createElement('div');
    main.className = 'tab-row-main';

    const title = document.createElement('div');
    title.className = 'tab-row-title';
    title.textContent = tab.pageTitle || hostOf(tab.pageUrl) || `Tab ${tab.tabId}`;
    title.title = title.textContent;

    const url = document.createElement('div');
    url.className = 'tab-row-url';
    url.textContent = tab.pageUrl || '(no page URL)';
    url.title = tab.pageUrl || '';

    main.append(title, url);

    const count = document.createElement('span');
    count.className = 'count-pill';
    count.textContent = String(tab.count);

    row.append(main, count);
    el.summary.appendChild(row);
  }
}

async function exportData() {
  try {
    const response = await chrome.runtime.sendMessage({ type: MSG.EXPORT_DATA });
    if (!response?.ok) {
      showToast(response?.error || 'Export failed.', true);
      return;
    }
    const blob = new Blob([JSON.stringify(response.data, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `web-media-saver-data-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast('Data exported.');
  } catch {
    showToast('Export failed.', true);
  }
}

async function clearData() {
  const confirmed = window.confirm(
    'Delete Web Media Saver settings and the current-session detection list? Files already downloaded are not removed.',
  );
  if (!confirmed) return;

  try {
    const response = await chrome.runtime.sendMessage({ type: MSG.CLEAR_ALL });
    if (!response?.ok) {
      showToast(response?.error || 'Could not clear data.', true);
      return;
    }
    await loadSettings();
    await refreshSummary();
    showToast('All Web Media Saver data cleared.');
  } catch {
    showToast('Could not clear data.', true);
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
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
