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
  /** EmbeddingGemma dtype ('q4' 188 MB WebGPU/WASM or 'q8' 295 MB WASM SIMD) */
  textDtype: string;
  /** True when ONNX weights split across external .onnx_data alongside .onnx */
  textHasExternalData?: boolean;
  /** SigLIP 2 Base-16-224 multilingual visual text prompt encoder (270 MB q8 on WASM; encodes rule keywords) */
  visionTextDtype?: string;
  /** SigLIP 2 Base-16-224 image encoder (thumbnails & /watch frames; always avoid buggy q8 vision!) */
  webgpuVisionDtype?: string;
  wasmVisionDtype?: string;
}

const EMBEDDING_GEMMA_REPO = 'onnx-community/embeddinggemma-300m-ONNX';
const SIGLIP2_REPO = 'onnx-community/siglip2-base-patch16-224-ONNX';

export const MODEL_CATALOG: Record<ModelPackId, ModelPackDescriptor> = {
  'multilingual-lite': {
    id: 'multilingual-lite',
    label: 'Multilingual Text + Visual (Recommended)',
    description:
      'EmbeddingGemma-300M (q4) multilingual semantic text encoder + SigLIP 2 Base multilingual visual encoder for titles, captions, thumbnails, and video frames across 100+ languages.',
    repoId: `${EMBEDDING_GEMMA_REPO} + ${SIGLIP2_REPO}`,
    textRepoId: EMBEDDING_GEMMA_REPO,
    visionRepoId: SIGLIP2_REPO,
    cacheVersion: 'gemma-q4-siglip2-v1',
    kind: 'dual-multimodal',
    supportsVision: true,
    supportsMultilingual: true,
    estimatedDownloadMb: 518,
    textDtype: 'q4',
    textHasExternalData: true,
    visionTextDtype: 'q8',
    webgpuVisionDtype: 'q4',
    wasmVisionDtype: 'q4',
  },
  'multilingual-balanced': {
    id: 'multilingual-balanced',
    label: 'Multilingual High Precision (q8 Text + WebGPU Visual)',
    description:
      'Higher-precision 8-bit EmbeddingGemma-300M (q8) multilingual text encoder + SigLIP 2 Base with FP16 WebGPU (or q4 CPU fallback) visual encoder for maximum text and thumbnail precision.',
    repoId: `${EMBEDDING_GEMMA_REPO} + ${SIGLIP2_REPO}`,
    textRepoId: EMBEDDING_GEMMA_REPO,
    visionRepoId: SIGLIP2_REPO,
    cacheVersion: 'gemma-q8-siglip2-fp16-v1',
    kind: 'dual-multimodal',
    supportsVision: true,
    supportsMultilingual: true,
    estimatedDownloadMb: 742,
    textDtype: 'q8',
    textHasExternalData: true,
    visionTextDtype: 'q8',
    webgpuVisionDtype: 'fp16',
    wasmVisionDtype: 'q4',
  },
  'text-only-lite': {
    id: 'text-only-lite',
    label: 'Multilingual Text Only (Fast & Light)',
    description:
      'EmbeddingGemma-300M (q4, 188 MB) matching related concepts and entities across 100+ languages in titles, channels, descriptions, and captions.',
    repoId: EMBEDDING_GEMMA_REPO,
    textRepoId: EMBEDDING_GEMMA_REPO,
    cacheVersion: 'gemma-q4-v1',
    kind: 'text-embedding',
    supportsVision: false,
    supportsMultilingual: true,
    estimatedDownloadMb: 188,
    textDtype: 'q4',
    textHasExternalData: true,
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

function urlHasFilename(url: string, repoId: string, filename: string): boolean {
  const cleanUrl = url.split(/[?#]/, 1)[0];
  if (!cleanUrl.includes(repoId)) return false;
  return cleanUrl.endsWith(`/${filename}`) || cleanUrl === filename;
}

export function isPackCachedInUrls(
  pack: ModelPackDescriptor,
  urls: readonly string[],
  options?: { preferWebGpuFp16?: boolean }
): boolean {
  const textTag = onnxFilenameForDtype('model', pack.textDtype);
  const hasText = urls.some((url) => urlHasFilename(url, pack.textRepoId, textTag));
  if (!hasText) return false;
  if (pack.textHasExternalData) {
    const textDataTag = `${textTag}_data`;
    const hasTextData = urls.some((url) => urlHasFilename(url, pack.textRepoId, textDataTag));
    if (!hasTextData) return false;
  }
  if (!pack.visionRepoId) return true;

  const visionTextTag = pack.visionTextDtype
    ? onnxFilenameForDtype('text_model', pack.visionTextDtype)
    : null;
  const hasVisionText = urls.some((url) =>
    visionTextTag
      ? urlHasFilename(url, pack.visionRepoId!, visionTextTag)
      : url.includes(pack.visionRepoId!) &&
        url.includes('text_model') &&
        url.split(/[?#]/, 1)[0].endsWith('.onnx')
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
        ? requiredVisionImgTags.some((tag) => urlHasFilename(url, pack.visionRepoId!, tag))
        : url.includes('vision_model') && url.split(/[?#]/, 1)[0].endsWith('.onnx'))
  );
}

export function detectCachedPacksFromUrls(
  urls: readonly string[],
  options?: { preferWebGpuFp16?: boolean }
): ModelPackId[] {
  return ALL_MODEL_PACK_IDS.filter((id) => isPackCachedInUrls(MODEL_CATALOG[id], urls, options));
}
