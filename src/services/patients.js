// Пациенты: мини-CRM.
import { q, tx } from '../db.js';
import { AppError, int, normPhone, normTags, DAY } from '../util.js';

export const getPatient = (id) => q.get('SELECT * FROM patients WHERE id = ?', id);
export const getPatientByTg = (tgId) => q.get('SELECT * FROM patients WHERE tg_id = ?', tgId);

export function upsertPatientFromTg(from) {
  const existing = getPatientByTg(from.id);
  const username = from.username || '';
  if (existing) {
    if (existing.tg_username !== username || existing.bot_blocked) {
      q.run('UPDATE patients SET tg_username = ?, bot_blocked = 0 WHERE id = ?', username, existing.id);
      return getPatient(existing.id);
    }
    return existing;
  }
  const id = q.insert(
    `INSERT INTO patients(tg_id, tg_username, name, source, created_at) VALUES (?,?,?,?,?)`,
    from.id,
    username,
    [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 80),
    'bot',
    Date.now(),
  );
  return getPatient(id);
}

export function setPatientContact(patientId, { phone, name }) {
  const p = normPhone(phone);
  if (!p) throw new AppError('Некорректный номер телефона');
  return tx(() => {
    // Если пациент уже был заведён вручную (по звонку) с этим телефоном — объединяем карточки
    const manual = q.get('SELECT * FROM patients WHERE phone = ? AND tg_id IS NULL AND id != ?', p, patientId);
    if (manual) {
      for (const t of ['appointments', 'reviews', 'messages', 'recalls']) {
        q.run(`UPDATE ${t} SET patient_id = ? WHERE patient_id = ?`, patientId, manual.id);
      }
      q.run('UPDATE OR IGNORE broadcast_recipients SET patient_id = ? WHERE patient_id = ?', patientId, manual.id);
      const me = getPatient(patientId);
      q.run(
        `UPDATE patients SET tags = ?, note = ?, last_visit_at = MAX(COALESCE(last_visit_at,0), ?), birth_date = COALESCE(NULLIF(birth_date,''), ?) WHERE id = ?`,
        normTags([me.tags, manual.tags].join(',')),
        [me.note, manual.note].filter(Boolean).join('\n'),
        manual.last_visit_at || 0,
        manual.birth_date || '',
        patientId,
      );
      if (!name && manual.name) name = manual.name;
      q.run('DELETE FROM patients WHERE id = ?', manual.id);
    }
    q.run(
      `UPDATE patients SET phone = ?, name = COALESCE(NULLIF(?, ''), name) WHERE id = ?`,
      p,
      String(name || '').trim().slice(0, 80),
      patientId,
    );
    return getPatient(patientId);
  });
}

export const setConsent = (patientId) =>
  q.run('UPDATE patients SET consent_at = COALESCE(consent_at, ?) WHERE id = ?', Date.now(), patientId);

export const markBotBlocked = (patientId) => q.run('UPDATE patients SET bot_blocked = 1 WHERE id = ?', patientId);

export function findOrCreateManual({ name, phone }) {
  const p = normPhone(phone);
  if (!p) throw new AppError('Укажите корректный телефон пациента');
  const existing = q.get('SELECT * FROM patients WHERE phone = ? ORDER BY tg_id IS NULL, id LIMIT 1', p);
  if (existing) return existing;
  if (!String(name || '').trim()) throw new AppError('Укажите имя пациента');
  const id = q.insert(
    `INSERT INTO patients(name, phone, source, created_at) VALUES (?,?,?,?)`,
    String(name).trim().slice(0, 80),
    p,
    'admin',
    Date.now(),
  );
  return getPatient(id);
}

export function updatePatient(id, data) {
  const p = getPatient(id);
  if (!p) throw new AppError('Пациент не найден', 404);
  const phone = data.phone !== undefined && data.phone !== '' ? normPhone(data.phone) : p.phone;
  if (data.phone && !phone) throw new AppError('Некорректный номер телефона');
  q.run(
    `UPDATE patients SET name = ?, phone = ?, birth_date = ?, tags = ?, note = ? WHERE id = ?`,
    data.name !== undefined ? String(data.name).trim().slice(0, 80) : p.name,
    phone || '',
    data.birth_date !== undefined ? String(data.birth_date) : p.birth_date,
    data.tags !== undefined ? normTags(data.tags) : p.tags,
    data.note !== undefined ? String(data.note) : p.note,
    id,
  );
  return getPatient(id);
}

export function addTag(id, tag) {
  const p = getPatient(id);
  if (!p) return;
  q.run('UPDATE patients SET tags = ? WHERE id = ?', normTags(`${p.tags},${tag}`), id);
}

export function listPatients({ search = '', tag = '', filter = '', page = 1, limit = 50 } = {}) {
  const where = ['1=1'];
  const params = [];
  if (search) {
    const digits = search.replace(/\D/g, '');
    where.push(`(p.name LIKE ? OR p.tg_username LIKE ?${digits.length >= 3 ? ' OR p.phone LIKE ?' : ''})`);
    params.push(`%${search}%`, `%${search.replace(/^@/, '')}%`);
    if (digits.length >= 3) params.push(`%${digits}%`);
  }
  if (tag) {
    where.push(`(',' || p.tags || ',') LIKE ?`);
    params.push(`%,${tag},%`);
  }
  if (filter === 'lapsed') {
    where.push('p.last_visit_at IS NOT NULL AND p.last_visit_at < ?');
    params.push(Date.now() - 182 * DAY);
  } else if (filter === 'never') {
    where.push('p.last_visit_at IS NULL');
  } else if (filter === 'unread') {
    where.push('p.unread > 0');
  }
  const w = where.join(' AND ');
  const total = q.val(`SELECT COUNT(*) FROM patients p WHERE ${w}`, ...params);
  const rows = q.all(
    `SELECT p.*,
       (SELECT COUNT(*) FROM appointments a WHERE a.patient_id = p.id AND a.status = 'completed') visits,
       (SELECT COALESCE(SUM(amount),0) FROM appointments a WHERE a.patient_id = p.id AND a.status = 'completed') revenue,
       (SELECT MIN(a.starts_at) FROM appointments a WHERE a.patient_id = p.id AND a.status IN ('new','confirmed') AND a.starts_at > ?) next_at
     FROM patients p WHERE ${w}
     ORDER BY COALESCE(p.last_message_at, p.created_at) DESC
     LIMIT ? OFFSET ?`,
    Date.now(),
    ...params,
    limit,
    (Math.max(1, int(page, 1)) - 1) * limit,
  );
  return { total, rows };
}

export function allTags() {
  const set = new Map();
  for (const r of q.all(`SELECT tags FROM patients WHERE tags != ''`)) {
    for (const t of r.tags.split(',')) set.set(t, (set.get(t) || 0) + 1);
  }
  return [...set.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
}

export function deletePatient(id) {
  q.run('DELETE FROM patients WHERE id = ?', id);
}
