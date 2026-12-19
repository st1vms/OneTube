import {
  diffHeapConstructorSummaries,
  evaluateMetricSeries,
  ExtensionCdpInspector,
  readChromeProcessTreeRssBytes,
  samplePageMetrics,
} from './cdp-memory.mjs';
import { makeVideoId } from './mock-youtube.mjs';

const MB = 1024 * 1024;

export const DEFAULT_BUDGETS = {
  domNodes: {
    warnSlopePerCycle: 15,
    warnNetDelta: 60,
    leakSlopePerCycle: 35,
    leakNetDelta: 140,
    minMonotonicRatio: 0.6,
  },
  jsEventListeners: {
    warnSlopePerCycle: 2,
    warnNetDelta: 8,
    leakSlopePerCycle: 4,
    leakNetDelta: 16,
    minMonotonicRatio: 0.6,
  },
  pageJsHeapBytes: {
    warnSlopePerCycle: 0.4 * MB,
    warnNetDelta: 1.5 * MB,
    leakSlopePerCycle: 1.0 * MB,
    leakNetDelta: 4.0 * MB,
    minMonotonicRatio: 0.6,
  },
  swJsHeapBytes: {
    warnSlopePerCycle: 0.3 * MB,
    warnNetDelta: 1.2 * MB,
    leakSlopePerCycle: 0.8 * MB,
    leakNetDelta: 3.0 * MB,
    minMonotonicRatio: 0.6,
  },
  offscreenJsHeapBytes: {
    warnSlopePerCycle: 0.3 * MB,
    warnNetDelta: 1.2 * MB,
    leakSlopePerCycle: 0.8 * MB,
    leakNetDelta: 3.0 * MB,
    minMonotonicRatio: 0.6,
  },
  workerJsHeapBytes: {
    warnSlopePerCycle: 0.4 * MB,
    warnNetDelta: 1.5 * MB,
    leakSlopePerCycle: 1.0 * MB,
    leakNetDelta: 4.0 * MB,
    minMonotonicRatio: 0.6,
  },
  chromeRssBytes: {
    warnSlopePerCycle: 6 * MB,
    warnNetDelta: 25 * MB,
    leakSlopePerCycle: 15 * MB,
    leakNetDelta: 50 * MB,
    minMonotonicRatio: 0.6,
  },
};

export const AI_BUDGETS = {
  ...DEFAULT_BUDGETS,
  workerJsHeapBytes: {
    warnSlopePerCycle: 1.5 * MB,
    warnNetDelta: 6 * MB,
    leakSlopePerCycle: 3.5 * MB,
    leakNetDelta: 12 * MB,
    minMonotonicRatio: 0.6,
  },
  chromeRssBytes: {
    warnSlopePerCycle: 15 * MB,
    warnNetDelta: 50 * MB,
    leakSlopePerCycle: 30 * MB,
    leakNetDelta: 100 * MB,
    minMonotonicRatio: 0.6,
  },
};

function makeBaseRules(now = Date.now(), withVisual = false) {
  return [
    {
      id: 'mem-rule-filter-spoilers',
      name: 'Hide Spoilers',
      type: 'filter',
      enabled: true,
      keywords: ['spoiler', 'leaked ending', 'drama meltdown'],
      threshold: 0.7,
      surfaces: { feed: true, sidebar: true, shorts: true, watch: true },
      modalities: {
        text: true,
        channel: true,
        category: true,
        description: true,
        visual: withVisual,
        captions: true,
      },
      glowColor: '#ef4444',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'mem-rule-highlight-robotics',
      name: 'Highlight Robotics',
      type: 'highlighter',
      enabled: true,
      keywords: ['robotics', 'autonomous drone', 'microcontroller'],
      threshold: 0.7,
      surfaces: { feed: true, sidebar: true, shorts: true, watch: true },
      modalities: {
        text: true,
        channel: true,
        category: true,
        description: true,
        visual: withVisual,
        captions: true,
      },
      glowColor: '#22c55e',
      createdAt: now,
      updatedAt: now,
    },
  ];
}

