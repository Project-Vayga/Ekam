import {
  CapabilityPlanOption,
  CapabilityPlanResult,
  createYantraEnvelope,
  createYantraMediaStore,
  createYantraTaskRunner,
  formatResolvedModelLabel,
  MediaStorageTier,
  ModelExecutionMeta,
  ModelTextResult,
  ProviderWalletState,
  RambleTaskOutput,
  registerLocalOnnxLoader,
  RegistryModel,
  RoutingGoal,
  SmaranTaskOutput,
  StorageLocation,
  WalletLedgerEntry,
  YantraEnvelope,
  YantraMediaDescriptor,
  YantraMediaStore,
  YantraModelAPI,
  YantraTaskResult,
} from '@project-yantra/yantra-sdk';
import { resolveAudioPlaybackUrl } from '../common/localStore';
import { AudioRecordItem } from '../types/saar';
import { saarAuth, saarStorage, saarVault } from './saarSdkClient';

export { formatResolvedModelLabel };
export type {
  CapabilityPlanOption,
  CapabilityPlanResult,
  ModelExecutionMeta,
  ModelTextResult,
  ProviderWalletState,
  RambleTaskOutput,
  RoutingGoal,
  SmaranTaskOutput,
  WalletLedgerEntry,
  YantraTaskResult,
};

export const SAAR_APP_ID = 'saar';

export type SaarStageId = '01_shruti' | '02_smaran' | '03_mannan' | '04_translation';

export const SAAR_STAGES: { id: SaarStageId; label: string }[] = [
  { id: '01_shruti', label: '01 · Shruti (Audio / Transcription)' },
  { id: '02_smaran', label: '02 · Smaran (Reflection)' },
  { id: '03_mannan', label: '03 · Mannan / Manthan (Synthesis)' },
  { id: '04_translation', label: '04 · Translation' },
];

const STORAGE_LOC_KEY = 'saar_yantra_storage_loc_v2';
const PROCESSING_GOAL_KEY = 'saar_processing_goal_v1';

// Register bundled @huggingface/transformers loader for offline Whisper inside YantraTaskRunner
registerLocalOnnxLoader(async () => {
  const mod = await import('@huggingface/transformers');
  return {
    pipeline: mod.pipeline as unknown as NonNullable<
      Awaited<ReturnType<Parameters<typeof registerLocalOnnxLoader>[0]>>['pipeline']
    >,
  };
});

// Unified singletons shared across SaarApp, YantraKeyringPanel, and CollaborationBar
export const yantraAuth = saarAuth;
export const yantraStorage = saarStorage;
export const yantraRegistry = saarVault;
export const yantraModelApi = new YantraModelAPI(yantraRegistry);

// Bridge Saar's AudioRecordItem storage into YantraTaskRunner's canonical YantraMediaStore
const baseSdkMediaStore = createYantraMediaStore();
const saarAudioRegistry = new Map<string, AudioRecordItem>();

