# YoutubeOne Workspace Rules

## Keep the Dashboard "Instructions & Tips" Side Panel Synchronized

The Dashboard renders a right-hand **Instructions & Tips** side panel whose content lives in:
- `src/ui/dashboard/guide-content.ts` (structured data for all tabs + global tips)
- `src/ui/dashboard/GuidePanel.tsx` (panel renderer)

**Required on every user-facing feature change or refactoring:**
Whenever you add, rename, remove, or change any of the following, review and update `src/ui/dashboard/guide-content.ts` (and `src/ui/dashboard/GuidePanel.tsx` if tabs or layout change) in the same task before finishing:

1. **Dashboard tabs or controls** (`src/ui/dashboard/*`): new tabs, buttons, toggles, presets, Advanced mode features, Sandbox capabilities, or import/export options.
2. **Popup controls** (`src/ui/popup/*`): quick toggles, built-in rules, or sensitivity pickers referenced in quick tips.
3. **Rule behavior, thresholds, or scoring** (`src/offscreen/scorer.ts`, `src/shared/text-matcher.ts`, `src/shared/description-utils.ts`): sensitivity preset values (e.g., Strict / Balanced / Broad), modality weights, SEO tag / description / category handling, conflict behavior, or ranking logic.
4. **YouTube surfaces & on-page UI** (`src/content/*`): Feed / Search / Sidebar / Shorts / Watch behavior, Highlighted Shelf layout, multi-rule badges/tooltips, masks, or built-in rules (such as Hide Ads in Shorts).
5. **Smart AI packs, backends, caching, or diagnostics** (`src/shared/model-catalog.ts`, `src/offscreen/*`, `src/shared/diagnostics.ts`): model pack options, WebGPU/WASM behavior, FPS sampling, cache controls, or redaction rules.

### Maintenance Checklist
- Keep UI labels in `src/ui/dashboard/guide-content.ts` matching the exact wording in the Dashboard and Popup.
- Keep `DASHBOARD_TAB_GUIDES` keys aligned with `DashboardTabKey` if Dashboard tabs are added or renamed.
- Update `tests/unit/dashboard-guide.test.ts` if guide tabs or visibility rules change.
- Rebuild both `dist-cws` and `dist-bundled` (`npm run build:cws && npm run build:bundled`) after UI or extension edits.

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
