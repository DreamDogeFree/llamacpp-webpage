/*
 * 一次性旧数据迁移（自动）。
 *
 * 背景：旧版页面是双击 index.html 以 file:// 打开的，对话保存在 file:// 源的 localStorage；
 * 新版经 http://127.0.0.1:8091 访问属于另一个源，浏览器不会共享 localStorage。
 *
 * 规则：引导入口 main.js 在加载应用主体前调用 trySeed()：
 *   - 若已迁移过（标记键存在）→ 直接返回；
 *   - 否则尝试读取站点根目录的 legacy-backup.json（legacy-export.html 导出格式）；
 *   - 读不到（404 / 格式不对 / 网络错误）→ 静默返回，不影响正常启动；
 *   - 读到 → 按与 legacy-import.html 相同的合并规则写入 localStorage，再写标记键。
 *
 * 注意：本模块不导入任何应用模块，避免在 store.js 初始化之前提前建立状态。
 */
const PREFIX = 'llama-frontend-';
const KEY_CONV = PREFIX + 'conversations-v1';
const KEY_FOLDER = PREFIX + 'folders-v1';
const KEY_TRASH = PREFIX + 'trash-v1';
const KEY_EXPERT = PREFIX + 'experts-v1';
const KEY_TOOL = PREFIX + 'tool-logs-v1';
const KEY_SEEDED = PREFIX + 'legacy-seeded-v1';
const SCALAR_KEYS = [
    PREFIX + 'model-v1', PREFIX + 'expert-current-v1',
    PREFIX + 'theme-v1', PREFIX + 'buddy-expression-v1'
];
const ARRAY_KEYS = [KEY_CONV, KEY_FOLDER, KEY_TRASH, KEY_EXPERT, KEY_TOOL];
const SEED_URL = './legacy-backup.json';

function parse(text) {
    try { return JSON.parse(text); } catch { return null; }
}

function readArray(key) {
    const v = parse(localStorage.getItem(key));
    return Array.isArray(v) ? v : null;
}

function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 存储不可用时忽略 */ }
}

// 按 id 合并数组：现有数据保留，导入数据只补缺；preferNewer 时同 id 取 updatedAt 较新的一份
function mergeArrayById(key, imported, preferNewer) {
    const byId = new Map();
    for (const item of readArray(key) || []) {
        if (item && item.id) byId.set(item.id, item);
    }
    for (const item of imported) {
        if (!item || !item.id) continue;
        const existing = byId.get(item.id);
        if (!existing) byId.set(item.id, item);
        else if (preferNewer && (Number(item.updatedAt) || 0) > (Number(existing.updatedAt) || 0)) byId.set(item.id, item);
    }
    const merged = Array.from(byId.values());
    if (preferNewer) merged.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    writeJson(key, merged);
}

function mergeLegacyData(data) {
    const convs = parse(data[KEY_CONV]);
    if (Array.isArray(convs)) mergeArrayById(KEY_CONV, convs, true);

    const folders = parse(data[KEY_FOLDER]);
    if (Array.isArray(folders)) mergeArrayById(KEY_FOLDER, folders, false);

    const trash = parse(data[KEY_TRASH]);
    if (Array.isArray(trash)) mergeArrayById(KEY_TRASH, trash, false);

    const experts = parse(data[KEY_EXPERT]);
    if (Array.isArray(experts)) mergeArrayById(KEY_EXPERT, experts, false);

    const logs = parse(data[KEY_TOOL]);
    if (logs && typeof logs === 'object' && !Array.isArray(logs)) {
        const cur = parse(localStorage.getItem(KEY_TOOL));
        const merged = cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {};
        for (const convId of Object.keys(logs)) {
            if (Array.isArray(logs[convId]) && (!Array.isArray(merged[convId]) || !merged[convId].length)) {
                merged[convId] = logs[convId];
            }
        }
        writeJson(KEY_TOOL, merged);
    }

    // 单值偏好：当前站点缺失时才写入，避免覆盖用户在新版里已改过的设置
    for (const key of SCALAR_KEYS) {
        if (typeof data[key] === 'string' && localStorage.getItem(key) === null) {
            try { localStorage.setItem(key, data[key]); } catch { /* ignore */ }
        }
    }
    // 其余未知的 llama-frontend-* 键：缺则补（ui-state 属于 sessionStorage，跳过）
    for (const key of Object.keys(data)) {
        if (!key.startsWith(PREFIX) || key === KEY_SEEDED) continue;
        if (ARRAY_KEYS.includes(key) || SCALAR_KEYS.includes(key)) continue;
        if (typeof data[key] === 'string' && localStorage.getItem(key) === null) {
            try { localStorage.setItem(key, data[key]); } catch { /* ignore */ }
        }
    }
}

export async function trySeed() {
    try {
        if (localStorage.getItem(KEY_SEEDED)) return;
        const res = await fetch(SEED_URL, { cache: 'no-store' });
        if (!res.ok) return;
        const bundle = await res.json();
        if (!bundle || bundle.kind !== 'legacy-localstorage-backup' || !bundle.data || typeof bundle.data !== 'object') return;
        mergeLegacyData(bundle.data);
        localStorage.setItem(KEY_SEEDED, new Date().toISOString());
        // 主题模块是经典脚本，在页面解析阶段就按（当时为空的）存储应用了默认主题；
        // 这里补一次 apply，让旧版选的主题立即生效，不必等下次刷新。
        const themeId = bundle.data[PREFIX + 'theme-v1'];
        try {
            if (typeof themeId === 'string' && window.LlamaThemes && typeof window.LlamaThemes.apply === 'function') {
                window.LlamaThemes.apply(themeId);
            }
        } catch { /* 主题应用失败不影响启动 */ }
        console.info('[legacy-seed] 已自动导入旧版数据：' + SEED_URL);
    } catch (error) {
        // 迁移失败不应影响正常启动
        console.warn('[legacy-seed] 自动导入旧数据失败：', error && error.message ? error.message : error);
    }
}
