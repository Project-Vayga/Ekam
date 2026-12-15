import { ByodStorage } from '@project-yantra/yantra-sdk';
import {
  EMPTY_VAULT_STATE,
  isExcludedSystemTapeFile,
  pruneVaultStateWithTombstones,
  registerCloudAudioDownloader
} from '../common/localStore';
import { AudioRecordItem, SaarVaultState } from '../types/saar';
import { yantraAuth, yantraRegistry } from './yantra';

const ARCHIVE_MANIFEST_NAME = 'saar-workspace-archive';

const archiveStorage = new ByodStorage(yantraAuth);

function sanitizeAudioItems(items?: AudioRecordItem[]): AudioRecordItem[] {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => item && !isExcludedSystemTapeFile(item.title, item.mimeType));
}

function getActiveWorkspaceLocation() {
  const ws = yantraRegistry.getActiveWorkspace?.();
  if (!ws) return null;
  const loc = yantraRegistry.listStorageLocations?.().find((s) => s.id === ws.storageId);
  if (!loc) return null;
  return { ws, loc };
}

export function getActiveArchiveLabel(): string {
  const ctx = getActiveWorkspaceLocation();
  if (!ctx) return 'Local Device';
  return `${ctx.ws.name} (${ctx.loc.provider} / ${ctx.loc.folderName})`;
}

function getLeafFolderName(folderName?: string): string | undefined {
  if (!folderName) return undefined;
  const leaf = folderName
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p && p.toLowerCase() !== 'my drive')
    .pop();
  return leaf || undefined;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function resolveGoogleDriveFolderId(
  token: string,
  folderId?: string,
  folderName?: string
): Promise<string | undefined> {
  if (folderId) return folderId;
  const leafName = getLeafFolderName(folderName);
  if (!leafName) return undefined;
  const fq = encodeURIComponent(
    `trashed = false and mimeType = 'application/vnd.google-apps.folder' and name = '${escapeDriveQueryValue(leafName)}'`
  );
  const fres = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${fq}&fields=files(id)&pageSize=1`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!fres.ok) return undefined;
  const fdata = (await fres.json()) as { files?: Array<{ id: string }> };
  return fdata.files?.[0]?.id;
}

/**
 * Extracts the Saar audio ID from an uploaded cloud blob filename like "tape-aud_12345.wav".
 */
function extractUploadedAudioIdFromName(name?: string): string | null {
  if (!name) return null;
  const match = name.trim().match(/^tape-(.+?)\.[a-z0-9]{2,5}$/i);
  return match?.[1] || null;
}

/**
 * Builds tombstone keys for a deleted tape so neither cloud manifest merges nor Drive file discovery
 * can resurrect it on subsequent syncs.
 */
export function buildAudioTombstoneKeys(audio: AudioRecordItem): string[] {
  const keys: string[] = [];
  if (audio.id) keys.push(audio.id);
  if (audio.cloudFileId) {
    keys.push(`cloud:${audio.cloudFileId}`);
    keys.push(`gdrive_${audio.cloudFileId}`);
  }
  if (audio.id?.startsWith('gdrive_')) {
    keys.push(`cloud:${audio.id.slice(7)}`);
  }
  if (audio.title?.trim()) {
    keys.push(`title:${audio.title.trim().toLowerCase()}`);
  }
  return Array.from(new Set(keys));
}

function mergeTimestampMaps(
  a?: Record<string, string>,
  b?: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const src of [a, b]) {
    if (!src) continue;
    for (const [k, v] of Object.entries(src)) {
      if (!k || typeof v !== 'string') continue;
      const prev = out[k];
      if (!prev || Date.parse(v) >= Date.parse(prev)) {
        out[k] = v;
      }
    }
  }
  return out;
}

async function discoverGoogleDriveAudioFiles(
  folderId?: string,
  folderName?: string,
  deletedIds: Record<string, string> = {},
  purgedAudioIds: Record<string, string> = {}
): Promise<AudioRecordItem[]> {
  const token =
    yantraAuth.getCloudAccessToken?.('google-drive') || yantraAuth.getSession()?.accessToken;
  if (!token) return [];
  try {
    const targetFolderId = await resolveGoogleDriveFolderId(token, folderId, folderName);
    if (!targetFolderId) return [];

    const q = encodeURIComponent(
      `trashed = false and '${targetFolderId}' in parents and not name contains '.yantra-vault' and not name contains '.yantra-invite' and not name contains 'saar-workspace-archive' and not name contains '.json' and (mimeType contains 'audio/' or name contains '.wav' or name contains '.m4a' or name contains '.webm' or name contains '.mp3' or name contains '.aac' or name contains '.ogg' or name contains '.flac')`
    );
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime desc&fields=files(id,name,mimeType,size,modifiedTime)&pageSize=50`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      files?: Array<{ id: string; name: string; mimeType?: string; size?: string; modifiedTime?: string }>;
    };
    return (data.files || [])
      .filter((f) => !isExcludedSystemTapeFile(f.name, f.mimeType))
      .filter((f) => {
        if (deletedIds[`gdrive_${f.id}`] || deletedIds[`cloud:${f.id}`]) return false;
        if (purgedAudioIds[`gdrive_${f.id}`] || purgedAudioIds[`cloud:${f.id}`]) return false;

        const uploadedAudioId = extractUploadedAudioIdFromName(f.name);
        if (uploadedAudioId && (deletedIds[uploadedAudioId] || purgedAudioIds[uploadedAudioId])) {
          return false;
        }

        // Suppress stale Drive files whose title was deleted at or after the file's modifiedTime
        const titleTombstone = deletedIds[`title:${f.name.trim().toLowerCase()}`];
        if (titleTombstone) {
          const delMs = Date.parse(titleTombstone);
          const modMs = Date.parse(f.modifiedTime || '');
          if (!Number.isFinite(modMs) || !Number.isFinite(delMs) || modMs <= delMs + 5000) {
            return false;
          }
        }
        return true;
      })
      .map((f) => ({
        id: `gdrive_${f.id}`,
        title: f.name,
        posture: 'swayam',
        sourceKind: 'upload',
        mimeType: f.mimeType || 'audio/wav',
        sizeBytes: Number(f.size || 0),
        storagePath: '',
        cloudFileId: f.id,
        cloudFileName: f.name,
        createdAtIso: f.modifiedTime || new Date().toISOString()
      })) as AudioRecordItem[];
  } catch {
    return [];
  }
}

