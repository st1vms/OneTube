# YouTube Local AI Filter & Highlighter — Complete Implementation Plan

> **Companion to:** [youtube_ai_filter_highlighter_blueprint.md](./youtube_ai_filter_highlighter_blueprint.md)  
> **Target Platforms:** All modern Chromium browsers (Chrome, Edge, Brave, Vivaldi, Opera, Arc — Manifest V3, Chromium 113+ for WebGPU with WASM SIMD fallback)  
> **Distribution Modes:** Local/Unpacked (fully bundled offline) **and** Chrome Web Store (slim bundle + first-run asset download in Dashboard)

---

## 1. Product Specification & Locked-In Decisions

### 1.1 Rule Model & Matching Engine
* **Rule Types:**
  * **Filter (Blocker):** Masks/blocks matching videos on feed surfaces or pauses/blurs playback on `/watch`.
  * **Highlighter (Booster):** Surfaces matching videos into a dedicated Highlighted Shelf with customizable colorized overlay + outer glow.
* **Hybrid Multilingual Matching:**
  * Users enter **keyword/phrase rules** in any language.
  * Every rule is evaluated via a **two-stage hybrid pipeline**:
    1. **Stage 0 — Exact/Fuzzy Text Match (~0 ms):** Unicode/diacritic-normalized substring & token matching on title, channel name, snippet, and (on `/watch`) captions. Produces an immediate high-confidence hit even before ML models finish warming up.
    2. **Stage 1 — Multilingual Semantic + Visual AI Match:** Computes normalized vector embeddings for text (title, channel, snippet, captions) and images (thumbnails, sampled `<video>` frames) in a shared or paired multilingual embedding space so e.g. `"spiders"` / `"ragni"` also catches `"tarantula"` and spider imagery.
* **Per-Rule Configuration:**
  * `id`, `name`, `type` (`"filter"` | `"highlighter"`), `enabled`
  * `keywords: string[]` (one or more keywords/phrases)
  * `threshold: number` (`0.0–1.0`, displayed as 0–100%)
  * `surfaces`: `{ feed: boolean; sidebar: boolean; shorts: boolean; watch: boolean }`
  * `modalities`: `{ text: boolean; visual: boolean; captions: boolean }`
  * `glowColor?: string` (hex color for Highlighters, with curated presets)

### 1.2 Surface Behaviors & Conflict Resolution

| Surface | Inputs Evaluated | Filter Behavior | Highlighter Behavior | Filter + Highlighter Conflict |
| :--- | :--- | :--- | :--- | :--- |
| **Feed & Search** (`Home`, `Subscriptions`, `Search`) | Title, channel name, snippet (Search), thumbnail *(no proactive caption fetching)* | Stays in place; masked with clean placeholder overlay showing **rule name, match reason/modality, score** + **"Reveal anyway"** button. | Placed in a **dedicated horizontal Highlighted Shelf** at the top, sorted **descending by highest score**, styled with highest-scoring Highlighter's **colorized overlay + outer glow**, and **deduplicated** from the original grid. | Placed in the **Highlighted Shelf** (deduplicated), **masked with Filter overlay and NO glow**. Clicking **"Reveal anyway"** lifts the mask and shows the glow. |
| **`/watch` "Up Next" Sidebar** (`#related`) | Title, channel name, thumbnail | Masked in place with reason overlay + **"Reveal anyway"**. | Placed in a **dedicated vertical Highlighted Shelf** at the top of the sidebar, sorted descending by score, **deduplicated** from the sidebar list. | Same as Feed: in vertical Highlighted Shelf, masked without glow until revealed. |
| **Shorts** (`/shorts/*`) | Metadata + thumbnail of **preloaded, not-yet-visible** Shorts only | Pre-masked in DOM before scrolling into view; auto-paused on entry with **masked overlay + Reveal/Continue button**. *(Active initial Short is not retroactively flashed.)* | Highlight badge/border applied to preloaded Short if unblocked. | Pre-masked with Filter overlay (no glow) + Reveal/Continue button. |
| **Watch Playback** (`/watch` `<video>`) | Title, channel, full extracted `captionTracks`, periodic sampled `<video>` frames (configurable 0.25–2 FPS, default 0.5–1 FPS) | **Pause video + blur player + overlay stating rule & reason + "Continue" button.** No auto-skip segment. Clicking **"Continue"** dismisses that rule for the **rest of the current video**. | *(Optional indicator badge in extension popup / subtle player indicator; never interrupts playback.)* | Watch Filter intervention runs normally; Continue dismisses that filter rule for the remainder of the video. |

