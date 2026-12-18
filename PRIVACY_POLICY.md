# Picalu Privacy Policy

**Effective date:** December 18, 2026  
**Last updated:** December 18, 2026  
**Publisher and controller:** Stefano Raneri (established in Italy)  
**Contact:** stefano.maria.salvatore@gmail.com  

## 1. Summary

This Policy explains how Picalu—both the Picalu browser extension and the Picalu website at https://picalu.app (the "Website")—handles information.

Picalu is a browser extension for Chromium-based browsers (Manifest V3) that filters, highlights, deduplicates, and monitors YouTube content according to rules you set. It does not process any YouTube page until you accept its first-run notice by selecting "Agree and continue." Its keyword matching and AI analysis run on your device. We do not operate servers for the extension, and neither the extension nor the Website contains analytics, telemetry, or advertising code. We never receive your rules, your activity history, or the YouTube content Picalu analyzes, and we do not sell or share that information.

To work, the extension connects to two outside services: YouTube, to retrieve information about the videos you see, and Hugging Face, only if you choose to download a Smart AI model pack. Section 6 explains what each of them receives. The Website is a static site hosted on GitHub Pages with no cookies or tracking; Section 10 explains what happens when you visit it.

## 2. Who Is Responsible for This Policy

Picalu and the Website are published by Stefano Raneri ("we," "us," or "our"), established in Italy. Questions about this Policy or about our data practices can be sent to stefano.maria.salvatore@gmail.com.

Because the Picalu extension processes your information on your own device, we do not collect or hold that information. Under the EU General Data Protection Regulation ("GDPR"), we act as data controller only for personal data you send us directly (Section 9) and for making the Website available through our hosting provider (Section 10).

## 3. Information Picalu Processes on Your Device

**3.1 Your rules and settings.** Topic labels, keywords, channel names, match thresholds, the YouTube surfaces and sources each rule uses, highlight colors, per-rule preferences (such as optional "Remember revealed videos" on Hide rules, off by default), built-in rule toggles (such as "Hide Sponsored Videos/Shorts" and "Hide NSFW Content"), Smart AI and hardware preferences, network settings (Low-Traffic and Page-Data-Only modes), interface preferences (including Light/Dark theme and interface language preference), and a record that you accepted the first-run notice and when.

**3.2 YouTube page content and video information.** When you browse www.youtube.com, Picalu reads the YouTube pages you open, including the data those pages receive from YouTube, to identify the videos and Shorts displayed. For those videos it processes video IDs, titles, channel names and links, descriptions, tags, categories, structured information (such as game, show, location, and chapters), captions and transcripts, age-restriction and sponsored-content labels, and thumbnails.

**3.3 Video frames.** When a rule is set to pause and blur matching videos during playback and visual matching is active, Picalu samples downscaled frames from the video playing on YouTube watch pages at a low rate (0.5 frames per second by default, adjustable in Advanced mode). Frames are analyzed in memory and are never saved.

**3.4 Content you provide for testing.** In the Live Rule Sandbox (Advanced mode), you can paste a YouTube link, enter a title or caption snippet, or select an image file from your computer to test your rules. Picalu retrieves the linked video's public information from YouTube and analyzes everything on your device. Images you select are not uploaded anywhere.

**3.5 Information Picalu derives.** Picalu creates numerical representations ("embeddings") of video text, thumbnails, captions, channels, and your rules, together with match scores and results, to decide what to hide, highlight, or pause.

**3.6 Activity history and diagnostic logs.** Each time Picalu hides, highlights, or pauses a video, it records a local Activity history entry with the video ID, title, channel name, the rule involved, the matched excerpt, and the score, so you can see why it acted. Picalu also keeps technical diagnostic logs, which you can view in Advanced mode. Diagnostic logging is on by default and can be turned off in Dashboard > Activity & Diagnostics. Picalu is designed so that cookies, authentication headers, API keys, signed caption URLs, search queries and other URL parameters, raw images or frames, embedding vectors, and full descriptions or transcripts are not written to either log.

## 4. How Picalu Uses This Information

