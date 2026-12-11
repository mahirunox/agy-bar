import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadConfig, saveConfig } from '../core/config.mjs';
import { calculateCallCost, normalizeModelKey, resolveModelSpec } from '../core/pricing.mjs';
import { scanAllTranscripts } from '../core/scanner.mjs';
import { buildSnapshot } from '../core/snapshot.mjs';
import { startSidecarServer } from '../sidecar/server.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeJsonl(filePath, lines) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
}

test('normalizeModelKey maps Antigravity 2.x model variants accurately', () => {
  assert.equal(normalizeModelKey('gemini-4-neon-xhigh'), 'gemini-4-neon');
  assert.equal(normalizeModelKey('gemini-4-hydrogen-tiered-high'), 'gemini-4-hydrogen');
  assert.equal(normalizeModelKey('gemini-3.8-flash-low'), 'gemini-3.8-flash');
  assert.equal(normalizeModelKey('claude-opus-5-5-high'), 'claude-opus-5-5');
  assert.equal(normalizeModelKey('claude-sonnet-5-5-medium'), 'claude-sonnet-5-5');
});

test('calculateCallCost computes tiered pricing, cache savings, and custom overrides', () => {
  // Gemini 4 Neon: $3 in / $15 out / $0.15 cache
  const c1 = calculateCallCost({
    model: 'gemini-4-neon-xhigh',
    inputTokens: 100_000,
    cacheReadTokens: 900_000,
    outputTokens: 10_000,
    createdAt: '2026-12-09T10:00:00Z',
  });
  assert.equal(c1.priced, true);
  assert.ok(Math.abs(c1.inputCost - 0.3) < 1e-6);
  assert.ok(Math.abs(c1.cacheCost - 0.135) < 1e-6);
  assert.ok(Math.abs(c1.outputCost - 0.15) < 1e-6);
  assert.ok(Math.abs(c1.totalCost - 0.585) < 1e-6);
  // Without cache, 900k input would cost $2.70 vs $0.135 -> saves $2.565
  assert.ok(Math.abs(c1.cacheSavings - 2.565) < 1e-6);

  // Tiered >200k prompt for Gemini 3.1 Pro ($4 in / $18 out / $0.40 cache)
  const c2 = calculateCallCost({
    model: 'gemini-3.1-pro-preview',
    inputTokens: 50_000,
    cacheReadTokens: 200_000,
    outputTokens: 10_000,
    createdAt: '2026-12-09T10:00:00Z',
  });
  assert.ok(Math.abs(c2.inputCost - 0.2) < 1e-6);
  assert.ok(Math.abs(c2.cacheCost - 0.08) < 1e-6);
  assert.ok(Math.abs(c2.outputCost - 0.18) < 1e-6);

  // Effective date check for Gemini 4 Carbon (<=2026-11-30 vs >=2026-12-01)
  const cNov = calculateCallCost({
    model: 'gemini-4-carbon',
    inputTokens: 1_000_000,
    cacheReadTokens: 0,
    outputTokens: 0,
    createdAt: '2026-11-25T10:00:00Z',
  });
  const cDec = calculateCallCost({
    model: 'gemini-4-carbon',
    inputTokens: 1_000_000,
    cacheReadTokens: 0,
    outputTokens: 0,
    createdAt: '2026-12-05T10:00:00Z',
  });
  assert.ok(Math.abs(cNov.inputCost - 2.0) < 1e-6);
  assert.ok(Math.abs(cDec.inputCost - 4.0) < 1e-6);

  // Custom override
  const custom = { 'gemini-4-neon': { contextLimit: 500_000, inputPerMillion: 10, outputPerMillion: 20, cacheReadPerMillion: 1 } };
  const spec = resolveModelSpec('gemini-4-neon-xhigh', custom);
  assert.equal(spec.contextLimit, 500_000);
  const cCustom = calculateCallCost({ model: 'gemini-4-neon-xhigh', inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0 }, custom);
  assert.ok(Math.abs(cCustom.inputCost - 10) < 1e-6);
});

