// Telegram-бот для пациентов стоматологии (polling и webhook, FSM в SQLite).
import fs from 'node:fs';
import path from 'node:path';
import { q, getSettings, saveSettings } from './db.js';
import { config } from './config.js';
import { tg, tgUpload, tgEnabled, send, edit, answer, ikb, btn, urlBtn } from './telegram.js';
import {
  esc, fill, humanDate, shortDate, packDate, unpackDate, packTime, unpackTime,
  money, normPhone, fmtPhone, int, sleep,
} from './util.js';
import {
  listServices, getService, serviceCategories, listDoctors, getDoctor,
  doctorsForService, availableDates, availableSlots,
} from './services/catalog.js';
import { upsertPatientFromTg, setPatientContact, setConsent } from './services/patients.js';
import {
  createBooking, createRequest, patientConfirmAttendance, patientCancel,
  patientReschedule, upcomingForPatient, historyForPatient, patientOwns, STATUS_LABELS,
} from './services/appointments.js';
import { apptCard, manageKb } from './services/notify.js';
import {
  createReview, addReviewComment, publicReviewKb, inboundMessage, trackBroadcastClick,
} from './services/engagement.js';
import { getAiConfig, isAiPausedFor, setAiPause, replyWithAi } from './services/ai.js';
import { bus, logEvent } from './bus.js';
import { notifyStaff } from './services/notify.js';

const PREFERRED_SLOTS = ['Срочно сегодня', 'Утром (9:00–13:00)', 'Днём (13:00–17:00)', 'Вечером (17:00–20:00)', 'Любое время'];

// ---------- FSM-состояния в SQLite ----------
function getState(tgId) {
  const r = q.get('SELECT state, data FROM bot_state WHERE tg_id = ?', tgId);
  if (!r) return { state: '', data: {} };
  let data = {};
  try { data = JSON.parse(r.data || '{}'); } catch {}
  return { state: r.state || '', data };
}

function setState(tgId, state, data = {}) {
  q.run(
    `INSERT INTO bot_state(tg_id, state, data, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(tg_id) DO UPDATE SET state = excluded.state, data = excluded.data, updated_at = excluded.updated_at`,
    tgId, state, JSON.stringify(data || {}), Date.now(),
  );
}

const clearState = (tgId) => setState(tgId, '', {});

// Удобный хелпер: обновить текущее сообщение (при callback) или прислать новое
async function show(chatId, msgId, text, extra = {}) {
  if (msgId) {
    try {
      return await edit(chatId, msgId, text, extra);
    } catch {
      // Если сообщение было с фото или слишком старое — отправим новое
    }
  }
  return send(chatId, text, extra);
}

// ---------- Главное меню ----------
function mainMenuKb() {
  const rows = [
    [btn('🦷 Записаться на приём', 'm:book')],
    [btn('🔥 Болит зуб / Консультация', 'm:pain')],
  ];
  if (getAiConfig().enabled) {
    rows.push([btn('🤖 AI-консультант (вопросы и подбор времени)', 'm:ai')]);
  }
  rows.push(
    [btn('📅 Мои записи', 'm:my'), btn('💬 Администратор', 'm:chat')],
    [btn('💳 Цены', 'm:prices'), btn('👨‍⚕️ Врачи', 'm:docs')],
    [btn('📍 О клинике и контакты', 'm:info')],
  );
  return ikb(rows);
}

async function showHome(chatId, msgId = null, patient = null) {
  const s = getSettings();
  const text = fill(s.welcome_text, {
    clinic: s.clinic_name,
    name: (patient?.name || '').split(' ')[0] || '',
  });
  await show(chatId, msgId, esc(text), mainMenuKb());
}

// ---------- Шаги записи на приём ----------
async function showCategories(chatId, msgId) {
  const cats = serviceCategories();
  if (!cats.length) {
    return show(chatId, msgId, 'Сейчас онлайн-запись настраивается. Оставьте заявку, и администратор подберёт время.', ikb([
      [btn('📝 Оставить заявку', 'm:pain')],
      [btn('⬅️ В меню', 'm:home')],
    ]));
  }
  const rows = cats.map((c, idx) => [btn(c, `bk:c:${idx}`)]);
  rows.push([btn('🔥 Не знаю, что выбрать / болит зуб', 'm:pain')]);
  rows.push([btn('⬅️ В меню', 'm:home')]);
  await show(chatId, msgId, '<b>Запись на приём</b>\nВыберите направление:', ikb(rows));
}

async function showServicesInCategory(chatId, msgId, catIdx) {
  const cats = serviceCategories();
  const category = cats[catIdx];
  if (!category) return showCategories(chatId, msgId);
  const list = listServices({ activeOnly: true }).filter((s) => s.bookable && s.category === category);
  const rows = list.map((s) => [
    btn(`${s.name} · от ${money(s.price_from)}`, `bk:s:${s.id}`),
  ]);
  rows.push([btn('⬅️ Направления', 'm:book')]);
  await show(chatId, msgId, `<b>${esc(category)}</b>\nВыберите услугу:`, ikb(rows));
}

async function showDoctorsForService(chatId, msgId, serviceId) {
  const service = getService(serviceId);
  if (!service || !service.active) return showCategories(chatId, msgId);
  const docs = doctorsForService(serviceId);
  if (!docs.length) {
    return show(chatId, msgId, 'По этой услуге пока нет свободных врачей. Оставьте заявку — администратор подберёт время.', ikb([
      [btn('📝 Оставить заявку', 'm:pain')],
      [btn('⬅️ В меню', 'm:home')],
    ]));
  }
  if (docs.length === 1) return showDates(chatId, msgId, serviceId, docs[0].id);
  const rows = [[btn('✨ Любой свободный врач (быстрее)', `bk:d:${serviceId}:0`)]];
  for (const d of docs) rows.push([btn(`👨‍⚕️ ${d.name}`, `bk:d:${serviceId}:${d.id}`)]);
  rows.push([btn('⬅️ К направлениям', 'm:book')]);
  const info = [
    `<b>${esc(service.name)}</b>`,
    `от ${money(service.price_from)} · ${service.duration_min} мин`,
    service.description ? `\n${esc(service.description)}` : '',
    '\nВыберите врача:',
  ].filter(Boolean).join('\n');
  await show(chatId, msgId, info, ikb(rows));
}

