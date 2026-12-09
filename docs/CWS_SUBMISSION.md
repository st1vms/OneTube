# OneTube — Chrome Web Store Submission Kit

Use this document as your exact copy-and-paste reference when filling out the Chrome Web Store Developer Dashboard for **OneTube** (`npm run package:cws`).

---

## 1. Pre-Upload Release Checklist

1. **Replace placeholders** in [PRIVACY_POLICY.md](../PRIVACY_POLICY.md) and [TERMS_OF_USE.md](../TERMS_OF_USE.md) (`[INSERT CONTACT EMAIL / SUPPORT URL]`, `[INSERT JURISDICTION]`).
2. **Host `PRIVACY_POLICY.md`** at a public, non-authenticated HTTPS URL (e.g., GitHub Pages or your website) and paste that URL into the Chrome Web Store **Privacy Policy** field.
3. **Verify clean CWS build & zip:**
   ```bash
   npm run typecheck
   npm test
   npm run package:cws
   ```
   Verify `onetube-cws-v0.2.1.zip` contains:
   - `manifest.json` (`name: "OneTube"`, `description` <= 132 chars, `minimum_chrome_version: "116"`, no `yt3.ggpht.com`)
   - `icons/` (`16`, `32`, `48`, `128` PNGs generated from the blue OneTube icon)
   - `ort/` (local ONNX Runtime Web `.wasm` and `.mjs` files — zero remote runtime code)
   - `NOTICE` and `THIRD_PARTY_LICENSES.txt`
4. **Prepare Store Graphic Assets:**
   - Store icon: `public/icons/icon128.png` (128×128 PNG)
   - Screenshots (1280×800 or 640×400): Dashboard My Topics, Highlighted Shelf on YouTube, Popup quick controls, Smart AI pack setup, Built-in Rules selector
   - Small promo tile (440×280) using the blue OneTube icon (avoid YouTube red or YouTube trademarks in artwork)
5. **Legal review:** Have an attorney review `LICENSE.md`, `CONTRIBUTING.md`, `PRIVACY_POLICY.md`, and `TERMS_OF_USE.md` before enabling paid features or monetization.

---

## 2. Single Purpose Description

> **Single Purpose:**
> OneTube helps users filter, highlight, and organize YouTube videos on their own device using local keyword matching and optional on-device AI models.

---

## 3. Store Listing Copy

### Extension Name
`OneTube`

### Manifest Summary (`manifest.json` description — 119 / 132 chars)
`OneTube — Privacy-first on-device AI filter and highlighter for YouTube feeds, Shorts, and playback. Runs 100% locally.`

### Detailed Store Description (Paste into CWS Store Listing)

```text
OneTube is a privacy-first YouTube curation tool that runs 100% locally on your device to filter distractions, highlight favorite topics, and keep your feeds focused—with zero cloud servers or tracking.

KEY FEATURES
• Custom Hide & Highlight Rules (100+ Languages): Match topics by title, channel name, YouTube category, structured info (Games, Shows, Podcasts, Courses, Locations), descriptions, tags, spoken captions, thumbnails, and live /watch playback frames.
• Highlighted Shelves & Shorts Queue: Automatically pin matching videos into a "Highlighted for you" shelf on Home, Subscriptions, Search, and Watch Up Next, plus a floating Highlighted Shorts navigator on /shorts.
• Non-Destructive Masking: Hidden videos and Shorts are covered locally with the matched rule, score, and a one-click "Reveal anyway" button.
• Built-in Rules (Optional, Off by Default):
  - Hide NSFW Content: Screens age-restricted flags and explicit text/imagery locally.
  - Hide Ads in Shorts: Does not block ad network requests; locally detects Sponsored Shorts in the page and pauses, mutes, and covers them with a dismissible mask overlay (with "Reveal anyway").
• Smart AI On-Device (Optional): Download quantized EmbeddingGemma-300M and SigLIP 2 Base model packs once directly from Hugging Face Hub and run inference 100% locally via WebGPU or WASM SIMD—or stay in instant Basic keyword mode with zero downloads.
• Advanced Tuning & Privacy-Safe Diagnostics: Live Rule Sandbox, exact thresholds, JSON rule backup/import, and local activity history with redacted-by-default diagnostic exports.

PRIVACY & THIRD-PARTY MODELS
• All rules, embeddings, activity logs, and AI inference stay strictly on your device. No data is ever sent to the developer.
• Optional Smart AI weights are downloaded directly from Hugging Face Hub (no user data or watch history is sent).
• Gemma is provided under and subject to the Gemma Terms of Use (ai.google.dev/gemma/terms) and Prohibited Use Policy. SigLIP 2 Base is licensed under Apache 2.0.

DISCLAIMER
OneTube is an independent project and is not affiliated with, endorsed by, or sponsored by Google LLC or YouTube. YouTube™ is a trademark of Google LLC.
```

