// Записи и заявки — единая бизнес-логика для бота и админки.
import { q, tx, setting } from '../db.js';
import { bus, logEvent } from '../bus.js';
import {
  AppError, int, toMin, fromMin, localTs, isYmd, isHm, shortDate, esc, HOUR, addMonths, today,
} from '../util.js';
import { getService, getDoctor, availableSlots, isSlotFree, doctorsForService, freeSlots } from './catalog.js';
import { getPatient, findOrCreateManual, addTag } from './patients.js';
import {
  APPT_SQL, getAppointment, notifyConfirmed, notifyRescheduled, notifyCancelledByClinic,
  notifyRecommendations, notifyStaff, staffApptText,
} from './notify.js';

export { getAppointment };

export const STATUS_LABELS = {
  new: 'Новая',
  confirmed: 'Подтверждена',
  completed: 'Визит состоялся',
  cancelled: 'Отменена',
  no_show: 'Неявка',
};

const changed = (a, action) => bus.publish('appointment', { id: a.id, action, date: a.date, status: a.status });
const who = (a) => a.patient_name || 'Пациент';
const when = (a) => (a.date ? `${shortDate(a.date)} ${a.start_time}` : 'без времени');

function closeRecallsOnBooking(patientId) {
  q.run(`UPDATE recalls SET status = 'booked' WHERE patient_id = ? AND status = 'sent'`, patientId);
}

