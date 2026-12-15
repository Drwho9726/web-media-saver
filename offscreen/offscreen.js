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
  pickAudioRendition,
  pickVariant,
  sequenceToIv,
  variantKey,
} from '../lib/hls.js';
import { parseMpd, parseSidxBox, selectDashTracks } from '../lib/dash.js';
import {
  buildBilibiliPlayurlUrl,
  parseBilibiliPlayurl,
  selectBilibiliTracks,
} from '../lib/bilibili.js';
import { buildBilibiliWbiPlayurlUrl, extractWbiKeys } from '../lib/wbi.js';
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
  StreamTarget,
  WebMOutputFormat,
} from '../vendor/mediabunny.min.mjs';

const MAX_ACTIVE_JOBS = 2;
const SEGMENT_CONCURRENCY = 4;
const OPFS_MUX_THRESHOLD_BYTES = 32 * 1024 * 1024;
const OPFS_PREFIX = 'wms-mux-';
const ACTIVE_STATES = new Set(['resolving', 'downloading', 'saving']);

/** @type {Map<string, object>} */
const jobs = new Map();

void cleanupStaleOpfsFiles();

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
    kind: item.kind === 'dash' || item.kind === 'bilibili' ? item.kind : 'hls',
    url: item.url,
    pageTitle: typeof item.pageTitle === 'string' ? item.pageTitle : '',
    serverFilename: typeof item.serverFilename === 'string' ? item.serverFilename : '',
    name: typeof item.pageTitle === 'string' && item.pageTitle ? item.pageTitle : 'media',
    state: 'resolving',
    phase:
      item.kind === 'dash'
        ? 'Reading DASH manifest'
        : item.kind === 'bilibili'
          ? 'Reading Bilibili playurl'
          : 'Reading playlist',
    done: 0,
    total: 0,
    bytes: 0,
    percent: 0,
    blobUrl: '',
    opfsName: '',
    qualityId: Number(message.qualityId) || 0,
    variantKey: typeof message.variantKey === 'string' ? message.variantKey : '',
    representationId:
      typeof message.representationId === 'string' ? message.representationId : '',
    pageUrl: typeof item.pageUrl === 'string' ? item.pageUrl : '',
    registeredHosts: new Set(),
    companionAudio:
      item.companionAudio &&
      typeof item.companionAudio.url === 'string' &&
      isHttpUrl(item.companionAudio.url)
        ? item.companionAudio
        : null,
    canceled: false,
    controller: new AbortController(),
    limiter: createAdaptiveLimiter(),
    createdAt: Date.now(),
    lastProgressAt: 0,
  };
  jobs.set(jobId, job);

  const runner =
    job.kind === 'dash' ? runDashJob : job.kind === 'bilibili' ? runBilibiliJob : runJob;
  void runner(job, message.settings || {}).catch((error) => finishError(job, error));
}

