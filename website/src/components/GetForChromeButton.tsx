import React from 'react';
import { CHROME_WEB_STORE_URL } from '../data/site-content';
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
  if (CHROME_WEB_STORE_URL) {
    return (
      <a
        href={CHROME_WEB_STORE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        <ChromeIcon size={iconSize} />
        <span>Get for Chrome</span>
      </a>
    );
  }

  return (
    <button
      type="button"
      className={className}
      aria-disabled="true"
      title="Chrome Web Store link coming soon"
      onClick={(e) => e.preventDefault()}
    >
      <ChromeIcon size={iconSize} />
      <span>Get for Chrome</span>
    </button>
  );
}
