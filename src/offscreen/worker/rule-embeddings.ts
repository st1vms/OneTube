import { NSFW_VISUAL_PROMPTS } from '../../shared/builtin-rules';
import { getRuleEmbedding, putRuleEmbedding } from '../../shared/idb';
import { computeKeywordsHash } from '../../shared/storage';
import { NSFW_RULE_ID, type Rule } from '../../shared/types';
import {
  fallbackClassifyKeywordsVisual,
  type KeywordVisualizabilityItem,
} from '../../shared/visualizability';
import { isClipCompatibleKeyword } from '../model-loader';
import type { RuleEmbeddingBundle } from '../scorer';
import { safeIdb, workerDiag, workerState } from './worker-state';

const MAX_RULE_EMBEDDING_CACHE_KEYS = 64;

export async function ensureRuleEmbeddings(): Promise<void> {
  if (!workerState.engine) return;
  while (workerState.ruleEmbeddingMutex) {
    await workerState.ruleEmbeddingMutex;
  }
  const run = (async () => {
    const activeEngine = workerState.engine;
    if (!activeEngine) return;
    const modelId = activeEngine.cacheModelId;
    const activeIds = new Set<string>();
    const activeCacheKeys = new Set<string>();
    // Snapshot rules so concurrent UPDATE_RULES mid-await can't tear iteration
    const rulesSnapshot = [...workerState.currentRules];
    const needVisualRules: Array<{
      rule: Rule;
      cacheKey: string;
      textVectors: Float32Array[];
      visualPrompts: string[];
      visualMask: boolean[];
      visualPromptLabels?: string[];
    }> = [];

    for (const rule of rulesSnapshot) {
      if (!rule.enabled || rule.keywords.length === 0) continue;
      activeIds.add(rule.id);

      const isNsfwBuiltIn = rule.id === NSFW_RULE_ID;
      const curatedVisualPrompts = isNsfwBuiltIn
        ? NSFW_VISUAL_PROMPTS.map((p) => p.prompt)
        : null;
      const curatedVisualLabels = isNsfwBuiltIn
        ? NSFW_VISUAL_PROMPTS.map((p) => p.label)
        : undefined;
      const expectedVisualCount = curatedVisualPrompts
        ? curatedVisualPrompts.length
        : rule.keywords.length;

      const kwHash = computeKeywordsHash(rule.keywords);
      const cacheKey = isNsfwBuiltIn
        ? `${rule.id}:${kwHash}:${modelId}:nsfw-v1`
        : `${rule.id}:${kwHash}:${modelId}:vis-v1`;
      activeCacheKeys.add(cacheKey);
      const expectsVisual = Boolean(activeEngine.encodeVisualPrompts);

      const inMem = workerState.ruleEmbeddingsByCacheKey.get(cacheKey);
      if (inMem && (!expectsVisual || inMem.visualVectors.length === expectedVisualCount)) {
        workerState.ruleEmbeddingsMemory.set(rule.id, inMem);
        continue;
      }

      const cached = await safeIdb(getRuleEmbedding(cacheKey), null);
      const cachedHasVisual = Boolean(
        cached?.visualVectors && cached.visualVectors.length === expectedVisualCount
      );
      if (
        cached &&
        cached.vectors.length === rule.keywords.length &&
        (!expectsVisual || cachedHasVisual)
      ) {
        const bundle: RuleEmbeddingBundle = {
          textVectors: cached.vectors,
          visualVectors: cached.visualVectors ?? [],
          visualPromptLabels: curatedVisualLabels,
        };
        workerState.ruleEmbeddingsByCacheKey.set(cacheKey, bundle);
        workerState.ruleEmbeddingsMemory.set(rule.id, bundle);
        continue;
      }

      try {
        const textVectors =
          inMem?.textVectors ??
          (cached && cached.vectors.length === rule.keywords.length
            ? cached.vectors
            : await activeEngine.encodeText(rule.keywords, 'query'));
        workerState.inferenceProgressCounter++;

        // Immediately publish EmbeddingGemma text vectors so Pass 1 text semantic matching works right away
        const provisionalBundle: RuleEmbeddingBundle = {
          textVectors,
          visualVectors: [],
          visualPromptLabels: curatedVisualLabels,
        };
        workerState.ruleEmbeddingsByCacheKey.set(cacheKey, provisionalBundle);
        workerState.ruleEmbeddingsMemory.set(rule.id, provisionalBundle);

        if (expectsVisual) {
          let visualPrompts: string[];
          let visualMask: boolean[];
          if (curatedVisualPrompts) {
            visualPrompts = curatedVisualPrompts;
            visualMask = curatedVisualPrompts.map((p) => isClipCompatibleKeyword(p));
          } else {
            // Classify each keyword's visualizability so non-visual keywords (e.g. "music" inside
            // "music, anime") get empty Float32Array(0) slots and never trigger thumbnail false positives.
            const visItems: KeywordVisualizabilityItem[] = activeEngine.classifyKeywordsVisual
              ? await activeEngine.classifyKeywordsVisual(rule.keywords, textVectors)
              : fallbackClassifyKeywordsVisual(rule.keywords).perKeyword;
            visualPrompts = rule.keywords;
            visualMask = rule.keywords.map(
              (kw, idx) => Boolean(visItems[idx]?.visual) && isClipCompatibleKeyword(kw)
            );
          }

          // Check if Step 2 already pre-encoded every visually-active keyword for this rule!
          const preMap = activeEngine.preEncodedVisualPrompts;
          const allPreEncoded =
            preMap &&
            visualPrompts.every((k, idx) => {
              if (!visualMask[idx]) return true;
              const norm = k.trim().toLowerCase();
              return !norm || preMap.has(norm);
            });

          if (allPreEncoded && preMap) {
            const visualVectors = visualPrompts.map((kw, idx) => {
              if (!visualMask[idx]) return new Float32Array(0);
              const norm = kw.trim().toLowerCase();
              return norm ? (preMap.get(norm) ?? new Float32Array(0)) : new Float32Array(0);
            });
            const bundle: RuleEmbeddingBundle = {
              textVectors,
              visualVectors,
              visualPromptLabels: curatedVisualLabels,
            };
            workerState.ruleEmbeddingsByCacheKey.set(cacheKey, bundle);
            workerState.ruleEmbeddingsMemory.set(rule.id, bundle);
            await safeIdb(
              putRuleEmbedding({
                cacheKey,
                ruleId: rule.id,
                modelId,
                vectors: textVectors,
                visualVectors,
                updatedAt: Date.now(),
              }),
              undefined
            );
          } else {
            needVisualRules.push({
              rule,
              cacheKey,
              textVectors,
              visualPrompts,
              visualMask,
              visualPromptLabels: curatedVisualLabels,
            });
          }
        } else {
          await safeIdb(
            putRuleEmbedding({
              cacheKey,
              ruleId: rule.id,
              modelId,
              vectors: textVectors,
              visualVectors: [],
              updatedAt: Date.now(),
            }),
            undefined
          );
        }
      } catch (err) {
        workerDiag.log('eval', 'warn', 'rule_text_encode_error', `Failed encoding rule keywords`, {
          ruleId: rule.id,
          ruleName: rule.name,
          keywordCount: rule.keywords.length,
          error: err instanceof Error ? err : String(err),
        });
        console.warn('[ytai-worker] Failed encoding rule keywords:', err);
      }
    }

    // Batch-encode ONLY visually-active keywords across rules missing CLIP visual prompt vectors
    if (needVisualRules.length > 0 && activeEngine.encodeVisualPrompts) {
      const visStart = performance.now();
      try {
        const flatVisualKeywords: string[] = [];
        for (const item of needVisualRules) {
          for (let j = 0; j < item.visualPrompts.length; j++) {
            if (item.visualMask[j]) {
              flatVisualKeywords.push(item.visualPrompts[j]);
            }
          }
        }
        const encodedVisualVecs =
          flatVisualKeywords.length > 0
            ? await activeEngine.encodeVisualPrompts(flatVisualKeywords)
            : [];
        workerState.inferenceProgressCounter++;
        let offset = 0;
        for (let i = 0; i < needVisualRules.length; i++) {
          const item = needVisualRules[i];
          const visualVectors = item.visualPrompts.map((_, j) => {
            if (!item.visualMask[j]) return new Float32Array(0);
            return encodedVisualVecs[offset++] ?? new Float32Array(0);
          });

          const bundle: RuleEmbeddingBundle = {
            textVectors: item.textVectors,
            visualVectors,
            visualPromptLabels: item.visualPromptLabels,
          };
          workerState.ruleEmbeddingsByCacheKey.set(item.cacheKey, bundle);
          workerState.ruleEmbeddingsMemory.set(item.rule.id, bundle);
          await safeIdb(
            putRuleEmbedding({
              cacheKey: item.cacheKey,
              ruleId: item.rule.id,
              modelId,
              vectors: item.textVectors,
              visualVectors,
              updatedAt: Date.now(),
            }),
            undefined
          );
        }
        workerDiag.log('eval', 'info', 'rule_visual_prompts_encoded', `Encoded visual prompts for ${needVisualRules.length} rule(s)`, {
          ruleCount: needVisualRules.length,
          keywordCount: flatVisualKeywords.length,
          elapsedMs: Math.round(performance.now() - visStart),
        });
      } catch (err) {
        workerDiag.log('eval', 'warn', 'rule_visual_encode_error', 'Failed batch-encoding SigLIP 2 visual rule prompts', {
          ruleCount: needVisualRules.length,
          error: err instanceof Error ? err : String(err),
        });
        console.warn('[ytai-worker] Failed batch-encoding SigLIP 2 visual rule prompts:', err);
      }
    }

    for (const key of workerState.ruleEmbeddingsMemory.keys()) {
      if (!activeIds.has(key)) {
        workerState.ruleEmbeddingsMemory.delete(key);
      }
    }
    if (workerState.ruleEmbeddingsByCacheKey.size > MAX_RULE_EMBEDDING_CACHE_KEYS) {
      for (const cacheKey of [...workerState.ruleEmbeddingsByCacheKey.keys()]) {
        if (workerState.ruleEmbeddingsByCacheKey.size <= MAX_RULE_EMBEDDING_CACHE_KEYS) break;
        if (!activeCacheKeys.has(cacheKey)) {
          workerState.ruleEmbeddingsByCacheKey.delete(cacheKey);
        }
      }
    }
  })();

  workerState.ruleEmbeddingMutex = run;
  try {
    await run;
  } finally {
    if (workerState.ruleEmbeddingMutex === run) {
      workerState.ruleEmbeddingMutex = null;
    }
  }
}
