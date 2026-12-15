/**
 * Shared constants and message names.
 *
 * Kept dependency-free so the service worker, offscreen document, popup and
 * options page (and Node tests) can all import it.
 */

export const STORAGE_KEYS = Object.freeze({
  SETTINGS: 'wms:settings',
  MEDIA: 'wms:media:v1',
  JOBS: 'wms:jobs:v1',
  EPOCH: 'wms:epoch:v1',
});

export const DEFAULT_SETTINGS = Object.freeze({
  detectionEnabled: true,
  maxHeight: 0,
  saveAs: false,
  folder: 'Web Media Saver',
});

export const MAX_ITEMS_PER_TAB = 100;
export const MAX_TABS = 20;
export const MAX_JOBS = 30;

export const MSG = Object.freeze({
  // popup/options -> background
  GET_STATE: 'wms:get-state',
  DOWNLOAD: 'wms:download',
  CANCEL: 'wms:cancel',
  CANCEL_ALL: 'wms:cancel-all',
  DISMISS_JOB: 'wms:dismiss-job',
  REMOVE_ITEM: 'wms:remove-item',
  CLEAR_TAB: 'wms:clear-tab',
  CLEAR_ALL: 'wms:clear-all',
  GET_SETTINGS: 'wms:get-settings',
  SAVE_SETTINGS: 'wms:save-settings',
  GET_DATA_SUMMARY: 'wms:get-data-summary',
  EXPORT_DATA: 'wms:export-data',
  BILI_QUALITIES: 'wms:bili-qualities',
  HLS_QUALITIES: 'wms:hls-qualities',
  DASH_QUALITIES: 'wms:dash-qualities',
  BILI_PAGE_FETCH: 'wms:bili-page-fetch',
  REGISTER_REFERER_HOST: 'wms:register-referer-host',

  // background -> popup/options
  MEDIA_UPDATED: 'wms:media-updated',
  JOB: 'wms:job',
  SETTINGS_UPDATED: 'wms:settings-updated',
  DATA_CLEARED: 'wms:data-cleared',

  // background -> offscreen
  START: 'wms:start',
  REVOKE: 'wms:revoke',
  STATUS_QUERY: 'wms:status-query',
  ANCHOR_DOWNLOAD: 'wms:anchor-download',

  // offscreen -> background
  JOB_SNAPSHOT: 'wms:job-snapshot',
  PROGRESS: 'wms:progress',
  COMPLETE: 'wms:complete',
  ERROR: 'wms:error',
  ANCHOR_RESULT: 'wms:anchor-result',
});

export const TARGET = Object.freeze({
  BACKGROUND: 'background',
  OFFSCREEN: 'offscreen',
});

export const MAX_HEIGHT_OPTIONS = Object.freeze([2160, 1440, 1080, 720, 480, 360]);

/**
 * Coerce arbitrary stored values into a safe settings object.
 * `folder` is deliberately sanitised here as well; the options page and the
 * download path builder both rely on that.
 */
export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const height = Number(src.maxHeight);
  const maxHeight = MAX_HEIGHT_OPTIONS.includes(height) ? height : 0;
  return {
    detectionEnabled: src.detectionEnabled !== false,
    maxHeight,
    saveAs: src.saveAs === true,
    folder: sanitizeFolder(src.folder),
  };
}

function sanitizeFolder(value) {
  const raw = typeof value === 'string' ? value : DEFAULT_SETTINGS.folder;
  const parts = raw
    .replace(/\\/g, '/')
    .split('/')
    .map((part) =>
      part
        .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[. ]+/, '')
        .replace(/[. ]+$/g, '')
        .slice(0, 60),
    )
    .filter(Boolean)
    .slice(0, 3);
  return parts.join('/') || DEFAULT_SETTINGS.folder;
}
