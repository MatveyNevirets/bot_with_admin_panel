// Каталог: врачи, услуги, расписание, расчёт свободных слотов.
import { q, tx, setting } from '../db.js';
import { AppError, toMin, fromMin, parseYmd, addDays, today, localTs, int, isYmd, isHm } from '../util.js';

export const WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

// ---------- Услуги ----------
export function listServices({ activeOnly = false } = {}) {
  return q.all(
    `SELECT * FROM services ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY sort, category, name`,
  );
}
export const getService = (id) => q.get('SELECT * FROM services WHERE id = ?', id);

export function serviceCategories() {
  return q
    .all(`SELECT category, MIN(sort) s FROM services WHERE active = 1 AND bookable = 1 GROUP BY category ORDER BY s, category`)
    .map((r) => r.category);
}

export function saveService(data) {
  const f = {
    category: String(data.category || 'Прочее').trim() || 'Прочее',
    name: String(data.name || '').trim(),
    description: String(data.description || '').trim(),
    price_from: Math.max(0, int(data.price_from)),
    duration_min: Math.max(10, int(data.duration_min, 30)),
    recall_months: Math.max(0, int(data.recall_months)),
    bookable: data.bookable === false || data.bookable === 0 || data.bookable === '0' ? 0 : 1,
    active: data.active === false || data.active === 0 || data.active === '0' ? 0 : 1,
    sort: int(data.sort),
  };
  if (!f.name) throw new AppError('Укажите название услуги');
  if (data.id) {
    q.run(
      `UPDATE services SET category=?, name=?, description=?, price_from=?, duration_min=?, recall_months=?, bookable=?, active=?, sort=? WHERE id=?`,
      f.category, f.name, f.description, f.price_from, f.duration_min, f.recall_months, f.bookable, f.active, f.sort, int(data.id),
    );
    return getService(int(data.id));
  }
  const id = q.insert(
    `INSERT INTO services(category, name, description, price_from, duration_min, recall_months, bookable, active, sort) VALUES (?,?,?,?,?,?,?,?,?)`,
    f.category, f.name, f.description, f.price_from, f.duration_min, f.recall_months, f.bookable, f.active, f.sort,
  );
  return getService(id);
}

export function deleteService(id) {
  const used = q.val('SELECT COUNT(*) FROM appointments WHERE service_id = ?', id);
  if (used) {
    q.run('UPDATE services SET active = 0 WHERE id = ?', id);
    return { archived: true };
  }
  q.run('DELETE FROM services WHERE id = ?', id);
  return { deleted: true };
}

// ---------- Врачи ----------
const parseDoctor = (d) => {
  if (!d) return d;
  let schedule = {};
  try {
    schedule = JSON.parse(d.schedule || '{}');
  } catch {}
  return {
    ...d,
    schedule,
    service_ids: q.all('SELECT service_id FROM doctor_services WHERE doctor_id = ?', d.id).map((r) => r.service_id),
  };
};

export function listDoctors({ activeOnly = false } = {}) {
  return q
    .all(`SELECT * FROM doctors ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY sort, name`)
    .map(parseDoctor);
}
export const getDoctor = (id) => parseDoctor(q.get('SELECT * FROM doctors WHERE id = ?', id));

function cleanSchedule(input) {
  const out = {};
  for (let wd = 0; wd < 7; wd++) {
    const d = input?.[wd] ?? input?.[String(wd)];
    if (!d || !isHm(d.from) || !isHm(d.to) || toMin(d.to) <= toMin(d.from)) continue;
    const day = { from: d.from, to: d.to };
    if (isHm(d.break_from) && isHm(d.break_to) && toMin(d.break_to) > toMin(d.break_from)) {
      day.break_from = d.break_from;
      day.break_to = d.break_to;
    }
    out[wd] = day;
  }
  return out;
}

