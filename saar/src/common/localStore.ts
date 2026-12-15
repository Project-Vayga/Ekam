import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';
import { Share } from '@capacitor/share';
import { AudioRecordItem, SaarLanguageConfig, SaarVaultState } from '../types/saar';

const VAULT_KEY = 'sutra_saar_vault_v2';
const LEGACY_VAULT_KEY = 'sutra_saar_vault_v1';
const KEYS_STORAGE_KEY = 'sutra_saar_byok_keys_v1';
const LANG_ROSTER_KEY = 'sutra_saar_languages_v1';
const AUDIO_DIR = 'saar_audio';

export interface ByokKeys {
  googleApiKey: string;
  sarvamApiKey: string;
}

export const EMPTY_VAULT_STATE: SaarVaultState = {
  audios: [],
  pdfs: [],
  sketches: [],
  shrutis: [],
  smarans: [],
  mannans: [],
  deletedIds: {},
  purgedAudioIds: {}
};

/**
 * Excludes Yantra system/manifest/vault files so they never appear as playable tapes
 * in the Tape Archive (e.g. saar-workspace-archive.json, .yantra-vault, .yantra-invite).
 */
export function isExcludedSystemTapeFile(name?: string, mimeType?: string): boolean {
  const lower = (name || '').trim().toLowerCase();
  const mime = (mimeType || '').trim().toLowerCase();
  if (mime === 'application/json' || mime.endsWith('+json')) return true;
  if (!lower) return false;
  return (
    lower.endsWith('.yantra-vault') ||
    lower.endsWith('.yantra-invite') ||
    lower.includes('.yantra-vault.') ||
    lower.includes('.yantra-invite.') ||
    lower === 'saar-workspace-archive' ||
    lower === 'saar-workspace-archive.json' ||
    lower.startsWith('saar-workspace-archive') ||
    lower === 'workspaces.json' ||
    lower.endsWith('.saar-vault.json') ||
    lower.endsWith('.json')
  );
}

function normalizeTimestampMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k && typeof v === 'string' && v.trim()) {
      out[k] = v;
    }
  }
  return out;
}

function isAudioDeletedByTombstone(
  audio: AudioRecordItem,
  deletedIds: Record<string, string>
): boolean {
  if (!audio?.id) return true;
  if (deletedIds[audio.id]) return true;
  if (audio.cloudFileId && (deletedIds[`cloud:${audio.cloudFileId}`] || deletedIds[`gdrive_${audio.cloudFileId}`])) {
    return true;
  }
  if (audio.id.startsWith('gdrive_') && deletedIds[`cloud:${audio.id.slice(7)}`]) {
    return true;
  }
  return false;
}

/**
 * Applies tombstones, removes ghost system files (such as saar-workspace-archive.json),
 * cascades tape deletions to orphaned Shruti/Smaran artifacts, and enforces purged-audio state.
 */
