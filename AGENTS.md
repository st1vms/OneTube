# Picalu Workspace Rules

## Keep the Dashboard "Instructions & Tips" Side Panel Synchronized

The Dashboard renders a right-hand **Instructions & Tips** side panel whose content lives in:
- `src/ui/dashboard/guide-content.ts` (structured data for all tabs + global tips)
- `src/ui/dashboard/GuidePanel.tsx` (panel renderer)

**Required on every user-facing feature change or refactoring:**
Whenever you add, rename, remove, or change any of the following, review and update `src/ui/dashboard/guide-content.ts` (and `src/ui/dashboard/GuidePanel.tsx` if tabs or layout change) in the same task before finishing:

1. **Dashboard tabs or controls** (`src/ui/dashboard/*`): new tabs, buttons, toggles, presets, Advanced mode features, Sandbox capabilities, or import/export options.
2. **Popup controls** (`src/ui/popup/*`): quick toggles, built-in rules, or sensitivity pickers referenced in quick tips.
3. **Rule behavior, thresholds, or scoring** (`src/offscreen/scorer.ts`, `src/shared/text-matcher.ts`, `src/shared/description-utils.ts`): sensitivity preset values (e.g., Strict / Balanced / Broad), modality weights, SEO tag / description / category handling, conflict behavior, or ranking logic.
4. **YouTube surfaces & on-page UI** (`src/content/*`): Feed / Search / Sidebar / Shorts / Watch behavior, Highlighted Shelf layout, multi-rule badges/tooltips, masks, or built-in rules (such as Hide Sponsored Videos/Shorts).
5. **Smart AI packs, backends, caching, or diagnostics** (`src/shared/model-catalog.ts`, `src/offscreen/*`, `src/shared/diagnostics.ts`): model pack options, WebGPU/WASM behavior, FPS sampling, cache controls, or redaction rules.

### Maintenance Checklist
- Keep UI labels in `src/ui/dashboard/guide-content.ts` matching the exact wording in the Dashboard and Popup.
- Keep `DASHBOARD_TAB_GUIDES` keys aligned with `DashboardTabKey` if Dashboard tabs are added or renamed.
- Update `tests/unit/dashboard-guide.test.ts` if guide tabs or visibility rules change.
- Rebuild both `dist/picalu-cws-v<version_slug>` and `dist/picalu-bundled-v<version_slug>` (`npm run build:cws && npm run build:bundled`) after UI or extension edits.

## Keep Activity & Diagnostic Logs Privacy-Safe, Synchronized, and Actionable

Activity history (`ActivityLogEntry`) and diagnostic logs/exports (`src/shared/diagnostics.ts`, `src/ui/dashboard/LogsView.tsx`) must remain strictly privacy-respecting, synchronized with the codebase, and detailed enough to spot/reproduce bugs and give clear feedback to users:

1. **Enforce privacy at capture time and zero leaks in Redacted exports:**
   - Never persist cookies, auth/session headers, API keys, signed timedtext tokens (`pot`, `sig`, `ip`), URL query strings (`?search_query=`, `?v=`, `?list=`), raw base64 images/frames, embedding vectors, or full video descriptions/transcripts into IndexedDB (`sanitizeDiagnosticData`, `sanitizeUrlForLog`).
   - Do not interpolate raw video IDs, Mix seed IDs, titles, channel names/handles, user rule names/keywords, or raw YouTube pathnames (`/shorts/<id>`, `/@handle`) into free-form diagnostic `message` strings—pass them as structured fields in `data` (using `classifyYouTubePageType` for human-readable route labels).
   - Whenever adding a new field that can contain an ID, title, channel/handle, URL/pathname, rule ID/name/keyword, matched excerpt, or detail string, register its key in `ExportRedactor` (`src/shared/diagnostics.ts`) and verify zero leakage in `redactionMode: 'redacted'`.
