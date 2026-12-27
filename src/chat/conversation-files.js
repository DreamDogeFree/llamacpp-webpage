/*
 * 对话文件同步：把每个对话以 JSON 文件落盘到网关的 data/conversations/<id>.json，
 * 供「对话属性 → 打开对话所在的位置」在资源管理器中定位。
 *
 * 监听 conversations:saved（saveConversations 发出），去抖后增量同步：只写有变化的对话、删掉已移除的对话文件。
 * 生成过程中不写盘（等这一轮结束再同步），避免流式期间反复写大文件。
 */

import { API_BASE } from '../core/config.js';
import { on } from '../core/events.js';
import { anyGenerating, state } from '../core/store.js';

const SAVE_DEBOUNCE_MS = 1200;
const lastSynced = new Map();   // id -> JSON 字符串快照
let timer = 0;
let syncing = false;
let dirtyAgain = false;

async function postJson(path, body) {
    const response = await fetch(API_BASE + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
        throw new Error(data.error || ('HTTP ' + response.status));
    }
    return data;
}

async function syncChanged() {
    if (syncing) {
        dirtyAgain = true;
        return;
    }
    // 正在生成时先不写盘，稍后再试（这一轮结束后会再触发一次保存）
    if (anyGenerating()) {
        scheduleSync();
        return;
    }
    syncing = true;
    try {
        const current = new Map();
        for (const conv of state.conversations) {
            if (!conv || typeof conv.id !== 'string' || !conv.id || conv.id === '__temp__') continue;
            current.set(conv.id, JSON.stringify(conv));
        }
        // 已不存在的对话：删掉对应文件
        for (const id of Array.from(lastSynced.keys())) {
            if (current.has(id)) continue;
            lastSynced.delete(id);
            postJson('/api/conversation/delete', { id }).catch(() => { });
        }
        // 新增或内容有变化的对话：写盘
        for (const conv of state.conversations) {
            if (!conv || typeof conv.id !== 'string' || !conv.id || conv.id === '__temp__') continue;
            const json = current.get(conv.id);
            if (lastSynced.get(conv.id) === json) continue;
            try {
                await postJson('/api/conversation/save', { id: conv.id, data: conv });
                lastSynced.set(conv.id, json);
            } catch {
                // 网关不可用等：静默跳过，下次保存再试
            }
        }
    } finally {
        syncing = false;
        if (dirtyAgain) {
            dirtyAgain = false;
            scheduleSync();
        }
    }
}

function scheduleSync() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = 0;
        syncChanged();
    }, SAVE_DEBOUNCE_MS);
}

// 打开对话文件在电脑上的位置：带上最新数据让后端落盘后用 explorer /select 选中
export async function revealConversationFile(conv) {
    if (!conv || typeof conv.id !== 'string' || !conv.id || conv.id === '__temp__') {
        throw new Error('临时对话不保存为文件');
    }
    return postJson('/api/conversation/reveal', { id: conv.id, data: conv });
}

export function initConversationFiles() {
    on('conversations:saved', scheduleSync);
    scheduleSync();   // 启动时把现有对话补齐到磁盘
}
