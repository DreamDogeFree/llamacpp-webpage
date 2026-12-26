import { conversationsForFolder, createFolder, getActiveConversation, sortConversations, switchConversation, toggleFolder } from '../chat/conversations.js';
import { stopGenerationForConv } from '../chat/generation.js';
import { enterChatLayout, enterEmptyLayout, updateButtons } from '../chat/view.js';
import { els } from '../core/dom.js';
import { emit, on } from '../core/events.js';
import { closeMenusExcept, registerMenu } from '../core/menus.js';
import { isConvGenerating, saveConversations, saveFolders, saveToolLogs, saveTrash, saveUiState, state } from '../core/store.js';
import { formatFileSize, formatFileTime, relativeTime } from '../core/utils.js';
import { toggleFileFolder, unsubscribeAllFileDirs } from './files.js';
import { createFileIconElement } from './file-icons.js';
import { openFilePreview } from './preview.js';

// 行菜单当前待执行的重命名/确认回调（菜单 DOM 常驻，回调按打开的对象动态绑定）
export let pendingRowMenuRename = null;
export let pendingRowMenuConfirm = null;
export let rowMenuAnchorRect = null;

export function appendConversationRow(conv, depth = 0) {
    // 行本身是 div[role=button]（内含真正的“更多”按钮，避免 button 嵌套 button），支持键盘 Enter/Space 打开
    const row = document.createElement('div');
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    row.draggable = true;
    row.className = 'conv-item ftree-row ftree-file'
        + (depth > 0 ? ' guided' : '')
        + (!state.tempMode && conv.id === state.activeId ? ' active' : '')
        + (isConvGenerating(conv.id) ? ' generating' : '');
    row.dataset.convId = conv.id;
    row.title = conv.title || '新对话';
    row.style.paddingLeft = (10 + depth * 14) + 'px';
    if (depth > 0) row.style.setProperty('--guide', (17 + (depth - 1) * 14) + 'px');

    // 与文件树行同构：chevron 占位 + 图标 + 名称 + 右侧元信息
    // 聊天对话沿用原气泡图标；工作对话（含旧数据未标 chatMode 的）用终端窗口图标区分
    const isChat = conv.chatMode === 'chat';
    row.dataset.convMode = isChat ? 'chat' : 'work';
    const chevron = document.createElement('span');
    chevron.className = 'ftree-chevron';
    const icon = document.createElement('span');
    icon.className = 'ftree-icon';
    icon.innerHTML = isChat
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 5h16v10H9l-5 4z"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M7.5 9.5l2.5 2.5-2.5 2.5M13 14.5h3.5"/></svg>';
    // 后台生成亮点：会话正在生成时显示一个呼吸小绿点
    let genDot = null;
    if (isConvGenerating(conv.id)) {
        genDot = document.createElement('span');
        genDot.className = 'conv-gen-dot';
        genDot.title = '正在生成';
    }
    const titleSpan = document.createElement('span');
    titleSpan.className = 'conv-title ftree-name';
    titleSpan.textContent = conv.title || '新对话';
    const timeSpan = document.createElement('span');
    timeSpan.className = 'conv-time ftree-meta';
    timeSpan.textContent = relativeTime(conv.updatedAt);
    row.appendChild(chevron);
    row.appendChild(icon);
    if (genDot) row.appendChild(genDot);
    row.appendChild(titleSpan);
    row.appendChild(timeSpan);

    // 置顶效果只在整体时间列表中显示：小图钉固定在最右侧（三点按钮之前）
    if (state.viewMode === 'timeline' && conv.pinned) {
        const pin = document.createElement('span');
        pin.className = 'row-pin';
        pin.title = '已置顶';
        pin.setAttribute('aria-label', '已置顶');
        pin.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M9 4h6l-1 5 3 3v2H7v-2l3-3-1-5z"/><path d="M12 14v6"/></svg>';
        row.appendChild(pin);
    }

    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'row-more';
    more.title = '更多操作';
    more.setAttribute('aria-label', '更多操作');
    more.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
    row.appendChild(more);

    row.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (target && target.closest('.row-more')) {
            event.preventDefault();
            event.stopPropagation();
            openRowMenu({ type: 'conversation', id: conv.id }, target.closest('.row-more'));
            return;
        }
        switchConversation(conv.id);
    });
    row.addEventListener('keydown', event => {
        if (event.target !== row) return;
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            switchConversation(conv.id);
        }
    });
    row.addEventListener('dragstart', event => {
        event.dataTransfer.setData('text/plain', conv.id);
        event.dataTransfer.effectAllowed = 'move';
        row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => row.classList.remove('dragging'));

    els.workspaceTree.appendChild(row);
    applyNameOverflowTitle(titleSpan, conv.title || '新对话');
}

