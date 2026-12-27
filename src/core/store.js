import { FOLDER_STORAGE_KEY, MODEL_OPTIONS, MODEL_STORAGE_KEY, STORAGE_KEY, TOOL_LOG_STORAGE_KEY, TRASH_STORAGE_KEY, UI_STATE_KEY } from './config.js';
import { emit } from './events.js';
import { pickHeroGreeting } from './utils.js';

export function loadConversations() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(parsed)) return [];
        // 历史旧对话没有 chatMode：统一归为工作对话（只有显式标记为 chat 的才是聊天对话）
        return parsed.map(c => (c && typeof c === 'object')
            ? { ...c, chatMode: c.chatMode === 'chat' ? 'chat' : 'work' }
            : c);
    } catch {
        return [];
    }
}

export function loadFolders() {
    try {
        const raw = localStorage.getItem(FOLDER_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export function loadTrash() {
    try {
        const raw = localStorage.getItem(TRASH_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export function loadToolLogs() {
    try {
        const raw = localStorage.getItem(TOOL_LOG_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const result = {};
        for (const [convId, logs] of Object.entries(parsed)) {
            if (!Array.isArray(logs)) continue;
            // 迁移：旧的扁平数组（每条工具调用）包成"第 1 轮"单组
            if (logs.length && !logs[0].round) {
                result[convId] = [{ round: 1, items: logs }];
            } else if (logs.length && Array.isArray(logs[0].items)) {
                result[convId] = logs;
            }
        }
        return result;
    } catch {
        return {};
    }
}

export function loadSelectedModelName() {
    try {
        const saved = localStorage.getItem(MODEL_STORAGE_KEY);
        if (saved && MODEL_OPTIONS.some(m => m.name === saved)) return saved;
    } catch { }
    return MODEL_OPTIONS[0].name;
}

export function loadUiState() {
    try {
        const raw = sessionStorage.getItem(UI_STATE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

export const savedUi = loadUiState();

// 思考模式开关：跨会话/刷新持久记忆，缺省默认开启
const THINKING_ENABLED_STORAGE_KEY = 'llama-frontend-thinking-enabled-v1';
export function loadThinkingEnabled() {
    try {
        return localStorage.getItem(THINKING_ENABLED_STORAGE_KEY) !== 'false';
    } catch {
        return true;
    }
}
export function saveThinkingEnabled(enabled) {
    try {
        localStorage.setItem(THINKING_ENABLED_STORAGE_KEY, enabled ? 'true' : 'false');
    } catch { }
}

export const state = {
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
    settingsOpen: false,
    settingsSection: 'general',
    modelMenuOpen: false,
    commandPanelOpen: false,
    // 首页「聊天 / 工作」开关：只活在内存，不持久化；刷新或点新建对话都回到 work
    chatMode: 'work',
    // 本次页面打开选定一句欢迎语，随首页模式开关切换而重抽（不持久化）
    heroGreeting: pickHeroGreeting('work'),
    // 从正文文件链接跳转定位到文件树时的持续高亮路径（点别处才清除，不持久化）
    treeHighlightPath: '',
    tempMode: false,
    tempConversation: null,
    tempReturnId: null,
    selectedModelName: loadSelectedModelName(),
    // 当前运行模型是否支持图片输入（来自 /health 的 vision 字段）：null=未知（不拦截），false=不支持
    modelVision: null,
    thinkingEnabled: loadThinkingEnabled(),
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

export function saveUiState() {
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

let lastStorageWarnAt = 0;
function notifyStorageError(label, error) {
    console.warn(`[${label}] localStorage save failed:`, error);
    const now = Date.now();
    if (now - lastStorageWarnAt < 5000) return;
    lastStorageWarnAt = now;
    if (typeof document === 'undefined' || !document.body) return;
    let banner = document.getElementById('storage-error-toast');
    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'storage-error-toast';
        banner.setAttribute('role', 'alert');
        banner.style.cssText = 'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:9999;padding:8px 14px;border-radius:8px;background:#b91c1c;color:#fff;font-size:13px;box-shadow:0 6px 20px rgba(0,0,0,.35);pointer-events:none;transition:opacity .25s ease;';
        document.body.appendChild(banner);
    }
    const isQuota = error && (error.name === 'QuotaExceededError' || error.code === 22 || error.code === 1014);
    banner.textContent = isQuota
        ? '本地存储空间已满，对话可能无法保存，请导出备份或清理旧对话/图片'
        : '本地存储写入失败，当前更改可能未保存';
    banner.style.opacity = '1';
    clearTimeout(banner._hideTimer);
    banner._hideTimer = setTimeout(() => { banner.style.opacity = '0'; }, 4000);
}

export function saveConversations() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state.conversations));
    } catch (error) {
        notifyStorageError('Stage C', error);
    }
    // 通知对话文件同步模块（增量落盘到 data/conversations/<id>.json）
    emit('conversations:saved');
}

export function saveFolders() {
    try {
        localStorage.setItem(FOLDER_STORAGE_KEY, JSON.stringify(state.folders));
    } catch (error) {
        notifyStorageError('Folders', error);
    }
}

export function saveTrash() {
    try {
        localStorage.setItem(TRASH_STORAGE_KEY, JSON.stringify(state.trash));
    } catch (error) {
        notifyStorageError('Trash', error);
    }
}

export function saveToolLogs() {
    try {
        const persisted = {};
        for (const [convId, logs] of Object.entries(state.toolLogs)) {
            if (convId === '__temp__') continue;
            if (Array.isArray(logs) && logs.length) persisted[convId] = logs;
        }
        localStorage.setItem(TOOL_LOG_STORAGE_KEY, JSON.stringify(persisted));
    } catch (error) {
        notifyStorageError('ToolLogs', error);
    }
}

/* ===== 生成状态查询（纯读 state，放在 store 里供 view / generation 等模块共用，避免循环依赖） ===== */

// 当前正在查看的会话 id（含临时模式），用于把流式内容写进正确的 DOM
export function currentViewConvId() {
    if (state.tempMode) return '__temp__';
    return state.activeId || null;
}

export function isConvGenerating(convId) {
    return !!(convId && state.generations.has(convId));
}

export function anyGenerating() {
    return state.generations.size > 0;
}
