import { $, els } from '../core/dom.js';
import { state } from '../core/store.js';

/* ===== 右侧边栏：伙伴像素表情（通过 BuddyExpressions 接口，主程序不含任何图案数据） ===== */

export let buddyBlinkTimer = null;

// 当前表情对象：全部来自表达式模块，本文件不硬编码任何图案。
export function currentBuddyExpr() {
    const api = window.BuddyExpressions;
    if (!api) return null;
    return api.get(api.current());
}

// 把表情的某一帧画到 canvas。frameName 缺省为 'open'。
// 每个逻辑像素画成一个带网格的方块，网格线区分相邻像素。
export const BUDDY_CELL = 10;      // 每个逻辑像素占 10×10 canvas 像素
export const BUDDY_GRID_LINE = 1;  // 网格线宽（canvas 像素）
export function renderBuddyCanvas(frameName) {
    const canvas = els.buddyCanvas;
    if (!canvas) return;
    const expr = currentBuddyExpr();
    if (!expr) return;
    const grid = expr.frames[frameName] || expr.frames.open;
    const ctx = canvas.getContext('2d');
    const rows = grid.length, cols = grid[0].length;
    const cell = BUDDY_CELL, line = BUDDY_GRID_LINE;
    const w = cols * cell, h = rows * cell;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    // 网格底色：所有像素格（含透明格）统一深色背景，再用细线分隔
    ctx.fillStyle = '#1b1e22';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
    for (let c = 0; c <= cols; c++) ctx.fillRect(c * cell, 0, line, h);
    for (let r = 0; r <= rows; r++) ctx.fillRect(0, r * cell, w, line);
    // 逐像素填色，缩进 1px 让网格线露出来
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const color = expr.palette[grid[r][c]];
            if (!color) continue;
            ctx.fillStyle = color;
            ctx.fillRect(c * cell + line, r * cell + line, cell - line, cell - line);
        }
    }
    const caption = $('buddy-caption');
    if (caption) caption.textContent = '伙伴 · ' + expr.name;
}

// 表情选择按钮：手动切换（将来 AI 选择时只需调用 selectBuddyExpression(id)）。
export function renderBuddyPicker() {
    const picker = $('buddy-picker');
    const api = window.BuddyExpressions;
    if (!picker || !api) return;
    picker.innerHTML = '';
    const current = api.current();
    for (const item of api.list()) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'buddy-picker-btn' + (item.id === current ? ' active' : '');
        btn.dataset.exprId = item.id;
        btn.textContent = item.name;
        btn.addEventListener('click', event => {
            event.stopPropagation();
            selectBuddyExpression(item.id);
        });
        picker.appendChild(btn);
    }
}

export function selectBuddyExpression(id) {
    const api = window.BuddyExpressions;
    if (!api || !api.select(id)) return;
    renderBuddyPicker();
    renderBuddyCanvas('open');
}

// 眨眼动画：若当前表情含 blink 帧，随机间隔切到 blink 帧，短暂保持后回到 open。
// 只在“伙伴”面板可见且页面未隐藏时运行，避免后台常驻定时器空转。
let buddyBlinkRestoreTimer = null;

function buddyPanelVisible() {
    return state.sidebarTab === 'buddy' && state.previewOpen && !document.hidden;
}

export function stopBuddyBlink() {
    if (buddyBlinkTimer) { clearTimeout(buddyBlinkTimer); buddyBlinkTimer = null; }
    if (buddyBlinkRestoreTimer) { clearTimeout(buddyBlinkRestoreTimer); buddyBlinkRestoreTimer = null; }
}

export function scheduleBuddyBlink() {
    stopBuddyBlink();
    if (!buddyPanelVisible()) return;
    const delay = 2200 + Math.random() * 3200;
    buddyBlinkTimer = setTimeout(() => {
        buddyBlinkTimer = null;
        if (!buddyPanelVisible()) return;
        const expr = currentBuddyExpr();
        if (expr && expr.frames.blink) {
            renderBuddyCanvas('blink');
            buddyBlinkRestoreTimer = setTimeout(() => {
                buddyBlinkRestoreTimer = null;
                if (state.sidebarTab === 'buddy') renderBuddyCanvas('open');
            }, 140);
        }
        scheduleBuddyBlink();
    }, delay);
}

document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopBuddyBlink();
    else if (buddyPanelVisible()) scheduleBuddyBlink();
});
