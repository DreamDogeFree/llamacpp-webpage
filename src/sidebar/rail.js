import { els } from '../core/dom.js';

/* ===== 用户输入快速定位：右侧居中对称刻度 + 悬停展开列表面板 ===== */

export const RAIL_MAX_DASHES = 21;   // 可见横线数量上限（奇数，保证严格中心对称）
export const RAIL_DASH_GAP = 12;    // 相邻横线间距（px），比之前小很多
let cachedSummaries = [];           // renderRail 时缓存各用户消息摘要，避免滚动帧重复 querySelector + 读 textContent
// 几何缓存：纯滚动时消息相对内容的位置不变，只有布局变化（消息尺寸变化/视口尺寸变化/重绘）才重测。
let cachedUserNodes = [];
let cachedUserTops = [];
let railMetricsDirty = true;
let lastMarkersSig = '';
let msgResizeObserver = null;
let scheduleRailUpdate = null;

// 展开/收起动画：竖列横条与面板行内横条是「同一个东西」，
// 用 Web Animations API 让竖列横条本身飞向（或飞回）面板中对应行的位置。
// 节奏上横条先行：横条先飞、先落位，面板背景延迟淡入并在横条落位后才完全成形，
// 避免面板先到位、横条像在追赶的延迟感。
const RAIL_FLIGHT_DURATION = 230;      // 横条飞行时长（先动先落）
const RAIL_PANEL_DURATION = 260;       // 面板滑入/缩放总时长（比横条慢一拍）
const RAIL_PANEL_FADE_DURATION = 220;  // 面板背景淡入时长
const RAIL_PANEL_FADE_DELAY = 40;      // 面板背景略晚于横条起步：横条先飞出来，面板在横条身后成形
const RAIL_TEXT_DURATION = 180;
const RAIL_TEXT_DELAY = 110;
const RAIL_CLOSE_DURATION = 190;
const RAIL_CLOSE_FADE_DURATION = 150;
const RAIL_EASE_FLIGHT = 'cubic-bezier(.25, .46, .45, .94)';
const RAIL_EASE_PANEL = 'cubic-bezier(.25, .46, .45, .94)';
const RAIL_EASE_CLOSE = 'cubic-bezier(.4, 0, .6, 1)';
const RAIL_CLOSE_DELAY = 90;        // 鼠标离开后延迟收起，避免从竖列移入面板的瞬间误关

const railState = {
    open: false,
    flying: false,
    direction: '',                  // 'open' | 'close' | ''
    animations: [],
    closeTimer: null,
    token: 0,                       // 递增令牌：打断在途动画后忽略旧回调
    pointer: null,                  // 指针最近一次在竖列上的位置（用于展开瞬间判断指针压在哪一行）
};

function clearCloseTimer() {
    if (railState.closeTimer != null) {
        clearTimeout(railState.closeTimer);
        railState.closeTimer = null;
    }
}

function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function cancelRailAnimations() {
    for (const anim of railState.animations) {
        try { anim.cancel(); } catch { /* 已结束 */ }
    }
    railState.animations = [];
}

function clearSourceMarks() {
    if (!els.msgRailList) return;
    for (const item of els.msgRailList.children) {
        item.classList.remove('rail-dash-source');
        const mark = item.querySelector('.msg-rail-item-dash');
        // 飞行期间锁定宽度用的内联样式，落位/打断时一并还原
        if (mark && mark.style.width) mark.style.width = '';
    }
}

function resetRailState() {
    clearCloseTimer();
    railState.token++;
    cancelRailAnimations();
    clearSourceMarks();
    if (els.msgRail) els.msgRail.classList.remove('is-open', 'is-flying');
    railState.open = false;
    railState.flying = false;
    railState.direction = '';
}

// 三档横条长度（A 基础最短 / B 仅面板内被指向的未选中行 / C 选中行与收起时高亮行）
function railWidths() {
    const cs = getComputedStyle(els.msgRail);
    const read = (name, fallback) => {
        const value = parseFloat(cs.getPropertyValue(name));
        return Number.isFinite(value) && value > 0 ? value : fallback;
    };
    return {
        a: read('--rail-w-a', 9),
        b: read('--rail-w-b', 13),
        c: read('--rail-w-c', 17),
    };
}

