import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  extractVerifiedMusicCategoryFromInitialData,
  fetchCardMusicAttribution,
  fetchThumbnailAsBase64,
  fetchVideoMetadataForCard,
  fetchVideoThumbnailsAsBase64,
  fetchYouTubeVideoBundle,
  getCachedCardMetadata,
  parseYouTubeWatchHtml,
  prioritizeCaptionTracks,
  resetCardCaptionCachesForTests,
} from '../../src/background/fetcher';
import {
  buildTagsSemanticText,
  extractMusicVideoIdsFromYouTubeData,
  sanitizeVideoDescription,
  sanitizeVideoTags,
  stripCaptionStageCues,
} from '../../src/shared/description-utils';
import { buildCaptionWindows, parseCaptions } from '../../src/offscreen/caption-parser';
import {
  calibrateTextWithContext,
  evaluateRulesHybrid,
  isGenericMusicKeyword,
  l2Normalize,
} from '../../src/offscreen/scorer';
import { createNewRule } from '../../src/shared/storage';

function isYtImgUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).hostname === 'i.ytimg.com';
  } catch {
    return false;
  }
}

describe('Music Attribution, Keyframes & Visual Scoring', () => {
  it('deduplicates repeated SEO tag permutations in buildTagsSemanticText and verifies Content-ID Music attribution without false-positiving vlogs', async () => {
    // 1. Repetitive song-title SEO tag permutations (e.g. r-6570POcTg) must not drown out unique descriptors like "lyrics"
    const repeatedLyricTags = [
      'just give me a reason',
      'just give me a reason lyrics',
      'lyrics just give me a reason',
      'p!nk just give me a reason',
      'just give me a reason p!nk',
      'lyrics pink just give me a reason',
      'pink lyrics just give me a reason',
      'p!nk - just give me a reason (lyrics) ft. nate ruess',
    ];
    const compactTagsText = buildTagsSemanticText(repeatedLyricTags);
    expect(compactTagsText).toBe('just give me a reason, lyrics, p!nk, pink, ft nate ruess');

    // 2. Language-independent Content-ID Music shelf in ytInitialData promotes "People & Blogs" lyric/song uploads to Music
    const watchHtmlMusic = `
      <html><head>
        <meta name="title" content="Just Give Me A Reason, All Of Me, Easy On Me (Lyrics) - P!nk, Nate Ruess">
        <meta itemprop="genre" content="People &amp; Blogs">
      </head><body>
        <script>
          var ytInitialPlayerResponse = {
            "videoDetails": {
              "videoId": "r-6570POcTg",
              "title": "Just Give Me A Reason, All Of Me, Easy On Me (Lyrics) - P!nk, Nate Ruess",
              "author": "Melo Mosaic",
              "shortDescription": "Right from the start, you were a thief...",
              "keywords": ["just give me a reason", "just give me a reason lyrics"]
            },
            "microformat": { "playerMicroformatRenderer": { "category": "People & Blogs" } }
          };
          var ytInitialData = {
            "engagementPanels": [{
              "engagementPanelSectionListRenderer": {
                "content": {
                  "structuredDescriptionContentRenderer": {
                    "items": [{
                      "horizontalCardListRenderer": {
                        "cards": [
                          { "videoAttributeViewModel": { "title": "Just Give Me a Reason", "subtitle": "P!NK" } },
                          { "videoAttributeViewModel": { "title": "All of Me (Radio Edit)", "subtitle": "John Legend" } }
                        ],
                        "footerButton": {
                          "buttonViewModel": {
                            "iconName": "MUSIC",
                            "onTap": { "innertubeCommand": { "browseEndpoint": { "browseId": "UC-9-kyTW8ZkZNDHQJ6FgpwQ" } } }
                          }
                        }
                      }
                    }]
                  }
                }
              }
            }]
          };
        </script>
      </body></html>
    `;
    const parsedMusic = parseYouTubeWatchHtml(watchHtmlMusic);
    expect(parsedMusic.category).toBe('Music');
    expect(parsedMusic.tags).toContain('Music');

    const musicRule = createNewRule({
      name: 'music',
      type: 'filter',
      keywords: ['music'],
      threshold: 0.65,
    });
    const evalMusic = evaluateRulesHybrid({
      videoId: 'r-6570POcTg',
      surface: 'feed',
      ruleSetHash: 'h-music-attr',
      combinedText: `${parsedMusic.title} — ${parsedMusic.channelName}`,
      titleText: parsedMusic.title,
      channelText: parsedMusic.channelName,
      descriptionLines: sanitizeVideoDescription(parsedMusic.description).lines,
      tags: sanitizeVideoTags(parsedMusic.tags, parsedMusic.description),
      category: parsedMusic.category ?? undefined,
      rules: [musicRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(evalMusic.topFilter?.matchSource).toBe('category');
    expect(evalMusic.topFilter?.matchedExcerpt).toBe('Music');
    expect(evalMusic.topFilter?.score).toBeGreaterThanOrEqual(0.9);

    // 3. Incidental background BGM Content-ID credit on a travel vlog must NOT be classified as Music
    const vlogInitialData = {
      engagementPanels: [
        {
          engagementPanelSectionListRenderer: {
            content: {
              structuredDescriptionContentRenderer: {
                items: [
                  {
                    horizontalCardListRenderer: {
                      cards: [
                        {
                          videoAttributeViewModel: {
                            title: 'Midnight Stroll',
                            subtitle: 'Chillhop Station',
                          },
                        },
                      ],
                      footerButton: {
                        buttonViewModel: {
                          iconName: 'MUSIC',
                          onTap: {
                            innertubeCommand: {
                              browseEndpoint: { browseId: 'UC-9-kyTW8ZkZNDHQJ6FgpwQ' },
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    };
    expect(
      extractVerifiedMusicCategoryFromInitialData(
        vlogInitialData,
        '24 Hours in Kyoto | Japan Travel Vlog',
        'Alice Travels'
      )
    ).toBeNull();

    // 4. Sandbox URL bundle enriches category via /next even when includeCaptions is false (e.g. Highlighter rule)
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/youtubei/v1/player')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: 'r65Sandbox1',
              title: 'Just Give Me A Reason (Lyrics) - P!nk',
              author: 'Melo Mosaic',
              shortDescription: 'Right from the start',
              keywords: ['just give me a reason lyrics'],
            },
            microformat: { playerMicroformatRenderer: { category: 'People & Blogs' } },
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
      if (url.includes('/youtubei/v1/next')) {
        return new Response(
          JSON.stringify({
            engagementPanels: [
              {
                engagementPanelSectionListRenderer: {
                  content: {
                    structuredDescriptionContentRenderer: {
                      items: [
                        {
                          horizontalCardListRenderer: {
                            cards: [
                              {
                                videoAttributeViewModel: {
                                  title: 'Just Give Me a Reason',
                                  subtitle: 'P!NK',
                                },
                              },
                            ],
                            footerButton: {
                              buttonViewModel: {
                                iconName: 'MUSIC',
                                onTap: {
                                  innertubeCommand: {
                                    browseEndpoint: { browseId: 'UC-9-kyTW8ZkZNDHQJ6FgpwQ' },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('', { status: 404 });
    });

    try {
      const bundle = await fetchYouTubeVideoBundle('https://www.youtube.com/watch?v=r65Sandbox1', {
        includeCaptions: false,
      });
      expect('error' in bundle).toBe(false);
      if (!('error' in bundle)) {
        expect(bundle.category).toBe('Music');
        expect(bundle.tags).toContain('Music');
      }
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('enriches live /results & /watch cards via musicVideoType and cached fetchCardMusicAttribution', async () => {
    let nextCalls = 0;
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const bodyStr = String(init?.body ?? '');
      if (url.includes('/youtubei/v1/player') && bodyStr.includes('omvMusic001')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: 'omvMusic001',
              title: 'Daft Punk - One More Time',
              author: 'Daft Punk',
              shortDescription: 'Official audio',
              musicVideoType: 'MUSIC_VIDEO_TYPE_ATV',
            },
            microformat: { playerMicroformatRenderer: { category: 'Entertainment' } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/youtubei/v1/player') && bodyStr.includes('ugcMusic002')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: 'ugcMusic002',
              title: 'Easy On Me - Adele',
              author: 'Acoustic Sessions',
              shortDescription: 'Acoustic session',
              keywords: ['easy on me', 'adele'],
            },
            microformat: { playerMicroformatRenderer: { category: 'People & Blogs' } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/youtubei/v1/next') && bodyStr.includes('ugcMusic002')) {
        nextCalls++;
        return new Response(
          JSON.stringify({
            engagementPanels: [
              {
                engagementPanelSectionListRenderer: {
                  content: {
                    structuredDescriptionContentRenderer: {
                      items: [
                        {
                          horizontalCardListRenderer: {
                            cards: [
                              {
                                videoAttributeViewModel: {
                                  title: 'Easy On Me',
                                  subtitle: 'Adele',
                                },
                              },
                            ],
                            footerButton: {
                              buttonViewModel: {
                                iconName: 'MUSIC',
                                onTap: {
                                  innertubeCommand: {
                                    browseEndpoint: { browseId: 'UC-9-kyTW8ZkZNDHQJ6FgpwQ' },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('', { status: 404 });
    });

    try {
      // 1. Official musicVideoType promotes "Entertainment" upload directly to "Music" on first /player call
      const omvMeta = await fetchVideoMetadataForCard('omvMusic001');
      expect(omvMeta?.category).toBe('Music');
      expect(omvMeta?.tags).toContain('Music');

      // 2. Generic "People & Blogs" music upload upgrades to "Music" via fetchCardMusicAttribution and caches it
      const ugcMeta = await fetchVideoMetadataForCard('ugcMusic002');
      expect(ugcMeta?.category).toBeNull();
      const promoted = await fetchCardMusicAttribution('ugcMusic002', ugcMeta);
      expect(promoted).toBe('Music');
      expect(nextCalls).toBe(1);
      expect(getCachedCardMetadata('ugcMusic002')?.category).toBe('Music');
      expect(getCachedCardMetadata('ugcMusic002')?.tags).toContain('Music');

      // Repeated call uses RAM cache with zero extra /next requests
      const promotedAgain = await fetchCardMusicAttribution('ugcMusic002');
      expect(promotedAgain).toBe('Music');
      expect(nextCalls).toBe(1);
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('prefers canonical mqdefault.jpg over /results hq720.jpg and an_webp hover previews so CLIP scores match Sandbox 100%, while keeping oar2.jpg for Shorts', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      return new Response(new Uint8Array([255, 216, 255]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    });

    try {
      // 1. Search /results hq720.jpg?sqp=... fetches canonical mqdefault.jpg (identical to Sandbox)
      await fetchThumbnailAsBase64(
        'https://i.ytimg.com/vi/TnT9eQqZpeg/hq720.jpg?sqp=-oaymwEcCNAFEJQDSFXyq4qpAw4IARUAAIhCGAFwAcABBg==',
        'TnT9eQqZpeg'
      );
      expect(requestedUrls[0]).toBe('https://i.ytimg.com/vi/TnT9eQqZpeg/mqdefault.jpg');

      // 2. Animated hover preview /an_webp/ also resolves videoId and fetches canonical mqdefault.jpg
      requestedUrls.length = 0;
      await fetchThumbnailAsBase64(
        'https://i.ytimg.com/an_webp/animWebp001/mqdefault_6s.webp?du=3000'
      );
      expect(requestedUrls[0]).toBe('https://i.ytimg.com/vi/animWebp001/mqdefault.jpg');

      // 3. Vertical 9:16 Short poster oar2.jpg stays preferred over pillarboxed mqdefault.jpg
      requestedUrls.length = 0;
      await fetchThumbnailAsBase64(
        'https://i.ytimg.com/vi/shortOar001/oar2.jpg',
        'shortOar001'
      );
      expect(requestedUrls[0]).toBe('https://i.ytimg.com/vi/shortOar001/oar2.jpg');
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('strips non-speech caption stage cues (e.g. [संगीत], [Music], [Applause], ♪) and suppresses live-action TV serial false positives on "anime"', () => {
    // 1. Multilingual ASR stage/sound cues are stripped cleanly while preserving spoken dialogue & sung lyrics
    expect(stripCaptionStageCues('[संगीत]')).toBe('');
    expect(stripCaptionStageCues('[Music] [Applause]')).toBe('');
    expect(stripCaptionStageCues('［音楽］ ♪ ♫')).toBe('');
    expect(stripCaptionStageCues('♪ Never gonna give you up ♪')).toBe('Never gonna give you up');
    expect(stripCaptionStageCues('>> [संगीत] मुकम्मल ड्रामा देखिए')).toBe('मुकम्मल ड्रामा देखिए');

    const json3WithCues = JSON.stringify({
      events: [
        { tStartMs: 58000, dDurationMs: 2500, segs: [{ utf8: '[संगीत]' }] },
        { tStartMs: 61000, dDurationMs: 3000, segs: [{ utf8: '♪ ♪' }] },
        { tStartMs: 65000, dDurationMs: 3000, segs: [{ utf8: '[Music] कुछ रिश्ते खून से लिखे जाते हैं' }] },
      ],
    });
    const parsed = parseCaptions(json3WithCues, 'json3');
    expect(parsed).toHaveLength(1);
    expect(parsed[0].text).toBe('कुछ रिश्ते खून से लिखे जाते हैं');

    // Pre-parsed Innertube transcript cues also strip pure stage-cue entries during windowing
    const windows = buildCaptionWindows([
      { startSec: 10, endSec: 13, text: '[संगीत]' },
      { startSec: 14, endSec: 17, text: 'Dialogue line' },
    ]);
    expect(windows).toHaveLength(1);
    expect(windows[0].text).toBe('Dialogue line');

    // 2. Competing content-topic sibling calibration suppresses live-action Pakistani/South Asian TV drama
    //    descriptions & tags against "anime" below Broad (52%) and Balanced (65%), while preserving
    //    genuine anime matches and dual-topic / geo+topic videos.
    expect(
      calibrateTextWithContext(
        0.25,
        {
          uiMax: 0.25,
          hubBaseline: 0.18,
          topicSiblingMax: 0.3,
          topicSiblingSecond: 0.22,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'description'
      )
    ).toBeLessThan(0.45);

    // Genuine dual-topic title ("Minecraft Peaceful Piano Soundtrack" vs "music") stays unpenalized via topicSiblingSecond
    expect(
      calibrateTextWithContext(
        0.35,
        {
          uiMax: 0.2,
          hubBaseline: 0.14,
          topicSiblingMax: 0.33,
          topicSiblingSecond: 0.18,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.8);

    // End-to-end evaluateRulesHybrid check on live-action drama metadata (MmMt7OTrPr8 pattern)
    const animeVec = l2Normalize(new Float32Array([1, 0, 0, 0]));
    const tvDramaTopicVec = l2Normalize(new Float32Array([0.38, 0.925, 0, 0])); // cosine(anime, tvDrama) = 0.38 < 0.62
    const sportsTopicVec = l2Normalize(new Float32Array([0.1, 0, 0.995, 0]));
    const dramaTitleVec = l2Normalize(new Float32Array([0.22, 0.34, 0.1, 0.91]));
    const dramaDescVec = l2Normalize(new Float32Array([0.26, 0.38, 0.12, 0.88]));
    const dramaTagsVec = l2Normalize(new Float32Array([0.26, 0.38, 0.1, 0.88]));

    const animeBroadRule = createNewRule({
      name: 'anime',
      type: 'filter',
      keywords: ['anime'],
      threshold: 0.52,
    });

    const dramaEval = evaluateRulesHybrid({
      videoId: 'MmMt7OTrPr8',
      surface: 'watch',
      ruleSetHash: 'h-drama',
      combinedText: 'Mujhe Nikkah Qubool Hai | Dar E Nijaat | Sheheryar Munawar | ARY Digital — ARY Digital HD',
      titleText: 'Mujhe Nikkah Qubool Hai | Dar E Nijaat | Sheheryar Munawar | ARY Digital',
      channelText: 'ARY Digital HD',
      descriptionLines: [
        'Watch the latest Pakistani drama now on ARY Digital.',
        'Dar-e-Nijaat Episode 33 | Sheheryar Munawar | Dur-e-fishan Saleem.',
      ],
      tags: ['Dar e Nijaat Episode 33', 'Pakistani Drama', 'Urdu Drama', 'ARY Digital'],
      category: 'Entertainment',
      rules: [animeBroadRule],
      textEmbedding: dramaTitleVec,
      descriptionEmbedding: dramaDescVec,
      tagsEmbedding: dramaTagsVec,
      textCalibrationContext: {
        topicAnchorVectors: [tvDramaTopicVec, sportsTopicVec],
      },
      ruleEmbeddingsMap: new Map([
        [animeBroadRule.id, { textVectors: [animeVec], visualVectors: [] }],
      ]),
      inferenceMs: 2,
      fromCache: false,
    });

    expect(dramaEval.topFilter).toBeNull();
    expect(dramaEval.allMatches).toHaveLength(0);
  });

  it('fetches deduplicated cover + mid-video keyframes (mqdefault + mq1..mq3) and scores multi-frame imageEmbeddings consistently across feed and watch', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      // Simulate mq2.jpg being byte-identical to mqdefault.jpg while mq1.jpg and mq3.jpg are distinct keyframes
      const payload =
        url.endsWith('/mq1.jpg')
          ? new Uint8Array([255, 216, 255, 1])
          : url.endsWith('/mq3.jpg')
            ? new Uint8Array([255, 216, 255, 3])
            : new Uint8Array([255, 216, 255, 0]);
      return new Response(payload, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    });

    try {
      const frames = await fetchVideoThumbnailsAsBase64(
        'https://i.ytimg.com/vi/nJN1L3gyyC4/hq720.jpg',
        'nJN1L3gyyC4'
      );
      expect(requestedUrls).toEqual(
        expect.arrayContaining([
          'https://i.ytimg.com/vi/nJN1L3gyyC4/mqdefault.jpg',
          'https://i.ytimg.com/vi/nJN1L3gyyC4/mq1.jpg',
          'https://i.ytimg.com/vi/nJN1L3gyyC4/mq2.jpg',
          'https://i.ytimg.com/vi/nJN1L3gyyC4/mq3.jpg',
        ])
      );
      // Duplicate mq2.jpg (identical bytes to mqdefault.jpg) is collapsed cleanly to 3 unique frames
      expect(frames).toHaveLength(3);
    } finally {
      mockFetch.mockRestore();
    }

    // Ambiguous cover frame (~36%) + clear anime mid-video keyframe (~79%) matches identically on feed and watch
    const animeVisVec = l2Normalize(new Float32Array([1, 0, 0]));
    const coverFrameVec = l2Normalize(new Float32Array([0.078, 0.9969, 0])); // ~36%
    const midVideoKeyframeVec = l2Normalize(new Float32Array([0.112, 0.9937, 0])); // ~79%
    const animeRule = createNewRule({
      name: 'anime',
      type: 'filter',
      keywords: ['anime'],
      threshold: 0.65,
    });

    const feedRes = evaluateRulesHybrid({
      videoId: 'nJN1L3gyyC4',
      surface: 'feed',
      ruleSetHash: 'h-njn',
      combinedText: 'Itachi Making Boiled Eggs While Using The Sharingan! — Hataco',
      titleText: 'Itachi Making Boiled Eggs While Using The Sharingan!',
      channelText: 'Hataco',
      rules: [animeRule],
      imageEmbedding: coverFrameVec,
      imageEmbeddings: [coverFrameVec, midVideoKeyframeVec],
      ruleEmbeddingsMap: new Map([[animeRule.id, { textVectors: [], visualVectors: [animeVisVec] }]]),
      inferenceMs: 3,
      fromCache: false,
    });
    const watchRes = evaluateRulesHybrid({
      videoId: 'nJN1L3gyyC4',
      surface: 'watch',
      ruleSetHash: 'h-njn',
      combinedText: 'Itachi Making Boiled Eggs While Using The Sharingan! — Hataco',
      titleText: 'Itachi Making Boiled Eggs While Using The Sharingan!',
      channelText: 'Hataco',
      rules: [animeRule],
      imageEmbedding: coverFrameVec,
      imageEmbeddings: [coverFrameVec, midVideoKeyframeVec],
      ruleEmbeddingsMap: new Map([[animeRule.id, { textVectors: [], visualVectors: [animeVisVec] }]]),
      inferenceMs: 3,
      fromCache: false,
    });

    expect(feedRes.topFilter).not.toBeNull();
    expect(feedRes.topFilter?.matchDetail).toBe('Video keyframe');
    expect(feedRes.topFilter?.score).toBeGreaterThanOrEqual(0.65);
    expect(watchRes.topFilter?.score).toBe(feedRes.topFilter?.score);
  });

  it('strips YouTube Art Track boilerplate and applies centroid debiasing so stylized song titles do not match "anime"', () => {
    // 1. Auto-generated "Topic" Art Track boilerplate lines are removed from descriptions
    const artTrack = sanitizeVideoDescription(
      [
        'Provided to YouTube by Warner Records',
        '',
        'Iridescent · Linkin Park',
        '',
        '℗ 2010 Warner Records Inc.',
        '',
        'Released on: 2010-09-08',
        '',
        'Auto-generated by YouTube.',
      ].join('\n')
    );
    expect(artTrack.lines).toEqual(['Iridescent · Linkin Park']);

    // 2. A high debiased cosine leaves genuine matches untouched, while a low debiased cosine
    //    (spurious shared-cone alignment on stylized titles like "Iridescent") caps confidence below Balanced.
    const baseMetrics = {
      uiMax: 0.3,
      hubBaseline: 0.15,
      geoSiblingMax: null,
      geoSiblingSecond: null,
    };
    const spurious = calibrateTextWithContext(0.24, { ...baseMetrics, debiasedCosine: 0.14 }, 'title');
    const genuine = calibrateTextWithContext(0.35, { ...baseMetrics, debiasedCosine: 0.34 }, 'title');
    expect(spurious).toBeLessThan(0.52);
    expect(genuine).toBeGreaterThanOrEqual(0.85);

    // 3. Channel names are never affected by centroid debiasing
    expect(
      calibrateTextWithContext(0.35, { ...baseMetrics, hubBaseline: 0.2, debiasedCosine: 0.05 }, 'channel')
    ).toBeGreaterThanOrEqual(0.88);

    // 4. Geographic rules (e.g. "Italia" vs "Venice and Florence Travel Guide") are exempt
    //    from competing content-topic penalties (`topicSiblingMax`) and centroid debiasing.
    expect(
      calibrateTextWithContext(
        0.455,
        {
          uiMax: 0.25,
          hubBaseline: 0.22,
          debiasedCosine: 0.2,
          topicSiblingMax: 0.56,
          topicSiblingSecond: 0.22,
          geoSiblingMax: 0.36,
          geoSiblingSecond: 0.31,
        },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.7);
  });

  it('rescues real topical prose after leading Subscribe CTAs and detects YouTube Search music-note badges for generic-category videos', async () => {
    // 1. Descriptions starting with a "Subscribe ...: <url>" opener keep trailing topic prose
    const rescued = sanitizeVideoDescription(
      "Subscribe to Funimation's YouTube Channel for trailers, clips & more: https://weareani.me/sjvgdsLiSA is performing the series' opening theme song \"Gurenge\" (紅蓮華). Join us in watching 'Demon Slayer' on FunimationNow: https://weareani.me/DemonSlayerStream#DemonSlayer"
    );
    expect(rescued.lines.join(' ')).toContain('opening theme song');
    expect(rescued.lines.join(' ')).toContain('Demon Slayer');

    // Pure CTA-only subscribe lines remain stripped
    expect(sanitizeVideoDescription('Subscribe and hit the bell for more!').lines).toEqual([]);
    expect(sanitizeVideoDescription('Subscribe to my channel: https://youtube.com/@foo').lines).toEqual([]);

    // 2. Language-independent music-note / AUDIO_BADGE / RD<videoId> detection ignores non-music episodes
    const detected = extractMusicVideoIdsFromYouTubeData({
      contents: [
        {
          videoRenderer: {
            videoId: 'pmanD_s7G3U',
            thumbnailOverlays: [
              { thumbnailOverlayTimeStatusRenderer: { icon: { iconType: 'MUSIC' } } },
            ],
            navigationEndpoint: {
              watchEndpoint: { videoId: 'pmanD_s7G3U', playlistId: 'RDpmanD_s7G3U' },
            },
          },
        },
        {
          lockupViewModel: {
            contentId: 'lockMusic01',
            contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
            contentImage: {
              thumbnailViewModel: {
                overlays: [
                  {
                    thumbnailOverlayBadgeViewModel: {
                      thumbnailBadges: [
                        {
                          thumbnailBadgeViewModel: {
                            icon: { sources: [{ clientResource: { imageName: 'MUSIC' } }] },
                          },
                        },
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
        {
          videoRenderer: {
            videoId: 'n53gUiJDmXo',
            thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: {} }],
            navigationEndpoint: { watchEndpoint: { videoId: 'n53gUiJDmXo' } },
          },
        },
      ],
    });
    expect(detected.has('pmanD_s7G3U')).toBe(true);
    expect(detected.has('lockMusic01')).toBe(true);
    expect(detected.has('n53gUiJDmXo')).toBe(false);

    // 3. Synthetic /youtubei/v1/search background lookups are removed (passive page-data badges remain active)
    const calledUrls: string[] = [];
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      calledUrls.push(url);
      if (isYtImgUrl(url)) {
        return new Response(new Uint8Array([255, 216, 255]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      if (url.includes('/youtubei/v1/player') && body.includes('pmanD_s7G3U')) {
        return new Response(
          JSON.stringify({
            playabilityStatus: { status: 'OK' },
            videoDetails: {
              videoId: 'pmanD_s7G3U',
              title: 'Demon Slayer | OP | "Gurenge" by LiSA HD',
              author: 'animelab',
              shortDescription:
                "Subscribe to Funimation's YouTube Channel: https://weareani.me/sjvgds LiSA performs Gurenge opening theme song.",
              keywords: ['Anime'],
            },
            microformat: { playerMicroformatRenderer: { category: 'Entertainment' } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('', { status: 404 });
    });

    try {
      const bundle = await fetchYouTubeVideoBundle('https://www.youtube.com/watch?v=pmanD_s7G3U', {
        includeCaptions: true,
      });
      expect('error' in bundle).toBe(false);
      if (!('error' in bundle)) {
        expect(bundle.captionsStatus).toBe('no_tracks');
      }

      await fetchCardMusicAttribution('pmanD_s7G3U');
      expect(calledUrls.some((u) => u.includes('/youtubei/v1/search'))).toBe(false);
    } finally {
      mockFetch.mockRestore();
      resetCardCaptionCachesForTests();
    }
  });

  it('prioritizes English/UI caption tracks beyond index 3, reports blocked tracks clearly, and reuses preCapturedCaptions', async () => {
    const ordered = prioritizeCaptionTracks([
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=ar', languageCode: 'ar', name: 'Arabic' },
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=zh', languageCode: 'zh-Hans', name: 'Chinese' },
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=fr', languageCode: 'fr', name: 'French' },
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=cs', languageCode: 'cs', name: 'Czech' },
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=en-asr', languageCode: 'en', name: 'English (auto)', kind: 'asr' },
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=en', languageCode: 'en', name: 'English' },
    ]);
    expect(ordered[0].languageCode).toBe('en');
    expect(ordered[0].kind).toBeUndefined();

    // 1. When tracks exist (e.g. ANDROID has zh, en) but /api/timedtext returns HTTP 429,
    //    report captionsStatus='fetch_blocked' & availableCaptionLangs (and retry later when unblocked).
    const mockBlocked = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      if (isYtImgUrl(url)) {
        return new Response(new Uint8Array([255, 216, 255]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      if (url.includes('/youtubei/v1/player') && body.includes('capBlk00001')) {
        return new Response(
          JSON.stringify({
            playabilityStatus: { status: 'OK' },
            videoDetails: {
              videoId: 'capBlk00001',
              title: 'Captioned Song Video',
              author: 'Artist',
              shortDescription: 'Official release',
            },
            microformat: { playerMicroformatRenderer: { category: 'Music' } },
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  { baseUrl: 'https://www.youtube.com/api/timedtext?v=capBlk00001&lang=zh', languageCode: 'zh' },
                  { baseUrl: 'https://www.youtube.com/api/timedtext?v=capBlk00001&lang=en', languageCode: 'en' },
                ],
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/timedtext')) {
        return new Response('Too Many Requests', { status: 429 });
      }
      return new Response('', { status: 404 });
    });

    try {
      const blockedBundle = await fetchYouTubeVideoBundle('https://www.youtube.com/watch?v=capBlk00001', {
        includeCaptions: true,
      });
      expect('error' in blockedBundle).toBe(false);
      if (!('error' in blockedBundle)) {
        expect(blockedBundle.captionsStatus).toBe('fetch_blocked');
        expect(blockedBundle.availableCaptionLangs).toEqual(['zh', 'en']);
      }

      // 2. When preCapturedCaptions from an open /watch tab are passed, bypass blocked timedtext!
      const reused = await fetchYouTubeVideoBundle('https://www.youtube.com/watch?v=capBlk00001', {
        includeCaptions: true,
        preCapturedCaptions: {
          tracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=capBlk00001&lang=en', languageCode: 'en', name: 'English' }],
          cues: [{ startSec: 12, endSec: 16, text: 'Singing the chorus together' }],
        },
      });
      expect('error' in reused).toBe(false);
      if (!('error' in reused)) {
        expect(reused.captionsStatus).toBe('fetched');
        expect(reused.captionLanguage).toBe('en');
        expect(reused.captionCues?.[0].text).toBe('Singing the chorus together');
      }
    } finally {
      mockBlocked.mockRestore();
      resetCardCaptionCachesForTests();
    }
  });

  it('uses symmetric home-topic anchor competition so bare-word hubness on foreign TV dramas cannot beat live-action movie/drama anchors for "anime"', () => {
    // 1. Direct calibration test matching TE5_23NBmrM ("Meri Beti Koi Cook Nahi Hai Tumhari! | Dar e Nijaat | ARY Digital Drama")
    //    where bare "anime" had high rawCosine (0.556), while the symmetric home topic anchor ("anime, manga, cartoon, animation")
    //    scored 0.417 — losing to competing "live action movie / bollywood" (0.464) with "television drama" at 0.391.
    const dramaFpScore = calibrateTextWithContext(
      0.556,
      {
        uiMax: 0.25,
        hubBaseline: 0.32,
        debiasedCosine: 0.35,
        homeTopicSim: 0.417,
        topicSiblingMax: 0.464,
        topicSiblingSecond: 0.391,
        geoSiblingMax: null,
        geoSiblingSecond: null,
      },
      'title'
    );
    expect(dramaFpScore).toBeLessThan(0.35);

    // 2. Hindi TV serial false positive ("Anupamaa ... StarPlus Hindi Serial") where bare "anime" hit 0.494
    //    but homeTopicSim was 0.236 vs television drama 0.498 must never falsely trigger isDualTopic.
    const hindiSerialFp = calibrateTextWithContext(
      0.494,
      {
        uiMax: 0.22,
        hubBaseline: 0.28,
        debiasedCosine: 0.36,
        homeTopicSim: 0.236,
        topicSiblingMax: 0.498,
        topicSiblingSecond: 0.401,
        geoSiblingMax: null,
        geoSiblingSecond: null,
      },
      'title'
    );
    expect(hindiSerialFp).toBeLessThan(0.1);

    // 3. Genuine match ("Best Japanese Animation Movies to Watch") where homeTopicSim (0.658) clearly beats
    //    competing "live action movie" (0.445) passes Balanced cleanly instead of being penalized by bare-word asymmetry.
    const trueAnimeScore = calibrateTextWithContext(
      0.466,
      {
        uiMax: 0.2,
        hubBaseline: 0.24,
        debiasedCosine: 0.42,
        homeTopicSim: 0.658,
        topicSiblingMax: 0.445,
        topicSiblingSecond: 0.263,
        geoSiblingMax: null,
        geoSiblingSecond: null,
      },
      'title'
    );
    expect(trueAnimeScore).toBeGreaterThanOrEqual(0.75);

    // 4. End-to-end evaluateRulesHybrid automatically computes homeTopicSim when cos(kw, topicAnchor) >= 0.65
    const norm = (arr: number[]) => {
      const n = Math.hypot(...arr);
      return new Float32Array(arr.map((x) => x / n));
    };
    const animeRule = createNewRule({
      name: 'Anime',
      type: 'filter',
      keywords: ['anime'],
      threshold: 0.65,
      modalities: { text: true, description: false, visual: false, captions: false },
    });
    // Basis: [0]=anime-home, [1]=drama/bollywood-competing, [2]=bare-keyword-hubness, [3]=music
    const kwVec = norm([0.85, 0.0, 0.52, 0.0]);
    const animeHomeAnchor = norm([1.0, 0.0, 0.0, 0.0]);
    const dramaAnchor = norm([0.0, 1.0, 0.0, 0.0]);
    const musicAnchor = norm([0.0, 0.0, 0.0, 1.0]);
    // Foreign drama title aligns with dramaAnchor (0.55) + hubness (0.62) -> rawCos(title, kw) ~0.68,
    // yet symmetric homeTopicSim (0.35) loses to dramaAnchor (0.55).
    const dramaTitleVec = norm([0.35, 0.55, 0.62, 0.1]);
    const evalRes = evaluateRulesHybrid({
      videoId: 'TE5_23NBmrM',
      surface: 'feed',
      ruleSetHash: 'h-te5',
      combinedText: 'Meri Beti Koi Cook Nahi Hai Tumhari! | Dar e Nijaat | ARY Digital Drama',
      titleText: 'Meri Beti Koi Cook Nahi Hai Tumhari! | Dar e Nijaat | ARY Digital Drama',
      rules: [animeRule],
      textEmbedding: dramaTitleVec,
      textCalibrationContext: {
        topicAnchorVectors: [animeHomeAnchor, dramaAnchor, musicAnchor],
        referenceVectors: [animeHomeAnchor, dramaAnchor, musicAnchor],
      },
      ruleEmbeddingsMap: new Map([[animeRule.id, { textVectors: [kwVec], visualVectors: [] }]]),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(evalRes.topFilter).toBeNull();
  });

  it('requires real music identity or multi-source corroboration for generic "music" rules (blocking stray #music tags and BGM mis-categorization)', () => {
    expect(isGenericMusicKeyword('music')).toBe(true);
    expect(isGenericMusicKeyword('Música')).toBe(true);
    expect(isGenericMusicKeyword('音楽')).toBe(true);
    expect(isGenericMusicKeyword('jazz')).toBe(false);
    expect(isGenericMusicKeyword('Linkin Park')).toBe(false);

    // 1. Background-music / royalty-free licensing tags are stripped cleanly by sanitizeVideoTags
    const cleanedTags = sanitizeVideoTags(
      ['pizza', 'cooking', 'background music', 'bgm', 'no copyright music', 'epidemic sound', 'music'],
      'Step by step recipe #food #royaltyfreemusic #music'
    );
    expect(cleanedTags).toContain('music');
    expect(cleanedTags).not.toContain('background music');
    expect(cleanedTags).not.toContain('bgm');
    expect(cleanedTags).not.toContain('no copyright music');
    expect(cleanedTags).not.toContain('epidemic sound');
    expect(cleanedTags).not.toContain('royaltyfreemusic');

    const musicBalanced = createNewRule({
      name: 'Music',
      type: 'highlighter',
      keywords: ['music'],
      threshold: 0.65,
      glowColor: '#38bdf8',
    });
    const musicBroad = createNewRule({
      name: 'Music Broad',
      type: 'highlighter',
      keywords: ['music'],
      threshold: 0.52,
      glowColor: '#22c55e',
    });

    // 2. Non-music vlog with ONLY a #music tag (even in a small 1-3 hashtag list!) must NOT match Balanced or Broad
    const vlogRes = evaluateRulesHybrid({
      videoId: 'vlogMus0001',
      surface: 'feed',
      ruleSetHash: 'h-mus-edge',
      combinedText: 'My 24 Hours in Tokyo Alone! — Sarah Vlogs',
      titleText: 'My 24 Hours in Tokyo Alone!',
      channelText: 'Sarah Vlogs',
      descriptionLines: ['Exploring Shibuya, eating ramen, and walking around Shinjuku at night.'],
      tags: ['tokyo', 'vlog', 'music'],
      rules: [musicBalanced, musicBroad],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(vlogRes.allMatches).toHaveLength(0);

    // 3. Non-music video accidentally tagged with YouTube category "Music" (e.g. due to background music)
    //    must be discounted below Broad & Balanced when Title/Channel/Desc/Tags lack music corroboration
    const bgmCatRes = evaluateRulesHybrid({
      videoId: 'catFail0001',
      surface: 'feed',
      ruleSetHash: 'h-mus-edge',
      combinedText: 'Top 10 Funny Cat Fails Compilation 2026 — Daily Pets',
      titleText: 'Top 10 Funny Cat Fails Compilation 2026',
      channelText: 'Daily Pets',
      descriptionLines: ['Try not to laugh at these hilarious cats jumping off couches.'],
      tags: ['cats', 'funny', 'pets', 'fails', 'Music'],
      category: 'Music',
      rules: [musicBalanced, musicBroad],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(bgmCatRes.allMatches).toHaveLength(0);

    // 4. Genuine music video with category="Music" + music cues (e.g. Demon Slayer OP "Gurenge") still scores 92%
    const realMusicRes = evaluateRulesHybrid({
      videoId: 'pmanD_s7G3U',
      surface: 'feed',
      ruleSetHash: 'h-mus-edge',
      combinedText: 'Demon Slayer | OP | "Gurenge" by LiSA HD — animelab',
      titleText: 'Demon Slayer | OP | "Gurenge" by LiSA HD',
      channelText: 'animelab',
      descriptionLines: ['is performing the series opening theme song "Gurenge" (紅蓮華).'],
      tags: ['Anime', 'Music'],
      category: 'Music',
      rules: [musicBalanced],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(realMusicRes.topHighlighter?.matchSource).toBe('category');
    expect(realMusicRes.topHighlighter?.score).toBeGreaterThanOrEqual(0.9);

    // 5. Non-category video with MULTIPLE independent music references (Description + non-generic Music Tags, or Description + Captions) passes cleanly
    const multiSourceDescTags = evaluateRulesHybrid({
      videoId: 'studioJam01',
      surface: 'feed',
      ruleSetHash: 'h-mus-edge',
      combinedText: 'Session #4 — Home Studio',
      titleText: 'Session #4',
      channelText: 'Home Studio',
      descriptionLines: ['Live studio jam with drums, bass, and synth tracklist.'],
      tags: ['studio session', 'music', 'live performance', 'synth'],
      rules: [musicBalanced],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(multiSourceDescTags.topHighlighter).not.toBeNull();
    expect(multiSourceDescTags.topHighlighter!.score).toBeGreaterThanOrEqual(0.65);

    const musicWatchFilter = createNewRule({
      name: 'Music Filter',
      type: 'filter',
      keywords: ['music'],
      threshold: 0.65,
    });
    const multiSourceCaptions = evaluateRulesHybrid({
      videoId: 'capMus00001',
      surface: 'watch',
      ruleSetHash: 'h-mus-edge',
      combinedText: 'Episode 12 Highlight — Alex Talks',
      titleText: 'Episode 12 Highlight',
      channelText: 'Alex Talks',
      descriptionLines: ['We discuss how music shapes memory.'],
      tags: ['podcast', 'music'],
      captionCorroboration: 0.85,
      rules: [musicWatchFilter],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(multiSourceCaptions.topFilter).not.toBeNull();
    expect(multiSourceCaptions.topFilter!.score).toBeGreaterThanOrEqual(0.65);
  });

  it('evaluates YouTube Category independently of Descriptions & Tags and lets Category + Desc/Tags match music videos even with Thumbnails disabled', () => {
    const musicCatAndDescNoThumb = createNewRule({
      name: 'Music',
      type: 'highlighter',
      keywords: ['music'],
      threshold: 0.65,
      modalities: {
        text: true,
        category: true,
        description: true,
        visual: false,
        captions: true,
      },
    });
    const musicCatOnly = createNewRule({
      name: 'Music Cat Only',
      type: 'highlighter',
      keywords: ['music'],
      threshold: 0.65,
      modalities: {
        text: false,
        category: true,
        description: false,
        visual: false,
        captions: false,
      },
    });
    const musicDescOnlyNoCat = createNewRule({
      name: 'Music Desc Only',
      type: 'highlighter',
      keywords: ['music'],
      threshold: 0.65,
      modalities: {
        text: false,
        category: false,
        description: true,
        visual: false,
        captions: false,
      },
    });

    // 1. Music video with Category="Music" + description/tag mention and NO thumbnail source still matches cleanly
    const artTrackRes = evaluateRulesHybrid({
      videoId: 'artTrack001',
      surface: 'feed',
      ruleSetHash: 'h-cat-indep',
      combinedText: 'Midnight Pulse — Neon Echo',
      titleText: 'Midnight Pulse',
      channelText: 'Neon Echo',
      descriptionLines: ['Provided to YouTube by Indie Distro', '℗ 2026 Neon Echo Music'],
      tags: ['music'],
      category: 'Music',
      rules: [musicCatAndDescNoThumb, musicCatOnly, musicDescOnlyNoCat],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(artTrackRes.allMatches.find((m) => m.ruleId === musicCatAndDescNoThumb.id)?.matchSource).toBe(
      'category'
    );
    expect(artTrackRes.allMatches.find((m) => m.ruleId === musicCatOnly.id)?.matchSource).toBe(
      'category'
    );
    // When Category is disabled (musicDescOnlyNoCat), it must NOT match via Category
    expect(
      artTrackRes.allMatches.find((m) => m.ruleId === musicDescOnlyNoCat.id)?.matchSource
    ).not.toBe('category');

    // 2. Non-music video with category="Music" (background music) + non-music title cue still stays blocked
    const workoutRes = evaluateRulesHybrid({
      videoId: 'wrkBgMus001',
      surface: 'feed',
      ruleSetHash: 'h-cat-indep',
      combinedText: '10 Minute Abs Workout Routine — FitDaily',
      titleText: '10 Minute Abs Workout Routine',
      channelText: 'FitDaily',
      descriptionLines: ['Daily core routine with upbeat background music.'],
      tags: ['workout', 'fitness', 'music'],
      category: 'Music',
      rules: [musicCatAndDescNoThumb, musicCatOnly],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(workoutRes.allMatches).toHaveLength(0);

    // 3. Disabling Category blocks a pure Category match (e.g. "gaming" on Gaming category with no description/title mention)
    const gamingNoCat = createNewRule({
      name: 'Gaming No Cat',
      type: 'filter',
      keywords: ['gaming'],
      threshold: 0.65,
      modalities: { text: false, category: false, description: true, visual: false, captions: false },
    });
    const gamingCatOn = createNewRule({
      name: 'Gaming Cat On',
      type: 'filter',
      keywords: ['gaming'],
      threshold: 0.65,
      modalities: { text: false, category: true, description: false, visual: false, captions: false },
    });
    const gamingRes = evaluateRulesHybrid({
      videoId: 'gameCat0001',
      surface: 'feed',
      ruleSetHash: 'h-cat-indep',
      combinedText: 'Night Run Part 3 — StreamerX',
      titleText: 'Night Run Part 3',
      channelText: 'StreamerX',
      descriptionLines: ['Thanks for watching!'],
      tags: ['speedrun'],
      category: 'Gaming',
      rules: [gamingNoCat, gamingCatOn],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(gamingRes.allMatches.some((m) => m.ruleId === gamingNoCat.id)).toBe(false);
    expect(gamingRes.allMatches.find((m) => m.ruleId === gamingCatOn.id)?.matchSource).toBe(
      'category'
    );
  });
});
