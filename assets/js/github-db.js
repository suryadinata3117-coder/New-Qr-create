/* github-db.js - Database-as-Code client using GitHub Contents REST API + static JSON fallback.
   No backend server required; runs 100% on GitHub Pages + GitHub Repository JSON files. */

const GH_CFG_KEY = 'dynamicqr.gh_config';
const GH_TOKEN_KEY = 'dynamicqr.gh_token';

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function decodeBase64Utf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function detectGithubFromLocation() {
  const host = location.hostname.toLowerCase();
  if (!host.endsWith('.github.io')) return null;
  const owner = host.slice(0, -'.github.io'.length);
  const parts = location.pathname.split('/').filter(Boolean);
  const first = parts[0] || '';
  const looksLikeFile = first.includes('.');
  const repo = !first || looksLikeFile ? `${owner}.github.io` : first;
  const basePath = repo === `${owner}.github.io` ? '/' : `/${repo}/`;
  return {
    owner,
    repo,
    branch: 'main',
    pages_base_url: `${location.protocol}//${location.host}${basePath}`
  };
}

export function inferPagesUrl(owner, repo) {
  if (!owner || !repo) return '';
  if (repo.toLowerCase() === `${owner.toLowerCase()}.github.io`) {
    return `https://${owner}.github.io/`;
  }
  return `https://${owner}.github.io/${repo}/`;
}

