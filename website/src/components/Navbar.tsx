import React, { useState } from 'react';
import { APP_VERSION, DISCORD_URL, LOCAL_PRIVACY_PAGE_HREF, REPO_URL } from '../data/site-content';
import { GetForChromeButton } from './GetForChromeButton';
import { DiscordIcon, GitHubIcon, MenuIcon, MoonIcon, SunIcon } from './Icons';

export interface NavbarProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  variant?: 'landing' | 'privacy';
  version?: string;
}

export function Navbar({
  theme,
  onToggleTheme,
  variant = 'landing',
  version = APP_VERSION,
}: NavbarProps): React.JSX.Element {
  const [mobileOpen, setMobileOpen] = useState(false);

  const prefix = variant === 'privacy' ? './index.html' : '';

  return (
    <header className="navbar">
      <div className="container navbar-inner">
        <a href="./" className="brand-link" aria-label="Picalu Home">
          <img
            src="./assets/icon128.png"
            alt="Picalu logo"
            className="brand-logo"
            width={34}
            height={34}
          />
          <span>Picalu</span>
          <span className="version-pill">v{version}</span>
        </a>

        <nav className="nav-links" aria-label="Primary navigation">
          <a href={`${prefix}#demo`} className="nav-link">
            Live Demo
          </a>
          <a href={`${prefix}#features`} className="nav-link">
            Features
          </a>
          <a href={`${prefix}#ai`} className="nav-link">
            Smart AI
          </a>
          <a href={`${prefix}#privacy`} className="nav-link">
            Privacy
          </a>
          <a href={`${prefix}#install`} className="nav-link">
            Install
          </a>
          <a
            href={LOCAL_PRIVACY_PAGE_HREF}
            className={`nav-link${variant === 'privacy' ? ' nav-link-active' : ''}`}
          >
            Privacy Policy
          </a>
        </nav>

        <div className="nav-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {theme === 'dark' ? <SunIcon size={18} /> : <MoonIcon size={18} />}
          </button>

          <GetForChromeButton className="btn btn-primary btn-sm nav-desktop-cta" iconSize={15} />

          <a
            href={DISCORD_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm nav-desktop-cta"
          >
            <DiscordIcon size={16} />
            <span>Discord</span>
          </a>

          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm nav-desktop-cta"
          >
            <GitHubIcon size={16} />
            <span>GitHub</span>
          </a>

          <button
            type="button"
            className="icon-btn mobile-menu-btn"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-expanded={mobileOpen}
            aria-label="Toggle navigation menu"
          >
            <MenuIcon size={18} />
          </button>
        </div>
      </div>

      <div className={`mobile-drawer${mobileOpen ? ' open' : ''}`}>
        <a href={`${prefix}#demo`} className="nav-link" onClick={() => setMobileOpen(false)}>
          Live Demo
        </a>
        <a href={`${prefix}#features`} className="nav-link" onClick={() => setMobileOpen(false)}>
          Features
        </a>
        <a href={`${prefix}#ai`} className="nav-link" onClick={() => setMobileOpen(false)}>
          Smart AI
        </a>
        <a href={`${prefix}#privacy`} className="nav-link" onClick={() => setMobileOpen(false)}>
          Privacy
        </a>
        <a href={`${prefix}#install`} className="nav-link" onClick={() => setMobileOpen(false)}>
          Install
        </a>
        <a href={LOCAL_PRIVACY_PAGE_HREF} className="nav-link">
          Privacy Policy
        </a>
        <GetForChromeButton className="btn btn-primary btn-sm" iconSize={16} />
        <a
          href={DISCORD_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-secondary btn-sm"
        >
          <DiscordIcon size={16} />
          <span>Join Discord Server</span>
        </a>
        <a
          href={REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-secondary btn-sm"
        >
          <GitHubIcon size={16} />
          <span>View Repository on GitHub</span>
        </a>
      </div>
    </header>
  );
}
