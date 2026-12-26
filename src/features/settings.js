import { enterEmptyLayout, updateButtons } from '../chat/view.js';
import { exitTempMode } from '../chat/temp-mode.js';
import { FOLDER_STORAGE_KEY, MODEL_STORAGE_KEY, STORAGE_KEY, TOOL_LOG_STORAGE_KEY, TRASH_STORAGE_KEY } from '../core/config.js';
import { els } from '../core/dom.js';
import { emit } from '../core/events.js';
import { closeMenusExcept, registerMenu } from '../core/menus.js';
import { saveConversations, saveFolders, saveTrash, saveUiState, state } from '../core/store.js';
import { formatBytes } from '../core/utils.js';
import { FILE_ICON_STYLES, fileIconUrl, getFileIconStyle, setFileIconStyle } from '../sidebar/file-icons.js';
import { closeExpertEditor, openExpertEditor, renderExpertList, saveExpert } from './experts-ui.js';

/* ===== 设置面板：正中模态，左栏目 + 右内容 ===== */

// —— 存储栏目 ——
export const STORAGE_LABELS = {
    [STORAGE_KEY]: '对话记录',
    [FOLDER_STORAGE_KEY]: '文件夹',
    [TRASH_STORAGE_KEY]: '回收站',
    [MODEL_STORAGE_KEY]: '模型选择',
    [TOOL_LOG_STORAGE_KEY]: '工具日志'
};


export function renderStorageInfo() {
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

    els.storageSummary.textContent = '';
    const appendText = text => els.storageSummary.appendChild(document.createTextNode(text));
    const appendBold = text => {
        const b = document.createElement('b');
        b.textContent = text;
        els.storageSummary.appendChild(b);
    };
    appendText('存储位置：浏览器本地存储 ');
    appendBold('localStorage');
    appendText('（同源 ' + location.origin + '）');
    els.storageSummary.appendChild(document.createElement('br'));
    appendText('共 ');
    appendBold(String(convCount));
    appendText(' 个对话 · ');
    appendBold(String(folderCount));
    appendText(' 个文件夹 · 合计 ');
    appendBold(formatBytes(total));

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

export function exportAllConversations() {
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
        tool_logs: state.toolLogs || {}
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

export function clearAllConversations() {
    const ok = window.confirm('确定清空所有对话数据吗？\n这会删除全部对话、文件夹、回收站和工具日志，且不可恢复。\n建议先“导出全部对话”备份。');
    if (!ok) return;
    [STORAGE_KEY, FOLDER_STORAGE_KEY, TRASH_STORAGE_KEY, TOOL_LOG_STORAGE_KEY].forEach(key => {
        try { localStorage.removeItem(key); } catch {}
    });
    // 中止所有进行中的生成任务，避免已清空的会话继续流式写入
    if (state.generations) {
        for (const task of state.generations.values()) {
            if (task && task.controller) {
                try { task.controller.abort(); } catch { }
            }
        }
    }
    // 若当前在临时模式，先走标准退出逻辑以还原临时背景、按钮和标题
    if (state.tempMode) exitTempMode();
    // 重置内存状态
    state.conversations = [];
    state.folders = [];
    state.trash = [];
    state.toolLogs = {};
    state.scrollPositions = {};
    state.pendingScrollRestore = null;
    state.activeId = null;
    state.tempConversation = null;
    state.tempReturnId = null;
    state.tempMode = false;
    saveConversations();
    saveFolders();
    saveTrash();
    saveUiState();
    closeSettings();
    emit('workspace:render');
    emit('messages:render');
    emit('tool-logs:render', false);
    emit('preview:sync');
    enterEmptyLayout();
    updateButtons();
}


export function renderSettingsThemeCards() {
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
        });
        els.settingsThemeGrid.appendChild(card);
    }
}

