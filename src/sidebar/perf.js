import { API_BASE } from '../core/config.js';
import { $, els } from '../core/dom.js';
import { state } from '../core/store.js';

/* ===== 右侧边栏：性能监控（复用 data_collected_project 的采集接口） ===== */

export const PERF_API_BASE = (() => {
    const explicit = new URLSearchParams(location.search).get('perfApi') || window.LLAMA_PERF_API;
    if (explicit) return String(explicit).replace(/\/?$/, '/');
    // 采集器已合并进 8091 网关（同源），不再依赖独立的 8765 进程。
    // 默认走网关的 /api/perf/metrics；如需接外部采集器，用 ?perfApi= 覆盖。
    return (API_BASE ? API_BASE : '') + '/api/perf/metrics';
})();
export const PERF_POLL_MS = 500;
// llama.cpp /slots 代理（同源，走 8091 网关）；与 8765 采集器并列，互不依赖。
export const PERF_SLOTS_API = API_BASE ? API_BASE + '/api/perf/slots' : '/api/perf/slots';
export const PERF_CONTEXT_API = API_BASE ? API_BASE + '/api/perf/context' : '/api/perf/context';
// 上下文用量八类（高饱和高对比色板；相邻冷暖交替拉开色相，顺序即环图分段顺序）
export const PERF_CONTEXT_PARTS = [
    { key: 'skill',     name: '技能（工具定义）', color: '#4f7cff' },
    { key: 'expert',    name: '专家',             color: '#b45bff' },
    { key: 'system',    name: '系统提示词',       color: '#0ee08a' },
    { key: 'user',      name: '用户输入',         color: '#f5d90a' },
    { key: 'assistant', name: '模型正文',         color: '#ff6a00' },
    { key: 'reasoning', name: '模型思考',         color: '#00d4ff' },
    { key: 'toolLog',   name: '工具日志过程',     color: '#ff2a6d' },
    { key: 'template',  name: '模板开销',         color: '#64748b' }
];

// 8 个图例条目常驻显示：无快照数据或旧版快照缺某字段时，该项显示「—」而非清空图例或误显 0%。
function contextPartPct(ctx, key) {
    if (!ctx || !ctx.pct || !Object.prototype.hasOwnProperty.call(ctx.pct, key)) return null;
    const n = Number(ctx.pct[key]);
    return Number.isFinite(n) ? Math.max(0, n) : null;
}
export const PERF_METRIC_DEFS = {
    busy:      { label: '繁忙槽位',   unit: '个',     digits: 0, pair: 'slots' },
    slots:     { label: '槽位总数',   unit: '个',     digits: 0 },
    tps:       { label: '生成速度',   unit: 'tok/s',  digits: 1 },
    gen_total: { label: '本轮生成量', unit: 'tok',    digits: 0 },
    gpu_used:  { label: '显存占用',   unit: 'GiB',    scale: 1 / 1024, digits: 2, pair: 'gpu_total' },
    gpu_total: { label: '显存总量',   unit: 'GiB',    scale: 1 / 1024, digits: 2 },
};
export const PERF_COLORS = [
    '#4f7cff', '#f5d90a', '#0ee08a', '#ff2a6d',
    '#b45bff', '#ff6a00', '#00d4ff', '#ec4899',
    '#6366f1', '#84cc16', '#e879f9', '#22d3ee',
];
export const PERF_MIN_CAP = 64;
export const PERF_UP_AT = 0.9;
export const PERF_DOWN_AT = 0.25;

export const perfState = {
    running: false,
    timer: null,
    runId: 0,
    signature: '',
    order: [],
    cards: {},
    cap: {},
    colorMap: {},
    latest: null,
    // 预填充耗时（事件驱动，来自聊天响应 timings.prompt_ms，非轮询）
    prefillMs: null,
    prefillAt: 0,
    // 本轮总计耗时（timings.prompt_ms + timings.predicted_ms，纯推理耗时）
    turnTotalMs: null,
    turnPrefillMs: null,
    turnDecodeMs: null,
    turnTimeAt: 0,
    // /slots 轮询数据（预填充进度 + KV 占比）
    slots: null,
    slotsOk: false,
    slotsStale: false, // 本轮请求失败、仍显示上次成功快照
    // 上下文用量构成（最近一次请求的 7 类精确占比）
    context: null,
    // 上下文窗口占用率（来自 /slots 的 n_prompt_tokens / n_ctx）
    windowRatio: null,
};

