import { getActiveConversation } from '../chat/conversations.js';
import { els } from '../core/dom.js';
import { saveToolLogs, state } from '../core/store.js';
import { makeId } from '../core/utils.js';
import { setFilePreviewOpen } from './files.js';
import { emit, on } from '../core/events.js';

/* ===== 工具调用日志：只记录模型发起的工具输入，按对话持久化 =====
 * 主界面正文里的 `> ⚙️ 工具名 · 摘要 ⟦tool-ref:ID⟧` 标签与这里的边栏条目共用 tool-ref 作为唯一主键：
 *   1) 解析 reasoning 得到的日志带 ref + msgId + round；
 *   2) 渲染前用正文标签做一次对齐：有日志的条目回填显示名/摘要与消息归属；
 *      正文有标签但 reasoning 没输出日志的"静默工具"（如 memory_index / drafts_info）
 *      只在主界面标签显示，不进边栏，点击时也不会错配高亮；
 *   3) 分组按「消息 id + 轮次」，再给所有有日志的轮次分配全局连续的 displayRound。
 *   4) 边栏视觉为时间线 + 轻卡片（.tl-*），同时保留 .tool-log-* 语义类名，兼容定位与高亮逻辑。
 */

const TOOL_HEAD_RE = /\*\*\[(执行终端命令|读取文件|写入文件|联网搜索|读取网页|本机开发环境)\]\*\*/;
const TOOL_LABEL_TO_KEY = {
    '执行终端命令': 'run_command',
    '读取文件': 'read_file',
    '写入文件': 'write_file',
    '联网搜索': 'web_search',
    '读取网页': 'web_fetch',
    '本机开发环境': 'get_dev_env'
};
const TOOL_DISPLAY_NAME = { get_dev_env: '本机开发环境' };

// 工具类型 → 中文名 / 色相 / 线性图标路径（图标为静态可信 SVG，不接受外部输入）
const TOOL_META = {
    run_command: {
        name: '终端命令', hue: 'blue',
        icon: '<path d="M4 17l6-5-6-5"/><path d="M12 19h8"/>'
    },
    read_file: {
        name: '读取文件', hue: 'green',
        icon: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'
    },
    write_file: {
        name: '写入文件', hue: 'amber',
        icon: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 14h6M9 17h4"/>'
    },
    web_search: {
        name: '联网搜索', hue: 'purple',
        icon: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'
    },
    web_fetch: {
        name: '读取网页', hue: 'pink',
        icon: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/>'
    },
    get_dev_env: {
        name: '本机开发环境', hue: 'cyan',
        icon: '<rect x="5" y="5" width="14" height="14" rx="2.5"/><path d="M9 9.5h6M9 13h4"/>'
    }
};
const DEFAULT_TOOL_META = { name: '工具调用', hue: 'blue', icon: TOOL_META.run_command.icon };

function toolMeta(tool) {
    return TOOL_META[tool] || DEFAULT_TOOL_META;
}

function makeToolIcon(paths) {
    const ico = document.createElement('span');
    ico.className = 'tl-ico';
    ico.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" '
        + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
    return ico;
}

// 解析正文工具标签行：`> ⚙️ 工具名[ · 摘要] ⟦tool-ref:ID⟧`；无 ref 的仿写标记返回 null
export function parseToolHintLine(line) {
    const s = String(line || '');
    if (!/^\s*>\s*⚙/.test(s)) return null;
    const refMatch = s.match(/⟦tool-ref:([^⟧]+)⟧/);
    if (!refMatch) return null;
    const body = s
        .replace(/^\s*>\s*/, '')
        .replace(/⟦tool-ref:[^⟧]*⟧/g, '')
        .replace(/^\s*⚙\uFE0F?\s*/, '')
        .trim();
    const sep = body.indexOf('·');
    const label = (sep >= 0 ? body.slice(0, sep) : body).trim();
    const summary = sep >= 0 ? body.slice(sep + 1).trim() : '';
    const tool = TOOL_LABEL_TO_KEY[label] || (/^[A-Za-z0-9_]+$/.test(label) ? label : 'tool');
    return { ref: refMatch[1], label: label || tool, summary, tool };
}