export function pruneVaultStateWithTombstones(state: SaarVaultState): SaarVaultState {
  const deletedIds = normalizeTimestampMap(state.deletedIds);
  const purgedAudioIds = normalizeTimestampMap(state.purgedAudioIds);

  const audios = (Array.isArray(state.audios) ? state.audios : [])
    .filter((a) => a && !isExcludedSystemTapeFile(a.title, a.mimeType))
    .filter((a) => !isAudioDeletedByTombstone(a, deletedIds))
    .map((a) => {
      const isPurged =
        Boolean(purgedAudioIds[a.id]) ||
        Boolean(a.cloudFileId && purgedAudioIds[`cloud:${a.cloudFileId}`]);
      if (!isPurged) return a;
      return {
        ...a,
        sizeBytes: 0,
        storagePath: '',
        cloudFileId: undefined,
        cloudFileName: undefined,
        dataUrlOrBlobUrl: undefined
      };
    });

  const liveAudioIds = new Set(audios.map((a) => a.id));

  const shrutis = (Array.isArray(state.shrutis) ? state.shrutis : []).filter(
    (s) =>
      s &&
      !deletedIds[s.id] &&
      (!s.audioId || (!deletedIds[s.audioId] && liveAudioIds.has(s.audioId)))
  );

  const smarans = (Array.isArray(state.smarans) ? state.smarans : []).filter(
    (s) =>
      s &&
      !deletedIds[s.id] &&
      (!s.audioId || (!deletedIds[s.audioId] && liveAudioIds.has(s.audioId))) &&
      (!s.shrutiId || !deletedIds[s.shrutiId])
  );

  const liveSmaranIds = new Set(smarans.map((s) => s.id));

  const pdfs = (Array.isArray(state.pdfs) ? state.pdfs : []).filter(
    (p) => p && !deletedIds[p.id]
  );

  const sketches = (Array.isArray(state.sketches) ? state.sketches : []).filter(
    (sk) => sk && !deletedIds[sk.id]
  );

  const livePdfIds = new Set(pdfs.map((p) => p.id));
  const liveSketchIds = new Set(sketches.map((sk) => sk.id));

  const mannans = (Array.isArray(state.mannans) ? state.mannans : [])
    .filter((m) => {
      if (!m || deletedIds[m.id]) return false;
      // Tape-level Mannan stays linked to its parent tape and cascades when that tape is deleted;
      // Free-standing Manthan (kind !== 'mannan' && !m.audioId) always stands free.
      const isTapeBoundMannan = m.kind === 'mannan' || Boolean(m.audioId);
      if (isTapeBoundMannan && m.audioId) {
        if (deletedIds[m.audioId] || !liveAudioIds.has(m.audioId)) return false;
      }
      return true;
    })
    .map((m) => ({
      ...m,
      sourceAudioIds: Array.isArray(m.sourceAudioIds)
        ? m.sourceAudioIds.filter((aid) => !deletedIds[aid] && liveAudioIds.has(aid))
        : [],
      sourceSmaranIds: Array.isArray(m.sourceSmaranIds)
        ? m.sourceSmaranIds.filter((sid) => !deletedIds[sid] && liveSmaranIds.has(sid))
        : [],
      sourcePdfIds: Array.isArray(m.sourcePdfIds)
        ? m.sourcePdfIds.filter((pid) => !deletedIds[pid] && livePdfIds.has(pid))
        : [],
      sourceSketchIds: Array.isArray(m.sourceSketchIds)
        ? m.sourceSketchIds.filter((skid) => !deletedIds[skid] && liveSketchIds.has(skid))
        : []
    }));

  return {
    audios,
    pdfs,
    sketches,
    shrutis,
    smarans,
    mannans,
    deletedIds,
    purgedAudioIds
  };
}

function sanitizeForPreferences(state: SaarVaultState): SaarVaultState {
  const pruned = pruneVaultStateWithTombstones(state);
  return {
    ...pruned,
    audios: pruned.audios.map((a) => ({
      ...a,
      dataUrlOrBlobUrl: a.sourceKind === 'sim' ? a.dataUrlOrBlobUrl : undefined
    }))
  };
}

export async function loadByokKeys(): Promise<ByokKeys> {
  try {
    const { value } = await Preferences.get({ key: KEYS_STORAGE_KEY });
    if (!value) return { googleApiKey: '', sarvamApiKey: '' };
    const parsed = JSON.parse(value) as Partial<ByokKeys>;
    return {
      googleApiKey: parsed.googleApiKey ?? '',
      sarvamApiKey: parsed.sarvamApiKey ?? ''
    };
  } catch {
    return { googleApiKey: '', sarvamApiKey: '' };
  }
}

export async function saveByokKeys(keys: ByokKeys): Promise<void> {
  await Preferences.set({
    key: KEYS_STORAGE_KEY,
    value: JSON.stringify(keys)
  });
}

