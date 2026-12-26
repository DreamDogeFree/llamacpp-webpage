export function handleSseEvent(raw, onDelta, onTimings, onExpression, onError, onAsk) {
    const lines = raw.split(/\r?\n/);
    const dataLines = [];
    for (const line of lines) {
        if (!line || line.startsWith(':')) continue;
        if (!line.startsWith('data:')) continue;
        let value = line.slice(5);
        if (value.startsWith(' ')) value = value.slice(1);
        dataLines.push(value);
    }
    if (!dataLines.length) return;
    const payload = dataLines.join('\n');
    if (payload === '[DONE]') return;

    let chunk;
    try {
        chunk = JSON.parse(payload);
    } catch {
        return;
    }

    if (chunk && chunk.error) {
        const msg = chunk.error.message || '未知错误';
        if (onError) onError(msg, chunk.error);
        else onDelta({ content: '\n\n[错误] ' + msg });
        return;
    }

    // 后端自定义事件：AI 调用 set_buddy_expression 工具后推送，用于切换伙伴表情
    if (chunk && typeof chunk.buddy_expression === 'string' && onExpression) {
        onExpression(chunk.buddy_expression);
        return;
    }

    // 后端自定义事件：AI 调用 ask_user 工具后推送的结构化提问，前端渲染选项卡并回传答案
    if (chunk && chunk.ask_user && typeof chunk.ask_user === 'object' && onAsk) {
        onAsk(chunk.ask_user);
        return;
    }

    // llama.cpp 在最后一帧 choices[0].finish_reason 里附带 timings（预填充/生成耗时），
    // 提取给性能面板使用。位置不固定：可能在顶层，也可能在 choice 内。
    const timings = chunk && (
        chunk.timings ||
        (chunk.choices && chunk.choices[0] && chunk.choices[0].timings)
    );
    if (timings && typeof timings === 'object' && onTimings) onTimings(timings);

    const delta = chunk && chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
    if (delta) onDelta(delta);
}

export async function readSse(response, onDelta, onTimings, onExpression, onError, onAsk) {
    if (!response.body) throw new Error('响应没有可读数据流');
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            // 兼容 \n\n 与 \r\n\r\n 两种 SSE 事件分隔符
            const matchSep = () => {
                const lf = buffer.indexOf('\n\n');
                const crlf = buffer.indexOf('\r\n\r\n');
                if (lf === -1 && crlf === -1) return null;
                if (crlf !== -1 && (lf === -1 || crlf < lf)) return { index: crlf, len: 4 };
                return { index: lf, len: 2 };
            };
            let sep;
            while ((sep = matchSep()) !== null) {
                const raw = buffer.slice(0, sep.index);
                buffer = buffer.slice(sep.index + sep.len);
                handleSseEvent(raw, onDelta, onTimings, onExpression, onError, onAsk);
            }
        }
        buffer += decoder.decode();
        if (buffer.trim()) handleSseEvent(buffer, onDelta, onTimings, onExpression, onError, onAsk);
    } finally {
        try {
            reader.releaseLock();
        } catch { }
    }
}
