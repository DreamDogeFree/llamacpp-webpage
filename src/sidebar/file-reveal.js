/*
 * 点击消息里的文件名（工具提示条按钮 / 行内代码链接）→
 * 右侧弹出文件预览，左侧切到文件模式并沿路径逐级展开目录、持续高亮目标文件。
 *
 * 性能说明：不做全盘目录搜索，只根据工具日志里已有的相对路径逐级展开祖先目录；
 * 已缓存（status === 'loaded'）的目录零网络请求。本模块只由 app.js 引入，避免循环依赖。
 */
import { els } from '../core/dom.js';
import { looksLikeLocalFileName } from '../chat/rich-text.js';
import { API_BASE } from '../core/config.js';
import { emit } from '../core/events.js';
import { closeMenusExcept, registerMenu } from '../core/menus.js';
import { currentViewConvId, saveUiState, state } from '../core/store.js';
import { showToast } from '../features/soft-reload.js';
import { loadFileDir } from './files.js';
import { openFilePreview, toggleFilesMode } from './preview.js';
import { closeWorkspaceSearch, FILE_TREE_ROW_H, getFlatFileRows, renderVirtualSlice, renderWorkspaceTree } from './workspace.js';

const WORKSPACE_POSIX_PREFIX = 'e:/documents/myprojects/';

let revealSeq = 0;
let revealMenu = null;

export function normalizeRelPath(raw) {
    let value = String(raw || '').trim().replace(/\\/g, '/');
    if (!value || value.includes('\n')) return '';
    if (/^file:\/{2,3}/i.test(value)) value = value.replace(/^file:\/{2,3}/i, '');
    if (value.toLowerCase().startsWith(WORKSPACE_POSIX_PREFIX)) {
        value = value.slice(WORKSPACE_POSIX_PREFIX.length);
    }
    while (value.startsWith('./')) value = value.slice(2);
    // 工具/模型习惯把工作区根写成 ~/，如 ~/project/soccer25.py → project/soccer25.py
    if (value === '~') return '';
    if (value.startsWith('~/')) value = value.slice(2);
    value = value.replace(/^\/+|\/+$/g, '');
    if (!value || value === '.' || /^[a-z]:\//i.test(value)) return '';
    if (value.split('/').some(seg => !seg || seg === '.' || seg === '..')) return '';
    return value;
}

// 列目录并判断工作区内某个相对路径是否是真实存在的文件；
// 返回 true / false，接口不可用时返回 null（调用方据此决定是否沿用旧行为）
async function fileExistsInWorkspace(relPath) {
    const slash = relPath.lastIndexOf('/');
    const dir = slash >= 0 ? relPath.slice(0, slash) : '';
    const name = relPath.slice(slash + 1);
    try {
        const res = await fetch(API_BASE + '/api/files?path=' + encodeURIComponent(dir) + '&focus=' + encodeURIComponent(name));
        if (!res.ok) return null;
        const data = await res.json();
        if (!data || !data.exists || !Array.isArray(data.entries)) return false;
        return data.entries.some(entry => entry.name === name && entry.type === 'file');
    } catch {
        return null;
    }
}

// 只有文件名（或给出的路径已失效）时，请网关按文件名在工作区里查找，返回匹配列表（按修改时间倒序）
async function findWorkspaceFilesByName(name) {
    try {
        const res = await fetch(API_BASE + '/api/files/find?name=' + encodeURIComponent(name));
        if (!res.ok) return null;
        const data = await res.json();
        if (!data || !data.ok || !Array.isArray(data.matches)) return null;
        return data.matches;
    } catch {
        return null;
    }
}

// 把「可能是文件名/相对路径」的提示解析成工作区里真实存在的相对路径候选；
// 精确路径直接返回单项，裸文件名返回所有同名候选（由调用方决定直接打开还是弹菜单），找不到返回 []
async function resolveRevealCandidates(clean) {
    const base = clean.split('/').pop() || clean;
    const exists = await fileExistsInWorkspace(clean);
    if (exists === true || exists === null) return [clean]; // 接口不可用时沿用旧行为
    // 路径没命中（如只写了 soccer25.py，或 ~/project 是远程主机上的目录）→ 按文件名在工作区里找
    const matches = await findWorkspaceFilesByName(base);
    if (!matches || !matches.length) return [];
    const seen = new Set();
    const list = [];
    for (const m of matches) {
        const p = normalizeRelPath(m.path);
        if (p && !seen.has(p)) { seen.add(p); list.push(p); }
    }
    return list;
}

// 当前对话工具日志里出现过的文件完整路径（用于同名文件消歧时排在前面）
function conversationKnownPaths() {
    const convId = currentViewConvId();
    const groups = convId && Array.isArray(state.toolLogs[convId]) ? state.toolLogs[convId] : [];
    const set = new Set();
    for (const g of groups) {
        for (const it of g && Array.isArray(g.items) ? g.items : []) {
            if (!it || (it.tool !== 'read_file' && it.tool !== 'write_file')) continue;
            const p = normalizeRelPath(it.input || '');
            if (p) set.add(p.toLowerCase());
        }
    }
    return set;
}

export function closeFileRevealMenu() {
    if (!revealMenu) return;
    revealMenu.remove();
    revealMenu = null;
}
registerMenu('fileRevealMenu', closeFileRevealMenu);

// 同名文件多于一个时弹候选菜单：本次对话出现过的路径置顶并标注，其余保留后端 mtime 倒序
function openFileRevealMenu(candidates, anchor) {
    closeMenusExcept('fileRevealMenu');
    const known = conversationKnownPaths();
    const ranked = candidates
        .map(path => ({ path, inConv: known.has(path.toLowerCase()) }))
        .sort((a, b) => Number(b.inConv) - Number(a.inConv));

    const menu = document.createElement('div');
    menu.className = 'file-reveal-menu';
    const head = document.createElement('div');
    head.className = 'file-reveal-menu-head';
    head.textContent = '找到 ' + ranked.length + ' 个同名文件，选择要打开的位置';
    menu.appendChild(head);

    for (const item of ranked) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'file-reveal-menu-item';
        btn.dataset.path = item.path;
        const pathEl = document.createElement('span');
        pathEl.className = 'file-reveal-menu-path';
        const slash = item.path.lastIndexOf('/');
        if (slash >= 0) {
            const dir = document.createElement('span');
            dir.className = 'file-reveal-menu-dir';
            dir.textContent = item.path.slice(0, slash + 1);
            const name = document.createElement('span');
            name.className = 'file-reveal-menu-name';
            name.textContent = item.path.slice(slash + 1);
            pathEl.appendChild(dir);
            pathEl.appendChild(name);
        } else {
            pathEl.textContent = item.path;
        }
        btn.appendChild(pathEl);
        if (item.inConv) {
            const tag = document.createElement('span');
            tag.className = 'file-reveal-menu-tag';
            tag.textContent = '本次对话';
            btn.appendChild(tag);
        }
        btn.addEventListener('click', event => {
            event.stopPropagation();
            closeFileRevealMenu();
            revealWorkspaceFile(item.path, null, true);
        });
        menu.appendChild(btn);
    }
    menu.addEventListener('click', event => event.stopPropagation());
    document.body.appendChild(menu);
    revealMenu = menu;

    const rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    let left = rect ? rect.left : (window.innerWidth - mw) / 2;
    let top = rect ? rect.bottom + 6 : 80;
    left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
    if (top + mh > window.innerHeight - 8) top = Math.max(8, (rect ? rect.top : top) - mh - 6);
    menu.style.left = left + 'px';
    menu.style.top = Math.max(8, top) + 'px';
}

