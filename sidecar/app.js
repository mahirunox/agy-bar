/* global window, document, fetch, URLSearchParams */
(function () {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('token') || '';
  const viewMode = params.get('view') || 'full';
  if (viewMode === 'aux') document.body.classList.add('aux-mode');

  let snapshot = null;
  let lastSnapshotEtag = '';
  let pinnedConvId = params.get('conv') || '';
  let lastHostConvId = (window.sidecar && window.sidecar.conversationId) || '';
  let modelRange = 'allTime';
  let selectedDay = null;
  let pollTimer = null;
  let toastTimer = null;

  // Theme bridge from Antigravity host
  function parseLuminance(raw) {
    const c = String(raw || '').trim();
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c);
    if (hex) {
      const h = hex[1].length === 3 ? hex[1].split('').map((x) => x + x).join('') : hex[1].slice(0, 6);
      return (0.299 * parseInt(h.slice(0, 2), 16) + 0.587 * parseInt(h.slice(2, 4), 16) + 0.114 * parseInt(h.slice(4, 6), 16)) / 255;
    }
    const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(c);
    if (rgb) return (0.299 * Number(rgb[1]) + 0.587 * Number(rgb[2]) + 0.114 * Number(rgb[3])) / 255;
    return null;
  }

  window.addEventListener('message', (ev) => {
    const data = ev && ev.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'theme-change' && data.payload && data.payload.cssVariables) {
      const vars = data.payload.cssVariables;
      const bg = vars['--background'] || vars['--editor-background'] || vars['--vscode-editor-background'] || '';
      const lum = parseLuminance(bg);
      if (lum !== null) {
        document.documentElement.dataset.theme = lum < 0.5 ? 'dark' : 'light';
      }
    }
  });

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  async function api(path, options) {
    const opts = Object.assign({ headers: {} }, options || {});
    if (token) opts.headers['X-Sidecar-Token'] = token;
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtTokens(n) {
    const v = Number(n) || 0;
    if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
    return String(Math.round(v));
  }

  function fmtMoney(usd, cfg) {
    const v = Number(usd) || 0;
    const isCny = cfg && cfg.currency === 'CNY';
    const val = isCny ? v * (cfg.cnyRate || 7.25) : v;
    const sym = isCny ? '¥' : '$';
    if (val >= 100) return `${sym}${val.toFixed(1)}`;
    if (val >= 0.01 || val === 0) return `${sym}${val.toFixed(2)}`;
    return `${sym}${val.toFixed(4)}`;
  }

  function fmtCountdown(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    if (s <= 0) return '窗口空闲';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `最早记录 ${h}h ${m}m 后滑出`;
    return `最早记录 ${m}m 后滑出`;
  }

  function fmtRelativeTime(ms) {
    if (!ms) return '--';
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m 前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h 前`;
    return `${Math.floor(diffSec / 86400)}d 前`;
  }

  function renderSummary(snap) {
    const cfg = snap.config;
    const w = snap.windows;

    document.getElementById('btn-currency').textContent = cfg.currency === 'CNY' ? 'CNY ¥' : 'USD $';
    const livePill = document.getElementById('live-pill');
    livePill.textContent = snap.liveConnected ? '已连 AGY' : '本地只读';
    livePill.classList.toggle('live', Boolean(snap.liveConnected));

    document.getElementById('m-today-cost').textContent = fmtMoney(w.today.costUsd, cfg);
    document.getElementById('m-today-sub').textContent =
      `${fmtTokens(w.today.totalTokens)} tok · 缓存 ${w.today.cacheHitRate}%`;

    document.getElementById('m-7d-cost').textContent = fmtMoney(w.rolling7d.costUsd, cfg);
    document.getElementById('m-7d-sub').textContent =
      `${w.rolling7d.calls} 次调用 · ${fmtTokens(w.rolling7d.totalTokens)} tok`;

    document.getElementById('m-month-cost').textContent = fmtMoney(w.month.costUsd, cfg);
    if (w.month.roiRatio !== null) {
      document.getElementById('m-month-sub').textContent =
        `订阅 ${fmtMoney(w.month.subscriptionMonthlyUsd, cfg)} · 回本 ${w.month.roiRatio}×`;
    } else {
      document.getElementById('m-month-sub').textContent = `${w.month.calls} 次调用`;
    }

    document.getElementById('m-saved-cost').textContent = fmtMoney(w.allTime.cacheSavingsUsd, cfg);
    document.getElementById('m-saved-sub').textContent =
      `累计等效 ${fmtMoney(w.allTime.costUsd, cfg)} · 命中 ${w.allTime.cacheHitRate}%`;
  }

  function renderActiveSession(snap) {
    const cfg = snap.config;
    const act = snap.activeSession;
    const select = document.getElementById('session-select');

    // Populate selector with Auto-follow as the default top option
    const convs = snap.recentConversations || [];
    const activeTitle = act ? act.title : '暂无活跃会话';
    const autoLabel = `自动跟随：${activeTitle}`;
    const optionsHtml = [
      `<option value=""${pinnedConvId === '' ? ' selected' : ''}>${esc(autoLabel)}</option>`,
      ...convs.map((c) => {
        const runningPrefix = c.runState === 'RUN_STATE_RUNNING' ? '● ' : '';
        const subTag = c.isSubagent ? '[子代理] ' : '';
        const label = `${runningPrefix}${subTag}${c.title} (${c.usedPct.toFixed(0)}%)`;
        return `<option value="${esc(c.id)}"${pinnedConvId === c.id ? ' selected' : ''}>${esc(label)}</option>`;
      }),
    ];
    select.innerHTML = optionsHtml.join('');

    if (!act) {
      document.getElementById('ctx-used').textContent = '0';
      document.getElementById('ctx-limit').textContent = '--';
      document.getElementById('ctx-pct').textContent = '0%';
      document.getElementById('ctx-model').textContent = '未检测到会话';
      document.getElementById('ctx-delta').textContent = '';
      document.getElementById('timeline-chart').innerHTML = '';
      return;
    }

    const c = act.context;
    const healthMap = {
      healthy: { label: '状态健康', cls: 'healthy' },
      warning: { label: '注意水位', cls: 'warning' },
      critical: { label: '建议压缩 / 开新会话', cls: 'critical' },
    };
    const h = healthMap[c.health] || healthMap.healthy;
    const badge = document.getElementById('ctx-health-badge');
    badge.textContent = h.label;
    badge.className = `health-badge ${h.cls}`;

    document.getElementById('ctx-used').textContent = fmtTokens(c.promptTokens);
    document.getElementById('ctx-limit').textContent = fmtTokens(c.limitTokens);
    document.getElementById('ctx-pct').textContent = `${c.usedPct.toFixed(1)}%`;
    document.getElementById('ctx-model').textContent = act.modelLabel;

    const sign = c.deltaPrompt >= 0 ? '+' : '';
    document.getElementById('ctx-delta').textContent = `较上轮 ${sign}${fmtTokens(c.deltaPrompt)}`;

    // Segmented Horizon Bar
    const denom = Math.max(1, c.limitTokens);
    const cacheW = Math.min(100, (c.cacheReadTokens / denom) * 100);
    const freshW = Math.min(100 - cacheW, (c.inputTokens / denom) * 100);
    const outW = Math.min(100 - cacheW - freshW, (c.outputTokens / denom) * 100);

    document.getElementById('seg-cache').style.width = `${cacheW.toFixed(2)}%`;
    document.getElementById('seg-fresh').style.width = `${freshW.toFixed(2)}%`;
    document.getElementById('seg-output').style.width = `${outW.toFixed(2)}%`;

    const sweetPct = Math.min(98, (c.cacheSweetSpotTokens / denom) * 100);
    const compactPct = Math.min(98, (c.compactHintTokens / denom) * 100);
    const tickSweet = document.getElementById('tick-sweet');
    const tickCompact = document.getElementById('tick-compact');
    tickSweet.style.left = `${sweetPct.toFixed(1)}%`;
    tickSweet.title = `${fmtTokens(c.cacheSweetSpotTokens)} 缓存与首字延迟甜点线`;
    tickCompact.style.left = `${compactPct.toFixed(1)}%`;
    tickCompact.title = `${fmtTokens(c.compactHintTokens)} 常见压缩阈值`;

    document.getElementById('leg-cache').textContent = `${fmtTokens(c.cacheReadTokens)} (${c.cacheHitPct}%)`;
    document.getElementById('leg-fresh').textContent = fmtTokens(c.inputTokens);
    document.getElementById('leg-output').textContent = fmtTokens(c.outputTokens);
    document.getElementById('leg-cost').textContent = fmtMoney(act.totals.costUsd, cfg);
    document.getElementById('leg-speed').textContent = act.speed.medianTokPerSec
      ? `${act.speed.medianTokPerSec} tok/s`
      : '--';

    renderTimeline(act, cfg);
  }

  function renderTimeline(act, cfg) {
    const points = act.timeline || [];
    const container = document.getElementById('timeline-chart');
    const note = document.getElementById('timeline-note');
    const hoverEl = document.getElementById('timeline-hover');

    note.textContent = `${act.totals.calls} 次调用 · 压缩 ${act.compactions.length} 次`;

    if (points.length === 0) {
      container.innerHTML = '<div class="muted" style="padding-top:32px;text-align:center;">暂无调用轨迹</div>';
      return;
    }

    const W = 520;
    const H = 104;
    const padL = 6;
    const padR = 6;
    const padT = 10;
    const padB = 14;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const peak = Math.max(
      10_000,
      ...points.map((p) => p.promptTokens),
      act.context.cacheSweetSpotTokens * 0.6,
    );
    const yMax = peak * 1.12;

    const coords = points.map((p, idx) => {
      const x = points.length === 1 ? padL + plotW / 2 : padL + (idx / (points.length - 1)) * plotW;
      const y = padT + plotH - Math.min(1, p.promptTokens / yMax) * plotH;
      return { x, y, p, idx };
    });

    const linePath = coords.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
    const areaPath =
      `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} ` +
      `L${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

    const sweetY =
      act.context.cacheSweetSpotTokens <= yMax
        ? padT + plotH - (act.context.cacheSweetSpotTokens / yMax) * plotH
        : null;

    const compactionPins = coords
      .filter((c) => c.p.isCompaction)
      .map(
        (c) =>
          `<line x1="${c.x.toFixed(1)}" y1="${padT}" x2="${c.x.toFixed(1)}" y2="${padT + plotH}" stroke="var(--amber)" stroke-width="1.4" stroke-dasharray="3,2" />`,
      )
      .join('');

    const dots = coords
      .map((c) => {
        const fill = c.p.isCompaction ? 'var(--amber)' : 'var(--cobalt)';
        const r = c.p.isCompaction || c.idx === coords.length - 1 ? 3.4 : 2.3;
        return `<circle class="tl-dot" data-idx="${c.idx}" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${r}" fill="${fill}" />`;
      })
      .join('');

    container.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="tlGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--cobalt)" stop-opacity="0.26" />
            <stop offset="100%" stop-color="var(--cobalt)" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${
          sweetY !== null
            ? `<line x1="${padL}" y1="${sweetY.toFixed(1)}" x2="${W - padR}" y2="${sweetY.toFixed(1)}" stroke="var(--line-strong)" stroke-dasharray="4,4" stroke-width="1" />`
            : ''
        }
        ${compactionPins}
        <path d="${areaPath}" fill="url(#tlGrad)" />
        <path d="${linePath}" fill="none" stroke="var(--cobalt)" stroke-width="1.8" stroke-linejoin="round" />
        ${dots}
      </svg>
    `;

    container.querySelectorAll('.tl-dot').forEach((el) => {
      el.style.cursor = 'pointer';
      el.addEventListener('mouseenter', () => {
        const pt = points[Number(el.dataset.idx)];
        if (!pt) return;
        const pct = pt.promptTokens > 0 ? ((pt.cacheReadTokens / pt.promptTokens) * 100).toFixed(0) : '0';
        const spd = pt.tokPerSec ? ` · ${pt.tokPerSec} tok/s (${pt.durationSec}s)` : '';
        const flag = pt.isCompaction ? ' · [触发压缩]' : '';
        hoverEl.textContent =
          `Step #${pt.stepIndex} · 上下文 ${fmtTokens(pt.promptTokens)} (缓存 ${pct}%) · 输出 ${fmtTokens(pt.outputTokens)} · ${fmtMoney(pt.costUsd, cfg)}${spd}${flag}`;
      });
    });
  }

  function renderRollingBurn(snap) {
    const cfg = snap.config;
    const r5 = snap.windows.rolling5h;
    const r7 = snap.windows.rolling7d;

    document.getElementById('burn-5h-val').textContent =
      `${fmtMoney(r5.costUsd, cfg)} / ${fmtMoney(r5.budgetUsd, cfg)} (${r5.budgetPct.toFixed(0)}%)`;
    const fill5 = document.getElementById('burn-5h-fill');
    fill5.style.width = `${Math.min(100, r5.budgetPct)}%`;
    fill5.className = `progress-fill${r5.budgetPct >= 100 ? ' crit' : r5.budgetPct >= 75 ? ' warn' : ''}`;
    document.getElementById('burn-5h-tok').textContent =
      `${fmtTokens(r5.totalTokens)} tok · ${r5.calls} 次调用`;
    document.getElementById('burn-5h-ageout').textContent = fmtCountdown(r5.secondsUntilAgeOut);

    document.getElementById('burn-7d-val').textContent =
      `${fmtMoney(r7.costUsd, cfg)} / ${fmtMoney(r7.budgetUsd, cfg)} (${r7.budgetPct.toFixed(0)}%)`;
    const fill7 = document.getElementById('burn-7d-fill');
    fill7.style.width = `${Math.min(100, r7.budgetPct)}%`;
    fill7.className = `progress-fill${r7.budgetPct >= 100 ? ' crit' : r7.budgetPct >= 75 ? ' warn' : ''}`;
    document.getElementById('burn-7d-tok').textContent =
      `${fmtTokens(r7.totalTokens)} tok · ${r7.calls} 次调用`;
    document.getElementById('burn-7d-cache').textContent =
      `缓存节省 ${fmtMoney(r7.cacheSavingsUsd, cfg)}`;
  }

  function renderModels(snap) {
    const cfg = snap.config;
    const list = document.getElementById('model-list');
    const items = (snap.models || [])
      .map((m) => ({
        ...m,
        bucket: m[modelRange] || m.allTime,
      }))
      .filter((m) => m.bucket && m.bucket.calls > 0)
      .sort((a, b) => b.bucket.costUsd - a.bucket.costUsd);

    if (!items.length) {
      list.innerHTML = '<div class="muted" style="padding:10px 0;">该时间范围暂无模型调用记录</div>';
      return;
    }

    list.innerHTML = items
      .map((m) => {
        const b = m.bucket;
        const speedStr = m.speed.medianTokPerSec
          ? `${m.speed.medianTokPerSec} tok/s`
          : '--';
        const durStr = m.speed.medianDurationSec ? `${m.speed.medianDurationSec}s/轮` : '';
        return `
          <div class="model-row">
            <div class="model-name-wrap">
              <span class="model-swatch" style="background:${esc(m.color)}"></span>
              <div style="min-width:0">
                <div class="model-name-main">${esc(m.label)}</div>
                <div class="model-name-sub mono">${b.calls} 次 · ${fmtTokens(b.totalTokens)} tok · 缓存 ${b.cacheHitRate}%</div>
              </div>
            </div>
            <div class="model-stat-col mono">
              <div>${esc(speedStr)}</div>
              <div class="model-name-sub">${esc(durStr)}</div>
            </div>
            <div class="model-stat-col mono">
              <div class="model-cost-primary">${fmtMoney(b.costUsd, cfg)}</div>
              <div class="model-cost-saved">省 ${fmtMoney(b.cacheSavingsUsd, cfg)}</div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderHeatmap(snap) {
    const cfg = snap.config;
    const days = snap.daily28d || [];
    const maxCost = Math.max(0.01, ...days.map((d) => d.costUsd));
    const activeDays = days.filter((d) => d.calls > 0).length;
    document.getElementById('heatmap-summary').textContent = `活跃 ${activeDays}/28 天`;

    const grid = document.getElementById('heatmap-grid');
    grid.innerHTML = days
      .map((d) => {
        let lv = '';
        if (d.costUsd > 0) {
          const r = d.costUsd / maxCost;
          lv = r >= 0.75 ? 'lv4' : r >= 0.45 ? 'lv3' : r >= 0.18 ? 'lv2' : 'lv1';
        }
        const sel = selectedDay === d.date ? ' selected' : '';
        return `<button type="button" class="heat-cell ${lv}${sel}" data-date="${esc(d.date)}" title="${esc(d.date)} · ${fmtMoney(d.costUsd, cfg)}"></button>`;
      })
      .join('');

    const detailEl = document.getElementById('heatmap-detail');
    const showDay = (dateStr) => {
      const d = days.find((x) => x.date === dateStr);
      if (!d) return;
      selectedDay = d.date;
      detailEl.textContent =
        `${d.date} · ${d.calls} 次调用 · ${fmtTokens(d.totalTokens)} tok (缓存 ${d.cacheHitRate}%) · 等效 ${fmtMoney(d.costUsd, cfg)} · 省 ${fmtMoney(d.cacheSavingsUsd, cfg)}`;
      grid.querySelectorAll('.heat-cell').forEach((btn) => {
        btn.classList.toggle('selected', btn.dataset.date === d.date);
      });
    };

    grid.querySelectorAll('.heat-cell').forEach((btn) => {
      btn.addEventListener('click', () => showDay(btn.dataset.date));
    });

    if (selectedDay) {
      showDay(selectedDay);
    } else if (days.length) {
      const latestActive = [...days].reverse().find((d) => d.calls > 0) || days[days.length - 1];
      showDay(latestActive.date);
    }
  }

  function renderSessions(snap) {
    const cfg = snap.config;
    const convs = snap.recentConversations || [];
    const activeId = snap.activeSession ? snap.activeSession.id : '';
    document.getElementById('sessions-count').textContent = `${convs.length} 个`;

    const el = document.getElementById('sessions-list');
    el.innerHTML = convs
      .slice(0, 15)
      .map((c) => {
        const activeCls = c.id === activeId ? ' active' : '';
        const runDot = c.runState === 'RUN_STATE_RUNNING' ? '● ' : '';
        return `
          <button type="button" class="session-item${activeCls}" data-id="${esc(c.id)}">
            <div style="min-width:0">
              <div class="session-title">${runDot}${esc(c.title)}</div>
              <div class="session-meta mono">${esc(c.modelShortLabel)} · ${fmtRelativeTime(c.updatedAtMs)} · 压缩 ${c.compactionCount}</div>
            </div>
            <div class="session-right mono">
              <div style="font-size:12px;font-weight:600">${c.usedPct.toFixed(0)}%</div>
              <div class="session-meta">${fmtMoney(c.costUsd, cfg)}</div>
            </div>
          </button>
        `;
      })
      .join('');

    el.querySelectorAll('.session-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        pinnedConvId = btn.dataset.id;
        void api('/api/focus', { method: 'POST', body: { conversationId: pinnedConvId } }).catch(() => {});
        void refresh(true);
      });
    });
  }

  function hydrateSettingsForm(cfg) {
    document.getElementById('cfg-sub').value = cfg.subscriptionMonthlyUsd;
    document.getElementById('cfg-currency').value = cfg.currency;
    document.getElementById('cfg-cny-rate').value = cfg.cnyRate;
    document.getElementById('cfg-budget5h').value = cfg.budget5hUsd;
    document.getElementById('cfg-budget7d').value = cfg.budget7dUsd;
    document.getElementById('cfg-warn').value = cfg.contextWarnPct;
    document.getElementById('cfg-crit').value = cfg.contextCritPct;
    document.getElementById('cfg-menubar-mode').value = cfg.menubarMode;
  }

  function renderAll(snap) {
    snapshot = snap;
    renderSummary(snap);
    renderActiveSession(snap);
    renderRollingBurn(snap);
    renderModels(snap);
    renderHeatmap(snap);
    renderSessions(snap);

    const t = new Date(snap.generatedAtMs).toLocaleTimeString();
    const s = snap.scanStats || {};
    document.getElementById('footer-meta').textContent =
      `更新于 ${t} · 已索引 ${s.totalFiles || 0} 个会话 (缓存命中 ${s.cachedCount || 0})`;
  }

  async function syncHostFocusIfChanged() {
    const hostId = String((window.sidecar && window.sidecar.conversationId) || '').trim();
    if (hostId && hostId !== lastHostConvId) {
      lastHostConvId = hostId;
      try {
        await api('/api/focus', { method: 'POST', body: { conversationId: hostId } });
      } catch {
        // non-fatal
      }
    }
  }

  async function refresh(manual = false) {
    try {
      await syncHostFocusIfChanged();
      const query = [];
      if (pinnedConvId) query.push(`conv=${encodeURIComponent(pinnedConvId)}`);
      if (manual) query.push('force=1');
      const qs = query.length ? `?${query.join('&')}` : '';
      const headers = {};
      if (token) headers['X-Sidecar-Token'] = token;
      if (!manual && lastSnapshotEtag) headers['If-None-Match'] = lastSnapshotEtag;
      const res = await fetch(`/api/snapshot${qs}`, { headers });
      if (res.status === 304) return;
      const snap = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || snap.ok === false) throw new Error(snap.error || `HTTP ${res.status}`);
      lastSnapshotEtag = res.headers.get('etag') || '';
      renderAll(snap);
      if (manual) showToast('数据已刷新');
    } catch (err) {
      showToast(`刷新失败: ${err.message}`);
    }
  }

  function bindEvents() {
    document.getElementById('session-select').addEventListener('change', (ev) => {
      pinnedConvId = ev.target.value;
      void api('/api/focus', { method: 'POST', body: { conversationId: pinnedConvId } }).catch(() => {});
      void refresh(false);
    });

    document.getElementById('btn-refresh').addEventListener('click', () => void refresh(true));

    document.getElementById('btn-currency').addEventListener('click', async () => {
      if (!snapshot) return;
      const next = snapshot.config.currency === 'CNY' ? 'USD' : 'CNY';
      try {
        await api('/api/config', { method: 'POST', body: { currency: next } });
        await refresh(false);
      } catch (err) {
        showToast(err.message);
      }
    });

    const drawer = document.getElementById('settings-drawer');
    document.getElementById('btn-settings').addEventListener('click', () => {
      if (snapshot) hydrateSettingsForm(snapshot.config);
      drawer.classList.toggle('hidden');
    });
    document.getElementById('btn-close-settings').addEventListener('click', () => {
      drawer.classList.add('hidden');
    });

    document.querySelectorAll('.chip[data-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('cfg-sub').value = btn.dataset.sub;
      });
    });

    document.getElementById('btn-save-settings').addEventListener('click', async () => {
      const patch = {
        subscriptionMonthlyUsd: Number(document.getElementById('cfg-sub').value),
        currency: document.getElementById('cfg-currency').value,
        cnyRate: Number(document.getElementById('cfg-cny-rate').value),
        budget5hUsd: Number(document.getElementById('cfg-budget5h').value),
        budget7dUsd: Number(document.getElementById('cfg-budget7d').value),
        contextWarnPct: Number(document.getElementById('cfg-warn').value),
        contextCritPct: Number(document.getElementById('cfg-crit').value),
        menubarMode: document.getElementById('cfg-menubar-mode').value,
      };
      try {
        await api('/api/config', { method: 'POST', body: patch });
        drawer.classList.add('hidden');
        showToast('配置已保存，菜单栏与看板同步生效');
        await refresh(false);
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    });

    document.querySelectorAll('.seg-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        modelRange = btn.dataset.range;
        document.querySelectorAll('.seg-tab').forEach((b) => b.classList.toggle('active', b === btn));
        if (snapshot) renderModels(snapshot);
      });
    });

    const exportBtn = document.getElementById('btn-export-csv');
    if (token) {
      exportBtn.href = `/api/export-csv?token=${encodeURIComponent(token)}`;
    }
  }

  bindEvents();
  if (lastHostConvId) {
    void api('/api/focus', { method: 'POST', body: { conversationId: lastHostConvId } }).catch(() => {});
  }
  void refresh(false);
  pollTimer = setInterval(() => {
    if (!document.hidden) void refresh(false);
  }, 8_000);
  window.addEventListener('beforeunload', () => clearInterval(pollTimer));
})();
