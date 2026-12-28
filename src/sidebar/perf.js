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
    // 任务管理器风格生成速度曲线
    tmWindowSec: (() => {
        const saved = Number(localStorage.getItem('llama-frontend-perf-tm-window'));
        return [30, 60, 120].includes(saved) ? saved : 60;
    })(),
    tmScaleMax: 40,
    lastDecodeTps: null,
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
    // 上轮纯解码平均速度：优先 timings.predicted_per_second（llama.cpp 原生），否则用 predicted_n / predicted_ms 折算
    const perSec = Number(timings.predicted_per_second);
    const predN = Number(timings.predicted_n);
    if (Number.isFinite(perSec) && perSec >= 0) {
        perfState.lastDecodeTps = perSec;
        renderTmLastSpeed();
    } else if (Number.isFinite(predN) && Number.isFinite(decodeMs) && decodeMs > 0) {
        perfState.lastDecodeTps = predN / (decodeMs / 1000);
        renderTmLastSpeed();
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

/* ===== 生成速度：Windows 任务管理器风格实时曲线 =====
 * 数据来源与「生成速度」卡片一致（/api/perf/metrics 的 tps 序列），额外在客户端保留最近 300s 点，
 * 使 2 分钟窗口也能完整回看；X 轴按真实时间戳映射并每 250ms 重绘，曲线平滑从右向左滚动。
 */
// 速度色带（按曲线在纵轴上的相对高度 0~1 取色）：深蓝 → 浅蓝 → 蓝绿 → 绿 → 黄绿 → 黄 → 橙
const TM_STOPS = [
    { r: 0.00, hex: '#1d4ed8', rgb: [29, 78, 216] },   // 深蓝
    { r: 0.15, hex: '#38bdf8', rgb: [56, 189, 248] },  // 浅蓝
    { r: 0.32, hex: '#14b8a6', rgb: [20, 184, 166] },  // 蓝绿
    { r: 0.48, hex: '#22c55e', rgb: [34, 197, 94] },   // 绿
    { r: 0.62, hex: '#a3e635', rgb: [163, 230, 53] },  // 黄绿
    { r: 0.76, hex: '#facc15', rgb: [250, 204, 21] },  // 黄
    { r: 0.88, hex: '#f97316', rgb: [249, 115, 22] },  // 橙
    { r: 1.00, hex: '#ea580c', rgb: [234, 88, 12] }    // 深橙（顶部封顶色）
];
const TM_KEEP_SEC = 600; // 客户端保留最近 10 分钟速度采样，切走几分钟回来仍能看满 2 分钟窗口
// 只桥接轮询抖动/单次超时级别的短空档（≤5s）。浏览器把后台标签页的定时器节流到 60s 甚至更久时，
// 中间确实没有采样点，强行连线会把两端旧值拉成一条并不存在的斜坡，因此超过阈值必须断开。
const TM_BRIDGE_MAX_GAP = 5;
// 段首/段尾与横轴的斜向衔接宽度（约一个采样间隔）：任务管理器式斜升/斜降，而不是垂直切落到横轴
const TM_EDGE_SLOPE_SEC = 0.5;

// 按相对高度插值出该点的颜色（用于右端亮点、孤立点与悬停高亮点）
function tmColorAtRatio(ratio) {
    const r = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
    for (let i = 1; i < TM_STOPS.length; i++) {
        const a = TM_STOPS[i - 1];
        const b = TM_STOPS[i];
        if (r <= b.r) {
            const k = (r - a.r) / (b.r - a.r || 1);
            const ch = a.rgb.map((v, idx) => Math.round(v + (b.rgb[idx] - v) * k));
            return `rgb(${ch[0]}, ${ch[1]}, ${ch[2]})`;
        }
    }
    const last = TM_STOPS[TM_STOPS.length - 1].rgb;
    return `rgb(${last[0]}, ${last[1]}, ${last[2]})`;
}

function tmLineGradient(ctx, top, bottom) {
    const grad = ctx.createLinearGradient(0, bottom, 0, top);
    for (const s of TM_STOPS) grad.addColorStop(s.r, s.hex);
    return grad;
}

function tmAreaGradient(ctx, top, bottom) {
    const grad = ctx.createLinearGradient(0, bottom, 0, top);
    for (const s of TM_STOPS) {
        // 半透但不至于看不见：底部 22% -> 顶部 50% 不透明度，随色带高度保持同色过渡
        const alpha = (0.22 + s.r * 0.28).toFixed(3);
        grad.addColorStop(s.r, `rgba(${s.rgb[0]}, ${s.rgb[1]}, ${s.rgb[2]}, ${alpha})`);
    }
    return grad;
}
const tmPoints = new Map(); // key: Math.round(t * 1000) -> { t, v }
let tmTimer = null;
let tmHoverT = null;
let tmPinnedT = null;       // 点击固定的十字准星（鼠标离开后仍保留；滚出时间窗自动清除）
let tmLastLayout = null;    // { left, right, top, bottom, width, tStart, win, yMax } 供悬停命中换算

function renderTmLastSpeed() {
    const el = $('perf-tm-last');
    if (el) el.textContent = Number.isFinite(perfState.lastDecodeTps) ? perfState.lastDecodeTps.toFixed(1) : '—';
}

// 清空曲线客户端采样缓存（例如需要重置曲线或测试确定性场景时）
export function resetPerfTmSamples() {
    tmPoints.clear();
    tmHoverT = null;
    tmPinnedT = null;
    drawPerfTmChart();
}

function tmNiceCeil(value) {
    if (!(value > 0)) return 20;
    // 取 4 的倍数：4 等分后的纵轴刻度值都是整数（如 0/12/24/36/48），坐标更干净
    return Math.ceil(Math.max(20, value) / 4) * 4;
}

// 坐标系配色（随深浅主题切换；浅底由 ctxIsLightTheme 判定后给卡片加 .is-light）
const TM_PALETTE = {
    dark: {
        axis: 'rgba(255, 255, 255, .20)',
        grid: 'rgba(255, 255, 255, .075)',
        subGrid: 'rgba(255, 255, 255, .035)',
        vGrid: 'rgba(255, 255, 255, .045)',
        tick: 'rgba(255, 255, 255, .30)',
        label: '#8b93a5',
        labelStrong: '#eaf3ff',
        crosshair: 'rgba(125, 211, 252, .55)',
        dotRing: 'rgba(9, 13, 20, .85)'
    },
    light: {
        axis: 'rgba(30, 55, 95, .26)',
        grid: 'rgba(30, 55, 95, .10)',
        subGrid: 'rgba(30, 55, 95, .05)',
        vGrid: 'rgba(30, 55, 95, .06)',
        tick: 'rgba(30, 55, 95, .34)',
        label: '#5a6a82',
        labelStrong: '#16233a',
        crosshair: 'rgba(37, 99, 170, .45)',
        dotRing: 'rgba(255, 255, 255, .9)'
    }
};

// 把 tmColorAtRatio 返回的 'rgb(r, g, b)' 补上透明度
function tmWithAlpha(rgbStr, a) {
    const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(rgbStr);
    return m ? `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${a})` : rgbStr;
}

function recordPerfTmPoints(data) {
    if (!Array.isArray(data)) return;
    for (const p of data) {
        if (!p || typeof p.t !== 'number' || typeof p.tps !== 'number') continue;
        const v = Number.isFinite(p.tps) ? Math.max(0, p.tps) : 0;
        tmPoints.set(Math.round(p.t * 1000), { t: p.t, v });
    }
    const cutoff = Date.now() / 1000 - TM_KEEP_SEC;
    for (const [key, p] of tmPoints) {
        if (p.t < cutoff) tmPoints.delete(key);
    }
}

function tmWindowStats(nowSec) {
    const win = perfState.tmWindowSec;
    const pts = [];
    for (const p of tmPoints.values()) {
        if (p.t >= nowSec - win && p.t <= nowSec + 1) pts.push(p);
    }
    if (!pts.length) return { cur: null, avg: null, peak: null };
    pts.sort((a, b) => a.t - b.t);
    let sum = 0;
    let peak = 0;
    for (const p of pts) { sum += p.v; if (p.v > peak) peak = p.v; }
    return { cur: pts[pts.length - 1].v, avg: sum / pts.length, peak };
}

export function drawPerfTmChart() {
    const canvas = $('perf-tm-canvas');
    const wrap = $('perf-tm-chart-wrap');
    if (!canvas || !wrap || !wrap.clientWidth) return;

    const cssW = wrap.clientWidth;
    const cssH = wrap.clientHeight || 168;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const left = 44;
    const right = cssW - 12;
    const top = 16;
    const bottom = cssH - 26;
    const plotW = Math.max(10, right - left);
    const plotH = Math.max(10, bottom - top);

    const nowSec = Date.now() / 1000;
    const win = perfState.tmWindowSec;
    const tStart = nowSec - win;

    // 窗口内采样点严格取 [tStart, nowSec]；若左边界 tStart 落在两个采样点之间，
    // 线性插值出唯一一个恰好位于 tStart 的锚点，避免多个窗外点被压到同一 x 上叠成竖条
    const allSorted = Array.from(tmPoints.values()).sort((a, b) => a.t - b.t);
    const pts = [];
    for (const p of allSorted) {
        if (p.t >= tStart && p.t <= nowSec) pts.push({ t: p.t, v: p.v });
    }
    if (allSorted.length) {
        const firstInside = allSorted.find(p => p.t >= tStart);
        if (firstInside && firstInside.t > tStart) {
            let prev = null;
            for (let i = allSorted.length - 1; i >= 0; i--) {
                if (allSorted[i].t < tStart) { prev = allSorted[i]; break; }
            }
            if (prev && firstInside.t - prev.t <= TM_BRIDGE_MAX_GAP) {
                const k = (tStart - prev.t) / (firstInside.t - prev.t || 1);
                pts.unshift({ t: tStart, v: prev.v + (firstInside.v - prev.v) * k });
            }
        }
    }

    const stats = tmWindowStats(nowSec);
    const curEl = $('perf-tm-cur');
    const avgEl = $('perf-tm-avg');
    const peakEl = $('perf-tm-peak');
    if (curEl) curEl.textContent = stats.cur != null ? stats.cur.toFixed(1) : '—';
    if (avgEl) avgEl.textContent = stats.avg != null ? stats.avg.toFixed(1) : '—';
    if (peakEl) peakEl.textContent = stats.peak != null ? stats.peak.toFixed(1) : '—';
    renderTmLastSpeed();

    // 自动纵轴上限：峰值留 10% 余量取整，上限只升快降慢（滞回），避免数字跳动导致曲线上下抖
    const needMax = tmNiceCeil(Math.max(20, (stats.peak || 0) * 1.1));
    if (needMax > perfState.tmScaleMax || needMax < perfState.tmScaleMax * 0.5) {
        perfState.tmScaleMax = needMax;
    }
    const yMax = perfState.tmScaleMax;

    // 坐标系：主/次网格分层、L 形轴线、刻度短线与等宽标签
    const light = ctxIsLightTheme();
    const pal = light ? TM_PALETTE.light : TM_PALETTE.dark;
    const cardEl = $('perf-tm-card');
    if (cardEl) cardEl.classList.toggle('is-light', light);

    ctx.lineWidth = 1;

    // 半格次网格（虚线）
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = pal.subGrid;
    for (let i = 0; i < 4; i++) {
        const y = Math.round(top + (plotH * (i + 0.5)) / 4) + 0.5;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
        ctx.stroke();
    }
    ctx.setLineDash([]);

    // 主网格（横向）
    ctx.strokeStyle = pal.grid;
    for (let i = 1; i < 4; i++) {
        const y = Math.round(top + (plotH * i) / 4) + 0.5;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
        ctx.stroke();
    }
    // 顶边参考线
    ctx.beginPath();
    ctx.moveTo(left, Math.round(top) + 0.5);
    ctx.lineTo(right, Math.round(top) + 0.5);
    ctx.stroke();

    // 纵向参考线
    ctx.strokeStyle = pal.vGrid;
    for (let i = 1; i < 6; i++) {
        const x = Math.round(left + (plotW * i) / 6) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
    }

    // L 形轴线（左轴 + 底轴）
    ctx.strokeStyle = pal.axis;
    ctx.beginPath();
    ctx.moveTo(left + 0.5, top - 2);
    ctx.lineTo(left + 0.5, bottom + 0.5);
    ctx.lineTo(right + 0.5, bottom + 0.5);
    ctx.stroke();

    // 刻度短线
    ctx.strokeStyle = pal.tick;
    for (let i = 0; i <= 4; i++) {
        const y = Math.round(top + (plotH * i) / 4) + 0.5;
        ctx.beginPath();
        ctx.moveTo(left - 4, y);
        ctx.lineTo(left, y);
        ctx.stroke();
    }
    for (let i = 1; i <= 6; i++) {
        const x = Math.round(left + (plotW * i) / 6) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, bottom);
        ctx.lineTo(x, bottom + 4);
        ctx.stroke();
    }

    // 纵轴刻度标签（等宽数字垂直居中）
    ctx.font = '9px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.fillStyle = pal.label;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
        const y = top + (plotH * i) / 4;
        const val = yMax * (1 - i / 4);
        ctx.fillText(Number.isInteger(val) ? String(val) : val.toFixed(1), left - 7, y + 0.5);
    }

    // 横轴时间标签（右端「现在」高亮）
    ctx.textBaseline = 'top';
    const xLabels = win === 30
        ? ['-30s', '-25s', '-20s', '-15s', '-10s', '-5s', '现在']
        : (win === 60 ? ['-60s', '-50s', '-40s', '-30s', '-20s', '-10s', '现在'] : ['-2分', '-100s', '-80s', '-60s', '-40s', '-20s', '现在']);
    const labelStride = plotW < 240 ? 2 : 1;
    for (let i = 0; i <= 6; i++) {
        if (i !== 0 && i !== 6 && i % labelStride !== 0) continue;
        ctx.fillStyle = i === 6 ? pal.labelStrong : pal.label;
        if (i === 0) {
            ctx.textAlign = 'left';
            ctx.fillText(xLabels[i], left, bottom + 9);
        } else if (i === 6) {
            ctx.textAlign = 'right';
            ctx.fillText(xLabels[i], right, bottom + 9);
        } else {
            ctx.textAlign = 'center';
            ctx.fillText(xLabels[i], left + (plotW * i) / 6, bottom + 9);
        }
    }

    if (!pts.length) {
        ctx.fillStyle = pal.label;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '11px sans-serif';
        ctx.fillText('正在采集生成速度…', left + plotW / 2, top + plotH / 2);
        tmLastLayout = { left, right, top, bottom, plotW, plotH, tStart, win, yMax, pts: [] };
        return;
    }

    const toX = t => left + ((t - tStart) / win) * plotW;
    const toY = v => bottom - (Math.min(yMax, Math.max(0, v)) / yMax) * plotH;

    // 曲线、面积与发光裁剪在图框内，防止边缘笔触溢出到刻度标签上
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top - 12, plotW, plotH + 12);
    ctx.clip();

    // 任务管理器式闭合面积 + 空闲不画贴底蓝线 + 短空档桥接：
    // 1) 相邻采样点间隔 ≤ TM_BRIDGE_MAX_GAP 才视为同一连续段并桥接（覆盖轮询抖动/单次超时），
    //    超过阈值的空档（切后台被浏览器节流、休眠、页面刚打开）直接断开，不拿旧值连出假斜坡；
    // 2) 非零点之间、非零点与相邻零点之间连线，但相邻两个零点之间不连线（空闲段依然干净）；
    // 3) 全 0 窗口整体不绘制。
    const segments = [];
    if (pts.some(p => p.v > 0)) {
        let seg = [];
        for (const p of pts) {
            if (seg.length && p.t - seg[seg.length - 1].t > TM_BRIDGE_MAX_GAP) {
                segments.push(seg);
                seg = [];
            }
            seg.push(p);
        }
        if (seg.length) segments.push(seg);
    }

    // 斜向衔接：段首非零时在前方补一个虚拟零点，段尾非零且已断流时在后方补一个虚拟零点，
    // 让曲线与面积从横轴斜着升起/斜着落回横轴，而不是垂直切落。
    // 段尾若是仍在推进的最新采样（距现在 ≤ 阈值）则不补，避免画出并不存在的下降趋势。
    // 虚拟零点只用于绘制，不进入 tmLastLayout.pts（悬停读数仍只对应真实采样）。
    const drawnSegments = segments.map(seg => {
        const out = seg.slice();
        const first = out[0];
        const last = out[out.length - 1];
        if (first.v > 0) out.unshift({ t: first.t - TM_EDGE_SLOPE_SEC, v: 0 });
        if (last.v > 0 && nowSec - last.t > TM_BRIDGE_MAX_GAP) out.push({ t: last.t + TM_EDGE_SLOPE_SEC, v: 0 });
        return out;
    });

    const fillGrad = tmAreaGradient(ctx, top, bottom);
    for (const s of drawnSegments) {
        if (s.length < 2 || !s.some(p => p.v > 0)) continue;
        ctx.beginPath();
        ctx.moveTo(toX(s[0].t), bottom);
        for (const p of s) ctx.lineTo(toX(p.t), toY(p.v));
        ctx.lineTo(toX(s[s.length - 1].t), bottom);
        ctx.closePath();
        ctx.fillStyle = fillGrad;
        ctx.fill();
    }

    ctx.strokeStyle = tmLineGradient(ctx, top, bottom);
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(56, 189, 248, 0.35)';
    ctx.shadowBlur = 5;
    ctx.beginPath();
    for (const s of drawnSegments) {
        if (s.length === 1) {
            const x = toX(s[0].t), y = toY(s[0].v);
            ctx.moveTo(x, y);
            ctx.lineTo(x + 0.01, y);
            continue;
        }
        for (let i = 0; i < s.length - 1; i++) {
            const a = s[i], b = s[i + 1];
            if (a.v <= 0 && b.v <= 0) continue; // 零点与零点之间不画贴底蓝线
            ctx.moveTo(toX(a.t), toY(a.v));
            ctx.lineTo(toX(b.t), toY(b.v));
        }
    }
    ctx.stroke();
    ctx.shadowBlur = 0;

    // 右端最新亮点：仅当前仍在非零生成且数据未中断时显示；外圈光晕 + 细描边
    const last = pts[pts.length - 1];
    if (last.v > 0 && nowSec - last.t <= TM_BRIDGE_MAX_GAP) {
        const lx = toX(last.t), ly = toY(last.v);
        const dotColor = tmColorAtRatio(last.v / yMax);
        ctx.beginPath();
        ctx.arc(lx, ly, 7, 0, Math.PI * 2);
        ctx.fillStyle = tmWithAlpha(dotColor, 0.2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(lx, ly, 4.6, 0, Math.PI * 2);
        ctx.strokeStyle = tmWithAlpha(dotColor, 0.55);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(lx, ly, 3, 0, Math.PI * 2);
        ctx.fillStyle = dotColor;
        ctx.shadowColor = dotColor;
        ctx.shadowBlur = 8;
        ctx.fill();
        ctx.shadowBlur = 0;
    }

    ctx.restore();

    // 十字准星：悬停优先（临时），鼠标离开后若已点击固定则继续显示固定的位置
    tmLastLayout = { left, right, top, bottom, plotW, plotH, tStart, win, yMax, pts };
    if (tmPinnedT != null && (tmPinnedT < tStart || tmPinnedT > nowSec)) tmPinnedT = null;
    const tip = $('perf-tm-tooltip');
    const hoverActive = tmHoverT != null && tmHoverT >= tStart && tmHoverT <= nowSec;
    const pinActive = tmPinnedT != null && tmPinnedT >= tStart && tmPinnedT <= nowSec;
    const activeT = hoverActive ? tmHoverT : (pinActive ? tmPinnedT : null);
    const isPinnedView = !hoverActive && pinActive;
    if (activeT != null) {
        let nearest = pts[0];
        let best = Math.abs(pts[0].t - activeT);
        for (const p of pts) {
            const d = Math.abs(p.t - activeT);
            if (d < best) { best = d; nearest = p; }
        }
        const hx = toX(nearest.t);
        const hy = toY(nearest.v);
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = pal.crosshair;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(hx) + 0.5, top);
        ctx.lineTo(Math.round(hx) + 0.5, bottom);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(left, Math.round(hy) + 0.5);
        ctx.lineTo(right, Math.round(hy) + 0.5);
        ctx.stroke();
        ctx.restore();
        const hoverColor = tmColorAtRatio(nearest.v / yMax);
        ctx.beginPath();
        ctx.arc(hx, hy, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = tmWithAlpha(hoverColor, 0.18);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(hx, hy, 3.4, 0, Math.PI * 2);
        ctx.fillStyle = hoverColor;
        ctx.fill();
        ctx.strokeStyle = pal.dotRing;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        if (isPinnedView) {
            // 已固定的点加一圈虚线小环，与临时悬停区分
            ctx.beginPath();
            ctx.arc(hx, hy, 9, 0, Math.PI * 2);
            ctx.setLineDash([2, 2]);
            ctx.strokeStyle = tmWithAlpha(hoverColor, 0.55);
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.setLineDash([]);
        }
        if (tip) {
            const ago = Math.max(0, nowSec - nearest.t);
            const prefix = isPinnedView ? '已固定 ' : '';
            tip.textContent = prefix + (ago < 0.6 ? '刚刚' : '-' + ago.toFixed(1) + 's') + ' · ' + nearest.v.toFixed(1) + ' tok/s';
            tip.classList.remove('hidden');
            const wrapW = wrap.clientWidth;
            const tipLeft = hx + 12 + 150 > wrapW ? hx - 158 : hx + 12;
            tip.style.left = Math.max(4, tipLeft) + 'px';
        }
    } else if (tip) {
        tip.classList.add('hidden');
    }
}

