import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  fetchVideoMetadataForCard,
  fetchYouTubeVideoBundle,
  parseYouTubeWatchHtml,
} from '../../src/background/fetcher';
import {
  buildTagsSemanticText,
  normalizeYouTubeCategoryTag,
  sanitizeVideoDescription,
  sanitizeVideoTags,
} from '../../src/shared/description-utils';
import {
  calibrateCosineToConfidence,
  calibrateTextWithContext,
  evaluateRulesHybrid,
  l2Normalize,
  scaleCategoryMatchScore,
  scaleTagMatchScore,
} from '../../src/offscreen/scorer';
import { createNewRule } from '../../src/shared/storage';

function isYtImgUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).hostname === 'i.ytimg.com';
  } catch {
    return false;
  }
}

describe('Descriptions & Tags Sanitization and Scoring', () => {
  it('strips URLs, boilerplate promos, disclaimers, timestamps, and platform spam tags while keeping real topic content', () => {
    const rawDesc = [
      '0:00 Intro',
      'Deep dive into Grand Theft Auto 6 map leaks and Vice City details! #gta6 #shorts #viral #fyp',
      'Follow me on Instagram: https://instagram.com/example',
      'Business inquiries: promo@example.com',
      'Affiliate link: https://amzn.to/3gta6X',
      'Copyright Disclaimer under Section 107 of the copyright act 1976',
      'Subscribe and hit the bell for more!',
    ].join('\n');

    const sanitized = sanitizeVideoDescription(rawDesc);
    expect(sanitized.lines).toHaveLength(1);
    expect(sanitized.lines[0]).toContain('Grand Theft Auto 6 map leaks');
    expect(sanitized.lines[0]).not.toContain('amzn.to');
    expect(sanitized.lines[0]).not.toContain('#shorts');
    expect(sanitized.lines[0]).not.toContain('#viral');
    expect(sanitized.summaryText).toContain('Grand Theft Auto 6 map leaks');

    const tags = sanitizeVideoTags(
      ['shorts', 'viral', 'GTA 6', 'Rockstar Games', 'fyp', '2026', 'gta6'],
      rawDesc
    );
    expect(tags).toEqual(['GTA 6', 'Rockstar Games']);
    expect(buildTagsSemanticText(tags)).toBe('GTA 6, Rockstar Games');
  });

  it('matches video/Shorts via tags and description lines, prevents cross-line false multi-word matches, and respects modalities.description toggle', () => {
    const gtaRule = createNewRule({
      name: 'GTA 6',
      type: 'filter',
      keywords: ['gta 6'],
      threshold: 0.65,
    });
    const ww2Rule = createNewRule({
      name: 'WW2',
      type: 'filter',
      keywords: ['world war 2'],
      threshold: 0.65,
    });

    // 1. Vague clickbait title, but hidden YouTube tag "gta6" triggers description_tags!
    const tagHit = evaluateRulesHybrid({
      videoId: 'vTag1111111',
      surface: 'shorts',
      ruleSetHash: 'h1',
      combinedText: "You Won't Believe What Happened! — RandomCreator",
      descriptionLines: ['Check this out!'],
      tags: ['gta6', 'gaming'],
      rules: [gtaRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(tagHit.topFilter?.modality).toBe('description_tags');
    expect(tagHit.topFilter?.matchSource).toBe('tag');
    expect(tagHit.topFilter?.matchedExcerpt).toBe('#gta6');
    // Focused 2-tag Short clears Balanced (65%) & Strict (80%) while ranking below Title/Channel (98%)
    expect(tagHit.topFilter?.score).toBeGreaterThanOrEqual(0.8);
    expect(tagHit.topFilter?.score).toBeLessThan(0.9);

    // 2. Scattered tokens across SEPARATE lines ("world" on line 1, "war" on line 2, "2" on line 3) must NOT false-positive!
    const scatteredMiss = evaluateRulesHybrid({
      videoId: 'vScat222222',
      surface: 'watch',
      ruleSetHash: 'h1',
      combinedText: 'Daily Vlog — Traveler',
      descriptionLines: [
        'Best street food around the world',
        'Reading War and Peace on the train',
        'Episode 2 of our summer trip',
      ],
      tags: ['world', 'war', '2'],
      rules: [ww2Rule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(scatteredMiss.topFilter).toBeNull();

    // 3. Respects modalities.description = false
    const descDisabledRule = createNewRule({
      name: 'GTA 6 Title Only',
      type: 'filter',
      keywords: ['gta 6'],
      threshold: 0.65,
      modalities: { text: true, description: false, visual: false, captions: false },
    });
    const disabledRes = evaluateRulesHybrid({
      videoId: 'vDis3333333',
      surface: 'shorts',
      ruleSetHash: 'h1',
      combinedText: 'Clickbait Title — Creator',
      descriptionLines: ['Full GTA 6 gameplay leak'],
      tags: ['gta 6'],
      rules: [descDisabledRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(disabledRes.topFilter).toBeNull();

    // 4. Semantic MiniLM embedding match on descriptionEmbedding triggers description_tags
    const kwVec = l2Normalize(new Float32Array([1, 0, 0]));
    const descVec = l2Normalize(new Float32Array([0.55, 0.835, 0]));
    const semRes = evaluateRulesHybrid({
      videoId: 'vSem4444444',
      surface: 'watch',
      ruleSetHash: 'h1',
      combinedText: 'Unrelated Title — Creator',
      descriptionLines: ['Exploring Vice City open world gameplay'],
      descriptionEmbedding: descVec,
      rules: [gtaRule],
      ruleEmbeddingsMap: new Map([[gtaRule.id, { textVectors: [kwVec], visualVectors: [] }]]),
      inferenceMs: 2,
      fromCache: false,
    });
    expect(semRes.topFilter?.modality).toBe('description_tags');
    expect(semRes.topFilter?.score).toBeGreaterThanOrEqual(0.8);
  });

  it('extracts topical YouTube categories (like Music) and Live tags while skipping generic categories so Mix, music, and live cards match reliably', () => {
    expect(normalizeYouTubeCategoryTag('Music')).toBe('Music');
    expect(normalizeYouTubeCategoryTag('Gaming')).toBe('Gaming');
    expect(normalizeYouTubeCategoryTag('People & Blogs')).toBeNull();
    expect(normalizeYouTubeCategoryTag('Entertainment')).toBeNull();

    const musicWatchHtml = `
      <script>
        var ytInitialPlayerResponse = {
          "videoDetails": {
            "videoId": "jfKfPfyJRdk",
            "title": "lofi hip hop radio - beats to relax/study to",
            "author": "Lofi Girl",
            "shortDescription": "Listen on Spotify! Chill beats 24/7.",
            "keywords": ["lofi", "beats", "study"],
            "isLiveContent": true
          },
          "microformat": {
            "playerMicroformatRenderer": {
              "category": "Music"
            }
          }
        };
      </script>
    `;
    const parsed = parseYouTubeWatchHtml(musicWatchHtml);
    expect(parsed.category).toBe('Music');
    expect(parsed.isLive).toBe(true);
    expect(parsed.tags).toContain('Music');
    expect(parsed.tags).toContain('Live');

    const musicFilter = createNewRule({
      name: 'Music',
      type: 'filter',
      keywords: ['music'],
      threshold: 0.65,
    });
    const musicHighlighter = createNewRule({
      name: 'Highlight Music',
      type: 'highlighter',
      keywords: ['music'],
      threshold: 0.65,
      glowColor: '#38bdf8',
    });

    // Live music video without "music" in title matches both filter & highlighter via authoritative category!
    const liveRes = evaluateRulesHybrid({
      videoId: 'jfKfPfyJRdk',
      surface: 'feed',
      ruleSetHash: 'h-music',
      combinedText: 'lofi hip hop radio - beats to relax/study to — Lofi Girl',
      titleText: 'lofi hip hop radio - beats to relax/study to',
      channelText: 'Lofi Girl',
      descriptionLines: sanitizeVideoDescription(parsed.description).lines,
      tags: sanitizeVideoTags(parsed.tags, parsed.description),
      category: parsed.category ?? undefined,
      isLive: parsed.isLive,
      rules: [musicFilter, musicHighlighter],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(liveRes.topFilter?.modality).toBe('description_tags');
    expect(liveRes.topFilter?.matchSource).toBe('category');
    expect(liveRes.topFilter?.matchedExcerpt).toBe('Music');
    expect(liveRes.topFilter?.score).toBeGreaterThanOrEqual(0.9);
    expect(liveRes.topFilter?.score).toBeLessThan(0.95);
    expect(liveRes.topHighlighter?.modality).toBe('description_tags');
    expect(liveRes.topHighlighter?.matchSource).toBe('category');

    // Mix card ("Il mio mix") enriched with seed track's Music category matches "music" (NOT "food"!)
    const foodFilter = createNewRule({
      name: 'Food',
      type: 'filter',
      keywords: ['food'],
      threshold: 0.65,
    });
    const mixRes = evaluateRulesHybrid({
      videoId: 'mix:RDMMmixVid12345',
      surface: 'feed',
      ruleSetHash: 'h-music',
      combinedText: 'Il mio mix — Queen, Coldplay, Muse',
      descriptionLines: ['Queen – Bohemian Rhapsody — Queen Official'],
      tags: ['Mix', 'Queen', 'Rock', 'Music'],
      rules: [musicFilter, foodFilter],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(mixRes.topFilter?.ruleName).toBe('Music');
    expect(mixRes.allMatches.some((m) => m.ruleName === 'Food')).toBe(false);
  });

  it('fetchVideoMetadataForCard queries WEB Innertube client first to obtain microformat.category ("Music") for videos like Madvillain - All Caps', async () => {
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          videoDetails: {
            videoId: 'gSJeHDlhYls',
            title: 'Madvillain - All Caps',
            author: 'Stones Throw',
            shortDescription: 'MF DOOM and Madlib are Madvillain #madvillain #mfdoom',
            keywords: ['Stones Throw', 'Stones Throw Records'],
            isLiveContent: false,
          },
          microformat: {
            playerMicroformatRenderer: {
              category: 'Music',
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    try {
      const meta = await fetchVideoMetadataForCard('gSJeHDlhYls');
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const bodyStr = String(mockFetch.mock.calls[0]?.[1]?.body ?? '');
      expect(bodyStr).toContain('"clientName":"WEB"');
      expect(meta?.category).toBe('Music');
      expect(meta?.tags).toContain('Music');

      const musicHighlighter = createNewRule({
        name: 'Music',
        type: 'highlighter',
        keywords: ['music'],
        threshold: 0.65,
        glowColor: '#38bdf8',
      });
      const res = evaluateRulesHybrid({
        videoId: 'gSJeHDlhYls',
        surface: 'feed',
        ruleSetHash: 'h-allcaps',
        combinedText: 'Madvillain - All Caps — Stones Throw',
        titleText: 'Madvillain - All Caps',
        channelText: 'Stones Throw',
        descriptionLines: sanitizeVideoDescription(meta?.description).lines,
        tags: sanitizeVideoTags(meta?.tags, meta?.description),
        category: meta?.category ?? undefined,
        isLive: meta?.isLive,
        rules: [musicHighlighter],
        ruleEmbeddingsMap: new Map(),
        inferenceMs: 1,
        fromCache: false,
      });
      expect(res.topHighlighter?.modality).toBe('description_tags');
      expect(res.topHighlighter?.matchSource).toBe('category');
      expect(res.topHighlighter?.matchedExcerpt).toBe('Music');
      expect(res.topHighlighter?.score).toBeGreaterThanOrEqual(0.9);
      expect(res.topHighlighter?.score).toBeLessThan(0.95);
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('falls back to watch HTML metadata (matching Sandbox) when Innertube /player returns LOGIN_REQUIRED on VEVO/music videos like fcnDmrtj6Sk', async () => {
    const watchHtml = `
      <html><head>
        <meta name="title" content="Shakira, Burna Boy - Dai Dai (Official Video)">
        <meta itemprop="genre" content="Music">
      </head><body>
        <script>
          var ytInitialPlayerResponse = {
            "playabilityStatus": {"status": "OK"},
            "videoDetails": {
              "videoId": "fcnDmrtj6Sk",
              "title": "Shakira, Burna Boy - Dai Dai (Official Video)",
              "author": "shakiraVEVO",
              "shortDescription": "Music: https://songwhip.com/shakira/dai-dai\\n#Shakira #BurnaBoy #DaiDai",
              "keywords": ["Shakira", "Burna Boy", "Afro Pop", "Latin"]
            },
            "microformat": {
              "playerMicroformatRenderer": {
                "category": "Music"
              }
            }
          };
        </script>
      </body></html>
    `;

    const mockFetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            playabilityStatus: {
              status: 'LOGIN_REQUIRED',
              reason: "Sign in to confirm you're not a bot",
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(watchHtml, { status: 200, headers: { 'content-type': 'text/html' } })
      );

    try {
      const meta = await fetchVideoMetadataForCard('fcnDmrtj6Sk');
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(String(mockFetch.mock.calls[0]?.[0])).toContain('/youtubei/v1/player');
      expect(String(mockFetch.mock.calls[1]?.[0])).toContain('/watch?v=fcnDmrtj6Sk');
      expect(meta?.category).toBe('Music');
      expect(meta?.title).toBe('Shakira, Burna Boy - Dai Dai (Official Video)');
      expect(meta?.tags).toContain('Music');

      const musicHighlighter = createNewRule({
        name: 'Music',
        type: 'highlighter',
        keywords: ['music'],
        threshold: 0.65,
        glowColor: '#38bdf8',
      });
      const res = evaluateRulesHybrid({
        videoId: 'fcnDmrtj6Sk',
        surface: 'feed',
        ruleSetHash: 'h-daidai',
        combinedText: 'Shakira, Burna Boy - Dai Dai (Official Video) — shakiraVEVO',
        titleText: 'Shakira, Burna Boy - Dai Dai (Official Video)',
        channelText: 'shakiraVEVO',
        descriptionLines: sanitizeVideoDescription(meta?.description).lines,
        tags: sanitizeVideoTags(meta?.tags, meta?.description),
        category: meta?.category ?? undefined,
        isLive: meta?.isLive,
        rules: [musicHighlighter],
        ruleEmbeddingsMap: new Map(),
        inferenceMs: 1,
        fromCache: false,
      });
      expect(res.topHighlighter?.matchSource).toBe('category');
      expect(res.topHighlighter?.matchedExcerpt).toBe('Music');
      expect(res.topHighlighter?.score).toBeGreaterThanOrEqual(0.9);
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('discounts crowded SEO tag-stuffing (like #justice on Daft Punk) when Title/Channel corroboration is low, while keeping Title/Channel, Category, and focused tags high', () => {
    expect(scaleCategoryMatchScore(0.98)).toBeCloseTo(0.92, 2);
    expect(scaleTagMatchScore(0.98, 2, 1, 0.15)).toBeGreaterThanOrEqual(0.82);
    expect(scaleTagMatchScore(0.98, 18, 1, 0.2)).toBeLessThan(0.62);
    expect(scaleTagMatchScore(0.98, 18, 2, 0.2)).toBeLessThan(0.65);
    expect(scaleTagMatchScore(0.98, 18, 2, 0.55)).toBeGreaterThanOrEqual(0.8);
    expect(scaleTagMatchScore(0.98, 7, 2, 0.2)).toBeGreaterThanOrEqual(0.72);
    expect(scaleTagMatchScore(0.98, 18, 1, 0.55)).toBeGreaterThanOrEqual(0.8);

    const justiceBalanced = createNewRule({
      name: 'Justice',
      type: 'highlighter',
      keywords: ['justice'],
      threshold: 0.65,
      glowColor: '#38bdf8',
    });
    const justiceBroad = createNewRule({
      name: 'Justice Broad',
      type: 'highlighter',
      keywords: ['justice'],
      threshold: 0.52,
      glowColor: '#f59e0b',
    });

    const justiceVec = l2Normalize(new Float32Array([1, 0, 0]));
    // Low Title/Channel cosine (~0.08 -> calibrated ~13%) simulating Daft Punk vs "justice"
    const unrelatedTitleVec = l2Normalize(new Float32Array([0.08, 0.9968, 0]));
    const unrelatedChannelVec = l2Normalize(new Float32Array([0.08, 0, 0.9968]));
    // Corroborated Title cosine (~0.32 -> calibrated ~85%)
    const corroboratedTitleVec = l2Normalize(new Float32Array([0.32, 0.947, 0]));

    const crowdedDaftPunkTags = [
      'daft punk',
      'harder better faster stronger',
      'discovery',
      'interstella 5555',
      'french house',
      'electronic',
      'dance',
      'electro',
      'justice',
      'cassius',
      'modjo',
      'stardust',
      'thomas bangalter',
      'guy-manuel',
      '2001',
      'classic electronic',
    ];
    // Pure hashtag spam line in description must NOT bypass crowded SEO tag discounting
    const spamDesc = sanitizeVideoDescription(
      'Official remastered music video.\n#daftpunk #justice #frenchhouse #electro #electronic #house #dance #music'
    );
    expect(spamDesc.lines).toEqual(['Official remastered music video.']);

    const ruleMap = new Map([
      [justiceBalanced.id, { textVectors: [justiceVec], visualVectors: [] }],
      [justiceBroad.id, { textVectors: [justiceVec], visualVectors: [] }],
    ]);

    // 1. Daft Punk with single #justice inside 15+ SEO tags and low Title/Channel similarity:
    //    must NOT trigger Balanced (65%), only Broad (52%) with honest ~59% score & tag detail!
    const daftRes = evaluateRulesHybrid({
      videoId: 'gAjR4_CbPpQ',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'Daft Punk - Harder, Better, Faster, Stronger (Official Video) — Daft Punk',
      titleText: 'Daft Punk - Harder, Better, Faster, Stronger (Official Video)',
      channelText: 'Daft Punk',
      descriptionLines: spamDesc.lines,
      tags: sanitizeVideoTags(crowdedDaftPunkTags),
      category: 'Music',
      rules: [justiceBalanced, justiceBroad],
      textEmbedding: unrelatedTitleVec,
      channelEmbedding: unrelatedChannelVec,
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(daftRes.allMatches.some((m) => m.ruleId === justiceBalanced.id)).toBe(false);
    const broadMatch = daftRes.allMatches.find((m) => m.ruleId === justiceBroad.id);
    expect(broadMatch).toBeDefined();
    expect(broadMatch?.matchSource).toBe('tag');
    expect(broadMatch?.matchedExcerpt).toBe('#justice');
    expect(broadMatch?.matchDetail).toContain('1 of');
    expect(broadMatch!.score).toBeLessThan(0.65);

    // 2. Actual Justice video with "Justice" in Channel name -> 98% with matchSource: 'channel'
    const channelRes = evaluateRulesHybrid({
      videoId: 'realJust001',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'D.A.N.C.E. (Official Video) — Justice',
      titleText: 'D.A.N.C.E. (Official Video)',
      channelText: 'Justice',
      rules: [justiceBalanced],
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(channelRes.topHighlighter?.matchSource).toBe('channel');
    expect(channelRes.topHighlighter?.score).toBe(0.98);

    // 3. Actual Justice video with "Justice" in Title -> 98% with matchSource: 'title'
    const titleRes = evaluateRulesHybrid({
      videoId: 'realJust002',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'Justice - Genesis (Audio) — Ed Banger Records',
      titleText: 'Justice - Genesis (Audio)',
      channelText: 'Ed Banger Records',
      rules: [justiceBalanced],
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(titleRes.topHighlighter?.matchSource).toBe('title');
    expect(titleRes.topHighlighter?.score).toBe(0.98);

    // 4. Crowded tag list with sparse matching tags (2 of 17) stays below Balanced when completely uncorroborated,
    //    but clears Balanced & Strict cleanly when corroborated by Description, Thumbnail, or Title!
    const uncorroboratedMultiTagRes = evaluateRulesHybrid({
      videoId: 'seoStuff003',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'Live at Accor Arena 2024 — ARTE Concert',
      titleText: 'Live at Accor Arena 2024',
      channelText: 'ARTE Concert',
      tags: [...crowdedDaftPunkTags, 'justice live'],
      rules: [justiceBalanced, justiceBroad],
      textEmbedding: unrelatedTitleVec,
      channelEmbedding: unrelatedChannelVec,
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(uncorroboratedMultiTagRes.allMatches.some((m) => m.ruleId === justiceBalanced.id)).toBe(false);
    const broadMultiMatch = uncorroboratedMultiTagRes.allMatches.find((m) => m.ruleId === justiceBroad.id);
    expect(broadMultiMatch?.matchSource).toBe('tag');
    expect(broadMultiMatch?.matchDetail).toBe('2 of 17 tags');
    expect(broadMultiMatch!.score).toBeLessThan(0.65);

    const multiTagRes = evaluateRulesHybrid({
      videoId: 'realJust003',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'Live at Accor Arena 2024 — ARTE Concert',
      titleText: 'Live at Accor Arena 2024',
      channelText: 'ARTE Concert',
      descriptionLines: ['Justice live performance recorded at Accor Arena in Paris.'],
      tags: [...crowdedDaftPunkTags, 'justice live'],
      rules: [justiceBalanced],
      textEmbedding: unrelatedTitleVec,
      channelEmbedding: unrelatedChannelVec,
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(multiTagRes.topHighlighter?.matchSource).toBe('tag');
    expect(multiTagRes.topHighlighter?.matchDetail).toBe('2 of 17 tags');
    expect(multiTagRes.topHighlighter!.score).toBeGreaterThanOrEqual(0.8);

    // 5. Crowded tag list WITH strong Title/Channel corroboration clears Balanced too
    const corroboratedRes = evaluateRulesHybrid({
      videoId: 'realJust004',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'Cross Full Album Mix — Ed Banger',
      titleText: 'Cross Full Album Mix',
      channelText: 'Ed Banger',
      tags: crowdedDaftPunkTags,
      rules: [justiceBalanced],
      textEmbedding: corroboratedTitleVec,
      channelEmbedding: unrelatedChannelVec,
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(corroboratedRes.topHighlighter).not.toBeNull();
    expect(corroboratedRes.topHighlighter!.score).toBeGreaterThanOrEqual(0.75);
  });

  it('prevents ViniiTube-style channel handle & BGM credit false positives on Music while matching Anime cleanly', () => {
    const animeRule = createNewRule({
      name: 'Anime',
      type: 'highlighter',
      keywords: ['anime'],
      threshold: 0.65,
      glowColor: '#38bdf8',
    });
    const musicRule = createNewRule({
      name: 'Music',
      type: 'highlighter',
      keywords: ['music'],
      threshold: 0.65,
      glowColor: '#22c55e',
    });

    // 1. Subword channel-handle overlap ("ViniiTube" vs "music", EmbeddingGemma raw cosine ~0.10..0.16) stays below 50%
    expect(calibrateCosineToConfidence(0.1, 'text_text', 'channel')).toBeLessThan(0.25);
    expect(calibrateCosineToConfidence(0.16, 'text_text', 'channel')).toBeLessThan(0.4);
    // Competing-topic channel (raw=0.28, homeTopicSim=0.20, topicSiblingMax=0.32) also stays < 30%
    expect(
      calibrateTextWithContext(
        0.28,
        {
          uiMax: 0.3,
          hubBaseline: 0.18,
          homeTopicSim: 0.2,
          topicSiblingMax: 0.32,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'channel'
      )
    ).toBeLessThan(0.3);

    // 2. Description sanitizer strips BGM, intro/outro song credits, bare "Music: <url>", and Content ID footers
    const rawAnimeDesc = [
      "Ranking 2026's most insane anime power flexes, domain expansions, and aura reveals!",
      'We break down every major fight scene across winter and spring.',
      'Background music: Epidemic / Anime OST Mix',
      'Outro music: Track 04',
      'Music used in this video: https://youtu.be/example',
      'Music: https://songwhip.com/example',
      'Music in this video',
      'Licensed to YouTube by Sony Music Entertainment',
    ].join('\n');
    const cleanDesc = sanitizeVideoDescription(rawAnimeDesc);
    expect(cleanDesc.lines).toHaveLength(2);
    expect(cleanDesc.lines.join(' ').toLowerCase()).not.toContain('music');

    // 3. Even if one prose sentence in a multi-line anime description casually mentions "music",
    //    uncorroborated Title + Channel keeps it below Balanced (65%)
    const musicVec = l2Normalize(new Float32Array([1, 0, 0]));
    const animeVec = l2Normalize(new Float32Array([0, 1, 0]));
    const titleVec = l2Normalize(new Float32Array([0.08, 0.85, 0.52])); // Anime title, unrelated to music
    const viniChannelVec = l2Normalize(new Float32Array([0.12, 0.35, 0.929])); // Low unrelated music score on channel
    const animeDescVec = l2Normalize(new Float32Array([0.12, 0.82, 0.56]));

    const res = evaluateRulesHybrid({
      videoId: 'taxdHFlIF20',
      surface: 'feed',
      ruleSetHash: 'h-vini',
      combinedText: 'I Ranked the Most Insane Anime Power Flexes of 2026 — ViniiTube',
      titleText: 'I Ranked the Most Insane Anime Power Flexes of 2026',
      channelText: 'ViniiTube',
      descriptionLines: [
        ...cleanDesc.lines,
        'Great voice acting, animation, and music throughout episode 5.',
      ],
      tags: ['anime', 'anime 2026', 'top 10 anime'],
      rules: [animeRule, musicRule],
      textEmbedding: titleVec,
      channelEmbedding: viniChannelVec,
      descriptionEmbedding: animeDescVec,
      ruleEmbeddingsMap: new Map([
        [animeRule.id, { textVectors: [animeVec], visualVectors: [] }],
        [musicRule.id, { textVectors: [musicVec], visualVectors: [] }],
      ]),
      inferenceMs: 2,
      fromCache: false,
    });

    expect(res.allMatches.map((m) => m.ruleName)).toEqual(['Anime']);
    expect(res.topHighlighter?.ruleName).toBe('Anime');
    expect(res.topHighlighter?.matchSource).toBe('title');
  });

  it('fetchYouTubeVideoBundle (Live Rule Sandbox) retrieves description, tags, and category via WEB Innertube even when /watch redirects or fails', async () => {
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (isYtImgUrl(url)) {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      if (url.includes('/youtubei/v1/player')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: 'sbxVid12345',
              title: "Don't Sleep on These 10 Anime Gems!",
              author: 'ViniiTube',
              shortDescription: 'Top underrated anime series of 2026.\n#anime #manga',
              keywords: ['anime', 'underrated anime', 'manga'],
              isLiveContent: false,
            },
            microformat: {
              playerMicroformatRenderer: {
                category: 'Film & Animation',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/watch?v=')) {
        throw new TypeError('Failed to fetch (CORS redirect to consent.youtube.com)');
      }
      return new Response('', { status: 404 });
    });

    try {
      const bundle = await fetchYouTubeVideoBundle(
        'https://www.youtube.com/watch?v=sbxVid12345',
        { includeCaptions: false }
      );
      expect('error' in bundle).toBe(false);
      if (!('error' in bundle)) {
        expect(bundle.title).toBe("Don't Sleep on These 10 Anime Gems!");
        expect(bundle.channelName).toBe('ViniiTube');
        expect(bundle.description).toContain('Top underrated anime series of 2026.');
        expect(bundle.tags).toContain('anime');
        expect(bundle.tags).toContain('Film & Animation');
        expect(bundle.category).toBe('Film & Animation');
      }
    } finally {
      mockFetch.mockRestore();
    }

    // Also verify watch HTML parser preserves apostrophes and rejects generic YouTube site descriptions on shell pages
    const shellHtml = `
      <html><head>
        <meta name="title" content="YouTube">
        <meta name="description" content="Goditi i video e la musica che ami, carica contenuti originali e condividi tutto su YouTube.">
      </head><body><script>var ytInitialPlayerResponse = null; var ytInitialData = {"contents":{}};</script></body></html>
    `;
    const parsedShell = parseYouTubeWatchHtml(shellHtml);
    expect(parsedShell.title).toBe('');
    expect(parsedShell.description).toBe('');

    const apostropheHtml = `
      <html><head>
        <meta name="title" content="Don't Miss L'Anime 2026">
        <meta name="description" content="Here's why l'anime scene in 2026 is wild!">
      </head><body></body></html>
    `;
    const parsedApos = parseYouTubeWatchHtml(apostropheHtml);
    expect(parsedApos.title).toBe("Don't Miss L'Anime 2026");
    expect(parsedApos.description).toBe("Here's why l'anime scene in 2026 is wild!");
  });

  it('passes AbortSignal timeouts to YouTube fetches and cleanly recovers when one endpoint aborts', async () => {
    let observedSignalCount = 0;
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (init?.signal instanceof AbortSignal) {
        observedSignalCount++;
      }
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/watch?v=')) {
        const abortErr = new Error('The operation was aborted.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (url.includes('/youtubei/v1/player')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: '0rCwP6SnrmM',
              title: 'Naruto vs Pain Full Fight',
              author: 'Anime Moments',
              shortDescription: 'Naruto Shippuden iconic anime scene.',
              keywords: ['naruto', 'anime', 'shippuden'],
            },
            microformat: {
              playerMicroformatRenderer: {
                category: 'Film & Animation',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (isYtImgUrl(url)) {
        return new Response(new Uint8Array([255, 216, 255]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      return new Response('', { status: 404 });
    });

    try {
      const bundle = await fetchYouTubeVideoBundle(
        'https://www.youtube.com/watch?v=0rCwP6SnrmM',
        { includeCaptions: false }
      );
      expect(observedSignalCount).toBeGreaterThanOrEqual(2);
      expect('error' in bundle).toBe(false);
      if (!('error' in bundle)) {
        expect(bundle.videoId).toBe('0rCwP6SnrmM');
        expect(bundle.title).toBe('Naruto vs Pain Full Fight');
        expect(bundle.tags).toContain('anime');
        expect(bundle.thumbnailBase64).toMatch(/^data:image\/jpeg;base64,/);
      }
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('matches stylized/dark anime thumbnails via top-4 competing visual baseline while rejecting blank/off-topic frames', () => {
    const animeRule = createNewRule({
      name: 'Anime',
      type: 'highlighter',
      keywords: ['anime'],
      threshold: 0.65,
      modalities: { text: true, description: true, visual: true, captions: false },
    });

    // 7-d orthogonal basis: [0]=anime, [1]=gaming, [2]=dark_screen, [3]=music_cover, [4]=logo, [5]=sports, [6]=residual
    const basis = (i: number) => {
      const v = new Float32Array(7);
      v[i] = 1;
      return v;
    };
    const animeVis = basis(0);
    const domainVisualVectors = [basis(1), basis(2), basis(3), basis(4), basis(5)];
    const domainTextVectors = [basis(1), basis(2), basis(3), basis(4), basis(5)];
    const ruleEmbeddingsMap = new Map([
      [animeRule.id, { textVectors: [basis(0)], visualVectors: [animeVis] }],
    ]);
    const visualDomainContext = { domainVisualVectors, domainTextVectors };

    // jfR6zNCLQZ8 SigLIP 2 stylized anime thumbnail cosines:
    // anime=0.105 vs gaming=0.068, dark=0.065, music=0.062, logo=0.055 -> top4=0.0625 (margin +0.0425 >= 75%)
    const makeImg = (c: number[]) => {
      const sumSq = c.reduce((s, x) => s + x * x, 0);
      return l2Normalize(new Float32Array([...c, Math.sqrt(Math.max(0.01, 1 - sumSq))]));
    };

    const hinataNarutoThumb = makeImg([0.105, 0.068, 0.065, 0.062, 0.055, 0.05]);
    const hinataRes = evaluateRulesHybrid({
      videoId: 'jfR6zNCLQZ8',
      surface: 'feed',
      ruleSetHash: 'h-anime-vis',
      combinedText: 'Naruto Showed Mercy to No One but Hinata — Plot Jutsu',
      titleText: 'Naruto Showed Mercy to No One but Hinata',
      channelText: 'Plot Jutsu',
      rules: [animeRule],
      imageEmbedding: hinataNarutoThumb,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 3,
      fromCache: false,
    });
    expect(hinataRes.topHighlighter?.ruleName).toBe('Anime');
    expect(hinataRes.topHighlighter?.modality).toBe('visual_thumbnail');
    expect(hinataRes.topHighlighter?.score).toBeGreaterThanOrEqual(0.75);

    // 0rCwP6SnrmM SigLIP 2 cosines: anime=0.125 vs top4=0.065 -> >= 85%
    const kakashiNarutoThumb = makeImg([0.125, 0.072, 0.068, 0.065, 0.055, 0.052]);
    const kakashiRes = evaluateRulesHybrid({
      videoId: '0rCwP6SnrmM',
      surface: 'feed',
      ruleSetHash: 'h-anime-vis',
      combinedText: "Naruto Granted Kakashi Kurama's Chakra — 777 VINES",
      titleText: "Naruto Granted Kakashi Kurama's Chakra",
      channelText: '777 VINES',
      rules: [animeRule],
      imageEmbedding: kakashiNarutoThumb,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 3,
      fromCache: false,
    });
    expect(kakashiRes.topHighlighter?.ruleName).toBe('Anime');
    expect(kakashiRes.topHighlighter?.score).toBeGreaterThanOrEqual(0.85);

    // Pure black frame (anime=0.075 vs dark=0.115, music=0.09, gaming=0.08, logo=0.08) must NOT match!
    const blackFrame = makeImg([0.075, 0.08, 0.115, 0.09, 0.08, 0.05]);
    const blackRes = evaluateRulesHybrid({
      videoId: 'blackFrm001',
      surface: 'feed',
      ruleSetHash: 'h-anime-vis',
      combinedText: 'Dark Screen',
      rules: [animeRule],
      imageEmbedding: blackFrame,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(blackRes.topHighlighter).toBeNull();

    // Borderline thumbnail displaying 65% (~0.6477 raw score) must satisfy Balanced (0.65 / 65%)
    const borderline65Frame = makeImg([0.0825, 0.045, 0.045, 0.045, 0.045, 0.04]);
    const balancedAnimeRule = { ...animeRule, threshold: 0.65 };
    const probe65 = evaluateRulesHybrid({
      videoId: 'dc9Border65',
      surface: 'feed',
      ruleSetHash: 'h-anime-border',
      combinedText: 'What If Naruto Was Reborn',
      rules: [{ ...balancedAnimeRule, threshold: 0 }],
      imageEmbedding: borderline65Frame,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(Math.round((probe65.topHighlighter?.score ?? 0) * 100)).toBe(65);
    expect(probe65.topHighlighter?.score).toBeLessThan(0.65);

    const balanced65Res = evaluateRulesHybrid({
      videoId: 'dc9Border65',
      surface: 'feed',
      ruleSetHash: 'h-anime-border',
      combinedText: 'What If Naruto Was Reborn',
      rules: [balancedAnimeRule],
      imageEmbedding: borderline65Frame,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(balanced65Res.topHighlighter?.ruleName).toBe('Anime');
    expect(balanced65Res.topHighlighter?.modality).toBe('visual_thumbnail');

    // Score rounding down to 64% (~0.639) still stays below Balanced (65%)
    const below64Frame = makeImg([0.25, 0.223, 0.223, 0.223, 0.223, 0.19]);
    const below64Res = evaluateRulesHybrid({
      videoId: 'dc9Below64',
      surface: 'feed',
      ruleSetHash: 'h-anime-border',
      combinedText: 'What If Naruto Was Reborn',
      rules: [balancedAnimeRule],
      imageEmbedding: below64Frame,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(below64Res.topHighlighter).toBeNull();
  });
});
