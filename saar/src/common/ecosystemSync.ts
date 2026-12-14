import { buildMindmapTree, exportSutramandalJson } from '../export/mindmapExporter';
import { SaarVaultState } from '../types/saar';

export interface EcosystemSyncConfig {
  googleOAuthClientId: string;
  sutramandalUrl: string;
}

const ECOSYSTEM_CFG_KEY = 'saar_ecosystem_sync_cfg_v1';
const GDRIVE_TOKEN_KEY = 'saar_gdrive_access_token_v2';
const GDRIVE_TOKEN_EXP_KEY = 'saar_gdrive_token_exp_v2';
const SAAR_DRIVE_FOLDER_NAME = 'Saar Vault';
const SAAR_BACKUP_FILE_NAME = 'saar-vault-backup.json';

const DEFAULT_MANDALA_URL = 'https://project-vayga.github.io/Sutramandal';

function normalizeMandalaUrl(rawUrl?: string): string {
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '');
  if (
    !trimmed ||
    trimmed.toLowerCase() === 'https://project-vayga.github.io/ekam' ||
    trimmed.toLowerCase().includes('project-sutra.github.io/sutramandal')
  ) {
    return DEFAULT_MANDALA_URL;
  }
  return trimmed;
}

export function loadEcosystemSyncConfig(): EcosystemSyncConfig {
  try {
    const raw = window.localStorage.getItem(ECOSYSTEM_CFG_KEY);
    if (!raw) {
      return {
        googleOAuthClientId: '',
        sutramandalUrl: DEFAULT_MANDALA_URL
      };
    }
    const parsed = JSON.parse(raw) as Partial<EcosystemSyncConfig>;
    return {
      googleOAuthClientId: parsed.googleOAuthClientId || '',
      sutramandalUrl: normalizeMandalaUrl(parsed.sutramandalUrl)
    };
  } catch {
    return {
      googleOAuthClientId: '',
      sutramandalUrl: DEFAULT_MANDALA_URL
    };
  }
}