function initPerfTaskManagerCard() {
    const wrap = $('perf-tm-chart-wrap');
    const canvas = $('perf-tm-canvas');
    const btns = Array.from(document.querySelectorAll('.perf-tm-range-btn'));

    const syncBtns = () => {
        for (const b of btns) b.classList.toggle('active', Number(b.dataset.tmWindow) === perfState.tmWindowSec);
    };
    syncBtns();
    for (const b of btns) {
        b.addEventListener('click', () => {
            const w = Number(b.dataset.tmWindow);
            if (![30, 60, 120].includes(w)) return;
            perfState.tmWindowSec = w;
            try { localStorage.setItem('llama-frontend-perf-tm-window', String(w)); } catch { }
            syncBtns();
            drawPerfTmChart();
        });
    }

    if (wrap && canvas) {
        canvas.addEventListener('mousemove', e => {
            if (!tmLastLayout) return;
            const rect = canvas.getBoundingClientRect();
            const x = e.clientX - rect.left;
            if (x < tmLastLayout.left || x > tmLastLayout.right) { tmHoverT = null; drawPerfTmChart(); return; }
            tmHoverT = tmLastLayout.tStart + ((x - tmLastLayout.left) / tmLastLayout.plotW) * tmLastLayout.win;
            drawPerfTmChart();
        });
        canvas.addEventListener('mouseleave', () => {
            tmHoverT = null;
            drawPerfTmChart();
        });
        // 点击固定/取消固定十字准星：固定后鼠标离开仍保留，再次点击同一点（±6px）、点图表外或按 Esc 取消
        canvas.addEventListener('click', e => {
            if (!tmLastLayout) return;
            const rect = canvas.getBoundingClientRect();
            const x = e.clientX - rect.left;
            if (x < tmLastLayout.left || x > tmLastLayout.right) {
                if (tmPinnedT != null) { tmPinnedT = null; drawPerfTmChart(); }
                return;
            }
            const t = tmLastLayout.tStart + ((x - tmLastLayout.left) / tmLastLayout.plotW) * tmLastLayout.win;
            const pxPerSec = tmLastLayout.plotW / tmLastLayout.win;
            if (tmPinnedT != null && Math.abs(t - tmPinnedT) * pxPerSec <= 6) {
                tmPinnedT = null;
            } else {
                tmPinnedT = t;
            }
            drawPerfTmChart();
        });
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && tmPinnedT != null) {
                tmPinnedT = null;
                drawPerfTmChart();
            }
        });
        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(() => drawPerfTmChart());
            ro.observe(wrap);
        }
    }
    document.addEventListener('llama-theme-change', () => drawPerfTmChart());
    renderTmLastSpeed();
    drawPerfTmChart();
}