function itemMarkWidth(item, widths, hoveredItem) {
    if (item.classList.contains('active')) return widths.c;
    return item === hoveredItem ? widths.b : widths.a;
}

function isItemVisibleInPanel(item, panelRect) {
    const r = item.getBoundingClientRect();
    return r.height > 0 && r.top >= panelRect.top + 2 && r.bottom <= panelRect.bottom - 2;
}

// 把当前项滚动到面板视口中部，使面板可见行与竖列横条窗口对齐
function centerItemInPanel(panel, item) {
    const target = item.offsetTop - (panel.clientHeight - item.offsetHeight) / 2;
    const max = Math.max(0, panel.scrollHeight - panel.clientHeight);
    panel.scrollTop = Math.max(0, Math.min(max, target));
}

// 以横条的基础布局矩形为原点，算出把视觉矩形放到 rect 所需的位移关键帧
function flightKeyframe(rect, width, baseRect) {
    const dx = rect.right - baseRect.right;
    const dy = (rect.top + rect.height / 2) - (baseRect.top + baseRect.height / 2);
    return {
        transform: 'translate(' + dx + 'px, ' + dy + 'px) translateY(-50%)',
        width: width + 'px',
    };
}

function openRail() {
    if (!els.msgRail || !els.msgRailDashes || !els.msgRailList || !els.msgRailPanel) return;
    if (els.msgRail.classList.contains('hidden')) return;
    // 已在展开中 / 已完全展开：无需重复触发
    if (railState.open && (!railState.flying || railState.direction === 'open')) return;
    clearCloseTimer();

    const dashes = Array.from(els.msgRailDashes.children);
    const items = Array.from(els.msgRailList.children);
    if (!dashes.length || !items.length) return;

    railState.token++;
    const token = railState.token;
    // 可能正在收起飞行途中被重新指到：记录当前视觉位置以便无缝接续
    const wasFlying = railState.flying;
    const prevRects = wasFlying ? dashes.map(d => d.getBoundingClientRect()) : null;

    cancelRailAnimations();
    clearSourceMarks();
    els.msgRail.classList.remove('is-flying');
    updateRailMarkers();

    const panel = els.msgRailPanel;
    const activeIndex = items.findIndex(item => item.classList.contains('active'));
    const activeItem = items[activeIndex >= 0 ? activeIndex : 0] || items[0];

    // 先切到最终布局（面板可见，但动画尚未开始），在同一帧内完成测量
    els.msgRail.classList.add('is-open', 'is-flying');
    railState.open = true;
    railState.flying = true;
    railState.direction = 'open';
    centerItemInPanel(panel, activeItem);

    // 指针此刻压在哪一行上：面板刚变为可命中时 :hover 链还没刷新，
    // 直接用指针坐标和行矩形做几何判定，让该行横条飞行时就按 B 档落位，
    // 否则它会先按 A 档落下、交接时再跳成 B 档（看起来像落位后又偏移一下）。
    let hoveredItem = null;
    if (railState.pointer) {
        const px = railState.pointer.x;
        const py = railState.pointer.y;
        for (const item of items) {
            const r = item.getBoundingClientRect();
            if (px >= r.left && px <= r.right && py >= r.top && py <= r.bottom) {
                hoveredItem = item;
                break;
            }
        }
    }

    const baseRects = dashes.map(d => d.getBoundingClientRect());

    if (prefersReducedMotion()) {
        els.msgRail.classList.remove('is-flying');
        railState.flying = false;
        const anim = panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
        railState.animations = [anim];
        anim.finished.catch(() => {}).then(() => {
            if (railState.token !== token) return;
            cancelRailAnimations();
        });
        return;
    }

    const panelRect = panel.getBoundingClientRect();
    const widths = railWidths();
    const anims = [];

    // 注意：所有目标位置必须先量完再启动任何面板动画。
    // WAAPI 动画创建即生效，若先 panel.animate() 再量行内横条，
    // 量到的是面板起始帧（translateX(10px) scale(.97)）里的位置，
    // 横条会多飞约 10px，落位切换时再向左跳一下。
    // 竖列横条本身飞向对应行的行内横条位置
    for (let k = 0; k < dashes.length; k++) {
        const dash = dashes[k];
        const baseRect = baseRects[k];
        const index = Number(dash.dataset.index);
        const item = Number.isFinite(index) ? items[index] : null;
        if (!baseRect) continue;
        if (!item || !isItemVisibleInPanel(item, panelRect)) {
            // 面板视口之外的行：对应的竖列横条直接淡出
            anims.push(dash.animate([
                { opacity: 1 },
                { opacity: 0 },
            ], { duration: 140, easing: 'ease-out', fill: 'both' }));
            continue;
        }
        const mark = item.querySelector('.msg-rail-item-dash');
        if (!mark) continue;
        const targetRect = mark.getBoundingClientRect();
        const fromRect = wasFlying && prevRects ? prevRects[k] : baseRect;
        const fromWidth = wasFlying && prevRects ? prevRects[k].width : baseRect.width;
        const toWidth = itemMarkWidth(item, widths, hoveredItem);
        item.classList.add('rail-dash-source');
        // 飞行期间锁定该行横条宽度：悬停态中途变化不会让行内横条在落位前偷偷换档，
        // 落位后再还原内联宽度，由 CSS 的 width 过渡平滑衔接
        mark.style.width = toWidth + 'px';
        anims.push(dash.animate([
            flightKeyframe(fromRect, fromWidth, baseRect),
            flightKeyframe(targetRect, toWidth, baseRect),
        ], { duration: RAIL_FLIGHT_DURATION, easing: RAIL_EASE_FLIGHT, fill: 'both' }));
    }

    // 面板滑入/缩放（比横条慢一拍）+ 背景延迟淡入：
    // 横条先飞出来，面板随后在横条身后显现，横条落位时面板才完全成形
    anims.push(panel.animate([
        { transform: 'translateY(-50%) translateX(10px) scale(.97)' },
        { transform: 'translateY(-50%) translateX(0) scale(1)' },
    ], { duration: RAIL_PANEL_DURATION, easing: RAIL_EASE_PANEL }));
    anims.push(panel.animate([
        { opacity: 0 },
        { opacity: 1 },
    ], { duration: RAIL_PANEL_FADE_DURATION, delay: RAIL_PANEL_FADE_DELAY, easing: 'ease-out', fill: 'both' }));

    // 行文字在横条落位前后从右侧滑入
    for (const item of items) {
        if (!isItemVisibleInPanel(item, panelRect)) continue;
        const text = item.querySelector('.msg-rail-item-text');
        if (!text) continue;
        anims.push(text.animate([
            { opacity: 0, transform: 'translateX(10px)' },
            { opacity: 1, transform: 'translateX(0)' },
        ], { duration: RAIL_TEXT_DURATION, delay: RAIL_TEXT_DELAY, easing: 'ease-out', fill: 'both' }));
    }

    railState.animations = anims;
    Promise.all(anims.map(a => a.finished.catch(() => null))).then(() => {
        if (railState.token !== token || railState.direction !== 'open') return;
        // 落位：同一帧内隐藏竖列横条、显示行内横条
        els.msgRail.classList.add('is-open');
        els.msgRail.classList.remove('is-flying');
        clearSourceMarks();
        cancelRailAnimations();
        railState.flying = false;
    });
}

