import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

/**
 * Discovers a usable Chrome / Chromium executable for MV3 extension testing.
 * Priority:
 *  1. PICALU_CHROME_PATH env var
 *  2. Cached Playwright Chromium (~/.cache/ms-playwright/chromium-*)
 *  3. System Chrome / Chromium binaries on PATH
 */
export function resolveChromiumExecutable() {
  const fromEnv = process.env.PICALU_CHROME_PATH?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) {
    return fromEnv;
  }

  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
  ].filter(Boolean);

  for (const root of cacheRoots) {
    if (!fs.existsSync(root)) continue;
    let entries = [];
    try {
      entries = fs
        .readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name.startsWith('chromium-'))
        .map((d) => d.name)
        .sort()
        .reverse();
    } catch {
      continue;
    }
    for (const dir of entries) {
      const candidates = [
        path.join(root, dir, 'chrome-linux64', 'chrome'),
        path.join(root, dir, 'chrome-linux', 'chrome'),
        path.join(root, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(root, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(root, dir, 'chrome-win64', 'chrome.exe'),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }

  const systemCandidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ];
  for (const candidate of systemCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  return undefined;
}

/**
 * Reads total resident set size (VmRSS in bytes) of all processes whose `/proc/<pid>/cmdline`
 * references the isolated temporary `userDataDir` (exact match to this browser instance).
 */
export function readChromeProcessTreeRssBytes(userDataDir) {
  if (process.platform !== 'linux' || !fs.existsSync('/proc')) {
    return null;
  }
  const needle = userDataDir;
  let totalRssKb = 0;
  let matchedPids = 0;
  const matchedPidSet = new Set();

  let procEntries = [];
  try {
    procEntries = fs.readdirSync('/proc');
  } catch {
    return null;
  }

  // First pass: find all PIDs whose cmdline directly contains our unique userDataDir
  const ppidByPid = new Map();
  for (const entry of procEntries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    try {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (cmdline.includes(needle)) {
        matchedPidSet.add(pid);
      }
      const stat = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      const ppidMatch = /^PPid:\s+(\d+)/m.exec(stat);
      if (ppidMatch) {
        ppidByPid.set(pid, Number(ppidMatch[1]));
      }
    } catch {
      // Process may have exited
    }
  }

  // Expand to include descendant helper processes (renderer, GPU, utility, zygote children)
  let added = true;
  while (added) {
    added = false;
    for (const [pid, ppid] of ppidByPid.entries()) {
      if (!matchedPidSet.has(pid) && matchedPidSet.has(ppid)) {
        matchedPidSet.add(pid);
        added = true;
      }
    }
  }

  for (const pid of matchedPidSet) {
    try {
      const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      const rssMatch = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
      if (rssMatch) {
        totalRssKb += Number(rssMatch[1]);
        matchedPids++;
      }
    } catch {
      // Process exited
    }
  }

  if (matchedPids === 0) return null;
  return {
    rssBytes: totalRssKb * 1024,
    processCount: matchedPids,
  };
}

/**
 * Multiplexed browser-level CDP client capable of addressing:
 *  - Service Worker targets
 *  - Offscreen Document targets (`background_page`)
 *  - Dedicated Web Workers nested inside the Offscreen Document (`inference.worker.js`)
 *  - Optional Fetch interception on Service Worker targets
 */
export class ExtensionCdpInspector {
  constructor(browserCdp) {
    this.cdp = browserCdp;
    this.nextMsgId = 1;
    this.pending = new Map();
    this.childAttached = new Map(); // parentSessionId -> Map<childSessionId, targetInfo>
    this.nestedPending = new Map(); // `${parentSessionId}:${childSessionId}:${id}` -> { resolve, reject }
    this.fetchHandlers = new Map(); // sessionId -> async (params) => void

    this.cdp.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
      let parsed;
      try {
        parsed = JSON.parse(message);
      } catch {
        return;
      }

      if (parsed.method === 'Target.attachedToTarget') {
        const { sessionId: childSessionId, targetInfo } = parsed.params || {};
        if (childSessionId) {
          let map = this.childAttached.get(sessionId);
          if (!map) {
            map = new Map();
            this.childAttached.set(sessionId, map);
          }
          map.set(childSessionId, targetInfo);
        }
        return;
      }

      if (parsed.method === 'Target.receivedMessageFromTarget') {
        const { sessionId: childSessionId, message: childRaw } = parsed.params || {};
        let childParsed;
        try {
          childParsed = JSON.parse(childRaw);
        } catch {
          return;
        }
        if (typeof childParsed.id === 'number') {
          const nKey = `${sessionId}:${childSessionId}:${childParsed.id}`;
          const entry = this.nestedPending.get(nKey);
          if (entry) {
            this.nestedPending.delete(nKey);
            if (childParsed.error) {
              entry.reject(new Error(childParsed.error.message || 'Nested CDP error'));
            } else {
              entry.resolve(childParsed.result);
            }
          }
        }
        return;
      }

      if (parsed.method === 'Fetch.requestPaused') {
        const handler = this.fetchHandlers.get(sessionId);
        if (handler) {
          Promise.resolve(handler(parsed.params)).catch(() => {});
        }
        return;
      }

      if (typeof parsed.id === 'number') {
        const key = `${sessionId}:${parsed.id}`;
        const entry = this.pending.get(key);
        if (entry) {
          this.pending.delete(key);
          if (parsed.error) {
            entry.reject(new Error(parsed.error.message || 'CDP target error'));
          } else {
            entry.resolve(parsed.result);
          }
        }
      }
    });
  }

  sendToSession(sessionId, method, params = {}, timeoutMs = 8000) {
    const id = this.nextMsgId++;
    const key = `${sessionId}:${id}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(`CDP timeout (${timeoutMs}ms) on ${method}`));
      }, timeoutMs);
      this.pending.set(key, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.cdp
        .send('Target.sendMessageToTarget', {
          sessionId,
          message: JSON.stringify({ id, method, params }),
        })
        .catch((err) => {
          clearTimeout(timer);
          this.pending.delete(key);
          reject(err);
        });
    });
  }

  sendToNestedSession(parentSessionId, childSessionId, method, params = {}, timeoutMs = 10000) {
    const id = this.nextMsgId++;
    const key = `${parentSessionId}:${childSessionId}:${id}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.nestedPending.delete(key);
        reject(new Error(`Nested CDP timeout (${timeoutMs}ms) on ${method}`));
      }, timeoutMs);
      this.nestedPending.set(key, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.sendToSession(
        parentSessionId,
        'Target.sendMessageToTarget',
        {
          sessionId: childSessionId,
          message: JSON.stringify({ id, method, params }),
        },
        timeoutMs
      ).catch((err) => {
        clearTimeout(timer);
        this.nestedPending.delete(key);
        reject(err);
      });
    });
  }

  /**
   * Installs a CDP Fetch interceptor on the extension Service Worker so offline Pass 2
   * requests (`youtube.com`, `i.ytimg.com`) resolve deterministically without external internet.
   */
  async attachServiceWorkerFetchInterceptor(extensionId, handler) {
    const { targetInfos } = await this.cdp.send('Target.getTargets');
    const swTarget = targetInfos.find(
      (t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extensionId}/`)
    );
    if (!swTarget) return null;

    const { sessionId } = await this.cdp.send('Target.attachToTarget', {
      targetId: swTarget.targetId,
      flatten: false,
    });

    this.fetchHandlers.set(sessionId, async (params) => {
      try {
        const res = await handler(params.request);
        if (res) {
          const bodyBase64 = Buffer.isBuffer(res.body)
            ? res.body.toString('base64')
            : Buffer.from(String(res.body ?? ''), 'utf8').toString('base64');
          const responseHeaders = Object.entries({
            'content-type': res.contentType || 'application/octet-stream',
            'access-control-allow-origin': '*',
            ...(res.headers || {}),
          }).map(([name, value]) => ({ name, value: String(value) }));
          await this.sendToSession(sessionId, 'Fetch.fulfillRequest', {
            requestId: params.requestId,
            responseCode: res.status || 200,
            responseHeaders,
            body: bodyBase64,
          });
          return;
        }
      } catch {
        // Fall through to continue/fail
      }
      await this.sendToSession(sessionId, 'Fetch.continueRequest', {
        requestId: params.requestId,
      }).catch(() => {});
    });

    await this.sendToSession(sessionId, 'Fetch.enable', {
      patterns: [
        { urlPattern: 'https://www.youtube.com/*' },
        { urlPattern: 'https://i.ytimg.com/*' },
        { urlPattern: 'https://yt3.ggpht.com/*' },
      ],
    });

    return async () => {
      this.fetchHandlers.delete(sessionId);
      await this.sendToSession(sessionId, 'Fetch.disable').catch(() => {});
      await this.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    };
  }

  /**
   * Forces garbage collection and collects heap usage across:
   *  - Extension Service Worker
   *  - Offscreen Document (`offscreen/offscreen.html`)
   *  - Offscreen Inference Web Worker (`offscreen/inference.worker.js`)
   */
  async sampleExtensionContexts(extensionId) {
    const out = {
      serviceWorkerHeapBytes: null,
      offscreenHeapBytes: null,
      inferenceWorkerHeapBytes: null,
      offscreenPresent: false,
      inferenceWorkerPresent: false,
    };

    const { targetInfos } = await this.cdp.send('Target.getTargets');
    const prefix = `chrome-extension://${extensionId}/`;

    // 1. Service worker
    const swTarget = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(prefix));
    if (swTarget) {
      let sessionId = null;
      try {
        ({ sessionId } = await this.cdp.send('Target.attachToTarget', {
          targetId: swTarget.targetId,
          flatten: false,
        }));
        await this.sendToSession(sessionId, 'HeapProfiler.collectGarbage');
        await new Promise((r) => setTimeout(r, 80));
        await this.sendToSession(sessionId, 'HeapProfiler.collectGarbage');
        const heap = await this.sendToSession(sessionId, 'Runtime.getHeapUsage');
        out.serviceWorkerHeapBytes = heap.usedSize;
      } catch {
        // SW may have restarted between lookup and attach
      } finally {
        if (sessionId) {
          await this.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
        }
      }
    }

    // 2. Offscreen document + nested inference.worker.js
    const offscreenTarget = targetInfos.find(
      (t) => t.url === `${prefix}offscreen/offscreen.html`
    );
    if (offscreenTarget) {
      out.offscreenPresent = true;
      let sessionId = null;
      try {
        ({ sessionId } = await this.cdp.send('Target.attachToTarget', {
          targetId: offscreenTarget.targetId,
          flatten: false,
        }));
        await this.sendToSession(sessionId, 'HeapProfiler.collectGarbage');
        await new Promise((r) => setTimeout(r, 80));
        await this.sendToSession(sessionId, 'HeapProfiler.collectGarbage');
        const heap = await this.sendToSession(sessionId, 'Runtime.getHeapUsage');
        out.offscreenHeapBytes = heap.usedSize;

        // Discover dedicated worker child (inference.worker.js)
        this.childAttached.delete(sessionId);
        await this.sendToSession(sessionId, 'Target.setAutoAttach', {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: false,
        });
        await new Promise((r) => setTimeout(r, 150));

        const children = this.childAttached.get(sessionId);
        if (children) {
          for (const [childSessionId, info] of children.entries()) {
            if (info?.type === 'worker' && String(info.url || '').includes('inference.worker.js')) {
              out.inferenceWorkerPresent = true;
              try {
                await this.sendToNestedSession(
                  sessionId,
                  childSessionId,
                  'HeapProfiler.collectGarbage'
                );
                await new Promise((r) => setTimeout(r, 80));
                await this.sendToNestedSession(
                  sessionId,
                  childSessionId,
                  'HeapProfiler.collectGarbage'
                );
                const wHeap = await this.sendToNestedSession(
                  sessionId,
                  childSessionId,
                  'Runtime.getHeapUsage'
                );
                out.inferenceWorkerHeapBytes = wHeap.usedSize;
              } catch {
                // Worker busy with heavy WASM inference
              }
              break;
            }
          }
        }
      } catch {
        // Offscreen document may be closing/recreating
      } finally {
        if (sessionId) {
          this.childAttached.delete(sessionId);
          await this.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
        }
      }
    }

    return out;
  }

  /**
   * Captures a V8 Heap Snapshot from a Page CDP session and returns top constructor stats
   * (counts + self bytes) so leaking object classes can be diagnosed without huge files.
   */
  static async capturePageConstructorSummary(pageCdp, savePath = null) {
    const chunks = [];
    const onChunk = ({ chunk }) => chunks.push(chunk);
    pageCdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
    try {
      await pageCdp.send('HeapProfiler.collectGarbage');
      await pageCdp.send('HeapProfiler.takeHeapSnapshot', {
        reportProgress: false,
        treatGlobalObjectsAsRoots: true,
        captureNumericValue: false,
      });
    } finally {
      pageCdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
    }

    const raw = chunks.join('');
    if (savePath) {
      fs.writeFileSync(savePath, raw, 'utf8');
    }
    return summarizeV8HeapSnapshot(raw);
  }
}

