import { stopGenerationForConv } from './generation.js';
import { exitTempMode, makeTempConversation } from './temp-mode.js';
import { autosizeInput, enterChatLayout, enterEmptyLayout, updateButtons } from './view.js';
import { els } from '../core/dom.js';
import { emit } from '../core/events.js';
import { currentViewConvId, saveConversations, saveFolders, saveToolLogs, saveUiState, state } from '../core/store.js';
import { makeId } from '../core/utils.js';
import { resetChatMode, syncModeSwitch } from '../features/mode-switch.js';
import { exitFilesMode } from '../sidebar/preview.js';

export function ensureMessageIds(conv) {
    if (!conv || !Array.isArray(conv.messages)) return;
    for (const message of conv.messages) {
        if (!message.id) message.id = makeId();
    }
}

// 从系统时间字符串「YYYY-MM-DD HH:MM:SS 星期X」解析时间戳（本地时区），解析失败返回 0
function parseMessageTime(text) {
    const matched = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(String(text || ''));
    if (!matched) return 0;
    return new Date(
        Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]),
        Number(matched[4]), Number(matched[5]), Number(matched[6])
    ).getTime();
}

// 旧会话没有 createdAt：用第一条带时间戳的消息时间兜底，再退到 updatedAt / 当前时间
export function ensureConversationCreatedAt(conv) {
    if (!conv || typeof conv !== 'object') return;
    if (Number.isFinite(conv.createdAt) && conv.createdAt > 0) return;
    let earliest = 0;
    if (Array.isArray(conv.messages)) {
        for (const message of conv.messages) {
            if (!message || typeof message.time !== 'string') continue;
            const ts = parseMessageTime(message.time);
            if (ts && (!earliest || ts < earliest)) earliest = ts;
        }
    }
    conv.createdAt = earliest || (Number.isFinite(conv.updatedAt) && conv.updatedAt > 0 ? conv.updatedAt : Date.now());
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
        createdAt: Date.now(),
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

// 从某条助手消息分支出新会话：新会话 = 原会话历史截断到该消息（含）为止的快照。
// 标题为「原标题-x」（x 从 1 起递增，避开已存在的同名分支）；原会话保持不变。
export function branchConversation(index) {
    if (state.tempMode) return null;
    const conv = getActiveConversation();
    if (!conv || !Array.isArray(conv.messages)) return null;
    if (!Number.isInteger(index) || index < 0 || index >= conv.messages.length) return null;
    // 只允许从模型（助手）气泡分支
    if (conv.messages[index].role !== 'assistant') return null;

    const baseTitle = String(conv.title || '新对话').trim() || '新对话';
    const escaped = baseTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp('^' + escaped + '-(\\d+)$');
    let maxSuffix = 0;
    for (const item of state.conversations) {
        if (!item || typeof item.title !== 'string') continue;
        const matched = pattern.exec(item.title.trim());
        if (matched) maxSuffix = Math.max(maxSuffix, Number(matched[1]));
    }

    // 深拷贝快照并重新分配消息 id，避免与源会话的消息 id 重复
    const messages = conv.messages.slice(0, index + 1).map(message => {
        const copy = JSON.parse(JSON.stringify(message));
        copy.id = makeId();
        return copy;
    });

    const branch = {
        id: makeId(),
        title: baseTitle + '-' + (maxSuffix + 1),
        messages,
        expertId: conv.expertId || 'general',
        chatMode: conv.chatMode === 'chat' ? 'chat' : 'work',
        folderId: conv.folderId || null,
        createdAt: Date.now(),
        updatedAt: Date.now()
    };
    state.conversations.push(branch);
    saveConversations();

    // 工具日志跟着历史一起复制，分支里旧消息的工具调用仍可查看
    if (Array.isArray(state.toolLogs[conv.id]) && state.toolLogs[conv.id].length) {
        state.toolLogs[branch.id] = JSON.parse(JSON.stringify(state.toolLogs[conv.id]));
        saveToolLogs();
    }

    switchConversation(branch.id);
    return branch;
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