test('scanAllTranscripts parses incrementally, detects compactions, and filters user-gap speeds', () => {
  const tmpHome = makeTempDir('agybar-home-');
  const tmpBrain = makeTempDir('agybar-brain-');

  try {
    const convPath = path.join(tmpBrain, 'conv-001', '.system_generated', 'logs', 'transcript.jsonl');
    writeJsonl(convPath, [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-09T17:00:00Z', content: 'Analyze my model benchmark' },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-09T17:00:00Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 40_000,
        cache_read_tokens: 0,
        output_tokens: 500,
      },
      { step_index: 2, type: 'GENERIC', created_at: '2026-12-09T17:00:05Z', content: 'tool result' },
      {
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-09T17:00:06Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 10_000,
        cache_read_tokens: 40_000,
        output_tokens: 400,
      },
      {
        step_index: 4,
        type: 'CHECKPOINT',
        created_at: '2026-12-09T17:00:10Z',
        input_tokens: 5_000,
        cache_read_tokens: 45_000,
        output_tokens: 300,
      },
      {
        step_index: 5,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-09T17:00:15Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 18_000,
        cache_read_tokens: 0,
        output_tokens: 600,
      },
      // Followed by USER_INPUT 10 minutes later -> must NOT be counted as speed sample!
      { step_index: 6, type: 'USER_INPUT', created_at: '2026-12-09T17:10:15Z', content: 'Thanks!' },
      '{corrupt partial trailing json',
    ]);

    const first = scanAllTranscripts({ brainDir: tmpBrain, homeDir: tmpHome });
    assert.equal(first.stats.totalFiles, 1);
    assert.equal(first.stats.parsedCount, 1);
    assert.equal(first.stats.cachedCount, 0);

    const conv = first.conversations[0];
    assert.equal(conv.fallbackTitle, 'Analyze my model benchmark');
    assert.equal(conv.compactions.length, 1);
    assert.equal(conv.compactions[0].kind, 'checkpoint');
    // Step 1: 500 tok / 5s = 100 tok/s
    assert.equal(conv.calls[0].tokPerSec, 100);
    // Step 3: 400 tok / 4s = 100 tok/s
    assert.equal(conv.calls[1].tokPerSec, 100);
    // Step 5 followed by USER_INPUT -> tokPerSec must be null
    assert.equal(conv.calls[3].tokPerSec, null);

    // Second scan should hit cache completely
    const second = scanAllTranscripts({ brainDir: tmpBrain, homeDir: tmpHome });
    assert.equal(second.stats.parsedCount, 0);
    assert.equal(second.stats.cachedCount, 1);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpBrain, { recursive: true, force: true });
  }
});