export function getLocalGhConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(GH_CFG_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

export function saveLocalGhConfig(cfg) {
  const clean = {
    owner: String(cfg.owner || '').trim(),
    repo: String(cfg.repo || '').trim(),
    branch: String(cfg.branch || 'main').trim() || 'main',
    pages_base_url: String(cfg.pages_base_url || '').trim()
  };
  localStorage.setItem(GH_CFG_KEY, JSON.stringify(clean));
  return clean;
}

export function getGhToken() {
  try {
    return localStorage.getItem(GH_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function saveGhToken(token) {
  const clean = String(token || '').trim();
  if (!clean) localStorage.removeItem(GH_TOKEN_KEY);
  else localStorage.setItem(GH_TOKEN_KEY, clean);
}

export async function fetchRepoConfigFile() {
  try {
    const res = await fetch(`data/config.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return {};
    return await res.json();
  } catch {
    return {};
  }
}

export async function resolveGhSettings(repoConfig = null) {
  const fileCfg = repoConfig || (await fetchRepoConfigFile());
  const localCfg = getLocalGhConfig();
  const detected = detectGithubFromLocation();
  const owner = localCfg.owner || fileCfg.github_owner || detected?.owner || '';
  const repo = localCfg.repo || fileCfg.github_repo || detected?.repo || '';
  const branch = localCfg.branch || fileCfg.github_branch || detected?.branch || 'main';
  const pages_base_url = localCfg.pages_base_url || fileCfg.pages_base_url || detected?.pages_base_url || '';
  const token = getGhToken();
  return { owner, repo, branch, pages_base_url, token, fileCfg };
}

export function isLocalHost() {
  const h = location.hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || location.protocol === 'file:';
}

export function hasWriteConfig(settings) {
  return Boolean(settings?.owner && settings?.repo && settings?.token);
}

function ghHeaders(token, extra = {}) {
  const h = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

export async function readGithubJsonWithMeta(path, settings) {
  if (!settings?.owner || !settings?.repo) {
    return { ok: false, reason: 'no_repo', data: null, sha: null };
  }
  const baseEndpoint = `https://api.github.com/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/contents/${path}`;
  const urls = [`${baseEndpoint}?ref=${encodeURIComponent(settings.branch || 'main')}&t=${Date.now()}`, `${baseEndpoint}?t=${Date.now()}`];
  try {
    let res = null;
    for (let i = 0; i < urls.length; i++) {
      res = await fetch(urls[i], {
        headers: ghHeaders(settings.token),
        cache: 'no-store'
      });
      if (res.status !== 404) break;
    }
    if (res.status === 404) {
      return { ok: true, missing: true, data: null, sha: null };
    }
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      return {
        ok: false,
        reason: res.status === 401 || res.status === 403 ? 'auth' : 'api',
        status: res.status,
        message: errBody.message || `HTTP ${res.status}`,
        data: null,
        sha: null
      };
    }
    const payload = await res.json();
    let text = '';
    if (payload.content) {
      text = decodeBase64Utf8(payload.content);
    } else if (payload.download_url) {
      const rawRes = await fetch(`${payload.download_url}?t=${Date.now()}`, { cache: 'no-store' });
      text = await rawRes.text();
    }
    const data = text ? JSON.parse(text) : null;
    return { ok: true, data, sha: payload.sha || null };
  } catch (err) {
    return { ok: false, reason: 'network', message: err.message, data: null, sha: null };
  }
}

export async function readStaticJson(path) {
  const res = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

export async function readDatabaseJson(path, settings = null) {
  const cfg = settings || (await resolveGhSettings());
  // Try GitHub API first if configured (gives instant latest commit without GitHub Pages CDN delay)
  if (cfg.owner && cfg.repo) {
    const apiRes = await readGithubJsonWithMeta(path, cfg);
    if (apiRes.ok && apiRes.data !== null) {
      return { ok: true, source: 'github-api', data: apiRes.data, sha: apiRes.sha };
    }
  }
  // Fallback to static relative JSON (works on GitHub Pages, localhost, etc.)
  try {
    const data = await readStaticJson(path);
    return { ok: true, source: 'static', data, sha: null };
  } catch (err) {
    return { ok: false, source: 'none', data: null, message: err.message };
  }
}

export async function commitJsonFile(path, nextDataOrBuilder, message, settings = null) {
  const cfg = settings || (await resolveGhSettings());
  if (!cfg.owner || !cfg.repo) {
    return { ok: false, reason: 'no_repo', message: 'Repository GitHub belum diatur.' };
  }
  if (!cfg.token) {
    return { ok: false, reason: 'no_token', message: 'Token GitHub (PAT) belum diisi.' };
  }

  const endpoint = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${path}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await readGithubJsonWithMeta(path, cfg);
    if (!current.ok) {
      return { ok: false, reason: current.reason, message: current.message || 'Gagal membaca file di GitHub.' };
    }

    const payloadData =
      typeof nextDataOrBuilder === 'function'
        ? nextDataOrBuilder(current.data)
        : nextDataOrBuilder;

    const jsonText = JSON.stringify(payloadData, null, 2) + '\n';
    const body = {
      message,
      content: encodeBase64Utf8(jsonText),
      branch: cfg.branch || 'main'
    };
    if (current.sha) body.sha = current.sha;

    try {
      const putRes = await fetch(endpoint, {
        method: 'PUT',
        headers: ghHeaders(cfg.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body)
      });
      if (putRes.ok) {
        const resJson = await putRes.json();
        return { ok: true, data: payloadData, commit: resJson.commit?.sha || null };
      }
      const errJson = await putRes.json().catch(() => ({}));
      if ((putRes.status === 409 || putRes.status === 422) && attempt === 0) {
        continue; // SHA conflict, retry once with fresh remote state
      }
      const reason = putRes.status === 401 || putRes.status === 403 ? 'auth' : 'api';
      return { ok: false, reason, status: putRes.status, message: errJson.message || `HTTP ${putRes.status}` };
    } catch (err) {
      return { ok: false, reason: 'network', message: err.message };
    }
  }
  return { ok: false, reason: 'conflict', message: 'Konflik versi file di GitHub. Coba ulangi.' };
}

export async function testGithubConnection(override = null) {
  const cfg = override || (await resolveGhSettings());
  if (!cfg.owner || !cfg.repo) {
    return { ok: false, message: 'Isi username/org pemilik dan nama repository terlebih dahulu.' };
  }
  try {
    const res = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`,
      { headers: ghHeaders(cfg.token), cache: 'no-store' }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, message: data.message || `Repository tidak ditemukan (HTTP ${res.status}).` };
    }
    const canPush = Boolean(data.permissions?.push);
    return {
      ok: true,
      full_name: data.full_name,
      default_branch: data.default_branch,
      private: Boolean(data.private),
      can_push: canPush,
      has_token: Boolean(cfg.token)
    };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}
