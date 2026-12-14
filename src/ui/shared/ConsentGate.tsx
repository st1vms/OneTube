import React from 'react';
import {
  NON_AFFILIATION_DISCLAIMER,
  PRIVACY_POLICY_URL,
  TERMS_OF_USE_URL,
} from '../../shared/legal';
import { APP_VERSION } from '../../shared/version';
import { UiIcon } from './Icons';

export interface ConsentGateProps {
  variant: 'full' | 'compact';
  buildMode?: 'cws' | 'bundled';
  busy?: boolean;
  onAgree: () => Promise<void> | void;
  onOpenFullScreen?: () => void;
}

export function ConsentGate({
  variant,
  buildMode = 'cws',
  busy = false,
  onAgree,
  onOpenFullScreen,
}: ConsentGateProps): React.JSX.Element {
  const isCompact = variant === 'compact';

  return (
    <div
      className={isCompact ? 'popup-root consent-popup' : 'consent-screen'}
      role="region"
      aria-labelledby="onevision-consent-title"
    >
      <div className={isCompact ? 'consent-card consent-card--compact' : 'consent-card'}>
        <div className="consent-header">
          <div className="consent-brand-row">
            <span className="consent-brand-icon" aria-hidden="true">
              <UiIcon name="shield-check" size={isCompact ? 16 : 20} />
            </span>
            <div>
              <h1 id="onevision-consent-title" className="consent-title">
                Welcome to OneVision
              </h1>
              <div className="muted" style={{ fontSize: isCompact ? 11.5 : 13 }}>
                Before OneVision processes any YouTube page, please review how it works.
              </div>
            </div>
            <span className="badge badge-neutral" style={{ marginLeft: 'auto', fontSize: 11 }}>
              v{APP_VERSION}
            </span>
          </div>
        </div>

        <ul className="consent-list">
          <li>
            <strong>Reads YouTube pages:</strong> When you browse <code>www.youtube.com</code>,
            OneVision reads video titles, channel names, descriptions, tags, categories, captions and
            transcripts, thumbnails, and—when watch-page visual filtering is enabled—downscaled
            video frames sampled in memory (never saved).
          </li>
          <li>
            <strong>Sends its own requests to YouTube:</strong> OneVision sends requests to{' '}
            <code>youtube.com</code> and <code>i.ytimg.com</code> to retrieve public video details,
            captions, and thumbnails. Some requests to <code>youtube.com</code> include your
            browser&apos;s YouTube cookies (thumbnail requests do not).{' '}
            {buildMode === 'bundled'
              ? 'This bundled build includes Smart AI models locally and does not connect to Hugging Face.'
              : 'If you later choose to download an optional Smart AI model pack, OneVision downloads public model files directly from Hugging Face.'}
          </li>
          <li>
            <strong>Keeps local history &amp; caches on your device:</strong> OneVision stores your
            rules, settings, cached embeddings, toggleable diagnostic logs, and a local{' '}
            <strong>Activity history</strong> of the videos it hides, highlights, or pauses inside
            your browser profile. You can view or clear them anytime, or uninstall OneVision to remove
            all stored data.
          </li>
          <li>
            <strong>Sends nothing to the developer:</strong> Keyword matching and AI analysis run on
            your device. OneVision has no developer servers, analytics, telemetry, or advertising, and
            sends nothing to the developer.
          </li>
        </ul>

        <div className="consent-links">
          <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
            Privacy Policy
          </a>
          <span className="muted" aria-hidden="true">
            ·
          </span>
          <a href={TERMS_OF_USE_URL} target="_blank" rel="noopener noreferrer">
            Terms of Use
          </a>
        </div>

        <div className="consent-actions">
          <button
            type="button"
            className={`btn btn-primary ${isCompact ? 'btn-sm' : ''}`}
            disabled={busy}
            onClick={() => void onAgree()}
          >
            <UiIcon name={busy ? 'loader' : 'check'} size={14} spin={busy} />
            <span>{busy ? 'Saving...' : 'Agree and continue'}</span>
          </button>
          {isCompact && onOpenFullScreen && (
            <button type="button" className="btn btn-sm" onClick={onOpenFullScreen}>
              <UiIcon name="layout-dashboard" size={13} />
              <span>Open full screen</span>
            </button>
          )}
        </div>

        <p className="consent-footnote muted">
          OneVision stays inactive and does not process YouTube pages until you select{' '}
          <strong>Agree and continue</strong>. By continuing, you agree to the OneVision Terms of Use
          and acknowledge the Privacy Policy. {NON_AFFILIATION_DISCLAIMER}
        </p>
      </div>
    </div>
  );
}