test('buildSnapshot and Sidecar HTTP API serve accurate telemetry and enforce auth', async () => {
  const tmpHome = makeTempDir('agybar-api-home-');
  const tmpBrain = makeTempDir('agybar-api-brain-');

  try {
    const nowMs = Date.parse('2026-12-09T17:30:00Z');
    const convPath = path.join(tmpBrain, 'conv-live', '.system_generated', 'logs', 'transcript.jsonl');
    writeJsonl(convPath, [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-09T17:20:00Z', content: 'Build AGY Bar' },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-09T17:20:00Z',
        model: 'gemini-4-hydrogen-high',
        input_tokens: 20_000,
        cache_read_tokens: 80_000,
        output_tokens: 1_000,
      },
      { step_index: 2, type: 'GENERIC', created_at: '2026-12-09T17:20:10Z', content: 'ok' },
    ]);

    saveConfig({ subscriptionMonthlyUsd: 20, budget5hUsd: 5, currency: 'USD' }, tmpHome);
    assert.equal(loadConfig(tmpHome).budget5hUsd, 5);

    const snap = await buildSnapshot({
      nowMs,
      brainDir: tmpBrain,
      homeDir: tmpHome,
      skipLiveMeta: true,
    });
    assert.equal(snap.ok, true);
    assert.equal(snap.activeSession.id, 'conv-live');
    assert.equal(snap.activeSession.context.promptTokens, 100_000);
    assert.equal(snap.activeSession.context.cacheHitPct, 80);
    assert.equal(snap.activeSession.speed.medianTokPerSec, 100);
    assert.equal(snap.daily28d.length, 28);
    assert.ok(snap.windows.rolling5h.secondsUntilAgeOut > 0);

    // Sidecar HTTP server check
    const token = 'secret-test-token';
    const srv = await startSidecarServer({
      port: 0,
      token,
      homeDir: tmpHome,
      brainDir: tmpBrain,
      standalone: true,
    });
    try {
      const base = `http://127.0.0.1:${srv.port}`;

      // Unauthorized API request rejected
      const r401 = await fetch(`${base}/api/snapshot`);
      assert.equal(r401.status, 401);

      // Authorized API request succeeds
      const r200 = await fetch(`${base}/api/snapshot`, {
        headers: { 'X-Sidecar-Token': token },
      });
      assert.equal(r200.status, 200);
      const data = await r200.json();
      assert.equal(data.ok, true);
      assert.equal(data.activeSession.id, 'conv-live');

      // Config POST persists
      const rPost = await fetch(`${base}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
        body: JSON.stringify({ currency: 'CNY', budget5hUsd: 25 }),
      });
      assert.equal(rPost.status, 200);
      const cfgResp = await rPost.json();
      assert.equal(cfgResp.config.currency, 'CNY');
      assert.equal(cfgResp.config.budget5hUsd, 25);

      // CSV export works
      const rCsv = await fetch(`${base}/api/export-csv?token=${token}`);
      assert.equal(rCsv.status, 200);
      const csvText = await rCsv.text();
      assert.match(csvText, /^date,calls,input_tokens/);

      // Auto-follow switches when a newer conversation gets a message, and /api/focus honors UI selection
      const conv2Path = path.join(tmpBrain, 'conv-older', '.system_generated', 'logs', 'transcript.jsonl');
      writeJsonl(conv2Path, [
        { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-09T17:00:00Z', content: 'Older session' },
        {
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-09T17:00:00Z',
          model: 'gemini-4-neon-high',
          input_tokens: 10_000,
          cache_read_tokens: 20_000,
          output_tokens: 500,
        },
      ]);
      // Set older mtime so conv-live stays newest by mtime
      const past = new Date('2026-12-09T17:00:00Z');
      fs.utimesSync(conv2Path, past, past);

      // Focus conv-older via POST /api/focus -> snapshot auto-follows focused conv
      const rFocus = await fetch(`${base}/api/focus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
        body: JSON.stringify({ conversationId: 'conv-older' }),
      });
      assert.equal(rFocus.status, 200);

      const rSnapFocused = await fetch(`${base}/api/snapshot`, {
        headers: { 'X-Sidecar-Token': token },
      });
      const snapFocused = await rSnapFocused.json();
      assert.equal(snapFocused.activeSession.id, 'conv-older');

      // Clear focus -> falls back to newest active transcript (conv-live)
      await fetch(`${base}/api/focus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
        body: JSON.stringify({ conversationId: '' }),
      });
      const rSnapAuto = await fetch(`${base}/api/snapshot`, {
        headers: { 'X-Sidecar-Token': token },
      });
      const snapAuto = await rSnapAuto.json();
      assert.equal(snapAuto.activeSession.id, 'conv-live');
      const snapEtag = rSnapAuto.headers.get('etag');
      assert.ok(snapEtag);

      // ETag 304 check on /api/snapshot
      const r304 = await fetch(`${base}/api/snapshot`, {
        headers: { 'X-Sidecar-Token': token, 'If-None-Match': snapEtag },
      });
      assert.equal(r304.status, 304);

      // Lightweight /api/menubar + ETag 304 check
      const rMenu = await fetch(`${base}/api/menubar`, {
        headers: { 'X-Sidecar-Token': token },
      });
      assert.equal(rMenu.status, 200);
      const menuData = await rMenu.json();
      assert.equal(menuData.ok, true);
      assert.equal(menuData.active.id, 'conv-live');
      const menuEtag = rMenu.headers.get('etag');
      assert.ok(menuEtag);
      const rMenu304 = await fetch(`${base}/api/menubar`, {
        headers: { 'X-Sidecar-Token': token, 'If-None-Match': menuEtag },
      });
      assert.equal(rMenu304.status, 304);
    } finally {
      await srv.close();
    }
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpBrain, { recursive: true, force: true });
  }
});
