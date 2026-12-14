import { describe, expect, it } from 'vitest';
import {
  compareEvalQueueItems,
  mapPass1WorkerPriority,
  mapPass2MetaWorkerPriority,
  mapPass2SecondaryWorkerPriority,
  mergeVisibilityRank,
} from '../../src/shared/eval-priority';
import { evaluateStage0Deterministic } from '../../src/shared/stage0-fastpath';
import { createNewRule } from '../../src/shared/storage';
import type { VideoCardInput } from '../../src/shared/types';

function makeVideo(overrides: Partial<VideoCardInput> = {}): VideoCardInput {
  return {
    videoId: 'vidDefault1',
    surface: 'feed',
    title: 'Sample Video Title',
    channelName: 'Sample Creator',
    thumbnailUrl: 'https://i.ytimg.com/vi/vidDefault1/hqdefault.jpg',
    videoUrl: 'https://www.youtube.com/watch?v=vidDefault1',
    priority: 1,
    ...overrides,
  };
}

describe('Visibility-First Queue Priority & Stage 0 Fast Path', () => {
  it('ensures active Shorts and visible cards Pass 1 + Pass 2 run strictly ahead of near-viewport & off-screen Pass 1', () => {
    const activePass1 = mapPass1WorkerPriority(0);
    const visiblePass1 = mapPass1WorkerPriority(1);
    const visiblePass2Meta = mapPass2MetaWorkerPriority(1, false);
    const visiblePass2Visual = mapPass2SecondaryWorkerPriority(1, false);
    const nearPass1 = mapPass1WorkerPriority(2);
    const nearPass2Meta = mapPass2MetaWorkerPriority(2, false);
    const nearPass2Visual = mapPass2SecondaryWorkerPriority(2, false);
    const offscreenPass1 = mapPass1WorkerPriority(3);
    const offscreenPass2Meta = mapPass2MetaWorkerPriority(3, false);
    const maskedPass2Visual = mapPass2SecondaryWorkerPriority(1, true);

    expect(activePass1).toBe(0);
    expect(visiblePass1).toBe(2);
    expect(visiblePass2Meta).toBe(3);
    expect(visiblePass2Visual).toBe(4);
    expect(nearPass1).toBe(5);
    expect(nearPass2Meta).toBe(6);
    expect(nearPass2Visual).toBe(7);
    expect(offscreenPass1).toBe(10);
    expect(offscreenPass2Meta).toBe(16);
    expect(maskedPass2Visual).toBeGreaterThan(offscreenPass1);

    expect(activePass1).toBeLessThan(visiblePass1);
    expect(visiblePass1).toBeLessThan(visiblePass2Meta);
    expect(visiblePass2Meta).toBeLessThan(visiblePass2Visual);
    expect(visiblePass2Visual).toBeLessThan(nearPass1);
    expect(nearPass1).toBeLessThan(offscreenPass1);
  });

  it('orders queue items strictly top-to-bottom within a scan without 120ms clock bucket inversion, and promotes newer scrolls', () => {
    const items = [
      { id: 'visible-row2', priority: 2, scanGen: 1, visualOrder: 3, enqueueSeq: 1 },
      { id: 'visible-row1-right', priority: 2, scanGen: 1, visualOrder: 1, enqueueSeq: 2 },
      { id: 'visible-row1-left', priority: 2, scanGen: 1, visualOrder: 0, enqueueSeq: 3 },
      { id: 'offscreen-old', priority: 10, scanGen: 1, visualOrder: 20, enqueueSeq: 4 },
      { id: 'visible-new-scroll-top', priority: 2, scanGen: 2, visualOrder: 0, enqueueSeq: 5 },
      { id: 'masked-visible', priority: 2, masked: true, scanGen: 2, visualOrder: 0, enqueueSeq: 6 },
    ];

    items.sort((a, b) => compareEvalQueueItems(a, b));
    expect(items.map((x) => x.id)).toEqual([
      'visible-new-scroll-top',
      'visible-row1-left',
      'visible-row1-right',
      'visible-row2',
      'offscreen-old',
      'masked-visible',
    ]);
  });

  it('promotes and demotes visibility rank cleanly across scroll generations via mergeVisibilityRank', () => {
    // Scroll brings previously off-screen card (gen 1, priority 3) into visible viewport (gen 2, priority 1)
    expect(
      mergeVisibilityRank(
        { priority: 3, visualOrder: 18, scanGen: 1 },
        { priority: 1, visualOrder: 0, scanGen: 2 }
      )
    ).toEqual({ priority: 1, visualOrder: 0, scanGen: 2 });

    // Scroll moves previously visible card (gen 2, priority 1) off-screen above fold (gen 3, priority 3)
    expect(
      mergeVisibilityRank(
        { priority: 1, visualOrder: 0, scanGen: 2 },
        { priority: 3, visualOrder: 24, scanGen: 3 }
      )
    ).toEqual({ priority: 3, visualOrder: 24, scanGen: 3 });

    // Stale older scanGen cannot overwrite newer scanGen
    expect(
      mergeVisibilityRank(
        { priority: 1, visualOrder: 2, scanGen: 4 },
        { priority: 3, visualOrder: 19, scanGen: 2 }
      )
    ).toEqual({ priority: 1, visualOrder: 2, scanGen: 4 });
  });

  it('triggers Stage 0 authoritative title/channel/category matches immediately while deferring SEO description/tag hits when AI is active', () => {
    const balancedRule = createNewRule({
      name: 'Anime',
      type: 'filter',
      keywords: ['anime'],
      threshold: 0.7,
    });

    // Authoritative Title match fires immediately in Stage 0 even when AI is active
    const titleHit = evaluateStage0Deterministic({
      video: makeVideo({ title: 'Best Anime Openings 2026' }),
      rules: [balancedRule],
      ruleSetHash: 'h1',
      aiEnabled: true,
    });
    expect(titleHit.authoritativeResult.topFilter?.matchSource).toBe('title');

    // Authoritative Category match fires immediately in Stage 0 even when AI is active
    const categoryHit = evaluateStage0Deterministic({
      video: makeVideo({ title: 'Gameplay Highlights', category: 'Gaming' }),
      rules: [
        createNewRule({
          name: 'Gaming',
          type: 'filter',
          keywords: ['gaming'],
          threshold: 0.7,
        }),
      ],
      ruleSetHash: 'h1',
      aiEnabled: true,
    });
    expect(categoryHit.authoritativeResult.topFilter?.matchSource).toBe('category');

    // Uncorroborated description mention defers when aiEnabled=true (threshold < 0.96),
    // but fires immediately when Smart AI is disabled.
    const descOnlyVideo = makeVideo({
      title: 'Live Action Korean Drama Recap',
      description: 'Anime inspired cinematography breakdown',
    });
    const deferredAi = evaluateStage0Deterministic({
      video: descOnlyVideo,
      rules: [balancedRule],
      ruleSetHash: 'h1',
      aiEnabled: true,
    });
    expect(deferredAi.fullDetResult.topFilter?.matchSource).toBe('description');
    expect(deferredAi.authoritativeResult.topFilter).toBeNull();

    const immediateKeywordOnly = evaluateStage0Deterministic({
      video: descOnlyVideo,
      rules: [balancedRule],
      ruleSetHash: 'h1',
      aiEnabled: false,
    });
    expect(immediateKeywordOnly.authoritativeResult.topFilter?.matchSource).toBe('description');
  });
});