async function runJob(job, requestedSettings) {
  sendProgress(job, 'resolving', 'Reading playlist', true, true);

  let playlistUrl = job.url;
  let text = '';
  let variant = null;
  let master = null;

  for (let depth = 0; depth < 3; depth += 1) {
    const response = await fetchText(playlistUrl, job.controller.signal, job);
    text = response.text;
    playlistUrl = response.url;

    if (!isMasterPlaylist(text)) break;
    master = parseMasterPlaylist(text, playlistUrl);
    if (!master.variants.length) {
      throw new Error('The HLS master playlist contains no playable variants.');
    }

    if (job.variantKey) {
      variant = master.variants.find(
        (candidate) => variantKey(candidate) === job.variantKey,
      );
      if (!variant) {
        throw new Error(
          'The selected HLS quality is no longer available. Reopen the panel and pick an available variant.',
        );
      }
    } else {
      variant = pickVariant(master.variants, Number(requestedSettings.maxHeight) || 0);
    }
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

  // A master playlist can point at a separate audio rendition. Without this,
  // fMP4 video-only HLS is saved silent (the YouTube failure mode).
  let audioPlaylist = null;
  let audioRendition = null;
  if (master && variant) {
    audioRendition = pickAudioRendition(master.media, variant.audioGroup);
    if (audioRendition?.uri) {
      const audioResponse = await fetchText(audioRendition.uri, job.controller.signal, job);
      if (!isMediaPlaylist(audioResponse.text)) {
        throw new Error('The HLS audio rendition is not a media playlist.');
      }
      audioPlaylist = parseMediaPlaylist(audioResponse.text, audioResponse.url);
      if (!audioPlaylist.segments.length) {
        throw new Error('The HLS audio rendition contains no segments.');
      }
      if (audioPlaylist.unsupportedEncryption.length) {
        throw new Error(
          `Unsupported HLS audio encryption: ${audioPlaylist.unsupportedEncryption.join(', ')}.`,
        );
      }
      sendProgress(
        job,
        'resolving',
        `Selected ${audioRendition.name || audioRendition.language || 'separate audio'}`,
        true,
        true,
      );
    }
  }

  const totalSegments =
    playlist.segments.length +
    (audioPlaylist?.segments.length || 0) +
    (!audioPlaylist && job.companionAudio ? 1 : 0);
  const base = suggestBaseName({
    pageTitle: job.pageTitle,
    serverFilename: job.serverFilename,
    url: job.url,
    pageUrl: job.pageUrl,
  });
  const quality =
    variant?.width && variant?.height
      ? `-${variant.width}x${variant.height}`
      : variant?.height
        ? `-${variant.height}p`
        : '';
  job.name = sanitizeFilename(`${base}${quality}`, 'media', 100);
  job.total = totalSegments;
  job.done = 0;
  job.bytes = 0;
  job.state = 'downloading';
  job.phase = `Downloading 0/${job.total} segments`;
  sendProgress(job, 'downloading', job.phase, false, true);

  const keyCache = new Map();
  const videoBlob = await downloadHlsMedia(job, playlist, 'video', keyCache);
  const audioBlob = audioPlaylist
    ? await downloadHlsMedia(job, audioPlaylist, 'audio', keyCache)
    : await fetchCompanionAudio(job);

  throwIfAborted(job);
  job.state = 'saving';
  job.phase = 'Assembling file';
  sendProgress(job, 'saving', 'Assembling file', true, true);

  let result;
  if (audioBlob) {
    if (!playlist.hasMap) {
      throw new Error(
        'This HLS stream uses separate audio with MPEG-TS video; local muxing requires fMP4.',
      );
    }
    const container = preferredContainer(
      variant?.codecs,
      playlist.hasMap ? 'mp4' : '',
      audioBlob.type,
      audioRendition?.channels,
    );
    result = await muxMedia(job, videoBlob, audioBlob, container);
  } else {
    const extension = chooseOutputExtension(playlist);
    const needsWebm =
      playlist.hasMap && /(?:vp0?[89]|av01)/i.test(String(variant?.codecs || ''));
    if (needsWebm) {
      result = await muxMedia(job, videoBlob, null, 'webm');
    } else {
      result = {
        blob: videoBlob,
        extension,
        mime: mimeForExtension(extension),
      };
    }
  }

  const filename = `${job.name}${result.extension}`;
  job.name = filename;
  job.percent = 100;
  const blobUrl = URL.createObjectURL(result.blob);
  const outputSize = result.blob.size;
  const outputMime = result.mime;
  result = null;
  job.blobUrl = blobUrl;

  await sendComplete(
    {
      type: MSG.COMPLETE,
      epoch: job.epoch,
      kind: job.kind,
      jobId: job.id,
      itemId: job.itemId,
      tabId: job.tabId,
      name: filename,
      filename,
      blobUrl,
      size: outputSize,
      mime: outputMime,
      live: playlist.live,
      variant: variant
        ? {
            width: variant.width,
            height: variant.height,
            bandwidth: variant.bandwidth,
            codecs: variant.codecs,
          }
        : null,
    },
    job.controller.signal,
  );
}

async function downloadHlsMedia(job, playlist, role, keyCache) {
  const mapCache = new Map();
  const getMapSegment = (map) => {
    const identity = `${map.url}|${
      map.byterange ? `${map.byterange.offset}:${map.byterange.length}` : '-'
    }`;
    if (!mapCache.has(identity)) {
      const promise = fetchResource(
        job,
        {
          url: map.url,
          byterange: map.byterange,
          key: map.key,
          sequence: null,
        },
        keyCache,
      ).catch((error) => {
        mapCache.delete(identity);
        throw error;
      });
      mapCache.set(identity, promise);
    }
    return { identity, promise: mapCache.get(identity) };
  };

  let segmentResults = await mapWithConcurrency(
    playlist.segments,
    SEGMENT_CONCURRENCY,
    async (segment) => {
      throwIfAborted(job);
      let mapInfo = null;
      if (segment.map) {
        const entry = getMapSegment({
          url: segment.map.url,
          byterange: segment.map.byterange,
          key: segment.map.key || segment.key,
        });
        mapInfo = { identity: entry.identity, bytes: await entry.promise };
      }
      const data = await fetchResource(job, segment, keyCache);
      job.done += 1;
      job.bytes += data.byteLength;
      job.percent = job.total ? Math.floor((job.done / job.total) * 100) : 0;
      sendProgress(
        job,
        'downloading',
        `Downloading ${role} ${job.done}/${job.total}`,
        false,
        false,
      );
      return { mapInfo, data };
    },
    job.controller.signal,
    job.limiter,
  );

  throwIfAborted(job);
  const chunks = [];
  let currentMapKey = null;
  for (const item of segmentResults) {
    if (item.mapInfo && item.mapInfo.identity !== currentMapKey) {
      chunks.push(item.mapInfo.bytes);
      currentMapKey = item.mapInfo.identity;
    }
    chunks.push(item.data);
  }
  segmentResults.length = 0;
  segmentResults = null;

  let type;
  if (role === 'audio') {
    type = playlist.hasMap
      ? 'audio/mp4'
      : playlist.segments.every((segment) => /\.aac$/i.test(segment.url))
        ? 'audio/aac'
        : 'audio/mp4';
  } else {
    type = mimeForExtension(chooseOutputExtension(playlist));
  }
  try {
    return new Blob(chunks, { type });
  } catch {
    throw new Error('Could not assemble the file in memory. Try a shorter video.');
  } finally {
    chunks.length = 0;
  }
}

async function fetchCompanionAudio(job) {
  if (!job.companionAudio) return null;
  const url = job.companionAudio.url;
  throwIfAborted(job);
  await ensureJobReferer(job, url);
  sendProgress(job, 'downloading', 'Downloading separate audio track', true, true);
  const response = await fetchWithRetry(
    url,
    {
      credentials: 'include',
      cache: 'no-store',
      signal: job.controller.signal,
    },
    2,
  );
  const data = await readResponseBytes(response, job, (delta) => {
    job.bytes += delta;
    sendProgress(job, 'downloading', 'Downloading separate audio track', false, false);
  });
  throwIfAborted(job);
  if (!data.byteLength) throw new Error('The separate audio track was empty.');
  job.done += 1;
  job.percent = job.total ? Math.floor((job.done / job.total) * 100) : 0;
  sendProgress(job, 'downloading', 'Downloaded separate audio track', false, true);
  return new Blob([data], {
    type: job.companionAudio.mime || 'audio/webm',
  });
}

async function runDashJob(job, requestedSettings) {
  sendProgress(job, 'resolving', 'Reading DASH manifest', true, true);

  const manifest = await fetchText(job.url, job.controller.signal, job);
  const mpd = parseMpd(manifest.text, manifest.url);
  const selection = selectDashTracks(
    mpd,
    Number(requestedSettings.maxHeight) || 0,
    job.representationId,
  );
  if (selection.warnings.length) {
    sendProgress(job, 'resolving', selection.warnings.join(' '), true, true);
  }

  const tracks = [];
  if (selection.video) tracks.push({ role: 'video', representation: selection.video });
  if (selection.audio) tracks.push({ role: 'audio', representation: selection.audio });
  if (!tracks.length) throw new Error('The DASH manifest has no downloadable tracks.');

  for (const track of tracks) {
    await expandDashSegmentBase(job, track.representation);
  }

  const totalSegments =
    tracks.reduce(
      (sum, track) =>
        sum +
        track.representation.segments.length +
        (track.representation.initialization ? 1 : 0),
      0,
    ) + (!selection.audio && job.companionAudio ? 1 : 0);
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
  let audio = blobs.find((track) => track.role === 'audio') || null;
  if (!audio && job.companionAudio) {
    const companion = await fetchCompanionAudio(job);
    if (companion) audio = { role: 'audio', blob: companion, representation: {} };
  }
  if (!video && !audio) throw new Error('No DASH media was downloaded.');

  let outputBlob;
  let extension;
  let mime;
  if (video && audio) {
    sendProgress(job, 'saving', 'Muxing video + audio locally', true, true);
    const result = await muxMedia(
      job,
      video.blob,
      audio.blob,
      preferredContainer(
        video.representation.codecs,
        video.representation.mimeType,
        audio.representation.codecs,
        audio.representation.mimeType,
      ),
    );
    outputBlob = result.blob;
    extension = result.extension;
    mime = result.mime;
  } else if (video) {
    const modern =
      /(?:vp0?[89]|av01)/i.test(
        `${video.representation.codecs} ${video.representation.mimeType}`,
      );
    if (modern) {
      const result = await muxMedia(job, video.blob, null, 'webm');
      outputBlob = result.blob;
      extension = result.extension;
      mime = result.mime;
    } else {
      outputBlob = video.blob;
      const isTs = /mp2t/i.test(video.representation.mimeType || '');
      extension = isTs ? '.ts' : '.mp4';
      mime = isTs ? 'video/mp2t' : 'video/mp4';
    }
  } else {
    outputBlob = audio.blob;
    const isTs = /mp2t/i.test(audio.representation.mimeType || '');
    extension = isTs ? '.ts' : '.m4a';
    mime = isTs ? 'video/mp2t' : 'audio/mp4';
  }

  const base = suggestBaseName({
    pageTitle: job.pageTitle,
    serverFilename: job.serverFilename,
    url: job.url,
    pageUrl: job.pageUrl,
  });
  const quality = selection.video
    ? selection.video.width && selection.video.height
      ? `-${selection.video.width}x${selection.video.height}`
      : selection.video.height
        ? `-${selection.video.height}p`
        : ''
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
  const outputSize = outputBlob.size;
  outputBlob = null;
  job.blobUrl = blobUrl;
  await sendComplete(
    {
      type: MSG.COMPLETE,
      epoch: job.epoch,
      kind: job.kind,
      jobId: job.id,
      itemId: job.itemId,
      tabId: job.tabId,
      name: filename,
      filename,
      blobUrl,
      size: outputSize,
      mime,
      dash: true,
    },
    job.controller.signal,
  );
}

async function downloadDashTrack(job, representation, role) {
  const chunks = [];
  const fetchOne = async (resource, singleStream = false) => {
    throwIfAborted(job);
    if (!isHttpUrl(resource.url)) {
      throw new Error('The DASH manifest references a non-HTTP(S) media URL.');
    }
    let streamed = 0;
    let expected = 0;
    const data = await fetchResource(
      job,
      { url: resource.url, byterange: resource.range },
      new Map(),
      singleStream
        ? (delta, contentLength) => {
            if (contentLength && !expected) expected = contentLength;
            streamed += delta;
            job.bytes += delta;
            if (expected > 0) {
              job.percent = Math.min(99, Math.floor((streamed / expected) * 100));
              sendProgress(job, 'downloading', `Downloading ${role}`, false, false);
            } else {
              sendProgress(job, 'downloading', `Downloading ${role}`, true, false);
            }
          }
        : null,
    );
    if (!singleStream) job.bytes += data.byteLength;
    job.done += 1;
    job.percent = job.total ? Math.floor((job.done / job.total) * 100) : 0;
    sendProgress(
      job,
      'downloading',
      `Downloading ${role} ${job.done}/${job.total}`,
      false,
      false,
    );
    return data;
  };

  if (representation.initialization) {
    chunks.push(await fetchOne(representation.initialization, false));
  }
  const singleStream = representation.segments.length === 1 && !representation.initialization;
  const segmentData = await mapWithConcurrency(
    representation.segments,
    SEGMENT_CONCURRENCY,
    (segment) => fetchOne(segment, singleStream),
    job.controller.signal,
    job.limiter,
  );
  for (const data of segmentData) chunks.push(data);
  segmentData.length = 0;

  const type =
    representation.mimeType || (role === 'audio' ? 'audio/mp4' : 'video/mp4');
  try {
    return new Blob(chunks, { type });
  } finally {
    chunks.length = 0;
  }
}

function preferredContainer(...values) {
  const text = values.filter(Boolean).join(' ').toLowerCase();
  const modernVideo = /vp0?[89]|av01/.test(text);
  const webmAudio = /opus|vorbis/.test(text);
  const mp4Audio = /mp4a|aac|audio\/mp4|audio\/m4a/.test(text);
  if (webmAudio || (modernVideo && !mp4Audio)) return 'webm';
  return 'mp4';
}

async function expandDashSegmentBase(job, representation) {
  if (
    !representation ||
    representation.segmentType !== 'base' ||
    !representation.indexRange ||
    representation.segments.length !== 1
  ) {
    return;
  }
  try {
    const baseUrl = representation.segments[0].url;
    const sidxBytes = await fetchResource(
      job,
      { url: baseUrl, byterange: representation.indexRange },
      new Map(),
    );
    const indexEnd =
      representation.indexRange.offset + representation.indexRange.length;
    const ranges = parseSidxBox(sidxBytes, indexEnd);
    if (!ranges || !ranges.length || ranges.length > 20_000) return;

    if (!representation.initialization && representation.indexRange.offset > 0) {
      representation.initialization = {
        url: baseUrl,
        range: { offset: 0, length: representation.indexRange.offset },
      };
    }
    representation.segments = ranges.map((range) => ({ url: baseUrl, range }));
  } catch (error) {
    if (job.controller.signal.aborted || error?.name === 'AbortError') throw error;
    // Keep single-file fallback when the server does not serve an ordinary sidx box.
  }
}

async function muxMedia(job, videoBlob, audioBlob, container = 'mp4') {
  let output = null;
  let videoInput = null;
  let audioInput = null;
  let opfsTarget = null;
  const parts = [];
  try {
    const webm = container === 'webm';
    videoInput = videoBlob
      ? new Input({ source: new BlobSource(videoBlob), formats: ALL_FORMATS })
      : null;
    audioInput = audioBlob
      ? new Input({ source: new BlobSource(audioBlob), formats: ALL_FORMATS })
      : null;
    if (!videoInput && !audioInput) throw new Error('There are no tracks to mux.');

    const totalInputBytes = (videoBlob?.size || 0) + (audioBlob?.size || 0);
    if (totalInputBytes >= OPFS_MUX_THRESHOLD_BYTES) {
      opfsTarget = await createOpfsMuxTarget(job.id, webm ? '.webm' : '.mp4');
    }

    output = new Output({
      format: webm ? new WebMOutputFormat() : new Mp4OutputFormat(),
      target: opfsTarget ? opfsTarget.target : new BufferTarget(),
    });
    if (videoInput) {
      parts.push(
        await Conversion.init({
          input: videoInput,
          output,
          audio: { discard: true },
          copy: { mode: 'forced' },
          composable: true,
        }),
      );
    }
    if (audioInput) {
      parts.push(
        await Conversion.init({
          input: audioInput,
          output,
          video: { discard: true },
          copy: { mode: 'forced' },
          composable: true,
        }),
      );
    }

    if (parts.some((part) => !part.isValid)) {
      const reasons = parts
        .flatMap((part) => part.discardedTracks)
        .map((item) => item?.reason || item?.track?.type || 'unsupported track')
        .slice(0, 3)
        .join('; ');
      throw new Error(`Local muxing failed${reasons ? `: ${reasons}` : '.'}`);
    }

    await output.start();
    for (let until = 10; until <= 2_000_000; until += 10) {
      throwIfAborted(job);
      await Promise.all(parts.map((part) => part.execute({ until })));
      if (parts.every((part) => part.state === 'done')) break;
      if (until % 20 === 0) {
        sendProgress(
          job,
          'saving',
          audioBlob ? 'Muxing video + audio locally' : 'Remuxing video locally',
          true,
          true,
        );
      }
      if (until >= 2_000_000) throw new Error('Local muxing did not finish.');
    }
    await output.finalize();
    if (opfsTarget) {
      const file = await opfsTarget.handle.getFile();
      job.opfsName = opfsTarget.name;
      return {
        blob: file,
        extension: webm ? '.webm' : '.mp4',
        mime: webm ? 'video/webm' : 'video/mp4',
      };
    }
    return {
      blob: new Blob([output.target.buffer], {
        type: webm ? 'video/webm' : 'video/mp4',
      }),
      extension: webm ? '.webm' : '.mp4',
      mime: webm ? 'video/webm' : 'video/mp4',
    };
  } catch (error) {
    for (const part of parts) {
      if (part && typeof part.cancel === 'function') {
        await part.cancel().catch(() => {});
      }
    }
    if (output && typeof output.cancel === 'function') {
      await output.cancel().catch(() => {});
    }
    if (opfsTarget) {
      await opfsTarget.abort().catch(() => {});
      job.opfsName = '';
    }
    throw error;
  } finally {
    videoInput?.dispose?.();
    audioInput?.dispose?.();
  }
}

async function createOpfsMuxTarget(jobId, extension) {
  if (typeof StreamTarget !== 'function' || !navigator.storage?.getDirectory) {
    return null;
  }
  try {
    const root = await navigator.storage.getDirectory();
    const name = `${OPFS_PREFIX}${jobId}${extension}`;
    const handle = await root.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    const target = new StreamTarget(writable, { chunked: true });
    return {
      name,
      handle,
      target,
      async abort() {
        await writable.abort().catch(() => {});
        await root.removeEntry(name).catch(() => {});
      },
    };
  } catch {
    return null;
  }
}

async function cleanupOpfsFile(name) {
  if (!name || !navigator.storage?.getDirectory) return;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(name);
  } catch {
    // Ignore missing/closed OPFS entries.
  }
}

