import { els } from '../core/dom.js';
import { saveUiState, state } from '../core/store.js';

/* ===== 左侧栏自适应收起：窄宽度自动收起，同时尊重用户手动切换 ===== */

export const SIDEBAR_EXPANDED_WIDTH = 292;
export const SIDEBAR_AUTO_COLLAPSE_AT = 640;
export const SIDEBAR_AUTO_EXPAND_AT = 680;

// 以“左侧栏展开时主区域应得的宽度”为稳定指标，避免收起/展开自身引发振荡
export function getSidebarAvailableWidth() {
    // 优先用实际生效的宽度（applyPreviewWidth 写入的 CSS 变量），
    // 因为窗口较窄时 state.previewWidth 保留的是偏好值，实际渲染宽度会被钳制。
    const applied = els.fileSidebar ? parseFloat(els.fileSidebar.style.getPropertyValue('--preview-width')) : NaN;
    const rightWidth = state.previewOpen
        ? (Number.isFinite(applied) ? applied : state.previewWidth)
        : 0;
    return window.innerWidth - rightWidth - SIDEBAR_EXPANDED_WIDTH;
}

export function sidebarShouldCollapse() {
    return state.sidebarUserCollapsed || (state.sidebarAutoCollapsed && !state.sidebarAutoSuppressed);
}

export function setSidebarCollapsed(collapsed) {
    if (!els.sidebar) return;
    // 窄屏下始终保持 floating/absolute，避免收起动画期间从绝对定位切回文档流挤压主界面
    const overlayMode = state.sidebarAutoCollapsed;
    const overlayOpen = !collapsed && overlayMode;
    els.sidebar.classList.toggle('collapsed', collapsed);
    els.sidebar.classList.toggle('overlay', overlayMode);
    els.sidebar.classList.toggle('overlay-open', overlayOpen);
    if (els.sidebar.parentElement) {
        els.sidebar.parentElement.classList.toggle('sidebar-overlay', overlayMode);
    }
    if (els.sidebarToggle) {
        els.sidebarToggle.title = collapsed ? '展开侧栏' : '收起 / 展开侧栏';
        els.sidebarToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    }
}

export function updateSidebarAutoCollapse() {
    if (!els.sidebar) return;
    const available = getSidebarAvailableWidth();
    if (available >= SIDEBAR_AUTO_EXPAND_AT) {
        state.sidebarAutoCollapsed = false;
        state.sidebarAutoSuppressed = false;
    } else if (available < SIDEBAR_AUTO_COLLAPSE_AT && !state.sidebarAutoSuppressed) {
        state.sidebarAutoCollapsed = true;
    }
    setSidebarCollapsed(sidebarShouldCollapse());
}

export function toggleSidebar() {
    if (!els.sidebar) return;
    const collapsed = els.sidebar.classList.contains('collapsed');
    if (collapsed) {
        state.sidebarUserCollapsed = false;
        // 窄宽度下用户手动展开：暂时压制自动收起，等宽度回到展开阈值后再恢复自动逻辑
        if (state.sidebarAutoCollapsed && !state.sidebarAutoSuppressed) {
            state.sidebarAutoSuppressed = true;
        }
    } else {
        state.sidebarUserCollapsed = true;
        state.sidebarAutoSuppressed = false;
    }
    saveUiState();
    setSidebarCollapsed(sidebarShouldCollapse());
}

export function initSidebarAutoCollapse() {
    let frame = 0;
    window.addEventListener('resize', () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            updateSidebarAutoCollapse();
        });
    });
    // 浮层侧栏展开时，点击右侧主界面或右侧边栏任意位置自动收起
    document.addEventListener('pointerdown', event => {
        if (!els.sidebar || !els.sidebar.classList.contains('overlay-open')) return;
        const target = event.target;
        if (!target || els.sidebar.contains(target)) return;
        const main = document.querySelector('.main');
        const inMain = main && main.contains(target);
        const inRightSidebar = els.fileSidebar && els.fileSidebar.contains(target);
        if (!inMain && !inRightSidebar) return;
        state.sidebarAutoSuppressed = false;
        setSidebarCollapsed(sidebarShouldCollapse());
    });
    updateSidebarAutoCollapse();
}
