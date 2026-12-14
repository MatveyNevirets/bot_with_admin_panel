// Все экраны и модальные окна админ-панели.
import {
  api, esc, money, todayYmd, addDaysYmd, fmtDate, fmtDateTime, fmtPhone,
  STATUS, REVIEW_STATUS, badge, starsHtml, toast, openModal, closeModal, openDrawer, closeDrawer, formValues,
} from './api.js?v=10';

const WEEKDAYS = [
  [1, 'Пн'], [2, 'Вт'], [3, 'Ср'], [4, 'Чт'], [5, 'Пт'], [6, 'Сб'], [0, 'Вс'],
];

// Общий кэш справочников (врачи + услуги)
let catalogCache = { doctors: [], services: [] };
export async function loadCatalog() {
  const [doctors, services] = await Promise.all([api('/api/doctors'), api('/api/services')]);
  catalogCache = { doctors, services };
  return catalogCache;
}

// =====================================================================
// МОДАЛКА: НОВАЯ ЗАПИСЬ (с подсказкой свободных слотов)
// =====================================================================
export async function openNewAppointmentModal(prefill = {}, onDone = () => {}) {
  await loadCatalog();
  const docs = catalogCache.doctors.filter((d) => d.active);
  const srvs = catalogCache.services.filter((s) => s.active);
  const date = prefill.date || todayYmd();

  const body = `
    <form id="new-appt-form">
      ${prefill.patient_id
        ? `<input type="hidden" name="patient_id" value="${prefill.patient_id}">
           <div class="field"><label>Пациент</label><div><strong>${esc(prefill.patient_name)}</strong> ${esc(fmtPhone(prefill.patient_phone))}</div></div>`
        : `<div class="field-row">
             <div class="field"><label>Имя пациента *</label><input class="input" name="patient_name" required placeholder="Иван Иванов"></div>
             <div class="field"><label>Телефон *</label><input class="input" name="patient_phone" required placeholder="+7 999 123-45-67"></div>
           </div>`}
      <div class="field-row">
        <div class="field"><label>Услуга</label>
          <select class="input" name="service_id">
            <option value="">Без привязки к услуге (30 мин)</option>
            ${srvs.map((s) => `<option value="${s.id}" ${String(prefill.service_id) === String(s.id) ? 'selected' : ''}>${esc(s.name)} (${s.duration_min} мин)</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Врач *</label>
          <select class="input" name="doctor_id" required>
            ${docs.map((d) => `<option value="${d.id}" ${String(prefill.doctor_id) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="field-row">
        <div class="field"><label>Дата *</label><input class="input" type="date" name="date" value="${esc(date)}" required></div>
        <div class="field"><label>Время *</label><input class="input" type="time" name="start_time" value="${esc(prefill.start_time || '10:00')}" required></div>
      </div>
      <div class="field">
        <label>Свободные окна врача на выбранную дату</label>
        <div class="slot-chips" id="modal-slots"><span class="muted small">Загрузка...</span></div>
      </div>
      <div class="field"><label>Заметка для клиники</label><input class="input" name="admin_note" placeholder="Например: записался по телефону"></div>
      <label class="check"><input type="checkbox" name="notify" checked> Уведомить пациента в Telegram (если привязан)</label>
    </form>`;
  const modal = openModal('Новая запись', body, `<button class="btn" data-cancel>Отмена</button><button class="btn btn-primary" form="new-appt-form">Записать</button>`);
  modal.querySelector('[data-cancel]').onclick = closeModal;
  const form = modal.querySelector('#new-appt-form');

  async function refreshSlots() {
    const did = form.doctor_id.value;
    const dt = form.date.value;
    const sid = form.service_id.value;
    const box = modal.querySelector('#modal-slots');
    if (!did || !dt) return (box.innerHTML = '');
    try {
      const { slots } = await api(`/api/slots?doctor_id=${did}&date=${dt}&service_id=${sid}`);
      if (!slots.length) {
        box.innerHTML = `<span class="muted small">Нет свободных окон по графику (можно ввести время вручную)</span>`;
        return;
      }
      box.innerHTML = slots
        .map((t) => `<button type="button" class="slot-chip ${form.start_time.value === t ? 'active' : ''}" data-slot="${t}">${t}</button>`)
        .join('');
      box.querySelectorAll('[data-slot]').forEach((b) => {
        b.onclick = () => {
          form.start_time.value = b.dataset.slot;
          box.querySelectorAll('.slot-chip').forEach((x) => x.classList.remove('active'));
          b.classList.add('active');
        };
      });
    } catch {
      box.innerHTML = '';
    }
  }
  form.doctor_id.onchange = refreshSlots;
  form.date.onchange = refreshSlots;
  form.service_id.onchange = refreshSlots;
  refreshSlots();

  form.onsubmit = async (e) => {
    e.preventDefault();
    const payload = formValues(form);
    const submit = async (force = false) => {
      await api('/api/appointments', { method: 'POST', body: { ...payload, force } });
      closeModal();
      toast('Запись создана', 'ok');
      onDone();
    };
    try {
      await submit(false);
    } catch (err) {
      if (err.conflict && confirm(err.message)) {
        try { await submit(true); } catch (e2) { toast(e2.message, 'err'); }
      } else {
        toast(err.message, 'err');
      }
    }
  };
}

// =====================================================================
// ДРОУЭР: КАРТОЧКА ЗАПИСИ / ЗАЯВКИ
// =====================================================================
export async function openAppointmentDrawer(id, ctx) {
  await loadCatalog();
  const a = await api(`/api/appointments/${id}`);
  const docs = catalogCache.doctors.filter((d) => d.active);
  const srvs = catalogCache.services.filter((s) => s.active);
  const isOpen = ['new', 'confirmed'].includes(a.status);
  const needsSlot = !a.date || a.status === 'new';

  const photoHtml = a.photo_file_id
    ? `<div style="margin:10px 0"><div class="muted small" style="margin-bottom:5px">Прикреплённое фото/снимок:</div>
       <a href="/api/tg-file/${encodeURIComponent(a.photo_file_id)}" target="_blank">
         <img src="/api/tg-file/${encodeURIComponent(a.photo_file_id)}" style="max-width:100%;max-height:240px;border-radius:8px;border:1px solid var(--border)">
       </a></div>`
    : '';

  const html = `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      ${badge(a.status)}
      ${a.urgent ? '<span class="badge b-danger">🔥 Острая боль</span>' : ''}
      ${a.patient_confirmed_at ? '<span class="badge b-completed">Пациент подтвердил явку</span>' : ''}
      <span class="muted small" style="margin-left:auto">#${a.id} · ${a.source === 'ai' ? '🤖 Через AI' : a.source === 'bot' ? 'Из бота' : 'Вручную'}</span>
    </div>

    <dl class="detail-kv">
      <dt>Пациент</dt>
      <dd>
        <a href="#patient/${a.patient_id}" data-open-patient="${a.patient_id}"><strong>${esc(a.patient_name || 'Без имени')}</strong></a>
        <div class="mono muted">${esc(fmtPhone(a.patient_phone))}${a.tg_username ? ` · @${esc(a.tg_username)}` : ''}</div>
      </dd>
      <dt>Услуга</dt><dd>${esc(a.service_name || (a.kind === 'request' ? 'Заявка на консультацию' : 'Не указана'))}</dd>
      <dt>Врач</dt><dd>${esc(a.doctor_name || 'Не назначен')}</dd>
      <dt>Дата и время</dt><dd class="mono">${a.date ? `${esc(fmtDate(a.date))} · ${esc(a.start_time)}–${esc(a.end_time)}` : 'Время ещё не назначено'}</dd>
      ${a.preferred ? `<dt>Удобное время</dt><dd>${esc(a.preferred)}</dd>` : ''}
      ${a.amount ? `<dt>Сумма чека</dt><dd class="mono"><strong>${money(a.amount)}</strong></dd>` : ''}
      ${a.cancel_reason ? `<dt>Причина отмены</dt><dd>${esc(a.cancel_reason)}</dd>` : ''}
    </dl>

    ${a.complaint ? `<div class="panel" style="padding:12px 14px;background:var(--surface-alt);margin-bottom:12px">
      <div class="muted small" style="margin-bottom:4px">Жалоба / комментарий пациента</div>
      <div style="white-space:pre-wrap">${esc(a.complaint)}</div>
    </div>` : ''}
    ${a.ai_summary ? `<div class="panel" style="padding:12px 14px;background:var(--accent-soft);border-color:#c2ded7;margin-bottom:12px">
      <div class="small" style="color:var(--accent);font-weight:600;margin-bottom:4px">🤖 Выжимка AI-консультанта</div>
      <div style="white-space:pre-wrap">${esc(a.ai_summary)}</div>
    </div>` : ''}
    ${photoHtml}

    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      ${a.tg_id ? `<button class="btn btn-sm" data-goto-chat="${a.patient_id}">💬 Написать пациенту</button>` : ''}
      <button class="btn btn-sm" data-open-patient="${a.patient_id}">Карточка пациента</button>
    </div>

    <hr class="section-divider">

    ${isOpen ? `
      <form id="drawer-slot-form">
        <h4 style="margin-bottom:10px">${a.status === 'new' ? 'Подтвердить запись (и назначить время)' : 'Перенести или изменить запись'}</h4>
        <div class="field-row">
          <div class="field"><label>Врач</label>
            <select class="input" name="doctor_id" required>
              <option value="">Выберите врача</option>
              ${docs.map((d) => `<option value="${d.id}" ${a.doctor_id === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label>Услуга</label>
            <select class="input" name="service_id">
              <option value="">Без услуги</option>
              ${srvs.map((s) => `<option value="${s.id}" ${a.service_id === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field-row">
          <div class="field"><label>Дата</label><input class="input" type="date" name="date" value="${esc(a.date || todayYmd())}" required></div>
          <div class="field"><label>Время</label><input class="input" type="time" name="start_time" value="${esc(a.start_time || '10:00')}" required></div>
        </div>
        <div class="field"><label>Заметка клиники</label><input class="input" name="admin_note" value="${esc(a.admin_note || '')}" placeholder="Внутренняя пометка"></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${a.status === 'new'
            ? `<button type="submit" class="btn btn-primary" data-act="confirm">✅ Подтвердить и уведомить</button>`
            : `<button type="submit" class="btn btn-primary" data-act="save">Сохранить изменения</button>`}
        </div>
      </form>

      ${a.date ? `
        <hr class="section-divider">
        <form id="drawer-complete-form">
          <h4 style="margin-bottom:10px">Завершить визит</h4>
          <div class="field-row">
            <div class="field"><label>Сумма оплаты, ₽</label><input class="input" type="number" name="amount" min="0" placeholder="${a.price_from || 5000}"></div>
            <div class="field"><label>Напомнить о профосмотре через (мес.)</label><input class="input" type="number" name="recall_months" min="0" max="36" value="6"></div>
          </div>
          <div class="field"><label>Рекомендации врача (отправятся пациенту в бот)</label>
            <textarea class="input" name="recommendations" placeholder="Например: не есть 2 часа, полоскать ромашкой..."></textarea>
          </div>
          <button class="btn btn-ok">Визит состоялся</button>
        </form>` : ''}

      <hr class="section-divider">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${a.date ? `<button class="btn btn-danger-soft btn-sm" id="btn-noshow">Отметить неявку</button>` : ''}
        <button class="btn btn-danger-soft btn-sm" id="btn-cancel-appt">Отменить запись</button>
      </div>
    ` : `
      ${a.recommendations ? `<div class="field"><label>Отправленные рекомендации</label><div class="panel" style="padding:10px 12px">${esc(a.recommendations)}</div></div>` : ''}
      <button class="btn btn-sm" id="btn-reopen">Вернуть в подтверждённые</button>
    `}`;

  const drawer = openDrawer(a.kind === 'request' && !a.date ? 'Заявка пациента' : 'Запись на приём', html);

  drawer.querySelectorAll('[data-open-patient]').forEach((el) => {
    el.onclick = (e) => {
      e.preventDefault();
      openPatientDrawer(Number(el.dataset.openPatient), ctx);
    };
  });
  const chatBtn = drawer.querySelector('[data-goto-chat]');
  if (chatBtn) {
    chatBtn.onclick = () => {
      closeDrawer();
      ctx.navigate(`chat/${chatBtn.dataset.gotoChat}`);
    };
  }

  const slotForm = drawer.querySelector('#drawer-slot-form');
  if (slotForm) {
    slotForm.onsubmit = async (e) => {
      e.preventDefault();
      const data = formValues(slotForm);
      const isConfirm = a.status === 'new';
      const sendReq = async (force = false) => {
        if (isConfirm) await api(`/api/appointments/${a.id}/confirm`, { method: 'POST', body: { ...data, force } });
        else await api(`/api/appointments/${a.id}`, { method: 'PATCH', body: { ...data, force } });
        toast(isConfirm ? 'Запись подтверждена, пациент уведомлён' : 'Запись обновлена', 'ok');
        closeDrawer();
        ctx.refresh();
      };
      try {
        await sendReq(false);
      } catch (err) {
        if (err.conflict && confirm(err.message)) {
          try { await sendReq(true); } catch (e2) { toast(e2.message, 'err'); }
        } else {
          toast(err.message, 'err');
        }
      }
    };
  }

  const compForm = drawer.querySelector('#drawer-complete-form');
  if (compForm) {
    compForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api(`/api/appointments/${a.id}/complete`, { method: 'POST', body: formValues(compForm) });
        toast('Визит завершён. Запрос отзыва и реколл запланированы.', 'ok');
        closeDrawer();
        ctx.refresh();
      } catch (err) {
        toast(err.message, 'err');
      }
    };
  }

  const noShowBtn = drawer.querySelector('#btn-noshow');
  if (noShowBtn) {
    noShowBtn.onclick = async () => {
      if (!confirm('Отметить неявку пациента?')) return;
      await api(`/api/appointments/${a.id}/no-show`, { method: 'POST', body: {} });
      toast('Отмечена неявка');
      closeDrawer();
      ctx.refresh();
    };
  }

  const cancelBtn = drawer.querySelector('#btn-cancel-appt');
  if (cancelBtn) {
    cancelBtn.onclick = async () => {
      const reason = prompt('Причина отмены (будет отправлена пациенту, можно оставить пустой):', '');
      if (reason === null) return;
      await api(`/api/appointments/${a.id}/cancel`, { method: 'POST', body: { reason } });
      toast('Запись отменена, пациент уведомлён');
      closeDrawer();
      ctx.refresh();
    };
  }

  const reopenBtn = drawer.querySelector('#btn-reopen');
  if (reopenBtn) {
    reopenBtn.onclick = async () => {
      await api(`/api/appointments/${a.id}/reopen`, { method: 'POST', body: {} });
      toast('Запись возвращена в работу', 'ok');
      closeDrawer();
      ctx.refresh();
    };
  }
}

// =====================================================================
// ДРОУЭР: КАРТОЧКА ПАЦИЕНТА (мини-CRM)
// =====================================================================
export async function openPatientDrawer(id, ctx) {
  const data = await api(`/api/patients/${id}`);
  const p = data.patient;
  const html = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;flex-wrap:wrap">
      <div>
        <div style="font-size:17px;font-weight:600">${esc(p.name || 'Без имени')}</div>
        <div class="mono muted">${esc(fmtPhone(p.phone))}${p.tg_username ? ` · @${esc(p.tg_username)}` : ''}</div>
      </div>
      <div style="display:flex;gap:6px">
        <button class="btn btn-primary btn-sm" id="pt-book">+ Записать</button>
        ${p.tg_id ? `<button class="btn btn-sm" id="pt-chat">💬 Чат</button>` : ''}
      </div>
    </div>

    ${data.total_spent !== null ? `<div class="panel" style="padding:10px 14px;background:var(--surface-alt);margin-bottom:14px;display:flex;justify-content:space-between">
      <span class="muted">Всего оплачено в клинике</span><strong class="mono">${money(data.total_spent)}</strong>
    </div>` : ''}

    <form id="pt-edit-form">
      <div class="field-row">
        <div class="field"><label>Имя</label><input class="input" name="name" value="${esc(p.name)}"></div>
        <div class="field"><label>Телефон</label><input class="input" name="phone" value="${esc(p.phone)}"></div>
      </div>
      <div class="field"><label>Теги (через запятую)</label><input class="input" name="tags" value="${esc(p.tags)}" placeholder="VIP, Ортодонтия, Профгигиена"></div>
      <div class="field"><label>Заметка клиники</label><textarea class="input" name="note">${esc(p.note)}</textarea></div>
      <button class="btn btn-primary btn-sm">Сохранить карточку</button>
    </form>

    <hr class="section-divider">
    <h4 style="margin-bottom:8px">История визитов (${data.appointments.length})</h4>
    ${data.appointments.length ? data.appointments.map((a) => `
      <div style="padding:9px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:10px;cursor:pointer" data-open-appt="${a.id}">
        <div>
          <div><strong>${esc(a.service_name || 'Заявка')}</strong></div>
          <div class="muted small">${a.date ? `${esc(fmtDate(a.date))} ${esc(a.start_time)}` : esc(fmtDateTime(a.created_at))}${a.doctor_name ? ` · ${esc(a.doctor_name)}` : ''}</div>
        </div>
        <div style="text-align:right">
          ${badge(a.status)}
          ${a.amount ? `<div class="mono small" style="margin-top:3px">${money(a.amount)}</div>` : ''}
        </div>
      </div>`).join('') : '<div class="muted small">Записей ещё не было</div>'}

    ${ctx.user.role === 'owner' ? `<hr class="section-divider"><button class="btn btn-danger-soft btn-sm" id="pt-del">Удалить пациента</button>` : ''}
  `;

  const drawer = openDrawer('Карточка пациента', html);
  drawer.querySelector('#pt-book').onclick = () => {
    closeDrawer();
    openNewAppointmentModal({ patient_id: p.id, patient_name: p.name, patient_phone: p.phone }, () => ctx.refresh());
  };
  const chatBtn = drawer.querySelector('#pt-chat');
  if (chatBtn) chatBtn.onclick = () => { closeDrawer(); ctx.navigate(`chat/${p.id}`); };

  drawer.querySelector('#pt-edit-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api(`/api/patients/${p.id}`, { method: 'PATCH', body: formValues(e.target) });
      toast('Карточка сохранена', 'ok');
      ctx.refresh();
    } catch (err) { toast(err.message, 'err'); }
  };

  drawer.querySelectorAll('[data-open-appt]').forEach((el) => {
    el.onclick = () => openAppointmentDrawer(Number(el.dataset.openAppt), ctx);
  });

  const delBtn = drawer.querySelector('#pt-del');
  if (delBtn) {
    delBtn.onclick = async () => {
      if (!confirm(`Удалить пациента ${p.name} и всю его историю?`)) return;
      await api(`/api/patients/${p.id}`, { method: 'DELETE' });
      toast('Пациент удалён');
      closeDrawer();
      ctx.refresh();
    };
  }
}

// =====================================================================
// 1. ДАШБОРД ВЛАДЕЛЬЦА
// =====================================================================
let dashDays = 30;
export async function renderDashboard(el, ctx) {
  const to = todayYmd();
  const from = addDaysYmd(to, -(dashDays - 1));
  const [dash, att, feedRows] = await Promise.all([
    api(`/api/dashboard?from=${from}&to=${to}`),
    api('/api/attention'),
    api('/api/feed?limit=18'),
  ]);
  const k = dash.kpi;

  // SVG-график визитов/выручки встроен прямо в тёмный Bento-герой
  const maxRev = Math.max(1, ...dash.series.map((s) => s.revenue));
  const maxVis = Math.max(1, ...dash.series.map((s) => s.visits + s.bookings));
  const barW = Math.max(4, Math.floor(560 / Math.max(1, dash.series.length)) - 3);
  const svgW = Math.max(280, dash.series.length * (barW + 3));
  const bars = dash.series
    .map((s, i) => {
      const h = s.revenue > 0 ? Math.max(8, Math.round((s.revenue / maxRev) * 102)) : Math.max(3, Math.round(((s.visits + s.bookings) / maxVis) * 28));
      const x = i * (barW + 3);
      const color = s.revenue > 0 ? '#a8e0f7' : 'rgba(255,255,255,0.16)';
      return `<rect x="${x}" y="${116 - h}" width="${barW}" height="${h}" rx="3" fill="${color}"><title>${s.date}: визитов ${s.visits}, заявок ${s.bookings}, выручка ${money(s.revenue)}</title></rect>`;
    })
    .join('');

  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Обзор клиники</h1>
        <p class="muted small">Показатели, расписание дня и живой поток событий · ${esc(from)} — ${esc(to)}</p>
      </div>
      <div class="page-actions">
        <div class="pills">
          ${[1, 7, 30, 90].map((d) => `<button class="pill ${dashDays === d ? 'active' : ''}" data-days="${d}">${d === 1 ? 'Сегодня' : `${d} дн.`}</button>`).join('')}
        </div>
        <button class="btn btn-primary" id="dash-new-appt">+ Новая запись</button>
      </div>
    </div>

    ${!ctx.meta.bot_enabled ? `<div class="alert-box">Telegram-бот пока не подключён — укажите <code>BOT_TOKEN</code> в файле <code>.env</code> и перезапустите сервер. Админ-панель уже полностью работает.</div>` : ''}

    <div class="bento-top">
      <section class="bento-hero">
        <div class="bento-hero-top">
          <div>
            <div class="bento-hero-label">Выручка за период</div>
            <div class="bento-hero-val num">${money(k.revenue)}</div>
            <div class="bento-hero-chips">
              <span class="bento-chip">Средний чек: <strong>${k.avg_check ? money(k.avg_check) : '—'}</strong></span>
              <span class="bento-chip">Визитов: <strong>${k.completed}</strong></span>
              <span class="bento-chip">Новых пациентов: <strong>+${k.new_patients}</strong></span>
            </div>
          </div>
          <span class="bento-chip mono">${esc(from.slice(5))} → ${esc(to.slice(5))}</span>
        </div>
        <svg class="chart-svg" viewBox="0 0 ${svgW} 122" preserveAspectRatio="none">${bars}</svg>
      </section>

      <div class="bento-right">
        <div class="radar-grid">
          <button class="radar-tile ${att.pending.length ? 'warn' : ''}" data-go="appointments?status=new">
            <div><div class="radar-num num">${att.pending.length}</div><div class="radar-label">Ждут подтверждения</div></div>
            <span class="muted">↗</span>
          </button>
          <button class="radar-tile ${att.openNegative ? 'alert' : ''}" data-go="reviews">
            <div><div class="radar-num num">${att.openNegative}</div><div class="radar-label">Негатив (1–3★)</div></div>
            <span class="muted">↗</span>
          </button>
          <button class="radar-tile ${att.unread ? 'warn' : ''}" data-go="chat">
            <div><div class="radar-num num">${att.unread}</div><div class="radar-label">Непрочитанные чаты</div></div>
            <span class="muted">↗</span>
          </button>
          <button class="radar-tile" data-go="schedule">
            <div><div class="radar-num num">${att.today.length}</div><div class="radar-label">Приёмов сегодня</div></div>
            <span class="muted">↗</span>
          </button>
        </div>

        <div class="mini-kpi-row">
          <div class="kpi">
            <div class="kpi-label">Бот и AI-консультант</div>
            <div class="kpi-val num" style="color:var(--accent)">${k.bot}</div>
            <div class="kpi-sub">Через AI: <strong>${k.ai || 0}</strong> · Дошли: ${k.bot_conversion !== null ? k.bot_conversion + '%' : '—'}</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Репутация и неявки</div>
            <div class="kpi-val num">${k.rating ? k.rating + ' ★' : '—'}</div>
            <div class="kpi-sub">Неявки: ${k.no_show_rate !== null ? k.no_show_rate + '%' : '0%'} · Реколлы: ${k.recalls_booked}</div>
          </div>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div>
        <div class="panel">
          <div class="panel-head">
            <h2>Сегодня в расписании (${att.today.length})</h2>
            <a href="#schedule" class="small">Открыть сетку ›</a>
          </div>
          ${att.today.length ? `<div class="table-wrap"><table class="tbl">
            <thead><tr><th>Время</th><th>Пациент</th><th>Услуга и врач</th><th>Статус</th></tr></thead>
            <tbody>
              ${att.today.map((a) => `<tr class="clickable" data-appt="${a.id}">
                <td class="mono"><strong>${esc(a.start_time)}</strong></td>
                <td><div>${esc(a.patient_name)}</div><div class="muted small mono">${esc(fmtPhone(a.patient_phone))}</div></td>
                <td><div>${esc(a.service_name || 'Приём')}</div><div class="muted small">${esc(a.doctor_name || '')}</div></td>
                <td>${badge(a.status)}${a.patient_confirmed_at ? ' <span title="Пациент подтвердил явку">✓</span>' : ''}</td>
              </tr>`).join('')}
            </tbody>
          </table></div>` : `<div class="empty"><strong>На сегодня записей пока нет</strong>Нажмите «+ Новая запись» или откройте расписание.</div>`}
        </div>

        <div class="panel">
          <div class="panel-head">
            <h2>Услуги и загрузка врачей</h2>
            <span class="muted small">За выбранный период</span>
          </div>
          <div class="grid-eq">
            <div>
              <h4 class="small muted" style="margin-bottom:8px">Популярные услуги</h4>
              ${dash.topServices.length ? dash.topServices.map((s) => `<div style="display:flex;justify-content:space-between;padding:5px 0;font-size:13px;border-bottom:1px solid #f0f2f8"><span>${esc(s.name)}</span><span class="mono muted">${s.n} · ${money(s.revenue)}</span></div>`).join('') : '<div class="muted small">Пока нет данных</div>'}
            </div>
            <div>
              <h4 class="small muted" style="margin-bottom:8px">Загрузка врачей</h4>
              ${dash.doctorsLoad.length ? dash.doctorsLoad.map((d) => `<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:13px"><span>${esc(d.name)}</span><span class="mono muted">${d.n} · ${money(d.revenue)}</span></div>`).join('') : '<div class="muted small">Пока нет данных</div>'}
            </div>
          </div>
        </div>
      </div>

      <div>
        ${att.pending.length ? `<div class="panel" style="border-color:#efd29c">
          <div class="panel-head"><h2>Ждут подтверждения (${att.pending.length})</h2></div>
          ${att.pending.slice(0, 6).map((a) => `
            <div class="feed-row" style="cursor:pointer" data-appt="${a.id}">
              <span class="feed-dot ${a.urgent ? 'alert' : 'action'}"></span>
              <div style="flex:1;min-width:0">
                <div><strong>${esc(a.patient_name)}</strong> ${a.urgent ? '<span class="badge b-danger">Срочно</span>' : ''}</div>
                <div class="muted small">${a.date ? `${esc(fmtDate(a.date))} ${esc(a.start_time)} · ${esc(a.service_name || '')}` : esc(a.complaint || 'Заявка без времени')}</div>
              </div>
              <button class="btn btn-sm">Открыть</button>
            </div>`).join('')}
        </div>` : ''}

        <div class="panel">
          <div class="panel-head"><h2>Лента событий</h2><span class="muted small">Live</span></div>
          <div class="feed-list">
            ${feedRows.length ? feedRows.map((ev) => `
              <div class="feed-row" ${ev.appointment_id ? `style="cursor:pointer" data-appt="${ev.appointment_id}"` : ''}>
                <span class="feed-dot ${esc(ev.level)}"></span>
                <div style="flex:1">
                  <div>${esc(ev.title)}</div>
                  <div class="muted small">${esc(fmtDateTime(ev.created_at))}</div>
                </div>
              </div>`).join('') : '<div class="muted small">Событий пока нет</div>'}
          </div>
        </div>
      </div>
    </div>`;

  el.querySelectorAll('[data-days]').forEach((b) => {
    b.onclick = () => { dashDays = Number(b.dataset.days); ctx.refresh(); };
  });
  el.querySelector('#dash-new-appt').onclick = () => openNewAppointmentModal({}, () => ctx.refresh());
  el.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => ctx.navigate(b.dataset.go)));
  el.querySelectorAll('[data-appt]').forEach((r) => (r.onclick = () => openAppointmentDrawer(Number(r.dataset.appt), ctx)));
}

// =====================================================================
// 2. ЗАПИСИ И ЗАЯВКИ
// =====================================================================
let apptFilter = { status: '', doctor_id: '', search: '' };
export async function renderAppointments(el, ctx, query = {}) {
  if (query.status !== undefined) apptFilter.status = query.status;
  await loadCatalog();
  const qs = new URLSearchParams();
  if (apptFilter.status) qs.set('status', apptFilter.status);
  if (apptFilter.doctor_id) qs.set('doctor_id', apptFilter.doctor_id);
  if (apptFilter.search) qs.set('search', apptFilter.search);
  const rows = await api(`/api/appointments?${qs}`);

  el.innerHTML = `
    <div class="page-head">
      <div><h1>Записи и заявки</h1><p class="muted small">Все обращения из бота и ручные записи клиники</p></div>
      <div class="page-actions"><button class="btn btn-primary" id="ap-new">+ Новая запись</button></div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div class="pills">
          ${[['', 'Все'], ['new', 'Новые'], ['confirmed', 'Подтверждённые'], ['completed', 'Завершённые'], ['cancelled', 'Отменены'], ['no_show', 'Неявка']]
            .map(([k, lbl]) => `<button class="pill ${apptFilter.status === k ? 'active' : ''}" data-st="${k}">${lbl}</button>`).join('')}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <select class="input" id="ap-doc" style="width:200px">
            <option value="">Все врачи</option>
            ${catalogCache.doctors.map((d) => `<option value="${d.id}" ${String(apptFilter.doctor_id) === String(d.id) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
          </select>
          <input class="input" id="ap-q" style="width:210px" placeholder="Поиск по имени/телефону" value="${esc(apptFilter.search)}">
        </div>
      </div>

      ${rows.length ? `<div class="table-wrap"><table class="tbl">
        <thead><tr><th>Дата и время</th><th>Пациент</th><th>Услуга / Заявка</th><th>Врач</th><th>Статус</th><th>Сумма</th></tr></thead>
        <tbody>
          ${rows.map((a) => `<tr class="clickable" data-appt="${a.id}">
            <td class="mono">${a.date ? `<div><strong>${esc(fmtDate(a.date))}</strong></div><div>${esc(a.start_time)}–${esc(a.end_time)}</div>` : `<span class="badge ${a.urgent ? 'b-danger' : 'b-new'}">${a.urgent ? '🔥 Срочно' : 'Заявка'}</span><div class="small muted">${esc(a.preferred || '')}</div>`}</td>
            <td><div><strong>${esc(a.patient_name)}</strong></div><div class="mono muted small">${esc(fmtPhone(a.patient_phone))}</div></td>
            <td><div>${esc(a.service_name || 'Консультация')}</div>${a.complaint ? `<div class="muted small truncate" style="max-width:260px">${esc(a.complaint)}</div>` : ''}</td>
            <td>${esc(a.doctor_name || '—')}</td>
            <td>${badge(a.status)}${a.patient_confirmed_at ? `<div class="small" style="color:var(--ok);margin-top:2px">✓ Клиент подтвердил</div>` : ''}</td>
            <td class="mono">${a.amount ? money(a.amount) : '—'}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>` : `<div class="empty"><strong>Ничего не найдено</strong>Измените фильтр или создайте новую запись.</div>`}
    </div>`;

  el.querySelector('#ap-new').onclick = () => openNewAppointmentModal({}, () => ctx.refresh());
  el.querySelectorAll('[data-st]').forEach((b) => (b.onclick = () => { apptFilter.status = b.dataset.st; ctx.refresh(); }));
  el.querySelector('#ap-doc').onchange = (e) => { apptFilter.doctor_id = e.target.value; ctx.refresh(); };
  const qInput = el.querySelector('#ap-q');
  let t;
  qInput.oninput = () => { clearTimeout(t); t = setTimeout(() => { apptFilter.search = qInput.value.trim(); ctx.refresh(); }, 250); };
  el.querySelectorAll('[data-appt]').forEach((r) => (r.onclick = () => openAppointmentDrawer(Number(r.dataset.appt), ctx)));
}

// =====================================================================
// 3. РАСПИСАНИЕ (ВИЗУАЛЬНАЯ СЕТКА ДНЯ)
// =====================================================================
let schedDate = todayYmd();
export async function renderSchedule(el, ctx) {
  const data = await api(`/api/schedule?date=${schedDate}`);
  const step = Math.max(15, data.step || 30);

  // Определяем диапазон часов сетки
  let minM = 9 * 60;
  let maxM = 20 * 60;
  for (const d of data.doctors) {
    if (d.hours) {
      const f = Number(d.hours.from.split(':')[0]) * 60;
      const t = Number(d.hours.to.split(':')[0]) * 60 + Number(d.hours.to.split(':')[1]);
      if (f < minM) minM = f;
      if (t > maxM) maxM = t;
    }
  }
  const slots = [];
  for (let m = minM; m < maxM; m += step) {
    slots.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  }
  const toM = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

  const headerCells = data.doctors
    .map((d) => `<th><div>${esc(d.name)}</div><div class="muted small" style="font-weight:400">${d.off ? `Отпуск: ${esc(d.off)}` : d.hours ? `${d.hours.from}–${d.hours.to}` : 'Выходной'}</div></th>`)
    .join('');

  const rowsHtml = slots
    .map((time) => {
      const tMin = toM(time);
      const tds = data.doctors
        .map((d) => {
          const ap = data.appointments.find((a) => a.doctor_id === d.id && a.start_time && toM(a.start_time) <= tMin && toM(a.end_time) > tMin);
          if (ap) {
            if (toM(ap.start_time) === tMin) {
              return `<td><button class="sched-ev st-${esc(ap.status)}" data-appt="${ap.id}">
                <strong>${esc(ap.patient_name)}</strong>
                <div class="truncate">${esc(ap.service_name || 'Приём')}</div>
              </button></td>`;
            }
            return `<td style="background:#f3faf8"></td>`;
          }
          const bl = data.blocks.find((b) => b.doctor_id === d.id && toM(b.start_time) <= tMin && toM(b.end_time) > tMin);
          if (bl) {
            if (toM(bl.start_time) === tMin) {
              return `<td><div class="sched-block"><span class="truncate">${esc(bl.reason || 'Закрыто')}</span><button class="btn btn-ghost btn-sm" style="padding:0 4px" data-del-block="${bl.id}" title="Открыть слот">✕</button></div></td>`;
            }
            return `<td style="background:#eef2f1"></td>`;
          }
          const inWork = d.hours && tMin >= toM(d.hours.from) && tMin + step <= toM(d.hours.to) &&
            !(d.hours.break_from && tMin >= toM(d.hours.break_from) && tMin < toM(d.hours.break_to));
          if (!inWork) return `<td class="sched-cell-off"></td>`;
          return `<td class="sched-cell-free" data-free-doc="${d.id}" data-free-time="${time}" title="Нажмите, чтобы записать"></td>`;
        })
        .join('');
      return `<tr><td class="sched-time mono">${time}</td>${tds}</tr>`;
    })
    .join('');

  el.innerHTML = `
    <div class="page-head">
      <div><h1>Расписание</h1><p class="muted small">${esc(fmtDate(schedDate))} · Нажмите на свободную ячейку для быстрой записи</p></div>
      <div class="page-actions">
        <button class="btn btn-sm" id="sc-prev">◀</button>
        <input class="input" type="date" id="sc-date" value="${esc(schedDate)}" style="width:155px">
        <button class="btn btn-sm" id="sc-next">▶</button>
        <button class="btn btn-sm" id="sc-today">Сегодня</button>
        <button class="btn" id="sc-block">Закрыть окно</button>
        <button class="btn btn-primary" id="sc-new">+ Записать</button>
      </div>
    </div>

    ${data.doctors.length ? `<div class="sched-wrap"><table class="sched-table">
      <thead><tr><th>Время</th>${headerCells}</tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>` : `<div class="panel"><div class="empty"><strong>Нет активных врачей</strong>Добавьте врачей в разделе «Врачи и услуги».</div></div>`}
  `;

  el.querySelector('#sc-prev').onclick = () => { schedDate = addDaysYmd(schedDate, -1); ctx.refresh(); };
  el.querySelector('#sc-next').onclick = () => { schedDate = addDaysYmd(schedDate, 1); ctx.refresh(); };
  el.querySelector('#sc-today').onclick = () => { schedDate = todayYmd(); ctx.refresh(); };
  el.querySelector('#sc-date').onchange = (e) => { if (e.target.value) { schedDate = e.target.value; ctx.refresh(); } };
  el.querySelector('#sc-new').onclick = () => openNewAppointmentModal({ date: schedDate }, () => ctx.refresh());

  el.querySelectorAll('[data-appt]').forEach((b) => (b.onclick = () => openAppointmentDrawer(Number(b.dataset.appt), ctx)));
  el.querySelectorAll('[data-free-doc]').forEach((td) => {
    td.onclick = () => openNewAppointmentModal({ date: schedDate, doctor_id: td.dataset.freeDoc, start_time: td.dataset.freeTime }, () => ctx.refresh());
  });
  el.querySelectorAll('[data-del-block]').forEach((b) => {
    b.onclick = async () => {
      await api(`/api/blocks/${b.dataset.delBlock}`, { method: 'DELETE' });
      toast('Окно снова открыто');
      ctx.refresh();
    };
  });

  el.querySelector('#sc-block').onclick = () => {
    const body = `<form id="block-form">
      <div class="field"><label>Врач</label><select class="input" name="doctor_id">${data.doctors.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Дата</label><input class="input" type="date" name="date" value="${esc(schedDate)}" required></div>
      <div class="field-row">
        <div class="field"><label>С</label><input class="input" type="time" name="start_time" value="12:00" required></div>
        <div class="field"><label>До</label><input class="input" type="time" name="end_time" value="13:00" required></div>
      </div>
      <div class="field"><label>Причина</label><input class="input" name="reason" placeholder="Запись по телефону / перерыв"></div>
    </form>`;
    const m = openModal('Закрыть окно в расписании', body, `<button class="btn" data-c>Отмена</button><button class="btn btn-primary" form="block-form">Закрыть окно</button>`);
    m.querySelector('[data-c]').onclick = closeModal;
    m.querySelector('#block-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('/api/blocks', { method: 'POST', body: formValues(e.target) });
        closeModal();
        toast('Окно закрыто', 'ok');
        ctx.refresh();
      } catch (err) { toast(err.message, 'err'); }
    };
  };
}

// =====================================================================
// 4. ПАЦИЕНТЫ (МИНИ-CRM)
// =====================================================================
let ptState = { search: '', filter: '', tag: '' };
export async function renderPatients(el, ctx) {
  const qs = new URLSearchParams();
  if (ptState.search) qs.set('search', ptState.search);
  if (ptState.filter) qs.set('filter', ptState.filter);
  if (ptState.tag) qs.set('tag', ptState.tag);
  const [{ rows, total }, tags] = await Promise.all([api(`/api/patients?${qs}`), api('/api/tags')]);

  el.innerHTML = `
    <div class="page-head">
      <div><h1>База пациентов (${total})</h1><p class="muted small">История визитов, теги и сегмент тех, кто давно не был</p></div>
      <div class="page-actions"><button class="btn btn-primary" id="pt-add">+ Добавить пациента</button></div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div class="pills">
          ${[['', 'Все'], ['lapsed', 'Не были > 6 мес.'], ['never', 'Ещё не были'], ['unread', 'Непрочитанные']]
            .map(([k, l]) => `<button class="pill ${ptState.filter === k ? 'active' : ''}" data-f="${k}">${l}</button>`).join('')}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <select class="input" id="pt-tag" style="width:170px">
            <option value="">Все теги</option>
            ${tags.map((t) => `<option value="${esc(t.tag)}" ${ptState.tag === t.tag ? 'selected' : ''}>${esc(t.tag)} (${t.count})</option>`).join('')}
          </select>
          <input class="input" id="pt-q" style="width:220px" placeholder="Имя, телефон или @ник" value="${esc(ptState.search)}">
        </div>
      </div>

      ${rows.length ? `<div class="table-wrap"><table class="tbl">
        <thead><tr><th>Пациент</th><th>Телефон</th><th>Теги</th><th>Визитов</th><th>Последний визит</th>${ctx.user.role === 'owner' ? '<th>Выручка</th>' : ''}</tr></thead>
        <tbody>
          ${rows.map((p) => `<tr class="clickable" data-pt="${p.id}">
            <td><strong>${esc(p.name || 'Без имени')}</strong>${p.tg_username ? ` <span class="muted small">@${esc(p.tg_username)}</span>` : ''}${p.bot_blocked ? ' <span class="badge b-danger">Бот заблокирован</span>' : ''}</td>
            <td class="mono">${esc(fmtPhone(p.phone))}</td>
            <td>${p.tags ? p.tags.split(',').map((t) => `<span class="badge b-tag">${esc(t)}</span>`).join(' ') : '—'}</td>
            <td class="num">${p.visits}</td>
            <td class="muted small">${p.last_visit_at ? esc(fmtDateTime(p.last_visit_at)) : 'Не было'}</td>
            ${ctx.user.role === 'owner' ? `<td class="mono">${p.revenue ? money(p.revenue) : '—'}</td>` : ''}
          </tr>`).join('')}
        </tbody>
      </table></div>` : `<div class="empty"><strong>Пациентов по фильтру нет</strong></div>`}
    </div>`;

  el.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => { ptState.filter = b.dataset.f; ctx.refresh(); }));
  el.querySelector('#pt-tag').onchange = (e) => { ptState.tag = e.target.value; ctx.refresh(); };
  const qEl = el.querySelector('#pt-q');
  let t;
  qEl.oninput = () => { clearTimeout(t); t = setTimeout(() => { ptState.search = qEl.value.trim(); ctx.refresh(); }, 250); };
  el.querySelectorAll('[data-pt]').forEach((r) => (r.onclick = () => openPatientDrawer(Number(r.dataset.pt), ctx)));

  el.querySelector('#pt-add').onclick = () => {
    const body = `<form id="add-pt-form">
      <div class="field"><label>Имя *</label><input class="input" name="name" required></div>
      <div class="field"><label>Телефон *</label><input class="input" name="phone" required placeholder="+7 999 123-45-67"></div>
      <div class="field"><label>Теги</label><input class="input" name="tags" placeholder="VIP, Имплантация"></div>
      <div class="field"><label>Заметка</label><textarea class="input" name="note"></textarea></div>
    </form>`;
    const m = openModal('Новый пациент', body, `<button class="btn" data-c>Отмена</button><button class="btn btn-primary" form="add-pt-form">Создать</button>`);
    m.querySelector('[data-c]').onclick = closeModal;
    m.querySelector('#add-pt-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('/api/patients', { method: 'POST', body: formValues(e.target) });
        closeModal();
        toast('Пациент добавлен', 'ok');
        ctx.refresh();
      } catch (err) { toast(err.message, 'err'); }
    };
  };
}

// =====================================================================
// 5. ЧАТ С ПАЦИЕНТАМИ
// =====================================================================
let activeChatId = 0;
let lastRenderedChatId = 0;
let chatSending = false;
let chatRenderSeq = 0;

function renderBubbleHtml(m, extraClass = '') {
  const isAi = m.direction === 'out' && m.author === 'AI-консультант';
  const photo = m.photo_file_id
    ? `<a href="/api/tg-file/${encodeURIComponent(m.photo_file_id)}" target="_blank"><img src="/api/tg-file/${encodeURIComponent(m.photo_file_id)}"></a>`
    : '';
  const textHtml = m.text ? `<div class="bubble-text">${esc(m.text)}</div>` : '';
  const meta = extraClass === 'sending'
    ? 'Отправка...'
    : `${isAi ? '🤖 AI-консультант · ' : (m.author ? esc(m.author) + ' · ' : '')}${esc(fmtDateTime(m.created_at))}`;
  return `<div class="bubble ${isAi ? 'ai' : m.direction} ${extraClass}">${photo}${textHtml}<div class="bubble-meta">${meta}</div></div>`;
}

export async function renderChat(el, ctx, selectedId) {
  // Пока идёт отправка — не перерисовываем чат от промежуточного SSE, чтобы не потерять фокус и оптимистичный пузырь
  if (chatSending && !selectedId) return;

  const seq = ++chatRenderSeq;

  // Сохраняем черновик сообщения и позицию скролла перед SSE-обновлением
  const prevInput = el.querySelector('#chat-send-form input[name="text"]');
  const savedDraft = prevInput ? prevInput.value : '';
  const wasFocused = prevInput && document.activeElement === prevInput;
  const prevScrollEl = el.querySelector('#chat-scroll');
  const prevDistFromBottom = prevScrollEl
    ? prevScrollEl.scrollHeight - prevScrollEl.scrollTop - prevScrollEl.clientHeight
    : 0;
  const prevScrollTop = prevScrollEl ? prevScrollEl.scrollTop : 0;

  if (selectedId) activeChatId = Number(selectedId);
  const convs = await api('/api/conversations');
  if (seq !== chatRenderSeq) return;
  if (!activeChatId && convs.length) activeChatId = convs[0].id;

  let activePatient = convs.find((c) => c.id === activeChatId);
  let msgs = [];
  if (activeChatId) {
    if (!activePatient) {
      try { activePatient = (await api(`/api/patients/${activeChatId}`)).patient; } catch {}
    }
    if (activePatient) {
      msgs = await api(`/api/conversations/${activeChatId}/messages`);
      if (seq !== chatRenderSeq) return;
      if (activePatient.unread > 0) api(`/api/conversations/${activeChatId}/read`, { method: 'POST', body: {} }).catch(() => {});
    }
  }

  const aiPaused = Boolean(activePatient?.ai_paused_until && Number(activePatient.ai_paused_until) > Date.now());
  const pauseTimeStr = aiPaused
    ? new Date(Number(activePatient.ai_paused_until)).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    : '';

  el.innerHTML = `
    <div class="page-head">
      <div><h1>Чат с пациентами</h1><p class="muted small">Сообщения доставляются пациенту прямо в Telegram-бот. Ответ сотрудника автоматически ставит AI на паузу.</p></div>
    </div>
    <div class="chat-layout">
      <div class="chat-list">
        ${convs.length ? convs.map((c) => {
          const paused = Boolean(c.ai_paused_until && Number(c.ai_paused_until) > Date.now());
          const ini = (c.name || 'П').split(' ').slice(0, 2).map((x) => x[0]).join('').toUpperCase();
          return `
          <button class="chat-item ${c.id === activeChatId ? 'active' : ''}" data-cid="${c.id}">
            <div class="chat-avatar">${esc(ini)}</div>
            <div class="chat-item-body">
              <div class="chat-item-top">
                <strong class="truncate">${esc(c.name || 'Пациент')}</strong>
                ${c.unread ? `<span class="nav-badge">${c.unread}</span>` : `<span class="muted small">${esc(fmtDateTime(c.last_message_at))}</span>`}
              </div>
              <div class="muted small truncate">${paused ? '⏸ ' : ''}${c.last_dir === 'out' ? 'Клиника: ' : ''}${esc(c.last_text || '📷 Фото')}</div>
            </div>
          </button>`;
        }).join('') : `<div class="empty"><strong>Диалогов пока нет</strong>Когда пациент напишет боту, чат появится здесь.</div>`}
      </div>
      <div class="chat-pane">
        ${activePatient ? `
          <div class="chat-head">
            <div>
              <strong>${esc(activePatient.name || 'Пациент')}</strong>
              <span class="mono muted small" style="margin-left:8px">${esc(fmtPhone(activePatient.phone))}</span>
              ${ctx.meta.ai_enabled ? (aiPaused
                ? `<span class="badge b-new" style="margin-left:8px">⏸ AI на паузе до ${pauseTimeStr}</span>`
                : `<span class="badge b-confirmed" style="margin-left:8px">🤖 AI активен</span>`) : ''}
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              ${ctx.meta.ai_enabled ? `<button class="btn btn-sm" id="ch-ai-toggle">${aiPaused ? '▶ Включить AI' : '⏸ Пауза AI'}</button>` : ''}
              <button class="btn btn-sm" id="ch-book">+ Записать</button>
              <button class="btn btn-sm" id="ch-pt">Карточка</button>
            </div>
          </div>
          <div class="chat-messages" id="chat-scroll">
            ${msgs.length ? msgs.map((m) => renderBubbleHtml(m)).join('') : `<div class="empty">Сообщений ещё нет. Напишите пациенту первым.</div>`}
          </div>
          <form class="chat-form" id="chat-send-form">
            <input class="input" name="text" placeholder="Напишите ответ пациенту..." autocomplete="off" required>
            ${ctx.meta.ai_enabled ? `<button type="button" class="btn" id="ch-ai-draft" title="Сгенерировать вежливый ответ с помощью AI">✨ Черновик</button>` : ''}
            <button type="submit" class="btn btn-primary" id="ch-send-btn">Отправить</button>
          </form>
        ` : `<div class="empty" style="margin:auto"><strong>Выберите диалог слева</strong></div>`}
      </div>
    </div>`;

  const sc = el.querySelector('#chat-scroll');
  if (sc) {
    const sameChat = lastRenderedChatId === activeChatId;
    if (!sameChat || prevDistFromBottom < 80) sc.scrollTop = sc.scrollHeight;
    else sc.scrollTop = prevScrollTop;
  }
  const newInput = el.querySelector('#chat-send-form input[name="text"]');
  if (newInput && lastRenderedChatId === activeChatId && savedDraft) {
    newInput.value = savedDraft;
    if (wasFocused) newInput.focus();
  }
  lastRenderedChatId = activeChatId;

  el.querySelectorAll('[data-cid]').forEach((b) => {
    b.onclick = () => { activeChatId = Number(b.dataset.cid); ctx.refresh(); };
  });
  if (activePatient) {
    el.querySelector('#ch-pt').onclick = () => openPatientDrawer(activePatient.id, ctx);
    el.querySelector('#ch-book').onclick = () => openNewAppointmentModal({
      patient_id: activePatient.id, patient_name: activePatient.name, patient_phone: activePatient.phone,
    }, () => ctx.refresh());

    const aiToggle = el.querySelector('#ch-ai-toggle');
    if (aiToggle) {
      aiToggle.onclick = async () => {
        await api(`/api/conversations/${activePatient.id}/ai-pause`, { method: 'POST', body: { hours: aiPaused ? 0 : 4 } });
        toast(aiPaused ? 'AI-консультант снова активен в этом чате' : 'AI поставлен на паузу на 4 часа', 'ok');
        ctx.refresh();
      };
    }

    const aiDraft = el.querySelector('#ch-ai-draft');
    if (aiDraft) {
      aiDraft.onclick = async () => {
        aiDraft.disabled = true;
        aiDraft.textContent = '...';
        try {
          const { text } = await api(`/api/conversations/${activePatient.id}/ai-draft`, { method: 'POST', body: {} });
          newInput.value = text;
          newInput.focus();
        } catch (err) {
          toast(err.message, 'err');
        } finally {
          aiDraft.disabled = false;
          aiDraft.textContent = '✨ Черновик';
        }
      };
    }

    const form = el.querySelector('#chat-send-form');
    const sendBtn = el.querySelector('#ch-send-btn');
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (chatSending) return;
      const txt = newInput.value.trim();
      if (!txt) return;

      chatSending = true;
      newInput.value = '';
      newInput.disabled = true;
      sendBtn.disabled = true;
      sendBtn.textContent = 'Отправка...';
      if (aiDraft) aiDraft.disabled = true;

      // Мгновенно показываем отправляемое сообщение в ленте
      const emptyBox = sc.querySelector('.empty');
      if (emptyBox) emptyBox.remove();
      const tempWrap = document.createElement('div');
      tempWrap.innerHTML = renderBubbleHtml({ direction: 'out', text: txt, created_at: Date.now() }, 'sending');
      const tempBubble = tempWrap.firstElementChild;
      sc.appendChild(tempBubble);
      sc.scrollTop = sc.scrollHeight;

      try {
        await api(`/api/conversations/${activePatient.id}/messages`, { method: 'POST', body: { text: txt } });
        chatSending = false;
        lastRenderedChatId = 0; // прокрутить вниз после синхронизации с сервером
        await renderChat(el, ctx);
        const inp = el.querySelector('#chat-send-form input[name="text"]');
        if (inp) inp.focus();
      } catch (err) {
        chatSending = false;
        tempBubble.remove();
        toast(err.message, 'err');
        newInput.disabled = false;
        sendBtn.disabled = false;
        sendBtn.textContent = 'Отправить';
        if (aiDraft) aiDraft.disabled = false;
        newInput.value = txt;
        newInput.focus();
      }
    };
  }
}

// =====================================================================
// 6. РЕПУТАЦИЯ И ОТЗЫВЫ (ТОЛЬКО ВЛАДЕЛЕЦ)
// =====================================================================
let revFilter = 'open';
export async function renderReviews(el, ctx) {
  const { summary, rows } = await api(`/api/reviews?filter=${revFilter}`);

  el.innerHTML = `
    <div class="page-head">
      <div><h1>Репутация и отзывы</h1><p class="muted small">Оценки пациентов после визита и перехват негатива (1–3★)</p></div>
    </div>

    <div class="kpi-grid" style="grid-template-columns:repeat(3,minmax(0,1fr))">
      <div class="kpi"><div class="kpi-label">Средняя оценка</div><div class="kpi-val num">${summary.avg ? summary.avg + ' ★' : '—'}</div><div class="kpi-sub">Всего оценок: ${summary.total}</div></div>
      <div class="kpi"><div class="kpi-label">Открытый негатив</div><div class="kpi-val num" style="color:${summary.open ? 'var(--danger)' : 'var(--ok)'}">${summary.open}</div><div class="kpi-sub">Требуют разбора руководителя</div></div>
      <div class="kpi">
        <div class="kpi-label">Рейтинг врачей</div>
        <div style="margin-top:6px">${summary.byDoctor.length ? summary.byDoctor.slice(0, 3).map((d) => `<div style="display:flex;justify-content:space-between;font-size:12.5px"><span>${esc(d.name.split(' ')[0])}</span><strong>${d.avg} ★ (${d.n})</strong></div>`).join('') : '<span class="muted small">Пока нет оценок</span>'}</div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div class="pills">
          ${[['open', 'Открытый негатив'], ['negative', 'Весь негатив (1–3★)'], ['positive', 'Хорошие (4–5★)'], ['', 'Все']]
            .map(([k, l]) => `<button class="pill ${revFilter === k ? 'active' : ''}" data-rf="${k}">${l}</button>`).join('')}
        </div>
      </div>

      ${rows.length ? rows.map((r) => `
        <div style="padding:14px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap">
          <div style="flex:1;min-width:240px">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              ${starsHtml(r.rating)}
              <strong>${esc(r.patient_name)}</strong>
              <span class="mono muted small">${esc(fmtPhone(r.patient_phone))}</span>
              <span class="muted small">${esc(fmtDateTime(r.created_at))}</span>
            </div>
            <div class="muted small" style="margin-top:3px">${esc(r.service_name || '')}${r.doctor_name ? ` · Врач: ${esc(r.doctor_name)}` : ''}</div>
            ${r.comment ? `<div style="margin-top:8px;padding:9px 12px;background:var(--surface-alt);border-radius:7px;white-space:pre-wrap">${esc(r.comment)}</div>` : ''}
            ${r.resolution ? `<div class="small muted" style="margin-top:6px">Решение: ${esc(r.resolution)}</div>` : ''}
          </div>
          <div style="display:flex;align-items:flex-start;gap:6px;flex-wrap:wrap">
            <select class="input" style="width:140px" data-rev-st="${r.id}">
              ${Object.entries(REVIEW_STATUS).map(([k, l]) => `<option value="${k}" ${r.status === k ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
            <button class="btn btn-sm" data-rev-note="${r.id}" data-curr="${esc(r.resolution || '')}">Заметка</button>
            <button class="btn btn-sm" data-rev-chat="${r.patient_id}">💬 Чат</button>
          </div>
        </div>`).join('') : `<div class="empty"><strong>В этой категории отзывов нет</strong></div>`}
    </div>`;

  el.querySelectorAll('[data-rf]').forEach((b) => (b.onclick = () => { revFilter = b.dataset.rf; ctx.refresh(); }));
  el.querySelectorAll('[data-rev-st]').forEach((sel) => {
    sel.onchange = async () => {
      await api(`/api/reviews/${sel.dataset.revSt}`, { method: 'PATCH', body: { status: sel.value } });
      toast('Статус обновлён', 'ok');
      ctx.refresh();
    };
  });
  el.querySelectorAll('[data-rev-note]').forEach((b) => {
    b.onclick = async () => {
      const resolution = prompt('Итог разбора (видно только владельцу):', b.dataset.curr);
      if (resolution === null) return;
      await api(`/api/reviews/${b.dataset.revNote}`, { method: 'PATCH', body: { status: 'resolved', resolution } });
      toast('Отмечено как решённое', 'ok');
      ctx.refresh();
    };
  });
  el.querySelectorAll('[data-rev-chat]').forEach((b) => (b.onclick = () => ctx.navigate(`chat/${b.dataset.revChat}`)));
}

// =====================================================================
// 7. РЕКОЛЛЫ (ВОЗВРАТ НА ПРОФОСМОТР)
// =====================================================================
let recallTab = 'pending';
export async function renderRecalls(el, ctx) {
  const rows = await api(`/api/recalls?status=${recallTab}`);

  el.innerHTML = `
    <div class="page-head">
      <div><h1>Возврат пациентов (Реколлы)</h1><p class="muted small">Автоматические напоминания через 6 месяцев после профгигиены и лечения</p></div>
    </div>
    <div class="panel">
      <div class="panel-head">
        <div class="pills">
          ${[['pending', 'Запланированы'], ['sent', 'Отправлены'], ['booked', 'Записались'], ['cancelled', 'Отменены']]
            .map(([k, l]) => `<button class="pill ${recallTab === k ? 'active' : ''}" data-rt="${k}">${l}</button>`).join('')}
        </div>
      </div>
      ${rows.length ? `<div class="table-wrap"><table class="tbl">
        <thead><tr><th>Пациент</th><th>Услуга</th><th>Дата напоминания</th><th>Действия</th></tr></thead>
        <tbody>
          ${rows.map((r) => `<tr>
            <td><a href="#patient/${r.patient_id}" data-pt="${r.patient_id}"><strong>${esc(r.patient_name)}</strong></a><div class="mono muted small">${esc(fmtPhone(r.patient_phone))}</div></td>
            <td>${esc(r.service_name || 'Плановый осмотр')}</td>
            <td class="mono">${esc(fmtDateTime(r.due_at))}</td>
            <td>
              ${r.status === 'pending' ? `<button class="btn btn-sm btn-primary" data-send-rc="${r.id}">Отправить сейчас</button> <button class="btn btn-sm" data-del-rc="${r.id}">Отменить</button>` : '—'}
            </td>
          </tr>`).join('')}
        </tbody>
      </table></div>` : `<div class="empty"><strong>Список пуст</strong>Реколлы создаются автоматически при завершении визита.</div>`}
    </div>`;

  el.querySelectorAll('[data-rt]').forEach((b) => (b.onclick = () => { recallTab = b.dataset.rt; ctx.refresh(); }));
  el.querySelectorAll('[data-pt]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); openPatientDrawer(Number(a.dataset.pt), ctx); }));
  el.querySelectorAll('[data-send-rc]').forEach((b) => {
    b.onclick = async () => {
      const res = await api(`/api/recalls/${b.dataset.sendRc}/send`, { method: 'POST', body: {} });
      toast(res.ok ? 'Напоминание отправлено пациенту' : `Не отправлено: ${res.reason}`, res.ok ? 'ok' : 'err');
      ctx.refresh();
    };
  });
  el.querySelectorAll('[data-del-rc]').forEach((b) => {
    b.onclick = async () => {
      await api(`/api/recalls/${b.dataset.delRc}`, { method: 'DELETE' });
      toast('Реколл отменён');
      ctx.refresh();
    };
  });
}

// =====================================================================
// 8. РАССЫЛКИ (ТОЛЬКО ВЛАДЕЛЕЦ)
// =====================================================================
export async function renderBroadcasts(el, ctx) {
  await loadCatalog();
  const [list, tags] = await Promise.all([api('/api/broadcasts'), api('/api/tags')]);

  el.innerHTML = `
    <div class="page-head">
      <div><h1>Рассылки и акции</h1><p class="muted small">Точечные предложения по базе бота для дозагрузки пустых кресел</p></div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head"><h2>Новая рассылка</h2><span class="badge b-confirmed" id="bc-count">Подсчёт...</span></div>
        <form id="bc-form">
          <div class="field"><label>Название (для отчёта)</label><input class="input" name="title" placeholder="Скидка 20% на чистку в четверг"></div>
          <div class="field-row">
            <div class="field"><label>Сегмент пациентов</label>
              <select class="input" name="seg_type">
                <option value="all">Все активные в боте</option>
                <option value="lapsed">Не были больше N месяцев</option>
                <option value="never">Подписались, но ещё не были</option>
                <option value="tag">По тегу</option>
                <option value="service">Делали конкретную услугу</option>
              </select>
            </div>
            <div class="field" id="bc-seg-extra"></div>
          </div>
          <div class="field">
            <label class="check"><input type="checkbox" name="exclude_upcoming" checked> Исключить тех, у кого уже есть предстоящая запись</label>
          </div>
          <div class="field"><label>Текст сообщения *</label>
            <textarea class="input" name="text" rows="5" required placeholder="Добрый день! На этой неделе освободились 3 окна на профгигиену AirFlow со скидкой 20%..."></textarea>
          </div>
          <div class="field">
            <label class="check"><input type="checkbox" name="with_btn" checked> Добавить кнопку «🦷 Записаться» (считает клики и записи)</label>
          </div>
          <button class="btn btn-primary">Запустить рассылку</button>
          <span class="muted small" style="margin-left:10px">В тихие часы отправка отложится до утра.</span>
        </form>
      </div>

      <div class="panel">
        <div class="panel-head"><h2>История рассылок</h2></div>
        ${list.length ? list.map((b) => `
          <div style="padding:11px 0;border-bottom:1px solid var(--border)">
            <div style="display:flex;justify-content:space-between;gap:8px">
              <strong>${esc(b.title)}</strong>
              <span class="badge ${b.status === 'done' ? 'b-completed' : b.status === 'sending' ? 'b-new' : 'b-cancelled'}">${b.status === 'done' ? 'Завершена' : b.status === 'sending' ? 'Идёт...' : 'Отменена'}</span>
            </div>
            <div class="muted small" style="margin-top:4px">
              Отправлено: <strong class="num">${b.sent}/${b.total}</strong> · Ошибок: ${b.failed} · Кликов: <strong>${b.clicks}</strong> · Записей: <strong>${b.bookings}</strong>
            </div>
            <div class="muted small">${esc(fmtDateTime(b.created_at))} ${b.status === 'sending' ? `<button class="btn btn-sm btn-danger-soft" style="margin-left:8px" data-stop-bc="${b.id}">Остановить</button>` : ''}</div>
          </div>`).join('') : `<div class="empty"><strong>Рассылок ещё не было</strong></div>`}
      </div>
    </div>`;

  const form = el.querySelector('#bc-form');
  const extraBox = el.querySelector('#bc-seg-extra');
  const countEl = el.querySelector('#bc-count');

  function getSeg() {
    const type = form.seg_type.value;
    const seg = { type, exclude_upcoming: form.exclude_upcoming.checked };
    if (type === 'lapsed') seg.months = Number(form.seg_months?.value || 6);
    if (type === 'tag') seg.tag = form.seg_tag?.value || '';
    if (type === 'service') seg.service_id = Number(form.seg_service?.value || 0);
    return seg;
  }

  async function updateCount() {
    try {
      const { count } = await api('/api/broadcasts/preview', { method: 'POST', body: { segment: getSeg() } });
      countEl.textContent = `Получателей: ${count}`;
    } catch { countEl.textContent = '—'; }
  }

  function renderExtra() {
    const t = form.seg_type.value;
    if (t === 'lapsed') extraBox.innerHTML = `<label>Не были (месяцев)</label><input class="input" type="number" name="seg_months" value="6" min="1">`;
    else if (t === 'tag') extraBox.innerHTML = `<label>Тег</label><select class="input" name="seg_tag">${tags.map((x) => `<option value="${esc(x.tag)}">${esc(x.tag)}</option>`).join('')}</select>`;
    else if (t === 'service') extraBox.innerHTML = `<label>Услуга</label><select class="input" name="seg_service">${catalogCache.services.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>`;
    else extraBox.innerHTML = '';
    extraBox.querySelectorAll('input,select').forEach((x) => (x.onchange = updateCount));
    updateCount();
  }

  form.seg_type.onchange = renderExtra;
  form.exclude_upcoming.onchange = updateCount;
  renderExtra();

  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!confirm('Запустить рассылку выбранному сегменту?')) return;
    try {
      await api('/api/broadcasts', {
        method: 'POST',
        body: { title: form.title.value, text: form.text.value, segment: getSeg(), button: form.with_btn.checked ? 'book' : 'none' },
      });
      toast('Рассылка запущена', 'ok');
      ctx.refresh();
    } catch (err) { toast(err.message, 'err'); }
  };

  el.querySelectorAll('[data-stop-bc]').forEach((b) => {
    b.onclick = async () => {
      await api(`/api/broadcasts/${b.dataset.stopBc}/cancel`, { method: 'POST', body: {} });
      toast('Рассылка остановлена');
      ctx.refresh();
    };
  });
}

// =====================================================================
// 9. ВРАЧИ И УСЛУГИ
// =====================================================================
let catTab = 'doctors';
export async function renderCatalog(el, ctx) {
  await loadCatalog();
  const isOwner = ctx.user.role === 'owner';
  const timeOff = await api('/api/time-off');

  el.innerHTML = `
    <div class="page-head">
      <div><h1>Врачи и услуги</h1><p class="muted small">Прайс-лист, график работы и отпуска — сразу отображаются в боте</p></div>
      <div class="page-actions">
        ${isOwner ? `<button class="btn btn-primary" id="cat-add">${catTab === 'doctors' ? '+ Добавить врача' : '+ Добавить услугу'}</button>` : ''}
      </div>
    </div>

    <div class="pills" style="margin-bottom:14px">
      <button class="pill ${catTab === 'doctors' ? 'active' : ''}" data-ct="doctors">Врачи (${catalogCache.doctors.length})</button>
      <button class="pill ${catTab === 'services' ? 'active' : ''}" data-ct="services">Услуги (${catalogCache.services.length})</button>
      <button class="pill ${catTab === 'timeoff' ? 'active' : ''}" data-ct="timeoff">Отпуска (${timeOff.length})</button>
    </div>

    ${catTab === 'doctors' ? `<div class="panel"><div class="table-wrap"><table class="tbl">
      <thead><tr><th>Врач</th><th>Специализация</th><th>Стаж</th><th>График</th><th>Статус</th>${isOwner ? '<th></th>' : ''}</tr></thead>
      <tbody>
        ${catalogCache.doctors.map((d) => {
          const days = WEEKDAYS.filter(([w]) => d.schedule?.[w]).map(([, lbl]) => lbl).join(', ') || 'Не задан';
          const ini = d.name.split(' ').slice(0, 2).map((x) => x[0]).join('');
          return `<tr>
            <td><div style="display:flex;align-items:center;gap:10px">
              ${d.photo ? `<img class="doc-avatar" src="${esc(d.photo)}">` : `<div class="doc-avatar">${esc(ini)}</div>`}
              <strong>${esc(d.name)}</strong>
            </div></td>
            <td>${esc(d.specialty || '—')}</td>
            <td class="num">${d.experience_years ? d.experience_years + ' лет' : '—'}</td>
            <td class="small muted">${esc(days)}</td>
            <td>${d.active ? '<span class="badge b-completed">Активен</span>' : '<span class="badge b-cancelled">Скрыт</span>'}</td>
            ${isOwner ? `<td style="text-align:right;white-space:nowrap"><button class="btn btn-sm" data-edit-doc="${d.id}">Изменить</button> <button class="btn btn-sm btn-danger-soft" data-del-doc="${d.id}">✕</button></td>` : ''}
          </tr>`;
        }).join('')}
      </tbody>
    </table></div></div>` : ''}

    ${catTab === 'services' ? `<div class="panel"><div class="table-wrap"><table class="tbl">
      <thead><tr><th>Категория</th><th>Услуга</th><th>Цена от</th><th>Длит.</th><th>Реколл</th><th>Статус</th>${isOwner ? '<th></th>' : ''}</tr></thead>
      <tbody>
        ${catalogCache.services.map((s) => `<tr>
          <td class="muted">${esc(s.category)}</td>
          <td><strong>${esc(s.name)}</strong></td>
          <td class="mono">${money(s.price_from)}</td>
          <td class="mono">${s.duration_min} мин</td>
          <td class="muted small">${s.recall_months ? s.recall_months + ' мес.' : '—'}</td>
          <td>${s.active ? '<span class="badge b-completed">Активна</span>' : '<span class="badge b-cancelled">Скрыта</span>'}</td>
          ${isOwner ? `<td style="text-align:right;white-space:nowrap"><button class="btn btn-sm" data-edit-srv="${s.id}">Изменить</button> <button class="btn btn-sm btn-danger-soft" data-del-srv="${s.id}">✕</button></td>` : ''}
        </tr>`).join('')}
      </tbody>
    </table></div></div>` : ''}

    ${catTab === 'timeoff' ? `<div class="panel">
      ${isOwner ? `<form id="to-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;align-items:flex-end">
        <div class="field" style="margin:0;min-width:190px"><label>Врач</label><select class="input" name="doctor_id">${catalogCache.doctors.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div>
        <div class="field" style="margin:0"><label>С</label><input class="input" type="date" name="date_from" value="${todayYmd()}" required></div>
        <div class="field" style="margin:0"><label>По</label><input class="input" type="date" name="date_to" value="${todayYmd()}" required></div>
        <div class="field" style="margin:0;flex:1;min-width:140px"><label>Причина</label><input class="input" name="reason" placeholder="Отпуск / обучение"></div>
        <button class="btn btn-primary">Добавить</button>
      </form>` : ''}
      ${timeOff.length ? `<table class="tbl"><thead><tr><th>Врач</th><th>Даты</th><th>Причина</th><th></th></tr></thead><tbody>
        ${timeOff.map((t) => `<tr><td><strong>${esc(t.doctor_name)}</strong></td><td class="mono">${esc(t.date_from)} — ${esc(t.date_to)}</td><td>${esc(t.reason || '—')}</td><td>${isOwner ? `<button class="btn btn-sm btn-danger-soft" data-del-to="${t.id}">Удалить</button>` : ''}</td></tr>`).join('')}
      </tbody></table>` : `<div class="empty"><strong>Отпусков не запланировано</strong></div>`}
    </div>` : ''}
  `;

  el.querySelectorAll('[data-ct]').forEach((b) => (b.onclick = () => { catTab = b.dataset.ct; ctx.refresh(); }));
  const addBtn = el.querySelector('#cat-add');
  if (addBtn) {
    addBtn.onclick = () => (catTab === 'doctors' ? openDoctorModal(null, ctx) : openServiceModal(null, ctx));
  }
  el.querySelectorAll('[data-edit-doc]').forEach((b) => (b.onclick = () => openDoctorModal(catalogCache.doctors.find((d) => d.id === Number(b.dataset.editDoc)), ctx)));
  el.querySelectorAll('[data-del-doc]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Удалить или скрыть врача?')) return;
    await api(`/api/doctors/${b.dataset.delDoc}`, { method: 'DELETE' });
    toast('Сохранено');
    ctx.refresh();
  }));
  el.querySelectorAll('[data-edit-srv]').forEach((b) => (b.onclick = () => openServiceModal(catalogCache.services.find((s) => s.id === Number(b.dataset.editSrv)), ctx)));
  el.querySelectorAll('[data-del-srv]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Удалить или скрыть услугу?')) return;
    await api(`/api/services/${b.dataset.delSrv}`, { method: 'DELETE' });
    toast('Сохранено');
    ctx.refresh();
  }));

  const toForm = el.querySelector('#to-form');
  if (toForm) {
    toForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('/api/time-off', { method: 'POST', body: formValues(toForm) });
        toast(r.conflicts ? `Добавлено. Внимание: есть ${r.conflicts} записей на эти даты!` : 'Отпуск добавлен', r.conflicts ? '' : 'ok');
        ctx.refresh();
      } catch (err) { toast(err.message, 'err'); }
    };
  }
  el.querySelectorAll('[data-del-to]').forEach((b) => (b.onclick = async () => {
    await api(`/api/time-off/${b.dataset.delTo}`, { method: 'DELETE' });
    ctx.refresh();
  }));
}

