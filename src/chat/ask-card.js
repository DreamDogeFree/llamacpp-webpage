/*
 * 模型提问卡片（ask_user 工具的前端部分）
 *
 * 链路：后端执行 ask_user 工具时推 SSE 事件 { ask_user: { id, questions } }
 *   → composer 调 showAskCard() 在输入框上方渲染选项卡
 *   → 用户点选 / 输入「其他补充」后 POST /v1/ask-user/answer { id, answers }
 *   → 后端把答案作为工具结果回填给模型，模型继续生成。
 *
 * 卡片状态按会话保存在 pendingByConv 里：后台会话在等回答时切走再切回来，
 * 卡片会恢复（含当前页与已选内容）；切换会话由 messages.js 的 syncAskDock() 触发重绘。
 * 已提交 / 已取消 / 已失效的提问写进 message.asks（持久化到 localStorage），
 * 在消息流里渲染成折叠摘要记录，刷新后仍能看到当时选了什么。
 */
import { els } from '../core/dom.js';
import { API_BASE } from '../core/config.js';
import { currentViewConvId, saveConversations } from '../core/store.js';

const pendingByConv = new Map(); // convId -> { record, assistantMessage, targetIndex, page, answers }

function findMessageBody(targetIndex) {
    if (targetIndex == null) return null;
    const item = els.chatScroll
        ? els.chatScroll.querySelector('.msg[data-index="' + targetIndex + '"]')
        : null;
    return item ? item.querySelector('.body') : null;
}

function answerText(answer) {
    if (!answer || typeof answer !== 'object') return '';
    const labels = Array.isArray(answer.selected) ? answer.selected.filter(Boolean) : [];
    const other = typeof answer.other === 'string' ? answer.other.trim() : '';
    const joined = labels.join('、');
    if (joined && other) return joined + '；补充：' + other;
    return joined || other;
}

/* ===== 历史记录（消息流里的折叠摘要） ===== */

export function buildAskRecord(record) {
    const wrap = document.createElement('div');
    wrap.className = 'ask-record';
    if (record && record.id) wrap.dataset.askId = record.id;

    const head = document.createElement('div');
    head.className = 'ask-record-head';
    const title = document.createElement('span');
    title.className = 'ask-record-title';
    title.textContent = '向你的提问';
    const status = document.createElement('span');
    status.className = 'ask-record-status';
    // 刷新后仍是 pending 说明当时的连接已断，按"未回答"展示
    const stateName = record && record.status === 'answered' ? 'answered'
        : record && record.status === 'cancelled' ? 'cancelled'
            : record && record.status === 'pending' ? 'expired' : 'expired';
    status.textContent = stateName === 'answered' ? '已回答'
        : stateName === 'cancelled' ? '已取消' : '未回答';
    head.appendChild(title);
    head.appendChild(status);
    wrap.appendChild(head);

    const questions = Array.isArray(record && record.questions) ? record.questions : [];
    const answers = Array.isArray(record && record.answers) ? record.answers : [];
    questions.forEach((q, index) => {
        const row = document.createElement('div');
        row.className = 'ask-record-item';
        const qEl = document.createElement('span');
        qEl.className = 'ask-record-q';
        qEl.textContent = String((q && q.question) || '');
        const aEl = document.createElement('span');
        aEl.className = 'ask-record-a';
        const value = stateName === 'answered' ? answerText(answers[index]) : '';
        aEl.textContent = value || (stateName === 'answered' ? '（未回答）' : '—');
        row.appendChild(qEl);
        row.appendChild(aEl);
        wrap.appendChild(row);
    });
    return wrap;
}

function upsertAskRecordInDom(convId, record, targetIndex) {
    if (convId !== currentViewConvId()) return;
    const body = findMessageBody(targetIndex);
    if (!body) return;
    const existing = body.querySelector('.ask-record[data-ask-id="' + (window.CSS && CSS.escape ? CSS.escape(record.id) : record.id) + '"]');
    const node = buildAskRecord(record);
    if (existing) {
        existing.replaceWith(node);
        return;
    }
    const text = body.querySelector('.body-text');
    if (text) body.insertBefore(node, text);
    else body.appendChild(node);
}

/* ===== 提交 / 取消 / 过期 ===== */

