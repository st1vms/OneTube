import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Extracts GitHub Code Scanning alerts via the GitHub CLI (`gh`) and formats
 * them as Markdown or JSON for triage and remediation.
 *
 * Usage:
 *   npm run security:alerts
 *   node scripts/fetch-code-scanning-alerts.mjs --state=open --format=markdown
 *   node scripts/fetch-code-scanning-alerts.mjs --format=json --out=/tmp/alerts.json
 */

const VALID_STATES = new Set(['open', 'closed', 'dismissed', 'fixed', 'all']);
const VALID_FORMATS = new Set(['markdown', 'json']);
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SEVERITY_ORDER = ['critical', 'high', 'medium', 'warning', 'low', 'note', 'unknown'];

function printHelp() {
  console.log(`Usage: node scripts/fetch-code-scanning-alerts.mjs [options]

Options:
  --repo=<owner/repo>                  GitHub repository (defaults to git remote 'origin')
  --state=open|closed|dismissed|fixed|all
                                       Filter alerts by state (default: open)
  --ref=<git-ref>                      Optional git ref filter (e.g. refs/heads/main)
  --format=markdown|json               Output format (default: markdown)
  --out=<path>                         Write output to a file instead of stdout
  -h, --help                           Show this help message
`);
}

function getArgValue(args, prefix) {
  const match = args.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

function parseGitHubRepoFromRemote(remoteUrl) {
  const trimmed = remoteUrl.trim();
  if (!trimmed) {
    throw new Error('Git origin remote URL is empty.');
  }

  let repoPath = '';
  if (trimmed.startsWith('git@github.com:')) {
    repoPath = trimmed.slice('git@github.com:'.length);
  } else {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase() !== 'github.com') {
      throw new Error(`Unsupported git host "${parsed.hostname}"; pass --repo=<owner/repo> explicitly.`);
    }
    repoPath = parsed.pathname.startsWith('/') ? parsed.pathname.slice(1) : parsed.pathname;
  }

  if (repoPath.endsWith('.git')) {
    repoPath = repoPath.slice(0, -4);
  }
  if (repoPath.endsWith('/')) {
    repoPath = repoPath.slice(0, -1);
  }

  if (!REPO_PATTERN.test(repoPath)) {
    throw new Error(`Could not derive valid <owner/repo> from remote "${trimmed}". Pass --repo=<owner/repo>.`);
  }
  return repoPath;
}

