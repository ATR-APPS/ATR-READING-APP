/* --------------------------------------------------------------------------
   Letras: busca una canción (o sigue lo que suena en Spotify) y muestra la
   letra sincronizada y traducida.

     Spotify  → qué canción suena y en qué segundo va (login oficial, PKCE:
                sin servidor ni secreto; el Client ID es el de tu app en
                developer.spotify.com).
     LRCLIB   → la letra con tiempos por línea (lrclib.net, gratis).
     Opus-MT  → la traducción, con un traductor propio que corre en el
                teléfono, sin internet (una vez por canción; se guarda).

   Para gastar pocos datos: Spotify se consulta cada 5 s sólo con esta
   pantalla abierta y el segundo exacto se calcula en el teléfono. Letra y
   traducción se guardan en IndexedDB y no se vuelven a pedir.
   -------------------------------------------------------------------------- */

import * as db from './db.js';
import { translateSong, TR_VERSION } from './lyrics-tr.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Client ID de la app de Spotify (público: con PKCE no hay secreto).
// Con él puesto, el usuario sólo ve «Conectar Spotify».
const CLIENT_ID = '762a1873495f40e08f85f760478ee7cb';

const PREFS_KEY = 'atr-reading:lyrics';
const AUTH_KEY = 'atr-reading:spotify';
const PKCE_KEY = 'atr-reading:spotify-pkce';
const SCOPES = 'user-read-currently-playing user-read-playback-state';
// La misma dirección exacta debe estar en «Redirect URIs» de la app de Spotify.
const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');
const POLL_MS = 5000;
const LEAD_MS = 250; // Spotify informa la posición con un poco de retraso

const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } };

const FS_MIN = 16;
const FS_MAX = 40;
const prefs = { tr: true, trTop: false, follow: true, fs: 23, ...load(PREFS_KEY, {}), cid: CLIENT_ID };
// Cuentas vinculadas: { list: [{ id, name, access, refresh, exp }], active: id }.
const accts = (() => {
  const d = load(AUTH_KEY, null);
  if (d && d.list) return d;
  // Formato anterior: una sola cuenta.
  return d && d.access ? { list: [{ id: d.id || 'cuenta', ...d }], active: d.id || 'cuenta' } : { list: [], active: null };
})();
let auth = accts.list.find((a) => a.id === accts.active) || accts.list[0] || null;
const persist = () => save(AUTH_KEY, accts);
let ui = { toast: () => {}, openSheet: () => {}, closeSheet: () => {}, alertDialog: async () => ({}) };

/* ------------------------------- Login (PKCE) ------------------------------- */

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomStr = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));

async function login() {
  if (!prefs.cid) return;
  const verifier = randomStr(48);
  const state = randomStr(12);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  save(PKCE_KEY, { verifier, state, cid: prefs.cid });
  const q = new URLSearchParams({
    client_id: prefs.cid,
    response_type: 'code',
    redirect_uri: REDIRECT,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    scope: SCOPES,
    state,
    // Para poder vincular otra cuenta: Spotify pregunta en vez de entrar directo.
    show_dialog: 'true',
  });
  location.assign('https://accounts.spotify.com/authorize?' + q);
}

async function tokenRequest(params) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  if (!res.ok) throw new Error('token ' + res.status);
  return res.json();
}

function storeTokens(t) {
  auth.access = t.access_token;
  if (t.refresh_token) auth.refresh = t.refresh_token;
  auth.exp = Date.now() + (t.expires_in - 60) * 1000;
  persist();
}

function useAccount(id) {
  auth = accts.list.find((a) => a.id === id) || accts.list[0] || null;
  accts.active = auth ? auth.id : null;
  persist();
}

/** Quita la cuenta activa; queda la siguiente vinculada (si hay). */
function logout() {
  if (!auth) return;
  accts.list = accts.list.filter((a) => a !== auth);
  useAccount(accts.list[0] && accts.list[0].id);
}

