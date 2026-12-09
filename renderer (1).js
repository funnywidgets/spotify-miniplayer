const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const BASE_H = 66;
const PANEL_H = { lyrics: 80, queue: 142, settings: 240 };
const EXP_W = 380, COL_W = 155;
const COL_TEXT_W = COL_W - 44 - 10;   // text area inside the collapsed pill
const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
};

let prefs = { opCol: 80, opExp: 95, shrink: true, keepOpen: true, marquee: true, tint: true, onTop: true, startup: false };
const cur = { id: null, track: null, playing: false, progress: 0, duration: 0, at: performance.now() };
let panel = null;
let lyr = { id: null, status: 'idle', lines: [] };
let lastIdx = -2;
let seeking = false, seekFrac = 0, ignoreUntil = 0;

const fmt = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};
const nowMs = () => {
  const n = cur.progress + (cur.playing ? performance.now() - cur.at : 0);
  return cur.duration ? Math.min(n, cur.duration) : n;
};
const setPlayIcon = () => { $('play').innerHTML = cur.playing ? ICON.pause : ICON.play; };
setPlayIcon();

// ---------- title / artist (scrolls inside the pill when too long) ----------
const mctx = document.createElement('canvas').getContext('2d');
const FIELDS = { title: [11.5, 600], artist: [10, 400] };
function setField(id, text, force) {
  const el = $(id), span = el.firstElementChild;
  if (span.textContent === text && !force) return;   // never restart the scroll needlessly
  span.textContent = text;
  el.classList.remove('marq');
  if (!prefs.marquee || !text) return;
  const [size, weight] = FIELDS[id];
  mctx.font = `${weight} ${size}px ${getComputedStyle(document.body).fontFamily}`;
  const over = Math.ceil(mctx.measureText(text).width) - COL_TEXT_W;
  if (over > 2) {
    el.style.setProperty('--shift', -(over + 4) + 'px');
    el.style.setProperty('--dur', Math.max(4, over / 17).toFixed(1) + 's');
    void el.offsetWidth;
    el.classList.add('marq');
  }
}
const setText = (t, a) => { setField('title', t); setField('artist', a); };
const refreshMarquee = () => { for (const id of ['title', 'artist']) setField(id, $(id).firstElementChild.textContent, true); };

// ---------- theme from cover art ----------
let lastRGB = [48, 48, 48];
function paintBg() {
  const [r, g, b] = prefs.tint ? lastRGB : [48, 48, 48];
  root.style.setProperty('--bg', `${Math.round(r * .45)} ${Math.round(g * .45)} ${Math.round(b * .45)}`);
}
function setBg(rgb) { lastRGB = rgb; paintBg(); }
function avgColor(img) {
  const c = document.createElement('canvas');
  c.width = c.height = 8;
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0, 8, 8);
  const d = x.getImageData(0, 0, 8, 8).data;
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
  const n = d.length / 4;
  return [r / n, g / n, b / n];
}
async function loadCover(url) {
  const img = $('cover');
  if (!url) { img.removeAttribute('src'); setBg([48, 48, 48]); return; }
  const data = await api.cover(url);
  if (!data) return;
  img.onload = () => setBg(avgColor(img));
  img.src = data;
}

// ---------- polling ----------
function goIdle(title, artist) {
  if (cur.id !== null) { cur.id = null; cur.track = null; $('cover').removeAttribute('src'); setBg([48, 48, 48]); }
  cur.playing = false; cur.progress = 0; cur.duration = 0;
  lyr = { id: null, status: 'idle', lines: [] };
  setPlayIcon(); setText(title, artist); renderLyrics(true);
}

function applyTrack(s) {
  const t = s.track;
  if (Date.now() >= ignoreUntil) { cur.progress = s.progress; cur.at = performance.now(); cur.playing = s.playing; }
  cur.duration = t.duration;
  setPlayIcon();
  setText(t.title, t.artists);
  if (t.id !== cur.id) {
    cur.id = t.id; cur.track = t;
    loadCover(t.cover);
    lyr = { id: null, status: 'idle', lines: [] };
    lastIdx = -2;
    if (panel === 'lyrics') loadLyrics();
    if (panel === 'queue') loadQueue();
  }
}

let delay = 2500;
async function refresh() {
  try {
    const s = await api.state();
    delay = 2500;
    if (s.status === 'ok') applyTrack(s);
    else if (s.status === 'idle') goIdle('Nothing playing', 'Start playback in Spotify');
    else if (s.status === 'auth') { delay = 1500; goIdle('Connecting to Spotify', 'Approve access in your browser'); }
    else goIdle('Can’t reach Spotify', s.message || 'Retrying…');
  } catch (e) {
    goIdle('Can’t reach Spotify', 'Retrying…');
  }
}
(async function loop() { await refresh(); setTimeout(loop, delay); })();

