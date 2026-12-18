import fs from 'node:fs';
import path from 'node:path';
import {
  formatDelta,
  formatMetricValue,
  launchExtensionBrowser,
} from './cdp-memory.mjs';
import { installMockYouTubeNetwork } from './mock-youtube.mjs';
import { ALL_SCENARIOS } from './scenarios.mjs';

function parseArgs(argv) {
  const opts = {
    scenario: 'all',
    cycles: 5,
    warmup: 1,
    mode: 'auto',
    extDir: null,
    skipAi: false,
    aiOnly: false,
    heapDiff: false,
    headed: false,
    reportPath: null,
  };

  for (const arg of argv) {
    if (arg.startsWith('--scenario=')) {
      opts.scenario = arg.slice('--scenario='.length).trim();
    } else if (arg.startsWith('--cycles=')) {
      opts.cycles = Math.max(2, Number(arg.slice('--cycles='.length)) || 5);
    } else if (arg.startsWith('--warmup=')) {
      opts.warmup = Math.max(0, Number(arg.slice('--warmup='.length)) || 1);
    } else if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length).trim();
    } else if (arg.startsWith('--ext-dir=')) {
      opts.extDir = path.resolve(arg.slice('--ext-dir='.length).trim());
    } else if (arg === '--skip-ai') {
      opts.skipAi = true;
    } else if (arg === '--ai-only') {
      opts.aiOnly = true;
    } else if (arg === '--heap-diff') {
      opts.heapDiff = true;
    } else if (arg === '--headed') {
      opts.headed = true;
    } else if (arg.startsWith('--report=')) {
      opts.reportPath = path.resolve(arg.slice('--report='.length).trim());
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Picalu Autonomous Playwright Memory Leak Audit

Usage:
  node tests/memory/run-memory-audit.mjs [options]

Options:
  --scenario=<name|all>   Run a single scenario or 'all' (default: all)
                          Available: ${ALL_SCENARIOS.map((s) => s.id).join(', ')}
  --cycles=<N>            Measured post-warmup cycles per scenario (default: 5)
  --warmup=<N>            Warmup cycles discarded before slope analysis (default: 1)
  --mode=<auto|bundled|cws> Extension build to load (default: auto, prefers bundled)
  --ext-dir=<path>        Explicit unpacked extension directory
  --skip-ai               Skip heavy ONNX WASM Smart AI scenario
  --ai-only               Run only the Smart AI ONNX WASM scenario
  --heap-diff             Capture V8 heap constructor diffs (baseline vs final)
  --headed                Run visible Chromium window instead of --headless=new
  --report=<path>         Write full JSON report to file
`);
      process.exit(0);
    }
  }
  return opts;
}

function resolveExtensionPath(opts) {
  if (opts.extDir) return opts.extDir;

  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  const slug = String(pkg.version)
    .replace(/\./g, '_')
    .replace(/[^a-zA-Z0-9_-]+/g, '-');
  const bundledDir = path.resolve('dist', `picalu-bundled-v${slug}`);
  const cwsDir = path.resolve('dist', `picalu-cws-v${slug}`);

  if (opts.mode === 'bundled') return bundledDir;
  if (opts.mode === 'cws') return cwsDir;
  if (fs.existsSync(path.join(bundledDir, 'manifest.json'))) return bundledDir;
  return cwsDir;
}

function hasBundledModels(extDir) {
  const modelsDir = path.join(extDir, 'models', 'onnx-community');
  return fs.existsSync(modelsDir) && fs.readdirSync(modelsDir).length > 0;
}

const METRIC_LABELS = {
  domNodes: 'DOM Nodes',
  jsEventListeners: 'JS Listeners',
  pageJsHeapBytes: 'Page JS Heap',
  swJsHeapBytes: 'SW JS Heap',
  offscreenJsHeapBytes: 'Offscreen JS',
  workerJsHeapBytes: 'AI Worker JS',
  chromeRssBytes: 'Chrome RSS',
};

function printScenarioReport(result) {
  const badge =
    result.status === 'LEAK'
      ? '[LEAK]'
      : result.status === 'WARN'
        ? '[WARN]'
        : '[PASS]';
  console.log(`\n${badge} ${result.name} — ${result.description}`);
  if (Object.keys(result.activityCounters || {}).length > 0) {
    console.log(`  Activity: ${JSON.stringify(result.activityCounters)}`);
  }
  console.log(
    '  ' +
      'Metric'.padEnd(15) +
      'Status'.padEnd(8) +
      'Baseline'.padEnd(12) +
      'Final'.padEnd(12) +
      'Net Delta'.padEnd(13) +
      'Slope/Cycle'.padEnd(14) +
      'Up Steps'
  );
  console.log('  ' + '-'.repeat(84));

  for (const [key, ev] of Object.entries(result.evaluations)) {
    const label = (METRIC_LABELS[key] || key).padEnd(15);
    const status = ev.status.padEnd(8);
    const base = formatMetricValue(key, ev.baseline).padEnd(12);
    const fin = formatMetricValue(key, ev.final).padEnd(12);
    const net = formatDelta(key, ev.netDelta).padEnd(13);
    const slope = `${formatDelta(key, ev.slopePerCycle)}/c`.padEnd(14);
    const up = ev.status === 'SKIP' ? 'n/a' : `${ev.monotonicIncreases}/${ev.intervals}`;
    console.log(`  ${label}${status}${base}${fin}${net}${slope}${up}`);
    if (ev.status === 'LEAK' || ev.status === 'WARN') {
      console.log(`    ↳ ${ev.reason}`);
    }
  }

  if (result.topHeapGrowth && result.topHeapGrowth.length > 0) {
    console.log('  Top Page Heap Constructor Growth (post-warmup baseline -> final):');
    for (const row of result.topHeapGrowth.slice(0, 6)) {
      console.log(
        `    - ${row.constructor}: count ${row.beforeCount} -> ${row.afterCount} (+${row.countDelta}), self +${(row.bytesDelta / 1024).toFixed(1)} KB`
      );
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const extensionPath = resolveExtensionPath(opts);
  const bundledModelsPresent = hasBundledModels(extensionPath);

  let selected = ALL_SCENARIOS.filter((s) => {
    if (opts.aiOnly) return s.requiresAi;
    if (opts.scenario !== 'all') return s.id === opts.scenario;
    return true;
  });

  if (selected.length === 0) {
    console.error(`Unknown scenario "${opts.scenario}". Available: ${ALL_SCENARIOS.map((s) => s.id).join(', ')}`);
    process.exit(1);
  }

  if (opts.skipAi) {
    selected = selected.filter((s) => !s.requiresAi);
  } else if (!bundledModelsPresent) {
    const skippedAi = selected.filter((s) => s.requiresAi);
    if (skippedAi.length > 0) {
      console.warn(
        `[memory-audit] Skipping Smart AI scenario (${skippedAi.map((s) => s.id).join(', ')}) because no bundled ONNX models were found in ${extensionPath}. Build bundled mode with models to enable it.`
      );
      selected = selected.filter((s) => !s.requiresAi);
    }
  }

  console.log(`[memory-audit] Extension: ${extensionPath}`);
  console.log(
    `[memory-audit] Scenarios (${selected.length}): ${selected.map((s) => s.id).join(', ')} | warmup=${opts.warmup}, cycles=${opts.cycles}, heapDiff=${opts.heapDiff}`
  );

  const startedAt = new Date().toISOString();
  const browserEnv = await launchExtensionBrowser({
    extensionPath,
    headless: !opts.headed,
  });

  const results = [];
  let mockNet = null;

  try {
    mockNet = await installMockYouTubeNetwork({
      context: browserEnv.context,
      inspector: browserEnv.inspector,
      extensionId: browserEnv.extensionId,
    });

    for (const scenario of selected) {
      console.log(`\n[memory-audit] Running scenario: ${scenario.id} ...`);
      const t0 = Date.now();
      const res = await scenario.run({
        ...browserEnv,
        mockNet,
        warmup: opts.warmup,
        cycles: opts.cycles,
        heapDiff: opts.heapDiff,
      });
      res.durationMs = Date.now() - t0;
      results.push(res);
      printScenarioReport(res);
    }
  } finally {
    if (mockNet) await mockNet.dispose().catch(() => {});
    await browserEnv.close();
  }

  const leakScenarios = results.filter((r) => r.status === 'LEAK');
  const warnScenarios = results.filter((r) => r.status === 'WARN');

  console.log('\n================================================================================');
  console.log(
    `Memory Audit Complete: ${results.length} scenario(s) | PASS=${results.length - leakScenarios.length - warnScenarios.length} | WARN=${warnScenarios.length} | LEAK=${leakScenarios.length}`
  );
  console.log('================================================================================');

  if (opts.reportPath) {
    fs.mkdirSync(path.dirname(opts.reportPath), { recursive: true });
    fs.writeFileSync(
      opts.reportPath,
      JSON.stringify(
        {
          startedAt,
          finishedAt: new Date().toISOString(),
          extensionPath,
          options: opts,
          summary: {
            total: results.length,
            leaks: leakScenarios.map((r) => r.name),
            warnings: warnScenarios.map((r) => r.name),
          },
          results,
        },
        null,
        2
      ),
      'utf8'
    );
    console.log(`[memory-audit] JSON report written to ${opts.reportPath}`);
  }

  if (leakScenarios.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[memory-audit] Fatal error:', err);
  process.exit(1);
});