export const saarMediaStore: YantraMediaStore = {
  ingestAsset: (input, meta) => baseSdkMediaStore.ingestAsset(input, meta),
  ingestAudio: (input, meta) => baseSdkMediaStore.ingestAudio(input, meta),
  evictLocalCache: (descriptor) => baseSdkMediaStore.evictLocalCache(descriptor),
  deleteLocal: (descriptor) => baseSdkMediaStore.deleteLocal(descriptor),
  async resolveBlob(descriptor, opts) {
    const audioItem = saarAudioRegistry.get(descriptor.id);
    if (audioItem) {
      opts?.onProgress?.(`Loading "${audioItem.title}" from Saar Vault...`);
      const url = await resolveAudioPlaybackUrl(audioItem);
      if (!url) {
        throw new Error(`Audio source "${audioItem.title}" could not be loaded from vault.`);
      }
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Failed to read audio stream (${res.status}).`);
      }
      const blob = await res.blob();
      const tier: MediaStorageTier = audioItem.storagePath
        ? 'native_fs'
        : audioItem.cloudFileId
        ? 'cloud_only'
        : 'idb';
      return { blob, sourceTier: tier };
    }
    return baseSdkMediaStore.resolveBlob(descriptor, opts);
  },
};

export const saarTaskRunner = createYantraTaskRunner({
  vaultManager: yantraRegistry,
  mediaStore: saarMediaStore,
  appId: SAAR_APP_ID,
});

function estimateTokensFromChars(text?: string): number {
  const len = (text || '').trim().length;
  return len > 0 ? Math.max(1, Math.ceil(len / 4)) : 0;
}

function estimateTextCallCostUsd(modelId: string, inTok: number, outTok: number): number {
  const low = (modelId || '').toLowerCase();
  if (low.endsWith(':free') || low === 'openrouter/free' || low.includes('whisper')) return 0;
  if (low.includes('flash-lite') || low.includes('flash-8b')) {
    return Number(((inTok * 0.1 + outTok * 0.4) / 1_000_000).toFixed(6));
  }
  if (low.includes('gemini') && low.includes('flash')) {
    return Number(((inTok * 0.3 + outTok * 2.0) / 1_000_000).toFixed(6));
  }
  if (low.includes('gemini') && low.includes('pro')) {
    return Number(((inTok * 1.25 + outTok * 10.0) / 1_000_000).toFixed(6));
  }
  if (low.includes('sonnet') || low.includes('gpt-4o') || low.includes('gpt-4.1')) {
    return Number(((inTok * 2.5 + outTok * 10.0) / 1_000_000).toFixed(6));
  }
  if (low.includes('sarvam') || low.includes('mayura')) {
    return Number(((inTok * 0.25 + outTok * 0.75) / 1_000_000).toFixed(6));
  }
  return Number(((inTok * 0.2 + outTok * 0.8) / 1_000_000).toFixed(6));
}

function estimateAudioSttCostUsd(modelId: string, sizeBytes: number, mimeType?: string): number {
  const low = (modelId || '').toLowerCase();
  if (low.includes('whisper') || low.includes('local') || low.endsWith(':free')) return 0;
  const bytesPerSec = (mimeType || '').includes('wav') ? 32000 : 16000;
  const estSec = Math.max(5, Math.min(3600, Math.round((sizeBytes || 0) / bytesPerSec)));
  if (low.includes('dictate')) return Number(((estSec / 60) * 0.008).toFixed(6));
  if (low.includes('saaras') || low.includes('saarika') || low.includes('transcribe')) {
    return Number(((estSec / 60) * 0.006).toFixed(6));
  }
  const audioTok = Math.round(estSec * 25);
  return Number(((audioTok * 0.5) / 1_000_000).toFixed(6));
}

export function recordSaarShrutiLedgerEntry(params: {
  providerId: string;
  modelId: string;
  audio: AudioRecordItem;
  transcriptText: string;
  durationMs?: number;
}): void {
  if (!yantraRegistry.isVaultUnlocked()) return;
  try {
    const actualCostUsd = estimateAudioSttCostUsd(
      params.modelId,
      params.audio.sizeBytes || 0,
      params.audio.mimeType
    );
    yantraRegistry.recordWalletLedgerEntry({
      appId: SAAR_APP_ID,
      capability: 'shruti',
      providerId: params.providerId || 'google',
      modelId: params.modelId,
      actualCostUsd,
      outputTokens: estimateTokensFromChars(params.transcriptText),
      durationMs: params.durationMs,
      note: params.audio.title,
    });
  } catch {
    // never block Shruti on ledger logging
  }
}

export function toYantraAudioDescriptor(
  audio: AudioRecordItem,
  cachedTranscript?: string
): YantraMediaDescriptor {
  saarAudioRegistry.set(audio.id, audio);
  return {
    id: audio.id,
    title: audio.title,
    mimeType: audio.mimeType || 'audio/mp4',
    sizeBytes: audio.sizeBytes || 0,
    modality: 'audio',
    localPath: audio.storagePath || undefined,
    cloudFileId: audio.cloudFileId || undefined,
    cachedTranscript: cachedTranscript?.trim() || undefined,
  };
}

export function loadSaarProcessingGoal(): RoutingGoal {
  try {
    const saved = localStorage.getItem(PROCESSING_GOAL_KEY);
    if (saved === 'cheapest' || saved === 'fastest' || saved === 'best_quality') {
      return saved;
    }
  } catch {
    // ignore storage read error
  }
  return 'cheapest';
}

export function saveSaarProcessingGoal(goal: RoutingGoal): void {
  try {
    localStorage.setItem(PROCESSING_GOAL_KEY, goal);
  } catch {
    // ignore storage write error
  }
}

export async function planSaarAudioCapability(params: {
  task: 'ramble' | 'smaran' | 'transcribe';
  audio: AudioRecordItem;
  goal: RoutingGoal;
  cachedTranscript?: string;
  includeRawTranscript?: boolean;
  offlineMode?: boolean;
  preferredModelId?: string;
  preferredLlmModelId?: string;
  strictPreferredModel?: boolean;
}): Promise<CapabilityPlanResult> {
  const media = toYantraAudioDescriptor(params.audio, params.cachedTranscript);
  return saarTaskRunner.planCapability({
    task: params.task,
    goal: params.goal,
    media,
    cachedTranscript: params.cachedTranscript,
    includeRawTranscript: params.includeRawTranscript,
    offlineMode: params.offlineMode,
    preferredModelId: params.preferredModelId,
    preferredLlmModelId: params.preferredLlmModelId,
    strictPreferredModel: params.strictPreferredModel,
  });
}

export async function runSaarRambleCapture(params: {
  audio: AudioRecordItem;
  goal: RoutingGoal;
  mode?: 'polished_only' | 'dual';
  planId?: string;
  languageHint?: string;
  offlineMode?: boolean;
  whisperSize?: 'base' | 'small';
  preferredModelId?: string;
  preferredLlmModelId?: string;
  strictPreferredModel?: boolean;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
}): Promise<YantraTaskResult<RambleTaskOutput>> {
  const media = toYantraAudioDescriptor(params.audio);
  return saarTaskRunner.captureRamble({
    media,
    mode: params.mode || 'polished_only',
    goal: params.goal,
    planId: params.planId,
    style: 'rambler',
    languageHint: params.languageHint,
    offlineMode: params.offlineMode,
    whisperSize: params.whisperSize,
    preferredModelId: params.preferredModelId,
    preferredLlmModelId: params.preferredLlmModelId,
    strictPreferredModel: params.strictPreferredModel,
    signal: params.signal,
    onProgress: params.onProgress,
  });
}

export async function runSaarDirectSmaran(params: {
  audio: AudioRecordItem;
  goal: RoutingGoal;
  cachedTranscript?: string;
  includeShruti?: boolean;
  planId?: string;
  languageHint?: string;
  offlineMode?: boolean;
  preferredModelId?: string;
  preferredLlmModelId?: string;
  strictPreferredModel?: boolean;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
}): Promise<YantraTaskResult<SmaranTaskOutput>> {
  const media = toYantraAudioDescriptor(params.audio, params.cachedTranscript);
  const systemPrompt = `You are Saar Smaran. Write strictly in clear, natural English regardless of the spoken language or script. Distill this ${params.audio.posture.toUpperCase()} recording into a structured reflection with key takeaways, decisions, and open questions. Preserve names, technical terms, and nuance accurately.`;
  return saarTaskRunner.runSmaran({
    media,
    cachedTranscript: params.cachedTranscript,
    includeShruti: params.includeShruti,
    systemPrompt,
    goal: params.goal,
    planId: params.planId,
    languageHint: params.languageHint,
    offlineMode: params.offlineMode,
    preferredModelId: params.preferredModelId,
    preferredLlmModelId: params.preferredLlmModelId,
    strictPreferredModel: params.strictPreferredModel,
    signal: params.signal,
    onProgress: params.onProgress,
  });
}

export function getSaarWalletSummary() {
  return yantraRegistry.getWalletSummary();
}

export function getSaarProviderWallets(): Record<string, ProviderWalletState> {
  return yantraRegistry.getProviderWallets();
}

export function getSaarWalletLedger(limit = 10): WalletLedgerEntry[] {
  return yantraRegistry.listWalletLedger(limit);
}

export async function refreshSaarOpenRouterWallet(): Promise<ProviderWalletState | null> {
  return yantraRegistry.refreshOpenRouterWallet('openrouter');
}

export function loadStorageLocation(): StorageLocation {
  try {
    const raw = localStorage.getItem(STORAGE_LOC_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StorageLocation;
      if (parsed.target && parsed.folderName) return parsed;
    }
  } catch {
    // ignore storage read error
  }
  return { target: 'local', folderName: 'YantraVault' };
}

export function saveStorageLocation(loc: StorageLocation): void {
  localStorage.setItem(
    STORAGE_LOC_KEY,
    JSON.stringify({
      target: loc.target,
      folderName: loc.folderName.trim() || 'YantraVault',
    })
  );
}

/**
 * Returns ONLY runnable models for a Saar stage: strict intersection of
 * (Selected in this Workspace) ∩ (Has saved API key in unlocked Key Vault, or Local).
 * Never falls back to unkeyed or unselected catalog models.
 */
export function getModelsForSaarStage(stageId: SaarStageId): RegistryModel[] {
  return yantraRegistry.getFunctionModels(SAAR_APP_ID, stageId);
}

export function getSaarProviderKeys(): { sarvamApiKey: string; googleApiKey: string } {
  return {
    sarvamApiKey: yantraRegistry.getProviderKey('sarvam'),
    googleApiKey: yantraRegistry.getProviderKey('google') || yantraRegistry.getProviderKey('gemini'),
  };
}

export async function runSaarTranscribeWithMeta(
  modelCatalogId: string,
  audioBlob: Blob,
  fileName?: string,
  languageCode?: string,
  signal?: AbortSignal,
  onModelResolved?: (meta: ModelExecutionMeta) => void
): Promise<ModelTextResult> {
  const check = yantraRegistry.isModelRunnable(modelCatalogId);
  if (!check.ok) {
    throw new Error(check.message || `Model "${modelCatalogId}" is not runnable.`);
  }
  return yantraModelApi.transcribeWithMeta({
    modelCatalogId,
    audioBlob,
    fileName,
    languageCode,
    signal,
    onModelResolved,
  });
}

export async function runSaarTranscribe(
  modelCatalogId: string,
  audioBlob: Blob,
  fileName?: string,
  languageCode?: string,
  signal?: AbortSignal
): Promise<string> {
  const res = await runSaarTranscribeWithMeta(
    modelCatalogId,
    audioBlob,
    fileName,
    languageCode,
    signal
  );
  return res.text;
}

export async function runSaarGenerateWithMeta(
  modelCatalogId: string,
  systemPrompt: string,
  userPrompt: string,
  signal?: AbortSignal,
  onModelResolved?: (meta: ModelExecutionMeta) => void,
  capabilityLabel = 'generate'
): Promise<ModelTextResult> {
  const check = yantraRegistry.isModelRunnable(modelCatalogId);
  if (!check.ok) {
    throw new Error(check.message || `Model "${modelCatalogId}" is not runnable.`);
  }
  const t0 = Date.now();
  const res = await yantraModelApi.generateWithMeta({
    modelCatalogId,
    systemPrompt,
    userPrompt,
    signal,
    onModelResolved,
  });
  if (yantraRegistry.isVaultUnlocked()) {
    const inTok = estimateTokensFromChars(`${systemPrompt}\n${userPrompt}`);
    const outTok = estimateTokensFromChars(res.text);
    const resolvedId = res.meta.resolvedModel || modelCatalogId;
    try {
      yantraRegistry.recordWalletLedgerEntry({
        appId: SAAR_APP_ID,
        capability: capabilityLabel,
        providerId: res.meta.providerId || check.labId || 'google',
        modelId: resolvedId,
        actualCostUsd: estimateTextCallCostUsd(resolvedId, inTok, outTok),
        inputTokens: inTok,
        outputTokens: outTok,
        durationMs: Date.now() - t0,
      });
    } catch {
      // never break generation on ledger logging
    }
  }
  return res;
}

export async function runSaarGenerate(
  modelCatalogId: string,
  systemPrompt: string,
  userPrompt: string,
  signal?: AbortSignal
): Promise<string> {
  const res = await runSaarGenerateWithMeta(modelCatalogId, systemPrompt, userPrompt, signal);
  return res.text;
}

export async function translateSaarTextWithMeta(
  text: string,
  targetLanguage: string,
  preferredModelId?: string,
  sourceLanguage?: string,
  signal?: AbortSignal,
  onModelResolved?: (meta: ModelExecutionMeta) => void
): Promise<ModelTextResult> {
  const candidates = getModelsForSaarStage('04_translation');
  const modelId = preferredModelId || candidates[0]?.id || '';
  if (!modelId) {
    throw new Error(
      'No keyed translation model is selected. Open Keys to select a model and add its API key.'
    );
  }
  const check = yantraRegistry.isModelRunnable(modelId);
  if (!check.ok) {
    throw new Error(check.message || `Translation model "${modelId}" is not runnable.`);
  }
  const t0 = Date.now();
  const res = await yantraModelApi.translateWithMeta({
    modelCatalogId: modelId,
    text,
    targetLanguage,
    sourceLanguage,
    signal,
    onModelResolved,
  });
  if (yantraRegistry.isVaultUnlocked()) {
    const inTok = estimateTokensFromChars(text);
    const outTok = estimateTokensFromChars(res.text);
    const resolvedId = res.meta.resolvedModel || modelId;
    try {
      yantraRegistry.recordWalletLedgerEntry({
        appId: SAAR_APP_ID,
        capability: 'translate',
        providerId: res.meta.providerId || check.labId || 'sarvam',
        modelId: resolvedId,
        actualCostUsd: estimateTextCallCostUsd(resolvedId, inTok, outTok),
        inputTokens: inTok,
        outputTokens: outTok,
        durationMs: Date.now() - t0,
      });
    } catch {
      // never break translation on ledger logging
    }
  }
  return res;
}

export async function translateSaarText(
  text: string,
  targetLanguage: string,
  preferredModelId?: string,
  signal?: AbortSignal
): Promise<string> {
  const res = await translateSaarTextWithMeta(text, targetLanguage, preferredModelId, undefined, signal);
  return res.text;
}

export function createSaarEnvelope<T>(
  title: string,
  kind: 'transcript' | 'reflection' | 'synthesis' | 'mindmap',
  payload: T,
  targetApp = 'sutramandal'
): YantraEnvelope<T> {
  return createYantraEnvelope({
    sourceApp: SAAR_APP_ID,
    targetApp,
    kind,
    title,
    payload,
  });
}
