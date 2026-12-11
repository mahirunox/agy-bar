#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getBridgeFilePath, getConfigPath, getHomeDir, loadConfig, saveConfig } from '../core/config.mjs';
import { scanAllTranscripts } from '../core/scanner.mjs';
import { buildSnapshot } from '../core/snapshot.mjs';

const SIDECAR_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIND_HOST = '127.0.0.1';
const MAX_JSON_BODY_BYTES = 128 * 1024;

const STATIC_FILES = {
  '/': { file: path.join(SIDECAR_DIR, 'index.html'), type: 'text/html; charset=utf-8' },
  '/index.html': { file: path.join(SIDECAR_DIR, 'index.html'), type: 'text/html; charset=utf-8' },
  '/app.css': { file: path.join(SIDECAR_DIR, 'app.css'), type: 'text/css; charset=utf-8' },
  '/app.js': { file: path.join(SIDECAR_DIR, 'app.js'), type: 'application/javascript; charset=utf-8' },
};

function sendResponse(res, status, contentType, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendJson(res, status, payload) {
  sendResponse(res, status, 'application/json; charset=utf-8', JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_JSON_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function isAuthorized(req, url, expectedToken) {
  if (!expectedToken) return true;
  if (req.method === 'GET' && Object.prototype.hasOwnProperty.call(STATIC_FILES, url.pathname)) {
    return true;
  }
  const headerTok = req.headers['x-sidecar-token'];
  const provided = Array.isArray(headerTok) ? headerTok[0] : headerTok;
  return provided === expectedToken || url.searchParams.get('token') === expectedToken;
}

function writeBridgeFile(port, uiToken, homeDir = getHomeDir()) {
  try {
    fs.mkdirSync(homeDir, { recursive: true });
    const bridgePath = getBridgeFilePath(homeDir);
    const payload = {
      pid: process.pid,
      port,
      url: `http://${BIND_HOST}:${port}`,
      uiToken: uiToken || '',
      startedAt: new Date().toISOString(),
      hasLsEnv: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN),
    };
    const fd = fs.openSync(bridgePath, 'w', 0o600);
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2) + '\n');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Non-fatal
  }
}

function removeBridgeFile(homeDir = getHomeDir()) {
  try {
    const bridgePath = getBridgeFilePath(homeDir);
    if (fs.existsSync(bridgePath)) {
      const cur = JSON.parse(fs.readFileSync(bridgePath, 'utf8'));
      if (cur && cur.pid === process.pid) fs.unlinkSync(bridgePath);
    }
  } catch {
    // ignore
  }
}

