// HTTP-сервер админ-панели, REST API, SSE и Telegram Webhook (чистый node:http).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { backup } from 'node:sqlite';
import { config, ROOT } from './config.js';
import { db, q, getSettings, saveSettings } from './db.js';
import { bus } from './bus.js';
import { AppError, int, today } from './util.js';
import { tg, tgEnabled, tgFileStream } from './telegram.js';
import { handleUpdate } from './bot.js';
import * as auth from './services/auth.js';
import * as catalog from './services/catalog.js';
import * as patients from './services/patients.js';
import * as appts from './services/appointments.js';
import * as engagement from './services/engagement.js';
import * as stats from './services/stats.js';
import * as ai from './services/ai.js';
import { notifyStaff } from './services/notify.js';

const PUBLIC_DIR = path.join(ROOT, 'public');
const UPLOADS_DIR = path.join(config.dataDir, 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

let cachedBotUsername = '';
export function setBotUsername(u) {
  cachedBotUsername = u || '';
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function clientIp(req) {
  if (config.trustProxy && req.headers['x-forwarded-for']) {
    return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'local';
}

function readJson(req, limit = 3_500_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new AppError('Слишком большой запрос', 413));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new AppError('Некорректный JSON', 400));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function serveFile(res, baseDir, relPath) {
  const clean = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.resolve(baseDir, clean);
  if (!full.startsWith(path.resolve(baseDir))) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404);
    return res.end('Not found');
  }
  const ext = path.extname(full).toLowerCase();
  const noCache = ['.html', '.css', '.js'].includes(ext);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': noCache ? 'no-cache' : 'public, max-age=300',
  });
  fs.createReadStream(full).pipe(res);
}