// 从聊天响应末帧的 timings 捕获预填充耗时，写入状态并即时刷新对应卡片。
export function perfCaptureTimings(timings) {
    if (!timings || typeof timings !== 'object') return;
    const ms = Number(timings.prompt_ms);
    const decodeMs = Number(timings.predicted_ms);
    let changed = false;
    if (Number.isFinite(ms)) {
        perfState.prefillMs = ms;
        perfState.prefillAt = Date.now();
        changed = true;
    }
    if (Number.isFinite(ms) || Number.isFinite(decodeMs)) {
        const p = Number.isFinite(ms) ? ms : 0;
        const d = Number.isFinite(decodeMs) ? decodeMs : 0;
        perfState.turnTotalMs = p + d;
        perfState.turnPrefillMs = Number.isFinite(ms) ? ms : null;
        perfState.turnDecodeMs = Number.isFinite(decodeMs) ? decodeMs : null;
        perfState.turnTimeAt = Date.now();
        changed = true;
    }
    if (changed) renderPerfExtras();
}

// 本轮总计耗时卡片（固定卡片，渲染时放到「繁忙槽位」正下方）
let turnTimeCard = null;
function getTurnTimeCard() {
    if (turnTimeCard) return turnTimeCard;
    const el = document.createElement('div');
    el.className = 'perf-card perf-extra-card';
    el.id = 'perf-turn-time-card';
    el.style.setProperty('--c', '#00d4ff');

    const head = document.createElement('div');
    head.className = 'perf-card-head';
    const dot = document.createElement('span');
    dot.className = 'perf-dot';
    const nameEl = document.createElement('span');
    nameEl.className = 'perf-name';
    nameEl.textContent = '本轮总计耗时';
    const keyEl = document.createElement('span');
    keyEl.className = 'perf-key';
    keyEl.textContent = 'total_ms';
    head.append(dot, nameEl, keyEl);

    const valueRow = document.createElement('div');
    valueRow.className = 'perf-value-row';
    const value = document.createElement('span');
    value.className = 'perf-value';
    value.id = 'perf-turn-time-value';
    value.textContent = '—';
    const unit = document.createElement('span');
    unit.className = 'perf-unit';
    unit.textContent = 'ms';
    valueRow.append(value, unit);

    const sub = document.createElement('div');
    sub.className = 'perf-sub';
    sub.id = 'perf-turn-time-sub';
    sub.textContent = '等待一次生成完成…';

    el.append(head, valueRow, sub);
    turnTimeCard = { el, value, unit, sub };
    return turnTimeCard;
}

function ensureTurnTimeCardPlacement() {
    if (!els.perfGrid) return;
    const card = getTurnTimeCard().el;
    const busyCard = perfState.cards && perfState.cards.busy ? perfState.cards.busy.el : null;
    if (busyCard) {
        if (card.previousElementSibling !== busyCard || card.parentNode !== busyCard.parentNode) busyCard.after(card);
    } else if (card.parentNode !== els.perfGrid) {
        els.perfGrid.prepend(card);
    }
}

function fmtDur(ms) {
    if (!Number.isFinite(ms)) return '—';
    return ms >= 1000 ? (ms / 1000).toFixed(2) + 's' : Math.round(ms) + 'ms';
}

function renderTurnTimeCard() {
    const card = turnTimeCard || (els.perfGrid ? getTurnTimeCard() : null);
    if (!card) return;
    const total = perfState.turnTotalMs;
    if (Number.isFinite(total)) {
        card.value.textContent = total >= 1000 ? (total / 1000).toFixed(2) : Math.round(total).toFixed(0);
        card.unit.textContent = total >= 1000 ? 's' : 'ms';
        const age = perfState.turnTimeAt ? Math.round((Date.now() - perfState.turnTimeAt) / 1000) : 0;
        const ageText = age < 1 ? '刚刚' : age + 's 前';
        const parts = [];
        if (Number.isFinite(perfState.turnPrefillMs) || Number.isFinite(perfState.turnDecodeMs)) {
            parts.push('预填充 ' + fmtDur(perfState.turnPrefillMs) + ' + 解码 ' + fmtDur(perfState.turnDecodeMs));
        }
        parts.push(ageText);
        card.sub.textContent = parts.join(' · ');
    } else {
        card.value.textContent = '—';
        card.unit.textContent = 'ms';
        card.sub.textContent = '等待一次生成完成…';
    }
}

