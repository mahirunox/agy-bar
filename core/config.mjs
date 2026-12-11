import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  subscriptionMonthlyUsd: 20,
  currency: 'USD', // 'USD' | 'CNY'
  cnyRate: 7.25,
  budget5hUsd: 20,
  budget7dUsd: 100,
  contextWarnPct: 50,
  contextCritPct: 80,
  menubarMode: 'ctx_and_today', // 'ctx_and_today' | 'ctx_and_5h' | 'today_cost' | 'ctx_only'
  refreshIntervalSec: 15,
  customModels: {},
});

const VALID_CURRENCIES = new Set(['USD', 'CNY']);
const VALID_MENUBAR_MODES = new Set(['ctx_and_today', 'ctx_and_5h', 'today_cost', 'ctx_only']);

export function getHomeDir() {
  return process.env.AGY_BAR_HOME || path.join(os.homedir(), '.agy-bar');
}

export function getBrainDir() {
  return process.env.AGY_BAR_BRAIN_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
}

export function getConfigPath(homeDir = getHomeDir()) {
  return path.join(homeDir, 'config.json');
}

export function getCachePath(homeDir = getHomeDir()) {
  return path.join(homeDir, 'cache.json');
}

export function getTitlesCachePath(homeDir = getHomeDir()) {
  return path.join(homeDir, 'titles-cache.json');
}

export function getBridgeFilePath(homeDir = getHomeDir()) {
  return path.join(homeDir, 'sidecar-bridge.json');
}

export function atomicWriteJson(filePath, data, mode = 0o644) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode });
  fs.renameSync(tmpPath, filePath);
}

function clampNum(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeCustomModels(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, spec] of Object.entries(raw)) {
    const cleanKey = String(key || '').trim().toLowerCase();
    if (!cleanKey || !spec || typeof spec !== 'object' || Array.isArray(spec)) continue;
    const entry = {};
    if (Number.isFinite(Number(spec.contextLimit)) && Number(spec.contextLimit) >= 16_000) {
      entry.contextLimit = Math.round(clampNum(spec.contextLimit, 1_000_000, 16_000, 10_000_000));
    }
    if (Number.isFinite(Number(spec.inputPerMillion)) && Number(spec.inputPerMillion) >= 0) {
      entry.inputPerMillion = Number(clampNum(spec.inputPerMillion, 0, 0, 500).toFixed(4));
    }
    if (Number.isFinite(Number(spec.outputPerMillion)) && Number(spec.outputPerMillion) >= 0) {
      entry.outputPerMillion = Number(clampNum(spec.outputPerMillion, 0, 0, 1000).toFixed(4));
    }
    if (Number.isFinite(Number(spec.cacheReadPerMillion)) && Number(spec.cacheReadPerMillion) >= 0) {
      entry.cacheReadPerMillion = Number(clampNum(spec.cacheReadPerMillion, 0, 0, 500).toFixed(4));
    }
    if (Object.keys(entry).length > 0) out[cleanKey] = entry;
  }
  return out;
}

export function normalizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const warn = Math.round(clampNum(src.contextWarnPct, DEFAULT_CONFIG.contextWarnPct, 10, 95));
  const crit = Math.round(clampNum(src.contextCritPct, DEFAULT_CONFIG.contextCritPct, warn + 5, 99));
  return {
    version: 1,
    subscriptionMonthlyUsd: Number(
      clampNum(src.subscriptionMonthlyUsd, DEFAULT_CONFIG.subscriptionMonthlyUsd, 0, 10_000).toFixed(2),
    ),
    currency: VALID_CURRENCIES.has(src.currency) ? src.currency : DEFAULT_CONFIG.currency,
    cnyRate: Number(clampNum(src.cnyRate, DEFAULT_CONFIG.cnyRate, 1, 50).toFixed(4)),
    budget5hUsd: Number(clampNum(src.budget5hUsd, DEFAULT_CONFIG.budget5hUsd, 0.5, 5000).toFixed(2)),
    budget7dUsd: Number(clampNum(src.budget7dUsd, DEFAULT_CONFIG.budget7dUsd, 1, 50_000).toFixed(2)),
    contextWarnPct: warn,
    contextCritPct: crit,
    menubarMode: VALID_MENUBAR_MODES.has(src.menubarMode)
      ? src.menubarMode
      : DEFAULT_CONFIG.menubarMode,
    refreshIntervalSec: Math.round(
      clampNum(src.refreshIntervalSec, DEFAULT_CONFIG.refreshIntervalSec, 5, 300),
    ),
    customModels: sanitizeCustomModels(src.customModels),
  };
}

export function loadConfig(homeDir = getHomeDir()) {
  const cfgPath = getConfigPath(homeDir);
  try {
    if (!fs.existsSync(cfgPath)) return { ...DEFAULT_CONFIG, customModels: {} };
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return normalizeConfig(parsed);
  } catch {
    return { ...DEFAULT_CONFIG, customModels: {} };
  }
}

export function saveConfig(patch, homeDir = getHomeDir()) {
  const current = loadConfig(homeDir);
  const merged = normalizeConfig({
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
    customModels:
      patch && patch.customModels !== undefined
        ? patch.customModels
        : current.customModels,
  });
  atomicWriteJson(getConfigPath(homeDir), merged);
  return merged;
}
