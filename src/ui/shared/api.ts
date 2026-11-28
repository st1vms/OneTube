import type {
  OffscreenToSwMessage,
  UiLogsResponse,
  UiRequestMessage,
  UiSnapshotResponse,
} from '../../shared/messages';
import type { ModelPackId, Rule } from '../../shared/types';

function sendUiMessage<T>(msg: UiRequestMessage): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>;
}

export function fetchUiSnapshot(): Promise<UiSnapshotResponse> {
  return sendUiMessage<UiSnapshotResponse>({ type: 'UI_GET_SNAPSHOT' });
}

export function fetchActivityLogs(limit = 300): Promise<UiLogsResponse> {
  return sendUiMessage<UiLogsResponse>({ type: 'UI_GET_LOGS', limit });
}

export function requestClearLogs(): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_CLEAR_LOGS' });
}

export function requestClearEmbeddings(): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_CLEAR_EMBEDDINGS' });
}

export function requestDownloadModelPack(modelPack: ModelPackId): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_DOWNLOAD_MODELS', modelPack });
}

export function requestClearModelCache(): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_CLEAR_MODEL_CACHE' });
}

export function requestTestRule(
  rule: Rule,
  sampleText: string,
  sampleImageBase64?: string
): Promise<Extract<OffscreenToSwMessage, { type: 'TEST_RULE_RESULT' }>> {
  return sendUiMessage({
    type: 'UI_TEST_RULE',
    rule,
    sampleText,
    sampleImageBase64,
  });
}

export function openDashboardTab(): void {
  if (chrome.runtime.openOptionsPage) {
    void chrome.runtime.openOptionsPage();
  } else {
    window.open(chrome.runtime.getURL('ui/dashboard/index.html'), '_blank');
  }
}
