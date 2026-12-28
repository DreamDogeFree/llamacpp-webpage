import { els } from '../core/dom.js';
import { closeMenusExcept, registerMenu } from '../core/menus.js';
import { currentViewConvId, state } from '../core/store.js';
import { copyTextToClipboard, createToolMarkerGate, escapeHtmlText, stripToolRefs } from '../core/utils.js';

// 富文本渲染器（markdown-it + texmath + DOMPurify）
export let richMd = null;
export const richRenderTimers = new WeakMap();
export const richRenderLastText = new WeakMap();
export const richRenderLastAt = new WeakMap();
// 用户主动滚动（滚轮/触摸/翻页键）期间暂缓流式 Markdown 的 DOM 重排，把重活让到滚动帧间隙
const userScrollActiveUntil = new WeakMap();
const richRenderDeferStart = new WeakMap();
const USER_SCROLL_QUIET_MS = 160;
const MAX_STREAM_SCROLL_DEFER_MS = 500;
let userScrollTrackBound = false;

function markUserScrolling(scrollEl) {
    if (scrollEl) userScrollActiveUntil.set(scrollEl, performance.now() + USER_SCROLL_QUIET_MS);
}

function ensureUserScrollTracking() {
    if (userScrollTrackBound) return;
    userScrollTrackBound = true;
    const bind = el => {
        if (!el) return;
        el.addEventListener('wheel', () => markUserScrolling(el), { passive: true });
        el.addEventListener('touchmove', () => markUserScrolling(el), { passive: true });
        el.addEventListener('keydown', event => {
            if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(event.key)) {
                markUserScrolling(el);
            }
        }, { passive: true });
    };
    bind(els.chatScroll);
    bind(els.sideChatMessages);
}

/* ===== 气泡富文本：Markdown / GFM / LaTeX / 代码高亮 / 白名单彩色文本 ===== */

export const RICH_TEXT_COLORS = ['red', 'green', 'blue', 'purple', 'orange', 'gray'];
export const RICH_TEXT_COLOR_PATTERNS = RICH_TEXT_COLORS.map(color => ({
    color,
    pattern: new RegExp('\\[\\[' + color + '\\]\\]([\\s\\S]*?)\\[\\[/' + color + '\\]\\]', 'g')
}));

function streamingRenderInterval(length) {
    if (length > 20000) return 180;
    if (length > 8000) return 120;
    if (length > 2000) return 80;
    return 50;
}

/* ===== 链接分类：本地文件链接 vs 外站链接 =====
 * markdown-it 的 linkify 会把「文件名.扩展名」当成域名（.py 巴拉圭 / .md 摩尔多瓦 / .sh / .rs / .pl / .so 等
 * 都是国家顶级域），例如 soccer25.py → http://soccer25.py；旧逻辑统一 target=_blank，点开就在新标签页
 * 当网站打开。这里把「文件名样式的文本 / 相对路径 / file:// 链接」识别成本地文件链接，交给文件区定位预览。 */
const LOCAL_FILE_EXTS = new Set([
    'py', 'pyw', 'pyi', 'pyx', 'md', 'markdown', 'mdx', 'rst', 'txt', 'log', 'json', 'jsonl', 'jsonc',
    'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'css', 'scss', 'sass', 'less', 'html', 'htm', 'vue', 'svelte', 'astro',
    'sh', 'bash', 'zsh', 'fish', 'bat', 'cmd', 'ps1', 'psm1', 'psd1',
    'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'env', 'xml', 'svg', 'csv', 'tsv', 'sql',
    'go', 'rs', 'java', 'kt', 'kts', 'scala', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'cs', 'vb',
    'rb', 'php', 'lua', 'r', 'jl', 'swift', 'dart', 'm', 'mm', 'asm', 's', 'ipynb', 'proto', 'graphql', 'gql',
    'lock', 'gitignore', 'gitattributes', 'editorconfig', 'diff', 'patch', 'bak', 'tmp', 'old', 'orig',
    'so', 'dll', 'dylib', 'exe', 'o', 'obj', 'class', 'jar', 'war', 'whl', 'egg', 'wasm',
    'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'mp3', 'wav', 'ogg', 'flac', 'mp4', 'mov', 'avi', 'mkv', 'webm',
    'db', 'sqlite', 'sqlite3', 'tf', 'tfvars', 'plist', 'apk', 'ipa', 'deb', 'rpm', 'msi', 'psd', 'fig', 'blend',
    'gltf', 'glb', 'stl', 'fbx'
]);

// 明确的外站/协议链接（file: 不算，按本地文件处理）
const EXTERNAL_SCHEME_RE = /^(?:https?:|mailto:|tel:|ftp:|ftps:|sms:|geo:|data:|blob:)/i;

// 文本最后一段是否「文件名.代码/文档扩展名」（扩展名清单刻意不含 .io/.ai 等常见网站后缀，避免误伤 claude.ai / github.io）
export function looksLikeLocalFileName(text) {
    const value = String(text || '').trim();
    if (!value || value.length > 260 || /\s/.test(value)) return false;
    const base = value.split(/[\\/]/).pop() || '';
    const match = base.match(/\.([A-Za-z0-9]{1,12})$/);
    return !!(match && LOCAL_FILE_EXTS.has(match[1].toLowerCase()));
}

// 还原 Markdown 链接里的本地路径：去掉 file:// 前缀并做 URL 解码
function normalizeLocalHref(href) {
    let value = String(href || '').trim();
    if (!value) return '';
    if (/^file:\/{2,3}/i.test(value)) value = value.replace(/^file:\/{2,3}/i, '');
    try {
        value = decodeURIComponent(value);
    } catch {
        // 非法百分号序列：保留原样
    }
    return value;
}

