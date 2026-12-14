// Каркас Spatial Studio OS: верхняя телеметрия, Command Palette (Ctrl+K), плавающий док и SSE.
import { api, esc, toast, closeDrawer, closeModal } from './api.js?v=10';
import {
  renderDashboard, renderAppointments, renderSchedule, renderPatients,
  renderChat, renderReviews, renderRecalls, renderBroadcasts, renderCatalog,
  renderSettings, openAppointmentDrawer, openPatientDrawer, openNewAppointmentModal,
} from './views.js?v=10';

const appEl = document.getElementById('app');
const cmdRoot = document.getElementById('cmd-root');

let state = {
  user: null,
  meta: { clinic_name: 'Стоматология', bot_enabled: false, bot_username: '', ai_enabled: false },
  counters: { pending: 0, unread: 0, openNegative: 0 },
  sse: null,
  sseOnline: false,
  clockTimer: null,
};

const ICONS = {
  dashboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/></svg>',
  appointments: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="m9 14 2 2 4-4"/></svg>',
  schedule: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M9 14h.01M15 14h.01M9 18h.01M15 18h.01"/></svg>',
  patients: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.6-5.4A8.5 8.5 0 1 1 21 12z"/></svg>',
  reviews: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z"/></svg>',
  recalls: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>',
  broadcasts: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/></svg>',
  catalog: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M12 5v14M5 12h14"/><rect x="3" y="3" width="18" height="18" rx="4"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/></svg>',
};

const NAV = [
  { id: 'dashboard', label: 'Обзор', ownerOnly: true },
  { id: 'appointments', label: 'Записи и заявки', badgeKey: 'pending' },
  { id: 'schedule', label: 'Расписание' },
  { id: 'patients', label: 'Пациенты' },
  { id: 'chat', label: 'Чат', badgeKey: 'unread' },
  { id: 'reviews', label: 'Репутация', ownerOnly: true, badgeKey: 'openNegative', badgeDanger: true },
  { id: 'recalls', label: 'Реколлы' },
  { id: 'broadcasts', label: 'Рассылки', ownerOnly: true },
  { id: 'catalog', label: 'Врачи и услуги' },
  { id: 'settings', label: 'Настройки', ownerOnly: true },
];