Picalu uses the information described above only to provide the features you see in the extension: matching videos against your rules; hiding, masking, highlighting, deduplicating, or pausing them; showing why a video matched; displaying page statistics; and helping you troubleshoot. It is not used for advertising, profiling, or any purpose unrelated to these features.

## 5. Where Information Is Stored and for How Long

Everything Picalu keeps is stored in your browser profile on your device:

- chrome.storage.local: your rules, settings, cumulative counts, and—only for Hide rules where you explicitly enable "Remember revealed videos"—the YouTube video IDs you manually revealed for each such rule (capped per rule and cleared immediately when you turn the setting off or delete the rule).
- IndexedDB: cached embeddings for videos you encountered (stored with each video ID up to the limit you set, 5,000 videos by default), rules, channels, and built-in AI startup anchor vectors (kept locally for fast reloads); Activity history (up to the limit you set, 1,000 entries by default); diagnostic logs (up to 4,000 entries by default); and temporary progress data while a model pack downloads.
- Cache Storage: downloaded AI model files.
- localStorage: minor interface state, such as your Light/Dark theme preference (`ytai_ui_theme`), interface language preference (`ytai_ui_lang`), and whether the Guide panel is collapsed.

Information retrieved from YouTube is also held briefly in memory while Picalu runs. Frames and images are processed in memory only. Stored information remains until it is replaced under these limits, you delete it, or you uninstall Picalu; your browser removes the extension's storage when you uninstall it. Because the embedding cache and Activity history list videos that appeared on your YouTube pages, they reflect part of your YouTube browsing.

## 6. Network Connections

**6.1 YouTube.** To evaluate the videos that appear on your YouTube pages, and videos you test in the Live Rule Sandbox, Picalu sends its own requests to youtube.com and i.ytimg.com, from the extension's background process and from within the YouTube page, to retrieve public video information, captions or transcripts, and thumbnails. These requests identify the videos concerned. By default they are sent without your YouTube cookies. Picalu retries with your browser's YouTube cookies only when YouTube rejects a cookieless request for the captions or transcript of the video you are watching, or for a Live Rule Sandbox lookup you start; YouTube may associate those retries with your YouTube or Google account in the same way as requests made by the YouTube page itself. Thumbnail requests are always sent without cookies. Picalu paces its requests and backs off when YouTube signals a rate limit. So that YouTube accepts the requests sent from the background process, Picalu applies a browser network rule that sets YouTube's address as their origin and referrer. The rule covers only the four YouTube addresses Picalu uses for video information, captions, and transcripts; applies only to requests the extension itself initiates; does not change any request made by your YouTube tabs; and is removed while Picalu is paused, before you accept the first-run notice, and in Page-Data-Only mode. Google's Privacy Policy governs how YouTube handles these requests.

**6.2 Low-Traffic and Page-Data-Only modes.** Low-Traffic mode, which is on by default, applies stricter pacing and per-page limits, scans one cover thumbnail per video instead of four frames, and skips secondary information lookups for feed cards. Page-Data-Only mode, which is off by default, stops the background requests to youtube.com for video information and captions and removes the network rule described in Section 6.1, so Picalu relies on information already loaded in the YouTube page. In Page-Data-Only mode, Picalu may still fetch thumbnails from i.ytimg.com, request captions for the video you are watching from within the YouTube page, and perform Live Rule Sandbox lookups you start. You can change both modes in Dashboard > Smart AI.

**6.3 Hugging Face (Chrome Web Store version, only if you choose).** If you click to download a Smart AI model pack (EmbeddingGemma-300M and/or SigLIP 2 Base), Picalu downloads public model files directly from Hugging Face (huggingface.co and subdomains of huggingface.co and hf.co). As with any website, Hugging Face receives your IP address and standard browser request information. It does not receive your rules, your YouTube information, or your activity. Hugging Face's own privacy policy governs that information. After the download, Smart AI runs on your device. Versions of Picalu built with the models included ("bundled" builds) do not connect to Hugging Face.

**6.4 No other connections.** Picalu does not connect to any server operated by us and does not use analytics, telemetry, crash-reporting, or advertising services. All of its network requests use HTTPS.

## 7. Sharing of Information