export function saveEcosystemSyncConfig(cfg: EcosystemSyncConfig): void {
  try {
    window.localStorage.setItem(ECOSYSTEM_CFG_KEY, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}

export function storeManualGoogleDriveToken(rawTokenOrUrl: string, expiresInSec = 3500): string {
  let token = rawTokenOrUrl.trim();
  // Support pasting full redirect URL containing #access_token=...
  const hashMatch = token.match(/access_token=([^&]+)/);
  if (hashMatch) {
    token = decodeURIComponent(hashMatch[1]);
  }
  if (!token) {
    throw new Error('No access token found.');
  }
  const expMs = Date.now() + expiresInSec * 1000;
  window.localStorage.setItem(GDRIVE_TOKEN_KEY, token);
  window.localStorage.setItem(GDRIVE_TOKEN_EXP_KEY, String(expMs));
  return token;
}

export function getCachedGoogleDriveToken(): string | null {
  try {
    const token = window.localStorage.getItem(GDRIVE_TOKEN_KEY);
    const exp = Number(window.localStorage.getItem(GDRIVE_TOKEN_EXP_KEY) || '0');
    if (token && exp > Date.now() + 30_000) {
      return token;
    }
  } catch {
    // ignore
  }
  return null;
}

export function clearGoogleDriveToken(): void {
  try {
    window.localStorage.removeItem(GDRIVE_TOKEN_KEY);
    window.localStorage.removeItem(GDRIVE_TOKEN_EXP_KEY);
  } catch {
    // ignore
  }
}

function isCapacitorNative(): boolean {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
    .Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

/**
 * Opens an external URL safely across Capacitor Android (system Chrome / Custom Tabs) and Web/PWA.
 */
export async function openExternalUrlSafely(url: string): Promise<void> {
  const cap = (
    window as unknown as {
      Capacitor?: {
        Plugins?: {
          Browser?: { open: (opts: { url: string }) => Promise<void> };
        };
      };
    }
  ).Capacitor;

  if (cap?.Plugins?.Browser?.open) {
    try {
      await cap.Plugins.Browser.open({ url });
      return;
    } catch {
      // fallback to window.open
    }
  }
  window.open(url, isCapacitorNative() ? '_system' : '_blank', 'noopener,noreferrer');
}

/**
 * Exports a portable JSON backup of the entire Saar Vault (metadata, Shruti, Smaran, Mannan, PDFs).
 */
export function buildVaultBackupJson(vault: SaarVaultState): string {
  return JSON.stringify(
    {
      schema: 'saar.vault.backup',
      schemaVersion: '1.1',
      exportedAtIso: new Date().toISOString(),
      vault
    },
    null,
    2
  );
}

/**
 * Parses and merges an imported Saar Vault backup JSON without duplicating existing artifacts.
 */
export function mergeVaultBackupJson(
  current: SaarVaultState,
  rawJson: string
): { merged: SaarVaultState; addedCount: number } {
  const parsed = JSON.parse(rawJson) as { vault?: Partial<SaarVaultState> } & Partial<SaarVaultState>;
  const incoming: Partial<SaarVaultState> = parsed.vault ?? parsed;

  const mergeById = <T extends { id: string }>(existingList: T[], newList?: T[]): T[] => {
    if (!Array.isArray(newList)) return existingList;
    const seen = new Set(existingList.map((x) => x.id));
    const additions = newList.filter((item) => item && typeof item.id === 'string' && !seen.has(item.id));
    return [...additions, ...existingList];
  };

  const audios = mergeById(current.audios, incoming.audios);
  const shrutis = mergeById(current.shrutis, incoming.shrutis);
  const smarans = mergeById(current.smarans, incoming.smarans);
  const mannans = mergeById(current.mannans, incoming.mannans);
  const pdfs = mergeById(current.pdfs, incoming.pdfs);

  const addedCount =
    audios.length -
    current.audios.length +
    (shrutis.length - current.shrutis.length) +
    (smarans.length - current.smarans.length) +
    (mannans.length - current.mannans.length) +
    (pdfs.length - current.pdfs.length);

  return {
    merged: { audios, shrutis, smarans, mannans, pdfs },
    addedCount
  };
}

/**
 * Finds or creates the dedicated "Saar Vault" folder in the user's Google Drive.
 */
async function ensureSaarDriveFolder(token: string): Promise<string> {
  const q = `name='${SAAR_DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (searchRes.status === 401) {
    clearGoogleDriveToken();
    throw new Error('Google Drive session expired. Tap Backup/Restore again to reconnect.');
  }
  if (!searchRes.ok) {
    throw new Error(`Google Drive folder lookup failed (${searchRes.status}).`);
  }
  const searchJson = (await searchRes.json()) as { files?: Array<{ id: string }> };
  if (searchJson.files?.[0]?.id) {
    return searchJson.files[0].id;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      name: SAAR_DRIVE_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder'
    })
  });
  if (!createRes.ok) {
    throw new Error(`Could not create "${SAAR_DRIVE_FOLDER_NAME}" folder (${createRes.status}).`);
  }
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

/**
 * Backs up Saar Vault JSON into Google Drive ("Saar Vault/saar-vault-backup.json").
 */
export async function backupVaultToGoogleDrive(
  vault: SaarVaultState,
  clientId: string
): Promise<string> {
  const token = await requestGoogleDriveToken(clientId.trim());
  const folderId = await ensureSaarDriveFolder(token);
  const payload = buildVaultBackupJson(vault);

  const q = `name='${SAAR_BACKUP_FILE_NAME}' and '${folderId}' in parents and trashed=false`;
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!searchRes.ok) {
    throw new Error(`Google Drive file lookup failed (${searchRes.status}).`);
  }
  const searchJson = (await searchRes.json()) as { files?: Array<{ id: string }> };
  const existingId = searchJson.files?.[0]?.id;

  const metadata: Record<string, unknown> = {
    name: SAAR_BACKUP_FILE_NAME,
    mimeType: 'application/json'
  };
  if (!existingId) {
    metadata.parents = [folderId];
  }

  const boundary = 'saar_drive_boundary_7f9a';
  const multipartBody = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json',
    '',
    payload,
    `--${boundary}--`
  ].join('\r\n');

  const uploadUrl = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

  const uploadRes = await fetch(uploadUrl, {
    method: existingId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body: multipartBody
  });

  if (!uploadRes.ok) {
    throw new Error(`Google Drive upload failed (${uploadRes.status}).`);
  }

  return `GOOGLE DRIVE SYNCED ("Saar Vault/${SAAR_BACKUP_FILE_NAME}"): ${vault.audios.length} tapes, ${vault.shrutis.length} shruti, ${vault.mannans.length} mannan.`;
}

export async function restoreVaultFromGoogleDrive(
  currentVault: SaarVaultState,
  clientId: string
): Promise<{ merged: SaarVaultState; message: string }> {
  const token = await requestGoogleDriveToken(clientId.trim());
  const q = `name='${SAAR_BACKUP_FILE_NAME}' and trashed=false`;
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime desc&fields=files(id,name,modifiedTime)`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (searchRes.status === 401) {
    clearGoogleDriveToken();
    throw new Error('Google Drive session expired. Tap Restore again to reconnect.');
  }
  if (!searchRes.ok) {
    throw new Error(`Google Drive search failed (${searchRes.status}).`);
  }
  const searchJson = (await searchRes.json()) as { files?: Array<{ id: string }> };
  const fileId = searchJson.files?.[0]?.id;
  if (!fileId) {
    throw new Error(`No ${SAAR_BACKUP_FILE_NAME} found in Google Drive yet.`);
  }

  const dlRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!dlRes.ok) {
    throw new Error(`Google Drive download failed (${dlRes.status}).`);
  }

  const rawText = await dlRes.text();
  const { merged, addedCount } = mergeVaultBackupJson(currentVault, rawText);
  return {
    merged,
    message: `GOOGLE DRIVE RESTORED: Merged ${addedCount} new item(s) into Vault.`
  };
}

/**
 * Acquires a Google Drive access token cleanly across both Web/PWA (GIS popup)
 * and Android Capacitor APK (system Chrome browser OAuth to avoid Google's WebView block).
 */
export async function requestGoogleDriveToken(clientId: string): Promise<string> {
  const cached = getCachedGoogleDriveToken();
  if (cached) return cached;

  if (!clientId) {
    throw new Error(
      'Enter your Google OAuth Web Client ID in Keys (or use "Share Backup to Drive App" for zero-config Drive save).'
    );
  }

  // On Android Capacitor APK (https://localhost), embedded WebView popups are blocked by Google (disallowed_useragent).
  // Launch Google OAuth in the device's real Chrome browser and accept the returned redirect URL / token.
  if (isCapacitorNative()) {
    const redirectUri = 'https://project-vayga.github.io/Ekam';
    const authUrl =
      'https://accounts.google.com/o/oauth2/v2/auth' +
      `?client_id=${encodeURIComponent(clientId)}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      '&response_type=token' +
      `&scope=${encodeURIComponent('https://www.googleapis.com/auth/drive.file')}` +
      '&include_granted_scopes=true' +
      '&prompt=consent';

    await openExternalUrlSafely(authUrl);
    const pasted = window.prompt(
      'Complete Google sign-in in Chrome, then copy the browser address bar URL (containing #access_token=...) and paste it here:'
    );
    if (!pasted) {
      throw new Error('Google Drive sign-in cancelled.');
    }
    return storeManualGoogleDriveToken(pasted);
  }

  // Web / iOS Safari PWA: Google Identity Services token popup
  return new Promise((resolve, reject) => {
    const existingGoogle = (
      window as unknown as {
        google?: {
          accounts?: {
            oauth2?: {
              initTokenClient: (cfg: {
                client_id: string;
                scope: string;
                callback: (resp: {
                  access_token?: string;
                  expires_in?: number;
                  error?: string;
                }) => void;
              }) => { requestAccessToken: () => void };
            };
          };
        };
      }
    ).google;

    const triggerFlow = () => {
      const g = (
        window as unknown as {
          google?: {
            accounts?: {
              oauth2?: {
                initTokenClient: (cfg: {
                  client_id: string;
                  scope: string;
                  callback: (resp: {
                    access_token?: string;
                    expires_in?: number;
                    error?: string;
                  }) => void;
                }) => { requestAccessToken: () => void };
              };
            };
          };
        }
      ).google;

      if (!g?.accounts?.oauth2) {
        reject(new Error('Google Identity script unavailable offline. Use Local Snapshot Backup.'));
        return;
      }

      const client = g.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: 'https://www.googleapis.com/auth/drive.file',
        callback: (resp) => {
          if (resp.access_token) {
            const tok = storeManualGoogleDriveToken(resp.access_token, resp.expires_in || 3500);
            resolve(tok);
          } else {
            reject(new Error(resp.error || 'Google Drive sign-in cancelled.'));
          }
        }
      });
      client.requestAccessToken();
    };

    if (existingGoogle?.accounts?.oauth2) {
      triggerFlow();
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = triggerFlow;
    script.onerror = () =>
      reject(new Error('Could not load Google sign-in SDK. Check network or use Local Backup.'));
    document.head.appendChild(script);
  });
}

/**
 * Direct Sutramandal Ecosystem Handoff:
 * Packages any Saar distillation into a Sutramandal mindmap payload, copies it to clipboard,
 * and opens Sutramandal in the system browser / new tab.
 */
export async function handoffToSutramandal(
  title: string,
  markdown: string,
  stage: 'shruti' | 'smaran' | 'mannan',
  sutramandalBaseUrl: string
): Promise<string> {
  const doc = buildMindmapTree(title, markdown, stage);
  const jsonStr = exportSutramandalJson(doc);

  try {
    await navigator.clipboard?.writeText(jsonStr);
  } catch {
    // clipboard may require user gesture on some WebViews
  }

  const cleanBase = normalizeMandalaUrl(sutramandalBaseUrl);
  const encoded = encodeURIComponent(jsonStr);
  if (encoded.length <= 14000) {
    await openExternalUrlSafely(`${cleanBase}/#saar_import=${encoded}`);
    return `SENT TO MANDALA: "${title}" (opened + copied to clipboard).`;
  }

  await openExternalUrlSafely(cleanBase);
  return 'MANDALA OPENED: Large map copied to clipboard — paste inside Mandala.';
}
