// Горячий бэкап SQLite (безопасен при работающем боте) + ротация старых копий.
import fs from 'node:fs';
import path from 'node:path';
import { backup } from 'node:sqlite';
import { config } from '../src/config.js';
import { db } from '../src/db.js';
import { pad } from '../src/util.js';

const dir = path.join(config.dataDir, 'backups');
fs.mkdirSync(dir, { recursive: true });

const d = new Date();
const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`;
const target = path.join(dir, `app-${stamp}.db`);

await backup(db, target);
const sizeKb = Math.round(fs.statSync(target).size / 1024);
console.log(`[backup] Сохранено: ${target} (${sizeKb} КБ)`);

// Оставляем последние BACKUP_KEEP копий
const files = fs
  .readdirSync(dir)
  .filter((f) => f.startsWith('app-') && f.endsWith('.db'))
  .sort()
  .reverse();

for (const old of files.slice(config.backupKeep)) {
  fs.unlinkSync(path.join(dir, old));
  console.log(`[backup] Удалена старая копия: ${old}`);
}

db.close();