function hideDock() {
    const dock = els.askDock;
    if (!dock) return;
    dock.innerHTML = '';
    dock.classList.add('hidden');
}

function settleAsk(convId, record, status, answers) {
    record.status = status;
    if (answers !== undefined) record.answers = answers;
    const pending = pendingByConv.get(convId);
    if (pending && pending.record === record) pendingByConv.delete(convId);
    if (convId === currentViewConvId()) hideDock();
    if (pending) upsertAskRecordInDom(convId, record, pending.targetIndex);
    saveConversations();
}

export async function cancelAskById(id, reason = 'user_cancelled') {
    if (!id) return;
    try {
        await fetch(API_BASE + '/v1/ask-user/answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, cancelled: true, reason })
        });
    } catch { /* 后端可能已超时/断开，忽略 */ }
}

async function submitAsk(convId, pending) {
    const { record, answers } = pending;
    if (pending.submitting || record.status !== 'pending') return;
    pending.submitting = true;
    const sendBtn = els.askDock ? els.askDock.querySelector('.ask-send') : null;
    if (sendBtn) sendBtn.disabled = true;
    const payload = {
        id: record.id,
        answers: answers.map(a => ({ selected: [...a.selected], other: a.other.trim() }))
    };
    try {
        const response = await fetch(API_BASE + '/v1/ask-user/answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!response.ok) {
            const detail = (await response.text()).slice(0, 120);
            throw new Error('HTTP ' + response.status + (detail ? ': ' + detail : ''));
        }
        // 请求在途期间若流已过期或用户已取消，不再覆盖终态
        if (record.status !== 'pending') return;
        settleAsk(convId, record, 'answered', payload.answers);
    } catch (error) {
        if (record.status !== 'pending') return;
        // 提交失败：保留卡片并提示，用户可重试或关闭
        const hint = els.askDock ? els.askDock.querySelector('.ask-hint') : null;
        if (hint) hint.textContent = '提交失败：' + error.message;
    } finally {
        pending.submitting = false;
        if (sendBtn && sendBtn.isConnected) sendBtn.disabled = false;
    }
}

async function cancelAsk(convId, pending) {
    const { record } = pending;
    settleAsk(convId, record, 'cancelled', null);
    await cancelAskById(record.id, 'user_cancelled');
}

// 流结束 / 被中止时调用：仍有未回答的提问就标记为失效并收起卡片。
export function expireAskForConv(convId, assistantMessage) {
    const pending = pendingByConv.get(convId);
    if (!pending) return;
    if (assistantMessage && pending.assistantMessage !== assistantMessage) return;
    settleAsk(convId, pending.record, 'expired', null);
}

/* ===== 卡片渲染 ===== */

function questionAnswered(answer) {
    return !!(answer && (answer.selected.length || String(answer.other || '').trim()));
}