// loadFileDir 遇到在途 loading 会直接返回，这里轮询等它真正落地，避免展开时拿到空占位
// focusName：目录被分页时，让后端返回包含目标子项的那一页，保证定位不被截断
async function ensureDirLoaded(dirPath, focusName = '', timeoutMs = 5000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (state.viewMode !== 'files') return false;
        const node = state.fileTree.get(dirPath);
        if (node && node.status === 'loaded') {
            if (!focusName || node.entries.some(e => e.name === focusName)) return true;
            // 已加载但不含目标（分页被裁掉或先前在途请求回了另一页）：按 focus 重新取窗口
            loadFileDir(dirPath, { focus: focusName });
        } else if (!node || node.status !== 'loading') {
            loadFileDir(dirPath, focusName ? { focus: focusName } : {});
        }
        await new Promise(resolve => setTimeout(resolve, 40));
    }
    return false;
}

function findHighlightedRow(clean) {
    if (!els.workspaceTree) return null;
    const rows = els.workspaceTree.querySelectorAll('.ftree-file[data-path]');
    for (const row of rows) {
        if (row.dataset.path === clean) return row;
    }
    return null;
}

export function clearTreeHighlight() {
    state.treeHighlightPath = '';
    document.querySelectorAll('.ftree-file.path-highlight').forEach(el => el.classList.remove('path-highlight'));
    // 虚拟滚动下目标行可能不在 DOM 里，触发一次重绘让高亮类从所有渲染行上移除
    if (state.viewMode === 'files') emit('workspace:render');
}