* **Multi-Highlighter Tie-Breaking:** If a video matches multiple Highlighters, the **highest-scoring rule** determines both its sort rank in the shelf and its glow color (secondary matching rules may appear as compact pill labels on hover).
* **Shorts Cards in Feed/Search:** Shorts lockup cards appearing inside `Home`, `Subscriptions`, or `Search` shelves follow standard Feed rules.

---

## 2. Tech Stack & Packaging Strategy

### 2.1 Core Stack
* **Language:** TypeScript (strict mode)
* **Build System:** Vite with explicit multi-entry MV3 config (no brittle magic wrappers):
  * `background/service-worker.ts` (ES module)
  * `content/isolated.ts` (IIFE bundle for content script injection)
  * `content/main-world.ts` (IIFE bundle declared with `"world": "MAIN"` in `manifest.json`)
  * `offscreen/offscreen.html` + `offscreen/offscreen.ts` + `offscreen/inference.worker.ts`
  * `ui/popup/index.html` (React)
  * `ui/dashboard/index.html` (`options_page`, React)
* **UI:** React 19 + scoped CSS / CSS custom properties (on-page overlays & shelves use Shadow DOM or tightly prefixed `ytai-*` styles synced with YouTube's light/dark theme via `html[dark]`).
* **Local AI Runtime:** `@huggingface/transformers` (v3+) backed by `onnxruntime-web` (WebGPU EP with automatic WASM SIMD fallback).
* **Storage:** `chrome.storage.local` (rules, settings, aggregate stats) + typed `IndexedDB` wrapper (video embeddings, rule embeddings, activity logs) + `Cache API` / `OPFS` (downloaded ONNX model files in slim CWS mode).
* **Testing:** Vitest (unit tests for matcher, scorer, cache, shelf ordering, caption parser) + Playwright with Chromium extension loading (integration tests on mock & live YouTube DOM structures).

### 2.2 Dual-Mode Model Packaging (Local Bundled vs. Chrome Web Store Slim)
Because Manifest V3 CSP forbids remote code/WASM execution (`script-src 'self' 'wasm-unsafe-eval'`), **ONNX Runtime `.wasm` binaries are always bundled locally** inside `dist/ort/`. Model weights (`.onnx` + tokenizer JSON) use a single `ModelAssetLoader` supporting two build targets:

| Build Command | Target | Bundled Assets | First-Run Behavior |
| :--- | :--- | :--- | :--- |
| `npm run build:bundled` | Local / Unpacked install (`.zip` / developer mode) | Runtime WASM **+ Quantized Multilingual ONNX Models** inside `dist/models/` | **100% offline immediately on install** — zero network requests. |
| `npm run build:cws` | Chrome Web Store (must stay under CWS size limit) | Runtime WASM + Instant Keyword Matcher only (~10–15 MB zip) | Keyword matching works immediately; opening the Dashboard downloads & permanently caches the lightest quantized multilingual model pack in `Cache API`/`OPFS` with a progress bar (and optional language/quality pack selector). |

### 2.3 Candidate Multimodal Models (Finalized via Milestone 1 Benchmark)
We will benchmark and lock the best accuracy-to-size-to-latency fit in Milestone 1:
* **Primary Candidate (Unified Multilingual Vision-Language):**
  * `onnx-community/siglip2-base-patch16-224` (quantized Q4/INT8): Single unified model encoding **both** multilingual text (100+ languages) and images (thumbnails & 224×224 video frames) into one shared vector space. Simplifies architecture—one model scores text-to-text, text-to-image, caption-to-rule, and frame-to-rule simultaneously.
* **Fallback / Ultra-Light Alternative (if SigLIP2 vocabulary size exceeds target footprint or RAM budget):**
  * *Text/Captions:* Quantized `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (INT8 ~118 MB) or `Xenova/multilingual-e5-small` (INT8 ~118 MB).
  * *Vision (Thumbnails & Frames):* Quantized `Xenova/mobileclip_s0` or `Xenova/clip-vit-base-patch32` (Q4/INT8 ~60–90 MB), paired with lightweight local keyword gloss/translation mapping or restricted language vocabulary pack for CWS slim mode.

---

## 3. System Architecture & Data Flow

```mermaid
flowchart LR
  subgraph YT["YouTube Tab"]
    MW["MAIN World Bridge\n(captionTracks + pot tokens)"]
    CS["Isolated Content Script\n(DOM Observer, Shelves, Masks,\nVideo Frame Sampler, Watch Overlay)"]
    MW -- "window.postMessage\n(session nonce)" --> CS
  end

  subgraph EXT["Extension Background & Inference"]
    SW["MV3 Service Worker\n(Router, CORS Fetcher,\nOffscreen Lifecycle, Stats)"]
    OFF["chrome.offscreen Document"]
    WRK["Inference Web Worker\n(Transformers.js / ORT Web\nWebGPU -> WASM SIMD)"]
    IDB[("IndexedDB\n(Embeddings + Logs)")]
    STG[("chrome.storage.local\n(Rules + Settings)")]
    CACHE[("Bundled /models or\nCache API / OPFS")]
  end

  subgraph UI["Extension UI"]
    POP["Popup (Quick Controls & Live Stats)"]
    DASH["Dashboard / options.html\n(Rule Builder, Models, Logs)"]
  end

  CS <-- "chrome.runtime.Port" --> SW
  SW -- "Fetch i.ytimg.com &\nsigned timedtext" --> SW
  SW <-- "Internal Port" --> OFF
  OFF <-- "Transferable Buffers" --> WRK
  WRK <--> IDB
  WRK <-- "Load Weights" --> CACHE
  POP <--> SW
  DASH <--> SW
  POP <--> STG
  DASH <--> STG
```

### 3.1 Process Responsibilities

1. **`MAIN` World Bridge (`src/content/main-world.ts`)**
   * Runs at `document_start` in `"world": "MAIN"`.
   * Intercepts `ytInitialPlayerResponse` and patches `window.fetch` / `XMLHttpRequest` non-invasively (observing `/youtubei/v1/player` responses) to extract `captions.playerCaptionsTracklistRenderer.captionTracks` with their exact signed `baseUrl` (preserving `pot` / `expire` / `signature` params).
   * Emits structured `PLAYER_CAPTIONS_READY` events keyed by `videoId` to the Isolated Content Script using a per-page channel token.

2. **Isolated Content Script (`src/content/isolated.ts`)**
   * **SPA Navigation & Surface Detection:** Tracks `yt-navigate-finish`, `yt-page-data-updated`, and `location.href` changes to classify the active surface (`home`, `subscriptions`, `search`, `watch`, `shorts`, `other`).
   * **Centralized Selector Registry (`src/content/selectors.ts`):** All YouTube DOM selectors isolated in one module supporting both legacy Polymer renderers (`ytd-rich-item-renderer`, `ytd-video-renderer`, `ytd-compact-video-renderer`) and YouTube's newer view models (`yt-lockup-view-model`, `ytm-shorts-lockup-view-model`).
   * **Card Scanner & `videoId` State Store:** Debounced `MutationObserver` + `IntersectionObserver` assigns every discovered card to a `Map<videoId, CardRecord>`. All rendering state is keyed by `videoId` (never bare DOM nodes) so YouTube's DOM recycling never leaks masks or glows onto different videos.
   * **Highlighted Shelves (Feed & Sidebar):**
     * Injects a Shadow-DOM-isolated (or tightly scoped) container at the top of the primary feed (`#contents` / `ytd-rich-grid-renderer` / `ytd-section-list-renderer`) and at the top of `/watch` `#related`.
     * Renders native-styled mirror cards sorted descending by `topHighlightScore` (avoiding physically moving YouTube's Polymer components across DOM subtrees, which prevents Polymer binding breakage and infinite-scroll corruption).
     * Deduplicates originals by toggling a `data-ytai-deduped="true"` (`display: none !important`) attribute on the original feed/sidebar card, instantly restored if the rule is disabled or deleted.
   * **Preloaded Shorts Scanner (`/shorts/*`):**
     * Watches `#shorts-container ytd-reel-video-renderer`.
     * Explicitly skips any renderer currently bearing `[is-active]` on initial discovery; evaluates only **preloaded, non-active** renderers (`:not([is-active])`).
     * When a preloaded Short matches a Filter, attaches the masked overlay immediately and registers an attribute observer on `is-active` so that the moment the user scrolls into it, its `<video>` is immediately paused behind the overlay until the user clicks **Reveal / Continue**.
   * **Watch Page Monitor (`/watch`):**
     * Receives signed caption tracks from `MAIN` world -> requests caption fetch & timestamped indexing via Service Worker.
     * Samples the active `<video>` element at configured FPS (default 0.5–1 FPS) onto an offscreen canvas downscaled to model input resolution (`224×224`), converts to `ArrayBuffer`/JPEG bytes (or `ImageBitmap`), and streams to the Service Worker.
     * Tracks `video.currentTime` against pre-scored caption windows AND listens for real-time frame match responses.
     * On match (for any rule not in `dismissedRulesByVideo.get(videoId)`): pauses `<video>`, adds blur class to `#movie_player`, renders the Watch Intervention Overlay with rule name, trigger source (Title / Captions / Visual Frame), score, and **Continue** button.
     * Gracefully catches `SecurityError` / blank frames on DRM-protected videos (YouTube Movies/TV) and falls back to metadata + captions without spamming errors.

3. **Background Service Worker (`src/background/sw.ts`)**
   * **Offscreen Document Lifecycle:** Ensures a single `chrome.offscreen` document exists (`chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })`), creating it lazily with `reasons: ['WORKERS']` and recreating it transparently if Chrome terminates an idle offscreen document.
   * **Port-Based Streaming:** Maintains `chrome.runtime.Port` connections per active YouTube tab + one persistent port to the Offscreen document. Aborts queued jobs for a `tabId` immediately upon `PAGE_NAVIGATED` to stop wasted GPU work.
   * **CORS-Safe Fetcher:** Fetches `https://i.ytimg.com/*` thumbnails and signed `https://www.youtube.com/api/timedtext*` captions using extension `host_permissions`, passing raw bytes/JSON to the Offscreen Worker.
   * **Stats & Badge:** Maintains rolling session telemetry (scanned, blocked, highlighted, latency ms, active backend) pushed to Popup/Dashboard on subscription.

4. **Offscreen Document + Inference Web Worker (`src/offscreen/`)**
   * Hosts a dedicated Web Worker (`inference.worker.ts`) so ONNX Runtime Web never blocks the offscreen event loop.
   * **Hardware Backend Selection:** Respects user preference (`auto` | `webgpu` | `wasm`). In `auto`, probes `navigator.gpu.requestAdapter()`; initializes WebGPU EP if available and falls back smoothly to WASM SIMD (`numThreads` tuned to `Math.min(4, navigator.hardwareConcurrency)`). Handles `device.lost` by falling back to WASM without crashing.
   * **Embedding Cache Architecture (Key Optimization):**
     * `IndexedDB` stores **raw normalized embeddings** per `videoId` (`textEmbedding`, `imageEmbedding`, `modelId`).
     * Rule keyword embeddings are computed once when a rule is created/edited.
     * Whenever a user toggles a rule, changes a threshold, or adds a keyword, **all cached videos re-score in < 5 ms via pure dot products**—zero neural network re-inference!
   * **Scoring Queue & Priority:**
     * Priority 0: `/watch` live video frames & active caption window.
     * Priority 1: Preloaded upcoming Shorts.
     * Priority 2: Viewport-visible Feed / Search / Up Next cards.
     * Priority 3: Off-screen Feed / Search / Up Next cards.

---

## 4. Core Data Schemas (`src/shared/types.ts`)

```ts
export type RuleType = 'filter' | 'highlighter';
export type SurfaceType = 'feed' | 'sidebar' | 'shorts' | 'watch';
export type MatchModality = 'exact_text' | 'semantic_text' | 'visual_thumbnail' | 'caption' | 'video_frame';
export type HardwareBackend = 'auto' | 'webgpu' | 'wasm';

export interface Rule {
  id: string;
  name: string;
  type: RuleType;
  enabled: boolean;
  keywords: string[];         // Multilingual keywords / phrases
  threshold: number;          // 0.0 - 1.0 (e.g., 0.72)
  surfaces: Record<SurfaceType, boolean>;
  modalities: {
    text: boolean;            // Title, channel, snippet
    visual: boolean;          // Thumbnail & /watch frames
    captions: boolean;        // /watch captions
  };
  glowColor: string;          // Hex color for highlighters (e.g., '#38bdf8')
  createdAt: number;
  updatedAt: number;
}

export interface VideoCardInput {
  videoId: string;
  surface: SurfaceType;
  title: string;
  channelName: string;
  snippet?: string;
  thumbnailUrl: string;
  videoUrl: string;
  durationText?: string;
  metaText?: string;          // Views / published age for shelf mirror card
  priority: number;           // 0 (highest) - 3 (lowest)
}

export interface RuleMatch {
  ruleId: string;
  ruleName: string;
  ruleType: RuleType;
  score: number;              // 0.0 - 1.0
  modality: MatchModality;
  matchedExcerpt?: string;    // e.g., matched keyword or caption snippet
  glowColor?: string;
}

export interface VideoEvaluationResult {
  videoId: string;
  surface: SurfaceType;
  ruleSetHash: string;
  topFilter: RuleMatch | null;
  topHighlighter: RuleMatch | null;
  allMatches: RuleMatch[];
  inferenceMs: number;
  fromCache: boolean;
}

export interface CaptionCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface ExtensionSettings {
  masterEnabled: boolean;
  backendPreference: HardwareBackend;
  watchSampleFps: number;     // 0.25 - 2.0 (default 0.5)
  maxLogEntries: number;      // Default 1000
  maxCachedVideos: number;    // Default 5000
  modelPack: 'bundled' | 'multilingual-lite' | 'multilingual-full';
}
```

### IndexedDB Schema (`yt_local_ai_db`, v1)
* `videoEmbeddings` (`keyPath: 'videoId'`): `{ videoId, modelId, textVec?: Float32Array, imageVec?: Float32Array, updatedAt }` — LRU-pruned by `updatedAt` index.
* `ruleEmbeddings` (`keyPath: 'cacheKey'` where `cacheKey = ${ruleId}:${keywordsHash}:${modelId}`): `{ cacheKey, ruleId, vectors: Float32Array[] }`.
* `activityLog` (`keyPath: 'id'`, `autoIncrement: true`, index `byTimestamp`): `{ id, timestamp, videoId, title, channelName, surface, action: 'blocked' | 'highlighted' | 'watch_paused', ruleName, modality, score }` — capped to `maxLogEntries`.

---

## 5. Project Directory Structure

```text
YoutubeOne/
├── youtube_ai_filter_highlighter_blueprint.md
├── implementation_plan.md
├── package.json
├── tsconfig.json
├── vite.config.ts
├── scripts/
│   └── fetch-models.mjs                # Downloads quantized ONNX models for build:bundled
├── public/
│   ├── manifest.json                   # MV3 manifest (permissions, host_permissions, CSP, MAIN world)
│   └── icons/                          # 16, 32, 48, 128px extension icons
├── src/
│   ├── shared/
│   │   ├── types.ts                    # Shared domain types
│   │   ├── messages.ts                 # Typed Port & runtime message contracts
│   │   ├── storage.ts                  # chrome.storage.local typed helpers + ruleSetHash
│   │   ├── idb.ts                      # IndexedDB wrapper (embeddings + activityLog + LRU)
│   │   └── text-matcher.ts             # Stage 0 multilingual exact/fuzzy keyword matcher
│   ├── background/
│   │   ├── sw.ts                       # Service worker entry, port router, stats aggregator
│   │   ├── offscreen-manager.ts        # Singleton offscreen lifecycle & recovery
│   │   └── fetcher.ts                  # CORS-safe thumbnail & signed timedtext fetcher
│   ├── offscreen/
│   │   ├── offscreen.html
│   │   ├── offscreen.ts                # Port bridge between SW and inference Web Worker
│   │   ├── inference.worker.ts         # Transformers.js / ORT Web runtime + priority queue
│   │   ├── model-loader.ts             # Dual-mode loader (bundled /models -> Cache API/OPFS)
│   │   ├── scorer.ts                   # Hybrid fusion (Stage 0 + semantic + visual cosine)
│   │   └── caption-parser.ts           # JSON3 / XML timedtext parser -> windowed cues
│   ├── content/
│   │   ├── main-world.ts               # MAIN-world captionTracks/pot extractor
│   │   ├── isolated.ts                 # Content script entry, SPA router, SW port client
│   │   ├── selectors.ts                # Isolated YouTube DOM selectors config
│   │   ├── scanners/
│   │   │   ├── feed-scanner.ts         # Home / Subscriptions / Search card scanner
│   │   │   ├── sidebar-scanner.ts      # /watch Up Next sidebar scanner
│   │   │   ├── shorts-scanner.ts       # /shorts preloaded (non-active) scanner
│   │   │   └── watch-monitor.ts        # /watch frame sampler + caption cue tracker
│   │   └── renderers/
│   │       ├── styles.css              # Scoped styles, glow CSS, dark/light theme tokens
│   │       ├── mask-overlay.ts         # Feed/Sidebar/Shorts blocked placeholder + Reveal
│   │       ├── highlight-shelf.ts      # Horizontal Feed shelf + Vertical Sidebar shelf
│   │       └── watch-overlay.ts        # Blur + Pause + Reason + Continue overlay
│   └── ui/
│       ├── shared/                     # Shared React components, theme CSS, hooks
│       ├── popup/
│       │   ├── index.html
│       │   └── App.tsx                 # Quick toggles, quick-rule builder, live stats
│       └── dashboard/
│           ├── index.html
│           ├── App.tsx                 # Sidebar nav + views
│           ├── RulesView.tsx           # Full rule CRUD, glow picker, live test sandbox
│           ├── ModelsView.tsx          # Bundled vs download manager, WebGPU/WASM, FPS, cache
│           └── LogsView.tsx            # Aggregate stats + searchable/clearable activity log
└── tests/
    ├── unit/                           # Vitest unit tests
    └── e2e/                            # Playwright Chromium extension tests
```

---

## 6. Manifest V3 Configuration Essentials

Key `manifest.json` declarations required across Chromium browsers:
* `"manifest_version": 3`
* `"permissions"`: `["storage", "offscreen", "unlimitedStorage"]` *(Note: `unlimitedStorage` prevents Chromium from prematurely evicting cached ONNX models and IndexedDB embeddings.)*
* `"host_permissions"`:
  * `"https://www.youtube.com/*"`
  * `"https://i.ytimg.com/*"`
  * `"https://yt3.ggpht.com/*"`
  * *(CWS slim build additionally needs `"https://huggingface.co/*"` and `"https://*.hf.co/*"` — or your self-hosted CDN — to download model weights on first Dashboard open; local bundled build needs zero external model host permissions.)*
* `"content_security_policy"`:
  ```json
  {
    "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"
  }
  ```
* `"content_scripts"`:
  1. `content/main-world.js` with `"world": "MAIN"`, `"run_at": "document_start"`, `"matches": ["https://www.youtube.com/*"]`
  2. `content/isolated.js` with `"world": "ISOLATED"`, `"run_at": "document_idle"`, `"matches": ["https://www.youtube.com/*"]`
* `"web_accessible_resources"`: Scoped icons/assets if needed by Shadow DOM overlays (keeping `models/` and `ort/` internal to extension pages/offscreen only).

---

## 7. Phased Development Roadmap

### Milestone 1: MV3 Scaffold, Media/Caption Capture & Offscreen WebGPU/WASM Spike
**Goal:** Prove all risky Chromium MV3 + YouTube integration boundaries end-to-end before building full UI.
* **Deliverables:**
  1. Initialize TypeScript + Vite multi-entry MV3 build (`build:cws` and `build:bundled` modes) + local ORT WASM asset copying.
  2. Implement `MAIN` world bridge capturing `captionTracks` (`baseUrl` with `pot`) on both cold `/watch` load and SPA navigation (`yt-navigate-finish`).
  3. Implement Background Service Worker + `chrome.offscreen` lifecycle manager + long-lived Port messaging.
  4. Implement CORS-safe thumbnail fetch (`i.ytimg.com`) and signed `timedtext` caption fetch (`json3` format).
  5. Implement `<video>` downscaled frame sampler (`224×224`) on `/watch` with DRM error guard.
  6. Run Offscreen Web Worker WebGPU/WASM hello-world & **benchmark candidate multilingual ONNX models** (`siglip2-base-patch16-224` Q4/INT8 vs. paired `multilingual-MiniLM` + `mobileclip`) on latency, RAM, and disk size to lock the exact model IDs.
* **Exit Criteria:** Extension loads unpacked in Chromium; navigating across Home and `/watch` logs intercepted signed captions, decodes thumbnails without CORS errors, captures `<video>` frames at 1 FPS, and runs a verified WebGPU (and forced WASM fallback) forward pass in the offscreen worker.

### Milestone 2: Hybrid Multilingual Inference Engine, Dual-Mode Asset Loader & Caching
**Goal:** Build the complete local AI evaluation pipeline with instant re-scoring.
* **Deliverables:**
  1. Implement Stage 0 multilingual exact/fuzzy keyword matcher (`text-matcher.ts`) with diacritic normalization and multi-script tokenization (Latin, CJK, Cyrillic, Arabic, etc.).
  2. Implement `ModelAssetLoader` supporting local bundled `models/` first and `Cache API`/`OPFS` download with progress events for CWS mode.
  3. Implement quantized text + image embedding extraction and hybrid score fusion (`scorer.ts`) with priority queue and navigation cancellation.
  4. Implement `caption-parser.ts` converting `json3` captions into sliding timestamped windows (`~6–10s` overlapping chunks) pre-scored once per `/watch` video.
  5. Implement IndexedDB `videoEmbeddings`, `ruleEmbeddings`, and `activityLog` stores with LRU eviction and instant cache-backed re-scoring when `ruleSetHash` changes.
* **Exit Criteria:** Unit tests pass for Stage 0 matching, caption chunking, conflict scoring, and IndexedDB LRU; re-evaluating 50 cached videos after editing a rule threshold completes in `< 50 ms` without model re-inference; both WebGPU and WASM SIMD paths verified.

### Milestone 3: YouTube DOM Engine (Feeds, Shelves, Sidebar, Preloaded Shorts & Watch Playback)
**Goal:** Implement all on-page visual interventions cleanly across YouTube's SPA without layout breakage.
* **Deliverables:**
  1. Centralize all DOM selectors in `selectors.ts` (covering both legacy Polymer cards and `yt-lockup-view-model`).
  2. Build `feed-scanner.ts` (`Home`, `Subscriptions`, `Search`) and `sidebar-scanner.ts` (`/watch` `#related`) keyed strictly by `videoId`.
  3. Build `mask-overlay.ts`: non-destructive blocked card placeholder displaying rule name, modality, score %, and **Reveal anyway** button (syncs with YouTube light/dark theme).
  4. Build `highlight-shelf.ts`:
     * Horizontal **Highlighted Shelf** at the top of `Home`, `Subscriptions`, `Search`.
     * Vertical **Highlighted Shelf** at the top of `/watch` `#related`.
     * Sorted descending by highest score; original cards deduplicated cleanly via `data-ytai-deduped`.
     * Conflict behavior: Filter + Highlighter matches appear in the shelf **masked and without glow**; clicking **Reveal anyway** reveals the glow.
  5. Build `shorts-scanner.ts`: scans only **preloaded, non-active** `ytd-reel-video-renderer` items, pre-mounts blocked overlay, and pauses playback on scroll-in with **Reveal / Continue**.
  6. Build `watch-monitor.ts` + `watch-overlay.ts`: evaluates metadata, timestamped captions, and live sampled frames; triggers **Pause + Blur + Reason + Continue** (no auto-skip); clicking **Continue** dismisses that rule for the rest of the current video (`videoId + ruleId`).
* **Exit Criteria:** Playwright E2E + manual Chromium testing confirm zero DOM leaks across SPA navigations, clean deduplication on infinite scroll, pre-blocked Shorts on scroll-in, and working Watch Pause/Blur/Continue dismissal.

### Milestone 4: Extension Popup & Dedicated Full-Tab Dashboard UI
**Goal:** Deliver a polished, fast control surface and complete rule/model management experience.
* **Deliverables:**
  1. **Popup (`ui/popup`):**
     * Master ON/OFF switch + per-rule quick toggle list (grouped into Filters & Highlighters).
     * "Quick Rule from Current Video" creator (extracts current `/watch` video title keywords & channel).
     * Live stats bar (scanned, blocked, highlighted, avg inference ms, `WebGPU` / `WASM` badge, model readiness banner).
  2. **Dashboard (`ui/dashboard` / `options.html`):**
     * **Rules Tab:** Full rule builder (Filter vs Highlighter, keywords chips, threshold slider, glow color picker & presets, surface & modality checkboxes, JSON import/export, and an inline **"Test Rule"** playground against sample text/image).
     * **Models & Performance Tab:** Shows bundled vs. cached model status, one-click download/delete UI for CWS slim builds, backend selector (`Auto` / `WebGPU` / `WASM`), Watch frame sampling FPS slider, cache occupancy stats, and "Clear Embedding Cache".
     * **Logs & Analytics Tab:** Session & historical counters + searchable/filterable activity log with retention cap and "Clear Logs" button.
* **Exit Criteria:** Creating, toggling, editing, or deleting a rule in Popup or Dashboard updates open YouTube tabs in real time via `chrome.storage.onChanged` + instant embedding re-scoring.

### Milestone 5: Hardening, Dual Packaging & Cross-Chromium Verification
**Goal:** Ensure production stability for both unpacked/local and Chrome Web Store releases.
* **Deliverables:**
  1. Build & validate both release artifacts:
     * `dist-bundled/` (offline local install with pre-bundled ONNX models).
     * `dist-cws/` (slim zip verified under Chrome Web Store limits, downloading lightest multilingual assets cleanly on first Dashboard open).
  2. Stress-test long scrolling sessions (200+ cards) for memory leaks, offscreen document idle recovery, and service worker restarts.
  3. Cross-browser smoke testing across Chromium browsers (Chrome, Brave/Edge) on WebGPU-enabled and CPU-only (WASM fallback) profiles.
  4. Write concise `README.md` with install instructions for both modes and architecture overview.

---

## 8. Key Technical Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| **YouTube DOM selector drift** (`ytd-rich-item-renderer` vs `yt-lockup-view-model`) | Feed/sidebar scanning misses cards | Isolate all selectors in `selectors.ts`; parse `videoId` canonically from `a[href*="/watch?v="]` and `a[href*="/shorts/"]` rather than fragile class names. |
| **Polymer DOM recycling & infinite scroll jumps** | Wrong mask on wrong video or broken feed layout | Key all state to `videoId`; never move live Polymer nodes into shelves (render lightweight mirror cards in the shelf and hide originals via CSS attribute). |
| **Chrome Web Store size cap vs. offline multilingual models** | Package rejected or missing offline support | Dual-mode `ModelAssetLoader` + two build scripts (`build:bundled` vs `build:cws`); always bundle ORT `.wasm` binaries locally to comply with MV3 CSP. |
| **Offscreen document / Service Worker idle eviction** | Inference stops responding after inactivity | Re-check `chrome.runtime.getContexts` before routing jobs; auto-recreate offscreen doc and transparently reconnect ports on disconnect. |
| **WebGPU unavailable or device lost** | Crash on older GPUs / Linux drivers | Auto-detect `navigator.gpu`, listen to `device.lost`, and seamlessly fall back to WASM SIMD with status reflected in Popup/Dashboard. |
| **Caption `pot` token expiry / missing tracks** | Watch caption fetch returns 403 or empty | Reuse exact intercepted signed `baseUrl` from `MAIN` world immediately upon `/watch` load; gracefully proceed with title + live frame sampling when a video has no captions. |
| **DRM-protected videos (Movies/TV)** | Canvas frame draw throws or outputs black frames | Wrap `drawImage` in try/catch + blank-frame luminance check; automatically disable frame sampling for that `videoId` and rely on metadata + captions. |
| **Watch-page re-trigger loop after Continue** | Same scene immediately re-pauses 1s later | Store dismissed `(videoId, ruleId)` pairs in tab session state until navigation changes `videoId`. |
