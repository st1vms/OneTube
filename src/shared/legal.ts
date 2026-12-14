import type { ExtensionSettings } from './types';

export const REPO_URL = 'https://github.com/st1vms/OneVision';
export const ISSUES_URL = 'https://github.com/st1vms/OneVision/issues';
export const PRIVACY_POLICY_URL = 'https://github.com/st1vms/OneVision/blob/main/PRIVACY_POLICY.md';
export const TERMS_OF_USE_URL = 'https://github.com/st1vms/OneVision/blob/main/TERMS_OF_USE.md';
export const GEMMA_TERMS_URL = 'https://ai.google.dev/gemma/terms';
export const GEMMA_PROHIBITED_USE_URL = 'https://ai.google.dev/gemma/prohibited_use_policy';

export const CURRENT_CONSENT_VERSION = 1;

export const NON_AFFILIATION_DISCLAIMER =
  'OneVision is an independent extension and is not affiliated with, endorsed by, or sponsored by Google LLC or YouTube. YouTube is a trademark of Google LLC.';

export const GEMMA_REQUIRED_NOTICE =
  'Gemma is provided under and subject to the Gemma Terms of Use found at ai.google.dev/gemma/terms';

/**
 * Fail-closed check for whether the user has accepted the first-run disclosure
 * before OneVision is permitted to read YouTube pages or send extension requests.
 */
export function hasAcceptedConsent(
  settings: Partial<Pick<ExtensionSettings, 'consentAccepted' | 'consentVersion'>> | null | undefined
): boolean {
  if (!settings || settings.consentAccepted !== true) return false;
  if (
    typeof settings.consentVersion === 'number' &&
    settings.consentVersion < CURRENT_CONSENT_VERSION
  ) {
    return false;
  }
  return true;
}

export function createConsentAcceptedPatch(
  now = Date.now()
): Pick<ExtensionSettings, 'consentAccepted' | 'consentAcceptedAt' | 'consentVersion'> {
  return {
    consentAccepted: true,
    consentAcceptedAt: now,
    consentVersion: CURRENT_CONSENT_VERSION,
  };
}
