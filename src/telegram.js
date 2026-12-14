// Минимальный клиент Telegram Bot API на fetch (без библиотек).
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { sleep } from './util.js';

export class TgError extends Error {
  constructor(method, data) {
    super(`Telegram ${method}: ${data?.description || 'ошибка'}`);
    this.code = data?.error_code;
    this.retryAfter = data?.parameters?.retry_after;
  }
  get blocked() {
    return this.code === 403;
  }
}

export const tgEnabled = () => Boolean(config.botToken);
const apiUrl = (method) => `${config.tgApiBase}/bot${config.botToken}/${method}`;

export async function tg(method, params = {}, { retries = 2, timeoutMs = 10_000 } = {}) {
  if (!tgEnabled()) throw new TgError(method, { description: 'BOT_TOKEN не задан' });
  for (let attempt = 0; ; attempt++) {
    let data;
    try {
      const res = await fetch(apiUrl(method), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
      data = await res.json();
    } catch (e) {
      if (attempt < retries) {
        await sleep(500 * (attempt + 1));
        continue;
      }
      throw new TgError(method, { description: e.message });
    }
    if (data.ok) return data.result;
    if (data.error_code === 429 && attempt < retries) {
      await sleep(((data.parameters?.retry_after || 1) + 0.5) * 1000);
      continue;
    }
    throw new TgError(method, data);
  }
}

// Отправка локального файла (фото врача) через multipart
export async function tgUpload(method, field, filePath, params = {}) {
  if (!tgEnabled()) throw new TgError(method, { description: 'BOT_TOKEN не задан' });
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  const buf = fs.readFileSync(filePath);
  form.append(field, new Blob([buf]), path.basename(filePath));
  const res = await fetch(apiUrl(method), { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
  const data = await res.json();
  if (!data.ok) throw new TgError(method, data);
  return data.result;
}

export async function tgFileStream(fileId) {
  const file = await tg('getFile', { file_id: fileId });
  const res = await fetch(`${config.tgApiBase}/file/bot${config.botToken}/${file.file_path}`);
  if (!res.ok) throw new Error('Файл недоступен');
  return res;
}

// --- удобные обёртки ---
export const send = (chatId, text, extra = {}) =>
  tg('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });

export const edit = (chatId, messageId, text, extra = {}) =>
  tg('editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...extra,
  }).catch((e) => {
    if (!/message is not modified/.test(e.message)) throw e;
  });

export const answer = (callbackId, text = '', alert = false) =>
  tg('answerCallbackQuery', { callback_query_id: callbackId, text, show_alert: alert }).catch(() => {});

export const ikb = (rows) => ({ reply_markup: { inline_keyboard: rows.filter((r) => r && r.length) } });
export const btn = (text, data) => ({ text, callback_data: data });
export const urlBtn = (text, url) => ({ text, url });
