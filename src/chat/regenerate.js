import { runCompletion } from './composer.js';
import { getActiveConversation } from './conversations.js';
import { currentViewConvId, isConvGenerating } from '../core/store.js';
import { buildPayloadMessages } from './payload.js';
import { REGEN_INSTRUCTIONS, REGEN_LABELS } from '../core/config.js';
import { warnIfOffline } from '../core/connection.js';
import { els } from '../core/dom.js';
import { saveConversations, saveToolLogs, state } from '../core/store.js';
import { makeId } from '../core/utils.js';
import { closeMenusExcept, registerMenu } from '../core/menus.js';
import { emit } from '../core/events.js';

/* ===== 助手气泡重新生成：三个取向以 system 指令注入，不写入会话记录 ===== */

export function closeRegenMenu() {
    state.regenMenuOpen = false;
    state.regenMessageIndex = null;
    if (els.regenMenu) els.regenMenu.classList.add('hidden');
}

export function openRegenMenu(anchor, index) {
    if (!els.regenMenu || isConvGenerating(currentViewConvId())) return;
    closeMenusExcept('regenMenu');
    state.regenMenuOpen = true;
    state.regenMessageIndex = index;
    els.regenMenu.classList.remove('hidden');

    const rect = anchor.getBoundingClientRect();
    const menuRect = els.regenMenu.getBoundingClientRect();
    let left = rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
    let top = rect.bottom + 6;
    if (top + menuRect.height > window.innerHeight - 8) {
        top = rect.top - menuRect.height - 6;
    }
    els.regenMenu.style.left = left + 'px';
    els.regenMenu.style.top = Math.max(8, top) + 'px';
}

registerMenu('regenMenu', closeRegenMenu);

export function initRegenMenu() {
    if (!els.regenMenu) return;
    els.regenMenu.addEventListener('click', event => event.stopPropagation());
    [els.regenShort, els.regenDetail, els.regenPlain].forEach(button => {
        if (!button) return;
        button.addEventListener('click', event => {
            event.stopPropagation();
            const option = button.dataset.regen;
            const index = state.regenMessageIndex;
            closeRegenMenu();
            regenerateAssistant(index, option);
        });
    });
}

// 重新生成前只回退「对话记录」：丢弃目标气泡之后的旧分支、清空目标气泡的思考/工具过程文本，
// 并按消息 id + ref 移除这些被丢弃消息产生的右侧工具日志。
// 注意：不碰磁盘上的 .drafts 草稿目录或任何工具已写入的文件（草稿要保留失败教训，文件不可盲目回滚）。
function resetRegenBranch(conv, targetIndex) {
    const discarded = conv.messages.slice(targetIndex);
    const refs = new Set();
    const msgIds = new Set();
    const collect = m => {
        if (!m || m.role !== 'assistant') return;
        if (m.id) msgIds.add(m.id);
        for (const field of [m.reasoning, m.content]) {
            if (typeof field !== 'string') continue;
            for (const match of field.matchAll(/⟦tool-ref:([^⟧]+)⟧/g)) refs.add(match[1]);
        }
    };
    discarded.forEach(collect);
    const prev = conv.messages[targetIndex];
    collect(prev);

    const fresh = { id: (prev && prev.id) || makeId(), role: 'assistant', content: '' };
    conv.messages.length = targetIndex;
    conv.messages.push(fresh);

    if ((refs.size || msgIds.size) && conv.id && Array.isArray(state.toolLogs[conv.id])) {
        const keptGroups = [];
        for (const group of state.toolLogs[conv.id]) {
            if (!group || !Array.isArray(group.items)) continue;
            if (group.msgId && msgIds.has(group.msgId)) continue;
            const items = group.items.filter(log => !(log && log.ref && refs.has(log.ref)));
            if (items.length) keptGroups.push({ ...group, items });
        }
        state.toolLogs[conv.id] = keptGroups;
        saveToolLogs();
        emit('tool-logs:render');
    }
    return { fresh, targetIndex };
}

export function regenerateAssistant(index, option) {
    if (isConvGenerating(currentViewConvId()) || index == null || !REGEN_INSTRUCTIONS[option]) return;
    if (warnIfOffline()) return; // 模型未连接且用户取消发送时中止
    const conv = getActiveConversation();
    if (!conv) return;
    const target = conv.messages[index];
    if (!target || target.role !== 'assistant') return;

    const payloadMessages = buildPayloadMessages(conv.messages, index);
    payloadMessages.push({ role: 'system', content: REGEN_INSTRUCTIONS[option] });
    const { fresh: resetTarget, targetIndex } = resetRegenBranch(conv, index);
    saveConversations();
    emit('messages:render');

    runCompletion({
        conv,
        assistantMessage: resetTarget,
        payloadMessages,
        targetIndex,
        followBottom: false,
        label: REGEN_LABELS[option]
    });
}

// 编辑用户气泡后立刻重跑它后面的那条助手回复；若不存在则插入一条并生成。
export function regenerateAfterEdit(userIndex, skipOfflineWarn = false) {
    if (isConvGenerating(currentViewConvId())) {
        emit('messages:render');
        return;
    }
    if (!skipOfflineWarn && warnIfOffline()) {
        emit('messages:render');
        return; // 模型未连接且用户取消发送时中止并退出编辑态
    }
    const conv = getActiveConversation();
    if (!conv || !conv.messages[userIndex] || conv.messages[userIndex].role !== 'user') {
        emit('messages:render');
        return;
    }

    const targetIndex = userIndex + 1;
    const { fresh: resetTarget } = resetRegenBranch(conv, targetIndex);
    saveConversations();
    emit('messages:render');

    runCompletion({
        conv,
        assistantMessage: resetTarget,
        payloadMessages: buildPayloadMessages(conv.messages, targetIndex),
        targetIndex,
        followBottom: false
    });
}
