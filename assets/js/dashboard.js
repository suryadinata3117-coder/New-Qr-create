/* dashboard.js - logika halaman dashboard.html */
import {
  initLayout,
  toast,
  confirmDialog,
  escapeHtml,
  formatDate,
  formatDateTime,
  renderUserChrome,
  icons
} from './utils.js';
import {
  requireAuth,
  logoutUser,
  listUsers,
  getAppConfig,
  canManageQr
} from './auth.js';
import {
  loadAll,
  loadActivity,
  syncFromGithub,
  updateQr,
  deleteQr,
  pushLocalToGithub,
  exportBackupJson,
  importBackupJson,
  getSyncMeta
} from './storage.js';
import {
  drawCanvas,
  downloadPng,
  qrPayloadForEntry
} from './qr-generator.js';
import { resolveGhSettings } from './github-db.js';

const $ = (id) => document.getElementById(id);

let currentUser = null;
let pagesBaseUrl = '';
let hasWriteToken = false;

function getVisibleCodes() {
  const all = loadAll();
  const cfg = getAppConfig();
  if (currentUser.role !== 'admin' && cfg.member_visibility === 'own') {
    return all.filter((q) => q.created_by === currentUser.id);
  }
  return all;
}

function populateCreatorFilter(codes) {
  const sel = $('filter-creator');
  const prevVal = sel.value || 'all';
  const cfg = getAppConfig();

  if (currentUser.role !== 'admin' && cfg.member_visibility === 'own') {
    sel.innerHTML = `<option value="mine">Milik saya (@${escapeHtml(currentUser.username)})</option>`;
    sel.value = 'mine';
    sel.disabled = true;
    return;
  }

  sel.disabled = false;
  const creators = new Map();
  for (const u of listUsers()) {
    creators.set(u.id, { id: u.id, username: u.username, name: u.display_name || u.username, count: 0 });
  }
  for (const q of codes) {
    const cid = q.created_by || 'unknown';
    const cur = creators.get(cid) || {
      id: cid,
      username: q.created_by_username || 'tanpa-akun',
      name: q.created_by_name || q.created_by_username || 'Tanpa Akun',
      count: 0
    };
    cur.count++;
    creators.set(cid, cur);
  }

  let html = `<option value="all">Semua pembuat (${codes.length})</option>`;
  const myCount = codes.filter((q) => q.created_by === currentUser.id).length;
  html += `<option value="mine">Milik saya (@${escapeHtml(currentUser.username)} · ${myCount})</option>`;
  for (const c of creators.values()) {
    if (c.id === currentUser.id || (c.count === 0 && c.id === 'unknown')) continue;
    html += `<option value="user:${escapeHtml(c.id)}">@${escapeHtml(c.username)} — ${escapeHtml(c.name)} (${c.count})</option>`;
  }
  sel.innerHTML = html;
  if (Array.from(sel.options).some((o) => o.value === prevVal)) sel.value = prevVal;
}