function closeRail(immediate = false) {
    if (!els.msgRail || !els.msgRailDashes || !els.msgRailList || !els.msgRailPanel) return;
    if (!railState.open) return;
    clearCloseTimer();

    const dashes = Array.from(els.msgRailDashes.children);
    const items = Array.from(els.msgRailList.children);
    const panel = els.msgRailPanel;

    railState.token++;
    const token = railState.token;
    const wasFlying = railState.flying;
    const direction = railState.direction;
    const prevRects = wasFlying ? dashes.map(d => d.getBoundingClientRect()) : null;
    // 面板中当前可见行内横条的视觉位置：收起时竖列横条从这里飞回原位
    const panelRect = panel.getBoundingClientRect();
    const targetRects = items.map(item => {
        if (!isItemVisibleInPanel(item, panelRect)) return null;
        const mark = item.querySelector('.msg-rail-item-dash');
        return mark ? mark.getBoundingClientRect() : null;
    });

    cancelRailAnimations();
    clearSourceMarks();
    els.msgRail.classList.remove('is-flying');
    railState.open = false;
    railState.direction = 'close';

    const baseRects = dashes.map(d => d.getBoundingClientRect());

    if (immediate) {
        els.msgRail.classList.remove('is-open');
        railState.flying = false;
        return;
    }

    // 收起飞行期间面板保持可见、竖列横条显形
    els.msgRail.classList.add('is-flying');
    railState.flying = true;

    if (prefersReducedMotion()) {
        const anim = panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 100, easing: 'ease-in' });
        railState.animations = [anim];
        anim.finished.catch(() => {}).then(() => {
            if (railState.token !== token) return;
            clearSourceMarks();
            cancelRailAnimations();
            els.msgRail.classList.remove('is-open', 'is-flying');
            railState.flying = false;
        });
        return;
    }

    const anims = [];
    // 面板背景比飞回的横条先淡出，横条在面板消失后落回竖列
    anims.push(panel.animate([
        { transform: 'translateY(-50%) translateX(0) scale(1)' },
        { transform: 'translateY(-50%) translateX(10px) scale(.97)' },
    ], { duration: RAIL_CLOSE_DURATION, easing: RAIL_EASE_CLOSE, fill: 'both' }));
    anims.push(panel.animate([
        { opacity: 1 },
        { opacity: 0 },
    ], { duration: RAIL_CLOSE_FADE_DURATION, easing: 'ease-in', fill: 'both' }));

    for (let k = 0; k < dashes.length; k++) {
        const dash = dashes[k];
        const baseRect = baseRects[k];
        if (!baseRect) continue;
        const index = Number(dash.dataset.index);
        const item = Number.isFinite(index) ? items[index] : null;
        const targetRect = item ? targetRects[index] : null;
        if (item && targetRect) {
            // 该行的行内横条由飞回的竖列横条代替
            item.classList.add('rail-dash-source');
            const fromPrev = wasFlying && direction === 'open' && prevRects;
            const fromRect = fromPrev ? prevRects[k] : targetRect;
            const fromWidth = fromPrev ? prevRects[k].width : targetRect.width;
            anims.push(dash.animate([
                flightKeyframe(fromRect, fromWidth, baseRect),
                flightKeyframe(baseRect, baseRect.width, baseRect),
            ], { duration: RAIL_CLOSE_DURATION, easing: RAIL_EASE_CLOSE, fill: 'both' }));
        } else {
            // 面板里没显示这一行：竖列横条直接淡入到原位
            anims.push(dash.animate([
                { opacity: 0 },
                { opacity: 1 },
            ], { duration: 140, easing: 'ease-out' }));
        }
    }

    railState.animations = anims;
    Promise.all(anims.map(a => a.finished.catch(() => null))).then(() => {
        if (railState.token !== token || railState.direction !== 'close') return;
        clearSourceMarks();
        cancelRailAnimations();
        els.msgRail.classList.remove('is-open', 'is-flying');
        railState.flying = false;
    });
}

