import { updateButtons } from './view.js';
import { els } from '../core/dom.js';
import { currentViewConvId, state } from '../core/store.js';
import { emit } from '../core/events.js';

/* ===== 后台生成任务：按会话 id 独立管理，切换/新建不再中断后端 =====
 * state.generations: convId -> { controller, conv, assistantMessage, targetIndex, followBottom }
 * 同一个会话只允许一个生成任务；不同会话可以并行，互不干扰。
 * 生成状态查询（isConvGenerating / currentViewConvId / anyGenerating）在 core/store.js。 */

// 依据生成任务定位当前可见的目标气泡节点；不在当前会话则返回 null（只更新数据，不碰 DOM）
export function findStreamingNodes(task) {
    if (!task || task.convId !== currentViewConvId()) return null;
    const item = task.targetIndex == null
        ? els.chatScroll.lastElementChild
        : els.chatScroll.querySelector('.msg[data-index="' + task.targetIndex + '"]');
    if (!item) return null;
    const body = item.querySelector('.body');
    const text = body ? body.querySelector('.body-text') : null;
    return { body, text, item };
}

export function refreshGenerationUi() {
    // 会话行的生成亮点 + 顶部停止按钮（只针对当前会话）
    emit('workspace:render');
    updateButtons();
}

export function startGenerationTask(task) {
    // 若该会话已有任务（理论上被 sendMessage 挡住），先中止旧的
    const prev = state.generations.get(task.convId);
    if (prev && prev.controller) {
        try { prev.controller.abort(); } catch { }
    }
    state.generations.set(task.convId, task);
    refreshGenerationUi();
}

export function finishGenerationTask(convId) {
    if (convId) state.generations.delete(convId);
    refreshGenerationUi();
}

export function stopGenerationForConv(convId) {
    const task = state.generations.get(convId) || null;
    if (task && task.controller) {
        try { task.controller.abort(); } catch { }
    }
    return task;
}
