import { describe, expect, it } from 'vitest';
import {
  computeSandboxFingerprint,
  formatSandboxTimeoutMessage,
  hasAnyActiveRuleModality,
  resolveSandboxTimeoutMs,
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
});
