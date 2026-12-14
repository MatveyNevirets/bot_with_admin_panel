// Шина событий в памяти: мгновенно пушит изменения в открытые админки (SSE).
import { q } from './db.js';

const clients = new Set();

export const bus = {
  addClient(res, user) {
    const client = { res, user };
    clients.add(client);
    return () => clients.delete(client);
  },
  publish(type, data = {}) {
    const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) {
      if (data.ownerOnly && c.user.role !== 'owner') continue;
      try {
        c.res.write(payload);
      } catch {
        clients.delete(c);
      }
    }
  },
  ping() {
    for (const c of clients) {
      try {
        c.res.write(`: ping\n\n`);
      } catch {
        clients.delete(c);
      }
    }
  },
  get size() {
    return clients.size;
  },
};

// Лента событий (журнал + живое обновление админки)
export function logEvent(type, title, { level = 'info', patientId = null, appointmentId = null } = {}) {
  const created_at = Date.now();
  const id = q.insert(
    'INSERT INTO events(type, level, title, patient_id, appointment_id, created_at) VALUES (?,?,?,?,?,?)',
    type,
    level,
    title,
    patientId,
    appointmentId,
    created_at,
  );
  bus.publish('feed', { id, type, level, title, patient_id: patientId, appointment_id: appointmentId, created_at });
  return id;
}

setInterval(() => bus.ping(), 25_000).unref();
