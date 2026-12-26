import { API_BASE } from '../core/config.js';
import { els } from '../core/dom.js';
import { saveConversations, saveUiState, state } from '../core/store.js';
import { formatFileSize, formatFileTime } from '../core/utils.js';
import { detectCodeLanguage, diffLines, highlightCodeLines, renderDiffRows } from './code-highlight.js';
import { loadFileDir, setFilePreviewOpen, unsubscribeAllFileDirs } from './files.js';
import { updateSidebarAutoCollapse } from './collapse.js';
import { setSidebarTab } from './shell.js';
import { updateSideChatContextChip } from './side-chat.js';
import { emit, on } from '../core/events.js';
import { closeMenu } from '../core/menus.js';

export function closeFilePreview() {
    if (!state.previewOpen) return;
    state.previewToken++;
    state.previewPath = '';
    state.previewContent = null;
    updateSideChatContextChip();
    unsubscribeFilePreview();
    hidePreviewBadge();
    setFilePreviewOpen(false);
    emit('workspace:render');
}

function activeConversationForPreview() {
    if (state.tempMode) return state.tempConversation;
    return state.conversations.find(c => c.id === state.activeId) || null;
}

export function renderFilePreviewEmptyState() {
    if (els.filePreviewHeader) els.filePreviewHeader.classList.add('hidden');
    if (els.filePreviewName) { els.filePreviewName.textContent = ''; els.filePreviewName.title = ''; }
    if (els.filePreviewMeta) { els.filePreviewMeta.textContent = ''; els.filePreviewMeta.title = ''; }
    hidePreviewBadge();
    if (!els.filePreviewBody) return;
    els.filePreviewBody.innerHTML = '';

    const empty = document.createElement('div');
    empty.className = 'file-empty-state';

    const iconWrap = document.createElement('div');
    iconWrap.className = 'file-empty-icon';
    iconWrap.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 9h18"/></svg>';

    const title = document.createElement('div');
    title.className = 'file-empty-title';
    title.textContent = '未选择文件';

    const desc = document.createElement('div');
    desc.className = 'file-empty-desc';
    desc.textContent = '在左侧文件树中点击任意文件即可在此预览，每个对话会单独记住上次打开的文件。';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'file-empty-btn';
    btn.textContent = '浏览工作区文件';
    btn.addEventListener('click', () => {
        if (els.sidebar && els.sidebar.classList.contains('collapsed') && els.sidebarToggle) {
            els.sidebarToggle.click();
        }
        if (state.viewMode !== 'files') toggleFilesMode();
    });

    empty.appendChild(iconWrap);
    empty.appendChild(title);
    empty.appendChild(desc);
    empty.appendChild(btn);
    els.filePreviewBody.appendChild(empty);
}

export function syncPreviewForActiveConversation() {
    const conv = activeConversationForPreview();
    const targetPath = (conv && typeof conv.previewPath === 'string') ? conv.previewPath : '';

    if (!targetPath) {
        state.previewToken++;
        state.previewPath = '';
        state.previewContent = null;
        unsubscribeFilePreview();
        saveUiState();
        updateSideChatContextChip();
        renderFilePreviewEmptyState();
        emit('workspace:render');
        return;
    }

    if (state.previewPath === targetPath && state.previewContent !== null) {
        updateSideChatContextChip();
        return;
    }

    const name = targetPath.split('/').pop() || targetPath;
    if (state.previewOpen) {
        openFilePreview({ path: targetPath, name, size: 0, mtime: '' }, true);
    } else {
        state.previewToken++;
        state.previewPath = targetPath;
        state.previewContent = null;
        unsubscribeFilePreview();
        saveUiState();
        updateSideChatContextChip();
        if (els.filePreviewHeader) els.filePreviewHeader.classList.remove('hidden');
        if (els.filePreviewName) { els.filePreviewName.textContent = name; els.filePreviewName.title = targetPath; }
        if (els.filePreviewMeta) { els.filePreviewMeta.textContent = targetPath; els.filePreviewMeta.title = targetPath; }
        renderFilePreviewNote('切换至「文件」标签时加载预览');
        emit('workspace:render');
    }
}

export function renderFilePreviewNote(text) {
    els.filePreviewBody.innerHTML = '';
    const note = document.createElement('div');
    note.className = 'file-preview-note';
    note.textContent = text;
    els.filePreviewBody.appendChild(note);
}

export function showPreviewBadge() {
    if (!els.filePreviewBadge) return;
    els.filePreviewBadge.classList.add('show');
    if (state.previewBadgeTimer) clearTimeout(state.previewBadgeTimer);
    state.previewBadgeTimer = setTimeout(() => {
        els.filePreviewBadge.classList.remove('show');
        state.previewBadgeTimer = null;
    }, 2500);
}

