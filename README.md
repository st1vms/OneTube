<p align="center">
  <img src="assets/banner_one.jpeg" alt="OneTube — On-Device AI Feed Filter & Highlighter (100% Local · Private)" width="100%" />
</p>

# OneTube

**OneTube** is a privacy-first Chromium Extension (Manifest V3) that runs **100% local on-device AI** (WebGPU with WASM SIMD fallback) to filter, highlight, deduplicate, and monitor YouTube videos across feeds, search, Up Next sidebars, preloaded Shorts, and `/watch` playback.

> **Disclaimer:** OneTube is an independent project and is not affiliated with, endorsed by, or sponsored by Google LLC or YouTube. YouTube™ is a trademark of Google LLC.

## Features
* **Hybrid Multilingual Rules:** Instant Unicode-normalized exact/fuzzy keyword matching combined with on-device multilingual semantic text embeddings (`EmbeddingGemma-300M`) and visual matching (`SigLIP 2 Base` on thumbnails & sampled `<video>` frames).
* **Dedicated Highlighted Shelves (Native Cards, Excluding Shorts):**
  * Horizontal Highlighted Shelf at the top of `Home`, `Subscriptions`, and `Search` (single-column native list on `/results`), relocating the original YouTube video cards into glowing slots so native hover previews, timeline scrubbing, Watch Later / Queue buttons, and three-dot menus work identically; Shorts cards in feeds stay compact with a **Short** indicator badge.
  * Vertical Highlighted Shelf at the top of the `/watch` **Up Next** sidebar.
* **Non-Destructive Filtering & Conflict Handling:**
  * Blocked videos are masked in place with the rule name, modality, score, and a **Reveal anyway** button.
  * Videos matching both a Filter and a Highlighter are never placed in the Highlighted Shelf (or Highlighted Shorts queue) and stay masked in their original position; if a highlighted video later gets hidden, it returns to its original position masked in place.
* **Preloaded Shorts Blocking & Optional Shorts Ad Masking:**
  * Evaluates preloaded, not-yet-visible Shorts so matched Shorts are paused behind a masked overlay with **Reveal / Continue** when scrolled into view.
  * Optional built-in **Hide Ads in Shorts** (off by default) does not block ad network requests; it detects Sponsored Shorts in the page and pauses, mutes, and covers them with a dismissible mask overlay.
* **Watch Page Multimodal Monitoring (`/watch`):** Analyzes video metadata, captions, and low-FPS sampled `<video>` frames. Matches **pause and blur** the player with a reason and **Continue** button (dismissing that rule for the rest of the current video).
* **Popup & Full-Tab Dashboard:** Quick toggles, in-place rule editing, live page stats, full rule editor with Live Rule Sandbox, resumable parallel model/cache manager, local IndexedDB activity logs, redacted-by-default diagnostic exports, and an in-app **Privacy & Legal** dialog.

## Privacy & Local-Only Architecture
* **Zero developer servers or tracking:** Rules, watch history, embeddings, activity logs, and AI inference remain 100% on your device (`chrome.storage.local`, IndexedDB, and Browser Cache Storage).
* **Opt-in model downloads:** In the Chrome Web Store slim build, Smart AI packs download public ONNX weights directly from Hugging Face Hub (`huggingface.co`) into local storage with zero user data transmitted.
* See [PRIVACY_POLICY.md](PRIVACY_POLICY.md) and [TERMS_OF_USE.md](TERMS_OF_USE.md) for full details.

## Build & Installation

> **Prebuilt Releases:** Prebuilt `onetube-cws-v<version_slug>` and `onetube-bundled-v<version_slug>` archives can also be downloaded directly in `.zip` or `.tar.gz` format from the [GitHub Releases](https://github.com/st1vms/OneTube/releases) page. Extract the downloaded archive and load the unpacked folder using [Step 4](#4-load-in-any-chromium-browser).

### 1. Install Dependencies
```bash
npm install
npm run icons
```

### 2. Chrome Web Store Slim Build (`dist/onetube-cws-v<version_slug>/`) & Release Zip
Creates a compact package bundling the local ONNX Runtime WASM binaries and instant multilingual keyword matcher. Opening the Dashboard downloads & caches the selected quantized multilingual model pack locally on first use.
```bash
npm run build:cws
# Or build + create dist/onetube-cws-v<version_slug>.zip (e.g. dist/onetube-cws-v0_4_0.zip):
npm run package:cws
```

### 3. Fully Offline Bundled Local Build (`dist/onetube-bundled-v<version_slug>/`)
Downloads the quantized multilingual ONNX model weights into `./models/` and embeds them directly into `dist/onetube-bundled-v<version_slug>/` (e.g. `dist/onetube-bundled-v0_4_0/`) so the extension runs 100% offline immediately upon installation with zero external model host permissions.
```bash
npm run fetch-models
npm run build:bundled
# Or build + create dist/onetube-bundled-v<version_slug>.zip:
npm run package:bundled
```

### 4. Load in Any Chromium Browser
1. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`, `vivaldi://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `dist/onetube-cws-v<version_slug>` (or `dist/onetube-bundled-v<version_slug>`, or the folder extracted from a [GitHub Releases](https://github.com/st1vms/OneTube/releases) `.zip` / `.tar.gz` archive).

## Testing & Verification
```bash
npm run typecheck
npm test
```

## License & Contributing
* **Source Repository License:** [LICENSE.md](LICENSE.md) — **PolyForm Noncommercial License 1.0.0** (`Copyright 2026 Stefano Raneri`). Anyone may review, audit, build, run for noncommercial purposes, and contribute; third-party commercial use is prohibited without a separate commercial license.
* **Chrome Web Store Release:** Published commercially by the copyright holder under [TERMS_OF_USE.md](TERMS_OF_USE.md).
* **Contributions:** Pull requests are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) (includes the Contributor License Agreement).

## Third-Party AI Models & Attribution
* **EmbeddingGemma-300M** (`onnx-community/embeddinggemma-300m-ONNX`): *Gemma is provided under and subject to the Gemma Terms of Use found at `ai.google.dev/gemma/terms`* (including Section 3.2 and the Gemma Prohibited Use Policy).
* **SigLIP 2 Base** (`onnx-community/siglip2-base-patch16-224-ONNX`): Licensed under Apache License 2.0.
* See [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) for complete notices and bundled open-source library licenses.
