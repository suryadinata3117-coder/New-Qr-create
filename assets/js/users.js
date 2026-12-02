/* users.js - logika halaman Akun, Pengaturan GitHub, & Manajemen Akun Admin. */
import {
  initLayout,
  toast,
  confirmDialog,
  escapeHtml,
  formatDate,
  renderUserChrome,
  icons
} from './utils.js';
import {
  requireAuth,
  logoutUser,
  listUsers,
  getAppConfig,
  saveAppConfig,
  registerUser,
  updateUserAccount,
  deleteUserAccount,
  syncUsersFromGithub
} from './auth.js';
import {
  resolveGhSettings,
  saveLocalGhConfig,
  saveGhToken,
  testGithubConnection,
  inferPagesUrl
} from './github-db.js';
import { loadAll, syncFromGithub, pushLocalToGithub } from './storage.js';

const $ = (id) => document.getElementById(id);
let currentUser = null;

function renderUsersTable() {
  if (!currentUser || currentUser.role !== 'admin') return;
  const users = listUsers();
  const codes = loadAll();
  const counts = new Map();
  for (const c of codes) {
    if (c.created_by) counts.set(c.created_by, (counts.get(c.created_by) || 0) + 1);
  }

  const tbody = $('users-tbody');
  if (users.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--ink-3)">Belum ada akun.</td></tr>';
    return;
  }

  tbody.innerHTML = users
    .map((u) => {
      const isSelf = u.id === currentUser.id;
      const total = counts.get(u.id) || 0;
      const roleBadge =
        u.role === 'admin'
          ? '<span class="badge badge-admin">Admin</span>'
          : '<span class="badge badge-member">Member</span>';
      const statusBadge = u.is_active
        ? '<span class="badge badge-on">Aktif</span>'
        : '<span class="badge badge-off">Nonaktif</span>';
      return `<tr data-uid="${escapeHtml(u.id)}">
        <td>
          <div style="font-weight:700">${escapeHtml(u.display_name || u.username)} ${isSelf ? '<small style="color:var(--indigo)">(Anda)</small>' : ''}</div>
          <div class="mono" style="color:var(--ink-3);font-size:12px">@${escapeHtml(u.username)}</div>
        </td>
        <td>${roleBadge}</td>
        <td>${statusBadge}</td>
        <td>${total}</td>
        <td>${escapeHtml(formatDate(u.created_at))}</td>
        <td>
          <div class="row-actions">
            <button class="btn" type="button" data-act="toggle-status" title="${u.is_active ? 'Nonaktifkan' : 'Aktifkan'}" ${isSelf ? 'disabled' : ''}>${u.is_active ? 'Nonaktifkan' : 'Aktifkan'}</button>
            <button class="btn" type="button" data-act="toggle-role" title="Ubah peran" ${isSelf ? 'disabled' : ''}>${u.role === 'admin' ? 'Jadikan Member' : 'Jadikan Admin'}</button>
            <button class="btn btn-icon btn-danger" type="button" data-act="delete" title="Hapus akun" ${isSelf ? 'disabled' : ''}><i data-lucide="trash-2"></i></button>
          </div>
        </td>
      </tr>`;
    })
    .join('');
  icons();
}

async function initGithubForm() {
  const gh = await resolveGhSettings();
  $('set-owner').value = gh.owner || '';
  $('set-repo').value = gh.repo || '';
  $('set-branch').value = gh.branch || 'main';
  $('set-pages').value = gh.pages_base_url || '';
  $('set-token').value = gh.token || '';
  if (gh.owner && gh.repo) {
    $('gh-status-msg').textContent = gh.token
      ? `Target: ${gh.owner}/${gh.repo}@${gh.branch} (Token tersimpan di browser)`
      : `Target: ${gh.owner}/${gh.repo}@${gh.branch} (Mode baca — belum ada Token tulis)`;
  }
}

$('profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const displayName = $('prof-name').value.trim();
  const newPass = $('prof-pass').value;
  if (!displayName) {
    toast('Nama tampilan wajib diisi.', 'error');
    return;
  }
  const res = await updateUserAccount(
    currentUser.id,
    { display_name: displayName, ...(newPass ? { new_password: newPass } : {}) },
    currentUser
  );
  if (!res.ok) {
    toast(res.message, 'error');
    return;
  }
  currentUser = res.user;
  $('prof-pass').value = '';
  renderUserChrome(currentUser, () => logoutUser(true));
  renderUsersTable();
  toast(res.synced ? 'Profil diperbarui & tersimpan ke GitHub.' : 'Profil diperbarui secara lokal.', 'success');
});

