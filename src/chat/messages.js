import { ensureMessageIds, getActiveConversation, branchConversation } from './conversations.js';

import { createImageThumb, filesToImages, imageFilesFromDataTransfer } from './images.js';
import { pendingQuoteStillPresent } from './quote-format.js';
import { buildReasoningPanel, stripRoundMarkers } from './reasoning.js';
import { buildAskRecord, hasPendingAsk, syncAskDock } from './ask-card.js';
import { openRegenMenu, regenerateAfterEdit } from './regenerate.js';
import { renderRichTextInto } from './rich-text.js';
import { getExpertDisplayName } from './topbar.js';
import { modelLacksVision, warnIfOffline } from '../core/connection.js';
import { els } from '../core/dom.js';
import { currentViewConvId, isConvGenerating, saveConversations, saveUiState, state } from '../core/store.js';
import { copyTextToClipboard, formatSystemTime, stripThinkBlocks, stripToolMarkerLines, stripToolRefs } from '../core/utils.js';
import { renderRail } from '../sidebar/rail.js';
import { showToast } from '../features/soft-reload.js';
import { emit, on } from '../core/events.js';

export function renderMessages() {
    els.chatScroll.innerHTML = '';
    const conv = getActiveConversation();
    if (!conv) {
        syncAskDock();
        return;
    }
    ensureMessageIds(conv);

    conv.messages.forEach((message, index) => {
        const item = document.createElement('div');
        item.className = 'msg ' + (message.role === 'user' ? 'user' : 'assistant');
        item.dataset.index = String(index);
        if (message.id) item.dataset.msgId = message.id;

        const role = document.createElement('div');
        role.className = 'role';
        const roleLabel = document.createElement('span');
        roleLabel.className = 'role-label';
        // 助手气泡上方显示该会话当前绑定的专家名（未绑定/已删除回退为「通用助手」）
        roleLabel.textContent = message.role === 'user' ? '你' : getExpertDisplayName(conv);
        role.appendChild(roleLabel);
        // 用户消息气泡上方显示发送时间戳（临时对话不展示）
        if (message.role === 'user' && typeof message.time === 'string' && message.time
            && !(conv.id === '__temp__' || state.tempMode)) {
            const timeEl = document.createElement('span');
            timeEl.className = 'msg-time';
            timeEl.textContent = message.time;
            role.appendChild(timeEl);
        }

        const body = document.createElement('div');
        body.className = 'body';
        const hasReasoning = message.role === 'assistant' && stripRoundMarkers(message.reasoning || '').trim().length > 0;
        const hasContent = typeof message.content === 'string' && message.content.length > 0;
        const isWaiting = message.role === 'assistant'
            && !hasReasoning
            && !hasContent
            && index === conv.messages.length - 1
            && isConvGenerating(conv.id);
        const activeTask = state.generations ? state.generations.get(conv.id) : null;
        const isGeneratingTarget = message.role === 'assistant' && !!activeTask && activeTask.targetIndex === index;
        if (hasReasoning) {
            body.appendChild(buildReasoningPanel(message, isGeneratingTarget));
        }
        // 历史提问记录（已回答/已取消/未回答）；仍在等待回答的那条由输入框上方的卡片展示，不在消息流重复显示
        if (Array.isArray(message.asks)) {
            message.asks.forEach(record => {
                if (!record || !record.id) return;
                if (record.status === 'pending' && hasPendingAsk(conv.id, record.id)) return;
                body.appendChild(buildAskRecord(record));
            });
        }
        if (isWaiting) {
            body.classList.add('is-waiting');
            const dots = document.createElement('div');
            dots.className = 'typing-indicator';
            dots.setAttribute('aria-label', '正在思考');
            dots.innerHTML = '<span></span><span></span><span></span>';
            body.appendChild(dots);
        }
        const text = document.createElement('div');
        text.className = 'body-text rich-text';
        renderRichTextInto(text, stripThinkBlocks(message.content || ''), false, message.role === 'assistant');
        // renderRichTextInto 时节点还没插入 DOM，closest('.msg') 拿不到；这里用已知 index 补设
        text.querySelectorAll('.tool-inline-hint').forEach(hint => {
            hint.dataset.msgIndex = String(index);
            if (message.id) hint.dataset.msgId = message.id;
        });
        body.appendChild(text);

        if (Array.isArray(message.images) && message.images.length) {
            const grid = document.createElement('div');
            grid.className = 'message-images';
            message.images.forEach(image => grid.appendChild(createImageThumb(image, null)));
            body.appendChild(grid);
        }

        const actions = document.createElement('div');
        actions.className = 'msg-actions' + (isWaiting ? ' is-waiting' : '') + (isGeneratingTarget ? ' is-generating' : '');

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'msg-action-btn';
        copyBtn.title = '复制正文';
        copyBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg><span class="msg-action-label">复制</span>';
        copyBtn.addEventListener('click', event => {
            event.stopPropagation();
            copyTextToClipboard(stripToolMarkerLines(stripToolRefs(stripThinkBlocks(message.content || '')), true), copyBtn);
        });
        actions.appendChild(copyBtn);

        if (message.role === 'user') {
            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'msg-action-btn';
            editBtn.title = '编辑这条输入';
            editBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg><span class="msg-action-label">编辑</span>';
            editBtn.addEventListener('click', event => {
                event.stopPropagation();
                startUserEdit(item, message, index);
            });
            actions.appendChild(editBtn);
        } else if (message.role === 'assistant') {
            const regenBtn = document.createElement('button');
            regenBtn.type = 'button';
            regenBtn.className = 'msg-action-btn';
            regenBtn.title = '重新生成';
            regenBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg><span class="msg-action-label">重新生成</span>';
            regenBtn.addEventListener('click', event => {
                event.stopPropagation();
                openRegenMenu(regenBtn, index);
            });
            actions.appendChild(regenBtn);

            // 分支：从这条模型消息分支出新会话（临时对话不保存，不提供分支）
            if (!state.tempMode) {
                const branchBtn = document.createElement('button');
                branchBtn.type = 'button';
                branchBtn.className = 'msg-action-btn';
                branchBtn.title = '从此消息分支出新对话';
                branchBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg><span class="msg-action-label">分支</span>';
                branchBtn.addEventListener('click', event => {
                    event.stopPropagation();
                    const created = branchConversation(index);
                    if (created) showToast('已创建分支：' + created.title);
                });
                actions.appendChild(branchBtn);
            }
        }

        item.appendChild(role);
        item.appendChild(body);
        item.appendChild(actions);
        els.chatScroll.appendChild(item);
    });
    // 不再自动滚到底部：保留用户当前滚动位置
    syncAskDock();
    renderRail();
    // 恢复本次渲染前登记的滚动位置（刷新/切换会话时设置；发送等场景为 null，交给各自的跟随逻辑）
    if (state.pendingScrollRestore != null) {
        const target = state.pendingScrollRestore;
        const restoreConvId = currentViewConvId();
        state.pendingScrollRestore = null;
        // 用 rAF 等布局稳定后再设，避免富文本渲染改变高度导致位置偏差
        requestAnimationFrame(() => {
            if (currentViewConvId() !== restoreConvId) return;
            if (els.chatScroll && Number.isFinite(target)) {
                els.chatScroll.scrollTop = Math.max(0, Math.min(target, els.chatScroll.scrollHeight));
            }
            saveUiState();
        });
    }
}

