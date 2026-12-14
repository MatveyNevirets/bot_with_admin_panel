// HTTP-клиент API, форматирование, модалки, дроуэр и уведомления.

export const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const money = (n) => new Intl.NumberFormat('ru-RU').format(Number(n) || 0) + ' ₽';

export const pad = (n) => String(n).padStart(2, '0');
export const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const addDaysYmd = (s, n) => {
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
};

export function fmtDate(ymd) {
  if (!ymd) return '—';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', weekday: 'short' });
}

export function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts));
  return d.toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function fmtPhone(p) {
  if (!p) return '—';
  const m = String(p).match(/^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/);
  return m ? `+7 ${m[1]} ${m[2]}-${m[3]}-${m[4]}` : p;
}

export const STATUS = {
  new: 'Новая',
  confirmed: 'Подтверждена',
  completed: 'Состоялся',
  cancelled: 'Отменена',
  no_show: 'Неявка',
};

export const REVIEW_STATUS = {
  new: 'Новый',
  in_progress: 'В работе',
  resolved: 'Решено',
};

export const badge = (status, label) => `<span class="badge b-${esc(status)}">${esc(label || STATUS[status] || status)}</span>`;
export const starsHtml = (n) => `<span class="stars">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>`;

export async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'X-Requested-With': 'fetch' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Ошибка ${res.status}`);
    err.status = res.status;
    err.conflict = Boolean(data.conflict);
    throw err;
  }
  return data;
}

export function toast(text, type = '') {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = text;
  box.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

export function openModal(title, bodyHtml, footerHtml = '') {
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="backdrop" data-close-bg>
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>${esc(title)}</h3>
          <button class="btn btn-ghost btn-sm" data-close-modal aria-label="Закрыть">✕</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
        ${footerHtml ? `<div class="modal-foot">${footerHtml}</div>` : ''}
      </div>
    </div>`;
  root.querySelector('[data-close-modal]').onclick = closeModal;
  root.querySelector('[data-close-bg]').onclick = (e) => {
    if (e.target.hasAttribute('data-close-bg')) closeModal();
  };
  return root.querySelector('.modal');
}

export function closeModal() {
  document.getElementById('modal-root').innerHTML = '';
}

export function openDrawer(title, bodyHtml) {
  const root = document.getElementById('drawer-root');
  root.innerHTML = `
    <div class="drawer-backdrop" data-close-bg>
      <div class="drawer" role="dialog" aria-modal="true">
        <div class="drawer-head">
          <h3>${esc(title)}</h3>
          <button class="btn btn-ghost btn-sm" data-close-drawer aria-label="Закрыть">✕</button>
        </div>
        <div class="drawer-body">${bodyHtml}</div>
      </div>
    </div>`;
  root.querySelector('[data-close-drawer]').onclick = closeDrawer;
  root.querySelector('[data-close-bg]').onclick = (e) => {
    if (e.target.hasAttribute('data-close-bg')) closeDrawer();
  };
  return root.querySelector('.drawer');
}

export function closeDrawer() {
  document.getElementById('drawer-root').innerHTML = '';
}

export function formValues(form) {
  const obj = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') obj[el.name] = el.checked;
    else obj[el.name] = el.value;
  }
  return obj;
}