// 按消息顺序收集整段对话里所有真实工具标签（带 ref）
export function collectMessageToolHints(conv) {
    const hints = [];
    const msgs = conv && Array.isArray(conv.messages) ? conv.messages : [];
    msgs.forEach((m, msgIndex) => {
        if (!m || m.role !== 'assistant' || typeof m.content !== 'string') return;
        let order = 0;
        for (const line of m.content.split('\n')) {
            const hint = parseToolHintLine(line);
            if (!hint) continue;
            hints.push({ ...hint, msgId: m.id || null, msgIndex, order: order++ });
        }
    });
    return hints;
}

// 把持久化的日志组与当前对话正文标签对齐，返回规范化后的组列表：
// [{ msgId, msgIndex, round, items: [{ ..., msgId, order, label, summary, silent? }] }]
export function normalizeToolLogs(conv, rawGroups) {
    const rawItems = [];
    for (const g of Array.isArray(rawGroups) ? rawGroups : []) {
        if (!g || !Array.isArray(g.items)) continue;
        for (const it of g.items) {
            if (!it) continue;
            // 轮次记在组对象上（条目本身不带 round）：这里必须回填到条目上，
            // 否则对齐到正文标签后 round 会丢失、所有工具被推断成第 1 轮
            const round = Number.isFinite(it.round) ? it.round : (Number.isFinite(g.round) ? g.round : 1);
            rawItems.push({
                ...it,
                round,
                _origRound: round,
                _origIndex: rawItems.length
            });
        }
    }

    // 同一 ref 只保留一条（解析器重试/重复推送去重）
    const byRef = new Map();
    const unique = [];
    for (const it of rawItems) {
        if (it.ref) {
            if (byRef.has(it.ref)) continue;
            byRef.set(it.ref, it);
        }
        unique.push(it);
    }

    const msgs = conv && Array.isArray(conv.messages) ? conv.messages : [];
    const msgIndexById = new Map();
    msgs.forEach((m, i) => { if (m && m.id) msgIndexById.set(m.id, i); });
    const hints = collectMessageToolHints(conv);

    const used = new Set();
    const items = [];

    // 1) 正文标签只用来回填显示信息与顺序；没有日志的标签（如 memory_index / drafts_info）
    //    只在主界面标签里显示，不进边栏（边栏只收录 reasoning 里真正输出了日志的工具）
    for (const h of hints) {
        const log = byRef.get(h.ref);
        if (!log) continue;
        used.add(log);
        log.msgId = h.msgId || log.msgId || null;
        log.order = h.order;
        log.label = h.label;
        log.summary = h.summary;
        if (!log.tool || log.tool === 'tool') log.tool = h.tool;
        items.push(log);
    }

    // 2) 正文没有标签的日志（旧消息、或后端多输出的工具）保留，按消息归属归位
    for (const it of unique) {
        if (used.has(it)) continue;
        it.order = null;
        it.round = it._origRound;
        if (!it.msgId || !msgIndexById.has(it.msgId)) it.msgId = null;
        items.push(it);
    }

    // 3) 按消息归组；组内先按正文标签顺序排，无 order 的按原解析顺序排在后面
    const buckets = new Map();
    for (const it of items) {
        const key = it.msgId && msgIndexById.has(it.msgId) ? it.msgId : '__legacy__';
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(it);
    }

    const groups = [];
    for (const [key, list] of buckets) {
        const msgIndex = key === '__legacy__' ? -1 : msgIndexById.get(key);
        list.sort((a, b) => {
            const ao = a.order != null ? a.order : 1e6 + a._origIndex;
            const bo = b.order != null ? b.order : 1e6 + b._origIndex;
            return ao - bo;
        });
        // 兜底：极旧数据若条目缺少轮次，用同消息内相邻日志的轮次补齐
        for (let i = 0; i < list.length; i++) {
            if (Number.isFinite(list[i].round)) continue;
            let round = null;
            for (let p = i - 1; p >= 0; p--) {
                if (Number.isFinite(list[p].round)) { round = list[p].round; break; }
            }
            if (round == null) {
                for (let n = i + 1; n < list.length; n++) {
                    if (Number.isFinite(list[n].round)) { round = list[n].round; break; }
                }
            }
            list[i].round = round == null ? 1 : round;
        }
        const roundMap = new Map();
        for (const it of list) {
            const r = Number.isFinite(it.round) ? it.round : 1;
            if (!roundMap.has(r)) roundMap.set(r, []);
            roundMap.get(r).push(it);
        }
        for (const [round, roundItems] of [...roundMap.entries()].sort((a, b) => a[0] - b[0])) {
            groups.push({ msgId: key === '__legacy__' ? null : key, msgIndex, round, items: roundItems });
        }
    }
    groups.sort((a, b) => (a.msgIndex - b.msgIndex) || (a.round - b.round));
    // 全局连续轮次（显示口径）：后端每条消息的轮次都从 1 重新计数，
    // 边栏按消息顺序把所有有日志的轮次接续编号，新消息的轮次才会接着旧消息继续排
    let seq = 0;
    for (const g of groups) g.displayRound = ++seq;
    return groups;
}

