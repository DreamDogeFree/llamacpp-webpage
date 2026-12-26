import { els } from '../core/dom.js';
import { TEMP_HERO_TITLE } from '../core/config.js';
import { state } from '../core/store.js';
import { pickHeroGreeting } from '../core/utils.js';

/* ===== 新建对话「聊天 / 工作」模式开关：只在会话创建前可选，创建后锁定 ===== */

// 只读 state，不从 conversations.js 导入，避免循环依赖
function activeConversationFromState() {
    if (state.tempMode) return state.tempConversation;
    return state.conversations.find(c => c.id === state.activeId) || null;
}

// 按当前模式重抽欢迎语并刷新首页标题（尽量不与刚显示过的重复）；临时模式固定用它自己的标题
export function refreshHeroGreeting() {
    if (state.tempMode) {
        if (els.heroTitle) els.heroTitle.textContent = TEMP_HERO_TITLE;
        return;
    }
    state.heroGreeting = pickHeroGreeting(state.chatMode, new Date(), state.heroGreeting);
    if (els.heroTitle) els.heroTitle.textContent = state.heroGreeting;
}

export function setChatMode(mode) {
    const next = mode === 'chat' ? 'chat' : 'work';
    const changed = state.chatMode !== next;
    state.chatMode = next;
    if (changed) refreshHeroGreeting();
    syncModeSwitch();
}

// 回到首页新建对话时固定重置为工作模式，并同步刷新欢迎语池
export function resetChatMode() {
    const changed = state.chatMode !== 'work';
    state.chatMode = 'work';
    if (changed) refreshHeroGreeting();
    syncModeSwitch();
}

// 临时对话固定为聊天模式（不暴露本地读写/命令工具）；正式会话用创建时写入的 chatMode（旧会话缺字段按 work 兼容）
export function resolveChatModeForConversation(conv) {
    if (state.tempMode || (conv && conv.id === '__temp__')) return 'chat';
    return conv && conv.chatMode === 'chat' ? 'chat' : 'work';
}

export function syncModeSwitch() {
    if (!els.chatModeSwitch) return;
    // 正式会话一旦创建（即便还没发消息，如先选了专家）就锁定隐藏；临时模式不显示模式开关
    const canChoose = !state.tempMode && !activeConversationFromState();
    els.chatModeSwitch.classList.toggle('hidden', !canChoose);
    els.chatModeSwitch.querySelectorAll('.chat-mode-option').forEach(btn => {
        const active = btn.dataset.chatMode === state.chatMode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
}

export function initModeSwitch() {
    if (!els.chatModeSwitch) return;
    els.chatModeSwitch.addEventListener('click', event => {
        const btn = event.target.closest('.chat-mode-option');
        if (!btn || !els.chatModeSwitch.contains(btn)) return;
        setChatMode(btn.dataset.chatMode);
    });
    syncModeSwitch();
}