async function showDates(chatId, msgId, serviceId, doctorId) {
  const service = getService(serviceId);
  const doctor = doctorId ? getDoctor(doctorId) : null;
  const dates = availableDates(serviceId, doctorId);
  if (!dates.length) {
    return show(
      chatId, msgId,
      `На ближайшие дни свободных окон нет.\nОставьте заявку — администратор найдёт ближайшую возможность и свяжется с вами.`,
      ikb([[btn('📝 Оставить заявку', 'm:pain')], [btn('⬅️ Выбрать другого врача', `bk:s:${serviceId}`)], [btn('⬅️ В меню', 'm:home')]]),
    );
  }
  const rows = [];
  for (let i = 0; i < dates.length; i += 2) {
    rows.push(dates.slice(i, i + 2).map((d) => btn(`📅 ${shortDate(d)}`, `bk:dt:${serviceId}:${doctorId}:${packDate(d)}`)));
  }
  rows.push([btn('⬅️ Назад', `bk:s:${serviceId}`)]);
  const header = `<b>${esc(service?.name || 'Приём')}</b>\n👨‍⚕️ ${esc(doctor ? doctor.name : 'Любой свободный врач')}\n\nВыберите дату:`;
  await show(chatId, msgId, header, ikb(rows));
}

async function showTimes(chatId, msgId, serviceId, doctorId, date) {
  const service = getService(serviceId);
  const doctor = doctorId ? getDoctor(doctorId) : null;
  const slots = availableSlots(serviceId, doctorId, date);
  if (!slots.length) return showDates(chatId, msgId, serviceId, doctorId);
  const rows = [];
  for (let i = 0; i < slots.length; i += 4) {
    rows.push(slots.slice(i, i + 4).map((s) => btn(s.time, `bk:tm:${serviceId}:${doctorId}:${packDate(date)}:${packTime(s.time)}`)));
  }
  rows.push([btn('⬅️ Другая дата', `bk:d:${serviceId}:${doctorId}`)]);
  const header = `<b>${esc(service?.name || 'Приём')}</b>\n👨‍⚕️ ${esc(doctor ? doctor.name : 'Любой свободный врач')}\n📅 ${esc(humanDate(date))}\n\nВыберите удобное время:`;
  await show(chatId, msgId, header, ikb(rows));
}

// ---------- Согласие 152-ФЗ + телефон (общий шаг для записи и заявки) ----------
async function proceedPendingAction(chatId, msgId, patient, payload) {
  if (!patient.consent_at) {
    setState(patient.tg_id, 'wait_consent', payload);
    const privacy = getSettings().privacy_url;
    const text =
      `Перед записью подтвердите согласие на обработку персональных данных (имя и номер телефона нужны для записи и напоминаний, в соответствии с 152-ФЗ).` +
      (privacy ? `\n\nПолитика конфиденциальности: ${esc(privacy)}` : '');
    return show(chatId, msgId, text, ikb([
      [btn('✅ Принимаю и продолжаю', 'cs:ok')],
      [btn('❌ Отмена', 'm:home')],
    ]));
  }
  if (!patient.phone) {
    setState(patient.tg_id, 'wait_phone', payload);
    if (msgId) await edit(chatId, msgId, 'Последний шаг — оставьте номер телефона для связи.').catch(() => {});
    return send(
      chatId,
      'Нажмите кнопку <b>«📱 Отправить мой номер»</b> ниже или напишите телефон вручную (например, <code>+7 999 123-45-67</code>):',
      {
        reply_markup: {
          keyboard: [[{ text: '📱 Отправить мой номер', request_contact: true }], [{ text: 'Отмена' }]],
          resize_keyboard: true,
          one_time_keyboard: true,
        },
      },
    );
  }
  return finalizePending(chatId, msgId, patient, payload);
}

async function finalizePending(chatId, msgId, patient, payload) {
  clearState(patient.tg_id);
  const s = getSettings();

  if (payload.type === 'booking') {
    try {
      const a = createBooking({
        patientId: patient.id,
        serviceId: payload.serviceId,
        doctorId: payload.doctorId,
        date: payload.date,
        time: payload.time,
        source: payload.source || 'bot',
        aiSummary: payload.aiSummary || '',
        broadcastId: payload.broadcastId || 0,
      });
      const statusText = a.status === 'confirmed'
        ? '✅ <b>Вы записаны!</b>\nЖдём вас в назначенное время — мы напомним накануне.'
        : '🕒 <b>Заявка на запись принята!</b>\nАдминистратор подтвердит время в ближайшее время, и я сразу напишу вам.';
      const body = `${statusText}\n\n${apptCard(a)}\n📍 ${esc(s.clinic_address)}\n📞 ${esc(s.clinic_phone)}`;
      return show(chatId, msgId, body, ikb([
        [btn('🔄 Перенести', `ap:rs:${a.id}`), btn('❌ Отменить', `ap:cx:${a.id}`)],
        [btn('⬅️ В главное меню', 'm:home')],
      ]));
    } catch (e) {
      return show(chatId, msgId, `⚠️ ${esc(e.message)}`, ikb([
        [btn('Выбрать другое время', `bk:dt:${payload.serviceId}:${payload.doctorId}:${packDate(payload.date)}`)],
        [btn('⬅️ В меню', 'm:home')],
      ]));
    }
  }

  if (payload.type === 'request') {
    createRequest({
      patientId: patient.id,
      complaint: payload.complaint || '',
      photoFileId: payload.photoFileId || '',
      preferred: payload.preferred || '',
      urgent: Boolean(payload.urgent),
      source: payload.source || 'bot',
      aiSummary: payload.aiSummary || '',
    });
    const text = payload.urgent
      ? `🔥 <b>Срочная заявка передана в клинику!</b>\n\nАдминистратор свяжется с вами в ближайшее время по номеру ${esc(fmtPhone(patient.phone))} или напишет прямо сюда.\nЕсли боль очень сильная — позвоните нам: ${esc(s.clinic_phone)}`
      : `✅ <b>Заявка принята!</b>\n\nАдминистратор подберёт подходящего врача и время, и напишет вам сюда или позвонит на ${esc(fmtPhone(patient.phone))}.`;
    return show(chatId, msgId, text, ikb([[btn('⬅️ В главное меню', 'm:home')]]));
  }
}

