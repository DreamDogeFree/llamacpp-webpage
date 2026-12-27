import { currentViewConvId, isConvGenerating } from '../core/store.js';
import { closeMenu } from '../core/menus.js';
import { els } from '../core/dom.js';
import { updateRailMarkers } from '../sidebar/rail.js';
import { syncModeSwitch } from '../features/mode-switch.js';
import { syncThinkingToggle } from '../features/thinking-toggle.js';
import { syncTopbarTitle } from './topbar.js';

/* ===== 主区域布局切换（空态 hero / 聊天态）与输入框尺寸、停止按钮状态 ===== */

export function enterChatLayout() {
    closeMenu('commandPanel');
    if (els.promptBox.parentElement !== els.composerSlot) {
        els.composerSlot.appendChild(els.promptBox);
    }
    els.hero.classList.add('hidden');
    els.chatView.classList.remove('hidden');
    els.composerSlot.classList.remove('hidden');
    syncModeSwitch();
    autosizeInput();
    updateRailMarkers();
    syncTopbarTitle();
}

export function enterEmptyLayout() {
    closeMenu('commandPanel');
    // 固定放在模式开关之前：否则从 composerSlot 移回时 appendChild 会把输入框排到开关后面
    if (els.promptBox.parentElement !== els.hero || els.promptBox.nextElementSibling !== els.chatModeSwitch) {
        els.hero.insertBefore(els.promptBox, els.chatModeSwitch || null);
    }
    els.hero.classList.remove('hidden');
    els.chatView.classList.add('hidden');
    els.composerSlot.classList.add('hidden');
    syncModeSwitch();
    autosizeInput();
    syncTopbarTitle();
}

export function autosizeInput() {
    els.promptInput.style.height = 'auto';
    els.promptInput.style.height = Math.min(els.promptInput.scrollHeight, 160) + 'px';
}

export function updateButtons() {
    // 停止按钮只针对当前正在查看的会话；后台会话通过左侧亮点表示，不在此处显示停止
    els.stopBtn.classList.toggle('hidden', !isConvGenerating(currentViewConvId()));
    syncThinkingToggle();
}
