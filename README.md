<p align="center">
  <a href="https://picalu.app/">
    <img src="assets/banner_picalu.jpg" alt="Picalu — On-Device AI Feed Filter & Highlighter (On-Device AI · No Tracking)" width="100%" />
  </a>
</p>

<p align="center">
  <a href="https://picalu.app/">
    <img src="https://img.shields.io/badge/Visit%20Website-Picalu-0284c7?style=for-the-badge" alt="Visit Website" />
  </a>
  &nbsp;
  <a href="https://discord.gg/uF9PNcqjQe">
    <img src="https://img.shields.io/badge/Discord-Join%20Server-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Join Discord Server" />
  </a>
</p>

# Picalu

**Picalu** is a **source-available**, privacy-first Chromium Extension (Manifest V3) that runs **on-device AI** (WebGPU with WASM SIMD fallback) with no developer servers or tracking to filter, highlight, deduplicate, and monitor YouTube videos across feeds, search, Up Next sidebars, preloaded Shorts, and `/watch` playback.

> **Disclaimer:** Picalu is an independent extension and is not affiliated with, endorsed by, or sponsored by Google LLC or YouTube. YouTube is a trademark of Google LLC.

## Features

* **First-Run Disclosure & Consent Gate:** Shown before any YouTube page is read or processed, explaining what Picalu reads on YouTube, the requests it sends, what it stores locally in your browser profile, and how to review the Privacy Policy and Terms of Use.
* **Hybrid Multilingual Rules:** Instant Unicode-normalized exact/fuzzy keyword matching combined with on-device multilingual semantic text embeddings (`EmbeddingGemma-300M`) and visual matching (`SigLIP 2 Base` on thumbnails & sampled `<video>` frames).
* **Dedicated Highlighted Shelves (Native Cards, Excluding Shorts):**
  * Horizontal Highlighted Shelf at the top of `Home`, `Subscriptions`, and `Search` (single-column native list on `/results`), relocating the original YouTube video cards into glowing slots so native hover previews, timeline scrubbing, Watch Later / Queue buttons, and three-dot menus work identically; Shorts cards in feeds stay compact with a **Short** indicator badge.
  * Vertical Highlighted Shelf at the top of the `/watch` **Up Next** sidebar.