/**
 * Parses a V8 `.heapsnapshot` JSON string into a lightweight per-constructor summary
 * (`{ count, selfBytes }` keyed by `type:name`), enabling automated constructor diffs.
 */
export function summarizeV8HeapSnapshot(rawJson) {
  const snap = JSON.parse(rawJson);
  const meta = snap.snapshot.meta;
  const nodeFields = meta.node_fields;
  const nodeFieldCount = nodeFields.length;
  const typeIdx = nodeFields.indexOf('type');
  const nameIdx = nodeFields.indexOf('name');
  const selfSizeIdx = nodeFields.indexOf('self_size');
  const nodeTypes = meta.node_types[typeIdx];
  const nodes = snap.nodes;
  const strings = snap.strings;

  const byKey = new Map();
  for (let i = 0; i < nodes.length; i += nodeFieldCount) {
    const type = nodeTypes[nodes[i + typeIdx]] || 'unknown';
    const name = strings[nodes[i + nameIdx]] || '(anonymous)';
    const selfSize = nodes[i + selfSizeIdx] || 0;
    const key = type === 'object' || type === 'native' ? name : `[${type}] ${name}`;
    let acc = byKey.get(key);
    if (!acc) {
      acc = { count: 0, selfBytes: 0 };
      byKey.set(key, acc);
    }
    acc.count += 1;
    acc.selfBytes += selfSize;
  }
  return byKey;
}

