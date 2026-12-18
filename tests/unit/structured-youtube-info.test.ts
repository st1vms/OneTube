import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  extractVerifiedMusicCategoryFromInitialData,
  fetchCardStructuredAttribution,
  fetchVideoMetadataForCard,
  fetchYouTubeVideoBundle,
  getCachedCardMetadata,
  parseYouTubeWatchHtml,
  resetCardCaptionCachesForTests,
} from '../../src/background/fetcher';
import {
  appendUniqueChaptersToDescription,
  extractStructuredVideoInfoFromInitialData,
  isRichStructuredInfoCategory,
} from '../../src/shared/description-utils';
import { formatMatchReason } from '../../src/shared/match-reason';
import { scoreKeywordAgainstStructuredEntity } from '../../src/shared/text-matcher';
import { evaluateRulesHybrid } from '../../src/offscreen/scorer';
import { type Rule } from '../../src/shared/types';

describe('Structured YouTube Video Info (Game, Entities, Location, Chapters)', () => {
  it('extracts Game, Movie/Show, Podcast, Course, Location, superTitle hashtags, and non-generic chapters while skipping Music, Merch, Trending, and secondaryResults', () => {
    const initialData = {
      contents: {
        twoColumnWatchNextResults: {
          results: {
            results: {
              contents: [
                {
                  videoPrimaryInfoRenderer: {
                    superTitleLink: {
                      runs: [
                        {
                          text: '#1 ON TRENDING FOR GAMING',
                          navigationEndpoint: { browseEndpoint: { browseId: 'FEtrending' } },
                        },
                        {
                          text: '#openworld',
                          navigationEndpoint: { browseEndpoint: { browseId: 'FEhashtag' } },
                        },
                        {
                          text: 'Tokyo, Japan',
                          navigationEndpoint: {
                            urlEndpoint: { url: 'https://www.google.com/maps/search/?api=1&query=Tokyo' },
                          },
                        },
                      ],
                    },
                  },
                },
                {
                  videoSecondaryInfoRenderer: {
                    metadataRowContainer: {
                      metadataRowContainerRenderer: {
                        rows: [
                          {
                            richMetadataRowRenderer: {
                              contents: [
                                {
                                  richMetadataRenderer: {
                                    style: 'RICH_METADATA_RENDERER_STYLE_BOX_ART',
                                    title: { simpleText: 'Grand Theft Auto V' },
                                    subtitle: { simpleText: '2013' },
                                    callToAction: { simpleText: 'Browse game' },
                                  },
                                },
                                {
                                  richMetadataRenderer: {
                                    style: 'RICH_METADATA_RENDERER_STYLE_TOPIC',
                                    title: { simpleText: 'Gaming' },
                                    callToAction: { simpleText: 'Browse all gaming' },
                                  },
                                },
                              ],
                            },
                          },
                          {
                            metadataRowRenderer: {
                              title: { simpleText: 'Song' },
                              contents: [{ simpleText: 'Background Track Should Be Skipped' }],
                            },
                          },
                          {
                            metadataRowRenderer: {
                              title: { simpleText: 'Show' },
                              contents: [{ simpleText: 'Arcane' }],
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
          secondaryResults: {
            secondaryResults: {
              results: [
                {
                  richMetadataRenderer: {
                    style: 'RICH_METADATA_RENDERER_STYLE_BOX_ART',
                    title: { simpleText: 'Sidebar Game Must Not Leak' },
                    callToAction: { simpleText: 'Browse game' },
                  },
                },
              ],
            },
          },
        },
      },
      engagementPanels: [
        {
          engagementPanelSectionListRenderer: {
            content: {
              structuredDescriptionContentRenderer: {
                items: [
                  {
                    horizontalCardListRenderer: {
                      header: { richListHeaderRenderer: { title: { simpleText: 'Music' } } },
                      footerButton: { buttonViewModel: { iconName: 'MUSIC' } },
                      cards: [
                        {
                          videoAttributeViewModel: {
                            title: 'Music Credit Must Be Skipped',
                            subtitle: 'Some Artist',
                          },
                        },
                      ],
                    },
                  },
                  {
                    horizontalCardListRenderer: {
                      footerButton: { buttonViewModel: { iconName: 'SHOPPING_BAG' } },
                      cards: [
                        {
                          videoAttributeViewModel: {
                            title: 'Merch Hoodie Must Be Skipped',
                          },
                        },
                      ],
                    },
                  },
                  {
                    horizontalCardListRenderer: {
                      footerButton: { buttonViewModel: { iconName: 'PODCASTS' } },
                      cards: [
                        {
                          videoAttributeViewModel: {
                            title: 'The WAN Show',
                          },
                        },
                      ],
                    },
                  },
                  {
                    horizontalCardListRenderer: {
                      cards: [
                        {
                          gameCardRenderer: {
                            game: {
                              gameDetailsRenderer: {
                                title: { simpleText: 'Elden Ring' },
                              },
                            },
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
          engagementPanelSectionListRenderer: {
            content: {
              macroMarkersListRenderer: {
                contents: [
                  { macroMarkersListItemRenderer: { title: { simpleText: 'Intro' } } },
                  { macroMarkersListItemRenderer: { title: { simpleText: 'Secret Heist Location' } } },
                  { macroMarkersListItemRenderer: { title: { simpleText: 'Sponsor' } } },
                ],
              },
            },
          },
        },
      ],
      playerOverlays: {
        playerOverlayRenderer: {
          decoratedPlayerBarRenderer: {
            decoratedPlayerBarRenderer: {
              playerBar: {
                multiMarkersPlayerBarRenderer: {
                  markersMap: [
                    {
                      key: 'AUTO_CHAPTERS',
                      value: {
                        chapters: [
                          { chapterRenderer: { title: { simpleText: 'Outro' } } },
                          { chapterRenderer: { title: { simpleText: 'Los Santos Police Chase' } } },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
    };

    const extracted = extractStructuredVideoInfoFromInitialData(initialData, {
      category: 'Gaming',
    });

    expect(extracted.items).toEqual(
      expect.arrayContaining([
        { kind: 'game', label: 'Grand Theft Auto V' },
        { kind: 'game', label: 'Elden Ring' },
        { kind: 'entity', label: 'Arcane' },
        { kind: 'entity', label: 'The WAN Show' },
        { kind: 'location', label: 'Tokyo, Japan' },
      ])
    );
    const labels = extracted.items.map((i) => i.label);
    expect(labels).not.toContain('Gaming');
    expect(labels).not.toContain('Background Track Should Be Skipped');
    expect(labels).not.toContain('Music Credit Must Be Skipped');
    expect(labels).not.toContain('Merch Hoodie Must Be Skipped');
    expect(labels).not.toContain('Sidebar Game Must Not Leak');
    expect(extracted.hashtags).toEqual(['openworld']);
    expect(extracted.chapters).toEqual(['Secret Heist Location', 'Los Santos Police Chase']);

    const mergedDesc = appendUniqueChaptersToDescription(
      'Regular description mentioning Secret Heist Location already.',
      extracted.chapters,
      2000
    );
    expect(mergedDesc).toContain('Los Santos Police Chase');
    expect(mergedDesc.match(/Secret Heist Location/g)).toHaveLength(1);
  });

  it('matches edge-case Gaming videos with only structured Game info ("Grand Theft Auto V") and handles safe entity acronyms without false positives', () => {
    const gtaRule: Rule = {
      id: 'rule-gta',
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

    const evalRes = evaluateRulesHybrid({
      videoId: 'gtaEdge0001',
      surface: 'feed',
      ruleSetHash: 'h-gta',
      combinedText: "I can't believe this actually worked — MysteryClips",
      titleText: "I can't believe this actually worked",
      channelText: 'MysteryClips',
      descriptionLines: ['Daily gaming clips!'],
      tags: ['Gaming'],
      category: 'Gaming',
      structuredInfo: [{ kind: 'game', label: 'Grand Theft Auto V' }],
      rules: [gtaRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });

    expect(evalRes.topHighlighter).not.toBeNull();
    expect(evalRes.topHighlighter?.matchSource).toBe('video_info');
    expect(evalRes.topHighlighter?.matchedExcerpt).toBe('Grand Theft Auto V');
    expect(evalRes.topHighlighter?.matchDetail).toBe('Game');
    expect(evalRes.topHighlighter!.score).toBeGreaterThanOrEqual(0.85);

    const formatted = formatMatchReason(evalRes.topHighlighter!);
    expect(formatted.heading).toBe('Matched YouTube Game');
    expect(formatted.detail).toBe('Game: Grand Theft Auto V');

    // Disabling YouTube Category modality suppresses structured video info matches
    const noCategoryRes = evaluateRulesHybrid({
      videoId: 'gtaEdge0001',
      surface: 'feed',
      ruleSetHash: 'h-gta-off',
      combinedText: "I can't believe this actually worked — MysteryClips",
      titleText: "I can't believe this actually worked",
      channelText: 'MysteryClips',
      category: 'Gaming',
      structuredInfo: [{ kind: 'game', label: 'Grand Theft Auto V' }],
      rules: [{ ...gtaRule, modalities: { ...gtaRule.modalities, category: false } }],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(noCategoryRes.topHighlighter).toBeNull();

    // Safe structured-entity acronym/initialism matching
    expect(scoreKeywordAgainstStructuredEntity('grand theft auto', 'Grand Theft Auto V')).toBeGreaterThanOrEqual(0.95);
    expect(scoreKeywordAgainstStructuredEntity('GTA', 'Grand Theft Auto V')).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstStructuredEntity('gta 5', 'Grand Theft Auto V')).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstStructuredEntity('gta v', 'Grand Theft Auto V')).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstStructuredEntity('gtav', 'Grand Theft Auto V')).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstStructuredEntity('rdr2', 'Red Dead Redemption 2')).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstStructuredEntity('cs2', 'Counter-Strike 2')).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstStructuredEntity('bg3', "Baldur's Gate 3")).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstStructuredEntity('lotr', 'The Lord of the Rings')).toBeGreaterThanOrEqual(0.9);

    // Wrong sequel numeral and generic lowercase 3-letter words must NOT false-positive
    expect(scoreKeywordAgainstStructuredEntity('gta 6', 'Grand Theft Auto V')).toBe(0);
    expect(scoreKeywordAgainstStructuredEntity('gta VI', 'Grand Theft Auto V')).toBe(0);
    expect(scoreKeywordAgainstStructuredEntity('war', 'World Adventure Racing')).toBe(0);
  });

  it('extracts structured Game info in parseYouTubeWatchHtml and fetchCardStructuredAttribution for Gaming cards and preserves tail hashtags past 2500 chars', async () => {
    resetCardCaptionCachesForTests();
    expect(isRichStructuredInfoCategory('Gaming')).toBe(true);
    expect(isRichStructuredInfoCategory('Music')).toBe(false);

    // 1. parseYouTubeWatchHtml must NOT skip ytInitialData for Gaming even with skipInitialDataWhenComplete
    const html = `
      <script>var ytInitialPlayerResponse = ${JSON.stringify({
        videoDetails: {
          title: 'Insane Stunt Jump',
          author: 'ClipChannel',
          shortDescription: 'Watch until the end!',
          keywords: ['stunt'],
        },
        microformat: {
          playerMicroformatRenderer: { category: 'Gaming' },
        },
      })};</script>
      <script>var ytInitialData = ${JSON.stringify({
        contents: {
          twoColumnWatchNextResults: {
            results: {
              results: {
                contents: [
                  {
                    videoSecondaryInfoRenderer: {
                      metadataRowContainer: {
                        metadataRowContainerRenderer: {
                          rows: [
                            {
                              richMetadataRowRenderer: {
                                contents: [
                                  {
                                    richMetadataRenderer: {
                                      style: 'RICH_METADATA_RENDERER_STYLE_BOX_ART',
                                      title: { simpleText: 'Grand Theft Auto V' },
                                      callToAction: { simpleText: 'Browse game' },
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
      })};</script>
    `;
    const parsed = parseYouTubeWatchHtml(html, { skipInitialDataWhenComplete: true });
    expect(parsed.category).toBe('Gaming');
    expect(parsed.structuredInfo).toEqual([{ kind: 'game', label: 'Grand Theft Auto V' }]);

    // 2. fetchVideoMetadataForCard preserves hashtags beyond char 2500, and fetchCardStructuredAttribution resolves Game via /next
    const prevFetch = globalThis.fetch;
    const longFiller = 'x'.repeat(2600);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/youtubei/v1/player')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              title: 'Unbelievable Escape',
              author: 'SpeedClipper',
              shortDescription: `${longFiller} #deepbottomtag`,
              keywords: ['clips'],
            },
            microformat: {
              playerMicroformatRenderer: { category: 'Gaming' },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/youtubei/v1/next')) {
        return new Response(
          JSON.stringify({
            contents: {
              twoColumnWatchNextResults: {
                results: {
                  results: {
                    contents: [
                      {
                        videoSecondaryInfoRenderer: {
                          metadataRowContainer: {
                            metadataRowContainerRenderer: {
                              rows: [
                                {
                                  richMetadataRowRenderer: {
                                    contents: [
                                      {
                                        richMetadataRenderer: {
                                          style: 'RICH_METADATA_RENDERER_STYLE_BOX_ART',
                                          title: { simpleText: 'Grand Theft Auto V' },
                                          callToAction: { simpleText: 'Browse game' },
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
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('', { status: 404 });
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const cardMeta = await fetchVideoMetadataForCard('gtaGame1234');
      expect(cardMeta).not.toBeNull();
      expect(cardMeta?.category).toBe('Gaming');
      expect(cardMeta?.tags).toContain('deepbottomtag');

      const attr = await fetchCardStructuredAttribution('gtaGame1234', cardMeta);
      expect(attr).not.toBeNull();
      expect(attr?.structuredInfo).toEqual([{ kind: 'game', label: 'Grand Theft Auto V' }]);
      expect(getCachedCardMetadata('gtaGame1234')?.structuredInfo).toEqual([
        { kind: 'game', label: 'Grand Theft Auto V' },
      ]);
      expect(getCachedCardMetadata('gtaGame1234')?.structuredAttrChecked).toBe(true);
    } finally {
      globalThis.fetch = prevFetch;
      resetCardCaptionCachesForTests();
    }
  });

  it('extracts Game info from modern YouTube videoAttributesSectionViewModel (Watch, Shorts commandExecutorCommand, localized headers) while skipping Music/Merch/People and falling back to /next on consent HTML', async () => {
    resetCardCaptionCachesForTests();

    const shortsInitialData = {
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
                            imageStyle: 'VIDEO_ATTRIBUTE_IMAGE_STYLE_PORTRAIT',
                            title: 'Grand Theft Auto V',
                            subtitle: '2013',
                          },
                        },
                      ],
                      footerButton: {
                        buttonViewModel: {
                          iconName: 'GAMING_LOGO',
                          title: 'Gaming',
                          onTap: {
                            innertubeCommand: {
                              commandExecutorCommand: {
                                commands: [
                                  { hideEngagementPanelEndpoint: {} },
                                  {
                                    commandMetadata: {
                                      webCommandMetadata: { url: '/gaming' },
                                    },
                                    browseEndpoint: {
                                      browseId: 'UCOpNcN46UbXVtpKMrmU4Abg',
                                    },
                                  },
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    videoAttributesSectionViewModel: {
                      headerTitle: 'Giochi',
                      videoAttributeViewModels: [
                        {
                          videoAttributeViewModel: {
                            imageStyle: 'VIDEO_ATTRIBUTE_IMAGE_STYLE_PORTRAIT',
                            title: 'Grand Theft Auto IV',
                            subtitle: '2008',
                          },
                        },
                      ],
                      footerButton: {
                        buttonViewModel: {
                          iconName: 'GAMING_LOGO',
                          title: 'Videogiochi',
                          onTap: {
                            innertubeCommand: {
                              commandMetadata: { webCommandMetadata: { url: '/gaming' } },
                              browseEndpoint: { browseId: 'UCOpNcN46UbXVtpKMrmU4Abg' },
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    videoAttributesSectionViewModel: {
                      headerTitle: 'Music',
                      videoAttributeViewModels: [
                        {
                          videoAttributeViewModel: {
                            title: 'Background Song Must Not Leak',
                            subtitle: 'Some Artist',
                          },
                        },
                      ],
                      footerButton: {
                        buttonViewModel: {
                          iconName: 'MUSIC',
                          onTap: {
                            innertubeCommand: {
                              commandMetadata: { webCommandMetadata: { url: '/music' } },
                              browseEndpoint: { browseId: 'UC-9-kyTW8ZkZNDHQJ6FgpwQ' },
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    videoAttributesSectionViewModel: {
                      headerTitle: 'Featured channels',
                      videoAttributeViewModels: [
                        {
                          videoAttributeViewModel: {
                            imageStyle: 'VIDEO_ATTRIBUTE_IMAGE_STYLE_PORTRAIT',
                            title: 'Friend Channel Must Not Leak',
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
    };

    const extracted = extractStructuredVideoInfoFromInitialData(shortsInitialData, {
      category: 'Gaming',
    });
    expect(extracted.items).toEqual([
      { kind: 'game', label: 'Grand Theft Auto V' },
      { kind: 'game', label: 'Grand Theft Auto IV' },
    ]);
    expect(extracted.fallbackCategory).toBe('Gaming');

    // Music videoAttributesSectionViewModel is still verified by extractVerifiedMusicCategoryFromInitialData
    const musicAttrData = {
      engagementPanels: [
        {
          engagementPanelSectionListRenderer: {
            content: {
              structuredDescriptionContentRenderer: {
                items: [
                  {
                    videoAttributesSectionViewModel: {
                      headerTitle: 'Music',
                      videoAttributeViewModels: [
                        {
                          videoAttributeViewModel: {
                            title: 'Blinding Lights',
                            subtitle: 'The Weeknd',
                          },
                        },
                      ],
                      footerButton: {
                        buttonViewModel: {
                          iconName: 'MUSIC',
                          onTap: {
                            innertubeCommand: {
                              commandMetadata: { webCommandMetadata: { url: '/music' } },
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
        musicAttrData,
        'The Weeknd - Blinding Lights (Official Video)',
        'The Weeknd'
      )
    ).toBe('Music');

    // parseYouTubeWatchHtml extracts videoAttributesSectionViewModel AND drops default 2006 boilerplate meta keywords
    const watchHtml = `
      <meta name="keywords" content="video, sharing, camera phone, video phone, free, upload">
      <script>var ytInitialPlayerResponse = ${JSON.stringify({
        videoDetails: {
          videoId: 'hOamRsMd91k',
          title: "Get Skyrim'd boi!!!",
          author: 'OneOfManyIdiots',
          shortDescription: '',
        },
        microformat: {
          playerMicroformatRenderer: { category: 'Gaming' },
        },
      })};</script>
      <script>var ytInitialData = ${JSON.stringify(shortsInitialData)};</script>
    `;
    const parsed = parseYouTubeWatchHtml(watchHtml, { skipInitialDataWhenComplete: true });
    expect(parsed.hasInitialData).toBe(true);
    expect(parsed.category).toBe('Gaming');
    expect(parsed.tags).toEqual(['Gaming']);
    expect(parsed.structuredInfo).toEqual([
      { kind: 'game', label: 'Grand Theft Auto V' },
      { kind: 'game', label: 'Grand Theft Auto IV' },
    ]);

    // User's exact rule ("gta 6, gta VI, gta, grand theft auto") matches even on Strict (85%)
    const gtaRule: Rule = {
      id: 'rule-gta-short',
      name: 'GTA',
      type: 'highlighter',
      enabled: true,
      keywords: ['gta 6', 'gta VI', 'gta', 'grand theft auto'],
      threshold: 0.85,
      surfaces: { feed: true, sidebar: true, shorts: true, watch: false },
      modalities: { text: true, category: true, description: true, visual: true, captions: true },
      glowColor: '#38bdf8',
      createdAt: 1,
      updatedAt: 1,
    };
    const evalRes = evaluateRulesHybrid({
      videoId: 'hOamRsMd91k',
      surface: 'shorts',
      ruleSetHash: 'h-gta-short',
      combinedText: `${parsed.title} — ${parsed.channelName}`,
      titleText: parsed.title,
      channelText: parsed.channelName,
      descriptionLines: [],
      tags: parsed.tags,
      category: parsed.category ?? undefined,
      structuredInfo: parsed.structuredInfo,
      rules: [gtaRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(evalRes.topHighlighter).not.toBeNull();
    expect(evalRes.topHighlighter?.matchSource).toBe('video_info');
    expect(evalRes.topHighlighter?.matchDetail).toBe('Game');
    expect(evalRes.topHighlighter?.matchedExcerpt).toBe('Grand Theft Auto V');
    expect(evalRes.topHighlighter!.score).toBeGreaterThanOrEqual(0.9);

    // When /watch HTML returns an EU consent page without ytInitialData, fetchYouTubeVideoBundle
    // still falls back to POST /youtubei/v1/next and extracts videoAttributesSectionViewModel!
    const prevFetch = globalThis.fetch;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/youtubei/v1/player')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: 'gtaConsent1',
              title: "Get Skyrim'd boi!!!",
              author: 'OneOfManyIdiots',
              shortDescription: '',
            },
            microformat: {
              playerMicroformatRenderer: { category: 'Gaming' },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/watch?v=')) {
        return new Response('<html><title>Before you continue to YouTube</title></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url.includes('/youtubei/v1/next')) {
        return new Response(JSON.stringify(shortsInitialData), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('', { status: 404 });
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const bundle = await fetchYouTubeVideoBundle('https://www.youtube.com/shorts/gtaConsent1', {
        includeCaptions: false,
      });
      expect('error' in bundle).toBe(false);
      if (!('error' in bundle)) {
        expect(bundle.category).toBe('Gaming');
        expect(bundle.structuredInfo).toEqual([
          { kind: 'game', label: 'Grand Theft Auto V' },
          { kind: 'game', label: 'Grand Theft Auto IV' },
        ]);
      }
    } finally {
      globalThis.fetch = prevFetch;
      resetCardCaptionCachesForTests();
    }
  });
});
