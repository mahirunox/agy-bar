import fs from 'node:fs';
import http from 'node:http';
import { atomicWriteJson, getHomeDir, getTitlesCachePath } from './config.mjs';

function parseLoopbackAddress(rawAddr) {
  const text = String(rawAddr || '').trim();
  if (!text) return null;
  const withScheme = /^https?:\/\//i.test(text) ? text : `http://${text}`;
  try {
    const u = new URL(withScheme);
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return null;
    const port = Number(u.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  } catch {
    return null;
  }
}

function postConversationService(endpoint, csrfToken, method, body, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body || {});
    const req = http.request(
      {
        hostname: endpoint.host,
        port: endpoint.port,
        path: `/product.v1.ConversationService/${method}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrfToken,
        },
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 4 * 1024 * 1024) {
            req.destroy(new Error('response too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(`HTTP ${res.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}

const metaMemoByHome = new Map();

export function loadCachedConversationMeta(homeDir = getHomeDir()) {
  const memo = metaMemoByHome.get(homeDir);
  if (memo && memo.byId) return memo.byId;
  const filePath = getTitlesCachePath(homeDir);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const byId = parsed && typeof parsed.conversations === 'object' ? parsed.conversations : {};
    metaMemoByHome.set(homeDir, {
      byId,
      lastSavedJson: JSON.stringify(byId),
      lastLiveFetchAtMs: 0,
      liveConnected: false,
      loadedArchived: false,
    });
    return byId;
  } catch {
    return {};
  }
}

function saveCachedConversationMeta(map, homeDir = getHomeDir()) {
  const serialized = JSON.stringify(map);
  const memo = metaMemoByHome.get(homeDir);
  if (memo && memo.lastSavedJson === serialized) {
    return;
  }
  try {
    atomicWriteJson(getTitlesCachePath(homeDir), {
      version: 1,
      updatedAt: new Date().toISOString(),
      conversations: map,
    });
    if (memo) memo.lastSavedJson = serialized;
  } catch {
    // Non-fatal cache write error
  }
}

/**
 * Fetches official ConversationService metadata when Antigravity LS env vars
 * are injected, with strict in-memory throttling so idle polling never wakes
 * the Language Server or rewrites disk caches unnecessarily.
 */
export async function fetchConversationMetadata({
  lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS,
  csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN,
  homeDir = getHomeDir(),
  timeoutMs = 1500,
  minRefreshIntervalMs = 60_000,
  force = false,
} = {}) {
  const cached = loadCachedConversationMeta(homeDir);
  const endpoint = parseLoopbackAddress(lsAddress);
  const token = String(csrfToken || '').trim();

  if (!endpoint || !token) {
    return {
      source: 'cache',
      liveConnected: false,
      byId: cached,
    };
  }

  const nowMs = Date.now();
  const memo = metaMemoByHome.get(homeDir) || {
    byId: cached,
    lastSavedJson: JSON.stringify(cached),
    lastLiveFetchAtMs: 0,
    liveConnected: false,
    loadedArchived: false,
  };

  if (!force && memo.lastLiveFetchAtMs > 0 && nowMs - memo.lastLiveFetchAtMs < minRefreshIntervalMs) {
    return {
      source: memo.liveConnected ? 'live' : 'cache',
      liveConnected: memo.liveConnected,
      byId: memo.byId,
    };
  }

  try {
    const needArchived = force || !memo.loadedArchived;
    const activePromise = postConversationService(
      endpoint,
      token,
      'ListConversations',
      { pageSize: 100, includeArchived: false },
      timeoutMs,
    );
    const archivedPromise = needArchived
      ? postConversationService(
          endpoint,
          token,
          'ListConversations',
          { pageSize: 100, includeArchived: true },
          timeoutMs,
        ).catch(() => ({ conversations: [] }))
      : Promise.resolve({ conversations: [] });

    const [activeRes, archivedRes] = await Promise.all([activePromise, archivedPromise]);

    const merged = { ...memo.byId };
    const allList = [
      ...(Array.isArray(archivedRes?.conversations) ? archivedRes.conversations : []),
      ...(Array.isArray(activeRes?.conversations) ? activeRes.conversations : []),
    ];

    for (const conv of allList) {
      const id = String(conv?.id || '').trim();
      if (!id) continue;
      const title =
        String(conv?.annotations?.title || '').trim() ||
        String(conv?.state?.summary || '').trim().slice(0, 72) ||
        merged[id]?.title ||
        '';
      merged[id] = {
        id,
        title,
        runState: String(conv?.state?.runState || 'RUN_STATE_IDLE'),
        updateTime: String(conv?.state?.updateTime || ''),
        createTime: String(conv?.metadata?.createTime || ''),
        parentConversationId: String(conv?.metadata?.parentConversationId || ''),
        rootConversationId: String(conv?.metadata?.rootConversationId || ''),
        projectId: String(conv?.metadata?.projectId || ''),
        pinned: Boolean(conv?.annotations?.pinned),
        archived: Boolean(conv?.annotations?.archived),
      };
    }

    memo.byId = merged;
    memo.lastLiveFetchAtMs = nowMs;
    memo.liveConnected = true;
    if (needArchived) memo.loadedArchived = true;
    metaMemoByHome.set(homeDir, memo);

    saveCachedConversationMeta(merged, homeDir);
    return {
      source: 'live',
      liveConnected: true,
      byId: merged,
    };
  } catch {
    memo.lastLiveFetchAtMs = nowMs;
    memo.liveConnected = false;
    metaMemoByHome.set(homeDir, memo);
    return {
      source: 'cache',
      liveConnected: false,
      byId: memo.byId,
    };
  }
}