/* ===== 对话/文件夹行三点菜单：重命名、删除进回收站、置顶、解散文件夹 ===== */

export function refreshConversationView() {
    const conv = getActiveConversation();
    emit('messages:render');
    emit('tool-logs:render', false);
    emit('preview:sync');
    if (conv && conv.messages.length) enterChatLayout();
    else enterEmptyLayout();
    updateButtons();
}

export function positionRowMenu() {
    if (!els.rowMenu || !rowMenuAnchorRect) return;
    const menuRect = els.rowMenu.getBoundingClientRect();
    let left = rowMenuAnchorRect.right - menuRect.width;
    left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
    let top = rowMenuAnchorRect.bottom + 6;
    if (top + menuRect.height > window.innerHeight - 8) {
        top = rowMenuAnchorRect.top - menuRect.height - 6;
    }
    top = Math.max(8, top);
    els.rowMenu.style.left = left + 'px';
    els.rowMenu.style.top = top + 'px';
}

export function closeRowMenu() {
    pendingRowMenuRename = null;
    pendingRowMenuConfirm = null;
    rowMenuAnchorRect = null;
    state.rowMenuOpen = false;
    state.rowMenuContext = null;
    if (els.rowMenu) els.rowMenu.classList.add('hidden');
}
registerMenu('rowMenu', closeRowMenu);

export function renderRowMenu() {
    if (!els.rowMenu) return;
    pendingRowMenuRename = null;
    pendingRowMenuConfirm = null;
    els.rowMenuMain.classList.remove('hidden');
    els.rowMenuNameRow.classList.add('hidden');
    els.rowMenuConfirm.classList.add('hidden');
    [els.rowMenuRename, els.rowMenuDelete, els.rowMenuPin, els.rowMenuDissolve]
        .forEach(el => {
            el.classList.add('hidden');
            el.classList.remove('danger');
        });

    const context = state.rowMenuContext;
    if (!context) return closeRowMenu();

    if (context.type === 'conversation') {
        const conv = state.conversations.find(c => c.id === context.id);
        if (!conv) return closeRowMenu();
        els.rowMenuRename.classList.remove('hidden');
        els.rowMenuDelete.classList.remove('hidden');
        els.rowMenuDelete.classList.add('danger');
        els.rowMenuPin.classList.remove('hidden');
        els.rowMenuPin.textContent = conv.pinned ? '取消置顶' : '置顶';
        els.rowMenuPin.title = state.viewMode === 'timeline'
            ? ''
            : '置顶效果在“按整体时间列表”模式下显示';
    } else if (context.type === 'folder') {
        const folder = state.folders.find(f => f.id === context.id);
        if (!folder) return closeRowMenu();
        els.rowMenuRename.classList.remove('hidden');
        els.rowMenuDissolve.classList.remove('hidden');
    }
}

export function openRowMenu(context, anchor) {
    // 临时模式下左侧列表只是参考，不允许改动不会持久化的普通会话
    if (!els.rowMenu || !anchor || state.tempMode) return;
    closeMenusExcept('rowMenu');
    state.rowMenuOpen = true;
    state.rowMenuContext = context;
    rowMenuAnchorRect = anchor.getBoundingClientRect();
    renderRowMenu();
    els.rowMenu.classList.remove('hidden');
    positionRowMenu();
}