export function saveDoctor(data) {
  const f = {
    name: String(data.name || '').trim(),
    specialty: String(data.specialty || '').trim(),
    experience_years: Math.max(0, int(data.experience_years)),
    bio: String(data.bio || '').trim(),
    schedule: JSON.stringify(cleanSchedule(data.schedule)),
    active: data.active === false || data.active === 0 || data.active === '0' ? 0 : 1,
    sort: int(data.sort),
  };
  if (!f.name) throw new AppError('Укажите имя врача');
  return tx(() => {
    let id = int(data.id);
    if (id) {
      q.run(
        `UPDATE doctors SET name=?, specialty=?, experience_years=?, bio=?, schedule=?, active=?, sort=? WHERE id=?`,
        f.name, f.specialty, f.experience_years, f.bio, f.schedule, f.active, f.sort, id,
      );
    } else {
      id = q.insert(
        `INSERT INTO doctors(name, specialty, experience_years, bio, schedule, active, sort) VALUES (?,?,?,?,?,?,?)`,
        f.name, f.specialty, f.experience_years, f.bio, f.schedule, f.active, f.sort,
      );
    }
    if (Array.isArray(data.service_ids)) {
      q.run('DELETE FROM doctor_services WHERE doctor_id = ?', id);
      for (const sid of data.service_ids) {
        if (getService(int(sid))) q.run('INSERT OR IGNORE INTO doctor_services VALUES (?, ?)', id, int(sid));
      }
    }
    return getDoctor(id);
  });
}

export function setDoctorPhoto(id, photoPath) {
  q.run(`UPDATE doctors SET photo = ?, photo_file_id = '' WHERE id = ?`, photoPath, id);
}

export function deleteDoctor(id) {
  const used = q.val('SELECT COUNT(*) FROM appointments WHERE doctor_id = ?', id);
  if (used) {
    q.run('UPDATE doctors SET active = 0 WHERE id = ?', id);
    return { archived: true };
  }
  q.run('DELETE FROM doctors WHERE id = ?', id);
  return { deleted: true };
}

export function doctorsForService(serviceId) {
  const linked = q.all(
    `SELECT d.* FROM doctors d JOIN doctor_services ds ON ds.doctor_id = d.id
     WHERE ds.service_id = ? AND d.active = 1 ORDER BY d.sort, d.name`,
    serviceId,
  );
  if (linked.length) return linked.map(parseDoctor);
  // Если услуга ни к кому не привязана — её может оказать любой активный врач.
  const anyLinks = q.val('SELECT COUNT(*) FROM doctor_services WHERE service_id = ?', serviceId);
  return anyLinks ? [] : listDoctors({ activeOnly: true });
}

// ---------- Отпуска и блокировки ----------
export const listTimeOff = (fromDate = addDays(today(), -30)) =>
  q.all(
    `SELECT t.*, d.name doctor_name FROM time_off t JOIN doctors d ON d.id = t.doctor_id
     WHERE t.date_to >= ? ORDER BY t.date_from`,
    fromDate,
  );

export function addTimeOff({ doctor_id, date_from, date_to, reason }) {
  if (!getDoctor(int(doctor_id))) throw new AppError('Врач не найден');
  if (!isYmd(date_from) || !isYmd(date_to || date_from)) throw new AppError('Укажите даты');
  const to = date_to || date_from;
  if (to < date_from) throw new AppError('Дата окончания раньше начала');
  const id = q.insert(
    'INSERT INTO time_off(doctor_id, date_from, date_to, reason) VALUES (?,?,?,?)',
    int(doctor_id), date_from, to, String(reason || ''),
  );
  const conflicts = q.all(
    `SELECT id FROM appointments WHERE doctor_id = ? AND date BETWEEN ? AND ? AND status IN ('new','confirmed')`,
    int(doctor_id), date_from, to,
  );
  return { id, conflicts: conflicts.length };
}
export const deleteTimeOff = (id) => q.run('DELETE FROM time_off WHERE id = ?', id);

export const listBlocks = (date) =>
  q.all('SELECT * FROM blocks WHERE date = ? ORDER BY start_time', date);