// ---------- Заявка «Болит зуб / Консультация» ----------
async function showPainStart(chatId, msgId) {
  await show(
    chatId, msgId,
    '<b>Срочная помощь или консультация</b>\nЕсли вы не уверены, какую услугу выбрать, или зуб уже беспокоит — опишите ситуацию, и мы сами подберём врача и время.\n\nНасколько срочно?',
    ikb([
      [btn('🔥 Острая боль — нужно срочно', 'rq:u:1')],
      [btn('📝 Планово / не знаю, что выбрать', 'rq:u:0')],
      [btn('⬅️ В меню', 'm:home')],
    ]),
  );
}

async function askPainPreferred(chatId, msgId, tgId, data) {
  setState(tgId, 'req_pref', data);
  const rows = PREFERRED_SLOTS.map((label, idx) => [btn(label, `rq:p:${idx}`)]);
  rows.push([btn('❌ Отмена', 'm:home')]);
  await show(chatId, msgId, 'Когда вам удобнее прийти?', ikb(rows));
}

// ---------- Мои записи и история ----------
async function showMyAppointments(chatId, msgId, patient) {
  const list = upcomingForPatient(patient.id);
  if (!list.length) {
    return show(chatId, msgId, '<b>Мои записи</b>\nУ вас пока нет предстоящих записей.', ikb([
      [btn('🦷 Записаться на приём', 'm:book')],
      [btn('📜 История визитов', 'm:hist')],
      [btn('⬅️ В меню', 'm:home')],
    ]));
  }
  const blocks = list.map((a, i) => {
    const st = a.patient_confirmed_at
      ? '✅ Визит подтверждён вами'
      : a.status === 'confirmed' ? '✅ Подтверждена клиникой' : '🕒 Ожидает подтверждения';
    const card = a.kind === 'request' && !a.date
      ? `📝 <b>Заявка</b>: ${esc(a.complaint || 'консультация')}\n🕐 Удобно: ${esc(a.preferred || 'любое время')}`
      : apptCard(a);
    return `${i + 1}. ${card}\n<i>${st}</i>`;
  });
  const rows = [];
  for (const a of list.slice(0, 5)) {
    const row = [];
    if (a.date && a.service_id) row.push(btn(`🔄 Перенести (${shortDate(a.date)})`, `ap:rs:${a.id}`));
    row.push(btn(`❌ Отменить${a.date ? ` (${a.start_time})` : ''}`, `ap:cx:${a.id}`));
    rows.push(row);
  }
  rows.push([btn('📜 История визитов', 'm:hist'), btn('🦷 Новая запись', 'm:book')]);
  rows.push([btn('⬅️ В меню', 'm:home')]);
  await show(chatId, msgId, `<b>Ваши записи</b>\n\n${blocks.join('\n\n')}`, ikb(rows));
}

async function showHistory(chatId, msgId, patient) {
  const list = historyForPatient(patient.id, 10).filter((a) => a.status === 'completed');
  if (!list.length) {
    return show(chatId, msgId, '<b>История визитов</b>\nЗавершённых визитов пока нет.', ikb([
      [btn('⬅️ Мои записи', 'm:my')],
      [btn('⬅️ В меню', 'm:home')],
    ]));
  }
  const lines = list.map((a) => {
    let s = `📅 ${esc(a.date ? shortDate(a.date) : '')} — <b>${esc(a.service_name || 'Приём')}</b>`;
    if (a.doctor_name) s += `\n👨‍⚕️ ${esc(a.doctor_name)}`;
    if (a.recommendations) s += `\n📝 Рекомендации: ${esc(a.recommendations)}`;
    return s;
  });
  await show(chatId, msgId, `<b>Прошлые визиты</b>\n\n${lines.join('\n\n')}`, ikb([
    [btn('🦷 Записаться снова', 'm:book')],
    [btn('⬅️ Мои записи', 'm:my')],
  ]));
}

// ---------- Перенос записи пациентом ----------
async function showRescheduleDates(chatId, msgId, apptId, patient) {
  let a;
  try { a = patientOwns(apptId, patient.id); } catch (e) { return show(chatId, msgId, esc(e.message), ikb([[btn('⬅️ В меню', 'm:home')]])); }
  if (!a.service_id) {
    return show(chatId, msgId, 'Для переноса этой записи напишите администратору — он сразу подберёт новое время.', ikb([
      [btn('💬 Написать администратору', 'm:chat')],
      [btn('⬅️ Мои записи', 'm:my')],
    ]));
  }
  const dates = availableDates(a.service_id, a.doctor_id || 0, { excludeId: a.id });
  if (!dates.length) {
    return show(chatId, msgId, 'Свободных окон на ближайшие дни нет — напишите администратору.', ikb([
      [btn('💬 Написать администратору', 'm:chat')],
      [btn('⬅️ Мои записи', 'm:my')],
    ]));
  }
  const rows = [];
  for (let i = 0; i < dates.length; i += 2) {
    rows.push(dates.slice(i, i + 2).map((d) => btn(`📅 ${shortDate(d)}`, `rs:dt:${a.id}:${packDate(d)}`)));
  }
  rows.push([btn('⬅️ Отмена', 'm:my')]);
  await show(chatId, msgId, `<b>Перенос записи</b>\n${apptCard(a)}\n\nВыберите новую дату:`, ikb(rows));
}