export function startRowRename() {
    const context = state.rowMenuContext;
    if (!context) return;
    let current = '';
    if (context.type === 'conversation') {
        const conv = state.conversations.find(c => c.id === context.id);
        if (!conv) return closeRowMenu();
        current = conv.title || '新对话';
        pendingRowMenuRename = name => {
            conv.title = name;
            saveConversations();
            renderWorkspaceTree();
        };
    } else {
        const folder = state.folders.find(f => f.id === context.id);
        if (!folder) return closeRowMenu();
        current = folder.name;
        pendingRowMenuRename = name => {
            folder.name = name;
            saveFolders();
            renderWorkspaceTree();
        };
    }
    els.rowMenuMain.classList.add('hidden');
    els.rowMenuNameRow.classList.remove('hidden');
    els.rowMenuNameInput.value = current;
    positionRowMenu();
    els.rowMenuNameInput.focus();
    els.rowMenuNameInput.select();
}

export function commitRowRename() {
    const name = els.rowMenuNameInput.value.trim();
    if (!name) {
        els.rowMenuNameInput.focus();
        return;
    }
    if (pendingRowMenuRename) pendingRowMenuRename(name);
    closeRowMenu();
}

export function showRowConfirm(message, confirmLabel, onConfirm) {
    els.rowMenuMain.classList.add('hidden');
    els.rowMenuNameRow.classList.add('hidden');
    els.rowMenuConfirm.classList.remove('hidden');
    els.rowMenuConfirmText.textContent = message;
    els.rowMenuConfirmOk.textContent = confirmLabel;
    pendingRowMenuConfirm = onConfirm;
    positionRowMenu();
    els.rowMenuConfirmCancel.focus();
}

export function executeRowConfirm() {
    const action = pendingRowMenuConfirm;
    pendingRowMenuConfirm = null;
    if (action) action();
}

export function requestDeleteConversation(context) {
    const conv = state.conversations.find(c => c.id === context.id);
    if (!conv) return closeRowMenu();
    const title = conv.title || '新对话';
    const wasActive = state.activeId === conv.id;
    showRowConfirm(
        '确定删除对话“' + title + '”？它将进入回收站，不会永久删除。',
        '移入回收站',
        () => {
            stopGenerationForConv(conv.id);
            state.trash.push({ ...conv, deletedAt: Date.now() });
            state.conversations = state.conversations.filter(c => c.id !== conv.id);
            delete state.toolLogs[conv.id];
            delete state.scrollPositions[conv.id];
            saveToolLogs();
            if (wasActive) {
                const sorted = sortConversations([...state.conversations], true);
                state.activeId = sorted.length ? sorted[0].id : null;
            }
            saveTrash();
            saveConversations();
            saveUiState();
            closeRowMenu();
            renderWorkspaceTree();
            if (wasActive) refreshConversationView();
        }
    );
}

export function toggleConversationPin(context) {
    const conv = state.conversations.find(c => c.id === context.id);
    if (!conv) return closeRowMenu();
    conv.pinned = !conv.pinned;
    saveConversations();
    closeRowMenu();
    renderWorkspaceTree();
}

export function requestDissolveFolder(context) {
    const folder = state.folders.find(f => f.id === context.id);
    if (!folder) return closeRowMenu();
    const count = state.conversations.filter(c => c.folderId === folder.id).length;
    showRowConfirm(
        '确定解散文件夹“' + folder.name + '”？其中 ' + count + ' 个对话会移到“未分组”，文件夹会被删除。',
        '解散文件夹',
        () => {
            state.conversations.forEach(conv => {
                if (conv.folderId === folder.id) conv.folderId = null;
            });
            state.folders = state.folders.filter(f => f.id !== folder.id);
            if (state.activeFolderId === folder.id) state.activeFolderId = 'none';
            state.expandedFolders.delete(folder.id);
            state.showAllConversations.delete(folder.id);
            state.expandedFolders.add('none');
            saveConversations();
            saveFolders();
            closeRowMenu();
            renderWorkspaceTree();
        }
    );
}

