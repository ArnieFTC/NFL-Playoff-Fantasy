import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { GameError } from './game.js';

const scryptAsync = promisify(scrypt);
const SESSION_DAYS = 90;
const MAX_FAILURES = 10;
const FAILURE_WINDOW = 10 * 60_000;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

async function passwordMatches(password, stored) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  return timingSafeEqual(key, await scryptAsync(password, salt, 64));
}

export function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw new GameError('Passwords need at least 8 characters.');
  }
}

export async function signUp(db, username, password) {
  const name = String(username ?? '').trim();
  if (!/^[\w.-]{2,20}$/.test(name)) {
    throw new GameError('Usernames need 2 to 20 letters, numbers, dots, dashes or underscores.');
  }
  checkPassword(password);
  const hash = await hashPassword(password);
  const { changes, lastInsertRowid } = db.prepare(
    'INSERT INTO users (username, password, created) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(name, hash, Date.now());
  if (!changes) throw new GameError('That username is taken.', 409);
  return Number(lastInsertRowid);
}

const failures = new Map(); // username -> { count, since }

export async function logIn(db, username, password) {
  const name = String(username ?? '').trim();
  const key = name.toLowerCase();
  const now = Date.now();
  for (const [k, f] of failures) if (now - f.since > FAILURE_WINDOW) failures.delete(k);
  const record = failures.get(key) ?? { count: 0, since: now };
  if (record.count >= MAX_FAILURES) {
    throw new GameError('Too many wrong passwords. Try again in 10 minutes.', 429);
  }
  // Count the attempt before the slow hash so parallel guesses can't slip past the limit.
  record.count++;
  failures.set(key, record);
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(name);
  if (!user || !(await passwordMatches(String(password ?? ''), user.password))) {
    throw new GameError('Wrong username or password.', 401);
  }
  failures.delete(key);
  return user.id;
}

const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const maxAge = SESSION_DAYS * 24 * 60 * 60;

export function startSession(db, userId, secure) {
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hashToken(token), userId, Date.now() + maxAge * 1000);
  return cookie(token, maxAge, secure);
}

const cookie = (value, age, secure) =>
  `session=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${secure ? '; Secure' : ''}`;

const readToken = (req) => /(?:^|;\s*)session=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];

export function endSession(db, req, secure) {
  const token = readToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  return cookie('', 0, secure);
}

export function currentUser(db, req) {
  const token = readToken(req);
  if (!token) return null;
  return db.prepare(`SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires > ?`).get(hashToken(token), Date.now()) ?? null;
}
