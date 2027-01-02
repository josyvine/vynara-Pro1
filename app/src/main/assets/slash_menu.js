/**
 * Vynara Pro — Floating In-App "/" Command Picker Popup (Strictly Additive)
 *
 * Shows a tap-to-insert menu when the user types "/" at the start of either the
 * 3D Builder or Video Studio prompt input. Never modifies existing submit logic.
 */

const COMMANDS = [
  {
    cmd: '/assets-video ',
    label: '/assets-video',
    desc: 'Asset-First: sculpt every object one by one in Builder, then assemble a fresh video.'
  },
  {
    cmd: '/hybrid-video ',
    label: '/hybrid-video',
    desc: 'Hybrid: build base video first (e.g. sea/sky), then add sculpted objects with /add-asset.'
  },
  {
    cmd: '/add-asset ',
    label: '/add-asset',
    desc: 'Sculpt new object(s) in Asset Studio and inject into the running video without clearing.'
  },
  {
    cmd: '/hunyuan ',
    label: '/hunyuan',
    desc: 'Generate a textured PBR .glb hero asset on your own Kaggle Hunyuan3D 2.1 GPU server.'
  }
];

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function initSlashCommandMenu(inputIds = ['prompt-input', 'vid-prompt-input']) {
  if (typeof document === 'undefined') return null;

  const menu = document.createElement('div');
  menu.id = 'vynara-slash-menu';
  menu.className = 'slash-menu';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', 'Vynara slash commands');
  document.body.appendChild(menu);

  let activeInput = null;

  function hide() {
    menu.classList.remove('open');
    activeInput = null;
  }

  function positionAbove(inp) {
    const rect = inp.getBoundingClientRect();
    const bottomPx = Math.max(12, window.innerHeight - rect.top + 10);
    menu.style.bottom = `${bottomPx}px`;
    menu.style.top = 'auto';
  }

  function renderFor(inp) {
    const val = String(inp.value || '');
    const m = val.match(/^\s*\/([a-z-]*)$/i);
    if (!m) { hide(); return; }
    const q = m[1].toLowerCase();
    const hits = COMMANDS.filter((c) => !q || c.label.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q));
    if (hits.length === 0) { hide(); return; }

    activeInput = inp;
    positionAbove(inp);
    menu.innerHTML = `<div class="slash-menu-hdr">Vynara Commands</div>` + hits.map((c) => `
      <button type="button" class="slash-item" data-cmd="${esc(c.cmd)}" role="option">
        <span class="slash-cmd">${esc(c.label)}</span>
        <span class="slash-desc">${esc(c.desc)}</span>
      </button>
    `).join('');
    menu.classList.add('open');
  }

  menu.addEventListener('pointerdown', (ev) => {
    const btn = ev.target.closest('button[data-cmd]');
    if (!btn || !activeInput) return;
    ev.preventDefault();
    const cmd = btn.dataset.cmd || '';
    activeInput.value = cmd;
    activeInput.dispatchEvent(new Event('input', { bubbles: true }));
    activeInput.focus();
    const pos = cmd.length;
    try { activeInput.setSelectionRange(pos, pos); } catch {}
    hide();
  });

  for (const id of inputIds) {
    const inp = document.getElementById(id);
    if (!inp) continue;
    inp.addEventListener('input', () => renderFor(inp));
    inp.addEventListener('focus', () => renderFor(inp));
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') hide();
    });
    inp.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.activeElement !== activeInput) hide();
      }, 140);
    });
  }

  document.addEventListener('click', (ev) => {
    if (!menu.classList.contains('open')) return;
    if (ev.target === activeInput || menu.contains(ev.target)) return;
    hide();
  });

  return { hide, renderFor };
}
