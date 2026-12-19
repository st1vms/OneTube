import type { SwToOffscreenMessage } from '../../shared/messages';
import { getModelPack } from '../../shared/model-catalog';
import { computeSandboxFingerprint } from '../../shared/sandbox';
import { computeKeywordsHash } from '../../shared/storage';
import type { Rule } from '../../shared/types';
import { fallbackClassifyKeywordsVisual } from '../../shared/visualizability';
import { isClipCompatibleKeyword } from '../model-loader';
import type { RuleEmbeddingBundle } from '../scorer';
import {
  dataUrlToBlob,
  workerDiag,
  workerState,
  type SandboxEmbedCache,
} from './worker-state';

export interface SandboxEncodedInputs {
  superseded: boolean;
  titleVec?: Float32Array;
  channelVec?: Float32Array;
  descVec?: Float32Array;
  tagsVec?: Float32Array;
  imageVec?: Float32Array;
  imageVecs?: Float32Array[];
  hasVisualKeywords: boolean;
  visualKeywordNames: string[];
  skippedNonVisualNames: string[];
  visionEncodeError?: string;
  activeSandboxCache: SandboxEmbedCache | null;
  tempMap: Map<string, RuleEmbeddingBundle>;
}

export async function encodeSandboxInputs(params: {
  msg: Extract<SwToOffscreenMessage, { type: 'TEST_RULE_PREVIEW' }>;
  tempRule: Rule;
  titleInput: string;
  channelInput: string;
  descSummaryText: string;
  tagsSemanticText: string;
  needsKeywordAndTextEmbeds: boolean;
  needsAnyAiModality: boolean;
  visualEnabled: boolean;
  isSuperseded: () => boolean;
}): Promise<SandboxEncodedInputs> {
  const {
    msg,
    tempRule,
    titleInput,
    channelInput,
    descSummaryText,
    tagsSemanticText,
    needsKeywordAndTextEmbeds,
    needsAnyAiModality,
    visualEnabled,
    isSuperseded,
  } = params;

  const tempMap = new Map<string, RuleEmbeddingBundle>();
  let titleVec: Float32Array | undefined;
  let channelVec: Float32Array | undefined;
  let descVec: Float32Array | undefined;
  let tagsVec: Float32Array | undefined;
  let imageVec: Float32Array | undefined;
  let imageVecs: Float32Array[] | undefined;
  let hasVisualKeywords = false;
  let visualKeywordNames: string[] = [];
  let skippedNonVisualNames: string[] = [];
  let visionEncodeError: string | undefined;
  let activeSandboxCache: SandboxEmbedCache | null = null;

  const engine = workerState.engine;

  if (
    engine &&
    workerState.currentSettings.aiEnabled &&
    tempRule.keywords.length > 0 &&
    needsAnyAiModality
  ) {
    const contentKey = computeSandboxFingerprint([
      engine.cacheModelId,
      engine.backend,
      msg.videoMeta?.videoId,
      titleInput,
      channelInput,
      descSummaryText,
      tagsSemanticText,
    ]);
    if (!workerState.sandboxEmbedCache || workerState.sandboxEmbedCache.contentKey !== contentKey) {
      workerState.sandboxEmbedCache = {
        contentKey,
        keywordTextVecs: new Map(),
        keywordVisualCache: new Map(),
      };
    }
    activeSandboxCache = workerState.sandboxEmbedCache;

    const kwHash = computeKeywordsHash(tempRule.keywords);
    let textVectors: Float32Array[] = [];
    let visualVectors: Float32Array[] = [];

    try {
      const cachedKwVecs = activeSandboxCache.keywordTextVecs.get(kwHash);
      if (cachedKwVecs) {
        textVectors = cachedKwVecs;
      } else {
        textVectors = await engine.encodeText(tempRule.keywords, 'query');
        if (activeSandboxCache.keywordTextVecs.size >= 20) {
          activeSandboxCache.keywordTextVecs.clear();
        }
        activeSandboxCache.keywordTextVecs.set(kwHash, textVectors);
      }
      if (isSuperseded()) {
        return {
          superseded: true,
          hasVisualKeywords,
          visualKeywordNames,
          skippedNonVisualNames,
          activeSandboxCache,
          tempMap,
        };
      }

      if (needsKeywordAndTextEmbeds) {
        const docTextsToEncode: string[] = [];
        const needTitle = Boolean(titleInput && !activeSandboxCache.titleVec);
        const needChannel = Boolean(channelInput && !activeSandboxCache.channelVec);
        const needTags = Boolean(tagsSemanticText && !activeSandboxCache.tagsVec);
        if (needTitle) docTextsToEncode.push(titleInput);
        if (needChannel) docTextsToEncode.push(channelInput);
        if (needTags) docTextsToEncode.push(tagsSemanticText);
        if (docTextsToEncode.length > 0) {
          const encoded = await engine.encodeText(docTextsToEncode, 'document');
          let idx = 0;
          if (needTitle) activeSandboxCache.titleVec = encoded[idx++];
          if (needChannel) activeSandboxCache.channelVec = encoded[idx++];
          if (needTags) activeSandboxCache.tagsVec = encoded[idx++];
        }
        if (isSuperseded()) {
          return {
            superseded: true,
            hasVisualKeywords,
            visualKeywordNames,
            skippedNonVisualNames,
            activeSandboxCache,
            tempMap,
          };
        }
        if (descSummaryText && !activeSandboxCache.descVec) {
          const [encodedDesc] = await engine.encodeText([descSummaryText], 'passage');
          activeSandboxCache.descVec = encodedDesc;
        }
        if (isSuperseded()) {
          return {
            superseded: true,
            hasVisualKeywords,
            visualKeywordNames,
            skippedNonVisualNames,
            activeSandboxCache,
            tempMap,
          };
        }
        titleVec = activeSandboxCache.titleVec;
        channelVec = activeSandboxCache.channelVec;
        tagsVec = activeSandboxCache.tagsVec;
        descVec = activeSandboxCache.descVec;
      }
    } catch (err) {
      workerDiag.log('eval', 'warn', 'sandbox_text_encode_error', 'Sandbox text encode error', {
        videoId: msg.videoMeta?.videoId ?? '__manual__',
        error: err instanceof Error ? err : String(err),
      });
      console.warn('[ytai-worker] Test rule text error:', err);
    }

    if (visualEnabled && engine.encodeVisualPrompts && engine.encodeImage) {
      try {
        const cachedVisualKws = activeSandboxCache.keywordVisualCache.get(kwHash);
        if (cachedVisualKws) {
          visualVectors = cachedVisualKws.visualVectors;
          visualKeywordNames = [...cachedVisualKws.visualKeywordNames];
          skippedNonVisualNames = [...cachedVisualKws.skippedNonVisualNames];
        } else {
          const visItems = engine.classifyKeywordsVisual
            ? await engine.classifyKeywordsVisual(tempRule.keywords, textVectors)
            : fallbackClassifyKeywordsVisual(tempRule.keywords).perKeyword;
          if (isSuperseded()) {
            return {
              superseded: true,
              hasVisualKeywords,
              visualKeywordNames,
              skippedNonVisualNames,
              activeSandboxCache,
              tempMap,
            };
          }
          const visualMask = tempRule.keywords.map((kw, idx) => {
            const isVisual = Boolean(visItems[idx]?.visual);
            if (!isVisual) {
              skippedNonVisualNames.push(kw);
              return false;
            }
            if (!isClipCompatibleKeyword(kw)) return false;
            visualKeywordNames.push(kw);
            return true;
          });

          const activeVisualKws = tempRule.keywords.filter((_, idx) => visualMask[idx]);
          if (activeVisualKws.length > 0) {
            const encodedVis = await engine.encodeVisualPrompts(activeVisualKws);
            let vIdx = 0;
            visualVectors = tempRule.keywords.map((_, idx) =>
              visualMask[idx] ? (encodedVis[vIdx++] ?? new Float32Array(0)) : new Float32Array(0)
            );
          } else {
            visualVectors = tempRule.keywords.map(() => new Float32Array(0));
          }
          if (activeSandboxCache.keywordVisualCache.size >= 20) {
            activeSandboxCache.keywordVisualCache.clear();
          }
          activeSandboxCache.keywordVisualCache.set(kwHash, {
            visualVectors,
            visualKeywordNames: [...visualKeywordNames],
            skippedNonVisualNames: [...skippedNonVisualNames],
          });
          if (isSuperseded()) {
            return {
              superseded: true,
              hasVisualKeywords,
              visualKeywordNames,
              skippedNonVisualNames,
              activeSandboxCache,
              tempMap,
            };
          }
        }

        hasVisualKeywords = visualVectors.some((v) => v.length > 0);
        const sampleFrames =
          msg.sampleImagesBase64 && msg.sampleImagesBase64.length > 0
            ? msg.sampleImagesBase64
            : msg.sampleImageBase64
              ? [msg.sampleImageBase64]
              : [];
        if (sampleFrames.length > 0 && hasVisualKeywords) {
          const framesKey = computeSandboxFingerprint(
            sampleFrames.map((f) => `${f.length}:${f.slice(0, 64)}:${f.slice(-32)}`)
          );
          if (activeSandboxCache.framesKey === framesKey && activeSandboxCache.imageVecs) {
            imageVec = activeSandboxCache.imageVec;
            imageVecs = activeSandboxCache.imageVecs;
          } else {
            const blobs = await Promise.all(sampleFrames.map((f) => dataUrlToBlob(f)));
            const encodedVecs = engine.encodeImages
              ? await engine.encodeImages(blobs)
              : await Promise.all(blobs.map((b) => engine.encodeImage!(b)));
            const validVecs = encodedVecs.filter((v) => v && v.length > 0);
            if (validVecs.length > 0) {
              imageVec = validVecs[0];
              imageVecs = validVecs;
              activeSandboxCache.framesKey = framesKey;
              activeSandboxCache.imageVec = validVecs[0];
              activeSandboxCache.imageVecs = validVecs;
            } else {
              visionEncodeError = 'Vision encoder returned empty embedding';
              imageVec = undefined;
            }
          }
          if (isSuperseded()) {
            return {
              superseded: true,
              hasVisualKeywords,
              visualKeywordNames,
              skippedNonVisualNames,
              activeSandboxCache,
              tempMap,
            };
          }
        }
      } catch (err) {
        visionEncodeError = err instanceof Error ? err.message : String(err);
        workerDiag.log('eval', 'warn', 'sandbox_vision_encode_error', 'Sandbox vision encode error', {
          videoId: msg.videoMeta?.videoId ?? '__manual__',
          error: err instanceof Error ? err : visionEncodeError,
        });
        console.warn('[ytai-worker] Test rule vision error:', err);
      }
    }

    tempMap.set(tempRule.id, { textVectors, visualVectors });
  } else if (visualEnabled && tempRule.keywords.length > 0) {
    const fb = fallbackClassifyKeywordsVisual(tempRule.keywords);
    for (const it of fb.perKeyword) {
      if (it.visual) visualKeywordNames.push(it.keyword);
      else skippedNonVisualNames.push(it.keyword);
    }
  }

  return {
    superseded: false,
    titleVec,
    channelVec,
    descVec,
    tagsVec,
    imageVec,
    imageVecs,
    hasVisualKeywords,
    visualKeywordNames,
    skippedNonVisualNames,
    visionEncodeError,
    activeSandboxCache,
    tempMap,
  };
}