function buildCard(convId, pending) {
    const { record, page, answers } = pending;
    const questions = record.questions;
    const total = questions.length;
    const q = questions[page] || questions[0];
    const answer = answers[page];

    const card = document.createElement('div');
    card.className = 'ask-card glass';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', '模型向你提问');
    card.tabIndex = -1;

    // 顶栏：标题 chip + 分页器 + 关闭
    const top = document.createElement('div');
    top.className = 'ask-card-top';
    const chip = document.createElement('span');
    chip.className = 'ask-chip';
    chip.textContent = (q.header || '提问').slice(0, 12);
    top.appendChild(chip);

    if (total > 1) {
        const pager = document.createElement('div');
        pager.className = 'ask-pager';
        const prev = document.createElement('button');
        prev.type = 'button';
        prev.className = 'ask-page-btn';
        prev.dataset.act = 'prev';
        prev.setAttribute('aria-label', '上一题');
        prev.textContent = '‹';
        prev.disabled = page === 0;
        const label = document.createElement('span');
        label.className = 'ask-page-label';
        label.textContent = (page + 1) + '/' + total;
        const next = document.createElement('button');
        next.type = 'button';
        next.className = 'ask-page-btn';
        next.dataset.act = 'next';
        next.setAttribute('aria-label', '下一题');
        next.textContent = '›';
        next.disabled = page >= total - 1;
        pager.appendChild(prev);
        pager.appendChild(label);
        pager.appendChild(next);
        top.appendChild(pager);
    }

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'ask-close';
    close.dataset.act = 'close';
    close.setAttribute('aria-label', '关闭提问');
    close.textContent = '✕';
    top.appendChild(close);
    card.appendChild(top);

    // 问题正文
    const title = document.createElement('div');
    title.className = 'ask-question';
    title.textContent = q.question;
    card.appendChild(title);

    // 选项
    const options = document.createElement('div');
    options.className = 'ask-options';
    options.setAttribute('role', q.multiSelect ? 'group' : 'radiogroup');
    q.options.forEach((opt, index) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ask-option';
        btn.dataset.label = opt.label;
        btn.dataset.index = String(index);
        const selected = answer.selected.includes(opt.label);
        btn.classList.toggle('selected', selected);
        btn.setAttribute('aria-pressed', selected ? 'true' : 'false');

        const key = document.createElement('span');
        key.className = 'ask-option-key';
        key.textContent = String(index + 1);
        const main = document.createElement('span');
        main.className = 'ask-option-main';
        const optLabel = document.createElement('span');
        optLabel.className = 'ask-option-label';
        optLabel.textContent = opt.label;
        main.appendChild(optLabel);
        if (opt.description) {
            const desc = document.createElement('span');
            desc.className = 'ask-option-desc';
            desc.textContent = opt.description;
            main.appendChild(desc);
        }
        const mark = document.createElement('span');
        mark.className = 'ask-option-mark' + (q.multiSelect ? ' multi' : '');
        mark.textContent = selected ? '✓' : '';
        btn.appendChild(key);
        btn.appendChild(main);
        btn.appendChild(mark);
        options.appendChild(btn);
    });
    card.appendChild(options);

    // 其他补充
    const otherRow = document.createElement('label');
    otherRow.className = 'ask-other-row';
    const otherIcon = document.createElement('span');
    otherIcon.className = 'ask-other-icon';
    otherIcon.setAttribute('aria-hidden', 'true');
    otherIcon.textContent = '✎';
    const otherInput = document.createElement('input');
    otherInput.type = 'text';
    otherInput.className = 'ask-other-input';
    otherInput.placeholder = '其他补充…';
    otherInput.value = answer.other || '';
    otherInput.setAttribute('aria-label', '其他补充');
    otherRow.appendChild(otherIcon);
    otherRow.appendChild(otherInput);
    card.appendChild(otherRow);

    // 底部提示 + 发送
    const foot = document.createElement('div');
    foot.className = 'ask-card-foot';
    const hint = document.createElement('span');
    hint.className = 'ask-hint';
    hint.textContent = q.multiSelect ? '可多选，也可输入补充内容后发送' : '选择一项，或输入补充内容后发送';
    const send = document.createElement('button');
    send.type = 'button';
    send.className = 'ask-send';
    send.dataset.act = 'send';
    send.disabled = !!pending.submitting;
    send.setAttribute('aria-label', page >= total - 1 ? '提交回答' : '下一题');
    send.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>';
    foot.appendChild(hint);
    foot.appendChild(send);
    card.appendChild(foot);

    const syncSelection = () => {
        card.querySelectorAll('.ask-option').forEach(el => {
            const on = answer.selected.includes(el.dataset.label);
            el.classList.toggle('selected', on);
            el.setAttribute('aria-pressed', on ? 'true' : 'false');
            const mark = el.querySelector('.ask-option-mark');
            if (mark) mark.textContent = on ? '✓' : '';
        });
    };

    const toggleOption = label => {
        if (q.multiSelect) {
            const at = answer.selected.indexOf(label);
            if (at >= 0) answer.selected.splice(at, 1);
            else answer.selected.push(label);
        } else {
            answer.selected = answer.selected.includes(label) ? [] : [label];
            if (answer.selected.length) otherInput.value = '';
        }
        syncSelection();
        hint.textContent = q.multiSelect ? '可多选，也可输入补充内容后发送' : '选择一项，或输入补充内容后发送';
    };

    const goPage = target => {
        if (target < 0 || target >= total || target === page) return;
        pending.page = target;
        renderDockForCurrent();
    };

    const advance = () => {
        if (!questionAnswered(answer)) {
            hint.textContent = '请先选择一个选项或输入补充内容';
            return;
        }
        if (page < total - 1) {
            goPage(page + 1);
            return;
        }
        // 最后一题：所有题目都答完才提交
        const missing = answers.findIndex(a => !questionAnswered(a));
        if (missing >= 0) {
            pending.page = missing;
            renderDockForCurrent();
            const nextHint = els.askDock ? els.askDock.querySelector('.ask-hint') : null;
            if (nextHint) nextHint.textContent = '还有题目未回答';
            return;
        }
        submitAsk(convId, pending);
    };

    card.addEventListener('click', event => {
        const target = event.target.closest ? event.target.closest('[data-act], .ask-option') : null;
        if (!target || !card.contains(target)) return;
        if (target.classList.contains('ask-option')) {
            toggleOption(target.dataset.label);
            return;
        }
        const act = target.dataset.act;
        if (act === 'prev') goPage(page - 1);
        else if (act === 'next') advance();
        else if (act === 'send') advance();
        else if (act === 'close') cancelAsk(convId, pending);
    });

    otherInput.addEventListener('input', () => {
        answer.other = otherInput.value;
        if (!q.multiSelect && otherInput.value.trim() && answer.selected.length) {
            answer.selected = [];
            syncSelection();
        }
    });

    card.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            cancelAsk(convId, pending);
            return;
        }
        if (event.key === 'Enter') {
            if (event.target === otherInput) answer.other = otherInput.value;
            event.preventDefault();
            event.stopPropagation();
            advance();
            return;
        }
        if (event.target === otherInput) return; // 输入框里不拦截数字/方向键
        if (/^[1-9]$/.test(event.key)) {
            const opt = q.options[Number(event.key) - 1];
            if (opt) {
                event.preventDefault();
                toggleOption(opt.label);
            }
            return;
        }
        if (event.key === 'ArrowLeft') {
            event.preventDefault();
            goPage(page - 1);
        } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            advance();
        }
    });

    return card;
}

