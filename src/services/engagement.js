// Вовлечение: отзывы, чат с клиникой, реколлы, рассылки.
import { q, tx, getSettings } from '../db.js';
import { bus, logEvent } from '../bus.js';
import { AppError, int, esc, DAY, inQuietHours, parseYmd, fill, sleep } from '../util.js';
import { send, ikb, btn, urlBtn, tgEnabled } from '../telegram.js';
import { getPatient } from './patients.js';
import { getAppointment, sendToPatient, notifyStaff, apptVars } from './notify.js';

// ================= ОТЗЫВЫ =================
export const ratingKb = (apptId) =>
  ikb([[1, 2, 3, 4, 5].map((r) => btn(`${r} ⭐`, `rv:${apptId}:${r}`))]);

export function publicReviewKb() {
  const s = getSettings();
  const rows = [];
  if (s.review_yandex) rows.push([urlBtn('⭐ Отзыв на Яндекс Картах', s.review_yandex)]);
  if (s.review_2gis) rows.push([urlBtn('⭐ Отзыв в 2ГИС', s.review_2gis)]);
  if (s.review_prodoctorov) rows.push([urlBtn('⭐ Отзыв на ПроДокторов', s.review_prodoctorov)]);
  return rows.length ? ikb(rows) : {};
}

export async function sendReviewRequest(a) {
  const text = fill(getSettings().text_review, apptVars(a));
  const r = await sendToPatient({ id: a.patient_id, tg_id: a.tg_id }, esc(text), ratingKb(a.id));
  q.run('UPDATE appointments SET review_sent_at = ? WHERE id = ?', Date.now(), a.id);
  return r;
}

export function createReview(apptId, patientId, rating) {
  const a = getAppointment(apptId);
  if (!a || a.patient_id !== patientId) throw new AppError('Визит не найден', 404);
  rating = Math.min(5, Math.max(1, int(rating)));
  const negative = rating <= 3;
  const now = Date.now();
  const existing = q.get('SELECT * FROM reviews WHERE appointment_id = ?', apptId);
  let id;
  if (existing) {
    q.run(
      `UPDATE reviews SET rating = ?, status = ?, updated_at = ? WHERE id = ?`,
      rating, negative ? 'new' : 'resolved', now, existing.id,
    );
    id = existing.id;
  } else {
    id = q.insert(
      `INSERT INTO reviews(appointment_id, patient_id, doctor_id, rating, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`,
      apptId, patientId, a.doctor_id, rating, negative ? 'new' : 'resolved', now, now,
    );
  }
  logEvent(negative ? 'review_negative' : 'review_positive', `${negative ? '🚨 Негативная оценка' : 'Оценка'} ${rating}★ от ${a.patient_name}${a.doctor_name ? ` (врач: ${a.doctor_name})` : ''}`, {
    patientId, appointmentId: apptId, level: negative ? 'alert' : 'info',
  });
  bus.publish('review', { id });
  if (negative) {
    notifyStaff(
      `🚨 <b>Негативная оценка: ${rating}★</b>\n👤 ${esc(a.patient_name)} ${esc(a.patient_phone || '')}\n🦷 ${esc(a.service_name || '')}\n👨‍⚕️ ${esc(a.doctor_name || '')}\n\nСвяжитесь с пациентом, пока он не написал публичный отзыв.`,
      { link: 'reviews' },
    );
  }
  return { id, rating, negative };
}

export function addReviewComment(reviewId, patientId, comment) {
  const r = q.get('SELECT * FROM reviews WHERE id = ? AND patient_id = ?', reviewId, patientId);
  if (!r) return null;
  q.run('UPDATE reviews SET comment = ?, updated_at = ? WHERE id = ?', String(comment).slice(0, 3000), Date.now(), reviewId);
  const p = getPatient(patientId);
  logEvent('review_comment', `Комментарий к оценке ${r.rating}★ от ${p?.name}: «${String(comment).slice(0, 100)}»`, {
    patientId, appointmentId: r.appointment_id, level: r.rating <= 3 ? 'alert' : 'info',
  });
  bus.publish('review', { id: reviewId });
  if (r.rating <= 3) notifyStaff(`💬 <b>Пациент объяснил оценку ${r.rating}★</b>\n👤 ${esc(p?.name)}\n\n«${esc(comment)}»`, { link: 'reviews' });
  return r;
}

