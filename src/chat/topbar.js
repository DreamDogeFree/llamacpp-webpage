/*
 * 顶栏左侧：当前对话名称（长标题悬停跑马灯）+ 该对话绑定的专家名。
 *
 * 名称/专家都跟着「当前会话」走：会话的 expertId 存在会话对象上（+ 面板里选择时写入），
 * 这里只做读取与展示，不改数据。所有展示入口都调用 syncTopbarTitle() 收敛到一处。
 */

import { els } from '../core/dom.js';
import { on } from '../core/events.js';
import { state } from '../core/store.js';
import { initConvProps, openConvProps } from './conversation-props.js';

// 取某个会话的专家展示名；会话未绑定 / 专家已被删除时回退到内置「通用助手」
export function getExpertDisplayName(conv) {
    const id = (conv && conv.expertId) || 'general';
    const api = window.LlamaExperts;
    const expert = api && typeof api.get === 'function' ? api.get(id) : null;
    return (expert && expert.name) || '通用助手';
}

function activeConversation() {
    if (state.tempMode) return state.tempConversation;
    return state.conversations.find(c => c.id === state.activeId) || null;
}

// 标题被省略号截断、或字数超过阈值（窄字符如 "-1" 拼出的长标题可能恰好放得下）时启用跑马灯；
// 时长按文字宽度线性换算（约 60px/s）
const MARQUEE_MIN_CHARS = 16;

function measureTitle() {
    const box = els.topbarTitleText;
    const nameEl = els.topbarTitleName;
    if (!box || !nameEl) return;
    box.classList.remove('truncated', 'marquee');
    box.style.removeProperty('width');
    // 文本自然宽度（先清掉 marquee 类与固定宽度，避免把 hover 时的复制文本算进去）
    const natural = nameEl.scrollWidth;
    const overflow = natural - box.clientWidth > 1;
    const text = nameEl.textContent || '';
    const marquee = overflow || text.length > MARQUEE_MIN_CHARS;
    box.classList.toggle('truncated', overflow);
    box.classList.toggle('marquee', marquee);
    if (marquee) {
        // 固定标题宽度：悬停滚动时追加的复制文本只发生在溢出裁剪内部，元素本身不变长、不挤动专家名胶囊
        // （超长标题时 max-width 仍会兜底把它限制在 25vw / 266px 内）
        box.style.width = natural + 'px';
        nameEl.style.setProperty('--marquee-duration', Math.max(4, natural / 60).toFixed(1) + 's');
    } else {
        nameEl.style.removeProperty('--marquee-duration');
    }
}

// 专家在设置里被改名后，已渲染的助手气泡名字同步更新（无需整棵树重渲染）
function refreshAssistantRoleLabels() {
    const conv = activeConversation();
    if (!conv || !els.chatScroll) return;
    const name = getExpertDisplayName(conv);
    els.chatScroll.querySelectorAll('.msg.assistant .role-label').forEach(node => {
        if (node.textContent !== name) node.textContent = name;
    });
}

export function syncTopbarTitle() {
    if (!els.topbarTitle) return;
    const conv = activeConversation();
    const chatVisible = !!(els.chatView && !els.chatView.classList.contains('hidden'));
    const show = !!(conv && chatVisible);
    els.topbarTitle.classList.toggle('hidden', !show);
    if (!show) return;

    const title = conv.title || '新对话';
    const nameEl = els.topbarTitleName;
    if (nameEl && nameEl.textContent !== title) nameEl.textContent = title;
    if (nameEl) nameEl.dataset.name = title;

    const expertName = getExpertDisplayName(conv);
    if (els.topbarExpertName && els.topbarExpertName.textContent !== expertName) {
        els.topbarExpertName.textContent = expertName;
    }
    if (els.topbarExpert) els.topbarExpert.title = '当前对话专家：' + expertName;

    // display 从 none 切回可见的同一帧里量不到宽度，等下一帧再测
    requestAnimationFrame(measureTitle);
}

export function initTopbarTitle() {
    on('messages:render', syncTopbarTitle);
    on('workspace:render', syncTopbarTitle);
    // 设置面板里新增/改名/删除专家后，同步专家名
    window.addEventListener('llama-experts-changed', () => {
        syncTopbarTitle();
        refreshAssistantRoleLabels();
    });
    window.addEventListener('resize', () => {
        if (els.topbarTitle && !els.topbarTitle.classList.contains('hidden')) measureTitle();
    });
    // 点击标题（不含专家名胶囊）打开对话属性面板
    if (els.topbarTitleBtn) {
        els.topbarTitleBtn.addEventListener('click', event => {
            event.stopPropagation();
            openConvProps(els.topbarTitleBtn);
        });
    }
    initConvProps();
    syncTopbarTitle();
}