export function perfFmt(value, digits) {
    if (value == null || Number.isNaN(value)) return '—';
    return Number(value).toFixed(digits);
}

export function perfPairKeyOf(name) {
    const def = PERF_METRIC_DEFS[name] || {};
    if (def.pair) return def.pair;
    if (name.endsWith('_used')) return name.replace('_used', '_total');
    return null;
}

export function perfResolveMax(name) {
    const def = PERF_METRIC_DEFS[name] || {};
    if (def.max) return def.max;
    const pk = perfPairKeyOf(name);
    const value = pk && perfState.latest ? perfState.latest[pk] : null;
    return (typeof value === 'number' && value > 0) ? value : null;
}

export function perfAdjustCap(name, value) {
    if (!(value > 0)) return;
    if (!(name in perfState.cap)) {
        perfState.cap[name] = Math.max(PERF_MIN_CAP, Math.ceil(value * 1.5));
        return;
    }
    if (value > perfState.cap[name] * PERF_UP_AT) {
        while (value > perfState.cap[name] * PERF_UP_AT) perfState.cap[name] *= 2;
    } else if (perfState.cap[name] > PERF_MIN_CAP && value < perfState.cap[name] * PERF_DOWN_AT) {
        perfState.cap[name] = Math.max(PERF_MIN_CAP, perfState.cap[name] / 2);
    }
}

export function buildPerfCard(name) {
    const def = PERF_METRIC_DEFS[name] || {};
    const el = document.createElement('div');
    el.className = 'perf-card';
    el.style.setProperty('--c', perfState.colorMap[name] || PERF_COLORS[0]);

    const head = document.createElement('div');
    head.className = 'perf-card-head';
    const dot = document.createElement('span');
    dot.className = 'perf-dot';
    const nameEl = document.createElement('span');
    nameEl.className = 'perf-name';
    nameEl.textContent = def.label || name;
    const keyEl = document.createElement('span');
    keyEl.className = 'perf-key';
    keyEl.textContent = name;
    head.appendChild(dot);
    head.appendChild(nameEl);
    head.appendChild(keyEl);

    const valueRow = document.createElement('div');
    valueRow.className = 'perf-value-row';
    const value = document.createElement('span');
    value.className = 'perf-value';
    value.textContent = '—';
    const unit = document.createElement('span');
    unit.className = 'perf-unit';
    unit.textContent = def.unit || '';
    const pct = document.createElement('span');
    pct.className = 'perf-pct';
    pct.textContent = '—';
    valueRow.appendChild(value);
    valueRow.appendChild(unit);
    valueRow.appendChild(pct);

    const bar = document.createElement('div');
    bar.className = 'perf-bar';
    const fill = document.createElement('div');
    fill.className = 'perf-bar-fill';
    bar.appendChild(fill);

    const sub = document.createElement('div');
    sub.className = 'perf-sub';
    sub.textContent = '等待数据…';

    el.appendChild(head);
    el.appendChild(valueRow);
    el.appendChild(bar);
    el.appendChild(sub);

    return { el, value, pct, fill, sub };
}

export function setPerfStatus(kind, text) {
    if (els.perfStatus) {
        els.perfStatus.classList.toggle('ok', kind === 'ok');
        els.perfStatus.classList.toggle('bad', kind === 'bad');
    }
    if (els.perfStatusText) els.perfStatusText.textContent = text;
}

export function renderPerfOffline() {
    setPerfStatus('bad', '未连接到采集器 (' + PERF_API_BASE.replace(/\/$/, '') + ')');
}

export function renderPerfIdle(text) {
    setPerfStatus('', text);
}