/**
 * Loads the plaintext Workspace Archive manifest (tapes metadata + Shruti/Smaran/Mannan/PDFs + tombstones)
 * from the active Workspace's BYOD folder (Google Drive / OneDrive).
 * No passphrase is required because API keys live separately in the encrypted Ecosystem Key Vault.
 */
async function discoverOneDriveAudioFiles(
  folderName?: string,
  deletedIds: Record<string, string> = {},
  purgedAudioIds: Record<string, string> = {}
): Promise<AudioRecordItem[]> {
  const token =
    yantraAuth.getCloudAccessToken?.('onedrive') || yantraAuth.getSession()?.accessToken;
  if (!token) return [];
  const leaf = (getLeafFolderName(folderName) || folderName || 'SaarWorkspace').replace(/^\/+|\/+$/g, '');
  try {
    const encodedFolder = leaf
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');
    const res = await fetch(
      `https://graph.microsoft.com/v1.0/me/drive/root:/${encodedFolder}:/children?$top=50`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      value?: Array<{
        id: string;
        name: string;
        size?: number;
        lastModifiedDateTime?: string;
        file?: { mimeType?: string };
      }>;
    };
    return (data.value || [])
      .filter((f) => Boolean(f.file) && !isExcludedSystemTapeFile(f.name, f.file?.mimeType))
      .filter((f) => {
        const low = f.name.toLowerCase();
        const isAudio =
          (f.file?.mimeType || '').startsWith('audio/') ||
          /\.(wav|m4a|webm|mp3|aac|ogg|flac)$/i.test(low);
        if (!isAudio) return false;
        if (deletedIds[`cloud:${f.id}`] || purgedAudioIds[`cloud:${f.id}`]) return false;
        const uploadedAudioId = extractUploadedAudioIdFromName(f.name);
        if (uploadedAudioId && (deletedIds[uploadedAudioId] || purgedAudioIds[uploadedAudioId])) {
          return false;
        }
        return true;
      })
      .map((f) => ({
        id: `odrive_${f.id}`,
        title: f.name,
        posture: 'swayam',
        sourceKind: 'upload',
        mimeType: f.file?.mimeType || 'audio/wav',
        sizeBytes: Number(f.size || 0),
        storagePath: '',
        cloudFileId: f.id,
        cloudFileName: f.name,
        createdAtIso: f.lastModifiedDateTime || new Date().toISOString()
      })) as AudioRecordItem[];
  } catch {
    return [];
  }
}

