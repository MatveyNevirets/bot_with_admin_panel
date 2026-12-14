// Интеграционный тест: поднимает локальный макет Telegram Bot API и реальное приложение.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dental-smoke-'));
const tgCalls = [];

// 1. Локальный макет Telegram Bot API
const mockTg = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const method = req.url.split('/').pop();
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    tgCalls.push({ method, body });
    let result = true;
    if (method === 'getMe') result = { id: 999, is_bot: true, first_name: 'DentalTestBot', username: 'dental_test_bot' };
    if (method === 'sendMessage' || method === 'editMessageText') result = { message_id: tgCalls.length, chat: { id: body.chat_id } };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result }));
  });
});

// 2. Локальный макет Polza.ai (OpenAI-совместимый API с Tool Calling)
let lastAiSlot = null;
const mockPolza = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    const msgs = body.messages || [];
    const last = msgs.at(-1);
    const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
    let message = { role: 'assistant', content: 'Готов' };

    if (!hasTools) {
      const txt = last?.content || '';
      message.content = txt.includes('Переписка')
        ? 'Здравствуйте! Будем рады помочь, парковка находится во дворе клиники и бесплатна для пациентов.'
        : 'Готов';
    } else if (last?.role === 'user' && /чистк|окна/i.test(last.content)) {
      message = {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'tc_srv', type: 'function', function: { name: 'list_services', arguments: '{}' } }],
      };
    } else if (last?.role === 'tool' && last.tool_call_id === 'tc_srv') {
      const services = JSON.parse(last.content);
      const sid = services[0].id;
      message = {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'tc_slots', type: 'function', function: { name: 'get_free_slots', arguments: JSON.stringify({ service_id: sid, days: 5 }) } }],
      };
    } else if (last?.role === 'tool' && last.tool_call_id === 'tc_slots') {
      const data = JSON.parse(last.content);
      const firstDay = data.days[0];
      const firstDoc = firstDay.doctors[0];
      lastAiSlot = { service_id: 1, doctor_id: firstDoc.doctor_id, date: firstDay.date, time: firstDoc.slots[0] };
      message.content = `У врача ${firstDoc.doctor_name} (${firstDay.label}) есть свободные окна: ${firstDoc.ranges.join(', ')}. Выберите удобное время!`;
    } else if (last?.role === 'user' && /запишите/i.test(last.content) && lastAiSlot) {
      message = {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'tc_book',
          type: 'function',
          function: {
            name: 'book_appointment',
            arguments: JSON.stringify({ ...lastAiSlot, summary: 'Пациент выбрал профгигиену через AI-консультанта.' }),
          },
        }],
      };
    } else if (last?.role === 'tool' && last.tool_call_id === 'tc_book') {
      const r = JSON.parse(last.content);
      message.content = r.booked
        ? `Готово! Вы записаны на ${r.service} (${r.date} в ${r.time}, врач ${r.doctor}).`
        : `Почти готово: ${r.message || r.error}`;
    } else {
      message.content = 'Рад помочь! Расскажите, какая услуга или время вам удобны.';
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-mock',
      choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 45 },
    }));
  });
});

await new Promise((r) => mockTg.listen(0, '127.0.0.1', r));
await new Promise((r) => mockPolza.listen(0, '127.0.0.1', r));
const tgPort = mockTg.address().port;
const polzaPort = mockPolza.address().port;

const appPort = 39123;
const whSecret = 'test_webhook_secret_123';
const base = `http://127.0.0.1:${appPort}`;

const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(appPort),
    HOST: '127.0.0.1',
    DATA_DIR: tmpDir,
    BOT_TOKEN: '12345:TEST_TOKEN',
    BOT_MODE: 'webhook',
    PUBLIC_URL: 'https://test.example.local',
    WEBHOOK_SECRET: whSecret,
    TG_API_BASE: `http://127.0.0.1:${tgPort}`,
    POLZA_API_KEY: 'polza_test_key_123',
    POLZA_BASE_URL: `http://127.0.0.1:${polzaPort}`,
    POLZA_MODEL: 'openai/gpt-4o-mini',
    ADMIN_LOGIN: 'owner',
    ADMIN_PASSWORD: 'testpassword123',
    SEED_DEMO: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let logs = '';
