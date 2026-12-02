/* qr-create.js - logika halaman qr-create.html */
import { initLayout, toast, renderUserChrome, icons } from './utils.js';
import { requireAuth, logoutUser } from './auth.js';
import {
  isValidHttpUrl,
  isValidId,
  qrPayloadForEntry,
  drawCanvas,
  toSvg,
  downloadPng,
  downloadSvg
} from './qr-generator.js';
import { addQr, getById, nextFreeId, syncFromGithub } from './storage.js';
import { resolveGhSettings, hasWriteConfig, isLocalHost } from './github-db.js';

const $ = (id) => document.getElementById(id);
const f = {
  name: $('name'),
  id: $('qr-id'),
  desc: $('description'),
  url: $('destination_url'),
  mode: $('qr-mode'),
  fg: $('fg'),
  bg: $('bg'),
  logo: $('logo')
};
let logoData = null;
let saved = false;
let renderToken = 0;
let currentUser = null;
let pagesBaseUrl = '';
let ghWriteReady = false;

function updateDynamicWarning() {
  const warn = $('dynamic-warning');
  if (!warn) return;
  if (f.mode.value !== 'dynamic') {
    warn.hidden = true;
    return;
  }
  if (isLocalHost() && !pagesBaseUrl) {
    warn.innerHTML = '<strong>Perhatian Mode Dinamis di Localhost:</strong> Anda sedang membuka aplikasi dari komputer lokal dan belum mengisi <b>URL GitHub Pages</b> di <a href="users.html#github-settings">Akun &amp; GitHub</a>. QR Dinamis akan mengarah ke <code>localhost</code> dan tidak bisa dibuka dari HP lain. Gunakan mode <b>General</b> atau isi URL GitHub Pages terlebih dahulu.';
    warn.hidden = false;
  } else if (!ghWriteReady) {
    warn.innerHTML = '<strong>Catatan Mode Dinamis:</strong> Token GitHub belum terhubung di <a href="users.html#github-settings">Akun &amp; GitHub</a>. QR tetap membawa link fallback <code>&amp;to=</code> agar bisa dibuka di perangkat lain, namun perubahan tujuan di masa depan hanya tersinkron ke semua perangkat jika Token GitHub dihubungkan.';
    warn.hidden = false;
  } else {
    warn.hidden = true;
  }
}

function showErr(el, msg) {
  const e = $(el.id + '-err');
  el.classList.toggle('is-invalid', !!msg);
  e.textContent = msg || '';
  return !msg;
}

function validate() {
  let ok = true;
  ok = showErr(f.name, f.name.value.trim() ? '' : 'Nama wajib diisi.') && ok;
  let idMsg = isValidId(f.id.value.trim()) ? '' : 'Kode 3-32 karakter: huruf, angka, - atau _.';
  if (!idMsg && !saved && getById(f.id.value.trim())) idMsg = 'Kode ini sudah dipakai. Pilih kode lain.';
  ok = showErr(f.id, idMsg) && ok;
  ok =
    showErr(
      f.url,
      isValidHttpUrl(f.url.value.trim()) ? '' : 'Masukkan URL lengkap yang diawali http:// atau https://'
    ) && ok;
  return ok;
}

function opts() {
  return { fg: f.fg.value, bg: f.bg.value, logo: logoData };
}

function currentPayload() {
  return qrPayloadForEntry(
    {
      id: f.id.value.trim(),
      qr_mode: f.mode.value,
      destination_url: f.url.value.trim()
    },
    pagesBaseUrl
  );
}

function lum(hex) {
  const c = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

function checkContrast() {
  const a = lum(f.fg.value);
  const b = lum(f.bg.value);
  const r = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const bad = a >= b || r < 4;
  const h = $('color-hint');
  h.classList.toggle('warn', bad);
  h.textContent = bad
    ? 'Kontras rendah atau QR lebih terang dari latar: QR mungkin sulit dipindai.'
    : 'Pakai kontras tinggi: QR gelap di atas latar terang paling mudah dipindai.';
}

async function render() {
  const token = ++renderToken;
  const id = f.id.value.trim();
  const isDirect = f.mode.value === 'direct';
  const urlVal = f.url.value.trim();
  const ready = isValidId(id) && (!isDirect || isValidHttpUrl(urlVal));
  const payload = ready ? currentPayload() : '';
  const canvas = $('qr-canvas');

  $('btn-png').disabled = $('btn-svg').disabled = $('btn-json').disabled = !ready;
  $('redirect-url').textContent = ready ? payload : '-';
  $('target-url-preview').textContent = isValidHttpUrl(urlVal) ? urlVal : '-';
  checkContrast();

  if (!ready) {
    canvas.hidden = true;
    $('preview-empty').hidden = false;
    $('preview-msg').className = '';
    $('preview-msg').textContent = isDirect
      ? 'Masukkan URL tujuan yang valid untuk melihat QR langsung.'
      : id
      ? 'Kode harus 3-32 karakter: huruf, angka, - atau _.'
      : 'Isi kode pendek untuk melihat QR.';
    return;
  }

  try {
    await drawCanvas(canvas, payload, { ...opts(), size: 512 });
    if (token !== renderToken) return;
    canvas.hidden = false;
    $('preview-empty').hidden = true;
  } catch (err) {
    console.error(err);
    canvas.hidden = true;
    $('preview-empty').hidden = false;
    $('btn-png').disabled = $('btn-svg').disabled = true;
    $('preview-msg').className = 'preview-err';
    $('preview-msg').textContent = err.message || 'Gagal membuat QR.';
  }
}

f.logo.addEventListener('change', () => {
  const file = f.logo.files[0];
  logoData = null;
  $('logo-err').textContent = '';
  if (!file) {
    render();
    return;
  }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    $('logo-err').textContent = 'Logo harus PNG, JPG, atau WebP.';
    f.logo.value = '';
    render();
    return;
  }
  if (file.size > 150 * 1024) {
    $('logo-err').textContent = 'Ukuran logo maksimal 150 KB.';
    f.logo.value = '';
    render();
    return;
  }
  const r = new FileReader();
  r.onload = () => {
    logoData = r.result;
    render();
  };
  r.readAsDataURL(file);
});

