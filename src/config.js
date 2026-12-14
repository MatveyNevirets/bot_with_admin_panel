// Загрузка конфигурации из .env (без внешних библиотек).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

loadEnv(path.join(ROOT, '.env'));

const env = process.env;
// Все даты/время в системе считаются в часовом поясе клиники.
process.env.TZ = env.TZ || 'Europe/Moscow';

const publicUrl = (env.PUBLIC_URL || '').trim().replace(/\/$/, '');
const botToken = (env.BOT_TOKEN || '').trim();

export const config = {
  botToken,
  port: Number(env.PORT || 3000),
  host: env.HOST || '127.0.0.1',
  publicUrl,
  botMode: (env.BOT_MODE || (publicUrl.startsWith('https://') ? 'webhook' : 'polling')).toLowerCase(),
  // Секрет для пути вебхука и заголовка X-Telegram-Bot-Api-Secret-Token
  webhookSecret:
    env.WEBHOOK_SECRET ||
    crypto.createHash('sha256').update('wh:' + botToken).digest('hex').slice(0, 40),
  dataDir: path.resolve(ROOT, env.DATA_DIR || 'data'),
  adminLogin: env.ADMIN_LOGIN || 'owner',
  adminPassword: env.ADMIN_PASSWORD || '',
  cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === '1' : publicUrl.startsWith('https://'),
  trustProxy: env.TRUST_PROXY !== '0',
  seedDemo: env.SEED_DEMO !== '0',
  tgApiBase: (env.TG_API_BASE || 'https://api.telegram.org').replace(/\/$/, ''),
  polzaApiKey: (env.POLZA_API_KEY || '').trim(),
  polzaBaseUrl: (env.POLZA_BASE_URL || 'https://api.polza.ai/api/v1').trim().replace(/\/$/, ''),
  polzaModel: (env.POLZA_MODEL || 'openai/gpt-4o-mini').trim(),
  backupKeep: Number(env.BACKUP_KEEP || 14),
  tz: process.env.TZ,
};