function sessionCookie(token, maxAgeSec) {
  const parts = [`sid=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (config.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

function requireOwner(user) {
  if (user.role !== 'owner') throw new AppError('Доступно только владельцу клиники', 403);
}

async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  const qp = Object.fromEntries(url.searchParams.entries());
  const cookies = parseCookies(req);
  const user = auth.getSessionUser(cookies.sid);

  // CSRF-проверка для всех изменяющих запросов (кроме логина)
  if (!['GET', 'HEAD'].includes(method) && p !== '/api/auth/login') {
    if (req.headers['x-requested-with'] !== 'fetch') {
      throw new AppError('Отсутствует заголовок X-Requested-With', 403);
    }
  }

  // --- Публичные эндпоинты авторизации ---
  if (method === 'GET' && p === '/api/auth/me') {
    return sendJson(res, 200, {
      user,
      clinic_name: getSettings().clinic_name,
      bot_enabled: tgEnabled(),
      bot_username: cachedBotUsername,
      ai_enabled: ai.getAiConfig().enabled,
    });
  }
  if (method === 'POST' && p === '/api/auth/login') {
    const body = await readJson(req, 16_000);
    const { token, user: logged } = auth.login(body.login, body.password, clientIp(req));
    return sendJson(res, 200, { user: logged }, { 'Set-Cookie': sessionCookie(token, 14 * 86400) });
  }
  if (method === 'POST' && p === '/api/auth/logout') {
    auth.logout(cookies.sid);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (!user) throw new AppError('Требуется вход в систему', 401);

  if (method === 'POST' && p === '/api/auth/password') {
    const body = await readJson(req, 16_000);
    auth.changeOwnPassword(user.id, body.current_password, body.new_password);
    return sendJson(res, 200, { ok: true });
  }

  // --- SSE-поток живых обновлений ---
  if (method === 'GET' && p === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: ready\ndata: ${JSON.stringify(stats.counters())}\n\n`);
    const remove = bus.addClient(res, user);
    req.on('close', remove);
    return;
  }

  // --- Дашборд, внимание, лента, счётчики ---
  if (method === 'GET' && p === '/api/counters') return sendJson(res, 200, stats.counters());
  if (method === 'GET' && p === '/api/attention') return sendJson(res, 200, stats.attention());
  if (method === 'GET' && p === '/api/feed') return sendJson(res, 200, stats.feed(int(qp.limit, 40), int(qp.before, 0)));
  if (method === 'GET' && p === '/api/dashboard') {
    requireOwner(user);
    return sendJson(res, 200, stats.dashboard({ from: qp.from, to: qp.to }));
  }

  // --- Записи и заявки ---
  if (method === 'GET' && p === '/api/appointments') return sendJson(res, 200, appts.listAppointments(qp));
  if (method === 'POST' && p === '/api/appointments') {
    const body = await readJson(req);
    return sendJson(res, 201, await appts.adminCreate(body, user));
  }
  let m;
  if ((m = p.match(/^\/api\/appointments\/(\d+)$/))) {
    const id = int(m[1]);
    if (method === 'GET') {
      const a = appts.getAppointment(id);
      if (!a) throw new AppError('Запись не найдена', 404);
      return sendJson(res, 200, a);
    }
    if (method === 'PATCH') {
      const body = await readJson(req);
      return sendJson(res, 200, await appts.adminUpdate(id, body, user));
    }
  }
  if ((m = p.match(/^\/api\/appointments\/(\d+)\/(confirm|complete|cancel|no-show|reopen)$/))) {
    if (method !== 'POST') throw new AppError('Метод не поддерживается', 405);
    const id = int(m[1]);
    const act = m[2];
    const body = await readJson(req);
    if (act === 'confirm') return sendJson(res, 200, await appts.confirmAppointment(id, body, user));
    if (act === 'complete') return sendJson(res, 200, await appts.completeAppointment(id, body, user));
    if (act === 'cancel') return sendJson(res, 200, await appts.cancelAppointment(id, { by: 'clinic', reason: body.reason, notify: body.notify !== false }, user));
    if (act === 'no-show') return sendJson(res, 200, appts.markNoShow(id, user));
    if (act === 'reopen') return sendJson(res, 200, appts.reopenAppointment(id));
  }

  // --- Расписание, слоты, блокировки, отпуска ---
  if (method === 'GET' && p === '/api/schedule') return sendJson(res, 200, appts.daySchedule(qp.date || today()));
  if (method === 'GET' && p === '/api/slots') return sendJson(res, 200, { slots: appts.adminSlots(qp) });

  if (method === 'POST' && p === '/api/blocks') {
    const body = await readJson(req);
    const id = catalog.addBlock(body);
    bus.publish('appointment', { action: 'block', date: body.date });
    return sendJson(res, 201, { id });
  }
  if ((m = p.match(/^\/api\/blocks\/(\d+)$/)) && method === 'DELETE') {
    catalog.deleteBlock(int(m[1]));
    bus.publish('appointment', { action: 'block' });
    return sendJson(res, 200, { ok: true });
  }
  if (method === 'GET' && p === '/api/time-off') return sendJson(res, 200, catalog.listTimeOff());
  if (method === 'POST' && p === '/api/time-off') {
    requireOwner(user);
    return sendJson(res, 201, catalog.addTimeOff(await readJson(req)));
  }
  if ((m = p.match(/^\/api\/time-off\/(\d+)$/)) && method === 'DELETE') {
    requireOwner(user);
    catalog.deleteTimeOff(int(m[1]));
    return sendJson(res, 200, { ok: true });
  }

  // --- Пациенты ---
  if (method === 'GET' && p === '/api/patients') return sendJson(res, 200, patients.listPatients(qp));
  if (method === 'GET' && p === '/api/tags') return sendJson(res, 200, patients.allTags());
  if (method === 'POST' && p === '/api/patients') {
    const body = await readJson(req);
    const created = patients.findOrCreateManual({ name: body.name, phone: body.phone });
    const updated = patients.updatePatient(created.id, body);
    return sendJson(res, 201, updated);
  }
  if ((m = p.match(/^\/api\/patients\/(\d+)$/))) {
    const id = int(m[1]);
    if (method === 'GET') {
      const pt = patients.getPatient(id);
      if (!pt) throw new AppError('Пациент не найден', 404);
      const appointments = appts.historyForPatient(id, 50);
      const reviews = q.all('SELECT * FROM reviews WHERE patient_id = ? ORDER BY created_at DESC', id);
      const recalls = q.all('SELECT * FROM recalls WHERE patient_id = ? ORDER BY created_at DESC', id);
      const totalSpent = appointments.filter((a) => a.status === 'completed').reduce((s, a) => s + (a.amount || 0), 0);
      return sendJson(res, 200, {
        patient: pt,
        appointments,
        reviews,
        recalls,
        total_spent: user.role === 'owner' ? totalSpent : null,
      });
    }
    if (method === 'PATCH') return sendJson(res, 200, patients.updatePatient(id, await readJson(req)));
    if (method === 'DELETE') {
      requireOwner(user);
      patients.deletePatient(id);
      return sendJson(res, 200, { ok: true });
    }
  }

  // --- Чат с пациентами ---
  if (method === 'GET' && p === '/api/conversations') return sendJson(res, 200, engagement.conversations());
  if ((m = p.match(/^\/api\/conversations\/(\d+)\/messages$/))) {
    const pid = int(m[1]);
    if (method === 'GET') return sendJson(res, 200, engagement.getMessages(pid));
    if (method === 'POST') {
      const body = await readJson(req);
      return sendJson(res, 201, await engagement.replyToPatient(pid, body.text, user));
    }
  }
  if ((m = p.match(/^\/api\/conversations\/(\d+)\/read$/)) && method === 'POST') {
    engagement.markRead(int(m[1]));
    return sendJson(res, 200, { ok: true });
  }
  if ((m = p.match(/^\/api\/conversations\/(\d+)\/ai-pause$/)) && method === 'POST') {
    const body = await readJson(req);
    const hours = Number(body.hours ?? 0);
    const until = ai.setAiPause(int(m[1]), hours);
    return sendJson(res, 200, { ai_paused_until: until });
  }
  if ((m = p.match(/^\/api\/conversations\/(\d+)\/ai-draft$/)) && method === 'POST') {
    const text = await ai.draftAdminReply(int(m[1]));
    return sendJson(res, 200, { text });
  }

  // --- Отзывы и репутация (только владелец) ---
  if (method === 'GET' && p === '/api/reviews') {
    requireOwner(user);
    return sendJson(res, 200, { summary: engagement.reviewSummary(), rows: engagement.listReviews(qp) });
  }
  if ((m = p.match(/^\/api\/reviews\/(\d+)$/)) && method === 'PATCH') {
    requireOwner(user);
    return sendJson(res, 200, engagement.setReviewStatus(int(m[1]), await readJson(req)));
  }

  // --- Реколлы ---
  if (method === 'GET' && p === '/api/recalls') {
    return sendJson(res, 200, engagement.listRecalls({ status: qp.status || 'pending' }));
  }
  if (method === 'POST' && p === '/api/recalls') {
    const id = engagement.addRecall(await readJson(req));
    return sendJson(res, 201, { id });
  }
  if ((m = p.match(/^\/api\/recalls\/(\d+)$/)) && method === 'DELETE') {
    engagement.cancelRecall(int(m[1]));
    return sendJson(res, 200, { ok: true });
  }
  if ((m = p.match(/^\/api\/recalls\/(\d+)\/send$/)) && method === 'POST') {
    const r = q.get('SELECT * FROM recalls WHERE id = ?', int(m[1]));
    if (!r) throw new AppError('Реколл не найден', 404);
    const resSend = await engagement.sendRecall(r);
    return sendJson(res, 200, resSend);
  }

  // --- Рассылки (только владелец) ---
  if (method === 'GET' && p === '/api/broadcasts') {
    requireOwner(user);
    return sendJson(res, 200, engagement.listBroadcasts());
  }
  if (method === 'POST' && p === '/api/broadcasts/preview') {
    requireOwner(user);
    const body = await readJson(req);
    return sendJson(res, 200, { count: engagement.segmentCount(body.segment || body) });
  }
  if (method === 'POST' && p === '/api/broadcasts') {
    requireOwner(user);
    const b = engagement.createBroadcast(await readJson(req), user);
    engagement.processBroadcasts(); // запускаем в фоне сразу
    return sendJson(res, 201, b);
  }
  if ((m = p.match(/^\/api\/broadcasts\/(\d+)\/cancel$/)) && method === 'POST') {
    requireOwner(user);
    engagement.cancelBroadcast(int(m[1]));
    return sendJson(res, 200, { ok: true });
  }

  // --- Врачи и услуги ---
  if (method === 'GET' && p === '/api/doctors') return sendJson(res, 200, catalog.listDoctors());
  if (method === 'POST' && p === '/api/doctors') {
    requireOwner(user);
    return sendJson(res, 201, catalog.saveDoctor(await readJson(req)));
  }
  if ((m = p.match(/^\/api\/doctors\/(\d+)$/))) {
    const id = int(m[1]);
    if (method === 'PATCH') {
      requireOwner(user);
      return sendJson(res, 200, catalog.saveDoctor({ ...(await readJson(req)), id }));
    }
    if (method === 'DELETE') {
      requireOwner(user);
      return sendJson(res, 200, catalog.deleteDoctor(id));
    }
  }
  if ((m = p.match(/^\/api\/doctors\/(\d+)\/photo$/)) && method === 'POST') {
    requireOwner(user);
    const id = int(m[1]);
    const body = await readJson(req, 3_500_000);
    const match = String(body.dataUrl || '').match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new AppError('Загрузите изображение PNG, JPEG или WebP');
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length > 2_500_000) throw new AppError('Файл слишком большой (максимум 2.5 МБ)');
    const fname = `doc_${id}_${Date.now()}.${ext}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, fname), buf);
    catalog.setDoctorPhoto(id, `/uploads/${fname}`);
    return sendJson(res, 200, { photo: `/uploads/${fname}` });
  }

  if (method === 'GET' && p === '/api/services') return sendJson(res, 200, catalog.listServices());
  if (method === 'POST' && p === '/api/services') {
    requireOwner(user);
    return sendJson(res, 201, catalog.saveService(await readJson(req)));
  }
  if ((m = p.match(/^\/api\/services\/(\d+)$/))) {
    const id = int(m[1]);
    if (method === 'PATCH') {
      requireOwner(user);
      return sendJson(res, 200, catalog.saveService({ ...(await readJson(req)), id }));
    }
    if (method === 'DELETE') {
      requireOwner(user);
      return sendJson(res, 200, catalog.deleteService(id));
    }
  }

  // --- Настройки клиники и сотрудники (только владелец) ---
  if (method === 'GET' && p === '/api/settings') {
    requireOwner(user);
    return sendJson(res, 200, {
      settings: getSettings(),
      ai_stats: ai.aiStats(),
      bot_enabled: tgEnabled(),
      bot_mode: config.botMode,
      bot_username: cachedBotUsername,
      public_url: config.publicUrl,
    });
  }
  if (method === 'PATCH' && p === '/api/settings') {
    requireOwner(user);
    const body = await readJson(req);
    delete body.ai_api_key;
    delete body.ai_base_url;
    delete body.ai_model;
    saveSettings(body);
    return sendJson(res, 200, { settings: getSettings(), ai_stats: ai.aiStats() });
  }
  if (method === 'POST' && p === '/api/settings/test-ai') {
    requireOwner(user);
    return sendJson(res, 200, await ai.testAiConnection());
  }
  if (method === 'POST' && p === '/api/settings/link-token') {
    requireOwner(user);
    const token = crypto.randomBytes(6).toString('hex');
    saveSettings({ owner_link_token: token });
    const deepLink = cachedBotUsername ? `https://t.me/${cachedBotUsername}?start=link_${token}` : '';
    return sendJson(res, 200, { token, command: `/link ${token}`, deepLink });
  }
  if (method === 'POST' && p === '/api/settings/test-notify') {
    requireOwner(user);
    if (!tgEnabled()) throw new AppError('BOT_TOKEN не задан в .env');
    const ids = String(getSettings().notify_tg_ids || '').trim();
    if (!ids) throw new AppError('Сначала привяжите свой Telegram через код /link');
    await notifyStaff('✅ Тестовое уведомление из админ-панели. Связь с ботом работает!');
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'GET' && p === '/api/users') {
    requireOwner(user);
    return sendJson(res, 200, auth.listUsers());
  }
  if (method === 'POST' && p === '/api/users') {
    requireOwner(user);
    return sendJson(res, 201, auth.createUser(await readJson(req)));
  }
  if ((m = p.match(/^\/api\/users\/(\d+)$/))) {
    const id = int(m[1]);
    if (method === 'PATCH') {
      requireOwner(user);
      return sendJson(res, 200, auth.updateUser(id, await readJson(req), user.id));
    }
    if (method === 'DELETE') {
      requireOwner(user);
      auth.deleteUser(id, user.id);
      return sendJson(res, 200, { ok: true });
    }
  }

  // --- Горячий бэкап SQLite (только владелец) ---
  if (method === 'GET' && p === '/api/backup') {
    requireOwner(user);
    const tmp = path.join(os.tmpdir(), `dental-backup-${Date.now()}.db`);
    await backup(db, tmp);
    const stat = fs.statSync(tmp);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="dental-backup-${today()}.db"`,
      'Content-Length': stat.size,
    });
    const stream = fs.createReadStream(tmp);
    stream.pipe(res);
    stream.on('close', () => fs.unlink(tmp, () => {}));
    return;
  }

  // --- Прокси фото/снимков из Telegram (только для авторизованного персонала) ---
  if ((m = p.match(/^\/api\/tg-file\/(.+)$/)) && method === 'GET') {
    const fileId = decodeURIComponent(m[1]);
    const upstream = await tgFileStream(fileId);
    res.writeHead(200, {
      'Content-Type': upstream.headers.get('content-type') || 'image/jpeg',
      'Cache-Control': 'private, max-age=3600',
    });
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.end(buf);
  }

  throw new AppError('Не найдено', 404);
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const p = url.pathname;

    try {
      // Healthcheck (для мониторинга и Docker)
      if (req.method === 'GET' && p === '/health') {
        return sendJson(res, 200, {
          ok: true,
          bot_enabled: tgEnabled(),
          bot_mode: config.botMode,
          sse_clients: bus.size,
          uptime_sec: Math.round(process.uptime()),
          mem_mb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        });
      }

      // Telegram Webhook
      if (req.method === 'POST' && p === `/webhook/${config.webhookSecret}`) {
        const hdr = req.headers['x-telegram-bot-api-secret-token'];
        if (hdr && hdr !== config.webhookSecret) {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        const update = await readJson(req, 1_000_000);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
        handleUpdate(update);
        return;
      }

      // API
      if (p.startsWith('/api/')) {
        return await handleApi(req, res, url);
      }

      // Загруженные фото врачей
      if (req.method === 'GET' && p.startsWith('/uploads/')) {
        return serveFile(res, UPLOADS_DIR, p.slice('/uploads/'.length));
      }

      // Статика админ-панели
      if (p === '/' || p === '/admin') {
        res.writeHead(302, { Location: '/admin/' });
        return res.end();
      }
      if (p.startsWith('/admin/')) {
        const rel = p.slice('/admin/'.length) || 'index.html';
        return serveFile(res, PUBLIC_DIR, rel);
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (e) {
      const status = e instanceof AppError ? e.status : 500;
      if (status >= 500) console.error(`[http] ${req.method} ${p}:`, e);
      if (!res.headersSent) {
        sendJson(res, status, { error: e.message || 'Внутренняя ошибка сервера', conflict: Boolean(e.conflict) });
      }
    }
  });
}

// Запросить username бота для красивой диплинк-привязки
export async function fetchBotInfo() {
  if (!tgEnabled()) return;
  try {
    const me = await tg('getMe');
    setBotUsername(me.username || '');
  } catch {}
}