function openDoctorModal(doc, ctx) {
  const sched = doc?.schedule || {
    1: { from: '09:00', to: '19:00', break_from: '13:00', break_to: '14:00' },
    2: { from: '09:00', to: '19:00', break_from: '13:00', break_to: '14:00' },
    3: { from: '09:00', to: '19:00', break_from: '13:00', break_to: '14:00' },
    4: { from: '09:00', to: '19:00', break_from: '13:00', break_to: '14:00' },
    5: { from: '09:00', to: '18:00', break_from: '13:00', break_to: '14:00' },
  };
  const body = `<form id="doc-form">
    <div class="field"><label>ФИО врача *</label><input class="input" name="name" value="${esc(doc?.name || '')}" required></div>
    <div class="field-row">
      <div class="field"><label>Специализация</label><input class="input" name="specialty" value="${esc(doc?.specialty || '')}" placeholder="Терапевт, эндодонтист"></div>
      <div class="field"><label>Стаж (лет)</label><input class="input" type="number" name="experience_years" value="${doc?.experience_years || 0}" min="0"></div>
    </div>
    <div class="field"><label>Описание (показывается пациентам в боте)</label><textarea class="input" name="bio">${esc(doc?.bio || '')}</textarea></div>
    ${doc ? `<div class="field"><label>Фото врача (PNG/JPG/WebP, до 2 МБ)</label><input type="file" id="doc-photo-file" accept="image/png,image/jpeg,image/webp"></div>` : ''}
    <div class="field"><label>Оказываемые услуги</label>
      <div style="max-height:130px;overflow-y:auto;border:1px solid var(--border);border-radius:7px;padding:8px 10px;display:grid;gap:5px">
        ${catalogCache.services.map((s) => `<label class="check"><input type="checkbox" name="srv_${s.id}" ${!doc || doc.service_ids?.includes(s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('')}
      </div>
    </div>
    <div class="field"><label>График работы (рабочие дни, начало–конец, обед)</label>
      <div style="display:grid;gap:6px">
        ${WEEKDAYS.map(([w, lbl]) => {
          const d = sched[w];
          return `<div style="display:grid;grid-template-columns:56px 1fr 1fr 1fr 1fr;gap:5px;align-items:center">
            <label class="check"><input type="checkbox" name="wd_${w}" ${d ? 'checked' : ''}> ${lbl}</label>
            <input class="input" type="time" name="from_${w}" value="${d?.from || '09:00'}">
            <input class="input" type="time" name="to_${w}" value="${d?.to || '19:00'}">
            <input class="input" type="time" name="bf_${w}" value="${d?.break_from || ''}" title="Обед с">
            <input class="input" type="time" name="bt_${w}" value="${d?.break_to || ''}" title="Обед до">
          </div>`;
        }).join('')}
      </div>
    </div>
    <label class="check"><input type="checkbox" name="active" ${!doc || doc.active ? 'checked' : ''}> Активен (доступен для записи)</label>
  </form>`;
  const m = openModal(doc ? 'Редактировать врача' : 'Новый врач', body, `<button class="btn" data-c>Отмена</button><button class="btn btn-primary" form="doc-form">Сохранить</button>`);
  m.querySelector('[data-c]').onclick = closeModal;

  const photoInput = m.querySelector('#doc-photo-file');
  if (photoInput && doc) {
    photoInput.onchange = () => {
      const file = photoInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          await api(`/api/doctors/${doc.id}/photo`, { method: 'POST', body: { dataUrl: reader.result } });
          toast('Фото загружено', 'ok');
          ctx.refresh();
        } catch (err) { toast(err.message, 'err'); }
      };
      reader.readAsDataURL(file);
    };
  }

  m.querySelector('#doc-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const schedule = {};
    for (const [w] of WEEKDAYS) {
      if (f[`wd_${w}`].checked) {
        schedule[w] = { from: f[`from_${w}`].value, to: f[`to_${w}`].value, break_from: f[`bf_${w}`].value, break_to: f[`bt_${w}`].value };
      }
    }
    const service_ids = catalogCache.services.filter((s) => f[`srv_${s.id}`]?.checked).map((s) => s.id);
    const payload = {
      name: f.name.value, specialty: f.specialty.value, experience_years: Number(f.experience_years.value),
      bio: f.bio.value, active: f.active.checked, schedule, service_ids,
    };
    try {
      if (doc) await api(`/api/doctors/${doc.id}`, { method: 'PATCH', body: payload });
      else await api('/api/doctors', { method: 'POST', body: payload });
      closeModal();
      toast('Врач сохранён', 'ok');
      ctx.refresh();
    } catch (err) { toast(err.message, 'err'); }
  };
}

function openServiceModal(srv, ctx) {
  const body = `<form id="srv-form">
    <div class="field-row">
      <div class="field"><label>Категория *</label><input class="input" name="category" value="${esc(srv?.category || 'Терапия')}" required></div>
      <div class="field"><label>Название услуги *</label><input class="input" name="name" value="${esc(srv?.name || '')}" required></div>
    </div>
    <div class="field"><label>Краткое описание (для бота)</label><textarea class="input" name="description">${esc(srv?.description || '')}</textarea></div>
    <div class="field-row-3">
      <div class="field"><label>Цена от, ₽</label><input class="input" type="number" name="price_from" value="${srv?.price_from ?? 3000}" min="0"></div>
      <div class="field"><label>Длительность, мин</label><input class="input" type="number" name="duration_min" value="${srv?.duration_min ?? 30}" min="10" step="5"></div>
      <div class="field"><label>Реколл, мес. (0=выкл)</label><input class="input" type="number" name="recall_months" value="${srv?.recall_months ?? 6}" min="0"></div>
    </div>
    <div style="display:flex;gap:16px">
      <label class="check"><input type="checkbox" name="bookable" ${!srv || srv.bookable ? 'checked' : ''}> Доступна для онлайн-записи</label>
      <label class="check"><input type="checkbox" name="active" ${!srv || srv.active ? 'checked' : ''}> Активна</label>
    </div>
  </form>`;
  const m = openModal(srv ? 'Редактировать услугу' : 'Новая услуга', body, `<button class="btn" data-c>Отмена</button><button class="btn btn-primary" form="srv-form">Сохранить</button>`);
  m.querySelector('[data-c]').onclick = closeModal;
  m.querySelector('#srv-form').onsubmit = async (e) => {
    e.preventDefault();
    const payload = formValues(e.target);
    try {
      if (srv) await api(`/api/services/${srv.id}`, { method: 'PATCH', body: payload });
      else await api('/api/services', { method: 'POST', body: payload });
      closeModal();
      toast('Услуга сохранена', 'ok');
      ctx.refresh();
    } catch (err) { toast(err.message, 'err'); }
  };
}

// =====================================================================
// 10. НАСТРОЙКИ, УВЕДОМЛЕНИЯ, СОТРУДНИКИ, БЭКАП (ТОЛЬКО ВЛАДЕЛЕЦ)
// =====================================================================
export async function renderSettings(el, ctx) {
  const [{ settings: s, ai_stats, bot_enabled, bot_mode, bot_username }, users] = await Promise.all([
    api('/api/settings'),
    api('/api/users'),
  ]);

  el.innerHTML = `
    <div class="page-head">
      <div><h1>Настройки клиники</h1><p class="muted small">Реквизиты, автоматизация бота, уведомления в Telegram и доступы сотрудников</p></div>
      <div class="page-actions">
        <a class="btn" href="/api/backup">⬇ Скачать бэкап БД (.db)</a>
      </div>
    </div>

    <div class="grid-2">
      <div>
        <form class="panel" id="set-clinic-form">
          <div class="panel-head"><h2>Профиль клиники и карты</h2><button class="btn btn-primary btn-sm">Сохранить</button></div>
          <div class="field-row">
            <div class="field"><label>Название клиники</label><input class="input" name="clinic_name" value="${esc(s.clinic_name)}"></div>
            <div class="field"><label>Телефон</label><input class="input" name="clinic_phone" value="${esc(s.clinic_phone)}"></div>
          </div>
          <div class="field"><label>Адрес</label><input class="input" name="clinic_address" value="${esc(s.clinic_address)}"></div>
          <div class="field"><label>Режим работы</label><input class="input" name="clinic_hours" value="${esc(s.clinic_hours)}"></div>
          <div class="field"><label>Как добраться / парковка</label><input class="input" name="how_to_get" value="${esc(s.how_to_get)}"></div>
          <div class="field-row">
            <div class="field"><label>Ссылка на Яндекс Карты (адрес)</label><input class="input" name="map_yandex" value="${esc(s.map_yandex)}" placeholder="https://yandex.ru/maps/..."></div>
            <div class="field"><label>Ссылка на 2ГИС (адрес)</label><input class="input" name="map_2gis" value="${esc(s.map_2gis)}" placeholder="https://2gis.ru/..."></div>
          </div>
          <div class="field-row-3">
            <div class="field"><label>Отзывы Яндекс Карты</label><input class="input" name="review_yandex" value="${esc(s.review_yandex)}"></div>
            <div class="field"><label>Отзывы 2ГИС</label><input class="input" name="review_2gis" value="${esc(s.review_2gis)}"></div>
            <div class="field"><label>Отзывы ПроДокторов</label><input class="input" name="review_prodoctorov" value="${esc(s.review_prodoctorov)}"></div>
          </div>
          <div class="field"><label>Ссылка на Политику ПДн (152-ФЗ)</label><input class="input" name="privacy_url" value="${esc(s.privacy_url)}" placeholder="https://vasha-klinika.ru/privacy"></div>
        </form>

        <form class="panel" id="set-auto-form">
          <div class="panel-head"><h2>Автоматизация и тексты бота</h2><button class="btn btn-primary btn-sm">Сохранить</button></div>
          <div class="field-row-3">
            <div class="field"><label>Шаг слотов (мин)</label><input class="input" type="number" name="slot_step" value="${esc(s.slot_step)}"></div>
            <div class="field"><label>Горизонт записи (дн)</label><input class="input" type="number" name="booking_days_ahead" value="${esc(s.booking_days_ahead)}"></div>
            <div class="field"><label>Мин. за сколько (мин)</label><input class="input" type="number" name="booking_min_lead_min" value="${esc(s.booking_min_lead_min)}"></div>
          </div>
          <div class="field-row-3">
            <div class="field"><label>Запрос отзыва через (ч)</label><input class="input" type="number" name="review_delay_hours" value="${esc(s.review_delay_hours)}"></div>
            <div class="field"><label>Тихие часы с (0–23)</label><input class="input" type="number" name="quiet_from" value="${esc(s.quiet_from)}"></div>
            <div class="field"><label>Тихие часы до (0–23)</label><input class="input" type="number" name="quiet_to" value="${esc(s.quiet_to)}"></div>
          </div>
          <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:14px">
            <label class="check"><input type="checkbox" name="auto_confirm" ${s.auto_confirm === '1' ? 'checked' : ''}> Автоподтверждение слотов</label>
            <label class="check"><input type="checkbox" name="remind_24h" ${s.remind_24h === '1' ? 'checked' : ''}> Напоминать за 24 ч</label>
            <label class="check"><input type="checkbox" name="remind_2h" ${s.remind_2h === '1' ? 'checked' : ''}> Напоминать за 2 ч</label>
            <label class="check"><input type="checkbox" name="review_enabled" ${s.review_enabled === '1' ? 'checked' : ''}> Собирать отзывы</label>
            <label class="check"><input type="checkbox" name="recall_enabled" ${s.recall_enabled === '1' ? 'checked' : ''}> Авто-реколлы</label>
          </div>
          <div class="field"><label>Приветствие бота ({clinic})</label><textarea class="input" name="welcome_text">${esc(s.welcome_text)}</textarea></div>
          <div class="field"><label>Напоминание за 24ч ({date}, {time}, {doctor}, {service}, {address})</label><textarea class="input" name="text_remind24">${esc(s.text_remind24)}</textarea></div>
          <div class="field"><label>Реколл ({name}, {months}, {clinic})</label><textarea class="input" name="text_recall">${esc(s.text_recall)}</textarea></div>
        </form>
      </div>

      <div>
        <form class="panel" id="set-ai-form">
          <div class="panel-head">
            <h2>🤖 AI-консультант</h2>
            <span class="badge ${ai_stats?.enabled ? 'b-completed' : 'b-cancelled'}">${ai_stats?.enabled ? 'Активен' : 'Выключен'}</span>
          </div>
          <p class="muted small" style="margin-bottom:12px">
            Консультирует пациентов 24/7, смотрит реальные свободные окна врачей, предлагает диапазоны и автоматически записывает.
          </p>
          <div class="panel" style="padding:9px 12px;background:var(--surface-alt);margin-bottom:12px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12.5px">
            <span>Ответов (30 дн): <strong class="num">${ai_stats?.replies_30d || 0}</strong></span>
            <span>Диалогов: <strong class="num">${ai_stats?.patients_30d || 0}</strong></span>
            <span>Записей через AI: <strong class="num">${ai_stats?.bookings_30d || 0}</strong></span>
          </div>
          <div class="field">
            <label class="check"><input type="checkbox" name="ai_enabled" ${s.ai_enabled !== '0' ? 'checked' : ''}> Включить AI-консультанта в боте</label>
          </div>
          <div class="field-row">
            <div class="field"><label>Лимит ответов AI на клиента / день</label><input class="input" type="number" name="ai_daily_limit" value="${esc(s.ai_daily_limit || '40')}" min="5"></div>
            <div class="field"><label>Авто-пауза AI после ответа админа (ч)</label><input class="input" type="number" name="ai_pause_hours" value="${esc(s.ai_pause_hours || '4')}" min="0"></div>
          </div>
          <div class="field"><label>База знаний клиники (рассрочка, гарантии, парковка, FAQ)</label>
            <textarea class="input" name="ai_knowledge" rows="5">${esc(s.ai_knowledge)}</textarea>
          </div>
          <div class="field"><label>Дополнительные правила и тон общения (необязательно)</label>
            <textarea class="input" name="ai_system_extra" rows="2" placeholder="Например: всегда предлагай бесплатный первичный осмотр новым пациентам">${esc(s.ai_system_extra)}</textarea>
          </div>
          <button class="btn btn-primary btn-sm">Сохранить настройки AI</button>
        </form>

        <div class="panel">
          <div class="panel-head"><h2>Уведомления в Telegram владельца</h2><span class="badge ${bot_enabled ? 'b-completed' : 'b-new'}">${bot_enabled ? `Бот: ${bot_mode}` : 'Не подключён'}</span></div>
          <p class="muted small" style="margin-bottom:12px">
            Привяжите свой Telegram — туда будут мгновенно прилетать новые заявки, «острая боль», отмены и негативные оценки 1–3★.
          </p>
          <div class="field">
            <label>Привязанные Chat ID (через запятую)</label>
            <div style="display:flex;gap:8px">
              <input class="input mono" id="notify-ids" value="${esc(s.notify_tg_ids)}" placeholder="Нажмите «Привязать Telegram»">
              <button class="btn btn-sm" id="save-ids">Сохранить</button>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-primary btn-sm" id="btn-gen-link">Привязать Telegram (/link)</button>
            <button class="btn btn-sm" id="btn-test-notify">Тестовое уведомление</button>
          </div>
          <div id="link-box" style="margin-top:12px"></div>
        </div>

        <div class="panel">
          <div class="panel-head"><h2>Сотрудники и роли</h2><button class="btn btn-sm btn-primary" id="u-add">+ Сотрудник</button></div>
          <p class="muted small" style="margin-bottom:10px">Администратор видит записи, расписание, пациентов и чат, но <strong>не видит</strong> выручку, настройки и не может удалять негативные отзывы.</p>
          ${users.map((u) => `
            <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border);gap:8px">
              <div>
                <strong>${esc(u.name || u.login)}</strong> <span class="mono muted small">(${esc(u.login)})</span>
                <div><span class="badge ${u.role === 'owner' ? 'b-confirmed' : 'b-tag'}">${u.role === 'owner' ? 'Владелец' : 'Администратор'}</span> ${!u.active ? '<span class="badge b-cancelled">Отключён</span>' : ''}</div>
              </div>
              ${u.id !== ctx.user.id ? `<button class="btn btn-sm btn-danger-soft" data-del-u="${u.id}">Удалить</button>` : '<span class="muted small">Вы</span>'}
            </div>`).join('')}
        </div>

        <form class="panel" id="pwd-form">
          <div class="panel-head"><h2>Смена пароля</h2></div>
          <div class="field"><label>Текущий пароль</label><input class="input" type="password" name="current_password" required></div>
          <div class="field"><label>Новый пароль (мин. 6 символов)</label><input class="input" type="password" name="new_password" required minlength="6"></div>
          <button class="btn">Обновить пароль</button>
        </form>
      </div>
    </div>`;

  el.querySelector('#set-clinic-form').onsubmit = async (e) => {
    e.preventDefault();
    await api('/api/settings', { method: 'PATCH', body: formValues(e.target) });
    toast('Профиль клиники сохранён', 'ok');
    ctx.reloadMe();
  };
  el.querySelector('#set-auto-form').onsubmit = async (e) => {
    e.preventDefault();
    const raw = formValues(e.target);
    for (const k of ['auto_confirm', 'remind_24h', 'remind_2h', 'review_enabled', 'recall_enabled']) {
      raw[k] = raw[k] ? '1' : '0';
    }
    await api('/api/settings', { method: 'PATCH', body: raw });
    toast('Настройки автоматизации сохранены', 'ok');
  };
  el.querySelector('#set-ai-form').onsubmit = async (e) => {
    e.preventDefault();
    const raw = formValues(e.target);
    raw.ai_enabled = raw.ai_enabled ? '1' : '0';
    await api('/api/settings', { method: 'PATCH', body: raw });
    await ctx.reloadMe();
    toast('Настройки AI-консультанта сохранены', 'ok');
    ctx.refresh();
  };
  el.querySelector('#save-ids').onclick = async () => {
    await api('/api/settings', { method: 'PATCH', body: { notify_tg_ids: el.querySelector('#notify-ids').value } });
    toast('Chat ID сохранены', 'ok');
  };
  el.querySelector('#btn-gen-link').onclick = async () => {
    const r = await api('/api/settings/link-token', { method: 'POST', body: {} });
    el.querySelector('#link-box').innerHTML = `
      <div class="panel" style="padding:10px 12px;background:var(--accent-soft)">
        <div class="small">Отправьте боту ${bot_username ? `@${esc(bot_username)}` : ''} эту команду:</div>
        <div class="mono" style="margin:6px 0;font-weight:600">${esc(r.command)}</div>
        ${r.deepLink ? `<a class="btn btn-primary btn-sm" href="${esc(r.deepLink)}" target="_blank">Открыть в Telegram</a>` : ''}
      </div>`;
  };
  el.querySelector('#btn-test-notify').onclick = async () => {
    try {
      await api('/api/settings/test-notify', { method: 'POST', body: {} });
      toast('Тестовое уведомление отправлено в Telegram', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  };

  el.querySelector('#u-add').onclick = () => {
    const body = `<form id="new-u-form">
      <div class="field"><label>Имя сотрудника *</label><input class="input" name="name" required placeholder="Анна (ресепшен)"></div>
      <div class="field"><label>Логин (латиница) *</label><input class="input" name="login" required placeholder="admin1"></div>
      <div class="field"><label>Пароль (мин. 6 символов) *</label><input class="input" type="password" name="password" required minlength="6"></div>
      <div class="field"><label>Роль</label><select class="input" name="role"><option value="admin">Администратор (ресепшен)</option><option value="owner">Владелец (полный доступ)</option></select></div>
    </form>`;
    const m = openModal('Новый сотрудник', body, `<button class="btn" data-c>Отмена</button><button class="btn btn-primary" form="new-u-form">Создать</button>`);
    m.querySelector('[data-c]').onclick = closeModal;
    m.querySelector('#new-u-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('/api/users', { method: 'POST', body: formValues(e.target) });
        closeModal();
        toast('Сотрудник создан', 'ok');
        ctx.refresh();
      } catch (err) { toast(err.message, 'err'); }
    };
  };
  el.querySelectorAll('[data-del-u]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Удалить учётную запись сотрудника?')) return;
    await api(`/api/users/${b.dataset.delU}`, { method: 'DELETE' });
    ctx.refresh();
  }));
  el.querySelector('#pwd-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/password', { method: 'POST', body: formValues(e.target) });
      e.target.reset();
      toast('Пароль успешно обновлён', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  };
}