function resolveVaultStorageKey(workspaceId?: string): string {
  const clean = (workspaceId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return clean ? `${VAULT_KEY}_${clean}` : VAULT_KEY;
}

export async function loadVaultState(workspaceId?: string): Promise<SaarVaultState> {
  try {
    await Preferences.remove({ key: LEGACY_VAULT_KEY }).catch(() => {});
    const scopedKey = resolveVaultStorageKey(workspaceId);
    let { value } = await Preferences.get({ key: scopedKey });
    if (!value && workspaceId) {
      const legacyUnscoped = await Preferences.get({ key: VAULT_KEY }).catch(() => ({ value: null }));
      if (legacyUnscoped?.value) value = legacyUnscoped.value;
    }
    if (!value) return { ...EMPTY_VAULT_STATE, deletedIds: {}, purgedAudioIds: {} };
    const parsed = JSON.parse(value) as Partial<SaarVaultState>;
    return pruneVaultStateWithTombstones({
      audios: Array.isArray(parsed.audios) ? parsed.audios : [],
      pdfs: Array.isArray(parsed.pdfs) ? parsed.pdfs : [],
      sketches: Array.isArray(parsed.sketches) ? parsed.sketches : [],
      shrutis: Array.isArray(parsed.shrutis) ? parsed.shrutis : [],
      smarans: Array.isArray(parsed.smarans) ? parsed.smarans : [],
      mannans: Array.isArray(parsed.mannans) ? parsed.mannans : [],
      deletedIds: normalizeTimestampMap(parsed.deletedIds),
      purgedAudioIds: normalizeTimestampMap(parsed.purgedAudioIds)
    });
  } catch {
    return { ...EMPTY_VAULT_STATE, deletedIds: {}, purgedAudioIds: {} };
  }
}

export async function saveVaultState(
  state: SaarVaultState,
  workspaceId?: string
): Promise<void> {
  const safeState = sanitizeForPreferences(state);
  await Preferences.set({
    key: resolveVaultStorageKey(workspaceId),
    value: JSON.stringify(safeState)
  });
}


// --- Web/PWA IndexedDB Audio Blob Store (so offline recordings survive sync & reload) ---
const IDB_NAME = 'saar_audio_blobs_v1';
const IDB_STORE = 'blobs';
const idbObjectUrlCache = new Map<string, string>();
let cloudAudioDownloader: ((audio: AudioRecordItem) => Promise<Blob | null>) | null = null;

export function registerCloudAudioDownloader(
  loader: (audio: AudioRecordItem) => Promise<Blob | null>
): void {
  cloudAudioDownloader = loader;
}

function openAudioIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutAudioBase64(key: string, base64Data: string): Promise<boolean> {
  const db = await openAudioIdb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(base64Data, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbGetAudioBase64(key: string): Promise<string | null> {
  const db = await openAudioIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbDeleteAudio(key: string): Promise<void> {
  const cachedUrl = idbObjectUrlCache.get(key);
  if (cachedUrl) {
    URL.revokeObjectURL(cachedUrl);
    idbObjectUrlCache.delete(key);
  }
  const db = await openAudioIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function base64ToAudioBlob(base64: string, mimeType: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'audio/mp4' });
}

export async function saveAudioFileToDisk(
  audioId: string,
  fileName: string,
  base64Data: string
): Promise<string | undefined> {
  if (!Capacitor.isNativePlatform()) {
    const idbKey = `idb:${audioId}`;
    const ok = await idbPutAudioBase64(idbKey, base64Data);
    return ok ? idbKey : undefined;
  }
  const safeExt = (fileName.split('.').pop() || 'bin').replace(/[^a-zA-Z0-9]/g, '').slice(0, 6);
  const path = `${AUDIO_DIR}/${audioId}.${safeExt}`;
  await Filesystem.writeFile({
    path,
    data: base64Data,
    directory: Directory.Data,
    recursive: true
  });
  return path;
}

export async function readAudioAsBase64(
  audio: AudioRecordItem
): Promise<{ base64: string; mimeType: string } | null> {
  if (audio.storagePath?.startsWith('idb:')) {
    const b64 = await idbGetAudioBase64(audio.storagePath);
    if (b64) {
      return { base64: b64, mimeType: audio.mimeType || 'audio/mp4' };
    }
  }
  if (audio.storagePath && Capacitor.isNativePlatform()) {
    try {
      const res = await Filesystem.readFile({
        path: audio.storagePath,
        directory: Directory.Data
      });
      return {
        base64: String(res.data),
        mimeType: audio.mimeType || 'audio/wav'
      };
    } catch {
      return null;
    }
  }

  if (audio.dataUrlOrBlobUrl) {
    if (audio.dataUrlOrBlobUrl.startsWith('data:')) {
      const commaIdx = audio.dataUrlOrBlobUrl.indexOf(',');
      return {
        base64: commaIdx >= 0 ? audio.dataUrlOrBlobUrl.slice(commaIdx + 1) : audio.dataUrlOrBlobUrl,
        mimeType: audio.mimeType || 'audio/wav'
      };
    }
    try {
      const resp = await fetch(audio.dataUrlOrBlobUrl);
      const blob = await resp.blob();
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const s = String(reader.result ?? '');
          const idx = s.indexOf(',');
          resolve(idx >= 0 ? s.slice(idx + 1) : s);
        };
        reader.onerror = () => reject(new Error('Failed to read blob'));
        reader.readAsDataURL(blob);
      });
      return { base64, mimeType: blob.type || audio.mimeType || 'audio/wav' };
    } catch {
      return null;
    }
  }

  return null;
}

