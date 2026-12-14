import { resolveAudioPlaybackUrl } from '../common/localStore';
import { resolveProviderFromKosh } from '../common/modelCatalog';
import { decodeTo16kMonoFloat32, prepareAudioChunks } from '../ingest/audioOptimizer';
import { AudioRecordItem, LadderTier, ModelFamily, ShrutiArtifact } from '../types/saar';
import { splitAudioBlobForSarvam } from './audioChunker';
import {
  formatSpeakerTurns,
  normalizeSpeakerLabel,
  SpeakerSegment,
  stitchTranscriptChunks
} from './speakerUtils';

export type WhisperModelSize = 'base' | 'small';

export interface RunShrutiOptions {
  tier: LadderTier;
  family: ModelFamily;
  modelId?: string;
  baseUrl?: string;
  authHeader?: string;
  authPrefix?: string;
  apiKey: string;
  languageHint?: string;
  whisperModel?: WhisperModelSize;
  enableDiarization?: boolean;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
}

export type DiarizedShrutiArtifact = ShrutiArtifact & {
  speakerMap?: Record<string, string>;
};

interface ShrutiRunOutput {
  transcript: string;
  label: string;
  requestedModelId: string;
  resolvedModel?: string;
  isOpenRouter: boolean;
  modelDisplayLabel: string;
}

const STT_CONCURRENCY = 3;
const STT_CHUNK_SEC = 25;
const STT_OVERLAP_SEC = 1.5;

const GEMINI_INLINE_MAX_BYTES = 12 * 1024 * 1024; // 12 MB threshold for switching to Files API
const GEMINI_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB chunk size (Google resumable upload standard)
const GEMINI_DIARIZATION_MAX_SEC = 15 * 60; // Gemini Transcribe 1 caps speaker diarization at 15 minutes
const MAX_CONTINUATION_ROUNDS = 12;

function detectOpenRouter(family: string, baseUrl: string, modelId: string): boolean {
  const f = (family || '').toLowerCase();
  const u = (baseUrl || '').toLowerCase();
  const m = (modelId || '').toLowerCase();
  return f.includes('openrouter') || u.includes('openrouter.ai') || m.startsWith('openrouter/');
}

function isGeminiTranscribeModel(modelId: string): boolean {
  const lower = (modelId || '').toLowerCase();
  return lower.includes('transcribe');
}