function resolveRepo(repoArg) {
  if (repoArg !== undefined) {
    if (!REPO_PATTERN.test(repoArg)) {
      throw new Error(`Invalid --repo="${repoArg}". Expected format: owner/repo.`);
    }
    return repoArg;
  }

  const remoteUrl = execFileSync('git', ['remote', 'get-url', 'origin'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return parseGitHubRepoFromRemote(remoteUrl);
}

function normalizeSeverity(alert) {
  const raw =
    alert?.rule?.security_severity_level ??
    alert?.rule?.severity ??
    'unknown';
  const normalized = String(raw).toLowerCase();
  return SEVERITY_ORDER.includes(normalized) ? normalized : 'unknown';
}

function normalizeAlert(alert) {
  const instance = alert?.most_recent_instance ?? {};
  const location = instance?.location ?? {};
  return {
    number: Number(alert?.number ?? 0),
    state: String(alert?.state ?? 'unknown'),
    severity: normalizeSeverity(alert),
    ruleId: String(alert?.rule?.id ?? 'unknown'),
    ruleDescription: String(alert?.rule?.description ?? alert?.rule?.name ?? ''),
    tool: String(alert?.tool?.name ?? 'unknown'),
    file: String(location?.path ?? ''),
    startLine: Number(location?.start_line ?? 0),
    endLine: Number(location?.end_line ?? location?.start_line ?? 0),
    startColumn: Number(location?.start_column ?? 0),
    endColumn: Number(location?.end_column ?? 0),
    message: String(instance?.message?.text ?? ''),
    ref: String(instance?.ref ?? ''),
    htmlUrl: String(alert?.html_url ?? ''),
  };
}

function sortAlerts(alerts) {
  return [...alerts].sort((a, b) => {
    const sevDiff = SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity);
    if (sevDiff !== 0) return sevDiff;
    const fileDiff = a.file.localeCompare(b.file);
    if (fileDiff !== 0) return fileDiff;
    const lineDiff = a.startLine - b.startLine;
    if (lineDiff !== 0) return lineDiff;
    return a.number - b.number;
  });
}

function countBySeverity(alerts) {
  const counts = {};
  for (const level of SEVERITY_ORDER) {
    const count = alerts.filter((alert) => alert.severity === level).length;
    if (count > 0) {
      counts[level] = count;
    }
  }
  return counts;
}

function formatMarkdown(summary) {
  const lines = [
    `# Code Scanning Alerts — ${summary.repo}`,
    '',
    `- **State:** \`${summary.state}\``,
    `- **Ref:** ${summary.ref ? `\`${summary.ref}\`` : 'All refs'}`,
    `- **Fetched:** ${summary.fetchedAt}`,
    `- **Total alerts:** ${summary.total}`,
  ];

  const severityEntries = Object.entries(summary.bySeverity);
  if (severityEntries.length > 0) {
    const breakdown = severityEntries.map(([sev, count]) => `${sev}: ${count}`).join(', ');
    lines.push(`- **By severity:** ${breakdown}`);
  }
  lines.push('');

  if (summary.alerts.length === 0) {
    lines.push('No matching code scanning alerts found.');
    return `${lines.join('\n')}\n`;
  }

  for (const alert of summary.alerts) {
    const lineRange =
      alert.startLine > 0
        ? alert.endLine > alert.startLine
          ? `L${alert.startLine}-L${alert.endLine}`
          : `L${alert.startLine}`
        : 'unknown';
    const location = alert.file ? `${alert.file}:${lineRange}` : lineRange;
    lines.push(`## #${alert.number} [${alert.severity.toUpperCase()}] \`${alert.ruleId}\``);
    lines.push(`- **Location:** \`${location}\``);
    if (alert.ruleDescription) {
      lines.push(`- **Rule:** ${alert.ruleDescription}`);
    }
    if (alert.message) {
      lines.push(`- **Message:** ${alert.message}`);
    }
    lines.push(`- **Tool / State / Ref:** ${alert.tool} / ${alert.state}${alert.ref ? ` / \`${alert.ref}\`` : ''}`);
    if (alert.htmlUrl) {
      lines.push(`- **URL:** ${alert.htmlUrl}`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

function fetchAlerts(repo, state, ref) {
  const params = new URLSearchParams({ per_page: '100' });
  if (state !== 'all') {
    params.set('state', state);
  }
  if (ref) {
    params.set('ref', ref);
  }

  const endpoint = `/repos/${repo}/code-scanning/alerts?${params.toString()}`;
  let stdout = '';
  try {
    stdout = execFileSync('gh', ['api', '--paginate', '--slurp', endpoint], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error('GitHub CLI ("gh") is not installed or not in PATH.');
    }
    const stderrText = error?.stderr ? String(error.stderr).trim() : String(error?.message ?? error);
    throw new Error(
      `Failed to query GitHub Code Scanning API via "gh". Ensure you ran "gh auth login" with "repo" / "security_events" scope.\n${stderrText}`
    );
  }

  const parsed = stdout.trim() ? JSON.parse(stdout) : [];
  if (!Array.isArray(parsed)) {
    throw new Error('Unexpected response shape from gh api --slurp.');
  }
  return parsed.flat();
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    process.exit(0);
  }

  const state = getArgValue(args, '--state=') ?? 'open';
  if (!VALID_STATES.has(state)) {
    console.error(`Invalid --state="${state}". Choose from: ${[...VALID_STATES].join(', ')}`);
    process.exit(1);
  }

  const format = getArgValue(args, '--format=') ?? 'markdown';
  if (!VALID_FORMATS.has(format)) {
    console.error(`Invalid --format="${format}". Choose from: ${[...VALID_FORMATS].join(', ')}`);
    process.exit(1);
  }

  const ref = getArgValue(args, '--ref=');
  const outPath = getArgValue(args, '--out=');
  const repo = resolveRepo(getArgValue(args, '--repo='));

  const rawAlerts = fetchAlerts(repo, state, ref);
  const alerts = sortAlerts(rawAlerts.map(normalizeAlert));
  const summary = {
    repo,
    state,
    ref: ref ?? null,
    fetchedAt: new Date().toISOString(),
    total: alerts.length,
    bySeverity: countBySeverity(alerts),
    alerts,
  };

  const rendered =
    format === 'json' ? `${JSON.stringify(summary, null, 2)}\n` : formatMarkdown(summary);

  if (outPath) {
    const resolvedOut = path.resolve(outPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, rendered, 'utf8');
    console.log(`[security:alerts] Wrote ${summary.total} alert(s) to ${resolvedOut}`);
    return;
  }

  process.stdout.write(rendered);
}

try {
  main();
} catch (error) {
  console.error(`[security:alerts] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
