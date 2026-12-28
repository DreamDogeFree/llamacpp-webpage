'use strict';

/*
 * 阶段 B：前端网关 + mock 后端。
 * 默认（UPSTREAM=real）：静态页面与文件接口仍由 8091 提供，/v1/* 流式代理到 LlamaTools 8090。
 * mock 模式（UPSTREAM=mock）：/v1/* 使用本地假回答与 /mock 场景，便于离线测试 UI。
 *
 * 启动：
 *   node mock-server.js                 # 默认 real
 *   UPSTREAM=mock node mock-server.js   # mock 模式
 * 地址：http://127.0.0.1:8091/
 *
 * 场景触发：把下面任意指令放在用户消息开头（大小写不敏感）：
 *   /mock normal   普通流式回答（默认，含 Markdown 与代码块）
 *   /mock think    先 reasoning_content，再 content
 *   /mock tools    模拟 run_command / read_file / write_file 的执行日志流
 *   /mock thinkleak 正文里混入 <think>…</think> 思考段（验证前端分流不泄露思考）
 *   /mock buddy    先推 buddy_expression 事件切换伙伴表情，再输出正文
 *   /mock ask      推 ask_user 选项卡事件并等待前端 POST 答案，再继续输出正文
 *   /mock faketool 正文里仿写一条无 ⟦tool-ref⟧ 的假工具标记（模型未真调用工具）
 *   /mock error    SSE 中途注入 {"error":...}，随后结束
 *   /mock 500      在建立 SSE 之前直接返回 HTTP 500
 *   /mock hang     卡住场景：只发 keepalive，8 秒后给出超时提示
 *
 * 契约要点（与 server.js 对齐）：
 *   - POST /v1/chat/completions 支持 stream:true / stream:false
 *   - SSE 帧: id / object / created / model / choices[0].delta
 *   - 增量字段: delta.content, delta.reasoning_content
 *   - 心跳: ": keepalive\n\n"
 *   - 结束帧: finish_reason="stop"，然后 "data: [DONE]\n\n"
 *   - GET /v1/models, GET /health
 */

const { createRequire } = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { execFile } = require('node:child_process');

// 复用 LlamaTools 目录里已经装好的 express，避免在本目录重复安装依赖。
const LLAMA_TOOLS_PACKAGE = process.env.LLAMA_TOOLS_PACKAGE || 'D:/llama-b12977/LlamaTools/package.json';
const requireFromLlamaTools = createRequire(LLAMA_TOOLS_PACKAGE);
const express = requireFromLlamaTools('express');
const { createProxyMiddleware, fixRequestBody } = requireFromLlamaTools('http-proxy-middleware');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 8091;
const UPSTREAM = String(process.env.UPSTREAM || 'real').toLowerCase() === 'mock' ? 'mock' : 'real';
const LLAMA_TOOLS_API = process.env.LLAMA_TOOLS_API || 'http://127.0.0.1:8090';
const LLAMA_WEB_API = process.env.LLAMA_WEB_API || 'http://127.0.0.1:8080';
let mockSlotsTick = 0;
let mockMetricsTick = 0;
// mock 模式下模拟当前模型是否支持图片输入（默认支持）；测试可通过 POST /mock/vision 切换
let mockVision = true;
const KEEPALIVE_MS = 1500;
const CHUNK_SIZE = 5;
const CHUNK_DELAY_MS = 45;
const WORKSPACE_ROOT = process.env.WORKSPACE_ROOT || 'E:\\Documents\\MyProjects';

// 草稿本镜像同步：本进程以桌面用户身份运行，对 D 盘 LlamaTools 下的镜像目录有写权限，
// 而 AI（受限账户）对镜像只读、对工作区 .drafts 可写。因此「工作区 -> 镜像」备份与整目录删除放在这里执行。
let draftsManager = null;
try {
    const { createDraftsManager } = require(path.join(path.dirname(LLAMA_TOOLS_PACKAGE), 'drafts-manager.js'));
    draftsManager = createDraftsManager({
        workspaceDir: process.env.DRAFTS_WORKSPACE_DIR || path.join(WORKSPACE_ROOT, '.drafts'),
        mirrorDir: process.env.DRAFTS_MIRROR_DIR || path.join(path.dirname(LLAMA_TOOLS_PACKAGE), '.drafts-mirror'),
        onLog: msg => console.log(msg)
    });
} catch (err) {
    console.error('[drafts] mirror module unavailable, drafts sync disabled:', err.message);
}

const app = express();

function isLocalOrigin(origin) {
    if (!origin) return false;
    try {
        const u = new URL(origin);
        return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
    } catch {
        return false;
    }
}