child.stdout.on('data', (d) => (logs += d.toString()));
child.stderr.on('data', (d) => (logs += d.toString()));

async function waitReady() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.ok) return r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Сервер не стартовал:\n' + logs);
}

async function req(p, { method = 'GET', body, cookie = '' } = {}) {
  const headers = { 'X-Requested-With': 'fetch' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${base}${p}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

let updateSeq = 1;
async function sendUpdate(update, expectChat = null) {
  const before = tgCalls.filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && (!expectChat || c.body.chat_id === expectChat)).length;
  const r = await fetch(`${base}/webhook/${whSecret}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': whSecret },
    body: JSON.stringify({ update_id: updateSeq++, ...update }),
  });
  assert.equal(r.status, 200);
  for (let i = 0; i < 40; i++) {
    const now = tgCalls.filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && (!expectChat || c.body.chat_id === expectChat)).length;
    if (now > before) return;
    await new Promise((res) => setTimeout(res, 25));
  }
}

function lastMsgTo(chatId) {
  return [...tgCalls].reverse().find((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && c.body.chat_id === chatId);
}

try {
  const health = await waitReady();
  assert.equal(health.ok, true);
  assert.equal(health.bot_enabled, true);
  console.log(`✓ Сервер запущен (RAM: ${health.mem_mb} МБ)`);

  // Статика админки
  for (const f of ['/admin/', '/admin/styles.css', '/admin/api.js', '/admin/views.js', '/admin/app.js']) {
    const r = await fetch(`${base}${f}`);
    assert.equal(r.status, 200, `Файл ${f} должен отдаваться 200`);
  }
  console.log('✓ Статика админ-панели отдаётся корректно');

  // Логин владельца
  const loginRes = await req('/api/auth/login', { method: 'POST', body: { login: 'owner', password: 'testpassword123' } });
  assert.equal(loginRes.status, 200);
  const ownerCookie = loginRes.headers.get('set-cookie').split(';')[0];
  console.log('✓ Вход владельца и HttpOnly-сессия работают');

  // Привязка Telegram владельца через /link
  const linkToken = (await req('/api/settings/link-token', { method: 'POST', body: {}, cookie: ownerCookie })).json;
  assert.ok(linkToken.token);
  const STAFF_TG = 777001;
  await sendUpdate({ message: { message_id: 1, from: { id: STAFF_TG, first_name: 'Владелец' }, chat: { id: STAFF_TG, type: 'private' }, text: linkToken.command } });
  assert.match(lastMsgTo(STAFF_TG).body.text, /привязан/);
  console.log('✓ Привязка Telegram владельца через /link работает');

  // Пациент: полный цикл записи через кнопки бота
  const PT_TG = 555001;
  const ptFrom = { id: PT_TG, first_name: 'Мария', last_name: 'Тестовая', username: 'maria_test' };
  const msg = (text, extra = {}) => sendUpdate({ message: { message_id: updateSeq + 10, from: ptFrom, chat: { id: PT_TG, type: 'private' }, text, ...extra } });
  const cb = (data) => sendUpdate({ callback_query: { id: 'cb_' + updateSeq, from: ptFrom, message: { message_id: 50, chat: { id: PT_TG, type: 'private' } }, data } });

  await msg('/start');
  assert.match(lastMsgTo(PT_TG).body.text, /Майоровой/);

  await cb('m:book');
  const catBtn = lastMsgTo(PT_TG).body.reply_markup.inline_keyboard[0][0].callback_data;
  await cb(catBtn);
  const srvBtn = lastMsgTo(PT_TG).body.reply_markup.inline_keyboard[0][0].callback_data;
  await cb(srvBtn);
  // Выбор врача (или сразу даты, если 1 врач)
  let nextBtn = lastMsgTo(PT_TG).body.reply_markup.inline_keyboard[0][0].callback_data;
  if (nextBtn.startsWith('bk:d:')) {
    await cb(nextBtn);
    nextBtn = lastMsgTo(PT_TG).body.reply_markup.inline_keyboard[0][0].callback_data;
  }
  assert.ok(nextBtn.startsWith('bk:dt:'), `Ожидался выбор даты, получили: ${nextBtn}`);
  await cb(nextBtn);
  const timeBtn = lastMsgTo(PT_TG).body.reply_markup.inline_keyboard[0][0].callback_data;
  assert.ok(timeBtn.startsWith('bk:tm:'), `Ожидался выбор времени, получили: ${timeBtn}`);
  await cb(timeBtn);

  // Согласие 152-ФЗ
  assert.match(lastMsgTo(PT_TG).body.text, /152-ФЗ/);
  await cb('cs:ok');
  // Передача телефона
  await msg('', { contact: { phone_number: '+79991112233', first_name: 'Мария' } });
  assert.match(lastMsgTo(PT_TG).body.text, /Заявка на запись принята|Вы записаны/);
  assert.match(lastMsgTo(STAFF_TG).body.text, /Новая запись/);

  // Проверяем запись в API админки
  const apptsList = (await req('/api/appointments?search=Мария', { cookie: ownerCookie })).json;
  assert.equal(apptsList.length, 1);
  const apptId = apptsList[0].id;
  console.log(`✓ Бот → Админка: пациент записался (#${apptId}), владелец уведомлён`);

  // Заявка «Болит зуб»
  await cb('m:pain');
  await cb('rq:u:1');
  await msg('Болит нижний зуб слева');
  await cb('rq:p:0');
  assert.match(lastMsgTo(PT_TG).body.text, /Срочная заявка передана/);
  assert.match(lastMsgTo(STAFF_TG).body.text, /Срочная заявка/);
  console.log('✓ Сценарий «Острая боль» создаёт срочную заявку и шлёт алерт');

  // Подтверждение из админки → уведомление пациенту в бот
  const confRes = await req(`/api/appointments/${apptId}/confirm`, { method: 'POST', body: {}, cookie: ownerCookie });
  assert.equal(confRes.status, 200);
  assert.equal(confRes.json.status, 'confirmed');
  assert.match(lastMsgTo(PT_TG).body.text, /подтверждена/i);
  console.log('✓ Админка → Бот: подтверждение записи доставлено пациенту');

  // Пациент подтверждает явку по кнопке
  await cb(`ap:ok:${apptId}`);
  const afterOk = (await req(`/api/appointments/${apptId}`, { cookie: ownerCookie })).json;
  assert.ok(afterOk.patient_confirmed_at);
  console.log('✓ Анти-неявка: подтверждение визита пациентом отражено в админке');

  // Завершение визита с суммой и рекомендациями
  const compRes = await req(`/api/appointments/${apptId}/complete`, {
    method: 'POST',
    body: { amount: 7500, recall_months: 6, recommendations: 'Не пить кофе 24 часа.' },
    cookie: ownerCookie,
  });
  assert.equal(compRes.status, 200);
  assert.match(lastMsgTo(PT_TG).body.text, /Не пить кофе 24 часа/);
  const recalls = (await req('/api/recalls?status=pending', { cookie: ownerCookie })).json;
  assert.ok(recalls.some((r) => r.patient_id === afterOk.patient_id));
  console.log('✓ Завершение визита: рекомендации отправлены, реколл создан');

  // Перехват негативной оценки (2★ + комментарий)
  await cb(`rv:${apptId}:2`);
  assert.match(lastMsgTo(STAFF_TG).body.text, /Негативная оценка: 2★/);
  await msg('Долго ждала в коридоре');
  const openNeg = (await req('/api/reviews?filter=open', { cookie: ownerCookie })).json;
  assert.ok(openNeg.rows.some((r) => r.appointment_id === apptId && r.comment.includes('Долго ждала')));
  console.log('✓ Перехват негатива (2★): красный алерт владельцу + запись в Репутацию');

  // AI-консультант (Polza.ai): тест подключения, просмотр реальных слотов и автозапись
  const aiPing = await req('/api/settings/test-ai', { method: 'POST', body: {}, cookie: ownerCookie });
  assert.equal(aiPing.status, 200);
  assert.equal(aiPing.json.reply, 'Готов');

  await msg('Привет, хочу на чистку зубов, какие окна есть?');
  const aiSlotMsg = lastMsgTo(PT_TG);
  assert.match(aiSlotMsg.body.text, /свободные окна/i);
  const quickButtons = aiSlotMsg.body.reply_markup?.inline_keyboard?.flat() || [];
  assert.ok(quickButtons.some((b) => b.callback_data?.startsWith('bk:tm:')), 'Под ответом AI должны быть быстрые кнопки слотов');

  await msg('Отлично, запишите меня на первое время!');
  assert.match(lastMsgTo(PT_TG).body.text, /Вы записаны/i);
  const aiAppts = (await req('/api/appointments?search=Мария', { cookie: ownerCookie })).json;
  const aiBooked = aiAppts.find((a) => a.source === 'ai');
  assert.ok(aiBooked, 'Запись, созданная AI, должна сохраниться с source=ai');
  assert.match(aiBooked.ai_summary, /профгигиену/i);
  console.log(`✓ AI-консультант (Polza.ai): показал реальные окна и сам записал (#${aiBooked.id})`);

  // Черновик ответа AI в чате админки + ручной ответ ставит AI на паузу
  const draftRes = await req(`/api/conversations/${afterOk.patient_id}/ai-draft`, { method: 'POST', body: {}, cookie: ownerCookie });
  assert.equal(draftRes.status, 200);
  assert.match(draftRes.json.text, /парковка/i);

  const replyRes = await req(`/api/conversations/${afterOk.patient_id}/messages`, {
    method: 'POST',
    body: { text: 'Парковка во дворе бесплатно!' },
    cookie: ownerCookie,
  });
  assert.equal(replyRes.status, 201);
  assert.match(lastMsgTo(PT_TG).body.text, /Парковка во дворе бесплатно/);
  const convsAfter = (await req('/api/conversations', { cookie: ownerCookie })).json;
  const ptConvAfter = convsAfter.find((c) => c.id === afterOk.patient_id);
  assert.ok(ptConvAfter.ai_paused_until > Date.now(), 'После ответа админа AI должен встать на паузу');

  // После паузы свободное сообщение пациента идёт напрямую админу (увеличивает unread)
  await msg('Подскажите, где у вас парковка?');
  const convs = (await req('/api/conversations', { cookie: ownerCookie })).json;
  const ptConv = convs.find((c) => c.id === afterOk.patient_id);
  assert.ok(ptConv && ptConv.unread >= 1);
  console.log('✓ Двусторонний чат, черновик AI и авто-пауза AI после ответа админа работают');

  // Проверка разделения ролей (Владелец vs Администратор)
  const mkAdmin = await req('/api/users', {
    method: 'POST',
    body: { name: 'Ресепшен', login: 'recept', password: 'receptpassword', role: 'admin' },
    cookie: ownerCookie,
  });
  assert.equal(mkAdmin.status, 201);
  const admLogin = await req('/api/auth/login', { method: 'POST', body: { login: 'recept', password: 'receptpassword' } });
  const admCookie = admLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await req('/api/schedule', { cookie: admCookie })).status, 200);
  assert.equal((await req('/api/dashboard', { cookie: admCookie })).status, 403);
  assert.equal((await req('/api/reviews', { cookie: admCookie })).status, 403);
  assert.equal((await req('/api/settings', { cookie: admCookie })).status, 403);
  assert.equal((await req('/api/users', { cookie: admCookie })).status, 403);
  console.log('✓ Разделение ролей (owner / admin) защищено');

  // Горячий бэкап SQLite
  const bkp = await fetch(`${base}/api/backup`, { headers: { Cookie: ownerCookie } });
  assert.equal(bkp.status, 200);
  const buf = Buffer.from(await bkp.arrayBuffer());
  assert.equal(buf.subarray(0, 15).toString('utf8'), 'SQLite format 3');
  console.log(`✓ Горячий бэкап SQLite скачивается (${Math.round(buf.length / 1024)} КБ)`);

  console.log('\n🎉 ВСЕ ТЕСТЫ ПРОЙДЕНЫ УСПЕШНО!');
} catch (err) {
  console.error('\n❌ ТЕСТ УПАЛ:', err);
  console.error('--- Логи сервера ---\n' + logs);
  process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
  mockTg.close();
  mockPolza.close();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