function scheduleClose(delay = RAIL_CLOSE_DELAY) {
    clearCloseTimer();
    railState.closeTimer = setTimeout(() => {
        railState.closeTimer = null;
        if (!els.msgRail) return;
        if (els.msgRail.matches(':hover')) return;
        const active = document.activeElement;
        if (active && els.msgRail.contains(active)) return;
        closeRail();
    }, delay);
}

export function userMessageNodes() {
    if (!els.chatScroll) return [];
    return Array.from(els.chatScroll.querySelectorAll('.msg.user'));
}

export function userMessageTop(node) {
    const a = node.getBoundingClientRect();
    const b = els.chatScroll.getBoundingClientRect();
    return a.top - b.top + els.chatScroll.scrollTop;
}

// 用户消息在快速定位面板里的标题：优先正文；纯图片消息显示为图片标记，
// 只有既无文字又无图片时才回退「（空消息）」。
export function userMessageSummary(node) {
    const text = (node.querySelector('.body-text')?.textContent || '').trim();
    if (text) return text;
    const images = node.querySelectorAll('.message-images img');
    if (images.length) {
        return images.length > 1 ? '（' + images.length + ' 张图片）' : '（图片）';
    }
    const fallback = (node.querySelector('.body')?.textContent || '').trim();
    return fallback || '（空消息）';
}

