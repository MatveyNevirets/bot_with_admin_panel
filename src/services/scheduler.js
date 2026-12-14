// Фоновый планировщик: напоминания 24ч / 2ч, сбор отзывов, реколлы, рассылки, чистка.
import { q, getSettings } from '../db.js';
import { tgEnabled } from '../telegram.js';
import { HOUR, DAY, inQuietHours, fill, esc } from '../util.js';
import { APPT_SQL, apptVars, attendKb, sendToPatient } from './notify.js';
import { sendReviewRequest, sendRecall, processBroadcasts } from './engagement.js';
import { cleanupSessions } from './auth.js';

let running = false;
let timer = null;

export async function runTick() {
  if (running) return;
  running = true;
  try {
    cleanupSessions();
    // Чистка старых событий (>90 дней), чтобы база не пухла на маленьком диске
    q.run('DELETE FROM events WHERE created_at < ?', Date.now() - 90 * DAY);

    if (!tgEnabled()) return;

    const s = getSettings();
    const now = Date.now();
    const quiet = inQuietHours(s.quiet_from, s.quiet_to);

    // 1. Напоминание за 24 часа (отправляем в дневные часы, за 14–26 часов до визита)
    if (s.remind_24h === '1' && !quiet) {
      const due24 = q.all(
        `${APPT_SQL} WHERE a.status IN ('new','confirmed') AND a.starts_at BETWEEN ? AND ?
         AND a.remind24_at IS NULL AND p.tg_id IS NOT NULL AND p.bot_blocked = 0 LIMIT 30`,
        now + 12 * HOUR,
        now + 26 * HOUR,
      );
      for (const a of due24) {
        const text = fill(s.text_remind24, apptVars(a));
        await sendToPatient({ id: a.patient_id, tg_id: a.tg_id }, esc(text), attendKb(a.id));
        q.run('UPDATE appointments SET remind24_at = ? WHERE id = ?', Date.now(), a.id);
      }
    }

    // 2. Напоминание за 2 часа (шлём всегда, даже если раннее утро — визит скоро!)
    if (s.remind_2h === '1') {
      const due2 = q.all(
        `${APPT_SQL} WHERE a.status IN ('new','confirmed') AND a.starts_at BETWEEN ? AND ?
         AND a.remind2_at IS NULL AND p.tg_id IS NOT NULL AND p.bot_blocked = 0 LIMIT 30`,
        now + 30 * 60_000,
        now + 2.5 * HOUR,
      );
      for (const a of due2) {
        const text = fill(s.text_remind2, apptVars(a));
        await sendToPatient({ id: a.patient_id, tg_id: a.tg_id }, esc(text));
        q.run('UPDATE appointments SET remind2_at = ? WHERE id = ?', Date.now(), a.id);
      }
    }

    // 3. Сбор отзывов после завершённого визита (в не-тихие часы)
    if (s.review_enabled === '1' && !quiet) {
      const dueRev = q.all(
        `${APPT_SQL} WHERE a.status = 'completed' AND a.review_due_at IS NOT NULL
         AND a.review_due_at <= ? AND a.review_sent_at IS NULL
         AND p.tg_id IS NOT NULL AND p.bot_blocked = 0 LIMIT 20`,
        now,
      );
      for (const a of dueRev) {
        await sendReviewRequest(a);
      }
    }

    // 4. Реколлы (напоминание через N месяцев о профосмотре / профгигиене)
    if (s.recall_enabled === '1' && !quiet) {
      const dueRec = q.all(
        `SELECT r.* FROM recalls r JOIN patients p ON p.id = r.patient_id
         WHERE r.status = 'pending' AND r.due_at <= ? AND p.tg_id IS NOT NULL AND p.bot_blocked = 0
         ORDER BY r.due_at LIMIT 15`,
        now,
      );
      for (const r of dueRec) {
        await sendRecall(r);
      }
    }

    // 5. Рассылки (в не-тихие часы)
    if (!quiet) {
      await processBroadcasts();
    }
  } catch (e) {
    console.error('[scheduler] ошибка:', e);
  } finally {
    running = false;
  }
}

export function startScheduler() {
  if (timer) return;
  timer = setInterval(runTick, 60_000);
  timer.unref();
  // Первый тик через 5 сек после старта
  setTimeout(runTick, 5_000).unref();
}

export function stopScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
