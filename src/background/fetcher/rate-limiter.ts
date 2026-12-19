import { logFetcherDiag } from './fetcher-context';

export type YouTubeRequestPriority = 'background' | 'user';

export interface YouTubeRequestLimiterConfig {
  lowTrafficMode: boolean;
  maxConcurrent: number;
  burst: number;
  refillPerSec: number;
  maxPerNavPerTab: number;
}

export interface YouTubeRateLimitState {
  backoffActive: boolean;
  backoffRemainingMs: number;
  lowTrafficMode: boolean;
  maxPerNavPerTab: number;
}

const BACKOFF_LADDER_MS = [60_000, 180_000, 600_000] as const;
const MAX_TRACKED_NAV_BUDGETS = 100;

function buildLimiterConfig(lowTrafficMode: boolean): YouTubeRequestLimiterConfig {
  return lowTrafficMode
    ? {
        lowTrafficMode: true,
        maxConcurrent: 1,
        burst: 2,
        refillPerSec: 1.5,
        maxPerNavPerTab: 18,
      }
    : {
        lowTrafficMode: false,
        maxConcurrent: 2,
        burst: 4,
        refillPerSec: 2,
        maxPerNavPerTab: 30,
      };
}

function parseRetryAfterMs(retryAfterHeader?: string | null): number | null {
  if (!retryAfterHeader) return null;
  const trimmed = retryAfterHeader.trim();
  if (!trimmed) return null;
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds > 0) {
    return Math.min(600_000, Math.max(5_000, Math.round(asSeconds * 1000)));
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    const delta = asDate - Date.now();
    if (delta > 0) return Math.min(600_000, Math.max(5_000, delta));
  }
  return null;
}

/**
 * Global polite rate limiter & circuit breaker for all background `www.youtube.com` calls.
 * Enforces:
 * - Global concurrency cap (1 in Low-Traffic, 2 in Standard)
 * - Token-bucket pacing (burst 2 @ 1.5 req/s in Low-Traffic; burst 4 @ 2 req/s in Standard)
 * - Per-navigation per-tab background request budget (18 in Low-Traffic, 30 in Standard)
 * - Immediate exponential backoff on first HTTP 429/503 (honoring `Retry-After`) or
 *   2 consecutive 401/403/`LOGIN_REQUIRED` responses (60s -> 180s -> 600s).
 */
