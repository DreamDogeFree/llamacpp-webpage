import { conversationsForFolder, createFolder, getActiveConversation, sortConversations, switchConversation, toggleFolder } from '../chat/conversations.js';
import { stopGenerationForConv } from '../chat/generation.js';
import { enterChatLayout, enterEmptyLayout, updateButtons } from '../chat/view.js';
import { syncTopbarTitle } from '../chat/topbar.js';
import { API_BASE } from '../core/config.js';
import { els } from '../core/dom.js';
import { emit, on } from '../core/events.js';
import { closeMenusExcept, registerMenu } from '../core/menus.js';
import { isConvGenerating, saveConversations, saveFolders, saveToolLogs, saveTrash, saveUiState, state } from '../core/store.js';
import { formatFileSize, formatFileTime, relativeTime } from '../core/utils.js';
import { showToast } from '../features/soft-reload.js';
import { loadFileDir, toggleFileFolder, unsubscribeAllFileDirs } from './files.js';
import { createFileIconElement } from './file-icons.js';
import { openFilePreview } from './preview.js';

// 行菜单当前待执行的确认回调（菜单 DOM 常驻，回调按打开的对象动态绑定）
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
    const titleText = document.createElement('span');
    titleText.className = 'name-scroll';
    titleText.textContent = conv.title || '新对话';
    titleText.dataset.name = conv.title || '新对话';
    titleSpan.appendChild(titleText);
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
        // 双击检测用 click 的 detail：第一次 click 会触发 switchConversation 重建整棵树，
        // 原行被销毁，浏览器不会在同一元素上派发 dblclick；第二次 click 落在新行上且 detail=2。
        if (event.detail >= 2) {
            startInlineRename(row, titleSpan, titleText, conv.title || '新对话', name => {
                conv.title = name;
                saveConversations();
                renderWorkspaceTree();
                syncTopbarTitle();
            });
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
    pendingRowMenuConfirm = null;
    rowMenuAnchorRect = null;
    state.rowMenuOpen = false;
    state.rowMenuContext = null;
    if (els.rowMenu) els.rowMenu.classList.add('hidden');
}
registerMenu('rowMenu', closeRowMenu);

