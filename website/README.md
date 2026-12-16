# Picalu Landing Page (`website/`)

Static landing page and on-site Privacy Policy viewer for **Picalu**, built with React, TypeScript, and Vite using the root workspace toolchain (zero additional npm dependencies).

## Local Commands

Run from the repository root:

```bash
# Start local development server
npm run dev:website

# Build production site into dist/website/
npm run build:website

# Preview the built site locally
npm run preview:website
```

## GitHub Pages Deployment

Deployment is handled automatically by `.github/workflows/deploy-pages.yml` **only after** `.github/workflows/ci-checks.yml` succeeds on `main` (covering `typecheck`, `npm test`, `npm run build:website`, `npm audit --audit-level=low`, and `CodeQL`).

### Initial GitHub Repository Setup
1. Open **Settings → Pages** in GitHub.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. Push to `main` (or trigger **Deploy Landing Page** manually once checks pass). The site will publish to `https://st1vms.github.io/Picalu/`.

### Attaching a Custom Domain Later
All asset and navigation paths are relative (`base: './'`), so no code changes are required when switching from `github.io/Picalu/` to a custom domain:

1. Configure DNS records at your registrar for your domain (for an apex domain like `picalu.app`, add GitHub Pages `A` / `AAAA` records; for a subdomain like `www.picalu.app`, add a `CNAME` record pointing to `st1vms.github.io`).
2. In GitHub **Settings → Secrets and variables → Actions → Variables**, create a repository variable named `CUSTOM_DOMAIN` set to your bare domain (e.g., `picalu.app`).
3. When `CUSTOM_DOMAIN` is set, `scripts/build-website.mjs` automatically validates the hostname, emits `dist/website/CNAME`, and sets absolute Open Graph URLs (`og:url`, `og:image`) to `https://<CUSTOM_DOMAIN>/`.
4. In GitHub **Settings → Pages**, enter your custom domain and enable **Enforce HTTPS** once DNS propagation completes.
