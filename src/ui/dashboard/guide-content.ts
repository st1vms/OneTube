import type { TranslateFn } from '../../shared/i18n/interpolate';

/**
 * Single source of truth for the Dashboard right-hand "Guide & Tips" side panel.
 *
 * MAINTENANCE RULE (see AGENTS.md at the repository root):
 * Whenever features, controls, presets, scoring behaviors, surfaces, model packs,
 * or shortcuts change during future work or refactorings, update this file so
 * the instructions and tips stay accurate.
 */

export type DashboardTabKey = 'rules' | 'builtin' | 'models' | 'logs';

export interface GuideItem {
  label?: string;
  text: string;
}

export interface GuideSection {
  id: string;
  title: string;
  badge?: string;
  badgeTone?: 'neutral' | 'highlight' | 'hide' | 'success' | 'warn';
  summary?: string;
  items: GuideItem[];
  /** Optional hint shown only when Advanced mode is off vs on */
  advancedOnly?: boolean;
  /** Whether the section starts expanded in the side panel */
  defaultOpen?: boolean;
}

export interface TabGuideSpec {
  tab: DashboardTabKey;
  shortLabel: string;
  heading: string;
  intro: string;
  sections: GuideSection[];
}

export const DASHBOARD_TAB_GUIDES: Record<DashboardTabKey, TabGuideSpec> = {
  rules: {
    tab: 'rules',
    shortLabel: 'Topics',
    heading: 'Managing Topics & Rules',
    intro:
      'Create Hide or Highlight topics in any language. Updates apply live to open YouTube tabs with no reload needed.',
    sections: [
      {
        id: 'hide-vs-highlight',
        title: 'Hide vs. Highlight',
        badge: 'Core',
        badgeTone: 'highlight',
        defaultOpen: true,
        items: [
          {
            label: 'Hide (Filter)',
            text: 'Masks matching cards on Home, Subscriptions, Search, Explore hubs (e.g. Music, Gaming, Podcasts), channel pages, and Up Next with a placeholder overlay showing descriptive match tags and hover tooltips for every triggered rule (click "Reveal anyway" anytime to inspect the video with a rose filter highlight and a top-right "Hide" chip button to re-hide it back; reveals reset when you switch pages or Home filter chips), masks active and preloaded Shorts with audio pause/mute (plus a top-right "Hide" chip after revealing), and can pause & blur Watch playback.',
          },
          {
            label: 'Highlight & Pin',
            text: 'Moves matching regular YouTube video cards directly into a scrollable "Highlighted for you" grid at the top of Home, Subscriptions, Explore hubs, and channel pages (a single-column native list on Search, plus "Highlighted Up Next" in the Watch sidebar). Because regular highlighted items use the original YouTube video cards (excluding Shorts), they keep 100% native YouTube controls: native hover-to-play previews with timeline scrubbing, Watch Later / Add to Queue buttons, native three-dot (⋮) menus (Watch Later, Queue, Playlists, Not interested, Don\'t recommend channel — dismissing a video or channel removes it from the highlight panel), native channel/title links, and smooth SPA navigation. Shorts cards inside Home or Search feeds stay compact with a "Short" indicator badge. Whenever new highlighted results arrive while the highlight panel is scrolled out of view on either feed/search or Watch Up Next, a dismissable bottom-right notification pill appears with a live count and a one-click "View" jump button. On YouTube Shorts (/shorts), matching active and preloaded Shorts get a color-coded glow outline and rule tags on the 9:16 frame, and matches appear in a floating "Highlighted Shorts" bar at the bottom-right in their original Shorts feed order with directional Prev/Next jump buttons (navigating inside YouTube\'s live Shorts feed while keeping earlier queue items intact, and automatically opening the direct /shorts/ link if YouTube has already evicted an older Short from the scrollable feed) and Passed / Playing / Up next badges.',
          },
          {
            label: 'Multiple highlight rules',
            text: 'Videos matching the most highlight rules rank first and display a color-coded tag for every matched rule. Next come matches of your rarest rules, then progressively more common ones, so a single match of a specific rule is never buried below many matches of a frequent rule. Hover a tag in the highlight panel or on a highlighted Short to see why it matched.',
          },
          {
            label: 'Hide + Highlight conflicts',
            text: 'Safety wins: a video or Short matching both is never placed in the Highlighted Shelf (or Highlighted Shorts queue) and stays masked in its original position. If an already-highlighted video later matches a Hide rule, it is removed from the Highlighted Shelf and returned to where it was, masked in place (click "Reveal anyway" to inspect it there). When active Hide and Highlight topics share the same keyword(s), a small warning banner appears in the topic editor and on the conflicting topic cards reminding you that the Hide rule takes precedence.',
          },
          {
            label: 'Remember revealed videos',
            text: 'Disabled by default. Turn on "Remember revealed videos" inside any Hide topic (in the Popup or Dashboard) to keep videos, Shorts, and Watch "Continue" overrides manually revealed for that rule visible across page reloads (marked with a "Remember revealed" badge on the topic card). Click the "Hide" chip on any revealed card to forget it again, or toggle the setting off to immediately clear that topic\'s remembered cache.',
          },
        ],
      },
      {
        id: 'sensitivity-and-keywords',
        title: 'Keywords & Match Sensitivity',
        badge: 'Tuning',
        badgeTone: 'neutral',
        defaultOpen: true,
        items: [
          {
            label: 'Keywords & channels',
            text: 'Separate multiple words, phrases, or channel names with commas (e.g. "spiders, tarantula, ragni"). Exact words, plurals, compound hashtags, and minor typos match even without Smart AI. Saving a Hide or Highlight topic with the exact same keyword set as an existing topic is blocked with a warning and an "Edit existing" shortcut.',
          },
          {
            label: 'Strict (85%)',
            text: 'Best for specific creators, artists, or narrow topics. Focuses on direct title/channel matches and authoritative categories while ignoring noisy SEO tags.',
          },
          {
            label: 'Balanced (70%, Recommended)',
            text: 'Great everyday default. Catches direct matches, multilingual synonyms, and closely related thumbnails while keeping tangential SEO tag-stuffing out.',
          },
          {
            label: 'Broad (52%)',
            text: 'Best for discovery highlighters when you also want loosely related videos and related-artist SEO tag hits.',
          },
        ],
      },
      {
        id: 'what-gets-scanned',
        title: 'What Picalu Scans',
        badge: 'Sources',
        badgeTone: 'neutral',
        defaultOpen: true,
        items: [
          {
            label: 'Visibility-first order',
            text: 'Videos and Shorts are checked from top to bottom in the order you see them on screen (and re-prioritized live as you scroll). Direct keyword, channel, category, and 18+ matches apply instantaneously on the page while deeper Smart AI, description, thumbnail, and caption checks finish visible items before off-screen cards.',
          },
          {
            label: 'Video Title',
            text: 'Primary signal across regular videos, Mix playlists, music videos, live streams, and Shorts. Shorts title matching binds to each video ID\'s authoritative metadata (preventing recycled reel titles from leaking across Shorts), and can be toggled independently of Channel Name.',
          },
          {
            label: 'Channel Name',
            text: 'Matches creator names and handles independently of video titles—ideal for hiding or highlighting specific channels without matching unrelated titles, or turning Channel Name off when a creator\'s name collides with your topic. Semantic AI also guards short acronyms and creator handles (like "*Tube" nicknames or slang tags) so unrelated channels do not misfire.',
          },
          {
            label: 'YouTube Category',
            text: 'Matches authoritative YouTube categories (e.g. Music, Gaming, Sports), structured video info attached in YouTube metadata (such as Game titles like "Grand Theft Auto V", Movies/Shows, Podcasts, Courses, Sports, and creator-tagged Video Locations—including safe acronyms like "GTA", "gta 5", "rdr2", or "cs2"), plus Live and Mix playlist status independently of uploader descriptions and tags. When Thumbnails are off, Category + Descriptions & Tags still corroborate genuine music videos while ignoring incidental background-music flags.',
          },
          {
            label: 'Descriptions & Tags',
            text: 'Scans cleaned description lines (ignoring BGM/outro/auto-generated release boilerplate), non-generic YouTube chapters / auto-chapters, and uploader hashtags/tags (preserving hashtags from full long descriptions and superTitle links) separately from YouTube categories. Isolated mentions and sparse hits buried inside crowded SEO tag lists are weighted lower when Title, Channel, Description prose, and Thumbnail do not corroborate the topic.',
          },
          {
            label: 'Thumbnails & Video Frames',
            text: 'Requires a Visual Smart AI pack (Recommended or High Precision). When Smart AI is off, set to Text Only, or a visual model pack is not enabled yet, the Thumbnails source button and checkbox are disabled with a hover tooltip reminding you to enable a visual Smart AI model (while preserving your saved rule setting if you enable vision later). When active, scans the cover thumbnail and mid-video keyframes on cards (plus live sampled frames on /watch); when adding a new topic, the AI checks whether any keyword is visual and auto-toggles Thumbnails accordingly. When a topic has non-visual keywords only and Thumbnails is auto-disabled, a small banner appears on the topic editor and topic card in both the Dashboard and Popup.',
          },
          {
            label: 'Captions & Transcript',
            text: 'Scores spoken subtitles and transcripts (ignoring non-speech cues like [Music] or [Applause]) for both Hide and Highlight rules across cards in a fast background pass, plus live /watch playback pauses for Hide rules. On cards, repeated or corroborated transcript mentions score full strength while isolated single passing mentions in long videos are scaled down so sponsor reads and side remarks do not misfire Balanced/Strict; on /watch, Hide rules scan the full available transcript and pause & blur immediately if any cue matches (matching Live Rule Sandbox, with live on-screen CC fallback on livestreams or when full transcripts are unavailable).',
          },
        ],
      },
      {
        id: 'builtin-rules',
        title: 'Built-in Rules & Special Cards',
        badge: 'Quick Win',
        badgeTone: 'success',
        defaultOpen: false,
        items: [
          {
            label: 'Built-in Rules selector',
            text: 'Open the dedicated Built-in Rules tab in the left sidebar (or switch to the Built-in Rules tab in the toolbar popup) to toggle maintained presets like Hide Sponsored Videos/Shorts and Hide NSFW Content without cluttering My Topics.',
          },
          {
            label: 'Mix, Music & Live cards',
            text: 'YouTube Mixes, music uploads flagged by YouTube (via category, the music-note duration badge, or Content-ID credits), and live streams are enriched automatically with Music & Live metadata. Generic "music" rules verify music identity or require multiple music references across sources so stray #music hashtags or background-music uploads do not false-positive.',
          },
        ],
      },
      {
        id: 'advanced-rules-tools',
        title: 'Advanced Mode & Live Rule Sandbox',
        badge: 'Advanced',
        badgeTone: 'highlight',
        defaultOpen: true,
        advancedOnly: true,
        items: [
          {
            label: 'Live Rule Sandbox',
            text: 'Type any topics or keywords into the rule editor on the left (no need to save first), then paste a YouTube /watch or /shorts URL (or manual text/image) into the Live Rule Sandbox on the right to inspect exact per-source scores (Title, Channel Name, YouTube Category, Description & Tags, Thumbnail, Captions) before saving. Toggling Match Modalities checkboxes or Active Sandbox Sources re-evaluates live immediately—reusing cached video embeddings on the same video, coalescing rapid toggles, and requiring at least one active source before testing or saving. Captions evaluate for both Hide and Highlight rules using the same sustained-topic card scoring (plus /watch single-cue pause checks for Hide rules with Watch Playback enabled).',
          },
          {
            label: 'Per-rule modalities & surfaces',
            text: 'Toggle individual sources (Title, Channel, Category, Desc/Tags, Thumbnails, Captions) directly in the Popup or Dashboard before or after creating any rule, or edit any saved rule in place in the Popup (or in the Dashboard) to restrict target YouTube surfaces.',
          },
          {
            label: 'Exact threshold & backups',
            text: 'Dial confidence from 35% to 98% (96%+ enforces exact title/channel matching) and use Export/Import JSON to back up or share your rules.',
          },
        ],
      },
    ],
  },
  builtin: {
    tab: 'builtin',
    shortLabel: 'Built-in',
    heading: 'Using Built-in Rules',
    intro:
      'Built-in Rules are ready-to-use filters maintained by Picalu. Toggle them here or from the Built-in Rules tab in the toolbar popup—updates apply live to open YouTube tabs.',
    sections: [
      {
        id: 'builtin-overview',
        title: 'Built-in Rules vs. My Topics',
        badge: 'Core',
        badgeTone: 'highlight',
        defaultOpen: true,
        items: [
          {
            label: 'Kept cleanly separate',
            text: 'Built-in rules live in their own selector so they never clutter your Saved Topics list or custom JSON rule exports.',
          },
          {
            label: 'Filter by category',
            text: 'Use the All, Ads & Clutter, and Safety tabs inside the Built-in Rule Selector to quickly browse available presets.',
          },
          {
            label: 'Instant override anytime',
            text: 'Like custom Hide rules, any card or Short masked by a built-in rule includes a "Reveal anyway" button (and Watch pauses include a per-video Continue option).',
          },
        ],
      },
      {
        id: 'builtin-hide-shorts-ads',
        title: 'Hide Sponsored Videos/Shorts',
        badge: 'Zero AI',
        badgeTone: 'success',
        defaultOpen: true,
        items: [
          {
            label: 'Overlay & pause only',
            text: 'Does not block ad network requests, alter video player ad playback, or bypass YouTube ad delivery. Detects Sponsored / Ad cards and Shorts directly from page structure across Shorts, Feeds, Search results, and Watch Up Next with zero AI overhead.',
          },
          {
            label: 'Mute, pause & dismissible mask',
            text: 'Locally masks sponsored video cards across Home, Subscriptions, Explore, Search, and Up Next (with Reveal anyway), pauses, mutes, and covers sponsored Shorts (with Reveal / Continue) as you scroll, and cleans up immediately if YouTube recycles a DOM slot into an organic video or Short.',
          },
        ],
      },
      {
        id: 'builtin-hide-nsfw',
        title: 'Hide NSFW Content',
        badge: 'Safety',
        badgeTone: 'hide',
        defaultOpen: true,
        items: [
          {
            label: 'YouTube 18+ age-restricted flags',
            text: 'Immediately masks videos flagged by YouTube as age-restricted / not family-safe across Feed & Search, Up Next, Shorts, and Watch—even in Basic Mode with AI off.',
          },
          {
            label: 'Explicit text, tags & captions',
            text: 'Screens titles, channel names, descriptions, tags, and /watch spoken captions for explicit NSFW terms and 18+ / 🔞 markers (while avoiding benign numbers like "iOS 18" or "18+ FPS"), plus 100+ language semantic matches when Smart AI is ready.',
          },
          {
            label: 'Visual thumbnail & Watch frame screening',
            text: 'When Smart AI is active with a Visual pack (Recommended or High Precision), also scans thumbnails, mid-video keyframes, and live /watch frames for explicit or suggestive imagery.',
          },
        ],
      },
    ],
  },
  models: {
    tab: 'models',
    shortLabel: 'Smart AI',
    heading: 'Choosing & Tuning Smart AI',
    intro:
      'Optional Smart AI model packs download directly from Hugging Face into local browser storage (receiving only standard download requests, never your rules or YouTube activity) and run on your device—never on developer servers. Bundled builds include the models directly without connecting to Hugging Face. EmbeddingGemma-300M is subject to the Gemma Terms of Use & Prohibited Use Policy; SigLIP 2 Base is licensed under Apache 2.0.',
    sections: [
      {
        id: 'when-you-need-ai',
        title: 'Word Matching vs. Smart AI',
        badge: 'Basics',
        badgeTone: 'highlight',
        defaultOpen: true,
        items: [
          {
            label: 'Basic Mode (AI Off)',
            text: 'Instant exact, plural, hashtag, and typo-tolerant keyword matching on titles, channels, descriptions, tags, and captions with zero model downloads.',
          },
          {
            label: 'Smart AI (On)',
            text: 'Adds EmbeddingGemma-300M multilingual semantic understanding (100+ languages) so topics match related concepts and synonyms, plus multilingual SigLIP 2 visual scanning for thumbnails and video frames.',
          },
        ],
      },
      {
        id: 'picking-a-pack',
        title: 'Which Model Pack Should I Pick?',
        badge: 'Packs',
        badgeTone: 'neutral',
        defaultOpen: true,
        items: [
          {
            label: 'Recommended (Smart & Visual)',
            text: 'Best balance of speed and memory. Runs both EmbeddingGemma multilingual text AI and SigLIP 2 thumbnail/frame vision on WebGPU (when available) for the lowest scrolling latency across 100+ languages.',
          },
          {
            label: 'Fast & Lightweight (Text Only)',
            text: 'Smallest download (~209 MB) and lowest RAM usage for older laptops or when you only want text, channel, description, and caption matching. When Picalu detects a CPU-only device without WebGPU, Smart AI displays a pre-download notice and highlights this pack as "Best for CPU-only". It shares downloaded EmbeddingGemma weights with Recommended (Smart & Visual), so both show as Installed once Recommended is downloaded and switch without re-downloading.',
          },
          {
            label: 'High Precision (q8 Text + WebGPU Visual)',
            text: 'Upgrades to 8-bit EmbeddingGemma text AI (runs on CPU WASM because 8-bit dynamic quantization is CPU-only) paired with FP16 WebGPU SigLIP 2 visual scanning (falling back to q4 vision on CPU/WASM) for maximum precision.',
          },
        ],
      },
      {
        id: 'performance-and-cache',
        title: 'Performance, Cache & Storage',
        badge: 'Tips',
        badgeTone: 'success',
        defaultOpen: true,
        items: [
          {
            label: 'Resumable parallel downloader',
            text: 'Model files download up to 3 streams in parallel with live MB/s throughput, ETA, setup stage stepper, and per-file progress. You can Pause anytime (even close Chrome and pick up later via HTTP Range resume), Resume where you left off, or Cancel cleanly from either Smart AI or the toolbar popup.',
          },
          {
            label: 'Works offline after download & waits cleanly on startup',
            text: 'Weights stay cached locally in browser Cache Storage. While Smart AI is downloading, initializing, or clearing its cache, Picalu shows the yellow-dot busy toolbar icon and pauses video, Shorts, and Watch checks so every evaluation waits until full Smart AI is ready (with no partial keyword-only checks).',
          },
          {
            label: 'Embedding cache & Retry Loading',
            text: 'Scored video, channel, and topic vectors—plus built-in AI startup anchor embeddings—are cached in IndexedDB so repeat visits and backend switches resolve quickly without recomputing static anchors. Use Clear Embedding Cache to force fresh scoring, or click Retry Loading if initialization fails.',
          },
          {
            label: 'Hardware & FPS (Advanced)',
            text: 'Auto prefers WebGPU when available, verifies WebGPU device readiness and text embedding accuracy at startup, and automatically falls back to CPU (WASM) if a GPU driver cannot initialize or produces inaccurate results. Lower Watch Frame Sampling FPS (e.g. 0.5 FPS) to save battery, or raise it (up to 2.0 FPS) for faster visual Watch pauses.',
          },
        ],
      },
      {
        id: 'youtube-requests-privacy',
        title: 'YouTube Requests & Privacy',
        badge: 'Privacy',
        badgeTone: 'success',
        defaultOpen: true,
        items: [
          {
            label: 'Page-Data-Only mode',
            text: 'Turn On to stop background youtube.com metadata and caption requests while browsing (and automatically unregister Picalu\'s header rule) so Picalu relies on data already loaded in the YouTube page (titles, channels, page snippets, Live/18+ badges, and Watch/Shorts metadata). In this mode, Picalu may still fetch thumbnails from i.ytimg.com, request captions for the video you are watching from within the YouTube page, and run Live Rule Sandbox lookups you start. Turn Off when you want Picalu to fetch full descriptions, tags, categories, and card captions for visible cards.',
          },
          {
            label: 'Low-Traffic mode (Recommended)',
            text: 'On by default for minimal YouTube traffic: uses stricter rate pacing and per-page request budgets, scans 1 cover thumbnail per visible card instead of 4 keyframes, and skips secondary /next structured-info lookups. Turn Off if you want 4-frame thumbnail scanning and extra /next structured info (Games, Shows, Locations, Content-ID Music) on visible cards.',
          },
          {
            label: 'Built-in safeguards (always active)',
            text: 'Picalu always prioritizes passive page data, enriches only cards near the viewport, stops background lookups immediately once a Hide rule matches, strips cookies from background card lookups, and backs off automatically on HTTP 429/503 rate limits.',
          },
        ],
      },
    ],
  },
  logs: {
    tab: 'logs',
    shortLabel: 'Activity',
    heading: 'Auditing Activity & Debugging',
    intro:
      'Review every Hidden, Highlighted, or Paused video locally to fine-tune your rules and troubleshoot unexpected matches.',
    sections: [
      {
        id: 'reading-activity',
        title: 'Using Activity History',
        badge: 'Audit',
        badgeTone: 'highlight',
        defaultOpen: true,
        items: [
          {
            label: 'All-Time Stats vs. Popup',
            text: 'This page tracks cumulative All-Time Stats across all YouTube pages until you click Clear History, whereas the toolbar popup displays live "This page" rule-matched counts strictly for the active YouTube tab.',
          },
          {
            label: 'Filter & search',
            text: 'Filter by Hidden, Highlighted, or Paused, or search by video title, channel name, video ID, topic name, surface, or match source.',
          },
          {
            label: 'Detailed match reasons',
            text: 'Each row explains the exact trigger—Title, Channel name, YouTube Category / Game / Video Info / Location / Live / Mix, Video Tags (with matched tag count), Description, Thumbnail / Text + Thumbnail AI, Captions, Video Frame, Shorts Ad, or Age-Restricted (18+) flag—plus multi-topic match badges.',
          },
          {
            label: 'Automated checks',
            text: 'Picalu highlights actionable setup or runtime notices automatically (such as un-downloaded Smart AI packs, Text-Only mode with Thumbnail rules, worker memory resets, or DRM-protected Watch frames).',
          },
        ],
      },
      {
        id: 'tuning-from-logs',
        title: 'Fixing False Positives or Misses',
        badge: 'Tips',
        badgeTone: 'warn',
        defaultOpen: true,
        items: [
          {
            label: 'Too many unexpected matches?',
            text: 'Raise that topic to Strict (85%), toggle off noisy sources (like Thumbnails or Desc/Tags) directly in the Popup or Dashboard, and test the video URL in the Live Rule Sandbox.',
          },
          {
            label: 'Missing videos you expected?',
            text: 'Try Broad (52%), add 1–2 synonym keywords, verify the target YouTube surface is checked, and confirm Smart AI is ready.',
          },
        ],
      },
      {
        id: 'diagnostics-export',
        title: 'Diagnostic Logs & Privacy-Safe Export',
        badge: 'Advanced',
        badgeTone: 'neutral',
        defaultOpen: true,
        advancedOnly: true,
        items: [
          {
            label: 'Redacted by default',
            text: 'Standard diagnostic exports replace video IDs, Mix seed IDs, titles, channel names/handles, matched excerpts, and your rule names/keywords with consistent per-export pseudonyms while never logging cookies, tokens, or search queries—safe for general bug reports.',
          },
          {
            label: 'Sensitive data opt-in',
            text: 'Check "Include sensitive data" only when reproducing a specific false positive or missed video that requires exact titles or keywords. It resets when you leave the tab—avoid posting unredacted files on public issue trackers.',
          },
          {
            label: 'Inspect payloads inline',
            text: 'Filter events by level, category, or source (Worker, Service Worker, Offscreen, Content Script, Dashboard / UI) and click any Data cell to expand its full JSON payload.',
          },
        ],
      },
    ],
  },
};

