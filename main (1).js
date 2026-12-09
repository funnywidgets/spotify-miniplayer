const { app, BrowserWindow, ipcMain, shell, screen } = require('electron');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ---------- config ----------
// Uses PKCE login, so NO client secret is needed (or stored) anywhere.
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || '4e7a61fad6e34e36bac412bef837a1fc';
const REDIRECT_URI = 'http://127.0.0.1:8888/callback';
const SCOPE = 'user-read-currently-playing user-read-playback-state user-modify-playback-state';

if (!app.requestSingleInstanceLock()) app.quit();

const userDir = () => app.getPath('userData');
const tokenFile = () => path.join(userDir(), 'tokens.json');
const settingsFile = () => path.join(userDir(), 'settings.json');

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJson = (f, d) => { try { fs.writeFileSync(f, JSON.stringify(d)); } catch {} };

// ---------- auth (PKCE) ----------
let tokens = null;
let loginPromise = null;
let refreshPromise = null;

const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function tokenRequest(params) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...params }),
  });
  if (!res.ok) throw new Error('token_' + res.status);
  return res.json();
}

function storeTokens(t, previous) {
  tokens = {
    access_token: t.access_token,
    refresh_token: t.refresh_token || (previous && previous.refresh_token),
    expires_at: Date.now() + (t.expires_in - 60) * 1000,
  };
  writeJson(tokenFile(), tokens);
}

function clearTokens() {
  tokens = null;
  try { fs.unlinkSync(tokenFile()); } catch {}
}

function login() {
  if (loginPromise) return loginPromise;
  loginPromise = new Promise((resolve, reject) => {
    const verifier = b64url(crypto.randomBytes(64));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    let timer;

    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, REDIRECT_URI);
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
      const code = u.searchParams.get('code');
      if (!code || u.searchParams.get('state') !== state) {
        res.writeHead(400).end('Login failed. You can close this tab.');
        clearTimeout(timer); server.close(); reject(new Error('auth_denied'));
        return;
      }
      try {
        const t = await tokenRequest({
          grant_type: 'authorization_code', code,
          redirect_uri: REDIRECT_URI, code_verifier: verifier,
        });
        storeTokens(t);
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<body style="font:16px system-ui;padding:40px">Connected to Spotify Mini. You can close this tab.</body>');
        resolve();
      } catch (e) {
        res.writeHead(500).end('Login failed. You can close this tab.');
        reject(e);
      } finally {
        clearTimeout(timer); server.close();
      }
    });
    server.on('error', reject);
    server.listen(8888, '127.0.0.1', () => {
      const url = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
        client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT_URI,
        scope: SCOPE, code_challenge_method: 'S256', code_challenge: challenge, state,
      });
      shell.openExternal(url);
    });
    timer = setTimeout(() => { server.close(); reject(new Error('auth_timeout')); }, 5 * 60 * 1000);
  }).finally(() => { loginPromise = null; });
  return loginPromise;
}

async function accessToken(force = false) {
  if (!tokens) throw new Error('noauth');
  if (!force && Date.now() < tokens.expires_at) return tokens.access_token;
  if (!refreshPromise) {
    const prev = tokens;
    refreshPromise = tokenRequest({ grant_type: 'refresh_token', refresh_token: prev.refresh_token })
      .then((t) => storeTokens(t, prev))
      .catch((e) => { clearTokens(); throw new Error('noauth'); })
      .finally(() => { refreshPromise = null; });
  }
  await refreshPromise;
  return tokens.access_token;
}