/** Vuelta del login de Spotify (?code=…). Devuelve true si había que atenderla. */
async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return false;
  const pk = load(PKCE_KEY, null);
  history.replaceState(null, '', REDIRECT);
  try { localStorage.removeItem(PKCE_KEY); } catch { /* */ }
  if (q.has('error') || !pk || pk.state !== q.get('state')) {
    if (q.get('error') !== 'access_denied') ui.toast('No se pudo conectar');
    return true;
  }
  const prev = auth;
  try {
    const t = await tokenRequest({
      grant_type: 'authorization_code',
      code: q.get('code'),
      redirect_uri: REDIRECT,
      client_id: pk.cid,
      code_verifier: pk.verifier,
    });
    auth = { access: t.access_token, refresh: t.refresh_token, exp: Date.now() + (t.expires_in - 60) * 1000 };
    const me = await api('/me');
    if (!me) throw new Error('me');
    auth.id = me.id;
    auth.name = me.display_name || me.id;
    // Si ya estaba vinculada, se actualiza; si no, se añade.
    accts.list = [...accts.list.filter((a) => a.id !== auth.id), auth];
    useAccount(auth.id);
  } catch {
    auth = prev;
    ui.toast('No se pudo conectar');
  }
  return true;
}

async function accessToken() {
  if (!auth) return null;
  if (Date.now() < auth.exp) return auth.access;
  try {
    storeTokens(await tokenRequest({ grant_type: 'refresh_token', refresh_token: auth.refresh, client_id: prefs.cid }));
    return auth.access;
  } catch {
    logout();
    return null;
  }
}

/** GET a la API de Spotify. null = nada (204) · lanza si falla la red. */
async function api(path) {
  const tok = await accessToken();
  if (!tok) throw new Error('auth');
  const res = await fetch('https://api.spotify.com/v1' + path, { headers: { Authorization: 'Bearer ' + tok } });
  if (res.status === 401) { auth.exp = 0; throw new Error('retry'); }
  if (res.status === 429) {
    const e = new Error('rate');
    e.wait = (+res.headers.get('Retry-After') || 10) * 1000;
    throw e;
  }
  if (res.status === 204 || !res.ok) return null;
  return res.json();
}

/* --------------------------------- Letras --------------------------------- */

function parseLrc(lrc) {
  const out = [];
  for (const raw of lrc.split('\n')) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:[.,]\d+)?)\]/g)];
    if (!stamps.length) continue;
    const s = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of stamps) out.push({ t: (+m[1] * 60 + parseFloat(m[2].replace(',', '.'))) * 1000, s });
  }
  return out.sort((a, b) => a.t - b.t);
}

// «Song - Remastered 2011», «Song (feat. X)» → «Song»: así LRCLIB la encuentra.
const cleanName = (s) => s.replace(/\s+-\s+.*$/, '').replace(/\s*[([](feat|with|ft)\.?[^)\]]*[)\]]/i, '').trim();

async function lrclib(track) {
  const artist = track.artists[0] || '';
  const sec = Math.round(track.dur / 1000);
  const get = async (name) => {
    const q = new URLSearchParams({ artist_name: artist, track_name: name, album_name: track.album, duration: sec });
    const r = await fetch('https://lrclib.net/api/get?' + q);
    return r.ok ? r.json() : null;
  };
  let hit = await get(track.name);
  if (!hit && cleanName(track.name) !== track.name) hit = await get(cleanName(track.name));
  if (!hit) {
    const r = await fetch('https://lrclib.net/api/search?' + new URLSearchParams({ track_name: cleanName(track.name), artist_name: artist }));
    const list = r.ok ? await r.json() : [];
    const near = list.filter((x) => Math.abs((x.duration || 0) - sec) <= 4);
    hit = near.find((x) => x.syncedLyrics) || near.find((x) => x.plainLyrics) || list.find((x) => x.syncedLyrics) || null;
  }
  if (!hit) return { synced: null, plain: null };
  if (hit.instrumental) return { synced: null, plain: null, instrumental: true };
  const synced = hit.syncedLyrics ? parseLrc(hit.syncedLyrics) : null;
  return {
    synced: synced && synced.length ? synced : null,
    plain: !synced && hit.plainLyrics ? hit.plainLyrics.split('\n').map((s) => ({ t: -1, s: s.trim() })) : null,
  };
}

