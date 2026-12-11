import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson, getBrainDir, getCachePath, getHomeDir } from './config.mjs';

const CACHE_VERSION = 2;
const memoryCacheByPath = new Map();

function toEpochMs(iso) {
  if (!iso || typeof iso !== 'string') return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function sanitizeTitleSnippet(raw) {
  const cleaned = String(raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > 72 ? `${cleaned.slice(0, 72)}…` : cleaned;
}

/**
 * Parses one transcript.jsonl into a compact telemetry record.
 * Never persists message prose, thinking blocks, or tool outputs.
 */
export function parseTranscriptFile(filePath, conversationId) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split('\n');
  const steps = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object') steps.push(obj);
    } catch {
      // Skip partially-flushed trailing line while Antigravity is actively writing
    }
  }

  let fallbackTitle = '';
  let lastModel = '';
  let prevPromptTokens = 0;
  let pendingCheckpoint = null;
  let userTurns = 0;
  let errorCount = 0;
  let firstTs = 0;
  let lastTs = 0;

  const calls = [];
  const compactions = [];

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const type = String(step.type || '');
    const tsMs = toEpochMs(step.created_at);
    if (tsMs > 0) {
      if (!firstTs || tsMs < firstTs) firstTs = tsMs;
      if (tsMs > lastTs) lastTs = tsMs;
    }

    if (type === 'USER_INPUT') {
      userTurns += 1;
      if (!fallbackTitle && typeof step.content === 'string') {
        fallbackTitle = sanitizeTitleSnippet(step.content);
      }
      continue;
    }

    if (type === 'ERROR_MESSAGE') {
      errorCount += 1;
      continue;
    }

    if (type === 'PLANNER_RESPONSE' || type === 'CHECKPOINT') {
      const inputTokens = Math.max(0, Number(step.input_tokens) || 0);
      const cacheReadTokens = Math.max(0, Number(step.cache_read_tokens) || 0);
      const outputTokens = Math.max(0, Number(step.output_tokens) || 0);
      const promptTokens = inputTokens + cacheReadTokens;

      const rawModel = String(step.model || '').trim() || lastModel || 'unknown';
      if (step.model) lastModel = String(step.model).trim();

      // Speed estimation:
      // In Antigravity transcripts, created_at is the step start timestamp.
      // When a PLANNER_RESPONSE is immediately followed by a non-USER_INPUT step
      // (GENERIC tool execution, SYSTEM_MESSAGE, CHECKPOINT, ERROR_MESSAGE),
      // next.created_at - step.created_at closely approximates the planner turn duration
      // (prompt evaluation + thinking + output generation).
      let durationSec = null;
      let tokPerSec = null;
      if (type === 'PLANNER_RESPONSE' && tsMs > 0 && outputTokens >= 60) {
        const next = steps[i + 1];
        if (next && next.type !== 'USER_INPUT') {
          const nextTs = toEpochMs(next.created_at);
          const dt = (nextTs - tsMs) / 1000;
          if (dt >= 2 && dt <= 300) {
            durationSec = Number(dt.toFixed(1));
            tokPerSec = Number((outputTokens / dt).toFixed(1));
          }
        }
      }

      const isCheckpoint = type === 'CHECKPOINT';
      let isSharpDrop = false;
      if (isCheckpoint) {
        const ev = {
          stepIndex: Number(step.step_index) || i,
          createdAt: String(step.created_at || ''),
          tsMs,
          kind: 'checkpoint',
          beforeTokens: prevPromptTokens,
          afterTokens: promptTokens,
        };
        compactions.push(ev);
        pendingCheckpoint = ev;
      } else if (pendingCheckpoint) {
        // First planner response right after CHECKPOINT reflects the compacted context
        if (promptTokens > 0) pendingCheckpoint.afterTokens = promptTokens;
        pendingCheckpoint = null;
      } else if (
        prevPromptTokens >= 30_000 &&
        promptTokens > 0 &&
        promptTokens < prevPromptTokens * 0.65
      ) {
        isSharpDrop = true;
        compactions.push({
          stepIndex: Number(step.step_index) || i,
          createdAt: String(step.created_at || ''),
          tsMs,
          kind: 'drop',
          beforeTokens: prevPromptTokens,
          afterTokens: promptTokens,
        });
      }

      if (promptTokens > 0 || outputTokens > 0) {
        calls.push({
          stepIndex: Number(step.step_index) || i,
          type,
          createdAt: String(step.created_at || ''),
          tsMs,
          model: rawModel,
          inputTokens,
          cacheReadTokens,
          outputTokens,
          promptTokens,
          durationSec,
          tokPerSec,
          isCompaction: isCheckpoint || isSharpDrop,
        });
      }

      if (!isCheckpoint && promptTokens > 0) {
        prevPromptTokens = promptTokens;
      }
    }
  }

  return {
    id: conversationId,
    fallbackTitle,
    lastModel,
    userTurns,
    errorCount,
    firstTs,
    lastTs,
    calls,
    compactions,
  };
}

