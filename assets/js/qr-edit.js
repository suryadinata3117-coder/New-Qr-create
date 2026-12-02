/* qr-edit.js - logika halaman qr-edit.html */
import {
  initLayout,
  toast,
  confirmDialog,
  escapeHtml,
  formatDateTime,
  renderUserChrome,
  icons
} from './utils.js';
import { requireAuth, logoutUser, canManageQr } from './auth.js';
import {
  isValidHttpUrl,
  qrPayloadForEntry,
  drawCanvas,
  toSvg,
  downloadPng,
  downloadSvg
} from './qr-generator.js';
import { getById, updateQr, deleteQr, syncFromGithub } from './storage.js';
import { resolveGhSettings } from './github-db.js';

const $ = (id) => document.getElementById(id);

let currentUser = null;
let currentEntry = null;
let logoData = null;
let pagesBaseUrl = '';

function showErr(el, msg) {
  const e = $(el.id + '-err');
  el.classList.toggle('is-invalid', !!msg);
  e.textContent = msg || '';
  return !msg;
}

function currentPayload() {
  return qrPayloadForEntry(
    {
      id: currentEntry.id,
      qr_mode: $('qr-mode').value,
      destination_url: $('destination_url').value.trim()
    },
    pagesBaseUrl
  );
}

async function renderPreview() {
  const payload = currentPayload();
  $('redirect-url').textContent = payload;
  $('btn-test-open').href = payload;
  const hint = $('edit-mode-hint');
  if (hint) {
    hint.textContent =
      $('qr-mode').value === 'direct'
        ? 'Mode General: QR memuat URL tujuan langsung. Jika URL diubah, unduh/cetak ulang QR baru di samping.'
        : 'Mode Dinamis: QR memuat link redirect.html di GitHub. Perubahan URL tujuan otomatis berlaku pada QR yang sudah dicetak setelah tersinkron ke GitHub.';
  }
  try {
    await drawCanvas($('qr-canvas'), payload, {
      fg: $('fg').value,
      bg: $('bg').value,
      logo: logoData,
      size: 512
    });
  } catch (err) {
    toast(err.message || 'Gagal merender pratinjau.', 'error');
  }
}

function renderHistory(entry) {
  const list = $('history-list');
  const hist = Array.isArray(entry.url_history) ? entry.url_history : [];
  if (hist.length === 0) {
    list.innerHTML = '<li><span class="dot"><i data-lucide="clock"></i></span><span class="what">Belum ada riwayat URL.</span></li>';
    icons();
    return;
  }
  list.innerHTML = hist
    .map(
      (h) => `<li>
      <span class="dot"><i data-lucide="link"></i></span>
      <div>
        <div class="what mono">${escapeHtml(h.url)}</div>
        <div class="when">@${escapeHtml(h.changed_by || 'system')} · ${escapeHtml(formatDateTime(h.changed_at))}</div>
      </div>
    </li>`
    )
    .join('');
  icons();
}

function fillForm(entry) {
  $('qr-id').value = entry.id;
  $('name').value = entry.name || '';
  $('destination_url').value = entry.destination_url || '';
  $('qr-mode').value = entry.qr_mode === 'direct' ? 'direct' : 'dynamic';
  $('is-active').checked = entry.is_active !== false;
  $('description').value = entry.description || '';
  $('fg').value = entry.qr_color || '#0f1b3d';
  $('bg').value = entry.background_color || '#ffffff';
  logoData = entry.logo || null;
  $('btn-clear-logo').hidden = !logoData;
  $('creator-pill').textContent = '@' + (entry.created_by_username || 'system');
  $('edit-sub').textContent = `Kode permanen: ${entry.id} · Dibuat oleh @${entry.created_by_username || 'system'}`;
  renderHistory(entry);
  renderPreview();
}

$('logo').addEventListener('change', () => {
  const file = $('logo').files[0];
  $('logo-err').textContent = '';
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    $('logo-err').textContent = 'Logo harus PNG, JPG, atau WebP.';
    $('logo').value = '';
    return;
  }
  if (file.size > 150 * 1024) {
    $('logo-err').textContent = 'Ukuran logo maksimal 150 KB.';
    $('logo').value = '';
    return;
  }
  const r = new FileReader();
  r.onload = () => {
    logoData = r.result;
    $('btn-clear-logo').hidden = false;
    renderPreview();
  };
  r.readAsDataURL(file);
});