/* Traductor propio, dentro del teléfono (js/translate-worker.js). No usa
   servicios externos; la primera vez baja el modelo con la app (~114 MB
   por dirección) y queda guardado. */

let worker = null;
let workerSeq = 0;
const pending = new Map();

function localCall(model, texts) {
  if (!worker) {
    worker = new Worker(new URL('./translate-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.progress !== undefined) { setTrMsg(`Descargando traductor · ${data.progress} %`); return; }
      if (data.ready) { setTrMsg('Traduciendo…'); return; }
      if (data.done !== undefined) { setTrMsg(`Traduciendo · ${data.done} %`); return; }
      const p = pending.get(data.id);
      pending.delete(data.id);
      if (p) data.error ? p.reject(new Error(data.error)) : p.resolve(data.out);
    };
    worker.onerror = () => {
      for (const p of pending.values()) p.reject(new Error('tr'));
      pending.clear();
      worker.terminate();
      worker = null;
    };
  }
  const id = ++workerSeq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, model, texts });
  });
}

/** Traduce la letra, inglés ↔ español (cómo se prepara: js/lyrics-tr.js). */
async function translate(lines) {
  const r = await translateSong(lines.map((l) => l.s), (texts, model) => localCall(model, texts));
  return { ...r, v: TR_VERSION };
}

/* --------------------------------- Estado ---------------------------------

   Dos fuentes:
     spotify → sigue lo que suena en tu cuenta (sólo con CLIENT_ID; uso personal).
     manual  → buscas la canción, la pones donde quieras y tocas ▶. Tocar una
               línea la marca como «la que suena ahora» (para sincronizar).   */

const st = {
  open: false,
  view: 'find', // find · track
  source: null, // spotify · manual
  track: null, // { id, name, artists, album, dur, art }
  progress: 0,
  at: 0, // performance.now() de la última lectura
  playing: false,
  entry: null, // { synced, plain, tr }
  status: 'idle', // idle · loading · ok · none · error
  spotifyIdle: false, // Spotify conectado pero sin nada sonando
  cur: -1,
  pollT: null,
  raf: 0,
  userScrollAt: 0,
  sec: -1,
};

const lineEls = () => $('lyrLines').children;
const position = () => st.progress + (st.playing ? performance.now() - st.at : 0) + (st.source === 'spotify' ? LEAD_MS : 0);
const fmtTime = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

async function poll() {
  clearTimeout(st.pollT);
  if (!st.open || document.hidden || !auth || st.source === 'manual') return;
  let next = POLL_MS;
  try {
    const d = await api('/me/player/currently-playing?market=from_token');
    const item = d && d.item;
    if (!item || item.type !== 'track') {
      st.playing = false;
      if (!st.spotifyIdle || st.view !== 'find') {
        st.spotifyIdle = true;
        st.source = null;
        st.track = null;
        st.entry = null;
        st.view = 'find';
        render();
      }
    } else {
      st.spotifyIdle = false;
      st.source = 'spotify';
      st.progress = d.progress_ms || 0;
      st.at = performance.now();
      st.playing = !!d.is_playing;
      if (!st.track || st.track.id !== item.id) {
        st.track = {
          id: item.id,
          name: item.name,
          artists: (item.artists || []).map((a) => a.name),
          album: (item.album && item.album.name) || '',
          dur: item.duration_ms,
          art: (item.album && item.album.images && (item.album.images.at(-1) || {}).url) || '',
        };
        st.view = 'track';
        loadLyrics(st.track);
      }
      // Justo al terminar la canción, para cambiar a la siguiente sin esperar.
      if (st.playing) next = Math.min(POLL_MS, Math.max(800, st.track.dur - st.progress + 400));
      loop();
    }
  } catch (e) {
    if (e.message === 'auth') { render(); return; }
    if (e.message === 'retry') next = 1000;
    else if (e.wait) next = e.wait;
  }
  st.pollT = setTimeout(poll, next);
}

