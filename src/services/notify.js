// Уведомления: пациенту (в бот) и персоналу клиники (в Telegram владельца).
import { q, getSettings } from '../db.js';
import { config } from '../config.js';
import { send, tgEnabled, ikb, btn, urlBtn } from '../telegram.js';
import { esc, fill, humanDate, fmtPhone } from '../util.js';
import { markBotBlocked } from './patients.js';

export const APPT_SQL = `
  SELECT a.*, p.name patient_name, p.phone patient_phone, p.tg_id, p.tg_username, p.bot_blocked,
         d.name doctor_name, d.specialty doctor_specialty, s.name service_name, s.duration_min, s.price_from
  FROM appointments a
  JOIN patients p ON p.id = a.patient_id
  LEFT JOIN doctors d ON d.id = a.doctor_id
  LEFT JOIN services s ON s.id = a.service_id`;

export const getAppointment = (id) => q.get(`${APPT_SQL} WHERE a.id = ?`, id);

export function apptVars(a) {
  const s = getSettings();
  return {
    clinic: s.clinic_name,
    name: (a.patient_name || '').split(' ')[0] || 'здравствуйте',
    service: a.service_name || 'Приём',
    doctor: a.doctor_name || 'врач будет назначен',
    date: a.date ? humanDate(a.date) : '',
    time: a.start_time || '',
    address: s.clinic_address,
    phone: s.clinic_phone,
  };
}

export function apptCard(a) {
  const v = apptVars(a);
  const lines = [`🦷 <b>${esc(v.service)}</b>`];
  if (a.doctor_name) lines.push(`👨‍⚕️ ${esc(a.doctor_name)}`);
  if (a.date) lines.push(`📅 ${esc(v.date)} в ${esc(a.start_time)}`);
  return lines.join('\n');
}

// Кнопки «приду / перенести / отменить» — общие для бота и напоминаний
export const attendKb = (id) =>
  ikb([[btn('✅ Подтверждаю', `ap:ok:${id}`)], [btn('🔄 Перенести', `ap:rs:${id}`), btn('❌ Отменить', `ap:cx:${id}`)]]);
export const manageKb = (id) => ikb([[btn('🔄 Перенести', `ap:rs:${id}`), btn('❌ Отменить', `ap:cx:${id}`)]]);

// Отправка пациенту с обработкой «бот заблокирован»
export async function sendToPatient(patient, text, extra = {}) {
  if (!tgEnabled() || !patient?.tg_id) return { ok: false, reason: 'no_tg' };
  try {
    const msg = await send(patient.tg_id, text, extra);
    return { ok: true, msg };
  } catch (e) {
    if (e.blocked) markBotBlocked(patient.id);
    console.warn(`[notify] не удалось отправить пациенту ${patient.id}: ${e.message}`);
    return { ok: false, reason: e.message };
  }
}

const patientOf = (a) => ({ id: a.patient_id, tg_id: a.tg_id });

export async function notifyConfirmed(a) {
  const text = fill(getSettings().text_confirmed, apptVars(a));
  return sendToPatient(patientOf(a), esc(text), manageKb(a.id));
}

export async function notifyRescheduled(a) {
  const v = apptVars(a);
  const text = `🔄 Время приёма изменено клиникой.\n\n${apptCard(a)}\n📍 ${esc(v.address)}\n\nЕсли новое время не подходит — нажмите «Перенести».`;
  return sendToPatient(patientOf(a), text, manageKb(a.id));
}

export async function notifyCancelledByClinic(a, reason) {
  const text =
    `❌ К сожалению, клиника отменила вашу запись.\n\n${apptCard(a)}` +
    (reason ? `\n\nПричина: ${esc(reason)}` : '') +
    `\n\nВыберите другое удобное время — мы будем рады вас видеть.`;
  return sendToPatient(patientOf(a), text, ikb([[btn('🦷 Записаться снова', 'm:book')]]));
}

export async function notifyRequestScheduled(a) {
  return notifyConfirmed(a);
}

export async function notifyRecommendations(a) {
  if (!a.recommendations) return;
  const text = `📝 <b>Рекомендации врача после приёма</b>\n\n${esc(a.recommendations)}\n\nЕсли что-то беспокоит — напишите сюда, мы ответим.`;
  return sendToPatient(patientOf(a), text);
}

// ---------- Персонал ----------
export function staffChatIds() {
  return String(getSettings().notify_tg_ids || '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter(Boolean);
}

const adminLink = (hash) => (config.publicUrl ? `${config.publicUrl}/admin/#${hash}` : null);

export async function notifyStaff(text, { link } = {}) {
  if (!tgEnabled()) return;
  const url = link ? adminLink(link) : null;
  const extra = url && url.startsWith('https://') ? ikb([[urlBtn('Открыть в админке', url)]]) : {};
  for (const chatId of staffChatIds()) {
    await send(chatId, text, extra).catch((e) => console.warn(`[notify] staff ${chatId}: ${e.message}`));
  }
}

export function staffApptText(title, a) {
  const lines = [`<b>${title}</b>`, apptCard(a), `👤 ${esc(a.patient_name || 'Без имени')} ${esc(fmtPhone(a.patient_phone))}`];
  if (a.tg_username) lines.push(`@${esc(a.tg_username)}`);
  if (a.kind === 'request') {
    if (a.complaint) lines.push(`💬 «${esc(a.complaint)}»`);
    if (a.preferred) lines.push(`🕐 Удобно: ${esc(a.preferred)}`);
  }
  if (a.ai_summary) lines.push(`🤖 <i>${esc(a.ai_summary)}</i>`);
  return lines.join('\n');
}