export async function resolveAudioPlaybackUrl(audio: AudioRecordItem): Promise<string | null> {
  if (audio.dataUrlOrBlobUrl) {
    return audio.dataUrlOrBlobUrl;
  }
  if (audio.storagePath?.startsWith('idb:')) {
    const cached = idbObjectUrlCache.get(audio.storagePath);
    if (cached) return cached;
    const b64 = await idbGetAudioBase64(audio.storagePath);
    if (b64) {
      const blob = base64ToAudioBlob(b64, audio.mimeType || 'audio/mp4');
      const objUrl = URL.createObjectURL(blob);
      idbObjectUrlCache.set(audio.storagePath, objUrl);
      return objUrl;
    }
  }
  if (audio.storagePath && Capacitor.isNativePlatform()) {
    try {
      const { uri } = await Filesystem.getUri({
        path: audio.storagePath,
        directory: Directory.Data
      });
      return Capacitor.convertFileSrc(uri);
    } catch {
      // fall through to cloud hydration if local native file was cleared
    }
  }
  // Cloud Workspace Archive hydration (Google Drive / OneDrive) after logout/login or cross-device sync
  if (cloudAudioDownloader && (audio.cloudFileId || audio.id.startsWith('gdrive_') || audio.sizeBytes > 0)) {
    const cacheKey = `cloud:${audio.cloudFileId || audio.id}`;
    const existingCloudUrl = idbObjectUrlCache.get(cacheKey);
    if (existingCloudUrl) return existingCloudUrl;
    try {
      const cloudBlob = await cloudAudioDownloader(audio);
      if (cloudBlob && cloudBlob.size > 0) {
        const objUrl = URL.createObjectURL(cloudBlob);
        idbObjectUrlCache.set(cacheKey, objUrl);
        return objUrl;
      }
    } catch {
      // stay resilient offline
    }
  }
  return null;
}

export async function deleteAudioFileFromDisk(storagePath?: string): Promise<void> {
  if (!storagePath) return;
  if (storagePath.startsWith('idb:')) {
    await idbDeleteAudio(storagePath);
    return;
  }
  if (!Capacitor.isNativePlatform()) return;
  await Filesystem.deleteFile({
    path: storagePath,
    directory: Directory.Data
  }).catch(() => {});
}

export async function clearVaultState(workspaceId?: string): Promise<void> {
  await Preferences.remove({ key: resolveVaultStorageKey(workspaceId) }).catch(() => {});
  if (!workspaceId) {
    await Preferences.remove({ key: LEGACY_VAULT_KEY }).catch(() => {});
    if (Capacitor.isNativePlatform()) {
      await Filesystem.rmdir({
        path: AUDIO_DIR,
        directory: Directory.Data,
        recursive: true
      }).catch(() => {});
    }
  }
}

/**
 * Exports as .txt (opens cleanly in all Android viewers without blank screen)
 * and passes both text + file URI to Android's Share sheet.
 */
export async function exportTextFile(baseTitle: string, content: string): Promise<string> {
  const safeBase = baseTitle.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60) || 'saar_note';
  const fileName = safeBase.endsWith('.txt') ? safeBase : `${safeBase}.txt`;
  const cleanContent = content.trim() || '(Empty note)';

  if (Capacitor.isNativePlatform()) {
    await Filesystem.writeFile({
      path: fileName,
      data: cleanContent,
      directory: Directory.Cache,
      encoding: Encoding.UTF8
    });
    const { uri } = await Filesystem.getUri({
      path: fileName,
      directory: Directory.Cache
    });
    await Share.share({
      title: fileName,
      text: cleanContent,
      files: [uri],
      dialogTitle: 'Share or Save Saar Output'
    });
    return `Shared ${fileName}`;
  }

  const blob = new Blob([cleanContent], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return `Downloaded ${fileName}`;
}

/**
 * Saves a local copy directly inside app storage (works offline, zero permissions).
 */
export async function saveTextToLocalDevice(baseTitle: string, content: string): Promise<string> {
  const safeBase = baseTitle.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60) || 'saar_note';
  const fileName = safeBase.endsWith('.txt') ? safeBase : `${safeBase}.txt`;
  const cleanContent = content.trim() || '(Empty note)';

  if (Capacitor.isNativePlatform()) {
    const path = `Saar_Exports/${fileName}`;
    await Filesystem.writeFile({
      path,
      data: cleanContent,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true
    });
    return `Saved locally to app vault: ${path}`;
  }

  return exportTextFile(baseTitle, cleanContent);
}


