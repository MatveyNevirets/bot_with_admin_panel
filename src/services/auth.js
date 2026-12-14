// Аутентификация, сессии и управление пользователями (owner / admin).
import crypto from 'node:crypto';
import { q } from '../db.js';
import { config } from '../config.js';
import { AppError, DAY, int } from '../util.js';

const SESSION_TTL = 14 * DAY;

// Хэширование пароля через встроенный scrypt
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith('scrypt:')) return false;
  const [, salt, hex] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hex, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

// Защита от перебора пароля (в памяти, по IP)
const attempts = new Map();
function checkRateLimit(ip) {
  const now = Date.now();
  const rec = attempts.get(ip);
  if (rec && now < rec.until) {
    const wait = Math.ceil((rec.until - now) / 1000);
    throw new AppError(`Слишком много неудачных попыток. Повторите через ${wait} сек.`, 429);
  }
}
function recordFailure(ip) {
  const now = Date.now();
  const rec = attempts.get(ip) || { count: 0, until: 0 };
  rec.count++;
  if (rec.count >= 5) {
    rec.until = now + 5 * 60_000;
    rec.count = 0;
  }
  attempts.set(ip, rec);
}
function clearFailure(ip) {
  attempts.delete(ip);
}

export function ensureOwnerAccount() {
  const existing = q.get(`SELECT id, login FROM users WHERE role = 'owner' LIMIT 1`);
  if (existing) return null;
  const login = config.adminLogin || 'owner';
  const generated = !config.adminPassword;
  const password = config.adminPassword || crypto.randomBytes(8).toString('base64url');
  q.insert(
    `INSERT INTO users(login, name, password_hash, role, active, created_at) VALUES (?,?,?,?,1,?)`,
    login, 'Владелец клиники', hashPassword(password), 'owner', Date.now(),
  );
  return { login, password, generated };
}

export function login(loginName, password, ip = 'local') {
  checkRateLimit(ip);
  const u = q.get('SELECT * FROM users WHERE lower(login) = lower(?) AND active = 1', String(loginName || '').trim());
  if (!u || !verifyPassword(password || '', u.password_hash)) {
    recordFailure(ip);
    throw new AppError('Неверный логин или пароль', 401);
  }
  clearFailure(ip);
  const token = crypto.randomBytes(32).toString('hex');
  q.run('INSERT INTO sessions(token, user_id, expires_at) VALUES (?,?,?)', token, u.id, Date.now() + SESSION_TTL);
  return { token, user: sanitizeUser(u) };
}

export function getSessionUser(token) {
  if (!token) return null;
  const row = q.get(
    `SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND u.active = 1`,
    token,
  );
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    q.run('DELETE FROM sessions WHERE token = ?', token);
    return null;
  }
  return sanitizeUser(row);
}

export function logout(token) {
  if (token) q.run('DELETE FROM sessions WHERE token = ?', token);
}

export function cleanupSessions() {
  q.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
}

export function changeOwnPassword(userId, currentPassword, newPassword) {
  const u = q.get('SELECT * FROM users WHERE id = ?', userId);
  if (!u || !verifyPassword(currentPassword, u.password_hash)) throw new AppError('Текущий пароль неверен', 400);
  if (String(newPassword || '').length < 6) throw new AppError('Новый пароль — минимум 6 символов');
  q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(newPassword), userId);
}

export function resetPasswordByLogin(loginName, newPassword) {
  if (String(newPassword || '').length < 6) throw new AppError('Пароль — минимум 6 символов');
  const u = q.get('SELECT * FROM users WHERE lower(login) = lower(?)', String(loginName || '').trim());
  if (!u) throw new AppError(`Пользователь «${loginName}» не найден`);
  q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(newPassword), u.id);
  q.run('DELETE FROM sessions WHERE user_id = ?', u.id);
  return sanitizeUser(u);
}

// ---------- Управление сотрудниками (только owner) ----------
export const listUsers = () => q.all('SELECT id, login, name, role, active, created_at FROM users ORDER BY role DESC, id');

export function createUser({ login: loginName, name, password, role }) {
  loginName = String(loginName || '').trim();
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(loginName)) throw new AppError('Логин: 3–32 латинских символа, цифры, . _ -');
  if (String(password || '').length < 6) throw new AppError('Пароль — минимум 6 символов');
  if (!['owner', 'admin'].includes(role)) role = 'admin';
  const exists = q.get('SELECT id FROM users WHERE lower(login) = lower(?)', loginName);
  if (exists) throw new AppError('Такой логин уже занят');
  const id = q.insert(
    'INSERT INTO users(login, name, password_hash, role, active, created_at) VALUES (?,?,?,?,1,?)',
    loginName, String(name || loginName).trim(), hashPassword(password), role, Date.now(),
  );
  return sanitizeUser(q.get('SELECT * FROM users WHERE id = ?', id));
}

export function updateUser(id, data, actorId) {
  const u = q.get('SELECT * FROM users WHERE id = ?', int(id));
  if (!u) throw new AppError('Пользователь не найден', 404);
  const nextRole = ['owner', 'admin'].includes(data.role) ? data.role : u.role;
  const nextActive = data.active !== undefined ? (data.active ? 1 : 0) : u.active;
  if (u.role === 'owner' && (nextRole !== 'owner' || !nextActive)) {
    const owners = q.val(`SELECT COUNT(*) FROM users WHERE role = 'owner' AND active = 1 AND id != ?`, u.id);
    if (!owners) throw new AppError('Нельзя отключить или понизить единственного владельца');
  }
  if (u.id === actorId && !nextActive) throw new AppError('Нельзя отключить свою учётную запись');
  q.run(
    'UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?',
    data.name !== undefined ? String(data.name).trim() : u.name,
    nextRole,
    nextActive,
    u.id,
  );
  if (data.password) {
    if (String(data.password).length < 6) throw new AppError('Пароль — минимум 6 символов');
    q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(data.password), u.id);
  }
  if (!nextActive) q.run('DELETE FROM sessions WHERE user_id = ?', u.id);
  return sanitizeUser(q.get('SELECT * FROM users WHERE id = ?', u.id));
}

export function deleteUser(id, actorId) {
  const u = q.get('SELECT * FROM users WHERE id = ?', int(id));
  if (!u) throw new AppError('Пользователь не найден', 404);
  if (u.id === actorId) throw new AppError('Нельзя удалить себя');
  if (u.role === 'owner') {
    const owners = q.val(`SELECT COUNT(*) FROM users WHERE role = 'owner' AND active = 1 AND id != ?`, u.id);
    if (!owners) throw new AppError('Нельзя удалить единственного владельца');
  }
  q.run('DELETE FROM users WHERE id = ?', u.id);
}

function sanitizeUser(u) {
  return { id: u.id, login: u.login, name: u.name, role: u.role, active: u.active, created_at: u.created_at };
}