export async function configureExtensionState(sw, { settingsPatch = {}, rules }) {
  await sw.evaluate(
    async ({ patch, nextRules }) => {
      const existing = await chrome.storage.local.get(['ytai_settings', 'ytai_rules']);
      const baseSettings = existing.ytai_settings || {};
      const mergedSettings = {
        ...baseSettings,
        consentAccepted: true,
        consentAcceptedAt: baseSettings.consentAcceptedAt || Date.now(),
        consentVersion: 1,
        masterEnabled: true,
        advancedMode: true,
        diagnosticLoggingEnabled: true,
        hideShortsAds: true,
        hideNsfw: false,
        aiEnabled: false,
        hardwareBackend: 'wasm',
        modelPack: 'multilingual-lite',
        watchSampleFps: 1.0,
        ...patch,
      };
      const payload = { ytai_settings: mergedSettings };
      if (nextRules) {
        payload.ytai_rules = nextRules;
      }
      await chrome.storage.local.set(payload);
    },
    { patch: settingsPatch, nextRules: rules }
  );
}

async function queryModelStatusViaExtensionPage(context, extensionId) {
  const probe = await context.newPage();
  try {
    await probe.goto(`chrome-extension://${extensionId}/ui/popup/index.html`, {
      waitUntil: 'domcontentloaded',
    });
    return await probe.evaluate(async () => {
      return await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'UI_GET_SNAPSHOT' }, (res) => resolve(res || null));
      });
    });
  } finally {
    await probe.close().catch(() => {});
  }
}

