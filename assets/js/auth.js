/* auth.js - Sistem akun pengguna & kontrol akses berbasis JSON di GitHub (data/users.json). */
import {
  readDatabaseJson,
  commitJsonFile,
  resolveGhSettings,
  hasWriteConfig
} from './github-db.js';
import { logActivityOnly } from './storage.js';

const USERS_KEY = 'dynamicqr.users';
const SESSION_KEY = 'dynamicqr.session';
const APP_CFG_KEY = 'dynamicqr.app_config';

const DEFAULT_APP_CONFIG = {
  github_owner: '',
  github_repo: '',
  github_branch: 'main',
  pages_base_url: '',
  allow_registration: true,
  require_approval: false,
  member_visibility: 'all'
};

function readLocalUsers() {
  try {
    const v = JSON.parse(localStorage.getItem(USERS_KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function writeLocalUsers(arr) {
  localStorage.setItem(USERS_KEY, JSON.stringify(arr));
}

export function getAppConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(APP_CFG_KEY) || '{}');
    return { ...DEFAULT_APP_CONFIG, ...(raw && typeof raw === 'object' ? raw : {}) };
  } catch {
    return { ...DEFAULT_APP_CONFIG };
  }
}

function writeLocalAppConfig(cfg) {
  const merged = { ...DEFAULT_APP_CONFIG, ...cfg };
  localStorage.setItem(APP_CFG_KEY, JSON.stringify(merged));
  return merged;
}

/* ---------- Hashing kata sandi (Web Crypto PBKDF2 + fallback SHA-256 murni) ---------- */
function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomSaltHex(len = 16) {
  const arr = new Uint8Array(len);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < len; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return toHex(arr);
}

/* Pure-JS SHA-256 fallback only when crypto.subtle is unavailable (e.g., plain HTTP on LAN IP) */
function sha256Fallback(ascii) {
  const rightRotate = (value, amount) => (value >>> amount) | (value << (32 - amount));
  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  let result = '';
  const words = [];
  const asciiBitLength = ascii.length * 8;
  const hash = [];
  const k = [];
  let primeCounter = 0;
  const isComposite = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
    }
  }
  ascii += '\x80';
  while ((ascii.length % 64) - 56) ascii += '\x00';
  for (let i = 0; i < ascii.length; i++) {
    const j = ascii.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;
  for (let j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);
    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const a = hash[0];
      const e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash[7] = hash[6];
      hash[6] = hash[5];
      hash[5] = hash[4];
      hash[4] = (hash[3] + temp1) | 0;
      hash[3] = hash[2];
      hash[2] = hash[1];
      hash[1] = hash[0];
      hash[0] = (temp1 + temp2) | 0;
    }
    for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
  }
  for (let i = 0; i < 8; i++) {
    for (let j = 3; j + 1; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

export async function hashPassword(password, salt = null) {
  const usedSalt = salt || randomSaltHex(16);
  const enc = new TextEncoder();
  if (globalThis.crypto?.subtle) {
    const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: enc.encode(usedSalt), iterations: 60000, hash: 'SHA-256' },
      keyMaterial,
      256
    );
    return { salt: usedSalt, hash: 'pbkdf2$' + toHex(new Uint8Array(bits)) };
  }
  // Fallback iterated SHA-256
  const bytes = enc.encode(usedSalt + ':' + password);
  let acc = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
  for (let i = 0; i < 64; i++) acc = sha256Fallback(acc + usedSalt);
  return { salt: usedSalt, hash: 'sha256$' + acc };
}

async function verifyPassword(password, salt, storedHash) {
  if (!storedHash || !salt) return false;
  if (storedHash.startsWith('pbkdf2$') && globalThis.crypto?.subtle) {
    const { hash } = await hashPassword(password, salt);
    return hash === storedHash;
  }
  if (storedHash.startsWith('sha256$')) {
    const enc = new TextEncoder();
    const bytes = enc.encode(salt + ':' + password);
    let acc = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
    for (let i = 0; i < 64; i++) acc = sha256Fallback(acc + salt);
    return 'sha256$' + acc === storedHash;
  }
  return false;
}