export function renderRowMenu() {
    if (!els.rowMenu) return;
    pendingRowMenuConfirm = null;
    els.rowMenuMain.classList.remove('hidden');
    els.rowMenuConfirm.classList.add('hidden');
    [
        els.rowMenuRename, els.rowMenuDelete, els.rowMenuPin, els.rowMenuDissolve,
        els.rowMenuOpenLocation, els.rowMenuCopyPath, els.rowMenuOpenDefault
    ].forEach(el => {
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
    } else if (context.type === 'file') {
        els.rowMenuOpenLocation.classList.remove('hidden');
        els.rowMenuCopyPath.classList.remove('hidden');
        els.rowMenuOpenDefault.classList.remove('hidden');
    }
}

export function openRowMenu(context, anchor) {
    // 临时模式下不允许改动不会持久化的普通会话；文件操作与会话无关，放行
    if (!els.rowMenu || !anchor || (state.tempMode && context?.type !== 'file')) return;
    closeMenusExcept('rowMenu');
    state.rowMenuOpen = true;
    state.rowMenuContext = context;
    rowMenuAnchorRect = anchor.getBoundingClientRect();
    renderRowMenu();
    els.rowMenu.classList.remove('hidden');
    positionRowMenu();
}

/* ===== 原地重命名：直接在行的名字元素上 contentEditable，不弹新浮层 =====
 * row 为整行（用于加 .renaming 暂停跑马灯），nameBox 为承载溢出的容器，
 * textEl 为内层 .name-scroll（真正可编辑、滚动的元素）。 */
export function startInlineRename(row, nameBox, textEl, original, onCommit) {
    if (!row || !nameBox || !textEl || state.tempMode) return;
    if (textEl.isContentEditable) return;

    closeRowMenu();
    row.classList.add('renaming');
    nameBox.classList.add('renaming');
    nameBox.classList.remove('truncated');
    nameBox.removeAttribute('title');
    textEl.textContent = original;
    textEl.contentEditable = 'true';
    textEl.spellcheck = false;

    let composing = false;
    let finished = false;
    const finish = (commit) => {
        if (finished) return;
        finished = true;
        textEl.removeEventListener('keydown', onKeydown);
        textEl.removeEventListener('blur', onBlur);
        textEl.removeEventListener('paste', onPaste);
        textEl.removeEventListener('compositionstart', onCompStart);
        textEl.removeEventListener('compositionend', onCompEnd);
        textEl.contentEditable = 'false';
        const name = textEl.textContent.replace(/\r?\n/g, ' ').trim();
        if (!commit || !name || name === original) {
            textEl.textContent = original;
            row.classList.remove('renaming');
            nameBox.classList.remove('renaming');
            applyNameOverflowTitle(nameBox, original);
            return;
        }
        // onCommit 会触发 renderWorkspaceTree 重建 DOM，行与名字元素随之刷新
        onCommit(name);
    };
    const onKeydown = event => {
        event.stopPropagation();
        if (event.key === 'Enter' && !composing && !event.isComposing) {
            event.preventDefault();
            finish(true);
        } else if (event.key === 'Escape') {
            event.preventDefault();
            finish(false);
        }
    };
    const onBlur = () => finish(true);
    const onPaste = event => {
        event.preventDefault();
        const text = (event.clipboardData || window.clipboardData).getData('text/plain').replace(/\r?\n/g, ' ');
        if (document.execCommand) document.execCommand('insertText', false, text);
        else textEl.textContent += text;
    };
    const onCompStart = () => { composing = true; };
    const onCompEnd = () => { composing = false; };
    textEl.addEventListener('keydown', onKeydown);
    textEl.addEventListener('blur', onBlur);
    textEl.addEventListener('paste', onPaste);
    textEl.addEventListener('compositionstart', onCompStart);
    textEl.addEventListener('compositionend', onCompEnd);

    textEl.focus();
    const range = document.createRange();
    range.selectNodeContents(textEl);
    const sel = window.getSelection();
    if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
    }
}

// 从下拉菜单「重命名」进入：按 context 找到对应行与名字元素，复用原地重命名
function startRenameFromMenu() {
    const context = state.rowMenuContext;
    if (!context) return closeRowMenu();
    if (context.type === 'conversation') {
        const conv = state.conversations.find(c => c.id === context.id);
        const row = els.workspaceTree.querySelector('.conv-item[data-conv-id="' + CSS.escape(context.id) + '"]');
        if (!conv || !row) return closeRowMenu();
        const nameBox = row.querySelector('.conv-title');
        startInlineRename(row, nameBox, nameBox.querySelector('.name-scroll'), conv.title || '新对话', name => {
            conv.title = name;
            saveConversations();
            renderWorkspaceTree();
            syncTopbarTitle();
        });
    } else if (context.type === 'folder') {
        const folder = state.folders.find(f => f.id === context.id);
        const row = els.workspaceTree.querySelector('.folder-item[data-folder-id="' + CSS.escape(context.id) + '"]');
        if (!folder || !row) return closeRowMenu();
        const nameBox = row.querySelector('.folder-name');
        startInlineRename(row, nameBox, nameBox.querySelector('.name-scroll'), folder.name, name => {
            folder.name = name;
            saveFolders();
            renderWorkspaceTree();
        });
    }
}

