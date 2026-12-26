/*
 * 流式思考内容分流器
 *
 * 背景：llama.cpp 在某些配置下（模板预填 <think>、关闭思考解析等）会把模型的思考文本
 * 直接写进 delta.content，正文里就会出现"思考泄露"。这里做一层流式兜底：
 *   - <think>…</think> 之间的内容路由到 reasoning（"执行过程"折叠面板），正文只留最终回答；
 *   - 标签可能被拆到多个 chunk（例如 "<thi" + "nk>"），跨块时暂存尾部直到能判定；
 *   - 只有结尾 </think> 没有开头标签（模板预填了 <think>）时，把 </think> 之前的内容当作思考；
 *   - 未闭合的 <think> 会一直吞到流结束（flush 时仍在思考态就全部归入 reasoning）。
 *
 * 用法：
 *   const splitter = createThinkSplitter();
 *   const { text, thinking } = splitter.push(delta.content);  // 每个增量调用
 *   const tail = splitter.flush();                            // 流结束时调用
 */

const OPEN_RE = /<think(?:\s[^>]*)?>/i;
const CLOSE_RE = /<\/think\s*>/i;
const OPEN_BASE = '<think';
const CLOSE_BASE = '</think';

// 返回 buf 末尾与 tag 前缀重合的最长长度（大小写不敏感），用于暂存被 chunk 拆开的标签。
function partialSuffix(buf, tag) {
    const max = Math.min(buf.length, tag.length - 1);
    for (let len = max; len > 0; len--) {
        if (buf.slice(buf.length - len).toLowerCase() === tag.slice(0, len)) return len;
    }
    return 0;
}

export function createThinkSplitter() {
    let inThink = false;
    let seenOpen = false;
    let pending = '';

    function push(chunk) {
        let buf = pending + String(chunk || '');
        pending = '';
        let text = '';
        let thinking = '';

        while (buf.length) {
            if (inThink) {
                const close = buf.match(CLOSE_RE);
                if (close) {
                    thinking += buf.slice(0, close.index);
                    buf = buf.slice(close.index + close[0].length);
                    inThink = false;
                } else {
                    const keep = partialSuffix(buf, CLOSE_BASE);
                    thinking += buf.slice(0, buf.length - keep);
                    pending = buf.slice(buf.length - keep);
                    buf = '';
                }
                continue;
            }

            const open = buf.match(OPEN_RE);
            const close = buf.match(CLOSE_RE);

            if (open && (!close || open.index <= close.index)) {
                text += buf.slice(0, open.index);
                buf = buf.slice(open.index + open[0].length);
                inThink = true;
                seenOpen = true;
            } else if (close && !seenOpen) {
                // 没有开标签却遇到 </think>：之前的内容是预填思考段漏出来的思考
                thinking += buf.slice(0, close.index);
                buf = buf.slice(close.index + close[0].length);
            } else if (close) {
                // 已经出现过开标签，之后多余的孤立 </think> 直接丢弃
                text += buf.slice(0, close.index);
                buf = buf.slice(close.index + close[0].length);
            } else {
                const keepOpen = partialSuffix(buf, OPEN_BASE);
                const keepClose = seenOpen ? 0 : partialSuffix(buf, CLOSE_BASE);
                const keep = Math.max(keepOpen, keepClose);
                text += buf.slice(0, buf.length - keep);
                pending = buf.slice(buf.length - keep);
                buf = '';
            }
        }

        return { text, thinking };
    }

    function flush() {
        const rest = pending;
        pending = '';
        if (!rest) return { text: '', thinking: '' };
        if (inThink) return { text: '', thinking: rest };
        return { text: rest, thinking: '' };
    }

    return { push, flush };
}