export function initRowMenu() {
    if (!els.rowMenu) return;
    els.rowMenu.addEventListener('click', event => event.stopPropagation());

    els.rowMenuRename.addEventListener('click', event => {
        event.stopPropagation();
        startRowRename();
    });
    els.rowMenuDelete.addEventListener('click', event => {
        event.stopPropagation();
        if (state.rowMenuContext) requestDeleteConversation(state.rowMenuContext);
    });
    els.rowMenuPin.addEventListener('click', event => {
        event.stopPropagation();
        if (state.rowMenuContext) toggleConversationPin(state.rowMenuContext);
    });
    els.rowMenuDissolve.addEventListener('click', event => {
        event.stopPropagation();
        if (state.rowMenuContext) requestDissolveFolder(state.rowMenuContext);
    });

    els.rowMenuNameConfirm.addEventListener('click', event => {
        event.stopPropagation();
        commitRowRename();
    });
    els.rowMenuNameCancel.addEventListener('click', event => {
        event.stopPropagation();
        closeRowMenu();
    });
    els.rowMenuNameInput.addEventListener('click', event => event.stopPropagation());
    els.rowMenuNameInput.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.key === 'Enter') {
            event.preventDefault();
            commitRowRename();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            closeRowMenu();
        }
    });

    els.rowMenuConfirmCancel.addEventListener('click', event => {
        event.stopPropagation();
        closeRowMenu();
    });
    els.rowMenuConfirmOk.addEventListener('click', event => {
        event.stopPropagation();
        executeRowConfirm();
    });
}

export function appendTreePlaceholder(text, depth) {
    const el = document.createElement('div');
    el.className = 'ftree-placeholder';
    el.style.paddingLeft = (10 + depth * 14) + 'px';
    el.textContent = text;
    els.workspaceTree.appendChild(el);
}

export function fileEntryMatches(entry, query) {
    if (!query) return true;
    if (entry.name.toLowerCase().includes(query)) return true;
    if (entry.type !== 'dir') return false;
    const dir = state.fileTree.get(entry.path);
    if (!dir || dir.status !== 'loaded') return false;
    return dir.entries.some(child => fileEntryMatches(child, query));
}

export function fileDirHasMatchingChild(path, query) {
    const dir = state.fileTree.get(path);
    if (!dir || dir.status !== 'loaded') return false;
    return dir.entries.some(child => fileEntryMatches(child, query));
}

// 名称被省略号截断时才显示完整标题；右侧功能按钮仍保留自己的 title。
// 渲染整棵树时先入队，等全部行插入 DOM 后再统一测量（先集中读、再集中写），
// 避免每 appendChild 一行就读一次 scrollWidth 造成的强制同步重排（Layout Thrashing）。
let overflowQueue = null;

function measureNameOverflow(node, fullName) {
    const truncated = node.scrollWidth > node.clientWidth + 1;
    node.classList.toggle('truncated', truncated);
    if (truncated) node.title = fullName;
    else node.removeAttribute('title');
}

export function applyNameOverflowTitle(node, fullName) {
    if (!node || !fullName) return;
    if (overflowQueue) {
        overflowQueue.push([node, fullName]);
        return;
    }
    measureNameOverflow(node, fullName);
}

function flushOverflowTitles() {
    const queue = overflowQueue;
    overflowQueue = null;
    if (!queue || !queue.length) return;
    // 读阶段：只测量，不写样式
    const flags = queue.map(([node]) => node.scrollWidth > node.clientWidth + 1);
    // 写阶段：统一写 class / title
    queue.forEach(([node, fullName], index) => {
        node.classList.toggle('truncated', flags[index]);
        if (flags[index]) node.title = fullName;
        else node.removeAttribute('title');
    });
}