async function cleanupStaleOpfsFiles() {
  if (!navigator.storage?.getDirectory) return;
  try {
    const root = await navigator.storage.getDirectory();
    for await (const [name] of root.entries()) {
      if (name.startsWith(OPFS_PREFIX)) {
        await root.removeEntry(name).catch(() => {});
      }
    }
  } catch {
    // OPFS may be unavailable in restricted contexts.
  }
}

async function muxDashTracks(job, videoBlob, audioBlob) {
  const result = await muxMedia(job, videoBlob, audioBlob, 'mp4');
  return result.blob;
}

async function fetchBilibiliJson(job, url) {
  throwIfAborted(job);
  let pageError = null;
  try {
    // The page-context fetch runs in the service worker and cannot accept an
    // AbortSignal. Stop waiting for it as soon as the user cancels; the
    // eventual response is ignored.
    const page = await abortable(
      sendAndWait({
        type: MSG.BILI_PAGE_FETCH,
        tabId: job.tabId,
        url,
      }),
      job.controller.signal,
    );
    if (page?.ok && typeof page.text === 'string') {
      return JSON.parse(page.text);
    }
    if (page?.error) pageError = new Error(page.error);
  } catch (error) {
    if (job.controller.signal.aborted || error?.name === 'AbortError') throw error;
    pageError = error;
  }

  // Fallback for tabs where the page context cannot fetch the API (for example
  // a local test page). On a real Bilibili tab the page-context path above uses
  // the page's own session and is preferred.
  const response = await fetchWithRetry(
    url,
    {
      credentials: 'include',
      cache: 'no-store',
      signal: job.controller.signal,
    },
    2,
  );
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw pageError || new Error('Bilibili API returned invalid JSON.');
  }
}