function filterCodes(codes) {
  const q = $('search').value.trim().toLowerCase();
  const creatorFilter = $('filter-creator').value;
  const statusFilter = $('filter-status').value;

  return codes
    .filter((item) => {
      if (creatorFilter === 'mine' && item.created_by !== currentUser.id) return false;
      if (creatorFilter.startsWith('user:') && item.created_by !== creatorFilter.slice(5)) return false;
      if (statusFilter === 'active' && item.is_active === false) return false;
      if (statusFilter === 'inactive' && item.is_active !== false) return false;
      if (!q) return true;
      const hay = [
        item.id,
        item.name,
        item.destination_url,
        item.description,
        item.created_by_username,
        item.created_by_name
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0));
}

function updateStats(codes) {
  const total = codes.length;
  const active = codes.filter((q) => q.is_active !== false).length;
  const inactive = total - active;
  const changes = codes.reduce((sum, q) => {
    const h = Array.isArray(q.url_history) ? q.url_history.length : 1;
    return sum + Math.max(0, h - 1);
  }, 0);

  $('stat-total').textContent = String(total);
  $('stat-active').textContent = String(active);
  $('stat-inactive').textContent = String(inactive);
  $('stat-changes').textContent = String(changes);
}

async function renderThumbnails(rows) {
  for (const q of rows) {
    const canvas = document.querySelector(`canvas[data-qr-thumb="${CSS.escape(q.id)}"]`);
    if (!canvas) continue;
    try {
      await drawCanvas(canvas, qrPayloadForEntry(q, pagesBaseUrl), {
        fg: q.qr_color || '#0f1b3d',
        bg: q.background_color || '#ffffff',
        logo: q.logo || null,
        size: 120
      });
    } catch {}
  }
}

function renderTable(filtered, totalVisible) {
  const tbody = $('qr-table-body');
  const empty = $('qr-empty');

  if (filtered.length === 0) {
    tbody.innerHTML = '';
    empty.hidden = false;
    $('qr-empty-desc').textContent =
      totalVisible === 0
        ? 'Buat QR pertama Anda, lalu ganti tujuannya kapan saja.'
        : 'Tidak ada QR Code yang cocok dengan pencarian atau filter akun Anda.';
    return;
  }

  empty.hidden = true;
  tbody.innerHTML = filtered
    .map((q) => {
      const canEdit = canManageQr(currentUser, q);
      const isDirect = q.qr_mode === 'direct';
      const creatorLabel = q.created_by_username ? '@' + q.created_by_username : 'system';
      const activeBadge =
        q.is_active !== false
          ? '<span class="badge badge-on">Aktif</span>'
          : '<span class="badge badge-off">Nonaktif</span>';
      const testHref = qrPayloadForEntry(q, pagesBaseUrl);

      return `<tr data-id="${escapeHtml(q.id)}">
        <td>
          <div class="qr-cell">
            <div class="qr-thumb"><canvas data-qr-thumb="${escapeHtml(q.id)}" width="120" height="120"></canvas></div>
            <div>
              <div class="qr-name">${escapeHtml(q.name || q.id)}</div>
              <div class="qr-url" title="${escapeHtml(q.destination_url)}">${escapeHtml(q.destination_url)}</div>
            </div>
          </div>
        </td>
        <td>
          <div class="mono" style="font-weight:700">${escapeHtml(q.id)}</div>
          <span class="badge badge-mode" style="margin-top:4px">${isDirect ? 'Langsung' : 'Dinamis'}</span>
        </td>
        <td><span class="creator-pill">${escapeHtml(creatorLabel)}</span></td>
        <td>${activeBadge}</td>
        <td>${escapeHtml(formatDate(q.created_at))}</td>
        <td>
          <div class="row-actions">
            <a class="btn btn-icon" href="${escapeHtml(testHref)}" target="_blank" rel="noopener" title="Uji buka tautan QR"><i data-lucide="external-link"></i></a>
            <button class="btn btn-icon" type="button" data-act="copy" title="Salin tautan isi QR"><i data-lucide="copy"></i></button>
            <button class="btn btn-icon" type="button" data-act="png" title="Unduh PNG"><i data-lucide="download"></i></button>
            ${
              canEdit
                ? `<a class="btn btn-icon" href="qr-edit.html?id=${encodeURIComponent(q.id)}" title="Ubah tujuan / edit"><i data-lucide="pencil"></i></a>
                   <button class="btn btn-icon" type="button" data-act="toggle" title="${q.is_active !== false ? 'Nonaktifkan' : 'Aktifkan'}"><i data-lucide="${q.is_active !== false ? 'pause' : 'play'}"></i></button>
                   <button class="btn btn-icon btn-danger" type="button" data-act="delete" title="Hapus QR"><i data-lucide="trash-2"></i></button>`
                : ''
            }
          </div>
        </td>
      </tr>`;
    })
    .join('');

  icons();
  renderThumbnails(filtered);
}

function renderRecent(codes) {
  const box = $('recent-list');
  const recent = [...codes]
    .sort((a, b) => (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0))
    .slice(0, 5);

  if (recent.length === 0) {
    box.innerHTML = '<div class="hint">Belum ada QR yang dibuat.</div>';
    return;
  }

  box.innerHTML = recent
    .map((q) => {
      const canEdit = canManageQr(currentUser, q);
      const href = canEdit ? `qr-edit.html?id=${encodeURIComponent(q.id)}` : qrPayloadForEntry(q, pagesBaseUrl);
      const targetAttr = canEdit ? '' : ' target="_blank" rel="noopener"';
      return `<a href="${escapeHtml(href)}"${targetAttr}>
        <span class="mono" style="font-weight:700;color:var(--indigo)">${escapeHtml(q.id)}</span>
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><b>${escapeHtml(q.name || q.id)}</b> · <span class="hint">@${escapeHtml(q.created_by_username || 'system')}</span></span>
      </a>`;
    })
    .join('');
}

function renderActivity() {
  const list = $('activity-list');
  const cfg = getAppConfig();
  let items = loadActivity();
  if (currentUser.role !== 'admin' && cfg.member_visibility === 'own') {
    items = items.filter((a) => a.actor_id === currentUser.id);
  }
  items = items.slice(0, 12);

  if (items.length === 0) {
    list.innerHTML = '<li><span class="dot"><i data-lucide="clock"></i></span><span class="what">Belum ada aktivitas.</span></li>';
    icons();
    return;
  }

  const iconFor = (t) =>
    t === 'create'
      ? 'plus-circle'
      : t === 'delete'
      ? 'trash-2'
      : t === 'toggle'
      ? 'power'
      : t === 'user_register' || t === 'user_status'
      ? 'user-check'
      : 'repeat';

  list.innerHTML = items
    .map(
      (a) => `<li>
      <span class="dot"><i data-lucide="${iconFor(a.type)}"></i></span>
      <div>
        <div class="what"><b>@${escapeHtml(a.actor_username || 'system')}</b> · ${escapeHtml(a.detail)}</div>
        <div class="when">${escapeHtml(formatDateTime(a.created_at))}</div>
      </div>
    </li>`
    )
    .join('');
  icons();
}

function updateSyncBanner(source) {
  const meta = getSyncMeta();
  const pill = $('sync-pill');
  const pillText = $('sync-pill-text');
  const sub = $('sync-status');

  if (hasWriteToken) {
    if (meta.dirty) {
      pill.className = 'sync-pill pending';
      pillText.textContent = 'Ada perubahan lokal';
      sub.textContent = 'Beberapa perubahan belum ter-commit ke GitHub.';
    } else {
      pill.className = 'sync-pill connected';
      pillText.textContent = 'Terhubung GitHub';
      sub.textContent = `Database JSON tersinkron (${source}).`;
    }
  } else {
    pill.className = 'sync-pill';
    pillText.textContent = 'Mode Lokal / Baca';
    sub.textContent = 'Hubungkan Token GitHub di menu Akun & GitHub untuk auto-commit ke repo.';
  }
}

function renderAll() {
  const visible = getVisibleCodes();
  populateCreatorFilter(visible);
  const filtered = filterCodes(visible);
  updateStats(filtered);
  renderTable(filtered, visible.length);
  renderRecent(visible);
  renderActivity();
}

$('search').addEventListener('input', renderAll);
$('filter-creator').addEventListener('change', renderAll);
$('filter-status').addEventListener('change', renderAll);

$('qr-table-body').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  const row = e.target.closest('tr[data-id]');
  if (!btn || !row) return;
  const id = row.dataset.id;
  const entry = loadAll().find((q) => q.id === id);
  if (!entry) return;

  const act = btn.dataset.act;
  if (act === 'copy') {
    const payload = qrPayloadForEntry(entry, pagesBaseUrl);
    try {
      await navigator.clipboard.writeText(payload);
      toast('Tautan isi QR disalin: ' + payload, 'success');
    } catch {
      toast('Gagal menyalin ke clipboard.', 'error');
    }
  } else if (act === 'png') {
    try {
      const c = document.createElement('canvas');
      await drawCanvas(c, qrPayloadForEntry(entry, pagesBaseUrl), {
        fg: entry.qr_color || '#0f1b3d',
        bg: entry.background_color || '#ffffff',
        logo: entry.logo || null,
        size: 1024
      });
      downloadPng(c, entry.id);
    } catch (err) {
      toast(err.message || 'Gagal mengunduh PNG.', 'error');
    }
  } else if (act === 'toggle') {
    const res = await updateQr(entry.id, { is_active: entry.is_active === false }, currentUser);
    if (!res.ok) {
      toast('Gagal mengubah status.', 'error');
      return;
    }
    toast(
      `QR ${entry.id} ${res.entry.is_active ? 'diaktifkan' : 'dinonaktifkan'}${res.synced ? ' & tersimpan ke GitHub' : ''}.`,
      'success'
    );
    updateSyncBanner('local');
    renderAll();
  } else if (act === 'delete') {
    const ok = await confirmDialog({
      title: `Hapus QR ${entry.id}?`,
      message: `QR "${entry.name}" akan dihapus dari daftar${hasWriteToken ? ' dan dari data/qr-codes.json di GitHub' : ''}.`,
      confirmText: 'Hapus',
      danger: true
    });
    if (!ok) return;
    const res = await deleteQr(entry.id, currentUser);
    if (!res.ok) {
      toast('Gagal menghapus QR.', 'error');
      return;
    }
    toast(`QR ${entry.id} dihapus${res.synced ? ' & disinkronkan ke GitHub' : ''}.`, 'success');
    updateSyncBanner('local');
    renderAll();
  }
});

