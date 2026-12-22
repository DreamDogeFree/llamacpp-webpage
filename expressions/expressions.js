/*
 * 伙伴表情模块 —— 注册表与对外接口（类似 themes/themes.js 的主题机制）
 *
 * 开发者新增表情：只需要写一个 expr-xxx.js 文件，调用 BuddyExpressions.register(...)，
 * 然后在 index.html 里加一行 <script src="expressions/expr-xxx.js"></script> 引入即可。
 * 主程序 app.js 通过本接口自动发现表情，不需要改动任何主程序代码。
 *
 * 表情对象格式（详见 expressions/README 注释或 expr-smile.js 示例）：
 *   {
 *     id: 'smile',                 // 唯一标识，英文小写
 *     name: '笑脸',                // 显示名称
 *     palette: { 'Y': '#FFD93D', 'K': '#222428', '.': null },  // 字符->颜色，'.'=透明
 *     frames: {                    // 一帧或多帧；必须含 'open'
 *       open:  [ '....YYYY....', ... ],   // 每行等长的字符串数组
 *       blink: [ '....YYYY....', ... ]    // 可选：眨眼帧，有它才有眨眼动画
 *     }
 *   }
 *
 * 对外接口 window.BuddyExpressions:
 *   register(expr)         注册一个表情，返回规范化后的表情对象
 *   list()                 返回所有已注册表情的摘要 [{id,name,frames}]
 *   get(id)                按 id 返回完整表情对象，未找到返回 null
 *   current() / select(id) 当前选中的表情 id / 选择表情
 *   paletteOf(expr)        取表情调色板（含默认色）
 */
(function () {
    'use strict';

    const STORAGE_KEY = 'llama-frontend-buddy-expression-v1';
    const DEFAULT_PALETTE = { '.': null, 'Y': '#FFD93D', 'K': '#222428', 'S': '#FFE680' };

    const registry = new Map();   // id -> 规范化表情
    let currentId = null;

    function normalize(expr) {
        if (!expr || typeof expr !== 'object') throw new Error('表情必须是对象');
        if (!expr.id || typeof expr.id !== 'string') throw new Error('表情缺少 id');
        if (!expr.frames || typeof expr.frames !== 'object') throw new Error('表情 ' + expr.id + ' 缺少 frames');
        if (!expr.frames.open || !Array.isArray(expr.frames.open)) throw new Error('表情 ' + expr.id + ' 缺少 open 帧');

        // 校验所有帧都是矩形，且尺寸一致
        const size = expr.frames.open.length;
        for (const [frameName, rows] of Object.entries(expr.frames)) {
            if (!Array.isArray(rows) || rows.length !== size) {
                throw new Error('表情 ' + expr.id + ' 的 ' + frameName + ' 帧行数不一致');
            }
            for (const row of rows) {
                if (typeof row !== 'string' || row.length !== size) {
                    throw new Error('表情 ' + expr.id + ' 的 ' + frameName + ' 帧不是 ' + size + 'x' + size + ' 矩阵');
                }
            }
        }
        return {
            id: expr.id,
            name: expr.name || expr.id,
            desc: expr.desc || '',
            size,
            palette: Object.assign({}, DEFAULT_PALETTE, expr.palette || {}),
            frames: expr.frames
        };
    }

    function register(expr) {
        const normalized = normalize(expr);
        registry.set(normalized.id, normalized);
        if (!currentId) currentId = normalized.id;
        return normalized;
    }

    function find(id) { return registry.get(id) || null; }

    function list() {
        return Array.from(registry.values()).map(e => ({
            id: e.id, name: e.name, desc: e.desc, size: e.size,
            frames: Object.keys(e.frames)
        }));
    }

    function select(id) {
        if (!registry.has(id)) return false;
        currentId = id;
        try { localStorage.setItem(STORAGE_KEY, id); } catch { }
        return true;
    }

    function current() {
        // 优先使用 localStorage 里保存的选择（若该表情仍已注册）
        try {
            const saved = localStorage.getItem(STORAGE_KEY);
            if (saved && registry.has(saved)) { currentId = saved; return saved; }
        } catch { }
        if (currentId && registry.has(currentId)) return currentId;
        const first = registry.keys().next().value || null;
        return first;
    }

    window.BuddyExpressions = { register, list, get: find, current, select };
})();