async function loadLyrics(track, preset = null) {
  st.entry = null;
  st.cur = -1;
  st.status = 'loading';
  render();
  let entry = await db.get('lyrics', track.id).catch(() => null);
  if (!entry) {
    try {
      entry = { id: track.id, ...(preset || await lrclib(track)), at: Date.now() };
      db.put('lyrics', entry).catch(() => {});
    } catch {
      if (st.track === track) { st.status = 'error'; render(); }
      return;
    }
  }
  if (st.track !== track) return;
  st.entry = entry;
  st.status = entry.synced || entry.plain ? 'ok' : 'none';
  render();
  if (prefs.tr) ensureTranslation(track);
}

async function ensureTranslation(track) {
  const e = st.entry;
  // Sin traducción o hecha con reglas anteriores (se ve mientras llega la nueva).
  if (!e || (e.tr && e.tr.v === TR_VERSION) || e.trBusy) return;
  const lines = e.synced || e.plain;
  if (!lines) return;
  e.trBusy = true;
  setTrMsg('Traduciendo…');
  try {
    const tr = await translate(lines);
    e.tr = tr;
    const { trBusy, ...save } = e;
    db.put('lyrics', save).catch(() => {});
    setTrMsg('');
    if (st.track === track) render();
  } catch {
    // No se pudo bajar o cargar el modelo: se intenta la próxima vez.
    setTrMsg(navigator.onLine ? 'No se pudo traducir' : 'Sin conexión para bajar el traductor');
  } finally { delete e.trBusy; }
}

/** Aviso bajo el título: «Descargando traductor · 42 %», «Traduciendo…». */
let trMsg = '';
function setTrMsg(text) {
  trMsg = text;
  showTrMsg();
}
function showTrMsg() {
  const el = $('lyrTrSt');
  const e = st.entry;
  el.textContent = trMsg;
  el.hidden = !trMsg || !prefs.tr || st.view !== 'track' || !(e && (e.synced || e.plain)) || !!(e && e.tr && e.tr.v === TR_VERSION);
}

/* ------------------------------ Búsqueda manual ------------------------------ */

let findSeq = 0;
let findResults = [];

async function search(q) {
  const seq = ++findSeq;
  const res = $('lyrRes');
  if (q.length < 2) { findResults = []; res.innerHTML = ''; return; }
  try {
    const r = await fetch('https://lrclib.net/api/search?' + new URLSearchParams({ q }));
    const list = r.ok ? await r.json() : [];
    if (seq !== findSeq) return;
    findResults = list.filter((x) => x.syncedLyrics || x.plainLyrics).slice(0, 25);
    res.innerHTML = findResults.length ? findResults.map((x, i) => `
      <button class="row lyr-hit" data-i="${i}" type="button">
        <span><b>${esc(x.trackName)}</b><small>${esc(x.artistName)}${x.duration ? ' · ' + fmtTime(x.duration * 1000) : ''}${x.syncedLyrics ? '' : ' · sin tiempos'}</small></span>
      </button>`).join('') : '<p class="lib-none">Sin resultados</p>';
  } catch {
    if (seq === findSeq) res.innerHTML = '<p class="lib-none">Sin conexión</p>';
  }
}

function pickManual(x) {
  clearTimeout(st.pollT);
  const synced = x.syncedLyrics ? parseLrc(x.syncedLyrics) : null;
  st.source = 'manual';
  st.view = 'track';
  st.playing = false;
  st.progress = 0;
  st.at = performance.now();
  st.track = { id: 'lrc:' + x.id, name: x.trackName, artists: [x.artistName], album: x.albumName || '', dur: (x.duration || 0) * 1000, art: '' };
  loadLyrics(st.track, {
    synced: synced && synced.length ? synced : null,
    plain: (!synced || !synced.length) && x.plainLyrics ? x.plainLyrics.split('\n').map((s) => ({ t: -1, s: s.trim() })) : null,
  });
  $('lyrScroll').scrollTop = 0;
}

function playPause() {
  if (st.source !== 'manual') return;
  st.progress = position();
  st.at = performance.now();
  st.playing = !st.playing;
  if (st.playing && st.track.dur && st.progress >= st.track.dur) st.progress = 0;
  renderPlayer();
  loop();
}

