import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  appendActivityLog,
  appendActivityLogs,
  appendDiagnosticLogs,
  clearActivityLogs,
  clearDiagnosticLogs,
  clearEmbeddingCache,
  getActivityLogs,
  getCacheStats,
  getChannelEmbeddingsBatch,
  getDiagnosticLogs,
  getModelAnchors,
  getRuleEmbedding,
  getVideoEmbedding,
  putChannelEmbedding,
  putModelAnchors,
  putRuleEmbedding,
  putVideoEmbedding,
  resetDbConnectionForTests,
} from '../../src/shared/idb';

describe('IndexedDB Embedding Cache & Activity Log', () => {
  beforeEach(async () => {
    resetDbConnectionForTests();
    await clearEmbeddingCache();
    await clearActivityLogs();
    await clearDiagnosticLogs();
  });

  it('stores, retrieves, and isolates video embeddings by modelId', async () => {
    const vec = new Float32Array([0.1, 0.2, 0.3, 0.4]);
    await putVideoEmbedding({
      videoId: 'vid00000001',
      modelId: 'siglip2-lite',
      textVec: vec,
      updatedAt: 1000,
    });

    const hit = await getVideoEmbedding('vid00000001', 'siglip2-lite');
    expect(hit).not.toBeNull();
    expect(Array.from(hit!.textVec!)).toEqual(Array.from(vec));

    const wrongModel = await getVideoEmbedding('vid00000001', 'other-model');
    expect(wrongModel).toBeNull();
  });

  it('prunes oldest cached videos when exceeding maxCachedVideos LRU limit', async () => {
    for (let i = 1; i <= 5; i++) {
      await putVideoEmbedding(
        {
          videoId: `vid0000000${i}`,
          modelId: 'm1',
          textVec: new Float32Array([i]),
          updatedAt: i * 100,
        },
        3
      );
    }

    const stats = await getCacheStats();
    expect(stats.cachedVideos).toBe(3);
    expect(await getVideoEmbedding('vid00000001', 'm1')).toBeNull();
    expect(await getVideoEmbedding('vid00000005', 'm1')).not.toBeNull();
  });

  it('caches rule keyword embeddings and caps activity logs newest-first', async () => {
    await putRuleEmbedding({
      cacheKey: 'r1:abc:m1',
      ruleId: 'r1',
      modelId: 'm1',
      vectors: [new Float32Array([0.5, 0.5])],
      updatedAt: Date.now(),
    });
    const ruleRec = await getRuleEmbedding('r1:abc:m1');
    expect(ruleRec?.vectors).toHaveLength(1);

    for (let i = 1; i <= 4; i++) {
      await appendActivityLog(
        {
          timestamp: i * 1000,
          videoId: `vid0000000${i}`,
          title: `Video ${i}`,
          channelName: 'Channel',
          surface: 'feed',
          action: 'blocked',
          ruleId: 'r1',
          ruleName: 'Rule 1',
          modality: 'exact_text',
          score: 0.95,
        },
        2
      );
    }

    const logs = await getActivityLogs(10);
    expect(logs).toHaveLength(2);
    expect(logs[0].videoId).toBe('vid00000004');
    expect(logs[1].videoId).toBe('vid00000003');
  });

  it('stores and ring-buffer prunes diagnostic logs newest-first', async () => {
    await appendDiagnosticLogs(
      [
        {
          timestamp: 1000,
          source: 'worker',
          category: 'model',
          level: 'info',
          event: 'ev1',
          message: 'first',
        },
        {
          timestamp: 2000,
          source: 'sw',
          category: 'network',
          level: 'warn',
          event: 'ev2',
          message: 'second',
        },
        {
          timestamp: 3000,
          source: 'offscreen',
          category: 'lifecycle',
          level: 'error',
          event: 'ev3',
          message: 'third',
        },
        {
          timestamp: 4000,
          source: 'content',
          category: 'dom',
          level: 'debug',
          event: 'ev4',
          message: 'fourth',
        },
      ],
      2
    );

    const diag = await getDiagnosticLogs(10);
    expect(diag).toHaveLength(2);
    expect(diag[0].event).toBe('ev4');
    expect(diag[1].event).toBe('ev3');

    const stats = await getCacheStats();
    expect(stats.diagnosticLogEntries).toBe(2);
  });

  it('batches high-volume blocked activity log writes in a single transaction while enforcing maxLogEntries', async () => {
    const entries = Array.from({ length: 12 }, (_, idx) => ({
      timestamp: (idx + 1) * 1000,
      videoId: `bulkVid000${idx}`,
      title: `Blocked Video ${idx}`,
      channelName: 'Channel',
      surface: 'feed' as const,
      action: 'blocked' as const,
      ruleId: 'r-bulk',
      ruleName: 'Bulk Rule',
      modality: 'exact_text' as const,
      score: 0.98,
    }));

    await appendActivityLogs(entries, 5);
    const logs = await getActivityLogs(20);
    expect(logs).toHaveLength(5);
    expect(logs[0].videoId).toBe('bulkVid00011');
    expect(logs[4].videoId).toBe('bulkVid0007');
  });

  it('stores, batch-reads, LRU-prunes, and clears persistent channel embeddings', async () => {
    for (let i = 1; i <= 5; i++) {
      await putChannelEmbedding(
        {
          cacheKey: `channel${i}:m1`,
          modelId: 'm1',
          vector: new Float32Array([i, i * 0.5]),
          updatedAt: i * 100,
        },
        3
      );
    }

    const batch = await getChannelEmbeddingsBatch([
      'channel1:m1',
      'channel3:m1',
      'channel5:m1',
      'channel5:m1',
      'missing:m1',
    ]);
    expect(batch.has('channel1:m1')).toBe(false); // pruned by LRU limit 3
    expect(Array.from(batch.get('channel3:m1')!)).toEqual([3, 1.5]);
    expect(Array.from(batch.get('channel5:m1')!)).toEqual([5, 2.5]);
    expect(batch.has('missing:m1')).toBe(false);

    await clearEmbeddingCache();
    const afterClear = await getChannelEmbeddingsBatch(['channel3:m1', 'channel5:m1']);
    expect(afterClear.size).toBe(0);
  });

  it('stores, retrieves, LRU-prunes, and clears persistent static model anchor embeddings', async () => {
    for (let i = 1; i <= 4; i++) {
      await putModelAnchors(
        {
          cacheKey: `text:repo:q4:wasm:hash${i}`,
          modelId: `multilingual-lite:v2:wasm`,
          vectors: [new Float32Array([i, i * 0.25])],
          updatedAt: i * 100,
        },
        2
      );
    }

    expect(await getModelAnchors('text:repo:q4:wasm:hash1')).toBeNull();
    expect(await getModelAnchors('text:repo:q4:wasm:hash2')).toBeNull();

    const hit3 = await getModelAnchors('text:repo:q4:wasm:hash3');
    const hit4 = await getModelAnchors('text:repo:q4:wasm:hash4');
    expect(hit3).not.toBeNull();
    expect(Array.from(hit3!.vectors[0])).toEqual([3, 0.75]);
    expect(hit4).not.toBeNull();
    expect(Array.from(hit4!.vectors[0])).toEqual([4, 1]);

    await clearEmbeddingCache();
    expect(await getModelAnchors('text:repo:q4:wasm:hash3')).toBeNull();
    expect(await getModelAnchors('text:repo:q4:wasm:hash4')).toBeNull();
  });
});