2. **Keep the sensitive-data checkbox & privacy disclaimers accurate:**
   - Whenever logged fields, redaction behavior, or export capabilities change, review and update `DIAGNOSTIC_DISCLAIMER_REDACTED`, `DIAGNOSTIC_DISCLAIMER_FULL`, `DIAGNOSTIC_SENSITIVE_CHECKBOX_LABEL`, and `DIAGNOSTIC_SENSITIVE_CHECKBOX_NOTE` (`src/shared/diagnostics.ts`), `src/ui/dashboard/LogsView.tsx`, and `src/ui/dashboard/guide-content.ts`.
   - Keep the unredacted sensitive-data checkbox unchecked by default (opt-in only, never persisted as `true` across tab openings/sessions) with clear guidance warning against posting unredacted exports to public issue trackers.
3. **Keep logs synchronized with features for bug reproduction & user feedback:**
   - Whenever adding, renaming, or changing rule modalities/sources, scoring logic (`src/offscreen/scorer.ts`), worker/model pipelines (`src/offscreen/inference.worker.ts`, `src/offscreen/model-loader.ts`), fetchers (`src/background/fetcher.ts`, `src/background/sw.ts`), or YouTube surface scanners (`src/content/*`), update:
     - Diagnostic event payloads, `DiagnosticEnvironmentSnapshot` (`runtimeState`, `sessionStats`, `rules`), `DiagnosticExportSummary` (`activityCounts`, `networkHealth`), and `computeDiagnosticHints`.
     - `ActivityLogEntry`, `formatMatchReason` (`src/shared/match-reason.ts`), and `src/ui/dashboard/LogsView.tsx` so users see accurate match reasons and actionable troubleshooting feedback.
   - Add or update unit tests in `tests/unit/diagnostics.test.ts` for any logging, redaction, or disclaimer changes.

## Keep Legal, Licensing & Chrome Web Store Compliance Documents Synchronized

Picalu's legal, licensing, privacy, and Chrome Web Store compliance documents live in:
- `LICENSE.md` (PolyForm Noncommercial License 1.0.0 + copyright/commercial-rights notice)
- `CONTRIBUTING.md` (contribution workflow & Contributor License Agreement)
- `NOTICE` (mandatory Gemma Terms of Use §3.1 notice, SigLIP 2 notice, and YouTube non-affiliation disclaimer — packaged into `dist/picalu-cws-v<version_slug>/` and `dist/picalu-bundled-v<version_slug>/`)
- `GEMMA_TERMS_OF_USE.txt` (full copy of the Gemma Terms of Use & Prohibited Use Policy — packaged into `dist/picalu-bundled-v<version_slug>/`, which distributes model weights)
- `THIRD_PARTY_LICENSES.txt` (full license texts & attributions generated from the built package via `npm run licenses:generate` — packaged into `dist/picalu-cws-v<version_slug>/` and `dist/picalu-bundled-v<version_slug>/`)
- `PRIVACY_POLICY.md` (Chrome Web Store Limited Use privacy policy)
- `TERMS_OF_USE.md` (commercial end-user terms & Gemma Terms of Use §3.2 / Prohibited Use Policy flow-down)
- `docs/CWS_SUBMISSION.md` (Chrome Web Store listing copy, data usage declarations, permission justifications, and Remotely Hosted Code declaration)
- In-app disclosures in `src/ui/shared/ConsentGate.tsx` (first-run disclosure & consent gate shown before any YouTube page is processed), `src/ui/dashboard/App.tsx` (**Privacy & Legal** modal + sidebar disclaimer), and `src/ui/dashboard/ModelsView.tsx` (Smart AI pre-download notice)

**Required whenever any of the following changes:**
Review and update the affected legal, licensing, and CWS submission files (plus `src/ui/dashboard/guide-content.ts` if UI notices change) in the same task before finishing:

