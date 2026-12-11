/**
 * Model context limits & Developer API reference pricing engine.
 * Pricing reference adapted from MIT-licensed elviscjn-cjn/antigravity-context-viewer
 * and official Google Gemini / Anthropic Claude standard API pricing tables.
 */

export const MODEL_CATALOG = Object.freeze({
  'gemini-4-neon': {
    label: 'Gemini 4 Neon',
    shortLabel: 'G4 Neon',
    family: 'gemini',
    contextLimit: 1_000_000,
    compactHint: 500_000,
    color: '#3B82F6',
    tiers: [
      {
        inputPerMillion: 3.0,
        outputPerMillion: 15.0,
        cacheReadPerMillion: 0.15,
      },
    ],
  },
  'gemini-4-hydrogen': {
    label: 'Gemini 4 Hydrogen',
    shortLabel: 'G4 Hydrogen',
    family: 'gemini',
    contextLimit: 1_000_000,
    compactHint: 500_000,
    color: '#0EA5E9',
    tiers: [
      {
        inputPerMillion: 1.5,
        outputPerMillion: 7.5,
        cacheReadPerMillion: 0.075,
      },
    ],
  },
  'gemini-4-carbon': {
    label: 'Gemini 4 Carbon',
    shortLabel: 'G4 Carbon',
    family: 'gemini',
    contextLimit: 1_000_000,
    compactHint: 500_000,
    color: '#6366F1',
    tiers: [
      {
        effectiveTo: '2026-11-30',
        inputPerMillion: 2.0,
        outputPerMillion: 10.0,
        cacheReadPerMillion: 0.1,
      },
      {
        effectiveFrom: '2026-12-01',
        inputPerMillion: 4.0,
        outputPerMillion: 20.0,
        cacheReadPerMillion: 0.2,
      },
    ],
  },
  'gemini-4-argon': {
    label: 'Gemini 4 Argon',
    shortLabel: 'G4 Argon',
    family: 'gemini',
    contextLimit: 1_000_000,
    compactHint: 500_000,
    color: '#8B5CF6',
    tiers: [
      {
        effectiveTo: '2026-11-30',
        inputPerMillion: 2.0,
        outputPerMillion: 10.0,
        cacheReadPerMillion: 0.1,
      },
      {
        effectiveFrom: '2026-12-01',
        inputPerMillion: 4.0,
        outputPerMillion: 20.0,
        cacheReadPerMillion: 0.2,
      },
    ],
  },
  'gemini-3.8-flash': {
    label: 'Gemini 3.8 Flash',
    shortLabel: 'G3.8 Flash',
    family: 'gemini',
    contextLimit: 1_000_000,
    compactHint: 500_000,
    color: '#10B981',
    tiers: [
      {
        effectiveTo: '2026-12-31',
        inputPerMillion: 0.75,
        outputPerMillion: 3.75,
        cacheReadPerMillion: 0.075,
      },
      {
        effectiveFrom: '2027-01-01',
        inputPerMillion: 1.5,
        outputPerMillion: 7.5,
        cacheReadPerMillion: 0.15,
      },
    ],
  },
  'gemini-3.5-flash-lite': {
    label: 'Gemini 3.5 Flash Lite',
    shortLabel: 'G3.5 Lite',
    family: 'gemini',
    contextLimit: 1_000_000,
    compactHint: 500_000,
    color: '#14B8A6',
    tiers: [
      {
        inputPerMillion: 0.3,
        outputPerMillion: 2.5,
        cacheReadPerMillion: 0.03,
      },
    ],
  },
  'gemini-3.1-pro-preview': {
    label: 'Gemini 3.1 Pro',
    shortLabel: 'G3.1 Pro',
    family: 'gemini',
    contextLimit: 1_000_000,
    compactHint: 500_000,
    color: '#2563EB',
    tiers: [
      {
        maxPromptTokens: 200_000,
        inputPerMillion: 2.0,
        outputPerMillion: 12.0,
        cacheReadPerMillion: 0.2,
      },
      {
        minPromptTokens: 200_001,
        inputPerMillion: 4.0,
        outputPerMillion: 18.0,
        cacheReadPerMillion: 0.4,
      },
    ],
  },
  'gemini-2.5-pro': {
    label: 'Gemini 2.5 Pro',
    shortLabel: 'G2.5 Pro',
    family: 'gemini',
    contextLimit: 1_000_000,
    compactHint: 500_000,
    color: '#1D4ED8',
    tiers: [
      {
        maxPromptTokens: 200_000,
        inputPerMillion: 1.25,
        outputPerMillion: 10.0,
        cacheReadPerMillion: 0.125,
      },
      {
        minPromptTokens: 200_001,
        inputPerMillion: 2.5,
        outputPerMillion: 15.0,
        cacheReadPerMillion: 0.25,
      },
    ],
  },
  'claude-opus-5-5': {
    label: 'Claude Opus 5.5',
    shortLabel: 'Opus 5.5',
    family: 'claude',
    contextLimit: 200_000,
    compactHint: 160_000,
    color: '#D97706',
    tiers: [
      {
        inputPerMillion: 4.0,
        outputPerMillion: 20.0,
        cacheReadPerMillion: 0.2,
      },
    ],
  },
  'claude-sonnet-5-5': {
    label: 'Claude Sonnet 5.5',
    shortLabel: 'Sonnet 5.5',
    family: 'claude',
    contextLimit: 200_000,
    compactHint: 160_000,
    color: '#EA580C',
    tiers: [
      {
        inputPerMillion: 2.0,
        outputPerMillion: 10.0,
        cacheReadPerMillion: 0.1,
      },
    ],
  },
});

