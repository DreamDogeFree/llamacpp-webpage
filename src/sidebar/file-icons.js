/*
 * 左侧“文件”模式的文件 / 文件夹图标渲染。
 *
 * 三套内置图标风格（全部离线放在 vendor/file-icons/ 下，MIT 许可）：
 *   - catppuccin：柔和粉彩线条，随明暗主题自动切换 mocha / latte 两套风味
 *   - material  ：Material Icon Theme，现代扁平、色彩鲜明
 *   - vscode    ：vscode-icons，高饱和经典风格
 * 风格选择保存在 localStorage（跨会话保留）；图标资源缺失时回退到内联 SVG，不影响功能。
 */
import { FILE_ICON_STYLE_KEY } from '../core/config.js';
import { emit } from '../core/events.js';
import { fileIconKey, folderIconKey } from './file-icon-map.js';

export const FILE_ICON_STYLES = [
    { id: 'catppuccin', name: 'Catppuccin', desc: '柔和粉彩 · 随明暗主题切换 Latte / Mocha' },
    { id: 'material', name: 'Material', desc: '现代扁平 · 色彩鲜明、覆盖全面' },
    { id: 'vscode', name: 'vscode-icons', desc: '高饱和经典 · 辨识度最高' }
];

const STYLE_IDS = FILE_ICON_STYLES.map(style => style.id);
const DEFAULT_STYLE = 'catppuccin';
const ICON_BASE = './vendor/file-icons/';

const FOLDER_FALLBACK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h9A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>';
const FILE_FALLBACK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>';

export function getFileIconStyle() {
    try {
        const saved = localStorage.getItem(FILE_ICON_STYLE_KEY);
        if (STYLE_IDS.includes(saved)) return saved;
    } catch { /* ignore */ }
    return DEFAULT_STYLE;
}

// Catppuccin 有明暗两套风味：浅色主题 day 用 latte，其余深色主题用 mocha
function catppuccinFlavor() {
    return document.documentElement.getAttribute('data-theme') === 'day' ? 'latte' : 'mocha';
}

export function fileIconUrl(key, style = getFileIconStyle()) {
    if (style === 'catppuccin') return `${ICON_BASE}catppuccin/${catppuccinFlavor()}/${key}.svg`;
    return `${ICON_BASE}${style}/${key}.svg`;
}

export function setFileIconStyle(style) {
    if (!STYLE_IDS.includes(style)) return;
    try { localStorage.setItem(FILE_ICON_STYLE_KEY, style); } catch { /* ignore */ }
    emit('workspace:render');
    document.dispatchEvent(new CustomEvent('llama-file-icon-change', { detail: { style } }));
}

// 生成文件树行里的图标容器：<span class="ftree-icon"><img class="ftree-icon-img" ...></span>
export function createFileIconElement(name, isDir = false, expanded = false) {
    const icon = document.createElement('span');
    icon.className = 'ftree-icon';
    const key = isDir ? folderIconKey(name, expanded) : fileIconKey(name);
    const img = document.createElement('img');
    img.className = 'ftree-icon-img';
    img.alt = '';
    img.width = 16;
    img.height = 16;
    img.draggable = false;
    img.decoding = 'async';
    img.src = fileIconUrl(key);
    img.addEventListener('error', () => {
        icon.innerHTML = isDir ? FOLDER_FALLBACK_SVG : FILE_FALLBACK_SVG;
    }, { once: true });
    icon.appendChild(img);
    return icon;
}

// Catppuccin 风味跟随主题：切换到 day 时重绘文件树（其它风格不受影响）
document.addEventListener('llama-theme-change', () => {
    if (getFileIconStyle() === 'catppuccin') emit('workspace:render');
});
