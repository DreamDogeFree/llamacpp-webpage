import { els } from '../core/dom.js';

/* ===== 用户输入快速定位：右侧居中对称刻度 + 悬停居中列表面板 ===== */

export const RAIL_MAX_DASHES = 21;   // 可见横线数量上限（奇数，保证严格中心对称）
export const RAIL_DASH_GAP = 12;    // 相邻横线间距（px），比之前小很多
let cachedSummaries = [];           // renderRail 时缓存各用户消息摘要，避免滚动帧重复 querySelector + 读 textContent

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

export function renderRail() {
    if (!els.msgRail || !els.msgRailDashes || !els.msgRailList) return;
    const nodes = userMessageNodes();
    if (!nodes.length) {
        cachedSummaries = [];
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
        });
        els.msgRailList.appendChild(item);
    });
    updateRailMarkers();
}

export function updateRailMarkers() {
    if (!els.msgRail || els.msgRail.classList.contains('hidden')) return;
    const nodes = userMessageNodes();
    if (!nodes.length) return;
    const dashes = els.msgRailDashes.children;
    const items = els.msgRailList.children;

    // 当前项：取落在视口上半部分的最后一条；
    // 但滚到最顶/最底时强制钳制到第一条/最后一条，否则首尾两条永远亮不起来。
    const scroll = els.chatScroll;
    let active = 0;
    if (scroll.scrollTop <= 2) {
        active = 0;
    } else if (scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2) {
        active = nodes.length - 1;
    } else {
        const threshold = scroll.scrollTop + scroll.clientHeight * 0.5;
        for (let i = 0; i < nodes.length; i++) {
            if (userMessageTop(nodes[i]) <= threshold) active = i;
        }
    }

    // 超出上限时，以当前项为中心取一个滑动窗口；
    // 无论窗口怎么滑，横线始终按消息顺序自上而下排列，整组关于中轴对称。
    const dashCount = dashes.length;
    const overflowing = nodes.length > dashCount;
    const start = overflowing
        ? Math.max(0, Math.min(nodes.length - dashCount, active - Math.floor(dashCount / 2)))
        : 0;
    const railH = els.msgRail.clientHeight || els.chatScroll.clientHeight;
    const center = railH / 2;
    // 整组横线的中点（奇数时正好落在中心的一根上）
    const groupMid = (dashCount - 1) / 2;

    for (let k = 0; k < dashCount; k++) {
        const index = start + k;
        const node = nodes[index];
        const dash = dashes[k];
        if (!node || !dash) continue;
        const text = cachedSummaries[index] != null ? cachedSummaries[index] : userMessageSummary(node);
        // k 自上而下递增：第 1 条在最上，最后一条在最下；整组以中线为对称轴
        const topVal = (center + (k - groupMid) * RAIL_DASH_GAP) + 'px';
        if (dash.style.top !== topVal) dash.style.top = topVal;
        const idxStr = String(index);
        if (dash.dataset.index !== idxStr) {
            dash.dataset.index = idxStr;
            dash.title = text.slice(0, 60);
        }
        dash.classList.toggle('active', index === active);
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
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => {
            ticking = false;
            updateRailMarkers();
        });
    };
    els.chatScroll.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    if (window.ResizeObserver) {
        // 保存引用：重复初始化时先断开旧的，避免观察器泄漏
        if (railResizeObserver) railResizeObserver.disconnect();
        railResizeObserver = new ResizeObserver(schedule);
        railResizeObserver.observe(els.chatScroll);
    }
}
