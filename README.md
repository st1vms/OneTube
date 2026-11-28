# YouTube Local AI Filter & Highlighter

A privacy-first Chromium Extension (Manifest V3) that runs **100% local on-device AI** (WebGPU with WASM SIMD fallback) to filter, highlight, deduplicate, and monitor YouTube videos across feeds, search, Up Next sidebars, preloaded Shorts, and `/watch` playback.

## Features
* **Hybrid Multilingual Rules:** Instant Unicode-normalized exact/fuzzy keyword matching combined with on-device multilingual semantic text embeddings and visual matching (thumbnails & sampled `<video>` frames).
* **Dedicated Highlighted Shelves (Deduplicated):**
  * Horizontal Highlighted Shelf at the top of `Home`, `Subscriptions`, and `Search`, sorted descending by highest confidence score with customizable colorized overlay + outer glow.
  * Vertical Highlighted Shelf at the top of the `/watch` **Up Next** sidebar.
* **Non-Destructive Filtering & Conflict Handling:**
  * Blocked videos are masked in place with the rule name, modality, score, and a **Reveal anyway** button.
  * Videos matching both a Filter and a Highlighter appear in the Highlighted Shelf **masked without glow** (clicking **Reveal anyway** reveals the glow).
* **Preloaded Shorts Blocking:** Evaluates only preloaded, not-yet-visible Shorts so blocked Shorts are already paused behind a masked overlay with **Reveal / Continue** when scrolled into view.
* **Watch Page Multimodal Monitoring (`/watch`):** Analyzes video metadata, intercepted signed captions (`pot` tokens preserved), and low-FPS sampled `<video>` frames. Matches **pause and blur** the player with a reason and **Continue** button (dismissing that rule for the rest of the current video).
* **Popup & Full-Tab Dashboard:** Quick toggles, quick rule creation from the active video, live latency/backend stats, full rule editor with a live test sandbox, model/cache manager, and local IndexedDB activity logs.

## Build & Installation

### 1. Install Dependencies
```bash
npm install
npm run icons
```

### 2. Chrome Web Store Slim Build (`dist-cws/`)
Creates a compact package bundling the local ONNX Runtime WASM binaries and instant multilingual keyword matcher. Opening the Dashboard downloads & caches the selected quantized multilingual model pack locally on first use.
```bash
npm run build:cws
```

### 3. Fully Offline Bundled Local Build (`dist-bundled/`)
Downloads the quantized multilingual ONNX model weights into `./models/` and embeds them directly into `dist-bundled/` so the extension runs 100% offline immediately upon installation with zero external model host permissions.
```bash
npm run fetch-models
npm run build:bundled
```

### 4. Load in Any Chromium Browser
1. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`, `vivaldi://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `dist-cws` (or `dist-bundled`).

## Testing & Verification
```bash
npm run typecheck
npm test
```
