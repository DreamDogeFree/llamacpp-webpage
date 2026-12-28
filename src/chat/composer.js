import { ensureConversation, ensureMessageIds } from './conversations.js';
import { expireAskForConv, showAskCard } from './ask-card.js';
import { findStreamingNodes, finishGenerationTask, startGenerationTask, stopGenerationForConv } from './generation.js';
import { clearPendingImages, pulseVisionWarning } from './images.js';
import { buildPayloadMessages } from './payload.js';
import { pendingQuoteStillPresent } from './quote-format.js';
import { appendReasoning, ensureStreamingReasoningPanel, scheduleReasoningRender, updateReasoningPanel } from './reasoning.js';
import { isAtBottom, scheduleRichRender } from './rich-text.js';
import { createThinkSplitter } from './think-stream.js';
import { autosizeInput, enterChatLayout } from './view.js';
import { readSse } from '../core/api.js';
import { API_BASE } from '../core/config.js';
import { modelLacksVision, warnIfOffline } from '../core/connection.js';
import { els } from '../core/dom.js';
import { emit } from '../core/events.js';
import { currentViewConvId, isConvGenerating, saveConversations, state } from '../core/store.js';
import { makeId, formatSystemTime } from '../core/utils.js';
import { getSelectedModel } from '../features/models.js';
import { resolveChatModeForConversation } from '../features/mode-switch.js';
import { selectBuddyExpression } from '../sidebar/buddy.js';
import { perfCaptureTimings } from '../sidebar/perf.js';
import { createToolLogParser } from '../sidebar/tool-logs.js';

/* ===== 消息发送与流式补全（只负责“发消息 / 收流 / 落盘”，其它交互绑定在 features/ui-bindings.js） ===== */

export async function sendMessage(text, images) {
    const imageList = Array.isArray(images) ? images : [];
    const userText = String(text || '').trim();
    if (isConvGenerating(currentViewConvId()) || (!userText && !imageList.length)) return;
    // 当前模型不支持图片：发送前拦截，避免发出去后由上游报 500
    if (imageList.length && modelLacksVision()) {
        pulseVisionWarning();
        return;
    }
    if (warnIfOffline()) return; // 模型未连接且用户取消发送时中止

    const conv = ensureConversation();
    ensureMessageIds(conv);
    // 发送前记录滚动状态：贴底则发送后跟随到底，否则保留用户当前位置
    const wasAtBottom = isAtBottom(els.chatScroll);
    const prevScrollTop = els.chatScroll ? els.chatScroll.scrollTop : 0;
    const userMessage = { id: makeId(), role: 'user', content: userText };
    // 记录发送时刻（临时对话不记录也不展示时间戳）
    if (!(conv.id === '__temp__' || state.tempMode)) userMessage.time = formatSystemTime();
    if (imageList.length) userMessage.images = imageList;
    if (pendingQuoteStillPresent(els.promptInput, state.pendingMainQuote)) {
        userMessage.quotes = [state.pendingMainQuote];
    }
    conv.messages.push(userMessage);
    state.pendingMainQuote = null;
    if (conv.messages.filter(m => m.role === 'user').length === 1) {
        conv.title = (userText || '图片').slice(0, 24);
    }

    const assistantMessage = { id: makeId(), role: 'assistant', content: '' };
    conv.messages.push(assistantMessage);
    const targetIndex = conv.messages.length - 1;
    conv.updatedAt = Date.now();

    els.promptInput.value = '';
    clearPendingImages();
    saveConversations();
    emit('workspace:render');
    emit('messages:render');
    enterChatLayout();
    // 重建后恢复滚动：贴底则跟到新消息，否则保持用户原来的阅读位置
    if (wasAtBottom) {
        els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
    } else if (els.chatScroll) {
        els.chatScroll.scrollTop = prevScrollTop;
    }

    await runCompletion({
        conv,
        assistantMessage,
        payloadMessages: buildPayloadMessages(conv.messages, targetIndex, conv),
        targetIndex,
        followBottom: true
    });
}

const waitingHintTimers = new WeakMap();
const CONNECT_TIMEOUT_MS = 300000; // 5 分钟：重启或混合缓存未命中时冷预填充可能需 1~2 分钟，不能用 30s 误杀

