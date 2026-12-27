/*
 * 对话属性面板：点击顶栏标题弹出。
 * 展示创建日期、修改日期、存储大小（括号内为估算 token 数）、对话 ID（可复制）、打开对话文件所在位置。
 * 面板跟随当前会话：开着时切换会话（侧栏点击 / 分支）或会话内容变化（发消息 / 重新生成）都会实时刷新；
 * 点面板与标题以外的位置、或按 Esc 关闭。
 */

import { els } from '../core/dom.js';
import { on } from '../core/events.js';
import { closeMenusExcept, registerMenu } from '../core/menus.js';
import { state } from '../core/store.js';
import { copyTextToClipboard } from '../core/utils.js';
import { showToast } from '../features/soft-reload.js';
import { revealConversationFile } from './conversation-files.js';

let openConvId = null;
let copyResetTimer = 0;

function activeConversation() {
    if (state.tempMode) return state.tempConversation;
    return state.conversations.find(c => c.id === state.activeId) || null;
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

export function formatDateTime(timestamp) {
    const value = Number(timestamp);
    if (!Number.isFinite(value) || value <= 0) return '—';
    const d = new Date(value);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
        + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

// 粗略估算 token：中日韩/全角字符按 1 token，其余字符按 4 字符 1 token 折算。
// 前端没有真实分词器，只用于给个量级参考；同时返回总字符数。
export function estimateConversationTokens(messages) {
    let cjk = 0;
    let other = 0;
    let chars = 0;
    for (const message of Array.isArray(messages) ? messages : []) {
        if (!message) continue;
        let text = typeof message.content === 'string' ? message.content : '';
        if (typeof message.reasoning === 'string' && message.reasoning) text += '\n' + message.reasoning;
        for (const ch of text) {
            chars++;
            const code = ch.codePointAt(0);
            const isWide = (code >= 0x2E80 && code <= 0x9FFF)      // CJK 部首/汉字/假名
                || (code >= 0xAC00 && code <= 0xD7AF)               // 韩文
                || (code >= 0xF900 && code <= 0xFAFF)               // CJK 兼容
                || (code >= 0xFF00 && code <= 0xFFEF)               // 全角
                || (code >= 0x3000 && code <= 0x303F);              // CJK 标点
            if (isWide) cjk++;
            else other++;
        }
    }
    return { tokens: cjk + Math.ceil(other / 4), chars };
}

// 对话 JSON 的 UTF-8 字节数（即落盘文件的大小）
export function conversationByteSize(conv) {
    try {
        return new TextEncoder().encode(JSON.stringify(conv)).length;
    } catch {
        return 0;
    }
}

// 存储大小格式：4B / 2KB / 1.2MB / 1.5GB（无空格，整数或最多一位小数）
export function formatStorageSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0B';
    if (bytes < 1024) return Math.round(bytes) + 'B';
    const kb = bytes / 1024;
    if (kb < 1024) return (kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))) + 'KB';
    const mb = kb / 1024;
    if (mb < 1024) return (mb >= 100 ? Math.round(mb) : Number(mb.toFixed(1))) + 'MB';
    const gb = mb / 1024;
    return Number(gb.toFixed(2)) + 'GB';
}

export function closeConvProps() {
    if (!els.convProps || els.convProps.classList.contains('hidden')) return;
    els.convProps.classList.add('hidden');
    openConvId = null;
}
registerMenu('convProps', closeConvProps);

function positionConvProps(anchor) {
    const rect = anchor.getBoundingClientRect();
    const menuRect = els.convProps.getBoundingClientRect();
    let left = rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
    let top = rect.bottom + 8;
    if (top + menuRect.height > window.innerHeight - 8) {
        top = Math.max(8, rect.top - menuRect.height - 8);
    }
    els.convProps.style.left = left + 'px';
    els.convProps.style.top = top + 'px';
}