export function renderFileLevel(dirPath, depth, query) {
    const dir = state.fileTree.get(dirPath);
    if (!dir || dir.status !== 'loaded') return;

    const entries = dir.entries.filter(entry => fileEntryMatches(entry, query));
    if (query && depth > 0 && !entries.length) return;

    for (const entry of entries) {
        const isDir = entry.type === 'dir';
        const row = document.createElement('button');
        row.type = 'button';
        if (isDir) row.setAttribute('aria-expanded', 'false');

        const isExpanded = isDir && state.expandedFiles.has(entry.path);
        const forceExpanded = isDir && !!query && fileDirHasMatchingChild(entry.path, query);
        const showChildren = isExpanded || forceExpanded;
        const visualExpanded = isDir && (query ? (forceExpanded || isExpanded) : isExpanded);

        row.className = 'ftree-row ' + (isDir ? 'ftree-folder' : 'ftree-file')
            + (visualExpanded ? ' expanded' : '')
            + (depth > 0 ? ' guided' : '');
        row.dataset.path = entry.path;
        row.title = entry.name;
        row.style.paddingLeft = (10 + depth * 14) + 'px';
        if (depth > 0) row.style.setProperty('--guide', (17 + (depth - 1) * 14) + 'px');

        const chevron = document.createElement('span');
        chevron.className = 'ftree-chevron';
        if (isDir) {
            chevron.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg>';
        }
        row.appendChild(chevron);

        // 文件图标按名称 / 后缀 / 文件夹名映射到当前风格的图标；文件夹展开时换成打开态
        row.appendChild(createFileIconElement(entry.name, isDir, visualExpanded));

        const name = document.createElement('span');
        name.className = 'ftree-name';
        name.textContent = entry.name;
        row.appendChild(name);

        if (!isDir) {
            const meta = document.createElement('span');
            meta.className = 'ftree-meta';
            meta.textContent = [formatFileSize(entry.size), formatFileTime(entry.mtime)].filter(Boolean).join(' · ');
            row.appendChild(meta);
        }

        if (isDir) {
            row.setAttribute('aria-expanded', visualExpanded ? 'true' : 'false');
            row.addEventListener('click', () => toggleFileFolder(entry.path));
        } else {
            if (state.previewOpen && state.previewPath === entry.path) row.classList.add('active');
            if (state.treeHighlightPath && state.treeHighlightPath === entry.path) row.classList.add('path-highlight');
            row.addEventListener('click', () => openFilePreview(entry));
        }
        els.workspaceTree.appendChild(row);
        applyNameOverflowTitle(name, entry.name);

        if (!showChildren) continue;

        const childDir = state.fileTree.get(entry.path);
        if (!childDir || childDir.status === 'loading') {
            appendTreePlaceholder('正在读取…', depth + 1);
        } else if (childDir.status === 'error') {
            appendTreePlaceholder('无法读取该目录', depth + 1);
        } else if (!childDir.entries.length) {
            if (!query) appendTreePlaceholder('空文件夹', depth + 1);
        } else {
            renderFileLevel(entry.path, depth + 1, query);
        }
    }
}

export function renderWorkspaceTree() {
    overflowQueue = [];
    try {
        buildWorkspaceTree();
    } finally {
        flushOverflowTitles();
    }
}