export function diffHeapConstructorSummaries(beforeMap, afterMap, topN = 12) {
  const diffs = [];
  for (const [key, after] of afterMap.entries()) {
    const before = beforeMap.get(key) || { count: 0, selfBytes: 0 };
    const countDelta = after.count - before.count;
    const bytesDelta = after.selfBytes - before.selfBytes;
    if (countDelta > 0 || bytesDelta > 0) {
      diffs.push({
        constructor: key,
        beforeCount: before.count,
        afterCount: after.count,
        countDelta,
        bytesDelta,
      });
    }
  }
  diffs.sort((a, b) => b.bytesDelta - a.bytesDelta || b.countDelta - a.countDelta);
  return diffs.slice(0, topN);
}

/**
 * Collects Page-level V8 heap + Blink DOM counters after forced GC.
 */
export async function samplePageMetrics(pageCdp) {
  await pageCdp.send('Performance.enable').catch(() => {});
  await pageCdp.send('HeapProfiler.collectGarbage');
  await new Promise((r) => setTimeout(r, 80));
  await pageCdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await pageCdp.send('Performance.getMetrics');
  const map = Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  return {
    jsHeapUsedBytes: map.JSHeapUsedSize ?? null,
    jsHeapTotalBytes: map.JSHeapTotalSize ?? null,
    domNodes: map.Nodes ?? null,
    jsEventListeners: map.JSEventListeners ?? null,
    documents: map.Documents ?? null,
  };
}