export function renderPerfData(data) {
    const latest = Array.isArray(data) && data.length ? data[data.length - 1] : null;
    if (!latest || typeof latest !== 'object') {
        renderPerfIdle('等待采集数据…');
        return;
    }

    perfState.latest = latest;
    setPerfStatus('ok', '采集中');
    if (els.perfMeta) {
        const parts = ['数据点 ' + data.length];
        if (data.length > 1) {
            const dt = latest.t - data[data.length - 2].t;
            if (dt > 0) parts.push('间隔 ' + dt.toFixed(2) + 's');
        }
        if (typeof latest.t === 'number') {
            parts.push('更新于 ' + new Date(latest.t * 1000).toLocaleTimeString('zh-CN'));
        }
        els.perfMeta.textContent = parts.join(' · ');
    }

    const names = [];
    const errors = [];
    for (const key of Object.keys(latest)) {
        if (key === 't') continue;
        if (typeof latest[key] === 'number') names.push(key);
        else if (latest[key] != null) errors.push([key, latest[key]]);
    }

    const consumed = new Set();
    for (const name of names) {
        const pk = perfPairKeyOf(name);
        if (pk && names.includes(pk)) consumed.add(pk);
    }
    const visible = names.filter(name => !consumed.has(name));

    const sig = visible.join('|');
    if (sig !== perfState.signature) {
        perfState.signature = sig;
        perfState.order = visible;
        perfState.cards = {};
        if (els.perfGrid) els.perfGrid.innerHTML = '';
        visible.forEach((name, index) => {
            if (!perfState.colorMap[name]) {
                perfState.colorMap[name] = PERF_COLORS[index % PERF_COLORS.length];
            }
            const card = buildPerfCard(name);
            perfState.cards[name] = card;
            if (els.perfGrid) els.perfGrid.appendChild(card.el);
        });
    }
    ensureTurnTimeCardPlacement();
    renderTurnTimeCard();

    for (const name of visible) {
        const card = perfState.cards[name];
        if (!card) continue;
        const def = PERF_METRIC_DEFS[name] || {};
        const raw = latest[name];
        if (typeof raw !== 'number' || Number.isNaN(raw)) {
            card.el.classList.add('is-error');
            card.value.textContent = '—';
            card.pct.textContent = '—';
            card.fill.style.width = '0%';
            card.sub.textContent = '采集失败';
            continue;
        }
        card.el.classList.remove('is-error');

        const scale = def.scale || 1;
        const digits = def.digits != null
            ? def.digits
            : (scale !== 1 ? 2 : (Math.abs(raw) >= 100 ? 0 : 1));
        card.value.textContent = perfFmt(raw * scale, digits);

        let max = perfResolveMax(name);
        if (max == null) {
            perfAdjustCap(name, raw);
            max = perfState.cap[name] || PERF_MIN_CAP;
        }
        const ratio = max > 0 ? Math.min(1, Math.max(0, raw / max)) : 0;
        card.fill.style.width = (ratio * 100).toFixed(1) + '%';
        card.pct.textContent = Math.round(ratio * 100) + '%';
        if (perfResolveMax(name) != null) {
            const realMax = perfResolveMax(name);
            card.sub.textContent = perfFmt(raw * scale, digits) + ' / '
                + perfFmt(realMax * scale, digits) + ' ' + (def.unit || '');
        } else {
            card.sub.textContent = '动态刻度 0 – ' + perfFmt(max, 0);
        }
    }

    if (els.perfErrors) {
        els.perfErrors.innerHTML = '';
        for (const [key, value] of errors) {
            const chip = document.createElement('div');
            chip.className = 'perf-err-chip';
            chip.textContent = '⚠ ' + key + ': ' + value;
            els.perfErrors.appendChild(chip);
        }
    }
}

// 性能轮询专用 fetch：每个请求 6s 超时（大于网关 /slots 的 5s 上游超时），
// 并登记在 perfInflight 里，停止轮询时统一 abort。
const PERF_FETCH_TIMEOUT_MS = 6000;
const perfInflight = new Set();

function abortPerfRequests() {
    for (const controller of perfInflight) {
        try { controller.abort(); } catch { }
    }
    perfInflight.clear();
}