/* ---------- Sinkronisasi Users & App Config ---------- */
export async function syncUsersFromGithub() {
  const settings = await resolveGhSettings();
  const [usersRes, cfgRes] = await Promise.all([
    readDatabaseJson('data/users.json', settings),
    readDatabaseJson('data/config.json', settings)
  ]);

  if (cfgRes.ok && cfgRes.data && typeof cfgRes.data === 'object') {
    writeLocalAppConfig(cfgRes.data);
  }

  let users = readLocalUsers();
  if (usersRes.ok && Array.isArray(usersRes.data)) {
    const map = new Map();
    for (const u of usersRes.data) if (u?.id) map.set(u.id, u);
    // Keep any local-only unsynced users if remote doesn't have them yet
    for (const u of users) {
      if (!u?.id) continue;
      if (!map.has(u.id)) map.set(u.id, u);
      else {
        const tL = Date.parse(u.updated_at || u.created_at || 0) || 0;
        const tR = Date.parse(map.get(u.id).updated_at || map.get(u.id).created_at || 0) || 0;
        if (tL > tR) map.set(u.id, u);
      }
    }
    users = Array.from(map.values());
    writeLocalUsers(users);
  }

  return { users, config: getAppConfig(), hasWriteToken: hasWriteConfig(settings) };
}

export function listUsers() {
  return readLocalUsers();
}

export function isValidUsername(u) {
  return /^[a-zA-Z0-9_.-]{3,24}$/.test(String(u || '').trim());
}

function mergeUsers(remote, localUsers) {
  const map = new Map();
  for (const u of Array.isArray(remote) ? remote : []) if (u?.id) map.set(u.id, u);
  for (const u of localUsers) {
    if (!u?.id) continue;
    const prev = map.get(u.id);
    if (!prev) map.set(u.id, u);
    else {
      const tL = Date.parse(u.updated_at || u.created_at || 0) || 0;
      const tR = Date.parse(prev.updated_at || prev.created_at || 0) || 0;
      if (tL >= tR) map.set(u.id, u);
    }
  }
  return Array.from(map.values());
}

async function commitUsers(nextUsers, commitMessage) {
  writeLocalUsers(nextUsers);
  const settings = await resolveGhSettings();
  if (!hasWriteConfig(settings)) {
    return { synced: false, reason: 'no_token' };
  }
  const res = await commitJsonFile(
    'data/users.json',
    (remote) => mergeUsers(remote, nextUsers),
    commitMessage,
    settings
  );
  if (res.ok) {
    writeLocalUsers(res.data);
    return { synced: true };
  }
  return { synced: false, reason: res.reason, message: res.message };
}

/* ---------- Operasi Akun ---------- */
export async function registerUser({ username, displayName, password, role = null, createdByAdmin = false }) {
  const cleanUser = String(username || '').trim().toLowerCase();
  const cleanName = String(displayName || '').trim() || cleanUser;
  if (!isValidUsername(cleanUser)) {
    return { ok: false, message: 'Username harus 3-24 karakter (huruf, angka, ., _, -).' };
  }
  if (String(password || '').length < 6) {
    return { ok: false, message: 'Kata sandi minimal 6 karakter.' };
  }

  await syncUsersFromGithub().catch(() => {});
  const users = readLocalUsers();
  const cfg = getAppConfig();

  if (!createdByAdmin && users.length > 0 && !cfg.allow_registration) {
    return { ok: false, message: 'Pendaftaran akun baru saat ini ditutup oleh Admin.' };
  }

  if (users.some((u) => u.username.toLowerCase() === cleanUser)) {
    return { ok: false, message: 'Username sudah dipakai. Pilih username lain.' };
  }

  const isFirst = users.length === 0;
  const assignedRole = isFirst ? 'admin' : createdByAdmin && role ? role : 'member';
  const isActive = isFirst || createdByAdmin ? true : !cfg.require_approval;

  const { salt, hash } = await hashPassword(password);
  const now = new Date().toISOString();
  const newUser = {
    id: 'usr_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    username: cleanUser,
    display_name: cleanName,
    role: assignedRole,
    is_active: isActive,
    password_salt: salt,
    password_hash: hash,
    created_at: now,
    updated_at: now
  };

  const nextUsers = [...users, newUser];
  const syncRes = await commitUsers(nextUsers, `feat(auth): daftarkan akun @${cleanUser} (${assignedRole})`);
  await logActivityOnly(
    'user_register',
    `Akun baru @${cleanUser} (${assignedRole})${isActive ? '' : ' - menunggu persetujuan'}`,
    newUser
  );

  return { ok: true, user: sanitizeUser(newUser), isFirst, ...syncRes };
}

export async function loginUser(username, password) {
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!cleanUser || !password) {
    return { ok: false, message: 'Masukkan username dan kata sandi.' };
  }

  await syncUsersFromGithub().catch(() => {});
  const users = readLocalUsers();
  const found = users.find((u) => u.username.toLowerCase() === cleanUser);
  if (!found) {
    return { ok: false, message: 'Username atau kata sandi salah.' };
  }
  const valid = await verifyPassword(password, found.password_salt, found.password_hash);
  if (!valid) {
    return { ok: false, message: 'Username atau kata sandi salah.' };
  }
  if (!found.is_active) {
    return { ok: false, message: 'Akun Anda dinonaktifkan atau masih menunggu persetujuan Admin.' };
  }

  const sessionUser = sanitizeUser(found);
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...sessionUser, logged_in_at: new Date().toISOString() }));
  return { ok: true, user: sessionUser };
}