function clearWaitingIndicator(nodes) {
    if (!nodes) return;
    if (nodes.body && nodes.body.classList.contains('is-waiting')) {
        nodes.body.classList.remove('is-waiting');
        const dots = nodes.body.querySelector('.typing-indicator');
        if (dots) dots.remove();
        const hint = nodes.body.querySelector('.typing-hint');
        if (hint) hint.remove();
        const timer = waitingHintTimers.get(nodes.body);
        if (timer) {
            clearTimeout(timer);
            waitingHintTimers.delete(nodes.body);
        }
    }
    if (nodes.item) {
        const actions = nodes.item.querySelector('.msg-actions.is-waiting');
        if (actions) actions.classList.remove('is-waiting');
    }
}

function showWaitingIndicator(nodes) {
    if (!nodes || !nodes.body) return;
    if (nodes.body.classList.contains('is-waiting')) return;
    nodes.body.classList.add('is-waiting');
    if (!nodes.body.querySelector('.typing-indicator')) {
        const dots = document.createElement('div');
        dots.className = 'typing-indicator';
        dots.setAttribute('aria-label', '正在读取上下文');
        dots.innerHTML = '<span></span><span></span><span></span>';
        nodes.body.insertBefore(dots, nodes.body.firstChild);
    }
    if (!nodes.body.querySelector('.typing-hint')) {
        const hint = document.createElement('span');
        hint.className = 'typing-hint';
        hint.textContent = '正在读取上下文，尚未开始输出…';
        nodes.body.appendChild(hint);
        const timer = setTimeout(() => {
            if (nodes.body && nodes.body.classList.contains('is-waiting')) {
                hint.textContent = '仍在预填充长上下文（重启后或缓存未命中时可能需 1～2 分钟），请稍候…';
            }
        }, 20000);
        waitingHintTimers.set(nodes.body, timer);
    }
    if (nodes.item) {
        const actions = nodes.item.querySelector('.msg-actions');
        if (actions) {
            actions.classList.add('is-waiting');
            actions.classList.add('is-generating');
        }
    }
}