function rebindMsgObservers(nodes) {
    if (typeof ResizeObserver === 'undefined') return;
    if (!msgResizeObserver) {
        msgResizeObserver = new ResizeObserver(() => {
            railMetricsDirty = true;
            if (scheduleRailUpdate) scheduleRailUpdate();
        });
    }
    msgResizeObserver.disconnect();
    // 观测所有 .msg（用户气泡上方助手气泡的高度变化同样会改变用户气泡的位置）
    if (els.chatScroll) {
        for (const item of els.chatScroll.querySelectorAll('.msg')) msgResizeObserver.observe(item);
    }
}

function refreshRailGeometry() {
    cachedUserNodes = els.chatScroll ? userMessageNodes() : [];
    const count = cachedUserNodes.length;
    cachedUserTops = new Array(count);
    if (count && els.chatScroll) {
        const chatTop = els.chatScroll.getBoundingClientRect().top;
        const topNow = els.chatScroll.scrollTop;
        for (let i = 0; i < count; i++) {
            cachedUserTops[i] = cachedUserNodes[i].getBoundingClientRect().top - chatTop + topNow;
        }
    }
    railMetricsDirty = false;
}

export function renderRail() {
    resetRailState();
    if (!els.msgRail || !els.msgRailDashes || !els.msgRailList) return;
    const nodes = userMessageNodes();
    if (!nodes.length) {
        cachedSummaries = [];
        cachedUserNodes = [];
        cachedUserTops = [];
        railMetricsDirty = true;
        lastMarkersSig = '';
        if (msgResizeObserver) msgResizeObserver.disconnect();
        els.msgRail.classList.add('hidden');
        return;
    }
    els.msgRail.classList.remove('hidden');
    cachedSummaries = new Array(nodes.length);

    // 横线数量有上限；超出的输入通过滚动聊天区在窗口里滑动显示
    const dashCount = Math.min(nodes.length, RAIL_MAX_DASHES);
    els.msgRailDashes.innerHTML = '';
    els.msgRailList.innerHTML = '';

    for (let k = 0; k < dashCount; k++) {
        const dash = document.createElement('button');
        dash.type = 'button';
        dash.className = 'msg-dash';
        els.msgRailDashes.appendChild(dash);
    }
    // 用一个委托监听处理动态绑定的横线
    els.msgRailDashes.onclick = event => {
        const dash = event.target.closest('.msg-dash');
        if (!dash) return;
        event.stopPropagation();
        const index = Number(dash.dataset.index);
        if (!Number.isInteger(index) || index < 0) return;
        jumpToUserMessage(index);
        if (event.detail > 0) dash.blur();
    };

    nodes.forEach((node, index) => {
        const text = userMessageSummary(node);
        cachedSummaries[index] = text;
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'msg-rail-item';
        item.dataset.index = String(index);
        const label = document.createElement('span');
        label.className = 'msg-rail-item-text';
        label.textContent = text;
        const mark = document.createElement('span');
        mark.className = 'msg-rail-item-dash';
        item.appendChild(label);
        item.appendChild(mark);
        item.addEventListener('click', event => {
            event.stopPropagation();
            jumpToUserMessage(index);
            if (event.detail > 0) item.blur();
        });
        els.msgRailList.appendChild(item);
    });
    railMetricsDirty = true;
    lastMarkersSig = '';
    rebindMsgObservers(nodes);
    updateRailMarkers();
}