async function showRescheduleTimes(chatId, msgId, apptId, date, patient) {
  let a;
  try { a = patientOwns(apptId, patient.id); } catch (e) { return show(chatId, msgId, esc(e.message), ikb([[btn('⬅️ В меню', 'm:home')]])); }
  const slots = availableSlots(a.service_id, a.doctor_id || 0, date, { excludeId: a.id });
  if (!slots.length) return showRescheduleDates(chatId, msgId, apptId, patient);
  const rows = [];
  for (let i = 0; i < slots.length; i += 4) {
    rows.push(slots.slice(i, i + 4).map((s) => btn(s.time, `rs:tm:${a.id}:${packDate(date)}:${packTime(s.time)}`)));
  }
  rows.push([btn('⬅️ Другая дата', `ap:rs:${a.id}`)]);
  await show(chatId, msgId, `<b>Новая дата: ${esc(humanDate(date))}</b>\nВыберите время:`, ikb(rows));
}

// ---------- Прайс, Врачи, О клинике ----------
async function showPrices(chatId, msgId) {
  const list = listServices({ activeOnly: true });
  if (!list.length) return show(chatId, msgId, 'Прайс-лист сейчас обновляется.', ikb([[btn('⬅️ В меню', 'm:home')]]));
  const byCat = new Map();
  for (const s of list) {
    if (!byCat.has(s.category)) byCat.set(s.category, []);
    byCat.get(s.category).push(s);
  }
  const sections = [];
  for (const [cat, items] of byCat) {
    const rows = items.map((s) => `• ${esc(s.name)} — <b>от ${money(s.price_from)}</b> <i>(${s.duration_min} мин)</i>`);
    sections.push(`<b>${esc(cat)}</b>\n${rows.join('\n')}`);
  }
  const text = `<b>Прайс-лист</b>\n<i>Точную стоимость врач рассчитает на осмотре до начала лечения.</i>\n\n${sections.join('\n\n')}`.slice(0, 4000);
  await show(chatId, msgId, text, ikb([
    [btn('🦷 Записаться на приём', 'm:book')],
    [btn('⬅️ В меню', 'm:home')],
  ]));
}

async function showDoctors(chatId, msgId) {
  const docs = listDoctors({ activeOnly: true });
  if (!docs.length) return show(chatId, msgId, 'Список врачей скоро появится.', ikb([[btn('⬅️ В меню', 'm:home')]]));
  const rows = docs.map((d) => [btn(`👨‍⚕️ ${d.name}${d.specialty ? ` · ${d.specialty.split(',')[0]}` : ''}`, `doc:${d.id}`)]);
  rows.push([btn('⬅️ В меню', 'm:home')]);
  await show(chatId, msgId, '<b>Наши врачи</b>\nНажмите на врача, чтобы узнать подробнее или записаться к нему:', ikb(rows));
}

async function showDoctorCard(chatId, msgId, doctorId) {
  const d = getDoctor(doctorId);
  if (!d || !d.active) return showDoctors(chatId, msgId);
  const caption = [
    `<b>${esc(d.name)}</b>`,
    d.specialty ? esc(d.specialty) : '',
    d.experience_years ? `Стаж: ${d.experience_years} лет` : '',
    d.bio ? `\n${esc(d.bio)}` : '',
  ].filter(Boolean).join('\n');
  const kb = ikb([
    [btn('🦷 Записаться к этому врачу', `doc:bk:${d.id}`)],
    [btn('⬅️ Все врачи', 'm:docs'), btn('🏠 Меню', 'm:home')],
  ]);

  // Если есть фото врача — отправляем с фото и кешируем photo_file_id
  if (d.photo_file_id) {
    try {
      await tg('sendPhoto', { chat_id: chatId, photo: d.photo_file_id, caption, parse_mode: 'HTML', ...kb });
      return;
    } catch {}
  }
  if (d.photo) {
    const filePath = path.join(config.dataDir, 'uploads', path.basename(d.photo));
    if (fs.existsSync(filePath)) {
      try {
        const res = await tgUpload('sendPhoto', 'photo', filePath, { chat_id: chatId, caption, parse_mode: 'HTML', ...kb });
        const fid = res?.photo?.at(-1)?.file_id;
        if (fid) q.run('UPDATE doctors SET photo_file_id = ? WHERE id = ?', fid, d.id);
        return;
      } catch {}
    }
  }
  await show(chatId, msgId, caption, kb);
}

async function showDoctorServices(chatId, msgId, doctorId) {
  const d = getDoctor(doctorId);
  if (!d) return showDoctors(chatId, msgId);
  const all = listServices({ activeOnly: true }).filter((s) => s.bookable);
  const list = d.service_ids.length ? all.filter((s) => d.service_ids.includes(s.id)) : all;
  const rows = list.map((s) => [btn(`${s.name} · от ${money(s.price_from)}`, `bk:d:${s.id}:${d.id}`)]);
  rows.push([btn('⬅️ К врачам', 'm:docs')]);
  await show(chatId, msgId, `<b>Запись к врачу: ${esc(d.name)}</b>\nВыберите услугу:`, ikb(rows));
}