export function hidePreviewBadge() {
    if (state.previewBadgeTimer) {
        clearTimeout(state.previewBadgeTimer);
        state.previewBadgeTimer = null;
    }
    if (els.filePreviewBadge) els.filePreviewBadge.classList.remove('show');
}


export function renderFilePreviewContent(data, previousText) {
    if (data.kind === 'binary') {
        state.previewContent = null;
        renderFilePreviewNote('二进制文件，暂不支持预览');
        return false;
    }
    if (data.kind === 'tooLarge') {
        state.previewContent = null;
        renderFilePreviewNote('文件过大，暂不支持预览（' + formatFileSize(data.size) + '）');
        return false;
    }
    const content = typeof data.content === 'string' ? data.content : '';
    if (!content) {
        state.previewContent = '';
        renderFilePreviewNote('（空文件）');
        return false;
    }
    const text = content.endsWith('\n') ? content.slice(0, -1) : content;
    const language = detectCodeLanguage(data.path || state.previewPath);

    let changed = false;
    let rows = null;
    if (typeof previousText === 'string' && previousText !== text) {
        rows = diffLines(previousText, text);
        changed = rows.some(row => row.type !== 'equal');
    }
    state.previewContent = text;

    if (changed) {
        const oldHighlighted = highlightCodeLines(previousText, language);
        const newHighlighted = highlightCodeLines(text, language);
        renderDiffRows(rows, oldHighlighted, newHighlighted);
        return true;
    }

    const lines = text.split('\n');
    els.filePreviewBody.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'file-code-wrap';

    const gutter = document.createElement('pre');
    gutter.className = 'file-gutter';
    gutter.setAttribute('aria-hidden', 'true');
    let numbers = '';
    for (let i = 1; i <= lines.length; i++) {
        numbers += i + (i < lines.length ? '\n' : '');
    }
    gutter.textContent = numbers;

    const code = document.createElement('pre');
    code.className = 'file-code';
    const highlighted = highlightCodeLines(text, language);
    if (highlighted) code.innerHTML = highlighted.join('\n');
    else code.textContent = text;

    wrap.appendChild(gutter);
    wrap.appendChild(code);
    els.filePreviewBody.appendChild(wrap);
    return false;
}

export function unsubscribeFilePreview() {
    if (state.previewSource) {
        state.previewSource.close();
        state.previewSource = null;
    }
}

export function subscribeFilePreview(path) {
    unsubscribeFilePreview();
    if (typeof EventSource === 'undefined') return;
    const source = new EventSource(API_BASE + '/api/file/watch?path=' + encodeURIComponent(path));
    state.previewSource = source;
    source.addEventListener('change', () => {
        if (state.previewSource !== source) return;
        refreshFilePreview();
    });
    source.addEventListener('remove', () => {
        if (state.previewSource !== source) return;
        unsubscribeFilePreview();
        if (state.previewOpen && state.previewPath === path) {
            state.previewContent = null;
            hidePreviewBadge();
            renderFilePreviewNote('文件已被删除或移动');
        }
    });
}

export async function refreshFilePreview() {
    if (!state.previewOpen || !state.previewPath) return;
    const path = state.previewPath;
    const token = state.previewToken;
    try {
        const response = await fetch(API_BASE + '/api/file?path=' + encodeURIComponent(path));
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        if (token !== state.previewToken || !state.previewOpen || state.previewPath !== path) return;
        if (!data.exists) {
            state.previewContent = null;
            hidePreviewBadge();
            renderFilePreviewNote('文件已被删除或移动');
            return;
        }
        const changed = renderFilePreviewContent(data, state.previewContent);
        if (changed) {
            els.filePreviewMeta.textContent = [formatFileSize(data.size), formatFileTime(data.mtime)]
                .filter(Boolean).join(' · ');
            els.filePreviewMeta.title = path;
            showPreviewBadge();
        }
    } catch {
        // 刷新失败保留当前显示内容，等待下一次变更事件
    }
}

