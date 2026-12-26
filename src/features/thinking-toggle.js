import { els } from '../core/dom.js';
import { anyGenerating, saveThinkingEnabled, state } from '../core/store.js';

/* ===== 思考模式开关：全局生效并持久保存（localStorage），默认开启；请求透传 chat_template_kwargs.enable_thinking ===== */

export function syncThinkingToggle() {
    const btn = els.thinkingToggleBtn;
    if (!btn) return;
    const on = state.thinkingEnabled !== false;
    const busy = anyGenerating(); // 全局开关：任一对话生成中即锁定，全部结束后恢复
    btn.classList.toggle('active', on);
    btn.disabled = busy;
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('aria-disabled', busy ? 'true' : 'false');
    btn.textContent = on ? '思考 开' : '思考 关';
    btn.title = busy
        ? '模型生成中，思考开关暂不可修改（全部生成结束后可切换）'
        : on
            ? '思考已开启：模型推理过程显示在「执行过程」面板中，正文只保留回答（点击关闭思考）'
            : '思考已关闭：模型直接输出回答（点击开启思考）';
}

export function setThinkingEnabled(enabled) {
    if (anyGenerating()) return; // 生成过程中不允许修改
    state.thinkingEnabled = enabled !== false;
    saveThinkingEnabled(state.thinkingEnabled);
    syncThinkingToggle();
}

export function initThinkingToggle() {
    if (!els.thinkingToggleBtn) return;
    els.thinkingToggleBtn.addEventListener('click', () => {
        if (anyGenerating()) return;
        setThinkingEnabled(state.thinkingEnabled === false);
    });
    syncThinkingToggle();
}
