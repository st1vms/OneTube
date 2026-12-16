import { describe, expect, it } from 'vitest';
import {
  computeSandboxFingerprint,
  formatSandboxTimeoutMessage,
  hasAnyActiveRuleModality,
  isSandboxBundleCacheValid,
  resolveSandboxTimeoutMs,
  SANDBOX_FETCH_BLOCKED_CACHE_TTL_MS,
  SANDBOX_TIMEOUT_DEFAULT_MS,
  SANDBOX_TIMEOUT_WASM_MS,
} from '../../src/shared/sandbox';
import { createNewRule, findDuplicateRule, normalizeRuleKeywordsKey } from '../../src/shared/storage';

describe('Sandbox Helpers & Duplicate Topic Guards', () => {
  it('uses an extended 120s sandbox timeout on CPU/WASM and state-aware timeout messages', () => {
    expect(resolveSandboxTimeoutMs('wasm')).toBe(SANDBOX_TIMEOUT_WASM_MS);
    expect(resolveSandboxTimeoutMs('webgpu')).toBe(SANDBOX_TIMEOUT_DEFAULT_MS);
    expect(resolveSandboxTimeoutMs('keyword-only')).toBe(SANDBOX_TIMEOUT_DEFAULT_MS);

    expect(
      formatSandboxTimeoutMessage({ state: 'loading', activeBackend: 'wasm' })
    ).toContain('wait for Smart AI to finish loading');
    expect(
      formatSandboxTimeoutMessage({ state: 'downloading', activeBackend: 'keyword-only' })
    ).toContain('wait for Smart AI to finish loading');
    expect(
      formatSandboxTimeoutMessage({ state: 'ready', activeBackend: 'wasm' })
    ).toContain('CPU (WASM)');
    expect(
      formatSandboxTimeoutMessage({ state: 'ready', activeBackend: 'webgpu' })
    ).toBe('Evaluation timed out — please try again.');
  });

  it('detects when zero effective modalities remain active (including unavailable vision)', () => {
    expect(
      hasAnyActiveRuleModality(
        { text: false, category: false, description: false, visual: false, captions: false },
        true
      )
    ).toBe(false);
    expect(
      hasAnyActiveRuleModality(
        { text: false, category: false, description: false, visual: true, captions: false },
        false
      )
    ).toBe(false);
    expect(
      hasAnyActiveRuleModality(
        { text: false, category: false, description: false, visual: true, captions: false },
        true
      )
    ).toBe(true);
    expect(
      hasAnyActiveRuleModality(
        { text: false, category: true, description: false, visual: false, captions: false },
        false
      )
    ).toBe(true);
  });

  it('computes stable deterministic fingerprints for sandbox embedding cache keys', () => {
    const a = computeSandboxFingerprint(['pack', 'wasm', 'vid1', 'Title', 'Channel']);
    const b = computeSandboxFingerprint(['pack', 'wasm', 'vid1', 'Title', 'Channel']);
    const c = computeSandboxFingerprint(['pack', 'webgpu', 'vid1', 'Title', 'Channel']);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('detects duplicate rules by normalized keyword set and rule type while allowing self-edits', () => {
    const existingFilter = createNewRule({
      name: 'Exam',
      type: 'filter',
      keywords: ['exam', 'study tips'],
    });
    const existingHighlight = createNewRule({
      name: 'Jazz',
      type: 'highlighter',
      keywords: ['jazz'],
    });

    expect(normalizeRuleKeywordsKey([' Study Tips ', 'exam', 'EXAM'])).toBe(
      normalizeRuleKeywordsKey(['exam', 'study tips'])
    );

    // Same type + reordered/cased/duplicate keywords -> duplicate found
    expect(
      findDuplicateRule([existingFilter, existingHighlight], {
        type: 'filter',
        keywords: ['Study Tips', 'EXAM', 'exam'],
      })
    ).toBe(existingFilter);

    // Same keywords but opposite rule type (Hide vs Highlight) -> allowed
    expect(
      findDuplicateRule([existingFilter], {
        type: 'highlighter',
        keywords: ['exam', 'study tips'],
      })
    ).toBeNull();

    // Editing the same rule excludes its own ID
    expect(
      findDuplicateRule([existingFilter], {
        id: existingFilter.id,
        type: 'filter',
        keywords: ['exam', 'study tips'],
      })
    ).toBeNull();
  });

  it('invalidates cached fetch_blocked sandbox bundles after watch capture or 15s TTL while keeping fetched bundles cached', () => {
    const ttlMs = 300_000;
    const baseTime = 1_000_000;

    // Non-caption test reuses cached bundle for the full TTL
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + 120_000,
        ttlMs,
        includeCaptions: false,
        cachedIncludedCaptions: false,
        captionsStatus: undefined,
        hasPreCapturedWatchCaptions: false,
      })
    ).toBe(true);

    // Fetched captions remain valid across the full TTL
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + 120_000,
        ttlMs,
        includeCaptions: true,
        cachedIncludedCaptions: true,
        captionsStatus: 'fetched',
        hasPreCapturedWatchCaptions: true,
      })
    ).toBe(true);

    // Newly captured /watch captions invalidate an earlier fetch_blocked or no_tracks bundle immediately
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + 2_000,
        ttlMs,
        includeCaptions: true,
        cachedIncludedCaptions: true,
        captionsStatus: 'fetch_blocked',
        hasPreCapturedWatchCaptions: true,
      })
    ).toBe(false);
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + 2_000,
        ttlMs,
        includeCaptions: true,
        cachedIncludedCaptions: true,
        captionsStatus: 'no_tracks',
        hasPreCapturedWatchCaptions: true,
      })
    ).toBe(false);

    // fetch_blocked expires after 15s even without /watch capture
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + SANDBOX_FETCH_BLOCKED_CACHE_TTL_MS - 1,
        ttlMs,
        includeCaptions: true,
        cachedIncludedCaptions: true,
        captionsStatus: 'fetch_blocked',
        hasPreCapturedWatchCaptions: false,
      })
    ).toBe(true);
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + SANDBOX_FETCH_BLOCKED_CACHE_TTL_MS,
        ttlMs,
        includeCaptions: true,
        cachedIncludedCaptions: true,
        captionsStatus: 'fetch_blocked',
        hasPreCapturedWatchCaptions: false,
      })
    ).toBe(false);
  });
});