function renderHighlightedToolInput(el, toolName, rawText) {
    const text = String(rawText || '');
    if (toolName === 'run_command') {
        const ps = document.createElement('span');
        ps.className = 'tl-ps';
        ps.textContent = 'PS> ';
        el.appendChild(ps);
    }
    // 把 Prism 输出追加到已有前缀之后，避免 innerHTML 覆盖 PS> 标记
    const appendHighlight = (html, lang) => {
        const wrap = document.createElement('span');
        wrap.innerHTML = html;
        while (wrap.firstChild) el.appendChild(wrap.firstChild);
        el.classList.add('is-highlighted');
        return;
    };
    if (toolName === 'run_command' && window.Prism && window.Prism.languages && window.Prism.languages.powershell) {
        try {
            appendHighlight(window.Prism.highlight(text, window.Prism.languages.powershell, 'powershell'), 'powershell');
            return;
        } catch { }
    }
    const trimmed = text.trim();
    if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && window.Prism && window.Prism.languages && window.Prism.languages.json) {
        try {
            appendHighlight(window.Prism.highlight(text, window.Prism.languages.json, 'json'), 'json');
            return;
        } catch { }
    }
    if ((toolName === 'read_file' || toolName === 'write_file') && text) {
        const lastSep = Math.max(text.lastIndexOf('\\'), text.lastIndexOf('/'));
        if (lastSep >= 0) {
            const dir = document.createElement('span');
            dir.className = 'tl-path-dir tool-path-dir';
            dir.textContent = text.slice(0, lastSep + 1);
            const file = document.createElement('span');
            file.className = 'tl-path-file tool-path-file';
            file.textContent = text.slice(lastSep + 1);
            el.appendChild(dir);
            el.appendChild(file);
            return;
        }
    }
    el.appendChild(document.createTextNode(text));
}

