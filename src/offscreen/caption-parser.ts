import { stripCaptionStageCues } from '../shared/description-utils';
import type { CaptionCue, CaptionWindow, CardCaptionSegment } from '../shared/types';

export { stripCaptionStageCues };

const XML_ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
};

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&(?:amp|lt|gt|quot|apos|#x[0-9a-fA-F]+|#\d+);/g, (entity) => {
      if (entity in XML_ENTITY_MAP) {
        return XML_ENTITY_MAP[entity];
      }
      if (entity.startsWith('&#x') || entity.startsWith('&#X')) {
        const codePoint = parseInt(entity.slice(3, -1), 16);
        return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : entity;
      }
      if (entity.startsWith('&#')) {
        const codePoint = parseInt(entity.slice(2, -1), 10);
        return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : entity;
      }
      return entity;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function stripXmlTags(input: string, collapseInlineSTag: boolean): string {
  let out = '';
  let i = 0;
  while (i < input.length) {
    if (input[i] === '<') {
      const closeIdx = input.indexOf('>', i + 1);
      if (closeIdx === -1) {
        out += ' ';
        break;
      }
      const tagInner = input.slice(i + 1, closeIdx).trim();
      const isInlineSTag =
        collapseInlineSTag && /^\/?s(?:\s|$)/i.test(tagInner);
      if (!isInlineSTag) {
        out += ' ';
      }
      i = closeIdx + 1;
      continue;
    }
    out += input[i];
    i++;
  }
  return out;
}

export function parseJson3Captions(rawJson: string): CaptionCue[] {
  try {
    const parsed = JSON.parse(rawJson) as {
      events?: Array<{
        tStartMs?: number;
        dDurationMs?: number;
        segs?: Array<{ utf8?: string }>;
      }>;
    };
    const events = parsed.events ?? [];
    const cues: CaptionCue[] = [];

    for (const ev of events) {
      if (typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs)) continue;
      const rawText = ev.segs
        .map((s) => s.utf8 ?? '')
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      const text = stripCaptionStageCues(rawText);
      if (!text) continue;

      const startSec = ev.tStartMs / 1000;
      const durSec = typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0
        ? ev.dDurationMs / 1000
        : 3.0;
      cues.push({
        startSec,
        endSec: startSec + durSec,
        text,
      });
    }
    return cues;
  } catch {
    return [];
  }
}

export function parseXmlCaptions(rawXml: string): CaptionCue[] {
  const cues: CaptionCue[] = [];

  // 1. Legacy YouTube XML format: <transcript><text start="1.2" dur="3.4">...</text></transcript>
  const legacyRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let match: RegExpExecArray | null;

  while ((match = legacyRegex.exec(rawXml)) !== null) {
    const attrs = match[1];
    const rawBody = match[2];
    const startMatch = /\bstart="([\d.]+)"/.exec(attrs);
    if (!startMatch) continue;
    const durMatch = /\bdur="([\d.]+)"/.exec(attrs);

    const startSec = parseFloat(startMatch[1]);
    const durSec = durMatch ? parseFloat(durMatch[1]) : 3.0;
    const text = stripCaptionStageCues(decodeXmlEntities(stripXmlTags(rawBody, false)));
    if (!text) continue;

    cues.push({
      startSec,
      endSec: startSec + (Number.isFinite(durSec) && durSec > 0 ? durSec : 3.0),
      text,
    });
  }

  if (cues.length > 0) {
    return cues;
  }

  // 2. Modern YouTube timedtext format="3" XML:
  //    <timedtext format="3"><body><p t="120" d="4560"><s>word1</s><s t="240"> word2</s></p></body></timedtext>
  const format3Regex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  while ((match = format3Regex.exec(rawXml)) !== null) {
    const attrs = match[1];
    const rawBody = match[2];
    const startMsMatch = /\bt="(\d+)"/.exec(attrs);
    if (!startMsMatch) continue;
    const durMsMatch = /\bd="(\d+)"/.exec(attrs);

    const startMs = parseInt(startMsMatch[1], 10);
    const durMs = durMsMatch ? parseInt(durMsMatch[1], 10) : 3000;
    if (!Number.isFinite(startMs)) continue;

    // Preserve intra-word/contraction joins inside <s>...</s> segments while converting <br/>/other tags to spaces
    const stripped = stripXmlTags(rawBody, true);
    const text = stripCaptionStageCues(decodeXmlEntities(stripped));
    if (!text) continue;

    const startSec = startMs / 1000;
    const durSec = Number.isFinite(durMs) && durMs > 0 ? durMs / 1000 : 3.0;
    cues.push({
      startSec,
      endSec: startSec + durSec,
      text,
    });
  }

  return cues;
}

