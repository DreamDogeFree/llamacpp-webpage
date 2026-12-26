import { MODEL_OPTIONS, MODEL_STORAGE_KEY } from '../core/config.js';
import { els } from '../core/dom.js';
import { state } from '../core/store.js';
import { closeMenusExcept, registerMenu } from '../core/menus.js';

/* ===== 模型选择：自定义下拉面板（选项与托盘菜单一致，持久化到 localStorage） ===== */

export function getSelectedModel() {
    return MODEL_OPTIONS.find(m => m.name === state.selectedModelName) || MODEL_OPTIONS[0];
}

export function renderModelMenu() {
    if (!els.modelSelectMenu) return;
    const current = getSelectedModel();
    els.modelSelectMenu.innerHTML = '';
    for (const model of MODEL_OPTIONS) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'model-option' + (model.name === current.name ? ' active' : '');
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', model.name === current.name ? 'true' : 'false');
        item.dataset.model = model.name;

        const text = document.createElement('span');
        text.textContent = model.name;
        const check = document.createElement('span');
        check.className = 'model-option-check';
        check.textContent = '✓';
        item.appendChild(text);
        item.appendChild(check);

        item.addEventListener('click', event => {
            event.stopPropagation();
            selectModel(model.name);
            closeModelMenu();
        });
        els.modelSelectMenu.appendChild(item);
    }
    if (els.modelSelectLabel) els.modelSelectLabel.textContent = current.name;
}

export function selectModel(name) {
    const model = MODEL_OPTIONS.find(m => m.name === name);
    if (!model) return;
    state.selectedModelName = model.name;
    try { localStorage.setItem(MODEL_STORAGE_KEY, model.name); } catch { }
    if (els.modelSelectLabel) els.modelSelectLabel.textContent = model.name;
}

export function openModelMenu() {
    if (!els.modelSelectMenu) return;
    closeMenusExcept('modelMenu');
    renderModelMenu();
    state.modelMenuOpen = true;
    els.modelSelect.classList.add('open');
    els.modelSelectMenu.classList.remove('hidden');
    els.modelSelectBtn.setAttribute('aria-expanded', 'true');
    const active = els.modelSelectMenu.querySelector('.model-option.active');
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
}

export function closeModelMenu() {
    if (!state.modelMenuOpen || !els.modelSelectMenu) return;
    state.modelMenuOpen = false;
    els.modelSelect.classList.remove('open');
    els.modelSelectMenu.classList.add('hidden');
    els.modelSelectBtn.setAttribute('aria-expanded', 'false');
}

registerMenu('modelMenu', closeModelMenu);

export function toggleModelMenu() {
    if (state.modelMenuOpen) closeModelMenu();
    else openModelMenu();
}

export function initModelSelect() {
    if (!els.modelSelectBtn || !els.modelSelectMenu) return;
    if (els.modelSelectLabel) els.modelSelectLabel.textContent = getSelectedModel().name;
    els.modelSelectBtn.addEventListener('click', event => {
        event.stopPropagation();
        toggleModelMenu();
    });
    els.modelSelectMenu.addEventListener('click', event => event.stopPropagation());
}
