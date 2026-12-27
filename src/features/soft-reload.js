import { els } from '../core/dom.js';
import { emit } from '../core/events.js';
import { anyGenerating } from '../core/store.js';

/* ===== 软刷新：只重载界面样式与主题，不整页 reload =====
 * 整页刷新会关闭 fetch/SSE 连接，8090 的 res.on("close") 随即 abort，
 * 直接终止正在执行的模型与工具循环。软刷新通过带时间戳重新加载本地
 * 样式表、复位主题并重绘主题相关 DOM 来让外观改动即时生效，
 * 全程不触碰 state.generations、进行中的 fetch 和 DOM 消息流。
 *
 * 适用：改了 styles/*.css、themes/theme-*.css、主题变量后的即时预览。
 * 限制：JS 模块与 index.html 结构是原生 ES Module 静态加载的，
 *       这类改动仍需等任务结束后整页刷新（或另开标签页查看）。 */

let toastTimer = 0;

export function showToast(text) {
    let toast = document.getElementById('soft-reload-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'soft-reload-toast';
        toast.setAttribute('role', 'status');
        toast.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);'
            + 'z-index:9999;padding:8px 16px;border-radius:8px;font-size:13px;'
            + 'background:var(--menu-bg,#1b1e22);color:var(--text-1,#e8eaed);'
            + 'border:1px solid var(--w-12,rgba(255,255,255,.12));pointer-events:none;'
            + 'box-shadow:0 6px 24px rgba(0,0,0,.35);';
        document.body.appendChild(toast);
    }
    toast.textContent = text;
    toast.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        if (toast.parentNode) toast.remove();
    }, 1800);
}

// 用 cache-busting 查询串重新拉取本地样式表。
// 关键：先插入新 link 并等它真正 load 成功，才移除旧 link；加载失败/超时则保留旧样式，
// 保证任何时刻都至少有一套有效 CSS，不会因网关繁忙导致的请求超时把整页样式清空。
async function reloadStyleSheets() {
    const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));
    const stamp = Date.now();
    const jobs = [];
    for (const link of links) {
        const raw = link.getAttribute('href') || '';
        if (!raw || /^(https?:|data:)/.test(raw)) continue;
        const next = raw.split('?')[0] + '?_sr=' + stamp;
        // 禁用态样式表不会发起请求，直接原地换 href，待主题激活时再加载新版
        if (link.disabled) {
            link.setAttribute('href', next);
            continue;
        }
        const clone = link.cloneNode(false);
        clone.setAttribute('href', next);
        jobs.push({ link, clone });
    }
    // 生成中网关/浏览器较忙，改为每批 4 张串行加载，降低瞬时并发导致的超时概率
    const batchSize = 4;
    const oks = new Array(jobs.length).fill(false);
    for (let start = 0; start < jobs.length; start += batchSize) {
        const slice = jobs.slice(start, start + batchSize);
        const batch = slice.map(({ link, clone }, j) => new Promise(resolve => {
            let settled = false;
            const done = ok => { if (settled) return; settled = true; resolve(ok); };
            clone.addEventListener('load', () => done(true), { once: true });
            clone.addEventListener('error', () => done(false), { once: true });
            setTimeout(() => done(false), 5000);
            if (link.parentNode) link.parentNode.insertBefore(clone, link.nextSibling);
        }));
        const res = await Promise.all(batch);
        res.forEach((ok, j) => { oks[start + j] = ok; });
    }
    jobs.forEach(({ link, clone }, i) => {
        if (oks[i]) {
            if (link.parentNode) link.remove();
        } else if (clone.parentNode) {
            clone.remove();
        }
    });
    return { ok: oks.every(Boolean), loaded: oks.filter(Boolean).length, total: oks.length };
}

export async function softReload() {
    const busy = anyGenerating();
    const reload = await reloadStyleSheets();
    // 复位主题：同步各 link 的 disabled 状态、重挂/保留动态背景、触发 llama-theme-change
    // （app.js 据此重绘 mermaid，settings.js 据此刷新主题卡片高亮）
    if (window.LlamaThemes) {
        window.LlamaThemes.apply(window.LlamaThemes.current(), { animate: false, persist: false });
    }
    emit('soft:reload');
    const msg = !reload.ok
        ? `部分样式未加载（${reload.loaded}/${reload.total}），已保留原样式`
        : busy ? '界面已软刷新 · 模型任务继续运行' : '界面已软刷新';
    showToast(msg);
    return { busy, ...reload };
}

export function initSoftReload() {
    if (els.softReloadBtn) {
        els.softReloadBtn.addEventListener('click', event => {
            event.stopPropagation();
            softReload();
        });
    }
    // Alt+R：不与浏览器的 F5 / Ctrl+R 硬刷新冲突
    window.addEventListener('keydown', event => {
        if (event.altKey && !event.ctrlKey && !event.metaKey
            && (event.key === 'r' || event.key === 'R')) {
            event.preventDefault();
            softReload();
        }
    });
    // 正在执行任务时拦一下误触的整页刷新，避免白白中断模型
    window.addEventListener('beforeunload', event => {
        if (!anyGenerating()) return;
        event.preventDefault();
        event.returnValue = '';
    });
}