async function runBilibiliJob(job, requestedSettings) {
  sendProgress(job, 'resolving', 'Reading Bilibili playurl', true, true);

  // Ask for the highest quality the current session is entitled to, and also
  // re-fetch the exact URL the page used. Some manifests/accounts only work via
  // one of the two; pick whichever response actually contains the better track.
  let wbiUrl = null;
  try {
    const navUrl = new URL('/x/web-interface/nav', new URL(job.url).origin).href;
    const nav = await fetchBilibiliJson(job, navUrl);
    const keys = extractWbiKeys(nav);
    if (keys) {
      wbiUrl = buildBilibiliWbiPlayurlUrl(job.url, keys.imgKey, keys.subKey);
    }
  } catch (error) {
    if (job.controller.signal.aborted) throw error;
    // Legacy/captured playurl candidates below still work without WBI.
  }

  const candidates = [
    ...new Set([wbiUrl, buildBilibiliPlayurlUrl(job.url), job.url].filter(Boolean)),
  ];
  let best = null;
  let lastError = null;
  for (const candidate of candidates) {
    throwIfAborted(job);
    try {
      const payload = await fetchBilibiliJson(job, candidate);
      const playurl = parseBilibiliPlayurl(payload, candidate);
      const selection = selectBilibiliTracks(
        playurl,
        Number(requestedSettings.maxHeight) || 0,
        job.qualityId,
      );
      const score =
        (Number(selection.height) || 0) * 1_000_000_000 +
        (Number(selection.video?.bandwidth) || 0);
      if (!best || score > best.score) {
        best = { playurl, selection, score };
      }
    } catch (error) {
      if (job.controller.signal.aborted) throw error;
      lastError = error;
    }
  }
  if (!best) {
    throw lastError || new Error('Could not read the Bilibili playurl response.');
  }
  const { playurl, selection } = best;
  const qualityHint =
    Number(selection.height) > 0 && Number(selection.height) < 720 &&
    (playurl.acceptQuality || []).some((quality) => quality >= 80)
      ? ' · sign in to Bilibili for HD'
      : '';
  const qualityLabel =
    selection.width && selection.height
      ? `${selection.width}×${selection.height}`
      : selection.height
        ? `${selection.height}p`
        : '?';
  if (selection.mode === 'dash') {
    sendProgress(
      job,
      'resolving',
      `Bilibili ${qualityLabel}${qualityHint}`,
      true,
      true,
    );
  }

  if (selection.mode === 'durl') {
    sendProgress(job, 'downloading', 'Downloading Bilibili video', false, true);
    const data = await fetchBilibiliTrack(
      job,
      { url: selection.segment.url, backupUrls: [] },
      'video',
    );
    const extension = selection.segment.url.toLowerCase().includes('.flv') ? '.flv' : '.mp4';
    const mime = extension === '.flv' ? 'video/x-flv' : 'video/mp4';
    await finishBilibili(
      job,
      new Blob([data], { type: mime }),
      extension,
      mime,
      '-bilibili',
    );
    return;
  }

  job.total = selection.audio ? 2 : 1;
  job.done = 0;
  job.bytes = 0;
  job.expectedBytes = 0;
  job.state = 'downloading';
  job.phase = selection.audio
    ? `Downloading Bilibili (${qualityLabel}${qualityHint}) · video + audio`
    : `Downloading Bilibili (${qualityLabel}${qualityHint})`;
  sendProgress(job, 'downloading', job.phase, true, true);

  const trackPromises = [
    fetchBilibiliTrack(job, selection.video, 'video').then((data) => {
      job.done += 1;
      job.percent =
        job.done >= job.total
          ? 100
          : job.expectedBytes
            ? Math.min(99, Math.floor((job.bytes / job.expectedBytes) * 100))
            : Math.round((job.done / job.total) * 100);
      sendProgress(job, 'downloading', 'Downloaded Bilibili video', false, true);
      return data;
    }),
  ];
  if (selection.audio) {
    trackPromises.push(
      fetchBilibiliTrack(job, selection.audio, 'audio').then((data) => {
        job.done += 1;
        job.percent =
          job.done >= job.total
            ? 100
            : job.expectedBytes
              ? Math.min(99, Math.floor((job.bytes / job.expectedBytes) * 100))
              : Math.round((job.done / job.total) * 100);
        sendProgress(job, 'downloading', 'Downloaded Bilibili audio', false, true);
        return data;
      }),
    );
  }
  let [videoData, audioData] = await Promise.all(trackPromises);
  throwIfAborted(job);

  let videoBlob = new Blob([videoData], {
    type: selection.video.mimeType || 'video/mp4',
  });
  videoData = null;
  let outputBlob;
  let extension;
  let mime;
  if (audioData) {
    let audioBlob = new Blob([audioData], {
      type: selection.audio.mimeType || 'audio/mp4',
    });
    audioData = null;
    sendProgress(job, 'saving', 'Muxing Bilibili video + audio locally', true, true);
    outputBlob = await muxDashTracks(job, videoBlob, audioBlob);
    videoBlob = null;
    audioBlob = null;
    extension = '.mp4';
    mime = 'video/mp4';
  } else {
    outputBlob = videoBlob;
    videoBlob = null;
    extension = '.mp4';
    mime = 'video/mp4';
  }

  const suffix =
    selection.width && selection.height
      ? `-${selection.width}x${selection.height}`
      : selection.height
        ? `-${selection.height}p`
        : '-bilibili';
  await finishBilibili(job, outputBlob, extension, mime, suffix);
}

