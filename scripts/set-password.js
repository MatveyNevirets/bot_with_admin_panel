// Смена пароля пользователя из консоли: node scripts/set-password.js [login] [newPassword]
import { resetPasswordByLogin } from '../src/services/auth.js';
import { db } from '../src/db.js';

const [, , login = 'owner', newPassword] = process.argv;

if (!newPassword) {
  console.log('Использование: npm run set-password -- <логин> <новый_пароль>');
  console.log('Пример:        npm run set-password -- owner MyStrongPass2026');
  process.exit(1);
}

try {
  const user = resetPasswordByLogin(login, newPassword);
  console.log(`✅ Пароль для «${user.login}» (${user.role}) обновлён. Все старые сессии сброшены.`);
} catch (e) {
  console.error(`❌ ${e.message}`);
  process.exit(1);
} finally {
  db.close();
}
