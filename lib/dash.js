/**
 * Minimal DASH MPD parser for VOD streams with fMP4 (or TS) segments.
 *
 * Supports:
 *  - SegmentTemplate with $Number$ / $Time$ / $RepresentationID$ / $Bandwidth$
 *  - SegmentTimeline (including r="-1")
 *  - duration-based SegmentTemplate
 *  - SegmentList and SegmentBase
 *  - BaseURL inheritance (MPD -> Period -> AdaptationSet -> Representation)
 *  - separate video/audio AdaptationSets
 *
 * Refuses:
 *  - dynamic (live) MPDs
 *  - multi-Period MPDs
 *  - any selected Representation with ContentProtection (DRM)
 *
 * The parser is pure and testable in Node; it does not fetch anything.
 */

const MAX_SEGMENTS_PER_TRACK = 20_000;
const AUDIO_CODEC = /(mp4a|ac-3|ec-3|opus|vorbis|flac|mp3|dtsc|dtse|alac)/i;
const VIDEO_CODEC = /(avc[1-9]|hvc[1-9]|hev[1-9]|av01|vp0?[89]|vp8|dvh[1-9])/i;

/** @typedef {{name:string, attrs:Record<string,string>, text:string, children:Array}} XmlNode */

export function parseXml(text) {
  const input = String(text ?? '').replace(/^\uFEFF/, '');
  const root = { name: '$root', attrs: {}, text: '', children: [] };
  const stack = [root];
  let index = 0;

  while (index < input.length) {
    const lt = input.indexOf('<', index);
    if (lt === -1) {
      addText(input.slice(index));
      break;
    }
    if (lt > index) addText(input.slice(index, lt));

    if (input.startsWith('<!--', lt)) {
      const end = input.indexOf('-->', lt + 4);
      index = end === -1 ? input.length : end + 3;
      continue;
    }
    if (input.startsWith('<![CDATA[', lt)) {
      const end = input.indexOf(']]>', lt + 9);
      const endIndex = end === -1 ? input.length : end;
      addText(input.slice(lt + 9, endIndex));
      index = end === -1 ? input.length : end + 3;
      continue;
    }
    if (input.startsWith('<?', lt)) {
      const end = input.indexOf('?>', lt + 2);
      index = end === -1 ? input.length : end + 2;
      continue;
    }
    if (input.startsWith('<!', lt)) {
      const end = findTagEnd(input, lt + 2);
      index = end === -1 ? input.length : end + 1;
      continue;
    }

    const gt = findTagEnd(input, lt + 1);
    if (gt === -1) break;
    let tag = input.slice(lt + 1, gt).trim();
    index = gt + 1;
    if (!tag) continue;

    if (tag.startsWith('/')) {
      if (stack.length > 1) stack.pop();
      continue;
    }

    const selfClosing = tag.endsWith('/');
    if (selfClosing) tag = tag.slice(0, -1).trim();
    const whitespace = tag.search(/\s/);
    const name = localName(whitespace === -1 ? tag : tag.slice(0, whitespace));
    const attrs = whitespace === -1 ? {} : parseAttributes(tag.slice(whitespace + 1));
    const node = { name, attrs, text: '', children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }

  const document = root.children.find((node) => node.name !== '$root');
  if (!document) throw new Error('Invalid XML: no root element.');
  return document;

  function addText(value) {
    const trimmed = value.trim();
    if (!trimmed) return;
    stack[stack.length - 1].text += trimmed;
  }
}

export function parseMpd(xmlText, mpdUrl) {
  const root = parseXml(xmlText);
  if (root.name !== 'MPD') throw new Error('Not a DASH MPD document (missing <MPD>).');

  const isDynamic = String(root.attrs.type || 'static').toLowerCase() === 'dynamic';
  const mpdBase = resolveBase(root, mpdUrl, false);
  const periods = children(root, 'Period');
  if (!periods.length) throw new Error('MPD has no <Period>.');

  const mediaPresentationDuration = parseIsoDuration(root.attrs.mediaPresentationDuration);
  const representations = [];
  let index = 0;
  let firstPeriodStart = 0;
  let firstPeriodDuration = null;

  for (let periodIndex = 0; periodIndex < periods.length; periodIndex += 1) {
    const period = periods[periodIndex];
    const periodBase = resolveBase(period, mpdBase.url, mpdBase.explicit);
    const periodStart = parseIsoDuration(period.attrs.start) || 0;
    let periodDuration = parseIsoDuration(period.attrs.duration);
    if (periodDuration == null && periods.length === 1 && mediaPresentationDuration != null) {
      periodDuration = Math.max(0, mediaPresentationDuration - periodStart);
    }
    if (periodIndex === 0) {
      firstPeriodStart = periodStart;
      firstPeriodDuration = periodDuration;
    }

    const periodProtection = collectProtection(period);

    for (const adaptation of children(period, 'AdaptationSet')) {
      const adaptationBase = resolveBase(adaptation, periodBase.url, periodBase.explicit);
      const adaptationProtection = collectProtection(adaptation);
      const adaptationContentType = contentTypeOf(adaptation);

      for (const representation of children(adaptation, 'Representation')) {
        const representationBase = resolveBase(
          representation,
          adaptationBase.url,
          adaptationBase.explicit,
        );
        const mimeType =
          attr(representation, 'mimeType') || attr(adaptation, 'mimeType') || '';
        const codecs = attr(representation, 'codecs') || attr(adaptation, 'codecs') || '';
        const contentType =
          attr(representation, 'contentType') ||
          adaptationContentType ||
          contentTypeFromMime(mimeType) ||
          contentTypeFromCodecs(codecs);

        const info = {
          id: attr(representation, 'id') || `rep-${index}`,
          periodIndex,
          mimeType,
          codecs,
          contentType,
          bandwidth: intAttr(representation, 'bandwidth') || 0,
          width: intAttr(representation, 'width') || intAttr(adaptation, 'width') || null,
          height:
            intAttr(representation, 'height') || intAttr(adaptation, 'height') || null,
          frameRate:
            parseFrameRate(attr(representation, 'frameRate') || attr(adaptation, 'frameRate')),
          lang: attr(representation, 'lang') || attr(adaptation, 'lang') || '',
          baseUrl: representationBase.url,
          contentProtection: [
            ...periodProtection,
            ...adaptationProtection,
            ...collectProtection(representation),
          ],
          segmentType: null,
          initialization: null,
          indexRange: null,
          segments: [],
        };
        index += 1;

        Object.assign(
          info,
          buildSegmentInfo(representation, adaptation, {
            baseUrl: representationBase.url,
            baseExplicit: representationBase.explicit,
            periodDuration,
            mimeType,
            representationId: info.id,
            bandwidth: info.bandwidth,
          }),
        );
        representations.push(info);
      }
    }
  }

  if (!representations.length) throw new Error('MPD has no <Representation>.');

  const warnings = [];
  if (isDynamic) warnings.push('Dynamic (live) MPD; downloads are not supported.');
  if (periods.length > 1) {
    warnings.push('Multi-Period MPD; only single-Period VOD or single playable Period is supported.');
  }

  const contentProtection = dedupeProtection(
    representations.flatMap((representation) => representation.contentProtection),
  );

  return {
    type: isDynamic ? 'dynamic' : 'static',
    isDynamic,
    mediaPresentationDuration,
    periodStart: firstPeriodStart,
    periodDuration: firstPeriodDuration,
    periodCount: periods.length,
    baseUrl: mpdBase.url,
    representations,
    contentProtection,
    warnings,
  };
}

function dashCodecRank(codecs) {
  const value = String(codecs || '');
  if (/avc[1-9]|h264/i.test(value)) return 3;
  if (/hvc[1-9]|hev[1-9]|h265/i.test(value)) return 2;
  if (/av01|vp0?[89]/i.test(value)) return 1;
  return 0;
}

function scoreDashRepresentation(representation) {
  return (
    (Number(representation.height) || 0) * 1e15 +
    dashCodecRank(representation.codecs) * 1e12 +
    (Number(representation.bandwidth) || 0)
  );
}

function shortDashCodec(codecs) {
  const value = String(codecs || '').toLowerCase();
  if (/avc|h264/.test(value)) return 'H.264';
  if (/hvc|hev|h265/.test(value)) return 'H.265';
  if (/av01/.test(value)) return 'AV1';
  if (/vp0?9/.test(value)) return 'VP9';
  if (/vp8/.test(value)) return 'VP8';
  return value.split('.')[0].toUpperCase() || '';
}

function formatDashBitrate(bits) {
  const value = Number(bits) || 0;
  if (!value) return '';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(value / 1000)} kbps`;
}

/**
 * List selectable clear video Representations for a DASH MPD.
 */
export function listDashQualities(mpd) {
  if (!mpd || mpd.isDynamic || !Array.isArray(mpd.representations)) return [];
  const clear = mpd.representations.filter(
    (representation) =>
      representation.segments?.length && !representation.contentProtection?.length,
  );
  const clearPeriods = new Set(clear.map((representation) => representation.periodIndex || 0));
  if (clearPeriods.size > 1) return [];

  return clear
    .filter(isVideoRepresentation)
    .slice()
    .sort((a, b) => scoreDashRepresentation(b) - scoreDashRepresentation(a))
    .map((representation) => {
      const dims =
        representation.width && representation.height
          ? `${representation.width}×${representation.height}`
          : representation.height
            ? `${representation.height}P`
            : representation.id;
      const bitrate = formatDashBitrate(representation.bandwidth);
      const codec = shortDashCodec(representation.codecs);
      return {
        id: representation.id,
        width: Number(representation.width) || 0,
        height: Number(representation.height) || 0,
        bandwidth: Number(representation.bandwidth) || 0,
        codecs: representation.codecs || '',
        label: [dims, bitrate, codec].filter(Boolean).join(' · '),
      };
    });
}

/**
 * Select the best (or explicitly chosen) video/audio representations.
 * Throws a user-facing error for DRM, live or multi-Period playable streams.
 */
export function selectDashTracks(mpd, maxHeight = 0, representationId = '') {
  if (!mpd || !Array.isArray(mpd.representations)) {
    throw new Error('Invalid DASH manifest.');
  }
  if (mpd.isDynamic) {
    throw new Error('Live DASH is not supported. Only static VOD manifests can be downloaded.');
  }

  const usable = mpd.representations.filter(
    (representation) => representation.segments && representation.segments.length,
  );
  const clear = usable.filter(
    (representation) => !representation.contentProtection?.length,
  );
  if (!clear.length) {
    if (usable.some((representation) => representation.contentProtection?.length)) {
      throw new Error(
        'This DASH stream is DRM-protected (ContentProtection). Web Media Saver does not bypass DRM.',
      );
    }
    throw new Error('The DASH manifest contains no downloadable segments.');
  }

  const clearPeriods = new Set(clear.map((representation) => representation.periodIndex || 0));
  if (clearPeriods.size > 1) {
    throw new Error('Multi-Period DASH is not supported in this version.');
  }

  const videos = clear.filter(isVideoRepresentation);
  const audios = clear.filter(isAudioRepresentation);
  if (!videos.length && !audios.length) {
    throw new Error('The DASH manifest has no video or audio track Web Media Saver can download.');
  }

  let video = null;
  if (videos.length) {
    const sorted = videos.slice().sort((a, b) => scoreDashRepresentation(b) - scoreDashRepresentation(a));
    if (representationId) {
      video = sorted.find((representation) => representation.id === representationId) || null;
      if (!video) {
        throw new Error(
          'The selected DASH quality is no longer available. Reopen the panel and pick an available track.',
        );
      }
    } else if (Number(maxHeight) > 0) {
      const capped = sorted.filter(
        (representation) =>
          Number(representation.height) > 0 &&
          Number(representation.height) <= Number(maxHeight),
      );
      video = capped[0] || sorted[sorted.length - 1];
    } else {
      video = sorted[0];
    }
  }

  let audio = audios.length
    ? audios.slice().sort((a, b) => scoreDashRepresentation(b) - scoreDashRepresentation(a))[0]
    : null;

  const muxed = Boolean(video && hasAudioCodec(video.codecs));
  if (muxed) audio = null;

  const warnings = [];
  if (video && !audio && !muxed) {
    warnings.push('No separate audio track was found; the saved file may be silent.');
  }
  if (!video && audio) warnings.push('Audio-only DASH stream.');
  if ([video, audio].some((representation) => representation?.segmentType === 'base')) {
    warnings.push('Single-file Representation; the whole file will be downloaded.');
  }

  return { video, audio, muxed, audioOnly: !video && Boolean(audio), warnings };
}

export function parseIsoDuration(value) {
  const input = String(value ?? '').trim();
  if (!input) return null;
  const match =
    /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      input,
    );
  if (!match) return null;
  const [, weeks, days, hours, minutes, seconds] = match;
  if (!weeks && !days && !hours && !minutes && !seconds) return null;
  return (
    (Number(weeks) || 0) * 604_800 +
    (Number(days) || 0) * 86_400 +
    (Number(hours) || 0) * 3_600 +
    (Number(minutes) || 0) * 60 +
    (Number(seconds) || 0)
  );
}

export function substituteTemplate(template, variables) {
  return String(template ?? '').replace(
    /\$\$|\$([A-Za-z][A-Za-z0-9]*)(?:%0?(\d+)d)?\$/g,
    (match, name, width) => {
      if (match === '$$') return '$';
      if (!(name in variables)) {
        throw new Error(`Unsupported DASH URL template variable: $${name}$.`);
      }
      let value = String(variables[name]);
      if (width) value = value.padStart(Number(width), '0');
      return value;
    },
  );
}

export function parseByteRange(value) {
  const match = /^(\d+)-(\d+)$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const offset = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) || end < offset) return null;
  return { offset, length: end - offset + 1 };
}

function buildSegmentInfo(representation, adaptation, context) {
  const representationTemplate = child(representation, 'SegmentTemplate');
  const adaptationTemplate = child(adaptation, 'SegmentTemplate');
  if (representationTemplate || adaptationTemplate) {
    return buildTemplate(
      representationTemplate || adaptationTemplate,
      representationTemplate ? adaptationTemplate : null,
      representation,
      context,
    );
  }

  const representationList = child(representation, 'SegmentList');
  const adaptationList = child(adaptation, 'SegmentList');
  if (representationList || adaptationList) {
    return buildSegmentList(
      representationList || adaptationList,
      representationList ? adaptationList : null,
      representation,
      context,
    );
  }

  const representationBase = child(representation, 'SegmentBase');
  const adaptationBase = child(adaptation, 'SegmentBase');
  const segmentBase = representationBase || adaptationBase;
  if (segmentBase) {
    if (!context.baseExplicit) {
      throw new Error(
        `DASH Representation ${representation.attrs.id || '(no id)'} has SegmentBase but no BaseURL.`,
      );
    }
    const initNode = child(segmentBase, 'Initialization') || child(adaptationBase, 'Initialization');
    const initRange = parseByteRange(initNode?.attrs?.range);
    const indexRange = parseByteRange(
      segmentBase.attrs.indexRange || adaptationBase?.attrs?.indexRange,
    );
    return {
      segmentType: 'base',
      initialization: initRange ? { url: context.baseUrl, range: initRange } : null,
      indexRange,
      segments: [{ url: context.baseUrl, range: null }],
    };
  }

  if (context.baseExplicit) {
    return {
      segmentType: 'base',
      initialization: null,
      indexRange: null,
      segments: [{ url: context.baseUrl, range: null }],
    };
  }

  throw new Error(
    `DASH Representation ${representation.attrs.id || '(no id)'} has no segment information.`,
  );
}

/**
 * Parse an ISO BMFF `sidx` (Segment Index) box into sequential byte ranges.
 * Returns null when the buffer is not a flat single-level `sidx` box.
 */
export function parseSidxBox(bytes, indexRangeEnd) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  if (data.byteLength < 32) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const boxSize = view.getUint32(0, false);
  const boxType = String.fromCharCode(data[4], data[5], data[6], data[7]);
  if (boxType !== 'sidx' || boxSize < 32 || boxSize > data.byteLength) return null;

  const version = view.getUint8(8);
  let pos = 12;
  pos += 4; // reference_ID
  pos += 4; // timescale
  let firstOffset;
  if (version === 0) {
    pos += 4; // earliest_presentation_time
    firstOffset = view.getUint32(pos, false);
    pos += 4;
  } else {
    if (boxSize < 44) return null;
    pos += 8; // earliest_presentation_time
    firstOffset = Number(view.getBigUint64(pos, false));
    pos += 8;
  }
  pos += 2; // reserved
  const referenceCount = view.getUint16(pos, false);
  pos += 2;
  if (!referenceCount || pos + referenceCount * 12 > boxSize) return null;

  const ranges = [];
  let cursor = Number(indexRangeEnd) + firstOffset;
  if (!Number.isSafeInteger(cursor) || cursor < 0) return null;

  for (let i = 0; i < referenceCount; i += 1) {
    const word0 = view.getUint32(pos, false);
    const referenceType = (word0 >>> 31) & 1;
    const referencedSize = word0 & 0x7fffffff;
    if (referenceType !== 0 || !referencedSize) return null;
    ranges.push({ offset: cursor, length: referencedSize });
    cursor += referencedSize;
    pos += 12;
  }
  return ranges;
}

function buildTemplate(templateNode, inheritedNode, representation, context) {
  const attrs = {
    ...(inheritedNode?.attrs || {}),
    ...(templateNode?.attrs || {}),
  };
  const timelineNode =
    child(templateNode, 'SegmentTimeline') || child(inheritedNode, 'SegmentTimeline');
  const timescale = toInt(attrs.timescale, 1);
  const startNumber = toInt(attrs.startNumber, 1);
  const presentationTimeOffset = toInt(attrs.presentationTimeOffset, 0);
  const variables = {
    RepresentationID: context.representationId,
    Bandwidth: context.bandwidth,
  };

  const mediaTemplate = attrs.media;
  if (!mediaTemplate) throw new Error('DASH SegmentTemplate is missing the media attribute.');

  let initialization = null;
  if (attrs.initialization) {
    const url = resolveUrl(
      substituteTemplate(attrs.initialization, {
        ...variables,
        Number: startNumber,
        Time: presentationTimeOffset,
      }),
      context.baseUrl,
    );
    initialization = { url, range: null };
  }

  const segments = [];
  if (timelineNode) {
    const timeline = parseTimeline(timelineNode, timescale, context.periodDuration);
    if (!timeline.length) throw new Error('DASH SegmentTimeline contains no segments.');
    for (let index = 0; index < timeline.length; index += 1) {
      const entry = timeline[index];
      const number = startNumber + index;
      segments.push({
        url: resolveUrl(
          substituteTemplate(mediaTemplate, {
            ...variables,
            Number: number,
            Time: entry.time,
          }),
          context.baseUrl,
        ),
        range: null,
        number,
        time: entry.time,
        duration: entry.duration,
      });
      if (segments.length > MAX_SEGMENTS_PER_TRACK) {
        throw new Error('DASH playlist exceeds the 20,000-segment safety limit.');
      }
    }
  } else {
    const duration = toInt(attrs.duration, 0);
    if (!duration) {
      throw new Error('DASH SegmentTemplate needs duration or SegmentTimeline.');
    }
    const endNumber = toInt(attrs.endNumber, 0);
    let count;
    if (endNumber >= startNumber) {
      count = endNumber - startNumber + 1;
    } else if (context.periodDuration != null) {
      count = Math.ceil((context.periodDuration * timescale) / duration);
    } else {
      throw new Error('DASH SegmentTemplate needs a Period duration to compute segment count.');
    }
    if (count > MAX_SEGMENTS_PER_TRACK) {
      throw new Error('DASH playlist exceeds the 20,000-segment safety limit.');
    }
    for (let index = 0; index < count; index += 1) {
      const number = startNumber + index;
      const time = presentationTimeOffset + index * duration;
      segments.push({
        url: resolveUrl(
          substituteTemplate(mediaTemplate, {
            ...variables,
            Number: number,
            Time: time,
          }),
          context.baseUrl,
        ),
        range: null,
        number,
        time,
        duration,
      });
    }
  }

  return {
    segmentType: 'template',
    initialization,
    segments,
    timescale,
    presentationTimeOffset,
  };
}

function buildSegmentList(listNode, inheritedNode, representation, context) {
  const initializationNode =
    child(listNode, 'Initialization') || child(inheritedNode, 'Initialization');
  let initialization = null;
  if (initializationNode?.attrs.sourceURL) {
    initialization = {
      url: resolveUrl(
        substituteTemplate(initializationNode.attrs.sourceURL, {
          RepresentationID: context.representationId,
          Bandwidth: context.bandwidth,
        }),
        context.baseUrl,
      ),
      range: parseByteRange(initializationNode.attrs.range),
    };
  }

  const segmentNodes = children(listNode, 'SegmentURL');
  const fallbackNodes = children(inheritedNode, 'SegmentURL');
  const nodes = segmentNodes.length ? segmentNodes : fallbackNodes;
  if (!nodes.length) throw new Error('DASH SegmentList contains no SegmentURL entries.');

  const segments = nodes.map((node) => {
    const media = node.attrs.media;
    if (!media) throw new Error('DASH SegmentURL is missing the media attribute.');
    return {
      url: resolveUrl(
        substituteTemplate(media, {
          RepresentationID: context.representationId,
          Bandwidth: context.bandwidth,
        }),
        context.baseUrl,
      ),
      range: parseByteRange(node.attrs.mediaRange),
      number: null,
      time: null,
      duration: null,
    };
  });
  if (segments.length > MAX_SEGMENTS_PER_TRACK) {
    throw new Error('DASH SegmentList exceeds the 20,000-segment safety limit.');
  }

  return { segmentType: 'list', initialization, segments };
}

function parseTimeline(node, timescale, periodDuration) {
  const entries = [];
  const nodes = children(node, 'S');
  let currentStart = 0;

  for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
    const attrs = nodes[nodeIndex].attrs;
    const start = attrs.t != null ? toInt(attrs.t, currentStart) : currentStart;
    const duration = toInt(attrs.d, 0);
    if (!duration) throw new Error('DASH SegmentTimeline has an <S> without duration.');
    let repeat = attrs.r != null ? toInt(attrs.r, 0) : 0;

    if (repeat < 0) {
      const next = nodes[nodeIndex + 1];
      const end =
        next?.attrs.t != null
          ? toInt(next.attrs.t, 0)
          : periodDuration != null
            ? Math.round(periodDuration * timescale)
            : null;
      repeat = end == null ? 0 : Math.max(0, Math.ceil((end - start) / duration) - 1);
    }

    let time = start;
    for (let index = 0; index <= repeat; index += 1) {
      entries.push({ time, duration });
      time += duration;
      if (entries.length > MAX_SEGMENTS_PER_TRACK) {
        throw new Error('DASH SegmentTimeline exceeds the 20,000-segment safety limit.');
      }
    }
    currentStart = time;
  }

  return entries;
}

function resolveBase(node, parentUrl, parentExplicit) {
  const base = child(node, 'BaseURL');
  const raw = base?.text?.trim() || '';
  if (!raw) return { url: parentUrl, explicit: parentExplicit };
  return { url: resolveUrl(raw, parentUrl), explicit: true };
}

function resolveUrl(value, baseUrl) {
  try {
    return new URL(String(value), baseUrl).href;
  } catch {
    return String(value);
  }
}

function contentTypeOf(node) {
  const explicit = attr(node, 'contentType');
  if (explicit) return explicit.toLowerCase();
  const mime = attr(node, 'mimeType');
  if (mime) return contentTypeFromMime(mime);
  const codecs = attr(node, 'codecs');
  return contentTypeFromCodecs(codecs);
}

function contentTypeFromMime(mimeType) {
  const mime = String(mimeType || '').toLowerCase();
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.includes('mp4')) return '';
  return '';
}

function contentTypeFromCodecs(codecs) {
  const value = String(codecs || '');
  if (VIDEO_CODEC.test(value)) return 'video';
  if (AUDIO_CODEC.test(value)) return 'audio';
  return '';
}

function isVideoRepresentation(representation) {
  if (representation.contentType === 'video') return true;
  if (String(representation.mimeType).toLowerCase().startsWith('video/')) return true;
  if (Number(representation.width) > 0 || Number(representation.height) > 0) return true;
  return VIDEO_CODEC.test(representation.codecs || '');
}

function isAudioRepresentation(representation) {
  if (isVideoRepresentation(representation)) return false;
  if (representation.contentType === 'audio') return true;
  if (String(representation.mimeType).toLowerCase().startsWith('audio/')) return true;
  return AUDIO_CODEC.test(representation.codecs || '');
}

function hasAudioCodec(codecs) {
  return AUDIO_CODEC.test(String(codecs || ''));
}

function collectProtection(node) {
  const out = [];
  for (const protection of children(node, 'ContentProtection')) {
    out.push({
      schemeIdUri: attr(protection, 'schemeIdUri') || '',
      value: attr(protection, 'value') || '',
      kid: attr(protection, 'default_KID') || '',
    });
  }
  return out;
}

function dedupeProtection(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = `${item.schemeIdUri}|${item.value}|${item.kid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function parseFrameRate(value) {
  const input = String(value ?? '').trim();
  if (!input) return null;
  if (input.includes('/')) {
    const [numerator, denominator] = input.split('/').map(Number);
    return denominator ? numerator / denominator : null;
  }
  const number = Number(input);
  return Number.isFinite(number) ? number : null;
}

function children(node, name) {
  return (node?.children || []).filter((childNode) => childNode.name === name);
}

function child(node, name) {
  return (node?.children || []).find((childNode) => childNode.name === name) || null;
}

function attr(node, name) {
  return node?.attrs?.[name] ?? '';
}

function intAttr(node, name) {
  return toInt(attr(node, name), 0);
}

function toInt(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function parseAttributes(source) {
  const attrs = {};
  const pattern = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = pattern.exec(source))) {
    attrs[localName(match[1])] = decodeEntities(match[3] ?? match[4] ?? '');
  }
  return attrs;
}

function localName(name) {
  const value = String(name);
  const colon = value.lastIndexOf(':');
  return colon === -1 ? value : value.slice(colon + 1);
}

function decodeEntities(value) {
  return String(value).replace(
    /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
    (match, entity) => {
      if (entity === 'amp') return '&';
      if (entity === 'lt') return '<';
      if (entity === 'gt') return '>';
      if (entity === 'quot') return '"';
      if (entity === 'apos') return "'";
      try {
        const codePoint = entity[1].toLowerCase() === 'x'
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
      } catch {
        return match;
      }
    },
  );
}

function findTagEnd(input, start) {
  let quote = null;
  for (let index = start; index < input.length; index += 1) {
    const char = input[index];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return index;
    }
  }
  return -1;
}