/**
 * Launches Chromium with the unpacked Picalu extension loaded in an isolated temporary profile.
 */
export async function launchExtensionBrowser({ extensionPath, headless = true }) {
  const executablePath = resolveChromiumExecutable();
  if (!executablePath) {
    throw new Error(
      'Could not find Chrome/Chromium executable. Set PICALU_CHROME_PATH or run `npx playwright install chromium`.'
    );
  }
  if (!fs.existsSync(path.join(extensionPath, 'manifest.json'))) {
    throw new Error(`Built extension not found at ${extensionPath}. Run npm run build:bundled or npm run build:cws first.`);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'picalu-mem-audit-'));
  const userDataDir = path.join(tmpRoot, 'profile');
  const xdgDir = path.join(tmpRoot, 'xdg');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(xdgDir, { recursive: true });

  const args = [
    ...(headless ? ['--headless=new'] : []),
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--disable-dev-shm-usage',
    '--autoplay-policy=no-user-gesture-required',
    '--js-flags=--expose-gc',
  ];

  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath,
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 1440, height: 900 },
    env: {
      ...process.env,
      XDG_CONFIG_HOME: xdgDir,
      XDG_CACHE_HOME: xdgDir,
    },
    args,
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) {
    sw = await context.waitForEvent('serviceworker', { timeout: 20000 });
  }
  const extensionId = new URL(sw.url()).host;

  // Close auto-opened onboarding Dashboard tab if present so baseline stays clean
  await new Promise((r) => setTimeout(r, 600));
  for (const p of context.pages()) {
    if (p.url().startsWith(`chrome-extension://${extensionId}/`) && context.pages().length > 1) {
      await p.close().catch(() => {});
    }
  }

  const browser = context.browser();
  if (!browser) {
    await context.close();
    throw new Error('Playwright persistent context did not expose browser() handle for CDP.');
  }
  const browserCdp = await browser.newBrowserCDPSession();
  const inspector = new ExtensionCdpInspector(browserCdp);

  return {
    context,
    sw,
    extensionId,
    inspector,
    userDataDir,
    tmpRoot,
    async close() {
      await context.close().catch(() => {});
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    },
  };
}