// ---------- Бот: запись в свободный слот ----------
export function createBooking({ patientId, serviceId, doctorId = 0, date, time, source = 'bot', broadcastId = 0, aiSummary = '' }) {
  const service = getService(serviceId);
  if (!service || !service.active) throw new AppError('Услуга недоступна');
  const id = tx(() => {
    const slot = availableSlots(serviceId, doctorId, date).find((s) => s.time === time);
    if (!slot) throw new AppError('Это время уже заняли. Выберите другое, пожалуйста.', 409);
    const status = setting('auto_confirm') === '1' ? 'confirmed' : 'new';
    const end = fromMin(toMin(time) + service.duration_min);
    const now = Date.now();
    const newId = q.insert(
      `INSERT INTO appointments(patient_id, doctor_id, service_id, kind, status, date, start_time, end_time, starts_at, source, ai_summary, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      patientId, slot.doctor_id, serviceId, 'booking', status, date, time, end, localTs(date, time), source, String(aiSummary || '').slice(0, 1000), now, now,
    );
    closeRecallsOnBooking(patientId);
    if (broadcastId) q.run('UPDATE broadcasts SET bookings = bookings + 1 WHERE id = ?', broadcastId);
    return newId;
  });
  const a = getAppointment(id);
  logEvent('booking_new', `${source === 'ai' ? '🤖 AI записал' : 'Новая запись'}: ${who(a)} — ${a.service_name}, ${when(a)}`, {
    patientId, appointmentId: id, level: a.status === 'new' ? 'action' : 'info',
  });
  changed(a, 'created');
  notifyStaff(staffApptText(a.status === 'new' ? '🆕 Новая запись — нужно подтвердить' : '🆕 Новая запись', a), {
    link: `appointment/${id}`,
  });
  return a;
}

// ---------- Бот: заявка «болит зуб / не знаю, что нужно» ----------
export function createRequest({ patientId, complaint = '', photoFileId = '', preferred = '', urgent = false, source = 'bot', aiSummary = '' }) {
  const now = Date.now();
  const id = q.insert(
    `INSERT INTO appointments(patient_id, kind, status, complaint, photo_file_id, preferred, urgent, source, ai_summary, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    patientId, 'request', 'new', String(complaint).slice(0, 2000), photoFileId, preferred, urgent ? 1 : 0, source, String(aiSummary || '').slice(0, 1000), now, now,
  );
  closeRecallsOnBooking(patientId);
  const a = getAppointment(id);
  logEvent('request_new', `${urgent ? '🔥 Срочная заявка' : 'Заявка'}: ${who(a)} — «${String(complaint).slice(0, 80)}»`, {
    patientId, appointmentId: id, level: urgent ? 'alert' : 'action',
  });
  changed(a, 'created');
  notifyStaff(staffApptText(urgent ? '🔥 Срочная заявка: болит зуб' : '📝 Заявка на консультацию', a), {
    link: `appointment/${id}`,
  });
  return a;
}

// ---------- Админка: ручная запись (по телефону / с ресепшена) ----------
export async function adminCreate(data, user) {
  let patient;
  if (data.patient_id) patient = getPatient(int(data.patient_id));
  else patient = findOrCreateManual({ name: data.patient_name, phone: data.patient_phone });
  if (!patient) throw new AppError('Пациент не найден');
  const fields = resolveSlotFields(data);
  checkFree(fields, 0, data.force);
  const now = Date.now();
  const id = q.insert(
    `INSERT INTO appointments(patient_id, doctor_id, service_id, kind, status, date, start_time, end_time, starts_at, source, admin_note, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    patient.id, fields.doctor_id, fields.service_id, 'booking', 'confirmed', fields.date, fields.start_time, fields.end_time,
    fields.starts_at, 'admin', String(data.admin_note || ''), now, now,
  );
  closeRecallsOnBooking(patient.id);
  const a = getAppointment(id);
  logEvent('booking_admin', `${user.name || user.login} записал(а): ${who(a)} — ${when(a)}`, { patientId: patient.id, appointmentId: id });
  changed(a, 'created');
  if (data.notify !== false) await notifyConfirmed(a);
  return a;
}

function resolveSlotFields(data, current = {}) {
  const service_id = int(data.service_id ?? current.service_id) || null;
  const doctor_id = int(data.doctor_id ?? current.doctor_id) || null;
  const date = data.date ?? current.date;
  const start_time = data.start_time ?? current.start_time;
  if (!doctor_id || !getDoctor(doctor_id)) throw new AppError('Выберите врача');
  if (!isYmd(date) || !isHm(start_time)) throw new AppError('Укажите дату и время');
  const service = service_id ? getService(service_id) : null;
  const duration = Math.max(10, int(data.duration_min) || service?.duration_min || 30);
  return {
    service_id, doctor_id, date, start_time,
    end_time: fromMin(toMin(start_time) + duration),
    starts_at: localTs(date, start_time),
    duration,
  };
}

function checkFree(f, excludeId, force) {
  const r = isSlotFree(f.doctor_id, f.date, f.start_time, f.duration, excludeId);
  if (!r.ok && !force) {
    const msg = !r.free ? 'Это время у врача уже занято' : 'Время вне рабочего графика врача';
    const err = new AppError(`${msg}. Записать всё равно?`, 409);
    err.conflict = true;
    throw err;
  }
}

// ---------- Админка: изменить время/врача/услугу ----------
export async function adminUpdate(id, data, user) {
  const a = getAppointment(id);
  if (!a) throw new AppError('Запись не найдена', 404);
  const slotChange = ['doctor_id', 'service_id', 'date', 'start_time', 'duration_min'].some((k) => data[k] !== undefined);
  if (slotChange) {
    const f = resolveSlotFields(data, a);
    const timeChanged = f.date !== a.date || f.start_time !== a.start_time || f.doctor_id !== a.doctor_id;
    if (timeChanged) checkFree(f, id, data.force);
    q.run(
      `UPDATE appointments SET doctor_id=?, service_id=?, date=?, start_time=?, end_time=?, starts_at=?,
        remind24_at = CASE WHEN ? THEN NULL ELSE remind24_at END,
        remind2_at = CASE WHEN ? THEN NULL ELSE remind2_at END,
        patient_confirmed_at = CASE WHEN ? THEN NULL ELSE patient_confirmed_at END,
        updated_at=? WHERE id=?`,
      f.doctor_id, f.service_id, f.date, f.start_time, f.end_time, f.starts_at,
      timeChanged ? 1 : 0, timeChanged ? 1 : 0, timeChanged ? 1 : 0, Date.now(), id,
    );
    const b = getAppointment(id);
    if (timeChanged && a.date && ['new', 'confirmed'].includes(b.status)) {
      logEvent('booking_moved', `${user.name || user.login} перенёс(ла) запись: ${who(b)} → ${when(b)}`, { patientId: b.patient_id, appointmentId: id });
      if (b.status === 'confirmed' && data.notify !== false) await notifyRescheduled(b);
    }
  }
  if (data.admin_note !== undefined) q.run('UPDATE appointments SET admin_note = ?, updated_at = ? WHERE id = ?', String(data.admin_note), Date.now(), id);
  if (data.complaint !== undefined) q.run('UPDATE appointments SET complaint = ? WHERE id = ?', String(data.complaint), id);
  const res = getAppointment(id);
  changed(res, 'updated');
  return res;
}

// ---------- Подтверждение клиникой (для заявок — с назначением времени) ----------
export async function confirmAppointment(id, data = {}, user) {
  const a = getAppointment(id);
  if (!a) throw new AppError('Запись не найдена', 404);
  if (!['new', 'confirmed'].includes(a.status)) throw new AppError('Эту запись уже нельзя подтвердить');
  const needSlot = !a.date || data.date || data.start_time || data.doctor_id;
  if (needSlot) {
    const f = resolveSlotFields(data, a);
    checkFree(f, id, data.force);
    q.run(
      `UPDATE appointments SET doctor_id=?, service_id=?, date=?, start_time=?, end_time=?, starts_at=?, remind24_at=NULL, remind2_at=NULL WHERE id=?`,
      f.doctor_id, f.service_id, f.date, f.start_time, f.end_time, f.starts_at, id,
    );
  }
  q.run(`UPDATE appointments SET status = 'confirmed', updated_at = ? WHERE id = ?`, Date.now(), id);
  const b = getAppointment(id);
  logEvent('booking_confirmed', `Подтверждено: ${who(b)} — ${when(b)}`, { patientId: b.patient_id, appointmentId: id });
  changed(b, 'confirmed');
  if (data.notify !== false) await notifyConfirmed(b);
  return b;
}

// ---------- Отмена ----------
export async function cancelAppointment(id, { by = 'clinic', reason = '', notify = true } = {}, user) {
  const a = getAppointment(id);
  if (!a) throw new AppError('Запись не найдена', 404);
  if (!['new', 'confirmed'].includes(a.status)) throw new AppError('Запись уже закрыта');
  q.run(
    `UPDATE appointments SET status = 'cancelled', cancelled_by = ?, cancel_reason = ?, updated_at = ? WHERE id = ?`,
    by, String(reason || ''), Date.now(), id,
  );
  const b = getAppointment(id);
  changed(b, 'cancelled');
  if (by === 'patient') {
    const soon = b.starts_at && b.starts_at - Date.now() < 36 * HOUR;
    logEvent('booking_cancelled', `Пациент отменил: ${who(b)} — ${when(b)}${soon ? ' (освободилось окно!)' : ''}`, {
      patientId: b.patient_id, appointmentId: id, level: soon ? 'alert' : 'action',
    });
    await notifyStaff(staffApptText(soon ? '❌ Отмена — освободилось окно' : '❌ Пациент отменил запись', b), { link: 'schedule' });
  } else {
    logEvent('booking_cancelled', `${user?.name || 'Клиника'} отменил(а): ${who(b)} — ${when(b)}`, { patientId: b.patient_id, appointmentId: id });
    if (notify) await notifyCancelledByClinic(b, reason);
  }
  return b;
}

// ---------- Визит состоялся ----------
export async function completeAppointment(id, data = {}, user) {
  const a = getAppointment(id);
  if (!a) throw new AppError('Запись не найдена', 404);
  if (!['new', 'confirmed'].includes(a.status)) throw new AppError('Запись уже закрыта');
  if (!a.date) throw new AppError('Сначала назначьте время приёма');
  const service = a.service_id ? getService(a.service_id) : null;
  const recallEnabled = setting('recall_enabled') === '1';
  let recallMonths = data.recall_months !== undefined && data.recall_months !== '' ? int(data.recall_months) : null;
  if (recallMonths === null) recallMonths = service?.recall_months || int(setting('recall_default_months'), 6);
  const now = Date.now();
  const reviewDue = setting('review_enabled') === '1' && a.tg_id
    ? now + Math.max(0, Number(setting('review_delay_hours')) || 0) * HOUR
    : null;
  tx(() => {
    q.run(
      `UPDATE appointments SET status='completed', amount=?, recommendations=?, recall_months=?, review_due_at=?, updated_at=? WHERE id=?`,
      data.amount !== undefined && data.amount !== '' ? Math.max(0, int(data.amount)) : null,
      String(data.recommendations || ''),
      recallMonths,
      reviewDue,
      now,
      id,
    );
    q.run('UPDATE patients SET last_visit_at = MAX(COALESCE(last_visit_at, 0), ?) WHERE id = ?', a.starts_at || now, a.patient_id);
    if (recallEnabled && recallMonths > 0) {
      q.run(`UPDATE recalls SET status = 'cancelled' WHERE patient_id = ? AND status = 'pending'`, a.patient_id);
      q.run(
        `INSERT INTO recalls(patient_id, appointment_id, service_id, due_at, created_at) VALUES (?,?,?,?,?)`,
        a.patient_id, id, a.service_id, addMonths(a.starts_at || now, recallMonths), now,
      );
    }
  });
  const b = getAppointment(id);
  logEvent('visit_completed', `Визит состоялся: ${who(b)}${b.amount ? `, ${b.amount} ₽` : ''}`, { patientId: b.patient_id, appointmentId: id });
  changed(b, 'completed');
  bus.publish('stats', {});
  if (b.recommendations) await notifyRecommendations(b);
  return b;
}

export function markNoShow(id, user) {
  const a = getAppointment(id);
  if (!a) throw new AppError('Запись не найдена', 404);
  if (!['new', 'confirmed'].includes(a.status)) throw new AppError('Запись уже закрыта');
  q.run(`UPDATE appointments SET status = 'no_show', updated_at = ? WHERE id = ?`, Date.now(), id);
  addTag(a.patient_id, 'Неявка');
  const b = getAppointment(id);
  logEvent('no_show', `Неявка: ${who(b)} — ${when(b)}`, { patientId: b.patient_id, appointmentId: id, level: 'action' });
  changed(b, 'no_show');
  return b;
}

// Вернуть закрытую запись в работу (ошибочно отмечена)
export function reopenAppointment(id) {
  const a = getAppointment(id);
  if (!a) throw new AppError('Запись не найдена', 404);
  q.run(`UPDATE appointments SET status = 'confirmed', cancelled_by='', cancel_reason='', updated_at = ? WHERE id = ?`, Date.now(), id);
  const b = getAppointment(id);
  changed(b, 'updated');
  return b;
}

// ---------- Действия пациента из бота ----------
export function patientOwns(id, patientId) {
  const a = getAppointment(id);
  if (!a || a.patient_id !== patientId) throw new AppError('Запись не найдена', 404);
  return a;
}

export function patientConfirmAttendance(id, patientId) {
  const a = patientOwns(id, patientId);
  if (!['new', 'confirmed'].includes(a.status)) throw new AppError('Эта запись уже неактуальна');
  q.run('UPDATE appointments SET patient_confirmed_at = ?, updated_at = ? WHERE id = ?', Date.now(), Date.now(), id);
  const b = getAppointment(id);
  logEvent('patient_confirmed', `Пациент подтвердил визит: ${who(b)} — ${when(b)}`, { patientId, appointmentId: id });
  changed(b, 'patient_confirmed');
  return b;
}

export async function patientCancel(id, patientId) {
  patientOwns(id, patientId);
  return cancelAppointment(id, { by: 'patient' });
}

export function patientReschedule(id, patientId, date, time) {
  const a = patientOwns(id, patientId);
  if (!['new', 'confirmed'].includes(a.status)) throw new AppError('Эту запись уже нельзя перенести');
  const serviceId = a.service_id;
  const slot = availableSlots(serviceId, a.doctor_id || 0, date, { excludeId: id }).find((s) => s.time === time);
  if (!slot) throw new AppError('Это время уже заняли. Выберите другое.', 409);
  const duration = a.end_time && a.start_time ? toMin(a.end_time) - toMin(a.start_time) : getService(serviceId)?.duration_min || 30;
  const status = setting('auto_confirm') === '1' ? 'confirmed' : 'new';
  q.run(
    `UPDATE appointments SET doctor_id=?, date=?, start_time=?, end_time=?, starts_at=?, status=?,
      remind24_at=NULL, remind2_at=NULL, patient_confirmed_at=NULL, updated_at=? WHERE id=?`,
    slot.doctor_id, date, time, fromMin(toMin(time) + duration), localTs(date, time), status, Date.now(), id,
  );
  const b = getAppointment(id);
  logEvent('booking_moved', `Пациент перенёс запись: ${who(b)} — было ${when(a)}, стало ${when(b)}`, {
    patientId, appointmentId: id, level: 'action',
  });
  changed(b, 'moved');
  notifyStaff(staffApptText(`🔄 Пациент перенёс запись (было ${esc(when(a))})`, b), { link: `appointment/${id}` });
  return b;
}

// ---------- Выборки ----------
export function upcomingForPatient(patientId) {
  return q.all(
    `${APPT_SQL} WHERE a.patient_id = ? AND a.status IN ('new','confirmed')
       AND (a.starts_at IS NULL OR a.starts_at > ?) ORDER BY COALESCE(a.starts_at, a.created_at)`,
    patientId, Date.now() - 2 * HOUR,
  );
}

export function historyForPatient(patientId, limit = 50) {
  return q.all(
    `${APPT_SQL} WHERE a.patient_id = ? ORDER BY COALESCE(a.starts_at, a.created_at) DESC LIMIT ?`,
    patientId, limit,
  );
}

export function listAppointments({ from, to, status, doctor_id, kind, search, patient_id, limit = 300 } = {}) {
  const where = ['1=1'];
  const p = [];
  if (from) { where.push('(a.date >= ? OR a.date IS NULL)'); p.push(from); }
  if (to) { where.push('(a.date <= ? OR a.date IS NULL)'); p.push(to); }
  if (status) {
    const list = String(status).split(',').filter((s) => STATUS_LABELS[s]);
    if (list.length) where.push(`a.status IN (${list.map(() => '?').join(',')})`), p.push(...list);
  }
  if (doctor_id) { where.push('a.doctor_id = ?'); p.push(int(doctor_id)); }
  if (kind) { where.push('a.kind = ?'); p.push(kind); }
  if (patient_id) { where.push('a.patient_id = ?'); p.push(int(patient_id)); }
  if (search) {
    const digits = String(search).replace(/\D/g, '');
    where.push(`(p.name LIKE ? ${digits.length >= 3 ? 'OR p.phone LIKE ?' : ''})`);
    p.push(`%${search}%`);
    if (digits.length >= 3) p.push(`%${digits}%`);
  }
  return q.all(
    `${APPT_SQL} WHERE ${where.join(' AND ')}
     ORDER BY CASE WHEN a.date IS NULL THEN 0 ELSE 1 END, a.urgent DESC, COALESCE(a.starts_at, a.created_at) LIMIT ?`,
    ...p, int(limit, 300),
  );
}

export function daySchedule(date) {
  const doctors = q.all('SELECT * FROM doctors WHERE active = 1 ORDER BY sort, name').map((d) => {
    let schedule = {};
    try { schedule = JSON.parse(d.schedule); } catch {}
    const off = q.get('SELECT reason FROM time_off WHERE doctor_id = ? AND ? BETWEEN date_from AND date_to', d.id, date);
    const wd = new Date(localTs(date, '12:00')).getDay();
    return { id: d.id, name: d.name, specialty: d.specialty, hours: off ? null : schedule[wd] || null, off: off ? off.reason || 'Отпуск' : null };
  });
  const appointments = q.all(`${APPT_SQL} WHERE a.date = ? AND a.status != 'cancelled' ORDER BY a.start_time`, date);
  const blocks = q.all('SELECT * FROM blocks WHERE date = ?', date);
  return { date, doctors, appointments, blocks, step: int(setting('slot_step'), 30) };
}

// Подсказка для админки: свободные окна врача на дату (без ограничения «за N минут»)
export function adminSlots({ service_id, doctor_id, date, exclude_id, duration_min }) {
  const d = getDoctor(int(doctor_id));
  if (!d || !isYmd(date)) return [];
  const sid = int(service_id);
  const duration = int(duration_min) || (sid ? getService(sid)?.duration_min : 0) || 30;
  const leadMin = date === today() ? 0 : -1e7;
  return freeSlots(d, date, duration, { excludeId: int(exclude_id), leadMin });
}

export { doctorsForService };
