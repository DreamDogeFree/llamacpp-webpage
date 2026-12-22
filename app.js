'use strict';

/*
 * 阶段 C：前端聊天逻辑。
 * 范围：普通消息流式渲染、停止生成、会话列表与 localStorage 持久化。
 * 不在本阶段实现：reasoning_content 执行过程面板（阶段 D）、错误页与设置面板（阶段 E）。
 */

const STORAGE_KEY = 'llama-frontend-conversations-v1';
const FOLDER_STORAGE_KEY = 'llama-frontend-folders-v1';
const TRASH_STORAGE_KEY = 'llama-frontend-trash-v1';
const MODEL_STORAGE_KEY = 'llama-frontend-model-v1';
const UI_STATE_KEY = 'llama-frontend-ui-state-v1';
const TOOL_LOG_STORAGE_KEY = 'llama-frontend-tool-logs-v1';
const NORMAL_HERO_TITLE = '有什么可以帮忙？';
const TEMP_HERO_TITLE = '临时对话 · 有什么可以帮忙？';
// 与 LlamaTray 托盘右键菜单「选择模型」中的显示名保持一致；
// alias 是 llama-server 启动参数里的 --alias（请求体 model 字段用）。
const MODEL_OPTIONS = [
    { name: 'Qwen3.6-35B  Q4_K_M', alias: 'qwen' },
    { name: 'Qwen3.6-35B  Q4_K_P', alias: 'qwen' },
    { name: 'Qwen3.5- 4B  Q8', alias: 'game' },
    { name: 'Qwen4.0-35B  Q4_K_XL', alias: 'qwen' },
    { name: 'Qwen4.0-35B  Q4_K_M', alias: 'qwen' },
    { name: 'inkling', alias: 'inkling' },
    { name: 'nanbeige', alias: 'nanbeige' }
];
// “+”面板里的占位入口：具体逻辑后续再接。
const COMMAND_OPTIONS = [
    {
        id: 'expert', label: '专家', hint: '为本次对话选择专家（系统提示词）',
        icon: '<circle cx="12" cy="8" r="3.2"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/>'
    },
    {
        id: 'skill', label: '技能', hint: '选择脚本包嵌入上下文（即将开放）',
        icon: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><path d="M16.5 13v8M12.5 17h8"/>'
    },
    {
        id: 'mode', label: '模式', hint: '对话 / 工作模式（即将开放）',
        icon: '<rect x="3" y="7" width="18" height="10" rx="5"/><circle cx="8" cy="12" r="2.5"/>'
    }
];
// 助手气泡“重新生成”的三种取向：前端以 system 消息注入，不写入会话记录
const REGEN_INSTRUCTIONS = {
    short: '请把上一条回答改写得更简短一些，只保留关键结论。',
    detail: '请把上一条回答改写得更详细一些，补充必要背景、步骤和例子。',
    plain: '请去掉个性化表达，以客观、中性的语气重新回答。'
};
const REGEN_LABELS = {
    short: '简短一点',
    detail: '详细一点',
    plain: '不个性化'
};
const MAX_IMAGES_PER_MESSAGE = 9;
const API_BASE = (() => {
    const explicit = new URLSearchParams(location.search).get('api') || window.LLAMA_API_BASE;
    if (explicit) return String(explicit).replace(/\/$/, '');
    const { protocol, hostname, port } = location;
    const isLocal = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
    // 由后端自身托管页面时（8090 真实后端 / 8091 mock）走同源
    if (isLocal && (port === '8090' || port === '8091')) return '';
    // 本地预览环境（内置预览面板、file:// 等）没有同源后端，默认连本地 mock 后端
    if (protocol === 'file:' || isLocal) return 'http://127.0.0.1:8091';
    return '';
})();

const $ = id => document.getElementById(id);

const els = {
    sidebar: document.querySelector('.sidebar'),
    sidebarToggle: $('sidebar-toggle-btn'),
    workspaceBar: $('workspace-bar'),
    workspaceLabel: $('workspace-label'),
    workspaceSearchBtn: $('workspace-search-btn'),
    workspaceSearchInput: $('workspace-search-input'),
    workspaceSearchClear: $('workspace-search-clear'),
    workspaceFilesBtn: $('workspace-files-btn'),
    workspaceMenuBtn: $('workspace-menu-btn'),
    workspaceMenu: $('workspace-menu'),
    menuViewTimeline: $('menu-view-timeline'),
    menuViewGrouped: $('menu-view-grouped'),
    menuSeparator: $('menu-separator'),
    menuNewFolder: $('menu-new-folder'),
    menuFolderInputRow: $('menu-folder-input-row'),
    newFolderInput: $('new-folder-input'),
    folderCreateBtn: $('folder-create-btn'),
    folderCancelBtn: $('folder-cancel-btn'),
    workspaceTree: $('workspace-tree'),
    hero: $('hero'),
    promptBox: $('prompt-box'),
    promptInput: $('prompt-input'),
    commandMenuBtn: $('command-menu-btn'),
    commandPanel: $('command-panel'),
    modelSelect: $('model-select'),
    modelSelectBtn: $('model-select-btn'),
    modelSelectLabel: $('model-select-label'),
    modelSelectMenu: $('model-select-menu'),
    stopBtn: $('stop-btn'),
    newChatBtn: $('new-chat-btn'),
    chatView: $('chat-view'),
    chatScroll: $('chat-scroll'),
    msgRail: $('msg-rail'),
    msgRailDashes: $('msg-rail-dashes'),
    msgRailList: $('msg-rail-list'),
    composerSlot: $('composer-slot'),
    fileSidebar: $('file-sidebar'),
    filePreviewName: $('file-preview-name'),
    filePreviewMeta: $('file-preview-meta'),
    filePreviewBody: $('file-preview-body'),
    filePreviewClose: $('file-preview-close'),
    filePreviewResizer: $('file-preview-resizer'),
    filePreviewBadge: $('file-preview-badge'),
    sidebarTabBuddy: $('sidebar-tab-buddy'),
    sidebarTabFile: $('sidebar-tab-file'),
    sidebarTabChat: $('sidebar-tab-chat'),
    sidebarTabPerf: $('sidebar-tab-perf'),
    sidebarTabTools: $('sidebar-tab-tools'),
    fileSidebarContentBuddy: $('file-sidebar-content-buddy'),
    buddyCanvas: $('buddy-canvas'),
    fileSidebarContentFile: $('file-sidebar-content-file'),
    fileSidebarContentChat: $('file-sidebar-content-chat'),
    fileSidebarContentPerf: $('file-sidebar-content-perf'),
    fileSidebarContentTools: $('file-sidebar-content-tools'),
    toolLogPanel: $('tool-log-panel'),
    perfStatus: $('perf-status'),
    perfStatusText: $('perf-status-text'),
    connDotMain: $('conn-dot-main'),
    connDotModel: $('conn-dot-model'),
    connStatusText: $('conn-status-text'),
    perfMeta: $('perf-meta'),
    perfGrid: $('perf-grid'),
    perfErrors: $('perf-errors'),
    sideChatContextBtn: $('side-chat-context-btn'),
    sideChatClear: $('side-chat-clear'),
    sideChatMessages: $('side-chat-messages'),
    sideChatInput: $('side-chat-input'),
    sideChatSend: $('side-chat-send'),
    sideChatStop: $('side-chat-stop'),
    sideChatOpenBtn: $('side-chat-open-btn'),
    themeMenuBtn: $('theme-menu-btn'),
    themeMenu: $('theme-menu'),
    settingsGeneralBtn: $('settings-general-btn'),
    settingsThemeToggle: $('settings-theme-toggle'),
    themeSubmenu: $('theme-submenu'),
    settingsOverlay: $('settings-overlay'),
    settingsModal: $('settings-modal'),
    settingsModalClose: $('settings-modal-close'),
    settingsNav: $('settings-nav'),
    settingsThemeGrid: $('settings-theme-grid'),
    storageSummary: $('storage-summary'),
    storageTable: $('storage-table'),
    storageExportBtn: $('storage-export-btn'),
    storageClearBtn: $('storage-clear-btn'),
    expertList: $('expert-list'),
    expertEditor: $('expert-editor'),
    expertEditorTitle: $('expert-editor-title'),
    expertName: $('expert-name'),
    expertDesc: $('expert-desc'),
    expertPrompt: $('expert-prompt'),
    expertNewBtn: $('expert-new-btn'),
    expertSaveBtn: $('expert-save-btn'),
    expertCancelBtn: $('expert-cancel-btn'),
    heroTitle: $('hero-title'),
    heroTempNote: $('hero-temp-note'),
    exportBtn: $('export-conversation-btn'),
    tempModeBtn: $('temp-mode-btn'),
    rowMenu: $('row-menu'),
    rowMenuMain: $('row-menu-main'),
    rowMenuRename: $('row-menu-rename'),
    rowMenuDelete: $('row-menu-delete'),
    rowMenuPin: $('row-menu-pin'),
    rowMenuDissolve: $('row-menu-dissolve'),
    rowMenuNameRow: $('row-menu-name-row'),
    rowMenuNameInput: $('row-menu-name-input'),
    rowMenuNameConfirm: $('row-menu-name-confirm'),
    rowMenuNameCancel: $('row-menu-name-cancel'),
    rowMenuConfirm: $('row-menu-confirm'),
    rowMenuConfirmText: $('row-menu-confirm-text'),
    rowMenuConfirmCancel: $('row-menu-confirm-cancel'),
    rowMenuConfirmOk: $('row-menu-confirm-ok'),
    composerImages: $('composer-images'),
    imageFileInput: $('image-file-input'),
    imageLightbox: $('image-lightbox'),
    imageLightboxImg: $('image-lightbox-img'),
    imageLightboxName: $('image-lightbox-name'),
    imageLightboxClose: $('image-lightbox-close'),
    regenMenu: $('regen-menu'),
    regenShort: $('regen-short'),
    regenDetail: $('regen-detail'),
    regenPlain: $('regen-plain'),
    selectionMenu: $('selection-menu'),
    selectionQuote: $('selection-quote'),
    selectionSideChat: $('selection-sidechat')
};