async function fetchBilibiliTrack(job, track, role) {
  const urls = [track.url, ...(track.backupUrls || [])].filter(isHttpUrl);
  if (!urls.length) throw new Error(`Bilibili ${role} track has no HTTP(S) URL.`);
  let lastError = null;
  for (const url of urls) {
    throwIfAborted(job);
    let trackBytes = 0;
    let countedExpected = 0;
    try {
      const response = await fetchWithRetry(
        url,
        {
          credentials: 'include',
          cache: 'no-store',
          signal: job.controller.signal,
        },
        2,
      );
      const lengthHeader = Number(response.headers.get('content-length'));
      if (
        Number.isFinite(lengthHeader) &&
        lengthHeader > 0 &&
        !response.headers.get('content-encoding')
      ) {
        countedExpected = Math.trunc(lengthHeader);
        job.expectedBytes = (job.expectedBytes || 0) + countedExpected;
      }
      const data = await readResponseBytes(response, job, (delta) => {
        trackBytes += delta;
        job.bytes += delta;
        if (job.expectedBytes > 0) {
          job.percent = Math.min(99, Math.floor((job.bytes / job.expectedBytes) * 100));
          sendProgress(job, 'downloading', job.phase, false, false);
        } else {
          sendProgress(job, 'downloading', job.phase, true, false);
        }
      });
      throwIfAborted(job);
      if (!data.byteLength) throw new Error('Bilibili media response was empty.');
      return data;
    } catch (error) {
      if (trackBytes) job.bytes = Math.max(0, job.bytes - trackBytes);
      if (countedExpected) job.expectedBytes = Math.max(0, (job.expectedBytes || 0) - countedExpected);
      if (job.controller.signal.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError || new Error(`Could not download Bilibili ${role} track.`);
}

async function finishBilibili(job, blob, extension, mime, suffix) {
  throwIfAborted(job);
  const base = suggestBaseName({
    pageTitle: job.pageTitle,
    url: job.url,
    pageUrl: job.pageUrl,
  });
  const filename = `${sanitizeFilename(`${base}${suffix}`, 'media', 100)}${extension}`;
  job.name = filename;
  job.percent = 100;
  job.state = 'saving';
  job.phase = 'Assembling file';
  sendProgress(job, 'saving', 'Assembling file', true, true);

  const blobUrl = URL.createObjectURL(blob);
  const size = blob.size;
  blob = null;
  job.blobUrl = blobUrl;
  await sendComplete(
    {
      type: MSG.COMPLETE,
      epoch: job.epoch,
      kind: 'bilibili',
      jobId: job.id,
      itemId: job.itemId,
      tabId: job.tabId,
      name: filename,
      filename,
      blobUrl,
      size,
      mime,
      bilibili: true,
    },
    job.controller.signal,
  );
}

async function sendComplete(message, signal) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (signal?.aborted) throw abortError();
    try {
      const response = await sendAndWait(message);
      if (!response || response.ok !== false) return;
      throw new Error(response.error || 'The browser could not save the file.');
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw abortError();
      lastError = error;
      await delay(500, signal);
    }
  }
  throw lastError || new Error('The browser could not save the file.');
}

async function mapWithConcurrency(items, concurrency, worker, signal, limiter = null) {
  if (!items.length) return [];
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (signal?.aborted) throw abortError();
      if (limiter) await limiter.acquire(signal);
      try {
        if (nextIndex >= items.length) break;
        const current = nextIndex;
        nextIndex += 1;
        results[current] = await worker(items[current], current);
      } finally {
        if (limiter) limiter.release();
      }
    }
  });
  await Promise.all(workers);
  return results;
}