export function initRichRenderer() {
    if (richMd || !window.markdownit || !window.DOMPurify || !window.katex || !window.texmath) return;
    try {
        const md = window.markdownit({ html: false, linkify: true, breaks: true, typographer: false });
        window.texmath.katex = window.katex;
        md.use(window.texmath, {
            engine: window.katex,
            delimiters: 'dollars',
            katexOptions: { throwOnError: false, strict: false }
        });

        const defaultLinkOpen = md.renderer.rules.link_open
            || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
        md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
            const token = tokens[idx];
            const href = token.attrGet('href') || '';
            const next = tokens[idx + 1];
            const linkText = next && next.type === 'text' ? next.content : '';
            const isAuto = token.info === 'auto';

            // 1) linkify 把文件名误判成域名：soccer25.py → http://soccer25.py
            //    （.py/.md/.sh/.rs/.pl/.so... 恰好都是国家顶级域），按本地文件处理，不新开标签页
            let fileHint = '';
            if (isAuto && /^https?:\/\//i.test(href)) {
                const host = href.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
                if (looksLikeLocalFileName(host)) {
                    fileHint = linkText && looksLikeLocalFileName(linkText) ? linkText.trim() : host;
                } else if (looksLikeLocalFileName(linkText)) {
                    fileHint = linkText.trim();
                }
            } else if (!isAuto && href && !href.startsWith('#') && !EXTERNAL_SCHEME_RE.test(href)) {
                // 2) 显式 Markdown 链接：相对路径 / file:// / 盘符路径 → 本地文件链接
                const hint = normalizeLocalHref(href);
                if (hint && looksLikeLocalFileName(hint)) fileHint = hint;
            }

            if (fileHint) {
                token.attrSet('href', fileHint);
                token.attrSet('class', 'md-file-link');
                token.attrSet('data-file-path', fileHint);
                token.attrSet('title', '打开并预览 ' + fileHint);
                return defaultLinkOpen(tokens, idx, options, env, self);
            }
            // 页内锚点保持普通链接，不新开标签
            if (href.startsWith('#')) {
                return defaultLinkOpen(tokens, idx, options, env, self);
            }
            token.attrSet('target', '_blank');
            token.attrSet('rel', 'noopener noreferrer');
            return defaultLinkOpen(tokens, idx, options, env, self);
        };
        // 不支持模型输出 markdown 图片：避免远程图片追踪与布局污染。
        md.renderer.rules.image = (tokens, idx) => escapeHtmlText(tokens[idx].content || '[图片]');

        richMd = md;
    } catch (error) {
        console.warn('[Rich] renderer init failed:', error);
        richMd = null;
    }
}

/* ===== 中文 Markdown 的 CommonMark 侧翼规则补丁 =====
 * 模型在中文里常把标点紧贴 ** / * / _ / ~~ 的闭合侧，或把 # / - / 1. 直接贴到标题、列表文字上；
 * 按 CommonMark 严格侧翼规则这些会被当成普通符号，导致加粗/斜体/删除线/标题/列表整段失效。
 * 这里在渲染前做有界规整：
 *   1) 围栏代码、行内代码、数学公式、转义字符一律跳过；
 *   2) 只对「成对且侧翼失败」的定界符补一个空格，不改其语义；
 *   3) 同时覆盖旧的「中文**$x$**」「中文**`code`**」场景。
 */
function isSpaceChar(ch) { return ch == null || /\s/.test(ch); }
function isPunctChar(ch) { return ch != null && /[\p{P}\p{S}]/u.test(ch); }
function isWordChar(ch) { return ch != null && !isSpaceChar(ch) && !isPunctChar(ch); }

function buildProtectedMask(text, fences) {
    const mask = new Uint8Array(text.length);
    for (const r of fences) mask.fill(1, r.start, r.end);
    let i = 0;
    while (i < text.length) {
        if (mask[i]) { i++; continue; }
        const ch = text[i];
        if (ch === '\\' && i + 1 < text.length) {
            mask[i] = 1; mask[i + 1] = 1; i += 2; continue;
        }
        if (ch === '`') {
            let j = i;
            while (j < text.length && text[j] === '`') j++;
            const run = j - i;
            let k = j, close = -1;
            while (k < text.length && !mask[k]) {
                if (text[k] === '`') {
                    let m = k;
                    while (m < text.length && text[m] === '`') m++;
                    if (m - k === run) { close = m; break; }
                    k = m;
                } else k++;
            }
            const end = close > 0 ? close : j;
            mask.fill(1, i, end);
            i = end;
            continue;
        }
        if (ch === '$') {
            const two = text[i + 1] === '$';
            const delim = two ? '$$' : '$';
            const lineEnd = text.indexOf('\n', i + delim.length);
            const limit = lineEnd < 0 ? text.length : lineEnd;
            let k = i + delim.length, close = -1;
            while (k < limit) {
                if (text[k] === '\\') { k += 2; continue; }
                if (text.startsWith(delim, k)) { close = k + delim.length; break; }
                k++;
            }
            if (close > i + delim.length * 2) {
                mask.fill(1, i, close);
                i = close;
                continue;
            }
            i += delim.length;
            continue;
        }
        i++;
    }
    return mask;
}

