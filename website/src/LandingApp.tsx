import React from 'react';
import { APP_VERSION } from './data/site-content';
import { FeaturesBento } from './components/FeaturesBento';
import { Footer } from './components/Footer';
import { HeroSection } from './components/HeroSection';
import { InstallSection } from './components/InstallSection';
import { InteractiveSimulator } from './components/InteractiveSimulator';
import { Navbar } from './components/Navbar';
import { PrivacySection } from './components/PrivacySection';
import { SmartAiShowcase } from './components/SmartAiShowcase';

export interface LandingAppProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  version?: string;
}

export function LandingApp({
  theme,
  onToggleTheme,
  version = APP_VERSION,
}: LandingAppProps): React.JSX.Element {
  return (
    <>
      <a href="#main-content" className="skip-link">
        Skip to content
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