// ---------- progress bar & seeking ----------
const bar = $('bar');
const fracOf = (e) => {
  const r = bar.getBoundingClientRect();
  return Math.min(1, Math.max(0, (e.clientX - r.left - 12) / (r.width - 24)));
};
function showTip(e) {
  const f = fracOf(e), tip = $('tip');
  tip.textContent = fmt(f * cur.duration);
  const x = 12 + f * (bar.clientWidth - 24) - tip.offsetWidth / 2;
  tip.style.left = Math.max(4, Math.min(bar.clientWidth - tip.offsetWidth - 4, x)) + 'px';
  tip.style.opacity = 1;
}
function paint() {
  const f = seeking ? seekFrac : (cur.duration ? nowMs() / cur.duration : 0);
  const p = (Math.min(1, Math.max(0, f)) * 100) + '%';
  $('fill').style.width = p;
  $('knob').style.left = p;
}
bar.addEventListener('pointerdown', (e) => {
  if (!cur.duration) return;
  bar.setPointerCapture(e.pointerId);
  seeking = true; bar.classList.add('seek');
  seekFrac = fracOf(e); paint(); showTip(e);
});
bar.addEventListener('pointermove', (e) => {
  if (!cur.duration) return;
  if (seeking) { seekFrac = fracOf(e); paint(); }
  showTip(e);
});
bar.addEventListener('pointerup', (e) => {
  if (!seeking) return;
  seeking = false; bar.classList.remove('seek');
  const ms = Math.floor(fracOf(e) * cur.duration);
  cur.progress = ms; cur.at = performance.now();
  ignoreUntil = Date.now() + 1500;
  api.control('seek', ms);
  paint();
  $('tip').style.opacity = 0;
});
bar.addEventListener('pointerleave', () => { if (!seeking) $('tip').style.opacity = 0; });

// ---------- playback buttons ----------
$('play').onclick = () => {
  cur.progress = nowMs(); cur.at = performance.now();
  cur.playing = !cur.playing; setPlayIcon();
  ignoreUntil = Date.now() + 1200;
  api.control(cur.playing ? 'play' : 'pause');
};
$('next').onclick = async () => { await api.control('next'); setTimeout(refresh, 450); };
$('prev').onclick = async () => { await api.control('prev'); setTimeout(refresh, 450); };
$('closeBtn').onclick = () => api.close();

// ---------- island: shrink / expand (CSS only, the window never resizes) ----------
const expH = () => BASE_H + (panel ? PANEL_H[panel] : 0);
let expanded = false, hovering = false, leaveTimer = null;
let pressed = false, drag = null;
const locked = () => pressed || !!drag || seeking;

function updateShift() {
  // keep the expanded card on screen when the pill sits near a screen edge
  const left = window.screenX, aL = screen.availLeft || 0, aW = screen.availWidth || 0;
  if (!aW) return;
  const clamped = Math.max(aL, Math.min(left, aL + aW - EXP_W));
  root.style.setProperty('--sx', (clamped - left) + 'px');
}
function setExpanded(v) {
  if (v === expanded) return;
  expanded = v;
  if (v) {
    updateShift();
    root.style.setProperty('--eh', expH() + 'px');
    document.body.classList.remove('collapsed');
  } else {
    document.body.classList.add('collapsed');
    root.style.setProperty('--sx', '0px');
  }
}
function maybeCollapse() {
  if (hovering || locked()) return;
  if (!prefs.shrink) return;
  if (panel && prefs.keepOpen) return;
  setExpanded(false);
}
const scheduleCollapse = () => { clearTimeout(leaveTimer); leaveTimer = setTimeout(maybeCollapse, 350); };

// The window is a big transparent canvas: clicks only land on it while the pointer is over the card.
function pointInCard(x, y) {
  const r = $('card').getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}
function setHover(v) {
  if (v === hovering) return;
  hovering = v;
  api.capture(v);
  if (v) { clearTimeout(leaveTimer); setExpanded(true); }
  else scheduleCollapse();
}
document.addEventListener('mousemove', (e) => setHover(locked() || pointInCard(e.clientX, e.clientY)));
root.addEventListener('mouseleave', () => { if (!locked()) setHover(false); });
// safety net: also ask the OS where the cursor is
setInterval(async () => {
  if (locked()) return;
  try { const p = await api.cursor(); setHover(pointInCard(p.x, p.y)); } catch {}
}, 90);

// ---------- panels ----------
function setPanel(name) {
  panel = panel === name ? null : name;
  for (const n of ['lyrics', 'queue', 'settings']) {
    document.body.classList.toggle(n, panel === n);
    $(n + 'Btn').classList.toggle('on', panel === n);
  }
  root.style.setProperty('--eh', expH() + 'px');
  if (panel === 'lyrics') loadLyrics();
  if (panel === 'queue') loadQueue();
  if (!panel && !hovering) scheduleCollapse();
}
$('lyricsBtn').onclick = () => setPanel('lyrics');
$('queueBtn').onclick = () => setPanel('queue');
$('settingsBtn').onclick = () => setPanel('settings');