export async function downloadAudioBlobFromWorkspaceArchive(
  audio: AudioRecordItem
): Promise<Blob | null> {
  const ctx = getActiveWorkspaceLocation();
  if (!ctx || ctx.loc.provider === 'local') return null;

  if (ctx.loc.provider === 'google-drive') {
    const token =
      yantraAuth.getCloudAccessToken?.('google-drive') || yantraAuth.getSession()?.accessToken;
    if (!token) return null;
    let fileId = audio.cloudFileId || (audio.id.startsWith('gdrive_') ? audio.id.slice(7) : '');

    if (!fileId) {
      const targetFolderId = await resolveGoogleDriveFolderId(
        token,
        ctx.loc.folderId,
        ctx.loc.folderName
      );
      if (targetFolderId) {
        const clauses = [`name contains '${escapeDriveQueryValue(`tape-${audio.id}`)}'`];
        if (audio.cloudFileName) {
          clauses.push(`name = '${escapeDriveQueryValue(audio.cloudFileName)}'`);
        }
        if (audio.title && !isExcludedSystemTapeFile(audio.title, audio.mimeType)) {
          clauses.push(`name = '${escapeDriveQueryValue(audio.title)}'`);
        }
        const q = encodeURIComponent(
          `trashed = false and '${targetFolderId}' in parents and (${clauses.join(' or ')})`
        );
        const searchRes = await fetch(
          `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&pageSize=1`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (searchRes.ok) {
          const data = (await searchRes.json()) as { files?: Array<{ id: string }> };
          fileId = data.files?.[0]?.id || '';
        }
      }
    }

    if (!fileId) return null;
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) return null;
    return res.blob();
  }

  if (ctx.loc.provider === 'onedrive') {
    const token =
      yantraAuth.getCloudAccessToken?.('onedrive') || yantraAuth.getSession()?.accessToken;
    if (!token) return null;
    const fileId = audio.cloudFileId || (audio.id.startsWith('odrive_') ? audio.id.slice(7) : '');
    if (fileId) {
      const res = await fetch(
        `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(fileId)}/content`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (res.ok) return res.blob();
    }
    const folder = (getLeafFolderName(ctx.loc.folderName) || ctx.loc.folderName || 'SaarWorkspace').replace(/^\/+|\/+$/g, '');
    const candidates = [audio.cloudFileName, `tape-${audio.id}.wav`, `tape-${audio.id}.m4a`, audio.title].filter(
      (x): x is string => Boolean(x)
    );
    for (const name of candidates) {
      const encodedPath = `${folder}/${name}`
        .split('/')
        .map((s) => encodeURIComponent(s))
        .join('/');
      const res = await fetch(
        `https://graph.microsoft.com/v1.0/me/drive/root:/${encodedPath}:/content`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (res.ok) return res.blob();
    }
  }

  return null;
}

registerCloudAudioDownloader(downloadAudioBlobFromWorkspaceArchive);

export async function loadWorkspaceArchiveFromCloud(
  localDeletedIds: Record<string, string> = {},
  localPurgedAudioIds: Record<string, string> = {}
): Promise<SaarVaultState | null> {
  const ctx = getActiveWorkspaceLocation();
  if (!ctx || ctx.loc.provider === 'local') return null;

  let resolvedFolderId = ctx.loc.folderId;
  const leafFolderName = getLeafFolderName(ctx.loc.folderName) || ctx.loc.folderName;

  if (ctx.loc.provider === 'google-drive' && !resolvedFolderId) {
    const token =
      yantraAuth.getCloudAccessToken?.('google-drive') || yantraAuth.getSession()?.accessToken;
    if (token) {
      resolvedFolderId = await resolveGoogleDriveFolderId(token, ctx.loc.folderId, ctx.loc.folderName);
      if (resolvedFolderId) {
        yantraRegistry.saveStorageLocationConfig({
          ...ctx.loc,
          folderId: resolvedFolderId
        });
      }
    }
  }

  let manifestState: SaarVaultState | null = null;
  try {
    const picked = await archiveStorage.openVaultOrFile({
      purpose: 'content',
      preferredProvider: ctx.loc.provider,
      folderId: resolvedFolderId,
      folderName: leafFolderName,
      acceptFormats: ['json'],
      suggestedFileName: ARCHIVE_MANIFEST_NAME
    });

    if (picked.contentText) {
      const parsed = JSON.parse(picked.contentText) as Partial<SaarVaultState>;
      manifestState = pruneVaultStateWithTombstones({
        audios: sanitizeAudioItems(parsed.audios),
        shrutis: Array.isArray(parsed.shrutis) ? parsed.shrutis : [],
        smarans: Array.isArray(parsed.smarans) ? parsed.smarans : [],
        mannans: Array.isArray(parsed.mannans) ? parsed.mannans : [],
        pdfs: Array.isArray(parsed.pdfs) ? parsed.pdfs : [],
        sketches: Array.isArray(parsed.sketches) ? parsed.sketches : [],
        deletedIds: parsed.deletedIds || {},
        purgedAudioIds: parsed.purgedAudioIds || {}
      });
    }
  } catch {
    manifestState = null;
  }

  const effectiveDeleted = mergeTimestampMaps(manifestState?.deletedIds, localDeletedIds);
  const effectivePurged = mergeTimestampMaps(manifestState?.purgedAudioIds, localPurgedAudioIds);

  if (ctx.loc.provider === 'google-drive' || ctx.loc.provider === 'onedrive') {
    const discovered =
      ctx.loc.provider === 'google-drive'
        ? await discoverGoogleDriveAudioFiles(
            resolvedFolderId,
            leafFolderName,
            effectiveDeleted,
            effectivePurged
          )
        : await discoverOneDriveAudioFiles(
            leafFolderName,
            effectiveDeleted,
            effectivePurged
          );
    if (discovered.length > 0) {
      const base = manifestState || { ...EMPTY_VAULT_STATE, deletedIds: {}, purgedAudioIds: {} };
      const existingIds = new Set(base.audios.map((a) => a.id));
      const existingCloudIds = new Set(
        base.audios.map((a) => a.cloudFileId).filter((id): id is string => Boolean(id))
      );
      const existingTitles = new Set(base.audios.map((a) => a.title.trim().toLowerCase()));
      const newOnes = discovered.filter((d) => {
        if (existingIds.has(d.id)) return false;
        if (d.cloudFileId && existingCloudIds.has(d.cloudFileId)) return false;
        if (existingTitles.has(d.title.trim().toLowerCase())) return false;
        const uploadedId = extractUploadedAudioIdFromName(d.title);
        if (uploadedId && existingIds.has(uploadedId)) return false;
        return true;
      });
      return pruneVaultStateWithTombstones({
        ...base,
        audios: sanitizeAudioItems([...base.audios, ...newOnes]),
        deletedIds: effectiveDeleted,
        purgedAudioIds: effectivePurged
      });
    }
  }

  return manifestState
    ? pruneVaultStateWithTombstones({
        ...manifestState,
        deletedIds: effectiveDeleted,
        purgedAudioIds: effectivePurged
      })
    : null;
}

/**
 * Saves the plaintext Workspace Archive manifest (including deletion & purge tombstones)
 * to the active Workspace's BYOD folder.
 */
export async function saveWorkspaceArchiveToCloud(state: SaarVaultState): Promise<void> {
  const ctx = getActiveWorkspaceLocation();
  if (!ctx || ctx.loc.provider === 'local') return;

  const pruned = pruneVaultStateWithTombstones(state);
  const cleanState: SaarVaultState = {
    ...pruned,
    audios: sanitizeAudioItems(pruned.audios).map((a) => ({
      ...a,
      dataUrlOrBlobUrl: a.sourceKind === 'sim' ? a.dataUrlOrBlobUrl : undefined
    }))
  };

  await archiveStorage.saveVaultOrFile(JSON.stringify(cleanState, null, 2), 'json', {
    purpose: 'content',
    preferredProvider: ctx.loc.provider,
    folderId: ctx.loc.folderId,
    folderName: getLeafFolderName(ctx.loc.folderName) || ctx.loc.folderName,
    suggestedFileName: ARCHIVE_MANIFEST_NAME
  });
}

/**
 * Uploads a raw audio recording into the active Workspace's BYOD folder so it is
 * preserved across sessions and devices.
 */
export async function uploadAudioToWorkspaceArchive(
  audioId: string,
  blob: Blob,
  fileName: string
): Promise<{ fileId?: string; shareUrl?: string; fileName?: string } | null> {
  const ctx = getActiveWorkspaceLocation();
  if (!ctx || ctx.loc.provider === 'local') return null;

  const ext = (fileName.split('.').pop() || 'wav').toLowerCase();
  const format = ext === 'm4a' || ext === 'webm' || ext === 'wav' ? ext : 'wav';
  const uploadedName = `tape-${audioId}`;
  const saved = await archiveStorage.saveVaultOrFile(blob, format, {
    purpose: 'content',
    preferredProvider: ctx.loc.provider,
    folderId: ctx.loc.folderId,
    folderName: getLeafFolderName(ctx.loc.folderName) || ctx.loc.folderName,
    suggestedFileName: uploadedName
  });

  return { fileId: saved.fileId, shareUrl: saved.shareUrl, fileName: `${uploadedName}.${format}` };
}

/**
 * Trashes / deletes the raw audio blob for a tape inside the active Workspace's cloud folder
 * (Google Drive Trash or OneDrive Recycle Bin) so deleted/purged audio does not come back on sync.
 */
export async function deleteAudioFromWorkspaceArchive(audio: AudioRecordItem): Promise<boolean> {
  const ctx = getActiveWorkspaceLocation();
  if (!ctx || ctx.loc.provider === 'local') return false;

  if (ctx.loc.provider === 'google-drive') {
    const token =
      yantraAuth.getCloudAccessToken?.('google-drive') || yantraAuth.getSession()?.accessToken;
    if (!token) return false;

    const idsToTrash = new Set<string>();
    if (audio.cloudFileId) idsToTrash.add(audio.cloudFileId);
    if (audio.id.startsWith('gdrive_')) idsToTrash.add(audio.id.slice(7));

    try {
      const targetFolderId = await resolveGoogleDriveFolderId(
        token,
        ctx.loc.folderId,
        ctx.loc.folderName
      );
      if (targetFolderId) {
        const clauses: string[] = [`name contains '${escapeDriveQueryValue(`tape-${audio.id}`)}'`];
        if (audio.cloudFileName) {
          clauses.push(`name = '${escapeDriveQueryValue(audio.cloudFileName)}'`);
        }
        if (audio.title && !isExcludedSystemTapeFile(audio.title, audio.mimeType)) {
          clauses.push(`name = '${escapeDriveQueryValue(audio.title)}'`);
        }
        const q = encodeURIComponent(
          `trashed = false and '${targetFolderId}' in parents and (${clauses.join(' or ')})`
        );
        const searchRes = await fetch(
          `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=20`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (searchRes.ok) {
          const data = (await searchRes.json()) as { files?: Array<{ id: string; name: string }> };
          for (const f of data.files || []) {
            if (!isExcludedSystemTapeFile(f.name)) idsToTrash.add(f.id);
          }
        }
      }
    } catch {
      // proceed with any direct file IDs already gathered
    }

    let trashedAny = false;
    for (const fileId of idsToTrash) {
      try {
        const res = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ trashed: true })
          }
        );
        if (res.ok || res.status === 404) trashedAny = true;
      } catch {
        // continue trashing remaining matches
      }
    }
    return trashedAny;
  }

  if (ctx.loc.provider === 'onedrive') {
    const token =
      yantraAuth.getCloudAccessToken?.('onedrive') || yantraAuth.getSession()?.accessToken;
    if (!token) return false;

    if (audio.cloudFileId) {
      try {
        const res = await fetch(
          `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(audio.cloudFileId)}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` }
          }
        );
        if (res.ok || res.status === 204 || res.status === 404) return true;
      } catch {
        // fall through to path-based delete
      }
    }

    const folder = (ctx.loc.folderName || 'YantraVault').replace(/^\/+|\/+$/g, '');
    const candidates = Array.from(
      new Set(
        [
          audio.cloudFileName,
          `tape-${audio.id}.wav`,
          `tape-${audio.id}.m4a`,
          `tape-${audio.id}.webm`,
          audio.title
        ].filter((n): n is string => Boolean(n) && !isExcludedSystemTapeFile(n))
      )
    );

    let deletedAny = false;
    for (const name of candidates) {
      try {
        const encodedPath = `${folder}/${name}`
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/');
        const res = await fetch(
          `https://graph.microsoft.com/v1.0/me/drive/root:/${encodedPath}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` }
          }
        );
        if (res.ok || res.status === 204) deletedAny = true;
      } catch {
        // try next candidate
      }
    }
    return deletedAny;
  }

  return false;
}

