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