async function perfFetchJson(url) {
    const controller = new AbortController();
    perfInflight.add(controller);
    const timer = setTimeout(() => controller.abort(), PERF_FETCH_TIMEOUT_MS);
    try {
        const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
    } finally {
        clearTimeout(timer);
        perfInflight.delete(controller);
    }
}

export async function fetchPerfSlots(runId = perfState.runId) {
    try {
        const data = await perfFetchJson(PERF_SLOTS_API);
        if (!perfState.running || runId !== perfState.runId) return;
        const slot = Array.isArray(data) && data.length ? data[0] : (data && typeof data === 'object' ? data : null);
        perfState.slots = slot;
        perfState.slotsOk = true;
        perfState.slotsStale = false;
    } catch {
        // 切离标签主动 abort 时不标记为陈旧数据，避免切回时闪出误报
        if (!perfState.running || runId !== perfState.runId) return;
        // 模型高负载时 /slots 可能超时；保留上次成功的快照，不让 KV/预填充卡片闪成「—」
        perfState.slotsStale = !!perfState.slots;
        perfState.slotsOk = false;
    }
    // slots 一到位就立即刷新引擎指标卡片，不再被 metrics 那一路阻塞
    renderPerfExtras();
}

export async function fetchPerfContext(runId = perfState.runId) {
    try {
        const data = await perfFetchJson(PERF_CONTEXT_API);
        if (!perfState.running || runId !== perfState.runId) return;
        perfState.context = (data && data.ok && data.pct) ? data : null;
    } catch {
        if (!perfState.running || runId !== perfState.runId) return;
        // 保留上次成功快照，避免繁忙时卡片闪没
    }
    renderPerfExtras();
}

function renderPerfContextCard(staleNote = '') {
    const card = $('perf-ctx-card');
    const ring = $('perf-ctx-ring');
    const ringValue = $('perf-ctx-ring-value');
    const legend = $('perf-ctx-legend');
    const sub = $('perf-ctx-sub');
    if (!card || !ring || !ringValue || !legend || !sub) return;

    // 环心显示「占窗口百分比」（来自 /slots）
    const ratio = perfState.windowRatio;
    ringValue.textContent = Number.isFinite(ratio) ? ratio.toFixed(1) + '%' : '—';

    const ctx = perfState.context;
    const hasCtx = !!(ctx && ctx.pct);
    let dominantColor = '#4f7cff';
    if (!hasCtx) {
        // 无构成数据时：环显示窗口占用进度（紫色），图例仍常驻 8 项并显示「—」
        dominantColor = '#b45bff';
        ring.style.background = Number.isFinite(ratio)
            ? `conic-gradient(#b45bff ${(ratio * 3.6).toFixed(2)}deg, var(--w-08) 0deg)`
            : 'var(--w-08)';
    } else {
        // 整圈 = 窗口 100%，只亮起「占窗口比例」那么多弧，这段弧内部按各类占比分色。
        // ratio 缺失（如空闲槽位未返回 n_prompt_tokens）时退化为整圈 100% 展示构成配色。
        const span = Number.isFinite(ratio) ? Math.min(100, Math.max(0, ratio)) : 100;
        let acc = 0;
        const stops = [];
        let maxPct = -1;
        for (const part of PERF_CONTEXT_PARTS) {
            const pct = contextPartPct(ctx, part.key);
            if (pct == null) continue;
            if (part.key !== 'template' && pct > maxPct) { maxPct = pct; dominantColor = part.color; }
            const seg = span * pct / 100;
            const start = acc;
            const end = Math.min(span, acc + seg);
            if (end > start) stops.push(`${part.color} ${start.toFixed(2)}% ${end.toFixed(2)}%`);
            acc = end;
        }
        ring.style.background = stops.length
            ? `conic-gradient(${stops.join(', ')}, var(--w-08) ${span.toFixed(2)}% 100%)`
            : 'var(--w-08)';
    }
    // 环外柔光跟随占比最大的一类颜色（CSS 3D 层叠加，不改动态色段本身）
    ring.style.setProperty('--ctx-glow', dominantColor);

    const rows = PERF_CONTEXT_PARTS.map(part => {
        const pct = contextPartPct(ctx, part.key);
        const row = document.createElement('div');
        row.className = 'perf-ctx-legend-row';
        const sw = document.createElement('span');
        sw.className = 'perf-ctx-swatch';
        sw.style.background = part.color;
        sw.style.setProperty('--c', part.color);
        const name = document.createElement('span');
        name.className = 'perf-ctx-name';
        name.textContent = part.name;
        const val = document.createElement('span');
        val.className = 'perf-ctx-pct';
        val.textContent = pct != null ? pct.toFixed(1) + '%' : '—';
        row.append(sw, name, val);
        return row;
    });
    legend.replaceChildren(...rows);
    if (hasCtx) {
        sub.textContent = (Number.isFinite(ratio) ? '占窗口 ' + ratio.toFixed(1) + '%' + staleNote + ' · ' : '')
            + (ctx.exactTotal ? '精确分词' : '近似') + '共 ' + (ctx.total || 0).toLocaleString('zh-CN') + ' tok'
            + (ctx.at ? ' · ' + new Date(ctx.at).toLocaleTimeString('zh-CN', { hour12: false }) : '');
    } else {
        sub.textContent = (Number.isFinite(ratio) ? '上下文窗口已占用 ' + ratio.toFixed(1) + '%' + staleNote : '等待 /slots 数据…')
            + ' · 等待一次生成完成…';
    }
}