We do not sell, rent, or share your information, and Picalu does not transfer it to anyone apart from the requests to YouTube and Hugging Face described in Section 6. Information leaves your device only if you export it and choose to share it.

## 8. Exports You Create

You can export your rules as a JSON file (Dashboard > My Topics) and, in Advanced mode, export or copy a diagnostic report (Dashboard > Activity & Diagnostics). A file is created only when you click Export or Copy, and nothing is sent anywhere automatically.

A diagnostic report contains technical information, including the Picalu version and build, browser and operating system details, processor, memory, and graphics capabilities, AI model and cache status, settings, timings, scores, and error messages. By default, video IDs, titles, channel names and handles, matched excerpts, and your rule names and keywords are replaced with one-way pseudonyms generated for that export (such as vid_*, chan_*, rule_*, and kw_*). If you tick "Include sensitive data," the report includes those details unredacted; this option is off by default and resets when you leave the page. Please review any report before sharing it, and do not post unredacted reports in public places such as public GitHub issues.

## 9. Information You Send Us Directly

If you contact us by email, report an issue on GitHub, or reach out through our Discord community, we receive the information you choose to send, such as your email address, GitHub or Discord username, your message, and any diagnostic report or file you attach. Providing this information is voluntary, though your contact details and message content are needed for us to reply or investigate your request.

We use this information only to respond to you, investigate and fix the problem you report, and improve Picalu's reliability. Our legal basis under the GDPR is our legitimate interest in supporting Picalu and answering your inquiry, or taking steps at your request prior to entering into or performing an agreement (Article 6(1)(f) and Article 6(1)(b) GDPR). We read a diagnostic report only when you send it to us for this purpose, and we do not use personal data you send us for automated decision-making or profiling within the meaning of Article 22 GDPR.

Support emails sent to stefano.maria.salvatore@gmail.com are processed through Google LLC's Gmail service, which acts as our email hosting provider. We retain direct email correspondence only as long as needed to handle your request and any follow-up—ordinarily deleting resolved support emails within 12 months—unless a longer period is required to establish, exercise, or defend legal claims.

