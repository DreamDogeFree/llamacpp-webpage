import { API_BASE } from '../core/config.js';
import { els } from '../core/dom.js';
import { saveUiState, state } from '../core/store.js';
import { syncPerfPolling } from './perf.js';
import { updateSidebarAutoCollapse } from './collapse.js';
import { emit } from '../core/events.js';

const fileWatchTimers = new Map();
const watchedDirs = new Set();
let watchSource = null;
// 代次：离开文件模式 / 清空树时递增，丢弃在途请求，避免旧工作区数据写回新树
let treeGeneration = 0;

export function bumpFileTreeGeneration() {
    treeGeneration++;
}

function postWatch(add, remove) {
    if (!add.length && !remove.length) return;
    fetch(API_BASE + '/api/files/watch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ add, remove })
    }).catch(() => { });
}

function ensureWatchSource() {
    if (watchSource || typeof EventSource === 'undefined') return;
    try {
        watchSource = new EventSource(API_BASE + '/api/files/watch');
    } catch {
        return;
    }
    watchSource.addEventListener('change', event => {
        if (state.viewMode !== 'files') return;
        let dirPath = '';
        try { dirPath = JSON.parse(event.data).path || ''; } catch { /* 忽略坏帧 */ }
        // 合并短时间内的连续变更事件，避免批量写文件时并发重拉整个展开子树
        const prevTimer = fileWatchTimers.get(dirPath);
        if (prevTimer) clearTimeout(prevTimer);
        fileWatchTimers.set(dirPath, setTimeout(() => {
            fileWatchTimers.delete(dirPath);
            if (state.viewMode !== 'files') return;
            invalidateFileTreeFrom(dirPath);
            emit('workspace:render');
            // 只重绘还不够：已展开的目录要重新拉取，否则用户看到的是空占位。
            // 渲染由 workspace:render 的 rAF 合并，不会每个目录都重建整棵树。
            const targets = [dirPath];
            for (const expanded of Array.from(state.expandedFiles)) {
                if (expanded !== dirPath && (dirPath === '' || expanded.startsWith(dirPath + '/'))) {
                    targets.push(expanded);
                }
            }
            for (const target of targets) loadFileDir(target, { quiet: true });
        }, 120));
    });
    watchSource.onerror = () => {
        // 断线重连后后端已清空 watch 集合，补登记当前订阅
        if (watchSource && watchSource.readyState === EventSource.CONNECTING && watchedDirs.size) {
            postWatch(Array.from(watchedDirs), []);
        }
    };
}

export function unsubscribeFileDir(dirPath) {
    const timer = fileWatchTimers.get(dirPath);
    if (timer) {
        clearTimeout(timer);
        fileWatchTimers.delete(dirPath);
    }
    if (!watchedDirs.delete(dirPath)) return;
    postWatch([], [dirPath]);
}

export function unsubscribeAllFileDirs() {
    for (const timer of fileWatchTimers.values()) clearTimeout(timer);
    fileWatchTimers.clear();
    const all = Array.from(watchedDirs);
    watchedDirs.clear();
    if (all.length) postWatch([], all);
    if (watchSource) {
        watchSource.close();
        watchSource = null;
    }
    bumpFileTreeGeneration();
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
    if (state.viewMode !== 'files' || watchedDirs.has(dirPath)) return;
    ensureWatchSource();
    if (!watchSource) return;
    watchedDirs.add(dirPath);
    postWatch([dirPath], []);
}

function mergeEntries(prev, next) {
    const map = new Map();
    for (const entry of [...prev, ...next]) map.set(entry.path, entry);
    return Array.from(map.values());
}

// 分页加载：append=true 追加下一页；focus=文件名 时后端返回包含该文件的窗口，
// 保证「聊天里点文件链接定位」不会被单目录上限裁掉。
export async function loadFileDir(dirPath, options = {}) {
    const { append = false, focus = '', quiet = false } = options;
    const existing = state.fileTree.get(dirPath);
    if (existing && existing.status === 'loading') return;
    const gen = treeGeneration;
    const prevEntries = append && existing && existing.status === 'loaded' ? existing.entries : [];
    const offset = append ? (existing.nextOffset || prevEntries.length) : 0;
    state.fileTree.set(dirPath, { status: 'loading', entries: prevEntries });
    if (!quiet) emit('workspace:render');

    let url = API_BASE + '/api/files?path=' + encodeURIComponent(dirPath || '');
    if (offset) url += '&offset=' + offset;
    if (focus) url += '&focus=' + encodeURIComponent(focus);

    let node;
    try {
        const response = await fetch(url);
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        if (gen !== treeGeneration || state.viewMode !== 'files') return;
        if (!data.exists) {
            node = dirPath === ''
                ? { status: 'loaded', entries: [], missing: true }
                : { status: 'error', entries: [] };
        } else {
            const entries = (Array.isArray(data.entries) ? data.entries : [])
                .filter(entry => entry.name !== '..');
            const merged = append ? mergeEntries(prevEntries, entries) : entries;
            node = {
                status: 'loaded',
                entries: merged,
                total: Number.isFinite(data.total) ? data.total : merged.length,
                truncated: !!data.truncated,
                nextOffset: Number.isFinite(data.nextOffset) ? data.nextOffset : merged.length
            };
        }
    } catch {
        if (gen !== treeGeneration || state.viewMode !== 'files') return;
        node = { status: 'error', entries: prevEntries };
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