function buildWorkspaceTree() {
    els.workspaceTree.innerHTML = '';
    const query = state.workspaceSearchOpen && els.workspaceSearchInput
        ? els.workspaceSearchInput.value.trim().toLowerCase()
        : '';
    const limit = 5;

    const inFilesMode = state.viewMode === 'files';
    els.workspaceLabel.textContent = inFilesMode ? '文件' : '工作区';
    els.workspaceSearchInput.placeholder = inFilesMode ? '搜索文件和文件夹' : '搜索会话名称';
    els.workspaceFilesBtn.classList.toggle('active', inFilesMode);

    if (inFilesMode) {
        const root = state.fileTree.get('');
        if (!root || root.status === 'loading') {
            appendTreePlaceholder('正在读取目录…', 0);
            return;
        }
        if (root.status === 'error') {
            appendTreePlaceholder('无法读取目录：未连接到文件接口', 0);
            return;
        }
        if (root.missing) {
            appendTreePlaceholder('工作区不存在或为空', 0);
            return;
        }
        renderFileLevel('', 0, query);
        if (!els.workspaceTree.childElementCount) {
            appendTreePlaceholder(query ? '没有匹配项' : '工作区不存在或为空', 0);
        }
        return;
    }

    if (state.viewMode === 'timeline') {
        const convs = conversationsForFolder('all', query, true);
        const showAll = state.showAllConversations.has('timeline');
        const shown = showAll || convs.length <= limit ? convs : convs.slice(0, limit);
        for (const conv of shown) appendConversationRow(conv);
        if (convs.length > limit) {
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'more-conversations ftree-placeholder';
            more.textContent = showAll ? '收起会话' : `展开其余 ${convs.length - limit} 个会话`;
            more.addEventListener('click', () => {
                if (showAll) state.showAllConversations.delete('timeline');
                else state.showAllConversations.add('timeline');
                renderWorkspaceTree();
            });
            els.workspaceTree.appendChild(more);
        }
        return;
    }

    // 一次遍历统计各分组会话数（避免每个文件夹都 filter 一遍整个列表）
    const folderCounts = new Map([['none', 0]]);
    for (const conv of state.conversations) {
        const key = conv.folderId || 'none';
        folderCounts.set(key, (folderCounts.get(key) || 0) + 1);
    }
    const defs = [
        { id: 'none', name: '未分组', count: folderCounts.get('none') || 0 }
    ];
    for (const folder of state.folders) {
        defs.push({
            id: folder.id,
            name: folder.name,
            count: folderCounts.get(folder.id) || 0
        });
    }

    for (const def of defs) {
        const expanded = query ? true : state.expandedFolders.has(def.id);
        const folderBtn = document.createElement('div');
        folderBtn.setAttribute('role', 'button');
        folderBtn.tabIndex = 0;
        folderBtn.className = 'folder-item ftree-row ftree-folder' +
            (def.id === state.activeFolderId ? ' active' : '') +
            (expanded ? ' expanded' : '');
        folderBtn.dataset.folderId = def.id;
        folderBtn.innerHTML = '';

        // 与文件栏目录树同构：chevron + 图标 + 名称 + 右侧功能
        const chevron = document.createElement('span');
        chevron.className = 'ftree-chevron folder-chevron';
        chevron.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg>';
        const icon = document.createElement('span');
        icon.className = 'ftree-icon';
        icon.innerHTML = '<svg class="folder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h9A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'folder-name ftree-name';
        nameSpan.textContent = def.name;

        // 右侧功能作为整体固定，长名称只在自己的区域里省略
        const actions = document.createElement('span');
        actions.className = 'folder-actions';
        const countSpan = document.createElement('span');
        countSpan.className = 'folder-count ftree-meta';
        countSpan.textContent = String(def.count);
        actions.appendChild(countSpan);

        folderBtn.appendChild(chevron);
        folderBtn.appendChild(icon);
        folderBtn.appendChild(nameSpan);

        // “未分组”是默认分组，不提供重命名/解散；自定义文件夹才有三点菜单
        if (def.id !== 'none') {
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'row-more';
            more.title = '更多操作';
            more.setAttribute('aria-label', '更多操作');
            more.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
            actions.appendChild(more);
        }
        folderBtn.appendChild(actions);

        folderBtn.addEventListener('click', event => {
            const target = event.target instanceof Element ? event.target : null;
            if (target && target.closest('.row-more')) {
                event.preventDefault();
                event.stopPropagation();
                openRowMenu({ type: 'folder', id: def.id }, target.closest('.row-more'));
                return;
            }
            toggleFolder(def.id);
        });
        folderBtn.addEventListener('keydown', event => {
            if (event.target !== folderBtn) return;
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                toggleFolder(def.id);
            }
        });
        folderBtn.addEventListener('dragover', event => {
            event.preventDefault();
            folderBtn.classList.add('drag-over');
        });
        folderBtn.addEventListener('dragleave', () => folderBtn.classList.remove('drag-over'));
        folderBtn.addEventListener('drop', event => {
            event.preventDefault();
            folderBtn.classList.remove('drag-over');
            const convId = event.dataTransfer.getData('text/plain');
            const conv = state.conversations.find(c => c.id === convId);
            if (!conv) return;
            conv.folderId = def.id === 'none' ? null : def.id;
            conv.updatedAt = Date.now();
            saveConversations();
            renderWorkspaceTree();
        });

        els.workspaceTree.appendChild(folderBtn);
        applyNameOverflowTitle(nameSpan, def.name);

        if (!expanded) continue;

        const convs = conversationsForFolder(def.id, query);
        if (!convs.length) {
            appendTreePlaceholder(query && def.count ? '没有匹配的会话' : '空分组', 1);
            continue;
        }
        const showAll = state.showAllConversations.has(def.id);
        const shown = showAll || convs.length <= limit ? convs : convs.slice(0, limit);
        for (const conv of shown) appendConversationRow(conv, 1);

        if (convs.length > limit) {
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'more-conversations ftree-placeholder';
            more.textContent = showAll ? '收起会话' : `展开其余 ${convs.length - limit} 个会话`;
            more.addEventListener('click', () => {
                if (showAll) state.showAllConversations.delete(def.id);
                else state.showAllConversations.add(def.id);
                renderWorkspaceTree();
            });
            els.workspaceTree.appendChild(more);
        }
    }
}