export async function revealWorkspaceFile(rawPath, anchor = null, exact = false) {
    const clean = normalizeRelPath(rawPath);
    if (!clean) return;
    const seq = ++revealSeq;

    // 0. 先确认文件在工作区里真实存在（只有文件名时按文件名查找；找不到直接提示，不再切侧栏开一个读不出来的预览）
    // exact=true 表示来自候选菜单的明确选择，不再做一次按名查找消歧
    const candidates = exact ? [clean] : await resolveRevealCandidates(clean);
    if (seq !== revealSeq) return;
    if (!candidates.length) {
        showToast('工作区里没有找到 ' + (clean.split('/').pop() || clean));
        return;
    }
    if (candidates.length > 1) {
        openFileRevealMenu(candidates, anchor);
        return;
    }
    const resolved = candidates[0];
    const name = resolved.split('/').pop() || resolved;

    // 1. 左侧边栏被收起时展开
    if (els.sidebar && els.sidebar.classList.contains('collapsed') && els.sidebarToggle) {
        els.sidebarToggle.click();
    }
    // 2. 左侧切到文件模式（不在文件模式时才切，避免 toggle 把已有的文件模式关掉）
    if (state.viewMode !== 'files') {
        await toggleFilesMode();
    }
    if (seq !== revealSeq) return;
    if (state.workspaceSearchOpen) closeWorkspaceSearch();

    // 3. 立即设置持续高亮并弹出右侧预览（不等目录树逐级拉取，体感最快）
    state.treeHighlightPath = resolved;
    openFilePreview({ path: resolved, name, size: 0, mtime: '' });
    emit('workspace:render');

    // 4. 沿已知相对路径逐级展开祖先目录；focus 保证分页目录里目标子项一定在已加载页内
    const parts = resolved.split('/');
    let currentDir = '';
    for (let i = 0; i < parts.length - 1; i++) {
        currentDir = currentDir ? currentDir + '/' + parts[i] : parts[i];
        const ok = await ensureDirLoaded(currentDir, parts[i + 1]);
        if (seq !== revealSeq || state.viewMode !== 'files') return;
        if (!ok) break; // 祖先目录读取失败时保留右侧预览结果，不中断
        state.expandedFiles.add(currentDir);
    }
    saveUiState();

    // 5. 同步重建扁平行列表，按索引把目标行滚到视口中央，再刷新虚拟切片。
    //    不依赖目标行 DOM 是否存在，虚拟滚动下也能精确选中高亮。
    renderWorkspaceTree();
    const flat = getFlatFileRows();
    const idx = flat.findIndex(r => r.kind === 'row' && !r.isDir && r.path === resolved);
    if (idx >= 0) {
        els.workspaceTree.scrollTop = Math.max(0, idx * FILE_TREE_ROW_H - els.workspaceTree.clientHeight / 2 + FILE_TREE_ROW_H / 2);
        renderVirtualSlice();
    } else {
        const row = findHighlightedRow(resolved);
        if (row) {
            row.classList.add('path-highlight');
            row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }
}

// 懒解析：把尚未标记、但文本像本地文件名的行内代码就地升级为推测型文件链接
function ensureLazyFileLink(code) {
    if (!code || code.closest('pre') || code.classList.contains('md-file-link')) return '';
    const raw = (code.textContent || '').trim();
    if (!looksLikeLocalFileName(raw)) return '';
    code.classList.add('md-file-link', 'is-guessed');
    code.dataset.filePath = raw;
    code.setAttribute('role', 'button');
    code.tabIndex = 0;
    code.title = '查找并预览 ' + raw;
    return raw;
}

export function initFileReveal() {
    document.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        if (target.closest('.file-reveal-menu')) return;
        closeFileRevealMenu();
        const trigger = target.closest('.tool-inline-file-btn, .md-file-link');
        if (trigger) {
            // 链接形式的文件引用（<a class="md-file-link">）以 data-file-path 为准，缺失时退回链接文字
            const filePath = trigger.dataset.filePath
                || (trigger.tagName === 'A' ? (trigger.textContent || '').trim() : '');
            if (filePath) {
                event.preventDefault();
                revealWorkspaceFile(filePath, trigger);
                return;
            }
        }
        // 方案 C：流式阶段已渲染完的块不会因工具日志/工作区变化而重渲染，
        // 点击时现场补判一次，让后来生成的文件名也能直接定位
        const lazyCode = target.closest ? target.closest('code') : null;
        const lazyPath = ensureLazyFileLink(lazyCode);
        if (lazyPath) {
            event.preventDefault();
            revealWorkspaceFile(lazyPath, lazyCode);
            return;
        }
        // 点击高亮行本身保留高亮；点击页面其它任何地方取消高亮并作废尚未完成的展开任务
        if (target.closest('.ftree-file.path-highlight')) return;
        if (state.treeHighlightPath || document.querySelector('.ftree-file.path-highlight')) {
            revealSeq++;
            clearTreeHighlight();
        }
    });

    // 中键点击文件链接不新开标签页（Ctrl/Shift 点击已被 click 里的 preventDefault 拦下）
    document.addEventListener('auxclick', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        if (target.closest('a.md-file-link, .tool-inline-file-btn')) event.preventDefault();
    });

    // code.md-file-link 是带 role="button" 的行内代码，补 Enter/Space 键盘触发；
    // 尚未标记的疑似文件名代码也允许键盘触发，复用点击时的懒解析
    document.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const target = event.target instanceof Element ? event.target : null;
        if (!target || target.closest('pre')) return;
        const code = target.closest ? target.closest('code') : null;
        if (!code) return;
        if (!code.classList.contains('md-file-link') && !looksLikeLocalFileName((code.textContent || '').trim())) return;
        event.preventDefault();
        code.click();
    });
}