export function renderPerfData(data) {
    const latest = Array.isArray(data) && data.length ? data[data.length - 1] : null;
    if (!latest || typeof latest !== 'object') {
        renderPerfIdle('等待采集数据…');
        drawPerfTmChart();
        return;
    }
    recordPerfTmPoints(data);
    drawPerfTmChart();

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

/* ===== 上下文用量：立体玻璃圆环（外圈）+ 半透明液体玻璃球（内孔） =====
 * 外圈：SVG 圆管——8 类构成色填充「占窗口」弧段，叠圆柱高光脊线与管壁镜面反光；弧长 = 占窗口 %。
 * 内孔：蓝灰磨砂玻璃底（浅底主题自动换冰蓝），液体从下往上填充、高度 = 占窗口 %，凹井内阴影盖在液体上。
 * 浅/深主题不按固定主题名写死：读取 --text-1 亮度判断，挂到卡片 .is-light 上。
 */
const CTX_RING_R = 39.5;
const CTX_RING_CIRC = 2 * Math.PI * CTX_RING_R;
const CTX_TUBE_W = 15.5;
const CTX_SEG_W = 13.2;
const CTX_LIQUID_STOPS = [
    { p: 0,   rgb: [36, 226, 112] },
    { p: 20,  rgb: [74, 242, 98] },
    { p: 50,  rgb: [246, 186, 26] },
    { p: 78,  rgb: [255, 122, 18] },
    { p: 100, rgb: [234, 30, 22] }
];

function ctxMix(a, b, t) { return a.map((v, i) => Math.round(v + (b[i] - v) * t)); }
function ctxHexToRgb(h) { const n = parseInt(String(h).slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function ctxRgbStr(c) { return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')'; }
function ctxRgba(c, a) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }

function ctxLiquidRgb(pct) {
    const p = Math.min(100, Math.max(0, pct));
    for (let i = 1; i < CTX_LIQUID_STOPS.length; i++) {
        const a = CTX_LIQUID_STOPS[i - 1], b = CTX_LIQUID_STOPS[i];
        if (p <= b.p) return ctxMix(a.rgb, b.rgb, (p - a.p) / (b.p - a.p));
    }
    return CTX_LIQUID_STOPS[CTX_LIQUID_STOPS.length - 1].rgb;
}

function ctxIsLightTheme() {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--text-1').trim();
    const m = /^#([0-9a-f]{6})$/i.exec(raw) || /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(raw);
    if (!m) return false;
    const rgb = m[1].length === 6 ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)) : [Number(m[1]), Number(m[2]), Number(m[3])];
    return (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) < 140;
}

