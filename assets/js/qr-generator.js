/* qr-generator.js - render QR ke canvas/SVG, unduh PNG/SVG. Memakai library global `qrcode` (qrcode-generator). */
export function isValidHttpUrl(v) {
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidId(v) {
  return /^[A-Za-z0-9_-]{3,32}$/.test(v);
}

export function redirectUrl(id, baseUrlOverride = '', fallbackUrl = '') {
  const cleanBase = String(baseUrlOverride || '').trim();
  const base = cleanBase ? (cleanBase.endsWith('/') ? cleanBase : cleanBase + '/') : location.href;
  const u = new URL('redirect.html?id=' + encodeURIComponent(id), base);
  if (isValidHttpUrl(fallbackUrl) && fallbackUrl.length <= 700) {
    u.searchParams.set('to', fallbackUrl);
  }
  return u.href;
}

export function qrPayloadForEntry(entry, baseUrlOverride = '') {
  if (entry?.qr_mode === 'direct' && isValidHttpUrl(entry.destination_url)) {
    return entry.destination_url;
  }
  return redirectUrl(entry?.id || '', baseUrlOverride, entry?.destination_url || '');
}

function matrix(text, ecl = 'M') {
  if (typeof window.qrcode !== 'function') {
    throw new Error('Library QR belum termuat. Muat ulang halaman.');
  }
  const q = window.qrcode(0, ecl);
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const m = [];
  for (let r = 0; r < n; r++) {
    m.push([]);
    for (let c = 0; c < n; c++) m[r].push(q.isDark(r, c));
  }
  return m;
}

const MARGIN = 4;
const LOGO_RATIO = 0.22;

export function drawCanvas(canvas, text, { fg = '#000000', bg = '#ffffff', logo = null, size = 512 } = {}) {
  const m = matrix(text, logo ? 'H' : 'M');
  const n = m.length;
  const cell = size / (n + MARGIN * 2);
  canvas.width = canvas.height = size;
  const x = canvas.getContext('2d');
  x.fillStyle = bg;
  x.fillRect(0, 0, size, size);
  x.fillStyle = fg;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (m[r][c]) {
        x.fillRect(Math.floor((c + MARGIN) * cell), Math.floor((r + MARGIN) * cell), Math.ceil(cell), Math.ceil(cell));
      }
    }
  }
  if (!logo) return Promise.resolve();
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      const s = size * LOGO_RATIO;
      const p = s * 0.12;
      const o = (size - s) / 2;
      x.fillStyle = bg;
      x.fillRect(o - p, o - p, s + p * 2, s + p * 2);
      x.drawImage(img, o, o, s, s);
      res();
    };
    img.onerror = res;
    img.src = logo;
  });
}

function escAttr(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function toSvg(text, { fg = '#000000', bg = '#ffffff', logo = null } = {}) {
  const m = matrix(text, logo ? 'H' : 'M');
  const n = m.length;
  const t = n + MARGIN * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (m[r][c]) d += `M${c + MARGIN} ${r + MARGIN}h1v1h-1z`;
    }
  }
  let extra = '';
  if (logo) {
    const s = t * LOGO_RATIO;
    const p = s * 0.12;
    const o = (t - s) / 2;
    extra = `<rect x="${o - p}" y="${o - p}" width="${s + p * 2}" height="${s + p * 2}" fill="${escAttr(bg)}"/><image href="${escAttr(logo)}" x="${o}" y="${o}" width="${s}" height="${s}"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${t} ${t}" shape-rendering="crispEdges"><rect width="${t}" height="${t}" fill="${escAttr(bg)}"/><path d="${d}" fill="${escAttr(fg)}"/>${extra}</svg>`;
}

function save(blob, name) {
  if (!blob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function downloadPng(canvas, name) {
  canvas.toBlob((b) => save(b, name + '.png'), 'image/png');
}

export function downloadSvg(svg, name) {
  save(new Blob([svg], { type: 'image/svg+xml' }), name + '.svg');
}