1. **Manifest permissions, host permissions, content scripts, or minimum Chrome version** (`scripts/build.mjs`): keep `PRIVACY_POLICY.md`, `docs/CWS_SUBMISSION.md`, and the in-app **Privacy & Legal** modal aligned with the exact permissions and hosts in `dist/picalu-cws-v<version_slug>/manifest.json`.
2. **AI models, download URLs/CDNs, or model licenses** (`src/shared/model-catalog.ts`, `scripts/fetch-models.mjs`): update `NOTICE`, `THIRD_PARTY_LICENSES.txt`, `PRIVACY_POLICY.md`, `TERMS_OF_USE.md`, `docs/CWS_SUBMISSION.md`, `src/ui/dashboard/ModelsView.tsx`, and `src/ui/dashboard/App.tsx`.
3. **Bundled runtime dependencies or their licenses** (`package.json`): audit runtime dependency licenses and update `THIRD_PARTY_LICENSES.txt`, `NOTICE`, and the in-app **Privacy & Legal** modal.
4. **Data handling, storage keys/stores, diagnostic export fields, or external requests** (`src/background/fetcher.ts`, `src/shared/diagnostics.ts`, `src/shared/storage.ts`, `src/shared/idb.ts`): update `PRIVACY_POLICY.md`, `docs/CWS_SUBMISSION.md`, and the in-app **Privacy & Legal** modal.
5. **Built-in rules, YouTube DOM overlays, or user-facing feature disclosures** (`src/shared/builtin-rules.ts`, `src/content/*`): keep `TERMS_OF_USE.md`, `docs/CWS_SUBMISSION.md`, `README.md`, and `src/ui/dashboard/App.tsx` accurate (including preserving the explicit disclosure that `Hide Sponsored Videos/Shorts` does not block ad network requests).
6. **Branding, copyright ownership, monetization, or distribution terms**: update `LICENSE.md`, `CONTRIBUTING.md`, `NOTICE`, `PRIVACY_POLICY.md`, `TERMS_OF_USE.md`, and `docs/CWS_SUBMISSION.md`.

### Maintenance Checklist
- Ensure `scripts/build.mjs` copies `NOTICE` and `THIRD_PARTY_LICENSES.txt` into both `dist/picalu-cws-v<version_slug>/` and `dist/picalu-bundled-v<version_slug>/`, and copies `GEMMA_TERMS_OF_USE.txt` into `dist/picalu-bundled-v<version_slug>/`.
- Regenerate `THIRD_PARTY_LICENSES.txt` from the built package via `npm run licenses:generate` whenever runtime dependencies change.
- Keep `manifest.description` in `scripts/build.mjs` at 132 characters or fewer, avoid `"100% local"` / `"no data sent anywhere"` claims, describe Picalu as **source-available** (not open source), use `"YouTube is a trademark of Google LLC."` consistently, and avoid YouTube/Google trademarks in the extension title or icon.
- Preserve the mandatory verbatim Gemma §3.1 notice (`Gemma is provided under and subject to the Gemma Terms of Use found at ai.google.dev/gemma/terms`) and §3.2 Prohibited Use Policy flow-down in `NOTICE`, `THIRD_PARTY_LICENSES.txt`, `TERMS_OF_USE.md`, and the in-app **Privacy & Legal** modal.
- Keep `tests/unit/dashboard-guide.test.ts` and `tests/unit/legal-and-consent.test.ts` verifying the first-run consent gate, in-app **Privacy & Legal** modal, model attribution notices, and compliance invariants.

## Enforce Zero Dependency Vulnerabilities and Passing Verification Before Committing

Picalu enforces a zero-vulnerability policy (`low` and above) and a clean verification suite on every pull request, merge to `main`, and weekly scheduled run via `.github/workflows/ci-checks.yml`.

**Required before committing or opening a pull request:**
1. **Audit all dependencies at the lowest severity threshold:**
   - Run `npm audit --audit-level=low` whenever adding, updating, or removing dependencies, regenerating `package-lock.json`, or preparing changes for commit/PR.
2. **Remediate all reported vulnerabilities (`low`, `moderate`, `high`, or `critical`):**
   - Resolve advisories using `npm audit fix`, targeted package updates, or `package.json` `overrides` (updating `package-lock.json` accordingly).
   - If any bundled runtime dependency (`dependencies` in `package.json`) changes during remediation, audit its license and update `THIRD_PARTY_LICENSES.txt`, `NOTICE`, and the in-app **Privacy & Legal** modal (`src/ui/dashboard/App.tsx`), then rebuild `dist/picalu-cws-v<version_slug>` and `dist/picalu-bundled-v<version_slug>`.
   - If an upstream advisory has no available fix, stop and report the unpatched advisory to the user rather than suppressing it.
