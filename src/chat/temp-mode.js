import { stopGenerationForConv } from './generation.js';
import { enterChatLayout, enterEmptyLayout, updateButtons } from './view.js';
import { NORMAL_HERO_TITLE, TEMP_HERO_TITLE } from '../core/config.js';
import { els } from '../core/dom.js';
import { emit } from '../core/events.js';
import { closeMenusExcept } from '../core/menus.js';
import { saveUiState, state } from '../core/store.js';

/* ===== 临时对话模式：消息只在内存里，不保存、不进侧边栏，带专属铅灰背景 ===== */

export function makeTempConversation() {
    return {
        id: '__temp__',
        title: '临时对话',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now()
    };
}

export function enterTempMode() {
    if (state.tempMode) return;
    // 不再 abort：普通会话在后台继续生成
    closeMenusExcept();
    state.tempReturnId = state.activeId;
    state.tempConversation = makeTempConversation();
    state.tempMode = true;
    // 临时对话刷新后不恢复任何普通会话：清空并持久化 activeId，让启动回到欢迎界面
    state.activeId = null;
    saveUiState();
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
    emit('workspace:render');
    emit('messages:render');
    emit('tool-logs:render', false);
    enterEmptyLayout();   // 移动输入框后再按最终宽度计算高度
    updateButtons();
    els.promptInput.focus();
}

export function exitTempMode() {
    if (!state.tempMode) return;
    // 退出临时模式时销毁临时会话，同步中止其生成任务，避免重进时被旧任务锁死
    stopGenerationForConv('__temp__');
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
    if (els.heroTitle) els.heroTitle.textContent = state.heroGreeting || NORMAL_HERO_TITLE;
    if (els.heroTempNote) els.heroTempNote.classList.add('hidden');

    state.activeId = state.tempReturnId;
    state.tempReturnId = null;
    saveUiState();
    els.promptInput.value = '';
    emit('workspace:render');
    emit('messages:render');
    emit('tool-logs:render', false);
    const conv = state.conversations.find(c => c.id === state.activeId) || null;
    if (conv && conv.messages.length) enterChatLayout();
    else enterEmptyLayout();
    updateButtons();
    els.promptInput.focus();
}

export function toggleTempMode() {
    if (state.tempMode) exitTempMode();
    else enterTempMode();
}

export function initTempMode() {
    if (!els.tempModeBtn) return;
    els.tempModeBtn.addEventListener('click', event => {
        event.stopPropagation();
        toggleTempMode();
    });
}
