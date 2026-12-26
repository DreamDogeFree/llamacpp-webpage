import { getActiveConversation } from '../chat/conversations.js';
import { els } from '../core/dom.js';
import { state } from '../core/store.js';
import { stripThinkBlocks, stripToolMarkerLines, stripToolRefs } from '../core/utils.js';

/* ===== 导出当前对话：下载纯文本，便于导入其它 AI ===== */

export function exportCurrentConversation() {
    const conv = getActiveConversation();
    if (!conv || !Array.isArray(conv.messages) || !conv.messages.length) return;

    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate())
        + '-' + pad(now.getHours()) + pad(now.getMinutes());
    const baseName = (conv.title || '未命名对话')
        .replace(/[\\/:*?"<>|\r\n]+/g, '_')
        .trim()
        .slice(0, 40) || '对话';

    const lines = [
        '对话：' + (conv.title || '未命名对话'),
        '导出时间：' + now.toLocaleString('zh-CN'),
        '模式：' + (state.tempMode ? '临时对话（未保存）' : '普通对话'),
        '',
        '----------------------------------------'
    ];
    conv.messages.forEach((message, index) => {
        const role = message.role === 'user' ? '用户'
            : message.role === 'assistant' ? '助手'
                : (message.role || '其他');
        lines.push('[' + (index + 1) + '] ' + role);
        lines.push(message.role === 'assistant' ? stripToolMarkerLines(stripToolRefs(stripThinkBlocks(message.content)), true) : (message.content == null ? '' : String(message.content)));
        lines.push('----------------------------------------');
    });

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = baseName + '-' + stamp + '.txt';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function initExportButton() {
    if (!els.exportBtn) return;
    els.exportBtn.addEventListener('click', event => {
        event.stopPropagation();
        exportCurrentConversation();
    });
}
