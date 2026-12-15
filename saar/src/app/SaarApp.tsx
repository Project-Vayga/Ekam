import React, { useEffect, useRef, useState } from 'react';
import './saarTheme.css';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { Directory, Filesystem } from '@capacitor/filesystem';
import {
  AuthGatePanel,
  KeyVaultUnlockModal,
  WorkspaceGatePanel
} from '@project-yantra/yantra-sdk';
import {
  ExportArtifactMeta,
  exportArtifactFormatted,
  ExportFormat
} from '../common/exportFormats';
import {
  clearVaultState,
  DEFAULT_SAAR_LANGUAGES,
  deleteAudioFileFromDisk,
  EMPTY_VAULT_STATE,
  loadLanguageRoster,
  loadVaultState,
  pruneVaultStateWithTombstones,
  resolveAudioPlaybackUrl,
  saveLanguageRoster,
  saveVaultState
} from '../common/localStore';
import {
  DEFAULT_VAULT_CAP_MB,
  evaluateKshanStorageRag,
  evaluateVaultStorageRag,
  formatBytesCompact,
  loadVaultCapMb,
  purgeDistilledTapeAudio,
  saveVaultCapMb,
  StorageRagStatus
} from '../common/storageMonitor';
import {
  buildMindmapTree,
  exportFreeMindMm,
  exportOpml,
  exportSutramandalJson,
  saveAndShareMindmapFile
} from '../export/mindmapExporter';
import { validateAudioFile } from '../ingest/audioGuard';
import { ingestPdfOrTextFile, ingestUploadedAudioFile } from '../ingest/mediaIngestor';
import { detectPostureFromBlob, PostureSelection } from '../ingest/postureClassifier';
import {
  cancelInAppRecording,
  pauseInAppRecording,
  resumeInAppRecording,
  startInAppRecording,
  stopAndSaveInAppRecording
} from '../ingest/voiceRecorder';
import { KshanManifest, probeKshanDevice } from '../kshan/kshanProtocol';
import { MockKshanaClipSource } from '../kshana/mockClips';
import { DiarizedShrutiArtifact, preloadOfflineWhisperModel, runShruti, WhisperModelSize } from '../shruti/shrutiEngine';
import { applySpeakerMap, extractSpeakersFromTranscript } from '../shruti/speakerUtils';
import {
  ArtifactPolishedEntry,
  ArtifactTranslationEntry,
  AudioRecordItem,
  LanguageGroup,
  MannanSynthesis,
  PdfSourceItem,
  PostureMode,
  SaarLanguageConfig,
  SaarVaultState,
  ShrutiArtifact,
  SketchSourceItem,
  SmaranArtifact
} from '../types/saar';
import {
  buildVaultBackupJson,
  EcosystemSyncConfig,
  handoffToSutramandal,
  loadEcosystemSyncConfig,
  mergeVaultBackupJson,
  saveEcosystemSyncConfig
} from '../common/ecosystemSync';
import {
  detectPwaEnvironment,
  registerSaarPwaServiceWorker,
  unlockIosWebAudio
} from '../ingest/iosAudioHelper';
import {
  loadCustomLogoUrl,
  SaarLogoMark,
  saveCustomLogoUrl
} from './SaarLogoMark';
import { FolioReader, FolioRunItem, FolioSheet } from './FolioReader';
import { KshanSyncSheet } from './KshanSyncSheet';
import { SketchPadModal } from './SketchPadModal';
import { useFormFactor } from './useFormFactor';
import { YantraKeyringPanel } from '../components/YantraKeyringPanel';
import { AuthUserProfile, ProfileAvatar } from '../components/ProfileAvatar';
import {
  CapabilityPlanResult,
  getModelsForSaarStage,
  getSaarProviderWallets,
  getSaarWalletLedger,
  getSaarWalletSummary,
  loadSaarProcessingGoal,
  ModelExecutionMeta,
  planSaarAudioCapability,
  ProviderWalletState,
  recordSaarShrutiLedgerEntry,
  refreshSaarOpenRouterWallet,
  RoutingGoal,
  runSaarDirectSmaran,
  runSaarGenerateWithMeta,
  runSaarRambleCapture,
  saveSaarProcessingGoal,
  translateSaarTextWithMeta,
  yantraAuth,
  yantraRegistry
} from '../services/yantra';
import {
  buildAudioTombstoneKeys,
  deleteAudioFromWorkspaceArchive,
  loadWorkspaceArchiveFromCloud,
  mergeArchiveStates,
  saveWorkspaceArchiveToCloud,
  uploadAudioToWorkspaceArchive
} from '../services/workspaceArchive';

const mockSource = new MockKshanaClipSource();

const SCRIPT_RANGES: Record<string, RegExp> = {
  hi: /[\u0900-\u097F]/g,
  mr: /[\u0900-\u097F]/g,
  ta: /[\u0B80-\u0BFF]/g,
  te: /[\u0C00-\u0C7F]/g,
  kn: /[\u0C80-\u0CFF]/g,
  ml: /[\u0D00-\u0D7F]/g,
  bn: /[\u0980-\u09FF]/g,
  as: /[\u0980-\u09FF]/g,
  gu: /[\u0A80-\u0AFF]/g,
  pa: /[\u0A00-\u0A7F]/g,
  od: /[\u0B00-\u0B7F]/g,
  or: /[\u0B00-\u0B7F]/g,
  ur: /[\u0600-\u06FF]/g,
  zh: /[\u4E00-\u9FFF]/g,
  ja: /[\u3040-\u30FF\u4E00-\u9FFF]/g
};

const SARVAM_SUPPORTED_PREFIXES = new Set([
  'en', 'hi', 'mr', 'ta', 'te', 'kn', 'ml', 'bn', 'as', 'pa', 'gu', 'od', 'or', 'ur'
]);

const OPENROUTER_TIMEOUT_MS = 25000;
const HEAVY_JOB_COST_THRESHOLD_USD = 0.05;
const SKIP_SHRUTI_PREF_KEY = 'saar_skip_shruti_for_smaran_v1';