---

## 4. Permission Justifications (CWS Privacy Practices Tab)

### `storage`
> Stores the user's custom filter/highlight rules, extension settings, built-in rule toggles, and local cumulative video-matched counts in `chrome.storage.local`.

### `offscreen`
> Creates a single hidden MV3 offscreen document (`offscreen/offscreen.html`) solely to host the local WebGPU/WASM AI inference Web Worker (`inference.worker.ts`), because Manifest V3 service workers cannot reliably run long-lived WebGPU/WASM inference sessions.

### `unlimitedStorage`
> Allows the user to optionally download and cache quantized on-device AI model packs (~209 MB to ~796 MB, such as EmbeddingGemma-300M and SigLIP 2 Base) into local browser Cache Storage and store vector caches in IndexedDB without hitting standard extension quota limits.

### `declarativeNetRequestWithHostAccess`
> Registers two dynamic `modifyHeaders` rules strictly scoped to `initiatorDomains: [chrome.runtime.id]` (requests initiated exclusively by OneTube's own service worker—never affecting user tabs or websites) so extension-initiated metadata and caption lookups to `www.youtube.com/youtubei/v1/` and `www.youtube.com/api/timedtext` do not carry `Origin: chrome-extension://<id>`, which YouTube rejects with HTTP 403. OneTube does not use `declarativeNetRequest` to block ads or modify user browsing requests.

### Host Permissions
- `https://www.youtube.com/*`: Injects content scripts (`main-world.js` and `isolated.js`) to scan feed/search/sidebar/Shorts/watch pages, apply user-configured hide masks and highlight shelves locally, and fetch video metadata/captions for cards and the Live Rule Sandbox.
- `https://i.ytimg.com/*`: Fetches public video thumbnails (`mqdefault.jpg`, `mq1.jpg`–`mq3.jpg`, `oar2.jpg`) from the service worker so local visual Smart AI can evaluate thumbnails without CORS blocks.
- `https://huggingface.co/*`, `https://*.huggingface.co/*`, `https://*.hf.co/*` (CWS slim build only): Used exclusively when the user opts in to download public quantized ONNX model weights and tokenizers from Hugging Face Hub into local browser storage.

---

## 5. Remotely Hosted Code Declaration

* **Are you using remote code?** **No.**
* **Explanation for Reviewers (if asked):**
  > All executable JavaScript and WebAssembly binaries—including `@huggingface/transformers`, `onnxruntime-web`, and the `ort/*.wasm` + `ort/*.mjs` runtime files—are bundled directly inside the extension package. No remote scripts or WASM files are ever fetched or executed. When the user opts in to Smart AI, OneTube fetches only static non-executable model weight tensors and JSON tokenizer/config files (`.onnx`, `.onnx_data`, `.json`) from Hugging Face Hub into Cache Storage, which are parsed purely as data by the locally bundled ONNX Runtime.

---

## 6. Privacy Practices / Data Usage Disclosures

- **Does your extension collect user data?**
  - Declare only local processing categories relevant to reading YouTube page content (`Website content` — processed solely on-device to match user rules; never transmitted off-device).
  - **Do not** check any collection of personally identifiable info, health, financial, authentication, communications, or location tracking.
- **Data Usage Certifications (Check all 3 Limited Use certifications):**
  1. We do not sell or transfer user data to third parties, outside of the approved use cases.
  2. We do not use or transfer user data for purposes unrelated to the item's single purpose.
  3. We do not use or transfer user data to determine creditworthiness or for lending purposes.
