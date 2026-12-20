/**
 * EasyTex account administration CLI (runs on the account server host).
 *
 * IMPORTANT: stop the account service before mutating the data file so the
 * running process cannot overwrite your change from memory:
 *   pm2 stop eastex-account
 *   DATA_FILE=/var/www/eastex-account/data/accounts.json node admin.mjs list
 *   NEW_PASSWORD='NewPass2026' DATA_FILE=... node admin.mjs reset-password alice
 *   DATA_FILE=... node admin.mjs disable alice
 *   DATA_FILE=... node admin.mjs enable alice
 *   DATA_FILE=... node admin.mjs delete alice
 *   pm2 start eastex-account
 *
 * "node admin.mjs list" is read-only and safe while the service is running.
 */
import fs from 'node:fs';
import path from 'node:path';
import { validateAccountPassword } from '../../shared/accountContracts';
import { hashPassword, writeDbAtomic, type AccountDb, type StoredUser } from './remoteServer';

function dataFileFromEnv(): string {
  return path.resolve(process.env.DATA_FILE || '/var/www/eastex-account/data/accounts.json');
}

function load(dataFile: string): AccountDb {
  if (!fs.existsSync(dataFile)) return { version: 1, users: [], sessions: [], emailCodes: [] };
  const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8')) as AccountDb;
  if (!parsed || !Array.isArray(parsed.users) || !Array.isArray(parsed.sessions)) throw new Error('Unsupported account data file');
  return { version: 1, users: parsed.users, sessions: parsed.sessions, emailCodes: Array.isArray(parsed.emailCodes) ? parsed.emailCodes : [] };
}

function findUser(db: AccountDb, username: string): StoredUser | undefined {
  const key = username.trim().toLowerCase();
  return db.users.find((u) => (u.usernameKey || u.username).toLowerCase() === key);
}

export function adminList(dataFile: string): string {
  const db = load(dataFile);
  if (!db.users.length) return '(no accounts)';
  const now = new Date().toISOString();
  return db.users
    .map((u) => {
      const sessions = db.sessions.filter((s) => s.userId === u.id && s.expiresAt > now).length;
      return [u.username, u.displayName, 'created=' + u.createdAt.slice(0, 10), 'disabled=' + (u.disabled === true), 'sessions=' + sessions].join(' | ');
    })
    .join('\n');
}

export function adminResetPassword(dataFile: string, username: string, newPassword: string): string {
  const db = load(dataFile);
  const user = findUser(db, username);
  if (!user) throw new Error('Account not found: ' + username);
  const v = validateAccountPassword(newPassword, user.username);
  if (v.error === 'invalid-password') throw new Error('New password must be 8–72 characters with no spaces.');
  if (v.error === 'weak-password') throw new Error('New password must contain letters and digits and not include the username or a common weak password.');
  user.passwordHash = hashPassword(v.value);
  user.updatedAt = new Date().toISOString();
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((s) => s.userId !== user.id);
  if (user.email) db.emailCodes = db.emailCodes.filter((c) => c.email !== user.email);
  writeDbAtomic(dataFile, db);
  return 'Password reset for ' + user.username + '; revoked ' + (before - db.sessions.length) + ' session(s).';
}

export function adminSetDisabled(dataFile: string, username: string, disabled: boolean): string {
  const db = load(dataFile);
  const user = findUser(db, username);
  if (!user) throw new Error('Account not found: ' + username);
  user.disabled = disabled;
  user.updatedAt = new Date().toISOString();
  if (disabled) db.sessions = db.sessions.filter((s) => s.userId !== user.id);
  writeDbAtomic(dataFile, db);
  return user.username + ' is now ' + (disabled ? 'disabled' : 'enabled') + '.';
}

export function adminDelete(dataFile: string, username: string): string {
  const db = load(dataFile);
  const user = findUser(db, username);
  if (!user) throw new Error('Account not found: ' + username);
  db.users = db.users.filter((u) => u.id !== user.id);
  db.sessions = db.sessions.filter((s) => s.userId !== user.id);
  if (user.email) db.emailCodes = db.emailCodes.filter((c) => c.email !== user.email);
  writeDbAtomic(dataFile, db);
  return 'Deleted account ' + user.username + ' and all of its sessions.';
}

function main(): void {
  const args = process.argv.slice(2);
  const command = args[0] || 'list';
  const dataFile = dataFileFromEnv();
  if (command === 'list') {
    console.log(adminList(dataFile));
    return;
  }
  if (command === 'reset-password') {
    const username = args[1];
    const password = process.env.NEW_PASSWORD || args[2] || '';
    if (!username || !password) throw new Error('Usage: NEW_PASSWORD=... node admin.mjs reset-password <username>');
    console.log(adminResetPassword(dataFile, username, password));
    return;
  }
  if (command === 'disable' || command === 'enable') {
    const username = args[1];
    if (!username) throw new Error('Usage: node admin.mjs ' + command + ' <username>');
    console.log(adminSetDisabled(dataFile, username, command === 'disable'));
    return;
  }
  if (command === 'delete') {
    const username = args[1];
    if (!username) throw new Error('Usage: node admin.mjs delete <username>');
    console.log(adminDelete(dataFile, username));
    return;
  }
  throw new Error('Unknown command: ' + command + ' (use list | reset-password | disable | enable | delete)');
}

const entryArg = process.argv[1] ? path.resolve(process.argv[1]) : '';
const thisFile = path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (entryArg === thisFile) {
  try {
    main();
  } catch (error) {
    console.error('[account-admin] ' + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
}