export function renderToolLogs(forceBottom = false) {
    const panel = els.toolLogPanel;
    if (!panel) return;
    const conv = getActiveConversation();
    const convId = conv ? conv.id : null;
    const raw = convId && Array.isArray(state.toolLogs[convId]) ? state.toolLogs[convId] : [];
    const groups = normalizeToolLogs(conv, raw);
    const nearBottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 40;

    panel.innerHTML = '';

    // 面板头部：标题 + 轮次/工具总数
    const top = document.createElement('div');
    top.className = 'tl-panel-top';
    const title = document.createElement('span');
    title.className = 'tl-panel-title';
    title.textContent = '工具调用';
    const meta = document.createElement('span');
    meta.className = 'tl-panel-meta';
    const totalTools = groups.reduce((n, g) => n + (g.items ? g.items.length : 0), 0);
    meta.textContent = groups.length ? groups.length + ' 轮 · ' + totalTools + ' 个工具' : '暂无调用';
    top.appendChild(title);
    top.appendChild(meta);
    panel.appendChild(top);

    if (!groups.length) {
        const empty = document.createElement('div');
        empty.className = 'tl-empty tool-log-empty';
        empty.innerHTML = '<div class="tl-empty-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            + 'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
            + '<path d="M4 17l6-5-6-5"/><path d="M12 19h8"/></svg></div>'
            + '<div class="tl-empty-title">还没有工具调用</div>'
            + '<div class="tl-empty-sub">模型调用工具时，命令与文件操作会按轮次显示在这里。</div>';
        panel.appendChild(empty);
        return;
    }

    const list = document.createElement('div');
    list.className = 'tl-panel';
    const expandable = [];
    const visible = panel.offsetParent !== null;

    groups.forEach(group => {
        const items = Array.isArray(group.items) ? group.items : [];
        if (!items.length) return;
        const firstMeta = toolMeta(items[0].tool);

        // 时间线一轮：左侧轨道 + 彩色节点，右侧小号轮次标签与工具卡片
        const roundBlock = document.createElement('section');
        roundBlock.className = 'tl-round tool-log-round tl-hue-' + firstMeta.hue;
        const rail = document.createElement('div');
        rail.className = 'tl-rail';
        const node = document.createElement('span');
        node.className = 'tl-node';
        rail.appendChild(node);

        const body = document.createElement('div');
        body.className = 'tl-round-body';
        const head = document.createElement('div');
        head.className = 'tl-round-head';
        const chip = document.createElement('span');
        chip.className = 'tl-round-chip tool-log-round-head';
        chip.textContent = '第 ' + (group.displayRound || group.round || 1) + ' 轮';
        const count = document.createElement('span');
        count.className = 'tl-round-count';
        count.textContent = items.length + ' 个工具';
        const line = document.createElement('span');
        line.className = 'tl-round-line';
        head.appendChild(chip);
        head.appendChild(count);
        head.appendChild(line);
        body.appendChild(head);

        const itemsEl = document.createElement('div');
        itemsEl.className = 'tl-items';

        // 这一轮里的每条工具调用（编号组内从 1 开始）
        items.forEach((log, index) => {
            const toolName = log.tool || 'tool';
            const info = toolMeta(toolName);
            const rawInput = String(log.input || '');
            const lines = rawInput ? rawInput.split('\n').length : 0;
            const summary = log.summary || (toolName === 'get_dev_env'
                ? '读取 README.md'
                : (rawInput.split('\n')[0] || (log.cwd && log.cwd !== '.' ? '目录：' + log.cwd : '')));

            const item = document.createElement('article');
            item.className = 'tl-item tool-log-item tl-hue-' + info.hue;
            item.dataset.tool = toolName;
            if (log.ref) item.dataset.toolRef = log.ref;
            if (group.msgId) item.dataset.msgId = group.msgId;
            if (log.order != null) item.dataset.order = String(log.order);

            const itemHead = document.createElement('header');
            itemHead.className = 'tl-item-head tool-log-head';
            itemHead.appendChild(makeToolIcon(info.icon));
            const name = document.createElement('span');
            name.className = 'tl-name tool-log-tool';
            name.textContent = info.name;
            const sum = document.createElement('span');
            sum.className = 'tl-summary';
            sum.textContent = summary;
            sum.title = summary + (log.cwd && log.cwd !== '.' ? ' · 目录：' + log.cwd : '');
            const idx = document.createElement('span');
            idx.className = 'tl-idx';
            idx.textContent = '#' + (index + 1);
            itemHead.appendChild(name);
            itemHead.appendChild(sum);
            itemHead.appendChild(idx);
            item.appendChild(itemHead);

            if (rawInput) {
                const input = document.createElement('pre');
                input.className = 'tl-input tool-log-input';
                if (toolName !== 'run_command' && !rawInput.includes('\n')) input.classList.add('is-path');
                renderHighlightedToolInput(input, toolName, rawInput);
                item.appendChild(input);
                if (toolName === 'run_command' || rawInput.includes('\n')) {
                    expandable.push({ item, input, lines });
                }
            }
            itemsEl.appendChild(item);
        });

        body.appendChild(itemsEl);
        roundBlock.appendChild(rail);
        roundBlock.appendChild(body);
        list.appendChild(roundBlock);
    });

    panel.appendChild(list);

    // 多行输入默认限高并显示渐变遮罩；超出高度才出现「展开全部 N 行」
    for (const { item, input, lines } of expandable) {
        const overflow = visible ? (input.scrollHeight > input.clientHeight + 2) : (lines > 5);
        if (!overflow) continue;
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'tl-more';
        const label = document.createElement('span');
        label.textContent = '展开全部 ' + lines + ' 行';
        more.dataset.label = label.textContent;
        const caret = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        caret.setAttribute('viewBox', '0 0 24 24');
        caret.setAttribute('fill', 'none');
        caret.setAttribute('stroke', 'currentColor');
        caret.setAttribute('stroke-width', '2.4');
        caret.setAttribute('stroke-linecap', 'round');
        caret.setAttribute('stroke-linejoin', 'round');
        caret.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', 'M6 9l6 6 6-6');
        caret.appendChild(path);
        more.appendChild(label);
        more.appendChild(caret);
        item.appendChild(more);
    }

    if (forceBottom || nearBottom) panel.scrollTop = panel.scrollHeight;
}