export function startUserEdit(item, message, index) {
    if (isConvGenerating(currentViewConvId())) return;
    const body = item.querySelector('.body');
    if (!body) return;
    const oldActions = item.querySelector('.msg-actions');
    if (oldActions) oldActions.remove();

    body.innerHTML = '';
    body.classList.add('editing');

    const editor = document.createElement('div');
    editor.className = 'msg-editor';

    const textarea = document.createElement('textarea');
    textarea.className = 'msg-editor-input';
    textarea.value = message.content || '';
    textarea.placeholder = '直接编辑；粘贴图片可加入';

    const autosizeEditor = () => {
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(textarea.scrollHeight, 220) + 'px';
    };

    const strip = document.createElement('div');
    strip.className = 'msg-editor-images';
    let draftImages = Array.isArray(message.images) ? message.images.map(image => ({ ...image })) : [];

    // 当前模型不支持图片时的发送前提示：带图状态下确认被拦截
    const visionWarning = document.createElement('div');
    visionWarning.className = 'msg-editor-warning hidden';
    visionWarning.setAttribute('role', 'alert');
    visionWarning.textContent = '当前模型不支持图片，无法发送；请移除图片后再试';

    const renderStrip = () => {
        strip.innerHTML = '';
        const blocked = draftImages.length > 0 && modelLacksVision();
        strip.classList.toggle('unsupported', blocked);
        visionWarning.classList.toggle('hidden', !blocked);
        draftImages.forEach((image, imageIndex) => {
            strip.appendChild(createImageThumb(image, () => {
                draftImages.splice(imageIndex, 1);
                renderStrip();
            }));
        });
    };
    renderStrip();

    textarea.addEventListener('input', autosizeEditor);
    textarea.addEventListener('paste', async event => {
        const files = imageFilesFromDataTransfer(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        const added = await filesToImages(files, draftImages.length);
        if (!added.length) return;
        draftImages.push(...added);
        renderStrip();
        autosizeEditor();
    });

    const actionRow = document.createElement('div');
    actionRow.className = 'msg-editor-actions';
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'msg-editor-confirm';
    confirmBtn.textContent = '确认';
    confirmBtn.addEventListener('click', event => {
        event.stopPropagation();
        const nextText = textarea.value.trim();
        if (!nextText && !draftImages.length) {
            textarea.focus();
            return;
        }
        // 当前模型不支持图片：带图状态下不提交、不落盘，抖动提示条
        if (draftImages.length && modelLacksVision()) {
            visionWarning.classList.remove('hidden');
            visionWarning.classList.remove('pulse');
            void visionWarning.offsetWidth;
            visionWarning.classList.add('pulse');
            return;
        }
        // 离线确认取消时不修改也不落盘原消息，退出编辑态恢复原内容
        if (warnIfOffline()) {
            renderMessages();
            return;
        }
        message.content = nextText;
        if (draftImages.length) message.images = draftImages;
        else delete message.images;
        if (Array.isArray(message.quotes)) {
            message.quotes = message.quotes.filter(quote => pendingQuoteStillPresent(textarea, quote));
            if (!message.quotes.length) delete message.quotes;
        }
        const conv = getActiveConversation();
        // 编辑重试视为一次新的用户输入：刷新时间戳（临时对话不记录），随后重发时后端会注入新时间
        if (!(conv && (conv.id === '__temp__' || state.tempMode))) message.time = formatSystemTime();
        if (conv) {
            const firstUser = conv.messages.find(candidate => candidate.role === 'user');
            if (firstUser === message) conv.title = (nextText || '图片').slice(0, 24);
        }
        saveConversations();
        emit('workspace:render');
        regenerateAfterEdit(index, true);
    });
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'msg-editor-cancel';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', event => {
        event.stopPropagation();
        renderMessages();
    });
    actionRow.appendChild(cancelBtn);
    actionRow.appendChild(confirmBtn);

    editor.appendChild(textarea);
    editor.appendChild(strip);
    editor.appendChild(visionWarning);
    editor.appendChild(actionRow);
    body.appendChild(editor);
    autosizeEditor();
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
}

on('messages:render', renderMessages);