export async function runCompletion({ conv, assistantMessage, payloadMessages, targetIndex, followBottom }) {
    const convId = conv.id;
    const controller = new AbortController();
    // 带上助手消息 id：工具日志按「消息 + 轮次」分组，边栏才能和主界面标签一一对应
    const toolParser = createToolLogParser(convId, assistantMessage.id || null);
    const thinkSplitter = createThinkSplitter();
    const task = {
        convId,
        controller,
        conv,
        assistantMessage,
        targetIndex,
        followBottom
    };

    // 正文增量统一走思考分流：<think> 段进入"执行过程"面板，正文只保留回答。
    const applyContentPart = part => {
        if (part.thinking) {
            appendReasoning(assistantMessage, part.thinking);
            const nodes = findStreamingNodes(task);
            clearWaitingIndicator(nodes);
            if (nodes && nodes.body) {
                const panel = ensureStreamingReasoningPanel(nodes.body, assistantMessage);
                scheduleReasoningRender(panel, assistantMessage);
            }
        }
        if (part.text) {
            assistantMessage.content += part.text;
            const nodes = findStreamingNodes(task);
            clearWaitingIndicator(nodes);
            if (nodes && nodes.text) scheduleRichRender(nodes.text, assistantMessage.content, true);
            // 不再自动滚到底部
        }
    };

    // 生成中只在最初把视图滚到目标一次；之后每个 chunk 动态定位当前可见节点，
    // 因为用户可能已经切到别的会话，那个会话的 DOM 与当前会话无关。
    if (targetIndex != null && !followBottom && convId === currentViewConvId()) {
        const item = els.chatScroll.querySelector('.msg[data-index="' + targetIndex + '"]');
        if (item) item.scrollIntoView({ block: 'center' });
    }

    startGenerationTask(task);
    // 输出过程中隐藏本条助手消息的操作按钮（复制 / 重新生成），生成结束后再显示
    const initialNodes = findStreamingNodes(task);
    if (initialNodes && initialNodes.item) {
        const actions = initialNodes.item.querySelector('.msg-actions');
        if (actions) actions.classList.add('is-generating');
    }
    if (!assistantMessage.content && !assistantMessage.reasoning) {
        showWaitingIndicator(findStreamingNodes(task));
    }

    let connectTimedOut = false;
    const connectTimer = setTimeout(() => {
        connectTimedOut = true;
        controller.abort();
    }, CONNECT_TIMEOUT_MS);
    try {
        const response = await fetch(API_BASE + '/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: getSelectedModel().alias,
                messages: payloadMessages,
                chat_mode: resolveChatModeForConversation(conv),
                temp_chat: convId === '__temp__' || state.tempMode,
                conv_id: convId === '__temp__' || state.tempMode ? null : convId,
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
            // reasoning 始终写入数据；只有当前正在看这个会话时才更新其 reasoning 面板
            if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length) {
                toolParser.feed(delta.reasoning_content);
                appendReasoning(assistantMessage, delta.reasoning_content);
                const nodes = findStreamingNodes(task);
                clearWaitingIndicator(nodes);
                if (nodes && nodes.body) {
                    const panel = ensureStreamingReasoningPanel(nodes.body, assistantMessage);
                    scheduleReasoningRender(panel, assistantMessage);
                }
            }
            if (typeof delta.content === 'string' && delta.content.length) {
                applyContentPart(thinkSplitter.push(delta.content));
            }
        }, timings => perfCaptureTimings(timings), id => {
            // AI 通过 set_buddy_expression 工具选择了表情
            if (window.BuddyExpressions && window.BuddyExpressions.get(id)) selectBuddyExpression(id);
        }, null, ask => {
            // AI 通过 ask_user 工具向用户提问：在输入框上方展示选项卡
            showAskCard(convId, ask, assistantMessage, { targetIndex });
        });
    } catch (error) {
        // 先吐出分流器里暂存的尾部，避免 <th 之类字符被拼在错误/停止后缀之后
        const tailBeforeError = thinkSplitter.flush();
        if (tailBeforeError.thinking) appendReasoning(assistantMessage, tailBeforeError.thinking);
        if (tailBeforeError.text) assistantMessage.content += tailBeforeError.text;
        const suffix = error.name === 'AbortError'
            ? (connectTimedOut ? '\n\n[错误] 等待模型响应超时（300s）：模型可能仍在预填充长上下文，可稍后直接重试（无需重启服务）' : '\n\n（已停止）')
            : '\n\n[错误] ' + error.message;
        assistantMessage.content += suffix;
        const nodes = findStreamingNodes(task);
        clearWaitingIndicator(nodes);
        if (nodes && nodes.text) scheduleRichRender(nodes.text, assistantMessage.content, false);
    } finally {
        clearTimeout(connectTimer);
        // 流结束/被中止：仍未被回答的提问标记为失效并收起卡片
        expireAskForConv(convId, assistantMessage);
        // 流结束：吐出分流器里暂存的尾部（未闭合的 <think> 会在这里归入 reasoning）
        const tail = thinkSplitter.flush();
        if (tail.thinking) appendReasoning(assistantMessage, tail.thinking);
        if (tail.text) assistantMessage.content += tail.text;
        // 生成结束：确保 reasoning 面板折叠、停止扫光动画，并把标题从"进行中"改回"执行过程"。
        // 面板默认就是折叠的，这里主要处理用户中途展开过的情况。
        const nodes = findStreamingNodes(task);
        clearWaitingIndicator(nodes);
        if (nodes && nodes.item) {
            const actions = nodes.item.querySelector('.msg-actions');
            if (actions) actions.classList.remove('is-generating');
        }
        if (nodes && nodes.body) {
            const panel = nodes.body.querySelector('.reasoning-panel');
            if (panel) {
                panel.open = false;
                panel.classList.remove('is-active');
                const title = panel.querySelector('.reasoning-summary-title');
                if (title) title.textContent = '执行过程';
                updateReasoningPanel(panel, assistantMessage);
            }
        }
        if (nodes && nodes.text) scheduleRichRender(nodes.text, assistantMessage.content, false);
        const stillExists = convId === '__temp__'
            ? state.tempConversation === conv
            : state.conversations.some(c => c.id === convId);
        if (stillExists) {
            toolParser.finish();
            conv.updatedAt = Date.now();
            saveConversations();
        }
        finishGenerationTask(convId);
        // 只有当前正在看的会话才把焦点还给输入框，避免打断后台会话所在页面
        if (convId === currentViewConvId()) els.promptInput.focus();
    }
}


export function submitFromInput() {
    const value = els.promptInput.value;
    const images = state.pendingImages.slice();
    if (isConvGenerating(currentViewConvId()) || (!value.trim() && !images.length)) return;
    if (images.length && modelLacksVision()) {
        pulseVisionWarning();
        return;
    }
    sendMessage(value, images);
}

const on = (el, eventName, handler) => { if (el) el.addEventListener(eventName, handler); };

on(els.stopBtn, 'click', () => {
    // 只停止当前查看会话的生成，不影响后台其它会话
    stopGenerationForConv(currentViewConvId());
});

on(els.promptInput, 'input', autosizeInput);

on(els.promptInput, 'keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submitFromInput();
});