function createAdaptiveLimiter(
  initial = SEGMENT_CONCURRENCY,
  min = 1,
  max = SEGMENT_CONCURRENCY,
) {
  let limit = initial;
  let active = 0;
  let successStreak = 0;
  let cooldownUntil = 0;
  const waiters = [];

  const pump = () => {
    while (active < limit && waiters.length) {
      const next = waiters.shift();
      active += 1;
      next();
    }
  };

  return {
    async acquire(signal) {
      if (signal?.aborted) throw abortError();
      if (active >= limit) {
        await new Promise((resolve, reject) => {
          const onAbort = () => {
            const index = waiters.indexOf(grant);
            if (index >= 0) waiters.splice(index, 1);
            reject(abortError());
          };
          const grant = () => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          };
          signal?.addEventListener('abort', onAbort, { once: true });
          waiters.push(grant);
        });
      } else {
        active += 1;
      }
      const waitMs = cooldownUntil - Date.now();
      if (waitMs > 0) {
        try {
          await delay(waitMs, signal);
        } catch (error) {
          active = Math.max(0, active - 1);
          pump();
          throw error;
        }
      }
    },
    release() {
      active = Math.max(0, active - 1);
      pump();
    },
    onThrottle(retryAfterMs = 0) {
      successStreak = 0;
      limit = Math.max(min, Math.floor(limit / 2));
      const cooldown = Math.min(15_000, Math.max(600, retryAfterMs));
      cooldownUntil = Math.max(cooldownUntil, Date.now() + cooldown);
    },
    onSuccess() {
      successStreak += 1;
      if (limit < max && successStreak >= 8) {
        limit += 1;
        successStreak = 0;
        pump();
      }
    },
    cooldownRemaining() {
      return Math.max(0, cooldownUntil - Date.now());
    },
  };
}

