// Usage: npm run reset-password -- <username>
// Prints a temporary password for a friend who forgot theirs, and logs them out everywhere.
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../src/auth.js';
import { openDb } from '../src/db.js';

const username = process.argv[2];
if (!username) {
  console.error('Usage: npm run reset-password -- <username>');
  process.exit(1);
}
const db = openDb(process.env.DB_PATH ?? fileURLToPath(new URL('../data/game.db', import.meta.url)));
const user = db.prepare('SELECT id, username FROM users WHERE username = ?').get(username);
if (!user) {
  console.error(`No user called ${username}.`);
  process.exit(1);
}
const password = randomBytes(6).toString('base64url');
db.prepare('UPDATE users SET password = ? WHERE id = ?').run(await hashPassword(password), user.id);
db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
console.log(`New password for ${user.username}: ${password}`);
