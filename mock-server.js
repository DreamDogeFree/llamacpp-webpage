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
const requireFromLlamaTools = createRequire('D:/llama-b12977/LlamaTools/package.json');
const express = requireFromLlamaTools('express');
const { createProxyMiddleware, fixRequestBody } = requireFromLlamaTools('http-proxy-middleware');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 8091;
const UPSTREAM = String(process.env.UPSTREAM || 'real').toLowerCase() === 'mock' ? 'mock' : 'real';
const LLAMA_TOOLS_API = process.env.LLAMA_TOOLS_API || 'http://127.0.0.1:8090';
const LLAMA_WEB_API = process.env.LLAMA_WEB_API || 'http://127.0.0.1:8080';
let mockSlotsTick = 0;
const KEEPALIVE_MS = 1500;
const CHUNK_SIZE = 5;
const CHUNK_DELAY_MS = 45;
const WORKSPACE_ROOT = 'E:\\Documents\\MyProjects';

const app = express();

app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const SCENARIOS = new Set(['normal', 'think', 'tools', 'error', '500', 'hang']);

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
    '\n\n> **[执行终端命令]**（目录：`.`）\n',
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
    '三个模拟工具都已执行完毕：列目录内容、读取文件、写入文件。\n\n',
    '真实接入 LlamaTools 后，这些日志会以同样的 `reasoning_content` 通道实时推送，',
    '而正文里只会保留模型给出的干净回答。'
].join('');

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
            const upstream = await fetch(LLAMA_WEB_API + '/slots', { signal: AbortSignal.timeout(3000) });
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

app.get('/health', async (req, res) => {
    // 探测真实模型（llama.cpp 8080）是否在线，与网关自身状态分开上报。
    // 前端据此显示"已连接 / 未连接"。mock 模式没有真实模型，视为在线。
    let modelOk = true;
    if (UPSTREAM === 'real') {
        try {
            const r = await fetch(LLAMA_WEB_API + '/slots', { signal: AbortSignal.timeout(1500) });
            modelOk = r.ok;
        } catch {
            modelOk = false;
        }
    }
    res.json({
        name: 'LlamaTools Frontend Gateway',
        status: 'running',
        model_ok: modelOk,
        mode: UPSTREAM,
        port: PORT,
        scenarios: UPSTREAM === 'mock' ? [...SCENARIOS] : [],
        upstream: UPSTREAM === 'real' ? LLAMA_TOOLS_API : null
    });
});