function formatShrutiModelLabel(
  requestedModelId: string,
  resolvedModel: string | undefined,
  isOpenRouter: boolean
): string {
  const effective = (resolvedModel || requestedModelId || '').trim();
  if (!effective) return '';
  if (isOpenRouter) {
    return effective.endsWith('(OR)') ? effective : `${effective} (OR)`;
  }
  return effective;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Operation aborted by user.', 'AbortError'));
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Operation aborted by user.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function formatDurationShort(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const totalSec = Math.round(seconds);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

/**
 * Lightweight browser audio duration probe using HTMLAudioElement metadata
 * (avoids decoding multi-hour files into PCM RAM just to check length).
 */
async function probeBlobDurationSec(blob: Blob): Promise<number | null> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return null;
  const objUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<number | null>((resolve) => {
      const el = document.createElement('audio');
      el.preload = 'metadata';
      const done = (val: number | null) => {
        el.onloadedmetadata = null;
        el.onerror = null;
        el.src = '';
        resolve(val);
      };
      const timeout = setTimeout(() => done(null), 3500);
      el.onloadedmetadata = () => {
        clearTimeout(timeout);
        const dur = el.duration;
        done(Number.isFinite(dur) && dur > 0 ? dur : null);
      };
      el.onerror = () => {
        clearTimeout(timeout);
        done(null);
      };
      el.src = objUrl;
    });
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

async function fetchAudioBlob(audio: AudioRecordItem): Promise<Blob> {
  const url = await resolveAudioPlaybackUrl(audio);
  if (!url) {
    throw new Error(`Audio source "${audio.title}" could not be loaded from vault.`);
  }
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to read audio stream (${res.status}).`);
  }
  return res.blob();
}

function mapLanguageCode(hint?: string): string {
  if (!hint || hint === 'auto') return 'unknown';
  return hint;
}

interface MultipartChunkResult {
  text: string;
  segments?: SpeakerSegment[];
  resolvedModel?: string;
}

async function callMultipartSttChunk(
  endpoint: string,
  modelId: string,
  authHeader: string,
  authPrefix: string,
  wavBlob: Blob,
  apiKey: string,
  languageCode: string,
  diarize: boolean,
  signal?: AbortSignal,
  attempt = 1
): Promise<MultipartChunkResult> {
  const isSarvamDictate =
    modelId.toLowerCase().startsWith('dictate') && endpoint.includes('/v2/dictate');
  const form = new FormData();
  form.append('file', wavBlob, 'chunk.wav');

  const isSarvamStt = endpoint.includes('sarvam.ai');
  if (isSarvamDictate) {
    if (modelId.trim()) {
      form.append('model', modelId.trim());
    }
    // Sarvam Dictate uses "auto" for automatic detection (never "unknown") and codemix for natural Hinglish/Indic+English
    form.append('language_code', languageCode && languageCode !== 'unknown' ? languageCode : 'auto');
    form.append('mode', 'codemix');
  } else {
    form.append('model', modelId);
    if (languageCode && languageCode !== 'unknown') {
      form.append('language_code', languageCode);
    } else if (!endpoint.includes('/audio/transcriptions')) {
      form.append('language_code', 'unknown');
    }
    if (isSarvamStt) {
      form.append('mode', 'codemix');
    }
    if (diarize) {
      form.append('with_diarization', 'true');
    }
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    signal,
    headers: {
      [authHeader]: authPrefix ? `${authPrefix} ${apiKey}` : apiKey
    },
    body: form
  });

  if ((res.status === 429 || res.status >= 500) && attempt < 3) {
    await abortableSleep(600 * attempt, signal);
    return callMultipartSttChunk(
      endpoint,
      modelId,
      authHeader,
      authPrefix,
      wavBlob,
      apiKey,
      languageCode,
      diarize,
      signal,
      attempt + 1
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (diarize && !isSarvamDictate && res.status === 400 && errText.toLowerCase().includes('diariz')) {
      return callMultipartSttChunk(
        endpoint,
        modelId,
        authHeader,
        authPrefix,
        wavBlob,
        apiKey,
        languageCode,
        false,
        signal,
        attempt
      );
    }
    throw new Error(`STT API error (${res.status}): ${errText.slice(0, 160) || res.statusText}`);
  }

  const data = (await res.json()) as {
    model?: string;
    transcript?: string;
    text?: string;
    diarized_transcript?: {
      entries?: Array<{ speaker_id?: string; transcript?: string }>;
    };
  };

  const resolvedModel =
    typeof data.model === 'string' && data.model.trim() ? data.model.trim() : undefined;

  const entries = data.diarized_transcript?.entries;
  if (diarize && !isSarvamDictate && Array.isArray(entries) && entries.length > 0) {
    const segments: SpeakerSegment[] = entries
      .filter((e) => e.transcript && e.transcript.trim())
      .map((e, idx) => ({
        speakerId: normalizeSpeakerLabel(e.speaker_id ?? idx),
        text: (e.transcript || '').trim()
      }));
    if (segments.length > 0) {
      return {
        text: formatSpeakerTurns(segments),
        segments,
        resolvedModel
      };
    }
  }

  // Sarvam Dictate returns cleaned/filler-free finished prose in `text` and raw STT in `transcript`
  const cleanedText = isSarvamDictate
    ? (data.text || data.transcript || '').trim()
    : (data.transcript || data.text || '').trim();

  return { text: cleanedText, resolvedModel };
}

async function runMultipartSttParallel(
  audioBlob: Blob,
  family: string,
  baseUrl: string,
  modelId: string,
  authHeader: string,
  authPrefix: string,
  apiKey: string,
  languageHint: string | undefined,
  diarize: boolean,
  signal?: AbortSignal,
  onProgress?: (msg: string) => void
): Promise<ShrutiRunOutput> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const isSarvam = cleanBase.includes('sarvam.ai');
  const isDictate = isSarvam && modelId.toLowerCase().startsWith('dictate');
  const isOpenRouter = detectOpenRouter(family, cleanBase, modelId);

  if (isOpenRouter) {
    throw new Error(
      `OpenRouter (${modelId}) does not expose an /audio/transcriptions STT endpoint for Shruti. Select a speech-to-text model such as Sarvam (saaras:v4 / dictate-v1), Google Gemini (gemini-transcribe-1), or Whisper.`
    );
  }

  const endpoint =
    cleanBase.endsWith('/speech-to-text') ||
    cleanBase.endsWith('/v2/dictate') ||
    cleanBase.endsWith('/audio/transcriptions')
      ? cleanBase
      : isDictate
      ? `${cleanBase.replace(/\/v1$/, '')}/v2/dictate`
      : isSarvam
      ? `${cleanBase.replace(/\/v1$/, '')}/speech-to-text`
      : `${cleanBase}/audio/transcriptions`;

  const plan = await splitAudioBlobForSarvam(
    audioBlob,
    STT_CHUNK_SEC,
    STT_OVERLAP_SEC,
    onProgress
  );
  const langCode = mapLanguageCode(languageHint);
  const total = plan.chunks.length;

  if (plan.isShortClip) {
    onProgress?.(
      `${modelId}: ${isDictate ? 'Dictating (Smart cleanup)' : 'Transcribing'} (${Math.round(plan.totalDurationSec)}s)${diarize && !isDictate ? ' · Samwad' : ''}...`
    );
    const single = await callMultipartSttChunk(
      endpoint,
      modelId,
      authHeader,
      authPrefix,
      plan.chunks[0].wavBlob,
      apiKey,
      langCode,
      diarize,
      signal
    );
    const resolvedModel = single.resolvedModel || modelId;
    const modelDisplayLabel = formatShrutiModelLabel(modelId, resolvedModel, isOpenRouter);
    return {
      transcript: single.text,
      label: `${modelDisplayLabel}${diarize && !isDictate ? ' · Samwad' : isDictate ? ' · Smart' : ''}`,
      requestedModelId: modelId,
      resolvedModel,
      isOpenRouter,
      modelDisplayLabel
    };
  }

  const results = new Array<MultipartChunkResult>(total);
  let nextIdx = 0;
  let completed = 0;

  onProgress?.(`${modelId}: Dispatching ${total} chunks (${STT_CONCURRENCY}x parallel)...`);

  async function worker() {
    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Operation aborted by user.', 'AbortError');
      }
      const idx = nextIdx++;
      if (idx >= total) break;
      const chunk = plan.chunks[idx];
      results[idx] = await callMultipartSttChunk(
        endpoint,
        modelId,
        authHeader,
        authPrefix,
        chunk.wavBlob,
        apiKey,
        langCode,
        diarize,
        signal
      );
      completed++;
      onProgress?.(`${modelId}: ${completed}/${total} chunks complete...`);
    }
  }

  const workers = Array.from({ length: Math.min(STT_CONCURRENCY, total) }, () => worker());
  await Promise.all(workers);

  const allSegments: SpeakerSegment[] = [];
  let hasDiarized = false;
  let capturedResolvedModel: string | undefined;
  for (const r of results) {
    if (!capturedResolvedModel && r.resolvedModel) {
      capturedResolvedModel = r.resolvedModel;
    }
    if (r.segments && r.segments.length > 0) {
      hasDiarized = true;
      allSegments.push(...r.segments);
    }
  }

  const transcript = hasDiarized
    ? formatSpeakerTurns(allSegments)
    : stitchTranscriptChunks(results.map((r) => r.text));

  const resolvedModel = capturedResolvedModel || modelId;
  const modelDisplayLabel = formatShrutiModelLabel(modelId, resolvedModel, isOpenRouter);

  return {
    transcript,
    label: `${modelDisplayLabel} · ${total}x Parallel${diarize && !isDictate ? ' · Samwad' : ''}`,
    requestedModelId: modelId,
    resolvedModel,
    isOpenRouter,
    modelDisplayLabel
  };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

// ============================================================================
// GEMINI FILES API (RESUMABLE UPLOAD UP TO 2 GB) + INTERACTIONS API (UP TO 8H)
// ============================================================================

interface GeminiUploadedFile {
  name: string;
  uri: string;
  mimeType: string;
  state?: string;
}

interface GeminiFileUploadResponse {
  file?: {
    name?: string;
    uri?: string;
    mimeType?: string;
    state?: string;
  };
  name?: string;
  uri?: string;
  mimeType?: string;
  state?: string;
}

function getGeminiApiOriginAndVersion(baseUrl: string): { origin: string; apiVersion: string } {
  const clean = baseUrl.replace(/\/+$/, '');
  try {
    const u = new URL(clean);
    const ver = u.pathname.replace(/^\/+|\/+$/g, '') || 'v1beta';
    return { origin: u.origin, apiVersion: ver };
  } catch {
    return { origin: 'https://generativelanguage.googleapis.com', apiVersion: 'v1beta' };
  }
}

async function uploadToGeminiFilesApi(
  blob: Blob,
  displayName: string,
  mimeType: string,
  baseUrl: string,
  apiKey: string,
  signal?: AbortSignal,
  onProgress?: (msg: string) => void
): Promise<GeminiUploadedFile> {
  const { origin, apiVersion } = getGeminiApiOriginAndVersion(baseUrl);
  const startUrl = `${origin}/upload/${apiVersion}/files`;
  const totalBytes = blob.size;

  onProgress?.(`Uploading audio (${(totalBytes / (1024 * 1024)).toFixed(1)} MB) to Gemini Files API...`);

  const startRes = await fetch(startUrl, {
    method: 'POST',
    signal,
    headers: {
      'x-goog-api-key': apiKey,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(totalBytes),
      'X-Goog-Upload-Header-Content-Type': mimeType,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      file: { display_name: displayName.slice(0, 120) || 'saar-audio' }
    })
  });

  if (!startRes.ok) {
    const errText = await startRes.text().catch(() => '');
    throw new Error(`Gemini Files upload init failed (${startRes.status}): ${errText.slice(0, 180)}`);
  }

  const uploadUrl = startRes.headers.get('x-goog-upload-url');
  if (!uploadUrl) {
    throw new Error('Gemini Files API did not return an upload URL.');
  }

  let offset = 0;
  let finalFileJson: GeminiFileUploadResponse | null = null;

  while (offset < totalBytes) {
    if (signal?.aborted) {
      throw new DOMException('Operation aborted by user.', 'AbortError');
    }
    const end = Math.min(totalBytes, offset + GEMINI_UPLOAD_CHUNK_BYTES);
    const isLast = end >= totalBytes;
    const chunk = blob.slice(offset, end);

    const chunkRes = await fetch(uploadUrl, {
      method: 'POST',
      signal,
      headers: {
        'X-Goog-Upload-Offset': String(offset),
        'X-Goog-Upload-Command': isLast ? 'upload, finalize' : 'upload'
      },
      body: chunk
    });

    if (!chunkRes.ok) {
      const errText = await chunkRes.text().catch(() => '');
      throw new Error(`Gemini Files chunk upload failed (${chunkRes.status}): ${errText.slice(0, 180)}`);
    }

    offset = end;
    if (totalBytes > GEMINI_UPLOAD_CHUNK_BYTES) {
      const pct = Math.min(100, Math.round((offset / totalBytes) * 100));
      onProgress?.(`Uploading audio to Gemini Files API: ${pct}%...`);
    }

    if (isLast) {
      finalFileJson = (await chunkRes.json().catch(() => null)) as GeminiFileUploadResponse | null;
    }
  }

  const resolvedFile = finalFileJson ? (finalFileJson.file || finalFileJson) : null;
  const fileObj: GeminiUploadedFile | null =
    resolvedFile && resolvedFile.uri && resolvedFile.name
      ? {
          name: resolvedFile.name,
          uri: resolvedFile.uri,
          mimeType: resolvedFile.mimeType || mimeType,
          state: resolvedFile.state
        }
      : null;
  if (!fileObj?.uri || !fileObj?.name) {
    throw new Error('Gemini Files API upload finalized without a file URI.');
  }

  let currentState = fileObj.state || 'ACTIVE';
  const statusUrl = `${origin}/${apiVersion}/${fileObj.name}`;
  let pollAttempt = 0;

  while (currentState === 'PROCESSING') {
    if (signal?.aborted) {
      throw new DOMException('Operation aborted by user.', 'AbortError');
    }
    pollAttempt++;
    onProgress?.(`Preparing uploaded audio on Gemini (${pollAttempt})...`);
    await abortableSleep(Math.min(3000, 1000 + pollAttempt * 350), signal);

    const pollRes = await fetch(statusUrl, {
      method: 'GET',
      signal,
      headers: { 'x-goog-api-key': apiKey }
    });
    if (!pollRes.ok) {
      const errText = await pollRes.text().catch(() => '');
      throw new Error(`Gemini file status check failed (${pollRes.status}): ${errText.slice(0, 160)}`);
    }
    const polled = (await pollRes.json()) as { state?: string; error?: { message?: string } };
    currentState = polled.state || 'ACTIVE';
    if (currentState === 'FAILED') {
      throw new Error(polled.error?.message || 'Gemini failed to process uploaded audio.');
    }
  }

  return {
    name: fileObj.name,
    uri: fileObj.uri,
    mimeType: fileObj.mimeType || mimeType,
    state: currentState
  };
}

async function deleteGeminiUploadedFile(
  fileName: string,
  baseUrl: string,
  apiKey: string
): Promise<void> {
  if (!fileName) return;
  const { origin, apiVersion } = getGeminiApiOriginAndVersion(baseUrl);
  await fetch(`${origin}/${apiVersion}/${fileName}`, {
    method: 'DELETE',
    headers: { 'x-goog-api-key': apiKey }
  }).catch(() => {});
}

interface GeminiInteractionOutputItem {
  type?: string;
  text?: string;
  content?: string | Array<{ text?: string; audio_transcription?: { speaker_label?: string; text?: string } }>;
  speaker_label?: string;
  speaker?: string;
  audio_transcription?: {
    speaker_label?: string;
    text?: string;
    transcript?: string;
  };
  parts?: Array<{
    text?: string;
    audio_transcription?: { speaker_label?: string; text?: string };
  }>;
}

interface GeminiInteractionResponse {
  id?: string;
  model?: string;
  status?: string;
  output_text?: string;
  outputs?: GeminiInteractionOutputItem[];
  continuation_token?: string;
  error?: { message?: string; code?: number };
}

function extractInteractionTranscript(
  interaction: GeminiInteractionResponse,
  diarize: boolean
): string {
  const outputs = Array.isArray(interaction.outputs) ? interaction.outputs : [];
  const speakerSegments: SpeakerSegment[] = [];
  const textChunks: string[] = [];

  for (const out of outputs) {
    if (!out) continue;

    // 1. Structured audio_transcription object (speaker diarization)
    const tx = out.audio_transcription;
    if (tx) {
      const spoken = (tx.text || tx.transcript || out.text || '').trim();
      if (spoken) {
        if (diarize && tx.speaker_label) {
          speakerSegments.push({
            speakerId: normalizeSpeakerLabel(tx.speaker_label),
            text: spoken
          });
        } else {
          textChunks.push(spoken);
        }
      }
      continue;
    }

    // 2. Output with speaker_label directly on item
    if (diarize && (out.speaker_label || out.speaker) && typeof out.text === 'string' && out.text.trim()) {
      speakerSegments.push({
        speakerId: normalizeSpeakerLabel(out.speaker_label || out.speaker || 0),
        text: out.text.trim()
      });
      continue;
    }

    // 3. Nested parts[] array
    if (Array.isArray(out.parts) && out.parts.length > 0) {
      for (const part of out.parts) {
        const ptx = part?.audio_transcription;
        const spoken = (ptx?.text || part?.text || '').trim();
        if (!spoken) continue;
        if (diarize && ptx?.speaker_label) {
          speakerSegments.push({
            speakerId: normalizeSpeakerLabel(ptx.speaker_label),
            text: spoken
          });
        } else {
          textChunks.push(spoken);
        }
      }
      continue;
    }

    // 4. Nested content[] array (e.g. type: "message" with content: [{ type: "text", text: "..." }])
    if (Array.isArray(out.content) && out.content.length > 0) {
      for (const item of out.content) {
        const ctxTx = item?.audio_transcription;
        const spoken = (ctxTx?.text || item?.text || '').trim();
        if (!spoken) continue;
        if (diarize && ctxTx?.speaker_label) {
          speakerSegments.push({
            speakerId: normalizeSpeakerLabel(ctxTx.speaker_label),
            text: spoken
          });
        } else {
          textChunks.push(spoken);
        }
      }
      continue;
    }

    // 5. Plain text output item (Interactions API standard)
    if (typeof out.text === 'string' && out.text.trim()) {
      textChunks.push(out.text.trim());
      continue;
    }

    // 6. Direct transcript field fallback
    const directTx = (out as unknown as { transcript?: string }).transcript;
    if (typeof directTx === 'string' && directTx.trim()) {
      textChunks.push(directTx.trim());
      continue;
    }

    // 7. String content fallback
    if (typeof out.content === 'string' && out.content.trim()) {
      textChunks.push(out.content.trim());
    }
  }

  if (speakerSegments.length > 0) {
    return formatSpeakerTurns(speakerSegments);
  }
  if (textChunks.length > 0) {
    return textChunks.join('\n\n').trim();
  }
  if (interaction.output_text && interaction.output_text.trim()) {
    return interaction.output_text.trim();
  }

  // Deep fallback: walk outputs for any nested { text } or { transcript } fields
  const deepTexts: string[] = [];
  const walk = (node: unknown, depth = 0) => {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      if (typeof obj.transcript === 'string' && obj.transcript.trim()) {
        deepTexts.push(obj.transcript.trim());
      } else if (typeof obj.text === 'string' && obj.text.trim()) {
        deepTexts.push(obj.text.trim());
      }
      for (const [k, v] of Object.entries(obj)) {
        if (k === 'text' || k === 'transcript' || k === 'uri' || k === 'mime_type' || k === 'type') continue;
        walk(v, depth + 1);
      }
    }
  };
  walk(outputs);
  return deepTexts.join('\n\n').trim();
}

async function runGeminiInteractionsLongForm(
  uploadedFile: GeminiUploadedFile,
  baseUrl: string,
  modelId: string,
  apiKey: string,
  languageHint: string | undefined,
  diarize: boolean,
  durationSec: number | null,
  signal?: AbortSignal,
  onProgress?: (msg: string) => void
): Promise<ShrutiRunOutput> {
  const { origin } = getGeminiApiOriginAndVersion(baseUrl);
  // Dedicated transcription models (gemini-transcribe-1) live on /v1beta/interactions
  const interactionsEndpoint = `${origin}/v1beta/interactions`;
  const isDedicatedTranscribe = isGeminiTranscribeModel(modelId);

  // Gemini Transcribe 1 caps speaker diarization at 15 minutes; use Smart Mode above 15m to avoid truncation
  const exceedsDiarizationCap =
    isDedicatedTranscribe && diarize && durationSec !== null && durationSec > GEMINI_DIARIZATION_MAX_SEC;
  const effectiveDiarize = diarize && !exceedsDiarizationCap;

  if (exceedsDiarizationCap) {
    onProgress?.(
      `${modelId}: Recording (${formatDurationShort(durationSec!)}) exceeds 15m diarization cap — using Smart Mode (up to 8h)...`
    );
  }

  const languageCodes =
    languageHint && languageHint !== 'auto' ? [languageHint] : undefined;

  const langInstruction =
    languageHint && languageHint !== 'auto'
      ? `Primary language hint: ${languageHint}.`
      : 'Transcribe faithfully in the spoken language(s), preserving natural Hinglish or code-switching without translating.';

  const speakerInstruction = effectiveDiarize
    ? 'Identify distinct speakers and format every speaker turn strictly as "[Speaker 1] <spoken text>" and "[Speaker 2] <spoken text>" separated by a blank line. Do not invent speaker names. Remove filler words ("um", "uh") and false starts.'
    : 'Apply clean Smart transcription: remove filler words ("um", "uh", "like"), resolve spoken self-corrections naturally, and format into clean paragraphs or lists without timestamps or speaker prefixes.';

  const multimodalPrompt = `You are Shruti, a precision audio transcription engine. ${langInstruction} ${speakerInstruction} Return only the clean transcript text.`;

  const useBackground = durationSec !== null && durationSec > 600;

  const buildRequestBody = (continuationToken?: string): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: modelId
    };

    // Only use async background polling for long-form recordings (>10 min);
    // short/medium clips run synchronously per Gemini Transcribe 1 quickstart.
    if (useBackground) {
      body.background = true;
    }

    if (continuationToken) {
      body.continuation_token = continuationToken;
    }

    if (isDedicatedTranscribe) {
      body.input = [
        {
          type: 'audio',
          uri: uploadedFile.uri,
          mime_type: uploadedFile.mimeType
        }
      ];

      // Use verbatim + word timestamps by default (avoids gemini-transcribe-1's empty/dropped-segment
      // bug in smart mode and preserves spoken edit cues for Saar's Rambler Polish).
      const modeConfig: Record<string, unknown> = {
        type: 'verbatim',
        timestamp_granularities: ['word']
      };
      if (effectiveDiarize) {
        modeConfig.diarization_mode = 'speaker';
      }
      const transcriptionConfig: Record<string, unknown> = {
        mode: modeConfig
      };
      if (languageCodes) {
        transcriptionConfig.language_codes = languageCodes;
      }
      body.generation_config = {
        transcription_config: transcriptionConfig
      };
    } else {
      body.input = [
        { type: 'text', text: multimodalPrompt },
        {
          type: 'audio',
          uri: uploadedFile.uri,
          mime_type: uploadedFile.mimeType
        }
      ];
      body.generation_config = {
        temperature: 0.1
      };
    }

    return body;
  };

  const accumulatedParts: string[] = [];
  let continuationToken: string | undefined = undefined;
  let resolvedModel = modelId;
  let round = 0;
  let lastStatus = 'unknown';
  let lastOutputCount = 0;

  while (round < MAX_CONTINUATION_ROUNDS) {
    round++;
    if (signal?.aborted) {
      throw new DOMException('Operation aborted by user.', 'AbortError');
    }

    const durTag = durationSec ? ` (${formatDurationShort(durationSec)})` : '';
    const modeTag = isDedicatedTranscribe
      ? effectiveDiarize
        ? ' · Samwad'
        : ' · Smart'
      : effectiveDiarize
      ? ' · Samwad'
      : '';
    onProgress?.(
      round === 1
        ? `${modelId}: Starting background transcription${durTag}${modeTag}...`
        : `${modelId}: Continuing long-form decode (part ${round})...`
    );

    const createRes = await fetch(interactionsEndpoint, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(buildRequestBody(continuationToken))
    });

    if (!createRes.ok) {
      const errText = await createRes.text().catch(() => '');
      throw new Error(
        `Gemini Interactions API error (${createRes.status}): ${errText.slice(0, 220) || createRes.statusText}`
      );
    }

    let interaction = (await createRes.json()) as GeminiInteractionResponse;
    if (interaction.model?.trim()) resolvedModel = interaction.model.trim();

    let pollCount = 0;
    const pollStart = Date.now();
    while (
      interaction.status === 'in_progress' ||
      interaction.status === 'queued' ||
      interaction.status === 'running'
    ) {
      if (!interaction.id) break;
      pollCount++;
      const elapsedSec = Math.round((Date.now() - pollStart) / 1000);
      const delayMs = pollCount <= 4 ? 1200 : pollCount <= 12 ? 2200 : 3500;
      onProgress?.(
        `${modelId}: Transcribing in background${durTag}${modeTag} (${elapsedSec}s)...`
      );
      await abortableSleep(delayMs, signal);

      const getRes = await fetch(`${interactionsEndpoint}/${encodeURIComponent(interaction.id)}`, {
        method: 'GET',
        signal,
        headers: { 'x-goog-api-key': apiKey }
      });
      if (!getRes.ok) {
        const errText = await getRes.text().catch(() => '');
        throw new Error(
          `Gemini Interaction poll failed (${getRes.status}): ${errText.slice(0, 180)}`
        );
      }
      interaction = (await getRes.json()) as GeminiInteractionResponse;
      if (interaction.model?.trim()) resolvedModel = interaction.model.trim();
    }

    if (interaction.status === 'failed' || interaction.status === 'cancelled') {
      throw new Error(
        interaction.error?.message || `Gemini transcription ${interaction.status}.`
      );
    }

    lastStatus = interaction.status || 'unknown';
    lastOutputCount = Array.isArray(interaction.outputs) ? interaction.outputs.length : 0;
    const piece = extractInteractionTranscript(interaction, effectiveDiarize);
    if (piece) {
      accumulatedParts.push(piece);
    }

    if (interaction.status === 'requires_continuation' && interaction.continuation_token) {
      continuationToken = interaction.continuation_token;
      continue;
    }

    break;
  }

  const transcript = accumulatedParts.join('\n\n').trim();
  if (!transcript) {
    throw new Error(
      `${modelId} returned an empty transcript (mime=${uploadedFile.mimeType}, status=${lastStatus}, outputs=${lastOutputCount}, rounds=${round}). Try re-recording or switching to Saaras/Dictate.`
    );
  }

  const labelSuffix = effectiveDiarize ? ' · Samwad' : isDedicatedTranscribe ? ' · Smart' : '';
  return {
    transcript,
    label: `${modelId}${labelSuffix}`,
    requestedModelId: modelId,
    resolvedModel,
    isOpenRouter: false,
    modelDisplayLabel: resolvedModel
  };
}

async function runGoogleGenerateContentFallback(
  audioBlob: Blob,
  uploadedFile: GeminiUploadedFile | null,
  baseUrl: string,
  modelId: string,
  apiKey: string,
  languageHint: string | undefined,
  diarize: boolean,
  signal?: AbortSignal,
  onProgress?: (msg: string) => void
): Promise<ShrutiRunOutput> {
  onProgress?.(`${modelId}: Transcribing audio${diarize ? ' with Samwad speaker turns' : ' (Smart cleanup)'}...`);

  const langInstruction =
    languageHint && languageHint !== 'auto'
      ? `Primary language hint: ${languageHint}.`
      : 'Transcribe faithfully in the spoken language(s), preserving natural Hinglish or code-switching without translating.';

  const speakerInstruction = diarize
    ? 'Identify distinct speakers and format every speaker turn strictly as "[Speaker 1] <spoken text>" and "[Speaker 2] <spoken text>" separated by a blank line. Do not invent speaker names. Remove filler words ("um", "uh") and false starts.'
    : 'Apply clean Smart transcription: remove filler words ("um", "uh", "like"), resolve spoken self-corrections naturally, and output clean prose paragraphs or lists without timestamps or speaker prefixes.';

  const prompt = `You are Shruti, a precision audio transcription engine. ${langInstruction} ${speakerInstruction} Return only the clean transcript text.`;

  const mediaPart = uploadedFile
    ? {
        fileData: {
          mimeType: uploadedFile.mimeType,
          fileUri: uploadedFile.uri
        }
      }
    : await (async () => {
        const plan = await prepareAudioChunks(audioBlob, onProgress);
        const uploadBlob = plan.isShortClip ? plan.chunks[0].wavBlob : audioBlob;
        const mimeType = uploadBlob.type || 'audio/wav';
        const base64 = arrayBufferToBase64(await uploadBlob.arrayBuffer());
        return { inlineData: { mimeType, data: base64 } };
      })();

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const endpoint = `${cleanBase}/models/${encodeURIComponent(modelId)}:generateContent`;

  const res = await fetch(endpoint, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [{ text: prompt }, mediaPart]
        }
      ],
      generationConfig: {
        temperature: 0.1
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Audio API error (${res.status}): ${errText.slice(0, 160) || res.statusText}`);
  }

  const json = (await res.json()) as {
    modelVersion?: string;
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const transcript = (json.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
  if (!transcript) {
    throw new Error(`${modelId} returned an empty transcript.`);
  }

  const resolvedModel =
    typeof json.modelVersion === 'string' && json.modelVersion.trim()
      ? json.modelVersion.trim()
      : modelId;

  return {
    transcript,
    label: `${modelId}${diarize ? ' · Samwad' : ' · Smart'}`,
    requestedModelId: modelId,
    resolvedModel,
    isOpenRouter: false,
    modelDisplayLabel: resolvedModel
  };
}

async function runGoogleAudio(
  audioBlob: Blob,
  audioTitle: string,
  baseUrl: string,
  modelId: string,
  apiKey: string,
  languageHint: string | undefined,
  diarize: boolean,
  signal?: AbortSignal,
  onProgress?: (msg: string) => void
): Promise<ShrutiRunOutput> {
  const isDedicatedTranscribe = isGeminiTranscribeModel(modelId);
  const durationSec = await probeBlobDurationSec(audioBlob);
  const isLongOrLarge =
    audioBlob.size > GEMINI_INLINE_MAX_BYTES ||
    (durationSec !== null && durationSec > 600);

  // Route ALL gemini-transcribe-* models AND any long/large audio (>12 MB or >10 min)
  // through Gemini Files API (resumable up to 2 GB) + Interactions API (background up to 8h).
  if (isDedicatedTranscribe || isLongOrLarge) {
    let uploadBlob = audioBlob;
    let rawMime = (audioBlob.type || 'audio/mp4').split(';')[0].trim() || 'audio/mp4';

    // Browser MediaRecorder often emits fragmented audio/mp4 or audio/webm without proper duration/moov headers,
    // which can cause gemini-transcribe-1 to return an empty transcript. For clips under 12 MB, normalize to clean 16 kHz WAV.
    if (
      isDedicatedTranscribe &&
      !isLongOrLarge &&
      (rawMime === 'audio/mp4' || rawMime === 'audio/webm' || rawMime === 'video/mp4')
    ) {
      try {
        onProgress?.(`${modelId}: Normalizing browser recording to clean 16 kHz WAV...`);
        const plan = await prepareAudioChunks(audioBlob, onProgress);
        if (plan.isShortClip && plan.chunks[0]?.wavBlob) {
          uploadBlob = plan.chunks[0].wavBlob;
          rawMime = 'audio/wav';
        }
      } catch {
        // Fall back to original audioBlob if browser decode fails
      }
    }

    const mimeType = rawMime;
    const uploaded = await uploadToGeminiFilesApi(
      uploadBlob,
      audioTitle || 'saar-audio',
      mimeType,
      baseUrl,
      apiKey,
      signal,
      onProgress
    );

    try {
      return await runGeminiInteractionsLongForm(
        uploaded,
        baseUrl,
        modelId,
        apiKey,
        languageHint,
        diarize,
        durationSec,
        signal,
        onProgress
      );
    } catch (err) {
      // Never swallow user aborts
      if (
        signal?.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        throw err;
      }

      const errMsg = err instanceof Error ? err.message : '';
      const isEmptyTranscribeOutput =
        isDedicatedTranscribe && errMsg.includes('returned an empty transcript');

      if (isDedicatedTranscribe && !isEmptyTranscribeOutput) {
        throw err;
      }

      // If gemini-transcribe-1 completed with outputs=0 (common on short/Hinglish/soft-gain browser clips),
      // seamlessly fall back to gemini-2.5-flash using the already-uploaded fileUri (zero re-upload).
      const fallbackModelId = isDedicatedTranscribe ? 'gemini-2.5-flash' : modelId;
      onProgress?.(
        isDedicatedTranscribe
          ? `${modelId} returned 0 outputs — falling back to ${fallbackModelId}...`
          : `${modelId}: Switching to file-backed generateContent...`
      );
      return await runGoogleGenerateContentFallback(
        audioBlob,
        uploaded,
        baseUrl,
        fallbackModelId,
        apiKey,
        languageHint,
        diarize,
        signal,
        onProgress
      );
    } finally {
      await deleteGeminiUploadedFile(uploaded.name, baseUrl, apiKey);
    }
  }

  // Fast inline path for short clips on standard Gemini multimodal models
  return runGoogleGenerateContentFallback(
    audioBlob,
    null,
    baseUrl,
    modelId,
    apiKey,
    languageHint,
    diarize,
    signal,
    onProgress
  );
}

let cachedWhisperModelId = '';
let cachedWhisperPipeline:
  | ((audio: Float32Array, opts?: Record<string, unknown>) => Promise<{ text?: string }>)
  | null = null;

/**
 * Pre-downloads and caches the on-device Whisper weights (Base or Small) while on Wi-Fi
 * so Airplane / Offline Mode can transcribe mid-flight with zero network access.
 */
export async function preloadOfflineWhisperModel(
  modelSize: WhisperModelSize,
  onProgress?: (msg: string) => void
): Promise<string> {
  const modelId = modelSize === 'small' ? 'Xenova/whisper-small' : 'Xenova/whisper-base';

  const dynamicImport = new Function('m', 'return import(m)') as (
    mod: string
  ) => Promise<{
    pipeline?: (
      task: string,
      model: string,
      opts?: Record<string, unknown>
    ) => Promise<(audio: Float32Array, opts?: Record<string, unknown>) => Promise<{ text?: string }>>;
  }>;

  let transformersMod;
  try {
    transformersMod = await dynamicImport('@huggingface/transformers');
  } catch {
    throw new Error(
      'Offline Whisper runtime (@huggingface/transformers) is not bundled in this build.'
    );
  }

  if (!transformersMod?.pipeline) {
    throw new Error('Offline Whisper pipeline unavailable.');
  }

  if (!cachedWhisperPipeline || cachedWhisperModelId !== modelId) {
    onProgress?.(`WHISPER (${modelSize.toUpperCase()}): Downloading & caching weights...`);
    cachedWhisperPipeline = await transformersMod.pipeline(
      'automatic-speech-recognition',
      modelId,
      {
        dtype: 'q8',
        progress_callback: (info: { status?: string; progress?: number }) => {
          if (info?.status === 'progress' && typeof info.progress === 'number') {
            onProgress?.(
              `WHISPER (${modelSize.toUpperCase()}): Caching ${Math.round(info.progress)}%...`
            );
          }
        }
      }
    );
    cachedWhisperModelId = modelId;
  }

  return `Whisper ${modelSize === 'small' ? 'Small' : 'Base'} cached for offline Airplane Mode.`;
}

async function runOfflineWhisper(
  audioBlob: Blob,
  modelSize: WhisperModelSize,
  languageHint: string | undefined,
  onProgress?: (msg: string) => void
): Promise<ShrutiRunOutput> {
  const modelId = modelSize === 'small' ? 'Xenova/whisper-small' : 'Xenova/whisper-base';

  const dynamicImport = new Function('m', 'return import(m)') as (
    mod: string
  ) => Promise<{
    pipeline?: (
      task: string,
      model: string,
      opts?: Record<string, unknown>
    ) => Promise<(audio: Float32Array, opts?: Record<string, unknown>) => Promise<{ text?: string }>>;
  }>;

  let transformersMod;
  try {
    transformersMod = await dynamicImport('@huggingface/transformers');
  } catch {
    throw new Error(
      'Offline Whisper runtime (@huggingface/transformers) is not installed in this build.'
    );
  }

  if (!transformersMod?.pipeline) {
    throw new Error('Offline Whisper pipeline unavailable.');
  }

  if (!cachedWhisperPipeline || cachedWhisperModelId !== modelId) {
    onProgress?.(`WHISPER (${modelSize.toUpperCase()}): Loading on-device weights...`);
    cachedWhisperPipeline = await transformersMod.pipeline(
      'automatic-speech-recognition',
      modelId,
      {
        dtype: 'q8',
        progress_callback: (info: { status?: string; progress?: number }) => {
          if (info?.status === 'progress' && typeof info.progress === 'number') {
            onProgress?.(
              `WHISPER (${modelSize.toUpperCase()}): Caching ${Math.round(info.progress)}%...`
            );
          }
        }
      }
    );
    cachedWhisperModelId = modelId;
  }

  onProgress?.(`WHISPER (${modelSize.toUpperCase()}): Decoding 16 kHz audio locally...`);
  const pcm16k = await decodeTo16kMonoFloat32(audioBlob);

  const langPrefix = (languageHint || '').toLowerCase().split('-')[0];
  const WHISPER_LANG_MAP: Record<string, string> = {
    hi: 'hindi',
    mr: 'marathi',
    ta: 'tamil',
    te: 'telugu',
    kn: 'kannada',
    ml: 'malayalam',
    bn: 'bengali',
    as: 'assamese',
    pa: 'punjabi',
    gu: 'gujarati',
    ur: 'urdu',
    fr: 'french',
    de: 'german',
    es: 'spanish',
    zh: 'chinese',
    ja: 'japanese',
    en: 'english'
  };
  const whisperLang = WHISPER_LANG_MAP[langPrefix] || 'english';

  const output = await cachedWhisperPipeline(pcm16k, {
    chunk_length_s: 25,
    stride_length_s: 4,
    language: whisperLang,
    task: 'transcribe'
  });

  const transcript = (output?.text || '').trim();
  if (!transcript) {
    throw new Error('Offline Whisper produced an empty transcript.');
  }

  const label = `Whisper ${modelSize === 'small' ? 'Small (Offline)' : 'Base (Offline)'}`;
  return {
    transcript,
    label,
    requestedModelId: modelId,
    resolvedModel: modelId,
    isOpenRouter: false,
    modelDisplayLabel: label
  };
}

export async function runShruti(
  audio: AudioRecordItem,
  options: RunShrutiOptions
): Promise<DiarizedShrutiArtifact> {
  const {
    tier,
    family,
    apiKey,
    languageHint,
    whisperModel = 'base',
    enableDiarization = audio.posture === 'samwad',
    signal,
    onProgress
  } = options;

  const audioBlob = await fetchAudioBlob(audio);
  let result: ShrutiRunOutput;

  if (tier === 1 || family === 'local_llama') {
    result = await runOfflineWhisper(audioBlob, whisperModel, languageHint, onProgress);
  } else {
    const koshProvider = resolveProviderFromKosh(family);
    const baseUrl = options.baseUrl || koshProvider?.baseUrl || '';
    const modelId = options.modelId && options.modelId !== 'default' ? options.modelId : '';
    const authHeader = options.authHeader || koshProvider?.authHeader || 'Authorization';
    const authPrefix = options.authPrefix ?? koshProvider?.authPrefix ?? 'Bearer';

    if (!apiKey.trim()) {
      throw new Error(`No API key saved in Vault for provider "${family}".`);
    }
    if (!baseUrl) {
      throw new Error(`No API Base URL found in Yantra Kosh for provider "${family}".`);
    }
    if (!modelId) {
      throw new Error(`No Shruti model selected for provider "${family}". Pick a model in Settings.`);
    }

    if (baseUrl.includes('generativelanguage.googleapis.com')) {
      result = await runGoogleAudio(
        audioBlob,
        audio.title,
        baseUrl,
        modelId,
        apiKey,
        languageHint,
        enableDiarization,
        signal,
        onProgress
      );
    } else {
      result = await runMultipartSttParallel(
        audioBlob,
        family,
        baseUrl,
        modelId,
        authHeader,
        authPrefix,
        apiKey,
        languageHint,
        enableDiarization,
        signal,
        onProgress
      );
    }
  }

  return {
    id: `shr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    audioId: audio.id,
    tier,
    engineUsed: result.label,
    requestedModelId: result.requestedModelId,
    resolvedModel: result.resolvedModel,
    isOpenRouter: result.isOpenRouter,
    modelDisplayLabel: result.modelDisplayLabel,
    languageHint: languageHint || 'auto',
    transcript: result.transcript,
    createdAtIso: new Date().toISOString(),
    speakerMap: {}
  };
}