* **Non-Destructive Filtering & Conflict Handling:**
  * Blocked videos are masked in place with the rule name, modality, score, and a **Reveal anyway** button (plus an optional per-Hide-rule **Remember revealed videos** toggle, off by default, that keeps manually revealed items visible across reloads and clears that rule's cache immediately when turned off).
  * Videos matching both a Filter and a Highlighter are never placed in the Highlighted Shelf (or Highlighted Shorts queue) and stay masked in their original position; if a highlighted video later gets hidden, it returns to its original position masked in place.
* **Preloaded Shorts Blocking & Optional Built-in Rules:**
  * Evaluates preloaded, not-yet-visible Shorts so matched Shorts are paused behind a masked overlay with **Reveal / Continue** when scrolled into view.
  * Optional built-in **Hide Sponsored Videos/Shorts** (off by default) does not block ad network requests or alter video player ad playback; it locally detects Sponsored videos across Feeds, Search results, Watch Up Next, and Shorts, masking Sponsored cards and pausing/muting Sponsored Shorts with a dismissible mask overlay.
  * Optional built-in **Hide NSFW Content** (off by default) screens age-restricted flags, explicit text, and (when visual Smart AI is active) imagery; it is not a parental-control tool.
* **Watch Page Multimodal Monitoring (`/watch`):** Analyzes video metadata, captions, and low-FPS sampled `<video>` frames (in memory only, never saved). Matches **pause and blur** the player with a reason and **Continue** button (dismissing that rule for the rest of the current video).
* **Popup & Full-Tab Dashboard:** Quick toggles, in-place rule editing, live page stats, full rule editor with Live Rule Sandbox, resumable parallel model/cache manager, local IndexedDB activity logs, redacted-by-default diagnostic exports, and an in-app **Privacy & Legal** dialog linking directly to the Privacy Policy and Terms of Use.

## Privacy & On-Device Architecture

* **On-device matching with no developer servers or tracking:** Keyword matching and AI analysis run on your device. Picalu operates no developer servers, contains no analytics, telemetry, or advertising code, and sends nothing to the developer.
* **Local storage in your browser profile:** Your rules, settings, cumulative counts, optional per-Hide-rule remembered revealed video IDs (`chrome.storage.local`, stored only when enabled and cleared automatically when turned off or deleted), cached embeddings, local **Activity history** of videos hidden/highlighted/paused, toggleable diagnostic logs (IndexedDB), downloaded AI model files (Cache Storage), and minor UI state (`localStorage`) are stored on your device until cleared or uninstalled. Video frames sampled during watch-page playback are analyzed in memory and never saved.
* **Network connections (YouTube and optional Hugging Face only):**
  * **YouTube (`youtube.com`, `i.ytimg.com`):** Picalu relies on passive YouTube page data first and, when needed for visible cards, sends cookieless, rate-limited background HTTPS requests for public video details, captions/transcripts, and thumbnails (some active `/watch` or Live Rule Sandbox fallback requests may include your browser's YouTube cookies; thumbnail requests never include cookies). Under **Smart AI → YouTube Requests & Privacy**, **Low-Traffic mode** is enabled by default and **Page-Data-Only mode** stops background `youtube.com` metadata and caption requests while browsing (while still allowing `i.ytimg.com` thumbnails, in-page captions for the video being watched, and Live Rule Sandbox lookups you start). Scoped browser header rules set YouTube's Origin/Referer strictly on Picalu's own requests to four specific endpoints (`player`, `next`, `get_transcript`, `timedtext`), never alter user-tab requests, and are unregistered automatically when paused or in Page-Data-Only mode.
  * **Hugging Face (`huggingface.co`, `*.huggingface.co`, `*.hf.co` — Chrome Web Store build only, opt-in):** Only if you choose to download a Smart AI model pack (about 209 MB to 796 MB), Picalu downloads public ONNX model files directly from Hugging Face. Hugging Face receives your IP address and standard browser request headers, never your rules, YouTube data, or activity. Bundled builds do not connect to Hugging Face.
* **Manual exports only:** Rule JSON exports and diagnostic reports (pseudonymized by default; optional unredacted checkbox off by default) are created only when you click Export or Copy and are never sent anywhere automatically.
* See [PRIVACY_POLICY.md](PRIVACY_POLICY.md) and [TERMS_OF_USE.md](TERMS_OF_USE.md) for full details.

## Build & Installation

> **Prebuilt Releases:** Prebuilt `picalu-cws-v<version_slug>` and `picalu-bundled-v<version_slug>` archives can also be downloaded directly in `.zip` or `.tar.gz` format from the [GitHub Releases](https://github.com/st1vms/Picalu/releases) page. Extract the downloaded archive and load the unpacked folder using [Step 4](#4-load-in-any-chromium-browser).

### 1. Install Dependencies

```bash
npm install
npm run icons
```

### 2. Chrome Web Store Slim Build (`dist/picalu-cws-v<version_slug>/`) & Release Zip

Creates a compact package bundling the local ONNX Runtime WASM binaries and instant multilingual keyword matcher. After accepting the first-run notice, you can stay in Basic keyword mode or download a quantized Smart AI model pack from Hugging Face into local browser storage.

```bash
npm run build:cws
# Or build + create dist/picalu-cws-v<version_slug>.zip (derived from package.json version):
npm run package:cws
```

### 3. Bundled Local-Models Build (`dist/picalu-bundled-v<version_slug>/`)

Downloads the quantized multilingual ONNX model weights into `./models/` and embeds them directly into `dist/picalu-bundled-v<version_slug>/` (along with a full copy of the Gemma Terms of Use in `GEMMA_TERMS_OF_USE.txt`) so Smart AI works without downloading models from Hugging Face and with no Hugging Face host permissions.

```bash
npm run fetch-models
npm run build:bundled
# Or build + create dist/picalu-bundled-v<version_slug>.zip:
npm run package:bundled
```

### 4. Load in Any Chromium Browser

1. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`, `vivaldi://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `dist/picalu-cws-v<version_slug>` (or `dist/picalu-bundled-v<version_slug>`, or the folder extracted from a [GitHub Releases](https://github.com/st1vms/Picalu/releases) `.zip` / `.tar.gz` archive).

## Testing & Verification

```bash
npm audit --audit-level=low
npm run typecheck
npm test
```

## License & Contributing

Picalu is **source-available** (not open source): this repository is made available under the **PolyForm Noncommercial License 1.0.0** ([LICENSE.md](LICENSE.md)) so that anyone may inspect, audit, build, run, and distribute it for noncommercial purposes, and submit contributions (subject to [CONTRIBUTING.md](CONTRIBUTING.md)). Third-party commercial use, commercial distribution, or monetization requires a separate written commercial license from Stefano Raneri. Forks and noncommercial redistributions must use a different name and icon so they are not confused with official Picalu releases.

Official Chrome Web Store distributions of Picalu are published commercially by the copyright holder (Stefano Raneri) and governed for end users by [TERMS_OF_USE.md](TERMS_OF_USE.md) and [PRIVACY_POLICY.md](PRIVACY_POLICY.md).

**Contributions:** Pull requests (including AI-assisted contributions following [AGENTS.md](AGENTS.md)) are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) (includes the Contributor License Agreement).

## Third-Party AI Models & Attribution

* **EmbeddingGemma-300M** (`onnx-community/embeddinggemma-300m-ONNX`): *Gemma is provided under and subject to the Gemma Terms of Use found at `ai.google.dev/gemma/terms`* (including Section 3.2 and the Gemma Prohibited Use Policy). Bundled builds that distribute model weights include a full copy in [GEMMA_TERMS_OF_USE.txt](GEMMA_TERMS_OF_USE.txt).
* **SigLIP 2 Base** (`onnx-community/siglip2-base-patch16-224-ONNX`): Licensed under Apache License 2.0.
* See [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) for complete notices and bundled third-party open-source library licenses.
