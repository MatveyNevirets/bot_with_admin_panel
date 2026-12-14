// Начальное наполнение базы: учётная запись владельца + данные «Клиника ортодонта Майоровой» (vk.com/orthodontmayorova).
import { q, tx, saveSettings } from './db.js';
import { config } from './config.js';
import { ensureOwnerAccount } from './services/auth.js';
import { today, addDays, localTs, DAY, HOUR } from './util.js';

export function bootstrapData() {
  const createdOwner = ensureOwnerAccount();
  if (createdOwner) {
    console.log('======================================================');
    console.log(`[auth] Создан владелец админ-панели:`);
    console.log(`       Логин:  ${createdOwner.login}`);
    console.log(`       Пароль: ${createdOwner.password}`);
    if (createdOwner.generated) {
      console.log('       (Сгенерирован автоматически — смените в настройках или через npm run set-password)');
    }
    console.log('======================================================');
  }

  if (!config.seedDemo) return;
  const hasDoctors = q.val('SELECT COUNT(*) FROM doctors');
  if (hasDoctors > 0) return;

  seedClinicData();
}

export function seedClinicData() {
  console.log('[seed] Заполняю каталог и демо-данные Клиники ортодонта Майоровой (Ярославль)...');

  const chiefSched = JSON.stringify({
    0: { from: '10:00', to: '18:00', break_from: '14:00', break_to: '15:00' },
    1: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    2: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    3: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    4: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    5: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    6: { from: '10:00', to: '18:00' },
  });
  const orthoSurgSched = JSON.stringify({
    1: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    3: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    5: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    6: { from: '10:00', to: '18:00' },
  });
  const implSched = JSON.stringify({
    0: { from: '10:00', to: '18:00' },
    2: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    4: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    6: { from: '10:00', to: '18:00' },
  });
  const hygSched = JSON.stringify({
    0: { from: '10:00', to: '18:00' },
    1: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    2: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    4: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    5: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
  });
  const kidsSched = JSON.stringify({
    0: { from: '10:00', to: '18:00' },
    2: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    3: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    5: { from: '10:00', to: '19:00', break_from: '14:00', break_to: '15:00' },
    6: { from: '10:00', to: '18:00' },
  });

  tx(() => {
    saveSettings({
      clinic_name: 'Клиника ортодонта Майоровой',
      clinic_phone: '+7 (920) 109-10-00',
      clinic_address: 'г. Ярославль, ЖК «Волга Парк», ул. Академика Колмогорова, д. 26',
      clinic_hours: 'Ежедневно: 10:00–19:00 (по предварительной записи)',
      how_to_get: 'Фрунзенский район, ЖК «Волга Парк», вход со стороны «Локомотива».',
      welcome_text:
        'Здравствуйте! Я помощник «Клиники ортодонта Майоровой» в Ярославле (ЖК «Волга Парк»).\n\nПодберу врача для взрослых и детей, покажу свободные окна, запишу на консультацию или плановую активацию и напомню о визите 👇',
      ai_knowledge:
        '• Центр ортодонтической и эстетической стоматологии под руководством главного врача Любови Ивановны Майоровой (стаж 19 лет), г. Ярославль, ул. Академика Колмогорова, д. 26 (ЖК «Волга Парк», вход со стороны «Локомотива»).\n' +
        '• Принимаем взрослых и детей: ортодонтия (брекет-системы, элайнеры, детские аппараты, 3D-сканирование), терапия, детская стоматология, профгигиена с обучением уходу, хирургия, имплантация и ортопедия.\n' +
        '• Ориентиры цен: первичная консультация стоматолога/ортодонта — от 1 000 ₽, 3D-сканирование и диагностика — от 3 000 ₽, профгигиена — от 6 500 ₽ (детская 6–14 лет — от 5 500 ₽), лечение кариеса — от 7 500 ₽, удаление — от 8 000 ₽, каппа от бруксизма — 6 000 ₽, полный курс брекетов/элайнеров рассчитывается индивидуально на консультации (возможна поэтапная оплата).\n' +
        '• Режим работы: ежедневно 10:00–19:00 по предварительной записи. Телефон: +7 (920) 109-10-00.',
    });

    // Реальные врачи Клиники ортодонта Майоровой (Ярославль)
    const d1 = q.insert(
      `INSERT INTO doctors(name, specialty, experience_years, bio, photo, schedule, active, sort) VALUES (?,?,?,?,?,?,1,1)`,
      'Майорова Любовь Ивановна',
      'Главный врач · стоматолог-ортодонт, детский ортодонт',
      19,
      'Руководитель клиники. Исправление прикуса у взрослых и детей на брекет-системах и элайнерах, цифровая 3D-диагностика, сложные клинические случаи.',
      '/uploads/doc_mayorova.jpg',
      chiefSched,
    );
    const d2 = q.insert(
      `INSERT INTO doctors(name, specialty, experience_years, bio, photo, schedule, active, sort) VALUES (?,?,?,?,?,?,1,2)`,
      'Бурмистров Владимир Анатольевич',
      'Стоматолог-ортопед, хирург',
      20,
      'Комплексное протезирование, эстетическая ортопедия, подготовка к ортодонтическому и хирургическому лечению.',
      '',
      orthoSurgSched,
    );
    const d3 = q.insert(
      `INSERT INTO doctors(name, specialty, experience_years, bio, photo, schedule, active, sort) VALUES (?,?,?,?,?,?,1,3)`,
      'Лебедев Дмитрий Эдуардович',
      'Стоматолог-хирург, имплантолог, детский хирург',
      8,
      'Атравматичное удаление зубов любой сложности (в т.ч. зубов мудрости), дентальная имплантация, бережная детская хирургия.',
      '',
      implSched,
    );
    const d4 = q.insert(
      `INSERT INTO doctors(name, specialty, experience_years, bio, photo, schedule, active, sort) VALUES (?,?,?,?,?,?,1,4)`,
      'Апанаскевич Анастасия Викторовна',
      'Стоматолог-терапевт, гигиенист',
      10,
      'Профессиональная гигиена полости рта с обучением уходу, профилактика и бережное лечение кариеса (в т.ч. у пациентов с брекетами).',
      '',
      hygSched,
    );
    const d5 = q.insert(
      `INSERT INTO doctors(name, specialty, experience_years, bio, photo, schedule, active, sort) VALUES (?,?,?,?,?,?,1,5)`,
      'Мамедова Полина Сергеевна',
      'Детский стоматолог, стоматолог-терапевт',
      3,
      'Бережное лечение и адаптация детей, профилактика кариеса, детская профгигиена и терапевтический приём.',
      '',
      kidsSched,
    );

    // Реальные услуги и цены (taplink.cc/may_orth, 2ГИС, Dikidi)
    const services = [
      ['Диагностика и консультация', 'Первичная консультация ортодонта / стоматолога', 'Осмотр, разбор ситуации, предварительный план лечения и ответы на вопросы.', 1000, 30, 6, 1, [d1, d2, d3, d4, d5]],
      ['Диагностика и консультация', '3D-сканирование и ортодонтическая диагностика', 'Цифровой скан челюстей, фотопротокол и расчёт точного плана лечения.', 3000, 60, 0, 2, [d1]],
      ['Ортодонтия (прикус)', 'Плановая активация / коррекция брекет-системы', 'Регулярный ортодонтический приём, замена дуг и контроль динамики.', 7500, 30, 1, 3, [d1]],
      ['Ортодонтия (прикус)', 'Изготовление индивидуального элайнера / каппы', 'Цифровое моделирование и изготовление каппы/элайнера.', 6000, 45, 1, 4, [d1]],
      ['Ортодонтия (прикус)', 'Каппа от бруксизма', 'Защитная индивидуальная каппа для сна и разгрузки сустава.', 6000, 30, 6, 5, [d1, d2]],
      ['Ортодонтия (прикус)', 'Снятие ортодонтического аппарата / ретейнер', 'Аккуратное снятие аппаратуры и фиксация результата.', 3000, 45, 6, 6, [d1]],
      ['Ортодонтия (прикус)', 'Фиксация брекет-системы (этап лечения)', 'Начало ортодонтического лечения на современных брекетах (полный курс от 450 000 ₽, поэтапная оплата).', 45000, 90, 1, 7, [d1]],
      ['Ортодонтия (прикус)', 'Старт лечения на элайнерах (этап лечения)', 'Прозрачные каппы по 3D-плану (полный курс от 450 000 ₽, поэтапная оплата).', 55000, 60, 1, 8, [d1]],
      ['Гигиена и профилактика', 'Профессиональная гигиена + обучение уходу', 'Комплексная чистка, полировка и подбор средств домашнего ухода.', 6500, 60, 6, 9, [d4, d5]],
      ['Гигиена и профилактика', 'Детская профгигиена (6–14 лет)', 'Бережное снятие налёта и обучение правильной чистке в игровой форме.', 5500, 45, 6, 10, [d5, d4]],
      ['Терапия и детская', 'Лечение кариеса', 'Бережное лечение с анестезией и эстетической реставрацией.', 7500, 60, 6, 11, [d4, d5]],
      ['Терапия и детская', 'Детское лечение зубов', 'Адаптационный приём и комфортное лечение молочных и постоянных зубов.', 5500, 45, 6, 12, [d5]],
      ['Хирургия, имплантация и ортопедия', 'Удаление зуба (в т.ч. зуба мудрости)', 'Атравматичное удаление и подготовка к ортодонтическому лечению.', 8000, 45, 0, 13, [d3, d2]],
      ['Хирургия, имплантация и ортопедия', 'Имплантация зуба', 'Надёжное восстановление утраченного зуба с 3D-планированием.', 35000, 60, 6, 14, [d3]],
      ['Хирургия, имплантация и ортопедия', 'Протезирование / керамическая коронка', 'Функциональное и эстетическое восстановление зуба.', 28000, 60, 6, 15, [d2]],
    ];

    const sIds = [];
    for (const [cat, name, desc, price, dur, rec, sort, docs] of services) {
      const sid = q.insert(
        `INSERT INTO services(category, name, description, price_from, duration_min, recall_months, bookable, active, sort)
         VALUES (?,?,?,?,?,?,1,1,?)`,
        cat, name, desc, price, dur, rec, sort,
      );
      sIds.push(sid);
      for (const did of docs) q.run('INSERT OR IGNORE INTO doctor_services VALUES (?,?)', did, sid);
    }

    // Демо-пациенты и записи (~1.15 млн ₽ за 30 дней, средний чек ~19 500 ₽, от 1 000 ₽)
    const now = Date.now();
    const t0 = today();
    const t1 = addDays(t0, 1);

    const p1 = q.insert(
      `INSERT INTO patients(name, phone, consent_at, tags, note, source, last_visit_at, last_message_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      'Ксения Лебедева', '+79201234501', now - 25 * DAY, 'Элайнеры,Волга Парк', 'Проходит ортодонтическое лечение у Любови Ивановны', 'ai', now - 1 * DAY, now - 20 * 60_000, now - 50 * DAY,
    );
    const p2 = q.insert(
      `INSERT INTO patients(name, phone, consent_at, tags, note, source, last_visit_at, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      'Артём Никитин', '+79105550102', now - 3 * DAY, 'Острая боль,Брекеты', 'Отклеился замочек брекета / колет дуга', 'ai', null, now - 3 * DAY,
    );
    const p3 = q.insert(
      `INSERT INTO patients(name, phone, consent_at, tags, note, source, last_visit_at, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      'Светлана Крылова', '+79057770203', now - 195 * DAY, 'Детская,Гигиена', 'Дочка 9 лет, пора на плановую детскую гигиену и осмотр прикуса', 'bot', now - 188 * DAY, now - 205 * DAY,
    );
    const p4 = q.insert(
      `INSERT INTO patients(name, phone, consent_at, tags, note, source, last_visit_at, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      'Дмитрий Фёдоров', '+79208880304', now - 14 * DAY, 'Имплантация,Ортопедия', 'Удаление 8-ки перед ортодонтией', 'bot', now - 4 * DAY, now - 20 * DAY,
    );
    const p5 = q.insert(
      `INSERT INTO patients(name, phone, consent_at, tags, note, source, last_visit_at, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      'Полина Ермакова', '+79154440505', now - 10 * DAY, 'Брекеты', 'Записалась на 3D-сканирование к Майоровой Л.И.', 'ai', now - 6 * DAY, now - 14 * DAY,
    );

    const done1 = q.insert(
      `INSERT INTO appointments(patient_id, doctor_id, service_id, kind, status, date, start_time, end_time, starts_at, source, amount, recommendations, recall_months, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p1, d1, sIds[2], 'booking', 'completed', addDays(t0, -1), '11:00', '11:30', localTs(addDays(t0, -1), '11:00'), 'bot', 7500,
      'Носить эластики по схеме 20 часов в сутки, следующий контрольный визит через 4 недели.', 1, now - 4 * DAY, now - 1 * DAY,
    );
    const done2 = q.insert(
      `INSERT INTO appointments(patient_id, doctor_id, service_id, kind, status, date, start_time, end_time, starts_at, source, amount, recall_months, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p4, d3, sIds[12], 'booking', 'completed', addDays(t0, -2), '12:00', '12:45', localTs(addDays(t0, -2), '12:00'), 'bot', 8000, 6, now - 6 * DAY, now - 2 * DAY,
    );

    const demoHistory = [
      [1, p5, d1, 6, '15:00', 'ai', 45000],
      [1, p3, d5, 9, '17:00', 'bot', 5500],
      [2, p1, d4, 8, '10:30', 'ai', 6500],
      [2, p5, d1, 0, '16:00', 'ai', 1000],
      [3, p4, d2, 14, '11:00', 'bot', 28000],
      [3, p3, d4, 10, '14:30', 'bot', 7500],
      [4, p1, d1, 7, '11:00', 'ai', 55000],
      [4, p5, d5, 11, '16:00', 'bot', 5500],
      [5, p4, d3, 13, '11:00', 'bot', 35000],
      [5, p3, d4, 8, '15:00', 'bot', 6500],
      [6, p1, d1, 2, '11:00', 'ai', 7500],
      [6, p5, d1, 1, '15:30', 'ai', 3000],
      [7, p3, d1, 4, '11:00', 'bot', 6000],
      [7, p4, d2, 14, '15:00', 'bot', 28000],
      [8, p1, d1, 6, '11:30', 'ai', 45000],
      [8, p5, d4, 10, '17:00', 'bot', 7500],
      [9, p3, d3, 12, '13:00', 'bot', 8000],
      [9, p4, d1, 2, '15:00', 'ai', 7500],
      [10, p1, d1, 7, '11:00', 'ai', 55000],
      [10, p5, d5, 9, '16:00', 'bot', 5500],
      [11, p3, d2, 14, '11:00', 'bot', 28000],
      [11, p4, d4, 8, '14:30', 'bot', 6500],
      [12, p1, d1, 3, '11:00', 'ai', 6000],
      [12, p5, d3, 13, '15:00', 'bot', 35000],
      [13, p3, d1, 2, '12:00', 'ai', 7500],
      [13, p4, d4, 10, '16:30', 'bot', 7500],
      [14, p1, d1, 6, '11:00', 'bot', 45000],
      [14, p5, d5, 11, '15:00', 'ai', 5500],
      [15, p3, d1, 1, '11:00', 'ai', 3000],
      [15, p4, d3, 12, '14:00', 'bot', 8000],
      [16, p1, d1, 7, '11:00', 'ai', 55000],
      [16, p5, d4, 8, '16:00', 'bot', 6500],
      [17, p3, d2, 14, '11:00', 'bot', 28000],
      [17, p4, d1, 0, '15:00', 'ai', 1000],
      [18, p1, d1, 2, '15:00', 'bot', 7500],
      [18, p5, d5, 9, '11:00', 'ai', 5500],
      [19, p3, d3, 13, '11:00', 'bot', 35000],
      [19, p4, d4, 10, '16:00', 'bot', 7500],
      [20, p1, d1, 6, '12:00', 'ai', 45000],
      [20, p5, d1, 4, '17:00', 'bot', 6000],
      [21, p3, d2, 14, '11:00', 'bot', 28000],
      [21, p4, d4, 8, '15:00', 'ai', 6500],
      [22, p1, d1, 7, '15:00', 'ai', 55000],
      [22, p5, d5, 11, '11:00', 'bot', 5500],
      [23, p3, d1, 2, '12:00', 'bot', 7500],
      [23, p4, d3, 12, '16:00', 'ai', 8000],
      [24, p1, d1, 6, '11:00', 'ai', 45000],
      [24, p5, d4, 10, '14:30', 'bot', 7500],
      [25, p3, d3, 13, '15:00', 'bot', 35000],
      [25, p4, d1, 1, '11:00', 'ai', 3000],
      [26, p1, d2, 14, '11:00', 'bot', 28000],
      [26, p5, d4, 8, '16:00', 'ai', 6500],
      [27, p3, d5, 9, '14:00', 'bot', 5500],
      [27, p4, d1, 2, '11:00', 'ai', 7500],
      [28, p1, d1, 6, '11:00', 'bot', 45000],
      [28, p5, d4, 10, '15:30', 'ai', 7500],
    ];
    for (const [ago, pid, did, sIdx, tm, src, amt] of demoHistory) {
      const dt = addDays(t0, -ago);
      const endH = String(Number(tm.slice(0, 2)) + 1).padStart(2, '0') + tm.slice(2);
      q.insert(
        `INSERT INTO appointments(patient_id, doctor_id, service_id, kind, status, date, start_time, end_time, starts_at, source, amount, recall_months, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        pid, did, sIds[sIdx], 'booking', 'completed', dt, tm, endH, localTs(dt, tm), src, amt, 6, now - (ago + 2) * DAY, now - ago * DAY,
      );
    }

    // Расписание на сегодня
    q.insert(
      `INSERT INTO appointments(patient_id, doctor_id, service_id, kind, status, date, start_time, end_time, starts_at, source, patient_confirmed_at, ai_summary, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p1, d1, sIds[2], 'booking', 'confirmed', t0, '11:00', '11:30', localTs(t0, '11:00'), 'ai', now - 10 * HOUR,
      'Плановая коррекция элайнеров у Любови Ивановны, пациентка подтвердила визит в боте.', now - 2 * DAY, now - 10 * HOUR,
    );
    q.insert(
      `INSERT INTO appointments(patient_id, doctor_id, service_id, kind, status, date, start_time, end_time, starts_at, source, patient_confirmed_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p4, d4, sIds[8], 'booking', 'confirmed', t0, '12:30', '13:30', localTs(t0, '12:30'), 'bot', now - 8 * HOUR, now - 2 * DAY, now - 8 * HOUR,
    );
    q.insert(
      `INSERT INTO appointments(patient_id, doctor_id, service_id, kind, status, date, start_time, end_time, starts_at, source, ai_summary, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p5, d1, sIds[1], 'booking', 'new', t0, '15:00', '16:00', localTs(t0, '15:00'), 'ai',
      'Хочет исправить прикус на элайнерах, записалась на 3D-сканирование и консультацию к Майоровой Л.И.', now - 60 * 60_000, now - 60 * 60_000,
    );
    q.insert(
      `INSERT INTO appointments(patient_id, doctor_id, service_id, kind, status, date, start_time, end_time, starts_at, source, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      p3, d5, sIds[9], 'booking', 'new', t1, '11:00', '11:45', localTs(t1, '11:00'), 'bot', now - 2 * HOUR, now - 2 * HOUR,
    );

    // Срочная заявка (ортодонтическая экстренная — колет дуга / отклеился брекет)
    q.insert(
      `INSERT INTO appointments(patient_id, kind, status, complaint, preferred, urgent, source, ai_summary, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      p2, 'request', 'new',
      'Вчера вечером отклеился крайний брекет и дуга колет щёку. Можно заскочить сегодня подклеить или подрезать дугу?',
      'Срочно сегодня', 1, 'ai',
      'Ортодонтический срочный случай: отклеился замочек брекета, дуга травмирует слизистую. Нужно короткое окно на 15–20 мин сегодня.',
      now - 15 * 60_000, now - 15 * 60_000,
    );

    // Чат с AI
    q.insert(
      `INSERT INTO messages(patient_id, direction, text, author, created_at) VALUES (?,?,?,?,?)`,
      p1, 'in', 'Добрый день! Хочу записаться к Любови Ивановне Майоровой на консультацию по элайнерам и 3D-сканирование. Подскажите цену и ближайшие окна?', '', now - 22 * 60_000,
    );
    q.insert(
      `INSERT INTO messages(patient_id, direction, text, author, created_at) VALUES (?,?,?,?,?)`,
      p1, 'out', 'Здравствуйте, Ксения! Первичная консультация ортодонта стоит от 1 000 ₽, а 3D-сканирование и диагностика — от 3 000 ₽. На сегодня у Любови Ивановны есть окна 11:00–12:30 и 15:00–17:00. Какое время вам закрепить?', 'AI-консультант', now - 21 * 60_000,
    );
    q.insert(
      `INSERT INTO messages(patient_id, direction, text, author, created_at) VALUES (?,?,?,?,?)`,
      p1, 'in', 'Давайте сегодня в 11:00! А откуда именно вход в ЖК «Волга Парк»?', '', now - 20 * 60_000,
    );
    q.insert(
      `INSERT INTO messages(patient_id, direction, text, author, created_at) VALUES (?,?,?,?,?)`,
      p1, 'out', 'Записал вас на сегодня в 11:00 к Майоровой Любови Ивановне! Адрес: ул. Академика Колмогорова, д. 26 — вход со стороны «Локомотива». За 2 часа до приёма напомню вам.', 'AI-консультант', now - 19 * 60_000,
    );

    // Отзывы: 5★ и 1 открытый 3★
    q.insert(
      `INSERT INTO reviews(appointment_id, patient_id, doctor_id, rating, comment, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
      done1, p1, d1, 5, 'Любовь Ивановна — потрясающий ортодонт! Всё объясняет до мелочей, на 3D-скане сразу показали будущую улыбку.', 'resolved', now - 1 * DAY + 3 * HOUR, now - 1 * DAY + 3 * HOUR,
    );
    q.insert(
      `INSERT INTO reviews(appointment_id, patient_id, doctor_id, rating, comment, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
      done2, p4, d3, 3, 'Удаление прошло легко и без боли, но в группе ВК долго не отвечали вечером на вопрос о записи.', 'new', now - 3 * DAY, now - 3 * DAY,
    );

    // Плановый реколл
    q.insert(
      `INSERT INTO recalls(patient_id, service_id, due_at, status, created_at) VALUES (?,?,?,?,?)`,
      p3, sIds[9], now + 2 * DAY, 'pending', now - 10 * DAY,
    );

    // Живая лента событий
    q.insert(
      `INSERT INTO events(type, level, title, patient_id, created_at) VALUES (?,?,?,?,?)`,
      'request_new', 'alert', '🔥 Срочная заявка: Артём Никитин — «Отклеился брекет, дуга колет щёку»', p2, now - 15 * 60_000,
    );
    q.insert(
      `INSERT INTO events(type, level, title, patient_id, created_at) VALUES (?,?,?,?,?)`,
      'booking_new', 'action', '🤖 AI записал: Полина Ермакова — 3D-сканирование, сегодня 15:00', p5, now - 60 * 60_000,
    );
    q.insert(
      `INSERT INTO events(type, level, title, patient_id, created_at) VALUES (?,?,?,?,?)`,
      'review_negative', 'alert', '🚨 Негативная оценка 3★ от Дмитрий Фёдоров (врач: Лебедев Дмитрий Эдуардович)', p4, now - 3 * DAY,
    );
  });
}