export function renderPerfExtras() {
    ensureTurnTimeCardPlacement();
    renderTurnTimeCard();
    // 1) 预填充耗时（事件驱动，来自聊天响应 timings.prompt_ms）
    const timeCard = $('perf-prefill-time-card');
    const timeValue = $('perf-prefill-time-value');
    const timeSub = $('perf-prefill-time-sub');
    if (timeCard && timeValue && timeSub) {
        if (Number.isFinite(perfState.prefillMs)) {
            const ms = perfState.prefillMs;
            timeValue.textContent = ms >= 1000 ? (ms / 1000).toFixed(2) : ms.toFixed(0);
            const unitEl = timeValue.parentElement.querySelector('.perf-unit');
            if (unitEl) unitEl.textContent = ms >= 1000 ? 's' : 'ms';
            const age = perfState.prefillAt ? Math.round((Date.now() - perfState.prefillAt) / 1000) : 0;
            timeSub.textContent = '最近一次生成 · ' + (age < 1 ? '刚刚' : age + 's 前');
            timeCard.classList.remove('is-error');
        } else {
            timeValue.textContent = '—';
            const unitEl = timeValue.parentElement.querySelector('.perf-unit');
            if (unitEl) unitEl.textContent = 'ms';
            timeSub.textContent = '等待一次生成完成…';
        }
    }

    // 2) 预填充进度（来自 /slots）
    // n_prompt_tokens_processed 只统计"本次实际重算"的 token；命中 KV 前缀缓存的
    // token（n_prompt_tokens_cache）无需重算、已就绪，必须一并计入进度，否则
    // 缓存命中率高时进度会长期卡在极低值（如 4/7150），与实际已开始 decode 矛盾。
    const progCard = $('perf-prefill-progress-card');
    const progValue = $('perf-prefill-progress-value');
    const progFill = $('perf-prefill-progress-fill');
    const progSub = $('perf-prefill-progress-sub');
    // 即使本轮请求失败也沿用上次成功的快照，仅加「上次数据」标注，避免卡片闪成「—」
    const slot = perfState.slots;
    const staleNote = perfState.slotsStale ? ' · 上次数据' : '';
    if (progCard && progValue && progFill && progSub) {
        const total = slot ? Number(slot.n_prompt_tokens) : NaN;
        const processed = slot ? Number(slot.n_prompt_tokens_processed) : NaN;
        const cached = slot ? Number(slot.n_prompt_tokens_cache) : NaN;
        const processedOk = Number.isFinite(processed) ? processed : 0;
        const cachedOk = Number.isFinite(cached) ? cached : 0;
        if (Number.isFinite(total) && total > 0 && (Number.isFinite(processed) || Number.isFinite(cached))) {
            const done = Math.min(total, processedOk + cachedOk);
            const pct = Math.min(100, Math.max(0, (done / total) * 100));
            progValue.textContent = pct.toFixed(1);
            progFill.style.width = pct.toFixed(1) + '%';
            progSub.textContent = '缓存 ' + Math.round(cachedOk) + ' + 计算 ' + Math.round(processedOk)
                + ' / ' + Math.round(total) + ' tok'
                + (slot.is_processing ? ' · 处理中' : ' · 空闲') + staleNote;
            progCard.classList.remove('is-error');
        } else {
            progValue.textContent = '—';
            progFill.style.width = '0%';
            progSub.textContent = (perfState.slotsOk || perfState.slotsStale) ? '本轮无待处理 prompt' : '/slots 不可用';
        }
    }

    // 3) 合并卡片：占窗口百分比写入环心，构成写进环与图例
    const kvUsed = $('perf-kv-used');
    const kvTotal = $('perf-kv-total');
    const kvState = $('perf-kv-state');
    const nCtx = slot ? Number(slot.n_ctx) : NaN;
    const rawUsed = slot && slot.n_prompt_tokens != null ? Number(slot.n_prompt_tokens) : NaN;
    // llama.cpp 空闲槽位省略 n_prompt_tokens：回退到最近一次实测的 prompt 总量（无则用 0），
    // 避免「已用 / 总量 / 状态」和环心全部闪成「—」。
    const fallbackUsed = perfState.context && Number.isFinite(Number(perfState.context.total))
        ? Number(perfState.context.total)
        : 0;
    const nUsed = Number.isFinite(rawUsed) ? rawUsed : fallbackUsed;
    if (Number.isFinite(nCtx) && nCtx > 0 && slot) {
        perfState.windowRatio = Math.min(100, Math.max(0, (nUsed / nCtx) * 100));
        if (kvUsed) kvUsed.textContent = Math.round(nUsed).toLocaleString('zh-CN') + ' tok';
        if (kvTotal) kvTotal.textContent = Math.round(nCtx).toLocaleString('zh-CN') + ' tok';
        if (kvState) kvState.textContent = slot.is_processing ? '处理中' : '空闲';
    } else {
        perfState.windowRatio = null;
        if (kvUsed) kvUsed.textContent = '—';
        if (kvTotal) kvTotal.textContent = '—';
        if (kvState) kvState.textContent = '—';
    }
    renderPerfContextCard(staleNote);
}

