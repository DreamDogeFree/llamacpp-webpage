export const STORAGE_KEY = 'llama-frontend-conversations-v1';
export const FOLDER_STORAGE_KEY = 'llama-frontend-folders-v1';
export const TRASH_STORAGE_KEY = 'llama-frontend-trash-v1';
export const MODEL_STORAGE_KEY = 'llama-frontend-model-v1';
export const UI_STATE_KEY = 'llama-frontend-ui-state-v1';
export const TOOL_LOG_STORAGE_KEY = 'llama-frontend-tool-logs-v1';
export const FILE_ICON_STYLE_KEY = 'llama-frontend-file-icon-style-v1';
export const NORMAL_HERO_TITLE = '有什么可以帮忙？';
export const TEMP_HERO_TITLE = '临时对话 · 有什么可以帮忙？';
// 开屏欢迎语：时段专属 5 句两种模式通用；非时段通用 5 句按聊天/工作模式各自独立
export const CHAT_GENERAL_HERO_GREETINGS = [
    '一个模糊的念头，也能长成好东西',
    '今天的好奇心，准备往哪儿撒？',
    '宇宙很大，眼前的难题未必有那么大',
    '世界很大，随便翻翻都有新发现',
    '别被空白页吓到，先随便写点再说'
];
export const WORK_GENERAL_HERO_GREETINGS = [
    '把一团乱麻，理成清清楚楚的一条线',
    '今天想把哪个想法落地成真？',
    '先拆一个小目标，剩下的慢慢来',
    '文件、代码、麻烦事，都放马过来',
    '脑子里的蓝图，是时候动工了'
];
export const TIME_HERO_GREETINGS = {
    morning: '早安，今天想从哪里开始？',
    noon: '午安，忙里偷闲聊两句吧',
    afternoon: '下午好，要不要一起理理思路？',
    evening: '晚上好，忙了一天，想聊点什么？',
    night: '夜深了，安静聊会儿天吧'
};
// 与 LlamaTray 托盘右键菜单「选择模型」中的显示名保持一致；
// alias 是 llama-server 启动参数里的 --alias（请求体 model 字段用）。
export const MODEL_OPTIONS = [
    { name: 'Qwen3.6-35B  Q4_K_M', alias: 'qwen' },
    { name: 'Qwen3.6-35B  Q4_K_P', alias: 'qwen' },
    { name: 'Qwen3.5- 4B  Q8', alias: 'game' },
    { name: 'Qwen4.0-35B  Q4_K_XL', alias: 'qwen' },
    { name: 'Qwen4.0-35B  Q4_K_M', alias: 'qwen' },
    { name: 'inkling', alias: 'inkling' },
    { name: 'nanbeige', alias: 'nanbeige' }
];
// “+”面板里的占位入口：具体逻辑后续再接。
export const COMMAND_OPTIONS = [
    {
        id: 'expert', label: '专家', hint: '为本次对话选择专家（系统提示词）',
        icon: '<circle cx="12" cy="8" r="3.2"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/>'
    },
    {
        id: 'skill', label: '技能', hint: '选择脚本包嵌入上下文（即将开放）',
        icon: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><path d="M16.5 13v8M12.5 17h8"/>'
    },
    {
        id: 'mode', label: '模式', hint: '对话 / 工作模式（即将开放）',
        icon: '<rect x="3" y="7" width="18" height="10" rx="5"/><circle cx="8" cy="12" r="2.5"/>'
    }
];
// 助手气泡“重新生成”的三种取向：前端以 system 消息注入，不写入会话记录
export const REGEN_INSTRUCTIONS = {
    short: '请把上一条回答改写得更简短一些，只保留关键结论。',
    detail: '请把上一条回答改写得更详细一些，补充必要背景、步骤和例子。',
    plain: '请去掉个性化表达，以客观、中性的语气重新回答。'
};
export const REGEN_LABELS = {
    short: '简短一点',
    detail: '详细一点',
    plain: '不个性化'
};
export const MAX_IMAGES_PER_MESSAGE = 9;
export const API_BASE = (() => {
    const explicit = new URLSearchParams(location.search).get('api') || window.LLAMA_API_BASE;
    if (explicit) return String(explicit).replace(/\/$/, '');
    const { hostname, port } = location;
    const isLocal = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
    // 由后端自身托管页面时（8090 真实后端 / 8091 mock）走同源
    if (isLocal && (port === '8090' || port === '8091')) return '';
    // 本地预览环境（内置预览面板等）没有同源后端，默认连本地 mock 后端。
    // 注：页面已改为原生 ES Module，必须经 http(s) 访问，file:// 双击打开不再可用。
    if (isLocal) return 'http://127.0.0.1:8091';
    return '';
})();
