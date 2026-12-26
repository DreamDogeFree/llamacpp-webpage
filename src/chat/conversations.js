import { stopGenerationForConv } from './generation.js';
import { exitTempMode, makeTempConversation } from './temp-mode.js';
import { autosizeInput, enterChatLayout, enterEmptyLayout, updateButtons } from './view.js';
import { els } from '../core/dom.js';
import { emit } from '../core/events.js';
import { currentViewConvId, saveConversations, saveFolders, saveUiState, state } from '../core/store.js';
import { makeId } from '../core/utils.js';
import { resetChatMode, syncModeSwitch } from '../features/mode-switch.js';
import { exitFilesMode } from '../sidebar/preview.js';

export function ensureMessageIds(conv) {
    if (!conv || !Array.isArray(conv.messages)) return;
    for (const message of conv.messages) {
        if (!message.id) message.id = makeId();
    }
}


export function getActiveConversation() {
    if (state.tempMode) return state.tempConversation;
    return state.conversations.find(c => c.id === state.activeId) || null;
}

export function ensureConversation() {
    let conv = getActiveConversation();
    if (conv) return conv;
    conv = {
        id: makeId(),
        title: '新对话',
        messages: [],
        expertId: 'general',
        // 创建时锁定模式：聊天模式只开放联网/表情工具，工作模式开放全部工具
        chatMode: state.chatMode === 'chat' ? 'chat' : 'work',
        folderId: state.viewMode === 'grouped' && state.activeFolderId !== 'none'
            ? state.activeFolderId
            : null,
        updatedAt: Date.now()
    };
    state.conversations.push(conv);
    state.activeId = conv.id;
    saveConversations();
    syncModeSwitch();
    emit('workspace:render');
    return conv;
}

export function toggleFolder(id) {
    state.activeFolderId = id;
    if (state.expandedFolders.has(id)) state.expandedFolders.delete(id);
    else state.expandedFolders.add(id);
    emit('workspace:render');
}

export function createFolder(name) {
    const folder = { id: makeId(), name, createdAt: Date.now() };
    state.folders.push(folder);
    state.viewMode = 'grouped';
    state.activeFolderId = folder.id;
    state.expandedFolders.add(folder.id);
    saveFolders();
    emit('workspace:render');
}

export function sortConversations(list, pinnedFirst) {
    return list.sort((a, b) => {
        if (pinnedFirst) {
            const pa = a.pinned ? 1 : 0;
            const pb = b.pinned ? 1 : 0;
            if (pa !== pb) return pb - pa;
        }
        return b.updatedAt - a.updatedAt;
    });
}

export function conversationsForFolder(id, query, pinnedFirst = false) {
    let list = [...state.conversations];
    if (id === 'none') {
        list = list.filter(conv => !conv.folderId);
    } else if (id !== 'all') {
        list = list.filter(conv => conv.folderId === id);
    }
    if (query) {
        list = list.filter(conv => (conv.title || '新对话').toLowerCase().includes(query));
    }
    return sortConversations(list, pinnedFirst);
}


export function switchConversation(id) {
    // 切走前记录旧会话的滚动位置（在退出 tempMode 之前，否则 activeId 会先被改掉）
    const prevId = currentViewConvId();
    if (prevId && els.chatScroll) state.scrollPositions[prevId] = els.chatScroll.scrollTop;
    if (state.tempMode) exitTempMode();
    state.activeId = id;
    saveConversations();
    saveUiState();
    // 切回时恢复目标会话上次的滚动位置
    const savedTop = state.scrollPositions[id];
    if (Number.isFinite(savedTop) && savedTop > 0) state.pendingScrollRestore = savedTop;
    emit('workspace:render');
    emit('tool-logs:render', false);
    emit('preview:sync');
    const conv = getActiveConversation();
    emit('messages:render');
    if (conv && conv.messages.length) {
        enterChatLayout();
    } else {
        enterEmptyLayout();
    }
    // 切回来时更新停止按钮（若该会话仍在后台生成，应能点停止）
    updateButtons();
}

export function newChat() {
    // 普通首页新建对话重置为「工作」；临时模式里的新对话保持临时模式自身状态（聊天模式 + 临时标题）
    if (!state.tempMode) resetChatMode();
    // 不再 abort：后台会话继续生成，本会话只是切到空状态
    if (state.viewMode === 'files') exitFilesMode();
    if (state.tempMode) {
        // 临时模式里的“新对话”只重置临时会话，仍然留在临时模式；先中止旧的临时生成任务
        stopGenerationForConv('__temp__');
        state.tempConversation = makeTempConversation();
        delete state.toolLogs.__temp__;
        emit('messages:render');
        emit('tool-logs:render', false);
        emit('preview:sync');
        enterEmptyLayout();
        updateButtons();
        els.promptInput.value = '';
        autosizeInput();
        els.promptInput.focus();
        return;
    }
    state.activeId = null;
    saveUiState();
    emit('workspace:render');
    emit('messages:render');
    emit('tool-logs:render', false);
    emit('preview:sync');
    enterEmptyLayout();
    els.promptInput.value = '';
    autosizeInput();
    els.promptInput.focus();
}
