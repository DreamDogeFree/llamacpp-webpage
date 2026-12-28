#!/usr/bin/env node
/*
 * 端到端冒烟测试（零 npm 依赖）：
 *   1) 以 mock 模式启动 mock-server.js（8091）
 *   2) 用本机 Edge / Chrome 无头模式 + CDP 打开页面
 *   3) 校验：基础加载、设置/主题/专家/存储、右侧边栏标签、发送消息流式回答、/mock tools 工具日志、
 *      刷新恢复、新建对话、a11y（行元素语义 / 设置弹窗焦点）
 * 用法：node scripts/smoke.mjs   （npm run test:smoke）
 * 可用环境变量：SMOKE_BROWSER=浏览器可执行文件路径；SMOKE_PORT=网关端口（默认 8091）
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SMOKE_PORT) || 8091;
const PAGE_URL = `http://127.0.0.1:${PORT}/`;
// 8091 被用户正在运行的网关占用时，可用 SMOKE_PORT=8092 跑测试：
// config.js 只在 8090/8091 走同源，其它端口用 ?api= 显式指向本次的 mock 网关。
const APP_URL = PORT === 8091 ? PAGE_URL : `${PAGE_URL}?api=${encodeURIComponent(`http://127.0.0.1:${PORT}`)}`;
const CDP_PORT = 9300 + Math.floor(Math.random() * 500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BROWSER_CANDIDATES = [
  process.env.SMOKE_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const BROWSER = BROWSER_CANDIDATES.find((p) => fs.existsSync(p));

if (!BROWSER) {
  console.error('找不到可用的 Edge / Chrome，请用 SMOKE_BROWSER 环境变量指定浏览器可执行文件路径');
  process.exit(2);
}

const results = [];
const errors = [];
const check = (name, cond, detail = '') => {
  results.push({ name, ok: !!cond });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : ''));
};

const server = spawn(process.execPath, ['mock-server.js'], {
  cwd: ROOT,
  // 工作区根固定为项目所在目录，文件模式图标测试才能稳定找到本项目文件夹
  env: { ...process.env, UPSTREAM: 'mock', PORT: String(PORT), WORKSPACE_ROOT: path.dirname(ROOT), DRAFTS_SYNC: 'off', CONVERSATIONS_DIR: path.join(os.tmpdir(), 'llama-smoke-conversations-' + PORT) },
  stdio: 'ignore',
});
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llama-smoke-'));
let browser = null;
let ws = null;
let msgId = 0;
const pending = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error('evaluate failed: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
  return res.result?.value;
}

async function waitFor(fn, tries = 80, interval = 250) {
  for (let i = 0; i < tries; i++) {
    try { if (await fn()) return true; } catch { /* retry */ }
    await sleep(interval);
  }
  return false;
}