export function logoutUser(redirect = true) {
  localStorage.removeItem(SESSION_KEY);
  if (redirect) location.replace('login.html');
}

export function sanitizeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    display_name: u.display_name || u.username,
    role: u.role || 'member',
    is_active: u.is_active !== false,
    created_at: u.created_at
  };
}

export function getSessionUser() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!s?.id) return null;
    // Cross-check against latest cached user list if loaded
    const users = readLocalUsers();
    if (users.length > 0) {
      const live = users.find((u) => u.id === s.id);
      if (!live || live.is_active === false) {
        localStorage.removeItem(SESSION_KEY);
        return null;
      }
      return sanitizeUser(live);
    }
    return sanitizeUser(s);
  } catch {
    return null;
  }
}

export async function requireAuth() {
  await syncUsersFromGithub().catch(() => {});
  const user = getSessionUser();
  if (!user) {
    const next = encodeURIComponent(location.pathname.split('/').pop() + location.search + location.hash);
    location.replace('login.html?next=' + next);
    return null;
  }
  return user;
}

export function canManageQr(user, qr) {
  if (!user || !qr) return false;
  if (user.role === 'admin') return true;
  return Boolean(qr.created_by && qr.created_by === user.id);
}

export async function updateUserAccount(userId, patch, actor) {
  const users = readLocalUsers();
  const idx = users.findIndex((u) => u.id === userId);
  if (idx === -1) return { ok: false, message: 'Akun tidak ditemukan.' };
  const prev = users[idx];
  const next = { ...prev, updated_at: new Date().toISOString() };
  if (patch.display_name !== undefined) next.display_name = String(patch.display_name).trim() || prev.username;
  if (patch.role !== undefined) next.role = patch.role === 'admin' ? 'admin' : 'member';
  if (patch.is_active !== undefined) next.is_active = Boolean(patch.is_active);
  if (patch.new_password) {
    if (patch.new_password.length < 6) return { ok: false, message: 'Kata sandi baru minimal 6 karakter.' };
    const { salt, hash } = await hashPassword(patch.new_password);
    next.password_salt = salt;
    next.password_hash = hash;
  }

  // Prevent demoting or disabling the last active admin
  const nextUsers = [...users];
  nextUsers[idx] = next;
  const activeAdmins = nextUsers.filter((u) => u.role === 'admin' && u.is_active);
  if (activeAdmins.length === 0) {
    return { ok: false, message: 'Harus ada minimal 1 Admin aktif di sistem.' };
  }

  const syncRes = await commitUsers(nextUsers, `chore(auth): perbarui akun @${next.username} oleh @${actor?.username || 'admin'}`);
  // Update local session if user updated themselves
  const cur = getSessionUser();
  if (cur && cur.id === next.id) {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...sanitizeUser(next), logged_in_at: new Date().toISOString() }));
  }
  await logActivityOnly('user_status', `Memperbarui akun @${next.username}`, actor);
  return { ok: true, user: sanitizeUser(next), ...syncRes };
}

export async function deleteUserAccount(userId, actor) {
  if (actor && actor.id === userId) {
    return { ok: false, message: 'Tidak dapat menghapus akun yang sedang dipakai.' };
  }
  const users = readLocalUsers();
  const target = users.find((u) => u.id === userId);
  if (!target) return { ok: false, message: 'Akun tidak ditemukan.' };
  const nextUsers = users.filter((u) => u.id !== userId);
  if (nextUsers.filter((u) => u.role === 'admin' && u.is_active).length === 0) {
    return { ok: false, message: 'Harus ada minimal 1 Admin aktif di sistem.' };
  }
  const syncRes = await commitUsers(nextUsers, `chore(auth): hapus akun @${target.username} oleh @${actor?.username || 'admin'}`);
  await logActivityOnly('user_status', `Menghapus akun @${target.username}`, actor);
  return { ok: true, ...syncRes };
}

export async function saveAppConfig(patch, actor = null) {
  const next = writeLocalAppConfig(patch);
  const settings = await resolveGhSettings();
  if (!hasWriteConfig(settings)) {
    return { ok: true, config: next, synced: false, reason: 'no_token' };
  }
  const res = await commitJsonFile(
    'data/config.json',
    next,
    `chore(config): perbarui pengaturan sistem oleh @${actor?.username || 'admin'}`,
    settings
  );
  return { ok: res.ok, config: next, synced: res.ok, message: res.message };
}
