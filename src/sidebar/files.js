import { API_BASE } from '../core/config.js';
import { els } from '../core/dom.js';
import { saveUiState, state } from '../core/store.js';
import { syncPerfPolling } from './perf.js';
import { updateSidebarAutoCollapse } from './collapse.js';
import { emit } from '../core/events.js';

const fileWatchTimers = new Map();

export function unsubscribeFileDir(dirPath) {
    const timer = fileWatchTimers.get(dirPath);
    if (timer) {
        clearTimeout(timer);
        fileWatchTimers.delete(dirPath);
    }
    const source = state.fileWatchers.get(dirPath);
    if (!source) return;
    try { source.close(); } catch { }
    state.fileWatchers.delete(dirPath);
}

export function unsubscribeAllFileDirs() {
    for (const dirPath of Array.from(state.fileWatchers.keys())) {
        unsubscribeFileDir(dirPath);
    }
}

export function invalidateFileTreeFrom(dirPath) {
    const paths = Array.from(state.fileTree.keys());
    for (const key of paths) {
        if (dirPath === '' || key === dirPath || key.startsWith(dirPath + '/')) {
            state.fileTree.delete(key);
        }
    }
}

export function subscribeFileDir(dirPath) {
    if (state.viewMode !== 'files' || state.fileWatchers.has(dirPath)) return;
    if (typeof EventSource === 'undefined') return;
    let source;
    try {
        source = new EventSource(API_BASE + '/api/files/watch?path=' + encodeURIComponent(dirPath || ''));
    } catch {
        return;
    }
    state.fileWatchers.set(dirPath, source);
    source.addEventListener('change', () => {
        if (state.viewMode !== 'files') return;
        // 合并短时间内的连续变更事件，避免批量写文件时并发重拉整个展开子树
        const prevTimer = fileWatchTimers.get(dirPath);
        if (prevTimer) clearTimeout(prevTimer);
        fileWatchTimers.set(dirPath, setTimeout(() => {
            fileWatchTimers.delete(dirPath);
            if (state.viewMode !== 'files') return;
            invalidateFileTreeFrom(dirPath);
            emit('workspace:render');
            // 只重绘还不够：已展开的目录要重新拉取，否则用户看到的是空占位。
            loadFileDir(dirPath);
            for (const expanded of Array.from(state.expandedFiles)) {
                if (expanded !== dirPath && (dirPath === '' || expanded.startsWith(dirPath + '/'))) {
                    loadFileDir(expanded);
                }
            }
        }, 120));
    });
}

export async function loadFileDir(dirPath) {
    const existing = state.fileTree.get(dirPath);
    if (existing && existing.status === 'loading') return;
    state.fileTree.set(dirPath, { status: 'loading', entries: [] });
    emit('workspace:render');

    let node;
    try {
        const response = await fetch(API_BASE + '/api/files?path=' + encodeURIComponent(dirPath || ''));
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        if (state.viewMode !== 'files') return;
        if (!data.exists) {
            node = dirPath === ''
                ? { status: 'loaded', entries: [], missing: true }
                : { status: 'error', entries: [] };
        } else {
            const entries = (Array.isArray(data.entries) ? data.entries : [])
                .filter(entry => entry.name !== '..');
            node = { status: 'loaded', entries };
        }
    } catch {
        if (state.viewMode !== 'files') return;
        node = { status: 'error', entries: [] };
    }

    state.fileTree.set(dirPath, node);
    if (state.viewMode === 'files') {
        subscribeFileDir(dirPath);
        emit('workspace:render');
    }
}

export function toggleFileFolder(path) {
    if (state.expandedFiles.has(path)) {
        state.expandedFiles.delete(path);
        emit('workspace:render');
        saveUiState();
        return;
    }
    state.expandedFiles.add(path);
    saveUiState();
    const dir = state.fileTree.get(path);
    if (!dir || dir.status === 'error') {
        state.fileTree.delete(path);
        emit('workspace:render');
        loadFileDir(path);
        return;
    }
    emit('workspace:render');
}

export function setFilePreviewOpen(open) {
    state.previewOpen = open;
    saveUiState();
    els.fileSidebar.classList.toggle('open', open);
    els.fileSidebar.setAttribute('aria-hidden', open ? 'false' : 'true');
    updateSidebarAutoCollapse();
    syncPerfPolling();
}
