import React from 'react';
import { CHROME_WEB_STORE_URL } from '../data/site-content';
import { useWebsiteI18n } from '../useWebsiteI18n';
import { ChromeIcon } from './Icons';

export interface GetForChromeButtonProps {
  className?: string;
  iconSize?: number;
}

/**
 * Shared "Get for Chrome" CTA button. Renders a non-navigating button until
 * CHROME_WEB_STORE_URL is configured.
 */
export function GetForChromeButton({
  className = 'btn btn-primary',
  iconSize = 17,
}: GetForChromeButtonProps): React.JSX.Element {
  const { t } = useWebsiteI18n();
  const label = t('cta.getForChrome');

  if (CHROME_WEB_STORE_URL) {
    return (
      <a
        href={CHROME_WEB_STORE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        <ChromeIcon size={iconSize} />
        <span>{label}</span>
      </a>
    );
  }

  return (
    <button
      type="button"
      className={className}
      aria-disabled="true"
      title={t('cta.comingSoonTitle')}
      onClick={(e) => e.preventDefault()}
    >
      <ChromeIcon size={iconSize} />
      <span>{label}</span>
    </button>
  );
}
