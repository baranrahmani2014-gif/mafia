const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(__dirname, 'data', 'users.json');

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return { users: [] };
  }
}

function save(db) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE);
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    games: u.games || 0,
    wins: u.wins || 0
  };
}

function hashPass(password, salt) {
  const used = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), used, 32).toString('hex');
  return { hash, salt: used };
}

function normalizeUser(name) {
  return String(name || '').trim().toLowerCase();
}

function validUsername(name) {
  return /^[a-zA-Z0-9._\u0600-\u06FF]{3,20}$/.test(String(name || '').trim());
}

function findByUsername(db, username) {
  const key = normalizeUser(username);
  return db.users.find((u) => u.username === key);
}

function findByToken(db, token) {
  if (!token) return null;
  return db.users.find((u) => u.token === token) || null;
}

function findById(db, id) {
  return db.users.find((u) => u.id === id) || null;
}

function register(username, password, displayName) {
  const user = String(username || '').trim();
  const pass = String(password || '');
  const display = String(displayName || user).trim().slice(0, 20);
  if (!validUsername(user)) return { error: 'نام کاربری باید ۳ تا ۲۰ حرف باشد.' };
  if (pass.length < 6) return { error: 'رمز عبور حداقل ۶ کاراکتر باشد.' };
  if (!display) return { error: 'نام نمایشی را بنویس.' };
  const db = load();
  if (findByUsername(db, user)) return { error: 'این نام کاربری قبلاً ثبت شده است.' };
  const { hash, salt } = hashPass(pass);
  const rec = {
    id: 'a' + crypto.randomBytes(8).toString('hex'),
    username: normalizeUser(user),
    displayName: display,
    hash,
    salt,
    token: crypto.randomBytes(24).toString('hex'),
    created: Date.now(),
    games: 0,
    wins: 0
  };
  db.users.push(rec);
  save(db);
  return { user: publicUser(rec), token: rec.token };
}

function login(username, password) {
  const pass = String(password || '');
  const db = load();
  const rec = findByUsername(db, username);
  if (!rec) return { error: 'نام کاربری یا رمز اشتباه است.' };
  const { hash } = hashPass(pass, rec.salt);
  if (hash !== rec.hash) return { error: 'نام کاربری یا رمز اشتباه است.' };
  rec.token = crypto.randomBytes(24).toString('hex');
  save(db);
  return { user: publicUser(rec), token: rec.token };
}

function fromToken(token) {
  return publicUser(findByToken(load(), token));
}

function logout(token) {
  const db = load();
  const rec = findByToken(db, token);
  if (rec) {
    rec.token = '';
    save(db);
  }
}

function addGame(accountId) {
  const db = load();
  const rec = findById(db, accountId);
  if (!rec) return;
  rec.games = (rec.games || 0) + 1;
  save(db);
}

function addWin(accountId) {
  const db = load();
  const rec = findById(db, accountId);
  if (!rec) return;
  rec.wins = (rec.wins || 0) + 1;
  save(db);
}

function setDisplayName(accountId, name) {
  const display = String(name || '').trim().slice(0, 20);
  if (!display) return;
  const db = load();
  const rec = findById(db, accountId);
  if (!rec) return;
  rec.displayName = display;
  save(db);
}

module.exports = {
  register,
  login,
  fromToken,
  logout,
  addGame,
  addWin,
  setDisplayName,
  publicUser
};
