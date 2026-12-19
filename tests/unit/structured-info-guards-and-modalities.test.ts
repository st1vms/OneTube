import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  fetchCardStructuredAttribution,
  resetCardCaptionCachesForTests,
} from '../../src/background/fetcher';
import {
  computeTitleCacheHash,
  extractStructuredVideoInfoFromInitialData,
  extractYouTubeResponseIdentity,
  verifyYouTubeResponseTarget,
} from '../../src/shared/description-utils';
import { calibrateTextWithContext, evaluateRulesHybrid, l2Normalize } from '../../src/offscreen/scorer';
import { type Rule } from '../../src/shared/types';

describe('Structured Info Guards, Cross-Short Isolation & Modalities', () => {
  it('guards short-acronym MiniLM hub false positives while preserving home-topic and synonym matches and title cache hashes', () => {
    // Acronym hub ("gta" with kwCodeHub=0.62) vs slang/handle ("gg"/"pov"/"deagzzzshorts") is crushed
    expect(
      calibrateTextWithContext(
        0.75,
        {
          uiMax: 0.25,
          hubBaseline: 0.22,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.62,
          codeSiblingMax: 0.93,
        },
        'title'
      )
    ).toBeLessThan(0.1);
    expect(
      calibrateTextWithContext(
        0.44,
        {
          uiMax: 0.2,
          hubBaseline: 0.2,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.62,
          codeSiblingMax: 0.46,
        },
        'title'
      )
    ).toBeLessThan(0.45);

    // Genuine synonym match for a short acronym ("ai" -> "Artificial Intelligence breakthrough", raw=0.51, sib=0.32) stays >= 70%
    expect(
      calibrateTextWithContext(
        0.51,
        {
          uiMax: 0.2,
          hubBaseline: 0.2,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.62,
          codeSiblingMax: 0.32,
        },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.7);

    // Broad home-topic keyword ("anime" -> "Studio Ghibli animation review") is not penalized by code/acronym hub anchors
    expect(
      calibrateTextWithContext(
        0.54,
        {
          uiMax: 0.2,
          hubBaseline: 0.2,
          homeTopicSim: 0.62,
          topicSiblingMax: 0.35,
          topicSiblingSecond: 0.28,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.46,
          codeSiblingMax: 0.5,
        },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.8);

    // OOV/ALL-CAPS YouTube channel handles ("NPCAPIENS", "@NPCAPIENS", "IGN", "xQc") against
    // short keywords ("gta") stay well below Broad (52%) in EmbeddingGemma,
    // while genuine semantic channels ("Coin Bureau" vs "crypto", "Rockstar Games" vs "gta 6") remain strong.
    expect(
      calibrateTextWithContext(
        0.159,
        {
          uiMax: 0.3,
          hubBaseline: 0.14,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.45,
          codeSiblingMax: 0.22,
        },
        'channel'
      )
    ).toBeLessThan(0.25);
    expect(
      calibrateTextWithContext(
        0.22,
        {
          uiMax: 0.3,
          hubBaseline: 0.14,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.45,
          codeSiblingMax: 0.24,
        },
        'channel'
      )
    ).toBeLessThan(0.45);
    expect(
      calibrateTextWithContext(
        0.32,
        {
          uiMax: 0.25,
          hubBaseline: 0.12,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.4,
          codeSiblingMax: 0.16,
        },
        'channel'
      )
    ).toBeGreaterThanOrEqual(0.7);
    expect(
      calibrateTextWithContext(
        0.34,
        {
          uiMax: 0.3,
          hubBaseline: 0.14,
          homeTopicSim: 0.36,
          topicSiblingMax: 0.2,
          topicSiblingSecond: 0.16,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.4,
          codeSiblingMax: 0.18,
        },
        'channel'
      )
    ).toBeGreaterThanOrEqual(0.75);

    // Real reported EmbeddingGemma regressions:
    // - qtqPung9G4Y ("EVERYTHING WILL KILL YOU | Shut In") vs "avengers doomsday" (cosine 0.126 -> < 30%)
    expect(
      calibrateTextWithContext(
        0.126,
        {
          uiMax: 0.42,
          hubBaseline: 0.11,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'title'
      )
    ).toBeLessThan(0.3);
    // - Wk4IKMpw4T8 ("GHOST HUNTING with FRIENDS! | Devour...") vs "avengers doomsday" (0.126) / "avengers" (0.157) -> < 35%
    expect(
      calibrateTextWithContext(
        0.157,
        {
          uiMax: 0.4,
          hubBaseline: 0.12,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'title'
      )
    ).toBeLessThan(0.35);
    // - Forza Horizon 6 vs "gta 6" (competing video game anchor 0.336 beats raw 0.305, racing/car 2nd anchor 0.25 -> < 45%)
    expect(
      calibrateTextWithContext(
        0.305,
        {
          uiMax: 0.35,
          hubBaseline: 0.16,
          topicSiblingMax: 0.336,
          topicSiblingSecond: 0.25,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'title'
      )
    ).toBeLessThan(0.45);
    // - "Robert Downey Jr Returns as Doctor Doom in MCU" vs "avengers doomsday" (cosine 0.394 -> >= 90%)
    expect(
      calibrateTextWithContext(
        0.394,
        {
          uiMax: 0.35,
          hubBaseline: 0.14,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.9);

    // Title cache hash invalidates cached textVec when a video's title changes (e.g. recycled Short fix)
    expect(computeTitleCacheHash('')).toBe('');
    expect(computeTitleCacheHash('   ')).toBe('');
    const hGta = computeTitleCacheHash('GTA 6 Crazy Stunt');
    const hSpeed = computeTitleCacheHash('iShowSpeed Finally Fought Back in 2026 💪🔥');
    expect(hGta).toMatch(/^[0-9a-f]{8}$/);
    expect(hSpeed).toMatch(/^[0-9a-f]{8}$/);
    expect(hGta).not.toBe(hSpeed);
  });

  it('prevents cross-Short structured Game contamination (8wt-n6W0aA4 Forza Horizon 6 must never inherit Grand Theft Auto VI from another Short)', async () => {
    resetCardCaptionCachesForTests();

    const makeShortsStructuredResp = (opts: {
      title?: string;
      channel?: string;
      game: string;
      useTitleViewModel?: boolean;
      a11yLabel?: string;
      audioPivotVideoId?: string;
      feedbackVideoId?: string;
      extraPrefetchGame?: string;
    }) => ({
      overlay: {
        reelPlayerOverlayRenderer: {
          reelPlayerHeaderSupportedRenderers: {
            reelPlayerHeaderRenderer: {
              ...(opts.a11yLabel
                ? { accessibility: { accessibilityData: { label: opts.a11yLabel } } }
                : {}),
            },
          },
          ...(opts.feedbackVideoId
            ? {
                menu: {
                  menuRenderer: {
                    items: [
                      {
                        menuServiceItemRenderer: {
                          serviceEndpoint: {
                            feedbackEndpoint: {
                              userFeedbackEndpointProductSpecificValueData: [
                                { key: 'video_id', value: opts.feedbackVideoId },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              }
            : {}),
        },
      },
      engagementPanels: [
        {
          engagementPanelSectionListRenderer: {
            content: {
              structuredDescriptionContentRenderer: {
                items: [
                  ...(opts.title && opts.useTitleViewModel
                    ? [{ videoTitleHeaderViewModel: { videoTitle: { content: opts.title } } }]
                    : []),
                  {
                    videoDescriptionHeaderRenderer: {
                      ...(!opts.useTitleViewModel && opts.title
                        ? { title: { runs: [{ text: opts.title }] } }
                        : {}),
                      ...(opts.channel ? { channel: { simpleText: opts.channel } } : {}),
                    },
                  },
                  {
                    videoAttributesSectionViewModel: {
                      headerTitle: 'Games',
                      videoAttributeViewModels: [
                        {
                          videoAttributeViewModel: {
                            imageStyle: 'VIDEO_ATTRIBUTE_IMAGE_STYLE_BOX_ART',
                            title: opts.game,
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
        ...(opts.audioPivotVideoId
          ? [
              {
                engagementPanelSectionListRenderer: {
                  content: {
                    richGridRenderer: {
                      header: {
                        pageHeaderViewModel: {
                          title: {
                            dynamicTextViewModel: {
                              rendererContext: {
                                commandContext: {
                                  onTap: {
                                    innertubeCommand: {
                                      reelWatchEndpoint: { videoId: opts.audioPivotVideoId },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                      contents: [
                        {
                          videoAttributesSectionViewModel: {
                            headerTitle: 'Games',
                            videoAttributeViewModels: [
                              {
                                videoAttributeViewModel: {
                                  imageStyle: 'VIDEO_ATTRIBUTE_IMAGE_STYLE_BOX_ART',
                                  title: 'Grand Theft Auto VI',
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
            ]
          : []),
      ],
      ...(opts.extraPrefetchGame
        ? {
            entries: [
              {
                command: {
                  reelWatchEndpoint: {
                    videoId: 'gtaNext0001',
                    unserializedPrefetchData: {
                      reelItemWatchResponse: {
                        engagementPanels: [
                          {
                            engagementPanelSectionListRenderer: {
                              content: {
                                structuredDescriptionContentRenderer: {
                                  items: [
                                    {
                                      videoAttributesSectionViewModel: {
                                        headerTitle: 'Games',
                                        videoAttributeViewModels: [
                                          {
                                            videoAttributeViewModel: {
                                              imageStyle: 'VIDEO_ATTRIBUTE_IMAGE_STYLE_BOX_ART',
                                              title: opts.extraPrefetchGame,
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
                        ],
                      },
                    },
                  },
                },
              },
            ],
          }
        : {}),
    });

    const target8wt = {
      videoId: '8wt-n6W0aA4',
      title: 'Can Games Beat the REAL Nissan 350Z Sound? 🔊',
      channelName: 'NPCAPIENS',
    };

    // 1. Valid 8wt-n6W0aA4 Shorts ytInitialData (reusing another Short's audio pivot + embedded GTA VI prefetch)
    //    must match 8wt-n6W0aA4, ignore the audio-pivot videoId & prefetched GTA VI, and extract ONLY Forza Horizon 6!
    const valid8wtResp = makeShortsStructuredResp({
      title: target8wt.title,
      channel: target8wt.channelName,
      game: 'Forza Horizon 6',
      useTitleViewModel: true,
      a11yLabel: `${target8wt.title} @NPCAPIENS 4 months ago`,
      audioPivotVideoId: 'origAudio99',
      extraPrefetchGame: 'Grand Theft Auto VI',
    });
    const validIdentity = extractYouTubeResponseIdentity(valid8wtResp, {
      ignorePlayerResponse: true,
    });
    expect(validIdentity.videoId).toBeNull(); // Audio-pivot ID must NOT be mistaken for the Short's own videoId
    expect(validIdentity.title).toBe(target8wt.title);
    expect(
      verifyYouTubeResponseTarget(valid8wtResp, target8wt, {
        ignorePlayerResponse: true,
        requirePositiveCorroboration: true,
      })
    ).toMatchObject({ ok: true, reason: 'matched_title' });
    const extracted8wt = extractStructuredVideoInfoFromInitialData(valid8wtResp, {
      category: 'Gaming',
      expectedVideoId: target8wt.videoId,
      expectedTitle: target8wt.title,
    });
    expect(extracted8wt.items).toEqual([{ kind: 'game', label: 'Forza Horizon 6' }]);

    // 2. Stale previous Short's yt-navigate-finish detail.response (GTA VI, no playerResponse/currentVideoEndpoint)
    //    paired with 8wt-n6W0aA4's playerResponse MUST be rejected by BOTH verifyYouTubeResponseTarget
    //    and extractStructuredVideoInfoFromInitialData!
    const staleGtaResp = makeShortsStructuredResp({
      title: 'GTA 6 Trailer 2 Hidden Physics Details!',
      channel: 'GTAClips',
      game: 'Grand Theft Auto VI',
      useTitleViewModel: true,
      a11yLabel: 'GTA 6 Trailer 2 Hidden Physics Details! @GTAClips 1 day ago',
    });
    expect(
      verifyYouTubeResponseTarget(staleGtaResp, target8wt, {
        ignorePlayerResponse: true,
        requirePositiveCorroboration: true,
      })
    ).toMatchObject({ ok: false, reason: 'title_mismatch' });
    expect(
      extractStructuredVideoInfoFromInitialData(staleGtaResp, {
        category: 'Gaming',
        expectedVideoId: target8wt.videoId,
        expectedTitle: target8wt.title,
      }).items
    ).toEqual([]);

    // 3. Stale response with only overlay accessibility label or no identity at all MUST also be rejected
    const staleA11yOnlyResp = makeShortsStructuredResp({
      game: 'Grand Theft Auto VI',
      a11yLabel: 'GTA VI Vice City Night Drive @GTAClips 3 days ago',
    });
    expect(
      verifyYouTubeResponseTarget(staleA11yOnlyResp, target8wt, {
        ignorePlayerResponse: true,
        requirePositiveCorroboration: true,
      })
    ).toMatchObject({ ok: false, reason: 'a11y_mismatch' });

    const unidentifiableResp = makeShortsStructuredResp({
      game: 'Grand Theft Auto VI',
    });
    expect(
      verifyYouTubeResponseTarget(unidentifiableResp, target8wt, {
        ignorePlayerResponse: true,
        requirePositiveCorroboration: true,
      })
    ).toMatchObject({ ok: false, reason: 'uncorroborated' });

    // 4. Explicit feedback menu video_id match overrides auto-translated title differences for the SAME Short
    const translatedSameShortResp = makeShortsStructuredResp({
      title: 'I giochi battono il VERO suono della Nissan 350Z? 🔊',
      channel: 'NPCAPIENS',
      game: 'Forza Horizon 6',
      feedbackVideoId: target8wt.videoId,
    });
    expect(
      verifyYouTubeResponseTarget(translatedSameShortResp, target8wt, {
        ignorePlayerResponse: true,
        requirePositiveCorroboration: true,
      })
    ).toMatchObject({ ok: true, reason: 'matched_id' });
    expect(
      extractStructuredVideoInfoFromInitialData(translatedSameShortResp, {
        category: 'Gaming',
        expectedVideoId: target8wt.videoId,
        expectedTitle: target8wt.title,
      }).items
    ).toEqual([{ kind: 'game', label: 'Forza Horizon 6' }]);

    // 5. Scoring 8wt-n6W0aA4 with its real Forza Horizon 6 Game must NOT match the GTA rule
    const gtaRule: Rule = {
      id: 'rule-gta-8wt',
      name: 'GTA',
      type: 'highlighter',
      enabled: true,
      keywords: ['gta 6', 'gta VI', 'gta', 'grand theft auto'],
      threshold: 0.7,
      surfaces: { feed: true, sidebar: true, shorts: true, watch: false },
      modalities: { text: true, category: true, description: true, visual: true, captions: true },
      glowColor: '#38bdf8',
      createdAt: 1,
      updatedAt: 1,
    };
    const eval8wt = evaluateRulesHybrid({
      videoId: target8wt.videoId,
      surface: 'shorts',
      ruleSetHash: 'h-gta-8wt',
      combinedText: `${target8wt.title} — ${target8wt.channelName}`,
      titleText: target8wt.title,
      channelText: target8wt.channelName,
      descriptionLines: [
        'Which game captured the legendary Nissan 350Z (VQ35DE) exhaust sound the best?',
        'In this video, we compare the Real Life Nissan 350Z sound with Forza Horizon 6, Gran Turismo 7, The Crew Motorfest, NFS Heat, and NFS Payback!',
      ],
      tags: ['nissan 350z sound', 'forza horizon 6 nissan 350z', 'gran turismo 7 nissan 350z', 'Gaming'],
      category: 'Gaming',
      structuredInfo: extracted8wt.items,
      rules: [gtaRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(eval8wt.topHighlighter).toBeNull();
    expect(eval8wt.allMatches).toEqual([]);

    // 6. fetchCardStructuredAttribution rejects a mismatched /youtubei/v1/next videoId response
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          currentVideoEndpoint: { watchEndpoint: { videoId: 'gtaOther123' } },
          engagementPanels: staleGtaResp.engagementPanels,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    ) as unknown as typeof fetch;
    try {
      const attr = await fetchCardStructuredAttribution(target8wt.videoId, {
        title: target8wt.title,
        channelName: target8wt.channelName,
        description: 'Forza Horizon 6 Nissan 350Z comparison',
        tags: ['Gaming'],
        category: 'Gaming',
        isLive: false,
      });
      expect(attr).toBeNull();
    } finally {
      globalThis.fetch = prevFetch;
      resetCardCaptionCachesForTests();
    }
  });

  it('evaluates Video Title (modalities.text) and Channel Name (modalities.channel) independently and preserves legacy rule fallback', () => {
    const kwVec = l2Normalize(new Float32Array([1, 0, 0, 0, 0, 0, 0, 0]));
    const matchingVec = l2Normalize(new Float32Array([0.96, 0.28, 0, 0, 0, 0, 0, 0]));
    const unrelatedVec = l2Normalize(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0]));

    const baseRule: Rule = {
      id: 'rule-sep-channel',
      name: 'Woodworking',
      type: 'filter',
      enabled: true,
      keywords: ['woodworking'],
      threshold: 0.7,
      surfaces: { feed: true, sidebar: true, shorts: true, watch: false },
      modalities: {
        text: false,
        channel: true,
        category: false,
        description: false,
        visual: false,
        captions: false,
      },
      glowColor: '#38bdf8',
      createdAt: 1,
      updatedAt: 1,
    };
    const embeddings = new Map([
      [baseRule.id, { textVectors: [kwVec], visualVectors: [] }],
    ]);

    // 1. Channel ON, Title OFF: deterministic title hit is ignored; deterministic channel hit matches
    const detChannelOnlyOnTitle = evaluateRulesHybrid({
      videoId: 'vid-ch-1',
      surface: 'feed',
      ruleSetHash: 'h-ch-1',
      combinedText: 'Woodworking basics — Culinary Lab',
      titleText: 'Woodworking basics',
      channelText: 'Culinary Lab',
      rules: [baseRule],
      ruleEmbeddingsMap: embeddings,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(detChannelOnlyOnTitle.topFilter).toBeNull();

    const detChannelOnlyOnChannel = evaluateRulesHybrid({
      videoId: 'vid-ch-2',
      surface: 'feed',
      ruleSetHash: 'h-ch-2',
      combinedText: 'Kitchen tour — Woodworking Daily',
      titleText: 'Kitchen tour',
      channelText: 'Woodworking Daily',
      rules: [baseRule],
      ruleEmbeddingsMap: embeddings,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(detChannelOnlyOnChannel.topFilter?.matchSource).toBe('channel');

    // 2. Channel ON, Title OFF: semantic title embedding is ignored; semantic channel embedding matches
    const semChannelOnly = evaluateRulesHybrid({
      videoId: 'vid-ch-3',
      surface: 'feed',
      ruleSetHash: 'h-ch-3',
      combinedText: 'Unrelated topic — Maker Studio',
      titleText: 'Unrelated topic',
      channelText: 'Maker Studio',
      textEmbedding: matchingVec,
      channelEmbedding: unrelatedVec,
      rules: [baseRule],
      ruleEmbeddingsMap: embeddings,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(semChannelOnly.topFilter).toBeNull();

    const semChannelHit = evaluateRulesHybrid({
      videoId: 'vid-ch-4',
      surface: 'feed',
      ruleSetHash: 'h-ch-4',
      combinedText: 'Unrelated topic — Carpenter Guild',
      titleText: 'Unrelated topic',
      channelText: 'Carpenter Guild',
      textEmbedding: unrelatedVec,
      channelEmbedding: matchingVec,
      rules: [baseRule],
      ruleEmbeddingsMap: embeddings,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(semChannelHit.topFilter?.matchSource).toBe('channel_semantic');

    // 3. Title ON, Channel OFF: deterministic & semantic channel hits are ignored; title hits match
    const titleOnlyRule: Rule = {
      ...baseRule,
      modalities: { ...baseRule.modalities, text: true, channel: false },
    };
    const titleOnlyChanBlocked = evaluateRulesHybrid({
      videoId: 'vid-ch-5',
      surface: 'feed',
      ruleSetHash: 'h-ch-5',
      combinedText: 'Daily Vlog — Woodworking Daily',
      titleText: 'Daily Vlog',
      channelText: 'Woodworking Daily',
      textEmbedding: unrelatedVec,
      channelEmbedding: matchingVec,
      rules: [titleOnlyRule],
      ruleEmbeddingsMap: embeddings,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(titleOnlyChanBlocked.topFilter).toBeNull();

    const titleOnlyHit = evaluateRulesHybrid({
      videoId: 'vid-ch-6',
      surface: 'feed',
      ruleSetHash: 'h-ch-6',
      combinedText: 'Cabinet joinery — Daily Vlog',
      titleText: 'Cabinet joinery',
      channelText: 'Daily Vlog',
      textEmbedding: matchingVec,
      channelEmbedding: unrelatedVec,
      rules: [titleOnlyRule],
      ruleEmbeddingsMap: embeddings,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(titleOnlyHit.topFilter?.matchSource).toBe('title_semantic');

    // 4. Legacy rule omitting `channel` inherits `text`
    const legacyTextTrue: Rule = {
      ...baseRule,
      modalities: { text: true, category: false, description: false, visual: false, captions: false },
    };
    const legacyTrueRes = evaluateRulesHybrid({
      videoId: 'vid-ch-7',
      surface: 'feed',
      ruleSetHash: 'h-ch-7',
      combinedText: 'Vlog — Woodworking Daily',
      titleText: 'Vlog',
      channelText: 'Woodworking Daily',
      rules: [legacyTextTrue],
      ruleEmbeddingsMap: embeddings,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(legacyTrueRes.topFilter?.matchSource).toBe('channel');

    const legacyTextFalse: Rule = {
      ...baseRule,
      modalities: { text: false, category: false, description: false, visual: false, captions: false },
    };
    const legacyFalseRes = evaluateRulesHybrid({
      videoId: 'vid-ch-8',
      surface: 'feed',
      ruleSetHash: 'h-ch-8',
      combinedText: 'Vlog — Woodworking Daily',
      titleText: 'Vlog',
      channelText: 'Woodworking Daily',
      rules: [legacyTextFalse],
      ruleEmbeddingsMap: embeddings,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(legacyFalseRes.topFilter).toBeNull();
  });
});