[f.id, f.fg, f.bg, f.mode].forEach((el) =>
  el.addEventListener('input', () => {
    markDirty();
    render();
  })
);
f.mode.addEventListener('change', () => {
  $('mode-hint').innerHTML =
    f.mode.value === 'direct'
      ? 'QR langsung berisi URL tujuan Anda, sehingga dapat dipindai dari HP/perangkat mana saja tanpa bergantung pada server atau sinkronisasi.'
      : 'Saat dipindai, <code>redirect.html</code> membaca <code>data/qr-codes.json</code> di GitHub lalu mengalihkan ke URL tujuan terbaru (dilengkapi fallback <code>&amp;to=</code>).';
  updateDynamicWarning();
  render();
});
f.url.addEventListener('input', () => {
  markDirty();
  render();
});
f.name.addEventListener('input', () => {
  markDirty();
  if (!f.id.dataset.touched && !saved) {
    const base = (f.name.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'QR').padEnd(2, 'X') + '001';
    f.id.value = nextFreeId(base);
    render();
  }
});
f.id.addEventListener('input', () => {
  f.id.dataset.touched = '1';
});
[f.name, f.desc, f.logo].forEach((el) => el.addEventListener('input', markDirty));

function setState(msg, ok) {
  const s = $('save-state');
  s.textContent = msg || '';
  s.classList.toggle('ok', !!ok);
}
function markDirty() {
  if (saved) return;
  setState('');
}

function buildEntry() {
  const now = new Date().toISOString();
  return {
    id: f.id.value.trim(),
    name: f.name.value.trim(),
    description: f.desc.value.trim(),
    destination_url: f.url.value.trim(),
    qr_mode: f.mode.value,
    is_active: true,
    qr_color: f.fg.value,
    background_color: f.bg.value,
    logo: logoData,
    created_by: currentUser?.id || '',
    created_by_username: currentUser?.username || '',
    created_by_name: currentUser?.display_name || '',
    created_at: now,
    updated_at: now
  };
}

function lockForm(on) {
  saved = on;
  f.id.readOnly = on;
  $('btn-save').hidden = on;
  $('btn-new').hidden = !on;
  $('btn-dash').hidden = !on;
  $('btn-test-open').hidden = !on;
  if (on) {
    $('btn-test-open').href = currentPayload();
  }
}

$('qr-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (saved || !validate()) return;
  const btn = $('btn-save');
  btn.disabled = true;
  setState('Menyimpan…', false);

  const res = await addQr(buildEntry(), currentUser);
  btn.disabled = false;

  if (!res.ok) {
    setState('', false);
    if (res.reason === 'duplicate') showErr(f.id, 'Kode ini sudah dipakai. Pilih kode lain.');
    else toast('Gagal menyimpan: penyimpanan browser penuh atau diblokir.', 'error');
    return;
  }
  lockForm(true);
  setState(res.synced ? 'Tersimpan ke GitHub: ' + f.id.value.trim() : 'Tersimpan lokal: ' + f.id.value.trim(), true);
  toast(
    res.synced
      ? `QR "${f.name.value.trim()}" disimpan & di-commit ke GitHub.`
      : `QR "${f.name.value.trim()}" disimpan lokal. Hubungkan Token GitHub di menu Akun & GitHub untuk sync.`,
    res.synced ? 'success' : 'info',
    4500
  );
  icons();
});

$('btn-new').addEventListener('click', () => {
  lockForm(false);
  [f.name, f.url, f.desc].forEach((el) => (el.value = ''));
  f.logo.value = '';
  logoData = null;
  delete f.id.dataset.touched;
  f.id.value = nextFreeId('QR001');
  setState('');
  render();
  f.name.focus();
});

$('btn-png').addEventListener('click', async () => {
  try {
    const c = document.createElement('canvas');
    await drawCanvas(c, currentPayload(), { ...opts(), size: 1024 });
    downloadPng(c, f.id.value.trim());
  } catch (err) {
    toast(err.message, 'error');
  }
});

$('btn-svg').addEventListener('click', () => {
  try {
    downloadSvg(toSvg(currentPayload(), opts()), f.id.value.trim());
  } catch (err) {
    toast(err.message, 'error');
  }
});

$('btn-json').addEventListener('click', async () => {
  if (!validate()) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(buildEntry(), null, 2));
    toast('Data QR disalin ke clipboard.', 'success');
  } catch {
    toast('Gagal menyalin. Izinkan akses clipboard di browser.', 'error');
  }
});

window.addEventListener('load', async () => {
  initLayout();
  currentUser = await requireAuth();
  if (!currentUser) return;

  renderUserChrome(currentUser, () => logoutUser(true));
  $('create-sub').textContent = `Dibuat atas nama akun @${currentUser.username} (${currentUser.display_name}).`;

  const gh = await resolveGhSettings();
  pagesBaseUrl = gh.pages_base_url || '';
  ghWriteReady = hasWriteConfig(gh);

  await syncFromGithub();
  f.id.value = nextFreeId('QR001');
  updateDynamicWarning();
  render();
});
