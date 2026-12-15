# OneVision Privacy Policy

**Effective date:** December 14, 2026  
**Last updated:** December 14, 2026  
**Publisher:** Stefano Raneri  
**Contact:** stefano.maria.salvatore@gmail.com  

## 1. Summary

OneVision is a browser extension for Chromium-based browsers (Manifest V3) that filters, highlights, deduplicates, and monitors YouTube content according to rules you set. It does not process any YouTube page until you accept its first-run notice by selecting "Agree and continue." Its keyword matching and AI analysis run on your device. We do not operate servers for OneVision, and the extension contains no analytics, telemetry, or advertising code. We never receive your rules, your activity history, or the YouTube content OneVision analyzes, and we do not sell or share that information.

To work, OneVision connects to two outside services: YouTube, to retrieve information about the videos you see, and Hugging Face, only if you choose to download a Smart AI model pack. Section 6 explains what each of them receives.

## 2. Who Is Responsible for This Policy

OneVision is published by Stefano Raneri ("we," "us," or "our"). Questions about this Policy or about OneVision's data practices can be sent to stefano.maria.salvatore@gmail.com.

Because OneVision processes your information on your own device, we do not collect or hold that information. We act as controller only for personal data you send us directly, as described in Section 9.

## 3. Information OneVision Processes on Your Device

**3.1 Your rules and settings.** Topic labels, keywords, channel names, match thresholds, the YouTube surfaces and sources each rule uses, highlight colors, built-in rule toggles (such as "Hide Ads in Shorts" and "Hide NSFW Content"), Smart AI and hardware preferences, network settings (Low-Traffic and Page-Data-Only modes), interface preferences, and a record that you accepted the first-run notice and when.

**3.2 YouTube page content and video information.** When you browse www.youtube.com, OneVision reads the YouTube pages you open, including the data those pages receive from YouTube, to identify the videos and Shorts displayed. For those videos it processes video IDs, titles, channel names and links, descriptions, tags, categories, structured information (such as game, show, location, and chapters), captions and transcripts, age-restriction and sponsored-content labels, and thumbnails.

**3.3 Video frames.** When a rule is set to pause and blur matching videos during playback and visual matching is active, OneVision samples downscaled frames from the video playing on YouTube watch pages at a low rate (0.5 frames per second by default, adjustable in Advanced mode). Frames are analyzed in memory and are never saved.

**3.4 Content you provide for testing.** In the Live Rule Sandbox (Advanced mode), you can paste a YouTube link, enter a title or caption snippet, or select an image file from your computer to test your rules. OneVision retrieves the linked video's public information from YouTube and analyzes everything on your device. Images you select are not uploaded anywhere.

**3.5 Information OneVision derives.** OneVision creates numerical representations ("embeddings") of video text, thumbnails, captions, channels, and your rules, together with match scores and results, to decide what to hide, highlight, or pause.

**3.6 Activity history and diagnostic logs.** Each time OneVision hides, highlights, or pauses a video, it records a local Activity history entry with the video ID, title, channel name, the rule involved, the matched excerpt, and the score, so you can see why it acted. OneVision also keeps technical diagnostic logs, which you can view in Advanced mode. Diagnostic logging is on by default and can be turned off in Dashboard > Activity & Diagnostics. OneVision is designed so that cookies, authentication headers, API keys, signed caption URLs, search queries and other URL parameters, raw images or frames, embedding vectors, and full descriptions or transcripts are not written to either log.

## 4. How OneVision Uses This Information

OneVision uses the information described above only to provide the features you see in the extension: matching videos against your rules; hiding, masking, highlighting, deduplicating, or pausing them; showing why a video matched; displaying page statistics; and helping you troubleshoot. It is not used for advertising, profiling, or any purpose unrelated to these features.

## 5. Where Information Is Stored and for How Long

Everything OneVision keeps is stored in your browser profile on your device:

