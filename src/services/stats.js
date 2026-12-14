// Аналитика для дашборда владельца.
import { q } from '../db.js';
import { today, addDays, localTs, isYmd, HOUR } from '../util.js';
import { APPT_SQL } from './notify.js';

export function dashboard({ from, to } = {}) {
  if (!isYmd(from)) from = addDays(today(), -29);
  if (!isYmd(to)) to = today();
  const fromTs = localTs(from, '00:00');
  const toTs = localTs(addDays(to, 1), '00:00');

  const created = q.get(
    `SELECT
       COUNT(*) total,
       SUM(source IN ('bot','ai')) bot,
       SUM(source = 'ai') ai,
       SUM(kind = 'request') requests,
       SUM(source IN ('bot','ai') AND status = 'completed') bot_completed
     FROM appointments WHERE created_at >= ? AND created_at < ?`,
    fromTs, toTs,
  );
  const byDate = q.get(
    `SELECT
       SUM(status = 'completed') completed,
       SUM(status = 'cancelled') cancelled,
       SUM(status = 'no_show') no_show,
       SUM(status IN ('new','confirmed')) open,
       COALESCE(SUM(CASE WHEN status = 'completed' THEN amount END), 0) revenue,
       ROUND(AVG(CASE WHEN status = 'completed' AND amount > 0 THEN amount END)) avg_check
     FROM appointments WHERE date >= ? AND date <= ?`,
    from, to,
  );
  const reviews = q.get(
    `SELECT COUNT(*) n, ROUND(AVG(rating), 2) avg, SUM(rating <= 3) negative FROM reviews WHERE created_at >= ? AND created_at < ?`,
    fromTs, toTs,
  );
  const newPatients = q.val('SELECT COUNT(*) FROM patients WHERE created_at >= ? AND created_at < ?', fromTs, toTs);
  const recallsBooked = q.val(`SELECT COUNT(*) FROM recalls WHERE status = 'booked' AND sent_at >= ? AND sent_at < ?`, fromTs, toTs);

  // Ряды по дням
  const series = [];
  const createdByDay = new Map(
    q.all(
      `SELECT date(created_at / 1000, 'unixepoch', 'localtime') d, COUNT(*) n FROM appointments
       WHERE created_at >= ? AND created_at < ? AND source = 'bot' GROUP BY d`,
      fromTs, toTs,
    ).map((r) => [r.d, r.n]),
  );
  const visitsByDay = new Map(
    q.all(
      `SELECT date d, COUNT(*) n, COALESCE(SUM(amount),0) revenue FROM appointments
       WHERE status = 'completed' AND date >= ? AND date <= ? GROUP BY date`,
      from, to,
    ).map((r) => [r.d, r]),
  );
  for (let d = from; d <= to; d = addDays(d, 1)) {
    series.push({ date: d, bookings: createdByDay.get(d) || 0, visits: visitsByDay.get(d)?.n || 0, revenue: visitsByDay.get(d)?.revenue || 0 });
    if (series.length > 370) break;
  }

  const topServices = q.all(
    `SELECT s.name, COUNT(*) n, COALESCE(SUM(a.amount),0) revenue FROM appointments a JOIN services s ON s.id = a.service_id
     WHERE a.date >= ? AND a.date <= ? AND a.status != 'cancelled' GROUP BY s.id ORDER BY n DESC LIMIT 6`,
    from, to,
  );
  const doctorsLoad = q.all(
    `SELECT d.name, COUNT(*) n, COALESCE(SUM(a.amount),0) revenue FROM appointments a JOIN doctors d ON d.id = a.doctor_id
     WHERE a.date >= ? AND a.date <= ? AND a.status IN ('confirmed','completed') GROUP BY d.id ORDER BY n DESC`,
    from, to,
  );

  const closedVisits = (byDate.completed || 0) + (byDate.no_show || 0);
  return {
    from, to,
    kpi: {
      created: created.total || 0,
      bot: created.bot || 0,
      ai: created.ai || 0,
      requests: created.requests || 0,
      bot_conversion: created.bot ? Math.round(((created.bot_completed || 0) / created.bot) * 100) : null,
      completed: byDate.completed || 0,
      cancelled: byDate.cancelled || 0,
      no_show: byDate.no_show || 0,
      no_show_rate: closedVisits ? Math.round(((byDate.no_show || 0) / closedVisits) * 100) : null,
      revenue: byDate.revenue || 0,
      avg_check: byDate.avg_check || 0,
      rating: reviews.avg,
      reviews: reviews.n || 0,
      negative: reviews.negative || 0,
      new_patients: newPatients,
      recalls_booked: recallsBooked,
    },
    series,
    topServices,
    doctorsLoad,
  };
}

export function attention() {
  const t = today();
  const tomorrow = addDays(t, 1);
  return {
    pending: q.all(`${APPT_SQL} WHERE a.status = 'new' ORDER BY a.urgent DESC, a.created_at LIMIT 50`),
    unread: q.val('SELECT COUNT(*) FROM patients WHERE unread > 0'),
    openNegative: q.val(`SELECT COUNT(*) FROM reviews WHERE rating <= 3 AND status != 'resolved'`),
    tomorrowUnconfirmed: q.val(
      `SELECT COUNT(*) FROM appointments WHERE date = ? AND status IN ('new','confirmed') AND patient_confirmed_at IS NULL`,
      tomorrow,
    ),
    unclosed: q.all(
      `${APPT_SQL} WHERE a.status IN ('new','confirmed') AND a.starts_at IS NOT NULL AND a.starts_at < ? ORDER BY a.starts_at DESC LIMIT 30`,
      Date.now() - 1 * HOUR,
    ),
    today: q.all(`${APPT_SQL} WHERE a.date = ? AND a.status != 'cancelled' ORDER BY a.start_time`, t),
  };
}

export function feed(limit = 40, beforeId = 0) {
  return q.all(
    `SELECT * FROM events ${beforeId ? 'WHERE id < ?' : ''} ORDER BY id DESC LIMIT ?`,
    ...(beforeId ? [beforeId, limit] : [limit]),
  );
}

export function counters() {
  return {
    pending: q.val(`SELECT COUNT(*) FROM appointments WHERE status = 'new'`),
    unread: q.val('SELECT COUNT(*) FROM patients WHERE unread > 0'),
    openNegative: q.val(`SELECT COUNT(*) FROM reviews WHERE rating <= 3 AND status != 'resolved'`),
  };
}