function ctxArcPath(cx, cy, r, a0, a1) {
    const rad = d => (d - 90) * Math.PI / 180;
    const x0 = cx + r * Math.cos(rad(a0)), y0 = cy + r * Math.sin(rad(a0));
    const x1 = cx + r * Math.cos(rad(a1)), y1 = cy + r * Math.sin(rad(a1));
    return `M ${x0.toFixed(3)} ${y0.toFixed(3)} A ${r} ${r} 0 ${(a1 - a0) > 180 ? 1 : 0} 1 ${x1.toFixed(3)} ${y1.toFixed(3)}`;
}

// 生成外圈玻璃管 SVG（defs + 图层），segments 为 [{ key, color, pct }]
function buildCtxGlassTubeMarkup(span, segments, isLight) {
    const R = CTX_RING_R;
    const CIRC = CTX_RING_CIRC;
    const W = CTX_TUBE_W;
    const spanLen = CIRC * Math.min(100, Math.max(0, span)) / 100;
    const startRotate = 'rotate(-90 50 50)';

    const g0 = isLight ? '#f7fbff' : '#5e6f8c';
    const g1 = isLight ? '#dde8f6' : '#3b485e';
    const g2 = isLight ? '#b7c9e0' : '#222b39';
    let defs = `<linearGradient id="ctx-glass-grad" x1="0" y1="0" x2="1" y2="1">` +
        `<stop offset="0" stop-color="${g0}"/><stop offset="0.48" stop-color="${g1}"/><stop offset="1" stop-color="${g2}"/></linearGradient>`;
    let body = '';

    body += `<circle cx="50" cy="51.2" r="${R}" fill="none" stroke="${isLight ? 'rgba(40,65,100,0.13)' : 'rgba(0,0,0,0.5)'}" stroke-width="${W + 1.5}"/>`;
    body += `<circle cx="50" cy="50" r="${R}" fill="none" stroke="url(#ctx-glass-grad)" stroke-width="${W}"/>`;
    body += `<circle cx="50" cy="50" r="${(R - W / 2 + 0.7).toFixed(2)}" fill="none" stroke="${isLight ? 'rgba(55,85,125,0.22)' : 'rgba(0,0,0,0.6)'}" stroke-width="1.5"/>`;
    body += `<circle cx="50" cy="50" r="${(R + W / 2 - 0.7).toFixed(2)}" fill="none" stroke="${isLight ? 'rgba(55,85,125,0.24)' : 'rgba(0,0,0,0.55)'}" stroke-width="1.4"/>`;

    if (spanLen > 0.05 && segments.length) {
        let acc = 0;
        const topWhite = isLight ? 0.18 : 0.45;
        const botShade = isLight ? 0.84 : 0.7;
        for (const part of segments) {
            const seg = spanLen * part.pct / 100;
            if (seg <= 0.05) { acc += seg; continue; }
            const c = ctxHexToRgb(part.color);
            const segHex = '#' + ctxMix(c, [255, 255, 255], isLight ? 0.03 : 0.08).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
            const gradId = `ctx-seg-${part.key}`;
            defs += `<linearGradient id="${gradId}" x1="0" y1="0" x2="0.2" y2="1">` +
                `<stop offset="0" stop-color="${ctxRgbStr(ctxMix(c, [255, 255, 255], topWhite))}"/>` +
                `<stop offset="0.5" stop-color="${segHex}"/>` +
                `<stop offset="1" stop-color="${ctxRgbStr(isLight ? c.map(v => Math.round(v * botShade)) : ctxMix(c, [0, 0, 0], 0.3))}"/></linearGradient>`;
            body += `<circle class="ctx-tube-seg" data-seg="${part.key}" cx="50" cy="50" r="${R}" fill="none" stroke="url(#${gradId})" stroke-width="${CTX_SEG_W}" stroke-dasharray="${seg.toFixed(3)} ${CIRC.toFixed(3)}" stroke-dashoffset="${(-acc).toFixed(3)}" transform="${startRotate}"/>`;
            acc += seg;
        }
        body += `<circle cx="50" cy="50" r="${R + 3.2}" fill="none" stroke="${isLight ? 'rgba(30,45,70,0.16)' : 'rgba(0,0,0,0.24)'}" stroke-width="2" stroke-dasharray="${spanLen.toFixed(2)} ${CIRC.toFixed(2)}" transform="${startRotate}"/>`;
        body += `<circle cx="50" cy="50" r="${R - 3.1}" fill="none" stroke="rgba(255,255,255,${isLight ? 0.5 : 0.55})" stroke-width="${isLight ? 1.3 : 1.5}" stroke-dasharray="${spanLen.toFixed(2)} ${CIRC.toFixed(2)}" stroke-linecap="round" transform="${startRotate}"/>`;
    }

    body += `<circle cx="50" cy="50" r="${(R - W / 2 + 0.6).toFixed(2)}" fill="none" stroke="rgba(255,255,255,${isLight ? 0.95 : 0.24})" stroke-width="0.9"/>`;
    body += `<circle cx="50" cy="50" r="${(R + W / 2 - 0.6).toFixed(2)}" fill="none" stroke="rgba(255,255,255,${isLight ? 0.95 : 0.28})" stroke-width="0.9"/>`;
    body += `<path d="${ctxArcPath(50, 50, R, -118, -30)}" fill="none" stroke="rgba(255,255,255,${isLight ? 0.62 : 0.38})" stroke-width="${isLight ? 1.4 : 2.4}" stroke-linecap="round"/>`;
    body += `<path d="${ctxArcPath(50, 50, R - 4.4, -112, -52)}" fill="none" stroke="rgba(255,255,255,${isLight ? 0.55 : 0.32})" stroke-width="1" stroke-linecap="round"/>`;
    body += `<path d="${ctxArcPath(50, 50, R + 3.8, 125, 162)}" fill="none" stroke="rgba(255,255,255,${isLight ? 0.65 : 0.14})" stroke-width="1.4" stroke-linecap="round"/>`;
    body += `<circle cx="50" cy="50" r="${(R - W / 2).toFixed(2)}" fill="none" stroke="${isLight ? 'rgba(55,85,125,0.2)' : 'rgba(0,0,0,0.3)'}" stroke-width="1.2"/>`;

    return `<defs>${defs}</defs>` + body;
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
    let dominantColor = '#b45bff';
    let span = 0;
    let segments = [];

    if (!hasCtx) {
        // 无构成数据时：外圈用紫色进度段，图例仍常驻 8 项并显示「—」
        dominantColor = '#b45bff';
        span = Number.isFinite(ratio) ? Math.min(100, Math.max(0, ratio)) : 0;
        if (span > 0) segments = [{ key: 'fallback', color: '#b45bff', pct: 100 }];
    } else {
        // 整圈 = 窗口 100%，只亮起「占窗口比例」那么多弧，这段弧内部按各类占比分色
        span = Number.isFinite(ratio) ? Math.min(100, Math.max(0, ratio)) : 100;
        let maxPct = -1;
        for (const part of PERF_CONTEXT_PARTS) {
            const pct = contextPartPct(ctx, part.key);
            if (pct == null) continue;
            if (part.key !== 'template' && pct > maxPct) { maxPct = pct; dominantColor = part.color; }
            segments.push({ key: part.key, color: part.color, pct });
        }
    }

    // 外圈玻璃管（按签名缓存，避免 500ms 内多次重绘时反复重建 SVG）
    const isLight = ctxIsLightTheme();
    card.classList.toggle('is-light', isLight);
    ring.style.setProperty('--ctx-glow', dominantColor);
    const svgKey = span.toFixed(2) + '|' + isLight + '|' + segments.map(s => s.key + ':' + s.pct.toFixed(2)).join(',');
    const dyn = $('perf-ctx-tube-dyn');
    if (dyn && dyn.dataset.sig !== svgKey) {
        dyn.dataset.sig = svgKey;
        dyn.innerHTML = buildCtxGlassTubeMarkup(span, segments, isLight);
    }
    ring.style.filter = isLight
        ? `drop-shadow(0 2px 4px rgba(35,60,95,.14)) drop-shadow(0 0 8px ${ctxRgba(ctxHexToRgb(dominantColor), 0.14)})`
        : `drop-shadow(0 3px 6px rgba(0,0,0,.4)) drop-shadow(0 0 9px ${ctxRgba(ctxHexToRgb(dominantColor), 0.22)})`;

    // 内孔液体玻璃球（高度 = 占窗口 %，颜色随占用率插值；无数据时高度 0 保持空玻璃井）
    const r = Number.isFinite(ratio) ? Math.min(100, Math.max(0, ratio)) : 0;
    const liquid = $('perf-ctx-liquid');
    const w1 = $('perf-ctx-wave-1');
    const w2 = $('perf-ctx-wave-2');
    const c = ctxLiquidRgb(r);
    const k = r / 100;
    const whiteTop = isLight ? (0.14 - 0.1 * k) : (0.22 - 0.16 * k);
    const whiteWave = 0.34 - 0.22 * k;
    const topC = ctxMix(c, [255, 255, 255], whiteTop);
    const botC = isLight ? c.map(v => Math.round(v * 0.86)) : ctxMix(c, [0, 0, 0], 0.12);
    if (liquid) {
        liquid.style.height = r + '%';
        liquid.style.background = 'linear-gradient(180deg, '
            + ctxRgba(topC, isLight ? 0.56 : 0.44) + ' 0%, '
            + ctxRgba(c, isLight ? 0.78 : 0.62) + ' 35%, '
            + ctxRgba(botC, isLight ? 0.88 : 0.72) + ' 100%)';
        liquid.style.opacity = r < 0.2 ? '0' : '1';
    }
    if (w1) w1.setAttribute('fill', ctxRgba(topC, isLight ? 0.72 : 0.55));
    if (w2) w2.setAttribute('fill', ctxRgba(ctxMix(c, [255, 230, 190], whiteWave), isLight ? 0.4 : 0.32));

    const holeEl = $('perf-ctx-ring-hole');
    if (holeEl) {
        if (!isLight) {
            holeEl.classList.remove('val-on-liquid', 'cap-on-liquid');
            ringValue.style.textShadow = '0 1px 3px rgba(0,0,0,.75), 0 0 6px rgba(0,0,0,.5), 0 0 10px ' + ctxRgba(c, 0.45);
        } else {
            ringValue.style.textShadow = '';
            const deepLiquid = r >= 76; // 进入橙/红深色液体区才换白字；绿/黄液体上深字更清晰
            holeEl.classList.toggle('val-on-liquid', deepLiquid);
            holeEl.classList.toggle('cap-on-liquid', deepLiquid);
        }
    }

    const rows = PERF_CONTEXT_PARTS.map(part => {
        const pct = contextPartPct(ctx, part.key);
        const row = document.createElement('div');
        row.className = 'perf-ctx-legend-row';
        const sw = document.createElement('span');
        sw.className = 'perf-ctx-swatch';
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

// 后台轻量采样：只在本次会话打开过性能面板后启用，切到其他标签/软件时仍以 1s 间隔
// 记录 /api/perf/metrics 里的 TPS 序列（不拉构成与预填充接口，也不操作隐藏 DOM），避免数据断层。
const PERF_BG_POLL_MS = 1000;
let bgTimer = null;
let bgToken = 0;
let everFullPerf = false;

async function fetchPerfBgSample(token) {
    try {
        const data = await perfFetchJson(PERF_API_BASE);
        if (token !== bgToken || perfState.running) return;
        if (Array.isArray(data) && data.length) {
            recordPerfTmPoints(data);
            const latest = data[data.length - 1];
            if (latest && typeof latest === 'object') perfState.latest = latest;
        }
    } catch {
        // 后台采样失败静默忽略，回到前台后全量轮询会恢复
    }
}

function stopPerfBgSampling() {
    bgToken++;
    if (bgTimer) {
        clearInterval(bgTimer);
        bgTimer = null;
    }
}

function startPerfBgSampling() {
    if (bgTimer || !everFullPerf || perfState.running) return;
    const token = ++bgToken;
    fetchPerfBgSample(token);
    bgTimer = setInterval(() => fetchPerfBgSample(token), PERF_BG_POLL_MS);
}

export function startPerfPolling() {
    stopPerfBgSampling();
    everFullPerf = true;
    if (perfState.running) return;
    perfState.running = true;
    perfState.runId++;
    drawPerfTmChart();
    if (!tmTimer) tmTimer = setInterval(() => { if (perfState.running) drawPerfTmChart(); }, 250);
    fetchPerfData();
}

export function stopPerfPolling() {
    stopPerfBgSampling();
    if (!perfState.running) {
        abortPerfRequests();
        return;
    }
    perfState.running = false;
    perfState.runId++;
    if (perfState.timer) {
        clearTimeout(perfState.timer);
        perfState.timer = null;
    }
    if (tmTimer) {
        clearInterval(tmTimer);
        tmTimer = null;
    }
    tmHoverT = null;
    // 中止在途请求，避免卡住的请求拖住后续轮询
    abortPerfRequests();
}

export function syncPerfPolling() {
    if (state.previewOpen && state.sidebarTab === 'perf' && !document.hidden) {
        startPerfPolling();
    } else {
        stopPerfPolling();
        startPerfBgSampling();
    }
}

export function initPerfMonitor() {
    ensureTurnTimeCardPlacement();
    renderTurnTimeCard();
    initPerfTaskManagerCard();
    renderPerfContextCard();
    document.addEventListener('llama-theme-change', () => {
        renderPerfContextCard();
        drawPerfTmChart();
    });
    document.addEventListener('visibilitychange', syncPerfPolling);
    syncPerfPolling();
}
