import { els } from '../core/dom.js';

/* ===== 设置面板：专家（系统提示词）管理，通过 LlamaExperts 接口 ===== */

export let expertEditingId = null; // null=新建；字符串=正在编辑该 id

export function renderExpertList() {
    if (!els.expertList || !window.LlamaExperts) return;
    const api = window.LlamaExperts;
    els.expertList.innerHTML = '';
    // 设置面板里只做"专家本身"的增删改；选择哪个专家属于单个对话，在 + 号菜单里操作。
    for (const e of api.list()) {
        const item = document.createElement('div');
        item.className = 'expert-item';

        const main = document.createElement('div');
        main.className = 'expert-item-main';
        const name = document.createElement('div');
        name.className = 'expert-item-name';
        name.textContent = e.name;
        const desc = document.createElement('div');
        desc.className = 'expert-item-desc';
        desc.textContent = e.desc || (e.prompt ? e.prompt.slice(0, 60) : '（无系统提示词）');
        main.appendChild(name);
        main.appendChild(desc);

        const actions = document.createElement('div');
        actions.className = 'expert-item-actions';
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'expert-icon-btn';
        editBtn.title = '编辑';
        editBtn.textContent = '✎';
        editBtn.addEventListener('click', ev => { ev.stopPropagation(); openExpertEditor(e.id); });
        actions.appendChild(editBtn);
        // 删除按钮（内置不可删）
        if (!e.builtin) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'expert-icon-btn danger';
            delBtn.title = '删除';
            delBtn.textContent = '×';
            delBtn.addEventListener('click', ev => {
                ev.stopPropagation();
                if (window.confirm('确定删除专家「' + e.name + '」吗？')) {
                    api.remove(e.id);
                    renderExpertList();
                }
            });
            actions.appendChild(delBtn);
        }

        item.appendChild(main);
        item.appendChild(actions);
        els.expertList.appendChild(item);
    }
}

export function openExpertEditor(id) {
    if (!els.expertEditor) return;
    expertEditingId = typeof id === 'string' ? id : null;
    const e = expertEditingId ? window.LlamaExperts.get(expertEditingId) : null;
    if (els.expertEditorTitle) els.expertEditorTitle.textContent = e ? '编辑专家 · ' + e.name : '新建专家';
    if (els.expertName) els.expertName.value = e ? e.name : '';
    if (els.expertDesc) els.expertDesc.value = e ? e.desc : '';
    if (els.expertPrompt) els.expertPrompt.value = e ? e.prompt : '';
    els.expertEditor.classList.remove('hidden');
    if (els.expertName) els.expertName.focus();
}

export function closeExpertEditor() {
    expertEditingId = null;
    if (els.expertEditor) els.expertEditor.classList.add('hidden');
}

export function saveExpert() {
    const api = window.LlamaExperts;
    if (!api || !els.expertName) return;
    const data = {
        name: els.expertName.value,
        desc: els.expertDesc ? els.expertDesc.value : '',
        prompt: els.expertPrompt ? els.expertPrompt.value : ''
    };
    if (!String(data.name).trim()) { window.alert('请填写专家名称'); els.expertName.focus(); return; }
    if (expertEditingId) api.update(expertEditingId, data);
    else api.add(data);
    closeExpertEditor();
    renderExpertList();
}
