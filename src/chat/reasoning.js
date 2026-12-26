import { followIfAtBottom, scrollParentForRich } from './rich-text.js';
import { stripToolRefs } from '../core/utils.js';

/* ===== 助手 reasoning：流式收集、折叠展示局部日志 ===== */

export const MAX_REASONING_CHARS = 200000;
export const reasoningTimers = new WeakMap();
export const reasoningLastAt = new WeakMap();
export const reasoningDirty = new WeakMap();

const TOOL_LINE_RE = /\*\*\[(执行终端命令|读取文件|写入文件|本机开发环境)\]\*\*/;
const OUTPUT_LINE_RE = /^(line |\(无输出\)|\[错误\]|.*\[TRUNCATED)/;
// 轮次标记 **[第 N 轮]** 只是给 toolParser 分组用的内部标记，不展示给用户，也不计入日志行数
const ROUND_MARKER_RE = /^\*\*\[第\s*\d+\s*轮\]\*\*$/;

export function stripRoundMarkers(text) {
    return String(text || '')
        .replace(/^\s*\*\*\[第\s*\d+\s*轮\]\*\*\s*$/gm, '')
        .replace(/^\n+/, '');
}

function reasoningInterval(length) {
    if (length > 30000) return 300;
    if (length > 5000) return 150;
    return 60;
}

export { stripToolRefs } from '../core/utils.js';

export function appendReasoning(assistantMessage, chunk) {
    if (!chunk) return;
    if (typeof assistantMessage.reasoning !== 'string') assistantMessage.reasoning = '';
    const room = MAX_REASONING_CHARS - assistantMessage.reasoning.length;
    if (room <= 0) return;
    assistantMessage.reasoning += chunk.slice(0, room);
}

function formatReasoningSummary(counts) {
    if (!counts.lineCount) return '暂无日志';
    if (counts.toolCount) return counts.toolCount + ' 个工具 · ' + (counts.outputCount || counts.lineCount) + ' 行日志';
    return counts.lineCount + ' 行日志';
}

export function summarizeReasoning(raw) {
    const text = typeof raw === 'string' ? raw : '';
    if (!text) return '暂无日志';
    const counts = { lineCount: 0, toolCount: 0, outputCount: 0 };
    let start = 0;
    while (start <= text.length) {
        const end = text.indexOf('\n', start);
        const line = (end === -1 ? text.slice(start) : text.slice(start, end)).trim();
        if (line && !ROUND_MARKER_RE.test(line)) {
            counts.lineCount++;
            if (TOOL_LINE_RE.test(line)) counts.toolCount++;
            if (OUTPUT_LINE_RE.test(line)) counts.outputCount++;
        }
        if (end === -1) break;
        start = end + 1;
    }
    return formatReasoningSummary(counts);
}

// 增量统计（流式刷新时用）：reasoning 只追加不修改，所以只扫描新增的完整行并累计；
// 末尾尚未换行的残行每次重新计算、不写回缓存。避免每 60ms 对最长 20 万字符全文 split/map。
const reasoningSummaryCache = new WeakMap(); // message -> { consumed, lineCount, toolCount, outputCount }

export function summarizeMessageReasoning(message) {
    const text = message && typeof message.reasoning === 'string' ? message.reasoning : '';
    if (!text) return '暂无日志';
    let cache = reasoningSummaryCache.get(message);
    if (!cache || cache.consumed > text.length) {
        cache = { consumed: 0, lineCount: 0, toolCount: 0, outputCount: 0 };
        reasoningSummaryCache.set(message, cache);
    }
    let newline = text.indexOf('\n', cache.consumed);
    while (newline !== -1) {
        const line = text.slice(cache.consumed, newline).trim();
        if (line && !ROUND_MARKER_RE.test(line)) {
            cache.lineCount++;
            if (TOOL_LINE_RE.test(line)) cache.toolCount++;
            if (OUTPUT_LINE_RE.test(line)) cache.outputCount++;
        }
        cache.consumed = newline + 1;
        newline = text.indexOf('\n', cache.consumed);
    }
    const counts = { lineCount: cache.lineCount, toolCount: cache.toolCount, outputCount: cache.outputCount };
    const tail = text.slice(cache.consumed).trim();
    if (tail && !ROUND_MARKER_RE.test(tail)) {
        counts.lineCount++;
        if (TOOL_LINE_RE.test(tail)) counts.toolCount++;
        if (OUTPUT_LINE_RE.test(tail)) counts.outputCount++;
    }
    return formatReasoningSummary(counts);
}

export function buildReasoningPanel(message, streaming = false) {
    const details = document.createElement('details');
    details.className = 'reasoning-panel' + (streaming ? ' is-active' : '');
    // 执行过程默认折叠，不因流式生成而自动展开；用户需要时再手动点开。
    details.open = false;

    const summary = document.createElement('summary');
    summary.className = 'reasoning-summary';
    const title = document.createElement('span');
    title.className = 'reasoning-summary-title';
    title.textContent = streaming ? '执行过程 · 进行中' : '执行过程';
    const meta = document.createElement('span');
    meta.className = 'reasoning-summary-meta';
    meta.textContent = summarizeMessageReasoning(message);
    summary.appendChild(title);
    summary.appendChild(meta);

    const pre = document.createElement('pre');
    pre.className = 'reasoning-body';
    pre.textContent = stripToolRefs(stripRoundMarkers(message.reasoning || ''));

    details.appendChild(summary);
    details.appendChild(pre);
    details.addEventListener('toggle', () => {
        if (details.open && reasoningDirty.get(details)) {
            reasoningDirty.delete(details);
            const msg = details._reasoningMessage || message;
            pre.textContent = stripToolRefs(stripRoundMarkers(msg.reasoning || ''));
        }
    });
    details._reasoningMessage = message;
    return details;
}

export function updateReasoningPanel(panel, message) {
    if (!panel) return;
    panel._reasoningMessage = message;
    const body = panel.querySelector('.reasoning-body');
    const meta = panel.querySelector('.reasoning-summary-meta');
    if (body) {
        if (panel.open) {
            reasoningDirty.delete(panel);
            // 面板内部滚动也用智能跟随：用户贴着底部时随新日志滚到底，
            // 向上翻看历史时不打断（用 reasoning-body 自身的 atBottom 判断）。
            followIfAtBottom(body, () => { body.textContent = stripToolRefs(stripRoundMarkers(message.reasoning || '')); });
        } else {
            // 折叠状态下跳过昂贵的 stripToolRefs + textContent 重写，展开时再按需同步。
            reasoningDirty.set(panel, true);
        }
    }
    if (meta) meta.textContent = summarizeMessageReasoning(message);
}

export function scheduleReasoningRender(panel, message) {
    if (!panel) return;
    panel._reasoningMessage = message;
    if (reasoningTimers.get(panel)) return;
    const len = typeof message.reasoning === 'string' ? message.reasoning.length : 0;
    const now = performance.now();
    const lastAt = reasoningLastAt.get(panel) || 0;
    const wait = Math.max(0, reasoningInterval(len) - (now - lastAt));
    reasoningTimers.set(panel, setTimeout(() => {
        reasoningTimers.delete(panel);
        if (!panel.isConnected) return;
        reasoningLastAt.set(panel, performance.now());
        const scrollEl = scrollParentForRich(panel);
        followIfAtBottom(scrollEl, () => updateReasoningPanel(panel, message));
    }, wait));
}

export function ensureStreamingReasoningPanel(body, message) {
    let panel = body.querySelector('.reasoning-panel');
    if (!panel) {
        panel = buildReasoningPanel(message, true);
        body.insertBefore(panel, body.firstChild);
    }
    return panel;
}
