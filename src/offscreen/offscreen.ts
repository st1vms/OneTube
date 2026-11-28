import { PORT_NAMES, type OffscreenToSwMessage, type SwToOffscreenMessage } from '../shared/messages';

const workerUrl = chrome.runtime.getURL('offscreen/inference.worker.js');
const worker = new Worker(workerUrl, { type: 'module' });

let port: chrome.runtime.Port | null = null;
let workerReady = false;

function connectToServiceWorker(): void {
  port = chrome.runtime.connect({ name: PORT_NAMES.OFFSCREEN });
  port.onMessage.addListener((msg: SwToOffscreenMessage) => {
    worker.postMessage(msg);
  });
  port.onDisconnect.addListener(() => {
    port = null;
    setTimeout(connectToServiceWorker, 500);
  });
  if (workerReady) {
    port.postMessage({ type: 'OFFSCREEN_READY' } satisfies OffscreenToSwMessage);
  }
}

worker.onmessage = (event: MessageEvent<OffscreenToSwMessage>) => {
  const msg = event.data;
  if (msg.type === 'OFFSCREEN_READY') {
    workerReady = true;
  }
  try {
    port?.postMessage(msg);
  } catch {
    // Reconnect handler will flush readiness on reconnect
  }
};

worker.onerror = (err) => {
  console.error('[ytai-offscreen] Inference worker error:', err);
};

connectToServiceWorker();

worker.postMessage({
  type: 'WORKER_BOOT',
  paths: {
    ortUrl: chrome.runtime.getURL('ort/'),
    modelsUrl: chrome.runtime.getURL('models/'),
    buildMetaUrl: chrome.runtime.getURL('build-meta.json'),
  },
});
