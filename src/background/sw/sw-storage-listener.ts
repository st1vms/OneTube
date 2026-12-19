import { computeEffectiveRuleSetHash } from '../../shared/builtin-rules';
import { hasAcceptedConsent } from '../../shared/legal';
import { getModelPack } from '../../shared/model-catalog';
import {
  getRememberedRevealsSerialized,
  normalizeRules,
  pruneRememberedRevealsToRules,
  STORAGE_KEYS,
} from '../../shared/storage';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../../shared/types';
import {
  applyModelStatusUpdate,
  bootOffscreen,
  sendToOffscreen,
} from './sw-offscreen-bridge';
import { broadcastToAllTabs } from './sw-ports';
import {
  clearAllPass2Queue,
  clearAllSwCardProgress,
  getEffectiveActiveRules,
  isEvaluationPausedForModelLoad,
  resetAllTabStats,
  swState,
} from './sw-state';
import {
  loadInitialState,
  swDiag,
  syncActionIcon,
  syncYouTubeRequestPolicy,
} from './sw-telemetry';

export async function handleStorageChanged(
  changes: { [key: string]: chrome.storage.StorageChange },
  areaName: string
): Promise<void> {
  if (areaName !== 'local') return;
  if (!changes[STORAGE_KEYS.RULES] && !changes[STORAGE_KEYS.SETTINGS]) return;

  await loadInitialState();

  let rulesChanged = false;
  let ruleHashChanged = false;
  let anySettingsChanged = false;
  let modelSettingsChanged = false;
  let engineConfigChanged = false;
  let masterToggled = false;
  let consentNewlyAccepted = false;

  if (changes[STORAGE_KEYS.RULES]) {
    const prevHash = swState.currentRuleSetHash;
    swState.cachedRules = normalizeRules(changes[STORAGE_KEYS.RULES].newValue);
    swState.currentRuleSetHash = computeEffectiveRuleSetHash(
      swState.cachedRules,
      swState.cachedSettings
    );
    rulesChanged = true;
    ruleHashChanged = swState.currentRuleSetHash !== prevHash;
    const prunedRuleIds = await pruneRememberedRevealsToRules(swState.cachedRules);
    if (prunedRuleIds.length > 0) {
      swDiag.log(
        'settings',
        'info',
        'remembered_reveals_cleared',
        'Cleared remembered revealed video cache for updated rules',
        {
          clearedRuleCount: prunedRuleIds.length,
          ruleIds: prunedRuleIds,
        }
      );
    }
    swDiag.log('settings', 'info', 'rules_updated', 'Active ruleset updated', {
      ruleCount: swState.cachedRules.length,
      enabledRuleCount: swState.cachedRules.filter((r) => r.enabled).length,
      filterCount: swState.cachedRules.filter((r) => r.enabled && r.type === 'filter').length,
      highlighterCount: swState.cachedRules.filter((r) => r.enabled && r.type === 'highlighter').length,
      rememberRevealedRuleCount: swState.cachedRules.filter(
        (r) => r.type === 'filter' && r.rememberRevealed === true
      ).length,
      ruleSetHash: swState.currentRuleSetHash,
    });
  }
  if (changes[STORAGE_KEYS.SETTINGS]) {
    const prevConsent = hasAcceptedConsent(swState.cachedSettings);
    const prevPack = swState.cachedSettings.modelPack;
    const prevBackend = swState.cachedSettings.backendPreference;
    const prevAi = swState.cachedSettings.aiEnabled;
    const prevMaster = swState.cachedSettings.masterEnabled;
    const prevHideShortsAds = swState.cachedSettings.hideShortsAds;
    const prevHideNsfwContent = swState.cachedSettings.hideNsfwContent;
    const prevPageDataOnly = swState.cachedSettings.pageDataOnlyMode;
    const prevLowTraffic = swState.cachedSettings.lowTrafficMode;
    const prevDiag = swState.cachedSettings.diagnosticLoggingEnabled;
    swState.cachedSettings = {
      ...DEFAULT_SETTINGS,
      ...((changes[STORAGE_KEYS.SETTINGS].newValue as Partial<ExtensionSettings>) ?? {}),
    };
    const nextConsent = hasAcceptedConsent(swState.cachedSettings);
    consentNewlyAccepted = !prevConsent && nextConsent;
    swDiag.setEnabled(nextConsent && (swState.cachedSettings.diagnosticLoggingEnabled ?? true));
    anySettingsChanged = true;
    const builtInEngineToggled = swState.cachedSettings.hideNsfwContent !== prevHideNsfwContent;
    const requestModeToggled =
      swState.cachedSettings.pageDataOnlyMode !== prevPageDataOnly ||
      swState.cachedSettings.lowTrafficMode !== prevLowTraffic;
    if (builtInEngineToggled) {
      swState.currentRuleSetHash = computeEffectiveRuleSetHash(
        swState.cachedRules,
        swState.cachedSettings
      );
      rulesChanged = true;
      ruleHashChanged = true;
    }
    masterToggled =
      consentNewlyAccepted ||
      swState.cachedSettings.masterEnabled !== prevMaster ||
      swState.cachedSettings.hideShortsAds !== prevHideShortsAds ||
      builtInEngineToggled ||
      requestModeToggled;
    engineConfigChanged =
      swState.cachedSettings.modelPack !== prevPack ||
      swState.cachedSettings.backendPreference !== prevBackend ||
      swState.cachedSettings.aiEnabled !== prevAi;
    modelSettingsChanged =
      engineConfigChanged ||
      swState.cachedSettings.diagnosticLoggingEnabled !== prevDiag;
    syncYouTubeRequestPolicy();
    if (swState.cachedSettings.pageDataOnlyMode) {
      swState.pass2MetaQueue.length = 0;
      swState.pass2AttrQueue.length = 0;
      swState.pass2CaptionQueue.length = 0;
    } else if (swState.cachedSettings.lowTrafficMode) {
      swState.pass2AttrQueue.length = 0;
    }
    if (nextConsent) {
      swDiag.log('settings', 'info', 'settings_updated', 'Extension settings updated', {
        consentAccepted: nextConsent,
        masterEnabled: swState.cachedSettings.masterEnabled,
        hideShortsAds: swState.cachedSettings.hideShortsAds,
        hideNsfwContent: swState.cachedSettings.hideNsfwContent,
        pageDataOnlyMode: swState.cachedSettings.pageDataOnlyMode,
        lowTrafficMode: swState.cachedSettings.lowTrafficMode,
        aiEnabled: swState.cachedSettings.aiEnabled,
        modelPack: swState.cachedSettings.modelPack,
        backendPreference: swState.cachedSettings.backendPreference,
        diagnosticLoggingEnabled: swState.cachedSettings.diagnosticLoggingEnabled,
        watchSampleFps: swState.cachedSettings.watchSampleFps,
        advancedMode: swState.cachedSettings.advancedMode,
      });
    }
  }

  if (rulesChanged || anySettingsChanged) {
    const consented = hasAcceptedConsent(swState.cachedSettings);
    if (!consented) {
      syncYouTubeRequestPolicy();
      syncActionIcon();
      broadcastToAllTabs({
        type: 'RULES_OR_SETTINGS_UPDATED',
        rules: [],
        settings: swState.cachedSettings,
        ruleSetHash: '',
        reason: 'settings_changed',
        modelLoading: false,
      });
      return;
    }
    if (consentNewlyAccepted) {
      syncYouTubeRequestPolicy();
      void bootOffscreen(false);
    }
    if (anySettingsChanged) {
      if (!swState.cachedSettings.aiEnabled) {
        swState.modelInitSyncPending = false;
      }
      if (engineConfigChanged && swState.cachedSettings.aiEnabled) {
        swState.modelInitSyncPending = true;
        swState.tabsPausedForModelBusy = true;
        const targetPack = getModelPack(swState.cachedSettings.modelPack);
        const isBundledPack =
          swState.currentModelStatus.bundledModels.includes(targetPack.textRepoId) &&
          (!targetPack.visionRepoId ||
            swState.currentModelStatus.bundledModels.includes(targetPack.visionRepoId));
        const isAlreadyCached =
          isBundledPack ||
          Boolean(swState.currentModelStatus.cachedPacks?.includes(swState.cachedSettings.modelPack));
        if (isAlreadyCached) {
          applyModelStatusUpdate(
            {
              ...swState.currentModelStatus,
              state: 'loading',
              modelPack: swState.cachedSettings.modelPack,
              modelId: targetPack.repoId,
              activeBackend: 'keyword-only',
              visionReady: false,
              downloadProgress: 2,
              downloadFile: `Loading ${targetPack.label}...`,
              loadPhase: 'initializing_text',
              warning: undefined,
              error: undefined,
            },
            { suppressBroadcast: true }
          );
        } else {
          syncActionIcon();
          clearAllSwCardProgress();
          clearAllPass2Queue();
          sendToOffscreen({ type: 'CANCEL_ALL_VIDEO_JOBS' });
        }
      } else {
        syncActionIcon();
      }
    }
    const effectiveRules = getEffectiveActiveRules();
    // Reset per-tab counters when effective rules or masterEnabled change so counts recount cleanly
    if (ruleHashChanged || masterToggled) {
      resetAllTabStats();
      clearAllSwCardProgress();
      clearAllPass2Queue();
    }
    // Always sync Offscreen worker BEFORE telling tabs to re-evaluate!
    if (rulesChanged) {
      if (swState.offscreenPort && swState.offscreenReady) {
        swState.lastOffscreenRuleSetHash = swState.currentRuleSetHash;
        if (ruleHashChanged) {
          sendToOffscreen({ type: 'CANCEL_ALL_VIDEO_JOBS' });
        }
        sendToOffscreen({
          type: 'UPDATE_RULES',
          rules: effectiveRules,
          ruleSetHash: swState.currentRuleSetHash,
        });
      } else if (ruleHashChanged) {
        // Purge stale queued jobs so a pre-boot queue never cancels newly scheduled jobs
        for (let i = swState.pendingOffscreenQueue.length - 1; i >= 0; i--) {
          const t = swState.pendingOffscreenQueue[i].type;
          if (
            t === 'CANCEL_ALL_VIDEO_JOBS' ||
            t === 'UPDATE_RULES' ||
            t === 'EVALUATE_VIDEO_JOB' ||
            t === 'EVALUATE_VIDEO_VISUAL_JOB' ||
            t === 'EVALUATE_VIDEO_CAPTIONS_JOB'
          ) {
            swState.pendingOffscreenQueue.splice(i, 1);
          }
        }
        swState.lastOffscreenRuleSetHash = '';
        if (effectiveRules.some((r) => r.enabled)) {
          void bootOffscreen(false);
        }
      }
    }
    if (modelSettingsChanged) {
      sendToOffscreen({
        type: 'UPDATE_SETTINGS',
        settings: swState.cachedSettings,
      });
    }
    const pausedForModel = isEvaluationPausedForModelLoad();
    if (!pausedForModel) {
      swState.tabsPausedForModelBusy = false;
    }
    const rememberedReveals = rulesChanged ? await getRememberedRevealsSerialized() : undefined;
    broadcastToAllTabs({
      type: 'RULES_OR_SETTINGS_UPDATED',
      rules: effectiveRules,
      settings: swState.cachedSettings,
      ruleSetHash: swState.currentRuleSetHash,
      reason: pausedForModel ? 'model_loading' : rulesChanged ? 'rules_changed' : 'settings_changed',
      modelLoading: pausedForModel,
      ...(rememberedReveals ? { rememberedReveals } : {}),
    });
  }
}
