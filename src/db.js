// SQLite через встроенный модуль node:sqlite (Node 22.13+). Без внешних зависимостей.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const DB_PATH = path.join(config.dataDir, 'app.db');

export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
`);

// --- маленькие помощники ---
const cache = new Map();
const stmt = (sql) => {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
};
const plain = (row) => (row ? { ...row } : row);
export const q = {
  get: (sql, ...p) => plain(stmt(sql).get(...p)),
  all: (sql, ...p) => stmt(sql).all(...p).map(plain),
  run: (sql, ...p) => stmt(sql).run(...p),
  insert: (sql, ...p) => Number(stmt(sql).run(...p).lastInsertRowid),
  val: (sql, ...p) => {
    const r = stmt(sql).get(...p);
    return r ? Object.values(r)[0] : undefined;
  },
};

let txDepth = 0;
export function tx(fn) {
  if (txDepth > 0) return fn();
  txDepth++;
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    txDepth--;
  }
}

// --- схема ---
const MIGRATIONS = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');

  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    login TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('owner','admin')),
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE doctors (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    specialty TEXT NOT NULL DEFAULT '',
    experience_years INTEGER NOT NULL DEFAULT 0,
    bio TEXT NOT NULL DEFAULT '',
    photo TEXT NOT NULL DEFAULT '',
    photo_file_id TEXT NOT NULL DEFAULT '',
    schedule TEXT NOT NULL DEFAULT '{}',
    active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE services (
    id INTEGER PRIMARY KEY,
    category TEXT NOT NULL DEFAULT 'Прочее',
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price_from INTEGER NOT NULL DEFAULT 0,
    duration_min INTEGER NOT NULL DEFAULT 30,
    recall_months INTEGER NOT NULL DEFAULT 0,
    bookable INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE doctor_services (
    doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
    service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    PRIMARY KEY (doctor_id, service_id)
  );

  CREATE TABLE time_off (
    id INTEGER PRIMARY KEY,
    doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
    date_from TEXT NOT NULL,
    date_to TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE blocks (
    id INTEGER PRIMARY KEY,
    doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_blocks_date ON blocks(date, doctor_id);

  CREATE TABLE patients (
    id INTEGER PRIMARY KEY,
    tg_id INTEGER UNIQUE,
    tg_username TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    birth_date TEXT NOT NULL DEFAULT '',
    consent_at INTEGER,
    tags TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'bot',
    bot_blocked INTEGER NOT NULL DEFAULT 0,
    unread INTEGER NOT NULL DEFAULT 0,
    last_message_at INTEGER,
    last_visit_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_patients_phone ON patients(phone);

  CREATE TABLE appointments (
    id INTEGER PRIMARY KEY,
    patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    doctor_id INTEGER REFERENCES doctors(id) ON DELETE SET NULL,
    service_id INTEGER REFERENCES services(id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'booking' CHECK (kind IN ('booking','request')),
    status TEXT NOT NULL DEFAULT 'new'
      CHECK (status IN ('new','confirmed','completed','cancelled','no_show')),
    date TEXT,
    start_time TEXT,
    end_time TEXT,
    starts_at INTEGER,
    complaint TEXT NOT NULL DEFAULT '',
    photo_file_id TEXT NOT NULL DEFAULT '',
    preferred TEXT NOT NULL DEFAULT '',
    urgent INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'bot',
    patient_confirmed_at INTEGER,
    remind24_at INTEGER,
    remind2_at INTEGER,
    amount INTEGER,
    recommendations TEXT NOT NULL DEFAULT '',
    recall_months INTEGER,
    review_due_at INTEGER,
    review_sent_at INTEGER,
    cancel_reason TEXT NOT NULL DEFAULT '',
    cancelled_by TEXT NOT NULL DEFAULT '',
    admin_note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_appt_date ON appointments(date, doctor_id);
  CREATE INDEX idx_appt_status ON appointments(status);
  CREATE INDEX idx_appt_patient ON appointments(patient_id);
  CREATE INDEX idx_appt_starts ON appointments(starts_at);

  CREATE TABLE reviews (
    id INTEGER PRIMARY KEY,
    appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
    patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    doctor_id INTEGER REFERENCES doctors(id) ON DELETE SET NULL,
    rating INTEGER NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_progress','resolved')),
    resolution TEXT NOT NULL DEFAULT '',
    public_clicked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_reviews_created ON reviews(created_at);

  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK (direction IN ('in','out')),
    text TEXT NOT NULL DEFAULT '',
    photo_file_id TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_messages_patient ON messages(patient_id, id);

  CREATE TABLE recalls (
    id INTEGER PRIMARY KEY,
    patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
    service_id INTEGER REFERENCES services(id) ON DELETE SET NULL,
    due_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','booked','cancelled')),
    sent_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_recalls_due ON recalls(status, due_at);

  CREATE TABLE broadcasts (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    segment TEXT NOT NULL DEFAULT '{}',
    button TEXT NOT NULL DEFAULT 'book',
    status TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','done','cancelled')),
    total INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    clicks INTEGER NOT NULL DEFAULT 0,
    bookings INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  );

  CREATE TABLE broadcast_recipients (
    broadcast_id INTEGER NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
    patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
    clicked_at INTEGER,
    PRIMARY KEY (broadcast_id, patient_id)
  );

  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'info',
    title TEXT NOT NULL,
    patient_id INTEGER,
    appointment_id INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_events_created ON events(created_at);

  CREATE TABLE bot_state (
    tg_id INTEGER PRIMARY KEY,
    state TEXT NOT NULL DEFAULT '',
    data TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
  );
  `,
  `
  ALTER TABLE patients ADD COLUMN ai_paused_until INTEGER;
  ALTER TABLE appointments ADD COLUMN ai_summary TEXT NOT NULL DEFAULT '';

  CREATE TABLE ai_logs (
    id INTEGER PRIMARY KEY,
    patient_id INTEGER REFERENCES patients(id) ON DELETE SET NULL,
    model TEXT NOT NULL DEFAULT '',
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    tools_used TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_ai_logs_patient ON ai_logs(patient_id, created_at);
  CREATE INDEX idx_ai_logs_created ON ai_logs(created_at);
  `,
];