export function addBlock({ doctor_id, date, start_time, end_time, reason }) {
  if (!getDoctor(int(doctor_id))) throw new AppError('Врач не найден');
  if (!isYmd(date) || !isHm(start_time) || !isHm(end_time) || toMin(end_time) <= toMin(start_time))
    throw new AppError('Проверьте дату и время');
  return q.insert(
    'INSERT INTO blocks(doctor_id, date, start_time, end_time, reason) VALUES (?,?,?,?,?)',
    int(doctor_id), date, start_time, end_time, String(reason || ''),
  );
}
export const deleteBlock = (id) => q.run('DELETE FROM blocks WHERE id = ?', id);

// ---------- Слоты ----------
export function workHours(doctor, date) {
  if (!doctor || !doctor.active) return null;
  const off = q.val(
    'SELECT COUNT(*) FROM time_off WHERE doctor_id = ? AND ? BETWEEN date_from AND date_to',
    doctor.id,
    date,
  );
  if (off) return null;
  const day = doctor.schedule?.[parseYmd(date).getDay()];
  return day || null;
}

export function busyIntervals(doctorId, date, excludeId = 0) {
  const appts = q.all(
    `SELECT start_time s, end_time e FROM appointments
     WHERE doctor_id = ? AND date = ? AND status IN ('new','confirmed') AND start_time IS NOT NULL AND id != ?`,
    doctorId, date, excludeId,
  );
  const blocks = q.all('SELECT start_time s, end_time e FROM blocks WHERE doctor_id = ? AND date = ?', doctorId, date);
  return [...appts, ...blocks].map((r) => [toMin(r.s), toMin(r.e)]);
}

const overlaps = (a1, a2, b1, b2) => a1 < b2 && b1 < a2;

export function freeSlots(doctor, date, duration, { excludeId = 0, leadMin = null } = {}) {
  const wh = workHours(doctor, date);
  if (!wh) return [];
  const step = Math.max(5, int(setting('slot_step'), 30));
  const lead = leadMin ?? int(setting('booking_min_lead_min'), 120);
  const minTs = Date.now() + lead * 60_000;
  const busy = busyIntervals(doctor.id, date, excludeId);
  if (wh.break_from) busy.push([toMin(wh.break_from), toMin(wh.break_to)]);
  const res = [];
  for (let t = toMin(wh.from); t + duration <= toMin(wh.to); t += step) {
    if (localTs(date, fromMin(t)) < minTs) continue;
    if (busy.some(([b1, b2]) => overlaps(t, t + duration, b1, b2))) continue;
    res.push(fromMin(t));
  }
  return res;
}

// Слоты по услуге: конкретный врач или «любой» (тогда подбираем первого свободного)
export function availableSlots(serviceId, doctorId, date, opts = {}) {
  const service = getService(serviceId);
  const duration = service?.duration_min || 30;
  const doctors = doctorId ? [getDoctor(doctorId)].filter(Boolean) : doctorsForService(serviceId);
  const map = new Map();
  for (const d of doctors) {
    for (const t of freeSlots(d, date, duration, opts)) if (!map.has(t)) map.set(t, d.id);
  }
  return [...map.entries()].sort(([a], [b]) => toMin(a) - toMin(b)).map(([time, doctor_id]) => ({ time, doctor_id }));
}

export function availableDates(serviceId, doctorId, opts = {}) {
  const days = Math.min(60, Math.max(1, int(setting('booking_days_ahead'), 14)));
  const res = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(today(), i);
    if (availableSlots(serviceId, doctorId, date, opts).length) res.push(date);
  }
  return res;
}

export function isSlotFree(doctorId, date, start, duration, excludeId = 0) {
  const doctor = getDoctor(doctorId);
  const wh = workHours(doctor, date);
  const s = toMin(start);
  const e = s + duration;
  const busy = busyIntervals(doctorId, date, excludeId);
  if (wh?.break_from) busy.push([toMin(wh.break_from), toMin(wh.break_to)]);
  const inHours = wh && s >= toMin(wh.from) && e <= toMin(wh.to);
  const free = !busy.some(([b1, b2]) => overlaps(s, e, b1, b2));
  return { ok: Boolean(inHours && free), inHours: Boolean(inHours), free };
}