/* --------------------------------- Pantalla --------------------------------- */

const PLAY = '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l12-7.5z"/></svg>';
const PAUSE = '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>';

function renderPlayer() {
  const manual = st.view === 'track' && st.source === 'manual' && st.entry && st.entry.synced;
  $('lyrPlay').hidden = !manual;
  if (!manual) return;
  $('lyrPP').innerHTML = st.playing ? PAUSE : PLAY;
  $('lyrPP').setAttribute('aria-label', st.playing ? 'Pausa' : 'Reproducir');
  st.sec = -1;
  updateTime();
}

function updateTime() {
  const s = Math.floor(position() / 1000);
  if (s === st.sec) return;
  st.sec = s;
  $('lyrTime').textContent = fmtTime(position()) + (st.track.dur ? ' / ' + fmtTime(st.track.dur) : '');
}

function renderFind() {
  const sp = $('lyrSp');
  if (!CLIENT_ID && !prefs.cid) { sp.innerHTML = ''; return; }
  if (!auth) {
    sp.innerHTML = '<button class="btn-plain lyr-sp-btn" id="lyrLogin" type="button">Conectar Spotify</button>';
    $('lyrLogin').onclick = login;
  } else if (st.spotifyIdle) {
    sp.innerHTML = '<p class="lyr-sp-note">Nada sonando en Spotify</p>';
  } else {
    sp.innerHTML = '<button class="btn-plain lyr-sp-btn" id="lyrFollow" type="button">Seguir Spotify</button>';
    $('lyrFollow').onclick = () => { st.source = null; st.track = null; st.spotifyIdle = false; poll(); };
  }
}

function render() {
  if (!st.open) return;
  const find = st.view === 'find';
  // Con la letra en pantalla, la cabecera queda limpia (sin la marca).
  $('lyrics').classList.toggle('track', !find);
  $('lyrFind').hidden = !find;
  $('lyrNow').hidden = find || !st.track;
  $('lyrLines').hidden = find;
  $('lyrSearchBtn').hidden = find;
  $('lyrTr').hidden = find;
  $('lyrTr').classList.toggle('on', prefs.tr);
  showTrMsg();
  if (find) { renderFind(); renderPlayer(); return; }

  const t = st.track;
  if (t) {
    $('lyrArt').src = t.art || '';
    $('lyrArt').hidden = !t.art;
    $('lyrTrack').textContent = t.name;
    $('lyrArtist').textContent = t.artists.join(', ');
  }
  const e = st.entry;
  const lines = e && (e.synced || e.plain);
  const tr = prefs.tr && e && e.tr ? e.tr.lines : null;
  const box = $('lyrLines');
  box.style.setProperty('--lyr-fs', prefs.fs + 'px');
  // «Seguir la línea» apagado: la letra completa, sin marcar ni desplazar.
  box.classList.toggle('plain', !!(e && (!e.synced || !prefs.follow)));
  box.classList.toggle('seekable', st.source === 'manual' && !!(e && e.synced));
  if (lines) {
    box.innerHTML = lines.map((l, i) => {
      // Lo de arriba va en grande y lo de abajo en chico, sea cual sea el idioma.
      const orig = l.s ? esc(l.s) : '♪';
      const t = tr && tr[i] ? esc(tr[i]) : '';
      const big = (s) => `<span class="lyr-o">${s}</span>`;
      const small = (s) => `<span class="lyr-tr">${s}</span>`;
      const html = !t ? big(orig) : prefs.trTop ? big(t) + small(orig) : big(orig) + small(t);
      return `<p class="lyr-l" data-i="${i}">${html}</p>`;
    }).join('');
  } else {
    box.innerHTML = st.status === 'loading' ? '' : `<p class="lib-none">${st.status === 'error' ? 'Sin conexión' : 'Sin letra'}</p>`;
  }
  st.cur = -1;
  renderPlayer();
  tick(true);
}