function loadScannerCache(cachePath) {
  const absKey = path.resolve(cachePath);
  const mem = memoryCacheByPath.get(absKey);
  if (mem) return mem;
  try {
    if (!fs.existsSync(cachePath)) {
      const fresh = { version: CACHE_VERSION, files: {} };
      memoryCacheByPath.set(absKey, fresh);
      return fresh;
    }
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (!parsed || parsed.version !== CACHE_VERSION || typeof parsed.files !== 'object') {
      const fresh = { version: CACHE_VERSION, files: {} };
      memoryCacheByPath.set(absKey, fresh);
      return fresh;
    }
    memoryCacheByPath.set(absKey, parsed);
    return parsed;
  } catch {
    const fresh = { version: CACHE_VERSION, files: {} };
    memoryCacheByPath.set(absKey, fresh);
    return fresh;
  }
}

function writeCompactJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Incrementally scans ~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl.
 * Keeps parsed transcripts in RAM for long-lived processes and only re-reads files whose
 * (mtimeMs, size) changed since the last scan.
 */
export function scanAllTranscripts({
  brainDir = getBrainDir(),
  homeDir = getHomeDir(),
  persistCache = true,
} = {}) {
  const cachePath = getCachePath(homeDir);
  const absKey = path.resolve(cachePath);
  const cache = loadScannerCache(cachePath);
  const prevFiles = cache.files || {};
  const nextFiles = {};
  let parsedCount = 0;
  let cachedCount = 0;
  let dirty = false;
  let maxMtimeMs = 0;
  let totalBytes = 0;

  if (fs.existsSync(brainDir)) {
    const entries = fs.readdirSync(brainDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const convId = entry.name;
      const transcriptPath = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      let stat;
      try {
        stat = fs.statSync(transcriptPath);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size === 0) continue;

      if (stat.mtimeMs > maxMtimeMs) maxMtimeMs = stat.mtimeMs;
      totalBytes += stat.size;

      const prev = prevFiles[convId];
      if (
        prev &&
        prev.mtimeMs === stat.mtimeMs &&
        prev.size === stat.size &&
        prev.data &&
        Array.isArray(prev.data.calls)
      ) {
        nextFiles[convId] = prev;
        cachedCount += 1;
        continue;
      }

      try {
        const data = parseTranscriptFile(transcriptPath, convId);
        nextFiles[convId] = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          data,
        };
        parsedCount += 1;
        dirty = true;
      } catch {
        if (prev) nextFiles[convId] = prev;
      }
    }
  }

  if (Object.keys(prevFiles).length !== Object.keys(nextFiles).length) {
    dirty = true;
  }

  const nextCacheObj = {
    version: CACHE_VERSION,
    updatedAt: new Date().toISOString(),
    files: nextFiles,
  };
  memoryCacheByPath.set(absKey, nextCacheObj);

  if (persistCache && dirty) {
    try {
      writeCompactJsonAtomic(cachePath, nextCacheObj);
    } catch {
      // Non-fatal
    }
  }

  const conversations = Object.values(nextFiles).map((item) => ({
    ...item.data,
    mtimeMs: item.mtimeMs,
    fileSize: item.size,
  }));

  return {
    conversations,
    dirty,
    fingerprint: `${conversations.length}:${Math.round(maxMtimeMs)}:${totalBytes}`,
    stats: {
      totalFiles: conversations.length,
      parsedCount,
      cachedCount,
    },
  };
}