const FALLBACK_SPEC = Object.freeze({
  label: 'Unknown Model',
  shortLabel: 'Unknown',
  family: 'other',
  contextLimit: 1_000_000,
  compactHint: 500_000,
  color: '#64748B',
  tiers: [],
});

export function normalizeModelKey(rawModel) {
  const s = String(rawModel || '').trim().toLowerCase();
  if (!s) return 'unknown';

  if (Object.prototype.hasOwnProperty.call(MODEL_CATALOG, s)) return s;

  if (s.includes('4-neon') || s.includes('4 neon') || /\bneon\b/.test(s)) return 'gemini-4-neon';
  if (s.includes('4-hydrogen') || s.includes('4 hydrogen') || /\bhydrogen\b/.test(s)) return 'gemini-4-hydrogen';
  if (s.includes('4-carbon') || s.includes('4 carbon') || /\bcarbon\b/.test(s)) return 'gemini-4-carbon';
  if (s.includes('4-argon') || s.includes('4 argon') || /\bargon\b/.test(s)) return 'gemini-4-argon';
  if (s.includes('3.8-flash') || s.includes('3-8-flash') || s.includes('3_8_flash')) return 'gemini-3.8-flash';
  if (s.includes('flash-lite') || s.includes('flash_lite') || s.includes('3.5-flash')) return 'gemini-3.5-flash-lite';
  if (s.includes('3.1-pro') || s.includes('3-1-pro') || s.includes('3-pro') || s.includes('3.5-pro')) {
    return 'gemini-3.1-pro-preview';
  }
  if (s.includes('2.5-pro') || s.includes('2-5-pro')) return 'gemini-2.5-pro';
  if (s.includes('opus')) return 'claude-opus-5-5';
  if (s.includes('sonnet')) return 'claude-sonnet-5-5';

  return s.replace(/-(xhigh|high|medium|low|minimal|tiered)$/g, '') || s;
}

export function formatRawModelDisplay(rawModel) {
  const key = normalizeModelKey(rawModel);
  const spec = MODEL_CATALOG[key];
  const raw = String(rawModel || '').trim().toLowerCase();
  if (!spec) return String(rawModel || 'Unknown').trim() || 'Unknown';

  const effortMatch = /-(xhigh|high|medium|low|minimal)$/.exec(raw);
  if (!effortMatch) return spec.label;
  const effortMap = {
    xhigh: 'XHigh',
    high: 'High',
    medium: 'Medium',
    low: 'Low',
    minimal: 'Minimal',
  };
  return `${spec.label} (${effortMap[effortMatch[1]] || effortMatch[1]})`;
}

