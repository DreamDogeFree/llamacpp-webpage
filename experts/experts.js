/*
 * 专家模块 —— 系统提示词的管理与对外接口（对齐 themes / expressions 的模式）
 *
 * 一个"专家"就是一条系统提示词（system prompt）。本模块负责：
 *   - 持久化专家列表到 localStorage
 *   - 维护"当前选中的专家"（主对话将来用它作为系统提示词）
 *   - 对外暴露 window.LlamaExperts 接口，设置面板与将来的"+"专家按钮共用
 *
 * 本轮只做数据层 + 设置面板管理；"+"面板接线留到下一轮。
 *
 * 接口 window.LlamaExperts:
 *   list()              返回所有专家 [{id,name,desc,prompt,builtin}]
 *   get(id)             按 id 取专家，未找到返回 null
 *   current()           当前选中专家 id
 *   select(id)          选中专家（持久化），返回 bool
 *   add({name,desc,prompt})     新建专家，返回新对象
 *   update(id, patch)   更新专家（内置专家也允许改提示词）
 *   remove(id)          删除专家（内置不可删），返回 bool
 *   makeId()            生成一个 id（供外部预填用）
 */
(function () {
    'use strict';

    const STORAGE_KEY = 'llama-frontend-experts-v1';
    const CURRENT_KEY = 'llama-frontend-expert-current-v1';
    const DEFAULT_PROMPT = '你叫 AOBA，是一个非常 helpful 的助手。请用简洁、准确、友好的方式回答用户的问题。';

    // 内置专家：始终存在、不可删除（但可编辑提示词）
    function builtin() {
        return {
            id: 'general',
            name: '通用助手',
            desc: '默认专家，通用助手人设',
            prompt: DEFAULT_PROMPT,
            builtin: true
        };
    }

    function load() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : null;
            if (Array.isArray(parsed)) {
                const list = parsed
                    .filter(e => e && typeof e === 'object' && typeof e.id === 'string')
                    .map(e => ({
                        id: e.id,
                        name: typeof e.name === 'string' ? e.name : e.id,
                        desc: typeof e.desc === 'string' ? e.desc : '',
                        prompt: typeof e.prompt === 'string' ? e.prompt : '',
                        builtin: e.id === 'general'
                    }));
                // 确保内置专家存在；历史数据里 general 的 prompt 为空则补上默认提示词
                const general = list.find(e => e.id === 'general');
                if (!general) list.unshift(builtin());
                else if (!general.prompt) general.prompt = DEFAULT_PROMPT;
                return list;
            }
        } catch { }
        return [builtin()];
    }

    let experts = load();

    function persist() {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(experts)); } catch { }
    }

    function list() { return experts.map(e => ({ ...e })); }
    function get(id) {
        const e = experts.find(x => x.id === id);
        return e ? { ...e } : null;
    }
    function current() {
        try {
            const saved = localStorage.getItem(CURRENT_KEY);
            if (saved && experts.some(e => e.id === saved)) return saved;
        } catch { }
        return 'general';
    }
    function select(id) {
        if (!experts.some(e => e.id === id)) return false;
        try { localStorage.setItem(CURRENT_KEY, id); } catch { }
        window.dispatchEvent(new CustomEvent('llama-experts-changed', { detail: { type: 'select', id } }));
        return true;
    }
    function makeId() {
        return 'expert_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }
    function add(data) {
        const name = String((data && data.name) || '').trim();
        if (!name) return null;
        const e = {
            id: makeId(),
            name,
            desc: String((data && data.desc) || '').trim(),
            prompt: typeof (data && data.prompt) === 'string' ? data.prompt : '',
            builtin: false
        };
        experts.push(e);
        persist();
        window.dispatchEvent(new CustomEvent('llama-experts-changed', { detail: { type: 'add', id: e.id } }));
        return { ...e };
    }
    function update(id, patch) {
        const e = experts.find(x => x.id === id);
        if (!e) return false;
        if (patch && typeof patch.name === 'string' && patch.name.trim()) e.name = patch.name.trim();
        if (patch && typeof patch.desc === 'string') e.desc = patch.desc.trim();
        if (patch && typeof patch.prompt === 'string') e.prompt = patch.prompt;
        persist();
        window.dispatchEvent(new CustomEvent('llama-experts-changed', { detail: { type: 'update', id } }));
        return true;
    }
    function remove(id) {
        const e = experts.find(x => x.id === id);
        if (!e || e.builtin) return false;
        experts = experts.filter(x => x.id !== id);
        persist();
        if (current() === id) {
            try { localStorage.setItem(CURRENT_KEY, 'general'); } catch { }
        }
        window.dispatchEvent(new CustomEvent('llama-experts-changed', { detail: { type: 'remove', id } }));
        return true;
    }

    window.LlamaExperts = { list, get, current, select, add, update, remove, makeId };
})();
