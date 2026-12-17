import { isChannelModalityEnabled, type ActiveBackend, type ModelStatus, type Rule } from './types';

export const SANDBOX_TIMEOUT_WASM_MS = 120_000;
export const SANDBOX_TIMEOUT_DEFAULT_MS = 60_000;
export const SANDBOX_FETCH_BLOCKED_CACHE_TTL_MS = 15_000;

/**
 * Returns whether a cached Sandbox video bundle entry is still valid to reuse.
 * Invalidates early if `/watch` has newly captured captions or a `'fetch_blocked'`
 * entry is older than 15s so retries can pick up live player captions.
 */
export function isSandboxBundleCacheValid(params: {
  cachedAt: number;
  now: number;
  ttlMs: number;
  includeCaptions: boolean;
  cachedIncludedCaptions: boolean;
  captionsStatus?: 'fetched' | 'no_tracks' | 'fetch_blocked';
  hasPreCapturedWatchCaptions: boolean;
}): boolean {
  if (params.now - params.cachedAt >= params.ttlMs) return false;
  if (!params.includeCaptions) return true;
  if (!params.cachedIncludedCaptions) return false;
  if (params.hasPreCapturedWatchCaptions && params.captionsStatus !== 'fetched') return false;
  if (
    params.captionsStatus === 'fetch_blocked' &&
    params.now - params.cachedAt >= SANDBOX_FETCH_BLOCKED_CACHE_TTL_MS
  ) {
    return false;
  }
  return true;
}

/**
 * Returns the service-worker timeout budget for a Live Rule Sandbox evaluation.
 * CPU (WASM) evaluations on multi-chunk transcripts/keyframes get a 120s budget,
 * whereas GPU/keyword evaluations use 60s.
 */
export function resolveSandboxTimeoutMs(activeBackend?: ActiveBackend | null): number {
  return activeBackend === 'wasm' ? SANDBOX_TIMEOUT_WASM_MS : SANDBOX_TIMEOUT_DEFAULT_MS;
}

/**
 * Formats an accurate, state-aware error message when a Live Rule Sandbox
 * evaluation exceeds its timeout budget.
 */
export function formatSandboxTimeoutMessage(
  modelStatus: Pick<ModelStatus, 'state' | 'activeBackend'>
): string {
  if (modelStatus.state === 'loading' || modelStatus.state === 'downloading') {
    return 'Evaluation timed out — wait for Smart AI to finish loading and try again.';
  }
  if (modelStatus.activeBackend === 'wasm') {
    return 'Evaluation timed out while running on CPU (WASM) — wait for the test to finish or toggle off Captions/Thumbnails for faster previews.';
  }
  return 'Evaluation timed out — please try again.';
}

/**
 * Returns true if at least one rule modality is effectively active
 * (treating Thumbnails as inactive whenever visual Smart AI is unavailable).
 */
export function hasAnyActiveRuleModality(
  modalities: Rule['modalities'],
  visionAvailable: boolean
): boolean {
  return Boolean(
    modalities.text ||
      isChannelModalityEnabled(modalities) ||
      modalities.category !== false ||
      modalities.description !== false ||
      (visionAvailable && modalities.visual) ||
      modalities.captions
  );
}

/**
 * Computes a fast deterministic fingerprint string for sandbox content caching
 * inside the inference worker so rapid chip/threshold toggles reuse embeddings.
 */
export function computeSandboxFingerprint(parts: readonly (string | number | boolean | undefined)[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const part of parts) {
    const str = part === undefined ? '' : String(part);
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= code + i;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    h1 ^= 0xff;
    h1 = Math.imul(h1, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}
