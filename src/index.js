// Точка входа: один процесс поднимает БД, веб-админку, Telegram-бота и планировщик.
import dns from 'node:dns';
// Устраняет периодические подвисания Node fetch на IPv6 при работе с Telegram API и внешними сервисами
dns.setDefaultResultOrder('ipv4first');

import { config } from './config.js';
import { db } from './db.js';
import { bootstrapData } from './seed.js';
import { createServer, fetchBotInfo } from './server.js';
import { startBot, stopBot } from './bot.js';
import { startScheduler, stopScheduler } from './services/scheduler.js';

bootstrapData();

const server = createServer();

server.listen(config.port, config.host, async () => {
  const addr = server.address();
  const port = typeof addr === 'object' ? addr.port : config.port;
  console.log(`[app] Админ-панель: http://${config.host}:${port}/admin/`);
  console.log(`[app] Часовой пояс: ${config.tz} | Память: ${Math.round(process.memoryUsage().rss / 1024 / 1024)} МБ`);
  await fetchBotInfo();
  await startBot();
  startScheduler();
});

function shutdown(sig) {
  console.log(`\n[app] Получен ${sig}, завершаю работу...`);
  stopBot();
  stopScheduler();
  server.close(() => {
    try { db.close(); } catch {}
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 4000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