export function showRowConfirm(message, confirmLabel, onConfirm) {
    els.rowMenuMain.classList.add('hidden');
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

/* ===== 文件行三点菜单动作：打开文件位置 / 复制路径 / 用默认程序打开 ===== */

async function runFileAction(action) {
    const context = state.rowMenuContext;
    if (!context || context.type !== 'file') return closeRowMenu();
    const relPath = context.path;
    closeRowMenu();
    try {
        const response = await fetch(API_BASE + '/api/file/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: relPath, action })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok === false) {
            throw new Error(data.error?.message || ('HTTP ' + response.status));
        }
        if (action === 'copy-path') {
            const absPath = data.path;
            if (!absPath) throw new Error('未返回文件路径');
            try {
                await navigator.clipboard.writeText(absPath);
            } catch {
                // 非安全上下文回退：临时 textarea + execCommand
                const ta = document.createElement('textarea');
                ta.value = absPath;
                ta.style.cssText = 'position:fixed;opacity:0;left:-9999px;';
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                ta.remove();
            }
            showToast('已复制路径');
        } else if (action === 'reveal') {
            showToast('已打开文件位置');
        } else if (action === 'open') {
            showToast('已用默认程序打开');
        }
    } catch (error) {
        showToast('操作失败：' + (error.message || '未知错误'));
    }
}

export function initRowMenu() {
    if (!els.rowMenu) return;
    els.rowMenu.addEventListener('click', event => event.stopPropagation());

    els.rowMenuOpenLocation.addEventListener('click', event => {
        event.stopPropagation();
        runFileAction('reveal');
    });
    els.rowMenuCopyPath.addEventListener('click', event => {
        event.stopPropagation();
        runFileAction('copy-path');
    });
    els.rowMenuOpenDefault.addEventListener('click', event => {
        event.stopPropagation();
        runFileAction('open');
    });

    els.rowMenuRename.addEventListener('click', event => {
        event.stopPropagation();
        startRenameFromMenu();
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
    const overflow = node.scrollWidth - node.clientWidth;
    const truncated = overflow > 1;
    node.classList.toggle('truncated', truncated);
    if (truncated) {
        node.title = fullName;
        // 跑马灯时长按整段文字宽度线性换算（约 60px/s），长名字不会滚得过快
        node.style.setProperty('--marquee-duration', Math.max(4, node.scrollWidth / 60).toFixed(1) + 's');
    } else {
        node.removeAttribute('title');
        node.style.removeProperty('--marquee-duration');
    }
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
    const metrics = queue.map(([node]) => ({ overflow: node.scrollWidth - node.clientWidth, scrollWidth: node.scrollWidth }));
    // 写阶段：统一写 class / title / 跑马灯时长
    queue.forEach(([node, fullName], index) => {
        const { overflow, scrollWidth } = metrics[index];
        const truncated = overflow > 1;
        node.classList.toggle('truncated', truncated);
        if (truncated) {
            node.title = fullName;
            node.style.setProperty('--marquee-duration', Math.max(4, scrollWidth / 60).toFixed(1) + 's');
        } else {
            node.removeAttribute('title');
            node.style.removeProperty('--marquee-duration');
        }
    });
}

/* ===== 文件模式：扁平行列表 + 按需虚拟滚动 =====
 * 小树（<= 200 行）保留原来的全量 DOM 行为；大目录才启用固定行高虚拟滚动，
 * 只创建可视区 ± overscan 的行，避免几千上万个 DOM 节点卡死主线程。
 */
export const FILE_TREE_ROW_H = 32; // 与 CSS --ftree-row-h 一致
const FILE_TREE_VIRTUAL_THRESHOLD = 200;
const FILE_TREE_OVERSCAN = 12;
let flatFileRows = [];
let virtualSpacer = null;
let virtualSliceFrame = 0;

export function getFlatFileRows() {
    return flatFileRows;
}

function flattenFileRows(dirPath, depth, query, out) {
    const dir = state.fileTree.get(dirPath);
    if (!dir || dir.status !== 'loaded') return out;
    const entries = dir.entries.filter(entry => fileEntryMatches(entry, query));
    if (query && depth > 0 && !entries.length) return out;
    for (const entry of entries) {
        const isDir = entry.type === 'dir';
        const isExpanded = isDir && state.expandedFiles.has(entry.path);
        const forceExpanded = isDir && !!query && fileDirHasMatchingChild(entry.path, query);
        const showChildren = isExpanded || forceExpanded;
        const visualExpanded = isDir && (query ? (forceExpanded || isExpanded) : isExpanded);
        out.push({ kind: 'row', path: entry.path, entry, isDir, depth, isExpanded, forceExpanded, showChildren, visualExpanded });
        if (!showChildren) continue;
        const childDir = state.fileTree.get(entry.path);
        if (!childDir || childDir.status === 'loading') out.push({ kind: 'placeholder', text: '正在读取…', depth: depth + 1 });
        else if (childDir.status === 'error') out.push({ kind: 'placeholder', text: '无法读取该目录', depth: depth + 1 });
        else if (!childDir.entries.length) {
            if (!query) out.push({ kind: 'placeholder', text: '空文件夹', depth: depth + 1 });
        } else {
            flattenFileRows(entry.path, depth + 1, query, out);
        }
    }
    if (!query && dir.truncated) {
        out.push({ kind: 'more', path: dirPath, dirPath, depth, remaining: Math.max(0, (dir.total || dir.entries.length) - dir.entries.length) });
    }
    return out;
}

function createPlaceholderNode(text, depth) {
    const el = document.createElement('div');
    el.className = 'ftree-placeholder';
    el.style.paddingLeft = (10 + depth * 14) + 'px';
    el.textContent = text;
    return el;
}

function createFileRowNode(item) {
    if (item.kind === 'placeholder') return createPlaceholderNode(item.text, item.depth);
    if (item.kind === 'more') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ftree-more-rows';
        btn.style.paddingLeft = (10 + item.depth * 14) + 'px';
        btn.textContent = `显示更多（还有 ${item.remaining} 项）`;
        btn.addEventListener('click', () => loadFileDir(item.dirPath, { append: true }));
        return btn;
    }
    const { entry, isDir, depth, visualExpanded } = item;
    // 文件行用 div[role=button]：内部要放真正的文件操作三点按钮，避免 button 嵌套 button
    const row = document.createElement(isDir ? 'button' : 'div');
    if (isDir) {
        row.type = 'button';
        row.setAttribute('aria-expanded', 'false');
    } else {
        row.setAttribute('role', 'button');
        row.tabIndex = 0;
    }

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
    } else {
        // 文件行在折叠箭头同一位置放三点按钮（悬停显示），点击弹出文件操作菜单
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'ftree-more';
        more.title = '文件操作';
        more.setAttribute('aria-label', '文件操作');
        more.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
        more.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            openRowMenu({ type: 'file', path: entry.path }, more);
        });
        chevron.appendChild(more);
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
        row.addEventListener('keydown', event => {
            if (event.target !== row) return;
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openFilePreview(entry);
            }
        });
    }
    applyNameOverflowTitle(name, entry.name);
    return row;
}