export function buildSandboxVisionDetail(params: {
  visualEnabled: boolean;
  tempRule: Rule;
  sampleImageBase64?: string;
  imageVec?: Float32Array;
  imageVecs?: Float32Array[];
  hasVisualKeywords: boolean;
  visualKeywordNames: string[];
  skippedNonVisualNames: string[];
  visionEncodeError?: string;
}): string {
  const {
    visualEnabled,
    tempRule,
    sampleImageBase64,
    imageVec,
    imageVecs,
    hasVisualKeywords,
    visualKeywordNames,
    skippedNonVisualNames,
    visionEncodeError,
  } = params;
  const engine = workerState.engine;
  const currentSettings = workerState.currentSettings;
  const currentStatus = workerState.currentStatus;

  if (!visualEnabled) {
    return 'Thumbnails & Video Frames unchecked';
  }
  if (imageVec && imageVec.length > 0 && hasVisualKeywords) {
    const frameCount = imageVecs?.length ?? 1;
    const frameLabel = frameCount > 1 ? ` · ${frameCount} keyframes` : '';
    const subsetLabel =
      skippedNonVisualNames.length > 0
        ? ` · ${visualKeywordNames.length}/${tempRule.keywords.length} visual (${visualKeywordNames.slice(0, 3).join(', ')})`
        : '';
    return `SigLIP 2 visual (${engine?.backend ?? 'wasm'}${frameLabel}${subsetLabel})`;
  }
  if (
    engine?.encodeVisualPrompts &&
    !hasVisualKeywords &&
    skippedNonVisualNames.length > 0 &&
    visualKeywordNames.length === 0
  ) {
    const listed = skippedNonVisualNames
      .slice(0, 3)
      .map((k) => `"${k}"`)
      .join(', ');
    return `Skipped — non-visual topic (${listed})`;
  }
  if (sampleImageBase64 && engine?.encodeVisualPrompts && !hasVisualKeywords) {
    return 'No visual keywords configured';
  }
  if (!sampleImageBase64) {
    return 'No thumbnail fetched';
  }
  if (!currentSettings.aiEnabled) {
    return 'Smart AI is turned off';
  }
  if (currentStatus.state === 'not_downloaded') {
    return 'Download Recommended mode in Smart AI to enable vision';
  }
  if (currentStatus.state === 'downloading' || currentStatus.state === 'loading') {
    return `Smart AI is loading (${currentStatus.downloadProgress}%)...`;
  }
  if (!getModelPack(currentSettings.modelPack).supportsVision) {
    return 'Text-Only mode active — switch to Recommended in Smart AI';
  }
  if (visionEncodeError) {
    return `Vision error: ${visionEncodeError}`;
  }
  if (currentStatus.warning) {
    return currentStatus.warning;
  }
  return 'Vision AI inactive';
}
