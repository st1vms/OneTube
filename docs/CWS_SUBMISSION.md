# Picalu — Chrome Web Store Submission Kit

Use this document as the copy-and-paste reference when filling out the Chrome Web Store Developer Dashboard for **Picalu** (`npm run package:cws`).

---

## 1. Pre-Upload Release Checklist

1. **Verify public legal document URLs (live & publicly accessible without login):**
   - **Privacy Policy URL:** `https://github.com/st1vms/Picalu/blob/main/PRIVACY_POLICY.md`
   - **Terms of Use URL:** `https://github.com/st1vms/Picalu/blob/main/TERMS_OF_USE.md`
2. **Verify clean audit, checks, CWS build & zip:**
   ```bash
   npm audit --audit-level=low
   npm run typecheck
   npm test
   npm run package:cws
   npm run package:bundled
   ```
   Verify `dist/picalu-cws-v<version_slug>.zip` contains:
   - `manifest.json` (`name: "Picalu"`, `description` <= 132 chars, `minimum_chrome_version: "116"`, exact approved permissions & hosts)
   - `icons/` (`16`, `32`, `48`, `128` PNGs — no YouTube/Google trademarks)
   - `ort/` (local ONNX Runtime Web `.wasm` and `.mjs` files — zero remote executable code)
   - `NOTICE` and `THIRD_PARTY_LICENSES.txt`
   Verify `dist/picalu-bundled-v<version_slug>.zip` also contains:
   - `GEMMA_TERMS_OF_USE.txt` (full copy of the Gemma Terms of Use & Prohibited Use Policy, mandatory under Gemma Terms §3.1 when distributing weights)
3. **Verify First-Run Consent Gate in Chrome:**
   - Fresh install opens the first-run disclosure screen before any YouTube page is processed.
   - Zero YouTube page reads, DOM changes, requests, or local history entries occur before clicking **Agree and continue**.
   - Both the first-run screen and the in-app **Privacy & Legal** dialog link to the Privacy Policy and Terms of Use.
4. **Store Graphic Assets:**
   - Store icon: `public/icons/icon128.png` (128x128 PNG)
   - Promo banner / screenshots: ensure artwork accurately describes on-device AI with no developer tracking and avoids YouTube/Google trademarks.

---

## 2. Single Purpose Description

> **Single Purpose:**
> Picalu helps users filter, highlight, and organize YouTube videos on their own device using keyword matching and optional on-device AI models.

---

## 3. Store Listing Copy

### Extension Name
`Picalu`

### Manifest Description (`manifest.json` — `__MSG_extDescription__`, English 119 / 132 chars, `default_locale: "en"` with 21 `_locales/` translations)
`Filter and highlight YouTube videos with your own rules. AI runs on your device, with no developer servers or tracking.`

### Privacy Policy URL (Developer Dashboard Field)
`https://github.com/st1vms/Picalu/blob/main/PRIVACY_POLICY.md`

### Detailed Store Description (Paste into CWS Store Listing)

```text
Picalu is a source-available YouTube curation extension that filters distractions, highlights favorite topics, and monitors playback using keyword matching and optional on-device AI—with no developer servers, analytics, or tracking.

KEY FEATURES
• Custom Hide & Highlight Rules (100+ Languages): Match topics by title, channel name, YouTube category, structured info (Games, Shows, Podcasts, Courses, Locations), descriptions, tags, spoken captions/transcripts, thumbnails, and optional /watch playback frames (analyzed in memory only and never saved).
• Highlighted Shelves & Shorts Queue: Pin matching videos into a "Highlighted for you" shelf on Home, Subscriptions, Search, and Watch Up Next, plus a floating Highlighted Shorts navigator on /shorts.
• Non-Destructive Masking: Hidden videos and Shorts are covered in place with the matched rule, reason, and a "Reveal anyway" button (with an optional per-Hide-rule "Remember revealed videos" toggle—off by default—to keep manually revealed items visible across reloads and clear the cache when turned off).
• Built-in Rules (Optional, Off by Default):
  - Hide NSFW Content: Screens YouTube age-restriction flags, explicit text, and (when visual Smart AI is active) imagery. Not a parental-control tool.
  - Hide Sponsored Videos/Shorts: Does not block ad network requests or alter video player ad playback; locally detects Sponsored videos across Feeds, Search results, and Watch Up Next (covering them with a dismissible mask) and pauses, mutes, and masks Sponsored Shorts ("Reveal / Continue").
• Optional On-Device Smart AI: Download quantized EmbeddingGemma-300M and/or SigLIP 2 Base model packs (about 209 MB to 796 MB) directly from Hugging Face and run AI inference on your device via WebGPU or WASM—or stay in instant Basic keyword mode with zero model downloads.
• Advanced Tuning & Activity History: Live Rule Sandbox, exact thresholds, JSON rule backup/import, local Activity history of videos acted on, and toggleable diagnostic logs with redacted-by-default manual exports.

PRIVACY, NETWORK ACCESS & MODEL TERMS
• First-run disclosure: Before processing any YouTube page, Picalu shows a first-run notice explaining what it reads, requests, and stores locally.
• On-device processing: Rules, settings, cached embeddings, Activity history, and diagnostic logs are stored in your browser profile on your device. Nothing is sent to the developer.
• Network connections: Picalu connects only to YouTube (youtube.com, i.ytimg.com) to read pages and retrieve public video details, captions, and thumbnails (requests are cookieless by default; cookies are used only to retry caption or Sandbox lookups that YouTube rejects; thumbnail requests do not use cookies) and, only if you choose to download a Smart AI pack, to Hugging Face (huggingface.co / hf.co) for public model files.
• Privacy Policy: https://github.com/st1vms/Picalu/blob/main/PRIVACY_POLICY.md
• Terms of Use: https://github.com/st1vms/Picalu/blob/main/TERMS_OF_USE.md
• Source code (source-available under PolyForm Noncommercial License 1.0.0): https://github.com/st1vms/Picalu
• AI models: Gemma is provided under and subject to the Gemma Terms of Use found at ai.google.dev/gemma/terms (including Section 3.2 and the Gemma Prohibited Use Policy at ai.google.dev/gemma/prohibited_use_policy). SigLIP 2 Base is licensed under the Apache License, Version 2.0.

DISCLAIMER
Picalu is an independent extension and is not affiliated with, endorsed by, or sponsored by Google LLC or YouTube. YouTube is a trademark of Google LLC.
```