- chrome.storage.local: your rules, settings, and cumulative counts.
- IndexedDB: cached embeddings for videos you encountered (stored with each video ID up to the limit you set, 5,000 videos by default), rules, channels, and built-in AI startup anchor vectors (kept locally for fast reloads); Activity history (up to the limit you set, 1,000 entries by default); diagnostic logs (up to 4,000 entries by default); and temporary progress data while a model pack downloads.
- Cache Storage: downloaded AI model files.
- localStorage: minor interface state, such as whether the Guide panel is collapsed.

Information retrieved from YouTube is also held briefly in memory while OneVision runs. Frames and images are processed in memory only. Stored information remains until it is replaced under these limits, you delete it, or you uninstall OneVision; your browser removes the extension's storage when you uninstall it. Because the embedding cache and Activity history list videos that appeared on your YouTube pages, they reflect part of your YouTube browsing.

## 6. Network Connections

**6.1 YouTube.** To evaluate the videos that appear on your YouTube pages, and videos you test in the Live Rule Sandbox, OneVision sends its own requests to youtube.com and i.ytimg.com, from the extension's background process and from within the YouTube page, to retrieve public video information, captions or transcripts, and thumbnails. These requests identify the videos concerned. By default they are sent without your YouTube cookies. OneVision retries with your browser's YouTube cookies only when YouTube rejects a cookieless request for the captions or transcript of the video you are watching, or for a Live Rule Sandbox lookup you start; YouTube may associate those retries with your YouTube or Google account in the same way as requests made by the YouTube page itself. Thumbnail requests are always sent without cookies. OneVision paces its requests and backs off when YouTube signals a rate limit. So that YouTube accepts the requests sent from the background process, OneVision applies a browser network rule that sets YouTube's address as their origin and referrer. The rule covers only the four YouTube addresses OneVision uses for video information, captions, and transcripts; applies only to requests the extension itself initiates; does not change any request made by your YouTube tabs; and is removed while OneVision is paused, before you accept the first-run notice, and in Page-Data-Only mode. Google's Privacy Policy governs how YouTube handles these requests.

**6.2 Low-Traffic and Page-Data-Only modes.** Low-Traffic mode, which is on by default, applies stricter pacing and per-page limits, scans one cover thumbnail per video instead of four frames, and skips secondary information lookups for feed cards. Page-Data-Only mode, which is off by default, stops the background requests to youtube.com for video information and captions and removes the network rule described in Section 6.1, so OneVision relies on information already loaded in the YouTube page. In Page-Data-Only mode, OneVision may still fetch thumbnails from i.ytimg.com, request captions for the video you are watching from within the YouTube page, and perform Live Rule Sandbox lookups you start. You can change both modes in Dashboard > Smart AI.

**6.3 Hugging Face (Chrome Web Store version, only if you choose).** If you click to download a Smart AI model pack (EmbeddingGemma-300M and/or SigLIP 2 Base), OneVision downloads public model files directly from Hugging Face (huggingface.co and subdomains of huggingface.co and hf.co). As with any website, Hugging Face receives your IP address and standard browser request information. It does not receive your rules, your YouTube information, or your activity. Hugging Face's own privacy policy governs that information. After the download, Smart AI runs on your device. Versions of OneVision built with the models included ("bundled" builds) do not connect to Hugging Face.

**6.4 No other connections.** OneVision does not connect to any server operated by us and does not use analytics, telemetry, crash-reporting, or advertising services. All of its network requests use HTTPS.

## 7. Sharing of Information

We do not sell, rent, or share your information, and OneVision does not transfer it to anyone apart from the requests to YouTube and Hugging Face described in Section 6. Information leaves your device only if you export it and choose to share it.

## 8. Exports You Create

You can export your rules as a JSON file (Dashboard > My Topics) and, in Advanced mode, export or copy a diagnostic report (Dashboard > Activity & Diagnostics). A file is created only when you click Export or Copy, and nothing is sent anywhere automatically.