// 统计一条 assistant 消息的 reasoning 里产生了几条工具日志（与 toolParser 的识别规则一致）
export function countReasoningTools(raw) {
    return String(raw || '').split('\n').filter(line => TOOL_HEAD_RE.test(line)).length;
}

// 点击正文里的工具标记：打开右侧工具调用边栏、定位到对应条目并高光。
// 定位优先级：tool-ref 精确匹配 → 消息 id + 消息内标签序号（边栏条目与正文标签同源对齐）→ 找不到不高亮。
export function locateToolLog(toolRef, msgIndex, hintIndex) {
    if (!toolRef && (msgIndex == null || hintIndex == null)) return;
    setFilePreviewOpen(true);
    if (state.sidebarTab !== 'tools') emit('sidebar:tab', 'tools');
    const highlight = () => {
        const panel = els.toolLogPanel;
        if (!panel) return;
        let target = null;
        if (toolRef) {
            target = panel.querySelector('[data-tool-ref="' + CSS.escape(toolRef) + '"]');
        }
        if (!target && msgIndex != null && hintIndex != null) {
            // 无 ref 的旧标签：按「消息 id + 正文标签序号」精确匹配对应条目；
            // 没有日志的工具（如 memory_index）在边栏没有条目，匹配不到就不高亮，不会错配到相邻条目
            const conv = getActiveConversation();
            const msg = conv && Array.isArray(conv.messages) ? conv.messages[Number(msgIndex)] : null;
            const msgId = msg && msg.id;
            if (msgId) {
                target = panel.querySelector(
                    '.tool-log-item[data-msg-id="' + CSS.escape(msgId) + '"][data-order="' + Number(hintIndex) + '"]'
                );
            }
        }
        if (!target) return;
        panel.querySelectorAll('.tool-log-item.highlight').forEach(el => el.classList.remove('highlight'));
        // 滚到面板垂直中央；smooth + center 让首条/末条也尽量落在舒服的位置
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('highlight');
    };
    // setSidebarTab 可能同步重渲染，也可能紧接着异步刷新；两帧后再定位更稳
    requestAnimationFrame(() => requestAnimationFrame(highlight));
}

export function appendToolLog(convId, entry, round = 1, msgId = null) {
    if (!convId) return;
    if (!Array.isArray(state.toolLogs[convId])) state.toolLogs[convId] = [];
    const groups = state.toolLogs[convId];
    // 分组键：消息 id + 轮次（轮次在每条消息里都从 1 重新计数，不能只按 round 合并）
    let group = groups.find(g => g && g.round === round && (g.msgId || null) === (msgId || null));
    if (!group) {
        group = { round, msgId: msgId || null, items: [] };
        groups.push(group);
        groups.sort((a, b) => (a.round || 0) - (b.round || 0));
    }
    group.items.push(entry);
    saveToolLogs();
    const conv = getActiveConversation();
    if (conv && conv.id === convId) renderToolLogs(false);
}

