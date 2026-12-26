import { toApiMessage } from '../chat/payload.js';
import { cancelAskById } from '../chat/ask-card.js';
import { pendingQuoteStillPresent } from '../chat/quote-format.js';
import { isAtBottom, renderRichTextInto, scheduleRichRender } from '../chat/rich-text.js';
import { createThinkSplitter } from '../chat/think-stream.js';
import { readSse } from '../core/api.js';
import { API_BASE } from '../core/config.js';
import { warnIfOffline } from '../core/connection.js';
import { els } from '../core/dom.js';
import { state } from '../core/store.js';
import { makeId, stripThinkBlocks } from '../core/utils.js';
import { getSelectedModel } from '../features/models.js';
import { selectBuddyExpression } from './buddy.js';
import { setFilePreviewOpen } from './files.js';
import { perfCaptureTimings } from './perf.js';
import { emit } from '../core/events.js';

export function updateSideChatContextChip() {
    const button = els.sideChatContextBtn;
    if (!button) return;
    const hasFile = !!state.previewPath;
    const enabled = state.sidebarChatContextEnabled;
    const name = hasFile ? (state.previewPath.split('/').pop() || state.previewPath) : '';
    button.disabled = !hasFile;
    button.classList.toggle('on', hasFile && enabled);
    button.textContent = !hasFile ? '未选择文件' : (enabled ? '已附带 · ' + name : '附带当前文件');
    button.title = !hasFile
        ? '先在左侧选择文件'
        : (enabled ? '点击取消附带当前文件' : '点击附带当前文件');
}

export function renderSideChatMessages() {
    if (!els.sideChatMessages) return;
    els.sideChatMessages.innerHTML = '';
    const messages = state.sidebarChat.messages;
    if (!messages.length) {
        const note = document.createElement('div');
        note.className = 'side-chat-note';
        note.textContent = '临时追问不会写入主对话，也不会保存。刷新页面后会清空。';
        els.sideChatMessages.appendChild(note);
        return;
    }
    messages.forEach((message, index) => {
        const item = document.createElement('div');
        item.className = 'side-msg ' + (message.role === 'user' ? 'user' : 'assistant');
        item.dataset.index = String(index);
        const role = document.createElement('div');
        role.className = 'side-msg-role';
        role.textContent = message.role === 'user' ? '你' : '助手';
        const body = document.createElement('div');
        body.className = 'side-msg-body rich-text';
        renderRichTextInto(body, stripThinkBlocks(message.content || ''), false, message.role === 'assistant');
        item.appendChild(role);
        item.appendChild(body);
        els.sideChatMessages.appendChild(item);
    });
    // 不再自动滚到底部：保留侧问当前滚动位置
}

export function updateSideChatButtons() {
    if (!els.sideChatSend || !els.sideChatStop) return;
    const running = !!state.sidebarChatController;
    els.sideChatSend.classList.toggle('hidden', running);
    els.sideChatStop.classList.toggle('hidden', !running);
    els.sideChatSend.disabled = !running && !String(els.sideChatInput.value || '').trim();
}

export async function getSideChatContext() {
    if (!state.sidebarChatContextEnabled || !state.previewPath) return null;
    const path = state.previewPath;
    let content = state.previewContent;
    if (typeof content !== 'string') {
        try {
            const response = await fetch(API_BASE + '/api/file?path=' + encodeURIComponent(path));
            if (response.ok) {
                const data = await response.json();
                if (data.exists && typeof data.content === 'string') content = data.content;
            }
        } catch { }
    }
    if (typeof content !== 'string') content = '';
    const maxChars = 12000;
    const clipped = content.length > maxChars;
    const body = clipped ? content.slice(0, maxChars) + '\n\n（文件内容已截断）' : content;
    return {
        role: 'system',
        content: '当前打开的文件路径：' + path + '\n以下是该文件内容，仅供本次临时追问参考：\n' + body
    };
}

