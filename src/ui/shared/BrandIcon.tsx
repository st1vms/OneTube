import React from 'react';
import { getActionIconDescriptor, resolveActionIconMode } from '../../shared/model-lifecycle';
import type { ModelStatus } from '../../shared/types';

export interface BrandIconProps {
  masterEnabled: boolean;
  aiEnabled: boolean;
  modelState: ModelStatus['state'];
  size?: number;
  className?: string;
}

function resolveExtensionAssetUrl(assetPath: string): string {
  const normalized = assetPath.replace(/^\/+/, '');
  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function') {
    return chrome.runtime.getURL(normalized);
  }
  return `/${normalized}`;
}

/**
 * Renders the state-aware OneVision extension icon (active, busy, or disabled)
 * matching the toolbar action icon state.
 */
export function BrandIcon({
  masterEnabled,
  aiEnabled,
  modelState,
  size = 22,
  className = '',
}: BrandIconProps): React.JSX.Element {
  const mode = resolveActionIconMode({
    masterEnabled,
    aiEnabled,
    modelState,
    consentAccepted: true,
  });
  const descriptor = getActionIconDescriptor(mode, modelState, true);
  const src = resolveExtensionAssetUrl(descriptor.path[48]);
  const classes = ['brand-icon', className].filter(Boolean).join(' ');

  return (
    <img
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      title={descriptor.title}
      className={classes}
      data-brand-icon-mode={mode}
    />
  );
}