export function parseCaptions(rawPayload: string, format: 'json3' | 'xml'): CaptionCue[] {
  if (format === 'json3') {
    const jsonCues = parseJson3Captions(rawPayload);
    if (jsonCues.length > 0) return jsonCues;
  }
  return parseXmlCaptions(rawPayload);
}

/**
 * Merges short caption cues into overlapping sliding windows so multi-second
 * phrases spanning adjacent subtitles are evaluated intact.
 */
export function buildCaptionWindows(
  cues: CaptionCue[],
  windowSec = 8,
  strideSec = 4
): CaptionWindow[] {
  const sanitizedCues: CaptionCue[] = [];
  for (const cue of cues) {
    const cleanText = stripCaptionStageCues(cue.text);
    if (cleanText) {
      sanitizedCues.push(cleanText === cue.text ? cue : { ...cue, text: cleanText });
    }
  }
  if (sanitizedCues.length === 0) return [];
  const sorted = [...sanitizedCues].sort((a, b) => a.startSec - b.startSec);
  const lastEnd = Math.max(...sorted.map((c) => c.endSec));
  const windows: CaptionWindow[] = [];

  for (let start = Math.floor(sorted[0].startSec); start <= lastEnd; start += strideSec) {
    const end = start + windowSec;
    const overlapping = sorted.filter((c) => c.endSec > start && c.startSec < end);
    if (overlapping.length === 0) continue;

    const text = overlapping
      .map((c) => c.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!text) continue;
    const prev = windows[windows.length - 1];
    if (prev && prev.text === text) continue;

    windows.push({
      startSec: overlapping[0].startSec,
      endSec: Math.max(...overlapping.map((c) => c.endSec)),
      text,
    });
  }

  return windows;
}

/**
 * Merges spoken caption cues into non-overlapping fixed-duration windows (~16s) for fast
 * semantic AI Watch screening without encoding overlapping sliding windows multiple times.
 */
export function buildWatchSemanticCaptionWindows(
  cues: CaptionCue[],
  windowSec = 16,
  maxChars = 360
): CaptionWindow[] {
  const sanitizedCues: CaptionCue[] = [];
  for (const cue of cues) {
    const cleanText = stripCaptionStageCues(cue.text);
    if (cleanText) {
      sanitizedCues.push(cleanText === cue.text ? cue : { ...cue, text: cleanText });
    }
  }
  if (sanitizedCues.length === 0) return [];

  const sorted = [...sanitizedCues].sort((a, b) => a.startSec - b.startSec);
  const safeWindowSec = Math.max(4, windowSec);
  const buckets = new Map<
    number,
    { startSec: number; endSec: number; parts: string[]; lastPart: string }
  >();

  for (const cue of sorted) {
    const startSec = Math.max(0, Number.isFinite(cue.startSec) ? cue.startSec : 0);
    const endSec = Math.max(startSec, Number.isFinite(cue.endSec) ? cue.endSec : startSec + 3);
    const bucketIdx = Math.floor(startSec / safeWindowSec);
    let bucket = buckets.get(bucketIdx);
    if (!bucket) {
      bucket = { startSec: cue.startSec, endSec, parts: [], lastPart: '' };
      buckets.set(bucketIdx, bucket);
    } else if (endSec > bucket.endSec) {
      bucket.endSec = endSec;
    }
    if (cue.text !== bucket.lastPart) {
      bucket.parts.push(cue.text);
      bucket.lastPart = cue.text;
    }
  }

  const orderedIndices = [...buckets.keys()].sort((a, b) => a - b);
  const windows: CaptionWindow[] = [];
  for (const idx of orderedIndices) {
    const bucket = buckets.get(idx)!;
    const joined = bucket.parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!joined) continue;
    windows.push({
      startSec: bucket.startSec,
      endSec: bucket.endSec,
      text: trimChunkText(joined, maxChars),
    });
  }
  return windows;
}