3. **Verify the full CI verification suite and git tracking after fixes:**
   - Run `npm run typecheck`, `node scripts/validate-i18n.mjs`, `npm run build:cws`, `npm run build:website`, and `npm test` after any code or dependency change and confirm all checks pass before committing (mirroring `.github/workflows/ci-checks.yml`).
   - Confirm no source, test, website, script, or asset files are silently hidden by `.gitignore` (`git status --ignored -s src/ tests/ website/ scripts/ public/ assets/ docs/`, also enforced by `tests/unit/git-tracking-guard.test.ts`).
4. **Preserve strict CI security gates:**
   - Keep `--audit-level=low`, `fail-on-severity: low`, and `CODEQL_ACTION_DIFF_INFORMED_QUERIES: 'false'` intact in `.github/workflows/ci-checks.yml`; do not weaken severity thresholds, re-enable diff-informed PR pruning, or bypass workflow checks.

## Run Local Full CodeQL Static Analysis When CodeQL CLI Is Installed

As part of post-task checks after editing source code, scripts, or website files (before finishing or committing), check whether a `codeql` binary is already present in `PATH` (`command -v codeql`).

> **Sandboxed environments:** User-installed `codeql` binaries (for example under `~/.config/...`, `~/.local/...`, or custom user `PATH` entries) and local CodeQL pack caches (`~/.codeql`) are often hidden or blocked inside a restricted terminal sandbox. If `command -v codeql` fails inside the sandbox, re-check outside the sandbox (e.g., `BypassSandbox: true`) before concluding that `codeql` is not installed, and run the `codeql` CLI commands outside the sandbox as needed (keeping inspection, test, and build steps sandboxed).

1. **When `codeql` is found in `PATH` (including on the host outside the sandbox):**
   - Build a fresh temporary JavaScript/TypeScript CodeQL database outside the repository (e.g., `/tmp/picalu-codeql-db`):
     - `codeql database create /tmp/picalu-codeql-db --language=javascript-typescript --overwrite --source-root=.`
   - Run a full `security-extended` analysis matching `.github/workflows/ci-checks.yml` (include `--download` if the query pack is not cached locally yet):
     - `codeql database analyze /tmp/picalu-codeql-db codeql/javascript-queries:codeql-suites/javascript-security-extended.qls --download --format=sarif-latest --output=/tmp/picalu-codeql.sarif`
   - Inspect `/tmp/picalu-codeql.sarif` for any reported findings, fix any alerts introduced or surfaced in the changed code (adding regression coverage in `tests/unit/security-hardening.test.ts` or the relevant unit test file), and re-run the local CodeQL scan along with `npm run typecheck`, `npm test`, and applicable builds (`npm run build:cws && npm run build:bundled`, `npm run build:website`) until clean.
   - Clean up temporary `/tmp/picalu-codeql-db` and `/tmp/picalu-codeql.sarif` files after inspection; never commit CodeQL databases or SARIF files to the repository.
2. **When `codeql` is not found in `PATH` (even outside the sandbox):**
   - Skip the local CodeQL scan and note in the verification summary that `codeql` CLI is not found in `PATH`.

## Include a Short Commit Message and Update `CHANGELOG.md` on Completion

Whenever you finish making code or workspace changes:

1. **Provide a short commit message:** Include a ready-to-use, concise single-line commit message at the end of your final response.
2. **Maintain `CHANGELOG.md` (git-ignored):**
   - Read the current package version from `package.json`.
   - `CHANGELOG.md` at the repository root is git-ignored and persists task history locally across agent sessions. If `CHANGELOG.md` does not exist yet, create it before writing your entry.
   - Ensure a version heading exists for the current version (e.g., `## v0.2.0`), keeping newer versions at the top.
   - Categorize each commit message and place it under the matching category subheading (`###`) inside the current version section (creating the subheading if it does not exist yet and keeping categories in this order):
     - `### New Features` — new user-facing features, capabilities, or UI controls
     - `### Bug Fixes` — defect fixes, regressions, and edge-case corrections
     - `### Optimizations` — performance, memory, responsiveness, or UI/UX layout improvements
     - `### Maintenance` — refactors, docs, workspace rules, version bumps, tests, or build/tooling updates
   - Add the entry under its category using the **exact same single-line commit message** provided in your final response so each changelog item matches its commit.