export function setReviewStatus(id, { status, resolution }) {
  if (!['new', 'in_progress', 'resolved'].includes(status)) throw new AppError('Неизвестный статус');
  q.run('UPDATE reviews SET status = ?, resolution = COALESCE(?, resolution), updated_at = ? WHERE id = ?', status, resolution ?? null, Date.now(), id);
  bus.publish('review', { id });
  return q.get('SELECT * FROM reviews WHERE id = ?', id);
}

export function listReviews({ filter = '', doctor_id } = {}) {
  const where = ['1=1'];
  const p = [];
  if (filter === 'negative') where.push('r.rating <= 3');
  if (filter === 'open') where.push(`r.rating <= 3 AND r.status != 'resolved'`);
  if (filter === 'positive') where.push('r.rating >= 4');
  if (doctor_id) { where.push('r.doctor_id = ?'); p.push(int(doctor_id)); }
  return q.all(
    `SELECT r.*, pt.name patient_name, pt.phone patient_phone, pt.tg_username, d.name doctor_name, s.name service_name, a.date
     FROM reviews r JOIN patients pt ON pt.id = r.patient_id
     LEFT JOIN doctors d ON d.id = r.doctor_id
     LEFT JOIN appointments a ON a.id = r.appointment_id
     LEFT JOIN services s ON s.id = a.service_id
     WHERE ${where.join(' AND ')} ORDER BY r.created_at DESC LIMIT 300`,
    ...p,
  );
}

export function reviewSummary() {
  const total = q.get(`SELECT COUNT(*) n, ROUND(AVG(rating), 2) avg FROM reviews`);
  const dist = q.all('SELECT rating, COUNT(*) n FROM reviews GROUP BY rating');
  const open = q.val(`SELECT COUNT(*) FROM reviews WHERE rating <= 3 AND status != 'resolved'`);
  const byDoctor = q.all(
    `SELECT d.id, d.name, COUNT(*) n, ROUND(AVG(r.rating), 2) avg FROM reviews r JOIN doctors d ON d.id = r.doctor_id GROUP BY d.id ORDER BY avg DESC`,
  );
  return { total: total.n, avg: total.avg, dist, open, byDoctor };
}

// ================= ЧАТ =================
export function inboundMessage(patient, { text = '', photoFileId = '' }) {
  const now = Date.now();
  const prev = q.get(`SELECT created_at FROM messages WHERE patient_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1`, patient.id);
  const id = q.insert(
    `INSERT INTO messages(patient_id, direction, text, photo_file_id, created_at) VALUES (?,?,?,?,?)`,
    patient.id, 'in', String(text).slice(0, 4000), photoFileId, now,
  );
  q.run('UPDATE patients SET unread = unread + 1, last_message_at = ? WHERE id = ?', now, patient.id);
  bus.publish('message', { patient_id: patient.id, id });
  const firstInWhile = !prev || now - prev.created_at > 30 * 60_000;
  if (firstInWhile) {
    logEvent('message_in', `Сообщение от ${patient.name || 'пациента'}: «${String(text || '📷 фото').slice(0, 80)}»`, {
      patientId: patient.id, level: 'action',
    });
    notifyStaff(`💬 <b>Сообщение от пациента</b>\n👤 ${esc(patient.name)}\n\n${esc(text || '📷 фото')}`, { link: `chat/${patient.id}` });
  }
  return { id, firstInWhile };
}

export async function replyToPatient(patientId, text, user) {
  const p = getPatient(patientId);
  if (!p) throw new AppError('Пациент не найден', 404);
  text = String(text || '').trim();
  if (!text) throw new AppError('Пустое сообщение');
  if (!p.tg_id) throw new AppError('У пациента нет Telegram — позвоните ему');
  const r = await sendToPatient(p, `💬 <b>${esc(getSettings().clinic_name)}:</b>\n${esc(text)}`);
  if (!r.ok) throw new AppError(p.bot_blocked || /blocked/i.test(r.reason) ? 'Пациент заблокировал бота' : `Не отправлено: ${r.reason}`);
  const now = Date.now();
  const id = q.insert(
    `INSERT INTO messages(patient_id, direction, text, author, created_at) VALUES (?,?,?,?,?)`,
    patientId, 'out', text, user?.name || user?.login || '', now,
  );
  // Когда живой сотрудник отвечает — ставим AI на паузу для этого пациента, чтобы не перебивал
  const pauseHours = Math.max(0, Number(getSettings().ai_pause_hours) || 4);
  const pauseUntil = pauseHours > 0 ? now + pauseHours * 3600_000 : p.ai_paused_until;
  q.run('UPDATE patients SET unread = 0, last_message_at = ?, ai_paused_until = ? WHERE id = ?', now, pauseUntil, patientId);
  bus.publish('message', { patient_id: patientId, id });
  return q.get('SELECT * FROM messages WHERE id = ?', id);
}