export async function openFilePreview(entry, force = false) {
    // force=true 是刷新后恢复预览内容，属于后台行为，不应把用户当前所在的标签强行切回 file。
    // 只有用户主动点击文件（force=false）时才切到文件面板。
    if (!force) setSidebarTab('file');
    const alreadyOpen = state.previewOpen;
    if (!alreadyOpen) setFilePreviewOpen(true);
    // 再次点击当前已打开的文件：保持边栏打开，不做处理；刷新恢复时 force 重读内容。
    if (alreadyOpen && state.previewPath === entry.path && !force) return;

    const token = ++state.previewToken;
    state.previewPath = entry.path;
    if (!force) {
        const conv = activeConversationForPreview();
        if (conv) {
            conv.previewPath = entry.path;
            if (!state.tempMode) saveConversations();
        }
    }
    saveUiState();
    state.previewContent = null;
    unsubscribeFilePreview();
    hidePreviewBadge();
    if (els.filePreviewHeader) els.filePreviewHeader.classList.remove('hidden');
    els.filePreviewName.textContent = entry.name;
    els.filePreviewName.title = entry.path;
    els.filePreviewMeta.textContent = entry.path;
    els.filePreviewMeta.title = entry.path;
    renderFilePreviewNote('正在读取文件…');
    els.filePreviewBody.scrollTop = 0;
    els.filePreviewBody.scrollLeft = 0;
    emit('workspace:render');

    try {
        const response = await fetch(API_BASE + '/api/file?path=' + encodeURIComponent(entry.path));
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        if (token !== state.previewToken) return;
        if (!data.exists) {
            renderFilePreviewNote('无法读取该文件');
            return;
        }
        els.filePreviewMeta.textContent = [formatFileSize(data.size), formatFileTime(data.mtime)]
            .filter(Boolean).join(' · ');
        els.filePreviewMeta.title = entry.path;
        renderFilePreviewContent(data, null);
        subscribeFilePreview(entry.path);
    } catch {
        if (token !== state.previewToken) return;
        renderFilePreviewNote('无法读取文件：未连接到文件接口');
    }
}

export function exitFilesMode() {
    if (state.viewMode !== 'files') return;
    state.viewMode = state.filesModePreviousView || 'grouped';
    unsubscribeAllFileDirs();
    state.fileTree.clear();
    state.expandedFiles.clear();
    emit('workspace:render');
    saveUiState();
}

export async function toggleFilesMode() {
    if (state.workspaceSearchOpen) closeMenu('workspaceSearch');
    if (state.workspaceMenuOpen) closeMenu('workspaceMenu');

    if (state.viewMode === 'files') {
        exitFilesMode();
        return;
    }

    state.filesModePreviousView = state.viewMode;
    state.viewMode = 'files';
    unsubscribeAllFileDirs();
    state.fileTree.clear();
    state.expandedFiles.clear();
    saveUiState();
    await loadFileDir('');
}


export const PREVIEW_MIN_WIDTH = 220;
export const PREVIEW_MAX_WIDTH = 760;

export function applyPreviewWidth(width, persist = true) {
    const max = Math.max(PREVIEW_MIN_WIDTH, Math.min(PREVIEW_MAX_WIDTH, window.innerWidth - 520));
    const clamped = Math.round(Math.min(max, Math.max(PREVIEW_MIN_WIDTH, width)));
    // 仅用户拖拽结束（persist=true）才把钳制后的宽度写回状态与存储；
    // 启动/窗口缩放时的临时钳制不改写用户原本偏好的宽度，窗口变宽后还能恢复。
    if (persist) {
        state.previewWidth = clamped;
        saveUiState();
    }
    els.fileSidebar.style.setProperty('--preview-width', clamped + 'px');
    updateSidebarAutoCollapse();
}

export function initFilePreviewResizer() {
    let resizing = false;
    let pendingWidth = null;
    let frame = 0;
    const stop = () => {
        if (!resizing) return;
        resizing = false;
        els.fileSidebar.classList.remove('resizing');
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        if (frame) { cancelAnimationFrame(frame); frame = 0; }
        if (pendingWidth != null) {
            const width = pendingWidth;
            pendingWidth = null;
            // 拖动结束才写一次 sessionStorage（拖动过程中每帧写会卡顿）
            applyPreviewWidth(width, true);
        }
    };

    els.filePreviewResizer.addEventListener('mousedown', event => {
        if (event.button !== 0) return;
        event.preventDefault();
        resizing = true;
        els.fileSidebar.classList.add('resizing');
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'col-resize';
    });

    document.addEventListener('mousemove', event => {
        if (!resizing) return;
        pendingWidth = window.innerWidth - event.clientX;
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (!resizing || pendingWidth == null) return;
            // 拖动中只更新样式与宽度状态，不持久化
            applyPreviewWidth(pendingWidth, false);
        });
    });
    document.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
    // 窗口尺寸变化时重新按当前窗口钳制宽度（不持久化）：窄窗口启动后再拉宽可恢复偏好宽度，
    // 宽窗口启动后再缩窄也不会让侧栏超出视口。
    window.addEventListener('resize', () => applyPreviewWidth(state.previewWidth, false));
}

// 供 shell / conversations 触发空态渲染与按对话恢复预览（避免循环依赖）
on('preview:sync', () => syncPreviewForActiveConversation());
on('preview:ensure', () => {
    if (!state.previewPath) {
        renderFilePreviewEmptyState();
    } else if (state.previewContent === null) {
        const name = state.previewPath.split('/').pop() || state.previewPath;
        openFilePreview({ path: state.previewPath, name, size: 0, mtime: '' }, true);
    }
});
