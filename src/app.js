/*
 * 应用主体：装配各功能模块，执行初始化流程（由入口 main.js 在旧数据迁移完成后动态加载）。
 * 模块划分：core（配置/状态/工具/接口）、chat（会话与消息域）、
 * sidebar（左侧工作区与右侧边栏各面板）、features（设置/主题/模型等入口）。
 */

import { ensureConversationCreatedAt, ensureMessageIds } from './chat/conversations.js';
import { initImageLightbox, initImagePaste, initImagePicker, renderPendingImages } from './chat/images.js';
import { renderMessages } from './chat/messages.js';
import { initConversationFiles } from './chat/conversation-files.js';
import { initTopbarTitle } from './chat/topbar.js';
import { migrateLegacyWebpImages } from './chat/payload.js';
import { initSoftReload } from './features/soft-reload.js';
import { initSelectionMenu } from './chat/quote.js';
import { initRegenMenu } from './chat/regenerate.js';
import { initRichRenderer, rerenderMermaidBlocks } from './chat/rich-text.js';
import { initTempMode } from './chat/temp-mode.js';
import { autosizeInput, enterChatLayout, enterEmptyLayout, updateButtons } from './chat/view.js';
import { initConnectionMonitor } from './core/connection.js';
import { emit } from './core/events.js';
import { currentViewConvId, saveConversations, saveUiState, state } from './core/store.js';
import { initCommandPanel } from './features/command-panel.js';
import { initExportButton } from './features/export.js';
import { initModeSwitch } from './features/mode-switch.js';
import { els } from './core/dom.js';
import { initModelSelect } from './features/models.js';
import { initThinkingToggle } from './features/thinking-toggle.js';
import { scheduleBuddyBlink } from './sidebar/buddy.js';
import { initFileReveal } from './sidebar/file-reveal.js';
import { loadFileDir, setFilePreviewOpen } from './sidebar/files.js';
import { initPerfMonitor } from './sidebar/perf.js';
import { applyPreviewWidth, initFilePreviewResizer, openFilePreview } from './sidebar/preview.js';
import { initMessageRail } from './sidebar/rail.js';
import { initSidebarAutoCollapse } from './sidebar/collapse.js';
import { initSidebarTabs, setSidebarTab } from './sidebar/shell.js';
import { initSideChat } from './sidebar/side-chat.js';
import { renderToolLogs } from './sidebar/tool-logs.js';
import { initRowMenu, renderWorkspaceTree } from './sidebar/workspace.js';
// 全局 UI 事件绑定（侧边栏按钮、点空白关闭菜单、Esc、工具标记定位）
import './features/ui-bindings.js';

export function init() {
    document.documentElement.classList.remove('boot-chat');
    if (els.heroTitle && state.heroGreeting) els.heroTitle.textContent = state.heroGreeting;
    initRichRenderer();
    // 主题切换后重绘已渲染的流程图，让配色跟随主题
    document.addEventListener('llama-theme-change', () => rerenderMermaidBlocks());
    autosizeInput();
    updateButtons();
    // 启动时只应用宽度、不持久化：避免窄窗口启动把钳制后的宽度写死进 sessionStorage
    applyPreviewWidth(state.previewWidth, false);
    setFilePreviewOpen(state.previewOpen);
    initSidebarAutoCollapse();
    initFilePreviewResizer();
    window.addEventListener('pagehide', saveUiState);
    window.addEventListener('beforeunload', saveUiState);

    // activeId 为 null 表示用户主动停在欢迎界面，刷新后保持欢迎界面，不自动跳到最近会话；
    // 只有 activeId 指向的会话已不存在时才清空（同样回到欢迎界面）。
    if (state.activeId && !state.conversations.some(conv => conv.id === state.activeId)) {
        state.activeId = null;
    }
    for (const conv of state.conversations) {
        ensureMessageIds(conv);
        ensureConversationCreatedAt(conv);
    }
    if (state.tempConversation) {
        ensureMessageIds(state.tempConversation);
        ensureConversationCreatedAt(state.tempConversation);
    }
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

    if (state.conversations.some(conv => conv.id === state.activeId)) {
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
            const activeConv = state.conversations.find(c => c.id === state.activeId) || null;
            const initialPath = (activeConv && typeof activeConv.previewPath === 'string') ? activeConv.previewPath : '';
            if (initialPath && state.previewOpen) {
                const name = initialPath.split('/').pop() || initialPath;
                openFilePreview({ path: initialPath, name, size: 0, mtime: '' }, true);
            } else {
                state.previewPath = initialPath;
                if (!initialPath) emit('preview:ensure');
            }
        });
    } else {
        const activeConv = state.conversations.find(c => c.id === state.activeId) || null;
        const initialPath = (activeConv && typeof activeConv.previewPath === 'string') ? activeConv.previewPath : '';
        if (initialPath && state.previewOpen) {
            const name = initialPath.split('/').pop() || initialPath;
            openFilePreview({ path: initialPath, name, size: 0, mtime: '' }, true);
        } else {
            state.previewPath = initialPath;
        }
    }

    initModelSelect();
    initThinkingToggle();
    initCommandPanel();
    initModeSwitch();
    initFileReveal();
    initTempMode();
    initMessageRail();
    initExportButton();
    initTopbarTitle();
    initConversationFiles();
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
    initSoftReload();
    setSidebarTab(state.sidebarTab);
    renderPendingImages();
    scheduleBuddyBlink();
}

init();
