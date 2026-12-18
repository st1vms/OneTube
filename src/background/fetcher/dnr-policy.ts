import { logFetcherDiag } from './fetcher-context';

let cachedInnertubeApiKey: string | null = null;
let cachedInnertubeClientVersion: string | null = null;
const DEFAULT_WEB_CLIENT_VERSION = '2.20250101.00.00';

export const YT_DNR_PLAYER_RULE_ID = 1001;
export const YT_DNR_TIMEDTEXT_RULE_ID = 1002;
export const YT_DNR_NEXT_RULE_ID = 1003;
export const YT_DNR_TRANSCRIPT_RULE_ID = 1004;
export const YT_DNR_RULE_IDS = [
  YT_DNR_PLAYER_RULE_ID,
  YT_DNR_TIMEDTEXT_RULE_ID,
  YT_DNR_NEXT_RULE_ID,
  YT_DNR_TRANSCRIPT_RULE_ID,
] as const;

let headerRuleInitPromise: Promise<void> | null = null;

/**
 * Remembers YouTube's live Innertube API key & WEB client version (bridged from ytcfg
 * in active YouTube tabs or extracted from /watch HTML) so Pass 2 /player and /next
 * requests match YouTube's live client config.
 */
export function setInnertubeClientConfig(config: {
  apiKey?: string | null;
  clientVersion?: string | null;
}): void {
  const key = config.apiKey?.trim();
  if (key && key.length >= 16 && key.length <= 128 && /^[A-Za-z0-9_-]+$/.test(key)) {
    cachedInnertubeApiKey = key;
  }
  const ver = config.clientVersion?.trim();
  if (ver && /^\d+\.\d{8}\.\d+\.\d+$/.test(ver)) {
    cachedInnertubeClientVersion = ver;
  }
}

export function getWebInnertubeClientVersion(): string {
  return cachedInnertubeClientVersion ?? DEFAULT_WEB_CLIENT_VERSION;
}

export function getWebInnertubeContext() {
  return {
    client: {
      clientName: 'WEB',
      clientVersion: getWebInnertubeClientVersion(),
      hl: 'en',
      gl: 'US',
    },
  };
}

export function buildInnertubeUrl(path: string, explicitApiKey?: string | null): string {
  const key = explicitApiKey?.trim() || cachedInnertubeApiKey;
  return key
    ? `https://www.youtube.com${path}?key=${encodeURIComponent(key)}&prettyPrint=false`
    : `https://www.youtube.com${path}?prettyPrint=false`;
}

export function resetHeaderRuleInitPromiseForTests(): void {
  headerRuleInitPromise = null;
}

/**
 * Chrome automatically attaches `Origin: chrome-extension://<id>` to POST fetches from
 * the extension service worker, which YouTube's Innertube endpoints reject with HTTP 403.
 * Register dynamic declarativeNetRequest header rules narrowed to ONLY the exact endpoints
 * Picalu uses (`player`, `next`, `get_transcript`, `timedtext`) and strictly scoped to our
 * own extension (`initiatorDomains: [chrome.runtime.id]`) so user tabs are never affected.
 */
