import enCommon from './i18n/catalogs/en/common.json';
import { interpolate, type TranslateFn } from './i18n/interpolate';
import type { ExtensionSettings, ModelPackId, ModelStatus } from './types';

const EN_COMMON_DICT = enCommon as Record<string, string>;
const defaultEnT: TranslateFn = (key, params) =>
  interpolate(EN_COMMON_DICT[key] ?? key, params);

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
    cacheVersion: 'gemma-q4-siglip2-v2',
    kind: 'dual-multimodal',
    supportsVision: true,
    supportsMultilingual: true,
    estimatedDownloadMb: 572,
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
    estimatedDownloadMb: 796,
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
    cacheVersion: 'gemma-q4-v2',
    kind: 'text-embedding',
    supportsVision: false,
    supportsMultilingual: true,
    estimatedDownloadMb: 209,
    textDtype: 'q4',
    textHasExternalData: true,
  },
};

export function getModelPack(packId: ModelPackId): ModelPackDescriptor {
  return MODEL_CATALOG[packId] ?? MODEL_CATALOG['multilingual-lite'];
}

export interface CpuOnlyModelGuidance {
  showNotice: boolean;
  recommendedPackId: ModelPackId;
}

/**
 * Returns whether the Smart AI UI should show pre-download CPU-only (no WebGPU)
 * guidance and recommend the lighter text-only pack after the hardware probe settles.
 */
export function getCpuOnlyModelGuidance(
  modelStatus: Pick<ModelStatus, 'state' | 'webgpuAvailable'>
): CpuOnlyModelGuidance {
  const showNotice = modelStatus.state !== 'uninitialized' && !modelStatus.webgpuAvailable;
  return {
    showNotice,
    recommendedPackId: 'text-only-lite',
  };
}

export interface VisionAvailability {
  available: boolean;
  disabledReason: string | null;
}

/**
 * Returns whether visual recognition (thumbnails & live frames) is currently active
 * under the user's Smart AI settings and model runtime status, plus an actionable
 * tooltip reason when disabled.
 */
export function getVisionAvailability(
  settings: Pick<ExtensionSettings, 'aiEnabled' | 'modelPack'>,
  modelStatus?: Pick<ModelStatus, 'state' | 'visionReady'> | null,
  t: TranslateFn = defaultEnT
): VisionAvailability {
  const selectedPack = getModelPack(settings.modelPack);
  const available = Boolean(
    settings.aiEnabled &&
      selectedPack.supportsVision &&
      (modelStatus?.state === 'ready'
        ? Boolean(modelStatus.visionReady)
        : modelStatus?.state === 'downloading' || modelStatus?.state === 'loading')
  );

  if (available) {
    return { available: true, disabledReason: null };
  }

  if (!settings.aiEnabled) {
    return {
      available: false,
      disabledReason: t('vision.disabled.aiOff'),
    };
  }
  if (!selectedPack.supportsVision) {
    return {
      available: false,
      disabledReason: t('vision.disabled.textOnly'),
    };
  }
  if (modelStatus?.state === 'not_downloaded') {
    return {
      available: false,
      disabledReason: t('vision.disabled.notDownloaded'),
    };
  }
  if (modelStatus?.state === 'paused') {
    return {
      available: false,
      disabledReason: t('vision.disabled.paused'),
    };
  }
  return {
    available: false,
    disabledReason: t('vision.disabled.textOnly'),
  };
}

export type ModelPackButtonIcon =
  | 'loader'
  | 'check'
  | 'play'
  | 'refresh-cw'
  | 'arrow-left-right'
  | 'zap'
  | 'download';

export interface ModelPackCardStateInput {
  pack: ModelPackDescriptor;
  selectedPackId: ModelPackId;
  aiEnabled: boolean;
  modelStatus: Pick<ModelStatus, 'state' | 'visionReady' | 'downloadProgress' | 'bundledModels' | 'cachedPacks'>;
  isDeleting: boolean;
  isModelBusy: boolean;
  busyAction: string | null;
  hasAnyInstalledPack: boolean;
}