app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (isLocalOrigin(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const SCENARIOS = new Set(['normal', 'think', 'tools', 'thinkleak', 'buddy', 'ask', 'faketool', 'error', '500', 'hang']);

function parseScenario(messages) {
    const lastUser = [...messages].reverse().find(
        m => m && m.role === 'user' && typeof m.content === 'string'
    );
    const text = (lastUser ? lastUser.content : '').trim();
    const match = text.match(/^\/mock(?:\s+([a-zA-Z0-9_-]+))?/);
    const name = match && match[1] ? match[1].toLowerCase() : 'normal';
    return SCENARIOS.has(name) ? name : 'normal';
}

// 前端“重新生成”通过 system 消息注入取向；mock 只识别这三类指令，不影响真实后端。
function pickRegenStyle(messages) {
    const system = [...messages].reverse().find(
        m => m && m.role === 'system' && typeof m.content === 'string'
    );
    if (!system) return null;
    if (system.content.includes('更简短')) return 'short';
    if (system.content.includes('更详细')) return 'detail';
    if (system.content.includes('去掉个性化') || system.content.includes('中性的语气')) return 'plain';
    return null;
}

function pickAnswerText(scenario, messages) {
    const style = scenario === 'normal' ? pickRegenStyle(messages) : null;
    return style ? REGEN_TEXTS[style] : NORMAL_TEXT;
}

function pickModel(req) {
    return typeof req.body.model === 'string' && req.body.model
        ? req.body.model
        : 'qwen';
}

function splitText(text) {
    const chars = Array.from(text);
    const parts = [];
    for (let i = 0; i < chars.length; i += CHUNK_SIZE) {
        parts.push(chars.slice(i, i + CHUNK_SIZE).join(''));
    }
    return parts.length ? parts : [''];
}

async function emitText(send, text, isAborted, delay = CHUNK_DELAY_MS) {
    for (const part of splitText(text)) {
        if (isAborted()) return false;
        send({ content: part });
        if (delay > 0) await sleep(delay);
    }
    return !isAborted();
}

async function emitReasoning(send, text, isAborted, delay = CHUNK_DELAY_MS) {
    for (const part of splitText(text)) {
        if (isAborted()) return false;
        send({ reasoning_content: part });
        if (delay > 0) await sleep(delay);
    }
    return !isAborted();
}

const THINK_TEXT = [
    '用户想要一段可流式渲染的演示文本。',
    '先确认 mock 场景：需要输出 reasoning_content，再输出正文。',
    '正文应包含标题、列表和代码块，用来验证前端 Markdown 渲染。\n\n'
].join('');

const TOOL_LOG_TEXT = [
    '\n**[第 1 轮]**\n\n> **[执行终端命令]**（目录：`.`）\n',
    '````powershell\nGet-Content -LiteralPath .\\demo.txt -TotalCount 3\n````\n',
    '> **[实时终端回显]**\n````text\n',
    'line 1: mock alpha\nline 2: mock beta\nline 3: mock gamma\n',
    '````\n> 退出码: `0`\n\n---\n\n',
    '> **[读取文件]** `demo.txt`\n',
    '> **[读取完成]** 共 `3` 行（第 `1..3` 行）\n\n---\n\n',
    '> **[写入文件]** `mock-output.txt`\n',
    '> **[写入完成]** `mock-output.txt`（`63` 字节，`3` 行）\n\n---\n\n'
].join('');

const NORMAL_TEXT = [
    '这是一条来自 **mock 服务** 的流式回答，用来代替本地模型跑通前端链路。\n\n',
    '当前演示包含三件事：\n\n',
    '- 逐块返回的正文 `delta.content`\n',
    '- 工具执行日志 `delta.reasoning_content`\n',
    '- 标准 SSE 结束帧与 `[DONE]`\n\n',
    '示例代码如下：\n\n```js\nconst answer = await fetch("/v1/chat/completions", {\n  method: "POST",\n  body: JSON.stringify({ messages, stream: true })\n});\n```\n\n',
    '试着在消息开头输入 `/mock tools`、`/mock think` 或 `/mock error` 切换场景。'
].join('');

const REGEN_TEXTS = {
    short: [
        '已按“简短一点”重新生成。\n\n',
        '结论：这条回答已经压缩到必要信息，保留关键点，去掉了铺垫和重复说明。'
    ].join(''),
    detail: [
        '已按“详细一点”重新生成。\n\n',
        '为了便于理解，这里把背景、步骤和注意事项都展开说明：\n\n',
        '1. 背景：前端现在支持图片粘贴与气泡内编辑。\n',
        '2. 步骤：图片先压缩成缩略图预览，发送后随消息一起保存。\n',
        '3. 注意：重新生成只替换当前回答，不会新增一轮新的用户提问。'
    ].join(''),
    plain: [
        '已按“不个性化”重新生成。\n\n',
        '以下为客观说明：系统通过一条临时 system 指令调整回答取向，该指令不会保存到会话记录，也不会改变原始提问内容。'
    ].join('')
};

const THINK_ANSWER_TEXT = [
    '思考过程已经通过 `reasoning_content` 单独输出。\n\n',
    '正文部分包含列表：\n\n',
    '1. 第一项：流式文本\n',
    '2. 第二项：Markdown 代码块\n\n',
    '```python\nprint("mock reasoning stream")\n```\n'
].join('');

const TOOLS_ANSWER_TEXT = [
    '\n\n> ⚙️ run_command · Get-Content ⟦tool-ref:mock-ref-1⟧\n\n',
    '三个模拟工具都已执行完毕：列目录内容、读取文件、写入文件。\n\n',
    '真实接入 LlamaTools 后，这些日志会以同样的 `reasoning_content` 通道实时推送，',
    '而正文里只会保留模型给出的干净回答。'
].join('');

// 模拟"假工具调用"：模型在正文里仿写工具标记，但未真调用工具（无 ⟦tool-ref:...⟧、无工具日志）
const FAKE_TOOL_TEXT = [
    '\n\n> ⚙️ write_file · 便签.txt\n\n',
    '写好了一首原创的同名诗，放在对话里给你看：\n\n',
    '假如生活欺骗了你，\n不必悲伤，不必哭泣。'
].join('');

// 模拟"思考泄露"：模型把思考文本连同 <think> 标签直接写进 delta.content
const THINK_LEAK_SECRET = '用户问我关于工具的问题，我需要先想一想。';
const THINK_LEAK_TEXT = [
    '<think>\n',
    THINK_LEAK_SECRET + '\n',
    '先列出可用工具：read_file、write_file、run_command。\n',
    '</think>\n\n',
    '这是剥离思考后的正式回答，正文里不应该出现思考内容。'
].join('');

// 模拟后端 set_buddy_expression 工具推送的自定义 SSE 事件
const BUDDY_ANSWER_TEXT = '已切换伙伴表情：眨眼。';

// 模拟后端 ask_user 工具推送的结构化提问（两道题：单选 + 多选）
const ASK_QUESTIONS = [
    {
        question: '你想用哪种方案继续？',
        header: '方案',
        multiSelect: false,
        options: [
            { label: '方案 A（推荐）', description: '后端工具 + SSE 事件 + POST 回传' },
            { label: '方案 B', description: '纯前端文本协议，不改后端' }
        ]
    },
    {
        question: '需要同时支持哪些能力？',
        header: '能力',
        multiSelect: true,
        options: [
            { label: '多选', description: '可同时选中多个选项' },
            { label: '其他补充', description: '可以输入自定义文本' }
        ]
    }
];

function jsonCompletion(model, content, reasoningContent) {
    const message = { role: 'assistant', content };
    if (reasoningContent) message.reasoning_content = reasoningContent;
    return {
        id: `chatcmpl-mock-${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, message, finish_reason: 'stop' }],
        usage: {
            prompt_tokens: 24,
            completion_tokens: Math.max(1, Math.ceil(content.length / 2)),
            total_tokens: 24 + Math.max(1, Math.ceil(content.length / 2))
        }
    };
}

// 性能面板新增指标：把 llama.cpp 的 /slots 以同源接口透出，避开 CORS。
// real 模式直接代理 8080；mock 模式合成一个 slot，便于离线验证 UI。
app.get('/api/perf/slots', async (req, res) => {
    if (UPSTREAM === 'real') {
        try {
            const upstream = await fetch(LLAMA_WEB_API + '/slots', { signal: AbortSignal.timeout(5000) });
            if (!upstream.ok) throw new Error('HTTP ' + upstream.status);
            const json = await upstream.json();
            return res.json(json);
        } catch (error) {
            return res.status(502).json({ error: { message: 'slots upstream unavailable', detail: error.message } });
        }
    }
    mockSlotsTick++;
    const nCtx = 65536;
    const nPrompt = 4096 + (mockSlotsTick * 731) % 49152;
    const nProcessed = Math.round(nPrompt * (0.3 + (mockSlotsTick * 7 % 65) / 100));
    return res.json([{
        id: 0,
        n_ctx: nCtx,
        is_processing: true,
        n_prompt_tokens: nPrompt,
        n_prompt_tokens_processed: nProcessed,
        n_prompt_tokens_cache: Math.round(nPrompt * 0.6)
    }]);
});

// 上下文用量构成：real 模式代理到 8090 的精确计量；mock 模式给固定假数据
app.get('/api/perf/context', async (req, res) => {
    if (UPSTREAM === 'real') {
        try {
            const upstream = await fetch(LLAMA_TOOLS_API + '/api/perf/context', { signal: AbortSignal.timeout(4000) });
            if (!upstream.ok) throw new Error('HTTP ' + upstream.status);
            return res.json(await upstream.json());
        } catch (error) {
            return res.status(502).json({ ok: false, error: { message: 'context upstream unavailable', detail: error.message } });
        }
    }
    const mockTokens = { skill: 2400, expert: 380, system: 620, user: 1800, assistant: 2600, reasoning: 1400, toolLog: 1700, template: 260 };
    const total = Object.values(mockTokens).reduce((a, b) => a + b, 0);
    const pct = {};
    for (const [k, v] of Object.entries(mockTokens)) pct[k] = +(v * 100 / total).toFixed(2);
    return res.json({ ok: true, total, sixTotal: total - mockTokens.template, tokens: mockTokens, pct, at: Date.now(), exactTotal: true });
});

// ===== 性能采集器（移植自 ai_related/data_collected_project/collector.py，8765）=====
// 按需采集：前端每 500ms 轮询一次，每次请求实时算一次；TPS 用上次请求时间差分。
// 返回结构与原 8765 完全一致：{busy, slots, tps, gen_total, gpu_used, gpu_total}
const perfCollectorState = {
    prevDec: {},      // slot id -> 上次 n_decoded
    prevBusy: 0,
    genTotal: 0,
    lastT: null
};
let gpuCache = { gpu_used: null, gpu_total: null, at: 0 };
let gpuInFlight = null;
// 与原 8765 engine.get_history() 对齐：返回 [{t, busy, slots, ...}, ...] 历史数组
// 保留 10 分钟（500ms 轮询约 1200 点），与前端 TM_KEEP_SEC 对齐：2 分钟窗口刷新后也能取到真实历史
const perfMetricsHistory = [];
const PERF_HISTORY_MAX = 1200;

function collectGpuMemory() {
    // 显存变化慢，缓存 2s 避免每次轮询都起子进程；同时对并发请求做 in-flight 去重
    if (Date.now() - gpuCache.at < 2000) return Promise.resolve(gpuCache);
    if (gpuInFlight) return gpuInFlight;
    gpuInFlight = new Promise(resolve => {
        execFile('nvidia-smi',
            ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'],
            { timeout: 1000 }, (error, stdout) => {
                if (!error && stdout) {
                    const first = String(stdout).trim().split(/\r?\n/)[0] || '';
                    const parts = first.split(',').map(s => s.trim());
                    if (parts.length >= 2 && Number.isFinite(Number(parts[0])) && Number.isFinite(Number(parts[1]))) {
                        gpuCache = { gpu_used: Number(parts[0]), gpu_total: Number(parts[1]), at: Date.now() };
                    }
                }
                gpuInFlight = null;
                resolve(gpuCache);
            });
    });
    return gpuInFlight;
}

let metricsInFlight = null;

function collectMetrics() {
    if (metricsInFlight) return metricsInFlight;
    metricsInFlight = collectMetricsImpl().finally(() => {
        metricsInFlight = null;
    });
    return metricsInFlight;
}

async function collectMetricsImpl() {
    let slots = [];
    if (UPSTREAM === 'real') {
        try {
            const r = await fetch(LLAMA_WEB_API + '/slots', { signal: AbortSignal.timeout(5000) });
            if (r.ok) slots = await r.json();
        } catch { }
    } else {
        // mock 模式：合成一个正在生成的 slot，n_decoded 每 tick 增长
        mockMetricsTick++;
        slots = [{
            id: 0,
            is_processing: true,
            next_token: { n_decoded: mockMetricsTick * 12 }
        }];
    }
    if (!Array.isArray(slots)) slots = [];

    const busy = slots.filter(s => s && s.is_processing).length;
    const st = perfCollectorState;

    // 轮次检测：空闲 -> 忙碌，累计清零
    if (st.prevBusy === 0 && busy > 0) {
        st.genTotal = 0;
        st.prevDec = {};
    }

    // 逐 slot 计算新增 token（兼容 next_token 为对象或数组）
    let tickNew = 0;
    const currentIds = new Set();
    for (const s of slots) {
        if (!s) continue;
        const sid = s.id;
        currentIds.add(sid);
        let nt = s.next_token;
        if (Array.isArray(nt)) nt = nt[0];
        if (nt && Number.isFinite(nt.n_decoded)) {
            const d = nt.n_decoded;
            const p = st.prevDec[sid] || 0;
            tickNew += d >= p ? d - p : d;
            st.prevDec[sid] = d;
        }
    }
    // 清理已消失的 slot
    for (const sid of Object.keys(st.prevDec)) {
        if (!currentIds.has(Number(sid)) && !currentIds.has(sid)) delete st.prevDec[sid];
    }

    st.genTotal += tickNew;
    const now = Date.now();
    const dt = st.lastT != null ? (now - st.lastT) / 1000 : 0;
    // 采样空档（浏览器后台定时器被节流到 60s+、页面关闭后重开等）期间累积的 token 增量
    // 不能当成瞬时速度：dt 超过 5s 时本轮记 0，避免在曲线上产生孤立的伪峰值
    const tps = dt > 0 && dt <= 5 ? (tickNew / dt) : 0;
    st.prevBusy = busy;
    st.lastT = now;

    const gpu = await collectGpuMemory();
    const point = {
        t: now / 1000,
        busy,
        slots: slots.length,
        tps: Math.round(tps * 10) / 10,
        gen_total: st.genTotal,
        gpu_used: gpu.gpu_used,
        gpu_total: gpu.gpu_total
    };
    perfMetricsHistory.push(point);
    if (perfMetricsHistory.length > PERF_HISTORY_MAX) perfMetricsHistory.shift();
    return perfMetricsHistory;
}

app.get('/api/perf/metrics', async (req, res) => {
    try {
        res.json(await collectMetrics());
    } catch (error) {
        res.status(500).json({ error: { message: 'metrics collection failed', detail: error.message } });
    }
});

app.get('/health', async (req, res) => {
    // 探测真实模型（llama.cpp 8080）是否在线，与网关自身状态分开上报。
    // 前端据此显示"已连接 / 未连接"。mock 模式没有真实模型，视为在线。
    let modelOk = true;
    // 当前模型是否支持图片输入：true/false；null = 未知（探测失败或老网关未上报，前端不拦截）
    let vision = null;
    if (UPSTREAM === 'real') {
        // 与 /api/perf/slots 一致用 3s：模型繁忙（图重分配/上下文压缩）时 1.5s 易误判离线
        const [slotsRes, propsRes] = await Promise.allSettled([
            fetch(LLAMA_WEB_API + '/slots', { signal: AbortSignal.timeout(3000) }),
            fetch(LLAMA_WEB_API + '/props', { signal: AbortSignal.timeout(3000) })
        ]);
        modelOk = slotsRes.status === 'fulfilled' && slotsRes.value.ok;
        if (propsRes.status === 'fulfilled' && propsRes.value.ok) {
            try {
                const props = await propsRes.value.json();
                if (props && props.modalities && typeof props.modalities.vision === 'boolean') {
                    vision = props.modalities.vision;
                }
            } catch { /* 解析失败按未知处理 */ }
        }
    } else {
        vision = mockVision;
    }
    res.json({
        name: 'LlamaTools Frontend Gateway',
        status: 'running',
        model_ok: modelOk,
        vision,
        mode: UPSTREAM,
        port: PORT,
        scenarios: UPSTREAM === 'mock' ? [...SCENARIOS] : [],
        upstream: UPSTREAM === 'real' ? LLAMA_TOOLS_API : null
    });
});

// 仅 mock 模式：切换"当前模型是否支持图片"，供冒烟测试验证发送前拦截
app.post('/mock/vision', express.json({ limit: '4kb' }), (req, res) => {
    if (UPSTREAM !== 'mock') return res.status(404).json({ error: { message: 'mock only' } });
    mockVision = !(req.body && req.body.vision === false);
    res.json({ vision: mockVision });
});

if (UPSTREAM === 'real') {
    // 注意：本机 http-proxy-middleware 是 v4（不支持 v2 的 onError / onProxyReq / onProxyRes 顶层写法，
    // 也不支持顶层 fixRequestBody 布尔值），事件统一走 on: { proxyReq, proxyRes, error }。
    // 关闭上游 keep-alive socket 复用，避免复用上游已关闭的空闲连接导致 ECONNRESET（曾被默认插件误报为 504）。
    const http = require('node:http');
    const upstreamAgent = new http.Agent({ keepAlive: false });
    const proxyErrorLog = path.join(__dirname, 'data', 'proxy-errors.log');

    function describeUpstreamError(err) {
        const code = (err && err.code) || 'UNKNOWN';
        if (code === 'ECONNREFUSED') return { status: 502, hint: 'LlamaTools (8090) 拒绝连接：服务未启动或正在重启' };
        if (code === 'ECONNRESET') return { status: 502, hint: 'LlamaTools (8090) 在返回响应前重置了连接' };
        if (code === 'ETIMEDOUT') return { status: 504, hint: '连接 LlamaTools (8090) 超时' };
        if (code === 'ENOTFOUND') return { status: 502, hint: '无法解析 LlamaTools 上游地址' };
        return { status: 502, hint: 'LlamaTools 上游连接异常' };
    }

    function logProxyError(err, req) {
        try {
            const entry = {
                at: new Date().toISOString(),
                method: req && req.method,
                url: req && req.url,
                code: (err && err.code) || null,
                message: err && err.message,
                stack: err && err.stack ? String(err.stack).split('\n').slice(0, 4).join(' | ') : ''
            };
            console.error('[Proxy]', JSON.stringify(entry));
            fs.mkdirSync(path.dirname(proxyErrorLog), { recursive: true });
            fs.appendFileSync(proxyErrorLog, JSON.stringify(entry) + '\n', 'utf8');
        } catch { }
    }

    const proxyOptions = {
        target: LLAMA_TOOLS_API,
        changeOrigin: true,
        agent: upstreamAgent,
        logLevel: 'silent',
        on: {
            proxyReq(proxyReq, req, res) {
                fixRequestBody(proxyReq, req);
                req._proxyStartedAt = Date.now();
                res.on('close', () => {
                    if (!res.writableEnded) proxyReq.destroy();
                });
            },
            proxyRes(proxyRes) {
                proxyRes.headers['cache-control'] = 'no-cache, no-transform';
                proxyRes.headers['x-accel-buffering'] = 'no';
            },
            error(error, req, res) {
                logProxyError(error, req);
                if (res && typeof res.writeHead === 'function' && !res.headersSent) {
                    const { status, hint } = describeUpstreamError(error);
                    const code = (error && error.code) || 'UNKNOWN';
                    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end(hint + ' [' + code + ']');
                } else if (res && !res.writableEnded && typeof res.end === 'function') {
                    // 流式过程中上游断开：结束当前流，避免前端挂死
                    try { res.end(); } catch { }
                }
            }
        }
    };
    app.post('/v1/chat/completions', createProxyMiddleware(proxyOptions));
    app.get('/v1/models', createProxyMiddleware(proxyOptions));
    app.post('/v1/ask-user/answer', createProxyMiddleware(proxyOptions));
} else {
app.use(express.json({ limit: '10mb' }));
app.get('/v1/models', (req, res) => {
    const now = Math.floor(Date.now() / 1000);
    // 与前端 src/core/config.js 的 MODEL_OPTIONS alias 保持一致（qwen / game / inkling / nanbeige）
    res.json({
        object: 'list',
        data: [
            { id: 'qwen', object: 'model', created: now, owned_by: 'mock' },
            { id: 'game', object: 'model', created: now, owned_by: 'mock' },
            { id: 'inkling', object: 'model', created: now, owned_by: 'mock' },
            { id: 'nanbeige', object: 'model', created: now, owned_by: 'mock' }
        ]
    });
});

// mock 模式下的 ask_user 答案回传：与真实后端 /v1/ask-user/answer 同契约
const mockAskPending = new Map();
app.post('/v1/ask-user/answer', (req, res) => {
    const body = req.body || {};
    const id = typeof body.id === 'string' ? body.id : '';
    const entry = mockAskPending.get(id);
    if (!entry) {
        return res.status(404).json({ ok: false, error: 'Unknown or expired question id' });
    }
    if (body.cancelled === true) {
        entry.resolve({ cancelled: true, reason: 'user_cancelled' });
        return res.json({ ok: true, cancelled: true });
    }
    const rawAnswers = Array.isArray(body.answers) ? body.answers : [];
    const answers = {};
    ASK_QUESTIONS.forEach((q, index) => {
        const raw = rawAnswers[index];
        let value = '';
        if (raw && typeof raw === 'object') {
            const labels = Array.isArray(raw.selected)
                ? raw.selected.map(s => String(s || '').trim()).filter(Boolean).join(', ')
                : '';
            const other = typeof raw.other === 'string' ? raw.other.trim() : '';
            value = labels && other ? `${labels}；补充：${other}` : (labels || other);
        } else if (typeof raw === 'string') {
            value = raw.trim();
        }
        answers[q.question] = value;
    });
    entry.resolve({ answers });
    return res.json({ ok: true });
});

app.post('/v1/chat/completions', async (req, res) => {
    const messages = Array.isArray(req.body && req.body.messages) ? req.body.messages : [];
    if (!messages.length) {
        return res.status(400).json({ error: { message: 'messages must be a non-empty array' } });
    }

    const scenario = parseScenario(messages);
    const model = pickModel(req);

    if (scenario === '500') {
        return res.status(500).json({
            error: { message: 'mock injected upstream HTTP 500', type: 'server_error' }
        });
    }

    if (req.body.stream !== true) {
        if (scenario === 'error') {
            return res.status(500).json({
                error: { message: 'mock injected mid-stream error', type: 'server_error' }
            });
        }
        if (scenario === 'think') {
            return res.json(jsonCompletion(model, THINK_ANSWER_TEXT, THINK_TEXT));
        }
        if (scenario === 'tools') {
            return res.json(jsonCompletion(model, TOOLS_ANSWER_TEXT, TOOL_LOG_TEXT));
        }
        if (scenario === 'thinkleak') {
            return res.json(jsonCompletion(model, THINK_LEAK_TEXT));
        }
        if (scenario === 'buddy') {
            return res.json(jsonCompletion(model, BUDDY_ANSWER_TEXT));
        }
        if (scenario === 'ask') {
            return res.json(jsonCompletion(model, 'mock ask 场景需要流式模式'));
        }
        if (scenario === 'faketool') {
            return res.json(jsonCompletion(model, FAKE_TOOL_TEXT));
        }
        return res.json(jsonCompletion(model, pickAnswerText(scenario, messages)));
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const state = {
        id: `chatcmpl-mock-${Date.now()}`,
        created: Math.floor(Date.now() / 1000),
        model,
        roleSent: false,
        lastWrite: Date.now()
    };

    let disconnected = false;
    const markDisconnected = () => { disconnected = true; };
    req.on('aborted', markDisconnected);
    res.on('close', markDisconnected);

    const heartbeat = setInterval(() => {
        if (disconnected || res.writableEnded || res.destroyed) return;
        if (Date.now() - state.lastWrite >= KEEPALIVE_MS) {
            res.write(': keepalive\n\n');
            state.lastWrite = Date.now();
        }
    }, KEEPALIVE_MS);

    const sendFrame = payload => {
        if (disconnected || res.writableEnded || res.destroyed) return;
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
        state.lastWrite = Date.now();
    };

    const sendDelta = delta => {
        sendFrame({
            id: state.id,
            object: 'chat.completion.chunk',
            created: state.created,
            model: state.model,
            choices: [{ index: 0, delta, finish_reason: null }]
        });
    };

    const finish = (finishReason = 'stop') => {
        if (disconnected || res.writableEnded || res.destroyed) return;
        sendFrame({
            id: state.id,
            object: 'chat.completion.chunk',
            created: state.created,
            model: state.model,
            choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
            ...(finishReason === 'stop' ? { timings: { prompt_n: 512, prompt_ms: 860, predicted_n: 256, predicted_ms: 3240 } } : {})
        });
        res.write('data: [DONE]\n\n');
        res.end();
    };

    try {
        await sleep(120);
        if (disconnected) return;

        sendDelta({ role: 'assistant' });
        state.roleSent = true;

        if (scenario === 'error') {
            await sleep(300);
            if (disconnected) return;
            sendFrame({
                error: { message: 'mock injected mid-stream error', type: 'server_error' }
            });
            sendDelta({ content: '\n\n---\n[mock 错误] 已注入一条 error 事件。' });
            return finish();
        }

        if (scenario === 'hang') {
            for (let i = 0; i < 8 && !disconnected; i++) {
                await sleep(1000);
                if (disconnected || res.writableEnded || res.destroyed) break;
                // 卡住场景显式发心跳，方便验证前端是否正确忽略 ":" 注释行。
                res.write(': keepalive\n\n');
                state.lastWrite = Date.now();
            }
            if (disconnected) return;
            sendDelta({ content: '\n\n---\n[mock] 卡住场景已持续 8 秒，模拟超时结束。' });
            return finish();
        }

        if (scenario === 'think') {
            const ok = await emitReasoning(sendDelta, THINK_TEXT, () => disconnected);
            if (!ok) return;
            const ok2 = await emitText(sendDelta, THINK_ANSWER_TEXT, () => disconnected);
            if (!ok2) return;
            return finish();
        }

        if (scenario === 'tools') {
            const ok = await emitReasoning(sendDelta, TOOL_LOG_TEXT, () => disconnected, 30);
            if (!ok) return;
            const ok2 = await emitText(sendDelta, TOOLS_ANSWER_TEXT, () => disconnected);
            if (!ok2) return;
            return finish();
        }

        if (scenario === 'thinkleak') {
            const ok = await emitText(sendDelta, THINK_LEAK_TEXT, () => disconnected);
            if (!ok) return;
            return finish();
        }

        if (scenario === 'buddy') {
            sendFrame({ buddy_expression: 'wink' });
            const ok = await emitText(sendDelta, BUDDY_ANSWER_TEXT, () => disconnected);
            if (!ok) return;
            return finish();
        }

        if (scenario === 'ask') {
            const askId = `ask_mock_${Date.now()}`;
            sendFrame({ ask_user: { id: askId, questions: ASK_QUESTIONS } });
            const outcome = await new Promise(resolve => {
                const timer = setTimeout(() => {
                    mockAskPending.delete(askId);
                    resolve({ cancelled: true, reason: 'timeout' });
                }, 15000);
                mockAskPending.set(askId, {
                    resolve: value => {
                        clearTimeout(timer);
                        mockAskPending.delete(askId);
                        resolve(value);
                    }
                });
            });
            if (disconnected) return;
            const summary = outcome.cancelled
                ? `（提问已取消：${outcome.reason || 'cancelled'}）`
                : Object.entries(outcome.answers || {}).map(([q, a]) => `- ${q} → ${a}`).join('\n');
            const ok = await emitText(sendDelta, `已收到你的回答：\n\n${summary}\n\n继续生成后续正文。`, () => disconnected);
            if (!ok) return;
            return finish();
        }

        if (scenario === 'faketool') {
            const ok = await emitText(sendDelta, FAKE_TOOL_TEXT, () => disconnected);
            if (!ok) return;
            return finish();
        }

        const ok = await emitText(sendDelta, pickAnswerText(scenario, messages), () => disconnected);
        if (!ok) return;
        return finish();
    } catch (error) {
        console.error('[Mock] stream error:', error);
        sendFrame({ error: { message: error.message, type: 'server_error' } });
        finish();
    } finally {
        clearInterval(heartbeat);
        req.off('aborted', markDisconnected);
        res.off('close', markDisconnected);
    }
});
}

function resolveWorkspacePath(inputPath) {
    const raw = typeof inputPath === 'string' ? inputPath : '';
    const target = path.resolve(WORKSPACE_ROOT, raw);
    const relative = path.relative(WORKSPACE_ROOT, target);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        return null;
    }
    return { target, relative: relative.split(path.sep).join('/') };
}

// WORKSPACE_ROOT 的真实路径几乎不变，缓存起来避免每次列目录都做一次 realpath
let cachedRealRoot = null;
async function realWorkspaceRoot() {
    if (cachedRealRoot) return cachedRealRoot;
    try {
        cachedRealRoot = await fsp.realpath(WORKSPACE_ROOT);
        return cachedRealRoot;
    } catch {
        cachedRealRoot = null;
        return null;
    }
}

async function isWithinRealRoot(target) {
    try {
        const realRoot = await realWorkspaceRoot();
        if (!realRoot) return false;
        const realTarget = await fsp.realpath(target);
        const relative = path.relative(realRoot, realTarget);
        return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    } catch {
        return false;
    }
}

function joinRelative(parent, name) {
    if (!parent) return name;
    return parent.replace(/\/$/, '') + '/' + name;
}

// 单目录分页上限：一次最多返回这么多条目，避免大目录把网关和前端一起拖死
const FILES_PAGE_LIMIT = 300;
// 只对前若干个文件补 stat 取 size/mtime（目录不需要）：其余项元信息留空，既保住常用显示又避免 N 次 stat
const FILES_STAT_LIMIT = 80;
const FILE_NAME_COLLATOR = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

async function listDirectory(targetDir, relativePath) {
    const dirents = await fsp.readdir(targetDir, { withFileTypes: true });
    const parent = relativePath ? (path.posix.dirname(relativePath) === '.' ? '' : path.posix.dirname(relativePath)) : '';
    const items = [];
    for (const dirent of dirents) {
        const isDir = dirent.isDirectory();
        items.push({
            name: dirent.name,
            type: isDir ? 'dir' : 'file',
            size: 0,
            mtime: '',
            path: joinRelative(relativePath, dirent.name),
            _full: path.join(targetDir, dirent.name)
        });
    }
    // 目录优先 + 名称排序，保证分页/focus 窗口稳定
    items.sort((a, b) => (a.type === b.type ? FILE_NAME_COLLATOR.compare(a.name, b.name) : (a.type === 'dir' ? -1 : 1)));
    const statCount = Math.min(items.length, FILES_STAT_LIMIT);
    let stated = 0;
    for (const item of items) {
        if (item.type !== 'file' || stated >= statCount) continue;
        stated++;
        try {
            const stat = await fsp.stat(item._full);
            item.size = stat.size;
            item.mtime = stat.mtime.toISOString();
        } catch {
            // stat 失败仍保留条目，只是不显示元信息
        }
    }
    for (const item of items) delete item._full;
    if (relativePath) {
        items.unshift({ name: '..', type: 'dir', size: 0, mtime: '', path: parent });
    }
    return items;
}

app.get('/api/files', async (req, res) => {
    const resolved = resolveWorkspacePath(req.query.path);
    const empty = extra => res.json({ root: WORKSPACE_ROOT, path: resolved ? resolved.relative : '', exists: false, entries: [], total: 0, truncated: false, nextOffset: 0, ...extra });
    if (!resolved) return empty();

    try {
        if (!(await isWithinRealRoot(resolved.target))) return empty();
        await fsp.access(resolved.target);
        const all = await listDirectory(resolved.target, resolved.relative);
        // 定位场景：focus 指定文件名时，把包含它的那一页返回，避免被分页裁掉
        const focus = typeof req.query.focus === 'string' ? req.query.focus.trim() : '';
        let offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
        const limit = Math.min(1000, Math.max(1, Number.parseInt(req.query.limit, 10) || FILES_PAGE_LIMIT));
        if (focus) {
            const idx = all.findIndex(e => e.name === focus);
            if (idx >= 0) offset = Math.max(0, idx - Math.floor(limit / 2));
        }
        const entries = all.slice(offset, offset + limit);
        const nextOffset = offset + entries.length;
        return res.json({
            root: WORKSPACE_ROOT,
            path: resolved.relative,
            exists: true,
            entries,
            total: all.length,
            truncated: nextOffset < all.length,
            nextOffset
        });
    } catch {
        return empty();
    }
});

// 按文件名在工作区里查找文件（消息里只有文件名、没给出目录时的兜底定位）：
// 广度优先、限制深度与扫描目录数，跳过依赖/构建等重目录；命中结果按修改时间倒序，最多返回 12 个。
// 例外：项目笔记本 .drafts/<conv>/out/ 是脚本产物常见输出目录，允许进入，否则生成的图片/报告永远搜不到。
const FIND_SKIP_DIRS = new Set([
    'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'vendor',
    '__pycache__', '.venv', 'venv', '.next', '.nuxt', '.cache', 'target', '.idea', '.vscode',
    '.pytest_cache', '.mypy_cache', '.tox', 'coverage', '.turbo'
]);
app.get('/api/files/find', async (req, res) => {
    const name = String(req.query.name || '').trim();
    if (!name || name.length > 160 || /[\\/]/.test(name) || name === '.' || name === '..') {
        return res.json({ ok: false, error: 'invalid name', matches: [] });
    }
    const lower = name.toLowerCase();
    const MAX_DEPTH = 6;
    const MAX_DIRS = 500;
    const MAX_MATCHES = 12;
    const matches = [];
    const queue = [{ dir: WORKSPACE_ROOT, rel: '', depth: 0 }];
    let visited = 0;
    while (queue.length && visited < MAX_DIRS && matches.length < MAX_MATCHES) {
        const { dir, rel, depth } = queue.shift();
        visited++;
        let entries;
        try {
            entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (matches.length >= MAX_MATCHES) break;
            const childRel = rel ? rel + '/' + entry.name : entry.name;
            if (entry.isDirectory()) {
                const isDraftsOut = entry.name === 'out' && (rel === '.drafts' || rel.startsWith('.drafts/'));
                if (depth + 1 > MAX_DEPTH || (FIND_SKIP_DIRS.has(entry.name) && !isDraftsOut)) continue;
                queue.push({ dir: path.join(dir, entry.name), rel: childRel, depth: depth + 1 });
            } else if (entry.name.toLowerCase() === lower) {
                let mtime = '';
                let size = 0;
                try {
                    const stat = await fsp.stat(path.join(dir, entry.name));
                    mtime = stat.mtime.toISOString();
                    size = stat.size;
                } catch {
                    // 读取失败仍返回路径，前端定位时再校验
                }
                matches.push({ path: childRel, name: entry.name, size, mtime });
            }
        }
    }
    matches.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
    res.json({ ok: true, name, matches });
});

// 目录变更监听：网关只开一条 SSE 连接，后端按订阅集合维护 fs.watch，变更按路径广播。
// 避免 HTTP/1.1 同域 6 连接上限被多个 EventSource 占满导致文件接口一直排队。
const fileWatchClients = new Set();
const fileWatchers = new Map(); // relativePath -> { watcher, timer }

function broadcastFileChange(relPath) {
    const payload = `event: change\ndata: ${JSON.stringify({ path: relPath })}\n\n`;
    for (const res of fileWatchClients) {
        if (res.writableEnded || res.destroyed) continue;
        try { res.write(payload); } catch { }
    }
}

function stopAllFileWatchers() {
    for (const entry of fileWatchers.values()) {
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.watcher) { try { entry.watcher.close(); } catch { } }
    }
    fileWatchers.clear();
}

async function addFileWatcher(relPath) {
    if (fileWatchers.has(relPath)) return;
    const resolved = resolveWorkspacePath(relPath);
    if (!resolved || !(await isWithinRealRoot(resolved.target))) return;
    const entry = { watcher: null, timer: null };
    const schedule = () => {
        if (!fileWatchers.has(relPath)) return;
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
            entry.timer = null;
            if (fileWatchers.has(relPath)) broadcastFileChange(relPath);
        }, 200);
    };
    try {
        entry.watcher = fs.watch(resolved.target, { persistent: false }, () => schedule());
        entry.watcher.on('error', schedule);
        fileWatchers.set(relPath, entry);
    } catch {
        // 无法监听（权限/目录已删除）时静默跳过，不影响列目录
    }
}

function removeFileWatcher(relPath) {
    const entry = fileWatchers.get(relPath);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.watcher) { try { entry.watcher.close(); } catch { } }
    fileWatchers.delete(relPath);
}

app.post('/api/files/watch', async (req, res) => {
    const body = req.body || {};
    for (const p of Array.isArray(body.remove) ? body.remove : []) {
        if (typeof p === 'string') removeFileWatcher(p);
    }
    for (const p of Array.isArray(body.add) ? body.add : []) {
        if (typeof p === 'string') await addFileWatcher(p);
    }
    res.json({ ok: true, watched: Array.from(fileWatchers.keys()) });
});

app.get('/api/files/watch', async (req, res) => {
    // 兼容旧的单路径订阅参数
    if (typeof req.query.path === 'string') await addFileWatcher(req.query.path);
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });
    res.write(': connected\n\n');
    fileWatchClients.add(res);
    const keepaliveTimer = setInterval(() => {
        if (res.writableEnded || res.destroyed) return;
        try { res.write(': keepalive\n\n'); } catch { }
    }, 15000);
    const cleanup = () => {
        clearInterval(keepaliveTimer);
        fileWatchClients.delete(res);
        if (!fileWatchClients.size) stopAllFileWatchers();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
});

const MAX_PREVIEW_BYTES = 512 * 1024;
const BINARY_EXTENSIONS = new Set([
    '.exe', '.dll', '.so', '.dylib', '.bin', '.class', '.jar', '.pyc', '.obj', '.o', '.lib',
    '.zip', '.rar', '.7z', '.gz', '.tar', '.bz2', '.xz', '.iso', '.dmg',
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tif', '.tiff', '.psd', '.heic',
    '.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac', '.mp4', '.mkv', '.avi', '.mov', '.wmv', '.webm',
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
    '.ttf', '.otf', '.woff', '.woff2', '.eot', '.db', '.sqlite', '.sqlite3', '.lockb'
]);

app.get('/api/file', async (req, res) => {
    const resolved = resolveWorkspacePath(req.query.path);
    if (!resolved) {
        return res.json({ path: '', exists: false });
    }

    try {
        if (!(await isWithinRealRoot(resolved.target))) {
            return res.json({ path: resolved.relative, exists: false });
        }
        const stat = await fsp.stat(resolved.target);
        if (!stat.isFile()) {
            return res.json({ path: resolved.relative, exists: false });
        }
        const base = {
            path: resolved.relative,
            exists: true,
            size: stat.size,
            mtime: stat.mtime.toISOString()
        };
        if (stat.size > MAX_PREVIEW_BYTES) {
            return res.json({ ...base, kind: 'tooLarge' });
        }
        if (BINARY_EXTENSIONS.has(path.extname(resolved.target).toLowerCase())) {
            return res.json({ ...base, kind: 'binary' });
        }
        const buffer = await fsp.readFile(resolved.target);
        if (buffer.includes(0)) {
            return res.json({ ...base, kind: 'binary' });
        }
        let content = buffer.toString('utf8');
        // 中文 Windows 上很多旧文件是 GBK/GB18030；UTF-8 解码出现替换符时再试一次。
        if (content.includes('\uFFFD')) {
            try {
                content = new TextDecoder('gb18030').decode(buffer);
            } catch { }
        }
        return res.json({ ...base, kind: 'text', content });
    } catch {
        return res.json({ path: resolved.relative, exists: false });
    }
});

app.get('/api/file/watch', async (req, res) => {
    const resolved = resolveWorkspacePath(req.query.path);
    if (!resolved || !(await isWithinRealRoot(resolved.target))) {
        return res.status(400).json({ error: 'invalid path' });
    }

    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });
    res.write(': connected\n\n');

    const dir = path.dirname(resolved.target);
    const base = path.basename(resolved.target).toLowerCase();
    let watcher = null;
    let debounceTimer = null;
    let keepaliveTimer = null;
    let closed = false;

    const safeWrite = chunk => {
        if (closed || res.writableEnded || res.destroyed) return false;
        try {
            res.write(chunk);
            return true;
        } catch {
            return false;
        }
    };

    const cleanup = () => {
        if (closed) return;
        closed = true;
        if (debounceTimer) clearTimeout(debounceTimer);
        if (keepaliveTimer) clearInterval(keepaliveTimer);
        if (watcher) {
            try { watcher.close(); } catch { }
        }
    };

    const pushState = async () => {
        if (closed) return;
        try {
            const stat = await fsp.stat(resolved.target);
            if (!stat.isFile()) throw new Error('not a file');
            const payload = JSON.stringify({
                path: resolved.relative,
                size: stat.size,
                mtime: stat.mtime.toISOString()
            });
            safeWrite(`event: change\ndata: ${payload}\n\n`);
        } catch {
            safeWrite('event: remove\ndata: {}\n\n');
            cleanup();
            if (!res.writableEnded) res.end();
        }
    };

    const schedule = () => {
        if (closed) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            pushState();
        }, 250);
    };

    try {
        watcher = fs.watch(dir, { persistent: false }, (eventType, filename) => {
            if (closed) return;
            if (filename && String(filename).toLowerCase() !== base) return;
            schedule();
        });
        watcher.on('error', () => schedule());
    } catch {
        safeWrite('event: remove\ndata: {}\n\n');
        cleanup();
        if (!res.writableEnded) res.end();
        return;
    }

    keepaliveTimer = setInterval(() => {
        safeWrite(': keepalive\n\n');
    }, 15000);

    req.on('close', cleanup);
    res.on('close', cleanup);
});

// 文件行三点菜单动作：打开文件位置（资源管理器选中）/ 复制绝对路径 / 用默认程序打开。
// 路径严格限制在工作区根目录内且必须是已存在的文件，避免执行任意命令。
app.post('/api/file/action', express.json({ limit: '16kb' }), async (req, res) => {
    const action = req.body && req.body.action;
    const resolved = resolveWorkspacePath(req.body && req.body.path);
    if (!resolved || !['reveal', 'copy-path', 'open'].includes(action)) {
        return res.status(400).json({ ok: false, error: { message: 'invalid path or action' } });
    }
    try {
        if (!(await isWithinRealRoot(resolved.target))) {
            return res.status(403).json({ ok: false, error: { message: 'path outside workspace' } });
        }
        const stat = await fsp.stat(resolved.target);
        if (!stat.isFile()) {
            return res.status(400).json({ ok: false, error: { message: 'not a file' } });
        }
    } catch {
        return res.status(404).json({ ok: false, error: { message: 'file not found' } });
    }

    const abs = resolved.target;
    // 不能设 windowsHide: true：它会传 CREATE_NO_WINDOW，导致 explorer /select 不弹出资源管理器窗口。
    // explorer /select 即便成功弹窗也可能返回非 0 退出码，这里只记录日志、不影响响应。
    const run = (file, args) => execFile(file, args, { windowsHide: false }, err => {
        if (err) console.error('[file/action]', action, err.message);
    });

    if (action === 'copy-path') {
        return res.json({ ok: true, path: abs });
    }
    if (action === 'reveal') {
        run('explorer.exe', ['/select,', abs]);
    } else if (action === 'open') {
        // start 的第一个带引号参数是窗口标题，留空避免含空格路径被当成标题
        run('cmd.exe', ['/c', 'start', '', abs]);
    }
    return res.json({ ok: true });
});

// ---- 对话文件落盘：每个对话保存为 data/conversations/<id>.json ----
// 前端每次 saveConversations 后增量同步到磁盘；「对话属性 → 打开对话所在的位置」据此在资源管理器中定位。
// 目录可用 CONVERSATIONS_DIR 覆盖（冒烟测试等场景指向临时目录，避免污染项目数据）。
const CONVERSATIONS_DIR = process.env.CONVERSATIONS_DIR || path.join(__dirname, 'data', 'conversations');

function safeConversationId(raw) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : '';
}

function conversationFilePath(id) {
    return path.join(CONVERSATIONS_DIR, id + '.json');
}

async function writeConversationFile(id, data) {
    const file = conversationFilePath(id);
    await fsp.mkdir(CONVERSATIONS_DIR, { recursive: true });
    await fsp.writeFile(file, JSON.stringify(data == null ? {} : data, null, 2), 'utf8');
    return file;
}

app.post('/api/conversation/save', express.json({ limit: '32mb' }), async (req, res) => {
    const id = safeConversationId(req.body && req.body.id);
    if (!id) return res.status(400).json({ ok: false, error: 'invalid conversation id' });
    try {
        const file = await writeConversationFile(id, req.body.data);
        res.json({ ok: true, path: file });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

app.post('/api/conversation/delete', express.json({ limit: '4kb' }), async (req, res) => {
    const id = safeConversationId(req.body && req.body.id);
    if (!id) return res.status(400).json({ ok: false, error: 'invalid conversation id' });
    try {
        await fsp.unlink(conversationFilePath(id));
    } catch { /* 文件不存在时忽略 */ }
    res.json({ ok: true });
});

app.post('/api/conversation/reveal', express.json({ limit: '32mb' }), async (req, res) => {
    const id = safeConversationId(req.body && req.body.id);
    if (!id) return res.status(400).json({ ok: false, error: 'invalid conversation id' });
    const file = conversationFilePath(id);
    try {
        // 带了最新数据就顺手落盘，保证打开的是当前内容
        if (req.body && req.body.data) await writeConversationFile(id, req.body.data);
        await fsp.access(file);
    } catch {
        return res.status(404).json({ ok: false, error: 'conversation file not found' });
    }
    // 不能设 windowsHide: true：会传 CREATE_NO_WINDOW，explorer /select 不弹窗（同 /api/file/action）
    execFile('explorer.exe', ['/select,', file], { windowsHide: false }, err => {
        if (err) console.error('[conversation/reveal]', err.message);
    });
    res.json({ ok: true, path: file });
});

// ---- 草稿本查询与删除接口（只暴露工作区相对路径，绝不向调用方泄露镜像物理路径） ----
app.get('/api/drafts/info', (req, res) => {
    if (!draftsManager) return res.status(503).json({ ok: false, error: 'drafts manager unavailable' });
    const convId = typeof req.query.conv_id === 'string' ? req.query.conv_id.trim() : '';
    if (!draftsManager.isValidConvId(convId)) {
        return res.status(400).json({ ok: false, error: 'invalid conv_id' });
    }
    return res.json({
        ok: true,
        conv_id: convId,
        dir: `.drafts/${convId}/`,
        files: draftsManager.listFiles(convId)
    });
});

app.post('/api/drafts/delete', express.json({ limit: '64kb' }), async (req, res) => {
    if (!draftsManager) return res.status(503).json({ ok: false, error: 'drafts manager unavailable' });
    const convId = req.body && typeof req.body.conv_id === 'string' ? req.body.conv_id.trim() : '';
    if (!draftsManager.isValidConvId(convId)) {
        return res.status(400).json({ ok: false, error: 'invalid conv_id' });
    }
    try {
        // deleteConversationDrafts 内部严格串行：先删镜像子文件夹，确认删掉后再删工作区子文件夹
        const result = await draftsManager.deleteConversationDrafts(convId);
        return res.json(result);
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// 旧数据自动迁移文件：只允许同源页面读取（去掉 CORS 通配头，避免其它网页跨域读取私人对话备份），
// 不通过 express.static 暴露。
app.get('/legacy-backup.json', (req, res, next) => {
    res.removeHeader('Access-Control-Allow-Origin');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'legacy-backup.json'), err => {
        if (err) next();
    });
});

const BLOCKED_STATIC_PATHS = new Set([
    '/mock-server.js',
    '/start.bat',
    '/legacy-export.html',
    '/legacy-import.html',
    '/legacy-backup.json',
    '/package.json',
    '/package-lock.json',
    '/eslint.config.mjs'
]);
const BLOCKED_STATIC_PREFIXES = ['/scripts/', '/node_modules/'];
app.use((req, res, next) => {
    let decoded;
    try {
        decoded = decodeURIComponent(req.path || '');
    } catch {
        return res.status(400).end();
    }
    const normalized = path.posix.normalize(decoded.replace(/\\/g, '/')).toLowerCase();
    if (
        BLOCKED_STATIC_PATHS.has(normalized)
        || BLOCKED_STATIC_PREFIXES.some(prefix => normalized.startsWith(prefix))
        || normalized.endsWith('.bak')
        || normalized.split('/').some(seg => seg.startsWith('.'))
    ) {
        return res.status(404).end();
    }
    next();
});
app.use(express.static(path.join(__dirname), { index: 'index.html' }));

app.listen(PORT, HOST, () => {
    if (draftsManager && process.env.DRAFTS_SYNC !== 'off') {
        draftsManager.startMirrorBackup();
    }
    console.log(`LlamaTools Frontend Gateway running at http://${HOST}:${PORT}`);
    console.log(`Static dir: ${__dirname}`);
    console.log(`Upstream: ${UPSTREAM}${UPSTREAM === 'real' ? ' -> ' + LLAMA_TOOLS_API : ''}`);
    if (UPSTREAM === 'mock') {
        console.log('Scenarios: /mock normal | think | tools | error | 500 | hang');
    }
});
