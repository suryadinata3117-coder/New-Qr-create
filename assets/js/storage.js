/* storage.js - Database QR & Aktivitas (sinkronisasi otomatis ke GitHub JSON + cache localStorage). */
import {
  readDatabaseJson,
  commitJsonFile,
  resolveGhSettings,
  hasWriteConfig
} from './github-db.js';

const KEY = 'dynamicqr.codes';
const ACT_KEY = 'dynamicqr.activity';
const META_KEY = 'dynamicqr.sync_meta';

function readLocalArr(k) {
  try {
    const v = JSON.parse(localStorage.getItem(k) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function writeLocalArr(k, arr) {
  try {
    localStorage.setItem(k, JSON.stringify(arr));
    return true;
  } catch {
    return false;
  }
}

export function getSyncMeta() {
  try {
    return JSON.parse(localStorage.getItem(META_KEY) || '{}');
  } catch {
    return {};
  }
}

function setSyncMeta(patch) {
  const cur = getSyncMeta();
  const next = { ...cur, ...patch };
  try {
    localStorage.setItem(META_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function loadAll() {
  return readLocalArr(KEY);
}

export function loadActivity() {
  return readLocalArr(ACT_KEY);
}

export function getById(id) {
  const target = String(id || '').trim().toLowerCase();
  return loadAll().find((q) => String(q.id || '').toLowerCase() === target) || null;
}

export function nextFreeId(base = 'QR001') {
  const m = /^(.*?)(\d+)$/.exec(base);
  const stem = m ? m[1] : base;
  let n = m ? parseInt(m[2], 10) : 1;
  const w = m ? m[2].length : 3;
  let id = base;
  while (getById(id)) {
    n++;
    id = stem + String(n).padStart(w, '0');
  }
  return id;
}

function normalizeCodeList(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.codes)) return raw.codes;
  return [];
}

function normalizeActivityList(raw) {
  return Array.isArray(raw) ? raw : [];
}

function mergeCodes(remoteArr, localArr, deletedIds = []) {
  const delSet = new Set(deletedIds.map((s) => s.toLowerCase()));
  const map = new Map();
  for (const item of remoteArr) {
    if (!item?.id) continue;
    const k = item.id.toLowerCase();
    if (!delSet.has(k)) map.set(k, item);
  }
  for (const item of localArr) {
    if (!item?.id) continue;
    const k = item.id.toLowerCase();
    if (delSet.has(k)) continue;
    const prev = map.get(k);
    if (!prev) {
      map.set(k, item);
    } else {
      const tLocal = Date.parse(item.updated_at || item.created_at || 0) || 0;
      const tRemote = Date.parse(prev.updated_at || prev.created_at || 0) || 0;
      if (tLocal > tRemote) map.set(k, item);
    }
  }
  return Array.from(map.values());
}

function mergeActivity(remoteArr, localArr) {
  const map = new Map();
  for (const a of [...remoteArr, ...localArr]) {
    if (!a?.id) continue;
    map.set(a.id, a);
  }
  return Array.from(map.values())
    .sort((a, b) => (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0))
    .slice(0, 200);
}

export async function syncFromGithub({ forceRemote = false } = {}) {
  const settings = await resolveGhSettings();
  const [codesRes, actRes] = await Promise.all([
    readDatabaseJson('data/qr-codes.json', settings),
    readDatabaseJson('data/activity.json', settings)
  ]);

  let codes = loadAll();
  let activity = loadActivity();

  if (codesRes.ok && codesRes.data !== null) {
    const remoteCodes = normalizeCodeList(codesRes.data);
    const meta = getSyncMeta();
    if (forceRemote || !meta.dirty) {
      codes = remoteCodes;
      setSyncMeta({ dirty: false, deleted_ids: [] });
    } else {
      codes = mergeCodes(remoteCodes, codes, meta.deleted_ids || []);
    }
    writeLocalArr(KEY, codes);
  }

  if (actRes.ok && actRes.data !== null) {
    const remoteAct = normalizeActivityList(actRes.data);
    const meta = getSyncMeta();
    activity = forceRemote || !meta.dirty ? remoteAct : mergeActivity(remoteAct, activity);
    writeLocalArr(ACT_KEY, activity);
  }

  setSyncMeta({
    last_pull_at: new Date().toISOString(),
    last_source: codesRes.source || 'local'
  });

  return {
    ok: codesRes.ok,
    source: codesRes.source || 'local',
    hasWriteToken: hasWriteConfig(settings),
    codes,
    activity,
    dirty: Boolean(getSyncMeta().dirty)
  };
}

function makeActivity(type, qrId, qrName, actor, detail) {
  return {
    id: 'act_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    type,
    qr_id: qrId || '',
    qr_name: qrName || '',
    actor_id: actor?.id || '',
    actor_username: actor?.username || 'system',
    actor_name: actor?.display_name || actor?.username || 'System',
    detail,
    created_at: new Date().toISOString()
  };
}

async function syncFilesToGithub(commitMsg, nextCodesBuilder, nextActEntry) {
  const settings = await resolveGhSettings();
  if (!hasWriteConfig(settings)) {
    setSyncMeta({ dirty: true });
    return { synced: false, reason: 'no_token', message: 'Disimpan lokal. Hubungkan Token GitHub untuk sinkronisasi ke repo.' };
  }

  const codeCommit = await commitJsonFile(
    'data/qr-codes.json',
    (remote) => nextCodesBuilder(normalizeCodeList(remote)),
    commitMsg,
    settings
  );

  if (!codeCommit.ok) {
    setSyncMeta({ dirty: true });
    return { synced: false, reason: codeCommit.reason, message: codeCommit.message };
  }

  writeLocalArr(KEY, codeCommit.data);

  if (nextActEntry) {
    const actCommit = await commitJsonFile(
      'data/activity.json',
      (remote) => mergeActivity(normalizeActivityList(remote), [nextActEntry, ...loadActivity()]),
      `Log aktivitas: ${commitMsg}`,
      settings
    );
    if (actCommit.ok) writeLocalArr(ACT_KEY, actCommit.data);
  }

  setSyncMeta({
    dirty: false,
    deleted_ids: [],
    last_push_at: new Date().toISOString()
  });

  return { synced: true, commit: codeCommit.commit };
}

export async function addQr(entry, actor = null) {
  const all = loadAll();
  const targetId = String(entry.id || '').trim();
  if (all.some((q) => String(q.id || '').toLowerCase() === targetId.toLowerCase())) {
    return { ok: false, reason: 'duplicate' };
  }

  const now = new Date().toISOString();
  const fullEntry = {
    qr_mode: 'dynamic',
    is_active: true,
    qr_color: '#0f1b3d',
    background_color: '#ffffff',
    logo: null,
    ...entry,
    id: targetId,
    created_by: entry.created_by || actor?.id || '',
    created_by_username: entry.created_by_username || actor?.username || 'anonymous',
    created_by_name: entry.created_by_name || actor?.display_name || actor?.username || 'Anonymous',
    updated_by_username: actor?.username || entry.created_by_username || 'anonymous',
    url_history: entry.url_history || [
      {
        url: entry.destination_url,
        changed_at: now,
        changed_by: actor?.username || entry.created_by_username || 'anonymous'
      }
    ],
    created_at: entry.created_at || now,
    updated_at: entry.updated_at || now
  };

  all.push(fullEntry);
  if (!writeLocalArr(KEY, all)) {
    return { ok: false, reason: 'storage' };
  }

  const act = makeActivity(
    'create',
    fullEntry.id,
    fullEntry.name,
    actor,
    `Membuat QR ${fullEntry.id} -> ${fullEntry.destination_url}`
  );
  writeLocalArr(ACT_KEY, [act, ...loadActivity()].slice(0, 200));

  const syncRes = await syncFilesToGithub(
    `feat(qr): tambah ${fullEntry.id} (${fullEntry.name}) oleh @${fullEntry.created_by_username}`,
    (remote) => {
      if (remote.some((q) => String(q.id || '').toLowerCase() === targetId.toLowerCase())) {
        return remote;
      }
      return [...remote, fullEntry];
    },
    act
  );

  return { ok: true, entry: fullEntry, ...syncRes };
}

export async function updateQr(id, patch, actor = null) {
  const all = loadAll();
  const target = String(id || '').trim().toLowerCase();
  const idx = all.findIndex((q) => String(q.id || '').toLowerCase() === target);
  if (idx === -1) return { ok: false, reason: 'not_found' };

  const prev = all[idx];
  const now = new Date().toISOString();
  const nextUrl = patch.destination_url !== undefined ? patch.destination_url : prev.destination_url;
  const urlChanged = nextUrl !== prev.destination_url;
  const history = Array.isArray(prev.url_history) ? [...prev.url_history] : [
    { url: prev.destination_url, changed_at: prev.created_at || now, changed_by: prev.created_by_username || 'system' }
  ];
  if (urlChanged) {
    history.unshift({
      url: nextUrl,
      changed_at: now,
      changed_by: actor?.username || 'system'
    });
  }

  const updated = {
    ...prev,
    ...patch,
    id: prev.id,
    updated_by_username: actor?.username || prev.updated_by_username || 'system',
    url_history: history.slice(0, 50),
    updated_at: now
  };

  all[idx] = updated;
  if (!writeLocalArr(KEY, all)) {
    return { ok: false, reason: 'storage' };
  }

  let detail = `Memperbarui QR ${updated.id}`;
  let actType = 'update';
  if (urlChanged) {
    detail = `Mengubah tujuan ${updated.id}: ${prev.destination_url} -> ${updated.destination_url}`;
  } else if (patch.is_active !== undefined && patch.is_active !== prev.is_active) {
    actType = 'toggle';
    detail = `${updated.is_active ? 'Mengaktifkan' : 'Menonaktifkan'} QR ${updated.id}`;
  }

  const act = makeActivity(actType, updated.id, updated.name, actor, detail);
  writeLocalArr(ACT_KEY, [act, ...loadActivity()].slice(0, 200));

  const syncRes = await syncFilesToGithub(
    `chore(qr): update ${updated.id} oleh @${actor?.username || 'user'}`,
    (remote) => {
      const list = [...remote];
      const rIdx = list.findIndex((q) => String(q.id || '').toLowerCase() === target);
      if (rIdx === -1) list.push(updated);
      else list[rIdx] = updated;
      return list;
    },
    act
  );

  return { ok: true, entry: updated, ...syncRes };
}

export async function deleteQr(id, actor = null) {
  const all = loadAll();
  const target = String(id || '').trim().toLowerCase();
  const existing = all.find((q) => String(q.id || '').toLowerCase() === target);
  if (!existing) return { ok: false, reason: 'not_found' };

  const next = all.filter((q) => String(q.id || '').toLowerCase() !== target);
  writeLocalArr(KEY, next);

  const meta = getSyncMeta();
  const deletedIds = Array.from(new Set([...(meta.deleted_ids || []), existing.id]));
  setSyncMeta({ deleted_ids: deletedIds });

  const act = makeActivity('delete', existing.id, existing.name, actor, `Menghapus QR ${existing.id} (${existing.name})`);
  writeLocalArr(ACT_KEY, [act, ...loadActivity()].slice(0, 200));

  const syncRes = await syncFilesToGithub(
    `chore(qr): hapus ${existing.id} oleh @${actor?.username || 'user'}`,
    (remote) => remote.filter((q) => String(q.id || '').toLowerCase() !== target),
    act
  );

  return { ok: true, ...syncRes };
}

export async function pushLocalToGithub(actor = null) {
  const localCodes = loadAll();
  const meta = getSyncMeta();
  const deletedIds = meta.deleted_ids || [];
  const act = makeActivity('sync', '', '', actor, `Sinkronisasi manual ${localCodes.length} QR ke GitHub`);
  return syncFilesToGithub(
    `sync(qr): sinkronisasi ${localCodes.length} QR oleh @${actor?.username || 'user'}`,
    (remote) => mergeCodes(remote, localCodes, deletedIds),
    act
  );
}

export async function logActivityOnly(type, detail, actor = null, qrId = '', qrName = '') {
  const act = makeActivity(type, qrId, qrName, actor, detail);
  const nextAct = [act, ...loadActivity()].slice(0, 200);
  writeLocalArr(ACT_KEY, nextAct);

  const settings = await resolveGhSettings();
  if (hasWriteConfig(settings)) {
    await commitJsonFile(
      'data/activity.json',
      (remote) => mergeActivity(normalizeActivityList(remote), [act]),
      `chore(activity): ${type}`,
      settings
    );
  }
  return act;
}

export function exportBackupJson() {
  return JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      qr_codes: loadAll(),
      activity: loadActivity()
    },
    null,
    2
  );
}

export async function importBackupJson(rawText, actor = null) {
  const parsed = JSON.parse(rawText);
  const incoming = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.qr_codes) ? parsed.qr_codes : null;
  if (!incoming) throw new Error('Format JSON tidak valid. Harus berupa array QR atau objek { qr_codes: [...] }.');
  const merged = mergeCodes(loadAll(), incoming, []);
  writeLocalArr(KEY, merged);

  const act = makeActivity('sync', '', '', actor, `Impor backup (${incoming.length} item)`);
  writeLocalArr(ACT_KEY, [act, ...loadActivity()].slice(0, 200));

  const syncRes = await syncFilesToGithub(
    `chore(qr): impor backup (${incoming.length} QR) oleh @${actor?.username || 'user'}`,
    (remote) => mergeCodes(remote, incoming, []),
    act
  );

  return { ok: true, count: merged.length, ...syncRes };
}