export function openWorkspaceSearch() {
    if (state.workspaceSearchOpen) return;
    closeMenusExcept('workspaceSearch');
    state.workspaceSearchOpen = true;
    els.workspaceBar.classList.add('search-mode');
    els.workspaceSearchInput.value = '';
    els.workspaceSearchInput.tabIndex = 0;
    renderWorkspaceTree();
    els.workspaceSearchInput.focus();
}

export function closeWorkspaceSearch() {
    if (!state.workspaceSearchOpen) return;
    state.workspaceSearchOpen = false;
    els.workspaceBar.classList.remove('search-mode');
    els.workspaceSearchInput.value = '';
    els.workspaceSearchInput.tabIndex = -1;
    els.workspaceSearchInput.blur();
    renderWorkspaceTree();
}

export function toggleWorkspaceSearch() {
    if (state.workspaceSearchOpen) closeWorkspaceSearch();
    else openWorkspaceSearch();
}
registerMenu('workspaceSearch', closeWorkspaceSearch);

export function setViewMode(mode) {
    if (state.viewMode === 'files' && mode !== 'files') {
        unsubscribeAllFileDirs();
        state.fileTree.clear();
        state.expandedFiles.clear();
    }
    state.viewMode = mode;
    closeWorkspaceMenu();
    renderWorkspaceTree();
    saveUiState();
}

export function openWorkspaceMenu() {
    if (state.workspaceMenuOpen) return;
    closeMenusExcept('workspaceMenu');
    state.workspaceMenuOpen = true;
    els.workspaceMenu.classList.remove('hidden');
    els.menuViewTimeline.classList.remove('hidden');
    els.menuViewGrouped.classList.remove('hidden');
    els.menuSeparator.classList.remove('hidden');
    els.menuViewTimeline.classList.toggle('active', state.viewMode === 'timeline');
    els.menuViewGrouped.classList.toggle('active', state.viewMode === 'grouped');
    els.menuNewFolder.classList.remove('hidden');
    els.menuFolderInputRow.classList.add('hidden');
    els.newFolderInput.value = '';
}

export function closeWorkspaceMenu() {
    if (!state.workspaceMenuOpen) return;
    state.workspaceMenuOpen = false;
    els.workspaceMenu.classList.add('hidden');
}
registerMenu('workspaceMenu', closeWorkspaceMenu);

export function showFolderNameInput() {
    els.menuViewTimeline.classList.add('hidden');
    els.menuViewGrouped.classList.add('hidden');
    els.menuSeparator.classList.add('hidden');
    els.menuNewFolder.classList.add('hidden');
    els.menuFolderInputRow.classList.remove('hidden');
    els.newFolderInput.value = '';
    els.newFolderInput.focus();
}

export function commitNewFolder() {
    const name = els.newFolderInput.value.trim();
    if (!name) {
        els.newFolderInput.focus();
        return;
    }
    createFolder(name);
    closeWorkspaceMenu();
}

// 供其它模块触发工作区树重绘（避免直接 import 本模块形成循环依赖）
on('workspace:render', renderWorkspaceTree);