try {
  // 防止端口已被用户真实网关（或其他进程）占用时，静默连到非 mock 后端跑测试
  const occupied = await fetch(PAGE_URL + 'health').then(r => r.json()).catch(() => null);
  if (occupied && occupied.mode !== 'mock') {
    throw new Error('端口 ' + PORT + ' 已被非 mock 服务占用（mode=' + occupied.mode + '）。请换端口运行，例如 SMOKE_PORT=8095 npm run test:smoke');
  }
  const serverUp = await waitFor(async () => {
    if (server.exitCode !== null) throw new Error('mock-server 子进程提前退出（code=' + server.exitCode + '），端口可能被占用');
    const h = await (await fetch(PAGE_URL + 'health')).json();
    return h && h.mode === 'mock';
  });
  if (!serverUp) throw new Error('mock-server 未能在端口 ' + PORT + ' 以 mock 模式启动');

  browser = spawn(BROWSER, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--window-size=1440,900',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userDataDir}`, 'about:blank',
  ], { stdio: 'ignore' });

  const cdpUp = await waitFor(async () => (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok);
  if (!cdpUp) throw new Error('浏览器 CDP 端口不可达');

  const target = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
      return;
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      errors.push('EXCEPTION: ' + (d.exception?.description || d.text) + ' @' + (d.url || ''));
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push('CONSOLE.ERROR: ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    } else if (m.method === 'Network.responseReceived') {
      const r = m.params.response;
      if (r.status >= 400 && !r.url.endsWith('/favicon.ico')) errors.push(`HTTP ${r.status}: ${r.url}`);
    }
  };
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // 预置“已迁移”标记，避免根目录 legacy-backup.json（若有）自动导入影响空态断言
  await send('Page.navigate', { url: PAGE_URL + 'styles/base.css' });
  await sleep(600);
  await evaluate(`(() => { localStorage.clear(); localStorage.setItem('llama-frontend-legacy-seeded-v1', 'smoke'); return 1; })()`);
  await send('Page.navigate', { url: APP_URL });
  await sleep(3000);
  // ---- 1. 基础加载 ----
  const base = await evaluate(`(() => {
    const sb = document.querySelector('.sidebar');
    return {
      title: document.title,
      moduleScript: !!document.querySelector('script[type=module]'),
      stylesheets: document.querySelectorAll('link[rel=stylesheet]').length,
      sidebarWidth: sb ? getComputedStyle(sb).width : null,
      heroVisible: !document.getElementById('hero').classList.contains('hidden'),
      deadDomGone: !document.getElementById('theme-menu') && !document.querySelector('.mode-tabs') && !document.querySelector('.mic-btn'),
    };
  })()`);
  check('模块脚本已加载', base.moduleScript);
  check('样式表链接数 = 16 (10 styles + 5 themes + katex)', base.stylesheets === 16, String(base.stylesheets));
  check('侧边栏样式生效', base.sidebarWidth === '292px', String(base.sidebarWidth));
  check('初始空态显示 hero', base.heroVisible === true);
  check('废弃 DOM（主题下拉/模式切换/语音按钮）已移除', base.deadDomGone === true);

  // ---- 2. 设置面板 / 主题切换 / 焦点管理 ----
  // 模拟真实点击：先聚焦齿轮按钮再 click（JS 的 .click() 本身不会移动焦点）
  await evaluate(`(() => { const btn = document.getElementById('theme-menu-btn'); btn.focus(); btn.click(); })()`);
  await sleep(300);
  const settings = await evaluate(`({
    open: !document.getElementById('settings-overlay').classList.contains('hidden'),
    focusOnClose: document.activeElement === document.getElementById('settings-modal-close'),
  })`);
  check('齿轮按钮打开设置面板', settings.open === true);
  check('打开设置后焦点移入弹窗', settings.focusOnClose === true);

  // 焦点陷阱：焦点在弹窗最后一个可聚焦元素时按 Tab，应回到第一个可聚焦元素
  const trapOk = await evaluate(`(() => {
    const modal = document.getElementById('settings-modal');
    const focusables = Array.from(modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter(el => !el.disabled && !el.hidden && el.offsetParent !== null);
    const last = focusables[focusables.length - 1];
    last.focus();
    last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    return document.activeElement === document.getElementById('settings-modal-close');
  })()`);
  check('设置弹窗 Tab 焦点陷阱生效', trapOk === true);

  const themeCards = await evaluate(`(() => {
    document.querySelector('#settings-nav .settings-nav-item[data-section="theme"]').click();
    return {
      cards: document.querySelectorAll('#settings-theme-grid .settings-theme-card').length,
      visible: !document.getElementById('settings-section-theme').classList.contains('hidden'),
      iconGridInTheme: !!document.querySelector('#settings-section-theme #settings-file-icon-grid'),
      iconGridInGeneral: !!document.querySelector('#settings-section-general #settings-file-icon-grid'),
    };
  })()`);
  check('设置-主题栏目渲染主题卡片', themeCards.visible && themeCards.cards >= 5, JSON.stringify(themeCards));
  check('文件图标风格卡片位于主题栏目而非常规', themeCards.iconGridInTheme === true && themeCards.iconGridInGeneral === false, JSON.stringify(themeCards));

  // 主题栏目：三套文件图标风格卡片 + 本地预览图可加载
  await sleep(350);
  const iconCards = await evaluate(`(() => {
    const cards = Array.from(document.querySelectorAll('#settings-file-icon-grid .settings-icon-card'));
    return {
      count: cards.length,
      active: cards.filter(c => c.classList.contains('active')).map(c => c.dataset.iconStyle).join(','),
      previewsLoaded: cards.length === 3 && cards.every(c => Array.from(c.querySelectorAll('img')).every(img => img.complete && img.naturalWidth > 0)),
      previewSrcs: cards.map(c => c.querySelector('img')?.getAttribute('src') || ''),
    };
  })()`);
  check('设置-主题栏目渲染 3 套文件图标风格卡片', iconCards.count === 3 && iconCards.active === 'catppuccin', JSON.stringify(iconCards));
  check('文件图标预览图全部从本地成功加载', iconCards.previewsLoaded === true && iconCards.previewSrcs.every(s => s.startsWith('./vendor/file-icons/')), JSON.stringify(iconCards.previewSrcs));
  const themeSwitched = await evaluate(`(async () => {
    const day = document.querySelector('.settings-theme-card[data-theme-id="day"]');
    if (day) day.click();
    await new Promise(r => setTimeout(r, 700));
    const now = document.documentElement.getAttribute('data-theme');
    const night = document.querySelector('.settings-theme-card[data-theme-id="night"]');
    if (night) night.click();
    await new Promise(r => setTimeout(r, 700));
    const after = document.documentElement.getAttribute('data-theme');
    return now + '>' + after;
  })()`);
  check('主题可切换到 day 并切回 night', themeSwitched === 'day>night', String(themeSwitched));

  const expertState = await evaluate(`(() => {
    document.querySelector('#settings-nav .settings-nav-item[data-section="expert"]').click();
    return document.querySelectorAll('#expert-list .expert-item').length;
  })()`);
  check('设置-专家栏目渲染内置专家', expertState >= 1, String(expertState));

  const storageState = await evaluate(`(() => {
    document.querySelector('#settings-nav .settings-nav-item[data-section="storage"]').click();
    return (document.getElementById('storage-summary')?.textContent || '').trim().length;
  })()`);
  check('设置-存储栏目可渲染', storageState > 0, String(storageState));

  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(200);
  const closed = await evaluate(`({
    hidden: document.getElementById('settings-overlay').classList.contains('hidden'),
    focusRestored: document.activeElement === document.getElementById('theme-menu-btn'),
  })`);
  check('Esc 关闭设置面板', closed.hidden === true);
  check('关闭设置后焦点归还触发按钮', closed.focusRestored === true);

  // ---- 3. 侧栏标签 ----
  const tabOk = await evaluate(`(() => {
    const out = [];
    for (const t of ['buddy', 'chat', 'perf', 'tools', 'file']) {
      const btn = document.getElementById('sidebar-tab-' + t);
      if (!btn) { out.push(t + ':missing'); continue; }
      btn.click();
      out.push(t + ':' + btn.classList.contains('active'));
    }
    return out.join(',');
  })()`);
  check('右侧边栏 5 个标签可切换', tabOk === 'buddy:true,chat:true,perf:true,tools:true,file:true', tabOk);
  await sleep(1200);

  // ---- 4. 发送消息（mock 流式）----
  await evaluate(`(() => {
    const ta = document.getElementById('prompt-input');
    ta.value = '你好，做一次冒烟测试';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  await sleep(7000);
  const chat = await evaluate(`(() => ({
    userMsgs: document.querySelectorAll('.msg.user').length,
    assistantMsgs: document.querySelectorAll('.msg.assistant').length,
    assistantText: (document.querySelector('.msg.assistant .body')?.textContent || '').slice(0, 30),
    stopHidden: document.getElementById('stop-btn').classList.contains('hidden'),
    convItems: document.querySelectorAll('#workspace-tree .conv-item').length,
    saved: JSON.parse(localStorage.getItem('llama-frontend-conversations-v1') || '[]').length,
    heroHidden: document.getElementById('hero').classList.contains('hidden'),
    rowSemantics: (() => {
      const row = document.querySelector('#workspace-tree .conv-item');
      const more = row && row.querySelector('.row-more');
      return !!row && row.tagName === 'DIV' && row.getAttribute('role') === 'button' && row.tabIndex === 0
        && !!more && more.tagName === 'BUTTON';
    })(),
    streamingPlainGone: !document.querySelector('.body-text.streaming-plain'),
    userTime: document.querySelector('.msg.user .role .msg-time')?.textContent || '',
    storedUserTime: (JSON.parse(localStorage.getItem('llama-frontend-conversations-v1') || '[]')[0]?.messages || []).find(m => m.role === 'user')?.time || '',
    timeAboveBody: (() => {
      const msg = document.querySelector('.msg.user');
      const role = msg?.querySelector('.role');
      const body = msg?.querySelector('.body');
      return !!(role && body && role.querySelector('.msg-time') && (role.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING));
    })(),
  }))()`);
  check('发送后出现用户消息', chat.userMsgs === 1, String(chat.userMsgs));
  check('用户消息气泡上方显示发送时间戳（年月日时分秒+星期）', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 星期[日一二三四五六]$/.test(chat.userTime) && chat.userTime === chat.storedUserTime && chat.timeAboveBody === true, JSON.stringify({ userTime: chat.userTime, storedUserTime: chat.storedUserTime, timeAboveBody: chat.timeAboveBody }));
  check('收到助手流式回答', chat.assistantMsgs === 1 && chat.assistantText.length > 0, chat.assistantText);
  check('生成结束后停止按钮隐藏', chat.stopHidden === true);
  const turnCard = await evaluate(`(() => {
    const card = document.getElementById('perf-turn-time-card');
    if (!card) return { exists: false };
    const grid = document.getElementById('perf-grid');
    const busy = grid && grid.querySelector('.perf-card'); // 第一张动态卡为 busy
    return {
      exists: true,
      val: card.querySelector('.perf-value')?.textContent || '',
      unit: card.querySelector('.perf-unit')?.textContent || '',
      sub: card.querySelector('.perf-sub')?.textContent || '',
      prevIdOrKey: card.previousElementSibling?.querySelector('.perf-key')?.textContent || ''
    };
  })()`);
  check('本轮总计耗时卡片显示预填充+解码总值且位于繁忙槽位下方',
    turnCard.exists && turnCard.val === '4.10' && turnCard.unit === 's' && turnCard.sub.includes('预填充 860ms') && turnCard.sub.includes('解码 3.24s')
      && (!turnCard.prevIdOrKey || turnCard.prevIdOrKey === 'busy'),
    JSON.stringify(turnCard));
  check('会话写入侧边栏并持久化', chat.convItems >= 1 && chat.saved === 1, JSON.stringify({ items: chat.convItems, saved: chat.saved }));
  check('进入聊天布局后 hero 隐藏', chat.heroHidden === true);
  check('会话行为 div[role=button] + 内嵌真实 button.row-more', chat.rowSemantics === true);
  check('生成结束后已切回富文本（无 streaming-plain 残留）', chat.streamingPlainGone === true);

  // ---- 5. /mock tools 场景 ----
  await evaluate(`(() => {
    const ta = document.getElementById('prompt-input');
    ta.value = '/mock tools 看看工具日志';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  // 流式过程中抓一帧：工具标记应已渲染成弱化条目，操作按钮应隐藏
  let during = null;
  for (let i = 0; i < 110 && !during; i++) {
    const snap = await evaluate(`(() => {
      const last = document.querySelector('.msg.assistant:last-child');
      const hint = last?.querySelector('.body-text .tool-inline-hint');
      const actions = last?.querySelector('.msg-actions');
      return {
        streaming: !!last?.querySelector('.msg-actions.is-generating'),
        hintText: hint?.textContent || '',
        actionsDisplay: actions ? getComputedStyle(actions).display : '',
        stopVisible: !document.getElementById('stop-btn').classList.contains('hidden'),
      };
    })()`);
    if (snap.streaming && snap.hintText.includes('run_command')) during = snap;
    else await sleep(80);
  }
  check('流式阶段工具标记按弱化条目渲染（无原始 > / tool-ref）',
    !!during && during.hintText.includes('⚙️ run_command') && !during.hintText.includes('tool-ref') && !during.hintText.includes('>'),
    JSON.stringify(during));
  check('生成过程中隐藏复制/重新生成按钮', !!during && during.actionsDisplay === 'none' && during.stopVisible === true, JSON.stringify(during));
  await waitFor(() => evaluate(`(() => {
    const last = document.querySelector('.msg.assistant:last-child');
    return document.getElementById('stop-btn').classList.contains('hidden')
      && !!last && !last.querySelector('.streaming-plain');
  })()`), 80, 150);
  const tools = await evaluate(`(async () => {
    document.getElementById('sidebar-tab-tools').click();
    const msgs = document.querySelectorAll('.msg.assistant');
    const last = msgs[msgs.length - 1];
    const panel = last?.querySelector('.reasoning-panel');
    let reasoning = '';
    if (panel) {
      panel.open = true;
      panel.dispatchEvent(new Event('toggle'));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      reasoning = panel.querySelector('.reasoning-body')?.textContent || '';
      panel.open = false;
    }
    const hint = last?.querySelector('.body-text .tool-inline-hint');
    const actions = last?.querySelector('.msg-actions');
    return {
      items: document.querySelectorAll('#tool-log-panel .tool-log-item').length,
      msgs: msgs.length,
      reasoning,
      summary: panel?.querySelector('.reasoning-summary-meta')?.textContent || '',
      actionsDisplay: actions ? getComputedStyle(actions).display : '',
      hintText: hint?.textContent || '',
      hintClickable: !!hint?.classList.contains('clickable'),
      hintStreaming: !!hint?.classList.contains('streaming'),
      hintRef: hint?.dataset.toolRef || '',
      bodyHasRef: (last?.querySelector('.body-text')?.textContent || '').includes('tool-ref'),
    };
  })()`);
  check('/mock tools 场景生成工具日志', tools.items > 0, JSON.stringify({ items: tools.items }));
  check('第二轮回答已渲染', tools.msgs === 2, String(tools.msgs));
  check('执行过程面板隐藏内部轮次标记且正常显示工具日志', !tools.reasoning.includes('**[第 1 轮]**') && tools.reasoning.includes('执行终端命令') && /个工具/.test(tools.summary), JSON.stringify({ summary: tools.summary, head: tools.reasoning.slice(0, 40) }));
  check('生成结束后工具标记转为可点击条目且不残留 tool-ref', tools.hintClickable && !tools.hintStreaming && tools.hintRef === 'mock-ref-1' && tools.hintText.includes('⚙️ run_command') && !tools.bodyHasRef, JSON.stringify({ hintText: tools.hintText, hintClickable: tools.hintClickable, hintRef: tools.hintRef, bodyHasRef: tools.bodyHasRef }));
  check('生成结束后恢复复制/重新生成按钮', tools.actionsDisplay !== 'none' && tools.actionsDisplay !== '', String(tools.actionsDisplay));

  // ---- 5b. 工具标签 ↔ 边栏条目对齐（跨消息轮次、静默工具、点击定位） ----
  const toolAlign = await evaluate(`(async () => {
    const tl = await import('/src/sidebar/tool-logs.js');
    const store = await import('/src/core/store.js');
    const convs = await import('/src/chat/conversations.js');
    const conv = convs.getActiveConversation();
    const backupLogs = JSON.parse(JSON.stringify(store.state.toolLogs[conv.id] || []));
    const backupMsgs = conv.messages.slice();
    const mk = (id, tool, input, ref) => ({ id, tool, input, ref, ts: Date.now() });

    conv.messages.length = 0;
    conv.messages.push(
      {
        id: 'align-msg-a', role: 'assistant',
        reasoning: '**[第 1 轮]**\\n> **[读取文件]** a.txt ⟦tool-ref:r-a1⟧\\n**[第 2 轮]**\\n> **[写入文件]** c.txt ⟦tool-ref:r-a2⟧\\n',
        content: '先查一下记忆。\\n\\n> ⚙️ memory_index ⟦tool-ref:r-mem⟧\\n\\n> ⚙️ read_file · a.txt ⟦tool-ref:r-a1⟧\\n\\n> ⚙️ write_file · c.txt ⟦tool-ref:r-a2⟧\\n'
      },
      {
        id: 'align-msg-b', role: 'assistant',
        reasoning: '**[第 1 轮]**\\n> **[写入文件]** b.txt ⟦tool-ref:r-b1⟧\\n',
        content: '写好了。\\n\\n> ⚙️ write_file · b.txt ⟦tool-ref:r-b1⟧\\n'
      }
    );
    // 模拟旧版按 round 全局合并的持久化结构（无 msgId，不同消息、不同轮次的条目混在按 round 的组里）
    store.state.toolLogs[conv.id] = [
      { round: 1, items: [mk('l1', 'read_file', 'a.txt', 'r-a1'), mk('l2', 'write_file', 'b.txt', 'r-b1')] },
      { round: 2, items: [mk('l3', 'write_file', 'c.txt', 'r-a2')] }
    ];
    tl.renderToolLogs(true);

    const panel = document.getElementById('tool-log-panel');
    const groups = Array.from(panel.querySelectorAll('.tl-round')).map(g => ({
      head: g.querySelector('.tool-log-round-head')?.textContent || '',
      count: g.querySelector('.tl-round-count')?.textContent || '',
      hasNode: !!g.querySelector('.tl-node'),
      items: Array.from(g.querySelectorAll('.tl-item')).map(el => ({
        tool: el.dataset.tool,
        ref: el.dataset.toolRef || '',
        msgId: el.dataset.msgId || '',
        silent: el.classList.contains('is-silent'),
        label: el.querySelector('.tool-log-tool')?.textContent || '',
        hasIcon: !!el.querySelector('.tl-ico svg'),
        summary: el.querySelector('.tl-summary')?.textContent || ''
      }))
    }));
    const metaText = panel.querySelector('.tl-panel-meta')?.textContent || '';

    // 点击定位：无日志工具（memory_index）在边栏没有条目，不应错亮其它条目
    tl.locateToolLog('r-mem', 0, 0);
    await new Promise(r => setTimeout(r, 140));
    const highlightedRef = panel.querySelector('.tool-log-item.highlight')?.dataset.toolRef || '';
    // 无 ref 兜底：按消息 id + 正文标签序号（order）定位，跳过没有日志的标签
    tl.locateToolLog('', 0, 1);
    await new Promise(r => setTimeout(r, 140));
    const highlightedByMsg = panel.querySelector('.tool-log-item.highlight')?.dataset.toolRef || '';

    // 恢复现场
    conv.messages.length = 0;
    backupMsgs.forEach(m => conv.messages.push(m));
    store.state.toolLogs[conv.id] = backupLogs;
    tl.renderToolLogs(true);

    return { groups, metaText, highlightedRef, highlightedByMsg };
  })()`);
  check('边栏轮次跨消息连续编号（第 1、2、3 轮），不再按消息重置',
    toolAlign.groups.length === 3
      && toolAlign.groups[0].head.startsWith('第 1 轮') && toolAlign.groups[0].items.length === 1
      && toolAlign.groups[1].head.startsWith('第 2 轮') && toolAlign.groups[1].items.length === 1
      && toolAlign.groups[2].head.startsWith('第 3 轮') && toolAlign.groups[2].items.length === 1
      && toolAlign.groups[0].items[0].ref === 'r-a1' && toolAlign.groups[0].items[0].msgId === 'align-msg-a'
      && toolAlign.groups[1].items[0].ref === 'r-a2' && toolAlign.groups[1].items[0].msgId === 'align-msg-a'
      && toolAlign.groups[2].items[0].ref === 'r-b1' && toolAlign.groups[2].items[0].msgId === 'align-msg-b',
    JSON.stringify(toolAlign.groups));
  check('没有执行日志的工具（memory_index 等）不进边栏，边栏只保留有日志的工具',
    toolAlign.groups.every(g => g.items.every(it => it.tool !== 'memory_index' && it.ref !== 'r-mem'))
      && toolAlign.groups[0].items[0].tool === 'read_file',
    JSON.stringify(toolAlign.groups.map(g => g.items.map(it => it.tool))));
  check('点击无日志工具标签不会错配高亮；无 ref 时按消息 id + 正文标签序号精确定位',
    toolAlign.highlightedRef === '' && toolAlign.highlightedByMsg === 'r-a1',
    JSON.stringify({ ref: toolAlign.highlightedRef, byMsg: toolAlign.highlightedByMsg }));
  check('工具日志时间线结构（节点 / 图标 / 中文工具名 / 摘要 / 轮次与总数 meta）',
    toolAlign.metaText === '3 轮 · 3 个工具'
      && toolAlign.groups.every(g => g.hasNode && g.count.endsWith('个工具')
        && g.items.every(it => it.hasIcon && it.label && it.summary)),
    JSON.stringify({ meta: toolAlign.metaText, groups: toolAlign.groups }));

  // ---- 5c. 工具日志新样式：多行展开 / 空状态 / 全主题色相与对比度 ----
  const tlStyle = await evaluate(`(async () => {
    const tl = await import('/src/sidebar/tool-logs.js');
    const store = await import('/src/core/store.js');
    const convs = await import('/src/chat/conversations.js');
    const conv = convs.getActiveConversation();
    const backupLogs = JSON.parse(JSON.stringify(store.state.toolLogs[conv.id] || []));
    const backupMsgs = conv.messages.slice();
    const savedTheme = document.documentElement.getAttribute('data-theme');
    const panel = document.getElementById('tool-log-panel');

    conv.messages.length = 0;
    store.state.toolLogs[conv.id] = [];
    tl.renderToolLogs(true);
    const empty = {
      hasIcon: !!panel.querySelector('.tl-empty-ico svg'),
      title: panel.querySelector('.tl-empty-title')?.textContent || '',
      meta: panel.querySelector('.tl-panel-meta')?.textContent || ''
    };

    conv.messages.push({
      id: 'tl-expand-msg', role: 'assistant',
      reasoning: '',
      content: ''
    });
    store.state.toolLogs[conv.id] = [{ round: 1, msgId: 'tl-expand-msg', items: [{
      id: 'l-exp', tool: 'run_command', ref: 'r-exp',
      input: 'line1\\nline2\\nline3\\nline4\\nline5\\nline6\\nline7', ts: Date.now()
    }] }];
    tl.renderToolLogs(true);
    const input = panel.querySelector('.tl-input');
    const readTargetMaxH = () => {
      const prev = input.style.transition;
      input.style.transition = 'none';
      const value = parseFloat(getComputedStyle(input).maxHeight);
      input.style.transition = prev;
      return value;
    };
    const before = {
      more: panel.querySelector('.tl-more')?.textContent.trim() || '',
      expanded: !!panel.querySelector('.tl-item.is-expanded'),
      clipped: input.scrollHeight > input.clientHeight + 2,
      maxH: readTargetMaxH()
    };
    panel.querySelector('.tl-more')?.click();
    const afterExpand = {
      label: panel.querySelector('.tl-more span')?.textContent || '',
      expanded: !!panel.querySelector('.tl-item.is-expanded'),
      maxH: readTargetMaxH()
    };
    panel.querySelector('.tl-more')?.click();
    const afterCollapse = {
      label: panel.querySelector('.tl-more span')?.textContent || '',
      expanded: !!panel.querySelector('.tl-item.is-expanded')
    };

    const themes = ['night', 'day', 'colorful', 'soda', 'test'];
    const themeCheck = [];
    for (const id of themes) {
      window.LlamaThemes.apply(id, { animate: false, persist: false });
      await new Promise(r => setTimeout(r, 140)); // 等主题样式表启用后读取计算值
      const cs = getComputedStyle(panel);
      const itemCs = getComputedStyle(panel.querySelector('.tl-item'));
      const inputCs = getComputedStyle(panel.querySelector('.tl-input'));
      themeCheck.push({
        id,
        blue: cs.getPropertyValue('--tl-blue').trim(),
        tc: itemCs.getPropertyValue('--tc').trim(),
        inputBg: inputCs.backgroundColor,
        textCode: inputCs.color,
        borderColor: itemCs.borderTopColor
      });
    }
    window.LlamaThemes.apply(savedTheme, { animate: false, persist: false });
    await new Promise(r => setTimeout(r, 140));

    conv.messages.length = 0;
    backupMsgs.forEach(m => conv.messages.push(m));
    store.state.toolLogs[conv.id] = backupLogs;
    tl.renderToolLogs(true);
    return { empty, before, afterExpand, afterCollapse, themeCheck };
  })()`);
  check('工具日志空状态含图标、标题与暂无调用 meta',
    tlStyle.empty.hasIcon && tlStyle.empty.title === '还没有工具调用' && tlStyle.empty.meta === '暂无调用',
    JSON.stringify(tlStyle.empty));
  check('多行命令默认限高并出现展开按钮，点击可展开与收起',
    tlStyle.before.more.includes('展开全部 7 行') && !tlStyle.before.expanded && tlStyle.before.clipped
      && tlStyle.afterExpand.expanded && tlStyle.afterExpand.label === '收起'
      && tlStyle.afterExpand.maxH > tlStyle.before.maxH
      && !tlStyle.afterCollapse.expanded && tlStyle.afterCollapse.label.includes('展开全部 7 行'),
    JSON.stringify({ before: tlStyle.before, afterExpand: tlStyle.afterExpand, afterCollapse: tlStyle.afterCollapse }));
  check('五套主题下工具日志色相 / 输入底色 / 文本色均有有效计算值',
    tlStyle.themeCheck.length === 5
      && tlStyle.themeCheck.every(t => /^#[0-9a-f]{6}$/i.test(t.blue) && t.tc === t.blue
        && t.inputBg && t.inputBg !== 'rgba(0, 0, 0, 0)' && t.textCode && t.borderColor),
    JSON.stringify(tlStyle.themeCheck));

  // ---- 5d. 正文文件名链接：无工具记录的行内代码（脚本产物）推测型链接 + 点击懒解析 ----
  const fileLink = await evaluate(`(async () => {
    const rt = await import('/src/chat/rich-text.js');
    const store = await import('/src/core/store.js');
    const convs = await import('/src/chat/conversations.js');
    const preview = await import('/src/sidebar/preview.js');
    const reveal = await import('/src/sidebar/file-reveal.js');
    const conv = convs.ensureConversation();
    const backupLogs = JSON.parse(JSON.stringify(store.state.toolLogs[conv.id] || []));
    const backupMsgs = conv.messages.slice();
    const backupPreviewPath = conv.previewPath || '';
    const backupViewMode = store.state.viewMode;

    const host = document.createElement('div');
    host.className = 'rich-text body-text';
    host.innerHTML = '<p>输出：<code>.drafts/demo/out/</code>（打开 <code>preview.png</code> 看效果），见 <code>main.cpp</code> 与 <code>README.md</code> 及 <code>tex_log_top()</code></p>';
    document.body.appendChild(host);
    store.state.toolLogs[conv.id] = [];
    rt.enhanceRichText(host, false, true);
    const codes = Array.from(host.querySelectorAll('code')).map(c => ({
      text: c.textContent,
      linked: c.classList.contains('md-file-link'),
      guessed: c.classList.contains('is-guessed'),
      path: c.dataset.filePath || ''
    }));

    // 推测型链接在工具记录补齐后升级为确认型链接（完整路径，无 is-guessed）
    store.state.toolLogs[conv.id] = [{ round: 1, msgId: 'l-msg', items: [
      { id: 'l1', tool: 'read_file', ref: 'r-main', input: 'src/main.cpp', ts: Date.now() }
    ] }];
    rt.enhanceRichText(host, false, true);
    const confirmed = Array.from(host.querySelectorAll('code')).find(c => c.textContent === 'main.cpp');
    const confirmedInfo = {
      linked: confirmed?.classList.contains('md-file-link') || false,
      guessed: confirmed?.classList.contains('is-guessed') || false,
      path: confirmed?.dataset.filePath || ''
    };

    // 方案 C 懒解析：清掉标记后点击未增强的 <code>，用工作区真实存在的 README.md 做端到端定位
    store.state.toolLogs[conv.id] = [];
    const lazy = Array.from(host.querySelectorAll('code')).find(c => c.textContent === 'README.md');
    lazy.classList.remove('md-file-link', 'is-guessed');
    delete lazy.dataset.filePath;
    lazy.click();
    await new Promise(r => setTimeout(r, 350));
    const afterClick = {
      linked: lazy.classList.contains('md-file-link'),
      guessed: lazy.classList.contains('is-guessed'),
      path: lazy.dataset.filePath || '',
      highlight: store.state.treeHighlightPath || '',
      previewPath: store.state.previewPath || ''
    };

    // 恢复现场，避免残留预览状态污染后续刷新恢复用例
    preview.closeFilePreview();
    reveal.clearTreeHighlight();
    conv.previewPath = backupPreviewPath;
    store.state.viewMode = backupViewMode;
    host.remove();
    store.state.toolLogs[conv.id] = backupLogs;
    conv.messages.length = 0;
    backupMsgs.forEach(m => conv.messages.push(m));
    store.saveConversations();
    store.saveUiState();
    return { codes, confirmedInfo, afterClick };
  })()`);
  check('无工具记录的行内文件名（如脚本生成的 preview.png）也成为推测型可点击链接，非文件代码不受影响',
    fileLink.codes.find(c => c.text === 'preview.png')?.linked === true
      && fileLink.codes.find(c => c.text === 'preview.png')?.guessed === true
      && fileLink.codes.find(c => c.text === 'preview.png')?.path === 'preview.png'
      && !fileLink.codes.find(c => c.text === 'tex_log_top()')?.linked
      && !fileLink.codes.find(c => c.text === '.drafts/demo/out/')?.linked,
    JSON.stringify(fileLink.codes));
  check('工具记录确认过的行内文件路径升级为完整路径确认型链接（无 is-guessed）',
    fileLink.confirmedInfo.linked && !fileLink.confirmedInfo.guessed && fileLink.confirmedInfo.path === 'src/main.cpp',
    JSON.stringify(fileLink.confirmedInfo));
  check('点击未增强的疑似文件名代码可现场懒解析并定位到工作区文件（方案 C）',
    fileLink.afterClick.linked && fileLink.afterClick.guessed && fileLink.afterClick.path === 'README.md'
      && fileLink.afterClick.highlight === 'README.md' && fileLink.afterClick.previewPath === 'README.md',
    JSON.stringify(fileLink.afterClick));

  // ---- 5e. 同名文件多候选菜单 + 对话上下文优先 + .drafts 检索放行 ----
  const dup = await evaluate(`(async () => {
    const store = await import('/src/core/store.js');
    const convs = await import('/src/chat/conversations.js');
    const preview = await import('/src/sidebar/preview.js');
    const reveal = await import('/src/sidebar/file-reveal.js');
    const { API_BASE } = await import('/src/core/config.js');
    const conv = convs.ensureConversation();
    const backupLogs = JSON.parse(JSON.stringify(store.state.toolLogs[conv.id] || []));
    const backupPreviewPath = conv.previewPath || '';
    const backupViewMode = store.state.viewMode;

    // 后端按名查找放行 .drafts/<conv>/out（用工作区现有草稿文件做只读验证）
    const findDrafts = await (await fetch(API_BASE + '/api/files/find?name=askpass.cmd')).json();

    // 该对话曾读过 .drafts/demo/out/README.md，应在同名候选里排第一
    store.state.toolLogs[conv.id] = [{ round: 1, msgId: 'dup-msg', items: [
      { id: 'd1', tool: 'read_file', ref: 'r-dup', input: '.drafts/demo/out/README.md', ts: Date.now() }
    ] }];
    const anchor = document.createElement('code');
    anchor.className = 'md-file-link is-guessed';
    anchor.dataset.filePath = 'README.md';
    anchor.textContent = 'README.md';
    document.body.appendChild(anchor);

    const origFetch = window.fetch;
    window.fetch = async (url, ...rest) => {
      const u = String(url);
      if (u.includes('/api/files?')) {
        return new Response(JSON.stringify({ exists: false, entries: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u.includes('/api/files/find')) {
        return new Response(JSON.stringify({ ok: true, name: 'README.md', matches: [
          { path: 'README.md', name: 'README.md', size: 200, mtime: '2026-12-28T10:00:00Z' },
          { path: '.drafts/demo/out/README.md', name: 'README.md', size: 100, mtime: '2026-12-28T08:00:00Z' }
        ] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u.includes('/api/file?')) {
        return new Response(JSON.stringify({ exists: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return origFetch(url, ...rest);
    };
    anchor.click();
    await new Promise(r => setTimeout(r, 220));
    const menu = document.querySelector('.file-reveal-menu');
    const btns = menu ? Array.from(menu.querySelectorAll('.file-reveal-menu-item')) : [];
    const items = btns.map(b => ({
      path: b.dataset.path,
      tag: b.querySelector('.file-reveal-menu-tag')?.textContent || ''
    }));
    const head = menu?.querySelector('.file-reveal-menu-head')?.textContent || '';
    btns[0]?.click();
    await new Promise(r => setTimeout(r, 220));
    const afterPick = {
      menuClosed: !document.querySelector('.file-reveal-menu'),
      highlight: store.state.treeHighlightPath || '',
      previewPath: store.state.previewPath || ''
    };
    window.fetch = origFetch;

    preview.closeFilePreview();
    reveal.closeFileRevealMenu();
    reveal.clearTreeHighlight();
    anchor.remove();
    conv.previewPath = backupPreviewPath;
    store.state.viewMode = backupViewMode;
    store.state.toolLogs[conv.id] = backupLogs;
    store.saveConversations();
    store.saveUiState();
    return { findDrafts: findDrafts.matches || [], head, items, afterPick };
  })()`);
  check('按文件名查找放行项目笔记本 .drafts 下的脚本产物',
    dup.findDrafts.some(m => m.path.startsWith('.drafts/') && m.path.endsWith('askpass.cmd')),
    JSON.stringify(dup.findDrafts));
  check('同名文件弹出候选菜单，本次对话出现过的路径置顶并标注',
    dup.head.includes('2 个同名文件')
      && dup.items.length === 2
      && dup.items[0].path === '.drafts/demo/out/README.md' && dup.items[0].tag === '本次对话'
      && dup.items[1].path === 'README.md' && dup.items[1].tag === '',
    JSON.stringify({ head: dup.head, items: dup.items }));
  check('选择候选后关闭菜单并按选中路径精确定位',
    dup.afterPick.menuClosed && dup.afterPick.highlight === '.drafts/demo/out/README.md'
      && dup.afterPick.previewPath === '.drafts/demo/out/README.md',
    JSON.stringify(dup.afterPick));

  // ---- 6. 刷新恢复（含首帧防闪探针） ----
  const bootProbe = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      window.__sawVisibleHero = false;
      const check = () => {
        const hero = document.getElementById('hero');
        if (hero && getComputedStyle(hero).display !== 'none') window.__sawVisibleHero = true;
      };
      new MutationObserver(check).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      let frames = 0;
      const tick = () => { check(); if (++frames < 60) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    })()`
  });
  await send('Page.reload');
  await sleep(3500);
  const reload = await evaluate(`({
    userMsgs: document.querySelectorAll('.msg.user').length,
    assistantMsgs: document.querySelectorAll('.msg.assistant').length,
    convItems: document.querySelectorAll('#workspace-tree .conv-item').length,
    heroHidden: document.getElementById('hero').classList.contains('hidden'),
    sawVisibleHero: window.__sawVisibleHero === true,
  })`);
  check('刷新后消息与会话恢复', reload.userMsgs === 2 && reload.assistantMsgs === 2 && reload.convItems >= 1 && reload.heroHidden === true, JSON.stringify(reload));
  check('对话中刷新首帧不闪欢迎界面', reload.sawVisibleHero === false, JSON.stringify({ sawVisibleHero: reload.sawVisibleHero }));
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: bootProbe.identifier });

  // ---- 7. 新建对话 ----
  await evaluate(`document.getElementById('new-chat-btn').click()`);
  await sleep(500);
  const afterNew = await evaluate(`({ convItems: document.querySelectorAll('#workspace-tree .conv-item').length, heroVisible: !document.getElementById('hero').classList.contains('hidden'), msgs: document.querySelectorAll('.msg').length })`);
  check('新建对话回到空态', afterNew.heroVisible === true && afterNew.msgs === 0 && afterNew.convItems === 1, JSON.stringify(afterNew));

  // ---- 7b. 欢迎界面刷新 & 临时对话刷新：都应回到欢迎界面 ----
  await send('Page.reload');
  await sleep(2500);
  const welcomeReload = await evaluate(`({
    heroVisible: !document.getElementById('hero').classList.contains('hidden'),
    msgs: document.querySelectorAll('.msg').length,
    convItems: document.querySelectorAll('#workspace-tree .conv-item').length,
  })`);
  check('欢迎界面刷新后仍停在欢迎界面（不跳到最近对话）',
    welcomeReload.heroVisible === true && welcomeReload.msgs === 0 && welcomeReload.convItems >= 1,
    JSON.stringify(welcomeReload));

  await evaluate(`document.getElementById('temp-mode-btn').click()`);
  await sleep(400);
  const tempEntered = await evaluate(`(() => {
    const ta = document.getElementById('prompt-input');
    ta.value = '临时对话内容';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    return document.documentElement.classList.contains('temp-mode');
  })()`);
  const tempGotMsg = await waitFor(() => evaluate(`document.querySelectorAll('.msg.user').length >= 1`), 60, 200);
  await send('Page.reload');
  await sleep(2500);
  const tempReload = await evaluate(`({
    heroVisible: !document.getElementById('hero').classList.contains('hidden'),
    tempMode: document.documentElement.classList.contains('temp-mode'),
    msgs: document.querySelectorAll('.msg').length,
    activeConv: !!document.querySelector('#workspace-tree .conv-item.active'),
  })`);
  check('临时对话刷新后回到欢迎界面（不恢复旧对话、非临时模式）',
    tempEntered === true && tempGotMsg === true && tempReload.heroVisible === true
      && tempReload.tempMode === false && tempReload.msgs === 0 && tempReload.activeConv === false,
    JSON.stringify({ tempEntered, tempGotMsg, ...tempReload }));

  // ---- 8. 宽内容会话 + 右侧边栏启动恢复：拖拽条不应被挤出视口 / 被标签栏盖住 ----
  await evaluate(`(() => {
    const wide = 'x'.repeat(260);
    const conv = {
      id: 'smoke-wide', title: '宽内容回归', createdAt: 1, updatedAt: Date.now(),
      messages: [
        { id: 'w1', role: 'user', content: '宽内容', createdAt: 1 },
        { id: 'w2', role: 'assistant', content: '长串：' + wide + '\\n\\n\\x60\\x60\\x60\\n' + wide + '\\n\\x60\\x60\\x60', createdAt: 2 },
      ],
    };
    const list = JSON.parse(localStorage.getItem('llama-frontend-conversations-v1') || '[]');
    list.push(conv);
    localStorage.setItem('llama-frontend-conversations-v1', JSON.stringify(list));
    return 1;
  })()`);
  await send('Page.reload');
  await sleep(3000);
  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('#workspace-tree .conv-item'))
      .find(el => (el.textContent || '').includes('宽内容回归'));
    if (row) row.click();
    return !!row;
  })()`);
  await sleep(700);
  await evaluate(`document.getElementById('side-chat-open-btn').click()`);
  await sleep(500);
  await send('Page.reload');
  await sleep(3000);
  const wideState = await evaluate(`(() => {
    const sb = document.getElementById('file-sidebar');
    const rz = document.getElementById('file-preview-resizer');
    const sbr = sb.getBoundingClientRect();
    const rzr = rz.getBoundingClientRect();
    const hit = (y) => document.elementFromPoint(rzr.left + 3, y) === rz;
    return {
      open: sb.classList.contains('open'),
      docSW: document.documentElement.scrollWidth,
      iw: innerWidth,
      sbRight: Math.round(sbr.right),
      rzInView: rzr.left >= 0 && rzr.right <= innerWidth,
      hitTop: hit(rzr.top + 12),
      hitMid: hit(rzr.top + rzr.height / 2),
      wideMsgs: document.querySelectorAll('.msg').length,
    };
  })()`);
  check('宽内容启动恢复后右侧边栏贴住视口右缘（宽内容不撑破主区域）', wideState.open && wideState.wideMsgs >= 2 && wideState.docSW === wideState.iw && Math.abs(wideState.sbRight - wideState.iw) < 1, JSON.stringify(wideState));
  check('启动恢复后拖拽条整条在视口内且可命中（含顶部标签栏区域）', wideState.rzInView === true && wideState.hitTop === true && wideState.hitMid === true, JSON.stringify(wideState));

  // ---- 9. 文件模式图标：三套风格可选、按文件类型映射、文件夹展开切换 ----
  const projectFolder = path.basename(ROOT);
  const cpFlavor = await evaluate(`document.documentElement.getAttribute('data-theme') === 'day' ? 'latte' : 'mocha'`);
  const cp = `./vendor/file-icons/catppuccin/${cpFlavor}`;
  await evaluate(`document.getElementById('workspace-files-btn').click()`);
  await sleep(1200);
  const fileRoot = await evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll('#workspace-tree .ftree-row'));
    const folder = rows.find(r => r.classList.contains('ftree-folder') && (r.querySelector('.ftree-name')?.textContent || '') === ${JSON.stringify(projectFolder)});
    const img = folder?.querySelector('.ftree-icon img');
    return { rows: rows.length, found: !!folder, src: img?.getAttribute('src') || '', loaded: !!img && img.complete && img.naturalWidth > 0 };
  })()`);
  check('文件模式列出工作区目录', fileRoot.found && fileRoot.rows >= 1, JSON.stringify(fileRoot));
  check('文件夹默认使用 Catppuccin 闭合图标并成功加载', fileRoot.src === cp + '/folder.svg' && fileRoot.loaded === true, JSON.stringify(fileRoot));

  await evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll('#workspace-tree .ftree-row'));
    const folder = rows.find(r => r.classList.contains('ftree-folder') && (r.querySelector('.ftree-name')?.textContent || '') === ${JSON.stringify(projectFolder)});
    if (folder) folder.click();
  })()`);
  await sleep(900);
  const fileRows = await evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll('#workspace-tree .ftree-row'));
    const byName = (name) => rows.find(r => (r.querySelector('.ftree-name')?.textContent || '') === name);
    const info = (row) => {
      const img = row?.querySelector('.ftree-icon img');
      return img ? { src: img.getAttribute('src') || '', loaded: img.complete && img.naturalWidth > 0 } : null;
    };
    const folderRow = byName(${JSON.stringify(projectFolder)});
    return {
      expanded: !!folderRow && folderRow.classList.contains('expanded'),
      folder: info(folderRow),
      pkg: info(byName('package.json')),
      html: info(byName('index.html')),
      styles: info(byName('styles')),
      srcDir: info(byName('src')),
    };
  })()`);
  check('展开文件夹后切换为打开态图标', fileRows.expanded === true && fileRows.folder?.src === cp + '/folder-open.svg' && fileRows.folder?.loaded === true, JSON.stringify(fileRows.folder));
  check('文件按类型映射图标（package.json / index.html）', fileRows.pkg?.src === cp + '/npm.svg' && fileRows.html?.src === cp + '/html.svg' && fileRows.pkg?.loaded === true && fileRows.html?.loaded === true, JSON.stringify({ pkg: fileRows.pkg, html: fileRows.html }));
  check('具名文件夹映射专属图标（src / styles）', fileRows.srcDir?.src === cp + '/folder-src.svg' && fileRows.styles?.src === cp + '/folder-styles.svg' && fileRows.srcDir?.loaded === true, JSON.stringify({ srcDir: fileRows.srcDir, styles: fileRows.styles }));

  async function pickIconStyle(styleId) {
    await evaluate(`(() => {
      document.getElementById('theme-menu-btn').click();
      document.querySelector('#settings-nav .settings-nav-item[data-section="theme"]').click();
      const card = document.querySelector('#settings-file-icon-grid .settings-icon-card[data-icon-style="${styleId}"]');
      if (card) card.click();
    })()`);
    await sleep(350);
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(650);
  }
  const pkgIcon = () => evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('#workspace-tree .ftree-row')).find(r => (r.querySelector('.ftree-name')?.textContent || '') === 'package.json');
    const img = row?.querySelector('.ftree-icon img');
    return { src: img?.getAttribute('src') || '', loaded: !!img && img.complete && img.naturalWidth > 0 };
  })()`);

  await pickIconStyle('material');
  const matIcon = await pkgIcon();
  check('切换 Material 风格后文件树立即重绘', matIcon.src === './vendor/file-icons/material/npm.svg' && matIcon.loaded === true, JSON.stringify(matIcon));
  await pickIconStyle('vscode');
  const vscIcon = await pkgIcon();
  check('切换 vscode-icons 风格后文件树立即重绘', vscIcon.src === './vendor/file-icons/vscode/npm.svg' && vscIcon.loaded === true, JSON.stringify(vscIcon));

  // Catppuccin 随浅色主题 day 自动切换为 Latte 风味，切回 night 恢复 Mocha
  await evaluate(`(() => {
    document.getElementById('theme-menu-btn').click();
    document.querySelector('#settings-nav .settings-nav-item[data-section="theme"]').click();
    document.querySelector('#settings-file-icon-grid .settings-icon-card[data-icon-style="catppuccin"]').click();
    document.querySelector('.settings-theme-card[data-theme-id="day"]').click();
  })()`);
  await sleep(800);
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(700);
  const latteIcon = await pkgIcon();
  check('Catppuccin 在日间主题下自动使用 Latte 图标', latteIcon.src === './vendor/file-icons/catppuccin/latte/npm.svg' && latteIcon.loaded === true, JSON.stringify(latteIcon));
  await evaluate(`(() => {
    document.getElementById('theme-menu-btn').click();
    document.querySelector('#settings-nav .settings-nav-item[data-section="theme"]').click();
    document.querySelector('.settings-theme-card[data-theme-id="night"]').click();
  })()`);
  await sleep(800);
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(700);
  const mochaIcon = await pkgIcon();
  check('切回黑夜主题后恢复 Mocha 图标', mochaIcon.src === './vendor/file-icons/catppuccin/mocha/npm.svg' && mochaIcon.loaded === true, JSON.stringify(mochaIcon));

  // ---- 10. 思考泄露兜底：<think> 段分流到"执行过程"面板，正文只留回答 ----
  await evaluate(`(() => {
    const ta = document.getElementById('prompt-input');
    ta.value = '/mock thinkleak 测试思考分流';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  await sleep(7000);
  const leak = await evaluate(`(async () => {
    const msgs = document.querySelectorAll('.msg.assistant');
    const last = msgs[msgs.length - 1];
    const bodyText = last?.querySelector('.body-text')?.textContent || '';
    const panel = last?.querySelector('.reasoning-panel');
    const panelOpenDefault = panel ? panel.open : null;
    let reasoning = '';
    if (panel) {
      // 折叠状态下正文按需延迟写入：展开后读取真实写入的思考内容
      panel.open = true;
      panel.dispatchEvent(new Event('toggle'));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      reasoning = panel.querySelector('.reasoning-body')?.textContent || '';
      panel.open = false;
    }
    return {
      bodyText,
      hasPanel: !!panel,
      panelOpen: panelOpenDefault,
      reasoning,
      secretInBody: bodyText.includes('用户问我关于工具的问题') || bodyText.includes('<think>') || bodyText.includes('</think>'),
      secretInReasoning: reasoning.includes('用户问我关于工具的问题'),
      hasAnswer: bodyText.includes('这是剥离思考后的正式回答'),
    };
  })()`);
  check('/mock thinkleak：正文不泄露思考文本与 <think> 标签', leak.secretInBody === false && leak.hasAnswer === true, JSON.stringify({ bodyText: leak.bodyText, secretInBody: leak.secretInBody }));
  check('/mock thinkleak：思考内容进入默认折叠的执行过程面板', leak.hasPanel === true && leak.panelOpen === false && leak.secretInReasoning === true, JSON.stringify({ hasPanel: leak.hasPanel, panelOpen: leak.panelOpen, secretInReasoning: leak.secretInReasoning }));

  // ---- 11. 伙伴表情：后端 buddy_expression 事件 → 切换表情并持久化 ----
  await evaluate(`document.getElementById('sidebar-tab-buddy').click()`);
  await sleep(300);
  await evaluate(`(() => {
    const ta = document.getElementById('prompt-input');
    ta.value = '/mock buddy 切个表情';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  await sleep(7000);
  const buddy = await evaluate(`(() => {
    const msgs = document.querySelectorAll('.msg.assistant');
    const last = msgs[msgs.length - 1];
    return {
      active: document.querySelector('#buddy-picker .buddy-picker-btn.active')?.dataset.exprId || '',
      caption: document.getElementById('buddy-caption')?.textContent || '',
      stored: localStorage.getItem('llama-frontend-buddy-expression-v1') || '',
      answer: last?.querySelector('.body-text')?.textContent || '',
    };
  })()`);
  check('/mock buddy：buddy_expression 事件把伙伴表情切到 wink 并持久化', buddy.active === 'wink' && buddy.stored === 'wink' && buddy.caption.includes('眨眼'), JSON.stringify(buddy));
  check('/mock buddy：回答正文正常渲染', buddy.answer.includes('已切换伙伴表情'), buddy.answer);

  // ---- 12. ask_user：模型提问卡片（SSE ask_user 事件 → 选项/补充 → POST 回传 → 续写） ----
  const sendPrompt = (text) => evaluate(`(() => {
    const ta = document.getElementById('prompt-input');
    ta.value = ${JSON.stringify(text)};
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  await sendPrompt('/mock ask 让我选一下');
  const askAppeared = await waitFor(() => evaluate(`!!document.querySelector('#ask-dock:not(.hidden) .ask-card')`), 60, 200);
  check('/mock ask：提问卡片出现在输入框上方停靠区', askAppeared === true);
  const askCard = await evaluate(`(() => {
    const dock = document.getElementById('ask-dock');
    const card = dock.querySelector('.ask-card');
    return {
      chip: card?.querySelector('.ask-chip')?.textContent || '',
      question: card?.querySelector('.ask-question')?.textContent || '',
      options: [...(card?.querySelectorAll('.ask-option') || [])].map(el => el.querySelector('.ask-option-label')?.textContent || ''),
      pager: card?.querySelector('.ask-page-label')?.textContent || '',
      selected: card?.querySelectorAll('.ask-option.selected').length ?? -1,
      close: !!card?.querySelector('.ask-close'),
    };
  })()`);
  check('/mock ask：卡片展示第 1 题、选项与分页器',
    askCard.chip === '方案' && askCard.question.includes('你想用哪种方案继续') && askCard.options.length === 2 && askCard.pager === '1/2' && askCard.selected === 0 && askCard.close,
    JSON.stringify(askCard));

  // 点第 1 个选项，再按 Enter 进入第 2 题
  const picked = await evaluate(`(() => {
    const card = document.querySelector('#ask-dock .ask-card');
    card.querySelectorAll('.ask-option')[0].click();
    const after = card.querySelectorAll('.ask-option.selected').length;
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    return after;
  })()`);
  await sleep(300);
  const askPage2 = await evaluate(`(() => {
    const card = document.querySelector('#ask-dock .ask-card');
    return {
      chip: card?.querySelector('.ask-chip')?.textContent || '',
      question: card?.querySelector('.ask-question')?.textContent || '',
      pager: card?.querySelector('.ask-page-label')?.textContent || '',
      multiMarks: card?.querySelectorAll('.ask-option-mark.multi').length ?? -1,
      selected: card?.querySelectorAll('.ask-option.selected').length ?? -1,
    };
  })()`);
  check('/mock ask：选中第 1 题选项后进入第 2 题（多选）',
    picked === 1 && askPage2.chip === '能力' && askPage2.question.includes('需要同时支持哪些能力') && askPage2.pager === '2/2' && askPage2.multiMarks === 2 && askPage2.selected === 0,
    JSON.stringify({ picked, ...askPage2 }));

  // 第 2 题多选两个选项 + 输入「其他补充」，再点发送提交
  await evaluate(`(() => {
    const card = document.querySelector('#ask-dock .ask-card');
    const opts = card.querySelectorAll('.ask-option');
    opts[0].click();
    opts[1].click();
    const input = card.querySelector('.ask-other-input');
    input.value = '需要实时日志';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    card.querySelector('.ask-send').click();
  })()`);
  const askSettled = await waitFor(() => evaluate(`(() => {
    const last = document.querySelector('.msg.assistant:last-child');
    const text = last?.querySelector('.body-text')?.textContent || '';
    return !!last?.querySelector('.ask-record') && text.includes('已收到你的回答') && text.includes('继续生成后续正文');
  })()`), 100, 250);
  const askDone = await evaluate(`(() => {
    const dock = document.getElementById('ask-dock');
    const last = document.querySelector('.msg.assistant:last-child');
    const record = last?.querySelector('.ask-record');
    const raw = JSON.parse(localStorage.getItem('llama-frontend-conversations-v1') || '[]');
    const storedAsk = raw
      .flatMap(c => (c.messages || []).flatMap(m => Array.isArray(m.asks) ? m.asks : []))
      .filter(a => a && a.status === 'answered')
      .pop() || null;
    return {
      dockHidden: dock.classList.contains('hidden'),
      dockEmpty: dock.children.length === 0,
      status: record?.querySelector('.ask-record-status')?.textContent || '',
      answers: [...(record?.querySelectorAll('.ask-record-a') || [])].map(el => el.textContent),
      bodyText: last?.querySelector('.body-text')?.textContent || '',
      storedStatus: storedAsk?.status || '',
      storedAnswers: storedAsk?.answers || null,
    };
  })()`);
  check('/mock ask：提交后卡片收起并生成已回答记录',
    askSettled === true && askDone.dockHidden && askDone.dockEmpty && askDone.status === '已回答'
      && askDone.answers[0] === '方案 A（推荐）' && askDone.answers[1] === '多选、其他补充；补充：需要实时日志'
      && askDone.storedStatus === 'answered' && Array.isArray(askDone.storedAnswers) && askDone.storedAnswers.length === 2,
    JSON.stringify(askDone));
  check('/mock ask：答案回传后端后模型续写正文并带上所选内容',
    askDone.bodyText.includes('已收到你的回答') && askDone.bodyText.includes('方案 A（推荐）') && askDone.bodyText.includes('需要实时日志'),
    askDone.bodyText);

  // 再触发一次，用关闭按钮取消：记录「已取消」，模型收到取消并继续正文
  await sendPrompt('/mock ask 这次取消');
  const askAgain = await waitFor(() => evaluate(`!!document.querySelector('#ask-dock:not(.hidden) .ask-card')`), 60, 200);
  check('/mock ask：再次提问卡片出现', askAgain === true);
  if (askAgain) {
    await evaluate(`document.querySelector('#ask-dock .ask-close').click()`);
  }
  const cancelSettled = await waitFor(() => evaluate(`(() => {
    const last = document.querySelector('.msg.assistant:last-child');
    const text = last?.querySelector('.body-text')?.textContent || '';
    return !!last?.querySelector('.ask-record') && text.includes('提问已取消') && text.includes('继续生成后续正文');
  })()`), 100, 250);
  const askCancelled = await evaluate(`(() => {
    const last = document.querySelector('.msg.assistant:last-child');
    return {
      dockHidden: document.getElementById('ask-dock').classList.contains('hidden'),
      status: last?.querySelector('.ask-record-status')?.textContent || '',
      bodyText: last?.querySelector('.body-text')?.textContent || '',
    };
  })()`);
  check('/mock ask：点关闭取消提问并通知后端',
    askAgain === true && cancelSettled === true && askCancelled.dockHidden && askCancelled.status === '已取消'
      && askCancelled.bodyText.includes('提问已取消') && askCancelled.bodyText.includes('user_cancelled'),
    JSON.stringify(askCancelled));

  // ---- 13. 编辑重试：用户消息时间戳重新计算并同步落盘 ----
  const beforeEdit = await evaluate(`(() => {
    const users = document.querySelectorAll('.msg.user');
    return { time: users[users.length - 1]?.querySelector('.msg-time')?.textContent || '' };
  })()`);
  // 时间戳精度到秒，等跨过秒边界再编辑，避免同秒内完成导致的 flaky
  await sleep(1100);
  await evaluate(`(() => {
    const users = document.querySelectorAll('.msg.user');
    const last = users[users.length - 1];
    last.querySelector('.msg-action-btn[title="编辑这条输入"]').click();
    const ta = document.querySelector('.msg-editor-input');
    ta.value = '/mock normal 编辑后的时间测试';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.msg-editor-confirm').click();
  })()`);
  const edited = await waitFor(() => evaluate(`(() => {
    const users = document.querySelectorAll('.msg.user');
    const last = users[users.length - 1];
    const msgs = document.querySelectorAll('.msg.assistant');
    const assistantText = msgs[msgs.length - 1]?.querySelector('.body-text')?.textContent || '';
    return (last?.querySelector('.body-text')?.textContent || '').includes('编辑后的时间测试')
      && assistantText.includes('mock 服务')
      && document.getElementById('stop-btn').classList.contains('hidden');
  })()`), 100, 250);
  const afterEdit = await evaluate(`(() => {
    const users = document.querySelectorAll('.msg.user');
    const last = users[users.length - 1];
    const raw = JSON.parse(localStorage.getItem('llama-frontend-conversations-v1') || '[]');
    const stored = raw.flatMap(c => c.messages || []).filter(m => m.role === 'user' && m.content === '/mock normal 编辑后的时间测试').pop();
    return {
      time: last?.querySelector('.msg-time')?.textContent || '',
      storedTime: stored?.time || '',
    };
  })()`);
  check('编辑重试后时间戳重新计算并落盘',
    edited === true && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 星期[日一二三四五六]$/.test(afterEdit.time)
      && afterEdit.time !== beforeEdit.time && afterEdit.time === afterEdit.storedTime,
    JSON.stringify({ before: beforeEdit.time, after: afterEdit.time, stored: afterEdit.storedTime }));

  // ---- 14. 假工具调用：正文仿写 ⚙️ 标记但无真实工具日志，主界面不显示工具标签 ----
  await evaluate(`(() => {
    const ta = document.getElementById('prompt-input');
    ta.value = '/mock faketool 写一首同名诗';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  await waitFor(() => evaluate(`(() => {
    const last = document.querySelector('.msg.assistant:last-child');
    return (last?.querySelector('.body-text')?.textContent || '').includes('假如生活欺骗了你')
      && document.getElementById('stop-btn').classList.contains('hidden');
  })()`), 80, 250);
  const fakeTool = await evaluate(`(() => {
    const msgs = document.querySelectorAll('.msg.assistant');
    const last = msgs[msgs.length - 1];
    const body = last?.querySelector('.body-text');
    return {
      hintCount: body?.querySelectorAll('.tool-inline-hint').length ?? -1,
      hasGear: (body?.textContent || '').includes('⚙️'),
      hasPoem: (body?.textContent || '').includes('假如生活欺骗了你'),
      hasWriteFileLabel: (body?.textContent || '').includes('write_file'),
    };
  })()`);
  check('假工具调用不在主界面显示工具标签（无 ⚙️ 条目，正文正常）',
    fakeTool.hintCount === 0 && fakeTool.hasGear === false && fakeTool.hasPoem === true && fakeTool.hasWriteFileLabel === false,
    JSON.stringify(fakeTool));

  // ---- 15. 性能监控：任务管理器风格生成速度曲线 ----
  await evaluate(`(async () => {
    const files = await import('/src/sidebar/files.js');
    files.setFilePreviewOpen(true);
    document.getElementById('sidebar-tab-perf').click();
  })()`);
  await sleep(1800);
  const tmLive = await evaluate(`(() => {
    const card = document.getElementById('perf-tm-card');
    const cv = document.getElementById('perf-tm-canvas');
    const grid = document.getElementById('perf-grid');
    const ctxCard = document.getElementById('perf-ctx-card');
    return {
      exists: !!card,
      // 面板顺序：生成速度曲线 → 上下文用量 → 动态指标网格
      outsideGrid: !!card && card.parentElement.id === 'perf-panel'
        && card.nextElementSibling === ctxCard && !!ctxCard && ctxCard.nextElementSibling === grid,
      tabOpen: !document.getElementById('file-sidebar-content-perf').classList.contains('hidden'),
      canvasW: cv ? cv.width : 0,
      cur: document.getElementById('perf-tm-cur')?.textContent || '',
    };
  })()`);
  check('生成速度曲线卡下方紧接上下文用量卡、再下方是 perf-grid，且打开性能标签即开始采集',
    tmLive.exists && tmLive.outsideGrid && tmLive.tabOpen && tmLive.canvasW > 0 && tmLive.cur !== '—',
    JSON.stringify(tmLive));

  const ctxGlass = await evaluate(`(async () => {
    const m = await import('/src/sidebar/perf.js');
    m.renderPerfExtras();
    const card = document.getElementById('perf-ctx-card');
    const segs = card.querySelectorAll('.ctx-tube-seg').length;
    const liquid = document.getElementById('perf-ctx-liquid');
    const h1 = parseFloat(liquid.style.height) || 0;
    const lightBefore = card.classList.contains('is-light');
    document.documentElement.style.setProperty('--text-1', '#1B2230');
    m.renderPerfExtras();
    const lightOn = card.classList.contains('is-light');
    const capColorInLight = getComputedStyle(card.querySelector('.perf-ctx-ring-cap')).color;
    document.documentElement.style.removeProperty('--text-1');
    m.renderPerfExtras();
    const lightAfter = card.classList.contains('is-light');
    return { segs, h1, lightBefore, lightOn, lightAfter, capColorInLight, ringVal: document.getElementById('perf-ctx-ring-value').textContent };
  })()`);
  check('上下文玻璃管圆环与内孔液体正常渲染，浅底主题自动切换 is-light 样式',
    ctxGlass.segs >= 7 && ctxGlass.h1 > 0 && ctxGlass.lightBefore === false && ctxGlass.lightOn === true && ctxGlass.lightAfter === false && ctxGlass.ringVal.endsWith('%'),
    JSON.stringify(ctxGlass));

  const tmSynth = await evaluate(`(async () => {
    const m = await import('/src/sidebar/perf.js');
    m.stopPerfPolling(); // 停掉后台轮询与定时重绘，保证下面的合成序列结果确定
    m.resetPerfTmSamples();
    const now = Date.now() / 1000;
    // 60 个样本：tps 从 10 递增到 69（步长 1），便于精确核对当前/峰值/平均
    const data = [];
    for (let i = 0; i < 60; i++) {
      data.push({ t: now - (59 - i), busy: 1, slots: 1, tps: 10 + i, gen_total: i * 10, gpu_used: 7000, gpu_total: 8151 });
    }
    m.renderPerfData(data);
    await new Promise(r => setTimeout(r, 120));
    const cur = document.getElementById('perf-tm-cur').textContent;
    const peak = document.getElementById('perf-tm-peak').textContent;
    const avg = document.getElementById('perf-tm-avg').textContent;
    const cv = document.getElementById('perf-tm-canvas');
    const ctx = cv.getContext('2d');
    const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let painted = 0;
    let bluePx = 0;
    let greenPx = 0;
    let yellowPx = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] === 0) continue;
      painted++;
      const r = px[i], g = px[i + 1], b = px[i + 2];
      if (b > 180 && r < 80) bluePx++;
      if (g > 165 && r < 90 && b < 130) greenPx++;
      if (r > 200 && g > 180 && b < 120) yellowPx++;
    }

    // 悬停十字准星：移到图表中央应出现 tooltip
    const wrap = document.getElementById('perf-tm-chart-wrap');
    const rect = wrap.getBoundingClientRect();
    cv.dispatchEvent(new MouseEvent('mousemove', { clientX: rect.left + rect.width * 0.5, clientY: rect.top + rect.height * 0.5, bubbles: true }));
    const tipVisible = !document.getElementById('perf-tm-tooltip').classList.contains('hidden');
    const tipText = document.getElementById('perf-tm-tooltip').textContent;
    cv.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    const tipHiddenAfterLeave = document.getElementById('perf-tm-tooltip').classList.contains('hidden');

    // 点击固定十字准星：鼠标离开后仍保留；再次点击同一位置取消固定
    const pinX = rect.left + rect.width * 0.5;
    const pinY = rect.top + rect.height * 0.5;
    cv.dispatchEvent(new MouseEvent('mousemove', { clientX: pinX, clientY: pinY, bubbles: true }));
    cv.dispatchEvent(new MouseEvent('click', { clientX: pinX, clientY: pinY, bubbles: true }));
    cv.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    const pinVisible = !document.getElementById('perf-tm-tooltip').classList.contains('hidden');
    const pinText = document.getElementById('perf-tm-tooltip').textContent;
    cv.dispatchEvent(new MouseEvent('click', { clientX: pinX, clientY: pinY, bubbles: true }));
    const pinCleared = document.getElementById('perf-tm-tooltip').classList.contains('hidden');

    // 切换 30 秒窗口
    document.querySelector('.perf-tm-range-btn[data-tm-window="30"]').click();
    const active30 = document.querySelector('.perf-tm-range-btn[data-tm-window="30"]').classList.contains('active')
      && m.perfState.tmWindowSec === 30;
    document.querySelector('.perf-tm-range-btn[data-tm-window="60"]').click();

    // 上轮解码速度：优先 predicted_per_second，缺失时用 predicted_n / predicted_ms
    m.perfCaptureTimings({ prompt_ms: 500, predicted_n: 150, predicted_ms: 3000 });
    const lastFallback = document.getElementById('perf-tm-last').textContent;
    m.perfCaptureTimings({ prompt_ms: 500, predicted_ms: 3000, predicted_per_second: 62.5 });
    const lastDirect = document.getElementById('perf-tm-last').textContent;

    // 空闲（全 0 序列）时不画贴底蓝线和亮点
    const idleData = [];
    for (let i = 0; i < 60; i++) {
      idleData.push({ t: now - (59 - i), busy: 0, slots: 1, tps: 0, gen_total: 0, gpu_used: 7000, gpu_total: 8151 });
    }
    m.renderPerfData(idleData);
    m.drawPerfTmChart();
    const idlePx = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let blueStrokePx = 0;
    for (let i = 0; i < idlePx.length; i += 4) {
      if (idlePx[i + 3] > 100 && idlePx[i + 2] > 180 && idlePx[i + 1] > 140 && idlePx[i] < 100) blueStrokePx++;
    }
    const idleCur = document.getElementById('perf-tm-cur').textContent;

    // 非零 <-> 零点连线与面积闭合验证：两段波峰中间夹一段全 0 空闲区
    m.resetPerfTmSamples();
    const nowW = Date.now() / 1000;
    const waveData = [];
    for (let i = 80; i >= 0; i--) {
      const age = i * 0.5; // 40s 前 ~ 现在
      let v = 0;
      if (age >= 20 && age <= 30) v = 50;
      else if (age >= 4 && age <= 12) v = 60;
      waveData.push({ t: nowW - age, busy: v > 0 ? 1 : 0, slots: 1, tps: v, gen_total: 100, gpu_used: 7000, gpu_total: 8151 });
    }
    m.renderPerfData(waveData);
    const drawNow = Date.now() / 1000;
    m.drawPerfTmChart();
    const cssW = wrap.clientWidth, cssH = wrap.clientHeight;
    const dprX = cv.width / cssW, dprY = cv.height / cssH;
    const leftPx = 44 * dprX, rightPx = (cssW - 12) * dprX, bottomPx = (cssH - 26) * dprY, topPx = 16 * dprY;
    const win = m.perfState.tmWindowSec;
    const alphaAt = (age, v) => {
      const yMaxNow = m.perfState.tmScaleMax;
      const xCss = leftPx + (((drawNow - age) - (drawNow - win)) / win) * (rightPx - leftPx);
      const yCss = bottomPx - (Math.min(yMaxNow, Math.max(0, v)) / yMaxNow) * (bottomPx - topPx);
      return ctx.getImageData(Math.round(xCss), Math.round(yCss), 1, 1).data[3];
    };
    const fallSlopeAlpha = alphaAt(19.75, 25);   // 非零(20s前,50) -> 零(19.5s前,0) 中点
    const riseSlopeAlpha = alphaAt(12.25, 30);   // 零(12.5s前,0) -> 非零(12s前,60) 中点
    const idleBaseAlpha1 = alphaAt(15.5, 1.2);   // 全 0 区间内部靠近横轴处
    const idleBaseAlpha2 = alphaAt(16.5, 2.5);
    const areaClosedAlpha = alphaAt(19.6, 3);    // 回落斜坡下方与横轴围成的面积内部

    // 左边界窗外多个高低交替采样点不得挤压堆叠在同一竖线上
    m.resetPerfTmSamples();
    const tNowEdge = Date.now() / 1000;
    const winW = m.perfState.tmWindowSec;
    const edgeData = [];
    let idx = 0;
    for (let age = winW + 3; age >= 0; age -= 0.25, idx++) {
      const v = age > winW ? (idx % 2 === 0 ? 78 : 4) : 22;
      edgeData.push({ t: tNowEdge - age, busy: 1, slots: 1, tps: v, gen_total: 1, gpu_used: 7000, gpu_total: 8151 });
    }
    m.renderPerfData(edgeData);
    m.drawPerfTmChart();
    const colX = Math.round((44 + 2.2) * dprX);
    const yStartPx = Math.max(0, Math.round(topPx));
    const yEndPx = Math.min(cv.height, Math.round(bottomPx) + 1);
    const colPx = ctx.getImageData(colX, 0, 1, cv.height).data;
    let minY = Infinity, maxY = -1;
    for (let y = yStartPx; y < yEndPx; y++) {
      // alpha > 150 只匹配不透明折线描边，排除低透明面积填充（alpha 约 13~68）
      if (colPx[y * 4 + 3] > 150) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const edgeSpanCss = maxY >= 0 ? (maxY - minY) / dprY : 0;

    // 短空档桥接：age 30~26 之间 4s 没有采样点（模拟轮询抖动/单次超时），中间应有桥接线和连续面积
    m.resetPerfTmSamples();
    const nowB = Date.now() / 1000;
    const bridgeData = [];
    for (let age = 50; age >= 30; age -= 0.5) bridgeData.push({ t: nowB - age, busy: 1, slots: 1, tps: 40, gen_total: 1, gpu_used: 7000, gpu_total: 8151 });
    for (let age = 26; age >= 0; age -= 0.5) bridgeData.push({ t: nowB - age, busy: 1, slots: 1, tps: 40, gen_total: 1, gpu_used: 7000, gpu_total: 8151 });
    m.renderPerfData(bridgeData);
    m.drawPerfTmChart();
    const bridgeAreaAlpha = alphaAt(28, 14);
    // 细线描边宽度 2.2px，取中点周围 9x9 邻域最大 alpha 避免抗锯齿亚像素偏差（断开处此处应为 0）
    const bxCss = leftPx + (((drawNow - 28) - (drawNow - win)) / win) * (rightPx - leftPx);
    const byCss = bottomPx - (40 / m.perfState.tmScaleMax) * (bottomPx - topPx);
    const patchSize = Math.max(5, Math.round(9 * dprX));
    const patch = ctx.getImageData(Math.round(bxCss) - Math.floor(patchSize / 2), Math.round(byCss) - Math.floor(patchSize / 2), patchSize, patchSize).data;
    let bridgeLineAlpha = 0;
    for (let i = 3; i < patch.length; i += 4) if (patch[i] > bridgeLineAlpha) bridgeLineAlpha = patch[i];

    // 大空档断开：age 55~40 与 age 10~0 之间空档 30s（浏览器后台节流/休眠），不得连线也不得填充假斜坡
    m.resetPerfTmSamples();
    const nowGap = Date.now() / 1000;
    const gapData = [];
    for (let age = 55; age >= 40; age -= 0.5) gapData.push({ t: nowGap - age, busy: 1, slots: 1, tps: 40, gen_total: 1, gpu_used: 7000, gpu_total: 8151 });
    for (let age = 10; age >= 0; age -= 0.5) gapData.push({ t: nowGap - age, busy: 1, slots: 1, tps: 40, gen_total: 1, gpu_used: 7000, gpu_total: 8151 });
    m.renderPerfData(gapData);
    m.drawPerfTmChart();
    const gapDrawNow = Date.now() / 1000;
    const gxCss = leftPx + (((gapDrawNow - 25) - (gapDrawNow - win)) / win) * (rightPx - leftPx);
    const gyCss = bottomPx - (40 / m.perfState.tmScaleMax) * (bottomPx - topPx);
    const gapPatch = ctx.getImageData(Math.round(gxCss) - Math.floor(patchSize / 2), Math.round(gyCss) - Math.floor(patchSize / 2), patchSize, patchSize).data;
    let gapLineAlpha = 0;
    for (let i = 3; i < gapPatch.length; i += 4) if (gapPatch[i] > gapLineAlpha) gapLineAlpha = gapPatch[i];
    const gapAreaAlpha = alphaAt(25, 14);
    // 断开后每一段自身的面积仍必须闭合到横轴：取两侧段内曲线下方的填充像素
    const gapSegAreaAlpha1 = alphaAt(48, 14);
    const gapSegAreaAlpha2 = alphaAt(5, 14);
    // 段尾/段首与横轴斜向衔接（任务管理器式斜降/斜升），而非垂直切落
    const gapSlopeTailAlpha = alphaAt(39.75, 10);
    const gapSlopeHeadAlpha = alphaAt(10.25, 10);

    // 窗外陈旧非零点 + 窗口内全 0：不得用旧值在左边界插值出假斜坡（当前/平均/峰值全 0 时画布应无线条）
    m.resetPerfTmSamples();
    const nowStale = Date.now() / 1000;
    const staleData = [{ t: nowStale - 70, busy: 1, slots: 1, tps: 40, gen_total: 1, gpu_used: 7000, gpu_total: 8151 }];
    for (let age = 50; age >= 0; age -= 0.5) staleData.push({ t: nowStale - age, busy: 0, slots: 1, tps: 0, gen_total: 1, gpu_used: 7000, gpu_total: 8151 });
    m.renderPerfData(staleData);
    m.drawPerfTmChart();
    const stalePx = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let staleBluePx = 0;
    for (let i = 0; i < stalePx.length; i += 4) {
      if (stalePx[i + 3] > 100 && stalePx[i + 2] > 180 && stalePx[i + 1] > 140 && stalePx[i] < 100) staleBluePx++;
    }
    const staleCur = document.getElementById('perf-tm-cur').textContent;
    const stalePeak = document.getElementById('perf-tm-peak').textContent;

    // 后台轻量采样：切到别的侧栏标签（全量轮询停、后台 TPS 采样仍在推进 perfState.latest）
    document.getElementById('sidebar-tab-buddy').click();
    await new Promise(r => setTimeout(r, 120));
    const fullStoppedInBg = m.perfState.running === false;
    const tBeforeBg = m.perfState.latest ? m.perfState.latest.t : 0;
    await new Promise(r => setTimeout(r, 1400));
    const tAfterBg = m.perfState.latest ? m.perfState.latest.t : 0;
    document.getElementById('sidebar-tab-perf').click();

    return { cur, peak, avg, painted, bluePx, greenPx, yellowPx, tipVisible, tipText, tipHiddenAfterLeave, pinVisible, pinText, pinCleared, active30, lastFallback, lastDirect, idleCur, blueStrokePx,
      fallSlopeAlpha, riseSlopeAlpha, idleBaseAlpha1, idleBaseAlpha2, areaClosedAlpha, edgeSpanCss,
      bridgeLineAlpha, bridgeAreaAlpha, gapLineAlpha, gapAreaAlpha, gapSegAreaAlpha1, gapSegAreaAlpha2, gapSlopeTailAlpha, gapSlopeHeadAlpha, staleBluePx, staleCur, stalePeak,
      fullStoppedInBg, bgAdvanced: tAfterBg > tBeforeBg };
  })()`);
  check('曲线当前/峰值/平均值正确且画布有实际像素绘制',
    tmSynth.cur === '69.0' && tmSynth.peak === '69.0' && Number(tmSynth.avg) > 30 && tmSynth.painted > 500,
    JSON.stringify(tmSynth));
  check('速率色带生效：曲线同时呈现低速蓝、中速绿、高速黄色段',
    tmSynth.bluePx > 20 && tmSynth.greenPx > 20 && tmSynth.yellowPx > 20,
    JSON.stringify({ bluePx: tmSynth.bluePx, greenPx: tmSynth.greenPx, yellowPx: tmSynth.yellowPx }));
  check('空闲（tps 全为 0）时不绘制贴底蓝线与右端亮点',
    tmSynth.idleCur === '0.0' && tmSynth.blueStrokePx === 0,
    JSON.stringify({ idleCur: tmSynth.idleCur, blueStrokePx: tmSynth.blueStrokePx }));
  check('非零点与相邻零点有连线使面积闭合到横轴，同时零点之间不画贴底蓝线',
    tmSynth.fallSlopeAlpha > 120 && tmSynth.riseSlopeAlpha > 120
      && tmSynth.idleBaseAlpha1 === 0 && tmSynth.idleBaseAlpha2 === 0
      && tmSynth.areaClosedAlpha > 0,
    JSON.stringify({ fall: tmSynth.fallSlopeAlpha, rise: tmSynth.riseSlopeAlpha, idleBase: [tmSynth.idleBaseAlpha1, tmSynth.idleBaseAlpha2], area: tmSynth.areaClosedAlpha }));
  check('曲线滚动至左边界时窗外采样点不堆叠成竖条',
    tmSynth.edgeSpanCss > 0 && tmSynth.edgeSpanCss < 25,
    JSON.stringify({ edgeSpanCss: tmSynth.edgeSpanCss }));
  check('短空档（≤5s）画桥接线并连续闭合面积，不再形成垂直断层',
    tmSynth.bridgeLineAlpha > 150 && tmSynth.bridgeAreaAlpha > 5,
    JSON.stringify({ bridgeLineAlpha: tmSynth.bridgeLineAlpha, bridgeAreaAlpha: tmSynth.bridgeAreaAlpha }));
  check('大空档（>5s，如后台节流/休眠）直接断开，不连线也不填充假斜坡，但两侧每段面积仍闭合到横轴',
    tmSynth.gapLineAlpha === 0 && tmSynth.gapAreaAlpha === 0
      && tmSynth.gapSegAreaAlpha1 > 5 && tmSynth.gapSegAreaAlpha2 > 5,
    JSON.stringify({ gapLineAlpha: tmSynth.gapLineAlpha, gapAreaAlpha: tmSynth.gapAreaAlpha, segArea: [tmSynth.gapSegAreaAlpha1, tmSynth.gapSegAreaAlpha2] }));
  check('段尾/段首与横轴斜向衔接（任务管理器式斜降/斜升），不是垂直切落',
    tmSynth.gapSlopeTailAlpha > 5 && tmSynth.gapSlopeHeadAlpha > 5,
    JSON.stringify({ tail: tmSynth.gapSlopeTailAlpha, head: tmSynth.gapSlopeHeadAlpha }));
  check('窗外陈旧非零点不会在左边界插值出假斜坡（窗口内全 0 时画布无线条且统计为 0）',
    tmSynth.staleBluePx === 0 && tmSynth.staleCur === '0.0' && tmSynth.stalePeak === '0.0',
    JSON.stringify({ staleBluePx: tmSynth.staleBluePx, staleCur: tmSynth.staleCur, stalePeak: tmSynth.stalePeak }));
  check('离开性能标签后停止全量轮询但后台轻量采集仍持续推进 TPS 数据',
    tmSynth.fullStoppedInBg && tmSynth.bgAdvanced,
    JSON.stringify({ fullStoppedInBg: tmSynth.fullStoppedInBg, bgAdvanced: tmSynth.bgAdvanced }));
  check('曲线悬停显示十字准星读数、离开隐藏，30秒窗口可切换',
    tmSynth.tipVisible && tmSynth.tipText.includes('tok/s') && tmSynth.tipHiddenAfterLeave && tmSynth.active30,
    JSON.stringify({ tip: tmSynth.tipText, active30: tmSynth.active30 }));
  check('点击固定十字准星：鼠标离开后仍显示固定读数，再次点击同一点取消',
    tmSynth.pinVisible && tmSynth.pinText.includes('已固定') && tmSynth.pinText.includes('tok/s') && tmSynth.pinCleared,
    JSON.stringify({ pinVisible: tmSynth.pinVisible, pinText: tmSynth.pinText, pinCleared: tmSynth.pinCleared }));
  check('上轮解码速度同时兼容 predicted_per_second 与 predicted_n/predicted_ms 折算',
    tmSynth.lastFallback === '50.0' && tmSynth.lastDirect === '62.5',
    JSON.stringify({ fallback: tmSynth.lastFallback, direct: tmSynth.lastDirect }));

  // ---- 模型不支持图片：发送前提示并拦截（不发送、不产生上游报错）----
  const visionHealth = await (await fetch(PAGE_URL + 'health')).json();
  check('mock 网关 /health 上报模型图片能力 vision', visionHealth.vision === true, JSON.stringify({ vision: visionHealth.vision }));
  await fetch(PAGE_URL + 'mock/vision', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vision: false }) });
  // 贴一张 1x1 PNG 到输入框并输入文字（直接走 addComposerImages，等同粘贴/拖入）
  await evaluate(`(async () => {
    const bin = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], 'tiny.png', { type: 'image/png' });
    const images = await import('/src/chat/images.js');
    await images.addComposerImages([file]);
    const ta = document.getElementById('prompt-input');
    ta.value = '带图消息';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return 1;
  })()`);
  // 等待连接轮询（5s）拿到 vision:false 并刷新提示
  const visionWarnShown = await waitFor(async () => evaluate(`(() => {
    const w = document.getElementById('composer-vision-warning');
    return !!w && !w.classList.contains('hidden');
  })()`), 60, 250);
  const beforeSend = await evaluate(`document.querySelectorAll('.msg.user').length`);
  const visionBlocked = await evaluate(`(() => {
    const ta = document.getElementById('prompt-input');
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const w = document.getElementById('composer-vision-warning');
    return {
      warnVisible: !w.classList.contains('hidden'),
      warnText: w.textContent,
      pulsing: w.classList.contains('pulse'),
      unsupported: document.getElementById('composer-images').classList.contains('unsupported'),
      thumbs: document.querySelectorAll('#composer-images .image-thumb').length,
      inputValue: ta.value
    };
  })()`);
  await sleep(700);
  const afterBlocked = await evaluate(`({ userMsgs: document.querySelectorAll('.msg.user').length, generating: !document.getElementById('stop-btn').classList.contains('hidden') })`);
  check('模型不支持图片时贴图即显示发送前提示并标红缩略图',
    visionWarnShown && visionBlocked.warnVisible && visionBlocked.warnText.includes('不支持图片') && visionBlocked.unsupported && visionBlocked.thumbs === 1,
    JSON.stringify(visionBlocked));
  check('模型不支持图片时按回车被拦截：不发送、不进入生成、输入保留',
    visionBlocked.pulsing && afterBlocked.userMsgs === beforeSend && !afterBlocked.generating && visionBlocked.inputValue === '带图消息',
    JSON.stringify({ beforeSend, ...afterBlocked, inputValue: visionBlocked.inputValue }));
  // 恢复模型支持图片后提示消失，同一消息可正常发送
  await fetch(PAGE_URL + 'mock/vision', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vision: true }) });
  const visionWarnHidden = await waitFor(async () => evaluate(`(() => {
    const w = document.getElementById('composer-vision-warning');
    return !!w && w.classList.contains('hidden') && !document.getElementById('composer-images').classList.contains('unsupported');
  })()`), 60, 250);
  check('模型恢复支持图片后发送前提示自动消失', visionWarnHidden === true);
  await evaluate(`(() => {
    document.getElementById('prompt-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  const sentWithImage = await waitFor(async () => evaluate(`document.querySelectorAll('.msg.user').length === ${beforeSend + 1} && document.querySelectorAll('#composer-images .image-thumb').length === 0`), 40, 250);
  const repliedWithImage = await waitFor(async () => evaluate(`(() => {
    const msgs = document.querySelectorAll('.msg.assistant');
    const last = msgs[msgs.length - 1];
    return !!last && last.textContent.trim().length > 0 && document.getElementById('stop-btn').classList.contains('hidden');
  })()`), 160, 250);
  check('模型支持图片后同一消息可正常发送并收到回答', sentWithImage && repliedWithImage, JSON.stringify({ sentWithImage, repliedWithImage }));

  await evaluate(`(async () => {
    const files = await import('/src/sidebar/files.js');
    document.getElementById('sidebar-tab-file').click();
    files.setFilePreviewOpen(false);
  })()`);

  // ---- 滚动逻辑优化：rail 几何缓存与流式渲染避让主动滚动 ----
  const railPerf = await evaluate(`(async () => {
    const store = await import('/src/core/store.js');
    const messages = await import('/src/chat/messages.js');
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const prevActiveId = store.state.activeId;
    const N = 30;
    const conv = {
      id: '__rail_perf_test__', title: 'rail-perf-test', chatMode: 'chat', updatedAt: Date.now(),
      messages: []
    };
    for (let i = 0; i < N; i++) {
      conv.messages.push({ id: 'u' + i, role: 'user', content: '第 ' + i + ' 条测试用户消息' });
      conv.messages.push({ id: 'a' + i, role: 'assistant', content: '回答 ' + i + '：' + '内容'.repeat(30) });
    }
    store.state.conversations.push(conv);
    store.state.activeId = conv.id;
    messages.renderMessages();
    await document.fonts.ready;
    await sleep(250);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const railMod = await import('/src/sidebar/rail.js');
    const scroll = document.getElementById('chat-scroll');
    const proto = Element.prototype;
    const origRect = proto.getBoundingClientRect;
    // 在同一个同步执行回合里预热缓存并连续模拟 10 次纯滚动，排除定时器/异步尺寸变化干扰
    let rectCalls = 0;
    let activeAtEnd = '';
    let activeAtMid = '';
    proto.getBoundingClientRect = function () {
      if (this.classList && this.classList.contains('msg')) rectCalls++;
      return origRect.call(this);
    };
    try {
      railMod.updateRailMarkers(); // 预热：清掉初始 dirty 标记
      rectCalls = 0;
      for (let step = 1; step <= 10; step++) {
        scroll.scrollTop = (scroll.scrollHeight - scroll.clientHeight) * (step / 10);
        railMod.updateRailMarkers();
        if (step === 10) activeAtEnd = document.querySelector('#msg-rail-dashes .msg-dash.active')?.dataset.index;
        if (step === 5) activeAtMid = document.querySelector('#msg-rail-dashes .msg-dash.active')?.dataset.index;
      }
      scroll.scrollTop = 0;
      railMod.updateRailMarkers();
    } finally {
      proto.getBoundingClientRect = origRect;
    }
    const activeAtTop = document.querySelector('#msg-rail-dashes .msg-dash.active')?.dataset.index;

    // 恢复测试前会话
    store.state.conversations = store.state.conversations.filter(c => c.id !== conv.id);
    store.state.activeId = prevActiveId;
    messages.renderMessages();
    return { rectCalls, activeAtEnd, activeAtMid, activeAtTop };
  })()`);
  check('rail 纯滚动帧 0 次消息布局读取（几何缓存生效）且高亮定位准确',
    railPerf.rectCalls === 0 && railPerf.activeAtEnd === '29' && railPerf.activeAtTop === '0'
      && Number(railPerf.activeAtMid) > 5 && Number(railPerf.activeAtMid) < 25,
    JSON.stringify(railPerf));

  const deferResult = await evaluate(`(async () => {
    const rt = await import('/src/chat/rich-text.js');
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const host = document.getElementById('chat-scroll');
    const mk = () => { const d = document.createElement('div'); d.className = 'body-text rich-text'; host.appendChild(d); return d; };
    const c1 = mk();
    const c2 = mk();
    try {
      // 无滚动时正常渲染
      rt.scheduleRichRender(c1, '无滚动渲染测试段落', true);
      await sleep(250);
      const renderedNormally = c1.textContent.includes('无滚动渲染测试段落');

      // 模拟用户正在滚轮滚动时调用流式渲染：应暂缓；滚动停止后补渲
      host.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      rt.scheduleRichRender(c2, '滚动期间暂缓测试段落', true);
      await sleep(85);
      const deferredDuringScroll = !c2.textContent.includes('滚动期间暂缓测试段落');
      await sleep(450);
      const renderedAfterQuiet = c2.textContent.includes('滚动期间暂缓测试段落');
      return { renderedNormally, deferredDuringScroll, renderedAfterQuiet };
    } finally {
      c1.remove(); c2.remove();
    }
  })()`);
  check('流式 Markdown 在用户主动滚动时暂缓重排、滚动停止后自动补渲',
    deferResult.renderedNormally && deferResult.deferredDuringScroll && deferResult.renderedAfterQuiet,
    JSON.stringify(deferResult));

  console.log('\n=== ERRORS (' + errors.length + ') ===');
  for (const e of errors) console.log(e);
  const failed = results.filter((r) => !r.ok);
  console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log('FAILED: ' + failed.map((f) => f.name).join(', '));
  process.exitCode = errors.length || failed.length ? 1 : 0;
} catch (err) {
  console.error('SMOKE CRASH:', err);
  console.log('ERRORS SO FAR:', errors);
  process.exitCode = 2;
} finally {
  try { if (ws) ws.close(); } catch { /* ignore */ }
  try { if (browser) browser.kill(); } catch { /* ignore */ }
  try { server.kill(); } catch { /* ignore */ }
  await sleep(500);
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