if (UPSTREAM === 'real') {
    const proxyOptions = {
        target: LLAMA_TOOLS_API,
        changeOrigin: true,
        logLevel: 'silent',
        fixRequestBody,
        onProxyReq(proxyReq, req, res) {
            res.on('close', () => {
                if (!res.writableEnded) proxyReq.destroy();
            });
        },
        onProxyRes(proxyRes) {
            proxyRes.headers['cache-control'] = 'no-cache, no-transform';
            proxyRes.headers['x-accel-buffering'] = 'no';
        },
        onError(error, req, res) {
            console.error('[Proxy]', error.message);
            if (res && !res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    error: { message: 'LlamaTools upstream unavailable', detail: error.message }
                }));
            }
        }
    };
    app.post('/v1/chat/completions', createProxyMiddleware(proxyOptions));
    app.get('/v1/models', createProxyMiddleware(proxyOptions));
} else {
app.use(express.json({ limit: '10mb' }));
app.get('/v1/models', (req, res) => {
    const now = Math.floor(Date.now() / 1000);
    res.json({
        object: 'list',
        data: [
            { id: 'qwen', object: 'model', created: now, owned_by: 'mock' },
            { id: 'llama3', object: 'model', created: now, owned_by: 'mock' }
        ]
    });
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
            choices: [{ index: 0, delta: {}, finish_reason: finishReason }]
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

function joinRelative(parent, name) {
    if (!parent) return name;
    return parent.replace(/\/$/, '') + '/' + name;
}

function listDirectory(targetDir, relativePath) {
    // 中文路径通过环境变量传入，避免拼进 -Command 时被命令行编码破坏；
    // 同时强制 PowerShell 以 UTF-8 输出，避免中文文件名按 ANSI/OEM 回传后乱码。
    const script = [
        '$OutputEncoding = [System.Text.Encoding]::UTF8;',
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
        '$items = @(Get-ChildItem -LiteralPath $env:LLAMA_TARGET_DIR -Force |',
        '  Where-Object { ($_.Attributes -band [IO.FileAttributes]::Hidden) -eq 0 } |',
        '  ForEach-Object { [pscustomobject]@{',
        '    name = $_.Name;',
        '    type = if ($_.PSIsContainer) { \'dir\' } else { \'file\' };',
        '    size = $_.Length;',
        '    mtime = $_.LastWriteTimeUtc.ToString(\'o\')',
        '  } })',
        '; ConvertTo-Json -InputObject $items -Compress'
    ].join(' ');

    return new Promise((resolve, reject) => {
        execFile(
            'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
            ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
            {
                windowsHide: true,
                maxBuffer: 4 * 1024 * 1024,
                env: { ...process.env, LLAMA_TARGET_DIR: targetDir }
            },
            (error, stdout) => {
                if (error) return reject(error);
                let items;
                try {
                    items = JSON.parse(String(stdout).replace(/^\uFEFF/, '').trim() || '[]');
                } catch {
                    return reject(new Error('failed to parse directory listing'));
                }
                if (!Array.isArray(items)) items = [items];

                const entries = relativePath
                    ? [{ name: '..', type: 'dir', path: path.posix.dirname(relativePath) === '.' ? '' : path.posix.dirname(relativePath) }]
                    : [];

                for (const item of items) {
                    entries.push({
                        name: item.name,
                        type: item.type,
                        size: item.type === 'file' ? item.size : 0,
                        mtime: item.mtime,
                        path: joinRelative(relativePath, item.name)
                    });
                }
                resolve(entries);
            }
        );
    });
}

app.get('/api/files', async (req, res) => {
    const resolved = resolveWorkspacePath(req.query.path);
    if (!resolved) {
        return res.json({ root: WORKSPACE_ROOT, path: '', exists: false, entries: [] });
    }

    try {
        await fsp.access(resolved.target);
        const entries = await listDirectory(resolved.target, resolved.relative);
        return res.json({
            root: WORKSPACE_ROOT,
            path: resolved.relative,
            exists: true,
            entries
        });
    } catch {
        return res.json({
            root: WORKSPACE_ROOT,
            path: resolved.relative,
            exists: false,
            entries: []
        });
    }
});

// 目录变更监听：前端给每个已加载目录订阅一次，文件移动/新建/删除后即时刷新目录树。
app.get('/api/files/watch', (req, res) => {
    const resolved = resolveWorkspacePath(req.query.path);
    if (!resolved) return res.status(400).json({ error: 'invalid path' });

    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });
    res.write(': connected\n\n');

    let watcher = null;
    let debounceTimer = null;
    let keepaliveTimer = null;
    let closed = false;

    const cleanup = () => {
        if (closed) return;
        closed = true;
        if (debounceTimer) clearTimeout(debounceTimer);
        if (keepaliveTimer) clearInterval(keepaliveTimer);
        if (watcher) {
            try { watcher.close(); } catch { }
        }
    };

    const schedule = () => {
        if (closed) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            if (closed) return;
            const payload = JSON.stringify({ path: resolved.relative });
            res.write(`event: change\ndata: ${payload}\n\n`);
        }, 200);
    };

    try {
        watcher = fs.watch(resolved.target, { persistent: false }, () => schedule());
        watcher.on('error', schedule);
    } catch {
        res.write('event: error\ndata: {}\n\n');
        cleanup();
        res.end();
        return;
    }

    keepaliveTimer = setInterval(() => {
        if (!closed) res.write(': keepalive\n\n');
    }, 15000);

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

app.get('/api/file/watch', (req, res) => {
    const resolved = resolveWorkspacePath(req.query.path);
    if (!resolved) {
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
            res.write(`event: change\ndata: ${payload}\n\n`);
        } catch {
            res.write('event: remove\ndata: {}\n\n');
            cleanup();
            res.end();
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
        res.write('event: remove\ndata: {}\n\n');
        cleanup();
        res.end();
        return;
    }

    keepaliveTimer = setInterval(() => {
        if (closed) return;
        res.write(': keepalive\n\n');
    }, 15000);

    req.on('close', cleanup);
    res.on('close', cleanup);
});

app.use(express.static(path.join(__dirname), { index: 'index.html' }));

app.listen(PORT, HOST, () => {
    console.log(`LlamaTools Frontend Gateway running at http://${HOST}:${PORT}`);
    console.log(`Static dir: ${__dirname}`);
    console.log(`Upstream: ${UPSTREAM}${UPSTREAM === 'real' ? ' -> ' + LLAMA_TOOLS_API : ''}`);
    if (UPSTREAM === 'mock') {
        console.log('Scenarios: /mock normal | think | tools | error | 500 | hang');
    }
});