/**
 * Merges cloud Workspace Archive with local state while honoring deletion & purge tombstones
 * from BOTH sides, preventing deleted tapes/artifacts from reappearing and stripping ghost files.
 */
export function mergeArchiveStates(
  cloud: SaarVaultState | null,
  local: SaarVaultState
): SaarVaultState {
  if (!cloud) {
    return local ? pruneVaultStateWithTombstones(local) : { ...EMPTY_VAULT_STATE };
  }

  const mergedDeletedIds = mergeTimestampMaps(cloud.deletedIds, local.deletedIds);
  const mergedPurgedAudioIds = mergeTimestampMaps(cloud.purgedAudioIds, local.purgedAudioIds);

  const mergeById = <T extends { id: string }>(primary: T[], secondary: T[]): T[] => {
    const map = new Map<string, T>();
    for (const item of secondary) if (item?.id) map.set(item.id, item);
    for (const item of primary) if (item?.id) map.set(item.id, item);
    return Array.from(map.values());
  };

  // Deduplicate discovered gdrive_<fileId> items when a canonical aud_... item already tracks that cloudFileId
  const rawAudios = sanitizeAudioItems(mergeById(cloud.audios || [], local.audios || []));
  const canonicalCloudIds = new Set(
    rawAudios
      .filter((a) => !a.id.startsWith('gdrive_') && a.cloudFileId)
      .map((a) => a.cloudFileId!)
  );
  const canonicalIds = new Set(rawAudios.filter((a) => !a.id.startsWith('gdrive_')).map((a) => a.id));

  const dedupedAudios = rawAudios.filter((a) => {
    if (!a.id.startsWith('gdrive_')) return true;
    const driveId = a.cloudFileId || a.id.slice(7);
    if (canonicalCloudIds.has(driveId)) return false;
    const uploadedId = extractUploadedAudioIdFromName(a.title);
    if (uploadedId && canonicalIds.has(uploadedId)) return false;
    return true;
  });

  return pruneVaultStateWithTombstones({
    audios: dedupedAudios,
    shrutis: mergeById(cloud.shrutis || [], local.shrutis || []),
    smarans: mergeById(cloud.smarans || [], local.smarans || []),
    mannans: mergeById(cloud.mannans || [], local.mannans || []),
    pdfs: mergeById(cloud.pdfs || [], local.pdfs || []),
    sketches: mergeById(cloud.sketches || [], local.sketches || []),
    deletedIds: mergedDeletedIds,
    purgedAudioIds: mergedPurgedAudioIds
  });
}