/**
 * Ordinary least squares linear regression slope over equally spaced cycles [0..n-1].
 */
export function computeLinearSlope(values) {
  const n = values.length;
  if (n < 2) return 0;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += values[i];
    sumXY += i * values[i];
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return 0;
  return (n * sumXY - sumX * sumY) / denom;
}

/**
 * Evaluates a time-series of post-warmup samples for leak signatures.
 * A leak requires BOTH sustained positive slope AND total net growth exceeding budget.
 */
export function evaluateMetricSeries(name, samples, budget) {
  const valid = samples.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (valid.length < 2) {
    return {
      metric: name,
      status: 'SKIP',
      samples: valid,
      baseline: valid[0] ?? null,
      final: valid[valid.length - 1] ?? null,
      netDelta: 0,
      slopePerCycle: 0,
      monotonicIncreases: 0,
      intervals: Math.max(0, valid.length - 1),
      reason: 'Insufficient samples',
    };
  }

  const baseline = valid[0];
  const final = valid[valid.length - 1];
  const netDelta = final - baseline;
  const slopePerCycle = computeLinearSlope(valid);
  const intervals = valid.length - 1;
  let monotonicIncreases = 0;
  for (let i = 1; i < valid.length; i++) {
    if (valid[i] > valid[i - 1]) monotonicIncreases++;
  }
  const monotonicRatio = monotonicIncreases / intervals;

  let status = 'PASS';
  let reason = 'Bounded';

  const exceedsLeakSlope = slopePerCycle >= budget.leakSlopePerCycle;
  const exceedsLeakNet = netDelta >= budget.leakNetDelta;
  const exceedsWarnSlope = slopePerCycle >= budget.warnSlopePerCycle;
  const exceedsWarnNet = netDelta >= budget.warnNetDelta;
  const minMonotonic = budget.minMonotonicRatio ?? 0.6;

  if (exceedsLeakSlope && exceedsLeakNet && monotonicRatio >= minMonotonic) {
    status = 'LEAK';
    reason = `Sustained growth (${formatDelta(name, slopePerCycle)}/cycle, net ${formatDelta(name, netDelta)}, ${monotonicIncreases}/${intervals} steps up)`;
  } else if (exceedsWarnSlope && exceedsWarnNet && monotonicRatio >= 0.5) {
    status = 'WARN';
    reason = `Moderate upward trend (${formatDelta(name, slopePerCycle)}/cycle, net ${formatDelta(name, netDelta)})`;
  }

  return {
    metric: name,
    status,
    samples: valid,
    baseline,
    final,
    netDelta,
    slopePerCycle,
    monotonicIncreases,
    intervals,
    reason,
  };
}

export function formatMetricValue(metricName, value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  if (metricName.toLowerCase().includes('bytes') || metricName.toLowerCase().includes('rss') || metricName.toLowerCase().includes('heap')) {
    return `${(value / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.round(value)}`;
}

export function formatDelta(metricName, delta) {
  if (!Number.isFinite(delta)) return 'n/a';
  const sign = delta >= 0 ? '+' : '';
  if (metricName.toLowerCase().includes('bytes') || metricName.toLowerCase().includes('rss') || metricName.toLowerCase().includes('heap')) {
    return `${sign}${(delta / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${sign}${delta.toFixed(1)}`;
}
