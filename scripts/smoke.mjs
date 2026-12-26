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
  env: { ...process.env, UPSTREAM: 'mock', PORT: String(PORT), WORKSPACE_ROOT: path.dirname(ROOT), DRAFTS_SYNC: 'off' },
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
  const serverUp = await waitFor(async () => (await fetch(PAGE_URL + 'health')).ok);
  if (!serverUp) throw new Error('mock-server 未能在端口 ' + PORT + ' 启动');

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
