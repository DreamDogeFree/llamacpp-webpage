import { els } from '../core/dom.js';
import { escapeHtmlText } from '../core/utils.js';

/* ===== 代码预览语法高亮：Prism.tokenize → 按行拆分，兼容行号与 diff ===== */

export const CODE_LANGUAGE_BY_EXT = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
    ts: 'typescript', tsx: 'tsx',
    json: 'json', jsonc: 'json',
    html: 'markup', htm: 'markup', xml: 'markup', svg: 'markup', vue: 'markup',
    css: 'css', scss: 'scss',
    py: 'python', pyw: 'python',
    c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp',
    cs: 'csharp',
    java: 'java',
    sh: 'bash', bash: 'bash', zsh: 'bash',
    ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
    md: 'markdown', markdown: 'markdown',
    yml: 'yaml', yaml: 'yaml',
    sql: 'sql'
};
export const MAX_HIGHLIGHT_CHARS = 200 * 1024;
export const MAX_HIGHLIGHT_LINES = 4000;

export function detectCodeLanguage(path) {
    const name = String(path || '').split('/').pop() || '';
    const dot = name.lastIndexOf('.');
    if (dot < 0) return null;
    return CODE_LANGUAGE_BY_EXT[name.slice(dot + 1).toLowerCase()] || null;
}


export function flattenPrismToken(token, inherited, out) {
    if (typeof token === 'string') {
        if (token) out.push({ text: token, classes: inherited });
        return;
    }
    if (Array.isArray(token)) {
        for (const child of token) flattenPrismToken(child, inherited, out);
        return;
    }
    if (!token) return;
    const types = Array.isArray(token.type) ? token.type : (token.type ? [token.type] : []);
    const aliases = token.alias ? (Array.isArray(token.alias) ? token.alias : [token.alias]) : [];
    const classes = inherited.concat(types, aliases);
    if (typeof token.content === 'string') {
        if (token.content) out.push({ text: token.content, classes });
    } else {
        flattenPrismToken(token.content, classes, out);
    }
}

export function highlightCodeLines(text, language) {
    if (!language || !window.Prism || !Prism.languages[language]) return null;
    if (text.length > MAX_HIGHLIGHT_CHARS) return null;
    const rawLines = text.split('\n');
    if (rawLines.length > MAX_HIGHLIGHT_LINES) return null;
    try {
        const tokens = Prism.tokenize(text, Prism.languages[language]);
        const segments = [];
        flattenPrismToken(tokens, [], segments);
        const lines = [[]];
        for (const segment of segments) {
            const parts = segment.text.split('\n');
            for (let i = 0; i < parts.length; i++) {
                if (i > 0) lines.push([]);
                if (parts[i]) lines[lines.length - 1].push({ text: parts[i], classes: segment.classes });
            }
        }
        while (lines.length < rawLines.length) lines.push([]);
        if (lines.length > rawLines.length) lines.length = rawLines.length;
        return lines.map(line => line.map(segment => {
            const content = escapeHtmlText(segment.text);
            if (!segment.classes.length) return content;
            return '<span class="token ' + segment.classes.join(' ') + '">' + content + '</span>';
        }).join(''));
    } catch {
        return null;
    }
}

