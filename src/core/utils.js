export function makeId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}


import { CHAT_GENERAL_HERO_GREETINGS, WORK_GENERAL_HERO_GREETINGS, TIME_HERO_GREETINGS } from './config.js';

export function relativeTime(timestamp) {
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || ts <= 0) return '';
    const diff = Date.now() - ts;
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return Math.floor(diff / 60_000) + '分钟前';
    if (diff < 86_400_000) return Math.floor(diff / 3_600_000) + '小时前';
    return new Date(ts).toLocaleDateString('zh-CN');
}


export function formatFileSize(bytes) {
    if (typeof bytes !== 'number' || bytes < 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

export function formatFileTime(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}


export function escapeHtmlText(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}


export async function copyTextToClipboard(text, button) {
    if (!text) return;
    let copied = false;
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            copied = true;
        }
    } catch { }
    if (!copied) {
        const temp = document.createElement('textarea');
        temp.value = text;
        temp.style.position = 'fixed';
        temp.style.opacity = '0';
        document.body.appendChild(temp);
        temp.select();
        try { copied = document.execCommand('copy'); } catch { }
        temp.remove();
    }
    if (button && copied) {
        const oldTitle = button.title;
        const oldLabel = button.querySelector('.msg-action-label');
        const oldText = oldLabel ? oldLabel.textContent : '';
        button.title = '已复制';
        if (oldLabel) oldLabel.textContent = '已复制';
        setTimeout(() => {
            button.title = oldTitle;
            if (oldLabel) oldLabel.textContent = oldText;
        }, 1200);
    }
}


export function formatBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
}


// 显示执行过程 / 正文时去掉内部的 tool-ref 标记（它只用于点击定位，不对用户可见）
export function stripToolRefs(text) {
    return String(text || '').replace(/⟦tool-ref:[^⟧]*⟧/g, '');
}

// ===== 正文工具标记（> ⚙️ 工具名 · 摘要 ⟦tool-ref:ID⟧）的真伪判定 =====
// 真实工具标记由后端写入正文，从引入该格式起就必带 ⟦tool-ref:ID⟧，且对应右侧一条工具调用日志。
// 模型偶尔会仿写 `> ⚙️ 工具名 · 摘要` 却没真的调用工具（无 ref、无工具日志），属于"假工具调用"，
// 展示时应整行去掉标记，不显示工具标签。
const TOOL_MARKER_LINE_RE = /^\s*>\s*⚙/;
const TOOL_REF_RE = /⟦tool-ref:[^⟧]+⟧/;

// 返回一个按行判定函数：'text' 普通行 / 'real' 真实工具标记 / 'fake' 伪造工具标记。
// 判据唯一：带 ⟦tool-ref:ID⟧ 才认作真实标记。即使同一条消息里既有真工具又有假标记也不会误判。
export function createToolMarkerGate() {
    return line => {
        const s = String(line || '');
        if (!TOOL_MARKER_LINE_RE.test(s)) return 'text';
        return TOOL_REF_RE.test(s) ? 'real' : 'fake';
    };
}

// 移除正文工具标记行。
// onlyFake=false：全部移除（发给模型的历史，避免模型看到并仿写该格式）；
// onlyFake=true：只移除伪造的（展示、复制、导出）。
export function stripToolMarkerLines(text, onlyFake = false) {
    const gate = createToolMarkerGate();
    const lines = String(text || '').split('\n');
    const kept = lines.filter(line => {
        const kind = gate(line);
        if (kind === 'text') return true;
        return onlyFake && kind === 'real';
    });
    return kept.join('\n').replace(/\n{3,}/g, '\n\n');
}

// 剥离正文里残留的 <think>…</think> 思考段（兜底：流式阶段由 think-stream 分流，
// 这里处理历史消息、复制、发给模型的历史内容等非流式路径）。
// 三种形态都覆盖：成对标签、只有结尾 </think>（开标签被预填在提示词里）、未闭合 <think>。
// 跳过围栏代码块与行内代码，避免正文讨论 `</think>` 字面量时误删前半段回答。
export function stripThinkBlocks(text) {
    const src = String(text || '');
    if (!/<\/?think\b/i.test(src)) return src;
    // 先把代码块/行内代码替换为占位符，只对非代码区域做思考段剥离
    const protectedBlocks = [];
    let masked = src.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)|`[^`\n]+`/g, match => {
        const token = '\uE000CODE_' + protectedBlocks.length + '\uE001';
        protectedBlocks.push(match);
        return token;
    });
    if (!/<\/?think\b/i.test(masked)) return src;
    masked = masked.replace(/<think\b[^>]*>[\s\S]*?<\/think\s*>/gi, '');
    masked = masked.replace(/^[\s\S]*?<\/think\s*>/i, '');
    masked = masked.replace(/<think\b[^>]*>[\s\S]*$/i, '');
    const restored = masked.replace(/\uE000CODE_(\d+)\uE001/g, (_, idx) => protectedBlocks[Number(idx)] ?? '');
    return restored.replace(/^\s+/, '');
}

// 用户消息的发送时间戳：年月日时分秒 + 星期，格式与后端注入给模型的系统时间一致
// （例如 2026-12-24 10:12:02 星期四）。用于气泡上方展示，也随消息发给后端作为注入时间。
const WEEKDAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
export function formatSystemTime(date = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
        + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
        + ' ' + WEEKDAY_NAMES[date.getDay()];
}

// 按本机小时划分时段（与 formatSystemTime 一致使用本地 getHours，覆盖完整 24 小时无重叠）：
// 早晨 6..10、中午 11..13、下午 14..17、晚上 18..22、深夜 23..5
export function getTimeOfDayPeriod(date = new Date()) {
    const hour = date.getHours();
    if (hour >= 6 && hour < 11) return 'morning';
    if (hour >= 11 && hour < 14) return 'noon';
    if (hour >= 14 && hour < 18) return 'afternoon';
    if (hour >= 18 && hour < 23) return 'evening';
    return 'night';
}

// 抽一句欢迎语：5 句当前模式通用 + 当前真实时段 1 句专属（共 6 句）。
// 时段专属两种模式通用；非时段通用聊天/工作互不交叉。excludeText 用于切换模式时避免抽到同一句。
export function pickHeroGreeting(mode = 'work', date = new Date(), excludeText = '') {
    const general = mode === 'chat' ? CHAT_GENERAL_HERO_GREETINGS : WORK_GENERAL_HERO_GREETINGS;
    const timeGreeting = TIME_HERO_GREETINGS[getTimeOfDayPeriod(date)];
    const pool = timeGreeting ? [...general, timeGreeting] : [...general];
    const candidates = pool.filter(text => text !== excludeText);
    const finalPool = candidates.length ? candidates : pool;
    return finalPool[Math.floor(Math.random() * finalPool.length)];
}