function nowClockStr() {
  const d = new Date();
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const day = d.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${time} · ${day}`;
}

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || (state.user?.role === 'owner' ? 'dashboard' : 'schedule');
  const [pathPart, qsPart] = raw.split('?');
  const [section, param] = pathPart.split('/');
  const query = qsPart ? Object.fromEntries(new URLSearchParams(qsPart)) : {};
  return { section, param, query, raw };
}

function navigate(hash) {
  location.hash = '#' + hash;
}

function renderLogin() {
  clearInterval(state.clockTimer);
  appEl.innerHTML = `
    <div class="login-wrap">
      <div class="login-orb"></div>
      <div class="login-meta-bar">
        <span class="dot"></span>
        <span class="mono">${esc(nowClockStr())}</span>
      </div>
      <form class="login-card" id="login-form">
        <h1 class="login-title">${esc(state.meta.clinic_name)}</h1>
        <div class="login-sub">Вход в пульт управления клиникой</div>
        <div class="field"><label>Логин</label><input class="input" name="login" autocomplete="username" value="owner" required></div>
        <div class="field"><label>Пароль</label><input class="input" type="password" name="password" autocomplete="current-password" required autofocus></div>
        <div id="login-err" class="small" style="color:var(--danger);margin-bottom:12px"></div>
        <button class="btn btn-primary" style="width:100%;padding:11px">Войти в пульт</button>
      </form>
      <div class="login-footer-tags">
        <span>Ортодонтия и прикус</span>
        <span>Брекеты и элайнеры</span>
        <span>ЖК «Волга Парк»</span>
        <span>Ярославль</span>
      </div>
    </div>`;

  const form = appEl.querySelector('#login-form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const errEl = appEl.querySelector('#login-err');
    errEl.textContent = '';
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: { login: form.login.value.trim(), password: form.password.value },
      });
      state.user = res.user;
      startApp();
    } catch (err) {
      errEl.textContent = err.message;
    }
  };
}

function renderShell() {
  const items = NAV.filter((n) => !n.ownerOnly || state.user.role === 'owner');
  appEl.innerHTML = `
    <div class="spatial-shell">
      <header class="topbar">
        <div class="tb-left">
          <button class="btn btn-ghost btn-sm mob-nav-btn" id="mob-nav-btn" aria-label="Меню">☰</button>
          <a href="#${state.user.role === 'owner' ? 'dashboard' : 'schedule'}" class="tb-wordmark" id="tb-clinic-name">${esc(state.meta.clinic_name)}</a>
          <span class="tb-sep"></span>
          <span class="tb-clock" id="tb-clock">${esc(nowClockStr())}</span>
          <span class="tb-live" title="Статус живой связи с ботом">
            <span class="dot ${state.sseOnline ? '' : 'off'}" id="tb-dot"></span>
            <span id="tb-sse-txt">${state.sseOnline ? 'Live' : '...'}</span>
            <span id="tb-ai-pill" style="color:var(--accent);font-weight:600;${state.meta.ai_enabled ? '' : 'display:none'}">· AI</span>
          </span>
        </div>

        <button class="tb-cmd" id="btn-cmd" title="Быстрый поиск и команды (Ctrl+K)">
          <span>Быстрый переход или пациент...</span>
          <kbd>Ctrl K</kbd>
        </button>

        <div class="tb-right">
          <button class="btn btn-primary btn-sm" id="tb-quick-book">+ Записать</button>
          <div class="tb-user-chip">
            <span><strong>${esc(state.user.name || state.user.login)}</strong> <span class="tb-user-role">· ${state.user.role === 'owner' ? 'Владелец' : 'Админ'}</span></span>
            <button class="tb-logout" id="btn-logout">Выйти</button>
          </div>
        </div>
      </header>

      <div class="dock-backdrop" id="dock-back"></div>
      <div class="spatial-body">
        <aside class="left-rail" id="left-dock" aria-label="Навигация">
          <nav class="dock-nav">
            ${items.map((n) => `
              <button class="dock-item" data-nav="${n.id}" title="${esc(n.label)}">
                ${ICONS[n.id] || ''}
                <span class="dock-lbl">${esc(n.label)}</span>
                ${n.badgeKey ? `<span class="dock-badge ${n.badgeDanger ? 'danger' : ''}" data-badge="${n.badgeKey}" style="display:none">0</span>` : ''}
              </button>`).join('')}
          </nav>
          <div class="rail-foot">
            <div class="rail-status-row">
              <span>AI-консультант</span>
              <strong id="rail-ai-state" style="color:${state.meta.ai_enabled ? 'var(--ok)' : 'var(--muted)'}">${state.meta.ai_enabled ? '● Активен' : 'Выкл'}</strong>
            </div>
          </div>
        </aside>

        <main class="main" id="view"></main>
      </div>
    </div>`;

  const dock = appEl.querySelector('#left-dock');
  const back = appEl.querySelector('#dock-back');
  const closeMob = () => { dock.classList.remove('open'); back.classList.remove('open'); };
  appEl.querySelector('#mob-nav-btn').onclick = () => { dock.classList.toggle('open'); back.classList.toggle('open'); };
  back.onclick = closeMob;

  appEl.querySelectorAll('[data-nav]').forEach((b) => {
    b.onclick = () => { closeMob(); navigate(b.dataset.nav); };
  });
  appEl.querySelector('#tb-quick-book').onclick = () => openNewAppointmentModal({}, () => ctx.refresh());
  appEl.querySelector('#btn-cmd').onclick = openCommandPalette;
  appEl.querySelector('#btn-logout').onclick = async () => {
    if (state.sse) state.sse.close();
    clearInterval(state.clockTimer);
    await api('/api/auth/logout', { method: 'POST', body: {} });
    state.user = null;
    renderLogin();
  };

  clearInterval(state.clockTimer);
  state.clockTimer = setInterval(() => {
    const c = appEl.querySelector('#tb-clock');
    if (c) c.textContent = nowClockStr();
  }, 15_000);
}

// =====================================================================
// COMMAND PALETTE (Ctrl+K)
// =====================================================================
function closeCommandPalette() {
  cmdRoot.innerHTML = '';
}

function openCommandPalette() {
  if (!state.user) return;
  const items = NAV.filter((n) => !n.ownerOnly || state.user.role === 'owner');
  cmdRoot.innerHTML = `
    <div class="cmd-backdrop" data-cmd-bg>
      <div class="cmd-box" role="dialog" aria-modal="true">
        <div class="cmd-input-wrap">
          <input class="cmd-input" id="cmd-q" placeholder="Поиск пациента, раздела или действия..." autocomplete="off">
          <span class="mono small" style="color:var(--obsidian-muted)">ESC</span>
        </div>
        <div class="cmd-list" id="cmd-list"></div>
      </div>
    </div>`;
  cmdRoot.querySelector('[data-cmd-bg]').onclick = (e) => {
    if (e.target.hasAttribute('data-cmd-bg')) closeCommandPalette();
  };
  const input = cmdRoot.querySelector('#cmd-q');
  const listEl = cmdRoot.querySelector('#cmd-list');
  input.focus();

  let searchTimer = null;
  async function renderResults(qText = '') {
    const low = qText.trim().toLowerCase();
    const matchedNav = items.filter((n) => !low || n.label.toLowerCase().includes(low) || n.id.includes(low));
    let html = `
      <div class="cmd-group">Быстрые действия</div>
      <button class="cmd-row" data-act="new-appt"><span>+ Новая запись на приём</span><span class="mono small" style="opacity:.6">Действие</span></button>
    `;
    if (matchedNav.length) {
      html += `<div class="cmd-group">Разделы</div>` + matchedNav.map((n) =>
        `<button class="cmd-row" data-go="${n.id}"><span>${esc(n.label)}</span><span class="mono small" style="opacity:.5">#${n.id}</span></button>`,
      ).join('');
    }
    if (low.length >= 2) {
      try {
        const { rows } = await api(`/api/patients?search=${encodeURIComponent(qText.trim())}&limit=6`);
        if (rows.length) {
          html += `<div class="cmd-group">Пациенты</div>` + rows.map((p) =>
            `<button class="cmd-row" data-pt="${p.id}"><span>${esc(p.name || 'Без имени')}</span><span class="mono small" style="opacity:.7">${esc(p.phone || '')}</span></button>`,
          ).join('');
        }
      } catch {}
    }
    listEl.innerHTML = html;
    listEl.querySelector('[data-act="new-appt"]').onclick = () => {
      closeCommandPalette();
      openNewAppointmentModal({}, () => ctx.refresh());
    };
    listEl.querySelectorAll('[data-go]').forEach((b) => {
      b.onclick = () => { closeCommandPalette(); navigate(b.dataset.go); };
    });
    listEl.querySelectorAll('[data-pt]').forEach((b) => {
      b.onclick = () => { closeCommandPalette(); openPatientDrawer(Number(b.dataset.pt), ctx); };
    });
  }

  renderResults('');
  input.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => renderResults(input.value), 160);
  };
}