function renderDockForCurrent() {
    const dock = els.askDock;
    if (!dock) return;
    const convId = currentViewConvId();
    const pending = convId ? pendingByConv.get(convId) : null;
    if (!pending) {
        hideDock();
        return;
    }
    dock.classList.remove('hidden');
    dock.innerHTML = '';
    const card = buildCard(convId, pending);
    dock.appendChild(card);
    try { card.focus({ preventScroll: true }); } catch { card.focus(); }
}

// 会话切换 / 重渲染消息时调用：把当前会话的待回答卡片同步到输入框上方
export function syncAskDock() {
    renderDockForCurrent();
}

// 消息重渲染时用来区分：仍是活跃 pending 的记录由卡片展示，不在消息流里重复显示
export function hasPendingAsk(convId, id) {
    const pending = pendingByConv.get(convId);
    return !!(pending && pending.record && pending.record.id === id);
}

/* ===== 对外入口 ===== */

export function showAskCard(convId, ask, assistantMessage, options = {}) {
    if (!convId || !ask || typeof ask !== 'object') return;
    const id = typeof ask.id === 'string' && ask.id ? ask.id : '';
    const questions = Array.isArray(ask.questions) ? ask.questions : [];
    if (!id || !questions.length) return;

    const record = {
        id,
        questions: questions.map(q => ({
            question: String((q && q.question) || ''),
            header: String((q && q.header) || '').slice(0, 12),
            multiSelect: !!(q && q.multiSelect),
            options: (Array.isArray(q && q.options) ? q.options : []).map(o => ({
                label: String((o && o.label) || ''),
                description: String((o && o.description) || '')
            })).filter(o => o.label)
        })).filter(q => q.question && q.options.length >= 2),
        status: 'pending',
        answers: null,
        createdAt: Date.now()
    };
    if (!record.questions.length) return;

    if (!Array.isArray(assistantMessage.asks)) assistantMessage.asks = [];
    assistantMessage.asks.push(record);

    pendingByConv.set(convId, {
        record,
        assistantMessage,
        targetIndex: options.targetIndex == null ? null : options.targetIndex,
        page: 0,
        answers: record.questions.map(() => ({ selected: [], other: '' }))
    });
    if (convId === currentViewConvId()) renderDockForCurrent();
}