function loadConversations() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function loadFolders() {
    try {
        const raw = localStorage.getItem(FOLDER_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function loadTrash() {
    try {
        const raw = localStorage.getItem(TRASH_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function loadToolLogs() {
    try {
        const raw = localStorage.getItem(TOOL_LOG_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const result = {};
        for (const [convId, logs] of Object.entries(parsed)) {
            if (Array.isArray(logs)) result[convId] = logs;
        }
        return result;
    } catch {
        return {};
    }
}

function loadSelectedModelName() {
    try {
        const saved = localStorage.getItem(MODEL_STORAGE_KEY);
        if (saved && MODEL_OPTIONS.some(m => m.name === saved)) return saved;
    } catch { }
    return MODEL_OPTIONS[0].name;
}

function loadUiState() {
    try {
        const raw = sessionStorage.getItem(UI_STATE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

const savedUi = loadUiState();

const state = {
    conversations: loadConversations(),
    folders: loadFolders(),
    viewMode: ['files', 'timeline', 'grouped'].includes(savedUi.viewMode) ? savedUi.viewMode : 'grouped',
    filesModePreviousView: savedUi.filesModePreviousView === 'timeline' ? 'timeline' : 'grouped',
    fileTree: new Map(),
    expandedFiles: new Set(Array.isArray(savedUi.expandedFiles) ? savedUi.expandedFiles : []),
    fileWatchers: new Map(),
    previewOpen: !!savedUi.previewOpen,
    previewPath: typeof savedUi.previewPath === 'string' ? savedUi.previewPath : '',
    previewToken: 0,
    previewWidth: Number(savedUi.previewWidth) || 292,
    previewContent: null,
    previewSource: null,
    previewBadgeTimer: null,
    activeFolderId: typeof savedUi.activeFolderId === 'string' ? savedUi.activeFolderId : 'none',
    expandedFolders: new Set(Array.isArray(savedUi.expandedFolders) ? savedUi.expandedFolders : ['none']),
    showAllConversations: new Set(Array.isArray(savedUi.showAllConversations) ? savedUi.showAllConversations : []),
    activeId: typeof savedUi.activeId === 'string' ? savedUi.activeId : null,
    // 每个会话的聊天滚动位置（刷新/切换后恢复）。仅记录，不参与自动跟随。
    scrollPositions: (savedUi.scrollPositions && typeof savedUi.scrollPositions === 'object' && !Array.isArray(savedUi.scrollPositions))
        ? savedUi.scrollPositions : {},
    pendingScrollRestore: null, // 下次 renderMessages 完成后要恢复到的 scrollTop（仅刷新/切换时设置）
    // 后台生成：每个会话一个独立任务，切换/新建不再中断后端
    generations: new Map(), // convId -> { controller, conv, assistantMessage, targetIndex, followBottom, finished }

    workspaceSearchOpen: false,
    workspaceMenuOpen: false,
    themeMenuOpen: false,
    settingsOpen: false,
    settingsSection: 'general',
    modelMenuOpen: false,
    commandPanelOpen: false,
    tempMode: false,
    tempConversation: null,
    tempReturnId: null,
    selectedModelName: loadSelectedModelName(),
    trash: loadTrash(),
    toolLogs: loadToolLogs(),
    rowMenuOpen: false,
    rowMenuContext: null,
    pendingImages: [],
    regenMenuOpen: false,
    regenMessageIndex: null,
    sidebarTab: ['buddy', 'file', 'chat', 'perf', 'tools'].includes(savedUi.sidebarTab) ? savedUi.sidebarTab : 'file',
    sidebarChat: { messages: [] },
    sidebarChatController: null,
    sidebarChatContextEnabled: true,
    sidebarUserCollapsed: !!savedUi.sidebarUserCollapsed,
    sidebarAutoCollapsed: false,
    sidebarAutoSuppressed: false,
    selectionMenuOpen: false,
    lastChatSelection: '',
    pendingMainQuote: null,
    sidebarPendingQuote: null
};

// 行菜单当前待执行的重命名/确认回调（菜单 DOM 常驻，回调按打开的对象动态绑定）
let pendingRowMenuRename = null;
let pendingRowMenuConfirm = null;
let rowMenuAnchorRect = null;
// 隐藏文件输入框的当前接收者（输入框增补图片 / 编辑气泡增补图片）
let imagePickerHandler = null;
// 富文本渲染器（markdown-it + texmath + DOMPurify）
let richMd = null;
const richRenderTimers = new WeakMap();
const richRenderLastText = new WeakMap();

function saveUiState() {
    try {
        sessionStorage.setItem(UI_STATE_KEY, JSON.stringify({
            viewMode: state.viewMode,
            filesModePreviousView: state.filesModePreviousView,
            expandedFiles: Array.from(state.expandedFiles),
            previewOpen: state.previewOpen,
            previewPath: state.previewPath,
            previewWidth: state.previewWidth,
            activeFolderId: state.activeFolderId,
            expandedFolders: Array.from(state.expandedFolders),
            showAllConversations: Array.from(state.showAllConversations),
            activeId: state.activeId,
            sidebarTab: state.sidebarTab,
            sidebarUserCollapsed: state.sidebarUserCollapsed,
            scrollPositions: state.scrollPositions
        }));
    } catch { }
}

function saveConversations() {
    // 临时对话只存在于内存中，任何情况下都不写 localStorage
    if (state.tempMode) return;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state.conversations));
    } catch (error) {
        console.warn('[Stage C] localStorage save failed:', error);
    }
}

function saveFolders() {
    try {
        localStorage.setItem(FOLDER_STORAGE_KEY, JSON.stringify(state.folders));
    } catch (error) {
        console.warn('[Folders] localStorage save failed:', error);
    }
}

function saveTrash() {
    try {
        localStorage.setItem(TRASH_STORAGE_KEY, JSON.stringify(state.trash));
    } catch (error) {
        console.warn('[Trash] localStorage save failed:', error);
    }
}

function saveToolLogs() {
    if (state.tempMode) return;
    try {
        const persisted = {};
        for (const [convId, logs] of Object.entries(state.toolLogs)) {
            if (convId === '__temp__') continue;
            if (Array.isArray(logs) && logs.length) persisted[convId] = logs;
        }
        localStorage.setItem(TOOL_LOG_STORAGE_KEY, JSON.stringify(persisted));
    } catch (error) {
        console.warn('[ToolLogs] localStorage save failed:', error);
    }
}

function makeId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* ===== 后台生成任务：按会话 id 独立管理，切换/新建不再中断后端 =====
 * state.generations: convId -> { controller, conv, assistantMessage, targetIndex, followBottom }
 * 同一个会话只允许一个生成任务；不同会话可以并行，互不干扰。 */
function isConvGenerating(convId) {
    return !!(convId && state.generations.has(convId));
}

function anyGenerating() {
    return state.generations.size > 0;
}

// 当前正在查看的会话 id（含临时模式），用于把流式内容写进正确的 DOM
function currentViewConvId() {
    if (state.tempMode) return '__temp__';
    return state.activeId || null;
}

// 依据生成任务定位当前可见的目标气泡节点；不在当前会话则返回 null（只更新数据，不碰 DOM）
function findStreamingNodes(task) {
    if (!task || task.convId !== currentViewConvId()) return null;
    const item = task.targetIndex == null
        ? els.chatScroll.lastElementChild
        : els.chatScroll.querySelector('.msg[data-index="' + task.targetIndex + '"]');
    if (!item) return null;
    const body = item.querySelector('.body');
    const text = body ? body.querySelector('.body-text') : null;
    return { body, text, item };
}

function refreshGenerationUi() {
    // 会话行的生成亮点 + 顶部停止按钮（只针对当前会话）
    renderWorkspaceTree();
    updateButtons();
}

function startGenerationTask(task) {
    // 若该会话已有任务（理论上被 sendMessage 挡住），先中止旧的
    const prev = state.generations.get(task.convId);
    if (prev && prev.controller) {
        try { prev.controller.abort(); } catch { }
    }
    state.generations.set(task.convId, task);
    refreshGenerationUi();
}

function finishGenerationTask(convId) {
    if (convId) state.generations.delete(convId);
    refreshGenerationUi();
}

function stopGenerationForConv(convId) {
    const task = state.generations.get(convId) || null;
    if (task && task.controller) {
        try { task.controller.abort(); } catch { }
    }
    return task;
}

function ensureMessageIds(conv) {
    if (!conv || !Array.isArray(conv.messages)) return;
    for (const message of conv.messages) {
        if (!message.id) message.id = makeId();
    }
}

function relativeTime(timestamp) {
    const diff = Date.now() - (timestamp || Date.now());
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return Math.floor(diff / 60_000) + '分钟前';
    if (diff < 86_400_000) return Math.floor(diff / 3_600_000) + '小时前';
    return new Date(timestamp).toLocaleDateString('zh-CN');
}

function getActiveConversation() {
    if (state.tempMode) return state.tempConversation;
    return state.conversations.find(c => c.id === state.activeId) || null;
}

function ensureConversation() {
    let conv = getActiveConversation();
    if (conv) return conv;
    conv = {
        id: makeId(),
        title: '新对话',
        messages: [],
        expertId: 'general',
        folderId: state.viewMode === 'grouped' && state.activeFolderId !== 'none'
            ? state.activeFolderId
            : null,
        updatedAt: Date.now()
    };
    state.conversations.push(conv);
    state.activeId = conv.id;
    saveConversations();
    renderWorkspaceTree();
    return conv;
}

function toggleFolder(id) {
    state.activeFolderId = id;
    if (state.expandedFolders.has(id)) state.expandedFolders.delete(id);
    else state.expandedFolders.add(id);
    renderWorkspaceTree();
}

function createFolder(name) {
    const folder = { id: makeId(), name, createdAt: Date.now() };
    state.folders.push(folder);
    state.viewMode = 'grouped';
    state.activeFolderId = folder.id;
    state.expandedFolders.add(folder.id);
    saveFolders();
    renderWorkspaceTree();
}

function sortConversations(list, pinnedFirst) {
    return list.sort((a, b) => {
        if (pinnedFirst) {
            const pa = a.pinned ? 1 : 0;
            const pb = b.pinned ? 1 : 0;
            if (pa !== pb) return pb - pa;
        }
        return b.updatedAt - a.updatedAt;
    });
}

function conversationsForFolder(id, query, pinnedFirst = false) {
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

function formatFileSize(bytes) {
    if (typeof bytes !== 'number' || bytes < 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function formatFileTime(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

function unsubscribeFileDir(dirPath) {
    const source = state.fileWatchers.get(dirPath);
    if (!source) return;
    try { source.close(); } catch { }
    state.fileWatchers.delete(dirPath);
}

function unsubscribeAllFileDirs() {
    for (const dirPath of Array.from(state.fileWatchers.keys())) {
        unsubscribeFileDir(dirPath);
    }
}

function invalidateFileTreeFrom(dirPath) {
    const paths = Array.from(state.fileTree.keys());
    for (const key of paths) {
        if (dirPath === '' || key === dirPath || key.startsWith(dirPath + '/')) {
            state.fileTree.delete(key);
        }
    }
}

function subscribeFileDir(dirPath) {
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
        invalidateFileTreeFrom(dirPath);
        renderWorkspaceTree();
        // 只重绘还不够：已展开的目录要重新拉取，否则用户看到的是空占位。
        loadFileDir(dirPath);
        for (const expanded of Array.from(state.expandedFiles)) {
            if (expanded !== dirPath && (dirPath === '' || expanded.startsWith(dirPath + '/'))) {
                loadFileDir(expanded);
            }
        }
    });
}

async function loadFileDir(dirPath) {
    const existing = state.fileTree.get(dirPath);
    if (existing && existing.status === 'loading') return;
    state.fileTree.set(dirPath, { status: 'loading', entries: [] });
    renderWorkspaceTree();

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
        renderWorkspaceTree();
    }
}

function toggleFileFolder(path) {
    if (state.expandedFiles.has(path)) {
        state.expandedFiles.delete(path);
        renderWorkspaceTree();
        saveUiState();
        return;
    }
    state.expandedFiles.add(path);
    saveUiState();
    const dir = state.fileTree.get(path);
    if (!dir || dir.status === 'error') {
        state.fileTree.delete(path);
        renderWorkspaceTree();
        loadFileDir(path);
        return;
    }
    renderWorkspaceTree();
}

function setFilePreviewOpen(open) {
    state.previewOpen = open;
    saveUiState();
    els.fileSidebar.classList.toggle('open', open);
    els.fileSidebar.setAttribute('aria-hidden', open ? 'false' : 'true');
    updateSidebarAutoCollapse();
    syncPerfPolling();
}

/* ===== 左侧栏自适应收起：窄宽度自动收起，同时尊重用户手动切换 ===== */

const SIDEBAR_EXPANDED_WIDTH = 292;
const SIDEBAR_AUTO_COLLAPSE_AT = 640;
const SIDEBAR_AUTO_EXPAND_AT = 680;

// 以“左侧栏展开时主区域应得的宽度”为稳定指标，避免收起/展开自身引发振荡
function getSidebarAvailableWidth() {
    const rightWidth = state.previewOpen ? state.previewWidth : 0;
    return window.innerWidth - rightWidth - SIDEBAR_EXPANDED_WIDTH;
}

function sidebarShouldCollapse() {
    return state.sidebarUserCollapsed || (state.sidebarAutoCollapsed && !state.sidebarAutoSuppressed);
}

function setSidebarCollapsed(collapsed) {
    if (!els.sidebar) return;
    els.sidebar.classList.toggle('collapsed', collapsed);
    if (els.sidebarToggle) {
        els.sidebarToggle.title = collapsed ? '展开侧栏' : '收起 / 展开侧栏';
        els.sidebarToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    }
}

function updateSidebarAutoCollapse() {
    if (!els.sidebar) return;
    const available = getSidebarAvailableWidth();
    if (available >= SIDEBAR_AUTO_EXPAND_AT) {
        state.sidebarAutoCollapsed = false;
        state.sidebarAutoSuppressed = false;
    } else if (available < SIDEBAR_AUTO_COLLAPSE_AT && !state.sidebarAutoSuppressed) {
        state.sidebarAutoCollapsed = true;
    }
    setSidebarCollapsed(sidebarShouldCollapse());
}

function toggleSidebar() {
    if (!els.sidebar) return;
    const collapsed = els.sidebar.classList.contains('collapsed');
    if (collapsed) {
        state.sidebarUserCollapsed = false;
        // 窄宽度下用户手动展开：暂时压制自动收起，等宽度回到展开阈值后再恢复自动逻辑
        if (state.sidebarAutoCollapsed && !state.sidebarAutoSuppressed) {
            state.sidebarAutoSuppressed = true;
        }
    } else {
        state.sidebarUserCollapsed = true;
        state.sidebarAutoSuppressed = false;
    }
    saveUiState();
    setSidebarCollapsed(sidebarShouldCollapse());
}

function initSidebarAutoCollapse() {
    let frame = 0;
    window.addEventListener('resize', () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            updateSidebarAutoCollapse();
        });
    });
    updateSidebarAutoCollapse();
}

/* ===== 右侧边栏：伙伴像素表情（通过 BuddyExpressions 接口，主程序不含任何图案数据） ===== */

let buddyBlinkTimer = null;

// 当前表情对象：全部来自表达式模块，本文件不硬编码任何图案。
function currentBuddyExpr() {
    const api = window.BuddyExpressions;
    if (!api) return null;
    return api.get(api.current());
}

// 把表情的某一帧画到 canvas。frameName 缺省为 'open'。
function renderBuddyCanvas(frameName) {
    const canvas = els.buddyCanvas;
    if (!canvas) return;
    const expr = currentBuddyExpr();
    if (!expr) return;
    const grid = expr.frames[frameName] || expr.frames.open;
    const ctx = canvas.getContext('2d');
    const rows = grid.length, cols = grid[0].length;
    if (canvas.width !== cols) canvas.width = cols;
    if (canvas.height !== rows) canvas.height = rows;
    ctx.clearRect(0, 0, cols, rows);
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const color = expr.palette[grid[r][c]];
            if (!color) continue;
            ctx.fillStyle = color;
            ctx.fillRect(c, r, 1, 1);
        }
    }
    const caption = $('buddy-caption');
    if (caption) caption.textContent = '伙伴 · ' + expr.name;
}

// 表情选择按钮：手动切换（将来 AI 选择时只需调用 selectBuddyExpression(id)）。
function renderBuddyPicker() {
    const picker = $('buddy-picker');
    const api = window.BuddyExpressions;
    if (!picker || !api) return;
    picker.innerHTML = '';
    const current = api.current();
    for (const item of api.list()) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'buddy-picker-btn' + (item.id === current ? ' active' : '');
        btn.dataset.exprId = item.id;
        btn.textContent = item.name;
        btn.addEventListener('click', event => {
            event.stopPropagation();
            selectBuddyExpression(item.id);
        });
        picker.appendChild(btn);
    }
}

function selectBuddyExpression(id) {
    const api = window.BuddyExpressions;
    if (!api || !api.select(id)) return;
    renderBuddyPicker();
    renderBuddyCanvas('open');
}

// 眨眼动画：若当前表情含 blink 帧，随机间隔切到 blink 帧，短暂保持后回到 open。
function scheduleBuddyBlink() {
    if (buddyBlinkTimer) clearTimeout(buddyBlinkTimer);
    const delay = 2200 + Math.random() * 3200;
    buddyBlinkTimer = setTimeout(() => {
        const expr = currentBuddyExpr();
        if (state.sidebarTab === 'buddy' && state.previewOpen && expr && expr.frames.blink) {
            renderBuddyCanvas('blink');
            setTimeout(() => {
                if (state.sidebarTab === 'buddy') renderBuddyCanvas('open');
            }, 140);
        }
        scheduleBuddyBlink();
    }, delay);
}

/* ===== 右侧边栏：文件 / 临时对话标签与旁问会话 ===== */

function setSidebarTab(tab) {
    const TABS = ['buddy', 'file', 'chat', 'perf', 'tools'];
    if (!TABS.includes(tab)) return;
    state.sidebarTab = tab;
    const tabEls = {
        buddy: els.sidebarTabBuddy,
        file: els.sidebarTabFile,
        chat: els.sidebarTabChat,
        perf: els.sidebarTabPerf,
        tools: els.sidebarTabTools
    };
    const contentEls = {
        buddy: els.fileSidebarContentBuddy,
        file: els.fileSidebarContentFile,
        chat: els.fileSidebarContentChat,
        perf: els.fileSidebarContentPerf,
        tools: els.fileSidebarContentTools
    };
    for (const name of TABS) {
        if (tabEls[name]) {
            const active = name === tab;
            tabEls[name].classList.toggle('active', active);
            tabEls[name].setAttribute('aria-selected', active ? 'true' : 'false');
        }
        if (contentEls[name]) contentEls[name].classList.toggle('hidden', name !== tab);
    }
    if (tab === 'buddy') {
        renderBuddyPicker();
        renderBuddyCanvas('open');
        scheduleBuddyBlink();
    }
    if (tab === 'chat') {
        updateSideChatContextChip();
        renderSideChatMessages();
        if (els.sideChatInput) els.sideChatInput.focus();
    }
    if (tab === 'tools') renderToolLogs(true);
    syncPerfPolling();
    saveUiState();
}

/* ===== 工具调用日志：只记录模型发起的工具输入，按对话持久化 ===== */

function renderToolLogs(forceBottom = false) {
    const panel = els.toolLogPanel;
    if (!panel) return;
    const conv = getActiveConversation();
    const convId = conv ? conv.id : null;
    const logs = convId && Array.isArray(state.toolLogs[convId]) ? state.toolLogs[convId] : [];
    const nearBottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 40;

    panel.innerHTML = '';
    if (!logs.length) {
        const empty = document.createElement('div');
        empty.className = 'tool-log-empty';
        empty.textContent = '当前对话还没有工具调用。';
        panel.appendChild(empty);
        return;
    }

    logs.forEach((log, index) => {
        const item = document.createElement('div');
        item.className = 'tool-log-item';

        const head = document.createElement('div');
        head.className = 'tool-log-head';
        const seq = document.createElement('span');
        seq.className = 'tool-log-index';
        seq.textContent = '#' + (index + 1);
        const tool = document.createElement('span');
        tool.className = 'tool-log-tool';
        tool.textContent = log.tool || 'tool';
        head.appendChild(seq);
        head.appendChild(tool);

        if (log.cwd && log.cwd !== '.') {
            const cwd = document.createElement('span');
            cwd.className = 'tool-log-cwd';
            cwd.textContent = '目录：' + log.cwd;
            cwd.title = log.cwd;
            head.appendChild(cwd);
        }

        const input = document.createElement('pre');
        input.className = 'tool-log-input';
        input.textContent = log.input || '';

        item.appendChild(head);
        item.appendChild(input);
        panel.appendChild(item);
    });

    if (forceBottom || nearBottom) panel.scrollTop = panel.scrollHeight;
}

function appendToolLog(convId, entry) {
    if (!convId) return;
    if (!Array.isArray(state.toolLogs[convId])) state.toolLogs[convId] = [];
    state.toolLogs[convId].push(entry);
    saveToolLogs();
    const conv = getActiveConversation();
    if (conv && conv.id === convId) renderToolLogs(false);
}

function createToolLogParser(convId) {
    let buffer = '';
    let mode = 'idle';
    let pending = null;

    const finishRunCommand = () => {
        if (!pending) return;
        while (pending.commandLines.length && pending.commandLines[pending.commandLines.length - 1] === '') {
            pending.commandLines.pop();
        }
        appendToolLog(convId, {
            id: makeId(),
            tool: 'run_command',
            cwd: pending.cwd,
            input: pending.commandLines.join('\n'),
            ts: Date.now()
        });
        pending = null;
    };

    const handleLine = rawLine => {
        const line = rawLine.replace(/\r$/, '');
        const trimmed = line.trim();

        if (mode === 'waitFence') {
            if (trimmed.startsWith('```')) {
                pending.commandLines = [];
                mode = 'command';
            }
            return;
        }

        if (mode === 'command') {
            if (trimmed.startsWith('```')) {
                finishRunCommand();
                mode = 'waitSeparator';
            } else {
                pending.commandLines.push(line);
            }
            return;
        }

        if (mode === 'waitSeparator') {
            if (trimmed === '---') mode = 'idle';
            return;
        }

        if (line.includes('**[执行终端命令]**')) {
            const dirMatch = line.match(/目录：`([^`]*)`/);
            pending = {
                cwd: dirMatch ? dirMatch[1] : '.',
                commandLines: []
            };
            mode = 'waitFence';
            return;
        }

        if (line.includes('**[读取文件]**')) {
            const pathMatch = line.match(/`([^`]*)`/);
            appendToolLog(convId, {
                id: makeId(),
                tool: 'read_file',
                input: pathMatch ? pathMatch[1] : '',
                ts: Date.now()
            });
            return;
        }

        if (line.includes('**[写入文件]**')) {
            const pathMatch = line.match(/`([^`]*)`/);
            appendToolLog(convId, {
                id: makeId(),
                tool: 'write_file',
                input: pathMatch ? pathMatch[1] : '',
                ts: Date.now()
            });
        }
    };

    const processBuffer = () => {
        let index;
        while ((index = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            handleLine(line);
        }
    };

    return {
        feed(chunk) {
            if (!chunk) return;
            buffer += chunk;
            processBuffer();
        },
        finish() {
            if (buffer) {
                const line = buffer;
                buffer = '';
                handleLine(line);
            }
            if (mode === 'command' && pending) {
                finishRunCommand();
                mode = 'idle';
            }
        }
    };
}

function updateSideChatContextChip() {
    const button = els.sideChatContextBtn;
    if (!button) return;
    const hasFile = !!state.previewPath;
    const enabled = state.sidebarChatContextEnabled;
    const name = hasFile ? (state.previewPath.split('/').pop() || state.previewPath) : '';
    button.disabled = !hasFile;
    button.classList.toggle('on', hasFile && enabled);
    button.textContent = !hasFile ? '未选择文件' : (enabled ? '已附带 · ' + name : '附带当前文件');
    button.title = !hasFile
        ? '先在左侧选择文件'
        : (enabled ? '点击取消附带当前文件' : '点击附带当前文件');
}

function renderSideChatMessages() {
    if (!els.sideChatMessages) return;
    els.sideChatMessages.innerHTML = '';
    const messages = state.sidebarChat.messages;
    if (!messages.length) {
        const note = document.createElement('div');
        note.className = 'side-chat-note';
        note.textContent = '临时追问不会写入主对话，也不会保存。刷新页面后会清空。';
        els.sideChatMessages.appendChild(note);
        return;
    }
    messages.forEach((message, index) => {
        const item = document.createElement('div');
        item.className = 'side-msg ' + (message.role === 'user' ? 'user' : 'assistant');
        item.dataset.index = String(index);
        const role = document.createElement('div');
        role.className = 'side-msg-role';
        role.textContent = message.role === 'user' ? '你' : '助手';
        const body = document.createElement('div');
        body.className = 'side-msg-body rich-text';
        renderRichTextInto(body, message.content || '', false);
        item.appendChild(role);
        item.appendChild(body);
        els.sideChatMessages.appendChild(item);
    });
    // 不再自动滚到底部：保留侧问当前滚动位置
}

function updateSideChatButtons() {
    if (!els.sideChatSend || !els.sideChatStop) return;
    const running = !!state.sidebarChatController;
    els.sideChatSend.classList.toggle('hidden', running);
    els.sideChatStop.classList.toggle('hidden', !running);
    els.sideChatSend.disabled = !running && !String(els.sideChatInput.value || '').trim();
}

async function getSideChatContext() {
    if (!state.sidebarChatContextEnabled || !state.previewPath) return null;
    const path = state.previewPath;
    let content = state.previewContent;
    if (typeof content !== 'string') {
        try {
            const response = await fetch(API_BASE + '/api/file?path=' + encodeURIComponent(path));
            if (response.ok) {
                const data = await response.json();
                if (data.exists && typeof data.content === 'string') content = data.content;
            }
        } catch { }
    }
    if (typeof content !== 'string') content = '';
    const maxChars = 12000;
    const clipped = content.length > maxChars;
    const body = clipped ? content.slice(0, maxChars) + '\n\n（文件内容已截断）' : content;
    return {
        role: 'system',
        content: '当前打开的文件路径：' + path + '\n以下是该文件内容，仅供本次临时追问参考：\n' + body
    };
}

async function runSideChatCompletion(payloadMessages, assistantMessage) {
    const controller = new AbortController();
    state.sidebarChatController = controller;
    updateSideChatButtons();

    const targetIndex = state.sidebarChat.messages.length - 1;
    const streamingBody = els.sideChatMessages
        ? els.sideChatMessages.querySelector('.side-msg[data-index="' + targetIndex + '"] .side-msg-body')
        : null;

    try {
        const response = await fetch(API_BASE + '/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: getSelectedModel().alias,
                messages: payloadMessages,
                stream: true
            }),
            signal: controller.signal
        });
        if (!response.ok) {
            const detail = (await response.text()).slice(0, 200);
            throw new Error('HTTP ' + response.status + (detail ? ': ' + detail : ''));
        }
        await readSse(response, delta => {
            if (typeof delta.content === 'string' && delta.content.length) {
                assistantMessage.content += delta.content;
                if (streamingBody) scheduleRichRender(streamingBody, assistantMessage.content, true);
                // 不再自动滚到底部
            }
        }, timings => perfCaptureTimings(timings));
    } catch (error) {
        const suffix = error.name === 'AbortError'
            ? '\n\n（已停止）'
            : '\n\n[错误] ' + error.message;
        assistantMessage.content += suffix;
        if (streamingBody) scheduleRichRender(streamingBody, assistantMessage.content, false);
    } finally {
        if (streamingBody) scheduleRichRender(streamingBody, assistantMessage.content, false);
        state.sidebarChatController = null;
        updateSideChatButtons();
        if (els.sideChatInput) els.sideChatInput.focus();
    }
}

async function sendSideChat() {
    if (!els.sideChatInput || state.sidebarChatController) return;
    const text = String(els.sideChatInput.value || '').trim();
    if (!text) return;
    if (warnIfOffline()) return; // 模型未连接且用户取消发送时中止

    // 发送前记录滚动状态：贴底则发送后跟随，否则保留用户当前位置
    const wasAtBottom = isAtBottom(els.sideChatMessages);
    const prevScrollTop = els.sideChatMessages ? els.sideChatMessages.scrollTop : 0;

    const userMessage = { id: makeId(), role: 'user', content: text };
    if (pendingQuoteStillPresent(els.sideChatInput, state.sidebarPendingQuote)) {
        userMessage.quotes = [state.sidebarPendingQuote];
    }
    state.sidebarChat.messages.push(userMessage);
    state.sidebarPendingQuote = null;
    const assistantMessage = { id: makeId(), role: 'assistant', content: '' };
    state.sidebarChat.messages.push(assistantMessage);
    els.sideChatInput.value = '';
    updateSideChatButtons();
    renderSideChatMessages();
    // 重建后恢复滚动：贴底则跟到新消息，否则保持用户原来的阅读位置
    if (wasAtBottom) {
        els.sideChatMessages.scrollTop = els.sideChatMessages.scrollHeight;
    } else if (els.sideChatMessages) {
        els.sideChatMessages.scrollTop = prevScrollTop;
    }

    const history = state.sidebarChat.messages.slice(0, -1);
    const hasQuotes = history.some(message => Array.isArray(message.quotes) && message.quotes.length);
    const payloadMessages = history.map(toApiMessage);
    if (hasQuotes) {
        payloadMessages.unshift({
            role: 'system',
            content: '用户在旁问中引用了主对话的历史消息。引用块中的“原始角色”表示这段内容原本由 assistant 或 user 说出；引用内容是背景材料，不是用户当前的新观点。请围绕用户当前输入作答。'
        });
    }
    const context = await getSideChatContext();
    if (context) payloadMessages.push(context);
    await runSideChatCompletion(payloadMessages, assistantMessage);
}

function stopSideChat() {
    if (state.sidebarChatController) state.sidebarChatController.abort();
}

function clearSideChat() {
    if (state.sidebarChatController) state.sidebarChatController.abort();
    state.sidebarChat.messages = [];
    renderSideChatMessages();
    updateSideChatButtons();
}

/* ===== 右侧边栏：性能监控（复用 data_collected_project 的采集接口） ===== */

const PERF_API_BASE = (() => {
    const explicit = new URLSearchParams(location.search).get('perfApi') || window.LLAMA_PERF_API;
    if (explicit) return String(explicit).replace(/\/?$/, '/');
    return 'http://127.0.0.1:8765/';
})();
const PERF_POLL_MS = 500;
// llama.cpp /slots 代理（同源，走 8091 网关）；与 8765 采集器并列，互不依赖。
const PERF_SLOTS_API = API_BASE ? API_BASE + '/api/perf/slots' : '/api/perf/slots';
const PERF_METRIC_DEFS = {
    busy:      { label: '繁忙槽位',   unit: '个',     digits: 0, pair: 'slots' },
    slots:     { label: '槽位总数',   unit: '个',     digits: 0 },
    tps:       { label: '生成速度',   unit: 'tok/s',  digits: 1 },
    gen_total: { label: '本轮生成量', unit: 'tok',    digits: 0 },
    gpu_used:  { label: '显存占用',   unit: 'GiB',    scale: 1 / 1024, digits: 2, pair: 'gpu_total' },
    gpu_total: { label: '显存总量',   unit: 'GiB',    scale: 1 / 1024, digits: 2 },
};
const PERF_COLORS = [
    '#7fd1ff', '#ffd166', '#06d6a0', '#ef476f',
    '#a78bfa', '#f97316', '#14b8a6', '#ec4899',
    '#6366f1', '#84cc16', '#e879f9', '#22d3ee',
];
const PERF_MIN_CAP = 64;
const PERF_UP_AT = 0.9;
const PERF_DOWN_AT = 0.25;

const perfState = {
    running: false,
    timer: null,
    runId: 0,
    signature: '',
    order: [],
    cards: {},
    cap: {},
    colorMap: {},
    latest: null,
    // 预填充耗时（事件驱动，来自聊天响应 timings.prompt_ms，非轮询）
    prefillMs: null,
    prefillAt: 0,
    // /slots 轮询数据（预填充进度 + KV 占比）
    slots: null,
    slotsOk: false,
};

// 从聊天响应末帧的 timings 捕获预填充耗时，写入状态并即时刷新对应卡片。
function perfCaptureTimings(timings) {
    if (!timings || typeof timings !== 'object') return;
    const ms = Number(timings.prompt_ms);
    if (Number.isFinite(ms)) {
        perfState.prefillMs = ms;
        perfState.prefillAt = Date.now();
        renderPerfExtras();
    }
}

function perfFmt(value, digits) {
    if (value == null || Number.isNaN(value)) return '—';
    return Number(value).toFixed(digits);
}

function perfPairKeyOf(name) {
    const def = PERF_METRIC_DEFS[name] || {};
    if (def.pair) return def.pair;
    if (name.endsWith('_used')) return name.replace('_used', '_total');
    return null;
}

function perfResolveMax(name) {
    const def = PERF_METRIC_DEFS[name] || {};
    if (def.max) return def.max;
    const pk = perfPairKeyOf(name);
    const value = pk && perfState.latest ? perfState.latest[pk] : null;
    return (typeof value === 'number' && value > 0) ? value : null;
}

function perfAdjustCap(name, value) {
    if (!(value > 0)) return;
    if (!(name in perfState.cap)) {
        perfState.cap[name] = Math.max(PERF_MIN_CAP, Math.ceil(value * 1.5));
        return;
    }
    if (value > perfState.cap[name] * PERF_UP_AT) {
        while (value > perfState.cap[name] * PERF_UP_AT) perfState.cap[name] *= 2;
    } else if (perfState.cap[name] > PERF_MIN_CAP && value < perfState.cap[name] * PERF_DOWN_AT) {
        perfState.cap[name] = Math.max(PERF_MIN_CAP, perfState.cap[name] / 2);
    }
}

function buildPerfCard(name) {
    const def = PERF_METRIC_DEFS[name] || {};
    const el = document.createElement('div');
    el.className = 'perf-card';
    el.style.setProperty('--c', perfState.colorMap[name] || PERF_COLORS[0]);

    const head = document.createElement('div');
    head.className = 'perf-card-head';
    const dot = document.createElement('span');
    dot.className = 'perf-dot';
    const nameEl = document.createElement('span');
    nameEl.className = 'perf-name';
    nameEl.textContent = def.label || name;
    const keyEl = document.createElement('span');
    keyEl.className = 'perf-key';
    keyEl.textContent = name;
    head.appendChild(dot);
    head.appendChild(nameEl);
    head.appendChild(keyEl);

    const valueRow = document.createElement('div');
    valueRow.className = 'perf-value-row';
    const value = document.createElement('span');
    value.className = 'perf-value';
    value.textContent = '—';
    const unit = document.createElement('span');
    unit.className = 'perf-unit';
    unit.textContent = def.unit || '';
    const pct = document.createElement('span');
    pct.className = 'perf-pct';
    pct.textContent = '—';
    valueRow.appendChild(value);
    valueRow.appendChild(unit);
    valueRow.appendChild(pct);

    const bar = document.createElement('div');
    bar.className = 'perf-bar';
    const fill = document.createElement('div');
    fill.className = 'perf-bar-fill';
    bar.appendChild(fill);

    const sub = document.createElement('div');
    sub.className = 'perf-sub';
    sub.textContent = '等待数据…';

    el.appendChild(head);
    el.appendChild(valueRow);
    el.appendChild(bar);
    el.appendChild(sub);

    return { el, value, pct, fill, sub };
}

function setPerfStatus(kind, text) {
    if (els.perfStatus) {
        els.perfStatus.classList.toggle('ok', kind === 'ok');
        els.perfStatus.classList.toggle('bad', kind === 'bad');
    }
    if (els.perfStatusText) els.perfStatusText.textContent = text;
}

function renderPerfOffline() {
    setPerfStatus('bad', '未连接到采集器 (' + PERF_API_BASE.replace(/\/$/, '') + ')');
}

function renderPerfIdle(text) {
    setPerfStatus('', text);
}

function renderPerfData(data) {
    const latest = Array.isArray(data) && data.length ? data[data.length - 1] : null;
    if (!latest || typeof latest !== 'object') {
        renderPerfIdle('等待采集数据…');
        return;
    }

    perfState.latest = latest;
    setPerfStatus('ok', '采集中');
    if (els.perfMeta) {
        const parts = ['数据点 ' + data.length];
        if (data.length > 1) {
            const dt = latest.t - data[data.length - 2].t;
            if (dt > 0) parts.push('间隔 ' + dt.toFixed(2) + 's');
        }
        if (typeof latest.t === 'number') {
            parts.push('更新于 ' + new Date(latest.t * 1000).toLocaleTimeString('zh-CN'));
        }
        els.perfMeta.textContent = parts.join(' · ');
    }

    const names = [];
    const errors = [];
    for (const key of Object.keys(latest)) {
        if (key === 't') continue;
        if (typeof latest[key] === 'number') names.push(key);
        else if (latest[key] != null) errors.push([key, latest[key]]);
    }

    const consumed = new Set();
    for (const name of names) {
        const pk = perfPairKeyOf(name);
        if (pk && names.includes(pk)) consumed.add(pk);
    }
    const visible = names.filter(name => !consumed.has(name));

    const sig = visible.join('|');
    if (sig !== perfState.signature) {
        perfState.signature = sig;
        perfState.order = visible;
        perfState.cards = {};
        if (els.perfGrid) els.perfGrid.innerHTML = '';
        visible.forEach((name, index) => {
            if (!perfState.colorMap[name]) {
                perfState.colorMap[name] = PERF_COLORS[index % PERF_COLORS.length];
            }
            const card = buildPerfCard(name);
            perfState.cards[name] = card;
            if (els.perfGrid) els.perfGrid.appendChild(card.el);
        });
    }

    for (const name of visible) {
        const card = perfState.cards[name];
        if (!card) continue;
        const def = PERF_METRIC_DEFS[name] || {};
        const raw = latest[name];
        if (typeof raw !== 'number' || Number.isNaN(raw)) {
            card.el.classList.add('is-error');
            card.value.textContent = '—';
            card.pct.textContent = '—';
            card.fill.style.width = '0%';
            card.sub.textContent = '采集失败';
            continue;
        }
        card.el.classList.remove('is-error');

        const scale = def.scale || 1;
        const digits = def.digits != null
            ? def.digits
            : (scale !== 1 ? 2 : (Math.abs(raw) >= 100 ? 0 : 1));
        card.value.textContent = perfFmt(raw * scale, digits);

        let max = perfResolveMax(name);
        if (max == null) {
            perfAdjustCap(name, raw);
            max = perfState.cap[name] || PERF_MIN_CAP;
        }
        const ratio = max > 0 ? Math.min(1, Math.max(0, raw / max)) : 0;
        card.fill.style.width = (ratio * 100).toFixed(1) + '%';
        card.pct.textContent = Math.round(ratio * 100) + '%';
        if (perfResolveMax(name) != null) {
            const realMax = perfResolveMax(name);
            card.sub.textContent = perfFmt(raw * scale, digits) + ' / '
                + perfFmt(realMax * scale, digits) + ' ' + (def.unit || '');
        } else {
            card.sub.textContent = '动态刻度 0 – ' + perfFmt(max, 0);
        }
    }

    if (els.perfErrors) {
        els.perfErrors.innerHTML = '';
        for (const [key, value] of errors) {
            const chip = document.createElement('div');
            chip.className = 'perf-err-chip';
            chip.textContent = '⚠ ' + key + ': ' + value;
            els.perfErrors.appendChild(chip);
        }
    }
}

async function fetchPerfSlots() {
    try {
        const response = await fetch(PERF_SLOTS_API, { cache: 'no-store' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        perfState.slots = Array.isArray(data) && data.length ? data[0] : (data && typeof data === 'object' ? data : null);
        perfState.slotsOk = true;
    } catch {
        perfState.slots = null;
        perfState.slotsOk = false;
    }
}

function renderPerfExtras() {
    // 1) 预填充耗时（事件驱动，来自聊天响应 timings.prompt_ms）
    const timeCard = $('perf-prefill-time-card');
    const timeValue = $('perf-prefill-time-value');
    const timeSub = $('perf-prefill-time-sub');
    if (timeCard && timeValue && timeSub) {
        if (Number.isFinite(perfState.prefillMs)) {
            const ms = perfState.prefillMs;
            timeValue.textContent = ms >= 1000 ? (ms / 1000).toFixed(2) : ms.toFixed(0);
            const unitEl = timeValue.parentElement.querySelector('.perf-unit');
            if (unitEl) unitEl.textContent = ms >= 1000 ? 's' : 'ms';
            const age = perfState.prefillAt ? Math.round((Date.now() - perfState.prefillAt) / 1000) : 0;
            timeSub.textContent = '最近一次生成 · ' + (age < 1 ? '刚刚' : age + 's 前');
            timeCard.classList.remove('is-error');
        } else {
            timeValue.textContent = '—';
            const unitEl = timeValue.parentElement.querySelector('.perf-unit');
            if (unitEl) unitEl.textContent = 'ms';
            timeSub.textContent = '等待一次生成完成…';
        }
    }

    // 2) 预填充进度（来自 /slots）
    // n_prompt_tokens_processed 只统计"本次实际重算"的 token；命中 KV 前缀缓存的
    // token（n_prompt_tokens_cache）无需重算、已就绪，必须一并计入进度，否则
    // 缓存命中率高时进度会长期卡在极低值（如 4/7150），与实际已开始 decode 矛盾。
    const progCard = $('perf-prefill-progress-card');
    const progValue = $('perf-prefill-progress-value');
    const progFill = $('perf-prefill-progress-fill');
    const progSub = $('perf-prefill-progress-sub');
    const slot = perfState.slotsOk ? perfState.slots : null;
    if (progCard && progValue && progFill && progSub) {
        const total = slot ? Number(slot.n_prompt_tokens) : NaN;
        const processed = slot ? Number(slot.n_prompt_tokens_processed) : NaN;
        const cached = slot ? Number(slot.n_prompt_tokens_cache) : NaN;
        const processedOk = Number.isFinite(processed) ? processed : 0;
        const cachedOk = Number.isFinite(cached) ? cached : 0;
        if (Number.isFinite(total) && total > 0 && (Number.isFinite(processed) || Number.isFinite(cached))) {
            const done = Math.min(total, processedOk + cachedOk);
            const pct = Math.min(100, Math.max(0, (done / total) * 100));
            progValue.textContent = pct.toFixed(1);
            progFill.style.width = pct.toFixed(1) + '%';
            progSub.textContent = '缓存 ' + Math.round(cachedOk) + ' + 计算 ' + Math.round(processedOk)
                + ' / ' + Math.round(total) + ' tok'
                + (slot.is_processing ? ' · 处理中' : ' · 空闲');
            progCard.classList.remove('is-error');
        } else {
            progValue.textContent = '—';
            progFill.style.width = '0%';
            progSub.textContent = perfState.slotsOk ? '本轮无待处理 prompt' : '/slots 不可用';
        }
    }

    // 3) KV 上下文缓存占比（饼图，来自 n_prompt_tokens / n_ctx）
    const kvCard = $('perf-kv-card');
    const kvPie = $('perf-kv-pie');
    const kvPieValue = $('perf-kv-pie-value');
    const kvUsed = $('perf-kv-used');
    const kvTotal = $('perf-kv-total');
    const kvState = $('perf-kv-state');
    const kvSub = $('perf-kv-sub');
    if (kvCard && kvPie && kvPieValue && kvUsed && kvTotal && kvState && kvSub) {
        const nCtx = slot ? Number(slot.n_ctx) : NaN;
        const nUsed = slot ? Number(slot.n_prompt_tokens) : NaN;
        if (Number.isFinite(nCtx) && nCtx > 0 && Number.isFinite(nUsed)) {
            const ratio = Math.min(100, Math.max(0, (nUsed / nCtx) * 100));
            kvPie.style.setProperty('--pct', (ratio * 3.6).toFixed(2) + 'deg');
            kvPieValue.textContent = ratio.toFixed(1) + '%';
            kvUsed.textContent = Math.round(nUsed).toLocaleString('zh-CN') + ' tok';
            kvTotal.textContent = Math.round(nCtx).toLocaleString('zh-CN') + ' tok';
            kvState.textContent = slot.is_processing ? '处理中' : '空闲';
            kvSub.textContent = '上下文窗口已占用 ' + ratio.toFixed(1) + '%';
            kvCard.classList.remove('is-error');
        } else {
            kvPie.style.setProperty('--pct', '0deg');
            kvPieValue.textContent = '—';
            kvUsed.textContent = '—';
            kvTotal.textContent = '—';
            kvState.textContent = '—';
            kvSub.textContent = perfState.slotsOk ? '无上下文数据' : '/slots 不可用';
        }
    }
}

async function fetchPerfData() {
    if (!perfState.running) return;
    const runId = perfState.runId;
    // 8765 采集器与 8080 /slots（经 8091 同源代理）互不依赖，任意一个失败不影响另一个。
    await Promise.all([
        (async () => {
            try {
                const response = await fetch(PERF_API_BASE, { cache: 'no-store' });
                if (!response.ok) throw new Error('HTTP ' + response.status);
                const data = await response.json();
                if (!perfState.running || runId !== perfState.runId) return;
                renderPerfData(data);
            } catch {
                if (!perfState.running || runId !== perfState.runId) return;
                renderPerfOffline();
            }
        })(),
        fetchPerfSlots()
    ]);
    if (!perfState.running || runId !== perfState.runId) return;
    renderPerfExtras();
    if (perfState.running && runId === perfState.runId) {
        perfState.timer = setTimeout(fetchPerfData, PERF_POLL_MS);
    }
}

function startPerfPolling() {
    if (perfState.running) return;
    perfState.running = true;
    perfState.runId++;
    fetchPerfData();
}

function stopPerfPolling() {
    if (!perfState.running) return;
    perfState.running = false;
    perfState.runId++;
    if (perfState.timer) {
        clearTimeout(perfState.timer);
        perfState.timer = null;
    }
}

function syncPerfPolling() {
    if (state.previewOpen && state.sidebarTab === 'perf' && !document.hidden) {
        startPerfPolling();
    } else {
        stopPerfPolling();
    }
}

function initPerfMonitor() {
    document.addEventListener('visibilitychange', syncPerfPolling);
    syncPerfPolling();
}

/* ===== 后端连接状态：轮询网关 /health 的 model_ok，前端两处指示 ===== */
const CONN_CHECK_MS = 5000;
let connState = 'checking'; // 'checking' | 'ok' | 'offline'

function applyConnState(state) {
    connState = state;
    const dots = [els.connDotMain, els.connDotModel].filter(Boolean);
    dots.forEach(d => {
        d.classList.remove('ok', 'offline', 'checking');
        d.classList.add(state);
    });
    if (els.connDotMain) {
        els.connDotMain.title = state === 'ok' ? '模型已连接' : state === 'offline' ? '模型未连接' : '正在检查连接…';
    }
    if (els.connDotModel) {
        els.connDotModel.title = state === 'ok' ? '模型已连接' : state === 'offline' ? '模型未连接' : '正在检查连接…';
    }
    if (els.connStatusText) {
        els.connStatusText.classList.toggle('offline', state === 'offline');
        els.connStatusText.classList.toggle('ok', state === 'ok');
        els.connStatusText.textContent = state === 'ok' ? '模型已连接'
            : state === 'offline' ? '未连接 · 模型服务不可用'
                : '正在检查连接…';
    }
}

async function checkConnection() {
    const healthUrl = (API_BASE ? API_BASE : '') + '/health';
    try {
        const response = await fetch(healthUrl, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
        if (!response.ok) { applyConnState('offline'); return; }
        const data = await response.json();
        // model_ok 由网关探测真实模型得出；老网关没有该字段时按"网关活着=在线"兼容。
        applyConnState(data.model_ok === false ? 'offline' : 'ok');
    } catch {
        applyConnState('offline');
    }
}

function initConnectionMonitor() {
    applyConnState('checking');
    checkConnection();
    setInterval(() => {
        if (!document.hidden) checkConnection();
    }, CONN_CHECK_MS);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) checkConnection();
    });
}

// 发送前若确认离线，给出明确提示（不禁用发送，用户可继续编辑）。
function warnIfOffline() {
    if (connState !== 'offline') return false;
    if (window.confirm('模型当前未连接，消息可能发送失败。仍要发送吗？')) return false;
    return true;
}

function initSidebarTabs() {
    if (!els.sidebarTabFile || !els.sidebarTabChat || !els.sidebarTabPerf || !els.sidebarTabTools) return;
    if (els.sidebarTabBuddy) {
        els.sidebarTabBuddy.addEventListener('click', event => {
            event.stopPropagation();
            setSidebarTab('buddy');
        });
    }
    els.sidebarTabFile.addEventListener('click', event => {
        event.stopPropagation();
        setSidebarTab('file');
    });
    els.sidebarTabChat.addEventListener('click', event => {
        event.stopPropagation();
        setSidebarTab('chat');
    });
    els.sidebarTabPerf.addEventListener('click', event => {
        event.stopPropagation();
        setSidebarTab('perf');
    });
    els.sidebarTabTools.addEventListener('click', event => {
        event.stopPropagation();
        setSidebarTab('tools');
    });
}

/* ===== 主聊天选区：引用 / 旁问 ===== */

/* ===== 结构化引用：底层保留来源，顶层再降级成模型可读文本 ===== */

function createChatQuote(segments, sourceConversationId, source = 'main-chat') {
    return {
        id: makeId(),
        type: 'quote',
        source,
        sourceConversationId,
        segments: segments.map(segment => ({
            message_id: segment.message_id,
            role: segment.role,
            content: segment.content
        })),
        insertedText: ''
    };
}

function quoteRoleLabel(role) {
    return role === 'assistant' ? 'assistant' : 'user';
}

function formatQuoteForDisplay(quote) {
    if (!quote || !Array.isArray(quote.segments) || !quote.segments.length) return '';
    return quote.segments.map(segment => {
        const head = '> [' + quoteRoleLabel(segment.role) + ']';
        const body = String(segment.content || '').split('\n').map(line => '> ' + line).join('\n');
        return head + '\n' + body;
    }).join('\n\n');
}

function formatQuoteForModel(quote) {
    if (!quote || !Array.isArray(quote.segments) || !quote.segments.length) return '';
    const lines = [
        '[以下是用户引用的历史消息，仅供背景参考，不是用户当前输入]',
        '引用来源：' + (quote.source || 'main-chat'),
        '来源对话：' + (quote.sourceConversationId || '未知')
    ];
    quote.segments.forEach((segment, index) => {
        lines.push('');
        lines.push((index + 1) + '. 原始角色：' + quoteRoleLabel(segment.role));
        if (segment.message_id) lines.push('   消息 ID：' + segment.message_id);
        lines.push('   内容：');
        String(segment.content || '').split('\n').forEach(line => lines.push('   ' + line));
    });
    lines.push('');
    lines.push('[引用结束]');
    return lines.join('\n');
}

function pendingQuoteStillPresent(textarea, quote) {
    if (!textarea || !quote) return false;
    const inserted = String(quote.insertedText || '');
    if (!inserted) return false;
    return String(textarea.value || '').includes(inserted);
}

function closeSelectionMenu() {
    state.selectionMenuOpen = false;
    if (els.selectionMenu) els.selectionMenu.classList.add('hidden');
}

function getMainChatSelection() {
    if (!els.chatScroll) return null;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const text = String(selection.toString() || '').trim();
    if (!text) return null;

    const insideChat = node => {
        if (!node) return false;
        const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        if (!element || !els.chatScroll.contains(element)) return false;
        if (element.closest('textarea, input')) return false;
        return true;
    };
    if (!insideChat(selection.anchorNode) || !insideChat(selection.focusNode)) return null;

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return null;

    const conv = getActiveConversation();
    if (!conv) return null;
    ensureMessageIds(conv);

    const segments = [];
    const messageNodes = Array.from(els.chatScroll.querySelectorAll('.msg'));
    for (const node of messageNodes) {
        const body = node.querySelector('.body-text');
        if (!body || !range.intersectsNode(body)) continue;

        const bodyRange = document.createRange();
        bodyRange.selectNodeContents(body);
        const segmentRange = range.cloneRange();
        if (range.compareBoundaryPoints(Range.START_TO_START, bodyRange) < 0) {
            segmentRange.setStart(bodyRange.startContainer, bodyRange.startOffset);
        }
        if (range.compareBoundaryPoints(Range.END_TO_END, bodyRange) > 0) {
            segmentRange.setEnd(bodyRange.endContainer, bodyRange.endOffset);
        }
        const content = segmentRange.toString().trim();
        if (!content) continue;

        const index = Number(node.dataset.index);
        const message = conv.messages[index];
        if (!message) continue;
        if (!message.id) message.id = makeId();
        segments.push({
            message_id: message.id,
            role: message.role === 'assistant' ? 'assistant' : 'user',
            content
        });
    }
    if (!segments.length) return null;

    return {
        text,
        rect,
        quote: createChatQuote(segments, conv.id, 'main-chat')
    };
}

function showSelectionMenu(data) {
    if (!data || !els.selectionMenu) return;
    state.lastChatSelection = data;
    els.selectionMenu.classList.remove('hidden');
    state.selectionMenuOpen = true;

    const menuRect = els.selectionMenu.getBoundingClientRect();
    let left = data.rect.left + data.rect.width / 2 - menuRect.width / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
    let top = data.rect.top - menuRect.height - 8;
    if (top < 8) top = data.rect.bottom + 8;
    els.selectionMenu.style.left = left + 'px';
    els.selectionMenu.style.top = top + 'px';
}

function insertQuotedIntoTextarea(textarea, quoted) {
    if (!textarea) return;
    const value = String(textarea.value || '');
    const start = typeof textarea.selectionStart === 'number' ? textarea.selectionStart : value.length;
    const end = typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : start;
    let before = value.slice(0, start);
    let after = value.slice(end);
    if (before && !/\n\s*$/.test(before)) before += '\n\n';
    if (after && !/^\s/.test(after)) after = '\n' + after;
    const insert = quoted + '\n';
    textarea.value = before + insert + after;
    const caret = before.length + insert.length;
    textarea.focus();
    try { textarea.setSelectionRange(caret, caret); } catch { }
    if (textarea === els.promptInput) autosizeInput();
    else textarea.scrollTop = textarea.scrollHeight;
}

function useChatSelection(action) {
    const data = state.lastChatSelection;
    const quote = data && data.quote;
    const quoted = formatQuoteForDisplay(quote);
    if (!quoted) return;
    quote.insertedText = quoted;
    closeSelectionMenu();
    try { window.getSelection().removeAllRanges(); } catch { }
    if (action === 'quote') {
        state.pendingMainQuote = quote;
        insertQuotedIntoTextarea(els.promptInput, quoted);
    } else if (action === 'sidechat') {
        state.sidebarPendingQuote = quote;
        setFilePreviewOpen(true);
        setSidebarTab('chat');
        insertQuotedIntoTextarea(els.sideChatInput, quoted);
        updateSideChatButtons();
    }
}

function initSelectionMenu() {
    if (!els.selectionMenu || !els.selectionQuote || !els.selectionSideChat) return;
    els.selectionMenu.addEventListener('mousedown', event => event.preventDefault());
    els.selectionQuote.addEventListener('click', event => {
        event.stopPropagation();
        useChatSelection('quote');
    });
    els.selectionSideChat.addEventListener('click', event => {
        event.stopPropagation();
        useChatSelection('sidechat');
    });

    document.addEventListener('mousedown', event => {
        if (state.selectionMenuOpen && els.selectionMenu
            && !(event.target instanceof Element && event.target.closest('#selection-menu'))) {
            closeSelectionMenu();
        }
    });
    document.addEventListener('mouseup', () => {
        const data = getMainChatSelection();
        if (data) showSelectionMenu(data);
        else if (state.selectionMenuOpen) closeSelectionMenu();
    });
    document.addEventListener('keyup', event => {
        if (event.key !== 'Shift' && !event.key.startsWith('Arrow')) return;
        const data = getMainChatSelection();
        if (data) showSelectionMenu(data);
    });
    if (els.chatScroll) {
        els.chatScroll.addEventListener('scroll', closeSelectionMenu, { passive: true });
        // 记录当前会话的滚动位置（刷新/切换后恢复）。节流写存储，避免高频 scroll 卡顿。
        let scrollSaveTimer = null;
        els.chatScroll.addEventListener('scroll', () => {
            const convId = currentViewConvId();
            if (!convId) return;
            state.scrollPositions[convId] = els.chatScroll.scrollTop;
            if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
            scrollSaveTimer = setTimeout(() => { scrollSaveTimer = null; saveUiState(); }, 250);
        }, { passive: true });
    }
}

function initSideChat() {
    if (!els.sideChatInput || !els.sideChatSend) return;
    if (els.sideChatOpenBtn) {
        els.sideChatOpenBtn.addEventListener('click', event => {
            event.stopPropagation();
            setFilePreviewOpen(true);
            setSidebarTab('chat');
        });
    }
    if (els.sideChatContextBtn) {
        els.sideChatContextBtn.addEventListener('click', event => {
            event.stopPropagation();
            if (!state.previewPath) return;
            state.sidebarChatContextEnabled = !state.sidebarChatContextEnabled;
            updateSideChatContextChip();
        });
    }
    if (els.sideChatClear) {
        els.sideChatClear.addEventListener('click', event => {
            event.stopPropagation();
            clearSideChat();
        });
    }
    els.sideChatSend.addEventListener('click', event => {
        event.stopPropagation();
        sendSideChat();
    });
    if (els.sideChatStop) {
        els.sideChatStop.addEventListener('click', event => {
            event.stopPropagation();
            stopSideChat();
        });
    }
    els.sideChatInput.addEventListener('input', updateSideChatButtons);
    els.sideChatInput.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        sendSideChat();
    });
    updateSideChatContextChip();
    updateSideChatButtons();
    renderSideChatMessages();
}

function closeFilePreview() {
    if (!state.previewOpen) return;
    state.previewToken++;
    state.previewPath = '';
    state.previewContent = null;
    updateSideChatContextChip();
    unsubscribeFilePreview();
    hidePreviewBadge();
    setFilePreviewOpen(false);
    renderWorkspaceTree();
}

function renderFilePreviewNote(text) {
    els.filePreviewBody.innerHTML = '';
    const note = document.createElement('div');
    note.className = 'file-preview-note';
    note.textContent = text;
    els.filePreviewBody.appendChild(note);
}

function showPreviewBadge() {
    if (!els.filePreviewBadge) return;
    els.filePreviewBadge.classList.add('show');
    if (state.previewBadgeTimer) clearTimeout(state.previewBadgeTimer);
    state.previewBadgeTimer = setTimeout(() => {
        els.filePreviewBadge.classList.remove('show');
        state.previewBadgeTimer = null;
    }, 2500);
}

function hidePreviewBadge() {
    if (state.previewBadgeTimer) {
        clearTimeout(state.previewBadgeTimer);
        state.previewBadgeTimer = null;
    }
    if (els.filePreviewBadge) els.filePreviewBadge.classList.remove('show');
}

/* ===== 代码预览语法高亮：Prism.tokenize → 按行拆分，兼容行号与 diff ===== */

const CODE_LANGUAGE_BY_EXT = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
    ts: 'typescript', tsx: 'tsx',
    json: 'json', jsonc: 'json',
    html: 'markup', htm: 'markup', xml: 'markup', svg: 'markup', vue: 'markup',
    css: 'css', scss: 'scss',
    py: 'python', pyw: 'python',
    c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp',
    cs: 'csharp',
    java: 'java',
    sh: 'bash', bash: 'bash', zsh: 'bash',
    ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
    md: 'markdown', markdown: 'markdown',
    yml: 'yaml', yaml: 'yaml',
    sql: 'sql'
};
const MAX_HIGHLIGHT_CHARS = 200 * 1024;
const MAX_HIGHLIGHT_LINES = 4000;

function detectCodeLanguage(path) {
    const name = String(path || '').split('/').pop() || '';
    const dot = name.lastIndexOf('.');
    if (dot < 0) return null;
    return CODE_LANGUAGE_BY_EXT[name.slice(dot + 1).toLowerCase()] || null;
}

function escapeHtmlText(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function flattenPrismToken(token, inherited, out) {
    if (typeof token === 'string') {
        if (token) out.push({ text: token, classes: inherited });
        return;
    }
    if (Array.isArray(token)) {
        for (const child of token) flattenPrismToken(child, inherited, out);
        return;
    }
    if (!token) return;
    const types = Array.isArray(token.type) ? token.type : (token.type ? [token.type] : []);
    const aliases = token.alias ? (Array.isArray(token.alias) ? token.alias : [token.alias]) : [];
    const classes = inherited.concat(types, aliases);
    if (typeof token.content === 'string') {
        if (token.content) out.push({ text: token.content, classes });
    } else {
        flattenPrismToken(token.content, classes, out);
    }
}

function highlightCodeLines(text, language) {
    if (!language || !window.Prism || !Prism.languages[language]) return null;
    if (text.length > MAX_HIGHLIGHT_CHARS) return null;
    const rawLines = text.split('\n');
    if (rawLines.length > MAX_HIGHLIGHT_LINES) return null;
    try {
        const tokens = Prism.tokenize(text, Prism.languages[language]);
        const segments = [];
        flattenPrismToken(tokens, [], segments);
        const lines = [[]];
        for (const segment of segments) {
            const parts = segment.text.split('\n');
            for (let i = 0; i < parts.length; i++) {
                if (i > 0) lines.push([]);
                if (parts[i]) lines[lines.length - 1].push({ text: parts[i], classes: segment.classes });
            }
        }
        while (lines.length < rawLines.length) lines.push([]);
        if (lines.length > rawLines.length) lines.length = rawLines.length;
        return lines.map(line => line.map(segment => {
            const content = escapeHtmlText(segment.text);
            if (!segment.classes.length) return content;
            return '<span class="token ' + segment.classes.join(' ') + '">' + content + '</span>';
        }).join(''));
    } catch {
        return null;
    }
}

function diffLines(oldText, newText) {
    const a = oldText.split('\n');
    const b = newText.split('\n');

    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (
        suffix < a.length - prefix &&
        suffix < b.length - prefix &&
        a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) suffix++;

    const midA = a.slice(prefix, a.length - suffix);
    const midB = b.slice(prefix, b.length - suffix);
    const n = midA.length;
    const m = midB.length;

    const rows = [];
    for (let i = 0; i < prefix; i++) {
        rows.push({ type: 'equal', num: i + 1, oldIndex: i, newIndex: i, text: a[i] });
    }

    let ops = [];
    if (n > 0 && m > 0 && n <= 8000 && m <= 8000 && n * m <= 1500000) {
        const dp = new Array(n + 1);
        for (let i = 0; i <= n; i++) dp[i] = new Uint16Array(m + 1);
        for (let i = n - 1; i >= 0; i--) {
            for (let j = m - 1; j >= 0; j--) {
                dp[i][j] = midA[i] === midB[j]
                    ? dp[i + 1][j + 1] + 1
                    : Math.max(dp[i + 1][j], dp[i][j + 1]);
            }
        }
        let i = 0;
        let j = 0;
        while (i < n && j < m) {
            if (midA[i] === midB[j]) {
                ops.push({ type: 'equal', ai: i, bj: j });
                i++;
                j++;
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                ops.push({ type: 'del', ai: i });
                i++;
            } else {
                ops.push({ type: 'add', bj: j });
                j++;
            }
        }
        while (i < n) { ops.push({ type: 'del', ai: i }); i++; }
        while (j < m) { ops.push({ type: 'add', bj: j }); j++; }
    } else if (n > 0 || m > 0) {
        for (let i = 0; i < n; i++) ops.push({ type: 'del', ai: i });
        for (let j = 0; j < m; j++) ops.push({ type: 'add', bj: j });
    }

    let lineNo = prefix;
    for (const op of ops) {
        if (op.type === 'equal') {
            lineNo++;
            rows.push({
                type: 'equal', num: lineNo,
                oldIndex: prefix + op.ai, newIndex: prefix + op.bj,
                text: midA[op.ai]
            });
        } else if (op.type === 'del') {
            rows.push({
                type: 'del', num: null,
                oldIndex: prefix + op.ai, newIndex: null,
                text: midA[op.ai]
            });
        } else {
            lineNo++;
            rows.push({
                type: 'add', num: lineNo,
                oldIndex: null, newIndex: prefix + op.bj,
                text: midB[op.bj]
            });
        }
    }
    for (let k = 0; k < suffix; k++) {
        lineNo++;
        rows.push({
            type: 'equal', num: lineNo,
            oldIndex: a.length - suffix + k, newIndex: b.length - suffix + k,
            text: b[b.length - suffix + k]
        });
    }
    return rows;
}

function renderDiffRows(rows, oldHighlighted, newHighlighted) {
    els.filePreviewBody.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'file-code-wrap';

    const gutter = document.createElement('pre');
    gutter.className = 'file-gutter';
    gutter.setAttribute('aria-hidden', 'true');
    gutter.textContent = rows.map(row => (row.num ? String(row.num) : ' ')).join('\n');

    const code = document.createElement('pre');
    code.className = 'file-code';
    for (const row of rows) {
        const span = document.createElement('span');
        span.className = 'diff-line'
            + (row.type === 'add' ? ' diff-add' : row.type === 'del' ? ' diff-del' : '');
        let html = null;
        if (row.type === 'add' && newHighlighted && row.newIndex != null) {
            html = newHighlighted[row.newIndex];
        } else if (row.type === 'del' && oldHighlighted && row.oldIndex != null) {
            html = oldHighlighted[row.oldIndex];
        } else if (row.type === 'equal') {
            if (newHighlighted && row.newIndex != null) html = newHighlighted[row.newIndex];
            else if (oldHighlighted && row.oldIndex != null) html = oldHighlighted[row.oldIndex];
        }
        if (typeof html === 'string') span.innerHTML = html;
        else span.textContent = row.text;
        code.appendChild(span);
    }

    wrap.appendChild(gutter);
    wrap.appendChild(code);
    els.filePreviewBody.appendChild(wrap);
}

function renderFilePreviewContent(data, previousText) {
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

function unsubscribeFilePreview() {
    if (state.previewSource) {
        state.previewSource.close();
        state.previewSource = null;
    }
}

function subscribeFilePreview(path) {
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

async function refreshFilePreview() {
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

async function openFilePreview(entry, force = false) {
    // force=true 是刷新后恢复预览内容，属于后台行为，不应把用户当前所在的标签强行切回 file。
    // 只有用户主动点击文件（force=false）时才切到文件面板。
    if (!force) setSidebarTab('file');
    const alreadyOpen = state.previewOpen;
    if (!alreadyOpen) setFilePreviewOpen(true);
    // 再次点击当前已打开的文件：保持边栏打开，不做处理；刷新恢复时 force 重读内容。
    if (alreadyOpen && state.previewPath === entry.path && !force) return;

    const token = ++state.previewToken;
    state.previewPath = entry.path;
    saveUiState();
    state.previewContent = null;
    unsubscribeFilePreview();
    hidePreviewBadge();
    els.filePreviewName.textContent = entry.name;
    els.filePreviewName.title = entry.path;
    els.filePreviewMeta.textContent = entry.path;
    els.filePreviewMeta.title = entry.path;
    renderFilePreviewNote('正在读取文件…');
    els.filePreviewBody.scrollTop = 0;
    els.filePreviewBody.scrollLeft = 0;
    renderWorkspaceTree();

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

function exitFilesMode() {
    if (state.viewMode !== 'files') return;
    state.viewMode = state.filesModePreviousView || 'grouped';
    unsubscribeAllFileDirs();
    state.fileTree.clear();
    state.expandedFiles.clear();
    renderWorkspaceTree();
    saveUiState();
}

async function toggleFilesMode() {
    if (state.workspaceSearchOpen) closeWorkspaceSearch();
    if (state.workspaceMenuOpen) closeWorkspaceMenu();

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

function appendConversationRow(conv, depth = 0) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.draggable = true;
    btn.className = 'conv-item ftree-row ftree-file'
        + (depth > 0 ? ' guided' : '')
        + (!state.tempMode && conv.id === state.activeId ? ' active' : '')
        + (isConvGenerating(conv.id) ? ' generating' : '');
    btn.dataset.convId = conv.id;
    btn.title = conv.title || '新对话';
    btn.style.paddingLeft = (10 + depth * 14) + 'px';
    if (depth > 0) btn.style.setProperty('--guide', (17 + (depth - 1) * 14) + 'px');

    // 与文件树行同构：chevron 占位 + 图标 + 名称 + 右侧元信息
    const chevron = document.createElement('span');
    chevron.className = 'ftree-chevron';
    const icon = document.createElement('span');
    icon.className = 'ftree-icon';
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 5h16v10H9l-5 4z"/></svg>';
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
    btn.appendChild(chevron);
    btn.appendChild(icon);
    if (genDot) btn.appendChild(genDot);
    btn.appendChild(titleSpan);
    btn.appendChild(timeSpan);

    // 置顶效果只在整体时间列表中显示：小图钉固定在最右侧（三点按钮之前）
    if (state.viewMode === 'timeline' && conv.pinned) {
        const pin = document.createElement('span');
        pin.className = 'row-pin';
        pin.title = '已置顶';
        pin.setAttribute('aria-label', '已置顶');
        pin.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M9 4h6l-1 5 3 3v2H7v-2l3-3-1-5z"/><path d="M12 14v6"/></svg>';
        btn.appendChild(pin);
    }

    const more = document.createElement('span');
    more.className = 'row-more';
    more.title = '更多操作';
    more.setAttribute('aria-label', '更多操作');
    more.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
    btn.appendChild(more);

    btn.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (target && target.closest('.row-more')) {
            event.preventDefault();
            event.stopPropagation();
            openRowMenu({ type: 'conversation', id: conv.id }, target.closest('.row-more'));
            return;
        }
        switchConversation(conv.id);
    });
    btn.addEventListener('dragstart', event => {
        event.dataTransfer.setData('text/plain', conv.id);
        event.dataTransfer.effectAllowed = 'move';
        btn.classList.add('dragging');
    });
    btn.addEventListener('dragend', () => btn.classList.remove('dragging'));

    els.workspaceTree.appendChild(btn);
    applyNameOverflowTitle(titleSpan, conv.title || '新对话');
}

/* ===== 对话/文件夹行三点菜单：重命名、删除进回收站、置顶、解散文件夹 ===== */

function refreshConversationView() {
    const conv = getActiveConversation();
    renderMessages();
    renderToolLogs(false);
    if (conv && conv.messages.length) enterChatLayout();
    else enterEmptyLayout();
}

function positionRowMenu() {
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

function closeRowMenu() {
    pendingRowMenuRename = null;
    pendingRowMenuConfirm = null;
    rowMenuAnchorRect = null;
    state.rowMenuOpen = false;
    state.rowMenuContext = null;
    if (els.rowMenu) els.rowMenu.classList.add('hidden');
}

function renderRowMenu() {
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

function openRowMenu(context, anchor) {
    // 临时模式下左侧列表只是参考，不允许改动不会持久化的普通会话
    if (!els.rowMenu || !anchor || state.tempMode) return;
    closeRegenMenu();
    closeWorkspaceMenu();
    closeThemeMenu();
    closeModelMenu();
    closeCommandPanel();
    state.rowMenuOpen = true;
    state.rowMenuContext = context;
    rowMenuAnchorRect = anchor.getBoundingClientRect();
    renderRowMenu();
    els.rowMenu.classList.remove('hidden');
    positionRowMenu();
}

function startRowRename() {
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

function commitRowRename() {
    const name = els.rowMenuNameInput.value.trim();
    if (!name) {
        els.rowMenuNameInput.focus();
        return;
    }
    if (pendingRowMenuRename) pendingRowMenuRename(name);
    closeRowMenu();
}

function showRowConfirm(message, confirmLabel, onConfirm) {
    els.rowMenuMain.classList.add('hidden');
    els.rowMenuNameRow.classList.add('hidden');
    els.rowMenuConfirm.classList.remove('hidden');
    els.rowMenuConfirmText.textContent = message;
    els.rowMenuConfirmOk.textContent = confirmLabel;
    pendingRowMenuConfirm = onConfirm;
    positionRowMenu();
    els.rowMenuConfirmCancel.focus();
}

function executeRowConfirm() {
    const action = pendingRowMenuConfirm;
    pendingRowMenuConfirm = null;
    if (action) action();
}

function requestDeleteConversation(context) {
    const conv = state.conversations.find(c => c.id === context.id);
    if (!conv) return closeRowMenu();
    const title = conv.title || '新对话';
    const wasActive = state.activeId === conv.id;
    showRowConfirm(
        '确定删除对话“' + title + '”？它将进入回收站，不会永久删除。',
        '移入回收站',
        () => {
            state.trash.push({ ...conv, deletedAt: Date.now() });
            state.conversations = state.conversations.filter(c => c.id !== conv.id);
            delete state.toolLogs[conv.id];
            saveToolLogs();
            if (wasActive) {
                const sorted = sortConversations([...state.conversations], true);
                state.activeId = sorted.length ? sorted[0].id : null;
            }
            saveTrash();
            saveConversations();
            closeRowMenu();
            renderWorkspaceTree();
            if (wasActive) refreshConversationView();
        }
    );
}

function toggleConversationPin(context) {
    const conv = state.conversations.find(c => c.id === context.id);
    if (!conv) return closeRowMenu();
    conv.pinned = !conv.pinned;
    saveConversations();
    closeRowMenu();
    renderWorkspaceTree();
}

function requestDissolveFolder(context) {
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

function initRowMenu() {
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

function appendTreePlaceholder(text, depth) {
    const el = document.createElement('div');
    el.className = 'ftree-placeholder';
    el.style.paddingLeft = (10 + depth * 14) + 'px';
    el.textContent = text;
    els.workspaceTree.appendChild(el);
}

function fileEntryMatches(entry, query) {
    if (!query) return true;
    if (entry.name.toLowerCase().includes(query)) return true;
    if (entry.type !== 'dir') return false;
    const dir = state.fileTree.get(entry.path);
    if (!dir || dir.status !== 'loaded') return false;
    return dir.entries.some(child => fileEntryMatches(child, query));
}

function fileDirHasMatchingChild(path, query) {
    const dir = state.fileTree.get(path);
    if (!dir || dir.status !== 'loaded') return false;
    return dir.entries.some(child => fileEntryMatches(child, query));
}

// 名称被省略号截断时才显示完整标题；右侧功能按钮仍保留自己的 title。
function applyNameOverflowTitle(node, fullName) {
    if (!node || !fullName) return;
    const truncated = node.scrollWidth > node.clientWidth + 1;
    node.classList.toggle('truncated', truncated);
    if (truncated) node.title = fullName;
    else node.removeAttribute('title');
}

function renderFileLevel(dirPath, depth, query) {
    const dir = state.fileTree.get(dirPath);
    if (!dir || dir.status !== 'loaded') return;

    const entries = dir.entries.filter(entry => fileEntryMatches(entry, query));
    if (query && depth > 0 && !entries.length) return;

    for (const entry of entries) {
        const isDir = entry.type === 'dir';
        const row = document.createElement(isDir ? 'button' : 'div');
        if (isDir) row.type = 'button';

        const isExpanded = isDir && state.expandedFiles.has(entry.path);
        const forceExpanded = isDir && !!query && fileDirHasMatchingChild(entry.path, query);
        const showChildren = isExpanded || forceExpanded;
        const visualExpanded = isDir && (query ? (forceExpanded || isExpanded) : isExpanded);

        row.className = 'ftree-row ' + (isDir ? 'ftree-folder' : 'ftree-file')
            + (visualExpanded ? ' expanded' : '')
            + (depth > 0 ? ' guided' : '');
        row.title = entry.name;
        row.style.paddingLeft = (10 + depth * 14) + 'px';
        if (depth > 0) row.style.setProperty('--guide', (17 + (depth - 1) * 14) + 'px');

        const chevron = document.createElement('span');
        chevron.className = 'ftree-chevron';
        if (isDir) {
            chevron.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg>';
        }
        row.appendChild(chevron);

        const icon = document.createElement('span');
        icon.className = 'ftree-icon';
        icon.innerHTML = isDir
            ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h9A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>'
            : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>';
        row.appendChild(icon);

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
            row.addEventListener('click', () => toggleFileFolder(entry.path));
        } else {
            if (state.previewOpen && state.previewPath === entry.path) row.classList.add('active');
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

function renderWorkspaceTree() {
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

    const defs = [
        { id: 'none', name: '未分组', count: state.conversations.filter(c => !c.folderId).length }
    ];
    for (const folder of state.folders) {
        defs.push({
            id: folder.id,
            name: folder.name,
            count: state.conversations.filter(c => c.folderId === folder.id).length
        });
    }

    for (const def of defs) {
        const expanded = query ? true : state.expandedFolders.has(def.id);
        const folderBtn = document.createElement('button');
        folderBtn.type = 'button';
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
            const more = document.createElement('span');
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

function openWorkspaceSearch() {
    if (state.workspaceSearchOpen) return;
    closeWorkspaceMenu();
    state.workspaceSearchOpen = true;
    els.workspaceBar.classList.add('search-mode');
    els.workspaceSearchInput.value = '';
    els.workspaceSearchInput.tabIndex = 0;
    renderWorkspaceTree();
    els.workspaceSearchInput.focus();
}

function closeWorkspaceSearch() {
    if (!state.workspaceSearchOpen) return;
    state.workspaceSearchOpen = false;
    els.workspaceBar.classList.remove('search-mode');
    els.workspaceSearchInput.value = '';
    els.workspaceSearchInput.tabIndex = -1;
    els.workspaceSearchInput.blur();
    renderWorkspaceTree();
}

function toggleWorkspaceSearch() {
    if (state.workspaceSearchOpen) closeWorkspaceSearch();
    else openWorkspaceSearch();
}

function setViewMode(mode) {
    state.viewMode = mode;
    closeWorkspaceMenu();
    renderWorkspaceTree();
    saveUiState();
}

function openWorkspaceMenu() {
    if (state.workspaceMenuOpen) return;
    closeRowMenu();
    closeRegenMenu();
    closeWorkspaceSearch();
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

function closeWorkspaceMenu() {
    if (!state.workspaceMenuOpen) return;
    state.workspaceMenuOpen = false;
    els.workspaceMenu.classList.add('hidden');
}

function showFolderNameInput() {
    els.menuViewTimeline.classList.add('hidden');
    els.menuViewGrouped.classList.add('hidden');
    els.menuSeparator.classList.add('hidden');
    els.menuNewFolder.classList.add('hidden');
    els.menuFolderInputRow.classList.remove('hidden');
    els.newFolderInput.value = '';
    els.newFolderInput.focus();
}

function commitNewFolder() {
    const name = els.newFolderInput.value.trim();
    if (!name) {
        els.newFolderInput.focus();
        return;
    }
    createFolder(name);
    closeWorkspaceMenu();
}

function switchConversation(id) {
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
    renderWorkspaceTree();
    renderToolLogs(false);
    const conv = getActiveConversation();
    if (conv && conv.messages.length) {
        renderMessages();
        enterChatLayout();
    } else {
        renderMessages();
        enterEmptyLayout();
    }
    // 切回来时更新停止按钮（若该会话仍在后台生成，应能点停止）
    updateButtons();
}

function newChat() {
    // 不再 abort：后台会话继续生成，本会话只是切到空状态
    if (state.viewMode === 'files') exitFilesMode();
    if (state.tempMode) {
        // 临时模式里的“新对话”只重置临时会话，仍然留在临时模式
        state.tempConversation = makeTempConversation();
        delete state.toolLogs.__temp__;
        renderMessages();
        renderToolLogs(false);
        enterEmptyLayout();
        els.promptInput.value = '';
        autosizeInput();
        els.promptInput.focus();
        return;
    }
    state.activeId = null;
    renderWorkspaceTree();
    renderMessages();
    renderToolLogs(false);
    enterEmptyLayout();
    els.promptInput.value = '';
    autosizeInput();
    els.promptInput.focus();
}

/* ===== 临时对话模式：消息只在内存里，不保存、不进侧边栏，带专属铅灰背景 ===== */

function makeTempConversation() {
    return {
        id: '__temp__',
        title: '临时对话',
        messages: [],
        updatedAt: Date.now()
    };
}

function enterTempMode() {
    if (state.tempMode) return;
    // 不再 abort：普通会话在后台继续生成
    closeCommandPanel();
    closeModelMenu();
    closeThemeMenu();
    state.tempReturnId = state.activeId;
    state.tempConversation = makeTempConversation();
    state.tempMode = true;
    delete state.toolLogs.__temp__;

    document.documentElement.classList.add('temp-mode');
    if (window.LlamaThemes && typeof window.LlamaThemes.reveal === 'function') {
        window.LlamaThemes.reveal('#23262B');
    }
    els.tempModeBtn.classList.add('active');
    els.tempModeBtn.setAttribute('aria-pressed', 'true');
    els.tempModeBtn.title = '退出临时对话模式';
    // 提示改成写在欢迎语和输入框里，不再占用右上角
    if (els.heroTitle) els.heroTitle.textContent = TEMP_HERO_TITLE;
    if (els.heroTempNote) els.heroTempNote.classList.remove('hidden');

    els.promptInput.value = '';
    renderWorkspaceTree();
    renderMessages();
    renderToolLogs(false);
    enterEmptyLayout();   // 移动输入框后再按最终宽度计算高度
    els.promptInput.focus();
}

function exitTempMode() {
    if (!state.tempMode) return;
    // 不再 abort：临时会话若在生成，继续在后台跑
    state.tempMode = false;
    state.tempConversation = null;
    delete state.toolLogs.__temp__;

    document.documentElement.classList.remove('temp-mode');
    if (window.LlamaThemes && typeof window.LlamaThemes.reveal === 'function') {
        window.LlamaThemes.reveal(window.LlamaThemes.bgColor());
    }
    els.tempModeBtn.classList.remove('active');
    els.tempModeBtn.setAttribute('aria-pressed', 'false');
    els.tempModeBtn.title = '进入临时对话模式';
    if (els.heroTitle) els.heroTitle.textContent = NORMAL_HERO_TITLE;
    if (els.heroTempNote) els.heroTempNote.classList.add('hidden');

    state.activeId = state.tempReturnId;
    state.tempReturnId = null;
    els.promptInput.value = '';
    renderWorkspaceTree();
    renderMessages();
    renderToolLogs(false);
    const conv = getActiveConversation();
    if (conv && conv.messages.length) enterChatLayout();
    else enterEmptyLayout();
    els.promptInput.focus();
}

function toggleTempMode() {
    if (state.tempMode) exitTempMode();
    else enterTempMode();
}

function initTempMode() {
    if (!els.tempModeBtn) return;
    els.tempModeBtn.addEventListener('click', event => {
        event.stopPropagation();
        toggleTempMode();
    });
}

/* ===== 导出当前对话：下载纯文本，便于导入其它 AI ===== */

function exportCurrentConversation() {
    const conv = getActiveConversation();
    if (!conv || !Array.isArray(conv.messages) || !conv.messages.length) return;

    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate())
        + '-' + pad(now.getHours()) + pad(now.getMinutes());
    const baseName = (conv.title || '未命名对话')
        .replace(/[\\/:*?"<>|\r\n]+/g, '_')
        .trim()
        .slice(0, 40) || '对话';

    const lines = [
        '对话：' + (conv.title || '未命名对话'),
        '导出时间：' + now.toLocaleString('zh-CN'),
        '模式：' + (state.tempMode ? '临时对话（未保存）' : '普通对话'),
        '',
        '----------------------------------------'
    ];
    conv.messages.forEach((message, index) => {
        const role = message.role === 'user' ? '用户'
            : message.role === 'assistant' ? '助手'
                : (message.role || '其他');
        lines.push('[' + (index + 1) + '] ' + role);
        lines.push(message.content == null ? '' : String(message.content));
        lines.push('----------------------------------------');
    });

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = baseName + '-' + stamp + '.txt';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function initExportButton() {
    if (!els.exportBtn) return;
    els.exportBtn.addEventListener('click', event => {
        event.stopPropagation();
        exportCurrentConversation();
    });
}

/* ===== 图片：粘贴预览、缩略图、大图预览与消息载荷转换 ===== */

function imageFilesFromDataTransfer(dataTransfer) {
    if (!dataTransfer) return [];
    const files = [];
    if (dataTransfer.items) {
        for (const item of dataTransfer.items) {
            if (item.kind !== 'file') continue;
            const file = item.getAsFile();
            if (file && file.type.startsWith('image/')) files.push(file);
        }
    }
    if (!files.length && dataTransfer.files) {
        for (const file of dataTransfer.files) {
            if (file && file.type.startsWith('image/')) files.push(file);
        }
    }
    return files;
}

function readImageFile(file) {
    return new Promise((resolve, reject) => {
        if (!file || !file.type.startsWith('image/')) {
            reject(new Error('不是图片文件'));
            return;
        }
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
        reader.onload = () => {
            const original = String(reader.result || '');
            const image = new Image();
            image.onerror = () => resolve({
                id: makeId(), name: file.name || '图片', mime: file.type,
                dataUrl: original, width: 0, height: 0
            });
            image.onload = () => {
                const maxSide = 1280;
                const ratio = Math.min(1, maxSide / Math.max(image.width || 1, image.height || 1));
                const width = Math.max(1, Math.round((image.width || 1) * ratio));
                const height = Math.max(1, Math.round((image.height || 1) * ratio));
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const context = canvas.getContext('2d');
                context.drawImage(image, 0, 0, width, height);
                // llama.cpp 的图像解码只认 PNG/JPEG，不支持 WebP（会报
                // "Failed to load image or audio file"）。
                // 采样检测透明通道：带透明的图转 JPEG 会变黑底，保留 PNG；其余用 JPEG 体积更小。
                let hasAlpha = false;
                try {
                    const sampleW = Math.min(width, 64);
                    const sampleH = Math.min(height, 64);
                    const sc = document.createElement('canvas');
                    sc.width = sampleW; sc.height = sampleH;
                    const sctx = sc.getContext('2d');
                    sctx.drawImage(image, 0, 0, sampleW, sampleH);
                    const px = sctx.getImageData(0, 0, sampleW, sampleH).data;
                    for (let i = 3; i < px.length; i += 4) {
                        if (px[i] < 250) { hasAlpha = true; break; }
                    }
                } catch { hasAlpha = /png/i.test(file.type || ''); }

                let dataUrl = '';
                try {
                    dataUrl = hasAlpha
                        ? canvas.toDataURL('image/png')
                        : canvas.toDataURL('image/jpeg', 0.9);
                } catch {
                    dataUrl = canvas.toDataURL('image/png');
                }
                if (!dataUrl.startsWith('data:image/')) dataUrl = canvas.toDataURL('image/png');
                resolve({
                    id: makeId(),
                    name: file.name || '图片',
                    mime: dataUrl.startsWith('data:image/png') ? 'image/png' : 'image/jpeg',
                    dataUrl,
                    width, height
                });
            };
            image.src = original;
        };
        reader.readAsDataURL(file);
    });
}

async function filesToImages(files, existingCount) {
    const room = Math.max(0, MAX_IMAGES_PER_MESSAGE - (existingCount || 0));
    const images = [];
    for (const file of Array.from(files || []).slice(0, room)) {
        try {
            images.push(await readImageFile(file));
        } catch (error) {
            console.warn('[Images] 跳过无法读取的文件:', error);
        }
    }
    return images;
}

function createImageThumb(image, onRemove) {
    const wrap = document.createElement('div');
    wrap.className = 'image-thumb';
    const img = document.createElement('img');
    img.src = image.dataUrl;
    img.alt = image.name || '图片';
    img.title = (image.name || '图片') + ' · 点击查看大图';
    img.addEventListener('click', event => {
        event.stopPropagation();
        openImageLightbox(image.dataUrl, image.name || '图片');
    });
    wrap.appendChild(img);
    if (onRemove) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'image-thumb-remove';
        remove.title = '移除图片';
        remove.setAttribute('aria-label', '移除图片');
        remove.textContent = '×';
        remove.addEventListener('click', event => {
            event.stopPropagation();
            onRemove();
        });
        wrap.appendChild(remove);
    }
    return wrap;
}

function openImageLightbox(dataUrl, name) {
    if (!els.imageLightbox || !els.imageLightboxImg) return;
    els.imageLightboxImg.src = dataUrl;
    els.imageLightboxImg.alt = name || '图片';
    if (els.imageLightboxName) els.imageLightboxName.textContent = name || '';
    els.imageLightbox.classList.remove('hidden');
}

function closeImageLightbox() {
    if (!els.imageLightbox) return;
    els.imageLightbox.classList.add('hidden');
    if (els.imageLightboxImg) els.imageLightboxImg.removeAttribute('src');
}

function initImageLightbox() {
    if (!els.imageLightbox) return;
    els.imageLightboxClose.addEventListener('click', event => {
        event.stopPropagation();
        closeImageLightbox();
    });
    els.imageLightbox.addEventListener('click', event => {
        if (event.target === els.imageLightbox) closeImageLightbox();
    });
}

function renderPendingImages() {
    if (!els.composerImages) return;
    els.composerImages.innerHTML = '';
    els.composerImages.classList.toggle('has-images', state.pendingImages.length > 0);
    state.pendingImages.forEach((image, index) => {
        els.composerImages.appendChild(createImageThumb(image, () => {
            state.pendingImages.splice(index, 1);
            renderPendingImages();
        }));
    });
    autosizeInput();
}

async function addComposerImages(files) {
    const images = await filesToImages(files, state.pendingImages.length);
    if (!images.length) return;
    state.pendingImages.push(...images);
    renderPendingImages();
}

function clearPendingImages() {
    state.pendingImages = [];
    renderPendingImages();
}

function openImagePicker(handler) {
    if (!els.imageFileInput) return;
    imagePickerHandler = handler;
    els.imageFileInput.value = '';
    els.imageFileInput.click();
}

function initImagePicker() {
    if (!els.imageFileInput) return;
    els.imageFileInput.addEventListener('change', async () => {
        const files = Array.from(els.imageFileInput.files || []);
        const handler = imagePickerHandler;
        imagePickerHandler = null;
        els.imageFileInput.value = '';
        if (handler) await handler(files);
    });
}

function initImagePaste() {
    if (!els.promptBox) return;
    els.promptBox.addEventListener('paste', async event => {
        const files = imageFilesFromDataTransfer(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        await addComposerImages(files);
    });
    els.promptBox.addEventListener('dragover', event => {
        if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault();
    });
    els.promptBox.addEventListener('drop', async event => {
        const files = imageFilesFromDataTransfer(event.dataTransfer);
        if (!files.length) return;
        event.preventDefault();
        await addComposerImages(files);
    });
}

function formatMessageContentForApi(message) {
    const current = String(message.content || '');
    const quotes = Array.isArray(message.quotes) ? message.quotes : [];
    if (!quotes.length) return current;
    const quoteText = quotes.map(formatQuoteForModel).filter(Boolean).join('\n\n');
    if (!quoteText) return current;
    return quoteText + '\n\n用户当前输入：\n' + current;
}

// 把旧数据里的 WebP data URL 转成 llama.cpp 可解码的 JPEG/PNG（历史消息兼容）。
// 返回新 dataUrl；无需转换或失败时返回原值。
async function normalizeImageDataUrl(dataUrl) {
    if (typeof dataUrl !== 'string' || !/^data:image\/webp/i.test(dataUrl)) return dataUrl;
    try {
        const image = await new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('webp decode failed'));
            img.src = dataUrl;
        });
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth || image.width;
        canvas.height = image.naturalHeight || image.height;
        canvas.getContext('2d').drawImage(image, 0, 0);
        return canvas.toDataURL('image/jpeg', 0.9);
    } catch {
        return dataUrl;
    }
}

// 一次性迁移：把 localStorage 历史消息里的 WebP 图片转成 JPEG 并保存。
async function migrateLegacyWebpImages() {
    let changed = false;
    const collections = [state.conversations];
    if (state.tempConversation) collections.push([state.tempConversation]);
    for (const list of collections) {
        for (const conv of list) {
            if (!Array.isArray(conv.messages)) continue;
            for (const message of conv.messages) {
                if (!Array.isArray(message.images)) continue;
                for (const image of message.images) {
                    if (typeof image.dataUrl === 'string' && /^data:image\/webp/i.test(image.dataUrl)) {
                        const converted = await normalizeImageDataUrl(image.dataUrl);
                        if (converted !== image.dataUrl) {
                            image.dataUrl = converted;
                            image.mime = converted.startsWith('data:image/png') ? 'image/png' : 'image/jpeg';
                            changed = true;
                        }
                    }
                }
            }
        }
    }
    if (changed) saveConversations();
}

function toApiMessage(message) {
    const text = formatMessageContentForApi(message);
    if (message.role === 'user' && Array.isArray(message.images) && message.images.length) {
        return {
            role: 'user',
            content: [
                { type: 'text', text },
                ...message.images.map(image => ({
                    type: 'image_url',
                    image_url: { url: image.dataUrl }
                }))
            ]
        };
    }
    return { role: message.role, content: text };
}

function buildPayloadMessages(messages, uptoIndex) {
    const source = uptoIndex == null ? messages : messages.slice(0, uptoIndex);
    const payload = source
        .filter(message => message.role === 'user' || (typeof message.content === 'string' && message.content.length))
        .map(toApiMessage);
    // 注入当前专家的系统提示词（作为开头唯一的 system 消息）。
    // 8090 网关会把余额/压缩提示合并进这条 system，故此处只放专家提示词本身。
    const expertPrompt = getCurrentExpertPrompt();
    if (expertPrompt) payload.unshift({ role: 'system', content: expertPrompt });
    return payload;
}

// 取"当前会话"绑定的专家系统提示词（每个对话专有，不是全局）。
// 无专家模块、会话无绑定或提示词为空时返回空串（不注入 system）。
function getCurrentExpertPrompt() {
    const api = window.LlamaExperts;
    if (!api) return '';
    const conv = getActiveConversation();
    const expertId = (conv && conv.expertId) || 'general';
    const expert = api.get(expertId) || api.get('general');
    return expert && typeof expert.prompt === 'string' ? expert.prompt.trim() : '';
}

async function copyTextToClipboard(text, button) {
    if (!text) return;
    let copied = false;
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            copied = true;
        }
    } catch { }
    if (!copied) {
        const temp = document.createElement('textarea');
        temp.value = text;
        temp.style.position = 'fixed';
        temp.style.opacity = '0';
        document.body.appendChild(temp);
        temp.select();
        try { copied = document.execCommand('copy'); } catch { }
        temp.remove();
    }
    if (button && copied) {
        const oldTitle = button.title;
        const oldLabel = button.querySelector('.msg-action-label');
        const oldText = oldLabel ? oldLabel.textContent : '';
        button.title = '已复制';
        if (oldLabel) oldLabel.textContent = '已复制';
        setTimeout(() => {
            button.title = oldTitle;
            if (oldLabel) oldLabel.textContent = oldText;
        }, 1200);
    }
}

/* ===== 助手气泡重新生成：三个取向以 system 指令注入，不写入会话记录 ===== */

function closeRegenMenu() {
    state.regenMenuOpen = false;
    state.regenMessageIndex = null;
    if (els.regenMenu) els.regenMenu.classList.add('hidden');
}

function openRegenMenu(anchor, index) {
    if (!els.regenMenu || isConvGenerating(currentViewConvId())) return;
    closeRowMenu();
    state.regenMenuOpen = true;
    state.regenMessageIndex = index;
    els.regenMenu.classList.remove('hidden');

    const rect = anchor.getBoundingClientRect();
    const menuRect = els.regenMenu.getBoundingClientRect();
    let left = rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
    let top = rect.bottom + 6;
    if (top + menuRect.height > window.innerHeight - 8) {
        top = rect.top - menuRect.height - 6;
    }
    els.regenMenu.style.left = left + 'px';
    els.regenMenu.style.top = Math.max(8, top) + 'px';
}

function initRegenMenu() {
    if (!els.regenMenu) return;
    els.regenMenu.addEventListener('click', event => event.stopPropagation());
    [els.regenShort, els.regenDetail, els.regenPlain].forEach(button => {
        if (!button) return;
        button.addEventListener('click', event => {
            event.stopPropagation();
            const option = button.dataset.regen;
            const index = state.regenMessageIndex;
            closeRegenMenu();
            regenerateAssistant(index, option);
        });
    });
}

function regenerateAssistant(index, option) {
    if (isConvGenerating(currentViewConvId()) || index == null || !REGEN_INSTRUCTIONS[option]) return;
    if (warnIfOffline()) return; // 模型未连接且用户取消发送时中止
    const conv = getActiveConversation();
    if (!conv) return;
    const target = conv.messages[index];
    if (!target || target.role !== 'assistant') return;

    const payloadMessages = buildPayloadMessages(conv.messages, index);
    payloadMessages.push({ role: 'system', content: REGEN_INSTRUCTIONS[option] });
    target.content = '';
    saveConversations();
    renderMessages();

    runCompletion({
        conv,
        assistantMessage: target,
        payloadMessages,
        targetIndex: index,
        followBottom: false,
        label: REGEN_LABELS[option]
    });
}

// 编辑用户气泡后立刻重跑它后面的那条助手回复；若不存在则插入一条并生成。
function regenerateAfterEdit(userIndex) {
    if (isConvGenerating(currentViewConvId())) {
        renderMessages();
        return;
    }
    if (warnIfOffline()) return; // 模型未连接且用户取消发送时中止
    const conv = getActiveConversation();
    if (!conv || !conv.messages[userIndex] || conv.messages[userIndex].role !== 'user') {
        renderMessages();
        return;
    }

    let targetIndex = userIndex + 1;
    let target = conv.messages[targetIndex];
    if (!target || target.role !== 'assistant') {
        target = { id: makeId(), role: 'assistant', content: '' };
        conv.messages.splice(targetIndex, 0, target);
    }
    target.content = '';
    saveConversations();
    renderMessages();

    runCompletion({
        conv,
        assistantMessage: target,
        payloadMessages: buildPayloadMessages(conv.messages, targetIndex),
        targetIndex,
        followBottom: false
    });
}

/* ===== 气泡富文本：Markdown / GFM / LaTeX / 代码高亮 / 白名单彩色文本 ===== */

const RICH_TEXT_COLORS = ['red', 'green', 'blue', 'purple', 'orange', 'gray'];

function initRichRenderer() {
    if (richMd || !window.markdownit || !window.DOMPurify || !window.katex || !window.texmath) return;
    try {
        // Mermaid：本地 UMD，关闭自动扫描，只在气泡里按需渲染
        if (window.mermaid && typeof window.mermaid.initialize === 'function') {
            window.mermaid.initialize({
                startOnLoad: false,
            securityLevel: 'strict',
            theme: 'base',
            // 固定字体与字号：不要用 inherit，否则会继承气泡的 500 字重 / 27px 行高，
            // 与 mermaid 计算 foreignObject 高度时用的默认字体不一致，导致多行中文被裁切。
            fontFamily: 'Arial, "Microsoft YaHei", sans-serif',
            fontSize: '14px',
            flowchart: { htmlLabels: true, curve: 'basis' }
            });
        }
        const md = window.markdownit({ html: false, linkify: true, breaks: true, typographer: false });
        window.texmath.katex = window.katex;
        md.use(window.texmath, {
            engine: window.katex,
            delimiters: 'dollars',
            katexOptions: { throwOnError: false, strict: false }
        });

        const defaultLinkOpen = md.renderer.rules.link_open
            || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
        md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
            tokens[idx].attrSet('target', '_blank');
            tokens[idx].attrSet('rel', 'noopener noreferrer');
            return defaultLinkOpen(tokens, idx, options, env, self);
        };
        // 不支持模型输出 markdown 图片：避免远程图片追踪与布局污染。
        md.renderer.rules.image = (tokens, idx) => escapeHtmlText(tokens[idx].content || '[图片]');

        richMd = md;
    } catch (error) {
        console.warn('[Rich] renderer init failed:', error);
        richMd = null;
    }
}

function renderMarkdownHtml(text) {
    if (!richMd) return null;
    let processed = typeof text === 'string' ? text : '';
    const colored = [];

    for (const color of RICH_TEXT_COLORS) {
        const pattern = new RegExp(
            '\\[\\[' + color + '\\]\\]([\\s\\S]*?)\\[\\[/' + color + '\\]\\]',
            'g'
        );
        processed = processed.replace(pattern, (_, inner) => {
            const marker = '@@RICHCOLOR_' + colored.length + '@@';
            colored.push({
                marker,
                html: '<span class="text-color-' + color + '">' + escapeHtmlText(inner) + '</span>'
            });
            return marker;
        });
    }

    let html = richMd.render(processed);
    html = window.DOMPurify.sanitize(html, { ADD_ATTR: ['style', 'target', 'rel'] });
    for (const item of colored) {
        html = html.split(item.marker).join(item.html);
    }
    return html;
}

function enhanceRichText(container, streaming = false) {
    if (!container) return;
    if (window.Prism && typeof window.Prism.highlightAllUnder === 'function') {
        window.Prism.highlightAllUnder(container);
    }
    let mermaidSeq = 0;
    container.querySelectorAll('pre').forEach(pre => {
        const code = pre.querySelector('code');
        // 模型可能写 ```mermaid 或 ```Mermaid，markdown-it 生成的 class 大小写随之变化
        const isMermaid = code && /(?:^|\s)language-mermaid(?:\s|$)/i.test(code.className || '');

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'code-copy-btn';
        button.textContent = '复制';
        button.addEventListener('click', event => {
            event.stopPropagation();
            copyTextToClipboard(code ? code.textContent : pre.textContent, button);
        });
        pre.appendChild(button);

        // Mermaid 代码块：流式阶段先保留原代码（避免半成品与高频重渲染），
        // 生成完成后异步渲染成 SVG；失败则保留原代码块。
        if (isMermaid && !streaming && window.mermaid && typeof window.mermaid.render === 'function') {
            const source = (code.textContent || '').trim();
            if (source) renderMermaidBlock(pre, source, ++mermaidSeq);
        }
    });
}

let mermaidRenderSeq = 0;
async function renderMermaidBlock(pre, source, localSeq) {
    // renderMessages 里 renderRichTextInto 在节点插入 DOM 之前调用，
    // 这里等一帧让节点连上文档后再渲染，否则 isConnected=false 会漏掉。
    if (!pre.isConnected) {
        if (pre.dataset.mermaidPending) return;
        pre.dataset.mermaidPending = '1';
        const wait = () => {
            if (!pre.isConnected) {
                if (pre.dataset.mermaidRetry === '3') { delete pre.dataset.mermaidPending; return; }
                pre.dataset.mermaidRetry = String((Number(pre.dataset.mermaidRetry) || 0) + 1);
                requestAnimationFrame(wait);
                return;
            }
            delete pre.dataset.mermaidPending;
            renderMermaidBlock(pre, source, localSeq);
        };
        requestAnimationFrame(wait);
        return;
    }
    if (pre.dataset.mermaidState) return;
    pre.dataset.mermaidState = 'pending';
    const id = 'mermaid-' + Date.now().toString(36) + '-' + (mermaidRenderSeq++);
    try {
        // 每次渲染前用当前主题变量重新初始化（initialize 可重复调用）
        const vars = getMermaidThemeVariables();
        window.mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            theme: 'base',
            themeVariables: vars,
            // 固定字体/字号，避免继承气泡粗体大行高导致 foreignObject 内多行文字被裁
            fontFamily: 'Arial, "Microsoft YaHei", sans-serif',
            fontSize: '14px',
            flowchart: { htmlLabels: true, curve: 'basis' }
        });
        const result = await window.mermaid.render(id, source);
        if (!pre.isConnected || pre.dataset.mermaidState !== 'pending') return;
        const wrap = document.createElement('div');
        wrap.className = 'mermaid-block';
        wrap.innerHTML = result.svg;
        // 记录源码，便于复制与失败回退
        wrap.dataset.mermaidSource = source;
        pre.replaceWith(wrap);
        pre.dataset.mermaidState = 'done';
    } catch (error) {
        console.warn('[Mermaid] render failed:', error);
        if (pre.isConnected) pre.dataset.mermaidState = 'error';
    }
}

// 主题变化后，把已渲染的 mermaid 块按新主题重绘（用保存的源码）
function rerenderMermaidBlocks() {
    document.querySelectorAll('.mermaid-block[data-mermaid-source]').forEach(wrap => {
        const source = wrap.dataset.mermaidSource || '';
        if (!source) return;
        const pre = document.createElement('pre');
        pre.className = 'mermaid-rerender';
        const code = document.createElement('code');
        code.className = 'language-mermaid';
        code.textContent = source;
        pre.appendChild(code);
        wrap.replaceWith(pre);
        renderMermaidBlock(pre, source, 0);
    });
}

// 依据当前主题返回 mermaid 的 base 主题变量；各主题配色不同但保证文字可读。
function getMermaidThemeVariables() {
    const cs = getComputedStyle(document.body);
    const text = (cs.getPropertyValue('--text-1') || '#e6e6e6').trim();
    const muted = (cs.getPropertyValue('--muted-2') || '#9aa0a6').trim();
    const accent = (cs.getPropertyValue('--accent-1') || '#8b9cf5').trim();
    const accent2 = (cs.getPropertyValue('--accent-3') || '#c4b5fd').trim();
    const menu = (cs.getPropertyValue('--menu-bg') || '#1a1e2a').trim();
    return {
        primaryColor: accent,
        primaryTextColor: '#ffffff',
        primaryBorderColor: accent2,
        lineColor: muted,
        secondaryColor: menu,
        tertiaryColor: menu,
        mainBkg: accent,
        nodeBorder: accent2,
        clusterBkg: menu,
        clusterBorder: muted,
        titleColor: text,
        textColor: text,
        edgeLabelBackground: menu,
        noteBkgColor: menu,
        noteTextColor: text,
        noteBorderColor: muted,
        fontFamily: 'Arial, "Microsoft YaHei", sans-serif',
        fontSize: '14px'
    };
}

function renderRichTextInto(container, text, streaming = false) {
    if (!container) return;
    const value = typeof text === 'string' ? text : '';
    const html = renderMarkdownHtml(value);
    if (html == null) {
        container.textContent = value;
        return;
    }
    container.innerHTML = html;
    enhanceRichText(container, streaming);
}

/* ===== 智能跟随滚动 =====
 * 贴底时：新内容到达后自动跟随到底部；用户主动上翻（不在底部）时不打扰。
 * 阈值 40px 容差：手滑轻微离开底部仍视为贴底。 */
const FOLLOW_BOTTOM_THRESHOLD = 40;

function isAtBottom(scrollEl, threshold = FOLLOW_BOTTOM_THRESHOLD) {
    if (!scrollEl) return false;
    return scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight <= threshold;
}

// 从富文本气泡节点找到它所属的滚动容器（主对话 / 侧问）
function scrollParentForRich(container) {
    if (!container || !container.closest) return null;
    if (container.closest('#side-chat-messages')) return els.sideChatMessages;
    if (container.closest('#chat-scroll')) return els.chatScroll;
    return null;
}

// 先判断写入前是否贴底，执行 mutate（写内容），若原本贴底则跟随到底。
function followIfAtBottom(scrollEl, mutate) {
    if (!scrollEl) { mutate(); return; }
    const stick = isAtBottom(scrollEl);
    mutate();
    if (stick) scrollEl.scrollTop = scrollEl.scrollHeight;
}

function scheduleRichRender(container, text, streaming = false) {
    if (!container) return;
    const value = typeof text === 'string' ? text : '';
    const timer = richRenderTimers.get(container);
    const scrollEl = scrollParentForRich(container);
    if (!streaming) {
        if (timer) clearTimeout(timer);
        richRenderTimers.delete(container);
        richRenderLastText.set(container, value);
        followIfAtBottom(scrollEl, () => renderRichTextInto(container, value, false));
        return;
    }
    if (richRenderLastText.get(container) === value) return;
    richRenderLastText.set(container, value);
    if (timer) clearTimeout(timer);
    richRenderTimers.set(container, setTimeout(() => {
        richRenderTimers.delete(container);
        followIfAtBottom(scrollEl, () => renderRichTextInto(container, richRenderLastText.get(container) || '', true));
    }, 60));
}

/* ===== 助手 reasoning：流式收集、折叠展示局部日志 ===== */

const MAX_REASONING_CHARS = 200000;
const reasoningTimers = new WeakMap();

function appendReasoning(assistantMessage, chunk) {
    if (!chunk) return;
    if (typeof assistantMessage.reasoning !== 'string') assistantMessage.reasoning = '';
    const room = MAX_REASONING_CHARS - assistantMessage.reasoning.length;
    if (room <= 0) return;
    assistantMessage.reasoning += chunk.slice(0, room);
}

function summarizeReasoning(raw) {
    const text = typeof raw === 'string' ? raw : '';
    const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
    if (!lines.length) return '暂无日志';
    const toolCount = lines.filter(line => /\*\*\[(执行终端命令|读取文件|写入文件)\]\*\*/.test(line)).length;
    const outputCount = lines.filter(line => /^(line |\(无输出\)|\[错误\]|.*\[TRUNCATED)/.test(line)).length;
    if (toolCount) return toolCount + ' 个工具 · ' + (outputCount || lines.length) + ' 行日志';
    return lines.length + ' 行日志';
}

function buildReasoningPanel(message, streaming = false) {
    const details = document.createElement('details');
    details.className = 'reasoning-panel' + (streaming ? ' is-active' : '');
    // 执行过程默认折叠，不因流式生成而自动展开；用户需要时再手动点开。
    details.open = false;

    const summary = document.createElement('summary');
    summary.className = 'reasoning-summary';
    const title = document.createElement('span');
    title.className = 'reasoning-summary-title';
    title.textContent = streaming ? '执行过程 · 进行中' : '执行过程';
    const meta = document.createElement('span');
    meta.className = 'reasoning-summary-meta';
    meta.textContent = summarizeReasoning(message.reasoning);
    summary.appendChild(title);
    summary.appendChild(meta);

    const pre = document.createElement('pre');
    pre.className = 'reasoning-body';
    pre.textContent = message.reasoning || '';

    details.appendChild(summary);
    details.appendChild(pre);
    return details;
}

function updateReasoningPanel(panel, message) {
    if (!panel) return;
    const body = panel.querySelector('.reasoning-body');
    const meta = panel.querySelector('.reasoning-summary-meta');
    // 面板内部滚动也用智能跟随：用户贴着底部时随新日志滚到底，
    // 向上翻看历史时不打断（用 reasoning-body 自身的 atBottom 判断）。
    if (body) followIfAtBottom(body, () => { body.textContent = message.reasoning || ''; });
    if (meta) meta.textContent = summarizeReasoning(message.reasoning);
}

function scheduleReasoningRender(panel, message) {
    if (!panel) return;
    const timer = reasoningTimers.get(panel);
    if (timer) clearTimeout(timer);
    const scrollEl = scrollParentForRich(panel);
    reasoningTimers.set(panel, setTimeout(() => {
        reasoningTimers.delete(panel);
        followIfAtBottom(scrollEl, () => updateReasoningPanel(panel, message));
    }, 60));
}

function ensureStreamingReasoningPanel(body, message) {
    let panel = body.querySelector('.reasoning-panel');
    if (!panel) {
        panel = buildReasoningPanel(message, true);
        body.insertBefore(panel, body.firstChild);
    }
    return panel;
}

function renderMessages() {
    els.chatScroll.innerHTML = '';
    const conv = getActiveConversation();
    if (!conv) return;
    ensureMessageIds(conv);

    conv.messages.forEach((message, index) => {
        const item = document.createElement('div');
        item.className = 'msg ' + (message.role === 'user' ? 'user' : 'assistant');
        item.dataset.index = String(index);

        const role = document.createElement('div');
        role.className = 'role';
        role.textContent = message.role === 'user' ? '你' : '助手';

        const body = document.createElement('div');
        body.className = 'body';
        if (message.role === 'assistant' && typeof message.reasoning === 'string' && message.reasoning.trim()) {
            body.appendChild(buildReasoningPanel(message, false));
        }
        const text = document.createElement('div');
        text.className = 'body-text rich-text';
        renderRichTextInto(text, message.content || '', false);
        body.appendChild(text);

        if (Array.isArray(message.images) && message.images.length) {
            const grid = document.createElement('div');
            grid.className = 'message-images';
            message.images.forEach(image => grid.appendChild(createImageThumb(image, null)));
            body.appendChild(grid);
        }

        const actions = document.createElement('div');
        actions.className = 'msg-actions';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'msg-action-btn';
        copyBtn.title = '复制正文';
        copyBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg><span class="msg-action-label">复制</span>';
        copyBtn.addEventListener('click', event => {
            event.stopPropagation();
            copyTextToClipboard(message.content || '', copyBtn);
        });
        actions.appendChild(copyBtn);

        if (message.role === 'user') {
            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'msg-action-btn';
            editBtn.title = '编辑这条输入';
            editBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg><span class="msg-action-label">编辑</span>';
            editBtn.addEventListener('click', event => {
                event.stopPropagation();
                startUserEdit(item, message, index);
            });
            actions.appendChild(editBtn);
        } else if (message.role === 'assistant') {
            const regenBtn = document.createElement('button');
            regenBtn.type = 'button';
            regenBtn.className = 'msg-action-btn';
            regenBtn.title = '重新生成';
            regenBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg><span class="msg-action-label">重新生成</span>';
            regenBtn.addEventListener('click', event => {
                event.stopPropagation();
                openRegenMenu(regenBtn, index);
            });
            actions.appendChild(regenBtn);
        }

        item.appendChild(role);
        item.appendChild(body);
        item.appendChild(actions);
        els.chatScroll.appendChild(item);
    });
    // 不再自动滚到底部：保留用户当前滚动位置
    renderRail();
    // 恢复本次渲染前登记的滚动位置（刷新/切换会话时设置；发送等场景为 null，交给各自的跟随逻辑）
    if (state.pendingScrollRestore != null) {
        const target = state.pendingScrollRestore;
        state.pendingScrollRestore = null;
        // 用 rAF 等布局稳定后再设，避免富文本渲染改变高度导致位置偏差
        requestAnimationFrame(() => {
            if (els.chatScroll && Number.isFinite(target)) {
                els.chatScroll.scrollTop = Math.max(0, Math.min(target, els.chatScroll.scrollHeight));
            }
            saveUiState();
        });
    }
}

function startUserEdit(item, message, index) {
    if (isConvGenerating(currentViewConvId())) return;
    const body = item.querySelector('.body');
    if (!body) return;
    const oldActions = item.querySelector('.msg-actions');
    if (oldActions) oldActions.remove();

    body.innerHTML = '';
    body.classList.add('editing');

    const editor = document.createElement('div');
    editor.className = 'msg-editor';

    const textarea = document.createElement('textarea');
    textarea.className = 'msg-editor-input';
    textarea.value = message.content || '';
    textarea.placeholder = '直接编辑；粘贴图片可加入';

    const autosizeEditor = () => {
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(textarea.scrollHeight, 220) + 'px';
    };

    const strip = document.createElement('div');
    strip.className = 'msg-editor-images';
    let draftImages = Array.isArray(message.images) ? message.images.map(image => ({ ...image })) : [];

    const renderStrip = () => {
        strip.innerHTML = '';
        draftImages.forEach((image, imageIndex) => {
            strip.appendChild(createImageThumb(image, () => {
                draftImages.splice(imageIndex, 1);
                renderStrip();
            }));
        });
    };
    renderStrip();

    textarea.addEventListener('input', autosizeEditor);
    textarea.addEventListener('paste', async event => {
        const files = imageFilesFromDataTransfer(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        const added = await filesToImages(files, draftImages.length);
        if (!added.length) return;
        draftImages.push(...added);
        renderStrip();
        autosizeEditor();
    });

    const actionRow = document.createElement('div');
    actionRow.className = 'msg-editor-actions';
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'msg-editor-confirm';
    confirmBtn.textContent = '确认';
    confirmBtn.addEventListener('click', event => {
        event.stopPropagation();
        const nextText = textarea.value.trim();
        message.content = nextText;
        message.images = draftImages.length ? draftImages : undefined;
        if (Array.isArray(message.quotes)) {
            message.quotes = message.quotes.filter(quote => pendingQuoteStillPresent(textarea, quote));
            if (!message.quotes.length) delete message.quotes;
        }
        const conv = getActiveConversation();
        if (conv) {
            const firstUser = conv.messages.find(candidate => candidate.role === 'user');
            if (firstUser === message) conv.title = (nextText || '图片').slice(0, 24);
        }
        saveConversations();
        renderWorkspaceTree();
        regenerateAfterEdit(index);
    });
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'msg-editor-cancel';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', event => {
        event.stopPropagation();
        renderMessages();
    });
    actionRow.appendChild(cancelBtn);
    actionRow.appendChild(confirmBtn);

    editor.appendChild(textarea);
    editor.appendChild(strip);
    editor.appendChild(actionRow);
    body.appendChild(editor);
    autosizeEditor();
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
}

/* ===== 用户输入快速定位：右侧居中对称刻度 + 悬停居中列表面板 ===== */

const RAIL_MAX_DASHES = 21;   // 可见横线数量上限（奇数，保证严格中心对称）
const RAIL_DASH_GAP = 12;    // 相邻横线间距（px），比之前小很多

function userMessageNodes() {
    return Array.from(els.chatScroll.querySelectorAll('.msg.user'));
}

function userMessageTop(node) {
    const a = node.getBoundingClientRect();
    const b = els.chatScroll.getBoundingClientRect();
    return a.top - b.top + els.chatScroll.scrollTop;
}

function renderRail() {
    if (!els.msgRail || !els.msgRailDashes || !els.msgRailList) return;
    const nodes = userMessageNodes();
    if (!nodes.length) {
        els.msgRail.classList.add('hidden');
        return;
    }
    els.msgRail.classList.remove('hidden');

    // 横线数量有上限；超出的输入通过滚动聊天区在窗口里滑动显示
    const dashCount = Math.min(nodes.length, RAIL_MAX_DASHES);
    els.msgRailDashes.innerHTML = '';
    els.msgRailList.innerHTML = '';

    for (let k = 0; k < dashCount; k++) {
        const dash = document.createElement('button');
        dash.type = 'button';
        dash.className = 'msg-dash';
        els.msgRailDashes.appendChild(dash);
    }
    // 用一个委托监听处理动态绑定的横线
    els.msgRailDashes.onclick = event => {
        const dash = event.target.closest('.msg-dash');
        if (!dash) return;
        event.stopPropagation();
        jumpToUserMessage(Number(dash.dataset.index));
    };

    nodes.forEach((node, index) => {
        const text = (node.querySelector('.body')?.textContent || '').trim();
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'msg-rail-item';
        item.dataset.index = String(index);
        const label = document.createElement('span');
        label.className = 'msg-rail-item-text';
        label.textContent = text || '（空消息）';
        const mark = document.createElement('span');
        mark.className = 'msg-rail-item-dash';
        item.appendChild(label);
        item.appendChild(mark);
        item.addEventListener('click', event => {
            event.stopPropagation();
            jumpToUserMessage(index);
        });
        els.msgRailList.appendChild(item);
    });
    updateRailMarkers();
}

function updateRailMarkers() {
    if (!els.msgRail || els.msgRail.classList.contains('hidden')) return;
    const nodes = userMessageNodes();
    if (!nodes.length) return;
    const dashes = els.msgRailDashes.children;
    const items = els.msgRailList.children;

    // 当前项：取落在视口上半部分的最后一条；
    // 但滚到最顶/最底时强制钳制到第一条/最后一条，否则首尾两条永远亮不起来。
    const scroll = els.chatScroll;
    let active = 0;
    if (scroll.scrollTop <= 2) {
        active = 0;
    } else if (scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2) {
        active = nodes.length - 1;
    } else {
        const threshold = scroll.scrollTop + scroll.clientHeight * 0.5;
        for (let i = 0; i < nodes.length; i++) {
            if (userMessageTop(nodes[i]) <= threshold) active = i;
        }
    }

    // 超出上限时，以当前项为中心取一个滑动窗口；
    // 无论窗口怎么滑，横线始终按消息顺序自上而下排列，整组关于中轴对称。
    const dashCount = dashes.length;
    const overflowing = nodes.length > dashCount;
    const start = overflowing
        ? Math.max(0, Math.min(nodes.length - dashCount, active - Math.floor(dashCount / 2)))
        : 0;
    const railH = els.msgRail.clientHeight || els.chatScroll.clientHeight;
    const center = railH / 2;
    // 整组横线的中点（奇数时正好落在中心的一根上）
    const groupMid = (dashCount - 1) / 2;

    for (let k = 0; k < dashCount; k++) {
        const index = start + k;
        const node = nodes[index];
        const dash = dashes[k];
        if (!node || !dash) continue;
        const text = (node.querySelector('.body')?.textContent || '').trim();
        // k 自上而下递增：第 1 条在最上，最后一条在最下；整组以中线为对称轴
        dash.style.top = (center + (k - groupMid) * RAIL_DASH_GAP) + 'px';
        dash.dataset.index = String(index);
        dash.title = text.slice(0, 60) || '（空消息）';
        dash.classList.toggle('active', index === active);
    }
    for (let i = 0; i < items.length; i++) {
        items[i].classList.toggle('active', i === active);
    }
}

function jumpToUserMessage(index) {
    const nodes = userMessageNodes();
    const node = nodes[index];
    if (!node) return;
    const scroll = els.chatScroll;
    // 首尾两条必须滚到真正的顶端/底端，否则边界钳制不生效，高亮会落到相邻条目上
    const target = index === 0
        ? 0
        : index === nodes.length - 1
            ? scroll.scrollHeight - scroll.clientHeight
            : Math.max(0, userMessageTop(node) - 18);
    scroll.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    const body = node.querySelector('.body');
    if (body) {
        body.classList.remove('flash');
        void body.offsetWidth;
        body.classList.add('flash');
        setTimeout(() => body.classList.remove('flash'), 1300);
    }
}

function initMessageRail() {
    if (!els.msgRail || !els.chatScroll) return;
    let ticking = false;
    const schedule = () => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => {
            ticking = false;
            updateRailMarkers();
        });
    };
    els.chatScroll.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    if (window.ResizeObserver) new ResizeObserver(schedule).observe(els.chatScroll);
}

function enterChatLayout() {
    closeCommandPanel();
    const modeTabs = els.hero.querySelector('.mode-tabs');
    if (els.promptBox.parentElement !== els.composerSlot) {
        els.composerSlot.appendChild(els.promptBox);
    }
    els.hero.classList.add('hidden');
    els.chatView.classList.remove('hidden');
    els.composerSlot.classList.remove('hidden');
    if (modeTabs) modeTabs.classList.add('hidden');
    autosizeInput();
    updateRailMarkers();
}

function enterEmptyLayout() {
    closeCommandPanel();
    const modeTabs = els.hero.querySelector('.mode-tabs');
    if (els.promptBox.parentElement !== els.hero) {
        if (modeTabs) els.hero.insertBefore(els.promptBox, modeTabs);
        else els.hero.appendChild(els.promptBox);
    }
    if (modeTabs) modeTabs.classList.remove('hidden');
    els.hero.classList.remove('hidden');
    els.chatView.classList.add('hidden');
    els.composerSlot.classList.add('hidden');
    autosizeInput();
}

function autosizeInput() {
    els.promptInput.style.height = 'auto';
    els.promptInput.style.height = Math.min(els.promptInput.scrollHeight, 160) + 'px';
}

function updateButtons() {
    // 停止按钮只针对当前正在查看的会话；后台会话通过左侧亮点表示，不在此处显示停止
    els.stopBtn.classList.toggle('hidden', !isConvGenerating(currentViewConvId()));
}

function handleSseEvent(raw, onDelta, onTimings) {
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
        if (!line || line.startsWith(':')) continue;
        if (!line.startsWith('data:')) continue;

        let value = line.slice(5);
        if (value.startsWith(' ')) value = value.slice(1);
        if (value === '[DONE]') continue;

        let chunk;
        try {
            chunk = JSON.parse(value);
        } catch {
            continue;
        }

        if (chunk && chunk.error) {
            onDelta({ content: '\n\n[错误] ' + (chunk.error.message || '未知错误') });
            continue;
        }

        // llama.cpp 在最后一帧 choices[0].finish_reason 里附带 timings（预填充/生成耗时），
        // 提取给性能面板使用。位置不固定：可能在顶层，也可能在 choice 内。
        const timings = chunk && (
            chunk.timings ||
            (chunk.choices && chunk.choices[0] && chunk.choices[0].timings)
        );
        if (timings && typeof timings === 'object' && onTimings) onTimings(timings);

        const delta = chunk && chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
        if (delta) onDelta(delta);
    }
}

async function readSse(response, onDelta, onTimings) {
    if (!response.body) throw new Error('响应没有可读数据流');
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            let index;
            while ((index = buffer.indexOf('\n\n')) !== -1) {
                const raw = buffer.slice(0, index);
                buffer = buffer.slice(index + 2);
                handleSseEvent(raw, onDelta, onTimings);
            }
        }
        buffer += decoder.decode();
        if (buffer.trim()) handleSseEvent(buffer, onDelta, onTimings);
    } finally {
        try {
            reader.releaseLock();
        } catch { }
    }
}

async function sendMessage(text, images) {
    const imageList = Array.isArray(images) ? images : [];
    const userText = String(text || '').trim();
    if (isConvGenerating(currentViewConvId()) || (!userText && !imageList.length)) return;
    if (warnIfOffline()) return; // 模型未连接且用户取消发送时中止

    const conv = ensureConversation();
    ensureMessageIds(conv);
    // 发送前记录滚动状态：贴底则发送后跟随到底，否则保留用户当前位置
    const wasAtBottom = isAtBottom(els.chatScroll);
    const prevScrollTop = els.chatScroll ? els.chatScroll.scrollTop : 0;
    const userMessage = { id: makeId(), role: 'user', content: userText };
    if (imageList.length) userMessage.images = imageList;
    if (pendingQuoteStillPresent(els.promptInput, state.pendingMainQuote)) {
        userMessage.quotes = [state.pendingMainQuote];
    }
    conv.messages.push(userMessage);
    state.pendingMainQuote = null;
    if (conv.messages.filter(m => m.role === 'user').length === 1) {
        conv.title = (userText || '图片').slice(0, 24);
    }

    const assistantMessage = { id: makeId(), role: 'assistant', content: '' };
    conv.messages.push(assistantMessage);
    const targetIndex = conv.messages.length - 1;
    conv.updatedAt = Date.now();

    els.promptInput.value = '';
    clearPendingImages();
    saveConversations();
    renderWorkspaceTree();
    renderMessages();
    enterChatLayout();
    // 重建后恢复滚动：贴底则跟到新消息，否则保持用户原来的阅读位置
    if (wasAtBottom) {
        els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
    } else if (els.chatScroll) {
        els.chatScroll.scrollTop = prevScrollTop;
    }

    await runCompletion({
        conv,
        assistantMessage,
        payloadMessages: buildPayloadMessages(conv.messages, targetIndex),
        targetIndex,
        followBottom: true
    });
}

async function runCompletion({ conv, assistantMessage, payloadMessages, targetIndex, followBottom }) {
    const convId = conv.id;
    const controller = new AbortController();
    const toolParser = createToolLogParser(convId);
    const task = {
        convId,
        controller,
        conv,
        assistantMessage,
        targetIndex,
        followBottom
    };

    // 生成中只在最初把视图滚到目标一次；之后每个 chunk 动态定位当前可见节点，
    // 因为用户可能已经切到别的会话，那个会话的 DOM 与当前会话无关。
    if (targetIndex != null && !followBottom && convId === currentViewConvId()) {
        const item = els.chatScroll.querySelector('.msg[data-index="' + targetIndex + '"]');
        if (item) item.scrollIntoView({ block: 'center' });
    }

    startGenerationTask(task);

    try {
        const response = await fetch(API_BASE + '/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: getSelectedModel().alias,
                messages: payloadMessages,
                stream: true
            }),
            signal: controller.signal
        });

        if (!response.ok) {
            const detail = (await response.text()).slice(0, 200);
            throw new Error('HTTP ' + response.status + (detail ? ': ' + detail : ''));
        }

        await readSse(response, delta => {
            // reasoning 始终写入数据；只有当前正在看这个会话时才更新其 reasoning 面板
            if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length) {
                toolParser.feed(delta.reasoning_content);
                appendReasoning(assistantMessage, delta.reasoning_content);
                const nodes = findStreamingNodes(task);
                if (nodes && nodes.body) {
                    const panel = ensureStreamingReasoningPanel(nodes.body, assistantMessage);
                    scheduleReasoningRender(panel, assistantMessage);
                }
            }
            if (typeof delta.content === 'string' && delta.content.length) {
                assistantMessage.content += delta.content;
                const nodes = findStreamingNodes(task);
                if (nodes && nodes.text) scheduleRichRender(nodes.text, assistantMessage.content, true);
                // 不再自动滚到底部
            }
        }, timings => perfCaptureTimings(timings));
    } catch (error) {
        const suffix = error.name === 'AbortError'
            ? '\n\n（已停止）'
            : '\n\n[错误] ' + error.message;
        assistantMessage.content += suffix;
        const nodes = findStreamingNodes(task);
        if (nodes && nodes.text) scheduleRichRender(nodes.text, assistantMessage.content, false);
    } finally {
        // 生成结束：确保 reasoning 面板折叠、停止扫光动画，并把标题从"进行中"改回"执行过程"。
        // 面板默认就是折叠的，这里主要处理用户中途展开过的情况。
        const nodes = findStreamingNodes(task);
        if (nodes && nodes.body) {
            const panel = nodes.body.querySelector('.reasoning-panel');
            if (panel) {
                panel.open = false;
                panel.classList.remove('is-active');
                const title = panel.querySelector('.reasoning-summary-title');
                if (title) title.textContent = '执行过程';
                updateReasoningPanel(panel, assistantMessage);
            }
        }
        if (nodes && nodes.text) scheduleRichRender(nodes.text, assistantMessage.content, false);
        toolParser.finish();
        finishGenerationTask(convId);
        conv.updatedAt = Date.now();
        saveConversations();
        // 只有当前正在看的会话才把焦点还给输入框，避免打断后台会话所在页面
        if (convId === currentViewConvId()) els.promptInput.focus();
    }
}

/* ===== 模型选择：自定义下拉面板（选项与托盘菜单一致，持久化到 localStorage） ===== */

function getSelectedModel() {
    return MODEL_OPTIONS.find(m => m.name === state.selectedModelName) || MODEL_OPTIONS[0];
}

function renderModelMenu() {
    if (!els.modelSelectMenu) return;
    const current = getSelectedModel();
    els.modelSelectMenu.innerHTML = '';
    for (const model of MODEL_OPTIONS) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'model-option' + (model.name === current.name ? ' active' : '');
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', model.name === current.name ? 'true' : 'false');
        item.dataset.model = model.name;

        const text = document.createElement('span');
        text.textContent = model.name;
        const check = document.createElement('span');
        check.className = 'model-option-check';
        check.textContent = '✓';
        item.appendChild(text);
        item.appendChild(check);

        item.addEventListener('click', event => {
            event.stopPropagation();
            selectModel(model.name);
            closeModelMenu();
        });
        els.modelSelectMenu.appendChild(item);
    }
    if (els.modelSelectLabel) els.modelSelectLabel.textContent = current.name;
}

function selectModel(name) {
    const model = MODEL_OPTIONS.find(m => m.name === name);
    if (!model) return;
    state.selectedModelName = model.name;
    try { localStorage.setItem(MODEL_STORAGE_KEY, model.name); } catch { }
    if (els.modelSelectLabel) els.modelSelectLabel.textContent = model.name;
}

function openModelMenu() {
    if (!els.modelSelectMenu) return;
    closeRowMenu();
    closeRegenMenu();
    closeCommandPanel();
    renderModelMenu();
    state.modelMenuOpen = true;
    els.modelSelect.classList.add('open');
    els.modelSelectMenu.classList.remove('hidden');
    els.modelSelectBtn.setAttribute('aria-expanded', 'true');
    const active = els.modelSelectMenu.querySelector('.model-option.active');
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
}

function closeModelMenu() {
    if (!state.modelMenuOpen || !els.modelSelectMenu) return;
    state.modelMenuOpen = false;
    els.modelSelect.classList.remove('open');
    els.modelSelectMenu.classList.add('hidden');
    els.modelSelectBtn.setAttribute('aria-expanded', 'false');
}

function toggleModelMenu() {
    if (state.modelMenuOpen) closeModelMenu();
    else openModelMenu();
}

function initModelSelect() {
    if (!els.modelSelectBtn || !els.modelSelectMenu) return;
    if (els.modelSelectLabel) els.modelSelectLabel.textContent = getSelectedModel().name;
    els.modelSelectBtn.addEventListener('click', event => {
        event.stopPropagation();
        toggleModelMenu();
    });
    els.modelSelectMenu.addEventListener('click', event => event.stopPropagation());
}

/* ===== “+”面板：专家 / 技能 / 模式 占位入口 ===== */

function renderCommandPanel() {
    if (!els.commandPanel) return;
    els.commandPanel.classList.remove('expert-mode');
    els.commandPanel.innerHTML = '';
    for (const cmd of COMMAND_OPTIONS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'command-btn';
        btn.setAttribute('role', 'menuitem');
        btn.dataset.command = cmd.id;
        btn.title = cmd.hint;

        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('width', '16');
        svg.setAttribute('height', '16');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');
        svg.innerHTML = cmd.icon;

        const label = document.createElement('span');
        label.textContent = cmd.label;
        btn.appendChild(svg);
        btn.appendChild(label);
        btn.addEventListener('click', event => {
            event.stopPropagation();
            if (cmd.id === 'expert') renderExpertPicker();
            // skill / mode 仍为占位
        });
        els.commandPanel.appendChild(btn);
    }
}

// 在 + 面板里展开专家选择器：每个对话单独选择，写入当前会话的 expertId。
function renderExpertPicker() {
    if (!els.commandPanel || !window.LlamaExperts) return;
    const api = window.LlamaExperts;
    const conv = getActiveConversation();
    const activeId = (conv && conv.expertId) || 'general';
    els.commandPanel.innerHTML = '';
    els.commandPanel.classList.add('expert-mode');

    // 返回按钮
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'command-btn';
    back.title = '返回';
    back.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg><span>返回</span>';
    back.addEventListener('click', ev => { ev.stopPropagation(); renderCommandPanel(); });
    els.commandPanel.appendChild(back);

    for (const e of api.list()) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'command-btn' + (e.id === activeId ? ' selected' : '');
        btn.title = e.prompt || e.desc || e.name;
        btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.2"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/></svg>';
        const name = document.createElement('span');
        name.textContent = e.name;
        btn.appendChild(name);
        if (e.desc) {
            const desc = document.createElement('span');
            desc.className = 'command-btn-expert-desc';
            desc.textContent = e.desc;
            btn.appendChild(desc);
        }
        if (e.id === activeId) {
            const tick = document.createElement('span');
            tick.textContent = '✓';
            btn.appendChild(tick);
        }
        btn.addEventListener('click', ev => {
            ev.stopPropagation();
            // 新建对话界面还没有会话：用户既然选了专家就创建一个会话来承载它，
            // 之后 sendMessage 会复用这个会话，expertId 得以保留。
            const target = ensureConversation();
            if (target) {
                target.expertId = e.id;
                saveConversations();
                renderWorkspaceTree();
            }
            closeCommandPanel();
        });
        els.commandPanel.appendChild(btn);
    }
}

function openCommandPanel() {
    if (!els.commandPanel || !els.commandMenuBtn) return;
    closeRowMenu();
    closeRegenMenu();
    closeModelMenu();
    renderCommandPanel();
    state.commandPanelOpen = true;
    els.commandPanel.classList.remove('hidden');
    els.commandMenuBtn.classList.add('active');
    els.commandMenuBtn.setAttribute('aria-expanded', 'true');
    // 聊天状态下输入框贴近屏幕底部，展开时把整个输入框上移，给面板腾出空间
    if (els.promptBox.parentElement === els.composerSlot) {
        els.composerSlot.classList.add('commands-open');
    } else if (els.hero) {
        els.hero.classList.add('commands-open');
    }
}

function closeCommandPanel() {
    if (!state.commandPanelOpen || !els.commandPanel) return;
    state.commandPanelOpen = false;
    els.commandPanel.classList.add('hidden');
    if (els.commandMenuBtn) {
        els.commandMenuBtn.classList.remove('active');
        els.commandMenuBtn.setAttribute('aria-expanded', 'false');
    }
    if (els.composerSlot) els.composerSlot.classList.remove('commands-open');
    if (els.hero) els.hero.classList.remove('commands-open');
}

function toggleCommandPanel() {
    if (state.commandPanelOpen) closeCommandPanel();
    else openCommandPanel();
}

function initCommandPanel() {
    if (!els.commandMenuBtn || !els.commandPanel) return;
    els.commandMenuBtn.addEventListener('click', event => {
        event.stopPropagation();
        toggleCommandPanel();
    });
    els.commandPanel.addEventListener('click', event => event.stopPropagation());
}

function submitFromInput() {
    const value = els.promptInput.value;
    const images = state.pendingImages.slice();
    if (isConvGenerating(currentViewConvId()) || (!value.trim() && !images.length)) return;
    sendMessage(value, images);
}

els.stopBtn.addEventListener('click', () => {
    // 只停止当前查看会话的生成，不影响后台其它会话
    stopGenerationForConv(currentViewConvId());
});

els.promptInput.addEventListener('input', autosizeInput);

els.promptInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submitFromInput();
});

els.newChatBtn.addEventListener('click', newChat);

els.sidebarToggle.addEventListener('click', toggleSidebar);

els.workspaceSearchBtn.addEventListener('click', event => {
    event.stopPropagation();
    toggleWorkspaceSearch();
});

els.workspaceSearchInput.addEventListener('click', event => event.stopPropagation());

els.workspaceSearchInput.addEventListener('input', renderWorkspaceTree);

els.workspaceSearchInput.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        event.preventDefault();
        closeWorkspaceSearch();
    }
});

els.workspaceSearchClear.addEventListener('click', event => {
    event.stopPropagation();
    els.workspaceSearchInput.value = '';
    renderWorkspaceTree();
    els.workspaceSearchInput.focus();
});

els.workspaceFilesBtn.addEventListener('click', event => {
    event.stopPropagation();
    toggleFilesMode();
});

els.filePreviewClose.addEventListener('click', event => {
    event.stopPropagation();
    closeFilePreview();
});

els.workspaceMenuBtn.addEventListener('click', event => {
    event.stopPropagation();
    if (state.workspaceMenuOpen) closeWorkspaceMenu();
    else openWorkspaceMenu();
});

els.menuViewTimeline.addEventListener('click', event => {
    event.stopPropagation();
    setViewMode('timeline');
});

els.menuViewGrouped.addEventListener('click', event => {
    event.stopPropagation();
    setViewMode('grouped');
});

els.menuNewFolder.addEventListener('click', event => {
    event.stopPropagation();
    showFolderNameInput();
});

els.folderCreateBtn.addEventListener('click', event => {
    event.stopPropagation();
    commitNewFolder();
});

els.folderCancelBtn.addEventListener('click', event => {
    event.stopPropagation();
    closeWorkspaceMenu();
});

els.newFolderInput.addEventListener('click', event => event.stopPropagation());

els.newFolderInput.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Enter') {
        event.preventDefault();
        commitNewFolder();
    } else if (event.key === 'Escape') {
        event.preventDefault();
        closeWorkspaceMenu();
    }
});

document.addEventListener('click', event => {
    if (state.regenMenuOpen && els.regenMenu && !els.regenMenu.contains(event.target)) {
        closeRegenMenu();
    }
    if (state.rowMenuOpen && els.rowMenu && !els.rowMenu.contains(event.target)) {
        closeRowMenu();
    }
    if (state.workspaceSearchOpen && !els.workspaceBar.contains(event.target)) {
        closeWorkspaceSearch();
    }
    if (state.workspaceMenuOpen && !els.workspaceBar.contains(event.target)) {
        closeWorkspaceMenu();
    }
    if (state.themeMenuOpen && !els.themeMenu.contains(event.target)) {
        closeThemeMenu();
    }
    if (state.modelMenuOpen && !els.modelSelect.contains(event.target)) {
        closeModelMenu();
    }
    if (state.commandPanelOpen && !els.commandPanel.contains(event.target)
        && !els.commandMenuBtn.contains(event.target)) {
        closeCommandPanel();
    }
});

document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && state.selectionMenuOpen) {
        closeSelectionMenu();
    }
    if (event.key === 'Escape' && els.imageLightbox && !els.imageLightbox.classList.contains('hidden')) {
        closeImageLightbox();
    }
    if (event.key === 'Escape' && state.regenMenuOpen) {
        closeRegenMenu();
    }
    if (event.key === 'Escape' && state.rowMenuOpen) {
        closeRowMenu();
    }
    if (event.key === 'Escape' && state.workspaceMenuOpen) {
        closeWorkspaceMenu();
    }
    if (event.key === 'Escape' && state.settingsOpen) {
        closeSettings();
    }
    if (event.key === 'Escape' && state.themeMenuOpen) {
        closeThemeMenu();
    }
    if (event.key === 'Escape' && state.modelMenuOpen) {
        closeModelMenu();
    }
    if (event.key === 'Escape' && state.commandPanelOpen) {
        closeCommandPanel();
    }
});

function renderThemeMenu() {
    if (!els.themeSubmenu || !window.LlamaThemes) return;
    const current = window.LlamaThemes.current();
    els.themeSubmenu.querySelectorAll('.theme-item').forEach(el => el.remove());
    for (const theme of window.LlamaThemes.list()) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'theme-item' + (theme.id === current ? ' active' : '');
        item.dataset.themeId = theme.id;

        const nameRow = document.createElement('span');
        nameRow.className = 'theme-item-name';
        const name = document.createElement('span');
        name.textContent = theme.name;
        const check = document.createElement('span');
        check.className = 'theme-item-check';
        check.textContent = '✓';
        nameRow.appendChild(name);
        nameRow.appendChild(check);

        const desc = document.createElement('span');
        desc.className = 'theme-item-desc';
        desc.textContent = theme.desc || '';

        item.appendChild(nameRow);
        item.appendChild(desc);
        item.addEventListener('click', event => {
            event.stopPropagation();
            window.LlamaThemes.apply(theme.id);
            closeThemeMenu();
        });
        els.themeSubmenu.appendChild(item);
    }
}

function setThemeSubmenuOpen(open) {
    if (!els.themeSubmenu || !els.settingsThemeToggle) return;
    els.themeSubmenu.classList.toggle('hidden', !open);
    els.settingsThemeToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function openThemeMenu() {
    if (!els.themeMenu || !window.LlamaThemes) return;
    closeRowMenu();
    closeRegenMenu();
    if (state.workspaceSearchOpen) closeWorkspaceSearch();
    if (state.workspaceMenuOpen) closeWorkspaceMenu();
    renderThemeMenu();
    setThemeSubmenuOpen(false);
    state.themeMenuOpen = true;
    els.themeMenu.classList.remove('hidden');
}

function closeThemeMenu() {
    state.themeMenuOpen = false;
    if (els.themeMenu) els.themeMenu.classList.add('hidden');
}

function toggleThemeMenu() {
    if (state.themeMenuOpen) closeThemeMenu();
    else openThemeMenu();
}

/* ===== 设置面板：正中模态，左栏目 + 右内容 ===== */

// —— 存储栏目 ——
const STORAGE_LABELS = {
    [STORAGE_KEY]: '对话记录',
    [FOLDER_STORAGE_KEY]: '文件夹',
    [TRASH_STORAGE_KEY]: '回收站',
    [MODEL_STORAGE_KEY]: '模型选择',
    [TOOL_LOG_STORAGE_KEY]: '工具日志'
};

function formatBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
}

function renderStorageInfo() {
    if (!els.storageSummary || !els.storageTable) return;
    const keys = Object.keys(STORAGE_LABELS);
    let total = 0;
    const rows = [];
    for (const key of keys) {
        const raw = localStorage.getItem(key) || '';
        const bytes = new Blob([raw]).size; // UTF-8 实际字节数
        total += bytes;
        rows.push({ key, label: STORAGE_LABELS[key], bytes });
    }
    // 会话/文件夹数量
    let convCount = 0, folderCount = 0;
    try { convCount = Array.isArray(state.conversations) ? state.conversations.length : 0; } catch {}
    try { folderCount = Array.isArray(state.folders) ? state.folders.length : 0; } catch {}

    els.storageSummary.innerHTML = '存储位置：浏览器本地存储 <b>localStorage</b>（同源 ' + location.origin + '）<br>'
        + '共 <b>' + convCount + '</b> 个对话 · <b>' + folderCount + '</b> 个文件夹 · 合计 <b>' + formatBytes(total) + '</b>';

    els.storageTable.innerHTML = '';
    for (const row of rows) {
        const el = document.createElement('div');
        el.className = 'storage-row';
        const keyEl = document.createElement('span');
        keyEl.className = 'storage-key';
        keyEl.textContent = row.key;
        const label = document.createElement('span');
        label.textContent = row.label;
        const size = document.createElement('span');
        size.className = 'storage-size';
        size.textContent = formatBytes(row.bytes);
        el.appendChild(keyEl);
        el.appendChild(label);
        el.appendChild(size);
        els.storageTable.appendChild(el);
    }
}

function exportAllConversations() {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate())
        + '-' + pad(now.getHours()) + pad(now.getMinutes());
    const payload = {
        exported_at: now.toISOString(),
        version: 1,
        conversations: state.conversations || [],
        folders: state.folders || [],
        trash: state.trash || [],
        tool_logs: state.toolLogs || []
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'llama-conversations-' + stamp + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function clearAllConversations() {
    const ok = window.confirm('确定清空所有对话数据吗？\\n这会删除全部对话、文件夹、回收站和工具日志，且不可恢复。\\n建议先“导出全部对话”备份。');
    if (!ok) return;
    [STORAGE_KEY, FOLDER_STORAGE_KEY, TRASH_STORAGE_KEY, TOOL_LOG_STORAGE_KEY].forEach(key => {
        try { localStorage.removeItem(key); } catch {}
    });
    // 重置内存状态
    state.conversations = [];
    state.folders = [];
    state.trash = [];
    state.toolLogs = [];
    state.activeId = null;
    state.tempConversation = null;
    state.tempMode = false;
    saveConversations();
    saveFolders();
    saveTrash();
    closeSettings();
    renderWorkspaceTree();
    renderToolLogs(false);
    enterEmptyLayout();
}

/* ===== 设置面板：专家（系统提示词）管理，通过 LlamaExperts 接口 ===== */

let expertEditingId = null; // null=新建；字符串=正在编辑该 id

function renderExpertList() {
    if (!els.expertList || !window.LlamaExperts) return;
    const api = window.LlamaExperts;
    els.expertList.innerHTML = '';
    // 设置面板里只做"专家本身"的增删改；选择哪个专家属于单个对话，在 + 号菜单里操作。
    for (const e of api.list()) {
        const item = document.createElement('div');
        item.className = 'expert-item';

        const main = document.createElement('div');
        main.className = 'expert-item-main';
        const name = document.createElement('div');
        name.className = 'expert-item-name';
        name.textContent = e.name;
        const desc = document.createElement('div');
        desc.className = 'expert-item-desc';
        desc.textContent = e.desc || (e.prompt ? e.prompt.slice(0, 60) : '（无系统提示词）');
        main.appendChild(name);
        main.appendChild(desc);

        const actions = document.createElement('div');
        actions.className = 'expert-item-actions';
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'expert-icon-btn';
        editBtn.title = '编辑';
        editBtn.textContent = '✎';
        editBtn.addEventListener('click', ev => { ev.stopPropagation(); openExpertEditor(e.id); });
        actions.appendChild(editBtn);
        // 删除按钮（内置不可删）
        if (!e.builtin) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'expert-icon-btn danger';
            delBtn.title = '删除';
            delBtn.textContent = '×';
            delBtn.addEventListener('click', ev => {
                ev.stopPropagation();
                if (window.confirm('确定删除专家「' + e.name + '」吗？')) {
                    api.remove(e.id);
                    renderExpertList();
                }
            });
            actions.appendChild(delBtn);
        }

        item.appendChild(main);
        item.appendChild(actions);
        els.expertList.appendChild(item);
    }
}

function openExpertEditor(id) {
    if (!els.expertEditor) return;
    expertEditingId = typeof id === 'string' ? id : null;
    const e = expertEditingId ? window.LlamaExperts.get(expertEditingId) : null;
    if (els.expertEditorTitle) els.expertEditorTitle.textContent = e ? '编辑专家 · ' + e.name : '新建专家';
    if (els.expertName) els.expertName.value = e ? e.name : '';
    if (els.expertDesc) els.expertDesc.value = e ? e.desc : '';
    if (els.expertPrompt) els.expertPrompt.value = e ? e.prompt : '';
    els.expertEditor.classList.remove('hidden');
    if (els.expertName) els.expertName.focus();
}

function closeExpertEditor() {
    expertEditingId = null;
    if (els.expertEditor) els.expertEditor.classList.add('hidden');
}

function saveExpert() {
    const api = window.LlamaExperts;
    if (!api || !els.expertName) return;
    const data = {
        name: els.expertName.value,
        desc: els.expertDesc ? els.expertDesc.value : '',
        prompt: els.expertPrompt ? els.expertPrompt.value : ''
    };
    if (!String(data.name).trim()) { window.alert('请填写专家名称'); els.expertName.focus(); return; }
    if (expertEditingId) api.update(expertEditingId, data);
    else api.add(data);
    closeExpertEditor();
    renderExpertList();
}

function renderSettingsThemeCards() {
    if (!els.settingsThemeGrid || !window.LlamaThemes) return;
    els.settingsThemeGrid.innerHTML = '';
    const current = window.LlamaThemes.current();
    const icons = {
        night: '<circle cx="12" cy="12" r="4"/><path d="M20 15.5A8 8 0 0 1 8.5 4 8 8 0 1 0 20 15.5z"/>',
        day: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
        colorful: '<path d="M12 3a9 9 0 1 0 0 18h1.5a2 2 0 0 0 1.4-3.4 2 2 0 0 1 1.4-3.4H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7.5" r="1"/><circle cx="15" cy="7.5" r="1"/>'
    };
    const defaultIcon = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2"/>';
    for (const theme of window.LlamaThemes.list()) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'settings-theme-card' + (theme.id === current ? ' active' : '');
        card.dataset.themeId = theme.id;
        card.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
            + (icons[theme.id] || defaultIcon) + '</svg>'
            + '<span class="theme-card-name"></span>'
            + '<span class="theme-card-desc"></span>'
            + '<span class="theme-card-check">✓</span>';
        card.querySelector('.theme-card-name').textContent = theme.name;
        card.querySelector('.theme-card-desc').textContent = theme.desc || '';
        card.addEventListener('click', event => {
            event.stopPropagation();
            window.LlamaThemes.apply(theme.id);
            renderSettingsThemeCards();
        });
        els.settingsThemeGrid.appendChild(card);
    }
}

function setSettingsSection(section) {
    if (section !== 'general' && section !== 'theme' && section !== 'storage' && section !== 'expert') section = 'general';
    state.settingsSection = section;
    if (els.settingsNav) {
        els.settingsNav.querySelectorAll('.settings-nav-item').forEach(item => {
            item.classList.toggle('active', item.dataset.section === section);
        });
    }
    document.querySelectorAll('.settings-section').forEach(sec => {
        sec.classList.toggle('hidden', sec.dataset.section !== section);
        sec.classList.toggle('active', sec.dataset.section === section);
    });
    if (section === 'theme') renderSettingsThemeCards();
    if (section === 'storage') renderStorageInfo();
    if (section === 'expert') renderExpertList();
}

function openSettings() {
    if (!els.settingsOverlay) return;
    closeRowMenu();
    closeRegenMenu();
    closeThemeMenu();
    closeModelMenu();
    if (state.workspaceSearchOpen) closeWorkspaceSearch();
    if (state.workspaceMenuOpen) closeWorkspaceMenu();
    if (state.commandPanelOpen) closeCommandPanel();
    state.settingsOpen = true;
    els.settingsOverlay.classList.remove('hidden');
    setSettingsSection(state.settingsSection);
}

function closeSettings() {
    state.settingsOpen = false;
    if (els.settingsOverlay) els.settingsOverlay.classList.add('hidden');
}

els.themeMenuBtn.addEventListener('click', event => {
    event.stopPropagation();
    openSettings();
});

if (els.settingsModalClose) {
    els.settingsModalClose.addEventListener('click', event => {
        event.stopPropagation();
        closeSettings();
    });
}
if (els.settingsOverlay) {
    els.settingsOverlay.addEventListener('click', event => {
        if (event.target === els.settingsOverlay) closeSettings();
    });
}
if (els.settingsNav) {
    els.settingsNav.addEventListener('click', event => {
        const item = event.target.closest('.settings-nav-item');
        if (item) setSettingsSection(item.dataset.section);
    });
}
if (els.storageExportBtn) {
    els.storageExportBtn.addEventListener('click', event => {
        event.stopPropagation();
        exportAllConversations();
    });
}
if (els.storageClearBtn) {
    els.storageClearBtn.addEventListener('click', event => {
        event.stopPropagation();
        clearAllConversations();
    });
}

// 专家管理按钮
if (els.expertNewBtn) els.expertNewBtn.addEventListener('click', ev => { ev.stopPropagation(); openExpertEditor(null); });
if (els.expertSaveBtn) els.expertSaveBtn.addEventListener('click', ev => { ev.stopPropagation(); saveExpert(); });
if (els.expertCancelBtn) els.expertCancelBtn.addEventListener('click', ev => { ev.stopPropagation(); closeExpertEditor(); });

if (els.settingsGeneralBtn) {
    // “常规”目前仅占位，不绑定功能
    els.settingsGeneralBtn.addEventListener('click', event => {
        event.stopPropagation();
    });
}

if (els.settingsThemeToggle) {
    els.settingsThemeToggle.addEventListener('click', event => {
        event.stopPropagation();
        const open = els.settingsThemeToggle.getAttribute('aria-expanded') === 'true';
        setThemeSubmenuOpen(!open);
    });
}

const PREVIEW_MIN_WIDTH = 220;
const PREVIEW_MAX_WIDTH = 760;

function applyPreviewWidth(width) {
    const max = Math.max(PREVIEW_MIN_WIDTH, Math.min(PREVIEW_MAX_WIDTH, window.innerWidth - 520));
    const clamped = Math.round(Math.min(max, Math.max(PREVIEW_MIN_WIDTH, width)));
    state.previewWidth = clamped;
    saveUiState();
    els.fileSidebar.style.setProperty('--preview-width', clamped + 'px');
    updateSidebarAutoCollapse();
}

function initFilePreviewResizer() {
    let resizing = false;
    const stop = () => {
        if (!resizing) return;
        resizing = false;
        els.fileSidebar.classList.remove('resizing');
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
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
        applyPreviewWidth(window.innerWidth - event.clientX);
    });
    document.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
}

function init() {
    initRichRenderer();
    // 主题切换后重绘已渲染的流程图，让配色跟随主题
    document.addEventListener('llama-theme-change', () => rerenderMermaidBlocks());
    autosizeInput();
    updateButtons();
    applyPreviewWidth(state.previewWidth);
    setFilePreviewOpen(state.previewOpen);
    initSidebarAutoCollapse();
    initFilePreviewResizer();
    window.addEventListener('pagehide', saveUiState);
    window.addEventListener('beforeunload', saveUiState);

    const sorted = [...state.conversations].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!state.activeId || !state.conversations.some(conv => conv.id === state.activeId)) {
        state.activeId = sorted.length ? sorted[0].id : null;
    }
    for (const conv of state.conversations) ensureMessageIds(conv);
    if (state.tempConversation) ensureMessageIds(state.tempConversation);
    saveConversations();

    // 兼容旧数据：把历史 WebP 图片异步转成 llama.cpp 可解码的 JPEG；完成后重渲染一次。
    migrateLegacyWebpImages().then(changed => {
        if (changed) {
            const top = state.scrollPositions[currentViewConvId()];
            if (Number.isFinite(top) && top > 0) state.pendingScrollRestore = top;
            renderMessages();
        }
    });

    renderWorkspaceTree();
    renderToolLogs(false);

    if (sorted.length) {
        // 刷新恢复：登记上次保存的滚动位置，renderMessages 完成后恢复
        const savedTop = state.scrollPositions[state.activeId];
        if (Number.isFinite(savedTop) && savedTop > 0) state.pendingScrollRestore = savedTop;
        renderMessages();
        enterChatLayout();
    } else {
        enterEmptyLayout();
    }

    if (state.viewMode === 'files') {
        const expandedDirs = Array.from(state.expandedFiles);
        loadFileDir('').then(async () => {
            // sessionStorage 只保存了展开状态，没有保存目录内容；刷新后要按展开列表重新拉取。
            await Promise.all(expandedDirs.map(dir => loadFileDir(dir)));
            renderWorkspaceTree();
            if (state.previewOpen && state.previewPath) {
                const name = state.previewPath.split('/').pop() || state.previewPath;
                openFilePreview({ path: state.previewPath, name, size: 0, mtime: '' }, true);
            }
        });
    } else if (state.previewOpen && state.previewPath) {
        const name = state.previewPath.split('/').pop() || state.previewPath;
        openFilePreview({ path: state.previewPath, name, size: 0, mtime: '' }, true);
    }

    initModelSelect();
    initCommandPanel();
    initTempMode();
    initMessageRail();
    initExportButton();
    initRowMenu();
    initImageLightbox();
    initImagePicker();
    initImagePaste();
    initRegenMenu();
    initSidebarTabs();
    initSideChat();
    initSelectionMenu();
    initPerfMonitor();
    initConnectionMonitor();
    setSidebarTab(state.sidebarTab);
    renderPendingImages();
    scheduleBuddyBlink();
}

init();