export async function fetchPerfData() {
    if (!perfState.running) return;
    const runId = perfState.runId;
    // 8765 采集器与 8080 /slots（经 8091 同源代理）互不依赖，任意一个失败不影响另一个。
    await Promise.all([
        (async () => {
            try {
                const data = await perfFetchJson(PERF_API_BASE);
                if (!perfState.running || runId !== perfState.runId) return;
                renderPerfData(data);
            } catch {
                if (!perfState.running || runId !== perfState.runId) return;
                renderPerfOffline();
            }
        })(),
        fetchPerfSlots(runId),
        fetchPerfContext(runId)
    ]);
    if (!perfState.running || runId !== perfState.runId) return;
    renderPerfExtras();
    if (perfState.running && runId === perfState.runId) {
        perfState.timer = setTimeout(fetchPerfData, PERF_POLL_MS);
    }
}

export function startPerfPolling() {
    if (perfState.running) return;
    perfState.running = true;
    perfState.runId++;
    fetchPerfData();
}

export function stopPerfPolling() {
    if (!perfState.running) return;
    perfState.running = false;
    perfState.runId++;
    if (perfState.timer) {
        clearTimeout(perfState.timer);
        perfState.timer = null;
    }
    // 中止在途请求，避免卡住的请求拖住后续轮询
    abortPerfRequests();
}

export function syncPerfPolling() {
    if (state.previewOpen && state.sidebarTab === 'perf' && !document.hidden) {
        startPerfPolling();
    } else {
        stopPerfPolling();
    }
}

export function initPerfMonitor() {
    ensureTurnTimeCardPlacement();
    renderTurnTimeCard();
    document.addEventListener('visibilitychange', syncPerfPolling);
    syncPerfPolling();
}