async function spotify(method, endpoint, query) {
  let token = await accessToken();
  for (let attempt = 0; attempt < 2; attempt++) {
    const url = 'https://api.spotify.com/v1' + endpoint + (query ? '?' + new URLSearchParams(query) : '');
    const res = await fetch(url, { method, headers: { Authorization: 'Bearer ' + token } });
    if (res.status === 401 && attempt === 0) { token = await accessToken(true); continue; }
    if (res.status === 204) return null;
    if (!res.ok) throw new Error('http_' + res.status);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  return null;
}

// ---------- IPC ----------
ipcMain.handle('state', async () => {
  if (!tokens) { login().catch(() => {}); return { status: 'auth' }; }
  try {
    const d = await spotify('GET', '/me/player', { additional_types: 'episode' });
    if (!d || !d.item) return { status: 'idle' };
    const it = d.item;
    const imgs = (it.album && it.album.images) || it.images || [];
    const img = imgs[1] || imgs[0] || {};
    const artists = it.artists ? it.artists.map((a) => a.name) : [(it.show && it.show.publisher) || ''];
    return {
      status: 'ok',
      playing: !!d.is_playing,
      progress: d.progress_ms || 0,
      track: {
        id: it.id || it.name,
        title: it.name,
        artists: artists.join(', '),
        primary: artists[0] || '',
        album: (it.album && it.album.name) || (it.show && it.show.name) || '',
        duration: it.duration_ms || 0,
        cover: img.url || null,
      },
    };
  } catch (e) {
    if (e.message === 'noauth') return { status: 'auth' };
    return { status: 'error', message: e.message };
  }
});

ipcMain.handle('control', async (_e, action, arg) => {
  try {
    switch (action) {
      case 'play': await spotify('PUT', '/me/player/play'); break;
      case 'pause': await spotify('PUT', '/me/player/pause'); break;
      case 'next': await spotify('POST', '/me/player/next'); break;
      case 'prev': await spotify('POST', '/me/player/previous'); break;
      case 'seek': await spotify('PUT', '/me/player/seek', { position_ms: String(Math.floor(arg)) }); break;
    }
    return true;
  } catch { return false; }
});

ipcMain.handle('queue', async () => {
  try {
    const d = await spotify('GET', '/me/player/queue');
    return ((d && d.queue) || []).slice(0, 5).map((t) => ({
      title: t.name,
      artist: (t.artists && t.artists[0] && t.artists[0].name) || (t.show && t.show.name) || '',
    }));
  } catch { return null; }
});

ipcMain.handle('cover', async (_e, url) => {
  try {
    const res = await fetch(url);
    const buf = Buffer.from(await res.arrayBuffer());
    return 'data:image/jpeg;base64,' + buf.toString('base64');
  } catch { return null; }
});

ipcMain.handle('lyrics', async (_e, { title, artist, album, duration }) => {
  const headers = { 'User-Agent': 'SpotifyMini/1.0' };
  let lrc = '';
  try {
    const q = new URLSearchParams({
      track_name: title, artist_name: artist, album_name: album, duration: String(Math.round(duration / 1000)),
    });
    const r = await fetch('https://lrclib.net/api/get?' + q, { headers, signal: AbortSignal.timeout(6000) });
    if (r.ok) lrc = (await r.json()).syncedLyrics || '';
    if (!lrc) {
      const s = await fetch('https://lrclib.net/api/search?' + new URLSearchParams({ track_name: title, artist_name: artist }),
        { headers, signal: AbortSignal.timeout(6000) });
      if (s.ok) {
        const hit = (await s.json()).find((i) => i.syncedLyrics);
        if (hit) lrc = hit.syncedLyrics;
      }
    }
  } catch { return []; }
  const out = [];
  for (const line of lrc.split(/\r?\n/)) {
    const m = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)/);
    if (m) out.push([(parseInt(m[1], 10) * 60 + parseFloat(m[2])) * 1000, m[3].trim() || '♪']);
  }
  return out.sort((a, b) => a[0] - b[0]);
});

// ---------- preferences ----------
const DEFAULT_PREFS = {
  opCol: 80, opExp: 95,            // opacity (%) compact / expanded
  shrink: true, keepOpen: true,    // island behaviour
  marquee: true, tint: true,       // scrolling long titles / album-art colours
  onTop: true, startup: false,
};
const prefsFile = () => path.join(userDir(), 'prefs.json');
let prefs = { ...DEFAULT_PREFS };

ipcMain.handle('prefs-get', () => prefs);
ipcMain.handle('prefs-set', (_e, patch) => {
  for (const k of Object.keys(patch || {})) {
    if (k in DEFAULT_PREFS && typeof patch[k] === typeof DEFAULT_PREFS[k]) prefs[k] = patch[k];
  }
  writeJson(prefsFile(), prefs);
  if (win && 'onTop' in patch) win.setAlwaysOnTop(!!prefs.onTop, 'floating');
  if ('startup' in patch) {
    try {
      app.setLoginItemSettings({
        openAtLogin: !!prefs.startup,
        path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
      });
    } catch {}
  }
  return prefs;
});

// ---------- window ----------
// The window is a fixed-size, transparent canvas. The card inside it grows/shrinks with CSS,
// so nothing is resized while animating (no flicker). Clicks pass through the empty parts.
const WIN_W = 380, WIN_H = 310;
let win;
let anchor = { cx: 50 + WIN_W / 2, y: 50 };

ipcMain.on('capture', (_e, on) => {
  if (!win) return;
  if (on) win.setIgnoreMouseEvents(false);
  else win.setIgnoreMouseEvents(true, { forward: true });
});
ipcMain.handle('cursor', () => {
  if (!win) return { x: -1, y: -1 };
  const p = screen.getCursorScreenPoint();
  const b = win.getContentBounds();
  return { x: p.x - b.x, y: p.y - b.y };
});
ipcMain.handle('drag-start', () => win.getPosition());
ipcMain.on('drag-to', (_e, x, y) => {
  anchor = { cx: x + WIN_W / 2, y };
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: WIN_W, height: WIN_H });
});
ipcMain.on('drag-end', () => writeJson(settingsFile(), anchor));
ipcMain.on('close', () => app.quit());

function createWindow() {
  const pos = readJson(settingsFile());
  if (pos && typeof pos.cx === 'number') anchor = { cx: pos.cx, y: pos.y };
  else if (pos && typeof pos.x === 'number') anchor = { cx: pos.x + WIN_W / 2, y: pos.y };

  win = new BrowserWindow({
    x: Math.round(anchor.cx - WIN_W / 2), y: Math.round(anchor.y), width: WIN_W, height: WIN_H,
    frame: false, transparent: true, resizable: false, hasShadow: false,
    alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setAlwaysOnTop(!!prefs.onTop, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  tokens = readJson(tokenFile());
  prefs = { ...DEFAULT_PREFS, ...(readJson(prefsFile()) || {}) };
  createWindow();
});
app.on('window-all-closed', () => app.quit());