function migrate() {
  const v = Number(db.prepare('PRAGMA user_version').get().user_version);
  for (let i = v; i < MIGRATIONS.length; i++) {
    tx(() => {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    });
    console.log(`[db] миграция ${i + 1} применена`);
  }
}
migrate();

// --- настройки клиники ---
export const SETTINGS_DEFAULTS = {
  clinic_name: 'Стоматология «Улыбка»',
  clinic_phone: '+7 900 000-00-00',
  clinic_address: 'г. Москва, ул. Примерная, 1',
  clinic_hours: 'Пн–Пт 9:00–20:00, Сб 10:00–16:00, Вс — выходной',
  how_to_get: 'Вход со двора, 2 этаж. Бесплатная парковка у здания.',
  latitude: '',
  longitude: '',
  map_yandex: '',
  map_2gis: '',
  review_yandex: '',
  review_2gis: '',
  review_prodoctorov: '',
  privacy_url: '',
  welcome_text:
    'Здравствуйте! Я помощник {clinic}.\n\nЗапишу на приём за минуту, напомню о визите и подскажу цены. Выберите, что нужно 👇',
  slot_step: '30',
  booking_days_ahead: '14',
  booking_min_lead_min: '120',
  auto_confirm: '0',
  remind_24h: '1',
  remind_2h: '1',
  review_enabled: '1',
  review_delay_hours: '3',
  recall_enabled: '1',
  recall_default_months: '6',
  quiet_from: '21',
  quiet_to: '9',
  notify_tg_ids: '',
  owner_link_token: '',
  text_confirmed:
    '✅ Запись подтверждена!\n\n{service}\n👨‍⚕️ {doctor}\n📅 {date} в {time}\n📍 {address}\n\nНапомню накануне.',
  text_remind24:
    '🔔 Напоминаем: завтра, {date} в {time}, у вас приём.\n👨‍⚕️ {doctor}\n🦷 {service}\n📍 {address}\n\nВы придёте?',
  text_remind2:
    '⏰ Через 2 часа, в {time}, ждём вас на приём к врачу: {doctor}.\n📍 {address}',
  text_review: 'Спасибо, что были у нас сегодня, {name}! Как прошёл визит? Оцените от 1 до 5 — это займёт секунду.',
  text_review_good:
    'Спасибо за высокую оценку! 💙 Нам будет очень приятно, если вы поделитесь впечатлением на картах — это помогает другим пациентам выбрать клинику.',
  text_review_bad:
    'Нам очень жаль, что визит оставил неприятное впечатление. Напишите, пожалуйста, что пошло не так — руководитель клиники лично разберётся и свяжется с вами.',
  text_recall:
    '{name}, здравствуйте! С вашего последнего визита прошло {months} мес. Самое время для планового осмотра и профгигиены — так проблемы находятся на ранней стадии, а лечение получается проще и дешевле. Записать вас?',
  text_after_visit: '',
  ai_enabled: '1',
  ai_daily_limit: '40',
  ai_pause_hours: '4',
  ai_knowledge:
    '• Анестезия: используем современную компьютерную и инфильтрационную анестезию — лечение проходит без боли.\n' +
    '• Рассрочка: доступна беспроцентная рассрочка на имплантацию, брекеты и элайнеры от 3 до 12 месяцев.\n' +
    '• Налоговый вычет: выдаём полный пакет документов для возврата 13% НДФЛ.\n' +
    '• Гарантия: на пломбы и терапию — от 1 года, на имплантаты — пожизненная гарантия производителя.\n' +
    '• Подготовка к приёму: достаточно почистить зубы; если есть свежий снимок КТ, возьмите с собой или пришлите сюда.\n' +
    '• Острая боль: стараемся принять день в день, в ближайшем свободном окне.',
  ai_system_extra: '',
};

const settingsCache = new Map();
export function getSettings() {
  if (!settingsCache.size) {
    for (const [k, v] of Object.entries(SETTINGS_DEFAULTS)) settingsCache.set(k, v);
    for (const r of q.all('SELECT key, value FROM settings')) settingsCache.set(r.key, r.value);
  }
  return Object.fromEntries(settingsCache);
}
export const setting = (key) => getSettings()[key] ?? '';
export function saveSettings(obj) {
  tx(() => {
    for (const [k, v] of Object.entries(obj)) {
      if (!(k in SETTINGS_DEFAULTS)) continue;
      q.run(
        'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        k,
        String(v ?? ''),
      );
    }
  });
  settingsCache.clear();
}