async function readResponseBytes(response, job, onDeltaBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.byteLength && onDeltaBytes) onDeltaBytes(data.byteLength);
    return data;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      throwIfAborted(job);
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        chunks.push(value);
        total += value.byteLength;
        if (onDeltaBytes) onDeltaBytes(value.byteLength);
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  chunks.length = 0;
  return merged;
}

async function ensureJobReferer(job, url) {
  if (!job || (job.kind !== 'hls' && job.kind !== 'dash')) return;
  if (!job.pageUrl || !isHttpUrl(url)) return;
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return;
  }
  if (!host || job.registeredHosts.has(host)) return;
  job.registeredHosts.add(host);
  await sendAndWait({
    type: MSG.REGISTER_REFERER_HOST,
    epoch: job.epoch,
    jobId: job.id,
    url,
    pageUrl: job.pageUrl,
  }).catch(() => {});
}

async function fetchText(url, signal, job = null) {
  if (job) await ensureJobReferer(job, url);
  const response = await fetchWithRetry(
    url,
    {
      credentials: 'include',
      cache: 'no-store',
      signal,
    },
    3,
    job?.limiter || null,
  );
  const text = (await response.text()).replace(/^\uFEFF/, '');
  return { text, url: response.url || url };
}

async function fetchResource(job, resource, keyCache, onDeltaBytes = null) {
  await ensureJobReferer(job, resource.url);
  const headers = {};
  if (resource.byterange) {
    const { offset, length } = resource.byterange;
    headers.Range = `bytes=${offset}-${offset + length - 1}`;
  }

  const response = await fetchWithRetry(
    resource.url,
    {
      credentials: 'include',
      cache: 'no-store',
      headers,
      signal: job.controller.signal,
    },
    3,
    job.limiter,
  );

  const rawLength = Number(response.headers.get('content-length'));
  const expectedLength =
    Number.isFinite(rawLength) && rawLength > 0 && !response.headers.get('content-encoding')
      ? Math.trunc(rawLength)
      : 0;
  let data = onDeltaBytes
    ? await readResponseBytes(response, job, (delta) => onDeltaBytes(delta, expectedLength))
    : new Uint8Array(await response.arrayBuffer());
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

  await ensureJobReferer(job, key.uri);
  const cryptoKey = await getCryptoKey(key.uri, job.controller.signal, keyCache, job.limiter);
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
    const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, data);
    return new Uint8Array(plain);
  } catch {
    throw new Error('AES-128 decryption failed. The key or segment may be corrupt.');
  }
}