$('btn-refresh').addEventListener('click', async () => {
  const btn = $('btn-refresh');
  btn.disabled = true;
  const sync = await syncFromGithub({ forceRemote: false });
  hasWriteToken = sync.hasWriteToken;
  updateSyncBanner(sync.source);
  renderAll();
  btn.disabled = false;
  toast('Data dimuat ulang.', 'info');
});

$('btn-sync-push').addEventListener('click', async () => {
  const btn = $('btn-sync-push');
  btn.disabled = true;
  const res = await pushLocalToGithub(currentUser);
  btn.disabled = false;
  if (res.synced) {
    toast('Berhasil push ke repository GitHub.', 'success');
  } else {
    toast(res.message || 'Gagal push. Pastikan Token GitHub sudah diatur di Akun & GitHub.', 'error');
  }
  updateSyncBanner('github-api');
  renderAll();
});

$('btn-export').addEventListener('click', () => {
  const blob = new Blob([exportBackupJson()], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `dynamic-qr-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const res = await importBackupJson(text, currentUser);
    toast(`Berhasil impor (${res.count} total QR)${res.synced ? ' & tersimpan ke GitHub' : ''}.`, 'success');
    updateSyncBanner('import');
    renderAll();
  } catch (err) {
    toast(err.message || 'Gagal mengimpor file JSON.', 'error');
  }
});

window.addEventListener('load', async () => {
  initLayout();
  currentUser = await requireAuth();
  if (!currentUser) return;

  renderUserChrome(currentUser, () => logoutUser(true));

  const gh = await resolveGhSettings();
  pagesBaseUrl = gh.pages_base_url || '';

  const sync = await syncFromGithub();
  hasWriteToken = sync.hasWriteToken;
  updateSyncBanner(sync.source);
  renderAll();
});
