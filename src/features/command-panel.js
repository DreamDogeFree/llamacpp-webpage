import { ensureConversation, getActiveConversation } from '../chat/conversations.js';
import { COMMAND_OPTIONS } from '../core/config.js';
import { els } from '../core/dom.js';
import { saveConversations, state } from '../core/store.js';
import { closeMenusExcept, registerMenu } from '../core/menus.js';
import { emit } from '../core/events.js';

/* ===== “+”面板：专家 / 技能 / 模式 占位入口 ===== */

export function renderCommandPanel() {
    if (!els.commandPanel) return;
    els.commandPanel.classList.remove('expert-mode');
    els.commandPanel.innerHTML = '';
    for (const cmd of COMMAND_OPTIONS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'command-btn';
        btn.setAttribute('role', 'menuitem');
        btn.dataset.command = cmd.id;
        btn.title = cmd.hint;

        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('width', '16');
        svg.setAttribute('height', '16');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');
        svg.innerHTML = cmd.icon;

        const label = document.createElement('span');
        label.textContent = cmd.label;
        btn.appendChild(svg);
        btn.appendChild(label);
        btn.addEventListener('click', event => {
            event.stopPropagation();
            if (cmd.id === 'expert') renderExpertPicker();
            // skill / mode 仍为占位
        });
        els.commandPanel.appendChild(btn);
    }
}

// 在 + 面板里展开专家选择器：每个对话单独选择，写入当前会话的 expertId。
export function renderExpertPicker() {
    if (!els.commandPanel || !window.LlamaExperts) return;
    const api = window.LlamaExperts;
    const conv = getActiveConversation();
    const activeId = (conv && conv.expertId) || 'general';
    els.commandPanel.innerHTML = '';
    els.commandPanel.classList.add('expert-mode');

    // 返回按钮
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'command-btn';
    back.title = '返回';
    back.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg><span>返回</span>';
    back.addEventListener('click', ev => { ev.stopPropagation(); renderCommandPanel(); });
    els.commandPanel.appendChild(back);

    for (const e of api.list()) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'command-btn' + (e.id === activeId ? ' selected' : '');
        btn.title = e.prompt || e.desc || e.name;
        btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.2"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/></svg>';
        const name = document.createElement('span');
        name.textContent = e.name;
        btn.appendChild(name);
        if (e.desc) {
            const desc = document.createElement('span');
            desc.className = 'command-btn-expert-desc';
            desc.textContent = e.desc;
            btn.appendChild(desc);
        }
        if (e.id === activeId) {
            const tick = document.createElement('span');
            tick.textContent = '✓';
            btn.appendChild(tick);
        }
        btn.addEventListener('click', ev => {
            ev.stopPropagation();
            // 新建对话界面还没有会话：用户既然选了专家就创建一个会话来承载它，
            // 之后 sendMessage 会复用这个会话，expertId 得以保留。
            const target = ensureConversation();
            if (target) {
                target.expertId = e.id;
                saveConversations();
                emit('workspace:render');
            }
            closeCommandPanel();
        });
        els.commandPanel.appendChild(btn);
    }
}

export function openCommandPanel() {
    if (!els.commandPanel || !els.commandMenuBtn) return;
    closeMenusExcept('commandPanel');
    renderCommandPanel();
    state.commandPanelOpen = true;
    els.commandPanel.classList.remove('hidden');
    els.commandMenuBtn.classList.add('active');
    els.commandMenuBtn.setAttribute('aria-expanded', 'true');
    // 聊天状态下输入框贴近屏幕底部，展开时把整个输入框上移，给面板腾出空间
    if (els.promptBox.parentElement === els.composerSlot) {
        els.composerSlot.classList.add('commands-open');
    } else if (els.hero) {
        els.hero.classList.add('commands-open');
    }
}

export function closeCommandPanel() {
    if (!state.commandPanelOpen || !els.commandPanel) return;
    state.commandPanelOpen = false;
    els.commandPanel.classList.add('hidden');
    if (els.commandMenuBtn) {
        els.commandMenuBtn.classList.remove('active');
        els.commandMenuBtn.setAttribute('aria-expanded', 'false');
    }
    if (els.composerSlot) els.composerSlot.classList.remove('commands-open');
    if (els.hero) els.hero.classList.remove('commands-open');
}

registerMenu('commandPanel', closeCommandPanel);

export function toggleCommandPanel() {
    if (state.commandPanelOpen) closeCommandPanel();
    else openCommandPanel();
}

export function initCommandPanel() {
    if (!els.commandMenuBtn || !els.commandPanel) return;
    els.commandMenuBtn.addEventListener('click', event => {
        event.stopPropagation();
        toggleCommandPanel();
    });
    els.commandPanel.addEventListener('click', event => event.stopPropagation());
}