export function ensureYouTubeInnertubeHeaderRule(): Promise<void> {
  if (headerRuleInitPromise) return headerRuleInitPromise;
  headerRuleInitPromise = (async () => {
    if (
      typeof chrome === 'undefined' ||
      !chrome.runtime?.id ||
      !chrome.declarativeNetRequest?.updateDynamicRules
    ) {
      return;
    }
    try {
      const extDomain = chrome.runtime.id;
      const resourceTypes = [
        chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
        chrome.declarativeNetRequest.ResourceType.OTHER,
      ];
      if (chrome.declarativeNetRequest.getDynamicRules) {
        const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
        const expectedFilters = new Map<number, string>([
          [YT_DNR_PLAYER_RULE_ID, '||www.youtube.com/youtubei/v1/player'],
          [YT_DNR_TIMEDTEXT_RULE_ID, '||www.youtube.com/api/timedtext'],
          [YT_DNR_NEXT_RULE_ID, '||www.youtube.com/youtubei/v1/next'],
          [YT_DNR_TRANSCRIPT_RULE_ID, '||www.youtube.com/youtubei/v1/get_transcript'],
        ]);
        const alreadyRegistered =
          expectedFilters.size === YT_DNR_RULE_IDS.length &&
          YT_DNR_RULE_IDS.every((id) => {
            const match = existingRules.find((r) => r.id === id);
            return Boolean(
              match &&
                match.condition?.urlFilter === expectedFilters.get(id) &&
                match.condition?.initiatorDomains?.includes(extDomain)
            );
          });
        if (alreadyRegistered) {
          return;
        }
      }
      const innertubeHeaders: chrome.declarativeNetRequest.ModifyHeaderInfo[] = [
        {
          header: 'origin',
          operation: chrome.declarativeNetRequest.HeaderOperation.SET,
          value: 'https://www.youtube.com',
        },
        {
          header: 'referer',
          operation: chrome.declarativeNetRequest.HeaderOperation.SET,
          value: 'https://www.youtube.com/',
        },
      ];
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: [...YT_DNR_RULE_IDS],
        addRules: [
          {
            id: YT_DNR_PLAYER_RULE_ID,
            priority: 1,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
              requestHeaders: innertubeHeaders,
            },
            condition: {
              urlFilter: '||www.youtube.com/youtubei/v1/player',
              initiatorDomains: [extDomain],
              resourceTypes,
            },
          },
          {
            id: YT_DNR_TIMEDTEXT_RULE_ID,
            priority: 1,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
              requestHeaders: [
                {
                  header: 'origin',
                  operation: chrome.declarativeNetRequest.HeaderOperation.REMOVE,
                },
                {
                  header: 'referer',
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: 'https://www.youtube.com/',
                },
              ],
            },
            condition: {
              urlFilter: '||www.youtube.com/api/timedtext',
              initiatorDomains: [extDomain],
              resourceTypes,
            },
          },
          {
            id: YT_DNR_NEXT_RULE_ID,
            priority: 1,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
              requestHeaders: innertubeHeaders,
            },
            condition: {
              urlFilter: '||www.youtube.com/youtubei/v1/next',
              initiatorDomains: [extDomain],
              resourceTypes,
            },
          },
          {
            id: YT_DNR_TRANSCRIPT_RULE_ID,
            priority: 1,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
              requestHeaders: innertubeHeaders,
            },
            condition: {
              urlFilter: '||www.youtube.com/youtubei/v1/get_transcript',
              initiatorDomains: [extDomain],
              resourceTypes,
            },
          },
        ],
      });
      logFetcherDiag(
        'network',
        'info',
        'dnr_rules_registered',
        'Registered scoped YouTube DNR header rules for player, next, get_transcript, and timedtext'
      );
    } catch (err) {
      headerRuleInitPromise = null;
      logFetcherDiag('network', 'error', 'dnr_rules_error', 'Failed registering YouTube DNR header rules', {
        error: err instanceof Error ? err : String(err),
      });
      console.warn('[ytai-fetcher] Failed registering YouTube DNR header rule:', err);
    }
  })();
  return headerRuleInitPromise;
}

/**
 * Unregisters all dynamic YouTube DNR header rules when Picalu is paused,
 * before first-run consent, or while Page-Data-Only mode is active.
 */
export async function removeYouTubeDnrRules(): Promise<void> {
  headerRuleInitPromise = null;
  if (
    typeof chrome === 'undefined' ||
    !chrome.declarativeNetRequest?.updateDynamicRules
  ) {
    return;
  }
  try {
    if (chrome.declarativeNetRequest.getDynamicRules) {
      const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
      const targetIds = new Set<number>(YT_DNR_RULE_IDS);
      if (!existingRules.some((r) => targetIds.has(r.id))) {
        return;
      }
    }
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [...YT_DNR_RULE_IDS],
    });
    logFetcherDiag(
      'network',
      'info',
      'dnr_rules_removed',
      'Unregistered dynamic YouTube DNR header rules'
    );
  } catch (err) {
    logFetcherDiag('network', 'warn', 'dnr_rules_remove_error', 'Failed removing YouTube DNR header rules', {
      error: err instanceof Error ? err : String(err),
    });
  }
}

export async function areYouTubeDnrRulesRegistered(): Promise<boolean | undefined> {
  if (typeof chrome === 'undefined' || !chrome.declarativeNetRequest?.getDynamicRules) {
    return undefined;
  }
  try {
    const rules = await chrome.declarativeNetRequest.getDynamicRules();
    const ids = new Set(rules.map((r) => r.id));
    return YT_DNR_RULE_IDS.every((id) => ids.has(id));
  } catch {
    return undefined;
  }
}
