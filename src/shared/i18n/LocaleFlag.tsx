import React, { useId } from 'react';
import type { SupportedLocale } from './locales';

export interface LocaleFlagProps {
  locale: SupportedLocale;
  width?: number;
  height?: number;
  className?: string;
}

function renderFlagArtwork(locale: SupportedLocale): React.ReactNode {
  switch (locale) {
    case 'en':
      return (
        <>
          <rect width="24" height="18" fill="#B22234" />
          <rect y="2" width="24" height="1.5" fill="#FFF" />
          <rect y="5" width="24" height="1.5" fill="#FFF" />
          <rect y="8" width="24" height="1.5" fill="#FFF" />
          <rect y="11" width="24" height="1.5" fill="#FFF" />
          <rect y="14" width="24" height="1.5" fill="#FFF" />
          <rect width="10.5" height="9.5" fill="#3C3B6E" />
          <circle cx="2.5" cy="2.5" r="0.6" fill="#FFF" />
          <circle cx="5.2" cy="2.5" r="0.6" fill="#FFF" />
          <circle cx="8" cy="2.5" r="0.6" fill="#FFF" />
          <circle cx="3.8" cy="4.8" r="0.6" fill="#FFF" />
          <circle cx="6.6" cy="4.8" r="0.6" fill="#FFF" />
          <circle cx="2.5" cy="7.1" r="0.6" fill="#FFF" />
          <circle cx="5.2" cy="7.1" r="0.6" fill="#FFF" />
          <circle cx="8" cy="7.1" r="0.6" fill="#FFF" />
        </>
      );
    case 'es':
      return (
        <>
          <rect width="24" height="18" fill="#AA151B" />
          <rect y="4.5" width="24" height="9" fill="#F1BF00" />
          <circle cx="7" cy="9" r="1.8" fill="#AA151B" />
        </>
      );
    case 'pt-BR':
      return (
        <>
          <rect width="24" height="18" fill="#009B3A" />
          <polygon points="12,2.5 21.5,9 12,15.5 2.5,9" fill="#FEDF00" />
          <circle cx="12" cy="9" r="3.2" fill="#002776" />
          <path d="M9.1 8.4 C11 7.6 13.2 8.2 14.9 9.7" stroke="#FFF" strokeWidth="0.9" fill="none" />
        </>
      );
    case 'pt-PT':
      return (
        <>
          <rect width="9.5" height="18" fill="#006600" />
          <rect x="9.5" width="14.5" height="18" fill="#FF0000" />
          <circle cx="9.5" cy="9" r="3.1" fill="#FFCC00" />
          <circle cx="9.5" cy="9" r="1.7" fill="#FFF" />
        </>
      );
    case 'fr':
      return (
        <>
          <rect width="8" height="18" fill="#002654" />
          <rect x="8" width="8" height="18" fill="#FFFFFF" />
          <rect x="16" width="8" height="18" fill="#ED2939" />
        </>
      );
    case 'de':
      return (
        <>
          <rect width="24" height="6" fill="#000000" />
          <rect y="6" width="24" height="6" fill="#DD0000" />
          <rect y="12" width="24" height="6" fill="#FFCE00" />
        </>
      );
    case 'it':
      return (
        <>
          <rect width="8" height="18" fill="#009246" />
          <rect x="8" width="8" height="18" fill="#FFFFFF" />
          <rect x="16" width="8" height="18" fill="#CE2B37" />
        </>
      );
    case 'nl':
      return (
        <>
          <rect width="24" height="6" fill="#AE1C28" />
          <rect y="6" width="24" height="6" fill="#FFFFFF" />
          <rect y="12" width="24" height="6" fill="#21468B" />
        </>
      );
    case 'pl':
      return (
        <>
          <rect width="24" height="9" fill="#FFFFFF" />
          <rect y="9" width="24" height="9" fill="#DC143C" />
        </>
      );
    case 'tr':
      return (
        <>
          <rect width="24" height="18" fill="#E30A17" />
          <circle cx="9.8" cy="9" r="4.1" fill="#FFF" />
          <circle cx="10.9" cy="9" r="3.3" fill="#E30A17" />
          <polygon points="15.8,7.4 16.3,8.9 17.8,8.9 16.6,9.8 17.1,11.2 15.8,10.3 14.5,11.2 15,9.8 13.8,8.9 15.3,8.9" fill="#FFF" />
        </>
      );
    case 'ru':
      return (
        <>
          <rect width="24" height="6" fill="#FFFFFF" />
          <rect y="6" width="24" height="6" fill="#0039A6" />
          <rect y="12" width="24" height="6" fill="#D52B1E" />
        </>
      );
    case 'uk':
      return (
        <>
          <rect width="24" height="9" fill="#0057B7" />
          <rect y="9" width="24" height="9" fill="#FFD700" />
        </>
      );
    case 'ja':
      return (
        <>
          <rect width="24" height="18" fill="#FFFFFF" />
          <circle cx="12" cy="9" r="4.5" fill="#BC002D" />
        </>
      );
    case 'ko':
      return (
        <>
          <rect width="24" height="18" fill="#FFFFFF" />
          <path d="M12,5.2 A3.8,3.8 0 0,1 12,12.8 A1.9,1.9 0 0,1 12,9 A1.9,1.9 0 0,0 12,5.2 Z" fill="#CD2E3A" />
          <path d="M12,12.8 A3.8,3.8 0 0,1 12,5.2 A1.9,1.9 0 0,1 12,9 A1.9,1.9 0 0,0 12,12.8 Z" fill="#0047A0" />
          <line x1="4" y1="5.5" x2="6.5" y2="3" stroke="#111" strokeWidth="1.2" />
          <line x1="17.5" y1="3" x2="20" y2="5.5" stroke="#111" strokeWidth="1.2" />
          <line x1="4" y1="12.5" x2="6.5" y2="15" stroke="#111" strokeWidth="1.2" />
          <line x1="17.5" y1="15" x2="20" y2="12.5" stroke="#111" strokeWidth="1.2" />
        </>
      );
    case 'zh-CN':
      return (
        <>
          <rect width="24" height="18" fill="#DE2910" />
          <polygon points="5.2,2.8 5.9,4.9 8.1,4.9 6.3,6.2 7,8.3 5.2,7 3.4,8.3 4.1,6.2 2.3,4.9 4.5,4.9" fill="#FFDE00" />
          <circle cx="9.6" cy="2.6" r="0.7" fill="#FFDE00" />
          <circle cx="11.1" cy="4.2" r="0.7" fill="#FFDE00" />
          <circle cx="11.1" cy="6.4" r="0.7" fill="#FFDE00" />
          <circle cx="9.6" cy="8" r="0.7" fill="#FFDE00" />
        </>
      );
    case 'zh-TW':
      return (
        <>
          <rect width="24" height="18" fill="#FE0000" />
          <rect width="12" height="9" fill="#000095" />
          <circle cx="6" cy="4.5" r="2.2" fill="#FFFFFF" />
          <circle cx="6" cy="4.5" r="1.4" fill="#000095" />
          <circle cx="6" cy="4.5" r="1.0" fill="#FFFFFF" />
        </>
      );
    case 'vi':
      return (
        <>
          <rect width="24" height="18" fill="#DA251D" />
          <polygon points="12,3.8 13.3,7.6 17.3,7.6 14.1,10 15.3,13.8 12,11.5 8.7,13.8 9.9,10 6.7,7.6 10.7,7.6" fill="#FFFF00" />
        </>
      );
    case 'id':
      return (
        <>
          <rect width="24" height="9" fill="#FF0000" />
          <rect y="9" width="24" height="9" fill="#FFFFFF" />
        </>
      );
    case 'hi':
      return (
        <>
          <rect width="24" height="6" fill="#FF9933" />
          <rect y="6" width="24" height="6" fill="#FFFFFF" />
          <rect y="12" width="24" height="6" fill="#138808" />
          <circle cx="12" cy="9" r="2.1" fill="none" stroke="#000080" strokeWidth="0.9" />
          <circle cx="12" cy="9" r="0.6" fill="#000080" />
        </>
      );
    case 'ar':
      return (
        <>
          <rect width="24" height="18" fill="#006C35" />
          <rect x="6" y="7" width="12" height="1.8" rx="0.8" fill="#FFFFFF" />
          <rect x="7" y="10.5" width="10" height="1.2" rx="0.6" fill="#FFFFFF" />
        </>
      );
    case 'he':
      return (
        <>
          <rect width="24" height="18" fill="#FFFFFF" />
          <rect y="2.2" width="24" height="2.4" fill="#0038B8" />
          <rect y="13.4" width="24" height="2.4" fill="#0038B8" />
          <polygon points="12,5.6 14.8,10.6 9.2,10.6" fill="none" stroke="#0038B8" strokeWidth="0.9" />
          <polygon points="12,12.4 14.8,7.4 9.2,7.4" fill="none" stroke="#0038B8" strokeWidth="0.9" />
        </>
      );
  }
}

export function LocaleFlag({
  locale,
  width = 18,
  height = 13,
  className = '',
}: LocaleFlagProps): React.JSX.Element {
  const clipId = useId();
  return (
    <svg
      viewBox="0 0 24 18"
      width={width}
      height={height}
      aria-hidden="true"
      data-ui-icon={`flag-${locale}`}
      className={`locale-flag ${className}`.trim()}
    >
      <defs>
        <clipPath id={clipId}>
          <rect width="24" height="18" rx="2.5" ry="2.5" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>{renderFlagArtwork(locale)}</g>
      <rect
        x="0.5"
        y="0.5"
        width="23"
        height="17"
        rx="2"
        ry="2"
        fill="none"
        stroke="rgba(148, 163, 184, 0.35)"
        strokeWidth="1"
      />
    </svg>
  );
}
