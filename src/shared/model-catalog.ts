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
    cacheVersion: 'clip-v9',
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
      'MiniLM multilingual text encoder + FP16 GPU (or quantized CPU fallback) CLIP ViT-B/16 image encoder for maximum thumbnail and video frame precision.',
    repoId: `${MINILM_REPO} + ${CLIP_REPO}`,
    textRepoId: MINILM_REPO,
    visionRepoId: CLIP_REPO,
    cacheVersion: 'clip-fp16-v9',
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
    cacheVersion: 'minilm-v9',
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