export function renderVirtualSlice() {
    virtualSliceFrame = 0;
    if (!virtualSpacer || !els.workspaceTree.classList.contains('virtualized')) return;
    const rows = flatFileRows;
    const viewTop = els.workspaceTree.scrollTop;
    const viewH = els.workspaceTree.clientHeight || 600;
    const start = Math.max(0, Math.floor(viewTop / FILE_TREE_ROW_H) - FILE_TREE_OVERSCAN);
    const end = Math.min(rows.length, Math.ceil((viewTop + viewH) / FILE_TREE_ROW_H) + FILE_TREE_OVERSCAN);
    overflowQueue = [];
    try {
        const frag = document.createDocumentFragment();
        for (let i = start; i < end; i++) {
            const node = createFileRowNode(rows[i]);
            node.style.position = 'absolute';
            node.style.top = (i * FILE_TREE_ROW_H) + 'px';
            node.style.left = '0';
            node.style.right = '0';
            frag.appendChild(node);
        }
        virtualSpacer.replaceChildren(frag);
    } finally {
        flushOverflowTitles();
    }
}

function scheduleVirtualSlice() {
    if (!virtualSpacer || virtualSliceFrame) return;
    virtualSliceFrame = requestAnimationFrame(renderVirtualSlice);
}

function renderFilesMode(query) {
    const prevScroll = els.workspaceTree.scrollTop;
    const prevAnchor = flatFileRows[Math.floor(prevScroll / FILE_TREE_ROW_H)]?.path || '';
    const root = state.fileTree.get('');
    virtualSpacer = null;
    flatFileRows = [];
    els.workspaceTree.classList.remove('virtualized');
    els.workspaceTree.classList.add('is-files');
    els.workspaceTree.innerHTML = '';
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
    flatFileRows = flattenFileRows('', 0, query, []);
    if (!flatFileRows.length) {
        appendTreePlaceholder(query ? '没有匹配项' : '工作区不存在或为空', 0);
        return;
    }
    if (flatFileRows.length <= FILE_TREE_VIRTUAL_THRESHOLD) {
        overflowQueue = [];
        try {
            for (const item of flatFileRows) els.workspaceTree.appendChild(createFileRowNode(item));
        } finally {
            flushOverflowTitles();
        }
        els.workspaceTree.scrollTop = prevScroll;
        return;
    }
    // 大目录：固定行高虚拟滚动，并保持原顶部可见行不跳动
    els.workspaceTree.classList.add('virtualized');
    virtualSpacer = document.createElement('div');
    virtualSpacer.className = 'ftree-spacer';
    virtualSpacer.style.height = (flatFileRows.length * FILE_TREE_ROW_H) + 'px';
    els.workspaceTree.appendChild(virtualSpacer);
    const newIdx = prevAnchor ? flatFileRows.findIndex(r => r.path === prevAnchor) : -1;
    els.workspaceTree.scrollTop = newIdx >= 0
        ? Math.max(0, newIdx * FILE_TREE_ROW_H - (prevScroll % FILE_TREE_ROW_H))
        : prevScroll;
    renderVirtualSlice();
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
    const query = state.workspaceSearchOpen && els.workspaceSearchInput
        ? els.workspaceSearchInput.value.trim().toLowerCase()
        : '';
    const limit = 5;

    const inFilesMode = state.viewMode === 'files';
    els.workspaceLabel.textContent = inFilesMode ? '文件' : '工作区';
    els.workspaceSearchInput.placeholder = inFilesMode ? '搜索文件和文件夹' : '搜索会话名称';
    els.workspaceFilesBtn.classList.toggle('active', inFilesMode);

    if (inFilesMode) {
        renderFilesMode(query);
        return;
    }

    els.workspaceTree.classList.remove('virtualized', 'is-files');
    virtualSpacer = null;
    els.workspaceTree.innerHTML = '';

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
        // 分组文件夹两态图标：闭合 / 打开，展开时由 CSS 按 .expanded 切换
        icon.innerHTML = '<svg class="folder-icon folder-icon-closed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h9A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>'
            + '<svg class="folder-icon folder-icon-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round"><path transform="translate(12 11.5) scale(0.86) translate(-12 -11.5)" d="M6 14l1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2"/></svg>';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'folder-name ftree-name';
        const folderNameText = document.createElement('span');
        folderNameText.className = 'name-scroll';
        folderNameText.textContent = def.name;
        folderNameText.dataset.name = def.name;
        nameSpan.appendChild(folderNameText);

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
// rAF 合并同一帧内的多次 emit：批量目录加载 / 文件变更不再触发 N 次整树重建
let renderFrame = 0;
on('workspace:render', () => {
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(() => {
        renderFrame = 0;
        renderWorkspaceTree();
    });
});
els.workspaceTree.addEventListener('scroll', scheduleVirtualSlice, { passive: true });