export function getLocalizedTabGuide(
  tab: DashboardTabKey,
  t: TranslateFn
): TabGuideSpec {
  const base = DASHBOARD_TAB_GUIDES[tab];
  return {
    tab,
    shortLabel: t(`${tab}.shortLabel`),
    heading: t(`${tab}.heading`),
    intro: t(`${tab}.intro`),
    sections: base.sections.map((section) => ({
      ...section,
      title: t(`${tab}.${section.id}.title`),
      badge: section.badge ? t(`${tab}.${section.id}.badge`) : undefined,
      summary: section.summary ? t(`${tab}.${section.id}.summary`) : undefined,
      items: section.items.map((item, idx) => ({
        label: item.label ? t(`${tab}.${section.id}.item${idx}.label`) : undefined,
        text: t(`${tab}.${section.id}.item${idx}.text`),
      })),
    })),
  };
}

export function getLocalizedGlobalQuickTips(t: TranslateFn): GuideItem[] {
  return GLOBAL_QUICK_TIPS.map((tip, idx) => ({
    label: tip.label ? t(`global.${idx}.label`) : undefined,
    text: t(`global.${idx}.text`),
  }));
}

export const GLOBAL_QUICK_TIPS: GuideItem[] = [
  {
    label: 'Popup tabs, theme & icon states',
    text: 'The Picalu icon in the toolbar and UI header reflects live status at a glance: blue when active, yellow-dot busy while Smart AI is downloading, loading, or clearing cache (checks pause cleanly until ready), and grey when Picalu is turned off. Click the Picalu icon in the Popup or Dashboard header to visit the official website (picalu.app). Click the toolbar icon to see live "This page" counts (or "Open YouTube" from other tabs), switch across the My Rules, New Rule, and Built-in Rules tabs, or toggle Picalu, Light/Dark theme, and Advanced mode in the pinned footer.',
  },
  {
    label: 'Language, Light/Dark theme & GitHub links',
    text: 'Choose Auto (Browser) or any of 21 supported interface languages (including RTL Arabic and Hebrew) in the Dashboard sidebar, Popup, or first-run screen—open YouTube overlays update live. The Popup and Dashboard also follow your browser\'s Light or Dark mode automatically; click the Sun/Moon button to override it anytime, or use the GitHub and Bug buttons to visit the repository or report an issue.',
  },
  {
    label: 'Advanced mode',
    text: 'Toggle "Advanced mode" at the bottom-left sidebar to unlock the Live Rule Sandbox, exact % thresholds, per-source checkboxes, JSON export, hardware settings, and diagnostic logs.',
  },
  {
    label: 'On-device AI & YouTube request controls',
    text: 'Before Picalu processes any YouTube page, a first-run notice explains what it reads, requests, and stores locally. Matching and AI run on your device with no developer servers or tracking; in Smart AI → YouTube Requests & Privacy you can also enable Page-Data-Only mode or tune Low-Traffic mode (on by default).',
  },
  {
    label: 'Privacy & Legal',
    text: 'Click "Privacy & Legal" at the bottom of the left sidebar anytime to review Picalu\'s non-affiliation disclaimer, privacy summary, links to the full Privacy Policy and Terms of Use, Gemma & SigLIP 2 model terms, source-available license, and third-party open-source library licenses.',
  },
];