async function getCryptoKey(uri, signal, cache, limiter = null) {
  if (cache.has(uri)) return cache.get(uri);

  const promise = (async () => {
    const response = await fetchWithRetry(
      uri,
      {
        credentials: 'include',
        cache: 'no-store',
        signal,
      },
      3,
      limiter,
    );
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== 16) {
      throw new Error('An HLS AES-128 key must be exactly 16 bytes.');
    }
    return crypto.subtle.importKey(
      'raw',
      bytes,
      { name: 'AES-CBC' },
      false,
      ['decrypt'],
    );
  })();

  cache.set(uri, promise);
  try {
    return await promise;
  } catch (error) {
    cache.delete(uri);
    throw error;
  }
}

function parseRetryAfter(value) {
  if (!value) return 0;
  const trimmed = String(value).trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(15_000, Number(trimmed) * 1000);
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.min(15_000, Math.max(0, timestamp - Date.now()));
  }
  return 0;
}

function jitteredDelay(baseMs) {
  return Math.round(baseMs * (0.75 + Math.random() * 0.5));
}

async function fetchWithRetry(url, init, attempts = 3, limiter = null) {
  if (!isHttpUrl(url)) throw new Error('Unsupported media URL scheme.');
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (init.signal?.aborted) throw abortError();
    const sharedCooldown = limiter?.cooldownRemaining?.() || 0;
    if (sharedCooldown > 0) {
      await delay(sharedCooldown, init.signal);
    }

    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      lastError = new Error(`Network request failed: ${error?.message || error}`);
      await delay(jitteredDelay(400 * (attempt + 1)), init.signal);
      continue;
    }

    if (response.ok) {
      limiter?.onSuccess?.();
      return response;
    }
    // CDNs (notably YouTube's) can return a transient 403 under load. Retry
    // it like 429/5xx; a genuinely expired URL still fails after the attempts.
    if (
      response.status === 403 ||
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500
    ) {
      lastError = new Error(`HTTP ${response.status}`);
      const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
      limiter?.onThrottle?.(retryAfterMs);
      const waitMs = Math.max(retryAfterMs, jitteredDelay(500 * (attempt + 1)));
      await delay(Math.min(15_000, waitMs), init.signal);
      continue;
    }
    throw new Error(`HTTP ${response.status}`);
  }
  throw lastError || new Error('Network request failed.');
}

function sendProgress(job, state, phase, indeterminate, force) {
  if (job.canceled) return;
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
  if (job.opfsName) {
    void cleanupOpfsFile(job.opfsName);
    job.opfsName = '';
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

function abortable(promise, signal) {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    signal?.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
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
          if (job.opfsName) {
            void cleanupOpfsFile(job.opfsName);
            job.opfsName = '';
          }
          jobs.delete(job.id);
        }
      }
      sendResponse({ ok: true, hadJob: Boolean(job) });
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
        if (job.opfsName) {
          void cleanupOpfsFile(job.opfsName);
          job.opfsName = '';
        }
      }
      jobs.clear();
      sendResponse({ ok: true });
      return false;

    case MSG.REVOKE:
      if (isExtensionBlobUrl(message.blobUrl)) {
        URL.revokeObjectURL(message.blobUrl);
        for (const [id, job] of jobs) {
          if (job.blobUrl === message.blobUrl) {
            if (job.opfsName) {
              void cleanupOpfsFile(job.opfsName);
              job.opfsName = '';
            }
            jobs.delete(id);
          }
        }
      }
      sendResponse({ ok: true });
      return false;

    case MSG.STATUS_QUERY:
      sendResponse({
        ok: true,
        jobs: [...jobs.values()].map(snapshotJob),
      });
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
    if (job.opfsName) void cleanupOpfsFile(job.opfsName);
    job.controller.abort();
  }
  jobs.clear();
});