$('gh-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const owner = $('set-owner').value.trim();
  const repo = $('set-repo').value.trim();
  const branch = $('set-branch').value.trim() || 'main';
  let pages = $('set-pages').value.trim();
  if (!pages && owner && repo) pages = inferPagesUrl(owner, repo);
  const token = $('set-token').value.trim();

  saveLocalGhConfig({ owner, repo, branch, pages_base_url: pages });
  if (token) saveGhToken(token);
  $('set-pages').value = pages;

  $('gh-status-msg').textContent = 'Menguji koneksi ke GitHub…';
  const test = await testGithubConnection();
  if (!test.ok) {
    $('gh-status-msg').textContent = test.message;
    toast(test.message, 'error');
    return;
  }

  // Also save repo metadata (WITHOUT token!) to data/config.json if admin & write enabled
  if (currentUser.role === 'admin' && test.can_push) {
    await saveAppConfig(
      { github_owner: owner, github_repo: repo, github_branch: branch, pages_base_url: pages },
      currentUser
    );
  }

  const msg = test.has_token
    ? test.can_push
      ? `Terhubung ke ${test.full_name} dengan izin tulis.`
      : `Terhubung ke ${test.full_name}, tetapi token belum punya izin Contents: Read & write.`
    : `Terhubung ke ${test.full_name} (mode baca saja).`;
  $('gh-status-msg').textContent = msg;
  toast(msg, test.can_push || !test.has_token ? 'success' : 'error');
});

$('btn-clear-token').addEventListener('click', () => {
  saveGhToken('');
  $('set-token').value = '';
  $('gh-status-msg').textContent = 'Token dihapus dari browser ini.';
  toast('Token GitHub lokal dihapus.', 'info');
});

$('btn-push-all').addEventListener('click', async () => {
  const btn = $('btn-push-all');
  btn.disabled = true;
  const res = await pushLocalToGithub(currentUser);
  btn.disabled = false;
  if (res.synced) {
    toast('Semua data QR & aktivitas berhasil disinkronkan ke GitHub.', 'success');
  } else {
    toast(res.message || 'Gagal sinkronisasi ke GitHub.', 'error');
  }
});

$('policy-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await saveAppConfig(
    {
      allow_registration: $('pol-reg').checked,
      require_approval: $('pol-approve').checked,
      member_visibility: $('pol-vis').value
    },
    currentUser
  );
  toast(
    res.synced ? 'Aturan sistem disimpan ke GitHub (data/config.json).' : 'Aturan disimpan secara lokal.',
    'success'
  );
});

$('btn-add-user').addEventListener('click', () => {
  $('add-user-form').reset();
  $('modal-user').hidden = false;
  $('nu-name').focus();
});
$('mu-cancel').addEventListener('click', () => {
  $('modal-user').hidden = true;
});

$('add-user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await registerUser({
    displayName: $('nu-name').value,
    username: $('nu-user').value,
    password: $('nu-pass').value,
    role: $('nu-role').value,
    createdByAdmin: true
  });
  if (!res.ok) {
    toast(res.message, 'error');
    return;
  }
  $('modal-user').hidden = true;
  renderUsersTable();
  toast(
    res.synced ? `Akun @${res.user.username} dibuat & disimpan ke GitHub.` : `Akun @${res.user.username} dibuat lokal.`,
    'success'
  );
});

$('users-tbody').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  const row = e.target.closest('tr[data-uid]');
  if (!btn || !row) return;
  const uid = row.dataset.uid;
  const target = listUsers().find((u) => u.id === uid);
  if (!target) return;

  const act = btn.dataset.act;
  if (act === 'toggle-status') {
    const res = await updateUserAccount(uid, { is_active: !target.is_active }, currentUser);
    if (!res.ok) toast(res.message, 'error');
    else {
      toast(`Akun @${target.username} ${res.user.is_active ? 'diaktifkan' : 'dinonaktifkan'}.`, 'success');
      renderUsersTable();
    }
  } else if (act === 'toggle-role') {
    const nextRole = target.role === 'admin' ? 'member' : 'admin';
    const res = await updateUserAccount(uid, { role: nextRole }, currentUser);
    if (!res.ok) toast(res.message, 'error');
    else {
      toast(`Peran @${target.username} diubah menjadi ${nextRole}.`, 'success');
      renderUsersTable();
    }
  } else if (act === 'delete') {
    const ok = await confirmDialog({
      title: `Hapus akun @${target.username}?`,
      message: 'Akun tidak lagi bisa masuk. QR yang pernah dibuat tetap tersimpan dengan label pembuatnya.',
      confirmText: 'Hapus Akun',
      danger: true
    });
    if (!ok) return;
    const res = await deleteUserAccount(uid, currentUser);
    if (!res.ok) toast(res.message, 'error');
    else {
      toast(`Akun @${target.username} dihapus.`, 'success');
      renderUsersTable();
    }
  }
});

window.addEventListener('load', async () => {
  initLayout();
  currentUser = await requireAuth();
  if (!currentUser) return;

  renderUserChrome(currentUser, () => logoutUser(true));
  $('prof-username').value = '@' + currentUser.username;
  $('prof-name').value = currentUser.display_name || currentUser.username;

  await Promise.all([syncUsersFromGithub(), syncFromGithub()]);
  await initGithubForm();

  if (currentUser.role === 'admin') {
    $('admin-panel').hidden = false;
    const cfg = getAppConfig();
    $('pol-reg').checked = cfg.allow_registration !== false;
    $('pol-approve').checked = Boolean(cfg.require_approval);
    $('pol-vis').value = cfg.member_visibility || 'all';
    renderUsersTable();
  }
});
