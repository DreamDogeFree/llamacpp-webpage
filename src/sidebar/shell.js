import { els } from '../core/dom.js';
import { saveUiState, state } from '../core/store.js';
import { renderBuddyCanvas, renderBuddyPicker, scheduleBuddyBlink } from './buddy.js';
import { syncPerfPolling } from './perf.js';
import { renderSideChatMessages, updateSideChatContextChip } from './side-chat.js';
import { emit, on } from '../core/events.js';

/* ===== 右侧边栏：文件 / 临时对话标签与旁问会话 ===== */

export function setSidebarTab(tab) {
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
    if (tab === 'file') emit('preview:ensure');
    if (tab === 'tools') emit('tool-logs:render', true);
    syncPerfPolling();
    saveUiState();
}


export function initSidebarTabs() {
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

// 供其它模块切换右侧边栏标签（避免直接 import 本模块形成环）
on('sidebar:tab', tab => setSidebarTab(tab));