async function showClinicInfo(chatId, msgId) {
  const s = getSettings();
  const lines = [
    `<b>${esc(s.clinic_name)}</b>`,
    s.clinic_address ? `📍 ${esc(s.clinic_address)}` : '',
    s.how_to_get ? `🚪 ${esc(s.how_to_get)}` : '',
    s.clinic_hours ? `🕐 ${esc(s.clinic_hours)}` : '',
    s.clinic_phone ? `📞 ${esc(s.clinic_phone)}` : '',
  ].filter(Boolean);
  const rows = [];
  const maps = [];
  if (s.map_yandex) maps.push(urlBtn('Яндекс Карты', s.map_yandex));
  if (s.map_2gis) maps.push(urlBtn('2ГИС', s.map_2gis));
  if (maps.length) rows.push(maps);
  rows.push([btn('🦷 Записаться', 'm:book'), btn('💬 Написать клинике', 'm:chat')]);
  rows.push([btn('⬅️ В меню', 'm:home')]);
  await show(chatId, msgId, lines.join('\n'), ikb(rows));
  if (s.latitude && s.longitude && !Number.isNaN(Number(s.latitude)) && !Number.isNaN(Number(s.longitude))) {
    await tg('sendLocation', { chat_id: chatId, latitude: Number(s.latitude), longitude: Number(s.longitude) }).catch(() => {});
  }
}

