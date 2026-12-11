import { getBrainDir, getHomeDir, loadConfig } from './config.mjs';
import { fetchConversationMetadata, loadCachedConversationMeta } from './conversations.mjs';
import {
  calculateCallCost,
  formatRawModelDisplay,
  listBuiltInModels,
  normalizeModelKey,
  resolveModelSpec,
} from './pricing.mjs';
import { scanAllTranscripts } from './scanner.mjs';

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function localDateYmd(tsMs) {
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function startOfLocalDayMs(nowMs) {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfLocalMonthMs(nowMs) {
  const d = new Date(nowMs);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function createBucket() {
  return {
    calls: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    cacheSavingsUsd: 0,
    uncachedCostUsd: 0,
  };
}

function addToBucket(bucket, call, cost) {
  bucket.calls += 1;
  bucket.inputTokens += call.inputTokens;
  bucket.cacheReadTokens += call.cacheReadTokens;
  bucket.outputTokens += call.outputTokens;
  bucket.totalTokens += call.inputTokens + call.cacheReadTokens + call.outputTokens;
  bucket.costUsd += cost.totalCost;
  bucket.cacheSavingsUsd += cost.cacheSavings;
  bucket.uncachedCostUsd += cost.uncachedEquivalentCost;
}

function finalizeBucket(b) {
  const promptTotal = b.inputTokens + b.cacheReadTokens;
  const cacheHitRate = promptTotal > 0 ? Number(((b.cacheReadTokens / promptTotal) * 100).toFixed(1)) : 0;
  return {
    calls: b.calls,
    inputTokens: b.inputTokens,
    cacheReadTokens: b.cacheReadTokens,
    outputTokens: b.outputTokens,
    totalTokens: b.totalTokens,
    cacheHitRate,
    costUsd: Number(b.costUsd.toFixed(4)),
    cacheSavingsUsd: Number(b.cacheSavingsUsd.toFixed(4)),
    uncachedCostUsd: Number(b.uncachedCostUsd.toFixed(4)),
  };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return Number(val.toFixed(1));
}

function buildActiveSessionDetail(conv, meta, customModels, config) {
  if (!conv) return null;

  const plannerCalls = conv.calls.filter((c) => c.type === 'PLANNER_RESPONSE');
  const latest = plannerCalls[plannerCalls.length - 1] || conv.calls[conv.calls.length - 1] || null;
  const prev = plannerCalls.length >= 2 ? plannerCalls[plannerCalls.length - 2] : null;

  const rawModel = latest?.model || conv.lastModel || 'unknown';
  const spec = resolveModelSpec(rawModel, customModels);
  const contextLimit = spec.contextLimit;

  const currentInput = latest?.inputTokens || 0;
  const currentCache = latest?.cacheReadTokens || 0;
  const currentOutput = latest?.outputTokens || 0;
  const currentPrompt = currentInput + currentCache;
  const prevPrompt = prev ? prev.inputTokens + prev.cacheReadTokens : 0;
  const deltaPrompt = prev ? currentPrompt - prevPrompt : currentPrompt;

  const usedPct = contextLimit > 0 ? Number(((currentPrompt / contextLimit) * 100).toFixed(2)) : 0;
  const cacheHitPct =
    currentPrompt > 0 ? Number(((currentCache / currentPrompt) * 100).toFixed(1)) : 0;

  let health = 'healthy';
  if (usedPct >= config.contextCritPct || currentPrompt >= spec.compactHint) {
    health = 'critical';
  } else if (usedPct >= config.contextWarnPct || currentPrompt >= 150_000) {
    health = 'warning';
  }

  const sessionBucket = createBucket();
  const speedSamples = [];
  const durationSamples = [];
  const timeline = [];

  for (const call of conv.calls) {
    const cost = calculateCallCost(call, customModels);
    addToBucket(sessionBucket, call, cost);
    if (call.tokPerSec !== null && call.durationSec !== null) {
      speedSamples.push(call.tokPerSec);
      durationSamples.push(call.durationSec);
    }
    if (call.type === 'PLANNER_RESPONSE' || call.isCompaction) {
      timeline.push({
        stepIndex: call.stepIndex,
        tsMs: call.tsMs,
        createdAt: call.createdAt,
        modelKey: cost.modelKey,
        promptTokens: call.promptTokens,
        inputTokens: call.inputTokens,
        cacheReadTokens: call.cacheReadTokens,
        outputTokens: call.outputTokens,
        costUsd: Number(cost.totalCost.toFixed(5)),
        durationSec: call.durationSec,
        tokPerSec: call.tokPerSec,
        isCompaction: Boolean(call.isCompaction),
      });
    }
  }

  // Keep last 80 points for smooth compact rendering without bloating payloads
  const trimmedTimeline = timeline.length > 80 ? timeline.slice(-80) : timeline;

  return {
    id: conv.id,
    title: meta?.title || conv.fallbackTitle || `会话 ${conv.id.slice(0, 8)}`,
    runState: meta?.runState || 'RUN_STATE_IDLE',
    isSubagent: Boolean(meta?.parentConversationId),
    parentConversationId: meta?.parentConversationId || '',
    updatedAtMs: conv.lastTs || conv.mtimeMs,
    modelRaw: rawModel,
    modelKey: spec.key,
    modelLabel: formatRawModelDisplay(rawModel),
    modelShortLabel: spec.shortLabel,
    modelColor: spec.color,
    context: {
      promptTokens: currentPrompt,
      inputTokens: currentInput,
      cacheReadTokens: currentCache,
      outputTokens: currentOutput,
      totalWithOutput: currentPrompt + currentOutput,
      limitTokens: contextLimit,
      compactHintTokens: spec.compactHint,
      cacheSweetSpotTokens: Math.min(150_000, Math.round(contextLimit * 0.5)),
      usedPct,
      cacheHitPct,
      deltaPrompt,
      remainingTokens: Math.max(0, contextLimit - currentPrompt),
      health,
    },
    totals: finalizeBucket(sessionBucket),
    speed: {
      medianTokPerSec: median(speedSamples),
      medianDurationSec: median(durationSamples),
      sampleCount: speedSamples.length,
    },
    compactions: conv.compactions || [],
    userTurns: conv.userTurns || 0,
    errorCount: conv.errorCount || 0,
    timeline: trimmedTimeline,
  };
}

export async function buildSnapshot({
  conversationId = '',
  focusedConversationId = '',
  focusedAtMs = 0,
  nowMs = Date.now(),
  brainDir = getBrainDir(),
  homeDir = getHomeDir(),
  skipLiveMeta = false,
  forceLiveMeta = false,
  persistCache = true,
  preScanned = null,
} = {}) {
  const config = loadConfig(homeDir);
  const customModels = config.customModels || {};

  const scanRes = preScanned || scanAllTranscripts({ brainDir, homeDir, persistCache });
  const { conversations, stats: scanStats, dirty: scanDirty, fingerprint: scanFingerprint } = scanRes;

  const convMeta = skipLiveMeta
    ? {
        source: 'cache',
        liveConnected: false,
        byId: loadCachedConversationMeta(homeDir),
      }
    : await fetchConversationMetadata({
        homeDir,
        force: Boolean(forceLiveMeta),
        minRefreshIntervalMs: scanDirty ? 20_000 : 300_000,
      });

  const metaById = convMeta.byId || {};

  const startTodayMs = startOfLocalDayMs(nowMs);
  const startMonthMs = startOfLocalMonthMs(nowMs);
  const cutoff5h = nowMs - FIVE_HOURS_MS;
  const cutoff7d = nowMs - SEVEN_DAYS_MS;
  const cutoff30d = nowMs - THIRTY_DAYS_MS;

  const buckets = {
    rolling5h: createBucket(),
    today: createBucket(),
    rolling7d: createBucket(),
    month: createBucket(),
    rolling30d: createBucket(),
    allTime: createBucket(),
  };

  let oldest5hCallTs = 0;
  let oldest7dCallTs = 0;

  const byModelMap = new Map();
  const dailyMap = new Map();
  const convSummaries = [];

  for (const conv of conversations) {
    const meta = metaById[conv.id] || null;
    const convBucket = createBucket();
    let lastPlanner = null;

    for (const call of conv.calls) {
      const cost = calculateCallCost(call, customModels);
      addToBucket(convBucket, call, cost);
      addToBucket(buckets.allTime, call, cost);

      const ts = call.tsMs || conv.mtimeMs || 0;
      if (ts >= cutoff5h) {
        addToBucket(buckets.rolling5h, call, cost);
        if (!oldest5hCallTs || ts < oldest5hCallTs) oldest5hCallTs = ts;
      }
      if (ts >= startTodayMs) addToBucket(buckets.today, call, cost);
      if (ts >= cutoff7d) {
        addToBucket(buckets.rolling7d, call, cost);
        if (!oldest7dCallTs || ts < oldest7dCallTs) oldest7dCallTs = ts;
      }
      if (ts >= startMonthMs) addToBucket(buckets.month, call, cost);
      if (ts >= cutoff30d) addToBucket(buckets.rolling30d, call, cost);

      // Per-model aggregation (allTime + 7d + speed)
      const mKey = cost.modelKey || normalizeModelKey(call.model);
      let mEntry = byModelMap.get(mKey);
      if (!mEntry) {
        const spec = resolveModelSpec(mKey, customModels);
        mEntry = {
          key: mKey,
          label: spec.label,
          shortLabel: spec.shortLabel,
          color: spec.color,
          contextLimit: spec.contextLimit,
          allTime: createBucket(),
          rolling7d: createBucket(),
          today: createBucket(),
          speedSamples: [],
          durationSamples: [],
        };
        byModelMap.set(mKey, mEntry);
      }
      addToBucket(mEntry.allTime, call, cost);
      if (ts >= cutoff7d) addToBucket(mEntry.rolling7d, call, cost);
      if (ts >= startTodayMs) addToBucket(mEntry.today, call, cost);
      if (call.tokPerSec !== null && call.durationSec !== null) {
        mEntry.speedSamples.push(call.tokPerSec);
        mEntry.durationSamples.push(call.durationSec);
      }

      // Daily heatmap aggregation (last 28 days)
      if (ts > 0) {
        const ymd = localDateYmd(ts);
        let dEntry = dailyMap.get(ymd);
        if (!dEntry) {
          dEntry = createBucket();
          dailyMap.set(ymd, dEntry);
        }
        addToBucket(dEntry, call, cost);
      }

      if (call.type === 'PLANNER_RESPONSE') {
        lastPlanner = call;
      }
    }

    const activeCall = lastPlanner || conv.calls[conv.calls.length - 1] || null;
    const rawModel = activeCall?.model || conv.lastModel || 'unknown';
    const spec = resolveModelSpec(rawModel, customModels);
    const promptTokens = activeCall ? activeCall.promptTokens : 0;
    const usedPct =
      spec.contextLimit > 0 ? Number(((promptTokens / spec.contextLimit) * 100).toFixed(1)) : 0;
    const summaryBucket = finalizeBucket(convBucket);

    convSummaries.push({
      id: conv.id,
      title: meta?.title || conv.fallbackTitle || `会话 ${conv.id.slice(0, 8)}`,
      runState: meta?.runState || 'RUN_STATE_IDLE',
      isSubagent: Boolean(meta?.parentConversationId),
      updatedAtMs: Math.max(conv.lastTs || 0, conv.mtimeMs || 0),
      modelKey: spec.key,
      modelShortLabel: spec.shortLabel,
      modelColor: spec.color,
      promptTokens,
      contextLimit: spec.contextLimit,
      usedPct,
      calls: summaryBucket.calls,
      totalTokens: summaryBucket.totalTokens,
      costUsd: summaryBucket.costUsd,
      cacheHitRate: summaryBucket.cacheHitRate,
      compactionCount: (conv.compactions || []).length,
    });
  }

  convSummaries.sort((a, b) => b.updatedAtMs - a.updatedAtMs);

  // Select target conversation for spotlight view
  let selectedConv = null;
  const requestedId = String(conversationId || '').trim();
  if (requestedId) {
    selectedConv = conversations.find((c) => c.id === requestedId) || null;
  }
  if (!selectedConv) {
    const topSummaries = convSummaries.filter((s) => !s.isSubagent && s.calls > 0);
    const newestTop = topSummaries[0] || convSummaries.find((s) => s.calls > 0) || convSummaries[0] || null;
    const newestActivityMs = newestTop ? newestTop.updatedAtMs : 0;

    // If the sidecar reported a UI-focused conversation more recently than the newest transcript write, honor it
    const cleanFocusId = String(focusedConversationId || '').trim();
    if (cleanFocusId && Number(focusedAtMs) > newestActivityMs) {
      selectedConv = conversations.find((c) => c.id === cleanFocusId) || null;
    }

    if (!selectedConv) {
      // Prefer a recently active running top-level conversation (within 5 minutes), otherwise most recently updated
      const freshRunning = topSummaries.find(
        (s) => s.runState === 'RUN_STATE_RUNNING' && nowMs - s.updatedAtMs <= 5 * 60 * 1000,
      );
      const bestSummary = freshRunning || newestTop;
      if (bestSummary) {
        selectedConv = conversations.find((c) => c.id === bestSummary.id) || null;
      }
    }
  }

  const activeSession = buildActiveSessionDetail(
    selectedConv,
    selectedConv ? metaById[selectedConv.id] : null,
    customModels,
    config,
  );

  // Build 28-day contiguous heatmap array (oldest -> today)
  const daily28d = [];
  const todayStart = startOfLocalDayMs(nowMs);
  for (let offset = 27; offset >= 0; offset -= 1) {
    const dayMs = todayStart - offset * 24 * 60 * 60 * 1000;
    const ymd = localDateYmd(dayMs);
    const b = dailyMap.get(ymd);
    const fin = b ? finalizeBucket(b) : finalizeBucket(createBucket());
    daily28d.push({
      date: ymd,
      ...fin,
    });
  }

  const models = Array.from(byModelMap.values())
    .map((m) => ({
      key: m.key,
      label: m.label,
      shortLabel: m.shortLabel,
      color: m.color,
      contextLimit: m.contextLimit,
      allTime: finalizeBucket(m.allTime),
      rolling7d: finalizeBucket(m.rolling7d),
      today: finalizeBucket(m.today),
      speed: {
        medianTokPerSec: median(m.speedSamples),
        medianDurationSec: median(m.durationSamples),
        sampleCount: m.speedSamples.length,
      },
    }))
    .sort((a, b) => b.allTime.costUsd - a.allTime.costUsd);

  const fin5h = finalizeBucket(buckets.rolling5h);
  const fin7d = finalizeBucket(buckets.rolling7d);
  const finMonth = finalizeBucket(buckets.month);

  const rolling5hResetAtMs = oldest5hCallTs > 0 ? oldest5hCallTs + FIVE_HOURS_MS : 0;
  const rolling7dResetAtMs = oldest7dCallTs > 0 ? oldest7dCallTs + SEVEN_DAYS_MS : 0;

  const subCost = config.subscriptionMonthlyUsd;
  const roiRatio = subCost > 0 ? Number((finMonth.costUsd / subCost).toFixed(2)) : null;

  return {
    ok: true,
    generatedAtMs: nowMs,
    generatedAt: new Date(nowMs).toISOString(),
    scanFingerprint: scanFingerprint || '',
    liveConnected: convMeta.liveConnected,
    scanStats,
    config,
    modelCatalog: listBuiltInModels(customModels),
    activeSession,
    windows: {
      rolling5h: {
        ...fin5h,
        budgetUsd: config.budget5hUsd,
        budgetPct: Number(((fin5h.costUsd / Math.max(0.01, config.budget5hUsd)) * 100).toFixed(1)),
        oldestCallAtMs: oldest5hCallTs,
        nextAgeOutAtMs: rolling5hResetAtMs,
        secondsUntilAgeOut:
          rolling5hResetAtMs > nowMs ? Math.ceil((rolling5hResetAtMs - nowMs) / 1000) : 0,
      },
      today: finalizeBucket(buckets.today),
      rolling7d: {
        ...fin7d,
        budgetUsd: config.budget7dUsd,
        budgetPct: Number(((fin7d.costUsd / Math.max(0.01, config.budget7dUsd)) * 100).toFixed(1)),
        oldestCallAtMs: oldest7dCallTs,
        nextAgeOutAtMs: rolling7dResetAtMs,
      },
      month: {
        ...finMonth,
        subscriptionMonthlyUsd: subCost,
        roiRatio,
      },
      rolling30d: finalizeBucket(buckets.rolling30d),
      allTime: finalizeBucket(buckets.allTime),
    },
    models,
    daily28d,
    recentConversations: convSummaries.slice(0, 30),
  };
}
