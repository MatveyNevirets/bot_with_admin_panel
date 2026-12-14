// Общие утилиты: даты, телефоны, экранирование.

export class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;

export const pad = (n) => String(n).padStart(2, '0');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const toMin = (t) => {
  const [h, m] = String(t).split(':').map(Number);
  return h * 60 + (m || 0);
};
export const fromMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseYmd = (s) => {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, m - 1, d);
};
export const today = () => ymd(new Date());
export const addDays = (s, n) => {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
export const localTs = (date, time) => {
  const d = parseYmd(date);
  const [h, mi] = String(time).split(':').map(Number);
  d.setHours(h, mi || 0, 0, 0);
  return d.getTime();
};
export const nowMin = () => {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
};
export const addMonths = (ts, m) => {
  const d = new Date(ts);
  d.setMonth(d.getMonth() + Number(m));
  return d.getTime();
};

export const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
export const isHm = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
// '20261210' <-> '2026-12-10' (компактно для callback_data)
export const packDate = (s) => s.replace(/-/g, '');
export const unpackDate = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
export const packTime = (t) => t.replace(':', '');
export const unpackTime = (s) => `${s.slice(0, 2)}:${s.slice(2, 4)}`;

const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

export const humanDate = (s) => {
  const d = parseYmd(s);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${WD[d.getDay()]}`;
};
export const shortDate = (s) => {
  const d = parseYmd(s);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}, ${WD[d.getDay()]}`;
};
export const dateWithYear = (s) => {
  const d = parseYmd(s);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};

export function normPhone(input) {
  let d = String(input || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10) d = '7' + d;
  if (d.length < 10 || d.length > 15) return null;
  return '+' + d;
}
export function fmtPhone(p) {
  if (!p) return '';
  const m = String(p).match(/^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/);
  return m ? `+7 ${m[1]} ${m[2]}-${m[3]}-${m[4]}` : p;
}

// Экранирование для Telegram parse_mode=HTML
export const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const stripHtml = (s) =>
  String(s ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

export const fill = (tpl, vars) =>
  String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));

export const money = (n) => new Intl.NumberFormat('ru-RU').format(Number(n) || 0) + ' ₽';

export function inQuietHours(from, to) {
  const h = new Date().getHours();
  from = Number(from);
  to = Number(to);
  if (from === to) return false;
  return from > to ? h >= from || h < to : h >= from && h < to;
}

export const normTags = (s) =>
  [...new Set(String(s || '').split(',').map((t) => t.trim()).filter(Boolean))].join(',');

export const int = (v, def = 0) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
};