export function conversations() {
  return q.all(
    `SELECT p.id, p.name, p.phone, p.tg_username, p.unread, p.last_message_at, p.bot_blocked, p.ai_paused_until,
       (SELECT text FROM messages m WHERE m.patient_id = p.id ORDER BY id DESC LIMIT 1) last_text,
       (SELECT direction FROM messages m WHERE m.patient_id = p.id ORDER BY id DESC LIMIT 1) last_dir
     FROM patients p WHERE p.last_message_at IS NOT NULL
     ORDER BY p.unread > 0 DESC, p.last_message_at DESC LIMIT 200`,
  );
}

export const getMessages = (patientId) =>
  q.all('SELECT * FROM (SELECT * FROM messages WHERE patient_id = ? ORDER BY id DESC LIMIT 300) ORDER BY id', patientId);

export function markRead(patientId) {
  q.run('UPDATE patients SET unread = 0 WHERE id = ?', patientId);
  bus.publish('message', { patient_id: patientId, read: true });
}

// ================= РЕКОЛЛЫ =================
export function listRecalls({ status = 'pending' } = {}) {
  return q.all(
    `SELECT r.*, p.name patient_name, p.phone patient_phone, p.tg_id, s.name service_name
     FROM recalls r JOIN patients p ON p.id = r.patient_id LEFT JOIN services s ON s.id = r.service_id
     WHERE r.status = ? ORDER BY r.due_at ${status === 'pending' ? 'ASC' : 'DESC'} LIMIT 300`,
    status,
  );
}

export function addRecall({ patient_id, due_date, service_id }) {
  if (!getPatient(int(patient_id))) throw new AppError('Пациент не найден');
  const due = parseYmd(due_date);
  if (Number.isNaN(due.getTime())) throw new AppError('Укажите дату');
  due.setHours(11, 0, 0, 0);
  q.run(`UPDATE recalls SET status = 'cancelled' WHERE patient_id = ? AND status = 'pending'`, int(patient_id));
  return q.insert(
    'INSERT INTO recalls(patient_id, service_id, due_at, created_at) VALUES (?,?,?,?)',
    int(patient_id), int(service_id) || null, due.getTime(), Date.now(),
  );
}

export const cancelRecall = (id) => q.run(`UPDATE recalls SET status = 'cancelled' WHERE id = ?`, id);

export const recallKb = (recallId) => ikb([[btn('🦷 Записаться на осмотр', `rc:${recallId}`)], [btn('Не сейчас', `rc:no:${recallId}`)]]);

export async function sendRecall(r) {
  const p = getPatient(r.patient_id);
  const months = Math.max(1, Math.round((Date.now() - (p.last_visit_at || r.created_at)) / (30.4 * DAY)));
  const text = fill(getSettings().text_recall, { name: (p.name || '').split(' ')[0] || 'Здравствуйте', months, clinic: getSettings().clinic_name });
  const res = await sendToPatient(p, esc(text), recallKb(r.id));
  q.run(`UPDATE recalls SET status = ?, sent_at = ? WHERE id = ?`, res.ok ? 'sent' : 'cancelled', Date.now(), r.id);
  if (res.ok) logEvent('recall_sent', `Напоминание о плановом визите: ${p.name}`, { patientId: p.id });
  return res;
}

// ================= РАССЫЛКИ =================
function segmentWhere(seg = {}) {
  const where = ['p.tg_id IS NOT NULL', 'p.bot_blocked = 0'];
  const params = [];
  switch (seg.type) {
    case 'lapsed':
      where.push('p.last_visit_at IS NOT NULL AND p.last_visit_at < ?');
      params.push(Date.now() - Math.max(1, int(seg.months, 6)) * 30.4 * DAY);
      break;
    case 'never':
      where.push('p.last_visit_at IS NULL');
      break;
    case 'tag':
      where.push(`(',' || p.tags || ',') LIKE ?`);
      params.push(`%,${String(seg.tag || '').trim()},%`);
      break;
    case 'service':
      where.push(`EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id = p.id AND a.service_id = ? AND a.status = 'completed')`);
      params.push(int(seg.service_id));
      break;
    default:
      break;
  }
  if (seg.exclude_upcoming) {
    where.push(`NOT EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id = p.id AND a.status IN ('new','confirmed') AND (a.starts_at IS NULL OR a.starts_at > ?))`);
    params.push(Date.now());
  }
  return { sql: where.join(' AND '), params };
}

