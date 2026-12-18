import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import packageJson from '../../package.json';
import {
  buildDiagnosticExportBundle,
  buildDiagnosticExportFilename,
  classifyYouTubePageType,
  computeDiagnosticHints,
  createDiagnosticEntry,
  DIAGNOSTIC_DISCLAIMER_FULL,
  DIAGNOSTIC_DISCLAIMER_REDACTED,
  DIAGNOSTIC_SENSITIVE_CHECKBOX_LABEL,
  DIAGNOSTIC_SENSITIVE_CHECKBOX_NOTE,
  DiagnosticBuffer,
  sanitizeDiagnosticData,
  sanitizeUrlForLog,
} from '../../src/shared/diagnostics';
import { createNewRule, STORAGE_KEYS } from '../../src/shared/storage';
import {
  DEFAULT_SETTINGS,
  NSFW_RULE_ID,
  NSFW_RULE_NAME,
  SHORTS_AD_RULE_ID,
  SHORTS_AD_RULE_NAME,
  type ActivityLogEntry,
  type DiagnosticEnvironmentSnapshot,
  type DiagnosticLogEntry,
} from '../../src/shared/types';
import { APP_VERSION } from '../../src/shared/version';
import { DashboardToastStack, useDashboardToast } from '../../src/ui/dashboard/DashboardToast';
import { LogsView } from '../../src/ui/dashboard/LogsView';
import { requestExportDiagnostics } from '../../src/ui/shared/api';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Diagnostic Logging, Sanitization & Privacy-Safe Export', () => {
  it('enables diagnostic logging by default in DEFAULT_SETTINGS', () => {
    expect(DEFAULT_SETTINGS.diagnosticLoggingEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.maxDiagnosticEntries).toBeGreaterThanOrEqual(1000);
  });

  it('strips URL query parameters, client IPs, tokens, cookies, raw payloads, base64 blobs, and typed arrays at capture time', () => {
    expect(
      sanitizeUrlForLog(
        'https://www.youtube.com/api/timedtext?v=abc12345678&ip=203.0.113.42&pot=SECRET_POT&sig=SECRET_SIG'
      )
    ).toBe('https://www.youtube.com/api/timedtext');
    expect(
      sanitizeUrlForLog('https://www.youtube.com/results?search_query=private+medical+query')
    ).toBe('https://www.youtube.com/results');
    expect(sanitizeUrlForLog('blob:chrome-extension://abcdef/1234')).toBe('blob:[omitted]');

    const sanitized = sanitizeDiagnosticData({
      url: 'https://www.youtube.com/watch?v=secret12345&list=RDsecret12345',
      cookieHeader: 'SID=verysecret',
      apiKey: 'AIzaSecret',
      sapisidHash: 'SAPISIDHASH_SECRET',
      rawCaptionPayload: '{"events":[{"segs":[{"utf8":"private transcript"}]}]}',
      frameBase64: 'AAAA'.repeat(200),
      thumb: 'data:image/jpeg;base64,' + 'A'.repeat(200),
      embedding: new Float32Array(512),
      note: 'Failed https://www.youtube.com/youtubei/v1/player?key=SECRET123&pot=TOKEN99&ip=198.51.100.7',
    })!;

    expect(sanitized.url).toBe('https://www.youtube.com/watch');
    expect(sanitized.cookieHeader).toBe('[omitted]');
    expect(sanitized.apiKey).toBe('[omitted]');
    expect(sanitized.sapisidHash).toBe('[omitted]');
    expect(sanitized.rawCaptionPayload).toBe('[omitted]');
    expect(sanitized.frameBase64).toBe('[omitted]');
    expect(String(sanitized.thumb)).toContain('data:[omitted');
    expect(sanitized.embedding).toBe('[binary 2048 bytes]');
    expect(String(sanitized.note)).not.toContain('SECRET123');
    expect(String(sanitized.note)).not.toContain('TOKEN99');
    expect(String(sanitized.note)).not.toContain('198.51.100.7');
  });

  it('classifies YouTube pathnames into safe route types without exposing handles or video IDs', () => {
    expect(classifyYouTubePageType('/')).toBe('home');
    expect(classifyYouTubePageType('/results')).toBe('search');
    expect(classifyYouTubePageType('/watch')).toBe('watch');
    expect(classifyYouTubePageType('/shorts/5YG1hMaPWvc')).toBe('shorts');
    expect(classifyYouTubePageType('/live/5YG1hMaPWvc')).toBe('live');
    expect(classifyYouTubePageType('/@PrivateCreatorHandle/videos')).toBe('channel');
    expect(classifyYouTubePageType('/channel/UC1234567890abcdef')).toBe('channel');
    expect(classifyYouTubePageType('/feed/subscriptions')).toBe('subscriptions');
    expect(classifyYouTubePageType('/feed/trending')).toBe('explore');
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

  it('produces privacy-safe redacted exports with zero leaks across IDs, Mix seeds, paths, handles, details, excerpts, and messages', () => {
    const secretRule = createNewRule({
      id: 'rule-secret-1',
      name: 'Sensitive Topic',
      type: 'filter',
      keywords: ['privateKeyword', 'otherSecret'],
      threshold: 0.65,
    });

    const eventsNewestFirst: DiagnosticLogEntry[] = [
      {
        ...createDiagnosticEntry(
          'offscreen',
          'lifecycle',
          'error',
          'worker_crash',
          'WASM OOM while scoring "Sensitive Topic" on /shorts/5YG1hMaPWvc'
        ),
        id: 5,
        timestamp: 5000,
      },
      {
        ...createDiagnosticEntry('worker', 'eval', 'info', 'sandbox_rule_tested', 'Sandbox', {
          videoId: '5YG1hMaPWvc',
          ruleId: secretRule.id,
          ruleName: secretRule.name,
          visionDetail: 'SigLIP 2 visual (wasm · 4 keyframes · 1/2 visual (privateKeyword))',
          descriptionDetail: 'otherSecret · 1 of 18 tags',
          categoryDetail: 'Category: Music',
          matchedExcerpt: 'privateKeyword',
          captionExcerpt: 'spoken privateKeyword in subtitle line',
        }),
        id: 4,
        timestamp: 4000,
      },
      {
        ...createDiagnosticEntry('content', 'dom', 'info', 'route_activated', 'Activated YouTube route "feed" (channel)', {
          route: 'feed',
          pageType: 'channel',
          pathname: '/@MaxTheMeatGuy/videos',
          thumbnailUrl: 'https://i.ytimg.com/vi/5YG1hMaPWvc/mqdefault.jpg',
        }),
        id: 3,
        timestamp: 3000,
      },
      {
        ...createDiagnosticEntry('worker', 'eval', 'debug', 'video_pass2_visual_evaluated', 'Pass 2', {
          videoId: 'mix:RD5YG1hMaPWvc',
          seedVideoId: '5YG1hMaPWvc',
          channelName: 'SecretArtist - Topic',
          inferenceMs: 140,
          topFilter: {
            ruleId: secretRule.id,
            ruleName: 'Sensitive Topic',
            modality: 'visual_thumbnail',
            matchSource: 'thumbnail',
            matchedExcerpt: 'privateKeyword',
            score: 0.72,
          },
        }),
        id: 2,
        timestamp: 2000,
      },
      {
        ...createDiagnosticEntry('sw', 'network', 'debug', 'pass2_card_meta_resolved', 'Pass 2A metadata resolved', {
          videoId: '5YG1hMaPWvc',
          fetchVid: '5YG1hMaPWvc',
          category: 'Music',
          resolvedVia: 'web_player',
        }),
        id: 1,
        timestamp: 1000,
      },
      {
        ...createDiagnosticEntry('worker', 'eval', 'debug', 'video_pass1_evaluated', 'Pass 1', {
          videoId: '5YG1hMaPWvc',
          title: 'Private Video Title About Burgers',
          inferenceMs: 22,
        }),
        id: 0,
        timestamp: 500,
      },
    ];

    const baseEnv = {
      extensionName: 'Picalu',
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
      cacheStats: { cachedVideos: 10, cachedRules: 1, logEntries: 2, diagnosticLogEntries: 6 },
      transformersCache: { fileCount: 2, totalBytes: 150000000, files: [] },
    };

    const activityItems: ActivityLogEntry[] = [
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
        modality: 'description_tags',
        matchSource: 'tag',
        matchedExcerpt: '#privateKeyword',
        matchDetail: '1 of 18 tags',
        matchedRuleCount: 2,
        score: 0.72,
      },
      {
        id: 2,
        timestamp: 2600,
        videoId: 'ytai-ad-1',
        title: 'Sponsored Brand Promo',
        channelName: 'Sponsored',
        surface: 'shorts',
        action: 'blocked',
        ruleId: SHORTS_AD_RULE_ID,
        ruleName: SHORTS_AD_RULE_NAME,
        modality: 'shorts_ad',
        matchSource: 'shorts_ad',
        score: 1,
      },
    ];

    const redacted = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: baseEnv,
      rules: [secretRule],
      recentActivity: activityItems,
      eventsNewestFirst,
      saltForTests: 'fixed-test-salt',
    });

    const serialized = JSON.stringify(redacted);
    expect(redacted.disclaimer).toBe(DIAGNOSTIC_DISCLAIMER_REDACTED);
    expect(serialized).not.toContain('5YG1hMaPWvc');
    expect(serialized).not.toContain('Private Video Title About Burgers');
    expect(serialized).not.toContain('Max the Meat Guy');
    expect(serialized).not.toContain('MaxTheMeatGuy');
    expect(serialized).not.toContain('SecretArtist');
    expect(serialized).not.toContain('Sponsored Brand Promo');
    expect(serialized).not.toContain('privateKeyword');
    expect(serialized).not.toContain('otherSecret');
    expect(serialized).not.toContain('Sensitive Topic');
    expect(serialized).not.toContain('rule-secret-1');

    // Chronological order & consistent pseudonym correlation across Pass 1 -> Pass 2A -> Mix Pass 2B -> Activity -> Thumbnail URL -> /shorts/<id>
    const vidPass1 = redacted.events[0].data?.videoId as string;
    const vidFetch = redacted.events[1].data?.fetchVid as string;
    const vidMix = redacted.events[2].data?.videoId as string;
    const vidSeed = redacted.events[2].data?.seedVideoId as string;
    const vidActivity = redacted.recentActivity[0].videoId;
    expect(vidPass1).toMatch(/^vid_[0-9a-f]{8}$/);
    expect(vidFetch).toBe(vidPass1);
    expect(vidSeed).toBe(vidPass1);
    expect(vidMix).toBe(`mix:${vidPass1}`);
    expect(vidActivity).toBe(vidPass1);

    // Topic channel structure, channel handle pathname, thumbnail URL, visionDetail & descriptionDetail preserve technical signal safely
    expect(redacted.events[2].data?.channelName).toMatch(/^chan_[0-9a-f]{8} \[Topic\]$/);
    expect(redacted.events[3].data?.pathname).toMatch(/^\/@chan_[0-9a-f]{8}\/videos$/);
    expect(redacted.events[3].data?.thumbnailUrl).toBe(
      `https://i.ytimg.com/vi/${vidPass1}/mqdefault.jpg`
    );
    expect(redacted.events[4].data?.visionDetail).toBe(
      'SigLIP 2 visual (wasm · 4 keyframes · 1/2 visual [redacted])'
    );
    expect(
      redacted.events[4].data
        ? (buildDiagnosticExportBundle({
            redactionMode: 'redacted',
            environment: baseEnv,
            rules: [secretRule],
            recentActivity: [],
            eventsNewestFirst: [
              {
                ...eventsNewestFirst[1],
                data: {
                  visionDetail: 'CLIP ViT-B/16 visual (wasm · 2 keyframes · 1/2 visual (privateKeyword))',
                },
              },
            ],
            saltForTests: 'fixed-test-salt',
          }).events[0].data?.visionDetail)
        : ''
    ).toBe('CLIP ViT-B/16 visual (wasm · 2 keyframes · 1/2 visual [redacted])');
    expect(String(redacted.events[4].data?.descriptionDetail)).toContain('· 1 of 18 tags');
    expect(redacted.events[4].data?.categoryDetail).toBe('Category: Music');
    expect(redacted.recentActivity[0].matchDetail).toBe('1 of 18 tags');
    expect(redacted.recentActivity[1].ruleId).toBe(SHORTS_AD_RULE_ID);
    expect(redacted.recentActivity[1].videoId).toBe('ytai-ad-1');

    // Message & recentErrors also redact quoted rule names and /shorts/<id> paths
    expect(redacted.summary.recentErrors[0].message).toContain(`"rule_1"`);
    expect(redacted.summary.recentErrors[0].message).toContain(`/shorts/${vidPass1}`);

    // Precomputed summary captures crashes, latency, and activity breakdowns
    expect(redacted.summary.workerCrashes).toBe(1);
    expect(redacted.summary.errorCount).toBe(1);
    expect(redacted.summary.evalLatencyMs.samples).toBe(2);
    expect(redacted.summary.evalLatencyMs.max).toBe(140);
    expect(redacted.summary.activityCounts.blocked).toBe(2);
    expect(redacted.summary.activityCounts.byMatchSource.tag).toBe(1);
    expect(redacted.summary.activityCounts.byMatchSource.shorts_ad).toBe(1);

    // Full opt-in export keeps video & rule text and sets the full sensitive-data disclaimer
    const full = buildDiagnosticExportBundle({
      redactionMode: 'full',
      environment: baseEnv,
      rules: [secretRule],
      recentActivity: activityItems,
      eventsNewestFirst,
      saltForTests: 'fixed-test-salt',
    });
    expect(full.disclaimer).toBe(DIAGNOSTIC_DISCLAIMER_FULL);
    expect(full.environment.rules[0].keywords).toEqual(['privateKeyword', 'otherSecret']);
    expect(full.environment.rules[0].modalities.channel).toBe(true);
    expect(full.events[0].data?.videoId).toBe('5YG1hMaPWvc');
    expect(full.recentActivity[0].matchedExcerpt).toBe('#privateKeyword');

    // Legacy rule omitting `channel` resolves modalities.channel from `text`, and new unchecked labels stay safe
    const channelOffCheck = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: baseEnv,
      rules: [
        {
          ...secretRule,
          modalities: { text: false, category: true, description: true, visual: false, captions: false },
        },
      ],
      recentActivity: [],
      eventsNewestFirst: [
        {
          ...eventsNewestFirst[1],
          data: {
            titleModality: 'Title unchecked',
            channelModality: 'Channel Name unchecked',
          },
        },
      ],
      saltForTests: 'fixed-test-salt',
    });
    expect(channelOffCheck.environment.rules[0].modalities.channel).toBe(false);
    expect(channelOffCheck.events[0].data?.titleModality).toBe('Title unchecked');
    expect(channelOffCheck.events[0].data?.channelModality).toBe('Channel Name unchecked');

    expect(buildDiagnosticExportFilename('redacted')).toMatch(
      /^picalu-diagnostics-redacted-\d{8}-\d{6}\.json$/
    );
  });

  it('generates actionable user & developer diagnostic hints for common setup and runtime issues', () => {
    const visualRule = createNewRule({
      name: 'Spiders',
      type: 'filter',
      keywords: ['spider'],
      modalities: { text: true, category: true, description: true, visual: true, captions: true },
    });

    const hintsNotDownloaded = computeDiagnosticHints({
      settings: { ...DEFAULT_SETTINGS, aiEnabled: true, masterEnabled: true },
      modelStatus: {
        state: 'not_downloaded',
        buildMode: 'cws',
        modelPack: 'multilingual-lite',
        modelId: 'test',
        activeBackend: 'keyword-only',
        webgpuAvailable: false,
        downloadProgress: 0,
        bundledModels: [],
      },
      rules: [visualRule],
      runtimeState: {
        offscreenReady: true,
        hasOffscreenPort: true,
        connectedYouTubeTabs: 0,
        pendingOffscreenQueueDepth: 0,
        inFlightVisualJobs: 0,
        pass2Queues: { meta: 0, attr: 0, visual: 0 },
      },
      workerCrashes: 1,
      networkHealth: {
        timedtextBlocks: 1,
        playerHttpErrors: 0,
        playerBotCooldowns: 0,
        emptyCardMetaLookups: 0,
        emptyThumbnailFetches: 0,
        drmFrameBlocks: 1,
      },
    });

    expect(hintsNotDownloaded.some((h) => h.includes('not been downloaded yet'))).toBe(true);
    expect(hintsNotDownloaded.some((h) => h.includes('No active YouTube tab'))).toBe(true);
    expect(hintsNotDownloaded.some((h) => h.includes('crashed and respawned 1 time'))).toBe(true);
    expect(hintsNotDownloaded.some((h) => h.includes('rate-limited or bot-gated'))).toBe(true);
    expect(hintsNotDownloaded.some((h) => h.includes('DRM-protected or blank'))).toBe(true);
  });

  it('renders LogsView with default redacted disclaimer, opt-in sensitive data warning, rich match sources, and expandable JSON payloads', async () => {
    const exportedModes: string[] = [];
    const prevChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      (globalThis as unknown as { chrome: unknown }).chrome = {
        storage: {
          local: {
            get: vi.fn(async () => ({ [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, advancedMode: true } })),
            set: vi.fn(async () => {}),
          },
        },
        runtime: {
          sendMessage: vi.fn(async (msg: Record<string, unknown>) => {
            if (msg.type === 'UI_GET_LOGS') {
              const logs: ActivityLogEntry[] = [
                {
                  id: 10,
                  timestamp: Date.now(),
                  videoId: 'mix:RDdQw4w9WgXcQ',
                  title: 'My Mix — Official Music Track',
                  channelName: 'Artist - Topic',
                  surface: 'feed',
                  action: 'highlighted',
                  ruleId: 'r1',
                  ruleName: 'Music Discovery',
                  modality: 'description_tags',
                  matchSource: 'category',
                  matchedExcerpt: 'Music',
                  matchedRuleCount: 3,
                  score: 0.92,
                },
              ];
              return { logs };
            }
            if (msg.type === 'UI_GET_DIAGNOSTIC_LOGS') {
              const logs: DiagnosticLogEntry[] = [
                {
                  id: 1,
                  timestamp: Date.now(),
                  source: 'worker',
                  category: 'eval',
                  level: 'info',
                  event: 'sandbox_rule_tested',
                  message: 'Live Rule Sandbox evaluated in 14ms',
                  data: { categoryScore: 0.92, frameCount: 4 },
                },
              ];
              return { logs, totalCount: 1 };
            }
            if (msg.type === 'UI_EXPORT_DIAGNOSTICS') {
              const mode = String(msg.redactionMode);
              exportedModes.push(mode);
              return {
                filename: `picalu-diagnostics-${mode}.json`,
                bundle: { summary: { totalEvents: 1 } },
              };
            }
            return { ok: true };
          }),
        },
      };
      Object.assign(navigator, {
        clipboard: { writeText: vi.fn(async () => {}) },
      });

      await act(async () => {
        root.render(
          React.createElement(LogsView, {
            stats: {
              videosScanned: 10,
              videosBlocked: 1,
              videosHighlighted: 2,
              watchPauses: 0,
              avgInferenceMs: 12,
              cacheHitRate: 80,
              activeBackend: 'wasm',
              modelState: 'ready',
            },
            settings: { ...DEFAULT_SETTINGS, advancedMode: true },
            modelStatus: {
              state: 'ready',
              buildMode: 'cws',
              modelPack: 'multilingual-lite',
              modelId: 'test',
              activeBackend: 'wasm',
              webgpuAvailable: false,
              visionReady: true,
              downloadProgress: 100,
              bundledModels: [],
            },
            rules: [createNewRule({ name: 'Music Discovery', type: 'highlighter', keywords: ['music'] })],
            cacheStats: { cachedVideos: 5, cachedRules: 1, logEntries: 1, diagnosticLogEntries: 1 },
            advancedMode: true,
            onRefreshSnapshot: async () => {},
          })
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      // Default state: unchecked sensitive-data checkbox + privacy-safe redacted disclaimer
      expect(container.textContent).toContain('Privacy Disclaimer — Privacy-Safe Redacted Export (Default)');
      expect(container.textContent).toContain(DIAGNOSTIC_DISCLAIMER_REDACTED);
      expect(container.textContent).toContain(DIAGNOSTIC_SENSITIVE_CHECKBOX_LABEL);
      expect(container.textContent).toContain(DIAGNOSTIC_SENSITIVE_CHECKBOX_NOTE);

      // Rich match reason & safe Mix URL + multi-rule badge rendered in Recent Activity
      expect(container.textContent).toContain('Matched YouTube Category');
      expect(container.textContent).toContain('Category: Music');
      expect(container.textContent).toContain('+2 more');
      const mixLink = container.querySelector<HTMLAnchorElement>('a[href*="list=RDdQw4w9WgXcQ"]')!;
      expect(mixLink).not.toBeNull();

      // Clicking Copy JSON in default state exports 'redacted'
      const findBtn = (label: string) =>
        [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
          b.textContent?.includes(label)
        )!;
      await act(async () => {
        findBtn('Copy JSON').click();
        await Promise.resolve();
      });
      expect(exportedModes).toEqual(['redacted']);

      // Checking the sensitive-data checkbox shows the warn banner + full disclaimer and exports 'full'
      const sensitiveCheckbox = [...container.querySelectorAll<HTMLLabelElement>('label.checkbox-item')]
        .find((l) => l.textContent?.includes(DIAGNOSTIC_SENSITIVE_CHECKBOX_LABEL))!
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(sensitiveCheckbox.checked).toBe(false);

      await act(async () => {
        sensitiveCheckbox.click();
      });
      expect(sensitiveCheckbox.checked).toBe(true);
      expect(container.querySelector('.banner-warn')).not.toBeNull();
      expect(container.textContent).toContain('Sensitive Data Warning — Unredacted Personal Content Enabled');
      expect(container.textContent).toContain(DIAGNOSTIC_DISCLAIMER_FULL);

      await act(async () => {
        findBtn('Copy Unredacted JSON').click();
        await Promise.resolve();
      });
      expect(exportedModes).toEqual(['redacted', 'full']);

      // Clicking a diagnostic Data cell expands pretty-printed JSON inline
      const codeCell = container.querySelector<HTMLElement>('table.log-table code[role="button"]')!;
      expect(codeCell.textContent).not.toContain('\n');
      await act(async () => {
        codeCell.click();
      });
      expect(codeCell.textContent).toContain('\n  "frameCount": 4');
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      (globalThis as unknown as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('stacks multiple confirmation toasts bottom-up across LogsView actions with tones, max-5 cap, and independent auto-dismiss', async () => {
    const sentTypes: string[] = [];
    const prevChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
    const prevCreateObjectUrl = URL.createObjectURL;
    const prevRevokeObjectUrl = URL.revokeObjectURL;
    let clipboardShouldFail = false;

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      URL.createObjectURL = vi.fn(() => 'blob:mock-diag');
      URL.revokeObjectURL = vi.fn();
      Object.assign(navigator, {
        clipboard: {
          writeText: vi.fn(async () => {
            if (clipboardShouldFail) {
              throw new Error('Clipboard unavailable');
            }
          }),
        },
      });
      (globalThis as unknown as { chrome: unknown }).chrome = {
        storage: {
          local: {
            get: vi.fn(async () => ({ [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, advancedMode: true } })),
            set: vi.fn(async () => {}),
          },
        },
        runtime: {
          sendMessage: vi.fn(async (msg: Record<string, unknown>) => {
            sentTypes.push(String(msg.type));
            if (msg.type === 'UI_GET_LOGS') {
              return { logs: [] };
            }
            if (msg.type === 'UI_GET_DIAGNOSTIC_LOGS') {
              return { logs: [], totalCount: 0 };
            }
            if (msg.type === 'UI_EXPORT_DIAGNOSTICS') {
              return {
                filename: 'picalu-diagnostics-redacted.json',
                bundle: { summary: { totalEvents: 2 } },
              };
            }
            return { ok: true };
          }),
        },
      };

      await act(async () => {
        root.render(
          React.createElement(LogsView, {
            stats: {
              videosScanned: 0,
              videosBlocked: 0,
              videosHighlighted: 0,
              watchPauses: 0,
              avgInferenceMs: 0,
              cacheHitRate: 0,
              activeBackend: 'wasm',
              modelState: 'ready',
            },
            settings: { ...DEFAULT_SETTINGS, advancedMode: true },
            modelStatus: {
              state: 'ready',
              buildMode: 'cws',
              modelPack: 'multilingual-lite',
              modelId: 'test',
              activeBackend: 'wasm',
              webgpuAvailable: false,
              visionReady: true,
              downloadProgress: 100,
              bundledModels: [],
            },
            rules: [],
            cacheStats: { cachedVideos: 0, cachedRules: 0, logEntries: 0, diagnosticLogEntries: 0 },
            advancedMode: true,
            onRefreshSnapshot: async () => {},
          })
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const findBtn = (label: string) =>
        [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
          b.textContent?.includes(label)
        )!;
      const getToasts = () => [...container.querySelectorAll<HTMLElement>('.dash-toast-stack .dash-toast')];

      // Fire Clear History, then Clear Diagnostic Logs, then Refresh Events, then Copy JSON closely
      await act(async () => {
        findBtn('Clear History').click();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        findBtn('Clear Diagnostic Logs').click();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        findBtn('Refresh Events').click();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        findBtn('Copy JSON').click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(sentTypes).toContain('UI_CLEAR_LOGS');
      expect(sentTypes).toContain('UI_CLEAR_DIAGNOSTIC_LOGS');

      let toasts = getToasts();
      expect(toasts).toHaveLength(4);
      // Oldest at top, newest at bottom
      expect(toasts.map((el) => el.textContent?.trim())).toEqual([
        'Activity history cleared.',
        'Diagnostic logs cleared.',
        'Diagnostic events refreshed.',
        'Copied 2 diagnostic event(s) (privacy-safe redacted) to clipboard.',
      ]);
      expect(toasts[0].classList.contains('dash-toast--success')).toBe(true);
      expect(toasts[2].classList.contains('dash-toast--info')).toBe(true);

      // Failed export/copy adds a warn toast with role="alert" at the bottom (5th toast)
      clipboardShouldFail = true;
      await act(async () => {
        findBtn('Copy JSON').click();
        await Promise.resolve();
        await Promise.resolve();
      });

      toasts = getToasts();
      expect(toasts).toHaveLength(5);
      expect(toasts[4].classList.contains('dash-toast--warn')).toBe(true);
      expect(toasts[4].getAttribute('role')).toBe('alert');
      expect(toasts[4].textContent).toContain('Clipboard unavailable');

      // Firing a 6th toast caps stack at 5 and evicts the oldest one
      await act(async () => {
        findBtn('Refresh').click();
        await Promise.resolve();
        await Promise.resolve();
      });
      toasts = getToasts();
      expect(toasts).toHaveLength(5);
      expect(toasts[0].textContent).not.toContain('Activity history cleared.');
      expect(toasts[4].textContent).toContain('Activity refreshed.');

      // Closing a single toast removes only that toast
      await act(async () => {
        toasts[1].querySelector<HTMLButtonElement>('button.dash-toast-close')!.click();
      });
      toasts = getToasts();
      expect(toasts).toHaveLength(4);
      expect(toasts.some((el) => el.textContent?.includes('Diagnostic events refreshed.'))).toBe(false);

      // Verify independent timers on staggered toasts
      await act(async () => {
        root.unmount();
      });

      function ToastHarness(): React.JSX.Element {
        const { toasts: stack, showToast, dismissToast } = useDashboardToast(3200, 5);
        return React.createElement(
          React.Fragment,
          null,
          React.createElement(
            'button',
            { type: 'button', id: 'fire-first', onClick: () => showToast('First toast', 'info') },
            'First'
          ),
          React.createElement(
            'button',
            { type: 'button', id: 'fire-second', onClick: () => showToast('Second toast', 'success') },
            'Second'
          ),
          React.createElement(DashboardToastStack, { toasts: stack, onDismiss: dismissToast })
        );
      }

      const harnessRoot = createRoot(container);
      vi.useFakeTimers({ shouldAdvanceTime: false });
      try {
        await act(async () => {
          harnessRoot.render(React.createElement(ToastHarness));
        });
        await act(async () => {
          container.querySelector<HTMLButtonElement>('#fire-first')!.click();
        });
        await act(async () => {
          vi.advanceTimersByTime(1500);
        });
        await act(async () => {
          container.querySelector<HTMLButtonElement>('#fire-second')!.click();
        });

        expect(getToasts().map((el) => el.textContent)).toEqual(['First toast', 'Second toast']);

        // At +1800ms (total 3300ms for first, 1800ms for second): first expires, second remains
        await act(async () => {
          vi.advanceTimersByTime(1800);
        });
        expect(getToasts().map((el) => el.textContent)).toEqual(['Second toast']);

        // At +1500ms more (total 3300ms for second): second expires too
        await act(async () => {
          vi.advanceTimersByTime(1500);
        });
        expect(getToasts()).toHaveLength(0);
      } finally {
        await act(async () => {
          harnessRoot.unmount();
        });
      }
    } finally {
      vi.useRealTimers();
      URL.createObjectURL = prevCreateObjectUrl;
      URL.revokeObjectURL = prevRevokeObjectUrl;
      container.remove();
      (globalThis as unknown as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('prevents diagnostic log call sites from interpolating raw videoId or window.location.pathname into message strings', () => {
    const collectTsFiles = (dirRel: string): string[] => {
      const results: string[] = [];
      const absDir = path.resolve(dirRel);
      if (!fs.existsSync(absDir)) return results;
      for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
        const childRel = path.join(dirRel, entry.name);
        if (entry.isDirectory()) {
          results.push(...collectTsFiles(childRel));
        } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
          results.push(childRel);
        }
      }
      return results;
    };
    const filesToCheck = [
      ...collectTsFiles('src/background'),
      ...collectTsFiles('src/offscreen'),
      ...collectTsFiles('src/content'),
      ...collectTsFiles('src/shared'),
    ];
    expect(filesToCheck.length).toBeGreaterThanOrEqual(8);
    for (const rel of filesToCheck) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(src, `${rel} interpolated videoId into diagnostic message`).not.toMatch(
        /(?:Diag\.log|diagLog\?\.)\([\s\S]{0,140}\$\{[^}]*videoId\}/
      );
      expect(src, `${rel} interpolated window.location.pathname into diagnostic message`).not.toMatch(
        /(?:Diag\.log|onDiagnostic\?\.)\([\s\S]{0,140}\$\{window\.location\.pathname\}/
      );
    }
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
          getManifest: vi.fn(() => ({ name: 'Picalu', version: '9.9.9-stale' })),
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

  it('preserves Hide NSFW Content built-in metadata safely in redacted exports and factors it into diagnostic hints', () => {
    const baseEnv: DiagnosticEnvironmentSnapshot = {
      extensionName: 'Picalu',
      extensionVersion: APP_VERSION,
      buildMode: 'cws',
      userAgent: 'Chrome/134',
      platform: 'Linux',
      language: 'en-US',
      hardwareConcurrency: 8,
      deviceMemoryGb: 16,
      crossOriginIsolated: false,
      webgpu: { available: false },
      modelStatus: {
        state: 'not_downloaded',
        buildMode: 'cws',
        modelPack: 'multilingual-lite',
        modelId: 'test',
        activeBackend: 'keyword-only',
        webgpuAvailable: false,
        downloadProgress: 0,
        bundledModels: [],
      },
      settings: { ...DEFAULT_SETTINGS, hideNsfwContent: true },
      cacheStats: { cachedVideos: 1, cachedRules: 1, logEntries: 1, diagnosticLogEntries: 1 },
      transformersCache: { fileCount: 0, totalBytes: 0, files: [] },
      rules: [],
    };

    const redacted = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: baseEnv,
      rules: [],
      recentActivity: [
        {
          id: 1,
          timestamp: 1000,
          videoId: 'dQw4w9WgXcQ',
          title: 'Private Mature Video Title',
          channelName: 'Private Channel',
          surface: 'feed',
          action: 'blocked',
          ruleId: NSFW_RULE_ID,
          ruleName: NSFW_RULE_NAME,
          modality: 'nsfw_flag',
          matchSource: 'age_restricted',
          matchedExcerpt: 'Age-restricted (18+)',
          score: 0.98,
        },
      ],
      eventsNewestFirst: [],
      saltForTests: 'nsfw-test-salt',
    });

    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain('dQw4w9WgXcQ');
    expect(serialized).not.toContain('Private Mature Video Title');
    expect(serialized).not.toContain('Private Channel');
    expect(redacted.recentActivity[0].ruleId).toBe(NSFW_RULE_ID);
    expect(redacted.recentActivity[0].ruleName).toBe(NSFW_RULE_NAME);
    expect(redacted.recentActivity[0].matchSource).toBe('age_restricted');
    expect(redacted.summary.activityCounts.byModality.nsfw_flag).toBe(1);
    expect(redacted.summary.activityCounts.byMatchSource.age_restricted).toBe(1);

    // Enabling Hide NSFW Content suppresses the "no active topics" hint and surfaces Smart AI download guidance
    expect(
      redacted.summary.diagnosticHints.some((h) => h.includes('No active topics or built-in rules'))
    ).toBe(false);
    expect(
      redacted.summary.diagnosticHints.some((h) => h.includes('not been downloaded yet'))
    ).toBe(true);
  });

  it('omits captionTracks/captionSegments at capture time, tracks cardCaptionCooldowns, and formats caption_semantic cleanly', () => {
    const entry = createDiagnosticEntry('sw', 'network', 'warn', 'card_caption_timedtext_cooldown', 'Timedtext cooldown', {
      videoId: 'capLeak1234',
      captionTracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=capLeak1234&pot=SECRET_POT&sig=SECRET_SIG' }],
      captionSegments: [{ startSec: 0, text: 'Private spoken transcript line' }],
    });
    const entryStr = JSON.stringify(entry);
    expect(entryStr).not.toContain('SECRET_POT');
    expect(entryStr).not.toContain('SECRET_SIG');
    expect(entryStr).not.toContain('Private spoken transcript line');
    expect(entry.data?.captionTracks).toBe('[omitted]');
    expect(entry.data?.captionSegments).toBe('[omitted]');

    const baseEnv = {
      extensionName: 'Picalu',
      extensionVersion: '0.2.0',
      buildMode: 'cws' as const,
      userAgent: 'TestBrowser',
      platform: 'Linux',
      language: 'en-US',
      hardwareConcurrency: 8,
      deviceMemoryGb: 8,
      crossOriginIsolated: false,
      webgpu: { available: false },
      modelStatus: {
        state: 'ready' as const,
        buildMode: 'cws' as const,
        modelPack: 'multilingual-lite' as const,
        modelId: 'minilm',
        activeBackend: 'wasm' as const,
        webgpuAvailable: false,
        visionReady: true,
        downloadProgress: 100,
        bundledModels: [],
      },
      settings: { ...DEFAULT_SETTINGS },
      cacheStats: { cachedVideos: 1, cachedRules: 1, logEntries: 1, diagnosticLogEntries: 1 },
      transformersCache: { fileCount: 0, totalBytes: 0, files: [] },
    };

    const bundle = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: baseEnv,
      rules: [],
      recentActivity: [
        {
          id: 2,
          timestamp: 2000,
          videoId: 'capLeak1234',
          title: 'Secret Video Title',
          channelName: 'Secret Channel',
          surface: 'feed',
          action: 'highlighted',
          ruleId: 'r-wood',
          ruleName: 'Woodworking',
          modality: 'caption',
          matchSource: 'caption_semantic',
          matchedExcerpt: 'woodworking',
          matchDetail: '3 caption sections',
          score: 0.84,
        },
      ],
      eventsNewestFirst: [{ ...entry, id: 1 }],
      saltForTests: 'cap-diag-salt',
    });

    expect(bundle.summary.networkHealth.cardCaptionCooldowns).toBe(1);
    expect(bundle.summary.activityCounts.byMatchSource.caption_semantic).toBe(1);
    expect(
      bundle.summary.diagnosticHints.some((h) => h.includes('backed off background requests'))
    ).toBe(true);
    expect(JSON.stringify(bundle)).not.toContain('Secret Video Title');

    const pageDataBundle = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: {
        ...baseEnv,
        settings: { ...DEFAULT_SETTINGS, pageDataOnlyMode: true },
        runtimeState: {
          offscreenReady: true,
          hasOffscreenPort: true,
          connectedYouTubeTabs: 1,
          pendingOffscreenQueueDepth: 0,
          inFlightVisualJobs: 0,
          pass2Queues: { meta: 0, attr: 0, visual: 0, captions: 0 },
          youtubeRateLimitBackoffActive: true,
          youtubeRateLimitBackoffRemainingMs: 45_000,
          pageDataOnlyMode: true,
          lowTrafficMode: true,
        },
      },
      rules: [],
      recentActivity: [],
      eventsNewestFirst: [],
      saltForTests: 'cap-diag-salt',
    });
    expect(
      pageDataBundle.summary.diagnosticHints.some((h) => h.includes('Page-Data-Only mode is enabled'))
    ).toBe(true);
    expect(
      pageDataBundle.summary.diagnosticHints.some((h) =>
        h.includes('YouTube rate-limit backoff is currently active')
      )
    ).toBe(true);
  });

  it('strictly redacts structured video info labels (Game, Location, Entity) while keeping safe kind and video_info matchSource', () => {
    const baseEnv = {
      extensionName: 'Picalu',
      extensionVersion: '0.2.0',
      buildMode: 'cws' as const,
      userAgent: 'TestBrowser',
      platform: 'Linux',
      language: 'en-US',
      hardwareConcurrency: 8,
      deviceMemoryGb: 8,
      crossOriginIsolated: false,
      webgpu: { available: false },
      modelStatus: {
        state: 'ready' as const,
        buildMode: 'cws' as const,
        modelPack: 'multilingual-lite' as const,
        modelId: 'minilm',
        activeBackend: 'wasm' as const,
        webgpuAvailable: false,
        visionReady: true,
        downloadProgress: 100,
        bundledModels: [],
      },
      settings: { ...DEFAULT_SETTINGS },
      cacheStats: { cachedVideos: 1, cachedRules: 1, logEntries: 1, diagnosticLogEntries: 1 },
      transformersCache: { fileCount: 0, totalBytes: 0, files: [] },
    };

    const eventEntry = createDiagnosticEntry(
      'worker',
      'eval',
      'info',
      'sandbox_rule_tested',
      'Live Rule Sandbox evaluated in 4ms',
      {
        videoId: 'gtaGame9999',
        category: 'Gaming',
        categoryDetail: 'Game: Grand Theft Auto V',
        structuredInfo: [
          { kind: 'game', label: 'Grand Theft Auto V' },
          { kind: 'location', label: 'Tokyo, Japan' },
          { kind: 'entity', label: 'Arcane' },
        ],
        gameTitle: 'Grand Theft Auto V',
        location: 'Tokyo, Japan',
        matchedExcerpt: 'Grand Theft Auto V',
        matchDetail: 'Game',
        channelUrl: 'https://www.youtube.com/@SecretGamerHandle',
        animatedPreviewUrl:
          'https://i.ytimg.com/an_webp/gtaGame9999/mqdefault_6s.webp?du=3000&sqp=SECRET_TOKEN&rs=SECRET_RS',
      }
    );

    const redacted = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: baseEnv,
      rules: [],
      recentActivity: [
        {
          id: 5,
          timestamp: 5000,
          videoId: 'gtaGame9999',
          title: 'Secret Stunt Video',
          channelName: 'Secret Gamer',
          surface: 'feed',
          action: 'highlighted',
          ruleId: 'rule-gta',
          ruleName: 'GTA',
          modality: 'description_tags',
          matchSource: 'video_info',
          matchedExcerpt: 'Grand Theft Auto V',
          matchDetail: 'Game',
          score: 0.92,
        },
      ],
      eventsNewestFirst: [{ ...eventEntry, id: 10 }],
      saltForTests: 'structured-info-salt',
    });

    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain('Grand Theft Auto V');
    expect(serialized).not.toContain('Tokyo, Japan');
    expect(serialized).not.toContain('Arcane');
    expect(serialized).not.toContain('gtaGame9999');
    expect(serialized).not.toContain('SecretGamerHandle');
    expect(serialized).not.toContain('SECRET_TOKEN');
    expect(serialized).not.toContain('SECRET_RS');
    expect(redacted.events[0].data?.channelUrl).toMatch(
      /^https:\/\/www\.youtube\.com\/@chan_[0-9a-f]+$/
    );
    expect(redacted.events[0].data?.animatedPreviewUrl).toMatch(
      /^https:\/\/i\.ytimg\.com\/an_webp\/vid_[0-9a-f]+\/mqdefault_6s\.webp$/
    );
    expect(redacted.recentActivity[0].matchSource).toBe('video_info');
    expect(redacted.recentActivity[0].matchDetail).toBe('Game');
    expect(redacted.summary.activityCounts.byMatchSource.video_info).toBe(1);
    const evStructured = redacted.events[0].data?.structuredInfo as Array<{
      kind: string;
      label: string;
    }>;
    expect(evStructured[0].kind).toBe('game');
    expect(evStructured[0].label).toContain('[redacted videoInfo');
    expect(evStructured[1].kind).toBe('location');
    expect(evStructured[1].label).toContain('[redacted videoInfo');
  });

  it('emits an actionable hint when a Smart AI model download is paused', () => {
    const hints = computeDiagnosticHints({
      settings: { ...DEFAULT_SETTINGS, aiEnabled: true },
      modelStatus: {
        state: 'paused',
        buildMode: 'cws',
        modelPack: 'multilingual-lite',
        modelId: 'test',
        activeBackend: 'keyword-only',
        webgpuAvailable: false,
        downloadProgress: 40,
        bundledModels: [],
      },
      rules: [],
    });
    expect(hints.some((h) => h.toLowerCase().includes('paused'))).toBe(true);
  });

  it('preserves privacy-safe Shorts reel scan and ad detection diagnostic counters in redacted exports', () => {
    const baseEnv: Omit<DiagnosticEnvironmentSnapshot, 'rules'> = {
      extensionName: 'Picalu',
      extensionVersion: APP_VERSION,
      buildMode: 'cws',
      userAgent: 'Chrome/158',
      platform: 'Win32',
      language: 'en-US',
      hardwareConcurrency: 4,
      deviceMemoryGb: 8,
      crossOriginIsolated: false,
      webgpu: { available: true, hasShaderF16: false },
      modelStatus: {
        state: 'ready',
        buildMode: 'cws',
        modelPack: 'text-only-lite',
        modelId: 'onnx-community/embeddinggemma-300m-ONNX',
        activeBackend: 'webgpu',
        webgpuAvailable: true,
        visionReady: false,
        downloadProgress: 100,
        bundledModels: [],
      },
      settings: { ...DEFAULT_SETTINGS, hideShortsAds: true },
      cacheStats: { cachedVideos: 0, cachedRules: 0, logEntries: 0, diagnosticLogEntries: 2 },
      transformersCache: { fileCount: 0, totalBytes: 0, files: [] },
    };

    const eventsNewestFirst: DiagnosticLogEntry[] = [
      {
        ...createDiagnosticEntry(
          'sw',
          'dom',
          'info',
          'shorts_ad_blocked',
          'Blocked sponsored Short via Hide Ads in Shorts',
          {
            tabId: 42,
            videoId: 'adVideo1234',
            reason: 'cow_sibling_selector',
            isCow: true,
          }
        ),
        id: 3,
        timestamp: 3000,
      },
      {
        ...createDiagnosticEntry(
          'content',
          'dom',
          'debug',
          'shorts_ad_detected',
          'Detected Shorts ad via structural/metadata signal',
          {
            reason: 'cow_sibling_selector',
            isCow: true,
          }
        ),
        id: 2,
        timestamp: 2000,
      },
      {
        ...createDiagnosticEntry(
          'content',
          'dom',
          'debug',
          'shorts_reels_scanned',
          'Scanned 2 Shorts reel(s) (2 tracked, 15 queued)',
          {
            reelCount: 2,
            cowCount: 2,
            trackedTotal: 2,
            adBlockedCount: 1,
            sequenceTotal: 15,
            activeBound: true,
            hideShortsAds: true,
            adsOverlayPopulated: 1,
            playerAdShowing: false,
          }
        ),
        id: 1,
        timestamp: 1000,
      },
    ];

    const redacted = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: baseEnv,
      rules: [],
      recentActivity: [],
      eventsNewestFirst,
      saltForTests: 'shorts-ad-diag-salt',
    });

    expect(redacted.events[0].event).toBe('shorts_reels_scanned');
    expect(redacted.events[0].data).toEqual({
      reelCount: 2,
      cowCount: 2,
      trackedTotal: 2,
      adBlockedCount: 1,
      sequenceTotal: 15,
      activeBound: true,
      hideShortsAds: true,
      adsOverlayPopulated: 1,
      playerAdShowing: false,
    });
    expect(redacted.events[1].event).toBe('shorts_ad_detected');
    expect(redacted.events[1].data).toEqual({
      reason: 'cow_sibling_selector',
      isCow: true,
    });
    expect(redacted.events[2].event).toBe('shorts_ad_blocked');
    expect(redacted.events[2].data?.reason).toBe('cow_sibling_selector');
    expect(redacted.events[2].data?.isCow).toBe(true);
    expect(redacted.events[2].data?.videoId).toMatch(/^vid_/);
    expect(JSON.stringify(redacted)).not.toContain('adVideo1234');
  });

  it('surfaces an actionable troubleshooting hint when WebGPU text embeddings fall back to WASM', () => {
    const baseEnv: Omit<DiagnosticEnvironmentSnapshot, 'rules'> = {
      extensionName: 'Picalu',
      extensionVersion: APP_VERSION,
      buildMode: 'cws',
      userAgent: 'Chrome/134',
      platform: 'Linux',
      language: 'en-US',
      hardwareConcurrency: 8,
      deviceMemoryGb: 16,
      crossOriginIsolated: true,
      webgpu: { available: true },
      modelStatus: {
        state: 'ready',
        buildMode: 'cws',
        modelPack: 'multilingual-lite',
        modelId: 'onnx-community/embeddinggemma-300m-ONNX + onnx-community/siglip2-base-patch16-224-ONNX',
        activeBackend: 'webgpu',
        textBackend: 'wasm',
        wasmThreads: 4,
        visionReady: true,
        webgpuAvailable: true,
        downloadProgress: 100,
        bundledModels: [],
      },
      settings: { ...DEFAULT_SETTINGS },
      cacheStats: { cachedVideos: 0, cachedRules: 0, logEntries: 0, diagnosticLogEntries: 1 },
      transformersCache: { fileCount: 0, totalBytes: 0, files: [] },
    };

    const bundle = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: baseEnv,
      rules: [],
      recentActivity: [],
      eventsNewestFirst: [
        {
          ...createDiagnosticEntry(
            'offscreen',
            'model',
            'warn',
            'model_text_webgpu_parity_failed',
            'WebGPU text embeddings failed accuracy verification; falling back to CPU (WASM)',
            {
              device: 'webgpu',
              dtype: 'q4',
              maxDrift: 0.187,
              paddedSelfSim: 0.9999,
              minPositive: 0.251,
              maxNegative: 0.275,
              reason: 'max_drift',
            }
          ),
          id: 1,
          timestamp: 5000,
        },
      ],
      saltForTests: 'webgpu-fallback-salt',
    });

    expect(
      bundle.summary.diagnosticHints.some((hint) =>
        hint.includes('WebGPU text embeddings failed accuracy verification')
      )
    ).toBe(true);
    expect(bundle.events[0].event).toBe('model_text_webgpu_parity_failed');
    expect(bundle.events[0].data?.reason).toBe('max_drift');
  });

  it('surfaces a Retry Loading diagnostic hint on warmup timeouts and preserves anchor-cache metadata cleanly', () => {
    const bundle = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: {
        extensionName: 'Picalu',
        extensionVersion: '0.6.0',
        buildMode: 'cws',
        userAgent: 'TestBrowser',
        platform: 'Linux',
        language: 'en-US',
        hardwareConcurrency: 4,
        deviceMemoryGb: 8,
        crossOriginIsolated: true,
        webgpu: { available: false },
        settings: {
          ...DEFAULT_SETTINGS,
          consentAccepted: true,
          aiEnabled: true,
          modelPack: 'multilingual-lite',
        },
        modelStatus: {
          state: 'error',
          buildMode: 'cws',
          modelPack: 'multilingual-lite',
          modelId: 'onnx-community/embeddinggemma-300m-ONNX',
          activeBackend: 'keyword-only',
          webgpuAvailable: false,
          downloadProgress: 37,
          error: 'EmbeddingGemma anchor warmup timed out after 300s',
          bundledModels: [],
          cachedPacks: ['multilingual-lite', 'text-only-lite'],
        },
        cacheStats: {
          cachedVideos: 0,
          cachedRules: 0,
          logEntries: 0,
          diagnosticLogEntries: 1,
        },
        transformersCache: { fileCount: 0, totalBytes: 0, files: [] },
        runtimeState: {
          offscreenReady: true,
          hasOffscreenPort: true,
          connectedYouTubeTabs: 1,
          pendingOffscreenQueueDepth: 0,
          inFlightVisualJobs: 0,
          inFlightCaptionJobs: 0,
          pass2Queues: {
            meta: 0,
            attr: 0,
            visual: 0,
            captions: 0,
          },
        },
      },
      rules: [],
      recentActivity: [],
      eventsNewestFirst: [
        {
          ...createDiagnosticEntry(
            'offscreen',
            'model',
            'info',
            'model_text_ready',
            'Text encoder (onnx-community/embeddinggemma-300m-ONNX) warmed up',
            {
              device: 'wasm',
              dtype: 'q4',
              embeddingDim: 768,
              anchorCount: 138,
              uniqueAnchorCount: 130,
              anchorsFromCache: true,
              elapsedMs: 12,
            }
          ),
          id: 1,
          timestamp: 6000,
        },
      ],
      saltForTests: 'warmup-hint-salt',
    });

    expect(
      bundle.summary.diagnosticHints.some(
        (hint) => hint.includes('Retry Loading') && hint.includes('cached startup anchors')
      )
    ).toBe(true);
    expect(bundle.events[0].data?.anchorsFromCache).toBe(true);
    expect(bundle.events[0].data?.uniqueAnchorCount).toBe(130);
  });

  it('surfaces a CPU (WASM) recovery hint when WebGPU session initialization fails and respawns the worker', () => {
    const bundle = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      environment: {
        extensionName: 'Picalu',
        extensionVersion: '0.6.1',
        buildMode: 'bundled',
        userAgent: 'TestBrowser',
        platform: 'Win32',
        language: 'en-US',
        hardwareConcurrency: 8,
        deviceMemoryGb: 16,
        crossOriginIsolated: true,
        webgpu: { available: false },
        settings: {
          ...DEFAULT_SETTINGS,
          consentAccepted: true,
          aiEnabled: true,
          modelPack: 'multilingual-lite',
        },
        modelStatus: {
          state: 'ready',
          buildMode: 'bundled',
          modelPack: 'multilingual-lite',
          modelId: 'onnx-community/embeddinggemma-300m-ONNX',
          activeBackend: 'wasm',
          textBackend: 'wasm',
          visionReady: true,
          webgpuAvailable: false,
          downloadProgress: 100,
          bundledModels: ['onnx-community/embeddinggemma-300m-ONNX'],
        },
        cacheStats: {
          cachedVideos: 0,
          cachedRules: 0,
          logEntries: 0,
          diagnosticLogEntries: 2,
        },
        transformersCache: { fileCount: 0, totalBytes: 0, files: [] },
      },
      rules: [],
      recentActivity: [],
      eventsNewestFirst: [
        {
          ...createDiagnosticEntry(
            'offscreen',
            'lifecycle',
            'warn',
            'worker_respawn_wasm',
            'Respawning inference worker in CPU (WASM) mode after WebGPU session failure',
            { modelPack: 'multilingual-lite' }
          ),
          id: 2,
          timestamp: 7000,
        },
        {
          ...createDiagnosticEntry(
            'worker',
            'model',
            'warn',
            'model_webgpu_session_poisoned',
            'WebGPU session initialization failed and poisoned the ONNX worker runtime; respawning a fresh CPU (WASM) worker',
            {
              packId: 'multilingual-lite',
              webgpuError: "ERR: [webgpu] OperationError: Failed to execute 'requestDevice'",
              wasmError: "ERR: [webgpu] OperationError: Failed to execute 'requestDevice'",
            }
          ),
          id: 1,
          timestamp: 6000,
        },
      ],
      saltForTests: 'webgpu-recovery-salt',
    });

    expect(
      bundle.summary.diagnosticHints.some((hint) =>
        hint.includes('respawned the inference worker in CPU (WASM SIMD) mode')
      )
    ).toBe(true);
    expect(bundle.events).toHaveLength(2);
    expect(bundle.events[0].event).toBe('model_webgpu_session_poisoned');
    expect(bundle.events[1].event).toBe('worker_respawn_wasm');
  });
});
