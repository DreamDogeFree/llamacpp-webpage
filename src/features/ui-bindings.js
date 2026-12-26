/*
 * 全局 UI 事件绑定（侧边栏/工作区按钮、点空白关闭菜单、Esc 关闭、工具标记点击定位）。
 *
 * 从 chat/composer.js 抽出：这些监听牵涉多个模块的关闭/切换动作，集中放在这个“只被 app.js 引入”的
 * 叶子模块里，既让 composer 只负责发消息，也避免各模块互相 import 形成循环依赖。
 */
import { newChat } from '../chat/conversations.js';
import { closeImageLightbox } from '../chat/images.js';
import { closeSelectionMenu } from '../chat/quote.js';
import { closeRegenMenu } from '../chat/regenerate.js';
import { els } from '../core/dom.js';
import { state } from '../core/store.js';
import { closeCommandPanel } from '../features/command-panel.js';
import { closeModelMenu } from '../features/models.js';
import { closeSettings } from '../features/settings.js';
import { closeFilePreview, toggleFilesMode } from '../sidebar/preview.js';
import { toggleSidebar } from '../sidebar/collapse.js';
import { locateToolLog } from '../sidebar/tool-logs.js';
import { closeRowMenu, closeWorkspaceMenu, closeWorkspaceSearch, commitNewFolder, openWorkspaceMenu, renderWorkspaceTree, setViewMode, showFolderNameInput, toggleWorkspaceSearch } from '../sidebar/workspace.js';

const on = (el, eventName, handler) => { if (el) el.addEventListener(eventName, handler); };

/* ===== 侧边栏 / 工作区工具条 ===== */

on(els.newChatBtn, 'click', newChat);
on(els.sidebarToggle, 'click', toggleSidebar);

on(els.workspaceSearchBtn, 'click', event => {
    event.stopPropagation();
    toggleWorkspaceSearch();
});
on(els.workspaceSearchInput, 'click', event => event.stopPropagation());
let workspaceSearchTimer = null;
on(els.workspaceSearchInput, 'input', () => {
    if (workspaceSearchTimer) clearTimeout(workspaceSearchTimer);
    workspaceSearchTimer = setTimeout(() => {
        workspaceSearchTimer = null;
        renderWorkspaceTree();
    }, 100);
});
on(els.workspaceSearchInput, 'keydown', event => {
    if (event.key === 'Escape') {
        event.preventDefault();
        if (workspaceSearchTimer) { clearTimeout(workspaceSearchTimer); workspaceSearchTimer = null; }
        closeWorkspaceSearch();
    }
});
on(els.workspaceSearchClear, 'click', event => {
    event.stopPropagation();
    if (workspaceSearchTimer) { clearTimeout(workspaceSearchTimer); workspaceSearchTimer = null; }
    els.workspaceSearchInput.value = '';
    renderWorkspaceTree();
    els.workspaceSearchInput.focus();
});

on(els.workspaceFilesBtn, 'click', event => {
    event.stopPropagation();
    toggleFilesMode();
});
on(els.filePreviewClose, 'click', event => {
    event.stopPropagation();
    closeFilePreview();
});

on(els.workspaceMenuBtn, 'click', event => {
    event.stopPropagation();
    if (state.workspaceMenuOpen) closeWorkspaceMenu();
    else openWorkspaceMenu();
});
on(els.menuViewTimeline, 'click', event => {
    event.stopPropagation();
    setViewMode('timeline');
});
on(els.menuViewGrouped, 'click', event => {
    event.stopPropagation();
    setViewMode('grouped');
});
on(els.menuNewFolder, 'click', event => {
    event.stopPropagation();
    showFolderNameInput();
});
on(els.folderCreateBtn, 'click', event => {
    event.stopPropagation();
    commitNewFolder();
});
on(els.folderCancelBtn, 'click', event => {
    event.stopPropagation();
    closeWorkspaceMenu();
});
on(els.newFolderInput, 'click', event => event.stopPropagation());
on(els.newFolderInput, 'keydown', event => {
    event.stopPropagation();
    if (event.key === 'Enter') {
        event.preventDefault();
        commitNewFolder();
    } else if (event.key === 'Escape') {
        event.preventDefault();
        closeWorkspaceMenu();
    }
});

/* ===== 点空白关闭临时菜单 ===== */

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
    if (state.modelMenuOpen && !els.modelSelect.contains(event.target)) {
        closeModelMenu();
    }
    if (state.commandPanelOpen && !els.commandPanel.contains(event.target)
        && !els.commandMenuBtn.contains(event.target)) {
        closeCommandPanel();
    }
});

/* ===== 点击/键盘正文里的 ⚙️ 工具标记 → 定位到右侧工具调用 ===== */

document.addEventListener('click', event => {
    // 点击提示条里的文件名按钮时交给 file-reveal 打开预览，不触发定位工具日志
    if (event.target.closest && event.target.closest('.tool-inline-file-btn, .md-file-link')) return;
    const hint = event.target.closest && event.target.closest('.tool-inline-hint.clickable');
    if (hint) {
        event.preventDefault();
        locateToolLog(hint.dataset.toolRef, hint.dataset.msgIndex, hint.dataset.hintIndex);
        return;
    }
    // 点击高光条目本身（方便选中/复制）不清除；点击页面上其它任何地方都清除持续高光
    if (event.target.closest && event.target.closest('.tool-log-item.highlight')) return;
    if (els.toolLogPanel) {
        els.toolLogPanel.querySelectorAll('.tool-log-item.highlight').forEach(el => el.classList.remove('highlight'));
    }
});
document.addEventListener('keydown', event => {
    if (event.target.closest && event.target.closest('.tool-inline-file-btn, .md-file-link')) return;
    if ((event.key === 'Enter' || event.key === ' ') && event.target.closest && event.target.closest('.tool-inline-hint.clickable')) {
        event.preventDefault();
        const hint = event.target.closest('.tool-inline-hint.clickable');
        locateToolLog(hint.dataset.toolRef, hint.dataset.msgIndex, hint.dataset.hintIndex);
    }
});

/* ===== Esc 关闭当前弹层 ===== */

document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (state.selectionMenuOpen) {
        closeSelectionMenu();
    }
    if (els.imageLightbox && !els.imageLightbox.classList.contains('hidden')) {
        closeImageLightbox();
    }
    if (state.regenMenuOpen) {
        closeRegenMenu();
    }
    if (state.rowMenuOpen) {
        closeRowMenu();
    }
    if (state.workspaceMenuOpen) {
        closeWorkspaceMenu();
    }
    if (state.settingsOpen) {
        closeSettings();
    }
    if (state.modelMenuOpen) {
        closeModelMenu();
    }
    if (state.commandPanelOpen) {
        closeCommandPanel();
    }
});