function csvEscape(v) {
  const s = String(v ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function buildDailyCsv(snapshot) {
  const rows = [
    ['date', 'calls', 'input_tokens', 'cache_read_tokens', 'output_tokens', 'total_tokens', 'cache_hit_pct', 'cost_usd', 'cache_savings_usd'].join(','),
  ];
  for (const d of snapshot.daily28d || []) {
    rows.push(
      [
        d.date,
        d.calls,
        d.inputTokens,
        d.cacheReadTokens,
        d.outputTokens,
        d.totalTokens,
        d.cacheHitRate,
        d.costUsd,
        d.cacheSavingsUsd,
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  return rows.join('\n') + '\n';
}

export function startSidecarServer({
  port,
  token,
  homeDir = getHomeDir(),
  brainDir,
  standalone = false,
} = {}) {
  const listenPort =
    port !== undefined ? Number(port) : Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0);
  const expectedToken =
    token !== undefined ? String(token || '') : String(process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '');
  let focusedConv = { id: '', atMs: 0 };
  let configVersion = 0;
  let memoSnapshot = null; // { key, etag, snap, json, menubarJson, menubarEtag }

  function getConfigStamp() {
    try {
      const st = fs.statSync(getConfigPath(homeDir));
      return `${configVersion}:${Math.round(st.mtimeMs)}:${st.size}`;
    } catch {
      return `${configVersion}:default`;
    }
  }

  function buildMenubarSummary(snap) {
    const act = snap.activeSession;
    return {
      ok: true,
      generatedAtMs: snap.generatedAtMs,
      liveConnected: snap.liveConnected,
      config: {
        currency: snap.config.currency,
        cnyRate: snap.config.cnyRate,
        menubarMode: snap.config.menubarMode,
      },
      active: act
        ? {
            id: act.id,
            title: act.title,
            promptTokens: act.context.promptTokens,
            limitTokens: act.context.limitTokens,
            usedPct: act.context.usedPct,
            cacheHitPct: act.context.cacheHitPct,
            health: act.context.health,
          }
        : null,
      todayCostUsd: snap.windows.today.costUsd,
      rolling5hCostUsd: snap.windows.rolling5h.costUsd,
    };
  }

  async function getMemoizedSnapshot(convId, force = false) {
    const scanRes = scanAllTranscripts({
      homeDir,
      ...(brainDir ? { brainDir } : {}),
    });
    const nowMs = Date.now();
    // 1-minute bucket keeps 5h rolling window fresh while skipping all work between unchanged polls
    const minuteBucket = Math.floor(nowMs / 60_000);
    const cacheKey = `${scanRes.fingerprint}|${convId}|${focusedConv.id}:${focusedConv.atMs}|${getConfigStamp()}|${minuteBucket}`;

    if (!force && memoSnapshot && memoSnapshot.key === cacheKey) {
      return memoSnapshot;
    }

    const snap = await buildSnapshot({
      conversationId: convId,
      focusedConversationId: focusedConv.id,
      focusedAtMs: focusedConv.atMs,
      nowMs,
      homeDir,
      ...(brainDir ? { brainDir } : {}),
      forceLiveMeta: force,
      preScanned: scanRes,
    });
    const json = JSON.stringify(snap);
    const etag = `"${crypto.createHash('sha1').update(json).digest('hex').slice(0, 16)}"`;
    const menubarJson = JSON.stringify(buildMenubarSummary(snap));
    const menubarEtag = `"${crypto.createHash('sha1').update(menubarJson).digest('hex').slice(0, 16)}"`;
    memoSnapshot = { key: cacheKey, etag, snap, json, menubarJson, menubarEtag };
    return memoSnapshot;
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${BIND_HOST}`);

      if (!isAuthorized(req, url, expectedToken)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return;
      }

      if (req.method === 'GET' && Object.prototype.hasOwnProperty.call(STATIC_FILES, url.pathname)) {
        const entry = STATIC_FILES[url.pathname];
        const content = fs.readFileSync(entry.file);
        sendResponse(res, 200, entry.type, content);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/healthz') {
        sendJson(res, 200, { ok: true, pid: process.pid, standalone });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/menubar') {
        const convId = url.searchParams.get('conv') || '';
        const force = url.searchParams.get('force') === '1';
        const entry = await getMemoizedSnapshot(convId, force);
        if (!force && req.headers['if-none-match'] === entry.menubarEtag) {
          res.writeHead(304, { ETag: entry.menubarEtag, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendResponse(res, 200, 'application/json; charset=utf-8', entry.menubarJson, {
          ETag: entry.menubarEtag,
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/snapshot') {
        const convId = url.searchParams.get('conv') || '';
        const force = url.searchParams.get('force') === '1';
        const entry = await getMemoizedSnapshot(convId, force);
        if (!force && req.headers['if-none-match'] === entry.etag) {
          res.writeHead(304, { ETag: entry.etag, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendResponse(res, 200, 'application/json; charset=utf-8', entry.json, {
          ETag: entry.etag,
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/focus') {
        const body = await readJsonBody(req);
        const id = String(body?.conversationId || '').trim();
        focusedConv = id ? { id, atMs: Date.now() } : { id: '', atMs: 0 };
        memoSnapshot = null;
        sendJson(res, 200, { ok: true, focusedConversationId: focusedConv.id });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/config') {
        sendJson(res, 200, { ok: true, config: loadConfig(homeDir) });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/config') {
        const body = await readJsonBody(req);
        const updated = saveConfig(body, homeDir);
        configVersion += 1;
        memoSnapshot = null;
        sendJson(res, 200, { ok: true, config: updated });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/export-csv') {
        const snap = await buildSnapshot({
          homeDir,
          ...(brainDir ? { brainDir } : {}),
        });
        const csv = buildDailyCsv(snap);
        sendResponse(res, 200, 'text/csv; charset=utf-8', csv, {
          'Content-Disposition': 'attachment; filename="agy-bar-daily-28d.csv"',
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || 'Internal server error' });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, BIND_HOST, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
      if (!standalone) {
        writeBridgeFile(actualPort, expectedToken, homeDir);
      }
      process.stdout.write(`[agy-bar-sidecar] listening on ${BIND_HOST}:${actualPort}\n`);
      resolve({
        server,
        port: actualPort,
        close: () =>
          new Promise((done) => {
            if (!standalone) removeBridgeFile(homeDir);
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

function parseCliPortArg(argv) {
  const idx = argv.indexOf('--port');
  if (idx >= 0 && argv[idx + 1] !== undefined) return Number(argv[idx + 1]);
  return undefined;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const started = await startSidecarServer({ port: parseCliPortArg(process.argv.slice(2)) });
  const shutdown = () => {
    void started.close().then(() => {
      process.exitCode = 0;
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