export function updateRailMarkers() {
    if (!els.msgRail || els.msgRail.classList.contains('hidden') || !els.chatScroll) return;
    if (railMetricsDirty) refreshRailGeometry();
    const nodes = cachedUserNodes;
    const tops = cachedUserTops;
    if (!nodes.length || !tops.length) return;

    // 当前项：取落在视口上半部分的最后一条（与旧线性扫描「最后一个 top <= threshold」语义一致）；
    // 用二分查找把每帧 O(N) 次位置读取降为 O(log N)。
    const scroll = els.chatScroll;
    const st = scroll.scrollTop;
    const ch = scroll.clientHeight;
    let active = 0;
    if (st <= 2) {
        active = 0;
    } else if (st + ch >= scroll.scrollHeight - 2) {
        active = nodes.length - 1;
    } else {
        const threshold = st + ch * 0.5;
        let lo = 0, hi = tops.length - 1, found = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (tops[mid] <= threshold) { found = mid; lo = mid + 1; }
            else hi = mid - 1;
        }
        active = found >= 0 ? found : 0;
    }

    const dashes = els.msgRailDashes.children;
    const items = els.msgRailList.children;
    const dashCount = dashes.length;
    const overflowing = nodes.length > dashCount;
    const start = overflowing
        ? Math.max(0, Math.min(nodes.length - dashCount, active - Math.floor(dashCount / 2)))
        : 0;
    const fadeTop = overflowing && start > 0;
    const fadeBottom = overflowing && start + dashCount < nodes.length;
    const railH = els.msgRail.clientHeight || ch;
    const sig = active + '|' + start + '|' + fadeTop + '|' + fadeBottom + '|' + dashCount + '|' + railH + '|' + items.length;
    // 同一高亮项、同一滑动窗口且尺寸未变时，不碰任何 DOM 属性或 class
    if (sig === lastMarkersSig) return;
    lastMarkersSig = sig;

    const center = railH / 2;
    const groupMid = (dashCount - 1) / 2;
    for (let k = 0; k < dashCount; k++) {
        const index = start + k;
        const node = nodes[index];
        const dash = dashes[k];
        if (!node || !dash) continue;
        const text = cachedSummaries[index] != null ? cachedSummaries[index] : userMessageSummary(node);
        const topVal = (center + (k - groupMid) * RAIL_DASH_GAP) + 'px';
        if (dash.style.top !== topVal) dash.style.top = topVal;
        const idxStr = String(index);
        if (dash.dataset.index !== idxStr) {
            dash.dataset.index = idxStr;
            dash.title = text.slice(0, 60);
        }
        dash.classList.toggle('active', index === active);
        dash.classList.toggle('is-fade-top', fadeTop && k === 0);
        dash.classList.toggle('is-fade-bottom', fadeBottom && k === dashCount - 1);
    }
    for (let i = 0; i < items.length; i++) {
        items[i].classList.toggle('active', i === active);
    }
}

export function jumpToUserMessage(index) {
    const nodes = userMessageNodes();
    const node = nodes[index];
    if (!node) return;
    const scroll = els.chatScroll;
    // 首尾两条必须滚到真正的顶端/底端，否则边界钳制不生效，高亮会落到相邻条目上
    const target = index === 0
        ? 0
        : index === nodes.length - 1
            ? scroll.scrollHeight - scroll.clientHeight
            : Math.max(0, userMessageTop(node) - 18);
    scroll.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    const body = node.querySelector('.body');
    if (body) {
        body.classList.remove('flash');
        void body.offsetWidth;
        body.classList.add('flash');
        setTimeout(() => body.classList.remove('flash'), 1300);
    }
}

let railResizeObserver = null;

export function initMessageRail() {
    if (!els.msgRail || !els.chatScroll) return;
    let ticking = false;
    const schedule = () => {
        if (ticking || els.msgRail.classList.contains('hidden')) return;
        ticking = true;
        requestAnimationFrame(() => {
            ticking = false;
            updateRailMarkers();
        });
    };
    scheduleRailUpdate = schedule;
    els.chatScroll.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    if (window.ResizeObserver) {
        // 视口尺寸变化时标记几何失效（宽度变化会引起消息换行重排）
        if (railResizeObserver) railResizeObserver.disconnect();
        railResizeObserver = new ResizeObserver(() => {
            railMetricsDirty = true;
            schedule();
        });
        railResizeObserver.observe(els.chatScroll);
    }
    // 展开/收起交互只绑定一次
    if (!els.msgRail.dataset.railBound) {
        els.msgRail.dataset.railBound = '1';
        els.msgRail.addEventListener('mouseenter', event => {
            railState.pointer = { x: event.clientX, y: event.clientY };
            clearCloseTimer();
            openRail();
        });
        els.msgRail.addEventListener('mousemove', event => {
            railState.pointer = { x: event.clientX, y: event.clientY };
        }, { passive: true });
        els.msgRail.addEventListener('mouseleave', () => {
            railState.pointer = null;
            scheduleClose();
        });
        els.msgRail.addEventListener('focusin', () => {
            clearCloseTimer();
            openRail();
        });
        els.msgRail.addEventListener('focusout', event => {
            if (event.relatedTarget && els.msgRail.contains(event.relatedTarget)) return;
            scheduleClose(0);
        });
        els.msgRail.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !railState.open) return;
            closeRail(true);
            const active = document.activeElement;
            if (active && els.msgRail.contains(active)) active.blur();
        });
    }
}