export function renderSettingsFileIconCards() {
    if (!els.settingsFileIconGrid) return;
    els.settingsFileIconGrid.innerHTML = '';
    const current = getFileIconStyle();
    // 预览用 4 个代表性图标：代码 / 文档 / 图片 / 文件夹
    const previewKeys = ['javascript', 'markdown', 'image', 'folder'];
    for (const style of FILE_ICON_STYLES) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'settings-theme-card settings-icon-card' + (style.id === current ? ' active' : '');
        card.dataset.iconStyle = style.id;
        card.setAttribute('aria-pressed', style.id === current ? 'true' : 'false');
        const preview = document.createElement('span');
        preview.className = 'icon-card-preview';
        preview.setAttribute('aria-hidden', 'true');
        for (const key of previewKeys) {
            const img = document.createElement('img');
            img.src = fileIconUrl(key, style.id);
            img.alt = '';
            img.width = 18;
            img.height = 18;
            img.draggable = false;
            preview.appendChild(img);
        }
        const name = document.createElement('span');
        name.className = 'theme-card-name';
        name.textContent = style.name;
        const desc = document.createElement('span');
        desc.className = 'theme-card-desc';
        desc.textContent = style.desc;
        const check = document.createElement('span');
        check.className = 'theme-card-check';
        check.textContent = '✓';
        card.appendChild(preview);
        card.appendChild(name);
        card.appendChild(desc);
        card.appendChild(check);
        card.addEventListener('click', event => {
            event.stopPropagation();
            setFileIconStyle(style.id);
        });
        els.settingsFileIconGrid.appendChild(card);
    }
}

export function setSettingsSection(section) {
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
    if (section === 'theme') {
        renderSettingsThemeCards();
        renderSettingsFileIconCards();
    }
    if (section === 'storage') renderStorageInfo();
    if (section === 'expert') renderExpertList();
}

// 打开设置前焦点所在元素：关闭后把焦点还回去（a11y）
let settingsReturnFocus = null;

export function openSettings() {
    if (!els.settingsOverlay) return;
    closeMenusExcept('settings');
    settingsReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.settingsOpen = true;
    els.settingsOverlay.classList.remove('hidden');
    setSettingsSection(state.settingsSection);
    // 焦点移入弹窗，键盘用户不会仍停留在背后的页面上
    if (els.settingsModalClose) els.settingsModalClose.focus();
}

export function closeSettings() {
    if (!state.settingsOpen && els.settingsOverlay && els.settingsOverlay.classList.contains('hidden')) return;
    state.settingsOpen = false;
    if (els.settingsOverlay) els.settingsOverlay.classList.add('hidden');
    const back = settingsReturnFocus;
    settingsReturnFocus = null;
    if (back && back.isConnected && typeof back.focus === 'function') back.focus();
}
registerMenu('settings', closeSettings);

// 弹窗内 Tab 焦点循环（焦点陷阱）：首尾相接，不让 Tab 跑到背后的页面
function trapSettingsFocus(event) {
    if (event.key !== 'Tab' || !els.settingsModal) return;
    const focusables = Array.from(els.settingsModal.querySelectorAll(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    )).filter(el => !el.disabled && !el.hidden && el.offsetParent !== null);
    if (!focusables.length) {
        event.preventDefault();
        return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    const inside = els.settingsModal.contains(active);
    if (event.shiftKey) {
        if (!inside || active === first) {
            event.preventDefault();
            last.focus();
        }
    } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
    }
}

if (els.themeMenuBtn) {
    els.themeMenuBtn.addEventListener('click', event => {
        event.stopPropagation();
        openSettings();
    });
}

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
    els.settingsOverlay.addEventListener('keydown', trapSettingsFocus);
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

// 主题实际切换完成后再刷新卡片高亮（兼容 View Transitions 异步回调，避免读到旧主题 id）；
// Catppuccin 图标随明暗主题切换风味，因此同栏的文件图标预览也一并重绘
document.addEventListener('llama-theme-change', () => {
    if (!state.settingsOpen || state.settingsSection !== 'theme') return;
    renderSettingsThemeCards();
    renderSettingsFileIconCards();
});

document.addEventListener('llama-file-icon-change', () => {
    if (state.settingsOpen && state.settingsSection === 'theme') renderSettingsFileIconCards();
});

// 专家管理按钮
if (els.expertNewBtn) els.expertNewBtn.addEventListener('click', ev => { ev.stopPropagation(); openExpertEditor(null); });
if (els.expertSaveBtn) els.expertSaveBtn.addEventListener('click', ev => { ev.stopPropagation(); saveExpert(); });
if (els.expertCancelBtn) els.expertCancelBtn.addEventListener('click', ev => { ev.stopPropagation(); closeExpertEditor(); });

