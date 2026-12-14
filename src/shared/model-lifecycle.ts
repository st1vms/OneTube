import type { ModelStatus } from './types';

export type ActionIconMode = 'active' | 'busy' | 'disabled';

export interface ActionIconDescriptor {
  path: Record<16 | 32 | 48 | 128, string>;
  title: string;
}

const ACTIVE_ICON_PATHS: Record<16 | 32 | 48 | 128, string> = {
  16: '/icons/icon16.png',
  32: '/icons/icon32.png',
  48: '/icons/icon48.png',
  128: '/icons/icon128.png',
};

const BUSY_ICON_PATHS: Record<16 | 32 | 48 | 128, string> = {
  16: '/icons/icon_busy16.png',
  32: '/icons/icon_busy32.png',
  48: '/icons/icon_busy48.png',
  128: '/icons/icon_busy128.png',
};

const DISABLED_ICON_PATHS: Record<16 | 32 | 48 | 128, string> = {
  16: '/icons/icon_disabled16.png',
  32: '/icons/icon_disabled32.png',
  48: '/icons/icon_disabled48.png',
  128: '/icons/icon_disabled128.png',
};

/**
 * Returns true while Smart AI is downloading, initializing, or clearing its cache.
 */
export function isModelBusyState(state: ModelStatus['state'], aiEnabled: boolean): boolean {
  if (state === 'deleting') return true;
  if (!aiEnabled) return false;
  return state === 'loading' || state === 'downloading';
}

/**
 * Returns true when extension video/Shorts/Watch evaluation must wait so no partial
 * keyword-only or half-loaded checks run before Smart AI finishes loading or downloading.
 */
export function isEvaluationPausedForModelState(opts: {
  state: ModelStatus['state'];
  aiEnabled: boolean;
  initSyncPending?: boolean;
}): boolean {
  if (opts.state === 'deleting') return true;
  if (!opts.aiEnabled) return false;
  return (
    Boolean(opts.initSyncPending) ||
    opts.state === 'loading' ||
    opts.state === 'downloading' ||
    opts.state === 'uninitialized'
  );
}

/**
 * Resolves the toolbar icon mode with `disabled` taking precedence over `busy` and `active`.
 */
export function resolveActionIconMode(opts: {
  masterEnabled: boolean;
  aiEnabled: boolean;
  modelState: ModelStatus['state'];
  consentAccepted?: boolean;
}): ActionIconMode {
  if (opts.consentAccepted === false) return 'disabled';
  if (!opts.masterEnabled) return 'disabled';
  if (isModelBusyState(opts.modelState, opts.aiEnabled)) return 'busy';
  return 'active';
}

/**
 * Returns the Chrome `chrome.action` icon paths and tooltip title for a resolved icon mode.
 */
export function getActionIconDescriptor(
  mode: ActionIconMode,
  modelState?: ModelStatus['state'],
  consentAccepted = true
): ActionIconDescriptor {
  if (mode === 'disabled') {
    return {
      path: DISABLED_ICON_PATHS,
      title: consentAccepted ? 'OneVision (Paused)' : 'OneVision — Review privacy notice to start',
    };
  }
  if (mode === 'busy') {
    const title =
      modelState === 'downloading'
        ? 'OneVision — Downloading Smart AI…'
        : modelState === 'deleting'
          ? 'OneVision — Clearing Smart AI cache…'
          : 'OneVision — Loading Smart AI…';
    return {
      path: BUSY_ICON_PATHS,
      title,
    };
  }
  return {
    path: ACTIVE_ICON_PATHS,
    title: 'OneVision',
  };
}