export interface ModelPackCardState {
  isSelected: boolean;
  isBundled: boolean;
  isInstalled: boolean;
  isReadyActive: boolean;
  needsVisionRetry: boolean;
  isLoadingThis: boolean;
  isPausedThis: boolean;
  isErrorThis: boolean;
  isAiOffSelected: boolean;
  statusBadge: string | null;
  statusBadgeClass: string;
  buttonLabel: string;
  buttonIcon: ModelPackButtonIcon;
  buttonSpin: boolean;
  buttonDisabled: boolean;
  dropdownSuffix: string;
  installedBadgeTooltip?: string;
}

export function resolveModelPackCardState(
  input: ModelPackCardStateInput,
  t: TranslateFn = defaultEnT
): ModelPackCardState {
  const {
    pack,
    selectedPackId,
    aiEnabled,
    modelStatus,
    isDeleting,
    isModelBusy,
    busyAction,
    hasAnyInstalledPack,
  } = input;
  const cachedPacks = modelStatus.cachedPacks ?? [];
  const isSelected = selectedPackId === pack.id;
  const isBundled =
    modelStatus.bundledModels.includes(pack.textRepoId) &&
    (!pack.visionRepoId || modelStatus.bundledModels.includes(pack.visionRepoId));
  const isInstalled = isBundled || cachedPacks.includes(pack.id);
  const isReadyActive =
    isSelected &&
    aiEnabled &&
    modelStatus.state === 'ready' &&
    (!pack.supportsVision || Boolean(modelStatus.visionReady));
  const needsVisionRetry =
    isSelected &&
    aiEnabled &&
    modelStatus.state === 'ready' &&
    pack.supportsVision &&
    !modelStatus.visionReady;
  const isLoadingThis =
    isSelected &&
    (modelStatus.state === 'downloading' || modelStatus.state === 'loading');
  const isPausedThis = isSelected && modelStatus.state === 'paused';
  const isErrorThis = isSelected && aiEnabled && modelStatus.state === 'error';
  const isAiOffSelected = isSelected && !aiEnabled;

  let statusBadge: string | null = null;
  let statusBadgeClass = 'badge-neutral';
  if (isReadyActive) {
    statusBadge = t('modelPack.state.active');
    statusBadgeClass = 'badge-success';
  } else if (isPausedThis) {
    statusBadge = t('modelPack.state.paused', { pct: modelStatus.downloadProgress });
    statusBadgeClass = 'badge-warn';
  } else if (needsVisionRetry) {
    statusBadge = t('modelPack.state.visionFailed');
    statusBadgeClass = 'badge-warn';
  } else if (isErrorThis) {
    statusBadge = t('modelPack.state.loadFailed');
    statusBadgeClass = 'badge-hide';
  } else if (isAiOffSelected) {
    statusBadge = t('modelPack.state.selectedAiOff');
    statusBadgeClass = 'badge-neutral';
  }

  let buttonLabel: string;
  let buttonIcon: ModelPackButtonIcon;
  if (isDeleting) {
    buttonLabel = t('modelPack.btn.deleting');
    buttonIcon = 'loader';
  } else if (isReadyActive) {
    buttonLabel = t('modelPack.btn.active');
    buttonIcon = 'check';
  } else if (isPausedThis) {
    buttonLabel = t('modelPack.btn.resume', { pct: modelStatus.downloadProgress });
    buttonIcon = 'play';
  } else if (needsVisionRetry) {
    buttonLabel = t('modelPack.btn.retryVision');
    buttonIcon = 'refresh-cw';
  } else if (isLoadingThis) {
    buttonLabel =
      modelStatus.state === 'loading'
        ? t('modelPack.btn.loading', { pct: modelStatus.downloadProgress })
        : t('modelPack.btn.downloading', { pct: modelStatus.downloadProgress });
    buttonIcon = 'loader';
  } else if (isErrorThis) {
    buttonLabel = isInstalled ? t('modelPack.btn.retryLoad') : t('modelPack.btn.retryDownload');
    buttonIcon = 'refresh-cw';
  } else if (isAiOffSelected) {
    buttonLabel = isInstalled
      ? t('modelPack.btn.enableAndUse')
      : t('modelPack.btn.downloadAndEnable');
    buttonIcon = isInstalled ? 'zap' : 'download';
  } else if (isSelected) {
    buttonLabel = isBundled
      ? t('modelPack.btn.useBuiltIn')
      : isInstalled
        ? t('modelPack.btn.loadInstalled')
        : t('modelPack.btn.downloadAndUse');
    buttonIcon = isBundled ? 'zap' : isInstalled ? 'refresh-cw' : 'download';
  } else if (isBundled) {
    buttonLabel = hasAnyInstalledPack
      ? t('modelPack.btn.switchBuiltIn')
      : t('modelPack.btn.useBuiltIn');
    buttonIcon = hasAnyInstalledPack ? 'arrow-left-right' : 'zap';
  } else if (isInstalled) {
    buttonLabel = t('modelPack.btn.switchModel');
    buttonIcon = 'arrow-left-right';
  } else {
    buttonLabel = hasAnyInstalledPack
      ? t('modelPack.btn.downloadAndSwitch')
      : t('modelPack.btn.downloadAndUse');
    buttonIcon = 'download';
  }

  let dropdownSuffix: string;
  if (isErrorThis) {
    dropdownSuffix = isBundled
      ? t('modelPack.dropdown.builtinFailed')
      : isInstalled
        ? t('modelPack.dropdown.installedFailed')
        : t('modelPack.dropdown.failed');
  } else if (isAiOffSelected && isInstalled) {
    dropdownSuffix = t('modelPack.dropdown.aiOff', {
      source: isBundled ? t('modelPack.dropdown.builtin') : t('modelPack.dropdown.installed'),
    });
  } else {
    dropdownSuffix = isBundled
      ? t('modelPack.dropdown.builtin')
      : isInstalled
        ? t('modelPack.dropdown.installed')
        : t('modelPack.dropdown.downloadSize', { mb: pack.estimatedDownloadMb });
  }

  const installedBadgeTooltip =
    isInstalled && !isBundled && pack.id === 'text-only-lite' && cachedPacks.includes('multilingual-lite')
      ? t('modelPack.installedTooltip')
      : undefined;

  return {
    isSelected,
    isBundled,
    isInstalled,
    isReadyActive,
    needsVisionRetry,
    isLoadingThis,
    isPausedThis,
    isErrorThis,
    isAiOffSelected,
    statusBadge,
    statusBadgeClass,
    buttonLabel,
    buttonIcon,
    buttonSpin: isDeleting || isLoadingThis,
    buttonDisabled: isReadyActive || isModelBusy || busyAction !== null,
    dropdownSuffix,
    installedBadgeTooltip,
  };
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

export function hasCachedVisionDtype(
  visionRepoId: string,
  urls: readonly string[],
  dtype: string
): boolean {
  const tag = onnxFilenameForDtype('vision_model', dtype);
  return urls.some((url) => urlHasFilename(url, visionRepoId, tag));
}

export function isPackCachedInUrls(
  pack: ModelPackDescriptor,
  urls: readonly string[],
  options?: { preferWebGpuFp16?: boolean; requirePreferredVisionVariant?: boolean }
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

  // By default, any configured vision variant (fp16 or q4) counts as cached so toggling
  // browser graphics acceleration ON/OFF never hides an already-installed pack.
  // Only require fp16 exclusively when explicitly checking for the preferred WebGPU variant.
  const requiredVisionImgTags =
    options?.requirePreferredVisionVariant &&
    options?.preferWebGpuFp16 &&
    pack.webgpuVisionDtype === 'fp16'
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
  options?: { preferWebGpuFp16?: boolean; requirePreferredVisionVariant?: boolean }
): ModelPackId[] {
  return ALL_MODEL_PACK_IDS.filter((id) => isPackCachedInUrls(MODEL_CATALOG[id], urls, options));
}

export interface PackDownloadAsset {
  id: string;
  repoId: string;
  file: string;
  url: string;
  label: string;
  stage: 'text' | 'vision-text' | 'vision-image';
  expectedBytes: number;
}

const KNOWN_ASSET_SIZES: Record<string, number> = {
  [`${EMBEDDING_GEMMA_REPO}:config.json`]: 1765,
  [`${EMBEDDING_GEMMA_REPO}:tokenizer_config.json`]: 1156830,
  [`${EMBEDDING_GEMMA_REPO}:tokenizer.json`]: 20323312,
  [`${EMBEDDING_GEMMA_REPO}:onnx/model_q4.onnx`]: 519322,
  [`${EMBEDDING_GEMMA_REPO}:onnx/model_q4.onnx_data`]: 196725760,
  [`${EMBEDDING_GEMMA_REPO}:onnx/model_quantized.onnx`]: 567874,
  [`${EMBEDDING_GEMMA_REPO}:onnx/model_quantized.onnx_data`]: 308890624,
  [`${SIGLIP2_REPO}:config.json`]: 435,
  [`${SIGLIP2_REPO}:preprocessor_config.json`]: 394,
  [`${SIGLIP2_REPO}:tokenizer_config.json`]: 47240,
  [`${SIGLIP2_REPO}:tokenizer.json`]: 34363039,
  [`${SIGLIP2_REPO}:onnx/text_model_quantized.onnx`]: 283438275,
  [`${SIGLIP2_REPO}:onnx/vision_model_q4.onnx`]: 63267466,
  [`${SIGLIP2_REPO}:onnx/vision_model_fp16.onnx`]: 186039516,
};

function makePackAsset(
  repoId: string,
  file: string,
  label: string,
  stage: PackDownloadAsset['stage'],
  fallbackBytes = 1024 * 1024
): PackDownloadAsset {
  return {
    id: `${repoId}/${file}`,
    repoId,
    file,
    url: `https://huggingface.co/${repoId}/resolve/main/${file}`,
    label,
    stage,
    expectedBytes: KNOWN_ASSET_SIZES[`${repoId}:${file}`] ?? fallbackBytes,
  };
}

/**
 * Returns the exact list of Hugging Face files required for a model pack, using
 * `@huggingface/transformers` v3.8.1's canonical `transformers-cache` URL format so
 * pre-downloaded assets load offline with zero duplicate fetches.
 */
export function getPackDownloadFiles(
  pack: ModelPackDescriptor,
  options?: { preferWebGpuFp16?: boolean }
): PackDownloadAsset[] {
  const textModelFile = `onnx/${onnxFilenameForDtype('model', pack.textDtype)}`;
  const assets: PackDownloadAsset[] = [
    makePackAsset(pack.textRepoId, 'config.json', 'Text AI config', 'text'),
    makePackAsset(pack.textRepoId, 'tokenizer_config.json', 'Text tokenizer config', 'text'),
    makePackAsset(pack.textRepoId, 'tokenizer.json', 'Multilingual text tokenizer', 'text'),
    makePackAsset(pack.textRepoId, textModelFile, `Text AI graph (${pack.textDtype})`, 'text'),
  ];

  if (pack.textHasExternalData) {
    assets.push(
      makePackAsset(
        pack.textRepoId,
        `${textModelFile}_data`,
        `EmbeddingGemma-300M weights (${pack.textDtype})`,
        'text'
      )
    );
  }

  if (pack.visionRepoId) {
    const visionTextDtype = pack.visionTextDtype ?? 'q8';
    const visionTextFile = `onnx/${onnxFilenameForDtype('text_model', visionTextDtype)}`;
    const useFp16Vision = Boolean(options?.preferWebGpuFp16 && pack.webgpuVisionDtype === 'fp16');
    const visionImgDtype = useFp16Vision ? 'fp16' : (pack.wasmVisionDtype ?? 'q4');
    const visionImgFile = `onnx/${onnxFilenameForDtype('vision_model', visionImgDtype)}`;
    const visionImgLabel = useFp16Vision
      ? 'SigLIP 2 image encoder (FP16 WebGPU)'
      : `SigLIP 2 image encoder (${visionImgDtype})`;

    assets.push(
      makePackAsset(pack.visionRepoId, 'config.json', 'Vision AI config', 'vision-text'),
      makePackAsset(
        pack.visionRepoId,
        'preprocessor_config.json',
        'Image processor config',
        'vision-image'
      ),
      makePackAsset(
        pack.visionRepoId,
        'tokenizer_config.json',
        'Vision tokenizer config',
        'vision-text'
      ),
      makePackAsset(
        pack.visionRepoId,
        'tokenizer.json',
        'Multilingual vision tokenizer',
        'vision-text'
      ),
      makePackAsset(
        pack.visionRepoId,
        visionTextFile,
        `SigLIP 2 visual prompts (${visionTextDtype})`,
        'vision-text'
      ),
      makePackAsset(pack.visionRepoId, visionImgFile, visionImgLabel, 'vision-image')
    );
  }

  return assets;
}
