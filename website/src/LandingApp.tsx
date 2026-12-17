import React, { useState } from 'react';
import { I18nProvider } from '../../src/shared/i18n/react';
import { SITE_LANG_STORAGE_KEY, SupportedLocale } from '../../src/shared/i18n/locales';
import { APP_VERSION } from './data/site-content';
import { FeaturesBento } from './components/FeaturesBento';
import { Footer } from './components/Footer';
import { HeroSection } from './components/HeroSection';
import { InstallSection } from './components/InstallSection';
import { InteractiveSimulator } from './components/InteractiveSimulator';
import { Navbar } from './components/Navbar';
import { PrivacySection } from './components/PrivacySection';
import { SmartAiShowcase } from './components/SmartAiShowcase';
import { detectInitialSiteLocale } from './useSiteLocale';
import { useWebsiteI18n } from './useWebsiteI18n';

const WEBSITE_NAMESPACES = ['common', 'website'] as const;

export interface LandingAppProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  version?: string;
  locale?: SupportedLocale;
}

function LandingContent({
  theme,
  onToggleTheme,
  version,
}: Omit<LandingAppProps, 'locale'>): React.JSX.Element {
  const { t } = useWebsiteI18n();

  return (
    <>
      <a href="#main-content" className="skip-link">
        {t('skipToContent')}
      </a>

      <Navbar theme={theme} onToggleTheme={onToggleTheme} variant="landing" version={version} />

      <main id="main-content">
        <HeroSection />
        <InteractiveSimulator />
        <FeaturesBento />
        <SmartAiShowcase />
        <PrivacySection />
        <InstallSection />
      </main>

      <Footer />
    </>
  );
}

export function LandingApp({
  theme,
  onToggleTheme,
  version = APP_VERSION,
  locale: forcedLocale,
}: LandingAppProps): React.JSX.Element {
  const [siteLocale, setSiteLocale] = useState<SupportedLocale>(() =>
    detectInitialSiteLocale(forcedLocale)
  );

  return (
    <I18nProvider
      namespaces={WEBSITE_NAMESPACES}
      preference={forcedLocale ?? siteLocale}
      forcedLocale={forcedLocale}
      storageKey={SITE_LANG_STORAGE_KEY}
      applyToDocument={true}
      onPreferenceChange={(nextPref) => {
        if (nextPref !== 'auto') {
          setSiteLocale(nextPref);
        }
      }}
    >
      <LandingContent theme={theme} onToggleTheme={onToggleTheme} version={version} />
    </I18nProvider>
  );
}