export function segmentCount(seg) {
  const { sql, params } = segmentWhere(seg);
  return q.val(`SELECT COUNT(*) FROM patients p WHERE ${sql}`, ...params);
}

export function createBroadcast({ title, text, segment, button }, user) {
  text = String(text || '').trim();
  if (!text) throw new AppError('Напишите текст рассылки');
  if (text.length > 3500) throw new AppError('Слишком длинный текст (максимум 3500 символов)');
  const { sql, params } = segmentWhere(segment || {});
  return tx(() => {
    const id = q.insert(
      `INSERT INTO broadcasts(title, text, segment, button, created_by, created_at) VALUES (?,?,?,?,?,?)`,
      String(title || '').trim() || text.slice(0, 40), text, JSON.stringify(segment || {}),
      button === 'none' ? 'none' : 'book', user?.name || user?.login || '', Date.now(),
    );
    q.run(`INSERT INTO broadcast_recipients(broadcast_id, patient_id) SELECT ?, p.id FROM patients p WHERE ${sql}`, id, ...params);
    const total = q.val('SELECT COUNT(*) FROM broadcast_recipients WHERE broadcast_id = ?', id);
    q.run('UPDATE broadcasts SET total = ?, status = ? WHERE id = ?', total, total ? 'sending' : 'done', id);
    logEvent('broadcast', `Запущена рассылка «${String(title || text).slice(0, 40)}» — ${total} получателей`);
    return q.get('SELECT * FROM broadcasts WHERE id = ?', id);
  });
}

export const listBroadcasts = () => q.all('SELECT * FROM broadcasts ORDER BY id DESC LIMIT 100');

export function cancelBroadcast(id) {
  q.run(`UPDATE broadcasts SET status = 'cancelled', finished_at = ? WHERE id = ? AND status = 'sending'`, Date.now(), id);
  bus.publish('broadcast', { id });
}

export function trackBroadcastClick(broadcastId, patientId) {
  const r = q.run(
    `UPDATE broadcast_recipients SET clicked_at = ? WHERE broadcast_id = ? AND patient_id = ? AND clicked_at IS NULL`,
    Date.now(), broadcastId, patientId,
  );
  if (Number(r.changes)) {
    q.run('UPDATE broadcasts SET clicks = clicks + 1 WHERE id = ?', broadcastId);
    bus.publish('broadcast', { id: broadcastId });
  }
}

let broadcasting = false;
export async function processBroadcasts() {
  if (broadcasting || !tgEnabled()) return;
  const s = getSettings();
  if (inQuietHours(s.quiet_from, s.quiet_to)) return;
  broadcasting = true;
  try {
    const b = q.get(`SELECT * FROM broadcasts WHERE status = 'sending' ORDER BY id LIMIT 1`);
    if (!b) return;
    const batch = q.all(
      `SELECT p.* FROM broadcast_recipients r JOIN patients p ON p.id = r.patient_id
       WHERE r.broadcast_id = ? AND r.status = 'pending' LIMIT 200`,
      b.id,
    );
    const kb = b.button === 'book' ? ikb([[btn('🦷 Записаться', `bc:${b.id}`)]]) : {};
    for (const p of batch) {
      const fresh = q.get('SELECT status FROM broadcasts WHERE id = ?', b.id);
      if (fresh.status !== 'sending') break;
      let ok = false;
      try {
        await send(p.tg_id, esc(b.text), kb);
        ok = true;
      } catch (e) {
        if (e.blocked) q.run('UPDATE patients SET bot_blocked = 1 WHERE id = ?', p.id);
      }
      q.run('UPDATE broadcast_recipients SET status = ? WHERE broadcast_id = ? AND patient_id = ?', ok ? 'sent' : 'failed', b.id, p.id);
      q.run(`UPDATE broadcasts SET ${ok ? 'sent = sent + 1' : 'failed = failed + 1'} WHERE id = ?`, b.id);
      await sleep(45); // ~20 сообщений/сек — в пределах лимитов Telegram
    }
    const left = q.val(`SELECT COUNT(*) FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'pending'`, b.id);
    if (!left) q.run(`UPDATE broadcasts SET status = 'done', finished_at = ? WHERE id = ? AND status = 'sending'`, Date.now(), b.id);
    bus.publish('broadcast', { id: b.id });
  } finally {
    broadcasting = false;
  }
}