/**
 * Groups spoken caption cues into non-overlapping fixed-duration segments (~25s)
 * for fast, accurate card-level Hide & Highlight scoring without double-counting
 * a single spoken sentence across overlapping sliding windows.
 */
export function buildCardCaptionSegments(
  cues: CaptionCue[],
  segmentSec = 25,
  maxSegments = 90
): CardCaptionSegment[] {
  const sanitizedCues: CaptionCue[] = [];
  for (const cue of cues) {
    const cleanText = stripCaptionStageCues(cue.text);
    if (cleanText) {
      sanitizedCues.push(cleanText === cue.text ? cue : { ...cue, text: cleanText });
    }
  }
  if (sanitizedCues.length === 0) return [];

  const sorted = [...sanitizedCues].sort((a, b) => a.startSec - b.startSec);
  const safeSegmentSec = Math.max(5, segmentSec);
  const buckets = new Map<number, { startSec: number; parts: string[]; lastPart: string }>();

  for (const cue of sorted) {
    const startSec = Math.max(0, Number.isFinite(cue.startSec) ? cue.startSec : 0);
    const bucketIdx = Math.floor(startSec / safeSegmentSec);
    let bucket = buckets.get(bucketIdx);
    if (!bucket) {
      bucket = { startSec, parts: [], lastPart: '' };
      buckets.set(bucketIdx, bucket);
    }
    if (cue.text !== bucket.lastPart) {
      bucket.parts.push(cue.text);
      bucket.lastPart = cue.text;
    }
  }

  const orderedIndices = [...buckets.keys()].sort((a, b) => a - b);
  const allSegments: CardCaptionSegment[] = [];
  for (const idx of orderedIndices) {
    const bucket = buckets.get(idx)!;
    const text = bucket.parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    allSegments.push({ startSec: Math.round(bucket.startSec), text });
  }

  if (allSegments.length <= maxSegments || maxSegments < 2) {
    return allSegments;
  }

  // Evenly subsample ultra-long transcripts while always preserving the opening hook (index 0)
  const sampled: CardCaptionSegment[] = [allSegments[0]];
  const step = (allSegments.length - 1) / (maxSegments - 1);
  let lastPicked = 0;
  for (let i = 1; i < maxSegments; i++) {
    const idx = Math.min(allSegments.length - 1, Math.round(i * step));
    if (idx > lastPicked) {
      sampled.push(allSegments[idx]);
      lastPicked = idx;
    }
  }
  return sampled;
}

function trimChunkText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  return lastSpace >= Math.floor(maxChars * 0.6) ? slice.slice(0, lastSpace) : slice;
}

/**
 * Selects a compact, evenly distributed set of representative transcript chunks
 * (always including the opening intro segment) for fast batched MiniLM encoding & IDB caching.
 */
export function selectCaptionSemanticChunks(
  segments: CardCaptionSegment[],
  maxChunks = 6,
  maxCharsPerChunk = 420
): CardCaptionSegment[] {
  if (segments.length === 0 || maxChunks <= 0) return [];
  if (segments.length <= maxChunks) {
    return segments.map((s) => ({
      startSec: s.startSec,
      text: trimChunkText(s.text, maxCharsPerChunk),
    }));
  }
  const picked: CardCaptionSegment[] = [];
  const step = (segments.length - 1) / (maxChunks - 1);
  let lastIdx = -1;
  for (let i = 0; i < maxChunks; i++) {
    const idx = i === maxChunks - 1 ? segments.length - 1 : Math.round(i * step);
    if (idx > lastIdx && segments[idx]) {
      picked.push({
        startSec: segments[idx].startSec,
        text: trimChunkText(segments[idx].text, maxCharsPerChunk),
      });
      lastIdx = idx;
    }
  }
  return picked;
}

/**
 * Fast FNV-1a hash of the representative caption semantic chunks for IndexedDB cache validation.
 */
export function computeCaptionSegmentsHash(chunks: CardCaptionSegment[]): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < chunks.length; i++) {
    const str = chunks[i].text;
    for (let j = 0; j < str.length; j++) {
      h ^= str.charCodeAt(j);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0x1f;
    h = Math.imul(h, 0x01000193);
  }
  return `${chunks.length}:${(h >>> 0).toString(16).padStart(8, '0')}`;
}