function updateBadges() {
  for (const [k, val] of Object.entries(state.counters)) {
    const b = appEl.querySelector(`[data-badge="${k}"]`);
    if (!b) continue;
    b.textContent = val;
    b.style.display = val > 0 ? '' : 'none';
  }
}

async function refreshCounters() {
  try {
    state.counters = await api('/api/counters');
    updateBadges();
  } catch {}
}

let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => renderCurrentView(), 300);
}

function connectSSE() {
  if (state.sse) state.sse.close();
  const es = new EventSource('/api/events');
  state.sse = es;

  const setDot = (on) => {
    state.sseOnline = on;
    const d = appEl.querySelector('#tb-dot');
    if (d) d.classList.toggle('off', !on);
    const txt = appEl.querySelector('#tb-sse-txt');
    if (txt) txt.textContent = on ? 'Live' : 'Офлайн';
  };

  es.addEventListener('ready', (e) => {
    setDot(true);
    try { state.counters = JSON.parse(e.data); updateBadges(); } catch {}
  });
  es.addEventListener('feed', (e) => {
    try {
      const ev = JSON.parse(e.data);
      if (ev.level === 'alert') toast(ev.title, 'err');
      else if (ev.level === 'action') toast(ev.title, 'ok');
    } catch {}
    refreshCounters();
    scheduleRefresh();
  });
  for (const evName of ['appointment', 'message', 'review', 'broadcast', 'stats']) {
    es.addEventListener(evName, () => {
      refreshCounters();
      scheduleRefresh();
    });
  }
  es.onerror = () => setDot(false);
}

