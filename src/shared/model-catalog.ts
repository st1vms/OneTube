import type { ModelPackId } from './types';

export type ModelKind = 'dual-multimodal' | 'text-embedding';

export interface ModelPackDescriptor {
  id: ModelPackId;
  label: string;
  description: string;
  repoId: string;
  textRepoId: string;
  visionRepoId?: string;
  cacheVersion: string;
  kind: ModelKind;
  supportsVision: boolean;
  supportsMultilingual: boolean;
  estimatedDownloadMb: number;
  /** MiniLM q8 runs fastest and most reliably on WASM SIMD (avoids WebGPU DynamicQuantizeLinear stalls) */
  textDtype: string;
  /** CLIP ViT-B/16 visual text prompt encoder (62 MB q8 on WASM; encodes rule keywords once) */
  visionTextDtype?: string;
  /** CLIP ViT-B/16 image encoder (thumbnails & /watch frames) */
  webgpuVisionDtype?: string;
  wasmVisionDtype?: string;
}

const MINILM_REPO = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
const CLIP_REPO = 'Xenova/clip-vit-base-patch16';

export const MODEL_CATALOG: Record<ModelPackId, ModelPackDescriptor> = {
  'multilingual-lite': {
    id: 'multilingual-lite',
    label: 'Multilingual Text + Visual (Recommended)',
    description:
      'MiniLM multilingual semantic text encoder + quantized CLIP ViT-B/16 visual encoder for titles, captions, thumbnails, and video frames.',
    repoId: `${MINILM_REPO} + ${CLIP_REPO}`,
    textRepoId: MINILM_REPO,
    visionRepoId: CLIP_REPO,
    cacheVersion: 'clip-v12',
    kind: 'dual-multimodal',
    supportsVision: true,
    supportsMultilingual: true,
    estimatedDownloadMb: 258,
    textDtype: 'q8',
    visionTextDtype: 'q8',
    webgpuVisionDtype: 'q8',
    wasmVisionDtype: 'q8',
  },
  'multilingual-balanced': {
    id: 'multilingual-balanced',
    label: 'Multilingual Text + High-Precision Visual',
    description:
      'Same quantized MiniLM multilingual text encoder as Recommended + FP16 WebGPU (or quantized CPU fallback) CLIP ViT-B/16 image encoder for higher thumbnail and video frame precision.',
    repoId: `${MINILM_REPO} + ${CLIP_REPO}`,
    textRepoId: MINILM_REPO,
    visionRepoId: CLIP_REPO,
    cacheVersion: 'clip-fp16-v12',
    kind: 'dual-multimodal',
    supportsVision: true,
    supportsMultilingual: true,
    estimatedDownloadMb: 340,
    textDtype: 'q8',
    visionTextDtype: 'q8',
    webgpuVisionDtype: 'fp16',
    wasmVisionDtype: 'q8',
  },
  'text-only-lite': {
    id: 'text-only-lite',
    label: 'Multilingual Text Only (Fast & Light)',
    description:
      'Compact multilingual MiniLM (113 MB) matching related concepts across 50+ languages in titles, channels, and captions.',
    repoId: MINILM_REPO,
    textRepoId: MINILM_REPO,
    cacheVersion: 'minilm-v10',
    kind: 'text-embedding',
    supportsVision: false,
    supportsMultilingual: true,
    estimatedDownloadMb: 113,
    textDtype: 'q8',
  },
};

export function getModelPack(packId: ModelPackId): ModelPackDescriptor {
  return MODEL_CATALOG[packId] ?? MODEL_CATALOG['multilingual-lite'];
}

export const ALL_MODEL_PACK_IDS: readonly ModelPackId[] = [
  'multilingual-lite',
  'text-only-lite',
  'multilingual-balanced',
];

const DTYPE_TO_ONNX_SUFFIX: Record<string, string> = {
  fp32: '',
  fp16: '_fp16',
  int8: '_int8',
  uint8: '_uint8',
  q8: '_quantized',
  q4: '_q4',
  q4f16: '_q4f16',
  bnb4: '_bnb4',
};

export function onnxFilenameForDtype(base: string, dtype: string): string {
  const suffix = DTYPE_TO_ONNX_SUFFIX[dtype] ?? `_${dtype}`;
  return `${base}${suffix}.onnx`;
}

export function isPackCachedInUrls(
  pack: ModelPackDescriptor,
  urls: readonly string[],
  options?: { preferWebGpuFp16?: boolean }
): boolean {
  const textTag = onnxFilenameForDtype('model', pack.textDtype);
  const hasText = urls.some((url) => url.includes(pack.textRepoId) && url.includes(textTag));
  if (!hasText) return false;
  if (!pack.visionRepoId) return true;

  const visionTextTag = pack.visionTextDtype
    ? onnxFilenameForDtype('text_model', pack.visionTextDtype)
    : 'text_model';
  const hasVisionText = urls.some(
    (url) => url.includes(pack.visionRepoId!) && url.includes(visionTextTag)
  );
  if (!hasVisionText) return false;

  // When WebGPU+shader-f16 is active and this pack specifies an fp16 GPU vision model,
  // require that fp16 file to be cached; otherwise either configured vision variant counts.
  const requiredVisionImgTags =
    options?.preferWebGpuFp16 && pack.webgpuVisionDtype === 'fp16'
      ? [onnxFilenameForDtype('vision_model', 'fp16')]
      : [
          ...new Set(
            [pack.webgpuVisionDtype, pack.wasmVisionDtype]
              .filter((d): d is string => Boolean(d))
              .map((d) => onnxFilenameForDtype('vision_model', d))
          ),
        ];

  return urls.some(
    (url) =>
      url.includes(pack.visionRepoId!) &&
      (requiredVisionImgTags.length > 0
        ? requiredVisionImgTags.some((tag) => url.includes(tag))
        : url.includes('vision_model') && url.endsWith('.onnx'))
  );
}

export function detectCachedPacksFromUrls(
  urls: readonly string[],
  options?: { preferWebGpuFp16?: boolean }
): ModelPackId[] {
  return ALL_MODEL_PACK_IDS.filter((id) => isPackCachedInUrls(MODEL_CATALOG[id], urls, options));
}