export const DEFAULT_SAAR_LANGUAGES: SaarLanguageConfig[] = [
  // Primary
  { code: 'en-IN', label: 'English', nativeName: 'English', scriptName: 'Latin script', group: 'primary', enabled: true, sarvamSupported: true },
  { code: 'hi-IN', label: 'Hindi', nativeName: 'हिन्दी', scriptName: 'Devanagari script', group: 'primary', enabled: true, sarvamSupported: true },
  // Regional Indic (enabled by default based on user proximity)
  { code: 'mr-IN', label: 'Marathi', nativeName: 'मराठी', scriptName: 'Devanagari script', group: 'indic', enabled: true, sarvamSupported: true },
  { code: 'ta-IN', label: 'Tamil', nativeName: 'தமிழ்', scriptName: 'Tamil script', group: 'indic', enabled: true, sarvamSupported: true },
  { code: 'te-IN', label: 'Telugu', nativeName: 'తెలుగు', scriptName: 'Telugu script', group: 'indic', enabled: true, sarvamSupported: true },
  { code: 'kn-IN', label: 'Kannada', nativeName: 'ಕನ್ನಡ', scriptName: 'Kannada script', group: 'indic', enabled: true, sarvamSupported: true },
  { code: 'ml-IN', label: 'Malayalam', nativeName: 'മലയാളം', scriptName: 'Malayalam script', group: 'indic', enabled: true, sarvamSupported: true },
  { code: 'bn-IN', label: 'Bengali', nativeName: 'বাংলা', scriptName: 'Bengali script', group: 'indic', enabled: true, sarvamSupported: true },
  { code: 'as-IN', label: 'Assamese', nativeName: 'অসমীয়া', scriptName: 'Assamese / Bengali script', group: 'indic', enabled: true, sarvamSupported: true },
  { code: 'pa-IN', label: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ', scriptName: 'Gurmukhi script', group: 'indic', enabled: true, sarvamSupported: true },
  // Optional Indic (1-tap toggle on anytime)
  { code: 'gu-IN', label: 'Gujarati', nativeName: 'ગુજરાતી', scriptName: 'Gujarati script', group: 'indic', enabled: false, sarvamSupported: true },
  { code: 'od-IN', label: 'Odia', nativeName: 'ଓଡ଼ିଆ', scriptName: 'Odia script', group: 'indic', enabled: false, sarvamSupported: true },
  { code: 'ur-IN', label: 'Urdu', nativeName: 'اردو', scriptName: 'Perso-Arabic script', group: 'indic', enabled: false, sarvamSupported: true },
  // International
  { code: 'fr-FR', label: 'French', nativeName: 'Français', scriptName: 'Latin script', group: 'international', enabled: true, sarvamSupported: false },
  { code: 'de-DE', label: 'German', nativeName: 'Deutsch', scriptName: 'Latin script', group: 'international', enabled: true, sarvamSupported: false },
  { code: 'es-ES', label: 'Spanish', nativeName: 'Español', scriptName: 'Latin script', group: 'international', enabled: true, sarvamSupported: false },
  { code: 'zh-CN', label: 'Mandarin', nativeName: '中文', scriptName: 'Simplified Chinese characters', group: 'international', enabled: true, sarvamSupported: false },
  { code: 'ja-JP', label: 'Japanese', nativeName: '日本語', scriptName: 'Japanese script (Kanji/Kana)', group: 'international', enabled: true, sarvamSupported: false }
];

export function loadLanguageRoster(): SaarLanguageConfig[] {
  try {
    const raw = localStorage.getItem(LANG_ROSTER_KEY);
    if (!raw) return DEFAULT_SAAR_LANGUAGES.map((l) => ({ ...l }));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return DEFAULT_SAAR_LANGUAGES.map((l) => ({ ...l }));
    }
    const valid = parsed.filter(
      (item): item is SaarLanguageConfig =>
        Boolean(item && typeof item.code === 'string' && typeof item.label === 'string')
    );
    return valid.length > 0 ? valid : DEFAULT_SAAR_LANGUAGES.map((l) => ({ ...l }));
  } catch {
    return DEFAULT_SAAR_LANGUAGES.map((l) => ({ ...l }));
  }
}

export function saveLanguageRoster(roster: SaarLanguageConfig[]): void {
  try {
    localStorage.setItem(LANG_ROSTER_KEY, JSON.stringify(roster));
  } catch {
    // ignore storage errors
  }
}