// ---------- Привязка Telegram владельца/администратора (/link) ----------
async function handleOwnerLink(chatId, token) {
  const expected = getSettings().owner_link_token;
  if (!expected || !token || token.trim() !== expected) {
    return send(chatId, '❌ Код привязки недействителен или устарел. Сгенерируйте новый в админ-панели → Настройки.');
  }
  const current = String(getSettings().notify_tg_ids || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (!current.includes(String(chatId))) current.push(String(chatId));
  saveSettings({ notify_tg_ids: current.join(','), owner_link_token: '' });
  return send(
    chatId,
    `✅ <b>Этот Telegram привязан к уведомлениям клиники!</b>\n\nСюда будут приходить новые записи, срочные заявки, отмены, сообщения пациентов и негативные оценки.\nВаш Chat ID: <code>${chatId}</code>`,
  );
}

// ---------- Обработка входящих обновлений Telegram ----------
// Последовательная очередь по chat_id: быстрые сообщения от одного клиента не гоняются друг с другом
const chatQueues = new Map();
function enqueueChat(chatId, fn) {
  const prev = chatQueues.get(chatId) || Promise.resolve();
  const next = prev.then(fn, fn).finally(() => {
    if (chatQueues.get(chatId) === next) chatQueues.delete(chatId);
  });
  chatQueues.set(chatId, next);
  return next;
}

export async function handleUpdate(update) {
  const chatId = update.callback_query?.message?.chat?.id || update.message?.chat?.id || 0;
  return enqueueChat(chatId, async () => {
    try {
      if (update.callback_query) return await onCallback(update.callback_query);
      if (update.message) return await onMessage(update.message);
    } catch (e) {
      console.error('[bot] ошибка обработки update:', e);
    }
  });
}

async function onMessage(msg) {
  if (!msg.from || msg.from.is_bot || msg.chat?.type !== 'private') return;
  const chatId = msg.chat.id;
  const patient = upsertPatientFromTg(msg.from);
  const text = (msg.text || msg.caption || '').trim();
  const photoFileId = msg.photo?.at(-1)?.file_id || '';

  // Команды
  if (text.startsWith('/start')) {
    clearState(patient.tg_id);
    const arg = text.split(/\s+/)[1] || '';
    if (arg.startsWith('link_')) return handleOwnerLink(chatId, arg.slice(5));
    if (arg === 'book') return showCategories(chatId, null);
    return showHome(chatId, null, patient);
  }
  if (text === '/menu') {
    clearState(patient.tg_id);
    return showHome(chatId, null, patient);
  }
  if (text === '/cancel' || text === 'Отмена') {
    clearState(patient.tg_id);
    await send(chatId, 'Действие отменено.', { reply_markup: { remove_keyboard: true } });
    return showHome(chatId, null, patient);
  }
  if (text.startsWith('/link')) {
    return handleOwnerLink(chatId, text.split(/\s+/)[1] || '');
  }

  const st = getState(patient.tg_id);

  // Ожидание номера телефона (контакт или текст)
  if (st.state === 'wait_phone') {
    const rawPhone = msg.contact?.phone_number || text;
    const phone = normPhone(rawPhone);
    if (!phone) {
      return send(chatId, 'Не похоже на номер телефона. Нажмите кнопку «📱 Отправить мой номер» или напишите в формате +7 999 123-45-67.');
    }
    const contactName = msg.contact
      ? [msg.contact.first_name, msg.contact.last_name].filter(Boolean).join(' ')
      : '';
    const updated = setPatientContact(patient.id, { phone, name: patient.name || contactName });
    await send(chatId, `📱 Номер ${esc(fmtPhone(updated.phone))} сохранён.`, { reply_markup: { remove_keyboard: true } });
    return finalizePending(chatId, null, updated, st.data);
  }

  // Ожидание описания проблемы («Болит зуб / Консультация»)
  if (st.state === 'req_complaint') {
    if (!text && !photoFileId) {
      return send(chatId, 'Опишите проблему текстом или прикрепите фото/снимок.');
    }
    const nextData = { ...st.data, complaint: text || 'Фото/снимок без текста', photoFileId };
    return askPainPreferred(chatId, null, patient.tg_id, nextData);
  }

  // Ожидание комментария к негативной оценке (1–3★)
  if (st.state === 'review_comment') {
    clearState(patient.tg_id);
    if (text && st.data.reviewId) {
      addReviewComment(st.data.reviewId, patient.id, text);
    }
    return send(
      chatId,
      'Спасибо, что поделились! Ваше сообщение уже передано руководителю клиники — мы обязательно разберёмся и свяжемся с вами.',
      ikb([[btn('⬅️ В меню', 'm:home')]]),
    );
  }

  // Режим AI-консультанта: свободные текстовые сообщения вне спец-форм
  if (text && st.state !== 'chat' && getAiConfig().enabled && !isAiPausedFor(patient)) {
    // Сохраняем входящее сообщение пациента в общую историю чата (без лишнего алерта — отвечает AI)
    const now = Date.now();
    const inId = q.insert(
      `INSERT INTO messages(patient_id, direction, text, photo_file_id, created_at) VALUES (?,?,?,?,?)`,
      patient.id, 'in', String(text).slice(0, 4000), photoFileId, now,
    );
    q.run('UPDATE patients SET last_message_at = ? WHERE id = ?', now, patient.id);
    bus.publish('message', { patient_id: patient.id, id: inId });

    // Обновляем статус «печатает...» каждые 4 секунды, пока AI подбирает слоты и формулирует ответ
    const sendTyping = () => tg('sendChatAction', { chat_id: chatId, action: 'typing' }, { retries: 0, timeoutMs: 4000 }).catch(() => {});
    sendTyping();
    const typingTimer = setInterval(sendTyping, 4000);

    try {
      const aiRes = await replyWithAi(patient, text);
      clearInterval(typingTimer);
      if (aiRes) {
        const kbRows = [];
        // Если AI предложил свободные слоты — добавим кнопки быстрого выбора времени прямо под ответом
        if (aiRes.suggestedSlots?.length) {
          for (let i = 0; i < aiRes.suggestedSlots.length; i += 2) {
            kbRows.push(
              aiRes.suggestedSlots.slice(i, i + 2).map((sl) =>
                btn(`📅 ${sl.label}`, `bk:tm:${sl.serviceId}:${sl.doctorId}:${packDate(sl.date)}:${packTime(sl.time)}`),
              ),
            );
          }
        }
        if (aiRes.bookedAppointment) {
          kbRows.push([
            btn('🔄 Перенести', `ap:rs:${aiRes.bookedAppointment.id}`),
            btn('❌ Отменить', `ap:cx:${aiRes.bookedAppointment.id}`),
          ]);
        }
        if (!aiRes.handedOff && !aiRes.pendingAction) {
          kbRows.push([btn('👤 Позвать администратора', 'ai:human'), btn('🏠 Меню', 'm:home')]);
        } else if (!aiRes.pendingAction) {
          kbRows.push([btn('🏠 В главное меню', 'm:home')]);
        }

        await send(chatId, esc(aiRes.text), kbRows.length ? ikb(kbRows) : {});

        // Если AI начал оформление записи/заявки, но ещё нет согласия 152-ФЗ или телефона — запускаем нативный шаг
        if (aiRes.pendingAction) {
          await proceedPendingAction(chatId, null, patient, aiRes.pendingAction);
        }
        return;
      }
    } catch (e) {
      clearInterval(typingTimer);
      console.error('[ai] ошибка ответа:', e.message);
      // Фолбэк: уведомляем живого администратора, чтобы клиент не остался без ответа
      q.run('UPDATE patients SET unread = unread + 1 WHERE id = ?', patient.id);
      bus.publish('message', { patient_id: patient.id });
      notifyStaff(`💬 <b>Сообщение пациента (AI недоступен)</b>\n👤 ${esc(patient.name)}\n\n${esc(text)}`, { link: `chat/${patient.id}` });
      return send(
        chatId,
        '💬 Передал ваш вопрос администратору клиники — мы ответим здесь в ближайшее время.',
        ikb([[btn('🦷 Записаться по кнопкам', 'm:book')], [btn('⬅️ Главное меню', 'm:home')]]),
      );
    }
  }

  // Режим чата с живым администратором или когда AI выключен / на паузе
  if (text || photoFileId) {
    const { firstInWhile } = inboundMessage(patient, { text, photoFileId });
    if (st.state === 'chat') clearState(patient.tg_id);
    if (firstInWhile) {
      await send(
        chatId,
        '💬 Сообщение передано администратору клиники. Мы ответим прямо сюда в ближайшее время.',
        ikb([[btn('🦷 Записаться онлайн', 'm:book')], [btn('⬅️ Главное меню', 'm:home')]]),
      );
    }
  }
}

async function onCallback(cb) {
  const msg = cb.message;
  if (!msg || !cb.from) return;
  const chatId = msg.chat.id;
  const msgId = msg.message_id;
  const patient = upsertPatientFromTg(cb.from);
  const data = cb.data || '';
  const parts = data.split(':');
  const [ns, a1, a2, a3, a4, a5] = parts;

  // Не ждём ответа answerCallbackQuery — отвечаем на нажатие кнопки сразу в параллели (в 2 раза быстрее)
  answer(cb.id);

  // Главное меню и разделы
  if (ns === 'm') {
    clearState(patient.tg_id);
    if (a1 === 'home') return showHome(chatId, msgId, patient);
    if (a1 === 'book') return showCategories(chatId, msgId);
    if (a1 === 'pain') return showPainStart(chatId, msgId);
    if (a1 === 'my') return showMyAppointments(chatId, msgId, patient);
    if (a1 === 'hist') return showHistory(chatId, msgId, patient);
    if (a1 === 'prices') return showPrices(chatId, msgId);
    if (a1 === 'docs') return showDoctors(chatId, msgId);
    if (a1 === 'info') return showClinicInfo(chatId, msgId);
    if (a1 === 'ai') {
      setAiPause(patient.id, 0); // снимаем паузу, если была
      return show(
        chatId, msgId,
        '🤖 <b>AI-консультант клиники</b>\n\nНапишите обычным сообщением, что вас интересует или беспокоит — например:\n• <i>«Сколько стоит чистка и какие окна есть на этой неделе вечером?»</i>\n• <i>«Ноет верхний зуб на горячее, к кому лучше записаться?»</i>\n\nЯ посмотрю свободное время врачей и сразу запишу вас.',
        ikb([[btn('👤 Позвать живого администратора', 'ai:human')], [btn('⬅️ В меню', 'm:home')]]),
      );
    }
    if (a1 === 'chat') {
      setState(patient.tg_id, 'chat', {});
      setAiPause(patient.id, getAiConfig().pauseHours || 4);
      return show(chatId, msgId, '<b>Написать администратору</b>\nAI-помощник поставлен на паузу. Напишите ваш вопрос или прикрепите снимок — живой администратор ответит в этом чате.', ikb([
        [btn('⬅️ В меню', 'm:home')],
      ]));
    }
  }

  // Передача диалога от AI живому администратору
  if (ns === 'ai' && a1 === 'human') {
    setAiPause(patient.id, getAiConfig().pauseHours || 4);
    q.run('UPDATE patients SET unread = unread + 1, last_message_at = ? WHERE id = ?', Date.now(), patient.id);
    logEvent('ai_handoff', `👤 Пациент позвал администратора: ${patient.name || 'без имени'}`, { patientId: patient.id, level: 'action' });
    bus.publish('message', { patient_id: patient.id });
    notifyStaff(`👤 <b>Пациент просит живого администратора</b>\n👤 ${esc(patient.name || 'Без имени')} ${esc(fmtPhone(patient.phone))}`, { link: `chat/${patient.id}` });
    return show(
      chatId, msgId,
      '👤 <b>Подключил администратора клиники.</b>\nAI-помощник поставлен на паузу — напишите, если хотите что-то уточнить, и сотрудник ответит вам здесь.',
      ikb([[btn('⬅️ В меню', 'm:home')]]),
    );
  }

  // Врачи
  if (ns === 'doc') {
    if (a1 === 'bk') return showDoctorServices(chatId, msgId, int(a2));
    return showDoctorCard(chatId, msgId, int(a1));
  }

  // Запись
  if (ns === 'bk') {
    if (a1 === 'c') return showServicesInCategory(chatId, msgId, int(a2));
    if (a1 === 's') return showDoctorsForService(chatId, msgId, int(a2));
    if (a1 === 'd') return showDates(chatId, msgId, int(a2), int(a3));
    if (a1 === 'dt') return showTimes(chatId, msgId, int(a2), int(a3), unpackDate(a4));
    if (a1 === 'tm') {
      const st = getState(patient.tg_id);
      const payload = {
        type: 'booking',
        serviceId: int(a2),
        doctorId: int(a3),
        date: unpackDate(a4),
        time: unpackTime(a5),
        broadcastId: st.data?.broadcastId || 0,
      };
      // Если телефон и согласие уже есть — покажем экран проверки в 1 клик
      if (patient.consent_at && patient.phone) {
        setState(patient.tg_id, 'confirm_booking', payload);
        const srv = getService(payload.serviceId);
        const doc = payload.doctorId ? getDoctor(payload.doctorId) : null;
        return show(
          chatId, msgId,
          `<b>Проверьте детали записи:</b>\n\n🦷 ${esc(srv?.name || '')}\n👨‍⚕️ ${esc(doc ? doc.name : 'Любой свободный врач')}\n📅 ${esc(humanDate(payload.date))} в ${esc(payload.time)}\n📱 ${esc(fmtPhone(patient.phone))}`,
          ikb([
            [btn('✅ Подтвердить запись', 'bk:go')],
            [btn('⬅️ Выбрать другое время', `bk:dt:${payload.serviceId}:${payload.doctorId}:${packDate(payload.date)}`)],
          ]),
        );
      }
      return proceedPendingAction(chatId, msgId, patient, payload);
    }
    if (a1 === 'go') {
      const st = getState(patient.tg_id);
      if (st.state === 'confirm_booking' && st.data?.type === 'booking') {
        return finalizePending(chatId, msgId, patient, st.data);
      }
      return showCategories(chatId, msgId);
    }
  }

  // Заявка «Болит зуб / Консультация»
  if (ns === 'rq') {
    if (a1 === 'u') {
      const urgent = a2 === '1';
      setState(patient.tg_id, 'req_complaint', { type: 'request', urgent });
      return show(
        chatId, msgId,
        urgent
          ? '🔥 <b>Острая боль</b>\nНапишите коротко, что именно беспокоит (можно прикрепить фото или снимок):'
          : '📝 <b>Заявка на консультацию</b>\nРасскажите, что вас интересует или беспокоит (можно прикрепить фото или снимок КТ):',
        ikb([[btn('❌ Отмена', 'm:home')]]),
      );
    }
    if (a1 === 'p') {
      const st = getState(patient.tg_id);
      if (st.data?.type !== 'request') return showPainStart(chatId, msgId);
      const payload = { ...st.data, preferred: PREFERRED_SLOTS[int(a2)] || 'Любое время' };
      return proceedPendingAction(chatId, msgId, patient, payload);
    }
  }

  // Согласие 152-ФЗ
  if (ns === 'cs' && a1 === 'ok') {
    setConsent(patient.id);
    const updated = { ...patient, consent_at: Date.now() };
    const st = getState(patient.tg_id);
    if (st.state === 'wait_consent' && st.data?.type) {
      return proceedPendingAction(chatId, msgId, updated, st.data);
    }
    return showHome(chatId, msgId, updated);
  }

  // Действия с существующей записью (из «Моих записей» или напоминания 24ч)
  if (ns === 'ap') {
    const apptId = int(a2);
    if (a1 === 'ok') {
      try {
        const a = patientConfirmAttendance(apptId, patient.id);
        return show(chatId, msgId, `✅ <b>Отлично, ждём вас!</b>\n\n${apptCard(a)}\n📍 ${esc(getSettings().clinic_address)}`, manageKb(a.id));
      } catch (e) {
        return show(chatId, msgId, esc(e.message), ikb([[btn('⬅️ В меню', 'm:home')]]));
      }
    }
    if (a1 === 'rs') return showRescheduleDates(chatId, msgId, apptId, patient);
    if (a1 === 'cx') {
      return show(chatId, msgId, 'Вы уверены, что хотите отменить эту запись?', ikb([
        [btn('Да, отменить', `ap:cxok:${apptId}`), btn('Нет, оставить', 'm:my')],
      ]));
    }
    if (a1 === 'cxok') {
      try {
        await patientCancel(apptId, patient.id);
        return show(chatId, msgId, '❌ Запись отменена. Если понадобится новое время — будем рады помочь.', ikb([
          [btn('🦷 Записаться на другое время', 'm:book')],
          [btn('⬅️ В меню', 'm:home')],
        ]));
      } catch (e) {
        return show(chatId, msgId, esc(e.message), ikb([[btn('⬅️ В меню', 'm:home')]]));
      }
    }
  }

  // Перенос записи: дата и время
  if (ns === 'rs') {
    const apptId = int(a2);
    if (a1 === 'dt') return showRescheduleTimes(chatId, msgId, apptId, unpackDate(a3), patient);
    if (a1 === 'tm') {
      try {
        const a = patientReschedule(apptId, patient.id, unpackDate(a3), unpackTime(a4));
        const stLabel = STATUS_LABELS[a.status] || a.status;
        return show(chatId, msgId, `🔄 <b>Запись перенесена!</b>\n\n${apptCard(a)}\n<i>Статус: ${esc(stLabel)}</i>`, ikb([
          [btn('📅 Мои записи', 'm:my')],
          [btn('⬅️ В меню', 'm:home')],
        ]));
      } catch (e) {
        return show(chatId, msgId, `⚠️ ${esc(e.message)}`, ikb([[btn('Выбрать другое время', `ap:rs:${apptId}`)]]));
      }
    }
  }

  // Оценка визита (перехват негатива + отзывы на карты)
  if (ns === 'rv') {
    const apptId = int(a1);
    const rating = int(a2);
    try {
      const res = createReview(apptId, patient.id, rating);
      const s = getSettings();
      if (!res.negative) {
        return show(chatId, msgId, esc(s.text_review_good), publicReviewKb());
      }
      setState(patient.tg_id, 'review_comment', { reviewId: res.id });
      return show(chatId, msgId, esc(s.text_review_bad), ikb([[btn('Пропустить', 'm:home')]]));
    } catch (e) {
      return show(chatId, msgId, esc(e.message), ikb([[btn('⬅️ В меню', 'm:home')]]));
    }
  }

  // Реколл (напоминание через 6 месяцев)
  if (ns === 'rc') {
    if (a1 === 'no') {
      q.run(`UPDATE recalls SET status = 'cancelled' WHERE id = ? AND patient_id = ?`, int(a2), patient.id);
      return show(chatId, msgId, 'Хорошо, не беспокоим! Когда решите прийти — просто откройте меню.', ikb([[btn('⬅️ В меню', 'm:home')]]));
    }
    const r = q.get('SELECT * FROM recalls WHERE id = ? AND patient_id = ?', int(a1), patient.id);
    if (r?.service_id) return showDoctorsForService(chatId, msgId, r.service_id);
    return showCategories(chatId, msgId);
  }

  // Клик из рассылки
  if (ns === 'bc') {
    const bid = int(a1);
    trackBroadcastClick(bid, patient.id);
    setState(patient.tg_id, 'from_broadcast', { broadcastId: bid });
    return showCategories(chatId, msgId);
  }
}

// ---------- Запуск (Webhook или Long Polling) ----------
let polling = false;
let pollOffset = 0;

export async function startBot() {
  if (!tgEnabled()) {
    console.log('[bot] BOT_TOKEN не задан — веб-админка работает, Telegram-бот отключён.');
    return;
  }

  try {
    const me = await tg('getMe');
    console.log(`[bot] Подключён бот @${me.username} (${me.first_name})`);
    await tg('setMyCommands', {
      commands: [
        { command: 'start', description: 'Главное меню и запись' },
        { command: 'menu', description: 'Открыть меню' },
        { command: 'cancel', description: 'Отменить текущее действие' },
      ],
    }).catch(() => {});
  } catch (e) {
    console.error(`[bot] Ошибка подключения к Telegram API: ${e.message}`);
    return;
  }

  if (config.botMode === 'webhook' && config.publicUrl.startsWith('https://')) {
    const url = `${config.publicUrl}/webhook/${config.webhookSecret}`;
    await tg('setWebhook', {
      url,
      secret_token: config.webhookSecret,
      allowed_updates: ['message', 'callback_query'],
    });
    console.log(`[bot] Режим Webhook: ${config.publicUrl}/webhook/***`);
    return;
  }

  await tg('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
  polling = true;
  console.log('[bot] Режим Long Polling запущен');
  pollLoop();
}

async function pollLoop() {
  let backoff = 1000;
  while (polling) {
    try {
      const updates = await tg(
        'getUpdates',
        { offset: pollOffset, timeout: 15, allowed_updates: ['message', 'callback_query'] },
        { retries: 0, timeoutMs: 20_000 },
      );
      backoff = 1000;
      for (const u of updates) {
        pollOffset = u.update_id + 1;
        handleUpdate(u);
      }
    } catch (e) {
      if (!polling) break;
      console.warn(`[bot] polling error: ${e.message} (повтор через ${backoff / 1000}с)`);
      await sleep(backoff);
      backoff = Math.min(30_000, backoff * 2);
    }
  }
}

export function stopBot() {
  polling = false;
}
