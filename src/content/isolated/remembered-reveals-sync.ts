import {
  cloneRememberedReveals,
  isVideoRememberedForRule,
  normalizeRememberedReveals,
} from '../../shared/storage';
import type { RememberedRevealsByRule } from '../../shared/types';

const PENDING_OP_TTL_MS = 10_000;

interface PendingRememberOp {
  ruleId: string;
  videoId: string;
  ts: number;
  createdAt: number;
}

interface PendingForgetOp {
  ruleId: string;
  videoId: string;
  createdAt: number;
}

export interface ClearedRememberedEntry {
  ruleId: string;
  videoId: string;
}

/**
 * Reconciles optimistic local reveal/forget clicks with authoritative `chrome.storage.local`
 * snapshots (`storage.local.get`, `storage.onChanged`, SW `init` handshakes, BFCache restores).
 *
 * Prevents an earlier write's `storage.onChanged` event from clobbering a newer in-flight reveal
 * or falsely emitting `clearedRuleIds` for another rule whose write hasn't flushed yet.
 */
export class RememberedRevealsSyncState {
  private persisted: RememberedRevealsByRule = {};
  private readonly pendingRemembered = new Map<string, PendingRememberOp>();
  private readonly pendingForgotten = new Map<string, PendingForgetOp>();

  private pruneExpiredPending(now: number): void {
    for (const [key, op] of this.pendingRemembered) {
      if (now - op.createdAt > PENDING_OP_TTL_MS) {
        this.pendingRemembered.delete(key);
      }
    }
    for (const [key, op] of this.pendingForgotten) {
      if (now - op.createdAt > PENDING_OP_TTL_MS) {
        this.pendingForgotten.delete(key);
      }
    }
  }

  public getEffective(): RememberedRevealsByRule {
    return this.composeEffective();
  }

  private composeEffective(now = Date.now()): RememberedRevealsByRule {
    this.pruneExpiredPending(now);
    const merged = cloneRememberedReveals(this.persisted);
    for (const op of this.pendingRemembered.values()) {
      if (!Object.prototype.hasOwnProperty.call(merged, op.ruleId)) {
        merged[op.ruleId] = {};
      }
      merged[op.ruleId][op.videoId] = op.ts;
    }
    for (const op of this.pendingForgotten.values()) {
      const bucket = Object.prototype.hasOwnProperty.call(merged, op.ruleId)
        ? merged[op.ruleId]
        : undefined;
      if (!bucket) continue;
      delete bucket[op.videoId];
      if (Object.keys(bucket).length === 0) {
        delete merged[op.ruleId];
      }
    }
    return merged;
  }

  public recordLocalRemember(
    videoIds: readonly string[],
    ruleIds: readonly string[],
    now = Date.now()
  ): RememberedRevealsByRule {
    for (const ruleId of ruleIds) {
      for (const videoId of videoIds) {
        const key = `${ruleId}\u0000${videoId}`;
        this.pendingForgotten.delete(key);
        this.pendingRemembered.set(key, { ruleId, videoId, ts: now, createdAt: now });
      }
    }
    return this.composeEffective(now);
  }

  public recordLocalForget(
    videoIds: readonly string[],
    ruleIds?: readonly string[],
    now = Date.now()
  ): RememberedRevealsByRule {
    const targetRules = ruleIds
      ? [...new Set(ruleIds)]
      : [
          ...new Set([
            ...Object.keys(this.persisted),
            ...[...this.pendingRemembered.values()].map((op) => op.ruleId),
          ]),
        ];
    for (const ruleId of targetRules) {
      for (const videoId of videoIds) {
        const key = `${ruleId}\u0000${videoId}`;
        this.pendingRemembered.delete(key);
        this.pendingForgotten.set(key, { ruleId, videoId, createdAt: now });
      }
    }
    return this.composeEffective(now);
  }

  public applyRulesFilter(
    enabledRememberRuleIds: ReadonlySet<string>,
    disabledRememberRuleIds: readonly string[]
  ): { effective: RememberedRevealsByRule; clearedRuleIds: string[] } {
    const clearedSet = new Set(disabledRememberRuleIds);
    for (const ruleId of Object.keys(this.persisted)) {
      if (!enabledRememberRuleIds.has(ruleId)) {
        delete this.persisted[ruleId];
        clearedSet.add(ruleId);
      }
    }
    for (const [key, op] of [...this.pendingRemembered]) {
      if (!enabledRememberRuleIds.has(op.ruleId)) {
        this.pendingRemembered.delete(key);
        clearedSet.add(op.ruleId);
      }
    }
    for (const [key, op] of [...this.pendingForgotten]) {
      if (!enabledRememberRuleIds.has(op.ruleId)) {
        this.pendingForgotten.delete(key);
      }
    }
    return {
      effective: this.composeEffective(),
      clearedRuleIds: [...clearedSet],
    };
  }

  public applyPersistedSnapshot(
    rawSnapshot: unknown,
    opts?: {
      rawPreviousPersisted?: unknown;
      enabledRememberRuleIds?: ReadonlySet<string>;
      now?: number;
    }
  ): {
    effective: RememberedRevealsByRule;
    clearedRuleIds: string[];
    clearedEntries: ClearedRememberedEntry[];
  } {
    const now = opts?.now ?? Date.now();
    this.pruneExpiredPending(now);
    const prevPersisted =
      opts?.rawPreviousPersisted !== undefined
        ? normalizeRememberedReveals(opts.rawPreviousPersisted)
        : this.persisted;
    const nextPersisted = normalizeRememberedReveals(rawSnapshot);
    this.persisted = nextPersisted;

    for (const [key, op] of [...this.pendingRemembered]) {
      if (opts?.enabledRememberRuleIds && !opts.enabledRememberRuleIds.has(op.ruleId)) {
        this.pendingRemembered.delete(key);
        continue;
      }
      if (isVideoRememberedForRule(nextPersisted, op.videoId, op.ruleId)) {
        this.pendingRemembered.delete(key);
      }
    }
    for (const [key, op] of [...this.pendingForgotten]) {
      if (!isVideoRememberedForRule(nextPersisted, op.videoId, op.ruleId)) {
        this.pendingForgotten.delete(key);
      }
    }

    const clearedRuleIds: string[] = [];
    const clearedEntries: ClearedRememberedEntry[] = [];
    for (const [prevRuleId, prevBucket] of Object.entries(prevPersisted)) {
      if (!Object.prototype.hasOwnProperty.call(nextPersisted, prevRuleId)) {
        let hasPendingRemember = false;
        for (const op of this.pendingRemembered.values()) {
          if (op.ruleId === prevRuleId) {
            hasPendingRemember = true;
            break;
          }
        }
        if (!hasPendingRemember) {
          clearedRuleIds.push(prevRuleId);
          continue;
        }
      }
      const nextBucket = Object.prototype.hasOwnProperty.call(nextPersisted, prevRuleId)
        ? nextPersisted[prevRuleId]
        : undefined;
      for (const prevVideoId of Object.keys(prevBucket)) {
        if (nextBucket && Object.prototype.hasOwnProperty.call(nextBucket, prevVideoId)) {
          continue;
        }
        if (!this.pendingRemembered.has(`${prevRuleId}\u0000${prevVideoId}`)) {
          clearedEntries.push({ ruleId: prevRuleId, videoId: prevVideoId });
        }
      }
    }

    return {
      effective: this.composeEffective(now),
      clearedRuleIds,
      clearedEntries,
    };
  }
}