// 标题、无序列表、有序列表标记后缺空格（排除分隔线 --- / *** 与七级 #）
function normalizeBlockMarkers(text, fences) {
    const lines = String(text || '').split('\n');
    let offset = 0, fi = 0;
    return lines.map(line => {
        const start = offset, end = offset + line.length;
        offset = end + 1;
        while (fi < fences.length && fences[fi].end <= start) fi++;
        if (fi < fences.length && start >= fences[fi].start && end <= fences[fi].end) return line;
        let out = line.replace(/^([ \t]{0,3})(#{1,6})(?=[^\s#])/, '$1$2 ');
        out = out.replace(/^([ \t]{0,3})([-+*])(?=[^\s*\-+])/, '$1$2 ');
        out = out.replace(/^([ \t]{0,3})(\d{1,9}[.)])(?=[^\s])/, '$1$2 ');
        return out;
    }).join('\n');
}

function isLeftFlanking(key, before, after) {
    if (isSpaceChar(after)) return false;
    if (isPunctChar(after)) return isSpaceChar(before) || isPunctChar(before);
    return key !== '_' && key !== '__' || !isWordChar(before);
}
function isRightFlanking(key, before, after) {
    if (isSpaceChar(before)) return false;
    if (isPunctChar(before)) return isSpaceChar(after) || isPunctChar(after);
    return key !== '_' && key !== '__' || !isWordChar(after);
}

// 给成对但侧翼不成立的强调定界符补空格，使中文标点紧贴的 ** / * / _ / ~~ 正常渲染
function normalizeEmphasisFlanking(text, mask) {
    const runs = [];
    let i = 0;
    while (i < text.length) {
        if (mask[i]) { i++; continue; }
        const ch = text[i];
        if ((ch === '*' || ch === '_') && text[i + 1] === ch && text[i + 2] !== ch) {
            runs.push({ key: ch + ch, pos: i, len: 2 }); i += 2; continue;
        }
        if ((ch === '*' || ch === '_') && text[i + 1] !== ch) {
            runs.push({ key: ch, pos: i, len: 1 }); i += 1; continue;
        }
        if (ch === '~' && text[i + 1] === '~' && text[i + 2] !== '~') {
            runs.push({ key: '~~', pos: i, len: 2 }); i += 2; continue;
        }
        i++;
    }
    const byKey = new Map();
    for (const r of runs) {
        if (!byKey.has(r.key)) byKey.set(r.key, []);
        byKey.get(r.key).push(r);
    }
    const chBefore = pos => pos > 0 ? text[pos - 1] : ' ';
    const chAfter = pos => pos < text.length ? text[pos] : ' ';
    const inserts = [];
    for (const [key, list] of byKey) {
        for (let n = 0; n + 1 < list.length; n += 2) {
            const op = list[n], cl = list[n + 1];
            if (!isLeftFlanking(key, chBefore(op.pos), chAfter(op.pos + op.len))) {
                inserts.push(op.pos);
            }
            if (!isRightFlanking(key, chBefore(cl.pos), chAfter(cl.pos + cl.len))) {
                inserts.push(cl.pos + cl.len);
            }
        }
    }
    if (!inserts.length) return text;
    // 从右往左插入，避免下标漂移
    inserts.sort((a, b) => b - a);
    let out = text;
    for (const pos of inserts) out = out.slice(0, pos) + ' ' + out.slice(pos);
    return out;
}

function normalizeCjkMarkdown(text) {
    const src = String(text || '');
    if (!src) return src;
    const fences = findFenceRanges(src);
    const blocked = normalizeBlockMarkers(src, fences);
    const mask = buildProtectedMask(blocked, findFenceRanges(blocked));
    return normalizeEmphasisFlanking(blocked, mask);
}

export function renderMarkdownHtml(text) {
    if (!richMd) return null;
    const raw = typeof text === 'string' ? text : '';
    const colored = new Map();
    let colorSeq = 0;

    // 仅在非围栏代码段替换 [[color]]...[[/color]]，避免破坏代码示例
    const applyColorMarkers = segment => {
        let out = segment;
        for (const { color, pattern } of RICH_TEXT_COLOR_PATTERNS) {
            pattern.lastIndex = 0;
            out = out.replace(pattern, (_, inner) => {
                const marker = '@@RICHCOLOR_' + (colorSeq++) + '@@';
                colored.set(marker, '<span class="text-color-' + color + '">' + escapeHtmlText(inner) + '</span>');
                return marker;
            });
        }
        return out;
    };

    const fences = findFenceRanges(raw);
    let processed = '';
    let last = 0;
    for (const range of fences) {
        processed += applyColorMarkers(raw.slice(last, range.start));
        processed += raw.slice(range.start, range.end);
        last = range.end;
    }
    processed += applyColorMarkers(raw.slice(last));

    // 中文输出的 CommonMark 侧翼规则补丁：标点紧贴的 ** / * / _ / ~~、标题/列表标记缺空格
    processed = normalizeCjkMarkdown(processed);

    let html = richMd.render(processed);
    html = window.DOMPurify.sanitize(html, { ADD_ATTR: ['style', 'target', 'rel'] });
    if (colored.size) {
        // 单趟正则回填占位符，防止某个颜色块文本里的占位符字符串被后续循环误替换
        html = html.replace(/@@RICHCOLOR_\d+@@/g, marker => colored.has(marker) ? colored.get(marker) : marker);
    }
    return html;
}

/* ===== Markdown 表格增强：外层滚动卡片、列角色分类与复制表格（Markdown / TSV） ===== */

const NUMERIC_CELL_RE = /^[+\-±]?(?:\d+\.\d+|\d{1,3}(?:,\d{3})+|\d+)(?:\s*±\s*\d+(?:\.\d+)?)?%?$/;
const TABLE_COPY_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const TABLE_CHEVRON_ICON = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

let closeActiveTableMenu = null;

// 接入全局菜单注册表：打开其它菜单时本表格菜单也能被统一关闭
registerMenu('mdTableCopy', () => {
    if (closeActiveTableMenu) closeActiveTableMenu();
});

function normalizeCellText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
}

