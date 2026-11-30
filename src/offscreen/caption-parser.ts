import { stripCaptionStageCues } from '../shared/description-utils';
import type { CaptionCue, CaptionWindow } from '../shared/types';

export { stripCaptionStageCues };

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/\s+/g, ' ')
    .trim();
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
    const text = stripCaptionStageCues(decodeXmlEntities(rawBody.replace(/<[^>]+>/g, ' ')));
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
    const stripped = rawBody
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/?s\b[^>]*>/gi, '')
      .replace(/<[^>]+>/g, ' ');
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
