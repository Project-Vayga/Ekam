export type PostureMode = 'swayam' | 'samwad' | 'vyakhya';
export type LadderTier = 1 | 2;
export type AudioSourceKind = 'kshana' | 'sim' | 'upload' | 'backup';

/** Open-ended provider ID driven dynamically by Yantra Kosh catalog.json */
export type ModelFamily = string;

export type EffortTier = 'high' | 'medium' | 'low';

export interface KshanaIdentity {
  deviceId: string;
  firmwareVersion: string;
  flashTotalBytes: number;
  flashUsedBytes: number;
  clipCount: number;
}

export interface KshanaClipMeta {
  clipId: string;
  posture: PostureMode;
  durationMs: number;
  sizeBytes: number;
  sha256: string;
}

export interface PairedKshanaDevice {
  deviceId: string;
  pairSecret: string;
  pairedAtIso: string;
  label?: string;
}

export interface AudioRecordItem {
  id: string;
  title: string;
  sourceKind: AudioSourceKind;
  posture: PostureMode;
  createdAtIso: string;
  mimeType: string;
  sizeBytes: number;
  /** Relative path in Capacitor Filesystem (Directory.Data) when saved natively */
  storagePath?: string;
  /** Cloud file ID (Google Drive / OneDrive) for reliable deletion & pruning */
  cloudFileId?: string;
  /** Uploaded filename inside the cloud Workspace folder (e.g. tape-aud_123.wav) */
  cloudFileName?: string;
  /** Runtime-only playback URL (never persisted as huge Base64 in Preferences) */
  dataUrlOrBlobUrl?: string;
  transcriptHint?: string;
}

export interface PdfSourceItem {
  id: string;
  title: string;
  fileName: string;
  sizeBytes: number;
  extractedText: string;
  addedAtIso: string;
}

export interface SketchSourceItem {
  id: string;
  title: string;
  /** Optional caption or diagram notes so both multimodal and text-only models can synthesize it */
  caption?: string;
  /** Baked PNG data URL of the hand-drawn sketch */
  dataUrl: string;
  createdAtIso: string;
}

export interface ArtifactModelMeta {
  requestedModelId?: string;
  /** Actual resolved model ID reported by provider response.model or streaming chunk.model */
  resolvedModel?: string;
  isOpenRouter?: boolean;
  /** Formatted pill/LCD display label, e.g. "<resolved-model> (OR)" on OpenRouter calls */
  modelDisplayLabel?: string;
}

/**
 * Linked translation stored directly inside its parent Shruti or Smaran artifact
 * so lineage to the original speech/script is never lost and Manthan stays uncluttered.
 */
export interface ArtifactTranslationEntry extends ArtifactModelMeta {
  langCode: string;
  label: string;
  text: string;
  createdAtIso: string;
}

/**
 * Rambler-style intent-first polished prose linked directly to its parent Shruti transcript.
 */
export interface ArtifactPolishedEntry extends ArtifactModelMeta {
  text: string;
  createdAtIso: string;
}

export type LanguageGroup = 'primary' | 'indic' | 'international';

export interface SaarLanguageConfig {
  code: string;
  label: string;
  nativeName: string;
  scriptName: string;
  group: LanguageGroup;
  enabled: boolean;
  /** True when the language is natively supported by Sarvam Translate (English + 22 Indian languages) */
  sarvamSupported?: boolean;
  custom?: boolean;
}

export interface ShrutiArtifact extends ArtifactModelMeta {
  id: string;
  audioId: string;
  tier: LadderTier;
  engineUsed: string;
  languageHint: string;
  transcript: string;
  createdAtIso: string;
  /** Rambler-style polished draft linked directly to this original Shruti script */
  polished?: ArtifactPolishedEntry;
  /** Translations linked directly to this original Shruti script, keyed by BCP-47 langCode */
  translations?: Record<string, ArtifactTranslationEntry>;
}

export interface SmaranArtifact extends ArtifactModelMeta {
  id: string;
  audioId: string;
  shrutiId: string;
  tier: LadderTier;
  posture: PostureMode;
  title: string;
  /** Canonical English reflection */
  summary: string;
  keyPoints: string[];
  wikiLinks: string[];
  createdAtIso: string;
  /** Optional record-keeping translations linked to this English Smaran, keyed by BCP-47 langCode */
  translations?: Record<string, ArtifactTranslationEntry>;
}

export interface MannanSynthesis extends ArtifactModelMeta {
  id: string;
  title: string;
  tier: LadderTier;
  /**
   * 'mannan' = tape-level digest bound to original tape/Shruti/Smaran (cascades on tape delete).
   * 'manthan' = free-standing multi-source synthesis (never deleted when a tape is deleted).
   */
  kind?: 'mannan' | 'manthan';
  /** Direct parent lineage for tape-level Mannan */
  audioId?: string;
  shrutiId?: string;
  smaranId?: string;
  sourceAudioIds: string[];
  sourceSmaranIds: string[];
  sourcePdfIds: string[];
  sourceSketchIds?: string[];
  /** Canonical English synthesis */
  bodyMarkdown: string;
  updatedAtIso: string;
}

export interface SaarVaultState {
  audios: AudioRecordItem[];
  pdfs: PdfSourceItem[];
  sketches?: SketchSourceItem[];
  shrutis: ShrutiArtifact[];
  smarans: SmaranArtifact[];
  mannans: MannanSynthesis[];
  /**
   * Tombstone map of permanently deleted item IDs & cloud references -> ISO timestamp.
   * Ensures deleted tapes and artifacts never reappear after cloud sync / reload.
   */
  deletedIds?: Record<string, string>;
  /**
   * Map of audio IDs whose raw audio binary was intentionally purged (keeping transcripts/reflections) -> ISO timestamp.
   * Prevents cloud sync from restoring purged raw audio bytes or re-discovering deleted audio blobs.
   */
  purgedAudioIds?: Record<string, string>;
}