function classifyTableColumns(table) {
    // 含合并单元格时不做按列推断，避免 class 加错列
    const allCells = Array.from(table.querySelectorAll('th, td'));
    if (allCells.some(c => (c.colSpan || 1) > 1 || (c.rowSpan || 1) > 1)) return;

    const rowEls = Array.from(table.querySelectorAll('tr'));
    const maxCols = rowEls.reduce((max, tr) => Math.max(max, tr.children.length), 0);
    for (let col = 0; col < maxCols; col++) {
        const columnCells = [];
        for (const tr of rowEls) {
            if (tr.children[col]) columnCells.push(tr.children[col]);
        }
        if (!columnCells.length) continue;

        const dataCells = table.tBodies.length
            ? Array.from(table.tBodies[0].rows).map(r => r.children[col]).filter(Boolean)
            : columnCells.filter(c => c.tagName === 'TD');
        const sample = (dataCells.length ? dataCells : columnCells).map(c => normalizeCellText(c.textContent)).filter(Boolean);
        if (!sample.length) continue;

        const headerText = normalizeCellText(columnCells[0].textContent);
        const isIndex = col === 0
            && /^(#|序号|排名|no\.?)$/i.test(headerText)
            && sample.every(t => /^\d{1,4}$/.test(t));
        const allNumbers = isIndex || sample.every(t => NUMERIC_CELL_RE.test(t));
        const isShortLabel = sample.every(t => t.length <= 14);

        const cls = isIndex ? 'md-col-index' : (allNumbers ? 'md-col-num' : (isShortLabel ? 'md-col-nowrap' : ''));
        if (cls) for (const c of columnCells) c.classList.add(cls);
    }
}

function tableToTsv(table) {
    const lines = [];
    for (const tr of table.querySelectorAll('tr')) {
        const cells = Array.from(tr.children).map(c => normalizeCellText(c.textContent));
        if (cells.length) lines.push(cells.join('\t'));
    }
    return lines.join('\n');
}

function tableToMarkdown(table) {
    const matrix = [];
    for (const tr of table.querySelectorAll('tr')) {
        const cells = [];
        for (const cell of tr.children) {
            const clone = cell.cloneNode(true);
            clone.querySelectorAll('br').forEach(br => br.replaceWith(' '));
            clone.querySelectorAll('a[href]').forEach(a => {
                const label = normalizeCellText(a.textContent);
                const href = a.getAttribute('href') || '';
                a.replaceWith(href && href !== label ? `[${label}](${href})` : label);
            });
            cells.push(normalizeCellText(clone.textContent).replace(/\|/g, '\\|'));
        }
        if (cells.length) matrix.push(cells);
    }
    if (!matrix.length) return '';
    const width = Math.max(...matrix.map(r => r.length));
    const padRow = r => Array.from({ length: width }, (_, i) => r[i] || '');
    return [
        '| ' + padRow(matrix[0]).join(' | ') + ' |',
        '| ' + Array(width).fill('---').join(' | ') + ' |',
        ...matrix.slice(1).map(r => '| ' + padRow(r).join(' | ') + ' |')
    ].join('\n');
}

function enhanceTables(container) {
    container.querySelectorAll('table').forEach(table => {
        if (table.parentElement && table.parentElement.classList.contains('md-table-scroll')) return;
        classifyTableColumns(table);

        const wrap = document.createElement('div');
        wrap.className = 'md-table-wrap';

        const bar = document.createElement('div');
        bar.className = 'md-table-bar';

        const meta = document.createElement('span');
        meta.className = 'md-table-meta';
        const colCount = table.rows.length ? table.rows[0].children.length : 0;
        const bodyRowCount = table.tBodies.length
            ? Array.from(table.tBodies).reduce((sum, tb) => sum + tb.rows.length, 0)
            : Math.max(0, table.rows.length - 1);
        meta.textContent = bodyRowCount > 0 ? `${colCount} 列 · ${bodyRowCount} 行` : `${colCount} 列`;

        const actions = document.createElement('div');
        actions.className = 'md-table-actions';
        bar.appendChild(meta);
        bar.appendChild(actions);

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'md-table-copy-btn';
        copyBtn.title = '一键复制为 Markdown（点右侧箭头可选 TSV）';
        copyBtn.innerHTML = TABLE_COPY_ICON + '<span class="md-table-copy-label">复制表格</span>';

        const menuToggle = document.createElement('button');
        menuToggle.type = 'button';
        menuToggle.className = 'md-table-menu-toggle';
        menuToggle.title = '选择复制格式';
        menuToggle.setAttribute('aria-label', '选择复制格式');
        menuToggle.setAttribute('aria-haspopup', 'menu');
        menuToggle.setAttribute('aria-expanded', 'false');
        menuToggle.innerHTML = TABLE_CHEVRON_ICON;

        const menu = document.createElement('div');
        menu.className = 'md-table-copy-menu hidden';
        menu.setAttribute('role', 'menu');
        menu.innerHTML = '<button type="button" role="menuitem" data-format="md">复制为 Markdown</button>' +
            '<button type="button" role="menuitem" data-format="tsv">复制为 TSV（粘到 Excel）</button>';

        actions.appendChild(copyBtn);
        actions.appendChild(menuToggle);
        actions.appendChild(menu);

        const labelEl = copyBtn.querySelector('.md-table-copy-label');
        let flashTimer = null;
        const flashCopied = () => {
            if (!labelEl) return;
            if (flashTimer) clearTimeout(flashTimer);
            labelEl.textContent = '已复制';
            copyBtn.classList.add('copied');
            flashTimer = setTimeout(() => {
                labelEl.textContent = '复制表格';
                copyBtn.classList.remove('copied');
                flashTimer = null;
            }, 1400);
        };

        const closeMenu = () => {
            if (menu.classList.contains('hidden')) return;
            menu.classList.add('hidden');
            menuToggle.setAttribute('aria-expanded', 'false');
            if (closeActiveTableMenu === closeMenu) closeActiveTableMenu = null;
            document.removeEventListener('click', onDocClick, true);
            document.removeEventListener('keydown', onKeydown, true);
        };
        const onDocClick = event => {
            if (!menu.isConnected) { closeMenu(); return; }
            if (actions.contains(event.target)) return;
            closeMenu();
        };
        const onKeydown = event => {
            if (event.key === 'Escape') { event.stopPropagation(); closeMenu(); }
        };
        const openMenu = () => {
            if (closeActiveTableMenu) closeActiveTableMenu();
            closeMenusExcept('mdTableCopy');
            closeActiveTableMenu = closeMenu;
            menu.classList.remove('hidden');
            menuToggle.setAttribute('aria-expanded', 'true');
            document.addEventListener('click', onDocClick, true);
            document.addEventListener('keydown', onKeydown, true);
        };

        copyBtn.addEventListener('click', event => {
            event.stopPropagation();
            closeMenu();
            copyTextToClipboard(tableToMarkdown(table));
            flashCopied();
        });
        menuToggle.addEventListener('click', event => {
            event.stopPropagation();
            if (menu.classList.contains('hidden')) openMenu();
            else closeMenu();
        });
        menu.addEventListener('click', event => {
            event.stopPropagation();
            const item = event.target.closest('button[data-format]');
            if (!item) return;
            const format = item.dataset.format;
            closeMenu();
            copyTextToClipboard(format === 'tsv' ? tableToTsv(table) : tableToMarkdown(table));
            flashCopied();
        });
        bar.addEventListener('click', event => event.stopPropagation());

        const scroll = document.createElement('div');
        scroll.className = 'md-table-scroll';
        table.parentNode.insertBefore(wrap, table);
        wrap.appendChild(bar);
        wrap.appendChild(scroll);
        scroll.appendChild(table);
    });
}

/* ===== 工具读写过的文件：提示条里的文件名按钮 & 正文行内代码链接 ===== */

const WORKSPACE_POSIX_PREFIX = 'e:/documents/myprojects/';
const FILE_TOOLS = new Set(['read_file', 'write_file']);

// 工具 input 里的路径（相对或绝对、正反斜杠）归一化为工作区内的 POSIX 相对路径；越界/非文件返回 ''
function normalizeToolFilePath(input) {
    let value = String(input || '').trim().replace(/\\/g, '/');
    if (!value || /^https?:\/\//i.test(value) || value.includes('\n')) return '';
    if (value.toLowerCase().startsWith(WORKSPACE_POSIX_PREFIX)) {
        value = value.slice(WORKSPACE_POSIX_PREFIX.length);
    }
    while (value.startsWith('./')) value = value.slice(2);
    value = value.replace(/^\/+|\/+$/g, '');
    if (!value || value === '.' || /^[a-z]:\//i.test(value)) return '';
    if (value.split('/').some(seg => !seg || seg === '.' || seg === '..')) return '';
    return value;
}

// 收集当前对话（含临时对话）里 read_file / write_file 的完整路径记录
function collectFileToolRecords() {
    const convId = currentViewConvId();
    const groups = convId && Array.isArray(state.toolLogs[convId]) ? state.toolLogs[convId] : [];
    const records = [];
    for (const group of groups) {
        const items = group && Array.isArray(group.items) ? group.items : [];
        for (const item of items) {
            if (!item || !FILE_TOOLS.has(item.tool)) continue;
            const path = normalizeToolFilePath(item.input);
            if (!path) continue;
            records.push({ ref: item.ref || '', tool: item.tool, path, base: path.split('/').pop() });
        }
    }
    return records;
}

function uniquePathFrom(records) {
    const paths = Array.from(new Set(records.map(r => r.path)));
    return paths.length === 1 ? paths[0] : '';
}

// 提示条解析路径：优先 ref 精确匹配；无 ref 的旧消息按工具名 + 文件名摘要唯一匹配
function resolveHintRecordPath(records, ref, tool, summary) {
    if (ref) {
        const hit = records.find(r => r.ref === ref && FILE_TOOLS.has(r.tool));
        return hit ? hit.path : '';
    }
    const base = summary.toLowerCase();
    const candidates = records.filter(r => r.tool === tool
        && (r.base.toLowerCase() === base || r.base.toLowerCase().startsWith(base)));
    return uniquePathFrom(candidates);
}

// 正文行内代码路径匹配：完整路径相等，或以路径后缀/文件名唯一匹配；有歧义则不链接
function resolveInlineCodePath(records, codeText) {
    const norm = normalizeToolFilePath(codeText);
    if (!norm) return '';
    const lower = norm.toLowerCase();
    const exact = uniquePathFrom(records.filter(r => r.path.toLowerCase() === lower));
    if (exact) return exact;
    return uniquePathFrom(records.filter(r => r.path.toLowerCase().endsWith('/' + lower)
        || r.base.toLowerCase() === lower));
}

function enhanceFileLinks(container, records) {
    // 链接形式的文件引用（linkify 误判成域名的文件名 / 相对路径 Markdown 链接）：
    // 有工具日志记录时校正成完整相对路径（只写了文件名也能定位到真实目录）；没命中则保留原始提示，
    // 点击时再由文件区按文件名在工作区里查找。
    container.querySelectorAll('a.md-file-link[data-file-path]').forEach(link => {
        const raw = link.dataset.filePath || '';
        const resolved = resolveInlineCodePath(records, raw) || resolveInlineCodePath(records, link.textContent || '');
        const finalPath = resolved || raw;
        if (finalPath && finalPath !== raw) {
            link.dataset.filePath = finalPath;
            link.setAttribute('href', finalPath);
        }
        if (finalPath) link.title = '打开并预览 ' + finalPath;
    });
    // 行内代码路径匹配：
    //   - 工具记录里有唯一完整路径 → 确认型链接（常显虚线），data-file-path 用完整相对路径；
    //   - 工具记录没有（例如 run_command 里脚本生成的图片）但文本像本地文件名 → 推测型链接（.is-guessed，
    //     默认弱化、hover 才显现），data-file-path 先用原始文本，点击时由文件区按文件名在工作区校验/查找。
    container.querySelectorAll('code').forEach(code => {
        if (code.closest('pre')) return;
        const raw = (code.textContent || '').trim();
        if (!raw || raw.length > 260) return;
        const guessed = code.classList.contains('is-guessed');
        // 已确认链接不动；推测型允许在工具记录补齐后升级为完整路径的确认型链接
        if (code.classList.contains('md-file-link') && !guessed) return;
        const path = resolveInlineCodePath(records, raw);
        if (!path && !looksLikeLocalFileName(raw)) return;
        const finalPath = path || raw;
        code.classList.add('md-file-link');
        code.classList.toggle('is-guessed', !path);
        code.dataset.filePath = finalPath;
        code.setAttribute('role', 'button');
        code.tabIndex = 0;
        code.title = (path ? '打开并预览 ' : '查找并预览 ') + finalPath;
    });
}

export function enhanceRichText(container, streaming = false, isAssistant = false, ownerIndexOverride = null, fileRecordsOverride = null) {
    if (!container) return;
    enhanceTables(container);
    // 流式阶段跳过全量语法高亮，避免每帧重复解析全部代码块；生成完成后一次性高亮。
    if (!streaming && window.Prism && typeof window.Prism.highlightAllUnder === 'function') {
        window.Prism.highlightAllUnder(container);
    }
    // 正文里的工具提示标记（> ⚙️ ...）单独弱化显示 + 可点击定位
    // 真伪判定：只认带 ⟦tool-ref:ID⟧ 的真实标记；模型仿写的"假工具调用"没有工具日志，
    // 整条标记行移除，不在主界面显示工具标签。用户消息不参与该判定，避免误删用户输入。
    // 记录所属消息 index + 消息内序号：无 ref 的旧消息靠它算出"前面所有消息产生的日志数 + 本条序号"精确定位
    let ownerIndex = ownerIndexOverride;
    if (ownerIndex == null) {
        const ownerMsg = container.closest ? container.closest('.msg') : null;
        ownerIndex = ownerMsg && ownerMsg.dataset.index != null ? Number(ownerMsg.dataset.index) : -1;
    }
    let hintIndex = 0;
    const fileRecords = fileRecordsOverride || collectFileToolRecords();
    container.querySelectorAll('blockquote').forEach(quote => {
        if (!quote.textContent.includes('⚙️')) return;
        // markdown-it 已去掉 `> ` 前缀，这里直接按 ⚙️ 开头 + ⟦tool-ref:ID⟧ 判定真伪；
        // 缺 ref 的仿写标记整条移除，不显示工具调用标签。
        const firstLine = (quote.textContent || '').trim().split('\n')[0];
        if (isAssistant && (!/^\s*⚙/.test(firstLine) || !/⟦tool-ref:[^⟧]+⟧/.test(quote.textContent || ''))) {
            quote.remove();
            return;
        }
        quote.classList.add('tool-inline-hint');
        const refMatch = quote.textContent.match(/⟦tool-ref:([^⟧]+)⟧/);
        const ref = refMatch ? refMatch[1] : '';
        // 先去掉 ref 标记再解析可读文本（⚙️ 工具名 · 摘要）
        let hintPath = '';
        let summaryText = '';
        quote.querySelectorAll('p').forEach(p => {
            const clean = stripToolRefs(p.textContent);
            p.textContent = clean;
            const hintMatch = clean.match(/⚙️\s*(read_file|write_file)\s*·\s*(.+)$/);
            if (hintMatch && !hintPath) {
                hintPath = resolveHintRecordPath(fileRecords, ref, hintMatch[1], hintMatch[2].trim());
                if (hintPath) summaryText = clean.slice(clean.lastIndexOf(hintMatch[2].trim()));
            }
        });
        // 所有标记都可点击；有 ref 用 ref 精确定位，旧消息无 ref 用 消息序号 定位
        quote.classList.add('clickable');
        quote.title = hintPath ? '点文件名打开预览；点其它位置定位工具日志' : '点击定位到右侧工具调用';
        quote.setAttribute('role', 'button');
        quote.tabIndex = 0;
        if (refMatch) quote.dataset.toolRef = refMatch[1];
        if (ownerIndex >= 0) quote.dataset.msgIndex = String(ownerIndex);
        const ownerMsgEl = container.closest ? container.closest('.msg') : null;
        const ownerMsgId = ownerMsgEl && ownerMsgEl.dataset ? ownerMsgEl.dataset.msgId : '';
        if (ownerMsgId) quote.dataset.msgId = ownerMsgId;
        quote.dataset.hintIndex = String(hintIndex++);
        if (hintPath && summaryText) {
            quote.querySelectorAll('p').forEach(p => {
                const pos = p.textContent.lastIndexOf(summaryText);
                if (pos < 0 || p.querySelector('.tool-inline-file-btn')) return;
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'tool-inline-file-btn';
                btn.dataset.filePath = hintPath;
                btn.textContent = summaryText;
                btn.title = '打开并预览 ' + hintPath;
                p.replaceChildren(
                    document.createTextNode(p.textContent.slice(0, pos)),
                    btn,
                    document.createTextNode(p.textContent.slice(pos + summaryText.length))
                );
            });
        }
    });
    enhanceFileLinks(container, fileRecords);
    let mermaidSeq = 0;
    container.querySelectorAll('pre').forEach(pre => {
        const code = pre.querySelector('code');
        // 模型可能写 ```mermaid 或 ```Mermaid，markdown-it 生成的 class 大小写随之变化
        const isMermaid = code && /(?:^|\s)language-mermaid(?:\s|$)/i.test(code.className || '');

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'code-copy-btn';
        button.textContent = '复制';
        button.addEventListener('click', event => {
            event.stopPropagation();
            copyTextToClipboard(code ? code.textContent : pre.textContent, button);
        });
        pre.appendChild(button);

        // Mermaid 代码块：流式阶段先保留原代码（避免半成品与高频重渲染），
        // 生成完成后按需懒加载 mermaid.min.js 并异步渲染成 SVG；失败则保留原代码块。
        if (isMermaid && !streaming) {
            const source = (code.textContent || '').trim();
            if (source) renderMermaidBlock(pre, source, ++mermaidSeq);
        }
    });
}

export let mermaidRenderSeq = 0;
// 主题变量缓存：同一主题下多个图表共用一次 initialize + 一次 getComputedStyle，主题变化时由 rerenderMermaidBlocks 清空
let mermaidThemeCache = null;
let mermaidLoadPromise = null;
const MERMAID_SCRIPT_SRC = './vendor/rich/mermaid.min.js';

// 按需懒加载 mermaid.min.js（约 3.18 MB），并发多个图表时复用同一个 Promise
export function ensureMermaidLoaded() {
    if (window.mermaid && typeof window.mermaid.render === 'function') {
        return Promise.resolve(window.mermaid);
    }
    if (mermaidLoadPromise) return mermaidLoadPromise;
    mermaidLoadPromise = new Promise(resolve => {
        const script = document.createElement('script');
        script.src = MERMAID_SCRIPT_SRC;
        script.async = true;
        script.onload = () => {
            if (window.mermaid && typeof window.mermaid.render === 'function') {
                resolve(window.mermaid);
            } else {
                mermaidLoadPromise = null;
                script.remove();
                resolve(null);
            }
        };
        script.onerror = () => {
            mermaidLoadPromise = null;
            script.remove();
            resolve(null);
        };
        document.head.appendChild(script);
    });
    return mermaidLoadPromise;
}

export async function renderMermaidBlock(pre, source, localSeq) {
    // renderMessages 里 renderRichTextInto 在节点插入 DOM 之前调用，
    // 这里等一帧让节点连上文档后再渲染，否则 isConnected=false 会漏掉。
    if (!pre.isConnected) {
        if (pre.dataset.mermaidPending) return;
        pre.dataset.mermaidPending = '1';
        const wait = () => {
            if (!pre.isConnected) {
                if (pre.dataset.mermaidRetry === '3') { delete pre.dataset.mermaidPending; return; }
                pre.dataset.mermaidRetry = String((Number(pre.dataset.mermaidRetry) || 0) + 1);
                requestAnimationFrame(wait);
                return;
            }
            delete pre.dataset.mermaidPending;
            renderMermaidBlock(pre, source, localSeq);
        };
        requestAnimationFrame(wait);
        return;
    }
    if (pre.dataset.mermaidState) return;
    pre.dataset.mermaidState = 'pending';
    const id = 'mermaid-' + Date.now().toString(36) + '-' + (mermaidRenderSeq++);
    try {
        const mermaidApi = await ensureMermaidLoaded();
        if (!mermaidApi) {
            if (pre.isConnected) pre.dataset.mermaidState = 'error';
            return;
        }
        if (!pre.isConnected || pre.dataset.mermaidState !== 'pending') return;
        // 仅在主题变化时重新读取主题变量并 initialize（同一主题下多个图表复用一次配置）
        const themeKey = document.documentElement.getAttribute('data-theme') || '';
        if (!mermaidThemeCache || mermaidThemeCache.themeKey !== themeKey) {
            const vars = getMermaidThemeVariables();
            mermaidThemeCache = { themeKey, vars, signature: JSON.stringify(vars) };
            mermaidApi.initialize({
                startOnLoad: false,
                securityLevel: 'strict',
                theme: 'base',
                themeVariables: vars,
                // 固定字体/字号，避免继承气泡粗体大行高导致 foreignObject 内多行文字被裁
                fontFamily: 'Arial, "Microsoft YaHei", sans-serif',
                fontSize: '14px',
                flowchart: { htmlLabels: true, curve: 'basis' }
            });
        }
        const result = await mermaidApi.render(id, source);
        if (!pre.isConnected || pre.dataset.mermaidState !== 'pending') return;
        const wrap = document.createElement('div');
        wrap.className = 'mermaid-block';
        const svgHtml = window.DOMPurify
            ? window.DOMPurify.sanitize(result.svg, { USE_PROFILES: { svg: true, svgFilters: true, html: true } })
            : result.svg;
        wrap.innerHTML = svgHtml;
        // 记录源码，便于复制与失败回退
        wrap.dataset.mermaidSource = source;
        pre.replaceWith(wrap);
        pre.dataset.mermaidState = 'done';
    } catch (error) {
        console.warn('[Mermaid] render failed:', error);
        if (pre.isConnected) pre.dataset.mermaidState = 'error';
    }
}

// 主题变化后，把已渲染的 mermaid 块按新主题重绘（用保存的源码）
export function rerenderMermaidBlocks() {
    mermaidThemeCache = null; // 主题切换：下次渲染时重新读取 CSS 变量并 initialize
    document.querySelectorAll('.mermaid-block[data-mermaid-source]').forEach(wrap => {
        const source = wrap.dataset.mermaidSource || '';
        if (!source) return;
        const pre = document.createElement('pre');
        pre.className = 'mermaid-rerender';
        const code = document.createElement('code');
        code.className = 'language-mermaid';
        code.textContent = source;
        pre.appendChild(code);
        wrap.replaceWith(pre);
        renderMermaidBlock(pre, source, 0);
    });
}

// 依据当前主题返回 mermaid 的 base 主题变量；各主题配色不同但保证文字可读。
export function getMermaidThemeVariables() {
    const cs = getComputedStyle(document.body);
    const text = (cs.getPropertyValue('--text-1') || '#e6e6e6').trim();
    const muted = (cs.getPropertyValue('--muted-2') || '#9aa0a6').trim();
    const accent = (cs.getPropertyValue('--accent-1') || '#8b9cf5').trim();
    const accent2 = (cs.getPropertyValue('--accent-3') || '#c4b5fd').trim();
    const menu = (cs.getPropertyValue('--menu-bg') || '#1a1e2a').trim();
    return {
        primaryColor: accent,
        primaryTextColor: '#ffffff',
        primaryBorderColor: accent2,
        lineColor: muted,
        secondaryColor: menu,
        tertiaryColor: menu,
        mainBkg: accent,
        nodeBorder: accent2,
        clusterBkg: menu,
        clusterBorder: muted,
        titleColor: text,
        textColor: text,
        edgeLabelBackground: menu,
        noteBkgColor: menu,
        noteTextColor: text,
        noteBorderColor: muted,
        fontFamily: 'Arial, "Microsoft YaHei", sans-serif',
        fontSize: '14px'
    };
}

// 渲染前先把"假工具调用"标记行从文本里剔除（带 ⟦tool-ref:ID⟧ 的真标记才会保留），
// 这样即使 renderer 未初始化走纯文本兜底，也不会露出伪造的 ⚙️ 工具标签。
function stripFakeToolMarkers(value) {
    const gate = createToolMarkerGate();
    return String(value || '').split('\n').filter(line => gate(line) !== 'fake').join('\n');
}

export function renderRichTextInto(container, text, streaming = false, isAssistant = false) {
    if (!container) return;
    streamingBlockCache.delete(container);
    container.classList.remove('streaming-plain');
    const raw = typeof text === 'string' ? text : '';
    const value = isAssistant ? stripFakeToolMarkers(raw) : raw;
    const html = renderMarkdownHtml(value);
    if (html == null) {
        container.textContent = value;
        return;
    }
    container.innerHTML = html;
    enhanceRichText(container, streaming, isAssistant);
}

// ===== 流式富文本：临时闭合未闭合语法 + 稳定块 DOM 复用 =====
// 只在预览副本上补闭合符，绝不修改 assistantMessage.content 原字符串；
// 已闭合（空行分隔且不在围栏/$$块内）且内容未变的块直接保留原 DOM 节点，只重算末尾活动块。
// Prism 代码高亮与 Mermaid 转 SVG 仍留到结束后 finally 的 renderRichTextInto(..., false) 一次性执行。
const streamingBlockCache = new WeakMap();

// 找围栏代码块（``` / ~~~）在字符串中的区间，行内分隔符配对时跳过这些区间
function findFenceRanges(text) {
    const ranges = [];
    let offset = 0;
    let open = null; // { ch, len, start }
    const lines = String(text || '').split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const lineEnd = offset + line.length;
        if (open) {
            const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
            if (close && close[1][0] === open.ch && close[1].length >= open.len) {
                ranges.push({ start: open.start, end: lineEnd });
                open = null;
            }
        } else {
            const start = line.match(/^ {0,3}(`{3,}|~{3,})/);
            if (start) open = { ch: start[1][0], len: start[1].length, start: offset };
        }
        offset = lineEnd + 1;
    }
    if (open) ranges.push({ start: open.start, end: text.length });
    return ranges;
}

// 收集行内分隔符 token（跳过围栏代码、已成对的行内代码 span 与转义字符）
function scanInlineTokens(text, fenceRanges) {
    const tokens = [];
    let ri = 0;
    let i = 0;
    const len = text.length;
    while (i < len) {
        while (ri < fenceRanges.length && i >= fenceRanges[ri].end) ri++;
        if (ri < fenceRanges.length && i >= fenceRanges[ri].start) {
            i = fenceRanges[ri].end;
            continue;
        }
        const ch = text[i];
        if (ch === '\\') { i += 2; continue; }
        if (ch === '`') {
            let runEnd = i;
            while (runEnd < len && text[runEnd] === '`') runEnd++;
            const runLen = runEnd - i;
            // 向后找相同长度的行内代码闭合反引号串（不跨围栏）
            let search = runEnd;
            let closeEnd = -1;
            while (search < len) {
                while (ri < fenceRanges.length && search >= fenceRanges[ri].end) ri++;
                if (ri < fenceRanges.length && search >= fenceRanges[ri].start) {
                    closeEnd = -2;
                    break;
                }
                if (text[search] === '`') {
                    let cEnd = search;
                    while (cEnd < len && text[cEnd] === '`') cEnd++;
                    if (cEnd - search === runLen) { closeEnd = cEnd; break; }
                    search = cEnd;
                } else {
                    search++;
                }
            }
            if (closeEnd > 0) { i = closeEnd; continue; }
            tokens.push({ key: 'code' + runLen, token: text.slice(i, runEnd), pos: i, len: runLen });
            i = runEnd;
            continue;
        }
        if (ch === '$' && text[i + 1] === '$') {
            tokens.push({ key: 'math2', token: '$$', pos: i, len: 2 });
            i += 2;
            continue;
        }
        if (ch === '$') {
            tokens.push({ key: 'math1', token: '$', pos: i, len: 1 });
            i += 1;
            continue;
        }
        if (ch === '*' && text[i + 1] === '*') {
            tokens.push({ key: 'strong', token: '**', pos: i, len: 2 });
            i += 2;
            continue;
        }
        i++;
    }
    return tokens;
}

function buildUnclosedStack(text) {
    const tokens = scanInlineTokens(text, findFenceRanges(text));
    const stack = [];
    for (const t of tokens) {
        let idx = -1;
        for (let j = stack.length - 1; j >= 0; j--) {
            if (stack[j].key === t.key) { idx = j; break; }
        }
        if (idx >= 0) stack.length = idx;
        else stack.push(t);
    }
    return stack;
}

// 在预览副本末尾补齐未闭合的 `**`、`$`、`$$`、行内反引号；
// 刚吐出来还没接内容的空壳标记（如末尾孤零零的 `**`）先从预览里扣掉，避免裸符号闪现。
function looksLikeInlineMathBody(body) {
    if (!body || /\s/.test(body[0]) || /\s/.test(body[body.length - 1])) return false;
    // 货币「$5」「$10.5」等以数字开头的不闭合为公式；$x、$\alpha、$内 等字母/符号/汉字开头正常闭合
    return !/[0-9]/.test(body[0]);
}

export function closeStreamingMarkdown(md) {
    let source = typeof md === 'string' ? md : '';
    if (!source) return '';
    let stack = buildUnclosedStack(source);
    const emptyOpeners = stack.filter(t => source.slice(t.pos + t.len).trim() === '');
    if (emptyOpeners.length) {
        const cut = Math.min(...emptyOpeners.map(t => t.pos));
        source = source.slice(0, cut).trimEnd();
        stack = buildUnclosedStack(source);
    }
    // 先剔除货币型 $ 防止嵌套闭合顺序被打乱（如 **加粗 $5 只需补末尾 **）
    stack = stack.filter(t => t.key !== 'math1' || looksLikeInlineMathBody(source.slice(t.pos + t.len)));
    if (!stack.length) return source;
    source = source.trimEnd();
    const closers = [];
    for (let i = stack.length - 1; i >= 0; i--) {
        const t = stack[i];
        if (t.key === 'strong') closers.push('**');
        else if (t.key === 'math2') closers.push('$$');
        else closers.push(t.token);
    }
    return source + closers.join('');
}

// 按顶层空行切块；围栏代码块与未闭合的 $$...$$ 内部即使出现空行也不拆开
function splitStreamingBlocks(text) {
    const lines = String(text || '').split('\n');
    const blocks = [];
    let buf = [];
    let fence = null; // { ch, len }
    let inMath = false;
    const flush = closed => {
        const source = buf.join('\n').trim();
        if (source) blocks.push({ source, closed });
        buf = [];
    };
    for (const line of lines) {
        if (fence) {
            buf.push(line);
            const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
            if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
            continue;
        }
        const openFence = line.match(/^ {0,3}(`{3,}|~{3,})/);
        if (openFence) {
            fence = { ch: openFence[1][0], len: openFence[1].length };
            buf.push(line);
            continue;
        }
        const dollars = (line.match(/(?<!\\)\$\$/g) || []).length;
        if (dollars % 2 === 1) inMath = !inMath;
        if (!line.trim() && !inMath) {
            flush(true);
            continue;
        }
        buf.push(line);
    }
    flush(false);
    return blocks;
}

function renderStreamingMarkdown(container, rawValue) {
    container.classList.remove('streaming-plain');
    const raw = typeof rawValue === 'string' ? rawValue : '';
    if (!richMd) {
        container.classList.add('streaming-plain');
        if (container.textContent !== raw) container.textContent = raw;
        return;
    }
    // stripFakeToolMarkers 同时会过滤掉 ⟦tool-ref:...⟧ 尚未收完整的半截工具标记行，
    // 防止半条工具引用被误判成假工具或露出内部标记。
    const value = stripFakeToolMarkers(raw);
    const blocks = splitStreamingBlocks(value);
    const prev = streamingBlockCache.get(container) || null;
    const cacheValid = prev
        && container.childNodes.length === prev.length
        && prev.every((item, i) => container.childNodes[i] === item.el);
    const oldItems = cacheValid ? prev : [];
    const next = [];
    // 预先算一次所属消息 index 与工具文件记录，避免每块都临时 appendChild/removeChild 或重复扫描工具日志
    const ownerMsg = container.closest ? container.closest('.msg') : null;
    const ownerIndex = ownerMsg && ownerMsg.dataset.index != null ? Number(ownerMsg.dataset.index) : -1;
    const fileRecords = collectFileToolRecords();

    for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i];
        const old = oldItems[i];
        // 稳定块：source 未变即直接复用原 DOM 子树（保留按钮状态、选区与布局，零重排闪烁）
        if (old && old.source === block.source) {
            next.push(old);
            continue;
        }
        const html = renderMarkdownHtml(closeStreamingMarkdown(block.source)) || '';
        const el = document.createElement('div');
        el.className = 'md-stream-chunk';
        el.innerHTML = html;
        enhanceRichText(el, true, true, ownerIndex, fileRecords);
        next.push({ source: block.source, el });
    }

    for (let i = 0; i < next.length; i++) {
        if (container.childNodes[i] !== next[i].el) {
            container.insertBefore(next[i].el, container.childNodes[i] || null);
        }
    }
    while (container.childNodes.length > next.length) {
        container.removeChild(container.lastChild);
    }
    streamingBlockCache.set(container, next);
}

/* ===== 智能跟随滚动 =====
 * 贴底时：新内容到达后自动跟随到底部；用户主动上翻（不在底部）时不打扰。
 * 阈值 40px 容差：手滑轻微离开底部仍视为贴底。 */
export const FOLLOW_BOTTOM_THRESHOLD = 40;

export function isAtBottom(scrollEl, threshold = FOLLOW_BOTTOM_THRESHOLD) {
    if (!scrollEl) return false;
    return scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight <= threshold;
}

// 从富文本气泡节点找到它所属的滚动容器（主对话 / 侧问）
export function scrollParentForRich(container) {
    if (!container || !container.closest) return null;
    if (container.closest('#side-chat-messages')) return els.sideChatMessages;
    if (container.closest('#chat-scroll')) return els.chatScroll;
    return null;
}

// 先判断写入前是否贴底，执行 mutate（写内容），若原本贴底则跟随到底。
export function followIfAtBottom(scrollEl, mutate) {
    if (!scrollEl) { mutate(); return; }
    const stick = isAtBottom(scrollEl);
    mutate();
    if (stick) scrollEl.scrollTop = scrollEl.scrollHeight;
}

export function scheduleRichRender(container, text, streaming = false) {
    if (!container) return;
    ensureUserScrollTracking();
    const value = typeof text === 'string' ? text : '';
    const timer = richRenderTimers.get(container);
    const scrollEl = scrollParentForRich(container);
    if (!streaming) {
        if (timer) clearTimeout(timer);
        richRenderTimers.delete(container);
        richRenderDeferStart.delete(container);
        richRenderLastText.set(container, value);
        richRenderLastAt.set(container, performance.now());
        followIfAtBottom(scrollEl, () => renderRichTextInto(container, value, false, true));
        return;
    }
    if (richRenderLastText.get(container) === value) return;
    richRenderLastText.set(container, value);
    // 节流 + 自适应间隔：内容越长刷新越稀疏，且持续输出时不会被 debounce 饿死。
    if (timer) return;
    const now = performance.now();
    const lastAt = richRenderLastAt.get(container) || 0;
    const interval = streamingRenderInterval(value.length);
    const wait = Math.max(0, interval - (now - lastAt));
    richRenderTimers.set(container, setTimeout(function flush() {
        richRenderTimers.delete(container);
        if (!container.isConnected) return;
        const targetScroll = scrollParentForRich(container);
        // 用户正在主动滚动且本次暂缓未超过上限时，短延迟让到滚动间隙；超过上限则照常渲染不拖内容
        const nowMs = performance.now();
        const deferSince = richRenderDeferStart.get(container) || 0;
        if (targetScroll && (userScrollActiveUntil.get(targetScroll) || 0) > nowMs
            && (!deferSince || nowMs - deferSince < MAX_STREAM_SCROLL_DEFER_MS)) {
            if (!deferSince) richRenderDeferStart.set(container, nowMs);
            richRenderTimers.set(container, setTimeout(flush, 50));
            return;
        }
        richRenderDeferStart.delete(container);
        richRenderLastAt.set(container, nowMs);
        followIfAtBottom(targetScroll, () => renderStreamingMarkdown(container, richRenderLastText.get(container) || ''));
    }, wait));
}
