# OneTube Privacy Policy

**Effective Date:** December 9, 2026  
**Publisher / Controller:** Stefano Raneri  
**Contact:** `[INSERT CONTACT EMAIL / SUPPORT URL]`

> **Note to Publisher:** Before submitting to the Chrome Web Store, replace `[INSERT CONTACT EMAIL / SUPPORT URL]` above and host this document at a publicly accessible HTTPS URL (no login required) to enter in the Chrome Web Store Developer Dashboard.

## 1. Overview & Privacy-First Architecture

**OneTube** is a browser extension for Chromium browsers (Manifest V3) that helps you filter, highlight, deduplicate, and monitor YouTube content according to rules you configure. **OneTube operates 100% locally on your device.** We do not operate any backend servers, analytics services, telemetry endpoints, or advertising SDKs, and we never sell, rent, or transfer your data to third parties.

## 2. Information Processed Locally on Your Device

To provide its core filtering and highlighting features when you browse YouTube, OneTube processes the following information strictly inside your local browser session:

- **Your Configured Rules & Settings:** Custom topic labels, keywords, thresholds, surface toggles, built-in rule toggles (`Hide Ads in Shorts`, `Hide NSFW Content`), hardware backend preferences, and UI preferences.
- **YouTube Page Content & Public Video Metadata:** Video IDs, titles, channel names/URLs, descriptions, tags, categories, structured metadata (e.g., Game, Show, Location, Chapters), captions/transcripts, video thumbnails (`i.ytimg.com`), and—when enabled for Watch playback monitoring—downscaled transient frames sampled locally from the HTML5 `<video>` element on `/watch` pages.
- **Local Activity & Diagnostic Logs:** Optional local counts and match logs stored in your browser so you can review why videos were hidden, highlighted, or paused.
  - Sensitive credentials (cookies, auth/session headers, API keys, signed timedtext tokens), URL search queries (`?search_query=`, `?v=`, `?list=`), raw images/frames, embedding vectors, and full video descriptions/transcripts are **never** written to diagnostic logs.

## 3. Where Data Is Stored

All extension data stays on your device inside Chrome's local extension storage:

- `chrome.storage.local`: User rules, settings, and cumulative filter/highlight counts.
- **IndexedDB (`yt_local_ai_db`, `yt_model_downloads_db`):** Cached numerical embedding vectors (up to your configured limit), local activity logs, local diagnostic events, and temporary chunk state while downloading an AI model pack.
- **Browser Cache Storage (`transformers-cache`) & `localStorage`:** Downloaded ONNX AI model weight files (when Smart AI is used) and UI panel layout state (e.g., whether the Guide side panel is collapsed).

## 4. Network Connections

OneTube never sends your rules, watch history, embeddings, or diagnostic logs to the developer or any third-party analytics server. Network requests initiated by the extension are limited strictly to:

1. **YouTube (`https://www.youtube.com/*`) & YouTube Thumbnails (`https://i.ytimg.com/*`):** To retrieve public video metadata, captions, and thumbnails for cards and URLs evaluated by your rules or tested in the Live Rule Sandbox. Requests use Chrome's native fetch API and never transmit data to any non-YouTube server.
2. **Hugging Face Hub (`https://huggingface.co/*`, `https://*.huggingface.co/*`, `https://*.hf.co/*`) — Opt-In Model Weight Downloads Only (Chrome Web Store Build):** When you choose to download a Smart AI model pack (`EmbeddingGemma-300M` and/or `SigLIP 2 Base`), OneTube downloads the public quantized ONNX model files and tokenizers directly from Hugging Face Hub into local browser storage. **No user rules, YouTube data, or personal identifiers are sent to Hugging Face.** Once downloaded, Smart AI runs 100% offline.

## 5. Manual Diagnostic Exports

Inside **Dashboard -> Activity & Diagnostics** (Advanced mode), you may manually click **Export** or **Copy** to generate a JSON diagnostic bundle for troubleshooting:

- **Redacted by Default:** Standard exports replace video IDs, Mix seed IDs, titles, channel names/handles, matched excerpts, and your rule names/keywords with consistent one-way per-export pseudonyms (`vid_*`, `chan_*`, `rule_*`, `kw_*`).
- **Sensitive Data Opt-In:** You may optionally check *"Include sensitive data"* to include unredacted titles/IDs/keywords for reproducing a specific false positive. This option is unchecked by default, is never persisted across tab openings, and is never transmitted automatically—only you control where you save or share the exported file.

## 6. Chrome Web Store User Data Policy Compliance (Limited Use)

The use of information obtained through Chrome APIs adheres strictly to the **Chrome Web Store User Data Policy**, including the **Limited Use** requirements:
- Data is used solely to provide and improve the user-facing YouTube filtering and highlighting functionality inside the local extension.
- Data is never sold, used for personalized advertising, transferred to data brokers, or used for creditworthiness/lending determinations.
- Data is never shared with third parties or used by humans (we never receive your data).

## 7. Deleting Your Data

You retain full control over all locally stored data and may delete it at any time:
- Clear activity or diagnostic history in **Dashboard -> Activity & Diagnostics**.
- Clear cached embeddings or delete downloaded AI model weights in **Dashboard -> Smart AI** (Advanced mode).
- Delete individual or all rules in **Dashboard -> My Topics**.
- Uninstalling OneTube immediately removes all extension storage, IndexedDB databases, and cached model files from Chrome.

## 8. Children's Privacy

OneTube does not knowingly collect personal information from anyone, including children under 13 (or the applicable age in your jurisdiction), because all processing occurs locally on the user's device without remote collection.

## 9. Changes to This Policy

If we materially update OneTube's data-handling practices in a future release, we will update this Privacy Policy, reflect the changes in the extension's in-app **Privacy & Legal** dialog and release notes, and notify users as required by Chrome Web Store policies.

## 10. Non-Affiliation Disclaimer

OneTube is an independent third-party extension and is not affiliated with, endorsed by, or sponsored by Google LLC or YouTube. YouTube™ is a trademark of Google LLC.
