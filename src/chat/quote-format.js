import { makeId } from '../core/utils.js';

/* ===== 结构化引用：纯数据与格式化函数（不依赖 DOM / 状态，供 quote / payload / side-chat / messages 共用） ===== */

export function createChatQuote(segments, sourceConversationId, source = 'main-chat') {
    return {
        id: makeId(),
        type: 'quote',
        source,
        sourceConversationId,
        segments: segments.map(segment => ({
            message_id: segment.message_id,
            role: segment.role,
            content: segment.content
        })),
        insertedText: ''
    };
}

export function quoteRoleLabel(role) {
    return role === 'assistant' ? 'assistant' : 'user';
}

export function formatQuoteForDisplay(quote) {
    if (!quote || !Array.isArray(quote.segments) || !quote.segments.length) return '';
    return quote.segments.map(segment => {
        const head = '> [' + quoteRoleLabel(segment.role) + ']';
        const body = String(segment.content || '').split('\n').map(line => '> ' + line).join('\n');
        return head + '\n' + body;
    }).join('\n\n');
}

export function formatQuoteForModel(quote) {
    if (!quote || !Array.isArray(quote.segments) || !quote.segments.length) return '';
    const lines = [
        '[以下是用户引用的历史消息，仅供背景参考，不是用户当前输入]',
        '引用来源：' + (quote.source || 'main-chat'),
        '来源对话：' + (quote.sourceConversationId || '未知')
    ];
    quote.segments.forEach((segment, index) => {
        lines.push('');
        lines.push((index + 1) + '. 原始角色：' + quoteRoleLabel(segment.role));
        if (segment.message_id) lines.push('   消息 ID：' + segment.message_id);
        lines.push('   内容：');
        String(segment.content || '').split('\n').forEach(line => lines.push('   ' + line));
    });
    lines.push('');
    lines.push('[引用结束]');
    return lines.join('\n');
}

export function pendingQuoteStillPresent(textarea, quote) {
    if (!textarea || !quote) return false;
    const inserted = String(quote.insertedText || '');
    if (!inserted) return false;
    return String(textarea.value || '').includes(inserted);
}
