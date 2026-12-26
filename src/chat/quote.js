import { ensureMessageIds, getActiveConversation } from './conversations.js';
import { currentViewConvId } from '../core/store.js';
import { autosizeInput } from './view.js';
import { els } from '../core/dom.js';
import { saveUiState, state } from '../core/store.js';
import { makeId } from '../core/utils.js';
import { setFilePreviewOpen } from '../sidebar/files.js';
import { updateSideChatButtons } from '../sidebar/side-chat.js';
import { createChatQuote, formatQuoteForDisplay } from './quote-format.js';
import { emit } from '../core/events.js';
import { registerMenu } from '../core/menus.js';

/* ===== 主聊天选区：引用 / 旁问（纯格式化函数在 quote-format.js） ===== */

export function closeSelectionMenu() {
    state.selectionMenuOpen = false;
    if (els.selectionMenu) els.selectionMenu.classList.add('hidden');
}
registerMenu('selectionMenu', closeSelectionMenu);

export function getMainChatSelection() {
    if (!els.chatScroll) return null;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const text = String(selection.toString() || '').trim();
    if (!text) return null;

    const insideChat = node => {
        if (!node) return false;
        const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        if (!element || !els.chatScroll.contains(element)) return false;
        if (element.closest('textarea, input')) return false;
        return true;
    };
    if (!insideChat(selection.anchorNode) || !insideChat(selection.focusNode)) return null;

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return null;

    const conv = getActiveConversation();
    if (!conv) return null;
    ensureMessageIds(conv);

    const segments = [];
    const messageNodes = Array.from(els.chatScroll.querySelectorAll('.msg'));
    for (const node of messageNodes) {
        const body = node.querySelector('.body-text');
        if (!body || !range.intersectsNode(body)) continue;

        const bodyRange = document.createRange();
        bodyRange.selectNodeContents(body);
        const segmentRange = range.cloneRange();
        if (range.compareBoundaryPoints(Range.START_TO_START, bodyRange) < 0) {
            segmentRange.setStart(bodyRange.startContainer, bodyRange.startOffset);
        }
        if (range.compareBoundaryPoints(Range.END_TO_END, bodyRange) > 0) {
            segmentRange.setEnd(bodyRange.endContainer, bodyRange.endOffset);
        }
        const content = segmentRange.toString().trim();
        if (!content) continue;

        const index = Number(node.dataset.index);
        const message = conv.messages[index];
        if (!message) continue;
        if (!message.id) message.id = makeId();
        segments.push({
            message_id: message.id,
            role: message.role === 'assistant' ? 'assistant' : 'user',
            content
        });
    }
    if (!segments.length) return null;

    return {
        text,
        rect,
        quote: createChatQuote(segments, conv.id, 'main-chat')
    };
}

export function showSelectionMenu(data) {
    if (!data || !els.selectionMenu) return;
    state.lastChatSelection = data;
    els.selectionMenu.classList.remove('hidden');
    state.selectionMenuOpen = true;

    const menuRect = els.selectionMenu.getBoundingClientRect();
    let left = data.rect.left + data.rect.width / 2 - menuRect.width / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
    let top = data.rect.top - menuRect.height - 8;
    if (top < 8) top = data.rect.bottom + 8;
    els.selectionMenu.style.left = left + 'px';
    els.selectionMenu.style.top = top + 'px';
}

export function insertQuotedIntoTextarea(textarea, quoted) {
    if (!textarea) return;
    const value = String(textarea.value || '');
    const start = typeof textarea.selectionStart === 'number' ? textarea.selectionStart : value.length;
    const end = typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : start;
    let before = value.slice(0, start);
    let after = value.slice(end);
    if (before && !/\n\s*$/.test(before)) before += '\n\n';
    if (after && !/^\s/.test(after)) after = '\n' + after;
    const insert = quoted + '\n';
    textarea.value = before + insert + after;
    const caret = before.length + insert.length;
    textarea.focus();
    try { textarea.setSelectionRange(caret, caret); } catch { }
    if (textarea === els.promptInput) autosizeInput();
    else textarea.scrollTop = textarea.scrollHeight;
}

export function useChatSelection(action) {
    const data = state.lastChatSelection;
    const quote = data && data.quote;
    const quoted = formatQuoteForDisplay(quote);
    if (!quoted) return;
    quote.insertedText = quoted;
    closeSelectionMenu();
    try { window.getSelection().removeAllRanges(); } catch { }
    if (action === 'quote') {
        state.pendingMainQuote = quote;
        insertQuotedIntoTextarea(els.promptInput, quoted);
    } else if (action === 'sidechat') {
        state.sidebarPendingQuote = quote;
        setFilePreviewOpen(true);
        emit('sidebar:tab', 'chat');
        insertQuotedIntoTextarea(els.sideChatInput, quoted);
        updateSideChatButtons();
    }
}

export function initSelectionMenu() {
    if (!els.selectionMenu || !els.selectionQuote || !els.selectionSideChat) return;
    els.selectionMenu.addEventListener('mousedown', event => event.preventDefault());
    els.selectionQuote.addEventListener('click', event => {
        event.stopPropagation();
        useChatSelection('quote');
    });
    els.selectionSideChat.addEventListener('click', event => {
        event.stopPropagation();
        useChatSelection('sidechat');
    });

    document.addEventListener('mousedown', event => {
        if (state.selectionMenuOpen && els.selectionMenu
            && !(event.target instanceof Element && event.target.closest('#selection-menu'))) {
            closeSelectionMenu();
        }
    });
    document.addEventListener('mouseup', () => {
        const data = getMainChatSelection();
        if (data) showSelectionMenu(data);
        else if (state.selectionMenuOpen) closeSelectionMenu();
    });
    document.addEventListener('keyup', event => {
        if (event.key !== 'Shift' && !event.key.startsWith('Arrow')) return;
        const data = getMainChatSelection();
        if (data) showSelectionMenu(data);
    });
    if (els.chatScroll) {
        els.chatScroll.addEventListener('scroll', closeSelectionMenu, { passive: true });
        // 记录当前会话的滚动位置（刷新/切换后恢复）。节流写存储，避免高频 scroll 卡顿。
        let scrollSaveTimer = null;
        els.chatScroll.addEventListener('scroll', () => {
            const convId = currentViewConvId();
            if (!convId) return;
            state.scrollPositions[convId] = els.chatScroll.scrollTop;
            if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
            scrollSaveTimer = setTimeout(() => { scrollSaveTimer = null; saveUiState(); }, 250);
        }, { passive: true });
    }
}
