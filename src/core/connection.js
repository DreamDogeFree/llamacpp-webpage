import { API_BASE } from './config.js';
import { els } from './dom.js';
import { emit } from './events.js';
import { anyGenerating, state } from './store.js';

/* ===== 后端连接状态：轮询网关 /health 的 model_ok，前端两处指示 ===== */
export const CONN_CHECK_MS = 5000;
// 连续失败达到该次数才判定离线，避免模型繁忙导致 /health 单次探测超时时误报「未连接」
export const CONN_FAIL_THRESHOLD = 2;
export let connState = 'checking'; // 'checking' | 'ok' | 'offline'
let consecutiveFails = 0;

export function applyConnState(state) {
    connState = state;
    const dots = [els.connDotMain, els.connDotModel].filter(Boolean);
    dots.forEach(d => {
        d.classList.remove('ok', 'offline', 'checking');
        d.classList.add(state);
    });
    if (els.connDotMain) {
        els.connDotMain.title = state === 'ok' ? '模型已连接' : state === 'offline' ? '模型未连接' : '正在检查连接…';
    }
    if (els.connDotModel) {
        els.connDotModel.title = state === 'ok' ? '模型已连接' : state === 'offline' ? '模型未连接' : '正在检查连接…';
    }
    if (els.connStatusText) {
        els.connStatusText.classList.toggle('offline', state === 'offline');
        els.connStatusText.classList.toggle('ok', state === 'ok');
        els.connStatusText.textContent = state === 'ok' ? '模型已连接'
            : state === 'offline' ? '未连接 · 模型服务不可用'
                : '正在检查连接…';
    }
}

function recordFail() {
    consecutiveFails++;
    // 达到阈值才判离线；此前的偶发失败保持现状，避免正在执行任务时红点闪烁
    if (consecutiveFails >= CONN_FAIL_THRESHOLD) applyConnState('offline');
}

export async function checkConnection() {
    // 任一对话正在生成/执行工具，说明模型正在干活、链路必然通畅，直接视为在线。
    // SSE 流本身是最可靠的在线证据，可完全规避繁忙期 /health 探测超时造成的误报。
    if (anyGenerating()) {
        consecutiveFails = 0;
        if (connState !== 'ok') applyConnState('ok');
        return;
    }
    const healthUrl = (API_BASE ? API_BASE : '') + '/health';
    try {
        const response = await fetch(healthUrl, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
        if (!response.ok) { recordFail(); return; }
        const data = await response.json();
        // 模型图片能力由网关探测 llama.cpp /props 得出；老网关没有该字段时为 null（未知，不拦截）
        const vision = typeof data.vision === 'boolean' ? data.vision : null;
        if (state.modelVision !== vision) {
            state.modelVision = vision;
            emit('model:vision', vision);
        }
        // model_ok 由网关探测真实模型得出；老网关没有该字段时按"网关活着=在线"兼容。
        if (data.model_ok === false) {
            recordFail();
        } else {
            consecutiveFails = 0;
            if (connState !== 'ok') applyConnState('ok');
        }
    } catch {
        recordFail();
    }
}

let connTimer = null;

export function initConnectionMonitor() {
    consecutiveFails = 0;
    applyConnState('checking');
    checkConnection();
    // 保存句柄：重复初始化先清理旧定时器，也便于测试/热重载时停止轮询
    if (connTimer) clearInterval(connTimer);
    connTimer = setInterval(() => {
        if (!document.hidden) checkConnection();
    }, CONN_CHECK_MS);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) checkConnection();
    });
}

export function stopConnectionMonitor() {
    if (connTimer) {
        clearInterval(connTimer);
        connTimer = null;
    }
}

// 当前模型是否已确认不支持图片（null=未知按支持处理，不拦截）
export function modelLacksVision() {
    return state.modelVision === false;
}

// 发送前若确认离线，给出明确提示（不禁用发送，用户可继续编辑）。
export function warnIfOffline() {
    if (anyGenerating() || connState !== 'offline') return false;
    if (window.confirm('模型当前未连接，消息可能发送失败。仍要发送吗？')) return false;
    return true;
}