// ---------- lyrics (only fetched once the panel is opened) ----------
function setLy(prev, curr, next) {
  $('lPrev').textContent = prev;
  $('lNext').textContent = next;
  const el = $('lCurr');
  el.textContent = curr;
  el.classList.remove('swap'); void el.offsetWidth; el.classList.add('swap');
}
async function loadLyrics() {
  const t = cur.track;
  if (!t) { renderLyrics(true); return; }
  if (lyr.id === cur.id) { renderLyrics(true); return; }
  const id = cur.id;
  lyr = { id, status: 'loading', lines: [] };
  renderLyrics(true);
  const lines = await api.lyrics({ title: t.title, artist: t.primary, album: t.album, duration: t.duration });
  if (lyr.id !== id) return;
  lyr.lines = lines || [];
  lyr.status = lyr.lines.length ? 'ok' : 'none';
  lastIdx = -2;
  renderLyrics(true);
}
function renderLyrics(force) {
  if (panel !== 'lyrics') return;
  if (lyr.status !== 'ok') {
    const msg = !cur.track ? 'Nothing playing' : lyr.status === 'loading' ? 'Finding lyrics…' : 'No synced lyrics for this track';
    if (force) setLy('', msg, '');
    return;
  }
  const now = nowMs(), L = lyr.lines;
  let idx = -1;
  for (let i = 0; i < L.length; i++) { if (now >= L[i][0]) idx = i; else break; }
  if (!force && idx === lastIdx) return;
  lastIdx = idx;
  setLy(idx > 0 ? L[idx - 1][1] : '', idx >= 0 ? L[idx][1] : '♪', L[idx + 1] ? L[idx + 1][1] : '');
}

// ---------- queue ----------
async function loadQueue() {
  const list = $('qList');
  const items = await api.queue();
  list.replaceChildren();
  if (!items || !items.length) {
    const d = document.createElement('div');
    d.className = 'q empty';
    d.textContent = items ? 'Queue is empty' : 'Couldn’t load the queue';
    list.appendChild(d);
    return;
  }
  for (const it of items) {
    const row = document.createElement('div');
    row.className = 'q';
    const b = document.createElement('b'); b.textContent = it.title;
    const s = document.createElement('span'); s.textContent = it.artist;
    row.append(b, s);
    list.appendChild(row);
  }
}

// ---------- settings ----------
function applyLook() {
  root.style.setProperty('--op-col', prefs.opCol / 100);
  root.style.setProperty('--op-exp', prefs.opExp / 100);
  for (const k of ['opCol', 'opExp']) {
    const el = $(k);
    el.value = prefs[k];
    el.style.setProperty('--p', ((prefs[k] - 30) / 70 * 100) + '%');
    $(k + 'V').textContent = prefs[k] + '%';
  }
  document.querySelectorAll('.sw').forEach((b) => b.classList.toggle('on', !!prefs[b.dataset.k]));
  paintBg();
}
function applyBehavior() {
  refreshMarquee();
  if (!prefs.shrink) { clearTimeout(leaveTimer); setExpanded(true); }
  else if (!hovering) scheduleCollapse();
}
for (const k of ['opCol', 'opExp']) {
  const el = $(k);
  el.addEventListener('input', () => { prefs[k] = +el.value; applyLook(); });
  el.addEventListener('change', () => api.prefsSet({ [k]: prefs[k] }));
}
document.querySelectorAll('.sw').forEach((b) => {
  b.onclick = () => {
    const k = b.dataset.k;
    prefs[k] = !prefs[k];
    api.prefsSet({ [k]: prefs[k] });
    applyLook(); applyBehavior();
  };
});
applyLook();
api.prefsGet().then((p) => { prefs = { ...prefs, ...p }; applyLook(); applyBehavior(); }).catch(() => {});

// ---------- frame tick ----------
setInterval(() => { paint(); renderLyrics(false); }, 250);

// ---------- dragging the window ----------
$('card').addEventListener('mousedown', async (e) => {
  if (e.button !== 0 || e.target.closest('button, #bar, input, #settings')) return;
  pressed = true;
  const [x, y] = await api.dragStart();
  if (!pressed) return;
  drag = { x, y, sx: e.screenX, sy: e.screenY };
});
window.addEventListener('mousemove', (e) => {
  if (drag) api.dragTo(drag.x + e.screenX - drag.sx, drag.y + e.screenY - drag.sy);
});
window.addEventListener('mouseup', () => {
  pressed = false;
  if (drag) { drag = null; api.dragEnd(); }
});
