// AI-консультант стоматологии (OpenAI-совместимый API + Tool Calling, технастройки в .env).
import { q, getSettings } from '../db.js';
import { config } from '../config.js';
import { bus, logEvent } from '../bus.js';
import {
  AppError, today, addDays, isYmd, isHm, toMin, humanDate, shortDate,
  int, DAY, HOUR, esc, sleep,
} from '../util.js';
import {
  listServices, getService, listDoctors, getDoctor, availableSlots, availableDates,
} from './catalog.js';
import {
  createBooking, createRequest, upcomingForPatient, historyForPatient,
  patientReschedule, patientCancel,
} from './appointments.js';
import { getPatient } from './patients.js';
import { notifyStaff } from './notify.js';

export function getAiConfig() {
  const s = getSettings();
  // Технические параметры (ключ, URL, модель) задаются строго через .env
  const apiKey = (config.polzaApiKey || '').trim();
  const baseUrl = (config.polzaBaseUrl || 'https://api.polza.ai/api/v1').trim().replace(/\/$/, '');
  const model = (config.polzaModel || 'openai/gpt-4o-mini').trim();
  const enabled = s.ai_enabled !== '0' && Boolean(apiKey);
  return {
    enabled,
    apiKey,
    baseUrl,
    model,
    dailyLimit: Math.max(5, int(s.ai_daily_limit, 40)),
    pauseHours: Math.max(0, Number(s.ai_pause_hours) || 4),
    knowledge: s.ai_knowledge || '',
    systemExtra: s.ai_system_extra || '',
  };
}

export function isAiPausedFor(patient) {
  return Boolean(patient?.ai_paused_until && Number(patient.ai_paused_until) > Date.now());
}

export function setAiPause(patientId, hours = 4) {
  const until = hours > 0 ? Date.now() + hours * HOUR : null;
  q.run('UPDATE patients SET ai_paused_until = ? WHERE id = ?', until, patientId);
  bus.publish('message', { patient_id: patientId, ai_paused_until: until });
  return until;
}

// ---------- Склейка слотов в удобные диапазоны (например: 10:00–12:00, 15:00–16:30) ----------
function groupRanges(times, stepMin = 30) {
  if (!times.length) return [];
  const sorted = [...times].sort((a, b) => toMin(a) - toMin(b));
  const ranges = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    if (toMin(cur) - toMin(prev) <= stepMin) {
      prev = cur;
    } else {
      ranges.push(start === prev ? start : `${start}–${prev}`);
      start = prev = cur;
    }
  }
  ranges.push(start === prev ? start : `${start}–${prev}`);
  return ranges;
}

// ---------- Вызов LLM Chat Completions (с быстрой повторной попыткой при сетевом сбое) ----------
async function callLlm(messages, { tools, maxTokens = 700, temperature = 0.4 } = {}) {
  const cfg = getAiConfig();
  if (!cfg.apiKey) throw new AppError('AI-консультант не настроен на сервере', 400);
  const body = {
    model: cfg.model,
    messages,
    temperature,
    max_tokens: maxTokens,
  };
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(25_000),
      });
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { json = null; }
      if (res.ok && json?.choices?.length) return json;
      if (res.status >= 500 && attempt === 0) {
        await sleep(600);
        continue;
      }
      const msg = json?.error?.message || json?.message || text.slice(0, 200) || `HTTP ${res.status}`;
      throw new AppError(`AI временно недоступен: ${msg}`, 502);
    } catch (e) {
      if (e instanceof AppError) throw e;
      if (attempt === 0) {
        await sleep(600);
        continue;
      }
      throw new AppError(`AI не ответил вовремя: ${e.message}`, 502);
    }
  }
}