const ctx = {
  get user() { return state.user; },
  get meta() { return state.meta; },
  navigate,
  refresh: () => renderCurrentView(),
  reloadMe: async () => {
    const me = await api('/api/auth/me');
    state.meta = { clinic_name: me.clinic_name, bot_enabled: me.bot_enabled, bot_username: me.bot_username, ai_enabled: me.ai_enabled };
    const nameEl = appEl.querySelector('#tb-clinic-name');
    if (nameEl) nameEl.textContent = me.clinic_name;
    const aiPill = appEl.querySelector('#tb-ai-pill');
    if (aiPill) aiPill.style.display = me.ai_enabled ? '' : 'none';
    const railAi = appEl.querySelector('#rail-ai-state');
    if (railAi) {
      railAi.textContent = me.ai_enabled ? '● Активен' : 'Выкл';
      railAi.style.color = me.ai_enabled ? 'var(--ok)' : 'var(--muted)';
    }
    document.title = `${me.clinic_name} — Пульт`;
  },
};

async function renderCurrentView() {
  if (!state.user) return;
  const view = appEl.querySelector('#view');
  if (!view) return;
  const { section, param, query } = parseHash();

  if (section === 'appointment' && param) {
    await renderAppointments(view, ctx);
    openAppointmentDrawer(Number(param), ctx);
    return;
  }
  if (section === 'patient' && param) {
    await renderPatients(view, ctx);
    openPatientDrawer(Number(param), ctx);
    return;
  }

  const navDef = NAV.find((n) => n.id === section);
  const effective = !navDef || (navDef.ownerOnly && state.user.role !== 'owner')
    ? (state.user.role === 'owner' ? 'dashboard' : 'schedule')
    : section;

  appEl.querySelectorAll('[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === effective));

  try {
    if (effective === 'dashboard') await renderDashboard(view, ctx);
    else if (effective === 'appointments') await renderAppointments(view, ctx, query);
    else if (effective === 'schedule') await renderSchedule(view, ctx);
    else if (effective === 'patients') await renderPatients(view, ctx);
    else if (effective === 'chat') await renderChat(view, ctx, param);
    else if (effective === 'reviews') await renderReviews(view, ctx);
    else if (effective === 'recalls') await renderRecalls(view, ctx);
    else if (effective === 'broadcasts') await renderBroadcasts(view, ctx);
    else if (effective === 'catalog') await renderCatalog(view, ctx);
    else if (effective === 'settings') await renderSettings(view, ctx);
  } catch (err) {
    if (err.status === 401) {
      state.user = null;
      return renderLogin();
    }
    view.innerHTML = `<div class="panel"><div class="empty"><strong>Не удалось загрузить раздел</strong>${esc(err.message)}</div></div>`;
  }
}

function startApp() {
  renderShell();
  connectSSE();
  refreshCounters();
  renderCurrentView();
}

window.addEventListener('hashchange', () => {
  closeDrawer();
  closeModal();
  closeCommandPalette();
  renderCurrentView();
});

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (cmdRoot.innerHTML) closeCommandPalette();
    else openCommandPalette();
  }
  if (e.key === 'Escape') {
    closeCommandPalette();
    closeModal();
    closeDrawer();
  }
});

(async function init() {
  try {
    const me = await api('/api/auth/me');
    state.meta = { clinic_name: me.clinic_name, bot_enabled: me.bot_enabled, bot_username: me.bot_username, ai_enabled: me.ai_enabled };
    document.title = `${me.clinic_name} — Пульт`;
    if (me.user) {
      state.user = me.user;
      startApp();
    } else {
      renderLogin();
    }
  } catch {
    renderLogin();
  }
})();
