import type { ModelPackId } from './types';

export interface ModelPackDescriptor {
  id: ModelPackId;
  label: string;
  description: string;
  repoId: string;
  kind: 'siglip2' | 'text-embedding';
  supportsVision: boolean;
  supportsMultilingual: boolean;
  estimatedDownloadMb: number;
  webgpuDtype: string | Record<string, string>;
  wasmDtype: string | Record<string, string>;
}

export const MODEL_CATALOG: Record<ModelPackId, ModelPackDescriptor> = {
  'multilingual-lite': {
    id: 'multilingual-lite',
    label: 'Multilingual Vision + Text (Lite)',
    description:
      'Unified SigLIP 2 (quantized) matching 100+ languages across titles, captions, thumbnails, and live video frames.',
    repoId: 'onnx-community/siglip2-base-patch16-224-ONNX',
    kind: 'siglip2',
    supportsVision: true,
    supportsMultilingual: true,
    estimatedDownloadMb: 210,
    webgpuDtype: { vision_model: 'q4', text_model: 'q4' },
    wasmDtype: { vision_model: 'q4', text_model: 'q4' },
  },
  'multilingual-balanced': {
    id: 'multilingual-balanced',
    label: 'Multilingual Vision + Text (High Accuracy)',
    description:
      'Unified SigLIP 2 (FP16 on WebGPU / INT8 on CPU) for maximum visual and multilingual semantic precision.',
    repoId: 'onnx-community/siglip2-base-patch16-224-ONNX',
    kind: 'siglip2',
    supportsVision: true,
    supportsMultilingual: true,
    estimatedDownloadMb: 360,
    webgpuDtype: { vision_model: 'fp16', text_model: 'fp16' },
    wasmDtype: { vision_model: 'int8', text_model: 'int8' },
  },
  'text-only-lite': {
    id: 'text-only-lite',
    label: 'Multilingual Text Only (Ultra-Light)',
    description:
      'Compact multilingual MiniLM for titles, channels, and captions when minimal disk/RAM usage is preferred.',
    repoId: 'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
    kind: 'text-embedding',
    supportsVision: false,
    supportsMultilingual: true,
    estimatedDownloadMb: 118,
    webgpuDtype: 'q8',
    wasmDtype: 'q8',
  },
};

export function getModelPack(packId: ModelPackId): ModelPackDescriptor {
  return MODEL_CATALOG[packId] ?? MODEL_CATALOG['multilingual-lite'];
}