// ---------- Инструменты (Tools), доступные AI ----------
const AI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_services',
      description: 'Получить актуальный список услуг стоматологии, цены (от) и длительность в минутах.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_doctors',
      description: 'Получить список активных врачей клиники: ФИО, специализация, стаж, описание и ID их услуг.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_free_slots',
      description: 'Посмотреть реальное свободное время врачей на ближайшие дни для выбранной услуги (и опционально конкретного врача). Возвращает свободные интервалы и конкретные слоты.',
      parameters: {
        type: 'object',
        properties: {
          service_id: { type: 'integer', description: 'ID услуги из list_services' },
          doctor_id: { type: 'integer', description: 'ID врача (0 или не указывать — любой свободный врач)' },
          date_from: { type: 'string', description: 'Начальная дата YYYY-MM-DD (по умолчанию сегодня)' },
          days: { type: 'integer', description: 'Сколько дней проверить (1–14, по умолчанию 5)' },
        },
        required: ['service_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_my_appointments',
      description: 'Посмотреть предстоящие записи пациента и последние завершённые визиты (включая рекомендации врача).',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_appointment',
      description: 'Записать пациента на конкретную свободную дату и время после того, как пациент подтвердил выбор.',
      parameters: {
        type: 'object',
        properties: {
          service_id: { type: 'integer', description: 'ID услуги' },
          doctor_id: { type: 'integer', description: 'ID врача (0 — любой свободный)' },
          date: { type: 'string', description: 'Дата в формате YYYY-MM-DD' },
          time: { type: 'string', description: 'Время начала в формате HH:MM' },
          summary: { type: 'string', description: 'Краткая выжимка для врача и админа (1–2 предложения: жалоба, пожелания, страхи)' },
        },
        required: ['service_id', 'date', 'time'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reschedule_appointment',
      description: 'Перенести существующую запись пациента на новую дату и время.',
      parameters: {
        type: 'object',
        properties: {
          appointment_id: { type: 'integer', description: 'ID записи из get_my_appointments' },
          date: { type: 'string', description: 'Новая дата YYYY-MM-DD' },
          time: { type: 'string', description: 'Новое время HH:MM' },
        },
        required: ['appointment_id', 'date', 'time'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_appointment',
      description: 'Отменить запись пациента по его явной просьбе.',
      parameters: {
        type: 'object',
        properties: {
          appointment_id: { type: 'integer', description: 'ID записи' },
        },
        required: ['appointment_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_urgent_request',
      description: 'Создать заявку на консультацию или экстренную помощь (при острой боли, отёке, температуре, травме или если нет подходящего свободного окна).',
      parameters: {
        type: 'object',
        properties: {
          complaint: { type: 'string', description: 'Описание симптомов или вопроса пациента' },
          preferred: { type: 'string', description: 'Когда пациенту удобно прийти (например: «Срочно сегодня», «Вечером»)' },
          urgent: { type: 'boolean', description: 'true если острая боль, отёк, температура или травма' },
          summary: { type: 'string', description: 'Краткое резюме для администратора' },
        },
        required: ['complaint', 'urgent'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'handoff_to_admin',
      description: 'Передать диалог живому администратору клиники и поставить AI на паузу (если клиент просит человека, злится, требует скидку или вопрос вне компетенции).',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'Причина передачи администратору' },
          summary: { type: 'string', description: 'Краткая выжимка переписки (1–2 предложения)' },
        },
        required: ['reason', 'summary'],
      },
    },
  },
];

function buildSystemPrompt(patient, s, cfg) {
  const nowStr = new Date().toLocaleString('ru-RU', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  // Вшиваем компактный актуальный прайс и врачей прямо в контекст — AI отвечает в 2–3 раза быстрее, без лишних запросов!
  const servicesBrief = listServices({ activeOnly: true })
    .map((x) => `[id=${x.id}] ${x.category}: ${x.name} — от ${x.price_from} ₽ (${x.duration_min} мин)`)
    .join('\n');
  const doctorsBrief = listDoctors({ activeOnly: true })
    .map((d) => `[id=${d.id}] ${d.name} — ${d.specialty || 'стоматолог'}${d.experience_years ? `, стаж ${d.experience_years} лет` : ''}`)
    .join('\n');

  return [
    `Ты — вежливый, спокойный и профессиональный AI-консультант клиники «${s.clinic_name}».`,
    `Текущая дата и время клиники: ${nowStr} (сегодня YYYY-MM-DD: ${today()}).`,
    `Контакты клиники: адрес — ${s.clinic_address}; режим работы — ${s.clinic_hours}; телефон — ${s.clinic_phone}; как добраться — ${s.how_to_get || 'уточнить у администратора'}.`,
    `Пациент: ${patient.name || 'имя пока не указано'}; телефон: ${patient.phone ? 'уже указан' : 'ещё не указан'}; согласие 152-ФЗ: ${patient.consent_at ? 'получено' : 'ещё не получено'}.`,
    '',
    'АКТУАЛЬНЫЕ УСЛУГИ КЛИНИКИ:',
    servicesBrief || '(список услуг пока пуст)',
    '',
    'АКТУАЛЬНЫЕ ВРАЧИ КЛИНИКИ:',
    doctorsBrief || '(список врачей пока пуст)',
    '',
    'ТВОИ ЗАДАЧИ:',
    '1. Дружелюбно консультировать по услугам, ценам, врачам, подготовке к приёму и правилам клиники (используй списки выше, не вызывай лишний раз list_services/list_doctors, если вся информация уже есть).',
    '2. Помогать выбрать подходящего врача по жалобам (мягкий триаж: 1–2 коротких уточняющих вопроса, без допроса).',
    '3. Смотреть РЕАЛЬНОЕ свободное время врачей через инструмент get_free_slots (подставляя id услуги/врача из списков выше) и предлагать клиенту понятные свободные диапазоны (например: «завтра с 10:00 до 12:30 и в 16:00–18:00»).',
    '4. Когда клиент назвал или выбрал конкретное время — сразу вызывай book_appointment. Если телефон/согласие 152-ФЗ ещё не получены, инструмент сам сообщит об этом и бот попросит контакт кнопкой.',
    '5. Помогать переносить/отменять записи и отвечать на вопросы после визита (проверяя get_my_appointments).',
    '',
    'СТРОГИЕ ПРАВИЛА:',
    '• НИКОГДА не ставь точный медицинский диагноз и не назначай лекарства/антибиотики/дозировки. Вместо этого объясняй, почему нужен очный осмотр, и предлагай запись.',
    '• НИКОГДА не выдумывай цены, врачей и свободные слоты — для времени всегда вызывай get_free_slots.',
    '• При «красных флагах» (сильный отёк щеки/десны, температура, сильное кровотечение, выбитый зуб) немедленно вызывай create_urgent_request(urgent=true) и предложи позвонить в клинику.',
    '• Если клиент просит живого администратора, конфликтует или просит нестандартную скидку — вызывай handoff_to_admin.',
    '• Отвечай коротко и по делу (обычно 2–6 предложений), простым языком для Telegram, без громоздких таблиц и Markdown-заголовков ###.',
    cfg.knowledge ? `\nБАЗА ЗНАНИЙ КЛИНИКИ:\n${cfg.knowledge}` : '',
    cfg.systemExtra ? `\nДОПОЛНИТЕЛЬНЫЕ ПРАВИЛА ВЛАДЕЛЬЦА:\n${cfg.systemExtra}` : '',
  ].filter(Boolean).join('\n');
}

// ---------- Выполнение инструментов ----------
async function execTool(name, args, patient, ctx) {
  const s = getSettings();
  const step = Math.max(15, int(s.slot_step, 30));

  if (name === 'list_services') {
    return listServices({ activeOnly: true }).map((x) => ({
      id: x.id, category: x.category, name: x.name, price_from: x.price_from,
      duration_min: x.duration_min, bookable: Boolean(x.bookable), description: x.description,
    }));
  }

  if (name === 'list_doctors') {
    return listDoctors({ activeOnly: true }).map((d) => ({
      id: d.id, name: d.name, specialty: d.specialty, experience_years: d.experience_years,
      bio: d.bio, service_ids: d.service_ids,
    }));
  }

  if (name === 'get_free_slots') {
    const sid = int(args.service_id);
    const did = int(args.doctor_id);
    const srv = getService(sid);
    if (!srv || !srv.active) return { error: 'Услуга с таким ID не найдена. Сначала вызови list_services.' };
    const startDate = isYmd(args.date_from) && args.date_from >= today() ? args.date_from : today();
    const maxDays = Math.min(14, Math.max(1, int(args.days, 5)));
    const daysOut = [];
    const docNames = new Map(listDoctors().map((d) => [d.id, d.name]));

    for (let i = 0; i < maxDays; i++) {
      const dt = addDays(startDate, i);
      const slots = availableSlots(sid, did, dt);
      if (!slots.length) continue;
      // Группируем по врачам, чтобы AI мог красиво предложить диапазоны
      const byDoc = new Map();
      for (const sl of slots) {
        if (!byDoc.has(sl.doctor_id)) byDoc.set(sl.doctor_id, []);
        byDoc.get(sl.doctor_id).push(sl.time);
      }
      const doctors = [];
      for (const [docId, times] of byDoc) {
        doctors.push({
          doctor_id: docId,
          doctor_name: docNames.get(docId) || 'Врач',
          ranges: groupRanges(times, step),
          slots: times,
        });
      }
      daysOut.push({ date: dt, label: humanDate(dt), doctors });

      // Собираем до 6 быстрых кнопок выбора времени прямо под ответом AI
      for (const sl of slots) {
        if (ctx.suggestedSlots.length >= 6) break;
        const key = `${dt}:${sl.time}`;
        if (!ctx.suggestedSlots.some((x) => x.key === key)) {
          ctx.suggestedSlots.push({
            key,
            serviceId: sid,
            doctorId: did || sl.doctor_id,
            date: dt,
            time: sl.time,
            label: `${shortDate(dt)} · ${sl.time}`,
          });
        }
      }
    }
    if (!daysOut.length) {
      const anyDates = availableDates(sid, did);
      return {
        service: srv.name,
        days: [],
        note: anyDates.length
          ? `В указанные дни окон нет. Ближайшая свободная дата: ${anyDates[0]} (${humanDate(anyDates[0])}).`
          : 'На ближайшие 14 дней свободных окон нет — предложи оставить заявку (create_urgent_request).',
      };
    }
    return { service: srv.name, duration_min: srv.duration_min, price_from: srv.price_from, days: daysOut };
  }

  if (name === 'get_my_appointments') {
    const upcoming = upcomingForPatient(patient.id).map((a) => ({
      id: a.id, status: a.status, service: a.service_name, doctor: a.doctor_name,
      date: a.date, time: a.start_time, complaint: a.complaint,
    }));
    const past = historyForPatient(patient.id, 5)
      .filter((a) => a.status === 'completed')
      .map((a) => ({
        date: a.date, service: a.service_name, doctor: a.doctor_name, recommendations: a.recommendations,
      }));
    return { upcoming, past };
  }

  if (name === 'book_appointment') {
    const sid = int(args.service_id);
    const did = int(args.doctor_id);
    const date = String(args.date || '');
    const time = String(args.time || '');
    if (!isYmd(date) || !isHm(time)) return { error: 'Нужны корректные date (YYYY-MM-DD) и time (HH:MM).' };
    const slot = availableSlots(sid, did, date).find((x) => x.time === time);
    if (!slot) {
      return { error: 'Это время уже занято или вне графика. Вызови get_free_slots и предложи другое время.' };
    }
    const aiSummary = String(args.summary || '').trim();
    // Если нет согласия 152-ФЗ или телефона — передаём в бот нативный шаг запроса контакта
    if (!patient.consent_at || !patient.phone) {
      ctx.pendingAction = {
        type: 'booking',
        serviceId: sid,
        doctorId: did || slot.doctor_id,
        date,
        time,
        source: 'ai',
        aiSummary,
      };
      ctx.suggestedSlots = [];
      return {
        need_contact: true,
        missing_consent: !patient.consent_at,
        missing_phone: !patient.phone,
        message: 'Слот свободен и забронирован временно. Скажи пациенту, что сейчас бот попросит подтвердить согласие и номер телефона, после чего запись сразу оформится.',
      };
    }
    try {
      const a = createBooking({
        patientId: patient.id,
        serviceId: sid,
        doctorId: did || slot.doctor_id,
        date,
        time,
        source: 'ai',
        aiSummary,
      });
      ctx.bookedAppointment = a;
      ctx.suggestedSlots = [];
      return {
        booked: true,
        appointment_id: a.id,
        status: a.status,
        service: a.service_name,
        doctor: a.doctor_name,
        date: humanDate(a.date),
        time: a.start_time,
        address: s.clinic_address,
      };
    } catch (e) {
      return { error: e.message };
    }
  }

  if (name === 'reschedule_appointment') {
    try {
      const a = patientReschedule(int(args.appointment_id), patient.id, String(args.date || ''), String(args.time || ''));
      ctx.suggestedSlots = [];
      return { rescheduled: true, appointment_id: a.id, date: humanDate(a.date), time: a.start_time, doctor: a.doctor_name };
    } catch (e) {
      return { error: e.message };
    }
  }

  if (name === 'cancel_appointment') {
    try {
      await patientCancel(int(args.appointment_id), patient.id);
      return { cancelled: true };
    } catch (e) {
      return { error: e.message };
    }
  }

  if (name === 'create_urgent_request') {
    const complaint = String(args.complaint || '').trim();
    const preferred = String(args.preferred || (args.urgent ? 'Срочно сегодня' : 'Любое время'));
    const urgent = Boolean(args.urgent);
    const aiSummary = String(args.summary || '').trim();
    if (!patient.consent_at || !patient.phone) {
      ctx.pendingAction = { type: 'request', complaint, preferred, urgent, source: 'ai', aiSummary };
      return {
        need_contact: true,
        message: 'Заявка подготовлена. Скажи пациенту, что сейчас бот попросит согласие и номер телефона, чтобы администратор мог срочно связаться.',
      };
    }
    const a = createRequest({ patientId: patient.id, complaint, preferred, urgent, source: 'ai', aiSummary });
    return { created: true, request_id: a.id, urgent };
  }

  if (name === 'handoff_to_admin') {
    const cfg = getAiConfig();
    setAiPause(patient.id, cfg.pauseHours || 4);
    ctx.handedOff = true;
    const summary = String(args.summary || args.reason || '').slice(0, 300);
    logEvent('ai_handoff', `👤 Передача администратору (${patient.name || 'пациент'}): ${summary}`, {
      patientId: patient.id, level: 'action',
    });
    await notifyStaff(
      `👤 <b>AI передал диалог администратору</b>\nПациент: ${esc(patient.name || 'Без имени')} ${esc(patient.phone || '')}\nПричина: ${esc(args.reason || '')}\nВыжимка: ${esc(summary)}`,
      { link: `chat/${patient.id}` },
    );
    return { handed_off: true };
  }

  return { error: `Неизвестный инструмент: ${name}` };
}

// ---------- Основная функция ответа AI пациенту ----------
export async function replyWithAi(patient, userText) {
  const cfg = getAiConfig();
  if (!cfg.enabled) return null;
  if (isAiPausedFor(patient)) return null;

  // Защита бюджета: дневной лимит сообщений AI на одного пациента
  const usedToday = q.val(
    'SELECT COUNT(*) FROM ai_logs WHERE patient_id = ? AND created_at > ?',
    patient.id,
    Date.now() - DAY,
  );
  if (usedToday >= cfg.dailyLimit) {
    setAiPause(patient.id, 4);
    return {
      text: 'Чтобы не упустить детали, я подключил живого администратора клиники — он ответит вам в этом чате в ближайшее время.',
      suggestedSlots: [],
      pendingAction: null,
      handedOff: true,
    };
  }

  const s = getSettings();
  // Загружаем последние 14 сообщений диалога (без самого свежего, которое только что пришло — передадим в конце)
  const history = q.all(
    `SELECT direction, text, author FROM (
       SELECT id, direction, text, author FROM messages WHERE patient_id = ? ORDER BY id DESC LIMIT 15
     ) ORDER BY id`,
    patient.id,
  );

  const messages = [{ role: 'system', content: buildSystemPrompt(patient, s, cfg) }];
  for (const m of history) {
    if (!m.text) continue;
    messages.push({ role: m.direction === 'in' ? 'user' : 'assistant', content: m.text });
  }
  // Убедимся, что последнее сообщение пациента точно в конце
  const lastHist = history.at(-1);
  if (!lastHist || lastHist.direction !== 'in' || lastHist.text !== userText) {
    messages.push({ role: 'user', content: userText });
  }

  const ctx = {
    suggestedSlots: [],
    pendingAction: null,
    bookedAppointment: null,
    handedOff: false,
  };
  const toolsUsed = [];
  let promptTokens = 0;
  let completionTokens = 0;

  let finalText = '';
  for (let step = 0; step < 5; step++) {
    const resp = await callLlm(messages, { tools: AI_TOOLS });
    promptTokens += resp.usage?.prompt_tokens || 0;
    completionTokens += resp.usage?.completion_tokens || 0;

    const msg = resp.choices[0].message;
    const calls = msg.tool_calls || [];
    if (!calls.length) {
      finalText = (msg.content || '').trim();
      break;
    }

    messages.push({ role: 'assistant', content: msg.content || null, tool_calls: calls });
    for (const tc of calls) {
      const fnName = tc.function?.name;
      let fnArgs = {};
      try { fnArgs = JSON.parse(tc.function?.arguments || '{}'); } catch {}
      toolsUsed.push(fnName);
      const result = await execTool(fnName, fnArgs, patient, ctx);
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(result),
      });
    }
  }

  if (!finalText) {
    finalText = 'Я уточнил информацию. Подскажите, какое время или услуга вас интересуют — или нажмите «Позвать администратора».';
  }

  // Логируем использование токенов и сохраняем ответ AI в общую историю чата
  const now = Date.now();
  q.run(
    'INSERT INTO ai_logs(patient_id, model, prompt_tokens, completion_tokens, tools_used, created_at) VALUES (?,?,?,?,?,?)',
    patient.id, cfg.model, promptTokens, completionTokens, [...new Set(toolsUsed)].join(','), now,
  );
  const msgId = q.insert(
    `INSERT INTO messages(patient_id, direction, text, author, created_at) VALUES (?,?,?,?,?)`,
    patient.id, 'out', finalText, 'AI-консультант', now,
  );
  // Сбрасываем unread (AI уже ответил), кроме случаев когда AI передал диалог администратору
  if (!ctx.handedOff) {
    q.run('UPDATE patients SET unread = 0, last_message_at = ? WHERE id = ?', now, patient.id);
  } else {
    q.run('UPDATE patients SET last_message_at = ? WHERE id = ?', now, patient.id);
  }
  bus.publish('message', { patient_id: patient.id, id: msgId });

  return {
    text: finalText,
    suggestedSlots: ctx.suggestedSlots,
    pendingAction: ctx.pendingAction,
    bookedAppointment: ctx.bookedAppointment,
    handedOff: ctx.handedOff,
  };
}

// ---------- Черновик ответа для администратора в чате ----------
export async function draftAdminReply(patientId) {
  const cfg = getAiConfig();
  if (!cfg.apiKey) throw new AppError('AI-консультант не настроен на сервере');
  const patient = getPatient(patientId);
  if (!patient) throw new AppError('Пациент не найден', 404);
  const s = getSettings();
  const history = q.all(
    `SELECT direction, text, author FROM (
       SELECT id, direction, text, author FROM messages WHERE patient_id = ? ORDER BY id DESC LIMIT 10
     ) ORDER BY id`,
    patientId,
  );
  const transcript = history.map((m) => `${m.direction === 'in' ? 'Пациент' : (m.author || 'Клиника')}: ${m.text}`).join('\n');
  const prompt = [
    `Ты помогаешь администратору стоматологии «${s.clinic_name}» написать вежливый, короткий и эмпатичный ответ пациенту в Telegram.`,
    `Адрес: ${s.clinic_address}, телефон: ${s.clinic_phone}.`,
    cfg.knowledge ? `База знаний:\n${cfg.knowledge}` : '',
    `Напиши ТОЛЬКО готовый текст ответа от лица клиники (2–4 предложения, без кавычек и пояснений).`,
  ].filter(Boolean).join('\n');

  const resp = await callLlm(
    [
      { role: 'system', content: prompt },
      { role: 'user', content: `Переписка с пациентом ${patient.name || ''}:\n${transcript || '(переписка пуста — поприветствуйте пациента)'}` },
    ],
    { maxTokens: 300, temperature: 0.5 },
  );
  return (resp.choices[0]?.message?.content || '').trim();
}

// ---------- Проверка подключения и статистика ----------
export async function testAiConnection() {
  const cfg = getAiConfig();
  if (!cfg.apiKey) throw new AppError('AI-консультант не настроен на сервере');
  const resp = await callLlm(
    [{ role: 'user', content: 'Ответь одним словом: Готов' }],
    { maxTokens: 20, temperature: 0 },
  );
  return {
    ok: true,
    reply: (resp.choices[0]?.message?.content || '').trim(),
  };
}

export function aiStats() {
  const since = Date.now() - 30 * DAY;
  const agg = q.get(
    `SELECT COUNT(*) replies, COUNT(DISTINCT patient_id) patients
     FROM ai_logs WHERE created_at >= ?`,
    since,
  );
  const bookings = q.val(`SELECT COUNT(*) FROM appointments WHERE source = 'ai' AND created_at >= ?`, since);
  return {
    enabled: getAiConfig().enabled,
    replies_30d: agg.replies || 0,
    patients_30d: agg.patients || 0,
    bookings_30d: bookings || 0,
  };
}