export function diffLines(oldText, newText) {
    const a = oldText.split('\n');
    const b = newText.split('\n');

    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (
        suffix < a.length - prefix &&
        suffix < b.length - prefix &&
        a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) suffix++;

    const midA = a.slice(prefix, a.length - suffix);
    const midB = b.slice(prefix, b.length - suffix);
    const n = midA.length;
    const m = midB.length;

    const rows = [];
    for (let i = 0; i < prefix; i++) {
        rows.push({ type: 'equal', num: i + 1, oldIndex: i, newIndex: i, text: a[i] });
    }

    let ops = [];
    // LCS 表大小上限：500k 格（Uint16Array 约 1MB），避免大文件 diff 同步阻塞主线程；
    // 超过上限时退化为“整段删除 + 整段新增”的粗粒度 diff，界面仍可读。
    const MAX_LCS_CELLS = 500000;
    if (n > 0 && m > 0 && n <= 8000 && m <= 8000 && n * m <= MAX_LCS_CELLS) {
        const dp = new Array(n + 1);
        for (let i = 0; i <= n; i++) dp[i] = new Uint16Array(m + 1);
        for (let i = n - 1; i >= 0; i--) {
            for (let j = m - 1; j >= 0; j--) {
                dp[i][j] = midA[i] === midB[j]
                    ? dp[i + 1][j + 1] + 1
                    : Math.max(dp[i + 1][j], dp[i][j + 1]);
            }
        }
        let i = 0;
        let j = 0;
        while (i < n && j < m) {
            if (midA[i] === midB[j]) {
                ops.push({ type: 'equal', ai: i, bj: j });
                i++;
                j++;
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                ops.push({ type: 'del', ai: i });
                i++;
            } else {
                ops.push({ type: 'add', bj: j });
                j++;
            }
        }
        while (i < n) { ops.push({ type: 'del', ai: i }); i++; }
        while (j < m) { ops.push({ type: 'add', bj: j }); j++; }
    } else if (n > 0 || m > 0) {
        for (let i = 0; i < n; i++) ops.push({ type: 'del', ai: i });
        for (let j = 0; j < m; j++) ops.push({ type: 'add', bj: j });
    }

    let lineNo = prefix;
    for (const op of ops) {
        if (op.type === 'equal') {
            lineNo++;
            rows.push({
                type: 'equal', num: lineNo,
                oldIndex: prefix + op.ai, newIndex: prefix + op.bj,
                text: midA[op.ai]
            });
        } else if (op.type === 'del') {
            rows.push({
                type: 'del', num: null,
                oldIndex: prefix + op.ai, newIndex: null,
                text: midA[op.ai]
            });
        } else {
            lineNo++;
            rows.push({
                type: 'add', num: lineNo,
                oldIndex: null, newIndex: prefix + op.bj,
                text: midB[op.bj]
            });
        }
    }
    for (let k = 0; k < suffix; k++) {
        lineNo++;
        rows.push({
            type: 'equal', num: lineNo,
            oldIndex: a.length - suffix + k, newIndex: b.length - suffix + k,
            text: b[b.length - suffix + k]
        });
    }
    return rows;
}

export function renderDiffRows(rows, oldHighlighted, newHighlighted) {
    els.filePreviewBody.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'file-code-wrap';

    const gutter = document.createElement('pre');
    gutter.className = 'file-gutter';
    gutter.setAttribute('aria-hidden', 'true');
    gutter.textContent = rows.map(row => (row.num ? String(row.num) : ' ')).join('\n');

    const code = document.createElement('pre');
    code.className = 'file-code';
    for (const row of rows) {
        const span = document.createElement('span');
        span.className = 'diff-line'
            + (row.type === 'add' ? ' diff-add' : row.type === 'del' ? ' diff-del' : '');
        let html = null;
        if (row.type === 'add' && newHighlighted && row.newIndex != null) {
            html = newHighlighted[row.newIndex];
        } else if (row.type === 'del' && oldHighlighted && row.oldIndex != null) {
            html = oldHighlighted[row.oldIndex];
        } else if (row.type === 'equal') {
            if (newHighlighted && row.newIndex != null) html = newHighlighted[row.newIndex];
            else if (oldHighlighted && row.oldIndex != null) html = oldHighlighted[row.oldIndex];
        }
        if (typeof html === 'string') span.innerHTML = html;
        else span.textContent = row.text;
        code.appendChild(span);
    }

    wrap.appendChild(gutter);
    wrap.appendChild(code);
    els.filePreviewBody.appendChild(wrap);
}
