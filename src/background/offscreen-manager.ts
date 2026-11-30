const OFFSCREEN_DOCUMENT_PATH = 'offscreen/offscreen.html';

let creatingPromise: Promise<void> | null = null;

export async function hasOffscreenDocument(): Promise<boolean> {
  if (!chrome.runtime.getContexts) return false;
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)],
  });
  return contexts.length > 0;
}

export async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;

  if (creatingPromise) {
    return creatingPromise;
  }

  creatingPromise = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification:
        'Host YoutubeOne local WebGPU/WASM AI inference worker for YouTube filtering and highlighting.',
    })
    .catch((err) => {
      // Ignore race if another call created it simultaneously
      const msg = String(err?.message ?? err);
      if (!msg.includes('Only a single offscreen document')) {
        throw err;
      }
    })
    .finally(() => {
      creatingPromise = null;
    });

  return creatingPromise;
}

export async function recreateOffscreenDocument(): Promise<void> {
  try {
    if (await hasOffscreenDocument()) {
      await chrome.offscreen.closeDocument();
    }
  } catch {
    // Document may already be closed
  }
  await ensureOffscreenDocument();
}