export class YouTubeRequestLimiter {
  private config: YouTubeRequestLimiterConfig;
  private tokens: number;
  private lastRefillAt: number;
  private activeCount = 0;
  private waiters: Array<() => void> = [];
  private backoffUntil = 0;
  private backoffStep = 0;
  private consecutiveAuthBlocks = 0;
  private readonly navBudgetCounts = new Map<string, number>();
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(options?: {
    lowTrafficMode?: boolean;
    nowFn?: () => number;
    sleepFn?: (ms: number) => Promise<void>;
  }) {
    this.nowFn = options?.nowFn ?? (() => Date.now());
    this.sleepFn =
      options?.sleepFn ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))));
    this.config = buildLimiterConfig(options?.lowTrafficMode ?? true);
    this.tokens = this.config.burst;
    this.lastRefillAt = this.nowFn();
  }

  public configure(lowTrafficMode: boolean): void {
    const next = buildLimiterConfig(lowTrafficMode);
    this.config = next;
    this.tokens = Math.min(this.tokens, next.burst);
    this.drainWaiters();
  }

  public getConfig(): YouTubeRequestLimiterConfig {
    return { ...this.config };
  }

  public isBackoffActive(): boolean {
    return this.nowFn() < this.backoffUntil;
  }

  public getState(): YouTubeRateLimitState {
    const remaining = Math.max(0, this.backoffUntil - this.nowFn());
    return {
      backoffActive: remaining > 0,
      backoffRemainingMs: remaining,
      lowTrafficMode: this.config.lowTrafficMode,
      maxPerNavPerTab: this.config.maxPerNavPerTab,
    };
  }

  public getTabNavCount(tabBudgetKey: string): number {
    return this.navBudgetCounts.get(tabBudgetKey) ?? 0;
  }

  public resetTabBudget(tabId: number): void {
    const prefix = `${tabId}:`;
    for (const key of this.navBudgetCounts.keys()) {
      if (key.startsWith(prefix)) {
        this.navBudgetCounts.delete(key);
      }
    }
  }

  public resetAll(): void {
    this.tokens = this.config.burst;
    this.lastRefillAt = this.nowFn();
    this.activeCount = 0;
    this.backoffUntil = 0;
    this.backoffStep = 0;
    this.consecutiveAuthBlocks = 0;
    this.navBudgetCounts.clear();
    const pending = this.waiters.splice(0, this.waiters.length);
    for (const resolve of pending) resolve();
  }

  private refillTokens(): void {
    const now = this.nowFn();
    const elapsedSec = Math.max(0, (now - this.lastRefillAt) / 1000);
    if (elapsedSec > 0) {
      this.tokens = Math.min(
        this.config.burst,
        this.tokens + elapsedSec * this.config.refillPerSec
      );
      this.lastRefillAt = now;
    }
  }

  private drainWaiters(): void {
    while (this.activeCount < this.config.maxConcurrent && this.waiters.length > 0) {
      const next = this.waiters.shift();
      if (next) next();
    }
  }

  public recordSuccess(): void {
    this.consecutiveAuthBlocks = 0;
    this.backoffStep = 0;
  }

  public recordRateLimit(status: number, retryAfterHeader?: string | null): number {
    const ladderMs =
      BACKOFF_LADDER_MS[Math.min(this.backoffStep, BACKOFF_LADDER_MS.length - 1)];
    const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
    const durationMs = retryAfterMs ? Math.max(retryAfterMs, ladderMs) : ladderMs;
    this.backoffStep = Math.min(this.backoffStep + 1, BACKOFF_LADDER_MS.length - 1);
    this.backoffUntil = Math.max(this.backoffUntil, this.nowFn() + durationMs);
    logFetcherDiag(
      'network',
      'warn',
      'youtube_rate_limit_backoff',
      'YouTube returned rate-limit response; pausing background requests temporarily',
      {
        httpStatus: status,
        backoffMs: durationMs,
        backoffStep: this.backoffStep,
      }
    );
    return durationMs;
  }

  public recordAuthBlock(reason = 'auth_block'): number {
    this.consecutiveAuthBlocks++;
    if (this.consecutiveAuthBlocks < 2) {
      return 0;
    }
    const ladderMs =
      BACKOFF_LADDER_MS[Math.min(this.backoffStep, BACKOFF_LADDER_MS.length - 1)];
    this.backoffStep = Math.min(this.backoffStep + 1, BACKOFF_LADDER_MS.length - 1);
    this.backoffUntil = Math.max(this.backoffUntil, this.nowFn() + ladderMs);
    logFetcherDiag(
      'network',
      'warn',
      'youtube_auth_block_backoff',
      'Repeated YouTube 401/403/LOGIN_REQUIRED responses; pausing background requests temporarily',
      {
        reason,
        consecutiveBlocks: this.consecutiveAuthBlocks,
        backoffMs: ladderMs,
        backoffStep: this.backoffStep,
      }
    );
    return ladderMs;
  }

  public async run<T>(
    options: { priority?: YouTubeRequestPriority; tabBudgetKey?: string },
    fn: () => Promise<T>
  ): Promise<{ ok: true; value: T } | { ok: false; reason: 'backoff_active' | 'budget_exhausted' }> {
    const priority = options.priority ?? 'background';
    if (priority === 'background') {
      if (this.isBackoffActive()) {
        return { ok: false, reason: 'backoff_active' };
      }
      if (options.tabBudgetKey) {
        const currentCount = this.navBudgetCounts.get(options.tabBudgetKey) ?? 0;
        if (currentCount >= this.config.maxPerNavPerTab) {
          return { ok: false, reason: 'budget_exhausted' };
        }
        if (
          this.navBudgetCounts.size >= MAX_TRACKED_NAV_BUDGETS &&
          !this.navBudgetCounts.has(options.tabBudgetKey)
        ) {
          const oldest = this.navBudgetCounts.keys().next().value;
          if (oldest) this.navBudgetCounts.delete(oldest);
        }
        this.navBudgetCounts.set(options.tabBudgetKey, currentCount + 1);
      }

      while (this.activeCount >= this.config.maxConcurrent) {
        await new Promise<void>((resolve) => {
          this.waiters.push(resolve);
        });
      }
      this.activeCount++;
      try {
        // Re-check backoff after waiting in queue
        if (this.isBackoffActive()) {
          return { ok: false, reason: 'backoff_active' };
        }
        this.refillTokens();
        if (this.tokens < 1) {
          const waitMs = Math.ceil(((1 - this.tokens) / this.config.refillPerSec) * 1000);
          await this.sleepFn(waitMs);
          this.refillTokens();
          if (this.isBackoffActive()) {
            return { ok: false, reason: 'backoff_active' };
          }
        }
        this.tokens = Math.max(0, this.tokens - 1);
        const value = await fn();
        return { ok: true, value };
      } finally {
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.drainWaiters();
      }
    }

    const value = await fn();
    return { ok: true, value };
  }
}

export const youtubeRequestLimiter = new YouTubeRequestLimiter({ lowTrafficMode: true });

export function configureYouTubeRequestLimiter(options: { lowTrafficMode: boolean }): void {
  youtubeRequestLimiter.configure(options.lowTrafficMode);
}

export function getYouTubeRateLimitState(): YouTubeRateLimitState {
  return youtubeRequestLimiter.getState();
}

export function resetTabNavigationBudget(tabId: number): void {
  youtubeRequestLimiter.resetTabBudget(tabId);
}

export function resetYouTubeRequestLimiterForTests(): void {
  youtubeRequestLimiter.resetAll();
}
