import { formatQuoteForModel } from './quote-format.js';
import { saveConversations, state } from '../core/store.js';
import { stripThinkBlocks, stripToolMarkerLines, stripToolRefs } from '../core/utils.js';

// 只读 state 取当前会话（不从 conversations.js 导入，避免与 payload <- side-chat <- shell <- files <- preview 成环）
function activeConversationFromState() {
    if (state.tempMode) return state.tempConversation;
    return state.conversations.find(c => c.id === state.activeId) || null;
}

export function formatMessageContentForApi(message) {
    const current = String(message.content || '');
    const quotes = Array.isArray(message.quotes) ? message.quotes : [];
    if (!quotes.length) return current;
    const quoteText = quotes.map(formatQuoteForModel).filter(Boolean).join('\n\n');
    if (!quoteText) return current;
    return quoteText + '\n\n用户当前输入：\n' + current;
}

// 把旧数据里的 WebP data URL 转成 llama.cpp 可解码的 JPEG/PNG（历史消息兼容）。
// 返回新 dataUrl；无需转换或失败时返回原值。
export async function normalizeImageDataUrl(dataUrl) {
    if (typeof dataUrl !== 'string' || !/^data:image\/webp/i.test(dataUrl)) return dataUrl;
    try {
        const image = await new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('webp decode failed'));
            img.src = dataUrl;
        });
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth || image.width;
        canvas.height = image.naturalHeight || image.height;
        canvas.getContext('2d').drawImage(image, 0, 0);
        return canvas.toDataURL('image/jpeg', 0.9);
    } catch {
        return dataUrl;
    }
}

// 一次性迁移：把 localStorage 历史消息里的 WebP 图片转成 JPEG 并保存。
export async function migrateLegacyWebpImages() {
    let changed = false;
    const collections = [state.conversations];
    if (state.tempConversation) collections.push([state.tempConversation]);
    for (const list of collections) {
        for (const conv of list) {
            if (!Array.isArray(conv.messages)) continue;
            for (const message of conv.messages) {
                if (!Array.isArray(message.images)) continue;
                for (const image of message.images) {
                    if (typeof image.dataUrl === 'string' && /^data:image\/webp/i.test(image.dataUrl)) {
                        const converted = await normalizeImageDataUrl(image.dataUrl);
                        if (converted !== image.dataUrl) {
                            image.dataUrl = converted;
                            image.mime = converted.startsWith('data:image/png') ? 'image/png' : 'image/jpeg';
                            changed = true;
                        }
                    }
                }
            }
        }
    }
    if (changed) saveConversations();
    return changed;
}

export function toApiMessage(message) {
    let text = formatMessageContentForApi(message);
    // 历史助手消息发给模型前剥掉：
    //   - <think> 思考段（避免模型模仿把思考写进正文）
    //   - 正文工具标记行（> ⚙️ 工具名 · 摘要 ⟦tool-ref:...⟧）：这是前端时间线 UI 注入的，
    //     只去掉 ref 会把 `> ⚙️ ...` 留在历史里，导致小模型照抄格式、凭空"假装调用工具"。
    //     整行剥离后模型看不到该格式，从源头消除假工具调用。
    if (message.role === 'assistant') text = stripToolMarkerLines(stripToolRefs(stripThinkBlocks(text)), false);
    // 用户消息附带发送时间戳：后端注入给模型时优先采用它，保证模型看到的时间与气泡上方显示一致
    const timeField = message.role === 'user' && typeof message.time === 'string' && message.time
        ? { time: message.time }
        : null;
    if (message.role === 'user' && Array.isArray(message.images) && message.images.length) {
        return {
            role: 'user',
            content: [
                { type: 'text', text },
                ...message.images.map(image => ({
                    type: 'image_url',
                    image_url: { url: image.dataUrl }
                }))
            ],
            ...(timeField || {})
        };
    }
    return { role: message.role, content: text, ...(timeField || {}) };
}

export function buildPayloadMessages(messages, uptoIndex, conv) {
    const source = uptoIndex == null ? messages : messages.slice(0, uptoIndex);
    const payload = source
        .filter(message => message.role === 'user' || (typeof message.content === 'string' && message.content.length))
        .map(toApiMessage);
    // 注入当前专家的系统提示词（作为开头唯一的 system 消息）。
    // 8090 网关会把余额/压缩提示合并进这条 system，故此处只放专家提示词本身。
    const expertPrompt = getCurrentExpertPrompt(conv);
    if (expertPrompt) payload.unshift({ role: 'system', content: expertPrompt });
    return payload;
}

// 取指定会话（缺省为当前会话）绑定的专家系统提示词（每个对话专有，不是全局）。
// 无专家模块、会话无绑定或提示词为空时返回空串（不注入 system）。
export function getCurrentExpertPrompt(conv) {
    const api = window.LlamaExperts;
    if (!api) return '';
    const target = conv || activeConversationFromState();
    const expertId = (target && target.expertId) || 'general';
    const expert = api.get(expertId) || api.get('general');
    return expert && typeof expert.prompt === 'string' ? expert.prompt.trim() : '';
}
