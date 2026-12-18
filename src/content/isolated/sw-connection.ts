import {
  getContentLocale,
  setContentLocaleBundle,
  type ContentLocaleBundle,
} from '../../shared/i18n/content-runtime';
import { resolveLocalePreference, type LocalePreference } from '../../shared/i18n/locales';
import {
  PORT_NAMES,
  type ContentToSwMessage,
  type SwToContentMessage,
} from '../../shared/messages';
import type { VideoCardInput } from '../../shared/types';

export class SwPortConnection {
  private port: chrome.runtime.Port | null = null;
  private reconnectTimer: number | null = null;
  private contentLocaleSyncSeq = 0;

  constructor(private readonly onSwMessage: (msg: SwToContentMessage) => void) {}

  public hasPort(): boolean {
    return this.port !== null;
  }

  public clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  public scheduleReconnect(delayMs = 1000): void {
    if (this.reconnectTimer !== null) return;
    if (!chrome.runtime?.id) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  public connect(): void {
    if (this.port) return;
    if (!chrome.runtime?.id) return;
    this.clearReconnectTimer();
    try {
      const nextPort = chrome.runtime.connect({ name: PORT_NAMES.CONTENT });
      this.port = nextPort;
      nextPort.onMessage.addListener((msg: SwToContentMessage) => {
        this.onSwMessage(msg);
      });
      nextPort.onDisconnect.addListener(() => {
        // Guard against an older port's delayed disconnect clobbering a freshly reconnected port.
        // Leave idle/suspended MV3 ports closed until this tab becomes visible or sends a message,
        // preventing an endless 30s SW wake/sleep refresh loop.
        if (this.port === nextPort) {
          this.port = null;
        }
      });
    } catch {
      this.port = null;
      this.scheduleReconnect(1500);
    }
  }

  public forceReconnect(): void {
    const stalePort = this.port;
    this.port = null;
    try {
      stalePort?.disconnect();
    } catch {
      // Ignore already-disconnected port
    }
    this.connect();
  }

  public postToSw(msg: ContentToSwMessage): void {
    if (!this.port) {
      this.connect();
    }
    try {
      this.port?.postMessage(msg);
    } catch {
      this.port = null;
      this.connect();
      const reconnectedPort = this.port as chrome.runtime.Port | null;
      try {
        reconnectedPort?.postMessage(msg);
      } catch {
        // Extension context may have reloaded
      }
    }
  }

  public sendVideoBatch(videos: VideoCardInput[]): void {
    if (videos.length === 0) return;
    this.postToSw({
      type: 'EVALUATE_VIDEOS',
      requestId: crypto.randomUUID(),
      videos,
    });
  }

  public async syncContentLocale(
    preference: LocalePreference | undefined,
    onLocaleChanged: () => void
  ): Promise<void> {
    const target = resolveLocalePreference(preference);
    if (target === getContentLocale()) return;
    const seq = ++this.contentLocaleSyncSeq;
    if (target === 'en') {
      setContentLocaleBundle('en', null);
      onLocaleChanged();
      return;
    }
    try {
      if (typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function') {
        const resp = (await chrome.runtime.sendMessage({
          type: 'GET_CONTENT_LOCALE_BUNDLE',
          locale: target,
        })) as { locale?: string; bundle?: ContentLocaleBundle | null } | undefined;
        if (seq !== this.contentLocaleSyncSeq) return;
        if (resp && resp.bundle) {
          setContentLocaleBundle(target, resp.bundle);
          onLocaleChanged();
          return;
        }
      }
    } catch {
      // Fall back to English bundle if service worker is unavailable
    }
    if (seq === this.contentLocaleSyncSeq) {
      setContentLocaleBundle(target, null);
      onLocaleChanged();
    }
  }
}
