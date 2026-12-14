import { describe, expect, it } from 'vitest';
import {
  getActionIconDescriptor,
  isEvaluationPausedForModelState,
  isModelBusyState,
  resolveActionIconMode,
} from '../../src/shared/model-lifecycle';

describe('Model Lifecycle & Toolbar Icon State', () => {
  it('marks downloading, loading, and deleting as busy when AI is active', () => {
    expect(isModelBusyState('loading', true)).toBe(true);
    expect(isModelBusyState('downloading', true)).toBe(true);
    expect(isModelBusyState('deleting', true)).toBe(true);
    expect(isModelBusyState('deleting', false)).toBe(true);

    expect(isModelBusyState('loading', false)).toBe(false);
    expect(isModelBusyState('downloading', false)).toBe(false);
    expect(isModelBusyState('ready', true)).toBe(false);
    expect(isModelBusyState('not_downloaded', true)).toBe(false);
    expect(isModelBusyState('paused', true)).toBe(false);
    expect(isModelBusyState('error', true)).toBe(false);
    expect(isModelBusyState('uninitialized', true)).toBe(false);
  });

  it('pauses all video/Shorts evaluation (even keyword matching) while Smart AI is downloading, loading, or initializing', () => {
    for (const state of ['uninitialized', 'downloading', 'loading', 'deleting'] as const) {
      expect(isEvaluationPausedForModelState({ state, aiEnabled: true })).toBe(true);
    }
    expect(
      isEvaluationPausedForModelState({ state: 'ready', aiEnabled: true, initSyncPending: true })
    ).toBe(true);

    for (const state of ['ready', 'not_downloaded', 'paused', 'error'] as const) {
      expect(isEvaluationPausedForModelState({ state, aiEnabled: true })).toBe(false);
    }

    expect(isEvaluationPausedForModelState({ state: 'uninitialized', aiEnabled: false })).toBe(false);
    expect(isEvaluationPausedForModelState({ state: 'ready', aiEnabled: false })).toBe(false);
    expect(isEvaluationPausedForModelState({ state: 'deleting', aiEnabled: false })).toBe(true);
  });

  it('resolves toolbar icon modes with disabled taking precedence over busy and active', () => {
    expect(
      resolveActionIconMode({ masterEnabled: false, aiEnabled: true, modelState: 'loading' })
    ).toBe('disabled');
    expect(
      resolveActionIconMode({ masterEnabled: false, aiEnabled: true, modelState: 'downloading' })
    ).toBe('disabled');
    expect(
      resolveActionIconMode({ masterEnabled: false, aiEnabled: true, modelState: 'ready' })
    ).toBe('disabled');

    expect(
      resolveActionIconMode({ masterEnabled: true, aiEnabled: true, modelState: 'loading' })
    ).toBe('busy');
    expect(
      resolveActionIconMode({ masterEnabled: true, aiEnabled: true, modelState: 'downloading' })
    ).toBe('busy');
    expect(
      resolveActionIconMode({ masterEnabled: true, aiEnabled: false, modelState: 'deleting' })
    ).toBe('busy');

    expect(
      resolveActionIconMode({ masterEnabled: true, aiEnabled: true, modelState: 'ready' })
    ).toBe('active');
    expect(
      resolveActionIconMode({ masterEnabled: true, aiEnabled: false, modelState: 'loading' })
    ).toBe('active');
    expect(
      resolveActionIconMode({ masterEnabled: true, aiEnabled: true, modelState: 'not_downloaded' })
    ).toBe('active');

    const disabledDesc = getActionIconDescriptor('disabled');
    expect(disabledDesc.path[16]).toBe('/icons/icon_disabled16.png');
    expect(disabledDesc.path[48]).toBe('/icons/icon_disabled48.png');
    expect(disabledDesc.path[128]).toBe('/icons/icon_disabled128.png');
    expect(disabledDesc.title).toContain('Paused');

    const busyLoading = getActionIconDescriptor('busy', 'loading');
    expect(busyLoading.path[16]).toBe('/icons/icon_busy16.png');
    expect(busyLoading.path[48]).toBe('/icons/icon_busy48.png');
    expect(busyLoading.path[128]).toBe('/icons/icon_busy128.png');
    expect(busyLoading.title).toContain('Loading');

    const busyDownloading = getActionIconDescriptor('busy', 'downloading');
    expect(busyDownloading.path[32]).toBe('/icons/icon_busy32.png');
    expect(busyDownloading.title).toContain('Downloading');

    const activeDesc = getActionIconDescriptor('active', 'ready');
    expect(activeDesc.path[16]).toBe('/icons/icon16.png');
    expect(activeDesc.path[128]).toBe('/icons/icon128.png');
    expect(activeDesc.title).toBe('OneVision');

    // Before first-run consent is accepted, the toolbar icon stays inactive with a setup prompt
    expect(
      resolveActionIconMode({
        consentAccepted: false,
        masterEnabled: true,
        aiEnabled: true,
        modelState: 'ready',
      })
    ).toBe('disabled');
    const unconsentedDesc = getActionIconDescriptor('disabled', 'ready', false);
    expect(unconsentedDesc.path[16]).toBe('/icons/icon_disabled16.png');
    expect(unconsentedDesc.title).toContain('privacy notice');
  });
});