function loadSkipShrutiPref(): boolean {
  try {
    const raw = window.localStorage.getItem(SKIP_SHRUTI_PREF_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

function isSarvamSupportedLang(lang: SaarLanguageConfig): boolean {
  if (typeof lang.sarvamSupported === 'boolean') return lang.sarvamSupported;
  const prefix = (lang.code || '').toLowerCase().split('-')[0];
  return SARVAM_SUPPORTED_PREFIXES.has(prefix);
}

function buildStrictTranslationPrompt(lang: SaarLanguageConfig): string {
  const prefix = (lang.code || '').toLowerCase().split('-')[0];
  const isEnglish = prefix === 'en';
  const scriptGuard = isEnglish
    ? 'Translate strictly into clear, natural English using Latin script.'
    : `Translate strictly into natural ${lang.label} (${lang.nativeName || lang.label}) using ${lang.scriptName || lang.label + ' script'} ONLY. Do NOT drift into another language or script (for example, do not output Devanagari/Hindi/Marathi when another language was requested).`;

  return [
    'You are an expert multilingual translator.',
    scriptGuard,
    'Preserve the exact meaning, Markdown formatting, headings, bullet points, and speaker labels.',
    `Output ONLY the translated text in ${lang.label} with zero preamble or commentary.`
  ].join(' ');
}

function verifyTranslationScript(
  output: string,
  langSpec: SaarLanguageConfig
): { ok: boolean; reason?: string } {
  const cleaned = (output || '').trim();
  if (!cleaned) return { ok: false, reason: 'Empty translation output.' };
  const prefix = (langSpec.code || '').toLowerCase().split('-')[0];
  if (prefix === 'en' || prefix === 'fr' || prefix === 'de' || prefix === 'es') {
    return { ok: true };
  }

  const targetRange = SCRIPT_RANGES[prefix];
  if (!targetRange) return { ok: true };

  const targetMatches = cleaned.match(targetRange) || [];
  const devanagariMatches = cleaned.match(/[\u0900-\u097F]/g) || [];

  // Guard unique non-Devanagari scripts (Gujarati, Tamil, Telugu, Kannada, Malayalam, Bengali, Assamese, Punjabi, Odia, Urdu, Mandarin, Japanese)
  if (prefix !== 'hi' && prefix !== 'mr') {
    if (devanagariMatches.length > targetMatches.length && devanagariMatches.length >= 6) {
      return {
        ok: false,
        reason: `Model returned Devanagari (Hindi/Marathi) instead of ${langSpec.label} (${langSpec.scriptName}).`
      };
    }
    if (cleaned.length >= 24 && targetMatches.length < 4) {
      return {
        ok: false,
        reason: `Output does not appear to be written in ${langSpec.label} (${langSpec.scriptName}).`
      };
    }
  }
  return { ok: true };
}

function createLinkedTimeoutSignal(
  parentSignal: AbortSignal,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const local = new AbortController();
  let timedOut = false;
  const onParentAbort = () => local.abort();
  if (parentSignal.aborted) {
    local.abort();
  } else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = window.setTimeout(() => {
    timedOut = true;
    local.abort();
  }, timeoutMs);
  return {
    signal: local.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      window.clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  };
}

interface PendingSharedAudioPayload {
  cachePath: string;
  fileName: string;
  mimeType: string;
}

function popNativeSharedAudio(): PendingSharedAudioPayload | null {
  try {
    const bridge = (
      window as unknown as {
        SaarShareBridge?: { popSharedAudio?: () => string };
      }
    ).SaarShareBridge;
    const raw = bridge?.popSharedAudio?.();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingSharedAudioPayload>;
    if (parsed && parsed.cachePath) {
      return {
        cachePath: parsed.cachePath,
        fileName: parsed.fileName || `Shared_Call_${Date.now()}.m4a`,
        mimeType: parsed.mimeType || 'audio/mp4'
      };
    }
  } catch {
    // ignore malformed bridge payloads
  }
  return null;
}

type ActiveTab = 'vault' | 'manthan' | 'settings';
type RunMode = 'shruti_only' | 'shruti_smaran' | 'all_3';
type CaptureMode = 'record' | 'import';
type EntryGate = 'auth' | 'workspace' | 'app';

interface BrainstormTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

const MAX_BRAINSTORM_TURNS = 8;

function getCodecBadge(audio?: AudioRecordItem): string {
  if (!audio) return 'IDLE';
  if (audio.sizeBytes === 0) return 'TEXT';
  const ext = audio.title.split('.').pop()?.toUpperCase();
  if (ext && ext.length <= 4 && ext !== audio.title.toUpperCase()) return ext;
  const mime = (audio.mimeType || '').toLowerCase();
  if (mime.includes('wav')) return 'WAV';
  if (mime.includes('mp4') || mime.includes('m4a')) return 'M4A';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'MP3';
  if (mime.includes('aac')) return 'AAC';
  if (mime.includes('ogg')) return 'OGG';
  if (mime.includes('webm')) return 'WEBM';
  return 'PCM';
}

function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (typeof err === 'object' && (err as { name?: string }).name === 'AbortError') return true;
  if (err instanceof Error && err.message.toLowerCase().includes('aborted')) return true;
  return false;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new DOMException('Operation aborted by user.', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => {});
      reject(new DOMException('Operation aborted by user.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export const SaarApp: React.FC = () => {
  const formFactor = useFormFactor();
  // Workspaces no longer require Key Vault unlock to enter Saar
  const [entryGate, setEntryGate] = useState<EntryGate>(() => {
    if (!yantraAuth.isUnlocked()) return 'auth';
    if (yantraAuth.getSession()?.provider === 'local') return 'app';
    return yantraRegistry.getActiveWorkspace() ? 'app' : 'workspace';
  });

  // On-demand Ecosystem Key Vault unlock modal (preserves Saar UI & state)
  const [isVaultModalOpen, setIsVaultModalOpen] = useState<boolean>(false);
  const [vaultModalReason, setVaultModalReason] = useState<string>('');

  const hydrateCloudSessionRef = useRef<((advanceGate?: boolean) => Promise<void>) | null>(null);
  const hydratingCloudRef = useRef<boolean>(false);

  // Wire Capacitor 7 App plugin deep-link listener (warm resume + cold start) and auth-updated event
  useEffect(() => {
    const syncGateFromAuth = () => {
      if (yantraAuth.isUnlocked()) {
        void hydrateCloudSessionRef.current?.(true);
      }
    };

    const onWalletUpdated = () => setRegistryTick((t) => t + 1);
    window.addEventListener('yantra:auth-updated', syncGateFromAuth);
    window.addEventListener('yantra:wallet-updated', onWalletUpdated);

    let urlHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      const handleIncomingUrl = (url?: string) => {
        if (!url) return;
        if (yantraAuth.handleOAuthCallbackUrl(url)) {
          void hydrateCloudSessionRef.current?.(true);
        }
      };

      void CapacitorApp.getLaunchUrl()
        .then((launch) => handleIncomingUrl(launch?.url))
        .catch(() => {});

      void CapacitorApp.addListener('appUrlOpen', (event) => {
        handleIncomingUrl(event?.url);
      })
        .then((listener) => {
          urlHandle = listener;
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('yantra:auth-updated', syncGateFromAuth);
      window.removeEventListener('yantra:wallet-updated', onWalletUpdated);
      void urlHandle?.remove();
    };
  }, []);

  const [activeTab, setActiveTab] = useState<ActiveTab>('vault');
  const [captureMode, setCaptureMode] = useState<CaptureMode>('record');
  const [activeSheet, setActiveSheet] = useState<FolioSheet>('shruti');
  const [vault, setVault] = useState<SaarVaultState>(EMPTY_VAULT_STATE);
  const [, setRegistryTick] = useState<number>(0);

  // Per-stage model selections
  const [shrutiModelId, setShrutiModelId] = useState<string>('');
  const [smaranModelId, setSmaranModelId] = useState<string>('');
  const [mannanModelId, setMannanModelId] = useState<string>('');

  const [vaultCapMb, setVaultCapMb] = useState<number>(() => loadVaultCapMb());
  const [vaultRag, setVaultRag] = useState<StorageRagStatus>(() => ({
    level: 'green',
    usedBytes: 0,
    limitBytes: DEFAULT_VAULT_CAP_MB * 1024 * 1024,
    percent: 0,
    label: `0 KB / ${DEFAULT_VAULT_CAP_MB} MB`,
    reclaimableAudioBytes: 0,
    reclaimableTapeCount: 0
  }));
  const [kshanManifest, setKshanManifest] = useState<KshanManifest | null>(null);
  const [isKshanSyncOpen, setIsKshanSyncOpen] = useState<boolean>(false);
  const [pushedManifest, setPushedManifest] = useState<KshanManifest | null>(null);
  const [ecosystemCfg, setEcosystemCfg] = useState<EcosystemSyncConfig>(() =>
    loadEcosystemSyncConfig()
  );
  const [customLogoUrl, setCustomLogoUrl] = useState<string>(() => loadCustomLogoUrl());
  const pwaEnv = detectPwaEnvironment();

  const [selectedAudioId, setSelectedAudioId] = useState<string>('');
  const [showPlayer, setShowPlayer] = useState<boolean>(false);
  const [playbackUrl, setPlaybackUrl] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [recState, setRecState] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [recSeconds, setRecSeconds] = useState<number>(0);
  const [postureSelection, setPostureSelection] = useState<PostureSelection>('auto');
  const [languageHint, setLanguageHint] = useState<string>('auto');
  const [languageRoster, setLanguageRoster] = useState<SaarLanguageConfig[]>(() =>
    loadLanguageRoster()
  );
  const [newLangLabel, setNewLangLabel] = useState<string>('');
  const [newLangCode, setNewLangCode] = useState<string>('');
  const [newLangGroup, setNewLangGroup] = useState<LanguageGroup>('international');
  /** Active language view per parent artifact ID ('original' | langCode) */
  const [activeLangViewByArtifact, setActiveLangViewByArtifact] = useState<Record<string, string>>(
    {}
  );
  const [whisperModel, setWhisperModel] = useState<WhisperModelSize>('base');
  const [vyakhyaDiarize, setVyakhyaDiarize] = useState<boolean>(false);
  const [mixMode, setMixMode] = useState<'new' | 'existing'>('new');
  const [targetMannanId, setTargetMannanId] = useState<string>('');
  const [runMode, setRunMode] = useState<RunMode>('shruti_smaran');
  const [isMixing, setIsMixing] = useState<boolean>(false);
  const [selectedShrutiIds, setSelectedShrutiIds] = useState<string[]>([]);
  const [selectedSmaranIds, setSelectedSmaranIds] = useState<string[]>([]);
  const [selectedPdfIds, setSelectedPdfIds] = useState<string[]>([]);
  const [selectedSketchIds, setSelectedSketchIds] = useState<string[]>([]);
  const [isSketchModalOpen, setIsSketchModalOpen] = useState<boolean>(false);
  const [isBulkSelectingTapes, setIsBulkSelectingTapes] = useState<boolean>(false);
  const [selectedTapeIds, setSelectedTapeIds] = useState<string[]>([]);
  const [isManagingMannans, setIsManagingMannans] = useState<boolean>(false);
  const [selectedMannanIds, setSelectedMannanIds] = useState<string[]>([]);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [deleteTargetAudio, setDeleteTargetAudio] = useState<AudioRecordItem | null>(null);
  const [isFolioExpanded, setIsFolioExpanded] = useState<boolean>(false);
  const [statusNote, setStatusNote] = useState<string>(
    'READY — Flip lever to REC/IMP or open Kshan Sync.'
  );
  const [lastResolvedLcdLabel, setLastResolvedLcdLabel] = useState<string>('');
  const [lastManthanLcdLabel, setLastManthanLcdLabel] = useState<string>('');

  // Block 3: Goal-Driven Processing Mode (Economy / Fast / Studio Quality) + Pre-Flight Estimate
  const [processingGoal, setProcessingGoal] = useState<RoutingGoal>(() =>
    loadSaarProcessingGoal()
  );
  const [skipShrutiForSmaran, setSkipShrutiForSmaran] = useState<boolean>(() =>
    loadSkipShrutiPref()
  );
  const [activeAudioPlan, setActiveAudioPlan] = useState<CapabilityPlanResult | null>(null);
  const [pendingHeavyRun, setPendingHeavyRun] = useState<{
    kind: 'ramble' | 'smaran_direct';
    audio: AudioRecordItem;
    plan: CapabilityPlanResult;
  } | null>(null);
  const [isDeckModelPinned, setIsDeckModelPinned] = useState<boolean>(false);
  const [isWalletPopoverOpen, setIsWalletPopoverOpen] = useState<boolean>(false);
  const [isRefreshingWalletPeek, setIsRefreshingWalletPeek] = useState<boolean>(false);

  // Offline / Airplane Mode state
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true
  );
  const [manualOfflineMode, setManualOfflineMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('saar_airplane_mode_v1') === '1';
    } catch {
      return false;
    }
  });
  const [offlineQueuedCount, setOfflineQueuedCount] = useState<number>(0);
  const [whisperCacheStatus, setWhisperCacheStatus] = useState<string>('');
  const [isCachingWhisper, setIsCachingWhisper] = useState<boolean>(false);
  const isOfflineMode = !isOnline || manualOfflineMode;
  const prevOfflineRef = useRef<boolean>(isOfflineMode);

  // Bounded Brainstorming Chat state (Manthan / Mannan)
  const [chatTurns, setChatTurns] = useState<BrainstormTurn[]>([]);
  const [chatInput, setChatInput] = useState<string>('');
  const [isChatBusy, setIsChatBusy] = useState<boolean>(false);

  // Abort controllers for cancelling in-flight tape runs, translations, Manthan churns, and brainstorm chat
  const processAbortRef = useRef<AbortController | null>(null);
  const mixAbortRef = useRef<AbortController | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      processAbortRef.current?.abort();
      mixAbortRef.current?.abort();
      chatAbortRef.current?.abort();
    };
  }, []);

  // Wire Android native Back button / gesture so menus, modals, and tabs unwind cleanly
  const backStateRef = useRef({
    openMenuId: null as string | null,
    isWalletPopoverOpen: false,
    hasPendingHeavyRun: false,
    deleteTargetAudio: null as AudioRecordItem | null,
    isVaultModalOpen: false,
    isKshanSyncOpen: false,
    isSketchModalOpen: false,
    isFolioExpanded: false,
    activeTab: 'vault' as ActiveTab,
    entryGate: 'app' as EntryGate
  });
  backStateRef.current = {
    openMenuId,
    isWalletPopoverOpen,
    hasPendingHeavyRun: Boolean(pendingHeavyRun),
    deleteTargetAudio,
    isVaultModalOpen,
    isKshanSyncOpen,
    isSketchModalOpen,
    isFolioExpanded,
    activeTab,
    entryGate
  };

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let backHandle: { remove: () => Promise<void> } | null = null;
    void CapacitorApp.addListener('backButton', () => {
      const s = backStateRef.current;
      if (s.isWalletPopoverOpen) {
        setIsWalletPopoverOpen(false);
      } else if (s.hasPendingHeavyRun) {
        setPendingHeavyRun(null);
      } else if (s.openMenuId) {
        setOpenMenuId(null);
      } else if (s.deleteTargetAudio) {
        setDeleteTargetAudio(null);
      } else if (s.isVaultModalOpen) {
        setIsVaultModalOpen(false);
    setIsWalletPopoverOpen(false);
    setPendingHeavyRun(null);
    setIsDeckModelPinned(false);
        setVaultModalReason('');
      } else if (s.isKshanSyncOpen) {
        setIsKshanSyncOpen(false);
      } else if (s.isSketchModalOpen) {
        setIsSketchModalOpen(false);
      } else if (s.isFolioExpanded) {
        setIsFolioExpanded(false);
      } else if (s.entryGate === 'app' && s.activeTab !== 'vault') {
        setActiveTab('vault');
      } else {
        void CapacitorApp.minimizeApp?.().catch(() => {});
      }
    })
      .then((h) => {
        backHandle = h;
      })
      .catch(() => {});
    return () => {
      void backHandle?.remove();
    };
  }, []);

  function openKeyVaultUnlockPrompt(reason: string) {
    setVaultModalReason(reason);
    setIsVaultModalOpen(true);
    setStatusNote('KEY VAULT LOCKED — Unlock your Ecosystem Key Vault to continue.');
  }

  function handleAbortProcessing() {
    if (!processAbortRef.current) return;
    processAbortRef.current.abort();
    processAbortRef.current = null;
    setStatusNote('STOPPING PROCESS...');
  }

  function handleAbortManthan() {
    if (!mixAbortRef.current) return;
    mixAbortRef.current.abort();
    mixAbortRef.current = null;
    setStatusNote('STOPPING MANTHAN...');
  }

  function handleAbortChat() {
    if (!chatAbortRef.current) return;
    chatAbortRef.current.abort();
    chatAbortRef.current = null;
    setStatusNote('STOPPING BRAINSTORM...');
  }

  const vaultStatus = yantraRegistry.getKeyVaultStatus();
  const isVaultUnlocked = vaultStatus === 'unlocked';
  const isSharedReadOnly = isVaultUnlocked && yantraRegistry.getRole() !== 'owner';
  const canPickStageModel = !isSharedReadOnly;

  // Strict Selected ∩ Keyed models per stage
  const shrutiModels = getModelsForSaarStage('01_shruti');
  const smaranModels = getModelsForSaarStage('02_smaran');
  const mannanModels = getModelsForSaarStage('03_mannan');

  const activeShrutiModelId =
    canPickStageModel && shrutiModels.some((m) => m.id === shrutiModelId)
      ? shrutiModelId
      : shrutiModels[0]?.id || '';
  const activeSmaranModelId =
    canPickStageModel && smaranModels.some((m) => m.id === smaranModelId)
      ? smaranModelId
      : smaranModels[0]?.id || '';
  const activeMannanModelId =
    canPickStageModel && mannanModels.some((m) => m.id === mannanModelId)
      ? mannanModelId
      : mannanModels[0]?.id || '';

  const activeShrutiModel = yantraRegistry.getModel(activeShrutiModelId);
  const activeMannanModel = yantraRegistry.getModel(activeMannanModelId);

  function getActiveWorkspaceScopeId(): string | undefined {
    return yantraRegistry.getActiveWorkspace()?.id || undefined;
  }

  function resetInMemoryWorkspaceView() {
    setVault({ ...EMPTY_VAULT_STATE, deletedIds: {}, purgedAudioIds: {} });
    setSelectedAudioId('');
    setTargetMannanId('');
    setSelectedShrutiIds([]);
    setSelectedSmaranIds([]);
    setSelectedPdfIds([]);
    setSelectedTapeIds([]);
    setSelectedMannanIds([]);
    setIsBulkSelectingTapes(false);
    setIsManagingMannans(false);
    setShowPlayer(false);
    setPlaybackUrl(null);
  }

  useEffect(() => {
    const initialWsId = getActiveWorkspaceScopeId();
    loadVaultState(initialWsId).then((loaded) => {
      setVault(loaded);
      if (loaded.audios[0]) setSelectedAudioId(loaded.audios[0].id);
      if (loaded.mannans[0]) setTargetMannanId(loaded.mannans[0].id);
    });
    yantraRegistry
      .fetchGlobalCatalog(true)
      .then(() => setRegistryTick((t) => t + 1))
      .catch(() => {});
    // Sync cloud workspaces, auto-locate Key Vault in YantraVault, and sync Workspace Archive
    if (yantraAuth.isUnlocked()) {
      void hydrateCloudSession();
    }
    registerSaarPwaServiceWorker();
    probeKshanDevice(false).then((m) => setKshanManifest(m));
  }, []);

  const ingestSharedAudioRef = useRef<
    ((payload: PendingSharedAudioPayload) => Promise<void>) | null
  >(null);

  useEffect(() => {
    ingestSharedAudioRef.current = async (payload: PendingSharedAudioPayload) => {
      try {
        setStatusNote(`RECEIVING SHARED AUDIO "${payload.fileName}" (SAMWAD)...`);
        const { uri } = await Filesystem.getUri({
          path: payload.cachePath,
          directory: Directory.Cache
        });
        const resp = await fetch(Capacitor.convertFileSrc(uri));
        if (!resp.ok) throw new Error(`Could not read shared audio (${resp.status}).`);
        const blob = await resp.blob();
        const sharedFile = new File([blob], payload.fileName, {
          type: payload.mimeType || blob.type || 'audio/mp4'
        });
        await ingestVerifiedAudioFile(sharedFile, 'samwad');
        await Filesystem.deleteFile({
          path: payload.cachePath,
          directory: Directory.Cache
        }).catch(() => {});
      } catch (err) {
        setStatusNote(
          `Error: ${err instanceof Error ? err.message : 'Failed to import shared audio.'}`
        );
      }
    };
  });

  useEffect(() => {
    const drainNativeSharedAudio = () => {
      const pending = popNativeSharedAudio();
      if (pending && ingestSharedAudioRef.current) {
        void ingestSharedAudioRef.current(pending);
      }
    };

    const handleKshanPush = (e: Event) => {
      const detail = (e as CustomEvent<KshanManifest>).detail;
      if (detail && Array.isArray(detail.clips)) {
        setPushedManifest(detail);
        setKshanManifest(detail);
        setIsKshanSyncOpen(true);
        setStatusNote(`KSHAN PUSH: ${detail.clips.length} clip(s) ready for review.`);
      }
    };

    window.addEventListener('kshan:push', handleKshanPush);
    window.addEventListener('saar:shared-audio', drainNativeSharedAudio);
    drainNativeSharedAudio();

    let stateHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) drainNativeSharedAudio();
      })
        .then((h) => {
          stateHandle = h;
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('kshan:push', handleKshanPush);
      window.removeEventListener('saar:shared-audio', drainNativeSharedAudio);
      void stateHandle?.remove();
    };
  }, []);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => {
      setIsOnline(false);
      setStatusNote('OFFLINE / AIRPLANE MODE — Recording & reading work locally; sync queued.');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    const wasOffline = prevOfflineRef.current;
    prevOfflineRef.current = isOfflineMode;
    if (wasOffline && !isOfflineMode) {
      const queued = offlineQueuedCount;
      setOfflineQueuedCount(0);
      setStatusNote(
        queued > 0
          ? `BACK ONLINE — Syncing ${queued} offline tape(s) to Workspace Archive...`
          : 'BACK ONLINE — Syncing Workspace Archive...'
      );
      void syncWorkspaceArchive();
    }
  }, [isOfflineMode]);

  function toggleAirplaneMode() {
    setManualOfflineMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('saar_airplane_mode_v1', next ? '1' : '0');
      } catch {
        // ignore
      }
      if (next) {
        setStatusNote('AIRPLANE MODE ON — Captures & Folio reads stay local; cloud sync paused.');
      }
      return next;
    });
  }

  async function handlePreloadOfflineWhisper(size: WhisperModelSize) {
    if (isCachingWhisper) return;
    if (isOfflineMode) {
      setStatusNote('Error: Connect to Wi-Fi / disable Airplane Mode to download Whisper weights.');
      return;
    }
    setIsCachingWhisper(true);
    try {
      const msg = await preloadOfflineWhisperModel(size, (progress) => {
        setWhisperCacheStatus(progress);
        setStatusNote(progress);
      });
      setWhisperCacheStatus(msg);
      setStatusNote(msg.toUpperCase());
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Whisper pre-cache failed';
      setWhisperCacheStatus(`Error: ${errMsg}`);
      setStatusNote(`Error: ${errMsg}`);
    } finally {
      setIsCachingWhisper(false);
    }
  }

  useEffect(() => {
    evaluateVaultStorageRag(vault, vaultCapMb).then(setVaultRag);
  }, [vault, vaultCapMb]);

  useEffect(() => {
    setShowPlayer(false);
    setPlaybackUrl(null);
    setLastResolvedLcdLabel('');
  }, [selectedAudioId]);

  useEffect(() => {
    const audio = vault.audios.find((a) => a.id === selectedAudioId);
    if (!audio || !isVaultUnlocked || activeTab !== 'vault') {
      setActiveAudioPlan(null);
      return;
    }
    let cancelled = false;
    const existingSh = vault.shrutis.find((s) => s.audioId === audio.id);
    const cachedText = existingSh ? applySpeakerMap(existingSh.transcript, (existingSh as DiarizedShrutiArtifact).speakerMap) : undefined;
    const task: 'ramble' | 'smaran' | 'transcribe' =
      runMode === 'shruti_only' ? 'transcribe' : 'smaran';

    const strictPin =
      isDeckModelPinned ||
      (Boolean(activeSmaranModelId) && activeSmaranModelId.toLowerCase().includes('openrouter'));

    void planSaarAudioCapability({
      task,
      audio,
      goal: processingGoal,
      cachedTranscript: task === 'smaran' ? cachedText : undefined,
      includeRawTranscript: task === 'smaran' ? !skipShrutiForSmaran : undefined,
      offlineMode: isOfflineMode,
      preferredModelId: activeShrutiModelId || undefined,
      preferredLlmModelId: activeSmaranModelId || undefined,
      strictPreferredModel: strictPin
    })
      .then((res) => {
        if (!cancelled) setActiveAudioPlan(res);
      })
      .catch(() => {
        if (!cancelled) setActiveAudioPlan(null);
      });

    return () => {
      cancelled = true;
    };
  }, [
    selectedAudioId,
    isVaultUnlocked,
    activeTab,
    runMode,
    processingGoal,
    skipShrutiForSmaran,
    isOfflineMode,
    activeShrutiModelId,
    activeSmaranModelId,
    isDeckModelPinned,
    vault.audios,
    vault.shrutis
  ]);

  useEffect(() => {
    if (recState !== 'recording') return;
    const timer = window.setInterval(() => {
      setRecSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recState]);

  async function hydrateCloudSession(advanceGate = false) {
    if (hydratingCloudRef.current) return;
    hydratingCloudRef.current = true;
    try {
      const provider = yantraAuth.getSession()?.provider;
      if (provider === 'google' || provider === 'microsoft') {
        await yantraRegistry.syncWorkspacesWithCloud?.().catch(() => {});
        await yantraRegistry.autoDiscoverAndRegisterCloudVault?.().catch(() => {});
        syncModelsFromVault();
      }
      const ws = yantraRegistry.getActiveWorkspace();
      if (ws) {
        const localScoped = await loadVaultState(ws.id);
        setVault(localScoped);
        setSelectedAudioId(localScoped.audios[0]?.id || '');
        setTargetMannanId(localScoped.mannans[0]?.id || '');
        if (advanceGate) {
          setEntryGate((prev) => (prev === 'auth' ? 'app' : prev));
        }
        await syncWorkspaceArchive();
      } else {
        if (provider === 'local') {
          const localFallback = await loadVaultState(undefined);
          setVault(localFallback);
          setSelectedAudioId(localFallback.audios[0]?.id || '');
          setTargetMannanId(localFallback.mannans[0]?.id || '');
          if (advanceGate) setEntryGate('app');
        } else {
          resetInMemoryWorkspaceView();
          if (advanceGate) {
            setEntryGate((prev) => (prev === 'auth' ? 'workspace' : prev));
          }
        }
      }
    } catch {
      if (advanceGate) {
        setEntryGate((prev) =>
          prev === 'auth'
            ? yantraRegistry.getActiveWorkspace()
              ? 'app'
              : 'workspace'
            : prev
        );
      }
    } finally {
      hydratingCloudRef.current = false;
    }
  }
  hydrateCloudSessionRef.current = hydrateCloudSession;

  async function syncWorkspaceArchive() {
    try {
      const wsScopeId = getActiveWorkspaceScopeId();
      const local = await loadVaultState(wsScopeId);
      const cloud = await loadWorkspaceArchiveFromCloud(
        local.deletedIds || {},
        local.purgedAudioIds || {}
      );
      const merged = mergeArchiveStates(cloud, local);
      // Preserve any live in-memory dataUrlOrBlobUrl so Web/PWA offline recordings are never wiped on sync
      setVault((prev) => {
        const liveUrlMap = new Map(
          prev.audios
            .filter((a) => Boolean(a.dataUrlOrBlobUrl))
            .map((a) => [a.id, a.dataUrlOrBlobUrl!])
        );
        return {
          ...merged,
          audios: merged.audios.map((a) =>
            !a.dataUrlOrBlobUrl && liveUrlMap.has(a.id)
              ? { ...a, dataUrlOrBlobUrl: liveUrlMap.get(a.id) }
              : a
          )
        };
      });
      await saveVaultState(merged, wsScopeId);

      // Upload any offline-captured tapes that do not yet have a cloudFileId
      const pendingUploads = merged.audios.filter(
        (a) => a.sizeBytes > 0 && !a.cloudFileId && (a.storagePath || a.dataUrlOrBlobUrl)
      );
      if (pendingUploads.length > 0 && !isOfflineMode) {
        void Promise.all(
          pendingUploads.map(async (item) => {
            try {
              const url = await resolveAudioPlaybackUrl(item);
              if (!url) return;
              const blob = await (await fetch(url)).blob();
              const uploaded = await uploadAudioToWorkspaceArchive(item.id, blob, item.title);
              if (!uploaded?.fileId) return;
              setVault((prev) => {
                const updated = pruneVaultStateWithTombstones({
                  ...prev,
                  audios: prev.audios.map((a) =>
                    a.id === item.id
                      ? { ...a, cloudFileId: uploaded.fileId, cloudFileName: uploaded.fileName }
                      : a
                  )
                });
                saveVaultState(updated, wsScopeId).catch(() => {});
                void saveWorkspaceArchiveToCloud(updated).catch(() => {});
                return updated;
              });
            } catch {
              // keep local copy if upload fails
            }
          })
        );
      }
      setSelectedAudioId((prev) =>
        prev && merged.audios.some((a) => a.id === prev) ? prev : merged.audios[0]?.id || ''
      );
      setTargetMannanId((prev) =>
        prev && merged.mannans.some((m) => m.id === prev) ? prev : merged.mannans[0]?.id || ''
      );
      const cloudHadDrift =
        !cloud ||
        (cloud.audios?.length || 0) !== merged.audios.length ||
        (cloud.shrutis?.length || 0) !== merged.shrutis.length ||
        (cloud.smarans?.length || 0) !== merged.smarans.length ||
        (cloud.mannans?.length || 0) !== merged.mannans.length ||
        (cloud.pdfs?.length || 0) !== merged.pdfs.length ||
        Object.keys(cloud.deletedIds || {}).length !== Object.keys(merged.deletedIds || {}).length ||
        Object.keys(cloud.purgedAudioIds || {}).length !== Object.keys(merged.purgedAudioIds || {}).length;
      if (cloudHadDrift && (cloud || merged.audios.length > 0 || Object.keys(merged.deletedIds || {}).length > 0)) {
        void saveWorkspaceArchiveToCloud(merged).catch(() => {});
      }
      if (cloud) {
        setStatusNote(`WORKSPACE ARCHIVE SYNCED (${merged.audios.length} tape(s)).`);
      }
    } catch {
      // keep local archive if offline
    }
  }

  function syncModelsFromVault() {
    setShrutiModelId('');
    setSmaranModelId('');
    setMannanModelId('');
    setRegistryTick((t) => t + 1);
  }

  function handleGracefulLogout() {
    processAbortRef.current?.abort();
    mixAbortRef.current?.abort();
    chatAbortRef.current?.abort();
    setIsVaultModalOpen(false);
    yantraRegistry.lockVault?.();
    yantraAuth.signOut();
    resetInMemoryWorkspaceView();
    setActiveTab('vault');
    setEntryGate('auth');
  }

  // --- 2-SCREEN ENTRY GATE (NO KEY VAULT PASSPHRASE UPFRONT) ---
  if (entryGate === 'auth') {
    return (
      <AuthGatePanel
        auth={yantraAuth}
        appTitle="Saar"
        appSubtitle="SHRUTI · SMARAN · MANNAN"
        brandIcon={<SaarLogoMark size={42} customLogoUrl={customLogoUrl} />}
        onAuthenticated={() => {
          void hydrateCloudSession(true);
        }}
        onContinueOffline={() => {
          void loadVaultState(getActiveWorkspaceScopeId()).then((loaded) => {
            setVault(loaded);
            setSelectedAudioId(loaded.audios[0]?.id || '');
            setTargetMannanId(loaded.mannans[0]?.id || '');
          });
          setEntryGate('app');
        }}
      />
    );
  }

  if (entryGate === 'workspace') {
    return (
      <WorkspaceGatePanel
        auth={yantraAuth}
        vaultManager={yantraRegistry}
        appTitle="Saar"
        appId="saar"
        brandIcon={<SaarLogoMark size={38} customLogoUrl={customLogoUrl} />}
        onWorkspaceReady={() => {
          void hydrateCloudSession();
          setEntryGate('app');
        }}
        onSwitchAccount={handleGracefulLogout}
      />
    );
  }

  function formatTimer(totalSec: number): string {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function cycleRunMode() {
    setRunMode((prev) =>
      prev === 'shruti_only' ? 'shruti_smaran' : prev === 'shruti_smaran' ? 'all_3' : 'shruti_only'
    );
  }

  function knobRotationDeg(): number {
    if (runMode === 'shruti_only') return -42;
    if (runMode === 'shruti_smaran') return 0;
    return 42;
  }

  async function handleStartRecording() {
    try {
      await unlockIosWebAudio();
      await startInAppRecording();
      setRecSeconds(0);
      setRecState('recording');
      setStatusNote(`REC LIVE · ${postureSelection.toUpperCase()} · Capturing audio...`);
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Unable to start recording'}`);
    }
  }

  async function handlePauseResumeRecording() {
    try {
      if (recState === 'recording') {
        await pauseInAppRecording();
        setRecState('paused');
        setStatusNote('REC PAUSED.');
      } else if (recState === 'paused') {
        await resumeInAppRecording();
        setRecState('recording');
        setStatusNote(`REC LIVE · ${postureSelection.toUpperCase()} · Capturing audio...`);
      }
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Pause/resume failed'}`);
    }
  }

  async function handleStopAndSaveRecording() {
    try {
      setStatusNote('ANALYZING & SAVING RECORDING...');
      const initialPosture: PostureMode =
        postureSelection === 'auto' ? 'swayam' : postureSelection;
      const item = await stopAndSaveInAppRecording(initialPosture);
      setRecState('idle');
      setRecSeconds(0);

      let resolvedPosture = initialPosture;
      let detectNote = '';
      if (postureSelection === 'auto') {
        const url = await resolveAudioPlaybackUrl(item);
        if (url) {
          const blob = await (await fetch(url)).blob();
          const detected = await detectPostureFromBlob(blob, item.title);
          resolvedPosture = detected.posture;
          item.posture = resolvedPosture;
          detectNote = ` · Auto-detected ${resolvedPosture.toUpperCase()}`;
        }
      }

      if (isOfflineMode) {
        setOfflineQueuedCount((c) => c + 1);
      }
      const next: SaarVaultState = { ...vault, audios: [item, ...vault.audios] };
      setSelectedAudioId(item.id);
      await persist(
        next,
        `SAVED "${item.title}"${detectNote} — Ready for ${
          runMode === 'shruti_only'
            ? 'Shruti'
            : runMode === 'shruti_smaran'
            ? 'Shruti + Smaran'
            : 'All 3 Stages'
        }.`
      );
      void resolveAudioPlaybackUrl(item)
        .then(async (url) => {
          if (!url) return;
          const blob = await (await fetch(url)).blob();
          const uploaded = await uploadAudioToWorkspaceArchive(item.id, blob, item.title);
          if (!uploaded?.fileId) return;
          setVault((prev) => {
            const updated = pruneVaultStateWithTombstones({
              ...prev,
              audios: prev.audios.map((a) =>
                a.id === item.id
                  ? { ...a, cloudFileId: uploaded.fileId, cloudFileName: uploaded.fileName }
                  : a
              )
            });
            saveVaultState(updated, getActiveWorkspaceScopeId()).catch(() => {});
            void saveWorkspaceArchiveToCloud(updated).catch(() => {});
            return updated;
          });
        })
        .catch(() => {});
    } catch (err) {
      setRecState('idle');
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Failed to save recording'}`);
    }
  }

  async function handleCancelRecording() {
    await cancelInAppRecording();
    setRecState('idle');
    setRecSeconds(0);
    setStatusNote('RECORDING CANCELLED.');
  }

  async function handleSaveSettings() {
    saveEcosystemSyncConfig(ecosystemCfg);
    saveCustomLogoUrl(customLogoUrl);
    const savedCap = saveVaultCapMb(vaultCapMb);
    setVaultCapMb(savedCap);
    setStatusNote(`SAAR SETTINGS SAVED (VAULT CAP: ${savedCap} MB).`);
    setActiveTab('vault');
  }

  async function handlePurgeDistilledAudio() {
    const beforeMap = new Map(vault.audios.map((a) => [a.id, a]));
    const res = await purgeDistilledTapeAudio(vault);
    if (res.purgedCount === 0) {
      setStatusNote('NO DISTILLED AUDIO TO PURGE — All existing text preserved.');
      return;
    }
    const nowIso = new Date().toISOString();
    const nextPurgedAudioIds: Record<string, string> = { ...(vault.purgedAudioIds || {}) };
    const purgedOriginals: AudioRecordItem[] = [];
    for (const afterItem of res.nextVault.audios) {
      const beforeItem = beforeMap.get(afterItem.id);
      if (beforeItem && beforeItem.sizeBytes > 0 && afterItem.sizeBytes === 0) {
        purgedOriginals.push(beforeItem);
        nextPurgedAudioIds[beforeItem.id] = nowIso;
        if (beforeItem.cloudFileId) {
          nextPurgedAudioIds[`cloud:${beforeItem.cloudFileId}`] = nowIso;
        }
      }
    }
    await Promise.all(
      purgedOriginals.map((orig) => deleteAudioFromWorkspaceArchive(orig).catch(() => false))
    );
    await persist(
      { ...res.nextVault, purgedAudioIds: nextPurgedAudioIds },
      `RECLAIMED ${formatBytesCompact(res.freedBytes)} across ${res.purgedCount} distilled tape(s).`
    );
  }

  async function persist(next: SaarVaultState, note?: string) {
    try {
      const wsScopeId = getActiveWorkspaceScopeId();
      const pruned = pruneVaultStateWithTombstones(next);
      setVault(pruned);
      await saveVaultState(pruned, wsScopeId);
      if (!isOfflineMode) {
        await saveWorkspaceArchiveToCloud(pruned).catch(() => {});
      }
      if (note) setStatusNote(note);
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Save failed'}`);
    }
  }

  async function handleClearVault() {
    const wsScopeId = getActiveWorkspaceScopeId();
    const nowIso = new Date().toISOString();
    const nextDeletedIds: Record<string, string> = { ...(vault.deletedIds || {}) };
    for (const a of vault.audios) {
      for (const k of buildAudioTombstoneKeys(a)) nextDeletedIds[k] = nowIso;
    }
    for (const s of vault.shrutis) nextDeletedIds[s.id] = nowIso;
    for (const sm of vault.smarans) nextDeletedIds[sm.id] = nowIso;
    for (const mn of vault.mannans) nextDeletedIds[mn.id] = nowIso;
    for (const p of vault.pdfs) nextDeletedIds[p.id] = nowIso;

    await Promise.all(
      vault.audios.map((a) => deleteAudioFromWorkspaceArchive(a).catch(() => false))
    );
    await clearVaultState(wsScopeId);
    const clearedState: SaarVaultState = {
      ...EMPTY_VAULT_STATE,
      deletedIds: nextDeletedIds,
      purgedAudioIds: {}
    };
    setVault(clearedState);
    await saveVaultState(clearedState, wsScopeId);
    await saveWorkspaceArchiveToCloud(clearedState).catch(() => {});
    setSelectedAudioId('');
    setTargetMannanId('');
    setSelectedShrutiIds([]);
    setSelectedSmaranIds([]);
    setSelectedPdfIds([]);
    setShowPlayer(false);
    setPlaybackUrl(null);
    setStatusNote('VAULT CLEARED & SYNCED.');
  }

  function handleDeleteAudio(audio: AudioRecordItem) {
    setDeleteTargetAudio(audio);
  }

  async function confirmPurgeRawAudioOnly(audio: AudioRecordItem) {
    setDeleteTargetAudio(null);
    if (audio.storagePath) {
      await deleteAudioFileFromDisk(audio.storagePath);
    }
    await deleteAudioFromWorkspaceArchive(audio).catch(() => false);
    const nowIso = new Date().toISOString();
    const nextPurgedAudioIds: Record<string, string> = {
      ...(vault.purgedAudioIds || {}),
      [audio.id]: nowIso
    };
    if (audio.cloudFileId) {
      nextPurgedAudioIds[`cloud:${audio.cloudFileId}`] = nowIso;
    }
    const next: SaarVaultState = {
      ...vault,
      audios: vault.audios.map((a) =>
        a.id === audio.id
          ? {
              ...a,
              sizeBytes: 0,
              storagePath: '',
              cloudFileId: undefined,
              cloudFileName: undefined,
              dataUrlOrBlobUrl: undefined
            }
          : a
      ),
      purgedAudioIds: nextPurgedAudioIds
    };
    await persist(next, `PURGED RAW AUDIO FOR "${audio.title}" (transcripts preserved).`);
  }

  async function confirmDeleteTapeAndOutputs(audio: AudioRecordItem) {
    setDeleteTargetAudio(null);
    if (audio.storagePath) {
      await deleteAudioFileFromDisk(audio.storagePath);
    }
    await deleteAudioFromWorkspaceArchive(audio).catch(() => false);

    const nowIso = new Date().toISOString();
    const removedShrutiIds = vault.shrutis.filter((s) => s.audioId === audio.id).map((s) => s.id);
    const removedSmaranIds = vault.smarans.filter((s) => s.audioId === audio.id).map((s) => s.id);
    const removedTapeMannanIds = vault.mannans
      .filter((m) => (m.kind === 'mannan' || Boolean(m.audioId)) && m.audioId === audio.id)
      .map((m) => m.id);

    const nextDeletedIds: Record<string, string> = { ...(vault.deletedIds || {}) };
    for (const key of buildAudioTombstoneKeys(audio)) {
      nextDeletedIds[key] = nowIso;
    }
    for (const sid of removedShrutiIds) nextDeletedIds[sid] = nowIso;
    for (const smid of removedSmaranIds) nextDeletedIds[smid] = nowIso;
    for (const mnid of removedTapeMannanIds) nextDeletedIds[mnid] = nowIso;

    const next: SaarVaultState = {
      ...vault,
      audios: vault.audios.filter((a) => a.id !== audio.id),
      shrutis: vault.shrutis.filter((s) => s.audioId !== audio.id),
      smarans: vault.smarans.filter((s) => s.audioId !== audio.id),
      mannans: vault.mannans
        .filter((m) => !removedTapeMannanIds.includes(m.id))
        .map((m) => ({
          ...m,
          sourceAudioIds: Array.isArray(m.sourceAudioIds)
            ? m.sourceAudioIds.filter((aid) => aid !== audio.id)
            : []
        })),
      deletedIds: nextDeletedIds
    };
    if (selectedAudioId === audio.id) {
      setSelectedAudioId(next.audios[0]?.id || '');
    }
    setSelectedShrutiIds((prev) => prev.filter((id) => !removedShrutiIds.includes(id)));
    setSelectedSmaranIds((prev) => prev.filter((id) => !removedSmaranIds.includes(id)));
    await persist(next, `DELETED "${audio.title}" AND ALL OUTPUTS FROM WORKSPACE.`);
  }

  async function handleCycleTapePosture(audio: AudioRecordItem) {
    const order: PostureMode[] = ['swayam', 'samwad', 'vyakhya'];
    const nextPosture = order[(order.indexOf(audio.posture) + 1) % order.length];
    const next: SaarVaultState = {
      ...vault,
      audios: vault.audios.map((a) => (a.id === audio.id ? { ...a, posture: nextPosture } : a))
    };
    await persist(next, `POSTURE SET TO ${nextPosture.toUpperCase()} FOR "${audio.title}".`);
  }

  async function handleDeletePdf(pdfId: string) {
    const nowIso = new Date().toISOString();
    const next: SaarVaultState = {
      ...vault,
      pdfs: vault.pdfs.filter((p) => p.id !== pdfId),
      deletedIds: { ...(vault.deletedIds || {}), [pdfId]: nowIso }
    };
    setSelectedPdfIds((prev) => prev.filter((id) => id !== pdfId));
    await persist(next, 'DELETED DOCUMENT FROM WORKSPACE.');
  }

  async function handleSaveManthanSketch(sketch: {
    title: string;
    caption: string;
    dataUrl: string;
  }) {
    setIsSketchModalOpen(false);
    const item: SketchSourceItem = {
      id: `skt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: sketch.title,
      caption: sketch.caption || undefined,
      dataUrl: sketch.dataUrl,
      createdAtIso: new Date().toISOString()
    };
    const next: SaarVaultState = {
      ...vault,
      sketches: [item, ...(vault.sketches || [])]
    };
    setSelectedSketchIds((prev) => [item.id, ...prev]);
    await persist(next, `SAVED SKETCH "${item.title}" TO MANTHAN.`);
  }

  async function handleDeleteSketch(sketchId: string) {
    const nowIso = new Date().toISOString();
    const next: SaarVaultState = {
      ...vault,
      sketches: (vault.sketches || []).filter((sk) => sk.id !== sketchId),
      deletedIds: { ...(vault.deletedIds || {}), [sketchId]: nowIso }
    };
    setSelectedSketchIds((prev) => prev.filter((id) => id !== sketchId));
    await persist(next, 'DELETED SKETCH FROM WORKSPACE.');
  }

  async function handleDeleteMannan(mannanId: string) {
    setOpenMenuId(null);
    const nowIso = new Date().toISOString();
    const next: SaarVaultState = {
      ...vault,
      mannans: vault.mannans.filter((m) => m.id !== mannanId),
      deletedIds: { ...(vault.deletedIds || {}), [mannanId]: nowIso }
    };
    if (targetMannanId === mannanId) {
      setTargetMannanId(next.mannans[0]?.id || '');
    }
    setSelectedMannanIds((prev) => prev.filter((id) => id !== mannanId));
    await persist(next, 'DELETED MANNAN SYNTHESIS FROM WORKSPACE.');
  }

  async function handleBulkDeleteSelectedTapes() {
    const targets = vault.audios.filter((a) => selectedTapeIds.includes(a.id));
    if (targets.length === 0) return;
    if (
      !window.confirm(
        `Delete ${targets.length} selected tape(s) and all linked Shruti/Smaran outputs permanently from this workspace?`
      )
    ) {
      return;
    }

    const nowIso = new Date().toISOString();
    const targetIdSet = new Set(targets.map((a) => a.id));
    const nextDeletedIds: Record<string, string> = { ...(vault.deletedIds || {}) };

    await Promise.all(
      targets.map(async (audio) => {
        if (audio.storagePath) {
          await deleteAudioFileFromDisk(audio.storagePath);
        }
        await deleteAudioFromWorkspaceArchive(audio).catch(() => false);
        for (const k of buildAudioTombstoneKeys(audio)) {
          nextDeletedIds[k] = nowIso;
        }
      })
    );

    const removedShrutiIds = vault.shrutis
      .filter((s) => targetIdSet.has(s.audioId))
      .map((s) => s.id);
    const removedSmaranIds = vault.smarans
      .filter((s) => targetIdSet.has(s.audioId))
      .map((s) => s.id);
    const removedTapeMannanIds = vault.mannans
      .filter((m) => (m.kind === 'mannan' || Boolean(m.audioId)) && Boolean(m.audioId) && targetIdSet.has(m.audioId!))
      .map((m) => m.id);
    for (const id of removedShrutiIds) nextDeletedIds[id] = nowIso;
    for (const id of removedSmaranIds) nextDeletedIds[id] = nowIso;
    for (const id of removedTapeMannanIds) nextDeletedIds[id] = nowIso;

    const next: SaarVaultState = {
      ...vault,
      audios: vault.audios.filter((a) => !targetIdSet.has(a.id)),
      shrutis: vault.shrutis.filter((s) => !targetIdSet.has(s.audioId)),
      smarans: vault.smarans.filter((s) => !targetIdSet.has(s.audioId)),
      mannans: vault.mannans.filter((m) => !removedTapeMannanIds.includes(m.id)),
      deletedIds: nextDeletedIds
    };

    setSelectedTapeIds([]);
    setIsBulkSelectingTapes(false);
    if (targetIdSet.has(selectedAudioId)) {
      setSelectedAudioId(next.audios[0]?.id || '');
    }
    setSelectedShrutiIds((prev) => prev.filter((id) => !removedShrutiIds.includes(id)));
    setSelectedSmaranIds((prev) => prev.filter((id) => !removedSmaranIds.includes(id)));
    await persist(next, `DELETED ${targets.length} TAPE(S) & LINKED OUTPUTS FROM WORKSPACE.`);
  }

  async function handleBulkDeleteManthanSources() {
    const shrCount = selectedShrutiIds.length;
    const smrCount = selectedSmaranIds.length;
    const pdfCount = selectedPdfIds.length;
    const sktCount = selectedSketchIds.length;
    const total = shrCount + smrCount + pdfCount + sktCount;
    if (total === 0) return;
    if (
      !window.confirm(
        `Delete ${total} selected item(s) (${shrCount} Shruti, ${smrCount} Smaran, ${pdfCount} PDF, ${sktCount} Sketch) permanently from this workspace?`
      )
    ) {
      return;
    }

    const nowIso = new Date().toISOString();
    const shrSet = new Set(selectedShrutiIds);
    const smrSet = new Set(selectedSmaranIds);
    const pdfSet = new Set(selectedPdfIds);
    const sktSet = new Set(selectedSketchIds);
    const nextDeletedIds: Record<string, string> = { ...(vault.deletedIds || {}) };
    for (const id of shrSet) nextDeletedIds[id] = nowIso;
    for (const id of smrSet) nextDeletedIds[id] = nowIso;
    for (const id of pdfSet) nextDeletedIds[id] = nowIso;
    for (const id of sktSet) nextDeletedIds[id] = nowIso;

    const next: SaarVaultState = {
      ...vault,
      shrutis: vault.shrutis.filter((s) => !shrSet.has(s.id)),
      smarans: vault.smarans.filter((s) => !smrSet.has(s.id)),
      pdfs: vault.pdfs.filter((p) => !pdfSet.has(p.id)),
      sketches: (vault.sketches || []).filter((sk) => !sktSet.has(sk.id)),
      deletedIds: nextDeletedIds
    };

    setSelectedShrutiIds([]);
    setSelectedSmaranIds([]);
    setSelectedPdfIds([]);
    setSelectedSketchIds([]);
    await persist(next, `DELETED ${total} SELECTED MANTHAN SOURCE(S) FROM WORKSPACE.`);
  }

  async function handleBulkDeleteSelectedMannans() {
    const targetSet = new Set(selectedMannanIds);
    if (targetSet.size === 0) return;
    if (
      !window.confirm(
        `Delete ${targetSet.size} selected Mannan synthesis(es) permanently from this workspace?`
      )
    ) {
      return;
    }

    const nowIso = new Date().toISOString();
    const nextDeletedIds: Record<string, string> = { ...(vault.deletedIds || {}) };
    for (const id of targetSet) nextDeletedIds[id] = nowIso;

    const next: SaarVaultState = {
      ...vault,
      mannans: vault.mannans.filter((m) => !targetSet.has(m.id)),
      deletedIds: nextDeletedIds
    };

    setSelectedMannanIds([]);
    setIsManagingMannans(false);
    if (targetSet.has(targetMannanId)) {
      setTargetMannanId(next.mannans[0]?.id || '');
    }
    await persist(next, `DELETED ${targetSet.size} MANNAN SYNTHESIS(ES) FROM WORKSPACE.`);
  }

  async function handleToggleListen(audio: AudioRecordItem) {
    const hasCloudSource = Boolean(
      audio.cloudFileId || audio.id.startsWith('gdrive_') || audio.id.startsWith('odrive_')
    );
    if (
      audio.sizeBytes === 0 &&
      !audio.storagePath &&
      !audio.dataUrlOrBlobUrl &&
      !hasCloudSource
    ) {
      setStatusNote('Raw audio purged to save Vault space — full text remains in Folio.');
      return;
    }
    if (showPlayer) {
      setShowPlayer(false);
      return;
    }
    await unlockIosWebAudio().catch(() => {});
    const url = await resolveAudioPlaybackUrl(audio);
    if (!url) {
      setStatusNote('Audio file unavailable for playback.');
      return;
    }
    setPlaybackUrl(url);
    setShowPlayer(true);
  }

  async function handleCopyText(label: string, text: string) {
    setOpenMenuId(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setStatusNote(`COPIED ${label.toUpperCase()} TO CLIPBOARD.`);
        return;
      }
    } catch {
      // fall through
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      setStatusNote(
        ok
          ? `COPIED ${label.toUpperCase()} TO CLIPBOARD.`
          : 'Copy unavailable — long-press text to copy.'
      );
    } catch {
      setStatusNote('Copy unavailable — long-press text to copy.');
    }
  }

  async function handleFormattedExport(
    title: string,
    text: string,
    format: ExportFormat,
    meta?: ExportArtifactMeta
  ) {
    setOpenMenuId(null);
    try {
      const msg = await exportArtifactFormatted(title, text, format, meta);
      setStatusNote(msg.toUpperCase());
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Export failed'}`);
    }
  }

  async function handleMindmapExport(
    title: string,
    text: string,
    stage: FolioSheet,
    kind: 'mm' | 'opml' | 'sutramandal'
  ) {
    setOpenMenuId(null);
    try {
      const doc = buildMindmapTree(title, text, stage);
      let msg = '';
      if (kind === 'mm') {
        msg = await saveAndShareMindmapFile(`${title}.mm`, exportFreeMindMm(doc), 'application/xml');
      } else if (kind === 'opml') {
        msg = await saveAndShareMindmapFile(`${title}.opml`, exportOpml(doc), 'text/x-opml');
      } else {
        msg = await saveAndShareMindmapFile(
          `${title}.sutramandal.json`,
          exportSutramandalJson(doc),
          'application/json'
        );
      }
      setStatusNote(msg.toUpperCase());
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Mindmap export failed'}`);
    }
  }

  async function handleRenameAudio(audio: AudioRecordItem) {
    const nextName = window.prompt('Rename recording:', audio.title);
    if (!nextName || !nextName.trim()) return;
    const next: SaarVaultState = {
      ...vault,
      audios: vault.audios.map((a) => (a.id === audio.id ? { ...a, title: nextName.trim() } : a))
    };
    await persist(next, `RENAMED TO "${nextName.trim()}".`);
  }

  async function handleRenameShruti(shruti: ShrutiArtifact) {
    setOpenMenuId(null);
    const nextLabel = window.prompt('Rename Shruti run label:', shruti.engineUsed);
    if (!nextLabel || !nextLabel.trim()) return;
    const next: SaarVaultState = {
      ...vault,
      shrutis: vault.shrutis.map((s) =>
        s.id === shruti.id ? { ...s, engineUsed: nextLabel.trim() } : s
      )
    };
    await persist(next, `RENAMED SHRUTI TO "${nextLabel.trim()}".`);
  }

  async function handleDeleteShruti(shrutiId: string) {
    setOpenMenuId(null);
    const nowIso = new Date().toISOString();
    const next: SaarVaultState = {
      ...vault,
      shrutis: vault.shrutis.filter((s) => s.id !== shrutiId),
      deletedIds: { ...(vault.deletedIds || {}), [shrutiId]: nowIso }
    };
    setSelectedShrutiIds((prev) => prev.filter((id) => id !== shrutiId));
    await persist(next, 'DELETED SHRUTI RUN FROM WORKSPACE.');
  }

  async function handleRenameSmaran(smaran: SmaranArtifact) {
    setOpenMenuId(null);
    const nextTitle = window.prompt('Rename Smaran reflection:', smaran.title);
    if (!nextTitle || !nextTitle.trim()) return;
    const next: SaarVaultState = {
      ...vault,
      smarans: vault.smarans.map((s) =>
        s.id === smaran.id ? { ...s, title: nextTitle.trim() } : s
      )
    };
    await persist(next, `RENAMED SMARAN TO "${nextTitle.trim()}".`);
  }

  async function handleDeleteSmaran(smaranId: string) {
    setOpenMenuId(null);
    const nowIso = new Date().toISOString();
    const next: SaarVaultState = {
      ...vault,
      smarans: vault.smarans.filter((s) => s.id !== smaranId),
      deletedIds: { ...(vault.deletedIds || {}), [smaranId]: nowIso }
    };
    setSelectedSmaranIds((prev) => prev.filter((id) => id !== smaranId));
    await persist(next, 'DELETED SMARAN FROM WORKSPACE.');
  }

  async function handleRenameMannan(mannan: MannanSynthesis) {
    setOpenMenuId(null);
    const nextTitle = window.prompt('Rename Mannan synthesis:', mannan.title);
    if (!nextTitle || !nextTitle.trim()) return;
    const next: SaarVaultState = {
      ...vault,
      mannans: vault.mannans.map((m) =>
        m.id === mannan.id ? { ...m, title: nextTitle.trim() } : m
      )
    };
    await persist(next, `RENAMED MANNAN TO "${nextTitle.trim()}".`);
  }

  function resolveShrutiTranscript(sh: ShrutiArtifact): string {
    const map = (sh as DiarizedShrutiArtifact).speakerMap;
    return applySpeakerMap(sh.transcript, map);
  }

  async function handleRenameSpeaker(shruti: ShrutiArtifact, rawSpeaker: string) {
    const currentMap = { ...((shruti as DiarizedShrutiArtifact).speakerMap || {}) };
    const existingName = currentMap[rawSpeaker] || '';
    const nextName = window.prompt(
      `Assign name for ${rawSpeaker} (leave blank to reset):`,
      existingName
    );
    if (nextName === null) return;
    const trimmed = nextName.trim();
    if (trimmed) {
      currentMap[rawSpeaker] = trimmed;
    } else {
      delete currentMap[rawSpeaker];
    }
    const next: SaarVaultState = {
      ...vault,
      shrutis: vault.shrutis.map((s) =>
        s.id === shruti.id ? ({ ...s, speakerMap: currentMap } as DiarizedShrutiArtifact) : s
      )
    };
    await persist(
      next,
      trimmed
        ? `MAPPED ${rawSpeaker.toUpperCase()} → ${trimmed.toUpperCase()}.`
        : `RESET ${rawSpeaker.toUpperCase()}.`
    );
  }

  async function runSmaranViaModel(
    shrutiText: string,
    audio: AudioRecordItem,
    shrutiId: string,
    signal?: AbortSignal
  ): Promise<SmaranArtifact> {
    const model = yantraRegistry.getModel(activeSmaranModelId);
    if (!model) {
      throw new Error('No keyed Smaran model available. Open Keys to select a model and enter its API key.');
    }
    const systemPrompt = `You are Saar Smaran. Write strictly in clear, natural English regardless of the language or script of the input transcript. Distill this ${audio.posture.toUpperCase()} transcript into a structured reflection with key takeaways, decisions, and open questions. Preserve names, technical terms, and nuance accurately.`;
    const result = await runSaarGenerateWithMeta(
      model.id,
      systemPrompt,
      shrutiText,
      signal,
      (meta: ModelExecutionMeta) => {
        if (meta.displayLabel) setLastResolvedLcdLabel(meta.displayLabel);
      }
    );
    const displayLabel = result.meta.displayLabel || model.id;
    setLastResolvedLcdLabel(displayLabel);
    const titleSuffix = result.meta.isOpenRouter ? displayLabel : model.label;
    return {
      id: `smr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      audioId: audio.id,
      shrutiId,
      posture: audio.posture,
      title: `${audio.title} · ${titleSuffix}`,
      summary: result.text,
      requestedModelId: result.meta.requestedModelId,
      resolvedModel: result.meta.resolvedModel,
      isOpenRouter: result.meta.isOpenRouter,
      modelDisplayLabel: displayLabel,
      createdAtIso: new Date().toISOString(),
      createdAt: new Date().toISOString()
    } as unknown as SmaranArtifact;
  }

  async function handleRunSmaranFromShruti(shruti: ShrutiArtifact, audio: AudioRecordItem) {
    setOpenMenuId(null);
    if (isProcessing) return;
    if (!yantraRegistry.isVaultUnlocked()) {
      openKeyVaultUnlockPrompt('Unlock your Ecosystem Key Vault to run Smaran reflection.');
      return;
    }
    if (!activeSmaranModelId) {
      setStatusNote('Error: No keyed Smaran model available. Open Keys to select a model and add its API key.');
      return;
    }

    const controller = new AbortController();
    processAbortRef.current = controller;
    setIsProcessing(true);
    try {
      setStatusNote(`SMARAN: Structuring via ${yantraRegistry.getModel(activeSmaranModelId)?.label || 'Model'}...`);
      const smaran = await runSmaranViaModel(
        resolveShrutiTranscript(shruti),
        audio,
        shruti.id,
        controller.signal
      );
      if (controller.signal.aborted) return;
      const next: SaarVaultState = {
        ...vault,
        smarans: [smaran, ...vault.smarans]
      };
      setActiveSheet('smaran');
      await persist(next, `CREATED SMARAN FROM "${shruti.engineUsed}".`);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        setStatusNote('SMARAN STOPPED BY USER.');
      } else {
        setStatusNote(`Error: ${err instanceof Error ? err.message : 'Smaran failed'}`);
      }
    } finally {
      if (processAbortRef.current === controller) {
        processAbortRef.current = null;
      }
      setIsProcessing(false);
    }
  }

  function addSimulatedClip(clipId: string) {
    const fallbackPosture: PostureMode =
      postureSelection === 'auto' ? 'swayam' : postureSelection;
    const rec = mockSource.importClipAsAudioRecord(clipId, fallbackPosture);
    if (!rec) return;
    const next: SaarVaultState = { ...vault, audios: [rec, ...vault.audios] };
    setSelectedAudioId(rec.id);
    persist(next, `IMPORTED KSHAN CLIP: ${rec.title}`);
  }

  async function ingestVerifiedAudioFile(
    file: File,
    explicitPosture?: PostureMode,
    kshanClipId?: string
  ): Promise<boolean> {
    if (vaultRag.usedBytes + file.size > vaultRag.limitBytes) {
      setStatusNote(
        `Error: Vault storage cap (${vaultCapMb} MB) reached. Purge distilled audio in Keys first.`
      );
      return false;
    }

    const guard = await validateAudioFile(file);
    if (!guard.ok) {
      setStatusNote(`Error: ${guard.reason || 'Audio file rejected.'}`);
      return false;
    }

    let resolvedPosture: PostureMode;
    let detectLabel = '';
    if (explicitPosture) {
      resolvedPosture = explicitPosture;
      detectLabel = resolvedPosture.toUpperCase();
    } else if (postureSelection === 'auto') {
      const detected = await detectPostureFromBlob(file, file.name);
      resolvedPosture = detected.posture;
      detectLabel = `AUTO → ${resolvedPosture.toUpperCase()}`;
    } else {
      resolvedPosture = postureSelection;
      detectLabel = resolvedPosture.toUpperCase();
    }

    const item = await ingestUploadedAudioFile(file, {
      posture: resolvedPosture,
      sourceKind: 'upload'
    });
    if (kshanClipId) {
      item.id = `aud_${kshanClipId}_${Date.now()}`;
    }

    setVault((prev) => {
      const next: SaarVaultState = pruneVaultStateWithTombstones({
        ...prev,
        audios: [item, ...prev.audios]
      });
      saveVaultState(next, getActiveWorkspaceScopeId()).catch(() => {});
      void saveWorkspaceArchiveToCloud(next).catch(() => {});
      return next;
    });
    void uploadAudioToWorkspaceArchive(item.id, file, file.name)
      .then((uploaded) => {
        if (!uploaded?.fileId) return;
        setVault((prev) => {
          const updated: SaarVaultState = pruneVaultStateWithTombstones({
            ...prev,
            audios: prev.audios.map((a) =>
              a.id === item.id
                ? { ...a, cloudFileId: uploaded.fileId, cloudFileName: uploaded.fileName }
                : a
            )
          });
          saveVaultState(updated, getActiveWorkspaceScopeId()).catch(() => {});
          void saveWorkspaceArchiveToCloud(updated).catch(() => {});
          return updated;
        });
      })
      .catch(() => {});
    if (isOfflineMode) {
      setOfflineQueuedCount((c) => c + 1);
    }
    setSelectedAudioId(item.id);
    setActiveTab('vault');
    setStatusNote(
      isOfflineMode
        ? `IMPORTED "${item.title}" [${detectLabel}] — Queued locally (Airplane Mode).`
        : `IMPORTED "${item.title}" [${detectLabel}] — Voice verified.`
    );
    return true;
  }

  async function onAudioUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setStatusNote(`VALIDATING & DETECTING POSTURE FOR "${file.name}"...`);
      await ingestVerifiedAudioFile(file);
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Upload failed safely'}`);
    }
  }

  async function onPdfUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setStatusNote(`EXTRACTING TEXT FROM "${file.name}"...`);
      const pdf = await ingestPdfOrTextFile(file);
      const charCount = pdf.extractedText.trim().length;
      const next: SaarVaultState = { ...vault, pdfs: [pdf, ...vault.pdfs] };
      await persist(
        next,
        charCount > 0
          ? `ADDED "${pdf.fileName}" (${charCount.toLocaleString()} chars extracted).`
          : `Error: "${pdf.fileName}" extracted 0 characters.`
      );
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Failed to read document'}`);
    }
  }

  function handleChangeProcessingGoal(nextGoal: RoutingGoal) {
    setIsDeckModelPinned(false);
    setProcessingGoal(nextGoal);
    saveSaarProcessingGoal(nextGoal);
  }

  function handleToggleSkipShruti(nextVal: boolean) {
    setSkipShrutiForSmaran(nextVal);
    try {
      window.localStorage.setItem(SKIP_SHRUTI_PREF_KEY, nextVal ? '1' : '0');
    } catch {
      // ignore
    }
  }

  function formatCompactPlanEstimate(planResult: CapabilityPlanResult | null): string {
    if (!planResult || planResult.plans.length === 0) return '';
    const chosen =
      planResult.plans.find((p) => p.id === planResult.selectedPlanId) || planResult.plans[0];
    if (!chosen) return '';
    const modelRoute = chosen.steps.map((s) => s.modelId).join(' → ');
    const costPart =
      chosen.pricingConfidence === 'free'
        ? 'Free'
        : typeof chosen.estimatedCostUsd === 'number'
        ? `~$${chosen.estimatedCostUsd.toFixed(4)}`
        : 'Est. unlisted';
    const notePart =
      chosen.strategy === 'cached_text_shortcut'
        ? ' · Cached Shruti'
        : chosen.skipsShruti
        ? ' · Direct'
        : chosen.hops === 1
        ? ' · 1-pass'
        : ' · 2-pass';
    return `${modelRoute} · ~${chosen.estimatedLatencySec}s · ${costPart}${notePart}`;
  }

  async function executeRambleCapture(
    audio: AudioRecordItem,
    goalOverride?: RoutingGoal,
    planIdOverride?: string
  ) {
    const goalToUse = goalOverride || processingGoal;
    const controller = new AbortController();
    processAbortRef.current = controller;
    setIsProcessing(true);
    try {
      const { signal } = controller;
      setStatusNote(
        `RAMBLE (${goalToUse === 'cheapest' ? 'Economy' : goalToUse === 'fastest' ? 'Fast' : 'Studio'}): Polishing directly from audio...`
      );
      const strictPin =
        isDeckModelPinned ||
        (Boolean(activeSmaranModelId) && activeSmaranModelId.toLowerCase().includes('openrouter'));
      const res = await runSaarRambleCapture({
        audio,
        goal: goalToUse,
        mode: 'polished_only',
        planId: planIdOverride,
        languageHint,
        offlineMode: isOfflineMode,
        whisperSize: whisperModel,
        preferredModelId: activeShrutiModelId || undefined,
        preferredLlmModelId: activeSmaranModelId || undefined,
        strictPreferredModel: strictPin,
        signal,
        onProgress: (msg) => {
          if (!signal.aborted) setStatusNote(msg);
        }
      });
      if (signal.aborted) return;

      const displayLabel = res.displayLabel || res.resolvedModelId;
      setLastResolvedLcdLabel(displayLabel);

      const polishedEntry: ArtifactPolishedEntry = {
        text: res.data.polishedText,
        requestedModelId: res.resolvedModelId,
        resolvedModel: res.resolvedModelId,
        isOpenRouter: res.isAggregator,
        modelDisplayLabel: displayLabel,
        createdAtIso: new Date().toISOString()
      };

      const shrutiItem: DiarizedShrutiArtifact = {
        id: `shr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        audioId: audio.id,
        tier: res.wireProtocol === 'local_onnx' ? 1 : 2,
        engineUsed: `Ramble 1-Pass · ${displayLabel}`,
        requestedModelId: res.resolvedModelId,
        resolvedModel: res.resolvedModelId,
        isOpenRouter: res.isAggregator,
        modelDisplayLabel: displayLabel,
        languageHint: languageHint || 'auto',
        transcript: res.data.rawText || res.data.polishedText,
        polished: polishedEntry,
        createdAtIso: new Date().toISOString(),
        speakerMap: {}
      };

      const nextVault: SaarVaultState = {
        ...vault,
        shrutis: [shrutiItem, ...vault.shrutis]
      };
      setActiveLangViewByArtifact((prev) => ({ ...prev, [shrutiItem.id]: 'polished' }));
      setActiveSheet('shruti');
      const costTag =
        typeof res.actualCostUsd === 'number' ? ` · $${res.actualCostUsd.toFixed(5)}` : '';
      await persist(
        nextVault,
        `RAMBLE DONE (${res.data.hopsExecuted}-pass) via ${displayLabel}${costTag}.`
      );
      setRegistryTick((t) => t + 1);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        setStatusNote('RAMBLE STOPPED BY USER.');
      } else {
        setStatusNote(`Error: ${err instanceof Error ? err.message : 'Ramble capture failed'}`);
      }
    } finally {
      if (processAbortRef.current === controller) {
        processAbortRef.current = null;
      }
      setIsProcessing(false);
    }
  }

  async function handleRunRambleCapture(skipConfirm = false) {
    const audio = vault.audios.find((a) => a.id === selectedAudioId);
    if (!audio || isProcessing) return;
    if (!isOfflineMode && !yantraRegistry.isVaultUnlocked()) {
      openKeyVaultUnlockPrompt('Unlock your Key Vault to run 1-pass Ramble Polish.');
      return;
    }

    try {
      const strictPin =
        isDeckModelPinned ||
        (Boolean(activeSmaranModelId) && activeSmaranModelId.toLowerCase().includes('openrouter'));
      const plan = await planSaarAudioCapability({
        task: 'ramble',
        audio,
        goal: processingGoal,
        includeRawTranscript: false,
        offlineMode: isOfflineMode,
        preferredModelId: activeShrutiModelId || undefined,
        preferredLlmModelId: activeSmaranModelId || undefined,
        strictPreferredModel: strictPin
      });
      const chosen =
        plan.plans.find((p) => p.id === plan.selectedPlanId) || plan.plans[0];
      if (
        !skipConfirm &&
        chosen &&
        typeof chosen.estimatedCostUsd === 'number' &&
        chosen.estimatedCostUsd >= HEAVY_JOB_COST_THRESHOLD_USD
      ) {
        setPendingHeavyRun({ kind: 'ramble', audio, plan });
        return;
      }
    } catch {
      // proceed directly if pre-flight estimator throws
    }

    await executeRambleCapture(audio);
  }

  async function executeDirectSmaran(
    audio: AudioRecordItem,
    goalOverride?: RoutingGoal,
    planIdOverride?: string
  ) {
    const goalToUse = goalOverride || processingGoal;
    const existingShruti = vault.shrutis.find((s) => s.audioId === audio.id);
    const cachedTranscript = existingShruti ? resolveShrutiTranscript(existingShruti) : undefined;
    const controller = new AbortController();
    processAbortRef.current = controller;
    setIsProcessing(true);
    try {
      const { signal } = controller;
      setStatusNote(
        cachedTranscript
          ? 'SMARAN: Summarizing from cached Shruti (0 audio upload)...'
          : skipShrutiForSmaran
          ? 'SMARAN: Summarizing directly from audio (skipping Shruti)...'
          : 'SMARAN: Transcribing & summarizing audio...'
      );
      const strictPin =
        isDeckModelPinned ||
        (Boolean(activeSmaranModelId) && activeSmaranModelId.toLowerCase().includes('openrouter'));
      const res = await runSaarDirectSmaran({
        audio,
        goal: goalToUse,
        cachedTranscript,
        includeShruti: !skipShrutiForSmaran && !cachedTranscript,
        planId: planIdOverride,
        languageHint,
        offlineMode: isOfflineMode,
        preferredModelId: activeShrutiModelId || undefined,
        preferredLlmModelId: activeSmaranModelId || undefined,
        strictPreferredModel: strictPin,
        signal,
        onProgress: (msg) => {
          if (!signal.aborted) setStatusNote(msg);
        }
      });
      if (signal.aborted) return;

      const displayLabel = res.displayLabel || res.resolvedModelId;
      setLastResolvedLcdLabel(displayLabel);

      let nextShrutis = vault.shrutis;
      let linkedShrutiId = existingShruti?.id || '';

      if (!existingShruti && res.data.shrutiText && !res.data.skippedShruti) {
        const createdShruti: DiarizedShrutiArtifact = {
          id: `shr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          audioId: audio.id,
          tier: 2,
          engineUsed: displayLabel,
          requestedModelId: res.resolvedModelId,
          resolvedModel: res.resolvedModelId,
          isOpenRouter: res.isAggregator,
          modelDisplayLabel: displayLabel,
          languageHint: languageHint || 'auto',
          transcript: res.data.shrutiText,
          createdAtIso: new Date().toISOString(),
          speakerMap: {}
        };
        linkedShrutiId = createdShruti.id;
        nextShrutis = [createdShruti, ...vault.shrutis];
      }

      const smaranItem = {
        id: `smr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        audioId: audio.id,
        shrutiId: linkedShrutiId,
        posture: audio.posture,
        title: `${audio.title} · ${displayLabel}`,
        summary: res.data.summaryMarkdown,
        requestedModelId: res.resolvedModelId,
        resolvedModel: res.resolvedModelId,
        isOpenRouter: res.isAggregator,
        modelDisplayLabel: displayLabel,
        createdAtIso: new Date().toISOString(),
        createdAt: new Date().toISOString()
      } as unknown as SmaranArtifact;

      const nextVault: SaarVaultState = {
        ...vault,
        shrutis: nextShrutis,
        smarans: [smaranItem, ...vault.smarans]
      };
      setActiveSheet('smaran');
      const costTag =
        typeof res.actualCostUsd === 'number' ? ` · $${res.actualCostUsd.toFixed(5)}` : '';
      const routeTag = res.data.usedCachedTranscript
        ? 'cached Shruti'
        : res.data.skippedShruti
        ? '1-pass · skipped Shruti'
        : `${res.data.hopsExecuted}-pass`;
      await persist(
        nextVault,
        `SMARAN DONE (${routeTag}) via ${displayLabel}${costTag}.`
      );
      setRegistryTick((t) => t + 1);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        setStatusNote('SMARAN STOPPED BY USER.');
      } else {
        setStatusNote(`Error: ${err instanceof Error ? err.message : 'Direct Smaran failed'}`);
      }
    } finally {
      if (processAbortRef.current === controller) {
        processAbortRef.current = null;
      }
      setIsProcessing(false);
    }
  }

  async function handleRunDirectSmaran(skipConfirm = false) {
    const audio = vault.audios.find((a) => a.id === selectedAudioId);
    if (!audio || isProcessing) return;
    if (isOfflineMode) {
      setStatusNote(
        'AIRPLANE MODE: Cloud models are paused offline. Tap "Go Online & Sync" to run Smaran.'
      );
      return;
    }
    if (!yantraRegistry.isVaultUnlocked()) {
      openKeyVaultUnlockPrompt('Unlock your Key Vault to run Direct Smaran.');
      return;
    }

    const existingShruti = vault.shrutis.find((s) => s.audioId === audio.id);
    const cachedTranscript = existingShruti ? resolveShrutiTranscript(existingShruti) : undefined;

    try {
      const strictPin =
        isDeckModelPinned ||
        (Boolean(activeSmaranModelId) && activeSmaranModelId.toLowerCase().includes('openrouter'));
      const plan = await planSaarAudioCapability({
        task: 'smaran',
        audio,
        goal: processingGoal,
        cachedTranscript,
        includeRawTranscript: !skipShrutiForSmaran && !cachedTranscript,
        offlineMode: false,
        preferredModelId: activeShrutiModelId || undefined,
        preferredLlmModelId: activeSmaranModelId || undefined,
        strictPreferredModel: strictPin
      });
      const chosen =
        plan.plans.find((p) => p.id === plan.selectedPlanId) || plan.plans[0];
      if (
        !skipConfirm &&
        chosen &&
        typeof chosen.estimatedCostUsd === 'number' &&
        chosen.estimatedCostUsd >= HEAVY_JOB_COST_THRESHOLD_USD
      ) {
        setPendingHeavyRun({ kind: 'smaran_direct', audio, plan });
        return;
      }
    } catch {
      // fall through to execution
    }

    await executeDirectSmaran(audio);
  }

  async function processSelectedAudio() {
    const audio = vault.audios.find((a) => a.id === selectedAudioId);
    if (!audio || isProcessing) return;

    // CaaS Direct Smaran: when user asks for Smaran directly and skipShrutiForSmaran is ON,
    // bypass intermediate Shruti completely (or reuse cached Shruti with 0 audio upload).
    if (runMode === 'shruti_smaran' && skipShrutiForSmaran && !isOfflineMode) {
      await handleRunDirectSmaran(false);
      return;
    }

    const existingShruti = vault.shrutis.find((s) => s.audioId === audio.id);
    const existingSmaran = vault.smarans.find((s) => s.audioId === audio.id);
    const needsShrutiRun = runMode === 'shruti_only' || !existingShruti;
    const needsSmaranRun =
      runMode === 'shruti_smaran' || (runMode === 'all_3' && !existingSmaran);
    const needsMannanRun = runMode === 'all_3';

    const shrutiModel = yantraRegistry.getModel(activeShrutiModelId);
    const pureLocalShrutiOnly =
      runMode === 'shruti_only' && shrutiModel?.protocol === 'local';

    // Block cloud stages when Airplane / Offline Mode is active
    if (isOfflineMode && !pureLocalShrutiOnly) {
      setStatusNote(
        'AIRPLANE MODE: Cloud models are paused offline. Tap "Go Online & Sync" to run cloud stages.'
      );
      return;
    }

    // Prompt Key Vault unlock upfront before running any cloud stage in the pipeline
    if (!yantraRegistry.isVaultUnlocked() && !pureLocalShrutiOnly) {
      openKeyVaultUnlockPrompt(
        'Unlock your Ecosystem Key Vault to run cloud AI stages on this tape.'
      );
      return;
    }

    if (needsShrutiRun) {
      if (!shrutiModel) {
        setStatusNote('Error: No keyed Shruti model available. Open Keys to select a model and enter its API key.');
        return;
      }
      const shrCheck = yantraRegistry.isModelRunnable(shrutiModel.id);
      if (!shrCheck.ok) {
        setStatusNote(`Error: ${shrCheck.message || 'Shruti model is missing its API key.'}`);
        return;
      }
    }

    if (needsSmaranRun) {
      const smCheck = yantraRegistry.isModelRunnable(activeSmaranModelId);
      if (!smCheck.ok) {
        setStatusNote(`Error: ${smCheck.message || 'No keyed Smaran model available in Keys.'}`);
        return;
      }
    }

    if (needsMannanRun) {
      const mnCheck = yantraRegistry.isModelRunnable(activeMannanModelId);
      if (!mnCheck.ok) {
        setStatusNote(`Error: ${mnCheck.message || 'No keyed Mannan model available in Keys.'}`);
        return;
      }
    }

    const controller = new AbortController();
    processAbortRef.current = controller;
    setIsProcessing(true);
    try {
      const { signal } = controller;
      let shruti: ShrutiArtifact;
      let afterShruti: SaarVaultState = vault;

      if (!needsShrutiRun && existingShruti) {
        shruti = existingShruti;
      } else {
        if (shrutiModel!.protocol === 'local') {
          const enableDiarization =
            audio.posture === 'samwad' || (audio.posture === 'vyakhya' && vyakhyaDiarize);
          shruti = await raceWithAbort(
            runShruti(audio, {
              tier: 1,
              family: 'local_llama',
              apiKey: '',
              languageHint,
              whisperModel,
              enableDiarization,
              signal,
              onProgress: (msg) => {
                if (!signal.aborted) setStatusNote(msg);
              }
            }),
            signal
          );
        } else {
          const enableDiarization =
            audio.posture === 'samwad' || (audio.posture === 'vyakhya' && vyakhyaDiarize);
          const labId = shrutiModel!.labId || shrutiModel!.provider;
          const apiKey =
            yantraRegistry.getProviderKey(labId) || yantraRegistry.getProviderKey(shrutiModel!.provider);
          const endpointSpec =
            yantraRegistry.getProviderEndpointConfig?.(labId) ||
            yantraRegistry.getProviderEndpointConfig?.(shrutiModel!.provider);
          const resolvedModelId =
            shrutiModel!.id.toLowerCase() === 'saaras' || shrutiModel!.id.toLowerCase() === 'saarika'
              ? 'saaras:v4'
              : shrutiModel!.id;

          shruti = await raceWithAbort(
            runShruti(audio, {
              tier: 2,
              family: (labId as unknown as 'sarvam' | 'google' | 'local_llama') || 'sarvam',
              modelId: resolvedModelId,
              baseUrl: endpointSpec?.baseUrl,
              authHeader: endpointSpec?.authHeader,
              authPrefix: endpointSpec?.authPrefix,
              apiKey,
              languageHint,
              enableDiarization,
              signal,
              onProgress: (msg) => {
                if (!signal.aborted) setStatusNote(msg);
              }
            }),
            signal
          );
        }

        if (signal.aborted) return;

        if (shruti.modelDisplayLabel) {
          setLastResolvedLcdLabel(shruti.modelDisplayLabel);
        }
        recordSaarShrutiLedgerEntry({
          providerId:
            shrutiModel!.protocol === 'local'
              ? 'local'
              : shrutiModel!.labId || shrutiModel!.provider,
          modelId: shruti.resolvedModel || shrutiModel!.id,
          audio,
          transcriptText: shruti.transcript
        });
        afterShruti = {
          ...vault,
          shrutis: [shruti, ...vault.shrutis]
        };
        setActiveSheet('shruti');
        await persist(
          afterShruti,
          `SHRUTI DONE via ${shruti.modelDisplayLabel || shruti.engineUsed}.`
        );
      }

      if (signal.aborted) return;

      let nextSmarans = afterShruti.smarans;
      let nextMannans = afterShruti.mannans;

      if (runMode === 'shruti_smaran' || runMode === 'all_3') {
        const afterExistingSmaran = afterShruti.smarans.find((s) => s.audioId === audio.id);
        const smModel = yantraRegistry.getModel(activeSmaranModelId);
        let smaran: SmaranArtifact;

        if (runMode === 'all_3' && afterExistingSmaran) {
          smaran = afterExistingSmaran;
        } else {
          setStatusNote(`SMARAN: Structuring via ${smModel?.label || 'Model'}...`);
          smaran = await runSmaranViaModel(resolveShrutiTranscript(shruti), audio, shruti.id, signal);
          if (signal.aborted) return;
          nextSmarans = [smaran, ...afterShruti.smarans];
        }

        let completedEngineLabel =
          (smaran.isOpenRouter ? smaran.modelDisplayLabel : undefined) ||
          smModel?.label ||
          shruti.modelDisplayLabel ||
          shruti.engineUsed;

        if (runMode === 'all_3') {
          if (signal.aborted) return;
          const mnModel = yantraRegistry.getModel(activeMannanModelId);
          if (!mnModel) throw new Error('Select a keyed Mannan model first.');
          setStatusNote(`MANNAN: Synthesizing via ${mnModel.label}...`);
          const mannanRes = await runSaarGenerateWithMeta(
            mnModel.id,
            'You are Saar Mannan. Write strictly in clear, natural English. Synthesize this reflection into a concise, high-signal executive digest in clean Markdown.',
            smaran.summary,
            signal,
            (meta: ModelExecutionMeta) => {
              if (meta.displayLabel) setLastResolvedLcdLabel(meta.displayLabel);
            }
          );
          if (signal.aborted) return;
          const mnDisplayLabel = mannanRes.meta.displayLabel || mnModel.id;
          setLastResolvedLcdLabel(mnDisplayLabel);
          const mnTitleSuffix = mannanRes.meta.isOpenRouter ? mnDisplayLabel : mnModel.label;
          const mannan = {
            id: `mnn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: 'mannan',
            audioId: audio.id,
            shrutiId: shruti.id,
            smaranId: smaran.id,
            title: `${audio.title} · ${mnTitleSuffix}`,
            bodyMarkdown: mannanRes.text,
            sourceAudioIds: [audio.id],
            sourceSmaranIds: [smaran.id],
            sourcePdfIds: [],
            requestedModelId: mannanRes.meta.requestedModelId,
            resolvedModel: mannanRes.meta.resolvedModel,
            isOpenRouter: mannanRes.meta.isOpenRouter,
            modelDisplayLabel: mnDisplayLabel,
            updatedAtIso: new Date().toISOString(),
            createdAt: new Date().toISOString()
          } as unknown as MannanSynthesis;
          nextMannans = [mannan, ...afterShruti.mannans];
          setTargetMannanId(mannan.id);
          completedEngineLabel = mnTitleSuffix;
        }

        if (signal.aborted) return;
        const finalVault: SaarVaultState = {
          ...afterShruti,
          smarans: nextSmarans,
          mannans: nextMannans
        };
        setActiveSheet(runMode === 'all_3' ? 'mannan' : 'smaran');
        await persist(
          finalVault,
          `${runMode === 'all_3' ? 'MANNAN' : 'SMARAN'} DONE · "${audio.title}" via ${completedEngineLabel}.`
        );
      }
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        setStatusNote('PROCESS STOPPED BY USER.');
      } else {
        setStatusNote(`Error: ${err instanceof Error ? err.message : 'Processing failed'}`);
      }
    } finally {
      if (processAbortRef.current === controller) {
        processAbortRef.current = null;
      }
      setIsProcessing(false);
    }
  }

  async function runManthanMix() {
    if (isMixing) return;
    const chosenShrutis = vault.shrutis
      .filter((s) => selectedShrutiIds.includes(s.id))
      .map((s) => ({ ...s, transcript: resolveShrutiTranscript(s) }));
    const chosenSmarans = vault.smarans.filter((s) => selectedSmaranIds.includes(s.id));
    const chosenPdfs = vault.pdfs.filter((p) => selectedPdfIds.includes(p.id));
    const chosenSketches = (vault.sketches || []).filter((sk) => selectedSketchIds.includes(sk.id));

    if (chosenShrutis.length + chosenSmarans.length + chosenPdfs.length + chosenSketches.length === 0) {
      setStatusNote('Error: Select at least one Shruti, Smaran, Document, or Sketch to churn.');
      return;
    }

    if (!yantraRegistry.isVaultUnlocked()) {
      openKeyVaultUnlockPrompt('Unlock your Ecosystem Key Vault to churn a Manthan synthesis.');
      return;
    }

    const mnModel = yantraRegistry.getModel(activeMannanModelId);
    const mnCheck = yantraRegistry.isModelRunnable(activeMannanModelId);
    if (!mnModel || !mnCheck.ok) {
      setStatusNote(`Error: ${mnCheck.message || 'Select a keyed Mannan model in Keys first.'}`);
      return;
    }

    const existing = vault.mannans.find((m) => m.id === targetMannanId);
    const controller = new AbortController();
    mixAbortRef.current = controller;
    setIsMixing(true);
    try {
      setStatusNote(
        `MANTHAN (${mnModel.label}): ${
          mixMode === 'existing' && existing ? 'Merging into' : 'Churning'
        } ${chosenShrutis.length} Shruti · ${chosenSmarans.length} Smaran · ${
          chosenPdfs.length
        } PDF...`
      );

      const parts: string[] = [];
      if (mixMode === 'existing' && existing) {
        parts.push(`=== EXISTING MANNAN (${existing.title}) ===\n${existing.bodyMarkdown}`);
      }
      chosenShrutis.forEach((s) => parts.push(`=== SHRUTI (${s.engineUsed}) ===\n${s.transcript}`));
      chosenSmarans.forEach((s) => parts.push(`=== SMARAN (${s.title}) ===\n${s.summary}`));
      chosenPdfs.forEach((p) => parts.push(`=== DOCUMENT (${p.fileName}) ===\n${p.extractedText}`));
      chosenSketches.forEach((sk) =>
        parts.push(
          `=== SKETCH DIAGRAM (${sk.title}) ===\n${
            sk.caption || '(Hand-drawn visual sketch attached by user for this synthesis.)'
          }`
        )
      );

      const manthanRes = await runSaarGenerateWithMeta(
        mnModel.id,
        'You are Saar Manthan. Write strictly in clear, natural English regardless of the language of any source transcript. Churn and synthesize all provided transcripts, reflections, and documents into one cohesive, deeply structured Markdown synthesis with themes, contradictions, insights, and next actions.',
        parts.join('\n\n'),
        controller.signal,
        (meta: ModelExecutionMeta) => {
          if (meta.displayLabel) setLastManthanLcdLabel(meta.displayLabel);
        }
      );
      if (controller.signal.aborted) return;

      const mnDisplayLabel = manthanRes.meta.displayLabel || mnModel.id;
      setLastManthanLcdLabel(mnDisplayLabel);
      const mnLabelForTitle = manthanRes.meta.isOpenRouter ? mnDisplayLabel : mnModel.label;

      const sourceAudioIds = Array.from(
        new Set([
          ...(mixMode === 'existing' && existing ? existing.sourceAudioIds : []),
          ...chosenShrutis.map((s) => s.audioId),
          ...chosenSmarans.map((s) => s.audioId)
        ])
      );
      const sourceSmaranIds = Array.from(
        new Set([
          ...(mixMode === 'existing' && existing && Array.isArray(existing.sourceSmaranIds)
            ? existing.sourceSmaranIds
            : []),
          ...chosenSmarans.map((s) => s.id)
        ])
      );
      const sourcePdfIds = Array.from(
        new Set([
          ...(mixMode === 'existing' && existing && Array.isArray(existing.sourcePdfIds)
            ? existing.sourcePdfIds
            : []),
          ...chosenPdfs.map((p) => p.id)
        ])
      );

      const mixed = {
        id:
          mixMode === 'existing' && existing
            ? existing.id
            : `mnn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'manthan',
        title:
          mixMode === 'existing' && existing
            ? existing.title
            : `Manthan · ${mnLabelForTitle} · ${new Date().toLocaleDateString()}`,
        bodyMarkdown: manthanRes.text,
        sourceAudioIds,
        sourceSmaranIds,
        sourcePdfIds,
        sourceSketchIds: Array.from(
          new Set([
            ...(mixMode === 'existing' && existing && Array.isArray(existing.sourceSketchIds)
              ? existing.sourceSketchIds
              : []),
            ...chosenSketches.map((sk) => sk.id)
          ])
        ),
        requestedModelId: manthanRes.meta.requestedModelId,
        resolvedModel: manthanRes.meta.resolvedModel,
        isOpenRouter: manthanRes.meta.isOpenRouter,
        modelDisplayLabel: mnDisplayLabel,
        updatedAtIso: new Date().toISOString(),
        createdAt: new Date().toISOString()
      } as unknown as MannanSynthesis;

      const nextMannans =
        mixMode === 'existing' && existing
          ? vault.mannans.map((m) => (m.id === existing.id ? mixed : m))
          : [mixed, ...vault.mannans];

      setTargetMannanId(mixed.id);
      await persist(
        { ...vault, mannans: nextMannans },
        `${mixMode === 'existing' && existing ? 'MERGED' : 'CREATED'} MANNAN: ${mixed.title}`
      );
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        setStatusNote('MANTHAN STOPPED BY USER.');
      } else {
        setStatusNote(`Error: ${err instanceof Error ? err.message : 'Manthan synthesis failed'}`);
      }
    } finally {
      if (mixAbortRef.current === controller) {
        mixAbortRef.current = null;
      }
      setIsMixing(false);
    }
  }

  // --- Bounded Brainstorming Chat (Manthan / Mannan) ---
  async function handleSendManthanChat() {
    const prompt = chatInput.trim();
    if (!prompt || isChatBusy) return;
    if (chatTurns.length >= MAX_BRAINSTORM_TURNS * 2) {
      setStatusNote(`Bounded thread reached ${MAX_BRAINSTORM_TURNS} turns. Reset thread to continue.`);
      return;
    }
    if (!yantraRegistry.isVaultUnlocked()) {
      openKeyVaultUnlockPrompt('Unlock your Ecosystem Key Vault to run Manthan Brainstorm.');
      return;
    }
    const mnModel = yantraRegistry.getModel(activeMannanModelId);
    const mnCheck = yantraRegistry.isModelRunnable(activeMannanModelId);
    if (!mnModel || !mnCheck.ok) {
      setStatusNote(`Error: ${mnCheck.message || 'Select a keyed Mannan model in Keys first.'}`);
      return;
    }

    const activeMannan =
      vault.mannans.find((m) => m.id === targetMannanId) || vault.mannans[0] || null;
    const chosenShrutis = vault.shrutis.filter((s) => selectedShrutiIds.includes(s.id));
    const chosenSmarans = vault.smarans.filter((s) => selectedSmaranIds.includes(s.id));
    const chosenPdfs = vault.pdfs.filter((p) => selectedPdfIds.includes(p.id));

    const userTurn: BrainstormTurn = {
      id: `usr_${Date.now()}`,
      role: 'user',
      text: prompt
    };
    const nextTurns = [...chatTurns, userTurn];
    setChatTurns(nextTurns);
    setChatInput('');
    const controller = new AbortController();
    chatAbortRef.current = controller;
    setIsChatBusy(true);

    try {
      const contextBlocks: string[] = [];
      if (activeMannan) {
        contextBlocks.push(`=== ACTIVE MANNAN (${activeMannan.title}) ===\n${activeMannan.bodyMarkdown}`);
      }
      chosenShrutis.forEach((s) =>
        contextBlocks.push(`=== SELECTED SHRUTI (${s.engineUsed}) ===\n${resolveShrutiTranscript(s).slice(0, 3000)}`)
      );
      chosenSmarans.forEach((s) =>
        contextBlocks.push(`=== SELECTED SMARAN (${s.title}) ===\n${s.summary.slice(0, 2000)}`)
      );
      chosenPdfs.forEach((p) =>
        contextBlocks.push(`=== SELECTED DOC (${p.fileName}) ===\n${p.extractedText.slice(0, 2000)}`)
      );

      const historyText = nextTurns
        .map((t) => `${t.role === 'user' ? 'USER' : 'SAAR'}: ${t.text}`)
        .join('\n\n');

      const chatRes = await runSaarGenerateWithMeta(
        mnModel.id,
        'You are Saar Manthan Brainstorming Partner. Stay strictly grounded in the provided Mannan synthesis and selected source artifacts. Be concise, incisive, and structured so the user can promote your response into a Mannan artifact if desired.',
        `${contextBlocks.join('\n\n')}\n\n=== BRAINSTORMING THREAD ===\n${historyText}`,
        controller.signal,
        (meta: ModelExecutionMeta) => {
          if (meta.displayLabel) setLastManthanLcdLabel(meta.displayLabel);
        }
      );
      if (controller.signal.aborted) return;
      if (chatRes.meta.displayLabel) {
        setLastManthanLcdLabel(chatRes.meta.displayLabel);
      }

      setChatTurns((prev) => [
        ...prev,
        { id: `ast_${Date.now()}`, role: 'assistant', text: chatRes.text }
      ]);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        setStatusNote('BRAINSTORM STOPPED BY USER.');
      } else {
        setStatusNote(`Error: ${err instanceof Error ? err.message : 'Brainstorming request failed'}`);
      }
    } finally {
      if (chatAbortRef.current === controller) {
        chatAbortRef.current = null;
      }
      setIsChatBusy(false);
    }
  }

  async function handleAppendChatToMannan(text: string) {
    const activeMannan =
      vault.mannans.find((m) => m.id === targetMannanId) || vault.mannans[0];
    if (!activeMannan) {
      await handleSaveChatAsNewMannan(text);
      return;
    }
    const updated: MannanSynthesis = {
      ...activeMannan,
      bodyMarkdown: `${activeMannan.bodyMarkdown}\n\n---\n\n### Brainstorm Addition\n${text}`
    };
    const nextMannans = vault.mannans.map((m) => (m.id === activeMannan.id ? updated : m));
    await persist({ ...vault, mannans: nextMannans }, `APPENDED INSIGHT TO "${activeMannan.title}".`);
  }

  async function handleSaveChatAsNewMannan(text: string) {
    const title = `Manthan Insight · ${new Date().toLocaleDateString()}`;
    const created = {
      id: `mnn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'manthan',
      title,
      bodyMarkdown: text,
      sourceAudioIds: [],
      sourceSmaranIds: [],
      sourcePdfIds: [],
      updatedAtIso: new Date().toISOString(),
      createdAt: new Date().toISOString()
    } as unknown as MannanSynthesis;
    setTargetMannanId(created.id);
    await persist({ ...vault, mannans: [created, ...vault.mannans] }, `SAVED NEW MANNAN: ${title}`);
  }

  async function handleLocalVaultExport() {
    try {
      const payload = buildVaultBackupJson(vault);
      const stamp = new Date().toISOString().slice(0, 10);
      const msg = await saveAndShareMindmapFile(
        `saar-vault-${stamp}.saar-vault.json`,
        payload,
        'application/json'
      );
      setStatusNote(msg.toUpperCase());
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Backup export failed'}`);
    }
  }

  async function handleLocalVaultRestore(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const { merged, addedCount } = mergeVaultBackupJson(vault, text);
      await persist(merged, `VAULT RESTORED: Merged ${addedCount} new item(s) from ${file.name}.`);
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Invalid backup JSON'}`);
    }
  }

  async function handleSendToSutramandal(title: string, content: string, stage: FolioSheet) {
    setOpenMenuId(null);
    try {
      const msg = await handoffToSutramandal(
        title,
        content,
        stage,
        ecosystemCfg.sutramandalUrl
      );
      setStatusNote(msg.toUpperCase());
    } catch (err) {
      setStatusNote(`Error: ${err instanceof Error ? err.message : 'Mandala handoff failed'}`);
    }
  }

  function handleCustomLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (result) {
        setCustomLogoUrl(result);
        saveCustomLogoUrl(result);
        setStatusNote('UPDATED SAAR LOGO MARK.');
      }
    };
    reader.readAsDataURL(file);
  }

  const isError = statusNote.toLowerCase().includes('error');
  const activeAudio: AudioRecordItem | undefined = vault.audios.find((a) => a.id === selectedAudioId);
  const audioShrutis = vault.shrutis.filter((s) => s.audioId === selectedAudioId);
  const audioSmarans = vault.smarans.filter((s) => s.audioId === selectedAudioId);
  const audioMannans = vault.mannans.filter((m) => m.audioId === selectedAudioId || (m.kind !== 'manthan' && m.sourceAudioIds.includes(selectedAudioId)));

  const kshanRag = evaluateKshanStorageRag(
    kshanManifest?.flashUsedBytes ?? 0,
    kshanManifest?.flashUsableBytes
  );
  const kshanLinkState = kshanManifest?.linkState || 'disconnected';

  const activeStageLatestMetaLabel =
    activeSheet === 'shruti'
      ? audioShrutis[0]?.isOpenRouter
        ? audioShrutis[0]?.modelDisplayLabel
        : undefined
      : activeSheet === 'smaran'
      ? audioSmarans[0]?.isOpenRouter
        ? audioSmarans[0]?.modelDisplayLabel
        : undefined
      : audioMannans[0]?.isOpenRouter
      ? audioMannans[0]?.modelDisplayLabel
      : undefined;

  const vaultProviderLabel = (
    lastResolvedLcdLabel ||
    activeStageLatestMetaLabel ||
    activeShrutiModel?.label ||
    (vaultStatus === 'unconfigured' ? 'NO KEY VAULT' : isVaultUnlocked ? 'NO KEYED MODEL' : 'VAULT LOCKED')
  ).toUpperCase();

  const latestManthanMetaLabel = vault.mannans[0]?.isOpenRouter
    ? vault.mannans[0]?.modelDisplayLabel
    : undefined;

  const manthanProviderLabel = (
    lastManthanLcdLabel ||
    latestManthanMetaLabel ||
    activeMannanModel?.label ||
    (vaultStatus === 'unconfigured' ? 'NO KEY VAULT' : isVaultUnlocked ? 'NO KEYED MODEL' : 'VAULT LOCKED')
  ).toUpperCase();

  const authProfile = yantraAuth.getSession() as AuthUserProfile | null;
  const activeWorkspace = yantraRegistry.getActiveWorkspace();
  const saarWalletSummary = isVaultUnlocked ? getSaarWalletSummary() : null;
  const saarProviderWallets = isVaultUnlocked ? getSaarProviderWallets() : {};
  const saarRecentLedger = isVaultUnlocked ? getSaarWalletLedger(5) : [];
  const saarKeyedProviderIds = isVaultUnlocked
    ? Array.from(
        new Set([
          ...yantraRegistry.getConfiguredLabIds(),
          ...Object.keys(saarProviderWallets)
        ])
      )
    : [];

  function formatWalletProviderTitle(labId: string, w?: ProviderWalletState): string {
    const low = labId.toLowerCase();
    if (low.includes('openrouter')) return 'OpenRouter';
    if (low.includes('sarvam')) return 'Sarvam AI';
    if (low.includes('google') || low.includes('gemini')) return 'Google Gemini';
    if (low.includes('anthropic')) return 'Anthropic';
    if (low.includes('openai')) return 'OpenAI';
    if (low.includes('subq')) return 'SubQ';
    const raw = (w?.label || labId || '').trim();
    if (!raw || /^sk-or-/i.test(raw)) return labId;
    return raw;
  }

  function formatPeekWalletParts(
    w?: ProviderWalletState
  ): { primary: string; secondary: string } {
    if (!w) {
      return { primary: 'Spend tracking', secondary: 'Set balance in Keys' };
    }
    if (w.exhausted) {
      return { primary: '⚠ $0.00 (402)', secondary: 'Top up required' };
    }
    if (w.mode === 'live_api') {
      const primary =
        typeof w.remainingUsd === 'number'
          ? `$${w.remainingUsd.toFixed(4)} left`
          : w.isFreeTier
          ? 'Free Tier'
          : 'Pay-as-you-go';
      const todayPart =
        typeof w.spentTodayUsd === 'number' ? ` · $${w.spentTodayUsd.toFixed(4)} today` : '';
      return {
        primary,
        secondary: `$${w.spentTotalUsd.toFixed(4)} total${todayPart}`
      };
    }
    if (w.mode === 'self_tracked' && typeof w.remainingInCurrency === 'number') {
      const sym = w.currency === 'INR' ? '₹' : '$';
      const primary =
        w.currency === 'INR'
          ? `${sym}${w.remainingInCurrency.toFixed(2)} left`
          : `${sym}${w.remainingInCurrency.toFixed(4)} left`;
      const secondary =
        w.currency === 'INR'
          ? `₹${(w.spentTotalUsd * 85).toFixed(2)} spent`
          : `$${w.spentTotalUsd.toFixed(4)} spent`;
      return { primary, secondary };
    }
    return {
      primary: `$${w.spentTotalUsd.toFixed(5)} spent`,
      secondary: `~₹${(w.spentTotalUsd * 85).toFixed(2)} · no balance cap`
    };
  }

  const enabledLanguages = languageRoster.filter((l) => l.enabled);
  const recipientTargetLanguages = enabledLanguages.filter(
    (l) => !l.code.toLowerCase().startsWith('en')
  );

  function updateLanguageRosterState(next: SaarLanguageConfig[]) {
    setLanguageRoster(next);
    saveLanguageRoster(next);
  }

  function handleToggleLanguageEnabled(code: string) {
    const next = languageRoster.map((l) =>
      l.code === code ? { ...l, enabled: !l.enabled } : l
    );
    updateLanguageRosterState(next);
  }

  function handleRemoveCustomLanguage(code: string) {
    const next = languageRoster.filter((l) => l.code !== code);
    updateLanguageRosterState(next);
    if (languageHint === code) setLanguageHint('auto');
  }

  function handleAddCustomLanguage() {
    const label = newLangLabel.trim();
    const code = newLangCode.trim();
    if (!label || !code) {
      setStatusNote('Error: Enter both a Language Name and BCP-47 code (e.g., Korean / ko-KR).');
      return;
    }
    if (languageRoster.some((l) => l.code.toLowerCase() === code.toLowerCase())) {
      setStatusNote(`Error: Language code "${code}" is already in your list.`);
      return;
    }
    const prefix = code.toLowerCase().split('-')[0];
    const entry: SaarLanguageConfig = {
      code,
      label,
      nativeName: label,
      scriptName: `${label} script`,
      group: newLangGroup,
      enabled: true,
      sarvamSupported: SARVAM_SUPPORTED_PREFIXES.has(prefix),
      custom: true
    };
    updateLanguageRosterState([...languageRoster, entry]);
    setNewLangLabel('');
    setNewLangCode('');
    setStatusNote(`ADDED LANGUAGE "${label}" (${code}).`);
  }

  function handleResetLanguageRoster() {
    const defaults = DEFAULT_SAAR_LANGUAGES.map((l) => ({ ...l }));
    updateLanguageRosterState(defaults);
    setStatusNote('RESTORED DEFAULT LANGUAGE ROSTER.');
  }

  async function handleRemoveLinkedTranslation(
    stage: 'shruti' | 'smaran',
    artifactId: string,
    langCode: string
  ) {
    if (stage === 'shruti') {
      const nextShrutis = vault.shrutis.map((s) => {
        if (s.id !== artifactId || !s.translations) return s;
        const copy = { ...s.translations };
        delete copy[langCode];
        return { ...s, translations: copy };
      });
      setActiveLangViewByArtifact((prev) => ({ ...prev, [artifactId]: 'original' }));
      await persist({ ...vault, shrutis: nextShrutis }, 'REMOVED LINKED TRANSLATION.');
    } else {
      const nextSmarans = vault.smarans.map((s) => {
        if (s.id !== artifactId || !s.translations) return s;
        const copy = { ...s.translations };
        delete copy[langCode];
        return { ...s, translations: copy };
      });
      setActiveLangViewByArtifact((prev) => ({ ...prev, [artifactId]: 'original' }));
      await persist({ ...vault, smarans: nextSmarans }, 'REMOVED LINKED TRANSLATION.');
    }
  }

  async function handleRemovePolishedShruti(shrutiId: string) {
    const nextShrutis = vault.shrutis.map((s) =>
      s.id === shrutiId ? { ...s, polished: undefined } : s
    );
    setActiveLangViewByArtifact((prev) => ({ ...prev, [shrutiId]: 'original' }));
    await persist({ ...vault, shrutis: nextShrutis }, 'REMOVED POLISHED VIEW.');
  }

  async function handlePolishShruti(shruti: ShrutiArtifact, sourceText: string) {
    setOpenMenuId(null);
    if (isProcessing) return;
    if (isOfflineMode) {
      setStatusNote('AIRPLANE MODE: Polish requires an online LLM. Saved locally until reconnect.');
      return;
    }
    if (!yantraRegistry.isVaultUnlocked()) {
      openKeyVaultUnlockPrompt('Unlock your Ecosystem Key Vault to run Rambler-style Polish.');
      return;
    }

    const polishModelId =
      (activeSmaranModelId && yantraRegistry.isModelRunnable(activeSmaranModelId).ok
        ? activeSmaranModelId
        : '') ||
      (activeMannanModelId && yantraRegistry.isModelRunnable(activeMannanModelId).ok
        ? activeMannanModelId
        : '');

    const polishModel = polishModelId ? yantraRegistry.getModel(polishModelId) : undefined;
    if (!polishModel) {
      setStatusNote('Error: No keyed LLM model available for Polish. Open Keys first.');
      return;
    }

    const controller = new AbortController();
    processAbortRef.current = controller;
    setIsProcessing(true);
    try {
      setStatusNote(`POLISHING (RAMBLER MODE) via ${polishModel.label}...`);
      const ramblerSystemPrompt = [
        'You are Saar Rambler Polish — an intent-first voice-to-prose editor.',
        'Transform the raw spoken transcript into clean, send-ready prose while preserving the speaker\'s natural voice, tone, and meaning.',
        '1. Discard filler words, hesitations, false starts, abandoned half-sentences, and repetitive tangents.',
        '2. Execute any inline spoken edit commands instead of transcribing them literally (for example: "actually make that Tuesday", "change 4 PM to 5 PM", "turn this into a crisp email", "make it 3 bullet points", "scratch that last part").',
        '3. Output ONLY the polished, ready-to-paste text with zero preamble, labels, or commentary.'
      ].join(' ');

      const res = await runSaarGenerateWithMeta(
        polishModel.id,
        ramblerSystemPrompt,
        sourceText,
        controller.signal,
        (meta: ModelExecutionMeta) => {
          if (meta.displayLabel) setLastResolvedLcdLabel(meta.displayLabel);
        }
      );
      if (controller.signal.aborted) return;

      const displayLabel = res.meta.displayLabel || polishModel.id;
      setLastResolvedLcdLabel(displayLabel);
      const viaSuffix = res.meta.isOpenRouter ? ` via ${displayLabel}` : '';

      const polishedEntry: ArtifactPolishedEntry = {
        text: res.text.trim(),
        requestedModelId: res.meta.requestedModelId,
        resolvedModel: res.meta.resolvedModel,
        isOpenRouter: res.meta.isOpenRouter,
        modelDisplayLabel: displayLabel,
        createdAtIso: new Date().toISOString()
      };

      const nextShrutis = vault.shrutis.map((s) =>
        s.id === shruti.id ? { ...s, polished: polishedEntry } : s
      );
      setActiveLangViewByArtifact((prev) => ({ ...prev, [shruti.id]: 'polished' }));
      await persist(
        { ...vault, shrutis: nextShrutis },
        `POLISHED SHRUTI (RAMBLER MODE)${viaSuffix}.`
      );
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        setStatusNote('POLISH STOPPED BY USER.');
      } else {
        setStatusNote(`Error: ${err instanceof Error ? err.message : 'Polish failed'}`);
      }
    } finally {
      if (processAbortRef.current === controller) {
        processAbortRef.current = null;
      }
      setIsProcessing(false);
    }
  }

  async function handleTranslateLinkedArtifact(
    stage: 'shruti' | 'smaran',
    artifactId: string,
    sourceText: string,
    targetLang: SaarLanguageConfig
  ) {
    setOpenMenuId(null);
    if (isProcessing) return;
    if (!yantraRegistry.isVaultUnlocked()) {
      openKeyVaultUnlockPrompt('Unlock your Ecosystem Key Vault to translate this artifact.');
      return;
    }

    const lang = targetLang.label;
    const translationModels = getModelsForSaarStage('04_translation');
    const canUseSarvamForLang = isSarvamSupportedLang(targetLang);

    const sarvamCandidate = translationModels.find(
      (m) =>
        (m.labId === 'sarvam' ||
          m.id.toLowerCase().includes('sarvam') ||
          m.id.toLowerCase().includes('mayura')) &&
        yantraRegistry.isModelRunnable(m.id).ok
    );
    const llmCandidate =
      translationModels.find(
        (m) =>
          m.labId !== 'sarvam' &&
          !m.id.toLowerCase().includes('sarvam') &&
          !m.id.toLowerCase().includes('mayura') &&
          yantraRegistry.isModelRunnable(m.id).ok
      ) ||
      (activeSmaranModelId && yantraRegistry.isModelRunnable(activeSmaranModelId).ok
        ? yantraRegistry.getModel(activeSmaranModelId)
        : undefined);

    // Smart routing:
    // - English & 22 Indian languages -> prefer keyed Sarvam Translate if available (fast & deterministic), else LLM
    // - International languages (French, German, Spanish, Mandarin, Japanese, etc.) -> route directly to keyed LLM
    const chosenModel = canUseSarvamForLang
      ? sarvamCandidate || llmCandidate
      : llmCandidate;

    if (!chosenModel) {
      setStatusNote(
        canUseSarvamForLang
          ? 'Error: No keyed translation model available. Open Keys first.'
          : `Error: ${lang} requires an LLM model (Gemini / SubQ / OpenRouter) with an API key in Keys.`
      );
      return;
    }

    const translationModelId = chosenModel.id;
    const isDedicatedSarvam =
      chosenModel.labId === 'sarvam' ||
      translationModelId.toLowerCase().includes('sarvam') ||
      translationModelId.toLowerCase().includes('mayura');
    const isOpenRouterModel =
      chosenModel.labId === 'openrouter' || translationModelId.toLowerCase().includes('openrouter');

    const controller = new AbortController();
    processAbortRef.current = controller;
    setIsProcessing(true);
    try {
      setStatusNote(
        `TRANSLATING ${stage.toUpperCase()} → ${lang.toUpperCase()} via ${chosenModel.label}...`
      );
      const onMetaUpdate = (meta: ModelExecutionMeta) => {
        if (meta.displayLabel) {
          setLastResolvedLcdLabel(meta.displayLabel);
          setLastManthanLcdLabel(meta.displayLabel);
        }
      };

      const strictSystemPrompt = buildStrictTranslationPrompt(targetLang);

      const runLlmWithOptionalTimeout = async (modelIdToRun: string, sysPrompt: string) => {
        if (!isOpenRouterModel) {
          return runSaarGenerateWithMeta(
            modelIdToRun,
            sysPrompt,
            sourceText,
            controller.signal,
            onMetaUpdate
          );
        }
        const guarded = createLinkedTimeoutSignal(controller.signal, OPENROUTER_TIMEOUT_MS);
        try {
          return await runSaarGenerateWithMeta(
            modelIdToRun,
            sysPrompt,
            sourceText,
            guarded.signal,
            onMetaUpdate
          );
        } catch (err) {
          if (guarded.didTimeout() && !controller.signal.aborted) {
            throw new Error(
              `OpenRouter timed out after ${Math.round(OPENROUTER_TIMEOUT_MS / 1000)}s — tap again to retry or use Sarvam / Gemini.`
            );
          }
          throw err;
        } finally {
          guarded.cleanup();
        }
      };

      let trResult = isDedicatedSarvam
        ? await translateSaarTextWithMeta(
            sourceText,
            targetLang.code,
            translationModelId,
            stage === 'smaran' ? 'en-IN' : languageHint,
            controller.signal,
            onMetaUpdate
          )
        : await runLlmWithOptionalTimeout(translationModelId, strictSystemPrompt);
      if (controller.signal.aborted) return;

      // Client-side Unicode script verification guard
      let scriptCheck = verifyTranslationScript(trResult.text, targetLang);
      if (!scriptCheck.ok) {
        if (canUseSarvamForLang && sarvamCandidate && sarvamCandidate.id !== translationModelId) {
          setStatusNote(
            `SCRIPT MISMATCH — Retrying ${lang.toUpperCase()} via ${sarvamCandidate.label}...`
          );
          trResult = await translateSaarTextWithMeta(
            sourceText,
            targetLang.code,
            sarvamCandidate.id,
            stage === 'smaran' ? 'en-IN' : languageHint,
            controller.signal,
            onMetaUpdate
          );
          if (controller.signal.aborted) return;
          scriptCheck = verifyTranslationScript(trResult.text, targetLang);
        } else if (!isDedicatedSarvam) {
          setStatusNote(
            `SCRIPT MISMATCH — Retrying strictly in ${targetLang.scriptName}...`
          );
          const retryPrompt = `${strictSystemPrompt} CRITICAL: Your previous attempt used the wrong script. Every word MUST be written strictly in ${targetLang.scriptName} (${targetLang.nativeName}).`;
          trResult = await runLlmWithOptionalTimeout(translationModelId, retryPrompt);
          if (controller.signal.aborted) return;
          scriptCheck = verifyTranslationScript(trResult.text, targetLang);
        }

        if (!scriptCheck.ok) {
          throw new Error(
            `${scriptCheck.reason} Try again or pick a different model in Keys.`
          );
        }
      }

      const trDisplayLabel = trResult.meta.displayLabel || translationModelId;
      setLastResolvedLcdLabel(trDisplayLabel);
      setLastManthanLcdLabel(trDisplayLabel);
      const viaSuffix = trResult.meta.isOpenRouter ? ` via ${trDisplayLabel}` : '';

      const linkedEntry: ArtifactTranslationEntry = {
        langCode: targetLang.code,
        label: lang,
        text: trResult.text,
        requestedModelId: trResult.meta.requestedModelId,
        resolvedModel: trResult.meta.resolvedModel,
        isOpenRouter: trResult.meta.isOpenRouter,
        modelDisplayLabel: trDisplayLabel,
        createdAtIso: new Date().toISOString()
      };

      if (stage === 'shruti') {
        const nextShrutis = vault.shrutis.map((s) =>
          s.id === artifactId
            ? {
                ...s,
                translations: {
                  ...(s.translations || {}),
                  [targetLang.code]: linkedEntry
                }
              }
            : s
        );
        setActiveLangViewByArtifact((prev) => ({ ...prev, [artifactId]: targetLang.code }));
        await persist(
          { ...vault, shrutis: nextShrutis },
          `LINKED ${lang.toUpperCase()} TRANSLATION TO SHRUTI${viaSuffix}.`
        );
      } else {
        const nextSmarans = vault.smarans.map((s) =>
          s.id === artifactId
            ? {
                ...s,
                translations: {
                  ...(s.translations || {}),
                  [targetLang.code]: linkedEntry
                }
              }
            : s
        );
        setActiveLangViewByArtifact((prev) => ({ ...prev, [artifactId]: targetLang.code }));
        await persist(
          { ...vault, smarans: nextSmarans },
          `LINKED ${lang.toUpperCase()} TRANSLATION TO SMARAN${viaSuffix}.`
        );
      }
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        setStatusNote('TRANSLATION STOPPED BY USER.');
      } else {
        setStatusNote(`Error: ${err instanceof Error ? err.message : 'Translation failed'}`);
      }
    } finally {
      if (processAbortRef.current === controller) {
        processAbortRef.current = null;
      }
      setIsProcessing(false);
    }
  }

  function renderTranslateDropdown(
    menuKey: string,
    stage: 'shruti' | 'smaran',
    artifactId: string,
    sourceText: string
  ) {
    if (openMenuId !== menuKey) return null;
    return (
      <div className="saar-menu" style={{ left: 0, right: 'auto', maxWidth: 'calc(100vw - 48px)' }} onClick={(e) => e.stopPropagation()}>
        {recipientTargetLanguages.length === 0 ? (
          <div style={{ padding: '8px 10px', fontSize: 13, color: 'var(--ink-muted)' }}>
            Enable languages in Keys → Languages.
          </div>
        ) : (
          recipientTargetLanguages.map((lang) => (
            <button
              key={lang.code}
              className="saar-menu-item"
              disabled={isProcessing}
              onClick={() => void handleTranslateLinkedArtifact(stage, artifactId, sourceText, lang)}
            >
              <span>{lang.label}</span>
              <small>{lang.nativeName !== lang.label ? lang.nativeName : lang.code}</small>
            </button>
          ))
        )}
      </div>
    );
  }

  function renderExportMenu(
    menuKey: string,
    title: string,
    content: string,
    stage: FolioSheet,
    modelDisplayLabel?: string
  ) {
    if (openMenuId !== menuKey) return null;
    const exportMeta: ExportArtifactMeta = { modelDisplayLabel, stage };
    return (
      <div className="saar-menu" style={{ left: 0, right: 'auto', maxWidth: 'calc(100vw - 48px)' }} onClick={(e) => e.stopPropagation()}>
        <button className="saar-menu-item" onClick={() => handleFormattedExport(title, content, 'txt', exportMeta)}>
          <span>Plain Text</span>
          <small>.TXT</small>
        </button>
        <button className="saar-menu-item" onClick={() => handleFormattedExport(title, content, 'docx', exportMeta)}>
          <span>Word Document</span>
          <small>.DOCX</small>
        </button>
        <button className="saar-menu-item" onClick={() => handleFormattedExport(title, content, 'pdf', exportMeta)}>
          <span>PDF Document</span>
          <small>.PDF</small>
        </button>
        <button className="saar-menu-item" onClick={() => handleMindmapExport(title, content, stage, 'mm')}>
          <span>FreeMind Map</span>
          <small>.MM</small>
        </button>
        <button className="saar-menu-item" onClick={() => handleMindmapExport(title, content, stage, 'opml')}>
          <span>OPML Outline</span>
          <small>.OPML</small>
        </button>
        <button
          className="saar-menu-item"
          onClick={() => handleMindmapExport(title, content, stage, 'sutramandal')}
        >
          <span>Mandala File</span>
          <small>.JSON</small>
        </button>
        <button
          className="saar-menu-item"
          onClick={() => handleSendToSutramandal(title, content, stage)}
        >
          <span>Open in Mandala</span>
          <small>↗ APP</small>
        </button>
      </div>
    );
  }

  const englishLangSpec: SaarLanguageConfig =
    languageRoster.find((l) => l.code.toLowerCase().startsWith('en')) ||
    DEFAULT_SAAR_LANGUAGES[0];

  const shrutiFolioRuns: FolioRunItem[] = activeAudio
    ? audioShrutis.map((sh) => {
        const expKey = `exp_sh_${sh.id}`;
        const trKey = `tr_sh_${sh.id}`;
        const moreKey = `more_sh_${sh.id}`;
        const originalText = resolveShrutiTranscript(sh);
        const linkedMap = sh.translations || {};
        const linkedEntries = Object.values(linkedMap);
        const activeViewKey = activeLangViewByArtifact[sh.id] || 'original';
        const isPolishedView = activeViewKey === 'polished' && Boolean(sh.polished?.text);
        const activeTranslation =
          activeViewKey !== 'original' && activeViewKey !== 'polished'
            ? linkedMap[activeViewKey]
            : undefined;
        const displayedText = isPolishedView
          ? sh.polished!.text
          : activeTranslation
          ? activeTranslation.text
          : originalText;
        const displayedModelBadge = isPolishedView
          ? sh.polished!.modelDisplayLabel
          : activeTranslation
          ? activeTranslation.modelDisplayLabel
          : sh.modelDisplayLabel;
        const displayedIsOr = isPolishedView
          ? Boolean(sh.polished!.isOpenRouter)
          : activeTranslation
          ? Boolean(activeTranslation.isOpenRouter)
          : Boolean(sh.isOpenRouter);
        const exportBaseTitle = isPolishedView
          ? `Shruti_${activeAudio.title}_Polished`
          : activeTranslation
          ? `Shruti_${activeAudio.title}_${activeTranslation.label}`
          : `Shruti_${sh.engineUsed}_${activeAudio.title}`;

        const speakers = extractSpeakersFromTranscript(sh.transcript);
        const speakerMap = (sh as DiarizedShrutiArtifact).speakerMap || {};

        return {
          id: sh.id,
          label: sh.engineUsed,
          text: displayedText,
          modelBadge: displayedModelBadge,
          isOpenRouter: displayedIsOr,
          subBar:
            linkedEntries.length > 0 || Boolean(sh.polished) ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                  padding: '6px 0 4px',
                  borderBottom: '1px solid var(--paper-border)',
                  marginBottom: 8
                }}
                aria-label="Linked script views"
              >
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 9.5,
                    color: 'var(--ink-muted)',
                    letterSpacing: '0.06em'
                  }}
                >
                  VIEW:
                </span>
                <button
                  type="button"
                  className={`saar-tag ${!isPolishedView && !activeTranslation ? 'is-active' : ''}`}
                  onClick={() =>
                    setActiveLangViewByArtifact((prev) => ({ ...prev, [sh.id]: 'original' }))
                  }
                >
                  Original
                </button>
                {sh.polished && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                    <button
                      type="button"
                      className={`saar-tag ${isPolishedView ? 'is-active' : ''}`}
                      onClick={() =>
                        setActiveLangViewByArtifact((prev) => ({ ...prev, [sh.id]: 'polished' }))
                      }
                      title="Rambler-style polished prose linked to original Shruti"
                    >
                      Polished
                    </button>
                    <button
                      type="button"
                      className="saar-btn saar-btn-sm saar-btn-ghost"
                      style={{ padding: '0 4px', fontSize: 11, minHeight: 'auto' }}
                      onClick={() => void handleRemovePolishedShruti(sh.id)}
                      title="Remove polished view"
                    >
                      ×
                    </button>
                  </span>
                )}
                {linkedEntries.map((tr) => (
                  <span
                    key={tr.langCode}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}
                  >
                    <button
                      type="button"
                      className={`saar-tag ${
                        activeTranslation?.langCode === tr.langCode ? 'is-active' : ''
                      }`}
                      onClick={() =>
                        setActiveLangViewByArtifact((prev) => ({
                          ...prev,
                          [sh.id]: tr.langCode
                        }))
                      }
                      title={`Linked ${tr.label} translation of original Shruti`}
                    >
                      {tr.label}
                    </button>
                    <button
                      type="button"
                      className="saar-btn saar-btn-sm saar-btn-ghost"
                      style={{ padding: '0 4px', fontSize: 11, minHeight: 'auto' }}
                      onClick={() =>
                        void handleRemoveLinkedTranslation('shruti', sh.id, tr.langCode)
                      }
                      title={`Remove ${tr.label} translation`}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : undefined,
          speakerRoster:
            !isPolishedView && !activeTranslation && speakers.length > 0 ? (
              <div className="saar-speaker-bar" aria-label="Samwad Speakers">
                <span className="saar-speaker-label">Speakers:</span>
                {speakers.map((sp) => {
                  const mapped = speakerMap[sp]?.trim();
                  return (
                    <button
                      key={sp}
                      type="button"
                      className={`saar-speaker-chip ${mapped ? 'is-named' : ''}`}
                      onClick={() => handleRenameSpeaker(sh, sp)}
                      title={`Tap to assign a name to ${sp}`}
                    >
                      <span>{mapped ? `${mapped} (${sp})` : sp}</span>
                      <span>✎</span>
                    </button>
                  );
                })}
              </div>
            ) : undefined,
          actions: (
            <>
              <button
                className="saar-btn saar-btn-sm"
                onClick={() =>
                  handleCopyText(
                    isPolishedView
                      ? 'Shruti (Polished)'
                      : activeTranslation
                      ? `Shruti (${activeTranslation.label})`
                      : 'Shruti',
                    displayedText
                  )
                }
              >
                Copy
              </button>
              <button
                className="saar-btn saar-btn-sm"
                disabled={isProcessing}
                onClick={() => void handlePolishShruti(sh, originalText)}
                title="Rambler-style intent-first polish (strips tangents & executes inline voice edit commands)"
              >
                Polish
              </button>
              <button
                className="saar-btn saar-btn-sm"
                disabled={isProcessing}
                onClick={() =>
                  void handleTranslateLinkedArtifact(
                    'shruti',
                    sh.id,
                    originalText,
                    englishLangSpec
                  )
                }
                title="Translate original script to English (linked to original)"
              >
                To English
              </button>
              <div className="saar-menu-wrap">
                <button
                  className="saar-btn saar-btn-sm"
                  disabled={isProcessing}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenMenuId(openMenuId === trKey ? null : trKey);
                  }}
                  title="Translate original script into another recipient language"
                >
                  Translate ▾
                </button>
                {renderTranslateDropdown(trKey, 'shruti', sh.id, originalText)}
              </div>
              <div className="saar-menu-wrap">
                <button
                  className="saar-btn saar-btn-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenMenuId(openMenuId === expKey ? null : expKey);
                  }}
                >
                  Export ▾
                </button>
                {renderExportMenu(
                  expKey,
                  exportBaseTitle,
                  displayedText,
                  'shruti',
                  displayedModelBadge
                )}
              </div>
              <div className="saar-menu-wrap">
                <button
                  className="saar-btn saar-btn-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenMenuId(openMenuId === moreKey ? null : moreKey);
                  }}
                >
                  ⋯
                </button>
                {openMenuId === moreKey && (
                  <div className="saar-menu" style={{ left: 0, right: 'auto', maxWidth: 'calc(100vw - 48px)' }} onClick={(e) => e.stopPropagation()}>
                    <button
                      className="saar-menu-item"
                      onClick={() => handleRunSmaranFromShruti(sh, activeAudio)}
                      disabled={isProcessing}
                    >
                      <span>+ Run Smaran (English)</span>
                    </button>
                    <button className="saar-menu-item" onClick={() => handleRenameShruti(sh)}>
                      <span>Rename Label</span>
                    </button>
                    <button className="saar-menu-item danger" onClick={() => handleDeleteShruti(sh.id)}>
                      <span>Delete Run</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          )
        };
      })
    : [];

  const smaranFolioRuns: FolioRunItem[] = audioSmarans.map((sm) => {
    const expKey = `exp_sm_${sm.id}`;
    const trKey = `tr_sm_${sm.id}`;
    const moreKey = `more_sm_${sm.id}`;
    const linkedMap = sm.translations || {};
    const linkedEntries = Object.values(linkedMap);
    const activeViewKey = activeLangViewByArtifact[sm.id] || 'original';
    const activeTranslation = activeViewKey !== 'original' ? linkedMap[activeViewKey] : undefined;
    const displayedText = activeTranslation ? activeTranslation.text : sm.summary;
    const displayedModelBadge = activeTranslation
      ? activeTranslation.modelDisplayLabel
      : sm.modelDisplayLabel;
    const displayedIsOr = activeTranslation
      ? Boolean(activeTranslation.isOpenRouter)
      : Boolean(sm.isOpenRouter);
    const exportBaseTitle = activeTranslation
      ? `${sm.title} · ${activeTranslation.label}`
      : sm.title;
    const parentShruti = vault.shrutis.find((s) => s.id === sm.shrutiId);

    return {
      id: sm.id,
      label: sm.title,
      text: displayedText,
      modelBadge: displayedModelBadge,
      isOpenRouter: displayedIsOr,
      subBar: (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            flexWrap: 'wrap',
            padding: '5px 0 4px',
            borderBottom: '1px solid var(--paper-border)',
            marginBottom: 8
          }}
        >
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 9.5,
              color: 'var(--ink-muted)',
              letterSpacing: '0.05em'
            }}
          >
            ENGLISH · LINKED TO {parentShruti ? parentShruti.engineUsed.toUpperCase() : 'ORIGINAL TAPE'}
          </span>
          {linkedEntries.length > 0 && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`saar-tag ${!activeTranslation ? 'is-active' : ''}`}
                onClick={() =>
                  setActiveLangViewByArtifact((prev) => ({ ...prev, [sm.id]: 'original' }))
                }
              >
                English
              </button>
              {linkedEntries.map((tr) => (
                <span
                  key={tr.langCode}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}
                >
                  <button
                    type="button"
                    className={`saar-tag ${
                      activeTranslation?.langCode === tr.langCode ? 'is-active' : ''
                    }`}
                    onClick={() =>
                      setActiveLangViewByArtifact((prev) => ({
                        ...prev,
                        [sm.id]: tr.langCode
                      }))
                    }
                  >
                    {tr.label}
                  </button>
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm saar-btn-ghost"
                    style={{ padding: '0 4px', fontSize: 11, minHeight: 'auto' }}
                    onClick={() =>
                      void handleRemoveLinkedTranslation('smaran', sm.id, tr.langCode)
                    }
                    title={`Remove ${tr.label} translation`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      ),
      actions: (
        <>
          <button
            className="saar-btn saar-btn-sm"
            onClick={() =>
              handleCopyText(
                activeTranslation ? `Smaran (${activeTranslation.label})` : 'Smaran',
                displayedText
              )
            }
          >
            Copy
          </button>
          <div className="saar-menu-wrap">
            <button
              className="saar-btn saar-btn-sm"
              disabled={isProcessing}
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuId(openMenuId === trKey ? null : trKey);
              }}
              title="Optional record-keeping translation linked to this English Smaran"
            >
              Translate ▾
            </button>
            {renderTranslateDropdown(trKey, 'smaran', sm.id, sm.summary)}
          </div>
          <div className="saar-menu-wrap">
            <button
              className="saar-btn saar-btn-sm"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuId(openMenuId === expKey ? null : expKey);
              }}
            >
              Export ▾
            </button>
            {renderExportMenu(
              expKey,
              exportBaseTitle,
              displayedText,
              'smaran',
              displayedModelBadge
            )}
          </div>
          <div className="saar-menu-wrap">
            <button
              className="saar-btn saar-btn-sm"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuId(openMenuId === moreKey ? null : moreKey);
              }}
            >
              ⋯
            </button>
            {openMenuId === moreKey && (
              <div className="saar-menu" style={{ left: 0, right: 'auto', maxWidth: 'calc(100vw - 48px)' }} onClick={(e) => e.stopPropagation()}>
                <button className="saar-menu-item" onClick={() => handleRenameSmaran(sm)}>
                  <span>Rename</span>
                </button>
                <button className="saar-menu-item danger" onClick={() => handleDeleteSmaran(sm.id)}>
                  <span>Delete</span>
                </button>
              </div>
            )}
          </div>
        </>
      )
    };
  });

  // Tape-level Mannan: strictly English, linked to parent tape/Shruti/Smaran (no translation button)
  const mannanFolioRuns: FolioRunItem[] = audioMannans.map((mn) => {
    const expKey = `exp_mn_v_${mn.id}`;
    return {
      id: mn.id,
      label: mn.title,
      text: mn.bodyMarkdown,
      modelBadge: mn.modelDisplayLabel,
      isOpenRouter: Boolean(mn.isOpenRouter),
      subBar: (
        <div
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 9.5,
            color: 'var(--ink-muted)',
            letterSpacing: '0.05em',
            padding: '4px 0 6px',
            borderBottom: '1px solid var(--paper-border)',
            marginBottom: 8
          }}
        >
          ENGLISH · LINKED TO {activeAudio?.title?.toUpperCase() || 'ORIGINAL TAPE'}
        </div>
      ),
      actions: (
        <>
          <button className="saar-btn saar-btn-sm" onClick={() => handleCopyText('Mannan', mn.bodyMarkdown)}>
            Copy
          </button>
          <div className="saar-menu-wrap">
            <button
              className="saar-btn saar-btn-sm"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuId(openMenuId === expKey ? null : expKey);
              }}
            >
              Export ▾
            </button>
            {renderExportMenu(expKey, mn.title, mn.bodyMarkdown, 'mannan', mn.modelDisplayLabel)}
          </div>
        </>
      )
    };
  });

  // Manthan Syntheses: strictly English, stands free (no translation button)
  const manthanFolioRuns: FolioRunItem[] = vault.mannans.map((m) => {
    const expKey = `exp_mn_${m.id}`;
    const moreKey = `more_mn_${m.id}`;
    const isTapeLinked = m.kind === 'mannan' || Boolean(m.audioId);
    return {
      id: m.id,
      label: m.title,
      text: m.bodyMarkdown,
      modelBadge: m.modelDisplayLabel,
      isOpenRouter: Boolean(m.isOpenRouter),
      subBar: (
        <div
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 9.5,
            color: 'var(--ink-muted)',
            letterSpacing: '0.05em',
            padding: '4px 0 6px',
            borderBottom: '1px solid var(--paper-border)',
            marginBottom: 8
          }}
        >
          {isTapeLinked
            ? 'ENGLISH · TAPE MANNAN (LINKED TO SOURCE TAPE)'
            : 'ENGLISH · MANTHAN (FREE-STANDING SYNTHESIS)'}
        </div>
      ),
      actions: (
        <>
          <button className="saar-btn saar-btn-sm" onClick={() => handleCopyText('Mannan', m.bodyMarkdown)}>
            Copy
          </button>
          <div className="saar-menu-wrap">
            <button
              className="saar-btn saar-btn-sm"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuId(openMenuId === expKey ? null : expKey);
              }}
            >
              Export ▾
            </button>
            {renderExportMenu(expKey, m.title, m.bodyMarkdown, 'mannan', m.modelDisplayLabel)}
          </div>
          <div className="saar-menu-wrap">
            <button
              className="saar-btn saar-btn-sm"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuId(openMenuId === moreKey ? null : moreKey);
              }}
            >
              ⋯
            </button>
            {openMenuId === moreKey && (
              <div className="saar-menu" style={{ left: 0, right: 'auto', maxWidth: 'calc(100vw - 48px)' }} onClick={(e) => e.stopPropagation()}>
                <button className="saar-menu-item" onClick={() => handleRenameMannan(m)}>
                  <span>Rename</span>
                </button>
                <button className="saar-menu-item danger" onClick={() => handleDeleteMannan(m.id)}>
                  <span>Delete</span>
                </button>
              </div>
            )}
          </div>
        </>
      )
    };
  });

  return (
    <div
      className="saar-shell"
      data-form-factor={formFactor}
      onClick={() => {
        if (openMenuId) setOpenMenuId(null);
        if (isWalletPopoverOpen) setIsWalletPopoverOpen(false);
      }}
    >
      <header className="saar-topbar">
        <div className="saar-brand">
          <SaarLogoMark size={34} customLogoUrl={customLogoUrl} />
          <div>
            <h1 className="saar-title">Saar</h1>
            <p className="saar-subtitle">Shruti · Smaran · Mannan</p>
          </div>
        </div>

        <div className="saar-topbar-right">
          <button
            type="button"
            className={`saar-link-pill ${isOfflineMode ? 'is-simulated' : 'is-connected'}`}
            onClick={toggleAirplaneMode}
            title={
              isOfflineMode
                ? 'Airplane / Offline Mode active — tap to reconnect and sync'
                : 'Online — tap to switch into Airplane / Offline Mode'
            }
          >
            <i />
            <span>{isOfflineMode ? '✈ AIRPLANE' : 'ONLINE'}</span>
          </button>

          <button
            type="button"
            className={`saar-link-pill is-${kshanLinkState}`}
            onClick={() => {
              setPushedManifest(null);
              setIsKshanSyncOpen(true);
            }}
            title="Open Kshan ↔ Saar Device Transfer & Storage Monitor"
          >
            <i />
            <span>
              KSHAN ·{' '}
              {kshanLinkState === 'connected'
                ? 'LINKED'
                : kshanLinkState === 'simulated'
                ? 'SIM'
                : 'OFFLINE'}
            </span>
          </button>

          {isVaultUnlocked && saarWalletSummary && (
            <div className="saar-menu-wrap" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="saar-link-pill is-connected"
                onClick={() => setIsWalletPopoverOpen((v) => !v)}
                title="Peek into per-provider wallet balances & recent credit ledger"
              >
                <span>
                  WALLET
                  {saarWalletSummary.ledgerCount > 0
                    ? ` · $${saarWalletSummary.totalSpentUsd.toFixed(4)}`
                    : ''}
                  {' ▾'}
                </span>
              </button>

              {isWalletPopoverOpen && (
                <div
                  role="dialog"
                  aria-label="Provider Wallets & Recent Runs"
                  style={{
                    position: 'fixed',
                    top: 62,
                    right: 16,
                    width: 'min(390px, calc(100vw - 24px))',
                    maxHeight: 'calc(100vh - 84px)',
                    overflowY: 'auto',
                    overflowX: 'hidden',
                    boxSizing: 'border-box',
                    background: 'var(--paper-bg)',
                    color: 'var(--ink)',
                    border: '1px solid var(--deck-border)',
                    borderTop: '3px solid var(--agni-vermilion)',
                    borderRadius: 12,
                    padding: 14,
                    boxShadow: '0 14px 36px rgba(28, 30, 33, 0.22)',
                    zIndex: 1100,
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr)',
                    gap: 10
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      borderBottom: '1px solid var(--paper-border)',
                      paddingBottom: 8,
                      minWidth: 0
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontFamily: 'var(--font-mono)',
                          fontSize: 9.5,
                          letterSpacing: '0.08em',
                          color: 'var(--ink-muted)'
                        }}
                      >
                        CREDIT PASSBOOK
                      </div>
                      <strong style={{ fontFamily: 'var(--font-serif)', fontSize: 18 }}>
                        Provider Wallets
                      </strong>
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                      {yantraRegistry.hasProviderKey('openrouter') && (
                        <button
                          type="button"
                          className="saar-btn saar-btn-sm"
                          disabled={isRefreshingWalletPeek}
                          onClick={() => {
                            setIsRefreshingWalletPeek(true);
                            void refreshSaarOpenRouterWallet()
                              .then(() => setRegistryTick((t) => t + 1))
                              .catch(() => {})
                              .finally(() => setIsRefreshingWalletPeek(false));
                          }}
                          title="Refresh live OpenRouter balance"
                        >
                          {isRefreshingWalletPeek ? '…' : '↻'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="saar-btn saar-btn-sm"
                        onClick={() => {
                          setIsWalletPopoverOpen(false);
                          setActiveTab('settings');
                        }}
                      >
                        Manage →
                      </button>
                      <button
                        type="button"
                        className="saar-btn saar-btn-sm saar-btn-ghost"
                        onClick={() => setIsWalletPopoverOpen(false)}
                        aria-label="Close wallet panel"
                      >
                        ✕
                      </button>
                    </div>
                  </div>

                  {saarKeyedProviderIds.length === 0 ? (
                    <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                      No API keys saved yet. Open Manage to add keys.
                    </div>
                  ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 7 }}>
                      {saarKeyedProviderIds.map((labId) => {
                        const w = yantraRegistry.getProviderWallet(labId);
                        const parts = formatPeekWalletParts(w);
                        const badgeBg = w?.exhausted
                          ? '#9E2A1C'
                          : w?.mode === 'live_api'
                          ? '#1D6B42'
                          : w?.mode === 'self_tracked'
                          ? '#5C4033'
                          : '#6D6860';
                        return (
                          <div
                            key={labId}
                            style={{
                              padding: '8px 10px',
                              borderRadius: 8,
                              background: 'var(--chassis-bg)',
                              border: w?.exhausted
                                ? '1px solid var(--agni-vermilion)'
                                : '1px solid var(--paper-border)',
                              display: 'grid',
                              gridTemplateColumns: 'minmax(0, 1fr)',
                              gap: 3,
                              minWidth: 0
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 8,
                                minWidth: 0
                              }}
                            >
                              <strong
                                style={{
                                  fontFamily: 'var(--font-serif)',
                                  fontSize: 15,
                                  color: 'var(--ink)',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap'
                                }}
                              >
                                {formatWalletProviderTitle(labId, w)}
                              </strong>
                              <span
                                style={{
                                  fontFamily: 'var(--font-mono)',
                                  fontSize: 9,
                                  fontWeight: 700,
                                  letterSpacing: '0.05em',
                                  padding: '2px 6px',
                                  borderRadius: 4,
                                  background: badgeBg,
                                  color: '#FFFFFF',
                                  flexShrink: 0
                                }}
                              >
                                {w?.exhausted
                                  ? '402'
                                  : w?.mode === 'live_api'
                                  ? 'LIVE'
                                  : w?.mode === 'self_tracked'
                                  ? 'TRACKED'
                                  : 'SPEND'}
                              </span>
                            </div>
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'baseline',
                                gap: 8,
                                flexWrap: 'wrap',
                                minWidth: 0
                              }}
                            >
                              <span
                                style={{
                                  fontFamily: 'var(--font-mono)',
                                  fontSize: 12,
                                  fontWeight: 700,
                                  color: 'var(--ink)'
                                }}
                              >
                                {parts.primary}
                              </span>
                              <span
                                style={{
                                  fontFamily: 'var(--font-mono)',
                                  fontSize: 10,
                                  color: 'var(--ink-muted)'
                                }}
                              >
                                {parts.secondary}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {saarRecentLedger.length > 0 && (
                    <div
                      style={{
                        borderTop: '1px solid var(--paper-border)',
                        paddingTop: 8,
                        display: 'grid',
                        gridTemplateColumns: 'minmax(0, 1fr)',
                        gap: 5,
                        minWidth: 0
                      }}
                    >
                      <div
                        style={{
                          fontFamily: 'var(--font-mono)',
                          fontSize: 9.5,
                          fontWeight: 700,
                          color: 'var(--ink-muted)',
                          letterSpacing: '0.07em'
                        }}
                      >
                        RECENT RUNS ({saarWalletSummary.ledgerCount} TOTAL)
                      </div>
                      {saarRecentLedger.map((row) => (
                        <div
                          key={row.id}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'minmax(0, 1fr) auto',
                            alignItems: 'center',
                            gap: 10,
                            padding: '4px 6px',
                            borderRadius: 5,
                            background: 'var(--chassis-bg)',
                            fontFamily: 'var(--font-mono)',
                            fontSize: 10,
                            color: 'var(--ink)',
                            minWidth: 0
                          }}
                        >
                          <span
                            title={`${row.capability} · ${row.modelId}`}
                            style={{
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap'
                            }}
                          >
                            <span style={{ color: 'var(--wood)', fontWeight: 700 }}>
                              {row.capability}
                            </span>
                            {' · '}
                            {row.modelId}
                          </span>
                          <strong style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                            ${row.actualCostUsd.toFixed(5)}
                          </strong>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <nav className="saar-nav" aria-label="Saar Sections">
            <button
              className={`saar-nav-btn ${activeTab === 'vault' ? 'active' : ''}`}
              onClick={() => setActiveTab('vault')}
            >
              Tapes ({vault.audios.length})
            </button>
            <button
              className={`saar-nav-btn ${activeTab === 'manthan' ? 'active' : ''}`}
              onClick={() => setActiveTab('manthan')}
            >
              Manthan ({vault.mannans.length})
            </button>
            <button
              className={`saar-nav-btn ${activeTab === 'settings' ? 'active' : ''}`}
              onClick={() => setActiveTab('settings')}
            >
              Keys
            </button>
          </nav>

          <ProfileAvatar
            user={authProfile}
            onClick={() => setActiveTab('settings')}
          />

          <button
            type="button"
            className="saar-btn saar-btn-sm"
            onClick={handleGracefulLogout}
            title="Lock Key Vault and sign out of Saar"
          >
            Log Out
          </button>

          <div className="saar-braun-matrix" aria-hidden="true">
            {Array.from({ length: 18 }).map((_, i) => (
              <span key={i} />
            ))}
          </div>
        </div>
      </header>

      {isOfflineMode && (
        <div
          style={{
            padding: '9px 14px',
            margin: '8px 0 10px',
            borderRadius: 8,
            background: 'rgba(92, 64, 51, 0.1)',
            border: '1px solid var(--wood)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            fontSize: 13.5
          }}
        >
          <span>
            <strong>✈ Airplane / Offline Mode</strong> — Recording, local playback, and reading
            Folios work offline.
            {offlineQueuedCount > 0
              ? ` ${offlineQueuedCount} new tape(s) queued to auto-sync when back online.`
              : ' Cloud sync will resume automatically when online.'}
          </span>
          {manualOfflineMode && (
            <button
              type="button"
              className="saar-btn saar-btn-sm"
              onClick={toggleAirplaneMode}
            >
              Go Online &amp; Sync
            </button>
          )}
        </div>
      )}

      {/* Non-Blocking Key Vault Banner (opens in-app modal instead of unmounting Saar) */}
      {!isVaultUnlocked && activeTab !== 'settings' && (
        <div
          style={{
            padding: '10px 14px',
            margin: '8px 0 12px',
            borderRadius: 8,
            background: 'rgba(232, 122, 54, 0.1)',
            border: '1px solid var(--kesari-saffron)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            fontSize: 14
          }}
        >
          <span>
            {vaultStatus === 'unconfigured'
              ? 'No Ecosystem Key Vault configured yet — browse tapes & Folios freely, or set up your Key Vault to run AI stages.'
              : 'Key Vault is locked — browse tapes & Folios freely, or unlock your Ecosystem Key Vault to run AI stages.'}
          </span>
          <button
            type="button"
            className="saar-btn saar-btn-terracotta saar-btn-sm"
            onClick={() =>
              openKeyVaultUnlockPrompt(
                vaultStatus === 'unconfigured'
                  ? 'Create a new Ecosystem Key Vault or scan your cloud drive for an existing vault.'
                  : 'Unlock your Ecosystem Key Vault to enable cloud AI models.'
              )
            }
          >
            {vaultStatus === 'unconfigured' ? 'Set Up Key Vault' : 'Unlock Key Vault'}
          </button>
        </div>
      )}

      {activeTab === 'vault' && (
        <div
          className="saar-atelier"
          style={isFolioExpanded ? { gridTemplateColumns: 'minmax(0, 1fr)' } : undefined}
        >
          <aside
            className="saar-deck"
            style={isFolioExpanded ? { display: 'none' } : undefined}
          >
            <div className="saar-aperture">
              <div className="saar-aperture-top">
                <span>
                  {getCodecBadge(activeAudio)}
                  {activeAudio ? ` · ${formatBytesCompact(activeAudio.sizeBytes)}` : ''} ·{' '}
                  {vaultProviderLabel}
                </span>
                <div className="saar-leds">
                  <span className="saar-led-item">
                    <i className={`saar-led-dot ${audioShrutis.length > 0 ? 'on' : ''}`} />
                    SHR
                  </span>
                  <span className="saar-led-item">
                    <i className={`saar-led-dot ${audioSmarans.length > 0 ? 'on' : ''}`} />
                    SMR
                  </span>
                  <span className="saar-led-item">
                    <i className={`saar-led-dot ${audioMannans.length > 0 ? 'on' : ''}`} />
                    MNN
                  </span>
                </div>
              </div>

              <div className={`saar-aperture-stream ${isError ? 'error' : ''}`}>
                <span>
                  {recState !== 'idle'
                    ? `${recState === 'paused' ? 'PAUSED' : 'REC'} ${formatTimer(
                        recSeconds
                      )} · ${postureSelection.toUpperCase()}`
                    : statusNote}
                </span>
                {(recState === 'recording' || isProcessing) && (
                  <span className="saar-vu" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                    <span />
                  </span>
                )}
              </div>
            </div>

            <div className="saar-deck-rags">
              <div
                className="saar-mini-rag"
                onClick={() => {
                  setPushedManifest(null);
                  setIsKshanSyncOpen(true);
                }}
                title="Tap to open Kshan transfer & storage monitor"
              >
                <div className="saar-mini-rag-row">
                  <span>KSHAN FLASH</span>
                  <span className={`saar-rag-dot is-${kshanRag.level}`} />
                </div>
                <strong style={{ fontSize: 10, color: 'var(--ink)' }}>
                  {kshanLinkState === 'disconnected'
                    ? 'Tap to Sync'
                    : `${kshanRag.percent}% · ${formatBytesCompact(kshanRag.usedBytes)}`}
                </strong>
              </div>

              <div
                className="saar-mini-rag"
                onClick={() => setActiveTab('settings')}
                title="Tap to manage Vault cap or purge distilled audio"
              >
                <div className="saar-mini-rag-row">
                  <span>SAAR VAULT</span>
                  <span className={`saar-rag-dot is-${vaultRag.level}`} />
                </div>
                <strong style={{ fontSize: 10, color: 'var(--ink)' }}>
                  {vaultRag.percent}% · {formatBytesCompact(vaultRag.usedBytes)}
                </strong>
              </div>
            </div>

            <div className="saar-instrument-row">
              <div className="saar-dial-wrap">
                <div className="saar-dial-labels">
                  <span
                    className={`saar-dial-label ${runMode === 'shruti_only' ? 'active' : ''}`}
                    onClick={() => setRunMode('shruti_only')}
                  >
                    SHR
                  </span>
                  <span
                    className={`saar-dial-label ${runMode === 'shruti_smaran' ? 'active' : ''}`}
                    onClick={() => setRunMode('shruti_smaran')}
                  >
                    SMR
                  </span>
                  <span
                    className={`saar-dial-label ${runMode === 'all_3' ? 'active' : ''}`}
                    onClick={() => setRunMode('all_3')}
                  >
                    MNN
                  </span>
                </div>
                <button
                  type="button"
                  className="saar-knob"
                  style={{ transform: `rotate(${knobRotationDeg()}deg)` }}
                  onClick={cycleRunMode}
                  title="Tap to switch Shruti / Smaran / Mannan depth"
                  aria-label="Distillation depth knob"
                />
                <span className="saar-knob-caption">
                  {runMode === 'shruti_only'
                    ? 'Shruti Only'
                    : runMode === 'shruti_smaran'
                    ? 'Shruti + Smaran'
                    : 'All 3 Stages'}
                </span>
              </div>

              <div className="saar-actions-col">
                {recState === 'idle' ? (
                  <div className="saar-lever-row">
                    <div
                      className="saar-lever-switch"
                      data-pos={captureMode}
                      role="switch"
                      aria-checked={captureMode === 'import'}
                      aria-label="Toggle between Record and Import"
                      onClick={() =>
                        setCaptureMode((m) => (m === 'record' ? 'import' : 'record'))
                      }
                    >
                      <div className="saar-lever-track">
                        <div className="saar-lever-stalk" />
                      </div>
                      <div className="saar-lever-labels">
                        <span className={captureMode === 'record' ? 'is-selected' : ''}>REC</span>
                        <span className={captureMode === 'import' ? 'is-selected' : ''}>IMP</span>
                      </div>
                    </div>

                    {captureMode === 'record' ? (
                      <button
                        className="saar-btn saar-btn-terracotta"
                        style={{ flex: 1 }}
                        onClick={handleStartRecording}
                      >
                        ● Record
                      </button>
                    ) : (
                      <label className="saar-btn saar-btn-terracotta" style={{ flex: 1 }}>
                        + Import Voice
                        <input
                          type="file"
                          accept=".wav,.m4a,.aac,.ogg,.webm,.flac,audio/wav,audio/mp4,audio/aac,audio/ogg,audio/webm,audio/flac"
                          className="saar-file-input"
                          onChange={onAudioUpload}
                        />
                      </label>
                    )}
                  </div>
                ) : (
                  <div className="saar-capture-pair">
                    <button
                      className="saar-btn saar-btn-terracotta"
                      onClick={handleStopAndSaveRecording}
                    >
                      ■ Save
                    </button>
                    <button className="saar-btn" onClick={handlePauseResumeRecording}>
                      {recState === 'paused' ? 'Resume' : 'Pause'}
                    </button>
                  </div>
                )}

                <div className="saar-capture-pair">
                  <button
                    className={
                      recState === 'idle' && isProcessing ? 'saar-btn saar-btn-danger' : 'saar-btn'
                    }
                    onClick={
                      recState !== 'idle'
                        ? handleCancelRecording
                        : isProcessing
                        ? handleAbortProcessing
                        : processSelectedAudio
                    }
                    disabled={recState === 'idle' && !isProcessing && !activeAudio}
                  >
                    {recState !== 'idle'
                      ? 'Cancel'
                      : isProcessing
                      ? '■ Stop'
                      : 'Run Tape'}
                  </button>

                  <button
                    className="saar-btn"
                    onClick={() => {
                      setPushedManifest(null);
                      setIsKshanSyncOpen(true);
                    }}
                  >
                    ⇄ Kshan
                  </button>
                </div>

                {recState === 'idle' && (
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm"
                    style={{ width: '100%' }}
                    disabled={isProcessing || !activeAudio}
                    onClick={() => void handleRunRambleCapture(false)}
                    title="1-Pass Audio → Clean Prose (strips filler words & executes spoken edits directly from audio)"
                  >
                    ✦ Ramble Polish (1-Pass)
                  </button>
                )}
              </div>
            </div>

            <div className="saar-rocker-group">
              <div style={{ display: 'grid', gap: 4 }}>
                <div
                  className="saar-rocker"
                  style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}
                  role="group"
                  aria-label="Processing Mode"
                >
                  {(
                    [
                      { id: 'cheapest', label: 'Economy' },
                      { id: 'fastest', label: 'Fast' },
                      { id: 'best_quality', label: 'Studio' }
                    ] as Array<{ id: RoutingGoal; label: string }>
                  ).map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      className={`saar-rocker-btn ${processingGoal === mode.id ? 'active' : ''}`}
                      onClick={() => handleChangeProcessingGoal(mode.id)}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
                {activeAudio && isVaultUnlocked && activeAudioPlan && (
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                      fontFamily: 'var(--font-mono)',
                      fontSize: 9.5,
                      color: 'var(--ink-muted)',
                      padding: '0 2px'
                    }}
                  >
                    <span>{formatCompactPlanEstimate(activeAudioPlan)}</span>
                    <span style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}>
                      {isDeckModelPinned && (
                        <button
                          type="button"
                          onClick={() => setIsDeckModelPinned(false)}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            padding: 0,
                            fontFamily: 'var(--font-mono)',
                            fontSize: 9.5,
                            color: 'var(--agni-vermilion)',
                            cursor: 'pointer',
                            textDecoration: 'underline'
                          }}
                          title="Return to automatic Goal routing"
                        >
                          PINNED (Auto)
                        </button>
                      )}
                      {activeAudioPlan.openRouterFreeOnlyActive && (
                        <span style={{ color: 'var(--agni-vermilion)' }}>FREE TIER</span>
                      )}
                    </span>
                  </div>
                )}
              </div>
              <div className="saar-meta-strip">
                <label style={{ width: '100%' }}>
                  SHRUTI MODEL:{' '}
                  <select
                    className="saar-inline-select"
                    value={activeShrutiModelId}
                    disabled={!canPickStageModel}
                    onChange={(e) => {
                      setShrutiModelId(e.target.value);
                      setIsDeckModelPinned(true);
                    }}
                  >
                    {shrutiModels.length === 0 ? (
                      <option value="">
                        {vaultStatus === 'unconfigured' ? 'Set up Key Vault' : isVaultUnlocked ? 'No keyed Shruti model' : 'Unlock Key Vault'}
                      </option>
                    ) : (
                      shrutiModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))
                    )}
                  </select>
                </label>
              </div>

              {(runMode === 'shruti_smaran' || runMode === 'all_3') && (
                <div className="saar-meta-strip">
                  <label style={{ width: '100%' }}>
                    SMARAN MODEL:{' '}
                    <select
                      className="saar-inline-select"
                      value={activeSmaranModelId}
                      disabled={!canPickStageModel}
                      onChange={(e) => {
                      setSmaranModelId(e.target.value);
                      setIsDeckModelPinned(true);
                    }}
                    >
                      {smaranModels.length === 0 ? (
                        <option value="">
                          {vaultStatus === 'unconfigured' ? 'Set up Key Vault' : isVaultUnlocked ? 'No keyed Smaran model' : 'Unlock Key Vault'}
                        </option>
                      ) : (
                        smaranModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                </div>
              )}

              {runMode === 'all_3' && (
                <div className="saar-meta-strip">
                  <label style={{ width: '100%' }}>
                    MANNAN MODEL:{' '}
                    <select
                      className="saar-inline-select"
                      value={activeMannanModelId}
                      disabled={!canPickStageModel}
                      onChange={(e) => setMannanModelId(e.target.value)}
                    >
                      {mannanModels.length === 0 ? (
                        <option value="">
                          {vaultStatus === 'unconfigured' ? 'Set up Key Vault' : isVaultUnlocked ? 'No keyed Mannan model' : 'Unlock Key Vault'}
                        </option>
                      ) : (
                        mannanModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                </div>
              )}

              <div className="saar-meta-strip">
                <label style={{ minWidth: 0, maxWidth: '100%' }}>
                  LANG:{' '}
                  <select
                    className="saar-inline-select"
                    value={languageHint}
                    onChange={(e) => setLanguageHint(e.target.value)}
                  >
                    <option value="auto">Auto / Hinglish</option>
                    {enabledLanguages.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label style={{ minWidth: 0, maxWidth: '100%' }}>
                  KSHAN:{' '}
                  <select
                    className="saar-inline-select"
                    value={postureSelection}
                    onChange={(e) => setPostureSelection(e.target.value as PostureSelection)}
                  >
                    <option value="auto">Auto-Detect</option>
                    <option value="swayam">Swayam</option>
                    <option value="samwad">Samwad</option>
                    <option value="vyakhya">Vyakhya</option>
                  </select>
                </label>
              </div>

              {(activeShrutiModel?.protocol === 'local' ||
                activeAudio?.posture === 'vyakhya' ||
                postureSelection === 'vyakhya') && (
                <div className="saar-meta-strip" style={{ paddingTop: 2 }}>
                  {activeShrutiModel?.protocol === 'local' && (
                    <label style={{ minWidth: 0, maxWidth: '100%' }}>
                      WHISPER:{' '}
                      <select
                        className="saar-inline-select"
                        value={whisperModel}
                        onChange={(e) => setWhisperModel(e.target.value as WhisperModelSize)}
                      >
                        <option value="base">Base (Fast)</option>
                        <option value="small">Small (Hinglish)</option>
                      </select>
                    </label>
                  )}

                  {(activeAudio?.posture === 'vyakhya' || postureSelection === 'vyakhya') && (
                    <label style={{ minWidth: 0, maxWidth: '100%' }}>
                      SPEAKERS:{' '}
                      <select
                        className="saar-inline-select"
                        value={vyakhyaDiarize ? 'on' : 'off'}
                        onChange={(e) => setVyakhyaDiarize(e.target.value === 'on')}
                      >
                        <option value="off">Single</option>
                        <option value="on">Multi-Speaker</option>
                      </select>
                    </label>
                  )}
                </div>
              )}
            </div>

            <div className="saar-tapes">
              <div className="saar-deck-heading">
                <span>Tape Archive ({vault.audios.length})</span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {vault.audios.length > 0 && (
                    <button
                      type="button"
                      className="saar-btn saar-btn-sm saar-btn-ghost"
                      onClick={() => {
                        setIsBulkSelectingTapes((prev) => {
                          if (prev) setSelectedTapeIds([]);
                          return !prev;
                        });
                      }}
                      title="Select multiple tapes to clean up"
                    >
                      {isBulkSelectingTapes ? 'Done' : 'Select'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm saar-btn-ghost"
                    onClick={() => void syncWorkspaceArchive()}
                    title="Sync tapes and artifacts from your Workspace Archive"
                  >
                    ↻ Sync
                  </button>
                </div>
              </div>

              {isBulkSelectingTapes && vault.audios.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    flexWrap: 'wrap',
                    marginBottom: 8,
                    padding: '6px 8px',
                    borderRadius: 7,
                    background: 'var(--paper-bg)',
                    border: '1px solid var(--paper-border)'
                  }}
                >
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm"
                    onClick={() => {
                      const allSelected = selectedTapeIds.length === vault.audios.length;
                      setSelectedTapeIds(allSelected ? [] : vault.audios.map((a) => a.id));
                    }}
                  >
                    {selectedTapeIds.length === vault.audios.length ? 'Clear All' : 'Select All'}
                  </button>
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm saar-btn-danger"
                    disabled={selectedTapeIds.length === 0}
                    onClick={() => void handleBulkDeleteSelectedTapes()}
                  >
                    Delete ({selectedTapeIds.length})
                  </button>
                </div>
              )}

              {vault.audios.length === 0 ? (
                <p style={{ fontSize: 13.5, color: 'var(--ink-muted)', margin: '6px 0 0' }}>
                  No recordings yet. Flip the lever to <strong>REC</strong>/<strong>IMP</strong> or
                  tap <strong>⇄ Kshan</strong>.
                </p>
              ) : (
                <div className="saar-tape-list">
                  {vault.audios.map((a) => {
                    const isChecked = selectedTapeIds.includes(a.id);
                    return (
                      <div
                        key={a.id}
                        onClick={() => {
                          if (isBulkSelectingTapes) {
                            setSelectedTapeIds((prev) =>
                              prev.includes(a.id)
                                ? prev.filter((id) => id !== a.id)
                                : [...prev, a.id]
                            );
                          } else {
                            setSelectedAudioId(a.id);
                          }
                        }}
                        className={`saar-tape-item ${a.id === selectedAudioId && !isBulkSelectingTapes ? 'selected' : ''}`}
                      >
                        {isBulkSelectingTapes && (
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => {}}
                            style={{ flexShrink: 0, accentColor: 'var(--agni-vermilion)' }}
                            aria-label={`Select ${a.title}`}
                          />
                        )}
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="saar-tape-title">{a.title}</div>
                          <div className="saar-tape-meta">
                            {getCodecBadge(a)} · {a.posture} · {formatBytesCompact(a.sizeBytes)}
                          </div>
                        </div>
                        {!isBulkSelectingTapes && (
                          <button
                            className="saar-btn saar-btn-sm saar-btn-ghost"
                            style={{ flexShrink: 0 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteAudio(a);
                            }}
                            title="Delete tape"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>

          <main className="saar-paper">
            {activeAudio ? (
              <>
                <div className="saar-paper-head">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <h2 className="saar-paper-title">{activeAudio.title}</h2>
                    <div className="saar-tape-meta" style={{ marginTop: 4 }}>
                      {getCodecBadge(activeAudio)} · {formatBytesCompact(activeAudio.sizeBytes)} ·
                      POSTURE:{' '}
                      <button
                        type="button"
                        className="saar-inline-select"
                        onClick={() => handleCycleTapePosture(activeAudio)}
                        title="Tap to switch Swayam / Samwad / Vyakhya"
                      >
                        {activeAudio.posture.toUpperCase()} ▾
                      </button>
                    </div>
                  </div>
                  <div className="saar-run-actions">
                    {isProcessing && (
                      <button
                        type="button"
                        className="saar-btn saar-btn-sm saar-btn-danger"
                        onClick={handleAbortProcessing}
                        title="Abort the current running stage or translation"
                      >
                        ■ Stop
                      </button>
                    )}
                    <button
                      className="saar-btn saar-btn-sm"
                      onClick={() => setIsFolioExpanded((v) => !v)}
                      title={isFolioExpanded ? 'Restore Instrument Deck' : 'Expand Reader Full-Width'}
                    >
                      {isFolioExpanded ? '⤡ Deck' : '⤢ Expand'}
                    </button>
                    <button
                      className="saar-btn saar-btn-sm"
                      onClick={() => handleToggleListen(activeAudio)}
                    >
                      {showPlayer ? 'Hide Audio' : 'Listen'}
                    </button>
                    <button
                      className="saar-btn saar-btn-sm"
                      onClick={() => handleRenameAudio(activeAudio)}
                    >
                      Rename
                    </button>
                  </div>
                </div>

                {showPlayer && playbackUrl && (
                  <div style={{ marginBottom: 14 }}>
                    <audio
                      controls
                      autoPlay
                      playsInline
                      controlsList="nodownload"
                      src={playbackUrl}
                      onError={() =>
                        setStatusNote('Error: Browser could not decode this audio format for playback.')
                      }
                      style={{ width: '100%' }}
                    />
                  </div>
                )}

                <FolioReader
                  shrutiRuns={shrutiFolioRuns}
                  smaranRuns={smaranFolioRuns}
                  mannanRuns={mannanFolioRuns}
                  activeSheet={activeSheet}
                  onChangeSheet={setActiveSheet}
                  formFactor={formFactor}
                />
              </>
            ) : (
              <div style={{ padding: '24px 0', color: 'var(--ink-muted)' }}>
                <h2 className="saar-paper-title" style={{ marginBottom: 8 }}>
                  Ready for Distillation
                </h2>
                <p className="saar-prose" style={{ color: 'var(--ink-muted)' }}>
                  Flip the lever on the instrument deck to record a voice note, import a compliant
                  audio file, or tap <strong>⇄ Kshan</strong> to pull recordings from your Kshan
                  device.
                </p>
              </div>
            )}
          </main>
        </div>
      )}

      {activeTab === 'manthan' && (
        <div className="saar-atelier">
          <aside className="saar-deck">
            <div className="saar-aperture">
              <div className="saar-aperture-top">
                <span>MANTHAN CHURN · {manthanProviderLabel}</span>
                <span>
                  {selectedShrutiIds.length} SHR · {selectedSmaranIds.length} SMR ·{' '}
                  {selectedPdfIds.length} PDF · {selectedSketchIds.length} SKT
                </span>
              </div>
              <div className={`saar-aperture-stream ${isError ? 'error' : ''}`}>
                <span>{statusNote}</span>
                {isMixing && (
                  <span className="saar-vu" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                    <span />
                  </span>
                )}
              </div>
            </div>

            <div className="saar-rocker-group">
              <div className="saar-meta-strip">
                <label style={{ width: '100%' }}>
                  MANTHAN MODEL:{' '}
                  <select
                    className="saar-inline-select"
                    value={activeMannanModelId}
                    disabled={!canPickStageModel}
                    onChange={(e) => setMannanModelId(e.target.value)}
                  >
                    {mannanModels.length === 0 ? (
                      <option value="">
                        {vaultStatus === 'unconfigured' ? 'Set up Key Vault' : isVaultUnlocked ? 'No keyed Mannan model' : 'Unlock Key Vault'}
                      </option>
                    ) : (
                      mannanModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))
                    )}
                  </select>
                </label>
              </div>

              <div
                className="saar-rocker"
                style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' }}
                role="group"
                aria-label="Manthan Mode"
              >
                <button
                  type="button"
                  className={`saar-rocker-btn ${mixMode === 'new' ? 'active' : ''}`}
                  onClick={() => setMixMode('new')}
                >
                  New Mannan
                </button>
                <button
                  type="button"
                  className={`saar-rocker-btn ${mixMode === 'existing' ? 'active' : ''}`}
                  onClick={() => setMixMode('existing')}
                >
                  Merge Existing
                </button>
              </div>

              <div className="saar-capture-pair" style={{ marginTop: 2 }}>
                <label className="saar-btn">
                  + PDF / Doc
                  <input
                    type="file"
                    accept=".pdf,.txt,.md"
                    className="saar-file-input"
                    onChange={onPdfUpload}
                  />
                </label>
                <button
                  type="button"
                  className="saar-btn"
                  onClick={() => setIsSketchModalOpen(true)}
                  title="Draw a sketch with Apple Pencil, touch, or mouse to include in Manthan"
                >
                  + Sketch
                </button>
              </div>

              <button
                className={isMixing ? 'saar-btn saar-btn-danger' : 'saar-btn saar-btn-terracotta'}
                style={{ width: '100%', marginTop: 4 }}
                onClick={isMixing ? handleAbortManthan : runManthanMix}
              >
                {isMixing
                  ? '■ Stop'
                  : mixMode === 'existing'
                  ? 'Merge Mannan'
                  : 'Churn Mannan'}
              </button>
            </div>

            {mixMode === 'existing' && vault.mannans.length > 0 && (
              <div className="saar-meta-strip" style={{ marginTop: 8 }}>
                <label style={{ width: '100%' }}>
                  TARGET MANNAN:{' '}
                  <select
                    className="saar-inline-select"
                    value={targetMannanId}
                    onChange={(e) => setTargetMannanId(e.target.value)}
                  >
                    {vault.mannans.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            {(vault.shrutis.length + vault.smarans.length + vault.pdfs.length > 0) && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  flexWrap: 'wrap',
                  marginTop: 10,
                  padding: '6px 8px',
                  borderRadius: 7,
                  background: 'var(--paper-bg)',
                  border: '1px solid var(--paper-border)'
                }}
              >
                <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm"
                    onClick={() => {
                      const totalAvailable =
                        vault.shrutis.length + vault.smarans.length + vault.pdfs.length;
                      const totalSelected =
                        selectedShrutiIds.length + selectedSmaranIds.length + selectedPdfIds.length;
                      if (totalSelected === totalAvailable) {
                        setSelectedShrutiIds([]);
                        setSelectedSmaranIds([]);
                        setSelectedPdfIds([]);
                      } else {
                        setSelectedShrutiIds(vault.shrutis.map((s) => s.id));
                        setSelectedSmaranIds(vault.smarans.map((s) => s.id));
                        setSelectedPdfIds(vault.pdfs.map((p) => p.id));
                      }
                    }}
                  >
                    {selectedShrutiIds.length + selectedSmaranIds.length + selectedPdfIds.length ===
                    vault.shrutis.length + vault.smarans.length + vault.pdfs.length
                      ? 'Clear All'
                      : 'Select All'}
                  </button>
                </div>
                <button
                  type="button"
                  className="saar-btn saar-btn-sm saar-btn-danger"
                  disabled={
                    selectedShrutiIds.length + selectedSmaranIds.length + selectedPdfIds.length === 0
                  }
                  onClick={() => void handleBulkDeleteManthanSources()}
                  title="Select All, uncheck items you want to keep, then Delete Selected"
                >
                  Delete Selected (
                  {selectedShrutiIds.length + selectedSmaranIds.length + selectedPdfIds.length})
                </button>
              </div>
            )}

            <div className="saar-manthan-groups">
              <div className="saar-source-col">
                <div className="saar-deck-heading">Shruti Transcripts ({vault.shrutis.length})</div>
                {vault.shrutis.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--ink-muted)', margin: 0 }}>None yet.</p>
                ) : (
                  vault.shrutis.map((sh) => {
                    const parentAudio = vault.audios.find((a) => a.id === sh.audioId);
                    return (
                      <label key={sh.id} className="saar-check-row">
                        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                          <input
                            type="checkbox"
                            checked={selectedShrutiIds.includes(sh.id)}
                            onChange={(e) =>
                              setSelectedShrutiIds((prev) =>
                                e.target.checked
                                  ? [...prev, sh.id]
                                  : prev.filter((x) => x !== sh.id)
                              )
                            }
                          />{' '}
                          <strong>{sh.engineUsed}</strong>
                          {parentAudio ? ` · ${parentAudio.title}` : ''}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>

              <div className="saar-source-col">
                <div className="saar-deck-heading">Smaran Reflections ({vault.smarans.length})</div>
                {vault.smarans.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--ink-muted)', margin: 0 }}>None yet.</p>
                ) : (
                  vault.smarans.map((s) => (
                    <label key={s.id} className="saar-check-row">
                      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                        <input
                          type="checkbox"
                          checked={selectedSmaranIds.includes(s.id)}
                          onChange={(e) =>
                            setSelectedSmaranIds((prev) =>
                              e.target.checked ? [...prev, s.id] : prev.filter((x) => x !== s.id)
                            )
                          }
                        />{' '}
                        {s.title}
                      </span>
                    </label>
                  ))
                )}
              </div>

              <div className="saar-source-col">
                <div className="saar-deck-heading">Sketches ({(vault.sketches || []).length})</div>
                {(vault.sketches || []).length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--ink-muted)', margin: 0 }}>
                    Tap + Sketch above to draw a diagram.
                  </p>
                ) : (
                  (vault.sketches || []).map((sk: SketchSourceItem) => (
                    <div key={sk.id} className="saar-check-row" style={{ alignItems: 'center' }}>
                      <label
                        style={{
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          minWidth: 0,
                          flex: 1
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={selectedSketchIds.includes(sk.id)}
                          onChange={(e) =>
                            setSelectedSketchIds((prev) =>
                              e.target.checked
                                ? [...prev, sk.id]
                                : prev.filter((x) => x !== sk.id)
                            )
                          }
                        />
                        <img
                          src={sk.dataUrl}
                          alt={sk.title}
                          style={{
                            width: 44,
                            height: 26,
                            objectFit: 'cover',
                            borderRadius: 4,
                            border: '1px solid var(--paper-border)',
                            flexShrink: 0
                          }}
                        />
                        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                          {sk.title}
                          {sk.caption ? (
                            <small
                              style={{
                                display: 'block',
                                fontSize: 11,
                                color: 'var(--ink-muted)'
                              }}
                            >
                              {sk.caption}
                            </small>
                          ) : null}
                        </span>
                      </label>
                      <button
                        className="saar-btn saar-btn-sm saar-btn-ghost"
                        style={{ flexShrink: 0 }}
                        onClick={() => void handleDeleteSketch(sk.id)}
                      >
                        ✕
                      </button>
                    </div>
                  ))
                )}
              </div>

              <div className="saar-source-col">
                <div className="saar-deck-heading">PDFs &amp; Documents ({vault.pdfs.length})</div>
                {vault.pdfs.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--ink-muted)', margin: 0 }}>
                    Tap + PDF / Doc above.
                  </p>
                ) : (
                  vault.pdfs.map((p: PdfSourceItem) => (
                    <div key={p.id} className="saar-check-row">
                      <label style={{ cursor: 'pointer', minWidth: 0, overflowWrap: 'anywhere' }}>
                        <input
                          type="checkbox"
                          checked={selectedPdfIds.includes(p.id)}
                          onChange={(e) =>
                            setSelectedPdfIds((prev) =>
                              e.target.checked ? [...prev, p.id] : prev.filter((x) => x !== p.id)
                            )
                          }
                        />{' '}
                        {p.fileName}{' '}
                        <small
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 10,
                            color: 'var(--ink-muted)'
                          }}
                        >
                          ({(p.extractedText?.trim().length || 0).toLocaleString()} chars)
                        </small>
                      </label>
                      <button
                        className="saar-btn saar-btn-sm saar-btn-ghost"
                        style={{ flexShrink: 0 }}
                        onClick={() => handleDeletePdf(p.id)}
                      >
                        ✕
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </aside>

          <main className="saar-paper">
            <div className="saar-paper-head">
              <div style={{ minWidth: 0, flex: 1 }}>
                <h2 className="saar-paper-title">Manthan · Mannan Syntheses</h2>
                <div className="saar-tape-meta" style={{ marginTop: 4 }}>
                  {vault.mannans.length} SYNTHES{vault.mannans.length === 1 ? 'IS' : 'ES'} · 3D
                  BOOK FOLIO
                </div>
              </div>
              <div className="saar-run-actions">
                {vault.mannans.length > 0 && (
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm"
                    onClick={() => {
                      setIsManagingMannans((prev) => {
                        if (prev) setSelectedMannanIds([]);
                        return !prev;
                      });
                    }}
                  >
                    {isManagingMannans ? 'Done' : 'Select / Clean Up'}
                  </button>
                )}
                {(isProcessing || isMixing) && (
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm saar-btn-danger"
                    onClick={isMixing ? handleAbortManthan : handleAbortProcessing}
                    title="Stop active synthesis or translation"
                  >
                    ■ Stop
                  </button>
                )}
              </div>
            </div>

            {isManagingMannans && vault.mannans.length > 0 && (
              <div
                style={{
                  marginBottom: 14,
                  padding: 12,
                  borderRadius: 9,
                  background: 'var(--chassis-bg)',
                  border: '1px solid var(--deck-border)',
                  display: 'grid',
                  gap: 8
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap'
                  }}
                >
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm"
                    onClick={() => {
                      const allSel = selectedMannanIds.length === vault.mannans.length;
                      setSelectedMannanIds(allSel ? [] : vault.mannans.map((m) => m.id));
                    }}
                  >
                    {selectedMannanIds.length === vault.mannans.length ? 'Clear All' : 'Select All'}
                  </button>
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm saar-btn-danger"
                    disabled={selectedMannanIds.length === 0}
                    onClick={() => void handleBulkDeleteSelectedMannans()}
                  >
                    Delete Selected ({selectedMannanIds.length})
                  </button>
                </div>
                <div style={{ maxHeight: 190, overflowY: 'auto', display: 'grid', gap: 4 }}>
                  {vault.mannans.map((m) => (
                    <label
                      key={m.id}
                      className="saar-check-row"
                      style={{
                        background: 'var(--paper-bg)',
                        padding: '6px 9px',
                        borderRadius: 6,
                        border: '1px solid var(--paper-border)'
                      }}
                    >
                      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                        <input
                          type="checkbox"
                          checked={selectedMannanIds.includes(m.id)}
                          onChange={(e) =>
                            setSelectedMannanIds((prev) =>
                              e.target.checked
                                ? [...prev, m.id]
                                : prev.filter((id) => id !== m.id)
                            )
                          }
                          style={{ accentColor: 'var(--agni-vermilion)' }}
                        />{' '}
                        {m.title}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <FolioReader
              shrutiRuns={[]}
              smaranRuns={[]}
              mannanRuns={manthanFolioRuns}
              activeSheet="mannan"
              onChangeSheet={() => {}}
              formFactor={formFactor}
              singleSheetLabel="MANNAN SYNTHESES"
              emptyPlaceholder="Select any combination of Shruti transcripts, Smaran notes, and PDFs on the deck, then tap Churn Mannan."
            />

            {/* Bounded Brainstorming Thread (Grounded in Active Mannan & Selected Sources) */}
            <section
              style={{
                marginTop: 18,
                padding: 14,
                borderRadius: 10,
                border: '1px solid var(--deck-border)',
                background: 'var(--chassis-bg)',
                display: 'grid',
                gap: 10
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8
                }}
              >
                <div>
                  <strong style={{ fontFamily: 'var(--font-serif)', fontSize: 17 }}>
                    Manthan Brainstorm
                  </strong>
                  <span
                    style={{
                      marginLeft: 8,
                      fontFamily: 'var(--font-mono)',
                      fontSize: 9.5,
                      color: 'var(--ink-muted)'
                    }}
                  >
                    {Math.floor(chatTurns.length / 2)} / {MAX_BRAINSTORM_TURNS} TURNS
                  </span>
                </div>
                {chatTurns.length > 0 && (
                  <button
                    type="button"
                    className="saar-btn saar-btn-sm saar-btn-ghost"
                    onClick={() => setChatTurns([])}
                  >
                    Reset Thread
                  </button>
                )}
              </div>

              {chatTurns.length > 0 && (
                <div
                  style={{
                    maxHeight: 260,
                    overflowY: 'auto',
                    display: 'grid',
                    gap: 8,
                    padding: 8,
                    borderRadius: 8,
                    background: 'var(--paper-bg)',
                    border: '1px solid var(--paper-border)'
                  }}
                >
                  {chatTurns.map((turn) => (
                    <div
                      key={turn.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 7,
                        background:
                          turn.role === 'user' ? 'var(--chassis-bg)' : 'var(--shweta-white)',
                        border:
                          turn.role === 'user'
                            ? '1px solid var(--deck-border)'
                            : '1px solid rgba(232, 122, 54, 0.35)'
                      }}
                    >
                      <div
                        style={{
                          fontFamily: 'var(--font-mono)',
                          fontSize: 9,
                          color: 'var(--ink-muted)',
                          marginBottom: 4
                        }}
                      >
                        {turn.role === 'user' ? 'YOU' : 'SAAR'}
                      </div>
                      <div className="saar-prose" style={{ fontSize: 15 }}>
                        {turn.text}
                      </div>
                      {turn.role === 'assistant' && (
                        <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="saar-btn saar-btn-sm"
                            onClick={() => void handleAppendChatToMannan(turn.text)}
                          >
                            + Append to Mannan
                          </button>
                          <button
                            type="button"
                            className="saar-btn saar-btn-sm"
                            onClick={() => void handleSaveChatAsNewMannan(turn.text)}
                          >
                            Save as New Mannan
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  className="saar-input"
                  value={chatInput}
                  disabled={isChatBusy || chatTurns.length >= MAX_BRAINSTORM_TURNS * 2}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSendManthanChat();
                  }}
                  placeholder="Ask a follow-up grounded in your active Mannan & selected sources..."
                />
                <button
                  type="button"
                  className={isChatBusy ? 'saar-btn saar-btn-danger' : 'saar-btn saar-btn-terracotta'}
                  disabled={!isChatBusy && (!chatInput.trim() || chatTurns.length >= MAX_BRAINSTORM_TURNS * 2)}
                  onClick={() => {
                    if (isChatBusy) {
                      handleAbortChat();
                    } else {
                      void handleSendManthanChat();
                    }
                  }}
                >
                  {isChatBusy ? '■ Stop' : 'Ask'}
                </button>
              </div>
            </section>
          </main>
        </div>
      )}

      {activeTab === 'settings' && (
        <section className="saar-paper" style={{ maxWidth: 680 }}>
          <h2 className="saar-paper-title" style={{ marginBottom: 16 }}>
            Workspace &amp; Ecosystem Key Vault
          </h2>

          {pwaEnv.isIos && !pwaEnv.isStandalone && (
            <div className="saar-ios-banner">
              <strong>Install Saar on iPhone / iPad:</strong> Tap Safari’s{' '}
              <strong>Share (□↑)</strong> button and choose{' '}
              <strong>Add to Home Screen</strong> for full-screen offline PWA capture with
              Safari-safe AAC/MP4 recording.
            </div>
          )}

          <div style={{ marginBottom: 20 }}>
            <YantraKeyringPanel
              onVaultChange={syncModelsFromVault}
              onSwitchWorkspace={() => { resetInMemoryWorkspaceView(); setEntryGate('workspace'); }}
              onOpenUnlockModal={(reason) =>
                openKeyVaultUnlockPrompt(
                  reason || 'Unlock your Ecosystem Key Vault to manage keys and cloud models.'
                )
              }
            />
          </div>

          <div
            style={{
              marginBottom: 20,
              padding: 16,
              borderRadius: 10,
              background: 'var(--chassis-bg)',
              border: '1px solid var(--deck-border)',
              display: 'grid',
              gap: 10
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 20 }}>
                Processing Mode
              </h3>
              <p style={{ margin: '2px 0 0', fontSize: 13.5, color: 'var(--ink-muted)' }}>
                Choose Saar&apos;s default balance of cost, speed, and nuance. You can override this
                for any tape on the deck.
              </p>
            </div>
            <div
              className="saar-rocker"
              style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}
              role="group"
              aria-label="Default Processing Mode"
            >
              {(
                [
                  { id: 'cheapest', label: 'Economy' },
                  { id: 'fastest', label: 'Fast' },
                  { id: 'best_quality', label: 'Studio Quality' }
                ] as Array<{ id: RoutingGoal; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`saar-rocker-btn ${processingGoal === m.id ? 'active' : ''}`}
                  onClick={() => handleChangeProcessingGoal(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
              {processingGoal === 'cheapest'
                ? 'Economy: Lowest cost — uses free and efficient models automatically.'
                : processingGoal === 'fastest'
                ? 'Fast: Quickest turnaround — minimizes waiting time.'
                : 'Studio Quality: Maximum accuracy and nuance — best for complex notes and heavy code-mix.'}
            </div>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                fontSize: 13.5,
                cursor: 'pointer',
                paddingTop: 4,
                borderTop: '1px solid var(--paper-border)'
              }}
            >
              <input
                type="checkbox"
                checked={skipShrutiForSmaran}
                onChange={(e) => handleToggleSkipShruti(e.target.checked)}
                style={{ accentColor: 'var(--agni-vermilion)' }}
              />
              <span>
                Direct Smaran: skip verbatim Shruti when summarizing audio directly (reuses cached
                Shruti if already transcribed)
              </span>
            </label>
          </div>

          <div
            style={{
              marginBottom: 20,
              padding: 16,
              borderRadius: 10,
              background: 'var(--chassis-bg)',
              border: '1px solid var(--deck-border)',
              display: 'grid',
              gap: 12
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap'
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 20 }}>
                  Languages ({enabledLanguages.length} Active)
                </h3>
                <p style={{ margin: '2px 0 0', fontSize: 13.5, color: 'var(--ink-muted)' }}>
                  Controls capture hints and the Folio <strong>Translate ▾</strong> menu. Shruti
                  preserves original script (codemix); Smaran, Mannan &amp; Manthan stay in English.
                </p>
              </div>
              <button
                type="button"
                className="saar-btn saar-btn-sm saar-btn-ghost"
                onClick={handleResetLanguageRoster}
              >
                Reset Defaults
              </button>
            </div>

            {(['primary', 'indic', 'international'] as LanguageGroup[]).map((grp) => {
              const items = languageRoster.filter((l) => l.group === grp);
              if (items.length === 0) return null;
              const heading =
                grp === 'primary'
                  ? 'PRIMARY'
                  : grp === 'indic'
                  ? 'REGIONAL INDIC'
                  : 'INTERNATIONAL';
              return (
                <div key={grp} style={{ display: 'grid', gap: 6 }}>
                  <div
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10,
                      letterSpacing: '0.08em',
                      color: 'var(--wood)'
                    }}
                  >
                    {heading}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {items.map((lang) => (
                      <span
                        key={lang.code}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '4px 9px',
                          borderRadius: 7,
                          background: lang.enabled ? 'var(--paper-bg)' : 'transparent',
                          border: lang.enabled
                            ? '1px solid var(--agni-vermilion)'
                            : '1px solid var(--paper-border)',
                          fontSize: 14,
                          opacity: lang.enabled ? 1 : 0.65
                        }}
                      >
                        <label
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            cursor: 'pointer'
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={lang.enabled}
                            onChange={() => handleToggleLanguageEnabled(lang.code)}
                            style={{ accentColor: 'var(--agni-vermilion)' }}
                          />
                          <span>{lang.label}</span>
                          <span
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: 9.5,
                              color: 'var(--ink-muted)'
                            }}
                          >
                            {lang.code}
                          </span>
                        </label>
                        {lang.custom && (
                          <button
                            type="button"
                            className="saar-btn saar-btn-sm saar-btn-ghost"
                            style={{ padding: '0 3px', fontSize: 11, minHeight: 'auto' }}
                            onClick={() => handleRemoveCustomLanguage(lang.code)}
                            title={`Remove ${lang.label}`}
                          >
                            ✕
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 110px 130px auto',
                gap: 6,
                paddingTop: 8,
                borderTop: '1px solid var(--paper-border)',
                alignItems: 'center'
              }}
            >
              <input
                type="text"
                className="saar-input"
                value={newLangLabel}
                onChange={(e) => setNewLangLabel(e.target.value)}
                placeholder="Add language (e.g. Korean)"
              />
              <input
                type="text"
                className="saar-input"
                value={newLangCode}
                onChange={(e) => setNewLangCode(e.target.value)}
                placeholder="ko-KR"
                style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
              />
              <select
                className="saar-input"
                value={newLangGroup}
                onChange={(e) => setNewLangGroup(e.target.value as LanguageGroup)}
                style={{ fontSize: 13.5 }}
              >
                <option value="indic">Indic</option>
                <option value="international">International</option>
              </select>
              <button
                type="button"
                className="saar-btn saar-btn-sm"
                onClick={handleAddCustomLanguage}
              >
                + Add
              </button>
            </div>
          </div>

          <div
            style={{
              marginBottom: 20,
              padding: 16,
              borderRadius: 10,
              background: 'var(--chassis-bg)',
              border: '1px solid var(--deck-border)',
              display: 'grid',
              gap: 10
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap'
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 20 }}>
                  Offline &amp; Airplane Mode
                </h3>
                <p style={{ margin: '2px 0 0', fontSize: 13.5, color: 'var(--ink-muted)' }}>
                  Record and read Folios mid-flight with zero network errors; new tapes auto-sync
                  when you reconnect. Pre-cache Whisper on Wi-Fi for offline transcription.
                </p>
              </div>
              <button
                type="button"
                className={`saar-btn saar-btn-sm ${isOfflineMode ? 'saar-btn-terracotta' : ''}`}
                onClick={toggleAirplaneMode}
              >
                {isOfflineMode ? '✈ Airplane Mode: ON' : '✈ Enable Airplane Mode'}
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="saar-btn saar-btn-sm"
                disabled={isCachingWhisper || isOfflineMode}
                onClick={() => void handlePreloadOfflineWhisper('base')}
              >
                {isCachingWhisper ? 'Caching...' : 'Download Whisper Base (~75 MB)'}
              </button>
              <button
                type="button"
                className="saar-btn saar-btn-sm"
                disabled={isCachingWhisper || isOfflineMode}
                onClick={() => void handlePreloadOfflineWhisper('small')}
              >
                {isCachingWhisper ? 'Caching...' : 'Download Whisper Small (~240 MB)'}
              </button>
              {whisperCacheStatus && (
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 10.5,
                    color: 'var(--ink-muted)'
                  }}
                >
                  {whisperCacheStatus}
                </span>
              )}
            </div>
          </div>

          <div className="saar-rag-card">
            <div className="saar-rag-top">
              <span>SAAR STORAGE HEALTH</span>
              <span className={`saar-rag-badge is-${vaultRag.level}`}>
                {vaultRag.level.toUpperCase()} · {vaultRag.percent}%
              </span>
            </div>
            <div className="saar-rag-bar">
              <div
                className={`saar-rag-fill is-${vaultRag.level}`}
                style={{ width: `${vaultRag.percent}%` }}
              />
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                marginTop: 10
              }}
            >
              <span className="saar-rag-sub" style={{ margin: 0 }}>
                {vaultRag.label} · {vaultRag.reclaimableTapeCount} distilled tape(s) hold{' '}
                {formatBytesCompact(vaultRag.reclaimableAudioBytes)} raw audio
              </span>
              <button
                type="button"
                className="saar-btn saar-btn-sm"
                disabled={vaultRag.reclaimableTapeCount === 0}
                onClick={handlePurgeDistilledAudio}
              >
                Purge Audio of Distilled Tapes
              </button>
            </div>
          </div>
        </section>
      )}

      {pendingHeavyRun && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Processing Mode"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(28, 30, 33, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            zIndex: 1000
          }}
          onClick={() => setPendingHeavyRun(null)}
        >
          <div
            style={{
              maxWidth: 440,
              width: '100%',
              background: 'var(--paper-bg)',
              border: '1px solid var(--deck-border)',
              borderRadius: 12,
              padding: 20,
              display: 'grid',
              gap: 12,
              boxShadow: '0 12px 32px rgba(0, 0, 0, 0.22)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3
              style={{
                margin: 0,
                fontFamily: 'var(--font-serif)',
                fontSize: 22,
                color: 'var(--ink)'
              }}
            >
              Confirm Large Recording
            </h3>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-muted)', lineHeight: 1.45 }}>
              <strong>{pendingHeavyRun.audio.title}</strong> ({pendingHeavyRun.plan.workloadSummary}
              ). Choose a processing option to continue:
            </p>
            <div style={{ display: 'grid', gap: 8 }}>
              {pendingHeavyRun.plan.plans.map((opt) => {
                const costStr =
                  opt.pricingConfidence === 'free'
                    ? 'Free ($0.00)'
                    : typeof opt.estimatedCostUsd === 'number'
                    ? `~$${opt.estimatedCostUsd.toFixed(4)} (~₹${(opt.estimatedCostInr ?? 0).toFixed(2)})`
                    : 'Unlisted';
                const isDefault = opt.id === pendingHeavyRun.plan.selectedPlanId;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={isDefault ? 'saar-btn saar-btn-terracotta' : 'saar-btn'}
                    style={{ textAlign: 'left', display: 'grid', gap: 2 }}
                    onClick={() => {
                      const run = pendingHeavyRun;
                      setPendingHeavyRun(null);
                      if (run.kind === 'ramble') {
                        void executeRambleCapture(run.audio, run.plan.goal, opt.id);
                      } else {
                        void executeDirectSmaran(run.audio, run.plan.goal, opt.id);
                      }
                    }}
                  >
                    <span>
                      <strong>{opt.label}</strong>
                    </span>
                    <small style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, opacity: 0.9 }}>
                      ~{opt.estimatedLatencySec}s · {costStr}
                    </small>
                  </button>
                );
              })}
              <button
                type="button"
                className="saar-btn saar-btn-ghost"
                onClick={() => setPendingHeavyRun(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTargetAudio && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Tape Cleanup Options"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(28, 30, 33, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            zIndex: 1000
          }}
          onClick={() => setDeleteTargetAudio(null)}
        >
          <div
            style={{
              maxWidth: 420,
              width: '100%',
              background: 'var(--paper-bg)',
              border: '1px solid var(--deck-border)',
              borderRadius: 12,
              padding: 20,
              display: 'grid',
              gap: 12,
              boxShadow: '0 12px 32px rgba(0, 0, 0, 0.22)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3
              style={{
                margin: 0,
                fontFamily: 'var(--font-serif)',
                fontSize: 22,
                color: 'var(--ink)'
              }}
            >
              Clean Up Tape
            </h3>
            <p style={{ margin: 0, fontSize: 14.5, color: 'var(--ink-muted)', lineHeight: 1.45 }}>
              Choose how you want to clean up <strong>{deleteTargetAudio.title}</strong>:
            </p>
            <div style={{ display: 'grid', gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="saar-btn"
                onClick={() => void confirmPurgeRawAudioOnly(deleteTargetAudio)}
              >
                Purge Raw Audio Only (Keep All Text)
              </button>
              <button
                type="button"
                className="saar-btn saar-btn-danger"
                onClick={() => void confirmDeleteTapeAndOutputs(deleteTargetAudio)}
              >
                Delete Tape &amp; All Outputs Permanently
              </button>
              <button
                type="button"
                className="saar-btn saar-btn-ghost"
                onClick={() => setDeleteTargetAudio(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <KeyVaultUnlockModal
        isOpen={isVaultModalOpen}
        auth={yantraAuth}
        vaultManager={yantraRegistry}
        reason={vaultModalReason}
        preferredVaultId={activeWorkspace?.vaultId}
        onUnlocked={() => {
          setIsVaultModalOpen(false);
          setVaultModalReason('');
          syncModelsFromVault();
          setStatusNote('KEY VAULT UNLOCKED — Ready to run AI stages.');
        }}
        onVaultStateChange={() => {
          syncModelsFromVault();
        }}
        onClose={() => {
          setIsVaultModalOpen(false);
          setVaultModalReason('');
        }}
      />

      <SketchPadModal
        isOpen={isSketchModalOpen}
        onClose={() => setIsSketchModalOpen(false)}
        onSave={(sk) => void handleSaveManthanSketch(sk)}
      />

      <KshanSyncSheet
        isOpen={isKshanSyncOpen}
        onClose={() => setIsKshanSyncOpen(false)}
        vaultAudios={vault.audios}
        vaultRag={vaultRag}
        pushedManifest={pushedManifest}
        onImportVerifiedFile={ingestVerifiedAudioFile}
        onStatusMessage={setStatusNote}
        onLinkStateChanged={(m) => setKshanManifest(m)}
      />
    </div>
  );
};