function fillConvProps(conv) {
    els.convPropsCreated.textContent = formatDateTime(conv.createdAt);
    els.convPropsUpdated.textContent = formatDateTime(conv.updatedAt);
    const { tokens } = estimateConversationTokens(conv.messages);
    const size = formatStorageSize(conversationByteSize(conv));
    els.convPropsStorage.textContent = size + '（' + tokens + ' token）';
    els.convPropsStorage.title = '对话文件大小；括号内为估算 token 数（中日韩/全角字符按 1 token，其余按 4 字符 1 token）';
    els.convPropsId.textContent = conv.id;
    els.convPropsId.title = conv.id;

    const isTemp = conv.id === '__temp__' || state.tempMode;
    els.convPropsLocate.disabled = isTemp;
    els.convPropsLocate.title = isTemp ? '临时对话不保存为文件' : '在资源管理器中打开该对话文件的位置';
}

function reposition() {
    requestAnimationFrame(() => {
        if (!els.convProps || els.convProps.classList.contains('hidden')) return;
        if (els.topbarTitleBtn) positionConvProps(els.topbarTitleBtn);
    });
}

// 面板开着时跟随当前会话刷新：会话切换（侧栏点其他对话 / 点分支）或内容变化（发消息 / 重新生成）后调用
export function refreshConvProps() {
    if (!els.convProps || els.convProps.classList.contains('hidden')) return;
    const conv = activeConversation();
    if (!conv || !els.topbarTitle || els.topbarTitle.classList.contains('hidden')) {
        closeConvProps();
        return;
    }
    openConvId = conv.id;
    fillConvProps(conv);
    reposition();
}

export function openConvProps(anchor) {
    if (!els.convProps || !anchor) return;
    const conv = activeConversation();
    if (!conv) return;
    // 再次点击标题：已打开同一个面板则收起
    if (!els.convProps.classList.contains('hidden') && openConvId === conv.id) {
        closeConvProps();
        return;
    }
    closeMenusExcept('convProps');
    openConvId = conv.id;

    if (copyResetTimer) { clearTimeout(copyResetTimer); copyResetTimer = 0; }
    if (els.convPropsCopy) els.convPropsCopy.textContent = '复制';

    fillConvProps(conv);

    els.convProps.classList.remove('hidden');
    positionConvProps(anchor);
}

export function initConvProps() {
    if (!els.convProps) return;
    els.convProps.addEventListener('click', event => event.stopPropagation());

    if (els.convPropsCopy) {
        els.convPropsCopy.addEventListener('click', event => {
            event.stopPropagation();
            const conv = activeConversation();
            if (!conv) return;
            copyTextToClipboard(conv.id, null);
            els.convPropsCopy.textContent = '已复制';
            if (copyResetTimer) clearTimeout(copyResetTimer);
            copyResetTimer = setTimeout(() => {
                copyResetTimer = 0;
                if (els.convPropsCopy) els.convPropsCopy.textContent = '复制';
            }, 1200);
        });
    }

    if (els.convPropsLocate) {
        els.convPropsLocate.addEventListener('click', async event => {
            event.stopPropagation();
            const conv = activeConversation();
            if (!conv) return;
            closeConvProps();
            try {
                await revealConversationFile(conv);
                showToast('已打开对话文件位置');
            } catch (error) {
                showToast('打开失败：' + (error.message || '未知错误'));
            }
        });
    }

    // 面板跟随当前会话：会话切换（messages:render）或会话/工作区变化（workspace:render）后刷新内容
    on('messages:render', refreshConvProps);
    on('workspace:render', refreshConvProps);

    // 点面板与标题以外的位置关闭；点侧栏会话行（切到其他对话）保持打开并刷新，交给事件刷新
    document.addEventListener('click', event => {
        if (!els.convProps || els.convProps.classList.contains('hidden')) return;
        const target = event.target instanceof Element ? event.target : null;
        if (els.convProps.contains(target)) return;
        if (target && target.closest('#topbar-title-btn')) return;
        if (target && target.closest('.conv-item')) return;
        closeConvProps();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') closeConvProps();
    });
}
