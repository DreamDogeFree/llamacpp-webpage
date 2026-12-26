import { getActiveConversation } from '../chat/conversations.js';
import { els } from '../core/dom.js';
import { saveToolLogs, state } from '../core/store.js';
import { makeId } from '../core/utils.js';
import { setFilePreviewOpen } from './files.js';
import { emit, on } from '../core/events.js';

/* ===== 工具调用日志：只记录模型发起的工具输入，按对话持久化 ===== */

function renderHighlightedToolInput(el, toolName, rawText) {
    const text = String(rawText || '');
    if (toolName === 'run_command') {
        el.classList.add('is-command');
        if (window.Prism && window.Prism.languages && window.Prism.languages.powershell) {
            try {
                el.innerHTML = window.Prism.highlight(text, window.Prism.languages.powershell, 'powershell');
                el.classList.add('is-highlighted');
                return;
            } catch { }
        }
    }
    const trimmed = text.trim();
    if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && window.Prism && window.Prism.languages && window.Prism.languages.json) {
        try {
            el.innerHTML = window.Prism.highlight(text, window.Prism.languages.json, 'json');
            el.classList.add('is-highlighted');
            return;
        } catch { }
    }
    if ((toolName === 'read_file' || toolName === 'write_file') && text) {
        const lastSep = Math.max(text.lastIndexOf('\\'), text.lastIndexOf('/'));
        if (lastSep >= 0) {
            const dir = document.createElement('span');
            dir.className = 'tool-path-dir';
            dir.textContent = text.slice(0, lastSep + 1);
            const file = document.createElement('span');
            file.className = 'tool-path-file';
            file.textContent = text.slice(lastSep + 1);
            el.appendChild(dir);
            el.appendChild(file);
            return;
        }
    }
    el.textContent = text;
}

export function renderToolLogs(forceBottom = false) {
    const panel = els.toolLogPanel;
    if (!panel) return;
    const conv = getActiveConversation();
    const convId = conv ? conv.id : null;
    const logs = convId && Array.isArray(state.toolLogs[convId]) ? state.toolLogs[convId] : [];
    const nearBottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 40;

    panel.innerHTML = '';
    if (!logs.length) {
        const empty = document.createElement('div');
        empty.className = 'tool-log-empty';
        empty.textContent = '当前对话还没有工具调用。';
        panel.appendChild(empty);
        return;
    }

    logs.forEach(group => {
        const items = Array.isArray(group.items) ? group.items : [];
        if (!items.length) return;

        // 外层大块：一轮对话
        const roundBlock = document.createElement('div');
        roundBlock.className = 'tool-log-round';
        const roundHead = document.createElement('div');
        roundHead.className = 'tool-log-round-head';
        roundHead.textContent = '第 ' + (group.round || 1) + ' 轮 · ' + items.length + ' 个工具';
        roundBlock.appendChild(roundHead);

        // 内层小块：这一轮里的每条工具调用（编号组内从 1 开始）
        items.forEach((log, index) => {
            const toolName = log.tool || 'tool';
            const item = document.createElement('div');
            item.className = 'tool-log-item';
            item.dataset.tool = toolName;
            if (log.ref) item.dataset.toolRef = log.ref;

            const head = document.createElement('div');
            head.className = 'tool-log-head';
            const seq = document.createElement('span');
            seq.className = 'tool-log-index';
            seq.textContent = '#' + (index + 1);
            const tool = document.createElement('span');
            tool.className = 'tool-log-tool';
            tool.textContent = toolName === 'get_dev_env' ? '本机开发环境' : toolName;
            head.appendChild(seq);
            head.appendChild(tool);

            if (log.cwd && log.cwd !== '.') {
                const cwd = document.createElement('span');
                cwd.className = 'tool-log-cwd';
                cwd.textContent = '目录：' + log.cwd;
                cwd.title = log.cwd;
                head.appendChild(cwd);
            }

            const input = document.createElement('pre');
            input.className = 'tool-log-input';
            renderHighlightedToolInput(input, toolName, log.input || '');

            item.appendChild(head);
            item.appendChild(input);
            roundBlock.appendChild(item);
        });

        panel.appendChild(roundBlock);
    });

    if (forceBottom || nearBottom) panel.scrollTop = panel.scrollHeight;
}

// 点击正文里的工具标记：打开右侧工具调用边栏、定位到对应条目并高光。
// 统计一条 assistant 消息的 reasoning 里产生了几条工具日志（与 toolParser 的识别规则一致）
export function countReasoningTools(raw) {
    const lines = String(raw || '').split('\n');
    return lines.filter(line => /\*\*\[(执行终端命令|读取文件|写入文件|联网搜索|读取网页|本机开发环境)\]\*\*/.test(line)).length;
}

export function locateToolLog(toolRef, msgIndex, hintIndex) {
    if (!toolRef && (msgIndex == null || hintIndex == null)) return;
    setFilePreviewOpen(true);
    if (state.sidebarTab !== 'tools') emit('sidebar:tab', 'tools');
    const highlight = () => {
        const panel = els.toolLogPanel;
        if (!panel) return;
        let target = null;
        // 1) 新消息：ref 精确匹配
        if (toolRef) {
            target = panel.querySelector('[data-tool-ref="' + CSS.escape(toolRef) + '"]');
        }
        // 2) 旧消息无 ref：数出"这条消息之前所有消息产生的日志数 + 本条序号"，得到全局日志位置。
        //    后端按工具调用顺序写 正文⚙️ 与 reasoning 标记，故同一消息内 ⚙️ 与日志严格一一对应。
        if (!target && msgIndex != null && hintIndex != null) {
            const conv = getActiveConversation();
            const items = Array.from(panel.querySelectorAll('.tool-log-item'));
            if (conv && Array.isArray(conv.messages)) {
                let before = 0;
                for (let i = 0; i < Number(msgIndex) && i < conv.messages.length; i++) {
                    const m = conv.messages[i];
                    if (m && m.role === 'assistant') before += countReasoningTools(m.reasoning);
                }
                target = items[before + Number(hintIndex)] || null;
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

export function appendToolLog(convId, entry, round = 1) {
    if (!convId) return;
    if (!Array.isArray(state.toolLogs[convId])) state.toolLogs[convId] = [];
    const groups = state.toolLogs[convId];
    let group = groups.find(g => g && g.round === round);
    if (!group) {
        group = { round, items: [] };
        groups.push(group);
        groups.sort((a, b) => a.round - b.round);
    }
    group.items.push(entry);
    saveToolLogs();
    const conv = getActiveConversation();
    if (conv && conv.id === convId) renderToolLogs(false);
}

export function createToolLogParser(convId) {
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
        }, currentRound);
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
            if (/\*\*\[第\s*\d+\s*轮\]\*\*/.test(line)
                || /\*\*\[(执行终端命令|读取文件|写入文件|联网搜索|读取网页|本机开发环境)\]\*\*/.test(line)) {
                mode = 'idle';
            } else {
                return;
            }
        }

        // 轮次标记：**[第 N 轮]** —— 开新的一组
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
            }, currentRound);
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
            }, currentRound);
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
            }, currentRound);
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
            }, currentRound);
            return;
        }

        if (line.includes('**[本机开发环境]**')) {
            appendToolLog(convId, {
                id: makeId(),
                ref: extractRef(line),
                tool: 'get_dev_env',
                input: 'README.md',
                ts: Date.now()
            }, currentRound);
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

on('tool-logs:render', forceBottom => renderToolLogs(forceBottom));