async function waitForAiEngineReady(context, extensionId, expectedPack, timeoutMs = 180000) {
  const probe = await context.newPage();
  try {
    await probe.goto(`chrome-extension://${extensionId}/ui/popup/index.html`, {
      waitUntil: 'domcontentloaded',
    });
    const start = Date.now();
    let lastState = null;
    while (Date.now() - start < timeoutMs) {
      const snap = await probe.evaluate(async () => {
        return await new Promise((resolve) => {
          chrome.runtime.sendMessage({ type: 'UI_GET_SNAPSHOT' }, (res) => resolve(res || null));
        });
      });
      const ms = snap?.modelStatus;
      lastState = ms;
      if (
        ms &&
        ms.state === 'ready' &&
        ms.activeBackend !== 'keyword-only' &&
        (!expectedPack || ms.modelPack === expectedPack)
      ) {
        return ms;
      }
      if (ms?.state === 'error') {
        throw new Error(`Smart AI model initialization failed: ${ms.error || 'unknown error'}`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(
      `Timed out waiting for Smart AI model (${expectedPack || 'any'}) to become ready. Last state: ${JSON.stringify(lastState)}`
    );
  } finally {
    await probe.close().catch(() => {});
  }
}

function buildMixedVideoBatch(prefix, cycleIndex, count = 24) {
  const items = [];
  for (let i = 0; i < count; i++) {
    const seq = cycleIndex * 100 + i;
    const videoId = makeVideoId(prefix, seq);
    const kind = i % 6;
    if (kind === 0) {
      items.push({
        videoId,
        title: `Major Movie Spoiler Breakdown #${seq}`,
        channelName: `SpoilerCast ${seq}`,
        channelHandle: `spoilercast${seq}`,
        description: `Complete spoiler walkthrough and leaked ending discussion for episode ${seq}.`,
        tags: ['spoiler', 'breakdown', 'ending'],
        modernLockup: i % 12 === 0,
      });
    } else if (kind === 1) {
      items.push({
        videoId,
        title: `DIY Autonomous Drone & Robotics Lab #${seq}`,
        channelName: `RoboMakers ${seq}`,
        channelHandle: `robomakers${seq}`,
        description: `Building a custom microcontroller robotics controller and autonomous drone #${seq}.`,
        tags: ['robotics', 'microcontroller', 'electronics'],
        modernLockup: true,
      });
    } else if (kind === 2) {
      items.push({
        videoId,
        title: `Sponsored Cloud Offer #${seq}`,
        channelName: `PromoBrand ${seq}`,
        isAd: true,
      });
    } else if (kind === 3) {
      items.push({
        videoId,
        title: `Weekend Cooking & Bread Baking #${seq}`,
        channelName: `KitchenCraft ${seq}`,
        channelHandle: `kitchencraft${seq}`,
        description: `Sourdough baking guide and oven tips number ${seq}.`,
        tags: ['cooking', 'bread', 'recipe'],
        modernLockup: i % 2 === 1,
      });
    } else if (kind === 4) {
      items.push({
        videoId,
        title: `Drama Meltdown Reaction Clip #${seq}`,
        channelName: `ClipHub ${seq}`,
        channelHandle: `cliphub${seq}`,
        description: `Reacting to the biggest drama meltdown of the week #${seq}.`,
        tags: ['drama', 'reaction'],
      });
    } else {
      items.push({
        videoId,
        title: `Microcontroller PCB Soldering Tutorial #${seq}`,
        channelName: `CircuitBench ${seq}`,
        channelHandle: `circuitbench${seq}`,
        description: `Step-by-step robotics and microcontroller PCB assembly #${seq}.`,
        tags: ['microcontroller', 'robotics', 'pcb'],
      });
    }
  }
  return items;
}

/**
 * Helper to execute a scenario across `warmup` + `cycles` iterations, collecting synchronized
 * post-GC samples across Page, Service Worker, Offscreen, Inference Worker, and OS RSS.
 */
async function runCycleLoop({
  name,
  description,
  page,
  pageCdp,
  inspector,
  extensionId,
  userDataDir,
  warmupCycles,
  measuredCycles,
  budgets = DEFAULT_BUDGETS,
  captureHeapDiff = false,
  runIteration,
}) {
  const totalCycles = warmupCycles + measuredCycles;
  const rawSamples = [];
  let baselineHeapSummary = null;
  let finalHeapSummary = null;
  const activityCounters = {};

  for (let cycle = 0; cycle < totalCycles; cycle++) {
    const isWarmup = cycle < warmupCycles;
    const iterInfo = await runIteration(cycle, { isWarmup });
    if (iterInfo && typeof iterInfo === 'object') {
      Object.assign(activityCounters, iterInfo);
    }

    // Brief settle so trailing timers / microtasks / MutationObservers flush
    await page.waitForTimeout(350);

    const pageMetrics = await samplePageMetrics(pageCdp);
    const extMetrics = await inspector.sampleExtensionContexts(extensionId);
    const rss = readChromeProcessTreeRssBytes(userDataDir);

    rawSamples.push({
      cycle,
      isWarmup,
      domNodes: pageMetrics.domNodes,
      jsEventListeners: pageMetrics.jsEventListeners,
      documents: pageMetrics.documents,
      pageJsHeapBytes: pageMetrics.jsHeapUsedBytes,
      swJsHeapBytes: extMetrics.serviceWorkerHeapBytes,
      offscreenJsHeapBytes: extMetrics.offscreenHeapBytes,
      workerJsHeapBytes: extMetrics.inferenceWorkerHeapBytes,
      offscreenPresent: extMetrics.offscreenPresent,
      inferenceWorkerPresent: extMetrics.inferenceWorkerPresent,
      chromeRssBytes: rss?.rssBytes ?? null,
      chromeProcessCount: rss?.processCount ?? null,
    });

    if (captureHeapDiff && cycle === warmupCycles) {
      baselineHeapSummary = await ExtensionCdpInspector.capturePageConstructorSummary(pageCdp);
    }
    if (captureHeapDiff && cycle === totalCycles - 1) {
      finalHeapSummary = await ExtensionCdpInspector.capturePageConstructorSummary(pageCdp);
    }
  }

  const measured = rawSamples.slice(warmupCycles);
  const metricNames = [
    'domNodes',
    'jsEventListeners',
    'pageJsHeapBytes',
    'swJsHeapBytes',
    'offscreenJsHeapBytes',
    'workerJsHeapBytes',
    'chromeRssBytes',
  ];

  const evaluations = {};
  let overallStatus = 'PASS';
  for (const metric of metricNames) {
    const evalRes = evaluateMetricSeries(
      metric,
      measured.map((s) => s[metric]),
      budgets[metric]
    );
    evaluations[metric] = evalRes;
    if (evalRes.status === 'LEAK') {
      overallStatus = 'LEAK';
    } else if (evalRes.status === 'WARN' && overallStatus !== 'LEAK') {
      overallStatus = 'WARN';
    }
  }

  // If a page-side leak was detected and we didn't capture heap diff yet, note constructor diff if available
  const topHeapGrowth =
    baselineHeapSummary && finalHeapSummary
      ? diffHeapConstructorSummaries(baselineHeapSummary, finalHeapSummary, 10)
      : null;

  return {
    name,
    description,
    status: overallStatus,
    warmupCycles,
    measuredCycles,
    activityCounters,
    evaluations,
    rawSamples,
    topHeapGrowth,
  };
}

/**
 * Scenario 1: Feed & Search infinite scroll, masking, highlight shelf, tooltips, reveal/rehide,
 * sponsored ad removal, and filter-chip card recycling.
 */
export async function scenarioFeedScrollChurn(env) {
  const { context, sw, inspector, extensionId, userDataDir, mockNet, warmup, cycles, heapDiff } = env;
  await configureExtensionState(sw, {
    settingsPatch: { aiEnabled: false, hideShortsAds: true },
    rules: makeBaseRules(Date.now(), false),
  });

  const page = await context.newPage();
  const pageCdp = await context.newCDPSession(page);
  try {
    await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);

    return await runCycleLoop({
      name: 'feed-scroll-churn',
      description: 'Feed card churn, masking, highlight shelf, reveal/rehide, tooltips, sponsored ads & filter chip resets',
      page,
      pageCdp,
      inspector,
      extensionId,
      userDataDir,
      warmupCycles: warmup,
      measuredCycles: cycles,
      captureHeapDiff: heapDiff,
      runIteration: async (cycle) => {
        const batchA = buildMixedVideoBatch('fdA', cycle, 24);
        const batchB = buildMixedVideoBatch('fdB', cycle, 18);
        mockNet.registerVideoMeta([...batchA, ...batchB]);

        await page.evaluate((items) => window.__picaluMock.populateFeed(items, { clearFirst: true }), batchA);
        await page.waitForTimeout(900);

        // Append more cards (simulating infinite scroll)
        await page.evaluate((items) => window.__picaluMock.populateFeed(items, { clearFirst: false }), batchB);
        await page.waitForTimeout(900);

        const maskedCount = await page.locator('[data-ytai-role="mask-overlay"]').count();
        const shelfCount = await page.locator('.ytai-shelf').count();

        // Exercise reveal -> rehide & tooltip hover on first masked card & shelf card
        const revealBtn = page.locator('[data-ytai-role="mask-overlay"] .ytai-btn').first();
        if (await revealBtn.count()) {
          await revealBtn.click().catch(() => {});
          await page.waitForTimeout(150);
          const rehideBtn = page.locator('[data-ytai-role="rehide-chip"]').first();
          if (await rehideBtn.count()) {
            await rehideBtn.click().catch(() => {});
            await page.waitForTimeout(150);
          }
        }
        const badge = page.locator('.ytai-mask-rule-pill, .ytai-hl-badge').first();
        if (await badge.count()) {
          await badge.hover().catch(() => {});
          await page.waitForTimeout(100);
          await page.mouse.move(5, 5);
        }

        // Simulate clicking a Home filter chip & replacing feed DOM back to a steady quiescent card set
        await page.evaluate((idx) => window.__picaluMock.clickFilterChip(idx), (cycle % 3));
        const steadyBatch = buildMixedVideoBatch('fdS', cycle, 12);
        mockNet.registerVideoMeta(steadyBatch);
        await page.evaluate((items) => window.__picaluMock.populateFeed(items, { clearFirst: true }), steadyBatch);
        await page.waitForTimeout(700);

        return { lastMaskedCount: maskedCount, lastShelfCount: shelfCount };
      },
    });
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Scenario 2: Full YouTube SPA round-trip navigations (Home -> Watch -> Shorts -> Search -> Home)
 * to catch leaked DOM overlays, observers, timers, or event listeners across SPA route changes.
 */
export async function scenarioSpaNavigation(env) {
  const { context, sw, inspector, extensionId, userDataDir, mockNet, warmup, cycles, heapDiff } = env;
  await configureExtensionState(sw, {
    settingsPatch: { aiEnabled: false, hideShortsAds: true },
    rules: makeBaseRules(Date.now(), false),
  });

  const page = await context.newPage();
  const pageCdp = await context.newCDPSession(page);
  try {
    await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);

    return await runCycleLoop({
      name: 'spa-navigation',
      description: 'YouTube SPA route round-trips (Home -> Watch+Sidebar -> Shorts -> Search -> Home)',
      page,
      pageCdp,
      inspector,
      extensionId,
      userDataDir,
      warmupCycles: warmup,
      measuredCycles: cycles,
      captureHeapDiff: heapDiff,
      runIteration: async (cycle) => {
        // 1. Watch page + sidebar
        const watchVid = {
          videoId: makeVideoId('spW', cycle),
          title: `Robotics Overview Episode ${cycle}`,
          channelName: `TechLab ${cycle}`,
          description: 'Deep dive into robotics actuators.',
          tags: ['robotics'],
        };
        const sidebar = buildMixedVideoBatch('spS', cycle, 12);
        mockNet.registerVideoMeta([watchVid, ...sidebar]);
        await page.evaluate(
          ({ v, sb }) => window.__picaluMock.mountWatchVideo(v, sb, { animateVideo: false }),
          { v: watchVid, sb: sidebar }
        );
        await page.waitForTimeout(600);

        // 2. Shorts route
        const shortsBatch = buildMixedVideoBatch('spR', cycle, 6);
        mockNet.registerVideoMeta(shortsBatch);
        await page.evaluate((firstId) => window.__picaluMock.setRoute('shorts', '/shorts/' + firstId), shortsBatch[0].videoId);
        await page.evaluate((items) => window.__picaluMock.populateShorts(items, { clearFirst: true, activeIndex: 0 }), shortsBatch);
        await page.waitForTimeout(600);
        await page.evaluate(() => window.__picaluMock.activateShort(1));
        await page.waitForTimeout(300);

        // 3. Search results route
        const searchBatch = buildMixedVideoBatch('spQ', cycle, 12);
        mockNet.registerVideoMeta(searchBatch);
        await page.evaluate((c) => window.__picaluMock.setRoute('search', '/results?search_query=robotics+' + c), cycle);
        await page.evaluate((items) => window.__picaluMock.populateFeed(items, { clearFirst: true, mode: 'search' }), searchBatch);
        await page.waitForTimeout(600);

        // 4. Return to quiescent Home route with fixed card count
        const homeBatch = buildMixedVideoBatch('spH', cycle, 12);
        mockNet.registerVideoMeta(homeBatch);
        await page.evaluate(() => window.__picaluMock.setRoute('feed', '/'));
        await page.evaluate((items) => window.__picaluMock.populateFeed(items, { clearFirst: true, mode: 'feed' }), homeBatch);
        await page.waitForTimeout(700);

        return { completedRoundTrips: cycle + 1 };
      },
    });
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Scenario 3: Shorts preloaded sequence, reel swiping, DOM recycling, sponsored Shorts ads,
 * and Highlighted Shorts Queue Drawer toggling.
 */
export async function scenarioShortsSwipeQueue(env) {
  const { context, sw, inspector, extensionId, userDataDir, mockNet, warmup, cycles, heapDiff } = env;
  await configureExtensionState(sw, {
    settingsPatch: { aiEnabled: false, hideShortsAds: true },
    rules: makeBaseRules(Date.now(), false),
  });

  const page = await context.newPage();
  const pageCdp = await context.newCDPSession(page);
  try {
    const initId = makeVideoId('sh0', 0);
    await page.goto(`https://www.youtube.com/shorts/${initId}`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((vid) => window.__picaluMock.setRoute('shorts', '/shorts/' + vid), initId);
    await page.waitForTimeout(700);

    return await runCycleLoop({
      name: 'shorts-swipe-queue',
      description: 'Shorts reel preloading, swiping, ad masking, DOM recycling & highlight queue drawer',
      page,
      pageCdp,
      inspector,
      extensionId,
      userDataDir,
      warmupCycles: warmup,
      measuredCycles: cycles,
      captureHeapDiff: heapDiff,
      runIteration: async (cycle) => {
        const reels = buildMixedVideoBatch('shR', cycle, 10);
        mockNet.registerVideoMeta(reels);

        await page.evaluate(
          (items) => window.__picaluMock.populateShorts(items, { clearFirst: true, activeIndex: 0 }),
          reels
        );
        await page.waitForTimeout(650);

        // Swipe sequentially through several reels (blocked, highlighted, ad, normal)
        for (let idx = 1; idx < 6; idx++) {
          await page.evaluate((i) => window.__picaluMock.activateShort(i), idx);
          await page.waitForTimeout(220);
        }

        // Toggle the Shorts Highlight Queue drawer if mounted
        const drawerToggle = page.locator('.ytai-shorts-queue-toggle, [data-ytai-role="shorts-queue-toggle"]').first();
        if (await drawerToggle.count()) {
          await drawerToggle.click().catch(() => {});
          await page.waitForTimeout(150);
          await drawerToggle.click().catch(() => {});
          await page.waitForTimeout(150);
        }

        // Recycle back to a compact 4-reel window
        const compactReels = reels.slice(0, 4);
        await page.evaluate(
          (items) => window.__picaluMock.populateShorts(items, { clearFirst: true, activeIndex: 0 }),
          compactReels
        );
        await page.waitForTimeout(450);

        const queueBadges = await page.locator('[data-ytai-highlighted-short="true"]').count();
        return { lastHighlightedShorts: queueBadges };
      },
    });
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Scenario 4: Watch page monitor — rapid watch video transitions, passive JSON3 captions,
 * live DOM caption mutations, Watch pause overlay trigger + dismissal, and sidebar churn.
 */
export async function scenarioWatchCaptionsOverlay(env) {
  const { context, sw, inspector, extensionId, userDataDir, mockNet, warmup, cycles, heapDiff } = env;
  await configureExtensionState(sw, {
    settingsPatch: { aiEnabled: false, hideShortsAds: true },
    rules: makeBaseRules(Date.now(), false),
  });

  const page = await context.newPage();
  const pageCdp = await context.newCDPSession(page);
  try {
    await page.goto('https://www.youtube.com/watch?v=wt000000000', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(700);

    return await runCycleLoop({
      name: 'watch-captions-overlay',
      description: 'Watch video switching, JSON3 + live DOM captions, pause overlay dismiss & sidebar churn',
      page,
      pageCdp,
      inspector,
      extensionId,
      userDataDir,
      warmupCycles: warmup,
      measuredCycles: cycles,
      captureHeapDiff: heapDiff,
      runIteration: async (cycle) => {
        let overlaysSeen = 0;

        // 1. Trigger a filtered Watch video via passive captions + live caption segment
        const blockedWatch = {
          videoId: makeVideoId('wtB', cycle),
          title: `Weekly Cinema Chat Episode ${cycle}`,
          channelName: `FilmRoom ${cycle}`,
          description: 'General discussion.',
          tags: ['cinema'],
        };
        const sidebarA = buildMixedVideoBatch('wsA', cycle, 10);
        mockNet.registerVideoMeta([blockedWatch, ...sidebarA]);

        await page.evaluate(
          ({ v, sb }) => window.__picaluMock.mountWatchVideo(v, sb, { animateVideo: false }),
          { v: blockedWatch, sb: sidebarA }
        );
        await page.waitForTimeout(400);
        await page.evaluate((vid) => {
          window.__picaluMock.emitWatchCaptions(vid, [
            'Welcome to the show everyone.',
            'Huge spoiler alert: here is the leaked ending of the movie!',
          ]);
          window.__picaluMock.emitLiveCaption('Huge spoiler alert: leaked ending revealed!');
        }, blockedWatch.videoId);
        await page.waitForTimeout(700);

        const overlay = page.locator('[data-ytai-role="watch-overlay"], .ytai-watch-overlay');
        if (await overlay.count()) {
          overlaysSeen++;
          const dismissBtn = overlay.locator('button').first();
          if (await dismissBtn.count()) {
            await dismissBtn.click().catch(() => {});
            await page.waitForTimeout(200);
          }
        }

        // 2. Navigate to a clean Watch video with fresh sidebar (quiescent state)
        const cleanWatch = {
          videoId: makeVideoId('wtC', cycle),
          title: `Nature Documentary Part ${cycle}`,
          channelName: `EarthLens ${cycle}`,
          description: 'Scenic mountain wildlife footage.',
          tags: ['nature', 'wildlife'],
        };
        const sidebarB = buildMixedVideoBatch('wsB', cycle, 10);
        mockNet.registerVideoMeta([cleanWatch, ...sidebarB]);

        await page.evaluate(
          ({ v, sb }) => window.__picaluMock.mountWatchVideo(v, sb, { animateVideo: false }),
          { v: cleanWatch, sb: sidebarB }
        );
        await page.waitForTimeout(350);
        await page.evaluate((vid) => {
          window.__picaluMock.emitWatchCaptions(vid, [
            'The valley awakens at sunrise.',
            'Eagles glide over alpine ridges.',
          ]);
        }, cleanWatch.videoId);
        await page.waitForTimeout(650);

        return { lastOverlaysSeen: overlaysSeen };
      },
    });
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Scenario 5: Dashboard UI tab switching, Diagnostic log viewer + export, Popup open/close cycles,
 * and rapid rule add/edit/delete + masterEnabled churn across SW & Offscreen Worker.
 */
export async function scenarioRulesDashboardPopup(env) {
  const { context, sw, inspector, extensionId, userDataDir, warmup, cycles, heapDiff } = env;
  await configureExtensionState(sw, {
    settingsPatch: { aiEnabled: false, advancedMode: true, diagnosticLoggingEnabled: true },
    rules: makeBaseRules(Date.now(), false),
  });

  const dashPage = await context.newPage();
  const dashCdp = await context.newCDPSession(dashPage);
  try {
    await dashPage.goto(`chrome-extension://${extensionId}/ui/dashboard/index.html`, {
      waitUntil: 'domcontentloaded',
    });
    await dashPage.waitForSelector('.dash-nav-btn', { timeout: 10000 });
    await dashPage.waitForTimeout(500);

    return await runCycleLoop({
      name: 'rules-dashboard-popup',
      description: 'Dashboard tab cycling, rule add/edit/delete churn, diagnostic exports & popup open/close',
      page: dashPage,
      pageCdp: dashCdp,
      inspector,
      extensionId,
      userDataDir,
      warmupCycles: warmup,
      measuredCycles: cycles,
      captureHeapDiff: heapDiff,
      runIteration: async (cycle) => {
        // 1. Cycle through every Dashboard navigation tab
        const navBtns = dashPage.locator('.dash-nav-btn');
        const btnCount = await navBtns.count();
        for (let i = 0; i < btnCount; i++) {
          await navBtns.nth(i).click();
          await dashPage.waitForTimeout(220);
        }

        // 2. Churn rules via storage (simulates creating, editing, and deleting custom rules)
        for (let step = 0; step < 4; step++) {
          const tempRules = [
            ...makeBaseRules(Date.now(), false),
            {
              id: `temp-rule-${cycle}-${step}`,
              name: `Temp Rule ${cycle}-${step}`,
              type: step % 2 === 0 ? 'filter' : 'highlighter',
              enabled: true,
              keywords: [`ephemeral_kw_${cycle}_${step}`, `topic_${step}`],
              threshold: 0.7,
              surfaces: { feed: true, sidebar: true, shorts: true, watch: true },
              modalities: {
                text: true,
                channel: true,
                category: true,
                description: true,
                visual: false,
                captions: true,
              },
              glowColor: '#3b82f6',
              createdAt: Date.now(),
              updatedAt: Date.now(),
            },
          ];
          await configureExtensionState(sw, { rules: tempRules });
          await dashPage.waitForTimeout(160);
        }
        // Restore steady rule set
        await configureExtensionState(sw, { rules: makeBaseRules(Date.now(), false) });

        // 3. Open & close Popup twice
        for (let p = 0; p < 2; p++) {
          const popup = await context.newPage();
          await popup.goto(`chrome-extension://${extensionId}/ui/popup/index.html`, {
            waitUntil: 'domcontentloaded',
          });
          await popup.waitForTimeout(300);
          await popup.close();
        }

        // 4. Return Dashboard to first tab (Rules) and trigger diagnostic export RPC
        if (btnCount > 0) {
          await navBtns.nth(0).click();
        }
        const diagSize = await dashPage.evaluate(async () => {
          const res = await new Promise((resolve) => {
            chrome.runtime.sendMessage(
              { type: 'UI_EXPORT_DIAGNOSTICS', redactionMode: 'redacted' },
              (r) => resolve(r || null)
            );
          });
          return res?.bundle?.events?.length ?? 0;
        });
        await dashPage.waitForTimeout(350);

        return { lastDiagnosticLogCount: diagSize };
      },
    });
  } finally {
    await dashPage.close().catch(() => {});
  }
}

/**
 * Scenario 6: Real bundled Smart AI (ONNX Runtime Web WASM) — EmbeddingGemma-300M + SigLIP 2 Vision.
 * Exercises batch text + thumbnail vision embeddings, Watch frame sampling (`captureStream`),
 * Watch caption semantic evaluation, and model pack switching (`multilingual-lite` <-> `text-only-lite`)
 * to verify ONNX/WASM tensor & session disposal without unbounded RSS or worker heap leaks.
 */
export async function scenarioSmartAiOnnxWasm(env) {
  const { context, sw, inspector, extensionId, userDataDir, mockNet, warmup, cycles, heapDiff } = env;

  await configureExtensionState(sw, {
    settingsPatch: {
      aiEnabled: true,
      hardwareBackend: 'wasm',
      modelPack: 'multilingual-lite',
      watchSampleFps: 1.0,
      hideShortsAds: true,
    },
    rules: makeBaseRules(Date.now(), true),
  });

  // Trigger offscreen boot by visiting YouTube first
  const page = await context.newPage();
  const pageCdp = await context.newCDPSession(page);
  try {
    await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });
    await waitForAiEngineReady(context, extensionId, 'multilingual-lite', 180000);

    return await runCycleLoop({
      name: 'smart-ai-onnx-wasm',
      description: 'Real bundled ONNX WASM Smart AI (EmbeddingGemma + SigLIP 2 vision, thumbnails, Watch frame sampling & pack reload)',
      page,
      pageCdp,
      inspector,
      extensionId,
      userDataDir,
      warmupCycles: warmup,
      measuredCycles: Math.max(3, Math.min(cycles, 4)),
      budgets: AI_BUDGETS,
      captureHeapDiff: heapDiff,
      runIteration: async (cycle) => {
        // 1. Feed batch with text + channel + description + real synthetic PNG thumbnails (SigLIP 2 vision!)
        const feedBatch = buildMixedVideoBatch('aiF', cycle, 8);
        mockNet.registerVideoMeta(feedBatch);
        await page.evaluate(() => window.__picaluMock.setRoute('feed', '/'));
        await page.evaluate(
          (items) => window.__picaluMock.populateFeed(items, { clearFirst: true }),
          feedBatch
        );
        await page.waitForTimeout(3500);

        // 2. Watch page with real animated <video> captureStream() so WatchFrameSampler runs SigLIP 2 frames!
        const watchVid = {
          videoId: makeVideoId('aiW', cycle),
          title: `Engineering Lab Demo ${cycle}`,
          channelName: `DemoChannel ${cycle}`,
          description: 'Hands-on testing with circuit boards and sensors.',
          tags: ['engineering', 'sensors'],
        };
        const sidebar = buildMixedVideoBatch('aiS', cycle, 4);
        mockNet.registerVideoMeta([watchVid, ...sidebar]);
        await page.evaluate(
          ({ v, sb, seed }) =>
            window.__picaluMock.mountWatchVideo(v, sb, { animateVideo: true, seedNum: seed }),
          { v: watchVid, sb: sidebar, seed: cycle + 1 }
        );
        await page.evaluate((vid) => {
          window.__picaluMock.emitWatchCaptions(vid, [
            'Today we calibrate the optical sensor array on the workbench.',
            'Next we test thermal stability under continuous operation.',
          ]);
        }, watchVid.videoId);
        await page.waitForTimeout(2800);
        await page.evaluate(() => window.__picaluMock.stopVideoStream());

        // 3. Switch model pack every other cycle (multilingual-lite -> text-only-lite -> multilingual-lite)
        // to stress ONNX session dispose() and WASM memory reclamation!
        if (cycle > 0 && cycle % 2 === 1) {
          await configureExtensionState(sw, {
            settingsPatch: { aiEnabled: true, hardwareBackend: 'wasm', modelPack: 'text-only-lite' },
            rules: makeBaseRules(Date.now(), false),
          });
          await waitForAiEngineReady(context, extensionId, 'text-only-lite', 120000);

          await configureExtensionState(sw, {
            settingsPatch: { aiEnabled: true, hardwareBackend: 'wasm', modelPack: 'multilingual-lite' },
            rules: makeBaseRules(Date.now(), true),
          });
          await waitForAiEngineReady(context, extensionId, 'multilingual-lite', 180000);
        }

        // 4. Return to compact quiescent feed
        await page.evaluate(() => window.__picaluMock.setRoute('feed', '/'));
        await page.evaluate(
          (items) => window.__picaluMock.populateFeed(items, { clearFirst: true }),
          feedBatch.slice(0, 4)
        );
        await page.waitForTimeout(1000);

        const snap = await queryModelStatusViaExtensionPage(context, extensionId);
        return {
          backend: snap?.modelStatus?.activeBackend || 'unknown',
          modelPack: snap?.modelStatus?.modelPack || 'unknown',
          videosScanned: snap?.stats?.videosScanned ?? 0,
          videosBlocked: snap?.stats?.videosBlocked ?? 0,
          videosHighlighted: snap?.stats?.videosHighlighted ?? 0,
          avgInferenceMs: snap?.stats?.avgInferenceMs ?? 0,
        };
      },
    });
  } finally {
    await page.close().catch(() => {});
  }
}

export const ALL_SCENARIOS = [
  { id: 'feed-scroll-churn', requiresAi: false, run: scenarioFeedScrollChurn },
  { id: 'spa-navigation', requiresAi: false, run: scenarioSpaNavigation },
  { id: 'shorts-swipe-queue', requiresAi: false, run: scenarioShortsSwipeQueue },
  { id: 'watch-captions-overlay', requiresAi: false, run: scenarioWatchCaptionsOverlay },
  { id: 'rules-dashboard-popup', requiresAi: false, run: scenarioRulesDashboardPopup },
  { id: 'smart-ai-onnx-wasm', requiresAi: true, run: scenarioSmartAiOnnxWasm },
];