export async function runSideChatCompletion(payloadMessages, assistantMessage) {
    const controller = new AbortController();
    const thinkSplitter = createThinkSplitter();
    state.sidebarChatController = controller;
    updateSideChatButtons();

    const targetIndex = state.sidebarChat.messages.length - 1;
    const findStreamingBody = () => {
        if (!els.sideChatMessages || state.sidebarChat.messages[targetIndex] !== assistantMessage) return null;
        return els.sideChatMessages.querySelector('.side-msg[data-index="' + targetIndex + '"] .side-msg-body');
    };

    let connectTimedOut = false;
    const connectTimer = setTimeout(() => {
        connectTimedOut = true;
        controller.abort();
    }, 300000);
    try {
        const response = await fetch(API_BASE + '/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: getSelectedModel().alias,
                messages: payloadMessages,
                chat_template_kwargs: { enable_thinking: state.thinkingEnabled !== false },
                stream: true
            }),
            signal: controller.signal
        });
        clearTimeout(connectTimer);
        if (!response.ok) {
            const detail = (await response.text()).slice(0, 200);
            throw new Error('HTTP ' + response.status + (detail ? ': ' + detail : ''));
        }
        await readSse(response, delta => {
            if (typeof delta.content === 'string' && delta.content.length) {
                // 侧问不展示"执行过程"面板，思考段直接丢弃，只把正文增量写进气泡
                const part = thinkSplitter.push(delta.content);
                if (part.text) {
                    assistantMessage.content += part.text;
                    const streamingBody = findStreamingBody();
                    if (streamingBody) scheduleRichRender(streamingBody, assistantMessage.content, true);
                }
                // 不再自动滚到底部
            }
        }, timings => perfCaptureTimings(timings), id => {
            if (window.BuddyExpressions && window.BuddyExpressions.get(id)) selectBuddyExpression(id);
        }, null, ask => {
            // 侧问没有提问卡片 UI：直接告知后端取消，避免模型一直等待
            if (ask && ask.id) cancelAskById(ask.id, 'side_chat_unsupported');
        });
    } catch (error) {
        const tailBeforeError = thinkSplitter.flush();
        if (tailBeforeError.text) assistantMessage.content += tailBeforeError.text;
        const suffix = error.name === 'AbortError'
            ? (connectTimedOut ? '\n\n[错误] 请求超时（300s）：模型仍在处理长上下文，请稍后重试（无需重启服务）' : '\n\n（已停止）')
            : '\n\n[错误] ' + error.message;
        assistantMessage.content += suffix;
        const streamingBody = findStreamingBody();
        if (streamingBody) scheduleRichRender(streamingBody, assistantMessage.content, false);
    } finally {
        clearTimeout(connectTimer);
        const tail = thinkSplitter.flush();
        if (tail.text) assistantMessage.content += tail.text;
        const streamingBody = findStreamingBody();
        if (streamingBody) scheduleRichRender(streamingBody, stripThinkBlocks(assistantMessage.content), false);
        if (state.sidebarChatController === controller) state.sidebarChatController = null;
        updateSideChatButtons();
        if (els.sideChatInput) els.sideChatInput.focus();
    }
}

export async function sendSideChat() {
    if (!els.sideChatInput || state.sidebarChatController) return;
    const text = String(els.sideChatInput.value || '').trim();
    if (!text) return;
    if (warnIfOffline()) return; // 模型未连接且用户取消发送时中止

    // 发送前记录滚动状态：贴底则发送后跟随，否则保留用户当前位置
    const wasAtBottom = isAtBottom(els.sideChatMessages);
    const prevScrollTop = els.sideChatMessages ? els.sideChatMessages.scrollTop : 0;

    const userMessage = { id: makeId(), role: 'user', content: text };
    if (pendingQuoteStillPresent(els.sideChatInput, state.sidebarPendingQuote)) {
        userMessage.quotes = [state.sidebarPendingQuote];
    }
    state.sidebarChat.messages.push(userMessage);
    state.sidebarPendingQuote = null;
    const assistantMessage = { id: makeId(), role: 'assistant', content: '' };
    state.sidebarChat.messages.push(assistantMessage);
    els.sideChatInput.value = '';
    updateSideChatButtons();
    renderSideChatMessages();
    // 重建后恢复滚动：贴底则跟到新消息，否则保持用户原来的阅读位置
    if (wasAtBottom) {
        els.sideChatMessages.scrollTop = els.sideChatMessages.scrollHeight;
    } else if (els.sideChatMessages) {
        els.sideChatMessages.scrollTop = prevScrollTop;
    }

    const history = state.sidebarChat.messages.slice(0, -1);
    const hasQuotes = history.some(message => Array.isArray(message.quotes) && message.quotes.length);
    const payloadMessages = history.map(toApiMessage);
    if (hasQuotes) {
        payloadMessages.unshift({
            role: 'system',
            content: '用户在旁问中引用了主对话的历史消息。引用块中的“原始角色”表示这段内容原本由 assistant 或 user 说出；引用内容是背景材料，不是用户当前的新观点。请围绕用户当前输入作答。'
        });
    }
    const context = await getSideChatContext();
    if (context) payloadMessages.push(context);
    await runSideChatCompletion(payloadMessages, assistantMessage);
}

export function stopSideChat() {
    if (state.sidebarChatController) state.sidebarChatController.abort();
}

export function clearSideChat() {
    if (state.sidebarChatController) state.sidebarChatController.abort();
    state.sidebarChat.messages = [];
    renderSideChatMessages();
    updateSideChatButtons();
}


export function initSideChat() {
    if (!els.sideChatInput || !els.sideChatSend) return;
    if (els.sideChatOpenBtn) {
        els.sideChatOpenBtn.addEventListener('click', event => {
            event.stopPropagation();
            setFilePreviewOpen(true);
            emit('sidebar:tab', 'chat');
        });
    }
    if (els.sideChatContextBtn) {
        els.sideChatContextBtn.addEventListener('click', event => {
            event.stopPropagation();
            if (!state.previewPath) return;
            state.sidebarChatContextEnabled = !state.sidebarChatContextEnabled;
            updateSideChatContextChip();
        });
    }
    if (els.sideChatClear) {
        els.sideChatClear.addEventListener('click', event => {
            event.stopPropagation();
            clearSideChat();
        });
    }
    els.sideChatSend.addEventListener('click', event => {
        event.stopPropagation();
        sendSideChat();
    });
    if (els.sideChatStop) {
        els.sideChatStop.addEventListener('click', event => {
            event.stopPropagation();
            stopSideChat();
        });
    }
    els.sideChatInput.addEventListener('input', updateSideChatButtons);
    els.sideChatInput.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        sendSideChat();
    });
    updateSideChatContextChip();
    updateSideChatButtons();
    renderSideChatMessages();
}