Content you post in public GitHub issues or on community Discord channels is visible to other users and is also governed by GitHub's General Privacy Statement (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) or Discord's Privacy Policy (https://discord.com/privacy), as applicable. Please do not post unredacted diagnostic reports or private information in public GitHub issues or community Discord channels.

## 10. The Picalu Website (picalu.app)

**10.1 Hosting and server logs.** The Website at https://picalu.app is a static site hosted directly on GitHub Pages, a hosting service operated by GitHub, Inc. (United States), with no separate CDN or proxy operated by us. When you visit the Website, your browser connects directly to GitHub Pages, which receives and may temporarily log your IP address and standard HTTP request metadata (such as the requested path, date and time, referrer URL, and browser user agent) in order to deliver the pages, prevent abuse, and maintain the security and reliability of the hosting service. We do not receive or have access to those server logs. Making the Website available through GitHub Pages is based on our legitimate interest in securely and reliably providing project documentation and download links (Article 6(1)(f) GDPR). GitHub's processing of hosting logs is further described in GitHub's General Privacy Statement (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**10.2 No cookies, trackers, or third-party assets.** The Website sets no cookies and uses no analytics, telemetry, advertising scripts, tracking pixels, external embeds, or remote font/asset CDNs. The interactive simulator on the Website runs entirely in your browser using built-in sample data and does not send any information anywhere.

**10.3 Local theme and language preferences.** If you toggle between Dark and Light mode or select a display language on the Website, your choices are saved in your browser's `localStorage` under the keys `picalu_site_theme` and `picalu_site_lang` so the site remembers your preferred appearance and language across visits (a one-time language-suggestion dismissal is kept only in `sessionStorage` for your current tab). This storage is strictly functional, never leaves your device, is not used for tracking, and can be cleared at any time in your browser's site-data settings.

**10.4 External links.** The Website links to external services such as GitHub, Discord, the Chrome Web Store, and Google's Gemma terms. Once you follow an external link, the privacy policy of that third-party service governs your visit.

## 11. International Data Transfers

GitHub, Inc. (which operates GitHub Pages and GitHub Issues), Google LLC (which operates Gmail), and Discord Inc. (if you contact us via Discord) are based in the United States. Accordingly, when you visit the Website or send us inquiries through those channels as described in Sections 9 and 10, personal data may be transferred to and processed in countries outside the European Economic Area ("EEA") and the United Kingdom.

Those service providers rely on recognized transfer safeguards under Chapter V of the GDPR, including certification under the EU–US Data Privacy Framework (and the UK Extension thereto, where applicable) and/or the European Commission's Standard Contractual Clauses. Further details are available in each provider's privacy documentation:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (optional Smart AI model downloads in the extension): https://huggingface.co/privacy

## 12. Chrome Web Store User Data Policy

The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements. In particular:

- Picalu uses data only to provide and improve its single purpose: filtering and highlighting YouTube content according to rules you set.
- Data is not transferred to third parties, except the requests to YouTube and Hugging Face that are necessary for that purpose (Section 6).
- Data is never sold; never used or transferred for personalized advertising; never transferred to advertising platforms, data brokers, or other information resellers; and never used to determine creditworthiness or for lending purposes.
- We do not read your data, except a diagnostic report or other information you choose to send us for support (Section 9).

## 13. Your Choices

- Turn Picalu off at any time with its main switch.
- Use Low-Traffic mode (on by default) or Page-Data-Only mode to reduce or stop Picalu's background requests to YouTube (Dashboard > Smart AI).
- For each rule, choose the YouTube surfaces and sources it uses (title and channel, category, descriptions and tags, thumbnails and video frames, captions and transcripts) and whether it pauses videos during playback.
- Turn off Smart AI understanding and use keyword matching only, or never download a model pack.
- Turn off diagnostic logging, and clear Activity history and diagnostic logs (Dashboard > Activity & Diagnostics).
- Clear cached embeddings or delete downloaded model files (Dashboard > Smart AI, Advanced mode).
- Delete individual rules or all rules (Dashboard > My Topics).
- Clear the Website's local theme and language preferences (`picalu_site_theme` and `picalu_site_lang`) at any time through your browser's site-data settings.
- Uninstall Picalu to remove everything it has stored.

## 14. Your Rights

Information stored by the extension on your device is under your control and can be viewed, exported, or deleted with the options in Section 13; we cannot access or delete it for you because we do not have it. For personal data processed in connection with Sections 9 and 10, you may have the right, depending on where you live (including in the EU, the EEA, and the UK), to access, correct, delete, or restrict our use of it, to object on grounds relating to your particular situation to processing based on legitimate interests (Article 21 GDPR), and to receive data you provided in a portable format. Because we do not receive or have access to GitHub Pages server logs (Section 10.1), requests concerning those hosting logs should be directed to GitHub under its General Privacy Statement.

To exercise your rights with respect to data we hold, contact us at the email address above. You also have the right to lodge a complaint with a supervisory data protection authority, such as Italy's Garante per la protezione dei dati personali (https://www.garanteprivacy.it) or the authority where you habitually reside, work, or where an alleged infringement occurred.

## 15. Security

Picalu's stored information is protected by your browser profile and device. Anyone with access to your browser profile may be able to see your rules and Activity history, so protect your device and profile accordingly. The Website is served over HTTPS, and all network requests made by the extension use HTTPS.

## 16. Children

Picalu is a general-audience tool and is not directed to children. We do not knowingly receive personal information from children; if you believe a child has sent us personal information, contact us and we will delete it. Use of YouTube itself remains subject to YouTube's age requirements.

## 17. Changes to This Policy

If we change how Picalu or the Website handles information, for example by adding optional paid features, advertising, or any new network connection, we will update this Policy and its "Last updated" date and describe the change prominently in Picalu before it takes effect, asking for your consent where the law or Chrome Web Store policy requires it. The current version is published in the Picalu repository (github.com/st1vms/Picalu), on the Website (https://picalu.app/privacy.html), and linked from the Chrome Web Store listing.

## 18. Non-Affiliation

Picalu is an independent extension and is not affiliated with, endorsed by, or sponsored by Google LLC or YouTube. YouTube is a trademark of Google LLC.
