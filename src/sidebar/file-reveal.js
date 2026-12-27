/*
 * 点击消息里的文件名（工具提示条按钮 / 行内代码链接）→
 * 右侧弹出文件预览，左侧切到文件模式并沿路径逐级展开目录、持续高亮目标文件。
 *
 * 性能说明：不做全盘目录搜索，只根据工具日志里已有的相对路径逐级展开祖先目录；
 * 已缓存（status === 'loaded'）的目录零网络请求。本模块只由 app.js 引入，避免循环依赖。
 */
import { els } from '../core/dom.js';
import { API_BASE } from '../core/config.js';
import { emit } from '../core/events.js';
import { saveUiState, state } from '../core/store.js';
import { showToast } from '../features/soft-reload.js';
import { loadFileDir } from './files.js';
import { openFilePreview, toggleFilesMode } from './preview.js';
import { closeWorkspaceSearch } from './workspace.js';

const WORKSPACE_POSIX_PREFIX = 'e:/documents/myprojects/';

let revealSeq = 0;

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
        const res = await fetch(API_BASE + '/api/files?path=' + encodeURIComponent(dir));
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

// 把「可能是文件名/相对路径」的提示解析成工作区里真实存在的相对路径；找不到返回 ''
async function resolveRevealPath(clean) {
    const base = clean.split('/').pop() || clean;
    const exists = await fileExistsInWorkspace(clean);
    if (exists === true) return clean;
    if (exists === null) return clean; // 文件接口不可用：沿用旧行为，直接尝试定位
    // 路径没命中（如只写了 soccer25.py，或 ~/project 是远程主机上的目录）→ 按文件名在工作区里找
    const matches = await findWorkspaceFilesByName(base);
    if (matches && matches.length) return matches[0].path;
    return '';
}

// loadFileDir 遇到在途 loading 会直接返回，这里轮询等它真正落地，避免展开时拿到空占位
async function ensureDirLoaded(dirPath, timeoutMs = 5000) {
    const existing = state.fileTree.get(dirPath);
    if (existing && existing.status === 'loaded') return true;
    loadFileDir(dirPath);
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        await new Promise(resolve => setTimeout(resolve, 40));
        if (state.viewMode !== 'files') return false;
        const node = state.fileTree.get(dirPath);
        if (node && node.status === 'loaded') return true;
        if (node && node.status === 'error') return false;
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
}

export async function revealWorkspaceFile(rawPath) {
    const clean = normalizeRelPath(rawPath);
    if (!clean) return;
    const seq = ++revealSeq;

    // 0. 先确认文件在工作区里真实存在（只有文件名时按文件名查找；找不到直接提示，不再切侧栏开一个读不出来的预览）
    const target = await resolveRevealPath(clean);
    if (seq !== revealSeq) return;
    if (!target) {
        showToast('工作区里没有找到 ' + (clean.split('/').pop() || clean));
        return;
    }
    const resolved = target;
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

    // 4. 沿已知相对路径逐级展开祖先目录；根目录文件跳过循环、零额外等待
    const parts = resolved.split('/');
    let currentDir = '';
    for (let i = 0; i < parts.length - 1; i++) {
        currentDir = currentDir ? currentDir + '/' + parts[i] : parts[i];
        const ok = await ensureDirLoaded(currentDir);
        if (seq !== revealSeq || state.viewMode !== 'files') return;
        if (!ok) break; // 祖先目录读取失败时保留右侧预览结果，不中断
        state.expandedFiles.add(currentDir);
    }
    saveUiState();
    emit('workspace:render');

    // 5. 滚动到目标行（DOM 由 workspace:render 同步重建，此时行已存在）
    const row = findHighlightedRow(resolved);
    if (row) {
        row.classList.add('path-highlight');
        row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
}

export function initFileReveal() {
    document.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const trigger = target.closest('.tool-inline-file-btn, .md-file-link');
        if (trigger) {
            // 链接形式的文件引用（<a class="md-file-link">）以 data-file-path 为准，缺失时退回链接文字
            const filePath = trigger.dataset.filePath
                || (trigger.tagName === 'A' ? (trigger.textContent || '').trim() : '');
            if (filePath) {
                event.preventDefault();
                revealWorkspaceFile(filePath);
                return;
            }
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

    // code.md-file-link 是带 role="button" 的行内代码，补 Enter/Space 键盘触发
    document.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const target = event.target instanceof Element ? event.target : null;
        if (!target || !target.classList.contains('md-file-link')) return;
        event.preventDefault();
        target.click();
    });
}