export function resolveModelSpec(rawModel, customModels = {}) {
  const key = normalizeModelKey(rawModel);
  const base = MODEL_CATALOG[key] || {
    ...FALLBACK_SPEC,
    label: String(rawModel || 'Unknown').trim() || 'Unknown',
    shortLabel: String(rawModel || 'Unknown').trim().slice(0, 14) || 'Unknown',
  };
  const custom = (customModels && (customModels[key] || customModels[rawModel])) || null;
  if (!custom || typeof custom !== 'object') {
    return { key, ...base };
  }

  const contextLimit =
    Number.isFinite(Number(custom.contextLimit)) && Number(custom.contextLimit) >= 16_000
      ? Math.round(Number(custom.contextLimit))
      : base.contextLimit;

  const hasCustomRates =
    Number.isFinite(Number(custom.inputPerMillion)) &&
    Number.isFinite(Number(custom.outputPerMillion));

  const tiers = hasCustomRates
    ? [
        {
          inputPerMillion: Math.max(0, Number(custom.inputPerMillion)),
          outputPerMillion: Math.max(0, Number(custom.outputPerMillion)),
          cacheReadPerMillion: Number.isFinite(Number(custom.cacheReadPerMillion))
            ? Math.max(0, Number(custom.cacheReadPerMillion))
            : Math.max(0, Number(custom.inputPerMillion)) * 0.1,
        },
      ]
    : base.tiers;

  return {
    key,
    ...base,
    contextLimit,
    tiers,
  };
}

export function pickPricingTier(tiers, promptTokens, dateYmd) {
  if (!Array.isArray(tiers) || tiers.length === 0) return null;
  const pt = Math.max(0, Number(promptTokens) || 0);
  const ymd = typeof dateYmd === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateYmd) ? dateYmd : '';

  for (const tier of tiers) {
    if (tier.effectiveFrom && ymd && ymd < tier.effectiveFrom) continue;
    if (tier.effectiveTo && ymd && ymd > tier.effectiveTo) continue;
    if (Number.isFinite(tier.maxPromptTokens) && pt > tier.maxPromptTokens) continue;
    if (Number.isFinite(tier.minPromptTokens) && pt < tier.minPromptTokens) continue;
    return tier;
  }
  return tiers[tiers.length - 1];
}

export function calculateCallCost(call, customModels = {}) {
  const inputTokens = Math.max(0, Number(call?.inputTokens ?? call?.input_tokens) || 0);
  const cacheReadTokens = Math.max(0, Number(call?.cacheReadTokens ?? call?.cache_read_tokens) || 0);
  const outputTokens = Math.max(0, Number(call?.outputTokens ?? call?.output_tokens) || 0);
  const promptTokens = inputTokens + cacheReadTokens;
  const spec = resolveModelSpec(call?.model, customModels);
  const dateYmd = typeof call?.createdAt === 'string' ? call.createdAt.slice(0, 10) : '';
  const tier = pickPricingTier(spec.tiers, promptTokens, dateYmd);

  if (!tier) {
    return {
      modelKey: spec.key,
      label: spec.label,
      priced: false,
      inputCost: 0,
      cacheCost: 0,
      outputCost: 0,
      totalCost: 0,
      cacheSavings: 0,
      uncachedEquivalentCost: 0,
      rates: null,
    };
  }

  const inputCost = (inputTokens * tier.inputPerMillion) / 1_000_000;
  const cacheCost = (cacheReadTokens * tier.cacheReadPerMillion) / 1_000_000;
  const outputCost = (outputTokens * tier.outputPerMillion) / 1_000_000;
  const totalCost = inputCost + cacheCost + outputCost;
  const uncachedInputCost = (promptTokens * tier.inputPerMillion) / 1_000_000;
  const cacheSavings = Math.max(0, uncachedInputCost - (inputCost + cacheCost));

  return {
    modelKey: spec.key,
    label: spec.label,
    priced: true,
    inputCost,
    cacheCost,
    outputCost,
    totalCost,
    cacheSavings,
    uncachedEquivalentCost: uncachedInputCost + outputCost,
    rates: {
      inputPerMillion: tier.inputPerMillion,
      outputPerMillion: tier.outputPerMillion,
      cacheReadPerMillion: tier.cacheReadPerMillion,
    },
  };
}

export function listBuiltInModels(customModels = {}) {
  return Object.keys(MODEL_CATALOG).map((key) => {
    const spec = resolveModelSpec(key, customModels);
    const tier = pickPricingTier(spec.tiers, 50_000, new Date().toISOString().slice(0, 10));
    return {
      key,
      label: spec.label,
      shortLabel: spec.shortLabel,
      family: spec.family,
      contextLimit: spec.contextLimit,
      compactHint: spec.compactHint,
      color: spec.color,
      inputPerMillion: tier?.inputPerMillion ?? 0,
      outputPerMillion: tier?.outputPerMillion ?? 0,
      cacheReadPerMillion: tier?.cacheReadPerMillion ?? 0,
      hasCustomOverride: Boolean(customModels && customModels[key]),
    };
  });
}
