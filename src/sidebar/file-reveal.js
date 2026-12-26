/*
 * 点击消息里的文件名（工具提示条按钮 / 行内代码链接）→
 * 右侧弹出文件预览，左侧切到文件模式并沿路径逐级展开目录、持续高亮目标文件。
 *
 * 性能说明：不做全盘目录搜索，只根据工具日志里已有的相对路径逐级展开祖先目录；
 * 已缓存（status === 'loaded'）的目录零网络请求。本模块只由 app.js 引入，避免循环依赖。
 */
import { els } from '../core/dom.js';
import { emit } from '../core/events.js';
import { saveUiState, state } from '../core/store.js';
import { loadFileDir } from './files.js';
import { openFilePreview, toggleFilesMode } from './preview.js';
import { closeWorkspaceSearch } from './workspace.js';

const WORKSPACE_POSIX_PREFIX = 'e:/documents/myprojects/';

let revealSeq = 0;

export function normalizeRelPath(raw) {
    let value = String(raw || '').trim().replace(/\\/g, '/');
    if (!value || value.includes('\n')) return '';
    if (value.toLowerCase().startsWith(WORKSPACE_POSIX_PREFIX)) {
        value = value.slice(WORKSPACE_POSIX_PREFIX.length);
    }
    while (value.startsWith('./')) value = value.slice(2);
    value = value.replace(/^\/+|\/+$/g, '');
    if (!value || value === '.' || /^[a-z]:\//i.test(value)) return '';
    if (value.split('/').some(seg => !seg || seg === '.' || seg === '..')) return '';
    return value;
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
    state.treeHighlightPath = clean;
    const name = clean.split('/').pop() || clean;
    openFilePreview({ path: clean, name, size: 0, mtime: '' });
    emit('workspace:render');

    // 4. 沿已知相对路径逐级展开祖先目录；根目录文件跳过循环、零额外等待
    const parts = clean.split('/');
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
    const row = findHighlightedRow(clean);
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
        if (trigger && trigger.dataset.filePath) {
            event.preventDefault();
            revealWorkspaceFile(trigger.dataset.filePath);
            return;
        }
        // 点击高亮行本身保留高亮；点击页面其它任何地方取消高亮并作废尚未完成的展开任务
        if (target.closest('.ftree-file.path-highlight')) return;
        if (state.treeHighlightPath || document.querySelector('.ftree-file.path-highlight')) {
            revealSeq++;
            clearTreeHighlight();
        }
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