export function createToolLogParser(convId, msgId = null) {
    let buffer = '';
    let mode = 'idle';
    let pending = null;
    let currentRound = 1; // 后端每轮开头写 **[第 N 轮]** 标记，据此分组
    let fenceChar = '`';
    let fenceLen = 3;

    const finishRunCommand = () => {
        if (!pending) return;
        while (pending.commandLines.length && pending.commandLines[pending.commandLines.length - 1] === '') {
            pending.commandLines.pop();
        }
        appendToolLog(convId, {
            id: makeId(),
            ref: pending.ref || null,
            tool: 'run_command',
            cwd: pending.cwd,
            input: pending.commandLines.join('\n'),
            ts: Date.now()
        }, currentRound, msgId);
        pending = null;
    };

    const extractRef = text => {
        const m = String(text || '').match(/⟦tool-ref:([^⟧]+)⟧/);
        return m ? m[1] : null;
    };

    const handleLine = rawLine => {
        const line = rawLine.replace(/\r$/, '');
        const trimmed = line.trim();

        if (mode === 'waitFence') {
            const openFence = trimmed.match(/^(`{3,}|~{3,})/);
            if (openFence) {
                fenceChar = openFence[1][0];
                fenceLen = openFence[1].length;
                pending.commandLines = [];
                mode = 'command';
            }
            return;
        }

        if (mode === 'command') {
            const closeFence = trimmed.match(/^(`{3,}|~{3,})\s*$/);
            if (closeFence && closeFence[1][0] === fenceChar && closeFence[1].length >= fenceLen) {
                finishRunCommand();
                mode = 'waitSeparator';
            } else {
                pending.commandLines.push(line);
            }
            return;
        }

        if (mode === 'waitSeparator') {
            if (trimmed === '---') {
                mode = 'idle';
                return;
            }
            // 若缺少 --- 分隔符，遇到新的轮次标记或新工具头时自动复位并继续解析该行，避免吞掉后续全部工具日志
            if (/\*\*\[第\s*\d+\s*轮\]\*\*/.test(line) || TOOL_HEAD_RE.test(line)) {
                mode = 'idle';
            } else {
                return;
            }
        }

        // 轮次标记：**[第 N 轮]** —— 开新的一组（每条消息内从 1 重新计数）
        const roundMatch = line.match(/\*\*\[第\s*(\d+)\s*轮\]\*\*/);
        if (roundMatch) {
            currentRound = Number(roundMatch[1]) || 1;
            return;
        }

        if (line.includes('**[执行终端命令]**')) {
            const dirMatch = line.match(/目录：`([^`]*)`/);
            pending = {
                cwd: dirMatch ? dirMatch[1] : '.',
                commandLines: [],
                ref: extractRef(line)
            };
            mode = 'waitFence';
            return;
        }

        if (line.includes('**[读取文件]**')) {
            const pathMatch = line.match(/`([^`]*)`/);
            appendToolLog(convId, {
                id: makeId(),
                ref: extractRef(line),
                tool: 'read_file',
                input: pathMatch ? pathMatch[1] : '',
                ts: Date.now()
            }, currentRound, msgId);
            return;
        }

        if (line.includes('**[写入文件]**')) {
            const pathMatch = line.match(/`([^`]*)`/);
            appendToolLog(convId, {
                id: makeId(),
                ref: extractRef(line),
                tool: 'write_file',
                input: pathMatch ? pathMatch[1] : '',
                ts: Date.now()
            }, currentRound, msgId);
            return;
        }

        if (line.includes('**[联网搜索]**')) {
            const queryMatch = line.match(/`([^`]*)`/);
            appendToolLog(convId, {
                id: makeId(),
                ref: extractRef(line),
                tool: 'web_search',
                input: queryMatch ? queryMatch[1] : '',
                ts: Date.now()
            }, currentRound, msgId);
            return;
        }

        if (line.includes('**[读取网页]**')) {
            const urlMatch = line.match(/`([^`]*)`/);
            appendToolLog(convId, {
                id: makeId(),
                ref: extractRef(line),
                tool: 'web_fetch',
                input: urlMatch ? urlMatch[1] : '',
                ts: Date.now()
            }, currentRound, msgId);
            return;
        }

        if (line.includes('**[本机开发环境]**')) {
            appendToolLog(convId, {
                id: makeId(),
                ref: extractRef(line),
                tool: 'get_dev_env',
                input: 'README.md',
                ts: Date.now()
            }, currentRound, msgId);
        }
    };

    const processBuffer = () => {
        let index;
        while ((index = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            handleLine(line);
        }
    };

    return {
        feed(chunk) {
            if (!chunk) return;
            buffer += chunk;
            processBuffer();
        },
        finish() {
            if (buffer) {
                const line = buffer;
                buffer = '';
                handleLine(line);
            }
            if ((mode === 'command' || mode === 'waitFence') && pending) {
                finishRunCommand();
                mode = 'idle';
            }
        }
    };
}

// 多行命令输入展开 / 收起（事件委托，重渲染无需重复绑定）
if (els.toolLogPanel) {
    els.toolLogPanel.addEventListener('click', e => {
        const more = e.target && e.target.closest ? e.target.closest('.tl-more') : null;
        if (!more) return;
        e.stopPropagation();
        const item = more.closest('.tl-item');
        if (!item) return;
        const expanded = item.classList.toggle('is-expanded');
        const label = more.querySelector('span');
        if (label) label.textContent = expanded ? '收起' : (more.dataset.label || '展开');
    });
}

on('tool-logs:render', forceBottom => renderToolLogs(forceBottom));