A diagnostic report contains technical information, including the OneVision version and build, browser and operating system details, processor, memory, and graphics capabilities, AI model and cache status, settings, timings, scores, and error messages. By default, video IDs, titles, channel names and handles, matched excerpts, and your rule names and keywords are replaced with one-way pseudonyms generated for that export (such as vid_*, chan_*, rule_*, and kw_*). If you tick "Include sensitive data," the report includes those details unredacted; this option is off by default and resets when you leave the page. Please review any report before sharing it, and do not post unredacted reports in public places such as public GitHub issues.

## 9. Information You Send Us Directly

If you contact us by email or report an issue on GitHub, we receive the information you choose to send, such as your email address or GitHub username, your message, and any diagnostic report or file you attach. We use it only to respond to you, to investigate and fix the problem you report, and to improve OneVision's reliability. Our legal basis is our legitimate interest in supporting OneVision and answering you, or taking steps at your request (Article 6(1)(f) and Article 6(1)(b) of the EU General Data Protection Regulation). We read a diagnostic report only when you send it to us for this purpose. We keep this information only as long as needed to handle your request and any follow-up, unless a longer period is required to establish, exercise, or defend legal claims. Content you post on GitHub is public and is also subject to GitHub's terms and privacy statement.

## 10. Chrome Web Store User Data Policy

The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements. In particular:

- OneVision uses data only to provide and improve its single purpose: filtering and highlighting YouTube content according to rules you set.
- Data is not transferred to third parties, except the requests to YouTube and Hugging Face that are necessary for that purpose (Section 6).
- Data is never sold; never used or transferred for personalized advertising; never transferred to advertising platforms, data brokers, or other information resellers; and never used to determine creditworthiness or for lending purposes.
- We do not read your data, except a diagnostic report or other information you choose to send us for support (Section 9).

## 11. Your Choices

- Turn OneVision off at any time with its main switch.
- Use Low-Traffic mode (on by default) or Page-Data-Only mode to reduce or stop OneVision's background requests to YouTube (Dashboard > Smart AI).
- For each rule, choose the YouTube surfaces and sources it uses (title and channel, category, descriptions and tags, thumbnails and video frames, captions and transcripts) and whether it pauses videos during playback.
- Turn off Smart AI understanding and use keyword matching only, or never download a model pack.
- Turn off diagnostic logging, and clear Activity history and diagnostic logs (Dashboard > Activity & Diagnostics).
- Clear cached embeddings or delete downloaded model files (Dashboard > Smart AI, Advanced mode).
- Delete individual rules or all rules (Dashboard > My Topics).
- Uninstall OneVision to remove everything it has stored.

## 12. Your Rights

Information on your device is under your control and can be viewed, exported, or deleted with the options in Section 11; we cannot access or delete it for you because we do not have it. For personal data you send us (Section 9), you may have the right, depending on where you live (including in the EU, the EEA, and the UK), to access, correct, delete, or restrict our use of it, to object to that use, and to receive it in a portable format. To exercise these rights, contact us at the address above. You may also lodge a complaint with a data protection authority, such as Italy's Garante per la protezione dei dati personali or the authority where you live or work.

## 13. Security

OneVision's stored information is protected by your browser profile and device. Anyone with access to your browser profile may be able to see your rules and Activity history, so protect your device and profile accordingly.

## 14. Children

OneVision is a general-audience tool and is not directed to children. We do not knowingly receive personal information from children; if you believe a child has sent us personal information, contact us and we will delete it. Use of YouTube itself remains subject to YouTube's age requirements.

## 15. Changes to This Policy

If we change how OneVision handles information, for example by adding optional paid features, advertising, or any new network connection, we will update this Policy and its "Last updated" date and describe the change prominently in OneVision before it takes effect, asking for your consent where the law or Chrome Web Store policy requires it. The current version is published in the OneVision repository (github.com/st1vms/OneVision) and linked from the Chrome Web Store listing.

## 16. Non-Affiliation

OneVision is an independent extension and is not affiliated with, endorsed by, or sponsored by Google LLC or YouTube. YouTube is a trademark of Google LLC.
