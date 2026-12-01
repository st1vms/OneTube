import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import packageJson from '../../package.json';
import {
  buildDiagnosticExportBundle,
  buildDiagnosticExportFilename,
  createDiagnosticEntry,
  DIAGNOSTIC_DISCLAIMER_FULL,
  DIAGNOSTIC_DISCLAIMER_REDACTED,
  DiagnosticBuffer,
  sanitizeDiagnosticData,
  sanitizeUrlForLog,
} from '../../src/shared/diagnostics';
import { createNewRule, STORAGE_KEYS } from '../../src/shared/storage';
import { DEFAULT_SETTINGS, type DiagnosticLogEntry } from '../../src/shared/types';
import { APP_VERSION } from '../../src/shared/version';
import { requestExportDiagnostics } from '../../src/ui/shared/api';

describe('Diagnostic Logging, Sanitization & Privacy-Safe Export', () => {
  it('enables diagnostic logging by default in DEFAULT_SETTINGS', () => {
    expect(DEFAULT_SETTINGS.diagnosticLoggingEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.maxDiagnosticEntries).toBeGreaterThanOrEqual(1000);
  });

  it('strips URL query parameters, tokens, cookies, base64 blobs, and typed arrays at capture time', () => {
    expect(
      sanitizeUrlForLog(
        'https://www.youtube.com/api/timedtext?v=abc12345678&pot=SECRET_POT&sig=SECRET_SIG'
      )
    ).toBe('https://www.youtube.com/api/timedtext');
    expect(
      sanitizeUrlForLog('https://www.youtube.com/results?search_query=private+medical+query')
    ).toBe('https://www.youtube.com/results');

    const sanitized = sanitizeDiagnosticData({
      url: 'https://www.youtube.com/watch?v=secret12345',
      cookieHeader: 'SID=verysecret',
      apiKey: 'AIzaSecret',
      thumb: 'data:image/jpeg;base64,' + 'A'.repeat(200),
      embedding: new Float32Array(512),
      note: 'Failed https://www.youtube.com/youtubei/v1/player?key=SECRET123&pot=TOKEN99',
    })!;

    expect(sanitized.url).toBe('https://www.youtube.com/watch');
    expect(sanitized.cookieHeader).toBe('[omitted]');
    expect(sanitized.apiKey).toBe('[omitted]');
    expect(String(sanitized.thumb)).toContain('data:[omitted');
    expect(sanitized.embedding).toBe('[binary 2048 bytes]');
    expect(String(sanitized.note)).not.toContain('SECRET123');
    expect(String(sanitized.note)).not.toContain('TOKEN99');
  });

  it('batches logs in DiagnosticBuffer, flushes immediately on error, and drops logs when disabled', () => {
    const flushed: Array<Array<Omit<DiagnosticLogEntry, 'id'>>> = [];
    const buf = new DiagnosticBuffer({
      source: 'worker',
      onFlush: (entries) => flushed.push(entries),
      flushIntervalMs: 10000,
      maxBatchSize: 10,
    });

    buf.log('model', 'info', 'step1', 'Starting');
    expect(flushed).toHaveLength(0);

    // Errors flush immediately along with any queued events
    buf.log('lifecycle', 'error', 'worker_crash', 'OOM');
    expect(flushed).toHaveLength(1);
    expect(flushed[0]).toHaveLength(2);

    // Disabling drops new events completely
    buf.setEnabled(false);
    buf.log('eval', 'error', 'ignored', 'Should not flush');
    buf.flush();
    expect(flushed).toHaveLength(1);
  });

  it('produces privacy-safe redacted exports with consistent pseudonyms, summary stats, and disclaimer', () => {
    const secretRule = createNewRule({
      id: 'rule-secret-1',
      name: 'Sensitive Topic',
      type: 'filter',
      keywords: ['privateKeyword', 'otherSecret'],
      threshold: 0.65,
    });

    const eventsNewestFirst: DiagnosticLogEntry[] = [
      {
        ...createDiagnosticEntry('offscreen', 'lifecycle', 'error', 'worker_crash', 'WASM OOM'),
        id: 3,
        timestamp: 3000,
      },
      {
        ...createDiagnosticEntry('worker', 'eval', 'debug', 'video_pass2_visual_evaluated', 'Pass 2', {
          videoId: '5YG1hMaPWvc',
          channelName: 'Max the Meat Guy',
          inferenceMs: 140,
          topFilter: { ruleName: 'Sensitive Topic', modality: 'visual_thumbnail', score: 0.72 },
        }),
        id: 2,
        timestamp: 2000,
      },
      {
        ...createDiagnosticEntry('worker', 'eval', 'debug', 'video_pass1_evaluated', 'Pass 1', {
          videoId: '5YG1hMaPWvc',
          title: 'Private Video Title About Burgers',
          inferenceMs: 22,
        }),
        id: 1,
        timestamp: 1000,
      },
    ];

    const baseEnv = {
      extensionName: 'YoutubeOne',
      extensionVersion: APP_VERSION,
      buildMode: 'cws' as const,
      userAgent: 'Chrome/131',
      platform: 'Linux',
      language: 'en-US',
      hardwareConcurrency: 8,
      deviceMemoryGb: 16,
      crossOriginIsolated: false,
      webgpu: { available: true, hasShaderF16: false },
      modelStatus: {
        state: 'ready' as const,
        buildMode: 'cws' as const,
        modelPack: 'multilingual-lite' as const,
        modelId: 'minilm + clip',
        activeBackend: 'wasm' as const,
        webgpuAvailable: true,
        visionReady: true,
        downloadProgress: 100,
        bundledModels: [],
      },
      settings: { ...DEFAULT_SETTINGS },
      cacheStats: { cachedVideos: 10, cachedRules: 1, logEntries: 1, diagnosticLogEntries: 3 },
      transformersCache: { fileCount: 2, totalBytes: 150000000, files: [] },
    };

    const redacted = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: baseEnv,
      rules: [secretRule],
      recentActivity: [
        {
          id: 1,
          timestamp: 2500,
          videoId: '5YG1hMaPWvc',
          title: 'Private Video Title About Burgers',
          channelName: 'Max the Meat Guy',
          surface: 'feed',
          action: 'blocked',
          ruleId: secretRule.id,
          ruleName: secretRule.name,
          modality: 'visual_thumbnail',
          score: 0.72,
        },
      ],
      eventsNewestFirst,
      saltForTests: 'fixed-test-salt',
    });

    const serialized = JSON.stringify(redacted);
    expect(redacted.disclaimer).toBe(DIAGNOSTIC_DISCLAIMER_REDACTED);
    expect(serialized).not.toContain('5YG1hMaPWvc');
    expect(serialized).not.toContain('Private Video Title About Burgers');
    expect(serialized).not.toContain('Max the Meat Guy');
    expect(serialized).not.toContain('privateKeyword');
    expect(serialized).not.toContain('Sensitive Topic');

    // Chronological order & consistent pseudonym correlation across Pass 1 -> Pass 2 -> Activity
    expect(redacted.events.map((e) => e.event)).toEqual([
      'video_pass1_evaluated',
      'video_pass2_visual_evaluated',
      'worker_crash',
    ]);
    const vidPass1 = redacted.events[0].data?.videoId;
    const vidPass2 = redacted.events[1].data?.videoId;
    const vidActivity = redacted.recentActivity[0].videoId;
    expect(vidPass1).toMatch(/^vid_[0-9a-f]{8}$/);
    expect(vidPass2).toBe(vidPass1);
    expect(vidActivity).toBe(vidPass1);

    // Precomputed summary captures crashes & latency
    expect(redacted.summary.workerCrashes).toBe(1);
    expect(redacted.summary.errorCount).toBe(1);
    expect(redacted.summary.evalLatencyMs.samples).toBe(2);
    expect(redacted.summary.evalLatencyMs.max).toBe(140);

    // Full opt-in export keeps video & rule text and sets the full disclaimer
    const full = buildDiagnosticExportBundle({
      redactionMode: 'full',
      environment: baseEnv,
      rules: [secretRule],
      recentActivity: [],
      eventsNewestFirst,
      saltForTests: 'fixed-test-salt',
    });
    expect(full.disclaimer).toBe(DIAGNOSTIC_DISCLAIMER_FULL);
    expect(full.environment.rules[0].keywords).toEqual(['privateKeyword', 'otherSecret']);
    expect(full.events[0].data?.videoId).toBe('5YG1hMaPWvc');

    expect(buildDiagnosticExportFilename('redacted')).toMatch(
      /^youtubeone-diagnostics-redacted-\d{8}-\d{6}\.json$/
    );
  });

  it('keeps APP_VERSION, exported diagnostic logs, and build manifest aligned with package.json', async () => {
    expect(APP_VERSION).toBe(packageJson.version);

    const buildScript = fs.readFileSync(path.resolve('scripts/build.mjs'), 'utf8');
    expect(buildScript).toContain("path.join(ROOT, 'package.json')");
    expect(buildScript).toContain('version: MANIFEST_VERSION');
    expect(buildScript).not.toMatch(/version:\s*['"]\d+\.\d+\.\d+['"]/);

    const prevChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
    try {
      (globalThis as unknown as { chrome: unknown }).chrome = {
        storage: {
          local: {
            get: vi.fn(async (key: string) => ({
              [key]: key === STORAGE_KEYS.SETTINGS ? { ...DEFAULT_SETTINGS } : [],
            })),
            set: vi.fn(async () => {}),
          },
        },
        runtime: {
          getManifest: vi.fn(() => ({ name: 'YoutubeOne', version: '9.9.9-stale' })),
          sendMessage: vi.fn(async () => {
            throw new Error('SW unavailable in test');
          }),
        },
      };

      const exported = await requestExportDiagnostics('redacted');
      expect(exported.bundle.environment.extensionVersion).toBe(packageJson.version);
    } finally {
      (globalThis as unknown as { chrome?: unknown }).chrome = prevChrome;
    }
  });
});