$('btn-clear-logo').addEventListener('click', () => {
  logoData = null;
  $('logo').value = '';
  $('btn-clear-logo').hidden = true;
  renderPreview();
});

['fg', 'bg', 'qr-mode', 'destination_url'].forEach((id) => {
  $(id).addEventListener('input', renderPreview);
});

$('edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const okName = showErr($('name'), $('name').value.trim() ? '' : 'Nama wajib diisi.');
  const okUrl = showErr(
    $('destination_url'),
    isValidHttpUrl($('destination_url').value.trim()) ? '' : 'Masukkan URL lengkap (http:// atau https://).'
  );
  if (!okName || !okUrl) return;

  const btn = $('btn-save');
  btn.disabled = true;
  $('save-state').textContent = 'Menyimpan…';
  $('save-state').classList.remove('ok');

  const res = await updateQr(
    currentEntry.id,
    {
      name: $('name').value.trim(),
      destination_url: $('destination_url').value.trim(),
      qr_mode: $('qr-mode').value,
      is_active: $('is-active').checked,
      description: $('description').value.trim(),
      qr_color: $('fg').value,
      background_color: $('bg').value,
      logo: logoData
    },
    currentUser
  );

  btn.disabled = false;
  if (!res.ok) {
    $('save-state').textContent = '';
    toast('Gagal memperbarui QR Code.', 'error');
    return;
  }
  currentEntry = res.entry;
  renderHistory(currentEntry);
  renderPreview();
  $('save-state').textContent = res.synced ? 'Tersimpan ke GitHub' : 'Tersimpan lokal';
  $('save-state').classList.add('ok');
  toast(
    res.synced ? 'Perubahan disimpan & di-commit ke GitHub.' : 'Perubahan disimpan secara lokal.',
    res.synced ? 'success' : 'info'
  );
});

$('btn-delete').addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: `Hapus QR ${currentEntry.id}?`,
    message: 'QR ini akan dihapus permanen dari daftar dan database.',
    confirmText: 'Hapus',
    danger: true
  });
  if (!ok) return;
  const res = await deleteQr(currentEntry.id, currentUser);
  if (!res.ok) {
    toast('Gagal menghapus QR.', 'error');
    return;
  }
  toast('QR dihapus.', 'success');
  location.replace('dashboard.html');
});

$('btn-png').addEventListener('click', async () => {
  const c = document.createElement('canvas');
  await drawCanvas(c, currentPayload(), {
    fg: $('fg').value,
    bg: $('bg').value,
    logo: logoData,
    size: 1024
  });
  downloadPng(c, currentEntry.id);
});

$('btn-svg').addEventListener('click', () => {
  downloadSvg(
    toSvg(currentPayload(), { fg: $('fg').value, bg: $('bg').value, logo: logoData }),
    currentEntry.id
  );
});

window.addEventListener('load', async () => {
  initLayout();
  currentUser = await requireAuth();
  if (!currentUser) return;
  renderUserChrome(currentUser, () => logoutUser(true));

  const gh = await resolveGhSettings();
  pagesBaseUrl = gh.pages_base_url || '';

  await syncFromGithub();
  const id = new URLSearchParams(location.search).get('id');
  const entry = id ? getById(id) : null;

  if (!entry) {
    $('edit-error').hidden = false;
    icons();
    return;
  }

  if (!canManageQr(currentUser, entry)) {
    $('edit-err-title').textContent = 'Akses ditolak';
    $('edit-err-msg').textContent = `QR "${entry.id}" dibuat oleh @${entry.created_by_username || 'user lain'}. Hanya pembuatnya atau Admin yang dapat mengubahnya.`;
    $('edit-error').hidden = false;
    icons();
    return;
  }

  currentEntry = entry;
  $('edit-grid').hidden = false;
  fillForm(entry);
});