function tick(force = false) {
  const e = st.entry;
  if (st.view !== 'track' || !e || !e.synced) return;
  const pos = position();
  if (st.source === 'manual') {
    if (st.playing && st.track.dur && pos >= st.track.dur) {
      st.progress = st.track.dur;
      st.at = performance.now();
      st.playing = false;
      renderPlayer();
    }
    updateTime();
  }
  if (!prefs.follow) return;
  const L = e.synced;
  let i = -1;
  let lo = 0;
  let hi = L.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (L[mid].t <= pos) { i = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (i === st.cur && !force) return;
  const els = lineEls();
  if (els[st.cur]) els[st.cur].classList.remove('on');
  st.cur = i;
  const el = els[i];
  if (!el) return;
  el.classList.add('on');
  // Si el usuario está moviendo la letra con el dedo, no se le quita el control.
  if (Date.now() - st.userScrollAt > 3000) {
    const sc = $('lyrScroll');
    sc.scrollTo({ top: el.offsetTop - sc.clientHeight * 0.32, behavior: force ? 'auto' : 'smooth' });
  }
}

function loop() {
  if (st.raf) return;
  const step = () => {
    st.raf = 0;
    if (!st.open || document.hidden) return;
    tick();
    if (st.playing) st.raf = requestAnimationFrame(step);
  };
  st.raf = requestAnimationFrame(step);
}

function openLyrics() {
  st.open = true;
  $('lyrics').hidden = false;
  if (!st.track) st.view = 'find';
  render();
  if (auth && st.source !== 'manual') poll();
}

function closeLyrics() {
  st.open = false;
  $('lyrics').hidden = true;
  clearTimeout(st.pollT);
  cancelAnimationFrame(st.raf);
  st.raf = 0;
  if (st.source === 'manual' && st.playing) { st.progress = position(); st.playing = false; }
}

// Misma estética que los ajustes del libro (hoja «Aa»): filas con el control a la derecha.
function moreSheet() {
  ui.openSheet(`
    <div class="aa-row">
      <span>Tamaño</span>
      <div class="aa-step stepper">
        <button data-step="-1" aria-label="Letra más pequeña"><span style="font-size:13px">A</span></button>
        <div class="stepper-val" id="lyrFsVal">${prefs.fs}</div>
        <button data-step="1" aria-label="Letra más grande"><span style="font-size:19px">A</span></button>
      </div>
    </div>
    <div class="aa-row">
      <span>Traducción</span>
      <div class="seg small aa-seg" id="lyrTopSeg">
        <button data-top="0" class="${prefs.trTop ? '' : 'on'}">Abajo</button><button data-top="1" class="${prefs.trTop ? 'on' : ''}">Arriba</button>
      </div>
    </div>
    <label class="aa-row"><span>Seguir la línea</span><input type="checkbox" class="switch" id="lyrFollowSw" ${prefs.follow ? 'checked' : ''}></label>
    ${auth ? `<div class="group pad lyr-card">
      <div class="ocr-title">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/></svg>
        Spotify</div>
      <div class="lbl">Cuenta</div>
      <button class="lyr-select" id="lyrAcctBtn" type="button" aria-expanded="false">
        <span>${esc(auth.name || auth.id)}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
      </button>
      <div class="lyr-menu" id="lyrAccts" hidden>
        ${accts.list.map((a) => `<button data-acct="${esc(a.id)}" class="${a === auth ? 'on' : ''}" type="button"><span>${esc(a.name || a.id)}</span><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></button>`).join('')}
      </div>
      <div class="lyr-acct-btns">
        <button class="btn-filled" id="lyrAdd" type="button">Añadir</button>
        <button class="btn-filled" id="lyrOut" type="button">Desconectar</button>
      </div>
    </div>` : ''}`, {
    cls: 'aa-sheet',
    onMount(body) {
      body.querySelectorAll('[data-step]').forEach((btn) => {
        btn.onclick = () => {
          prefs.fs = Math.min(FS_MAX, Math.max(FS_MIN, prefs.fs + +btn.dataset.step));
          save(PREFS_KEY, prefs);
          body.querySelector('#lyrFsVal').textContent = prefs.fs;
          $('lyrLines').style.setProperty('--lyr-fs', prefs.fs + 'px');
        };
      });
      body.querySelector('#lyrTopSeg').onclick = (ev) => {
        const b = ev.target.closest('[data-top]');
        if (!b) return;
        prefs.trTop = b.dataset.top === '1';
        save(PREFS_KEY, prefs);
        body.querySelectorAll('#lyrTopSeg button').forEach((x) => x.classList.toggle('on', x === b));
        render();
      };
      body.querySelector('#lyrFollowSw').onchange = (ev) => { prefs.follow = ev.target.checked; save(PREFS_KEY, prefs); render(); };
      // Al cambiar de cuenta, se vuelve a leer qué suena en la nueva.
      const restart = () => {
        clearTimeout(st.pollT);
        if (st.source === 'spotify') { st.track = null; st.entry = null; st.source = null; st.view = 'find'; }
        st.spotifyIdle = false;
        render();
        if (auth) poll();
      };
      // Lista de cuentas: se despliega hacia abajo al tocar el selector.
      const btn = body.querySelector('#lyrAcctBtn');
      const menu = body.querySelector('#lyrAccts');
      if (btn) btn.onclick = () => {
        menu.hidden = !menu.hidden;
        btn.setAttribute('aria-expanded', String(!menu.hidden));
      };
      if (menu) menu.onclick = (ev) => {
        const b = ev.target.closest('[data-acct]');
        if (!b) return;
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
        if (auth && b.dataset.acct === auth.id) return;
        menu.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        btn.querySelector('span').textContent = b.textContent;
        useAccount(b.dataset.acct);
        restart();
      };
      const add = body.querySelector('#lyrAdd');
      if (add) add.onclick = login;
      const out = body.querySelector('#lyrOut');
      if (out) out.onclick = async () => {
        const r = await ui.alertDialog({
          title: '¿Desconectar cuenta?',
          message: auth ? auth.name || auth.id : '',
          buttons: [{ label: 'Cancelar', value: false }, { label: 'Desconectar', value: true, style: 'danger' }],
        });
        if (!r.value) return;
        ui.closeSheet();
        logout();
        restart();
      };
    },
  });
}

export async function initLyrics(deps) {
  ui = { ...ui, ...deps };
  $('musicBtn').onclick = openLyrics;
  $('lyrBack').onclick = closeLyrics;
  $('lyrMore').onclick = moreSheet;
  $('lyrSearchBtn').onclick = () => {
    if (st.source === 'manual' && st.playing) playPause();
    st.view = 'find';
    render();
    $('lyrScroll').scrollTop = 0;
  };
  $('lyrTr').onclick = () => {
    prefs.tr = !prefs.tr;
    save(PREFS_KEY, prefs);
    render();
    if (prefs.tr && st.track) ensureTranslation(st.track);
  };
  let findT = null;
  $('lyrQ').addEventListener('input', (ev) => {
    clearTimeout(findT);
    findT = setTimeout(() => search(ev.target.value.trim()), 350);
  });
  $('lyrRes').onclick = (ev) => {
    const b = ev.target.closest('.lyr-hit');
    if (b) { $('lyrQ').blur(); pickManual(findResults[+b.dataset.i]); }
  };
  // Modo manual: tocar una línea = «esta es la que suena ahora».
  $('lyrLines').onclick = (ev) => {
    const p = ev.target.closest('.lyr-l');
    const e = st.entry;
    if (!p || st.source !== 'manual' || !e || !e.synced) return;
    st.progress = e.synced[+p.dataset.i].t;
    st.at = performance.now();
    st.userScrollAt = 0;
    if (!st.playing) playPause();
    else tick(true);
  };
  $('lyrPP').onclick = playPause;
  const sc = $('lyrScroll');
  const touched = () => { st.userScrollAt = Date.now(); };
  sc.addEventListener('touchmove', touched, { passive: true });
  sc.addEventListener('wheel', touched, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!st.open) return;
    if (document.hidden) { clearTimeout(st.pollT); cancelAnimationFrame(st.raf); st.raf = 0; } else if (auth && st.source !== 'manual') poll();
    else loop();
  });
  if (await handleRedirect()) openLyrics();
}