---

## 4. Permission Justifications (CWS Privacy Practices Tab)

Use these concise, accurate justifications in the Chrome Web Store Developer Dashboard:

### `storage`
> Stores rules, settings (including interface language preference, mirrored to `ytai_ui_lang` in extension `localStorage`), and cumulative counts in `chrome.storage.local`.

### `unlimitedStorage`
> Stores optional downloaded AI models (about 209 to 796 MB) and local caches (embedding cache, Activity history, and diagnostic logs).

### `offscreen`
> Hosts the on-device AI engine (WebGPU/WASM inference Web Worker) inside a single hidden MV3 offscreen document.

### `declarativeNetRequestWithHostAccess`
> Sets `Origin` and `Referer` headers strictly on the extension's own background requests to four specific YouTube endpoints (`youtubei/v1/player`, `youtubei/v1/next`, `youtubei/v1/get_transcript`, and `api/timedtext`, scoped to `initiatorDomains: [chrome.runtime.id]`), and automatically unregisters those rules whenever Picalu is paused, unconsented, or in Page-Data-Only mode. Never blocks requests or alters any request made by user tabs.

### Host Permissions
- **YouTube hosts (`https://www.youtube.com/*`, `https://i.ytimg.com/*`):** Read YouTube pages and retrieve public video data (titles, descriptions, tags, categories, captions/transcripts, and thumbnails).
- **Hugging Face hosts (`https://huggingface.co/*`, `https://*.huggingface.co/*`, `https://*.hf.co/*` — CWS slim build only):** Optional AI model downloads when the user chooses to install a Smart AI pack.

---

## 5. Remotely Hosted Code Declaration

* **Are you using remote code?** **No.**
* **Explanation for Reviewers (if asked):**
  > All executable JavaScript and WebAssembly binaries—including `@huggingface/transformers`, `onnxruntime-web`, `onnxruntime-common`, `react`, `react-dom`, `scheduler`, and the `ort/*.wasm` + `ort/*.mjs` runtime files—are bundled directly inside the extension package. No remote scripts or WASM files are ever fetched or executed. When the user opts in to Smart AI, Picalu fetches only static non-executable model weight tensors and JSON tokenizer/config files (`.onnx`, `.onnx_data`, `.json`) from Hugging Face into Cache Storage, which are parsed purely as data by the locally bundled ONNX Runtime.

---

## 6. Privacy Practices / Data Usage Disclosures

- **Privacy Policy URL:** `https://github.com/st1vms/Picalu/blob/main/PRIVACY_POLICY.md`
- **User data categories to declare (processed and stored locally on device):**
  - **Website content** — YouTube page content and public video metadata (titles, channels, descriptions, tags, categories, captions/transcripts, thumbnails, and memory-only video frames when watch-page visual filtering is enabled), processed on-device to evaluate user rules.
  - **Web history** — Local Activity history and cached video embeddings stored in IndexedDB inside the user's browser profile reflect videos that appeared on the user's YouTube pages.
  - **Do not** check personally identifiable information, health, financial/payment, authentication info, personal communications, location, or user activity/keystroke tracking.
- **Data Usage Certifications (Check all 3 Limited Use certifications):**
  1. We do not sell or transfer user data to third parties, outside of the approved use cases.
  2. We do not use or transfer user data for purposes unrelated to the item's single purpose.
  3. We do not use or transfer user data to determine creditworthiness or for lending purposes.
