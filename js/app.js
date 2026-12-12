/* --------------------------------------------------------------------------
   ATR READING — biblioteca y lector.

   Dos maneras de leer un PDF:
     · Texto    — el texto reconstruido en párrafos: se elige letra, tamaño,
                  interlineado, márgenes y tema, como en Libros de Apple.
     · Original — las páginas tal cual, con zoom (pellizcar o botones).

   El progreso se guarda como «página + fracción» (y en modo Texto también
   como «párrafo + fracción»), así se recupera exacto aunque cambie la letra.
   -------------------------------------------------------------------------- */

import * as db from './db.js';
import { buildReflowFromLines, spliceOcrPages } from './reflow.js';
import { ocrPage, stopOcr, OCR_LANGS } from './ocr.js';
import { createBackup, restoreBackup, BACKUP_EXT } from './backup.js';
import { isEpub, readEpub } from './epub.js';
import { initLyrics } from './lyrics.js';

// pdf.js (~0.5 MB, más su worker) no se carga al arrancar: la biblioteca aparece
// antes. Se pide al abrir o importar un PDF, y se adelanta en segundo plano
// cuando la app ya está quieta (ver más abajo), para que abrir un libro no espere.
let pdfModP = null;
const pdfLib = () => (pdfModP ||= import('./pdf.js').catch((e) => { pdfModP = null; throw e; }));
const openPdf = async (...a) => (await pdfLib()).openPdf(...a);
const readMeta = async (...a) => (await pdfLib()).readMeta(...a);
const renderCover = async (...a) => (await pdfLib()).renderCover(...a);
const extractText = async (...a) => (await pdfLib()).extractText(...a);
const readOutline = async (...a) => (await pdfLib()).readOutline(...a);

const TEXT_VERSION = 5; // súbelo cuando cambie el reflujo: los libros se vuelven a preparar solos
const $ = (id) => document.getElementById(id);

/* ------------------------------- Ajustes ------------------------------- */

const FONTS = {
  newyork: { label: 'New York', css: 'ui-serif, "New York", Georgia, serif' },
  sf: { label: 'San Francisco', css: '-apple-system, system-ui, "Helvetica Neue", sans-serif' },
  georgia: { label: 'Georgia', css: 'Georgia, serif' },
  palatino: { label: 'Palatino', css: 'Palatino, "Palatino Linotype", "Book Antiqua", serif' },
  charter: { label: 'Charter', css: 'Charter, "Bitstream Charter", Georgia, serif' },
  avenir: { label: 'Avenir Next', css: '"Avenir Next", Avenir, system-ui, sans-serif' },
};

const THEMES = {
  auto: { label: 'Auto' },
  light: { label: 'Blanco', bg: '#ffffff', dark: false },
  sepia: { label: 'Sepia', bg: '#f5ecd9', dark: false },
  gray: { label: 'Gris', bg: '#3a3a3c', dark: true },
  night: { label: 'Noche', bg: '#000000', dark: true },
};

const LINE_HEIGHTS = { tight: 1.4, normal: 1.6, loose: 1.85 };
const MARGINS = { narrow: 16, normal: 26, wide: 40 };

const DEFAULTS = {
  layout: 'scroll', // modo Texto: 'pages' = libro paginado · 'scroll' = desplazamiento
  pdfLayout: 'scroll', // modo Original: lo mismo, una página del PDF por pantalla
  fontSize: 19,
  font: 'newyork',
  lineHeight: 'loose',
  margins: 'normal',
  justify: true,
  lines: false, // modo Texto: cada renglón del PDF en su propia línea (poemas, letras)
  theme: 'auto',
  tapZones: true,
  keepAwake: false,
  zoom: 1,
  pdfColors: true,
  sort: 'recent', // biblioteca: 'recent' · 'title' · 'author' · 'progress'
};

let settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(localStorage.getItem('atr-reading:settings') || '{}')); } catch { /* sin almacenamiento */ }
function saveSettings() {
  try { localStorage.setItem('atr-reading:settings', JSON.stringify(settings)); } catch { /* sin almacenamiento */ }
}

const systemDark = matchMedia('(prefers-color-scheme: dark)');
const effectiveTheme = () =>
  settings.theme === 'auto' ? (systemDark.matches ? 'night' : 'light') : settings.theme;

/* ------------------------------- Utilidades ------------------------------- */

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const haptic = () => { try { navigator.vibrate && navigator.vibrate(8); } catch { /* iOS no vibra */ } };

function fmtSize(bytes) {
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
}

async function fileBytes(file) {
  return new Uint8Array(file.data || (await file.blob.arrayBuffer()));
}

function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.flush = () => { clearTimeout(t); fn(); };
  return d;
}

function setThemeColor(c) { $('themeColor').setAttribute('content', c); }

let toastTimer;
function toast(msg, ms = 1600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => { t.hidden = true; }, 250);
  }, ms);
}

/* ------------------------------ Alerta iOS ------------------------------ */

function alertDialog({ title, message = '', input = null, numeric = false, buttons }) {
  return new Promise((resolve) => {
    const wrap = $('alertWrap');
    const box = $('alert');
    box.innerHTML = `
      <div class="alert-text">
        <h3>${esc(title)}</h3>
        ${message ? `<p>${esc(message)}</p>` : ''}
        ${input !== null ? `<input type="text" class="alert-input" value="${esc(input)}" autocomplete="off"${numeric ? ' inputmode="numeric" pattern="[0-9]*"' : ''}>` : ''}
      </div>
      <div class="alert-btns ${buttons.length > 2 ? 'stack' : ''}">
        ${buttons.map((b, i) => `<button type="button" data-i="${i}" class="${b.style || ''}">${esc(b.label)}</button>`).join('')}
      </div>`;
    wrap.hidden = false;
    requestAnimationFrame(() => wrap.classList.add('show'));
    const inp = box.querySelector('input');
    if (inp) setTimeout(() => { inp.focus(); inp.select(); }, 60);
    box.querySelectorAll('button').forEach((btn) => {
      btn.onclick = () => {
        const b = buttons[+btn.dataset.i];
        wrap.classList.remove('show');
        setTimeout(() => { wrap.hidden = true; }, 200);
        resolve({ value: b.value, text: inp ? inp.value : null });
      };
    });
  });
}

/* ------------------------------ Hoja modal ------------------------------ */

let sheetClose = null;
function openSheet(html, { onMount, onClose, cls = '' } = {}) {
  const sheet = $('sheet');
  const scrim = $('scrim');
  $('sheetBody').innerHTML = html;
  sheet.className = 'sheet glass-sheet ' + cls;
  sheet.hidden = scrim.hidden = false;
  document.body.classList.add('sheet-open');
  sheet.style.transform = '';
  requestAnimationFrame(() => { sheet.classList.add('show'); scrim.classList.add('show'); });
  sheetClose = () => {
    sheet.classList.remove('show');
    scrim.classList.remove('show');
    document.body.classList.remove('sheet-open');
    sheet.style.transform = '';
    setTimeout(() => { sheet.hidden = scrim.hidden = true; }, 320);
    sheetClose = null;
    onClose && onClose();
  };
  onMount && onMount($('sheetBody'));
  liquidSegs($('sheetBody'));
}

/* Control segmentado «Liquid Glass»: la opción elegida es una gota que se
   desliza de un botón a otro (en vez de cambiar de golpe). */
let segObserver = null;
function liquidSegs(root) {
  const place = () => {
    for (const seg of root.querySelectorAll('.seg')) {
      let thumb = seg.querySelector(':scope > .seg-thumb');
      if (!thumb) {
        thumb = document.createElement('i');
        thumb.className = 'seg-thumb';
        seg.prepend(thumb);
        thumb.style.transition = 'none';
      }
      const on = seg.querySelector(':scope > button.on');
      if (!on || !on.offsetWidth) { thumb.style.opacity = '0'; continue; }
      thumb.style.opacity = '1';
      thumb.style.transform = `translateX(${on.offsetLeft}px)`;
      thumb.style.width = on.offsetWidth + 'px';
      requestAnimationFrame(() => { thumb.style.transition = ''; });
    }
  };
  place();
  if (segObserver) segObserver.disconnect();
  segObserver = new MutationObserver(place);
  segObserver.observe(root, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'open'] });
}
function closeSheet() { sheetClose && sheetClose(); }
$('scrim').onclick = closeSheet;

// Deslizar la hoja hacia abajo para cerrarla, como en iOS.
(() => {
  const sheet = $('sheet');
  let y0 = null;
  let dy = 0;
  sheet.addEventListener('touchstart', (e) => {
    const body = $('sheetBody');
    const fromGrab = e.target.closest('.grabber, .sheet-head');
    if (!fromGrab && body.scrollTop > 0) return;
    if (e.target.closest('input[type=range], .seg, .stepper')) return;
    y0 = e.touches[0].clientY;
    dy = 0;
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    dy = e.touches[0].clientY - y0;
    if (dy > 0) {
      sheet.style.transition = 'none';
      sheet.style.transform = `translateY(${dy}px)`;
      if (e.cancelable) e.preventDefault();
    }
  }, { passive: false });
  sheet.addEventListener('touchend', () => {
    if (y0 === null) return;
    sheet.style.transition = '';
    if (dy > 90) closeSheet();
    else sheet.style.transform = '';
    y0 = null;
  });
})();

// Sin zoom de página entera (el lector maneja su propio pellizco).
document.addEventListener('gesturestart', (e) => e.preventDefault());

/* ------------------------- Preparación de texto ------------------------- */

/** ¿Sirve el texto guardado? (el de OCR y el de EPUB no dependen del reflujo de PDF) */
const textValid = (t) => !!t && (t.v === TEXT_VERSION || t.source === 'epub');

const prepProgress = new Map(); // id → 0..1
const prepJobs = new Map(); // id → Promise<textRecord>

function ensureText(id, docGetter) {
  if (prepJobs.has(id)) return prepJobs.get(id);
  const job = (async () => {
    const cached = await db.get('text', id);
    if (textValid(cached)) return cached;
    if (cached && cached.source === 'ocr') {
      // Texto de OCR de una versión anterior: se rearma con las líneas ya reconocidas.
      const ocr = await db.get('ocr', id);
      if (ocr && ocr.pages) {
        const rec = { ...cached, v: TEXT_VERSION, ...buildReflowFromLines(ocr.pages) };
        await db.put('text', rec);
        return rec;
      }
    }
    prepProgress.set(id, 0);
    renderLibrarySoon();
    const meta = await db.get('books', id);
    if (meta && meta.kind === 'epub') {
      // EPUB: el texto sale directo de sus capítulos (no hay PDF que leer).
      try {
        const file = await db.get('files', id);
        const r = await readEpub(file.data, (p) => { prepProgress.set(id, p); updateCardPrep(id); });
        const rec = { id, v: TEXT_VERSION, source: 'epub', blocks: r.blocks, pageStart: r.pageStart, chars: r.chars, toc: r.toc, numPages: r.numPages };
        await db.put('text', rec);
        await db.patchBook(id, { textReady: true, hasText: true });
        return rec;
      } finally {
        prepProgress.delete(id);
        renderLibrarySoon();
      }
    }
    let doc = await docGetter();
    const own = !doc;
    if (own) {
      const file = await db.get('files', id);
      if (!file) throw new Error('Falta el archivo');
      doc = await openPdf(await fileBytes(file));
    }
    try {
      const r = await extractText(doc, (p) => {
        prepProgress.set(id, p);
        updateCardPrep(id);
        if (reader.id === id) showLoading(p);
      });
      let rec = { id, v: TEXT_VERSION, ...r };
      await db.put('text', rec);
      const hasText = r.chars > Math.max(200, r.numPages * 30);
      // Páginas con el texto mal codificado: si son pocas, se corrigen solas con OCR.
      const garbled = hasText ? r.garbled || [] : [];
      const fewGarbled = garbled.length > 0 && garbled.length <= Math.max(3, r.numPages * 0.3);
      await db.patchBook(id, { textReady: true, hasText, garbledMany: garbled.length > 0 && !fewGarbled });
      const ocr = await db.get('ocr', id);
      if (fewGarbled || (ocr && ocr.patch)) {
        await db.put('text', { ...rec, id: id + '#base' });
        if (ocr && ocr.patch) {
          rec = { ...rec, ...spliceOcrPages(rec, ocr.pages), source: 'pdf+ocr' };
          await db.put('text', rec);
        }
        const pending = garbled.filter((p) => !(ocr && ocr.pages[p]));
        if (pending.length) setTimeout(() => startOcr(id, (ocr && ocr.lang) || r.lang, 0, { only: garbled }), 0);
      }
      return rec;
    } finally {
      prepProgress.delete(id);
      if (own) doc.loadingTask.destroy();
      renderLibrarySoon();
    }
  })();
  prepJobs.set(id, job);
  job.catch(() => {}).finally(() => prepJobs.delete(id));
  return job;
}

/* -------------------------- OCR (PDF escaneados) -------------------------- */

const ocrJobs = new Map(); // id → { running, done, total, lang, stop, t0, d0, errors }

function ocrStatus(book) {
  const j = ocrJobs.get(book.id);
  if (j && j.running) return { state: 'running', done: j.done, total: j.total, lang: j.lang, job: j };
  const o = book.ocr;
  if (!o) return { state: 'none' };
  if (o.complete) return { state: 'complete', done: o.total, total: o.total, lang: o.lang };
  return { state: 'paused', done: o.done, total: o.total, lang: o.lang };
}

function ocrEta(j) {
  const did = j.done - j.d0;
  if (did < 2) return '';
  const perPage = (Date.now() - j.t0) / did;
  const min = Math.round(((j.total - j.done) * perPage) / 60000);
  return min < 1 ? 'menos de 1 min' : `≈ ${min} min`;
}

let ocrWake = null;
async function holdOcrWake(on) {
  if (on && !ocrWake && 'wakeLock' in navigator && document.visibilityState === 'visible') {
    try { ocrWake = await navigator.wakeLock.request('screen'); ocrWake.addEventListener('release', () => { ocrWake = null; }); } catch { /* */ }
  } else if (!on && ocrWake) {
    ocrWake.release().catch(() => {});
    ocrWake = null;
  }
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })])
    .finally(() => clearTimeout(t));
}

/** Reconoce las páginas que falten, empezando por `fromPage` (donde vas leyendo). */
async function startOcr(id, lang, fromPage = 0, opts = {}) {
  const prev = ocrJobs.get(id);
  if (prev && prev.running) return;
  const book = await db.get('books', id);
  if (!book) return;
  const n = book.pages;
  let rec = await db.get('ocr', id);
  if (!rec || rec.lang !== lang || rec.pages.length !== n) rec = { id, lang, pages: new Array(n).fill(null) };
  // `only`: corregir sólo esas páginas (texto mal codificado). Sin `only`: todo el libro.
  const only = opts.full ? null : opts.only || (rec.patch && rec.only) || null;
  rec.patch = !!only;
  rec.only = only;
  const want = only || [...Array(n).keys()];
  const order = [];
  for (const p of want) if (p >= fromPage && !rec.pages[p]) order.push(p);
  for (const p of want) if (p < fromPage && !rec.pages[p]) order.push(p);

  const done = want.filter((p) => rec.pages[p]).length;
  const total = want.length;
  const j = { running: true, done, total, lang, stop: false, t0: Date.now(), d0: done, errors: prev ? prev.errors : 0, patch: !!only };
  ocrJobs.set(id, j);
  await db.patchBook(id, { ocr: { lang, done, total, paused: false, complete: done >= total, patch: !!only } });
  notifyOcr(id);
  holdOcrWake(true);

  let doc = null;
  let first = done === 0;
  let pendingSave = 0;
  let lastSave = Date.now();
  try {
    const file = await db.get('files', id);
    doc = await openPdf(await fileBytes(file));
    for (const p of order) {
      if (j.stop) break;
      rec.pages[p] = await withTimeout(ocrPage(doc, p, lang), 180000);
      j.done++;
      j.errors = 0;
      pendingSave++;
      notifyOcr(id);
      if (first || pendingSave >= 4 || Date.now() - lastSave > 20000) {
        await saveOcr(id, rec, j);
        pendingSave = 0;
        lastSave = Date.now();
        if (first) { first = false; if (!only) onFirstOcrText(id); }
      }
    }
    await saveOcr(id, rec, j);
  } catch (err) {
    console.error(err);
    j.errors++;
    await saveOcr(id, rec, j).catch(() => {});
    await stopOcr();
  } finally {
    j.running = false;
    if (doc) doc.loadingTask.destroy();
    if (![...ocrJobs.values()].some((x) => x.running)) { holdOcrWake(false); stopOcr(); }
    notifyOcr(id);
  }
  // Falló a mitad (p. ej. iOS suspendió la app): reintenta solo, sin insistir.
  if (!j.stop && j.done < j.total && j.errors > 0 && j.errors < 3) {
    setTimeout(() => {
      if (document.visibilityState === 'visible') startOcr(id, lang, fromPage, { only });
    }, 3000);
  }
}

async function saveOcr(id, rec, j) {
  await db.put('ocr', rec);
  const old = await db.get('text', id);
  let text;
  const base = rec.patch ? await db.get('text', id + '#base') : null;
  if (base) {
    // Sólo se cambian las páginas corregidas; el resto queda con el texto del PDF.
    text = { ...base, id, v: TEXT_VERSION, source: 'pdf+ocr', ...spliceOcrPages(base, rec.pages) };
  } else {
    const r = buildReflowFromLines(rec.pages);
    text = { id, v: TEXT_VERSION, source: 'ocr', ...r, sizes: old && old.sizes, numPages: rec.pages.length };
  }
  await db.put('text', text);
  const complete = j.done >= j.total;
  const book = await db.patchBook(id, {
    textReady: true,
    hasText: true,
    ocr: { lang: rec.lang, done: j.done, total: j.total, paused: j.stop && !complete, complete, patch: !!base },
  });
  const b = books.find((x) => x.id === id);
  if (b && book) Object.assign(b, { hasText: true, ocr: book.ocr });
  if (reader.id === id) {
    reader.book.hasText = true;
    reader.book.ocr = book && book.ocr;
    refreshReaderText(text);
  }
}

/** Cambia el texto del lector sin mover al lector de su sitio. */
function refreshReaderText(text) {
  if (reader.mode !== 'text' || !reader.text) { reader.text = text; return; }
  const pos = currentPosition();
  const old = reader.text;
  reader.text = text;
  if (pos && pos.block != null) {
    const k = pos.block - old.pageStart[pos.page];
    const idx = text.pageStart[pos.page] + k;
    pos.block = text.blocks[idx] && text.blocks[idx].p === pos.page ? idx : null;
  }
  buildText();
  restorePosition(pos);
  updatePosition();
}

function onFirstOcrText(id) {
  if (reader.id !== id) return;
  if (reader.mode === 'pages') switchMode('text');
  toast('Texto reconocido: ya puedes cambiar la letra', 2600);
}

function notifyOcr(id) {
  updateCardPrep(id);
  const box = document.getElementById('ocrBox');
  if (box && box.dataset.id === id) renderOcrBox(box);
  const seg = document.querySelector('#modeSeg [data-mode="text"]');
  if (seg && reader.id === id && reader.text && reader.book.hasText !== false) seg.disabled = false;
}

/** ¿Va el recuadro de OCR arriba del todo en «Aa»? (cuando es lo primero que importa) */
function ocrTopBox() {
  const b = reader.book;
  if (!reader.text || !b || b.kind === 'epub') return false;
  return b.hasText === false || (b.ocr && !b.ocr.complete) || (b.garbledMany && !b.ocr);
}

function ocrBoxHTML(book) {
  return `<div class="group pad ocr-box" id="ocrBox" data-id="${book.id}"></div>`;
}

function renderOcrBox(box) {
  const book = reader.book;
  if (!book || book.id !== box.dataset.id) return;
  const st = ocrStatus(book);
  const scanned = book.hasText === false || (book.ocr && book.ocr.lang);
  const lang = st.lang || box.dataset.lang || 'spa';
  box.dataset.lang = lang;
  const pct = st.total ? (st.done / st.total) * 100 : 0;
  let html = `<div class="ocr-title">
      <svg viewBox="0 0 24 24"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 9h8M8 12h8M8 15h5"/></svg>
      Reconocer texto (OCR)</div>`;
  const patch = !!((st.job && st.job.patch) || (book.ocr && book.ocr.patch));
  if (st.state === 'none') {
    html += `<p class="ocr-desc">${book.hasText === false
      ? 'PDF escaneado. Conviértelo en texto para ajustar letra y tema.'
      : book.garbledMany
        ? 'El texto de este PDF sale con signos raros. Reconócelo de nuevo.'
        : '¿Texto raro o incompleto? Reconócelo de nuevo.'}</p>
      <div class="lbl">Idioma</div>
      <div class="seg small" id="ocrLang">
        ${Object.entries(OCR_LANGS).map(([k, v]) => `<button data-lang="${k}" class="${k === lang ? 'on' : ''}">${v}</button>`).join('')}
      </div>
      <button class="btn-filled wide" id="ocrStart">Reconocer texto</button>
      <p class="ocr-foot">Sin internet. Puedes leer mientras avanza. <span class="warn-text">Deja la app abierta.</span></p>`;
  } else if (st.state === 'running') {
    const eta = ocrEta(st.job);
    if (patch) html += `<p class="ocr-desc">Corrigiendo páginas.</p>`;
    html += `<div class="ocr-bar"><div style="width:${pct.toFixed(1)}%"></div></div>
      <div class="ocr-stat"><span>${st.done} de ${st.total} páginas</span><span>${eta ? eta + ' restantes' : 'calculando…'}</span></div>
      <button class="btn-plain wide" id="ocrPause">Pausar</button>
      <p class="ocr-foot warn-text">Deja la app abierta.</p>`;
  } else if (st.state === 'paused') {
    html += `<div class="ocr-bar"><div style="width:${pct.toFixed(1)}%"></div></div>
      <div class="ocr-stat"><span>En pausa · ${st.done} de ${st.total} páginas</span></div>
      <button class="btn-filled wide" id="ocrResume">Continuar</button>`;
  } else if (patch) {
    html += `<p class="ocr-desc">${st.total === 1 ? '1 página corregida' : `${st.total} páginas corregidas`}.</p>
      <button class="link-btn" id="ocrFull">Reconocer todo el libro</button>`;
  } else {
    html += `<p class="ocr-desc">${st.total} páginas reconocidas.</p>`;
  }
  box.innerHTML = html;
  box.querySelectorAll('#ocrLang button').forEach((b) => {
    b.onclick = () => { box.dataset.lang = b.dataset.lang; renderOcrBox(box); };
  });
  const from = () => { const pos = currentPosition(); return pos ? pos.page : 0; };
  const startBtn = box.querySelector('#ocrStart');
  if (startBtn) startBtn.onclick = () => { startOcr(book.id, box.dataset.lang, from(), { full: true }); };
  const fullBtn = box.querySelector('#ocrFull');
  if (fullBtn) fullBtn.onclick = () => { startOcr(book.id, st.lang || 'spa', from(), { full: true }); };
  const resumeBtn = box.querySelector('#ocrResume');
  if (resumeBtn) resumeBtn.onclick = () => { startOcr(book.id, st.lang, from()); };
  const pauseBtn = box.querySelector('#ocrPause');
  if (pauseBtn) pauseBtn.onclick = () => {
    const j = ocrJobs.get(book.id);
    if (j) j.stop = true;
    pauseBtn.disabled = true;
    pauseBtn.textContent = 'Pausando…';
  };
}

/* ------------------------------ Importar ------------------------------ */

let importing = 0;
// iPhone/iPad no dejan elegir carpetas: ahí «Añadir carpeta» abre el selector
// de archivos con selección múltiple (se eligen todos los de la carpeta).
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
$('addBtn').onclick = $('emptyAdd').onclick = () => $('fileInput').click();
$('emptyFolder').onclick = () => $(IOS ? 'fileInput' : 'folderInput').click();
$('fileInput').onchange = $('folderInput').onchange = async (e) => {
  const all = [...e.target.files];
  e.target.value = '';
  // De una carpeta llega de todo: sólo PDF y EPUB, en orden alfabético.
  const files = all.filter((f) => /\.(pdf|epub)$/i.test(f.name) || /pdf|epub/.test(f.type))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true }));
  if (!files.length) {
    if (all.length) toastLib('No hay PDF ni EPUB');
    return;
  }
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch { /* opcional */ }
  for (const f of files) await importFile(f);
};

async function importFile(file) {
  importing++;
  renderLibrarySoon();
  const id = uid();
  try {
    const buf = await file.arrayBuffer();
    if (isEpub(file.name, buf)) { await importEpub(file, buf, id); return; }
    const doc = await openPdf(new Uint8Array(buf.slice(0)));
    const meta = await readMeta(doc, file.name);
    const cover = await renderCover(doc);
    // ArrayBuffer y no Blob: Safari en modo privado no guarda Blobs en IndexedDB.
    await db.put('files', { id, data: buf });
    await db.put('books', {
      id,
      title: meta.title,
      author: meta.author,
      pages: doc.numPages,
      size: file.size,
      cover: await cover.blob.arrayBuffer(),
      coverRatio: cover.ratio,
      addedAt: Date.now(),
      openedAt: 0,
      progress: null,
      bookmarks: [],
      mode: null,
      textReady: false,
    });
    importing--;
    ensureText(id, async () => doc)
      .catch(() => {})
      .finally(() => doc.loadingTask.destroy());
    await loadLibrary();
  } catch (err) {
    importing--;
    renderLibrarySoon();
    console.error(err);
    const locked = /password/i.test(String(err && (err.name || err.message)));
    await alertDialog({
      title: 'No se pudo abrir',
      message: locked
        ? `«${file.name}» está protegido con contraseña.`
        : `«${file.name}» no es un PDF ni EPUB válido.`,
      buttons: [{ label: 'Aceptar', style: 'bold' }],
    });
  }
}

async function importEpub(file, buf, id) {
  try {
    const r = await readEpub(buf.slice(0));
    let cover = r.cover;
    let ratio = 1.5;
    if (cover) {
      try {
        const bmp = await createImageBitmap(new Blob([cover], { type: r.coverType || 'image/jpeg' }));
        ratio = bmp.height / bmp.width;
        bmp.close && bmp.close();
      } catch { cover = null; }
    }
    if (!cover) ({ cover, ratio } = await typeCover(r.title || file.name, r.author));
    await db.put('files', { id, data: buf });
    await db.put('books', {
      id,
      kind: 'epub',
      title: r.title || file.name.replace(/\.epub$/i, ''),
      author: r.author || '',
      pages: r.numPages,
      size: file.size,
      cover,
      coverRatio: ratio,
      addedAt: Date.now(),
      openedAt: 0,
      progress: null,
      bookmarks: [],
      mode: 'text',
      textReady: true,
      hasText: true,
    });
    await db.put('text', { id, v: TEXT_VERSION, source: 'epub', blocks: r.blocks, pageStart: r.pageStart, chars: r.chars, toc: r.toc, numPages: r.numPages });
  } finally {
    importing--;
  }
  await loadLibrary();
}

/** Portada tipográfica (gris, como el resto de la app) para EPUB sin portada. */
async function typeCover(title, author) {
  const W = 360;
  const H = 540;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#141414');
  grad.addColorStop(1, '#0a0a0a');
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#f2f2f7';
  g.textAlign = 'center';
  g.font = '600 32px Inter, system-ui, sans-serif';
  const words = String(title).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (g.measureText(t).width > W - 60 && line) { lines.push(line); line = w; } else line = t;
  }
  if (line) lines.push(line);
  const shown = lines.slice(0, 6);
  shown.forEach((l, i) => g.fillText(l, W / 2, H * 0.36 + i * 42 - (shown.length - 1) * 21));
  if (author) {
    g.fillStyle = '#7d7d7d';
    g.font = '400 18px Inter, system-ui, sans-serif';
    g.fillText(String(author).slice(0, 40), W / 2, H - 60);
  }
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
  return { cover: await blob.arrayBuffer(), ratio: H / W };
}

/* ------------------------------ Biblioteca ------------------------------ */

let books = [];
let editing = false;
const coverURLs = new Map();

function coverURL(b) {
  if (!b.cover) return '';
  if (!coverURLs.has(b.id)) {
    const blob = b.cover instanceof Blob ? b.cover : new Blob([b.cover], { type: 'image/jpeg' });
    coverURLs.set(b.id, URL.createObjectURL(blob));
  }
  return coverURLs.get(b.id);
}

async function loadLibrary() {
  books = await db.getAll('books');
  books.sort((a, b) => (b.openedAt || b.addedAt) - (a.openedAt || a.addedAt));
  renderLibrary();
  // Libros cuya preparación se cortó (app cerrada a medias).
  for (const b of books) if (!b.textReady && !prepJobs.has(b.id)) ensureText(b.id, async () => null).catch(() => {});
  // OCR que quedó a medias porque se cerró la app: sigue solo.
  for (const b of books) {
    if (b.ocr && !b.ocr.complete && !b.ocr.paused && !ocrJobs.has(b.id)) {
      startOcr(b.id, b.ocr.lang, b.progress ? b.progress.page : 0);  // `only` se recupera del registro
    }
  }
}

function progressLabel(b) {
  if (prepProgress.has(b.id)) return `Preparando ${Math.round(prepProgress.get(b.id) * 100)} %`;
  const o = ocrStatus(b);
  if (o.state === 'running') return `Reconociendo ${Math.round((o.done / o.total) * 100)} %`;
  const pct = b.progress ? b.progress.pct : 0;
  if (!b.openedAt || !pct) return b.author || '';  // sin empezar: el autor
  if (pct >= 0.995) return 'Terminado';
  return `${Math.max(1, Math.round(pct * 100))} %`;
}

/** Avance por páginas (cuadra con «Página X de N»), en %. */
function pageAt(b) {
  const pr = b.progress || {};
  return pr.of ? { at: pr.at, of: pr.of } : { at: (pr.page || 0) + 1, of: b.pages };
}
function pageFrac(b) {
  const { at, of } = pageAt(b);
  return Math.min(100, (at / Math.max(1, of)) * 100).toFixed(1);
}

/* ---- Buscar y ordenar ---- */
const SORTS = { recent: 'Recientes', title: 'Título', author: 'Autor', progress: 'Progreso' };
let libQuery = '';
const fold = (t) => String(t || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function visibleBooks() {
  const q = fold(libQuery.trim());
  const list = q ? books.filter((b) => fold(b.title).includes(q) || fold(b.author).includes(q)) : [...books];
  const by = (f) => (a, b) => f(a).localeCompare(f(b), 'es', { numeric: true, sensitivity: 'base' });
  const pct = (b) => (b.openedAt && b.progress ? b.progress.pct : -1);
  if (settings.sort === 'title') list.sort(by((b) => b.title));
  else if (settings.sort === 'author') list.sort((a, b) => by((x) => x.author || '\uffff')(a, b) || by((x) => x.title)(a, b));
  else if (settings.sort === 'progress') list.sort((a, b) => pct(b) - pct(a));
  return list; // «recent»: ya vienen así de loadLibrary
}

$('libSearch').oninput = (e) => { libQuery = e.target.value; renderLibrary(); };
$('sortBtn').onclick = () => {
  openSheet(`
    <div class="sheet-head"><div class="sheet-title">Ordenar</div></div>
    <div class="group">
      ${Object.entries(SORTS).map(([k, label]) => `
        <button class="row ${settings.sort === k ? 'on' : ''}" data-sort="${k}"><span>${label}</span>
          <svg class="check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></button>`).join('')}
    </div>`, {
    cls: 'compact',
    onMount(body) {
      body.querySelectorAll('[data-sort]').forEach((b) => {
        b.onclick = () => { settings.sort = b.dataset.sort; saveSettings(); closeSheet(); renderLibrary(); };
      });
    },
  });
};

/** Línea gris de cada tarjeta: estado si se está preparando; si no, la página. */
function cardMeta(b) {
  if (prepProgress.has(b.id) || ocrStatus(b).state === 'running') return progressLabel(b);
  const pct = b.progress ? b.progress.pct : 0;
  if (b.openedAt && pct >= 0.995) return 'Terminado';
  if (b.openedAt && b.progress) { const { at, of } = pageAt(b); return `${at} / ${of}`; }
  return `${b.pages} páginas`;
}

function updateCardPrep(id) {
  const el = document.querySelector(`[data-id="${id}"] .card-meta`);
  const b = books.find((x) => x.id === id);
  if (el && b) el.textContent = cardMeta(b);
}

function coverHTML(b) {
  const ratio = clamp(b.coverRatio || 1.4, 0.6, 1.8);
  return `<div class="cover" style="aspect-ratio: 1 / ${ratio.toFixed(3)}">
      ${b.cover ? `<img src="${coverURL(b)}" alt="" loading="lazy">` : ''}
    </div>`;
}

let renderQueued = false;
function renderLibrarySoon() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderLibrary(); });
}

function renderLibrary() {
  const grid = $('grid');
  const empty = !books.length && !importing;
  $('empty').hidden = !empty;
  // Sin libros, el ♡ y el + sobran: la pantalla vacía ya tiene sus botones.
  $('heartBtn').hidden = $('addBtn').hidden = !books.length;
  if (!books.length) editing = false;
  $('library').classList.toggle('editing', editing);

  // La biblioteca es una lista: cada libro en su tarjeta, el último abierto arriba.
  $('libTools').hidden = !books.length;
  const shown = visibleBooks();
  $('libNone').hidden = !books.length || shown.length > 0;
  let html = shown.map((b) => {
    const pct = b.progress ? b.progress.pct : 0;
    const started = b.openedAt && pct > 0 && pct < 0.995;
    return `
    <div class="card" data-id="${b.id}" role="button" tabindex="0">
      <div class="card-cover">
        <div class="cover">${b.cover ? `<img src="${coverURL(b)}" alt="" loading="lazy">` : `<span class="cover-ph">${esc(b.title || '')}</span>`}</div>
        <button class="del" type="button" aria-label="Eliminar" data-del="${b.id}">
          <svg viewBox="0 0 24 24"><path d="M6 12h12"/></svg>
        </button>
      </div>
      <div class="cc-info">
        <div class="cc-title">${esc(b.title)}</div>
        ${b.author ? `<div class="cc-author">${esc(b.author)}</div>` : ''}
        ${started ? `<div class="cc-progress"><div style="width:${pageFrac(b)}%"></div></div>` : ''}
        <div class="cc-meta card-meta">${cardMeta(b)}</div>
      </div>
    </div>`;
  }).join('');
  for (let i = 0; i < importing; i++) {
    html += `<div class="card importing"><div class="card-cover"><div class="cover"><div class="spinner"></div></div></div><div class="cc-info"><div class="cc-title">Importando…</div></div></div>`;
  }
  grid.innerHTML = html;

  renderBackupNote();
}

/* ------------------------------- Respaldo ------------------------------- */

function lastBackup() {
  try { return +localStorage.getItem('atr-reading:lastBackup') || 0; } catch { return 0; }
}

function ago(ts) {
  const d = Math.floor((Date.now() - ts) / 86400000);
  if (d <= 0) return 'hoy';
  if (d === 1) return 'ayer';
  if (d < 30) return `hace ${d} días`;
  const m = Math.floor(d / 30);
  return m === 1 ? 'hace un mes' : `hace ${m} meses`;
}

function backupOverdue() {
  const last = lastBackup();
  return books.length > 0 && (!last || Date.now() - last > 30 * 86400000);
}

// El aviso de respaldo vive sólo en Ajustes.
function renderBackupNote() {
  const note = document.getElementById('backupNote');
  if (!note) return;
  const last = lastBackup();
  note.classList.toggle('warn', backupOverdue());
  note.textContent = !books.length
    ? ''
    : last
      ? `Último respaldo: ${ago(last)}.`
      : 'Sin respaldo. Si borras la app, pierdes tus libros.';
  note.hidden = !note.textContent;
}

async function saveFile(file) {
  // iOS: la hoja de compartir tiene «Guardar en Archivos». Si no, descarga.
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e && e.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return true;
}

function openSettings() {
  const total = books.reduce((s, b) => s + (b.size || 0), 0);
  openSheet(`
    <div class="sheet-head"><div class="sheet-title">Ajustes</div></div>
    ${swWaiting ? `
    <div class="group">
      <div class="row upd-row"><span>Versión nueva</span><button class="upd-go" id="updGo" type="button">Actualizar</button></div>
    </div>` : ''}
    <div class="lbl">Respaldo</div>
    <div class="group">
      <button class="row" id="backupBtn" type="button">
        <span>Crear respaldo</span>
        <svg viewBox="0 0 24 24"><path d="M12 15V4M8 8l4-4 4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>
      </button>
      <button class="row" id="restoreBtn" type="button">
        <span>Restaurar respaldo</span>
        <svg viewBox="0 0 24 24"><path d="M12 4v11M8 11l4 4 4-4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>
      </button>
    </div>
    <p class="note backup-note" id="backupNote"></p>
    <div class="lbl">Almacenamiento</div>
    <div class="group">
      <div class="row"><span>Libros</span><span class="row-val">${books.length}</span></div>
      <div class="row"><span>Espacio usado</span><span class="row-val">${fmtSize(total)}</span></div>
    </div>`, {
    cls: 'compact',
    onMount(body) {
      body.querySelector('#backupBtn').onclick = doBackup;
      body.querySelector('#restoreBtn').onclick = () => $('restoreInput').click();
      const go = body.querySelector('#updGo');
      if (go) go.onclick = () => { go.disabled = true; go.textContent = 'Actualizando…'; applyUpdate(); };
      renderBackupNote();
    },
  });
}
$('settingsBtn').onclick = openSettings;

async function doBackup() {
  if (!books.length) { toastLib('No hay libros que respaldar'); return; }
  const btn = document.getElementById('backupBtn');
  if (!btn) return;
  btn.disabled = true;
  btn.querySelector('span').textContent = 'Preparando respaldo…';
  let res;
  try {
    res = await createBackup(settings);
  } catch (err) {
    console.error(err);
    await alertDialog({ title: 'No se pudo crear el respaldo', message: 'Falta espacio en el teléfono.', buttons: [{ label: 'Aceptar', style: 'bold' }] });
    return;
  } finally {
    btn.disabled = false;
    btn.querySelector('span').textContent = 'Crear respaldo';
  }
  const d = new Date();
  const name = `ATR-READING respaldo ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}${BACKUP_EXT}`;
  const file = new File([res.blob], name, { type: 'application/octet-stream' });
  // iOS sólo deja abrir «Compartir» justo después de un toque: por eso este segundo paso.
  const r = await alertDialog({
    title: 'Respaldo listo',
    message: `${res.books} ${res.books === 1 ? 'libro' : 'libros'} · ${fmtSize(res.bytes)}. Guárdalo en Archivos.`,
    buttons: [{ label: 'Cancelar', value: false }, { label: 'Guardar', value: true, style: 'bold' }],
  });
  if (!r.value) return;
  if (await saveFile(file)) {
    try { localStorage.setItem('atr-reading:lastBackup', String(Date.now())); } catch { /* */ }
    renderBackupNote();
  }
}

$('restoreInput').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  closeSheet();
  let res;
  try {
    res = await restoreBackup(file);
  } catch (err) {
    console.error(err);
    await alertDialog({
      title: 'No se pudo restaurar',
      message: err && err.message === 'not-backup'
        ? `No es un respaldo (${BACKUP_EXT}).`
        : 'Archivo dañado o falta espacio.',
      buttons: [{ label: 'Aceptar', style: 'bold' }],
    });
    return;
  }
  if (res.settings) { Object.assign(settings, res.settings); saveSettings(); }
  coverURLs.forEach((u) => URL.revokeObjectURL(u));
  coverURLs.clear();
  await loadLibrary();
  const parts = [];
  if (res.added) parts.push(`${res.added} ${res.added === 1 ? 'libro recuperado' : 'libros recuperados'}`);
  if (res.updated) parts.push(`${res.updated} con progreso actualizado`);
  await alertDialog({
    title: 'Respaldo restaurado',
    message: parts.length ? parts.join(' · ') + '.' : 'Ya tenías todo.',
    buttons: [{ label: 'Aceptar', style: 'bold' }],
  });
};

function toastLib(msg) {
  alertDialog({ title: msg, buttons: [{ label: 'Aceptar', style: 'bold' }] });
}


// Toque, pulsación larga y borrar en la cuadrícula.
(() => {
  const grid = $('grid');
  let pressTimer = null;
  let longPressed = false;
  let start = null;
  grid.addEventListener('touchstart', (e) => {
    const card = e.target.closest('.card[data-id]');
    if (!card || editing) return;
    longPressed = false;
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    pressTimer = setTimeout(() => {
      longPressed = true;
      haptic();
      card.classList.add('pressed');
      setTimeout(() => card.classList.remove('pressed'), 200);
      bookActions(card.dataset.id);
    }, 520);
  }, { passive: true });
  grid.addEventListener('touchmove', (e) => {
    if (!start) return;
    const t = e.touches[0];
    if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 8) clearTimeout(pressTimer);
  }, { passive: true });
  grid.addEventListener('touchend', () => { clearTimeout(pressTimer); start = null; });
  grid.addEventListener('contextmenu', (e) => {
    const card = e.target.closest('.card[data-id]');
    if (card) { e.preventDefault(); if (!longPressed) bookActions(card.dataset.id); }
  });
  grid.addEventListener('click', (e) => {
    if (longPressed) { longPressed = false; return; }
    const del = e.target.closest('[data-del]');
    if (del) { confirmDelete(del.dataset.del); return; }
    const card = e.target.closest('.card[data-id]');
    if (!card) return;
    bookActions(card.dataset.id);
  });
})();

async function confirmDelete(id) {
  const b = books.find((x) => x.id === id);
  if (!b) return;
  const r = await alertDialog({
    title: '¿Eliminar libro?',
    message: `Se borra con su progreso y marcadores.`,
    buttons: [{ label: 'Cancelar', value: false }, { label: 'Eliminar', value: true, style: 'danger' }],
  });
  if (!r.value) return;
  await db.deleteBook(id);
  if (coverURLs.has(id)) { URL.revokeObjectURL(coverURLs.get(id)); coverURLs.delete(id); }
  await loadLibrary();
}

function bookActions(id) {
  const b = books.find((x) => x.id === id);
  if (!b) return;
  openSheet(`
    <div class="sheet-head book-head">
      ${coverHTML(b)}
      <div>
        <div class="bh-title">${esc(b.title)}</div>
        <div class="bh-meta">${b.author ? esc(b.author) + ' · ' : ''}${b.pages} págs. · ${fmtSize(b.size || 0)}</div>
      </div>
    </div>
    <div class="group">
      <button class="row" data-act="open"><span>Leer</span><svg viewBox="0 0 24 24"><path d="M5 5h6a2 2 0 0 1 2 2v12a2 2 0 0 0-2-2H5zM19 5h-6a2 2 0 0 0-2 2v12a2 2 0 0 1 2-2h6z"/></svg></button>
      <button class="row" data-act="rename"><span>Cambiar título</span><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>
      <button class="row" data-act="reset"><span>Marcar como no leído</span><svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v5h5"/></svg></button>
    </div>
    <div class="group">
      <button class="row danger" data-act="delete"><span>Eliminar</span><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg></button>
    </div>`, {
    cls: 'compact',
    onMount(body) {
      body.querySelectorAll('[data-act]').forEach((btn) => {
        btn.onclick = async () => {
          const act = btn.dataset.act;
          closeSheet();
          if (act === 'open') openBook(id);
          if (act === 'delete') setTimeout(() => confirmDelete(id), 250);
          if (act === 'reset') {
            await db.patchBook(id, { progress: null, openedAt: 0 });
            await loadLibrary();
          }
          if (act === 'rename') {
            setTimeout(async () => {
              const r = await alertDialog({
                title: 'Cambiar título',
                input: b.title,
                buttons: [{ label: 'Cancelar', value: false }, { label: 'Guardar', value: true, style: 'bold' }],
              });
              const t = r.text && r.text.trim();
              if (r.value && t) { await db.patchBook(id, { title: t }); await loadLibrary(); }
            }, 250);
          }
        };
      });
    },
  });
}

// Título pequeño en la barra cuando el grande se esconde al desplazar.
let libQueued = false;
$('libScroll').addEventListener('scroll', () => {
  if (libQueued) return;
  libQueued = true;
  requestAnimationFrame(() => {
    libQueued = false;
    const s = $('libScroll').scrollTop;
    $('libNav').classList.toggle('scrolled', s > 38);
    $('library').classList.toggle('scrolled', s > 6);
  });
}, { passive: true });

/* ================================ Lector ================================ */

const reader = {
  id: null,
  book: null,
  doc: null,
  text: null,
  mode: 'text',
  blockEls: [],
  pageEls: [],
  observer: null,
  rendered: new Map(), // índice de página → { canvas, task }
  outline: null,
  chrome: false,
  restoring: false,
  wake: null,
};

const rScroll = $('rScroll');
const rText = $('rText');
const rPages = $('rPages');

async function openBook(id, at = null) {
  const book = await db.get('books', id);
  const file = await db.get('files', id);
  if (!book || !file) return;
  Object.assign(reader, {
    id, book, text: null, outline: null, blockEls: [], pageEls: [], chrome: false, lastTextPos: null, findQ: '',
  });
  book.openedAt = Date.now();
  db.patchBook(id, { openedAt: book.openedAt });

  $('rTitle').textContent = book.title;
  $('reader').hidden = false;
  $('reader').classList.remove('chrome');
  document.body.classList.add('reading');
  requestAnimationFrame(() => $('reader').classList.add('open'));
  applyReaderLook();
  rText.innerHTML = '';
  rPages.innerHTML = '';
  rScroll.scrollTop = 0;
  rScroll.scrollLeft = 0;
  showLoading(null);

  reader.doc = book.kind === 'epub' ? null : await openPdf(await fileBytes(file));
  if (reader.id !== id) { if (reader.doc) reader.doc.loadingTask.destroy(); return; }

  const cached = await db.get('text', id);
  if (textValid(cached)) reader.text = cached;
  const fresh = await db.get('books', id);
  reader.book.hasText = fresh.hasText;
  reader.book.garbledMany = fresh.garbledMany;
  reader.book.ocr = fresh.ocr;
  const hasText = fresh.hasText !== false;
  reader.mode = book.kind === 'epub' ? 'text' : book.mode || (hasText ? 'text' : 'pages');
  updateWakeLock();

  if (reader.mode === 'text' && !reader.text) {
    try {
      reader.text = await ensureText(id, async () => reader.doc);
    } catch {
      reader.mode = 'pages';
    }
    if (reader.id !== id) return;
    const after = await db.get('books', id);
    reader.book.hasText = after.hasText;
    reader.book.garbledMany = after.garbledMany;
    if (after.hasText === false) {
      reader.mode = 'pages';
      toast('PDF escaneado: toca Aa para reconocer su texto', 3200);
    }
  }
  hideLoading();
  buildMode(at || book.progress);
  if (!reader.text) ensureText(id, async () => reader.doc).then(async (t) => {
    if (reader.id !== id) return;
    reader.text = t;
    reader.book.hasText = (await db.get('books', id)).hasText;
  }).catch(() => {});
}

function showLoading(p) {
  $('rLoading').hidden = false;
  $('rLoadingText').textContent = p === null ? 'Abriendo…' : 'Preparando el texto…';
  $('rLoadingBar').parentElement.style.visibility = p === null ? 'hidden' : '';
  $('rLoadingBar').style.width = `${Math.round((p || 0) * 100)}%`;
}
function hideLoading() { $('rLoading').hidden = true; }

async function closeReader() {
  saveProgress.flush();
  const id = reader.id;
  reader.id = null;
  teardownPages();
  if (reader.doc) { reader.doc.loadingTask.destroy(); reader.doc = null; }
  releaseWakeLock();
  $('reader').classList.remove('open');
  document.body.classList.remove('reading');
  document.documentElement.dataset.scheme = '';
  setThemeColor(getComputedStyle(document.body).getPropertyValue('--bg').trim() || '#000000');
  setTimeout(() => {
    if (reader.id) return;
    $('reader').hidden = true;
    rText.innerHTML = '';
  }, 330);
  closeSheet();
  $('rSel').hidden = true;
  if (canHL) CSS.highlights.clear();
  await loadLibrary();
  if (!$('favs').hidden) renderFavs();
  return id;
}
$('rBack').onclick = closeReader;

/* -------------------------- Apariencia del lector -------------------------- */

function applyReaderLook() {
  const th = effectiveTheme();
  const r = $('reader');
  r.dataset.theme = th;
  document.documentElement.dataset.scheme = 'dark'; // la interfaz es siempre negra (como ATR MODELFBX)
  r.style.setProperty('--r-font', FONTS[settings.font].css);
  r.style.setProperty('--r-size', settings.fontSize + 'px');
  r.style.setProperty('--r-lh', LINE_HEIGHTS[settings.lineHeight]);
  r.style.setProperty('--r-margin', MARGINS[settings.margins] + 'px');
  r.classList.toggle('justify', settings.justify && !settings.lines);
  r.classList.toggle('lines', settings.lines);
  r.classList.toggle('pdf-colors', settings.pdfColors);
  r.classList.toggle('paged', isPaged());
  r.classList.toggle('pdf-paged', isPdfPaged());
  if (reader.id) setThemeColor(THEMES[th].bg);
}

/** Cambia algo que mueve el texto sin perder el sitio. */
function relayout(fn) {
  const pos = currentPosition();
  fn();
  applyReaderLook();
  if (reader.mode === 'pages') layoutPages();
  layoutPaged();
  restorePosition(pos);
  updatePosition();
  saveProgress();
}

systemDark.addEventListener('change', () => {
  if (reader.id) applyReaderLook();
  else setThemeColor(getComputedStyle(document.body).getPropertyValue('--bg').trim());
});

/* ------------------------------ Construir ------------------------------ */

function buildMode(pos) {
  $('reader').dataset.mode = reader.mode;
  $('reader').classList.toggle('paged', isPaged());
  $('reader').classList.toggle('pdf-paged', isPdfPaged());
  teardownPages();
  rText.innerHTML = '';
  reader.blockEls = [];
  if (reader.mode === 'text') buildText();
  else { buildPages(); paintHighlights(); }
  const n = reader.book.pages;
  $('rSlider').max = n;
  restorePosition(pos);
  updatePosition();
  if (isPaged() && pos) {
    // La tipografía puede terminar de cargar después de medir: se repite.
    const id = reader.id;
    const again = () => {
      if (reader.id !== id || !isPaged()) return;
      layoutPaged();
      restorePosition(pos);
      updatePosition();
    };
    requestAnimationFrame(again);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(again);
  }
}

// Títulos que abren capítulo: en modo Páginas empiezan en hoja nueva, como en un libro.
const CHAPTER = /^(cap[ií]tulo|chapter|parte|part|libro|pr[oó]logo|ep[ií]logo|introducci[oó]n|prefacio|pr[eé]face|interludio)\b/i;

/** Cada renglón en su <span>: corrido se ve como un párrafo; con «Renglones», uno por línea. */
const linesHTML = (s) => (s.includes('\n') ? s.split('\n').map((l) => `<span class="ln">${esc(l)}</span>`).join(' ') : esc(s));

function buildText() {
  const { blocks } = reader.text;
  const epub = reader.book.kind === 'epub';
  const parts = new Array(blocks.length);
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const opens = i > 0 && b.t === 'h' &&
      ((epub && blocks[i - 1].p !== b.p) || CHAPTER.test(b.s));
    if (b.t === 'x') {
      const range = b.n === 1 ? `Página ${b.p + 1}` : `Páginas ${b.p + 1}–${b.p + b.n}`;
      const job = ocrJobs.get(reader.id);
      parts[i] = `<div class="r-pending" data-i="${i}" data-page="${b.p}">
        <b>${range}</b><span>${job && job.running ? 'Reconociendo el texto…' : 'Aún sin reconocer'} · toca para ver el original</span></div>`;
    } else {
      parts[i] = b.t === 'h' ? `<h2 data-i="${i}"${opens ? ' class="chap"' : ''}>${esc(b.s)}</h2>`
        : b.t === 'n' ? `<p class="r-note" data-i="${i}">${linesHTML(b.s)}</p>`
          : `<p data-i="${i}">${linesHTML(b.s)}</p>`;
    }
  }
  rText.innerHTML = parts.join('') + `<div class="r-end">Fin</div>`;
  reader.blockEls = [...rText.children].slice(0, blocks.length);
  layoutPaged();
  paintHighlights();
}

/* ----------------- Libro paginado (modo Texto → «Páginas») -----------------

   El texto se reparte en columnas CSS del ancho exacto de la pantalla: cada
   columna es una hoja. Pasar de hoja = mover el texto un ancho de pantalla.
   Al cambiar la letra, el navegador vuelve a repartir y recalculamos.       */

const pg = { W: 1, total: 1, cur: 0, starts: [] };
function isPaged() { return reader.mode === 'text' && settings.layout === 'pages'; }

function layoutPaged() {
  if (!isPaged()) {
    rText.style.transform = '';
    rText.style.transition = '';
    return;
  }
  rScroll.scrollTop = 0;
  const W = rScroll.clientWidth;
  pg.W = W;
  $('reader').style.setProperty('--pw', W + 'px');
  // getClientRects y no offsetLeft: Safari devuelve offsetLeft desfasado
  // dentro de columnas justo después de cambiar la letra.
  const base = rText.getBoundingClientRect().left;
  const pageOfEl = (el, fallback) => {
    const r = el.getClientRects()[0];
    return r ? Math.floor((r.left - base + 1) / W) : fallback;
  };
  let prev = 0;
  pg.starts = reader.blockEls.map((el) => (prev = pageOfEl(el, prev)));
  const end = rText.querySelector('.r-end');
  pg.total = Math.max(1, (end ? pageOfEl(end, prev) : prev) + 1);
  pg.cur = clamp(pg.cur, 0, pg.total - 1);
  rText.style.transition = 'none';
  rText.style.transform = `translate3d(${-pg.cur * W}px, 0, 0)`;
}

/** Hoja donde termina el bloque `i` (un párrafo puede cruzar varias). */
function lastPageOf(i) {
  const rects = reader.blockEls[i].getClientRects();
  if (!rects.length) return pg.starts[i];
  const base = rText.getBoundingClientRect().left;
  return Math.floor((rects[rects.length - 1].left - base + 1) / pg.W);
}

function pagedPosition() {
  const starts = pg.starts;
  let j = 0;
  while (j < starts.length && starts[j] < pg.cur) j++; // primer bloque que empieza en esta hoja o después
  // Referencia: el primer párrafo que empieza en esta hoja (estable al cambiar
  // la letra). Si ninguno empieza aquí, el que viene de la hoja anterior.
  const i0 = j < starts.length && starts[j] === pg.cur ? j : j - 1;
  const i = clamp(i0, 0, starts.length - 1);
  const first = starts[i];
  const span = Math.max(1, lastPageOf(i) - first + 1);
  const bfrac = clamp((pg.cur - first) / span, 0, 0.999);
  const pct = pg.total > 1 ? pg.cur / (pg.total - 1) : 1;
  return { page: reader.text.blocks[i].p, frac: 0, block: i, bfrac, pct };
}

function showPage(k, animate = false) {
  pg.cur = clamp(k, 0, pg.total - 1);
  rText.style.transition = animate ? 'transform 0.28s cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none';
  rText.style.transform = `translate3d(${-pg.cur * pg.W}px, 0, 0)`;
  updatePosition();
  if (!reader.restoring) saveProgress();
}

/** Lo que se está paginando ahora (texto o PDF), o null si se desplaza. */
function pager() {
  if (isPaged()) return { el: rText, cur: pg.cur, total: pg.total, W: pg.W, show: showPage };
  if (isPdfPaged()) {
    return { el: rPages, cur: ppg.cur, total: reader.pageEls.length, W: ppg.W, show: showPdfPage, zoomed: settings.zoom > 1.01 };
  }
  return null;
}

// Deslizar el dedo para pasar de hoja.
let swipeClickBlock = 0;
/** Hay texto seleccionado: el dedo está moviendo la selección, no la hoja. */
const selecting = () => { const x = window.getSelection(); return !!x && !x.isCollapsed; };
(() => {
  let s = null;
  rScroll.addEventListener('touchstart', (e) => {
    const pgr = pager();
    // Con zoom, el dedo mueve la página ampliada; se pasa de hoja con los bordes.
    if (!pgr || pgr.zoomed || e.touches.length !== 1 || selecting()) { s = null; return; }
    const t = e.touches[0];
    s = { x: t.clientX, y: t.clientY, t: Date.now(), drag: false, dx: 0, pgr };
  }, { passive: true });
  rScroll.addEventListener('touchmove', (e) => {
    if (!s) return;
    if (e.touches.length !== 1) { s = null; return; }
    // Mantener pulsado empieza una selección: a partir de ahí, nada de pasar hoja.
    if (selecting()) {
      if (s.drag) { s.pgr.show(s.pgr.cur, true); }
      s = null;
      return;
    }
    const t = e.touches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (!s.drag) {
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) s.drag = true;
      else if (Math.abs(dy) > 10) { s = null; return; } else return;
    }
    if (e.cancelable) e.preventDefault();
    const { pgr } = s;
    const atEdge = (dx > 0 && pgr.cur === 0) || (dx < 0 && pgr.cur === pgr.total - 1);
    s.dx = atEdge ? dx * 0.3 : dx;
    pgr.el.style.transition = 'none';
    pgr.el.style.transform = `translate3d(${-pgr.cur * pgr.W + s.dx}px, 0, 0)`;
  }, { passive: false });
  rScroll.addEventListener('touchend', () => {
    if (!s || !s.drag) { s = null; return; }
    const { pgr } = s;
    const v = s.dx / Math.max(1, Date.now() - s.t);
    let k = pgr.cur;
    if (s.dx < -pgr.W * 0.18 || v < -0.35) k++;
    else if (s.dx > pgr.W * 0.18 || v > 0.35) k--;
    swipeClickBlock = Date.now();
    if (reader.chrome) setChrome(false);
    pgr.show(k, true);
    s = null;
  });
})();

/* ------------------------- Modo Original (páginas) ------------------------- */

function pageSize(i) {
  const sz = reader.text && reader.text.sizes;
  if (sz && sz[i]) return sz[i];
  if (sz && sz[0]) return sz[0];
  return [1, reader.book.coverRatio || 1.414];
}

const ppg = { cur: 0, W: 1, H: 1 }; // modo Original paginado
function isPdfPaged() { return reader.mode === 'pages' && settings.pdfLayout === 'pages'; }

function buildPages() {
  const n = reader.book.pages;
  let html = '';
  // .pgw es la «hoja» de cada página en modo paginado; al desplazar no existe (display: contents).
  for (let i = 0; i < n; i++) html += `<div class="pgw"><div class="pg" data-i="${i}"><span class="pg-n">${i + 1}</span></div></div>`;
  rPages.innerHTML = html;
  reader.pageEls = [...rPages.querySelectorAll('.pg')];
  layoutPages();
}

/** Tamaño en pantalla de una página de `pw`×`ph` puntos para que se vea entera. */
function fitPage(pw, ph) {
  const s = Math.min((ppg.W - 12) / pw, ppg.H / ph) * settings.zoom;
  return [Math.round(pw * s), Math.round(ph * s)];
}

/** Con zoom, una página «nueva» se ve centrada a lo ancho y desde arriba. */
function centerPdfPage(i) {
  const wrap = rPages.children[i];
  if (!wrap) return;
  wrap.scrollLeft = Math.max(0, (wrap.scrollWidth - wrap.clientWidth) / 2);
  wrap.scrollTop = 0;
}

function showPdfPage(k, animate = false) {
  const prev = ppg.cur;
  ppg.cur = clamp(k, 0, Math.max(0, reader.pageEls.length - 1));
  rPages.style.transition = animate ? 'transform 0.28s cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none';
  rPages.style.transform = `translate3d(${-ppg.cur * ppg.W}px, 0, 0)`;
  const wraps = rPages.children;
  if (wraps[prev] && prev !== ppg.cur) wraps[prev].classList.remove('cur');
  if (wraps[ppg.cur]) wraps[ppg.cur].classList.add('cur');
  // La página a la que se llega y sus vecinas (las que asoman al deslizar),
  // centradas. La actual sólo si se cambió de página: si no, se respeta dónde estabas.
  for (const i of [ppg.cur - 1, ppg.cur + 1]) centerPdfPage(i);
  if (prev !== ppg.cur || !animate && reader.restoring) centerPdfPage(ppg.cur);
  // Sólo se dibujan la página actual y sus vecinas: la memoria del iPhone es limitada.
  for (const i of [ppg.cur, ppg.cur + 1, ppg.cur - 1]) if (i >= 0 && i < reader.pageEls.length) renderPage(i);
  for (const i of [...reader.rendered.keys()]) if (Math.abs(i - ppg.cur) > 2) releasePage(i);
  updatePosition();
  if (!reader.restoring) saveProgress();
}

function baseWidth() {
  const w = rScroll.clientWidth - 16;
  return Math.min(w, 900) * settings.zoom;
}

function layoutPages() {
  if (isPdfPaged()) {
    if (reader.observer) { reader.observer.disconnect(); reader.observer = null; }
    rScroll.scrollTop = rScroll.scrollLeft = 0;
    rPages.style.width = '';
    ppg.W = rScroll.clientWidth;
    ppg.H = rPages.clientHeight || rScroll.clientHeight;
    $('reader').style.setProperty('--pw', ppg.W + 'px');
    reader.pageEls.forEach((el, i) => {
      const [w, h] = fitPage(...pageSize(i));
      el.style.width = w + 'px';
      el.style.height = h + 'px';
    });
    rerenderSoon();
    rPages.style.transition = 'none';
    rPages.style.transform = `translate3d(${-ppg.cur * ppg.W}px, 0, 0)`;
    return;
  }
  rPages.style.transform = '';
  if (!reader.observer && reader.pageEls.length) {
    reader.observer = new IntersectionObserver(onPagesVisible, { root: rScroll, rootMargin: '120% 40%' });
    reader.pageEls.forEach((el) => reader.observer.observe(el));
  }
  const w = baseWidth();
  rPages.style.width = Math.max(rScroll.clientWidth, w + 16) + 'px';
  reader.pageEls.forEach((el, i) => {
    const [pw, ph] = pageSize(i);
    el.style.width = w + 'px';
    el.style.height = Math.round((w * ph) / pw) + 'px';
  });
  rerenderSoon();
}

/* Al cambiar el zoom, la página se estira al instante y se redibuja nítida
   cuando se deja de cambiar (si no, cada paso de 5 % la redibujaría). */
const rerenderSoon = debounce(() => {
  for (const [i, r] of reader.rendered) {
    const el = reader.pageEls[i];
    if (el && r.width && Math.abs(r.width - el.clientWidth) > 1) rerenderPage(i);
  }
}, 220);

function onPagesVisible(entries) {
  for (const e of entries) {
    const i = +e.target.dataset.i;
    if (e.isIntersecting) renderPage(i);
    else releasePage(i);
  }
}

let renderChain = Promise.resolve();
function renderPage(i) {
  if (reader.rendered.has(i)) return;
  const slot = { canvas: null, task: null, width: 0, cancelled: false };
  reader.rendered.set(i, slot);
  const doc = reader.doc;
  renderChain = renderChain.then(async () => {
    if (slot.cancelled || doc !== reader.doc) return;
    const el = reader.pageEls[i];
    if (!el) return;
    const page = await doc.getPage(i + 1);
    if (slot.cancelled) return;
    const vp1 = page.getViewport({ scale: 1 });
    if (isPdfPaged()) {
      // Paginado: se ajusta a la página real (puede no medir lo previsto).
      const [w, h] = fitPage(vp1.width, vp1.height);
      const changed = Math.abs(el.offsetWidth - w) > 1;
      el.style.width = w + 'px';
      el.style.height = h + 'px';
      if (changed && i !== ppg.cur) centerPdfPage(i);
    }
    const cssW = el.clientWidth;
    // Ajusta la altura si esta página no tiene el tamaño previsto.
    const realH = Math.round((cssW * vp1.height) / vp1.width);
    if (!isPdfPaged() && Math.abs(realH - el.clientHeight) > 2) {
      const above = el.offsetTop < rScroll.scrollTop;
      const delta = realH - el.clientHeight;
      el.style.height = realH + 'px';
      if (above) rScroll.scrollTop += delta;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    let scale = (cssW / vp1.width) * dpr;
    const maxPx = 7_000_000; // iOS limita la memoria de canvas
    const px = vp1.width * vp1.height * scale * scale;
    if (px > maxPx) scale *= Math.sqrt(maxPx / px);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    slot.task = page.render({ canvasContext: ctx, canvas, viewport: vp });
    try {
      await slot.task.promise;
    } catch {
      canvas.width = canvas.height = 0;
      return;
    }
    if (slot.cancelled) { canvas.width = canvas.height = 0; return; }
    const old = el.querySelector('canvas');
    if (old) { old.width = old.height = 0; old.remove(); }
    el.appendChild(canvas);
    slot.canvas = canvas;
    slot.width = Math.round(cssW);
    if (Math.abs(slot.width - el.clientWidth) > 1) rerenderSoon(); // el zoom cambió mientras se dibujaba
    page.cleanup();
  }).catch(() => {});
}

function releasePage(i) {
  const slot = reader.rendered.get(i);
  if (!slot) return;
  slot.cancelled = true;
  if (slot.task) { try { slot.task.cancel(); } catch { /* ya terminó */ } }
  const el = reader.pageEls[i];
  const c = el && el.querySelector('canvas');
  if (c) { c.width = c.height = 0; c.remove(); }
  reader.rendered.delete(i);
}

function rerenderPage(i) {
  const el = reader.pageEls[i];
  const keep = el && el.querySelector('canvas');
  const slot = reader.rendered.get(i);
  if (slot) { slot.cancelled = true; if (slot.task) try { slot.task.cancel(); } catch { /* */ } }
  reader.rendered.delete(i);
  // El canvas viejo se queda (estirado) hasta que llega el nuevo: sin parpadeo.
  if (keep) keep.dataset.stale = '1';
  renderPage(i);
}

function teardownPages() {
  if (reader.observer) { reader.observer.disconnect(); reader.observer = null; }
  for (const i of [...reader.rendered.keys()]) releasePage(i);
  rPages.innerHTML = '';
  rPages.style.width = '';
  rPages.style.transform = '';
  reader.pageEls = [];
}

/**
 * Cambia el zoom del modo Original dejando en el centro de la pantalla lo
 * mismo que había antes (el zoom va «hacia el centro»).
 */
function zoomAround(z) {
  z = Math.round(clamp(z, 1, 4) * 100) / 100;
  if (isPdfPaged()) {
    const wrap = rPages.children[ppg.cur];
    const el = reader.pageEls[ppg.cur];
    if (!wrap || !el) { settings.zoom = z; saveSettings(); layoutPages(); return; }
    const wr = wrap.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    const fx = (wr.width / 2 - (er.left - wr.left)) / er.width;
    const fy = (wr.height / 2 - (er.top - wr.top)) / er.height;
    settings.zoom = z;
    saveSettings();
    layoutPages();
    const er2 = el.getBoundingClientRect();
    const ox = er2.left - wr.left + wrap.scrollLeft;
    const oy = er2.top - wr.top + wrap.scrollTop;
    wrap.scrollLeft = ox + fx * er2.width - wrap.clientWidth / 2;
    wrap.scrollTop = oy + fy * er2.height - wrap.clientHeight / 2;
  } else {
    const fx = (rScroll.scrollLeft + rScroll.clientWidth / 2) / Math.max(1, rPages.offsetWidth);
    const fy = (rScroll.scrollTop + rScroll.clientHeight / 2) / Math.max(1, rPages.offsetHeight);
    settings.zoom = z;
    saveSettings();
    layoutPages();
    rScroll.scrollLeft = fx * rPages.offsetWidth - rScroll.clientWidth / 2;
    rScroll.scrollTop = fy * rPages.offsetHeight - rScroll.clientHeight / 2;
  }
  updatePosition();
  saveProgress();
}

// Pellizcar para hacer zoom en modo Original (eventos de gesto de Safari).
(() => {
  let startZoom = 1;
  let active = false;
  const target = () => (isPdfPaged() ? reader.pageEls[ppg.cur] : rPages);
  rScroll.addEventListener('gesturestart', (e) => {
    if (reader.mode !== 'pages') return;
    e.preventDefault();
    startZoom = settings.zoom;
    active = true;
    const el = target();
    if (!el) return;
    // El efecto visual del pellizco también crece desde el centro de la pantalla.
    if (isPdfPaged()) {
      const wr = rPages.children[ppg.cur].getBoundingClientRect();
      const er = el.getBoundingClientRect();
      el.style.transformOrigin = `${wr.width / 2 - (er.left - wr.left)}px ${wr.height / 2 - (er.top - wr.top)}px`;
    } else {
      el.style.transformOrigin = `${rScroll.scrollLeft + rScroll.clientWidth / 2}px ${rScroll.scrollTop + rScroll.clientHeight / 2}px`;
    }
  });
  rScroll.addEventListener('gesturechange', (e) => {
    if (reader.mode !== 'pages' || !active) return;
    e.preventDefault();
    const z = clamp(startZoom * e.scale, 1, 4);
    const el = target();
    if (el) el.style.transform = `scale(${z / startZoom})`;
  });
  rScroll.addEventListener('gestureend', (e) => {
    if (reader.mode !== 'pages' || !active) return;
    e.preventDefault();
    active = false;
    const el = target();
    if (el) el.style.transform = '';
    zoomAround(Math.round(clamp(startZoom * e.scale, 1, 4) * 20) / 20);
  });
})();

/* --------------------------- Posición y progreso --------------------------- */

/** Último elemento cuyo borde superior está por encima de `y`. */
function findAt(els, y) {
  let lo = 0;
  let hi = els.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (els[mid].offsetTop <= y) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

function currentPosition() {
  if (!reader.id) return null;
  const y = rScroll.scrollTop;
  if (isPaged() && reader.blockEls.length) return pagedPosition();
  if (isPdfPaged() && reader.pageEls.length) {
    const n = reader.pageEls.length;
    return { page: ppg.cur, frac: 0, pct: n > 1 ? ppg.cur / (n - 1) : 1 };
  }
  if (reader.mode === 'text' && reader.blockEls.length) {
    const i = findAt(reader.blockEls, y);
    const el = reader.blockEls[i];
    const bfrac = clamp((y - el.offsetTop) / Math.max(1, el.offsetHeight), 0, 1);
    const page = reader.text.blocks[i].p;
    const max = rScroll.scrollHeight - rScroll.clientHeight;
    const pct = max > 0 ? clamp(rScroll.scrollTop / max, 0, 1) : 0;
    return { page, frac: 0, block: i, bfrac, pct };
  }
  if (reader.mode === 'pages' && reader.pageEls.length) {
    const i = findAt(reader.pageEls, y);
    const el = reader.pageEls[i];
    const frac = clamp((y - el.offsetTop) / Math.max(1, el.offsetHeight), 0, 1);
    const max = rScroll.scrollHeight - rScroll.clientHeight;
    const pct = max > 0 && rScroll.scrollTop >= max - 2 ? 1 : (i + frac) / reader.pageEls.length;
    return { page: i, frac, pct };
  }
  return null;
}

function restorePosition(pos) {
  reader.restoring = true;
  if (!pos) {
    rScroll.scrollTop = 0;
    if (isPaged()) showPage(0);
    if (isPdfPaged()) showPdfPage(0);
  } else if (reader.mode === 'text' && reader.blockEls.length) {
    let i;
    let f;
    if (pos.block != null && pos.block < reader.blockEls.length && reader.text.blocks[pos.block].p === pos.page) {
      i = pos.block; f = pos.bfrac || 0;
    } else {
      i = Math.min(reader.text.pageStart[clamp(pos.page || 0, 0, reader.text.pageStart.length - 1)], reader.blockEls.length - 1);
      f = 0;
    }
    i = Math.max(0, i);
    const el = reader.blockEls[i];
    if (isPaged()) {
      const first = pg.starts[i];
      const span = Math.max(1, lastPageOf(i) - first + 1);
      showPage(first + Math.min(span - 1, Math.floor(f * span + 1e-6)));
    } else {
      rScroll.scrollTop = el.offsetTop + f * el.offsetHeight;
    }
  } else if (isPdfPaged() && reader.pageEls.length) {
    showPdfPage(pos.page || 0);
  } else if (reader.mode === 'pages' && reader.pageEls.length) {
    const el = reader.pageEls[clamp(pos.page || 0, 0, reader.pageEls.length - 1)];
    rScroll.scrollTop = el.offsetTop + (pos.frac || 0) * el.offsetHeight;
  }
  chromeAnchor = rScroll.scrollTop;
  requestAnimationFrame(() => { reader.restoring = false; });
}

/** Número que muestra el lector para la página `p` del libro (pantalla si va por hojas). */
function screenOfPage(p) {
  if (isPaged() && reader.text && reader.text.pageStart && pg.starts.length) {
    const ps = reader.text.pageStart;
    const i = Math.min(ps[clamp(p, 0, ps.length - 1)], pg.starts.length - 1);
    return pg.starts[i] + 1;
  }
  return p + 1;
}

function goToPage(p) {
  restorePosition({ page: p, frac: 0 });
  updatePosition();
  saveProgress();
}

const saveProgress = debounce(() => {
  if (!reader.id) return;
  const pos = currentPosition();
  if (!pos) return;
  // «at / of»: lo mismo que muestra el lector, para que la biblioteca diga igual.
  const paged = isPaged();
  pos.at = paged ? pg.cur + 1 : pos.page + 1;
  pos.of = paged ? pg.total : reader.book.pages;
  reader.book.progress = pos;
  db.patchBook(reader.id, { progress: pos, mode: reader.mode });
}, 600);

function updatePosition() {
  const pos = currentPosition();
  if (!pos) return;
  const paged = isPaged();
  const n = paged ? pg.total : reader.book.pages;
  const p = paged ? pg.cur + 1 : pos.page + 1;
  if (+slider.max !== n) slider.max = n;
  if (!sliding) slider.value = p;
  setSliderFill();
  // En un EPUB desplazándose, la unidad es el capítulo (no tiene páginas fijas).
  $('rPos').textContent = `${p} / ${n}`;
  $('rLeft').textContent = pos.pct >= 0.995 ? 'Terminado' : `${Math.round((p / n) * 100)} %`;
  $('rMini').textContent = `${p} / ${n}`;
  updateMarkBtn(pos.page);
}

let chromeAnchor = 0;
// Una vez por cuadro, no en cada evento: el desplazamiento no se traba.
let scrollQueued = false;
rScroll.addEventListener('scroll', () => {
  if (!reader.id || scrollQueued) return;
  scrollQueued = true;
  requestAnimationFrame(() => {
    scrollQueued = false;
    if (!reader.id) return;
    updatePosition();
    if (!reader.restoring) {
      saveProgress();
      if (reader.chrome && Math.abs(rScroll.scrollTop - chromeAnchor) > 40) setChrome(false);
    }
  });
}, { passive: true });

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    for (const [id, j] of ocrJobs) if (!j.running && !j.stop && j.done < j.total) startOcr(id, j.lang, 0);
  }
  if (document.visibilityState === 'hidden') saveProgress.flush();
  else updateWakeLock();
});
window.addEventListener('pagehide', () => saveProgress.flush());

/* ------------------------- Barras, toques y deslizador ------------------------- */

function setChrome(on) {
  reader.chrome = on;
  chromeAnchor = rScroll.scrollTop;
  $('reader').classList.toggle('chrome', on);
}

rScroll.addEventListener('click', (e) => {
  if (!reader.id) return;
  const pend = e.target.closest('.r-pending');
  if (pend) {
    reader.lastTextPos = currentPosition();
    switchMode('pages', { page: +pend.dataset.page, frac: 0 });
    return;
  }
  if (Date.now() - swipeClickBlock < 400) return;
  // Si hay texto seleccionado, este toque sólo quita la selección (como en iOS).
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) { sel.removeAllRanges(); return; }
  // Tocar un subrayado: sus opciones.
  const hl = reader.mode === 'text' && hlAt(e.clientX, e.clientY);
  if (hl) { highlightSheet(hl); return; }
  const x = e.clientX / window.innerWidth;
  // Bordes: página anterior / siguiente. Centro: muestra u oculta las herramientas.
  if (!reader.chrome && settings.tapZones && (x < 0.22 || x > 0.78)) {
    turn(x < 0.22 ? -1 : 1);
    return;
  }
  setChrome(!reader.chrome);
});

function turn(dir) {
  if (isPaged()) { showPage(pg.cur + dir, true); return; }
  if (isPdfPaged()) { showPdfPage(ppg.cur + dir, true); return; }
  const lh = reader.mode === 'text' ? settings.fontSize * LINE_HEIGHTS[settings.lineHeight] : 40;
  const step = rScroll.clientHeight - lh * 2 - 30;
  rScroll.scrollBy({ top: dir * step, behavior: 'smooth' });
}

let sliding = false;
const slider = $('rSlider');
function setSliderFill() {
  const pct = ((slider.value - 1) / Math.max(1, slider.max - 1)) * 100;
  slider.style.setProperty('--fill', pct + '%');
}
slider.addEventListener('input', () => {
  sliding = true;
  setSliderFill();
  $('rPos').textContent = `${slider.value} / ${slider.max}`;
  $('rLeft').textContent = `${Math.round((slider.value / slider.max) * 100)} %`;
});
slider.addEventListener('change', () => {
  sliding = false;
  sliderJump(+slider.value);
});

/** Ir a la posición `n` del deslizador (1…max): hoja del libro o página del PDF. */
function sliderJump(n) {
  n = clamp(Math.round(n), 1, +slider.max);
  if (isPaged()) showPage(n - 1);
  else goToPage(n - 1);
}

/* Arrastre fino, como en las barras de video del iPhone: mientras arrastras,
   cuanto más subes el dedo, más despacio avanza el deslizador. */
const SCRUB_SPEEDS = [
  [60, 1, ''],
  [130, 0.5, '½×'],
  [210, 0.25, '¼×'],
  [Infinity, 0.08, 'fino'],
];
function showScrub(v, label) {
  slider.value = Math.round(v);
  setSliderFill();
  const n = Math.round(v);
  $('rPos').textContent = `${n} / ${slider.max}`;
  const pct = `${Math.round((n / slider.max) * 100)} %`;
  $('rLeft').textContent = label ? `${pct} · ${label}` : pct;
}
(() => {
  let t = null;
  const THUMB = 16; // ancho del botón del deslizador (css)
  slider.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    e.preventDefault();
    const r = slider.getBoundingClientRect();
    const x = e.touches[0].clientX;
    const max = +slider.max;
    const track = Math.max(1, r.width - THUMB);
    const thumbX = r.left + THUMB / 2 + ((slider.value - 1) / Math.max(1, max - 1)) * track;
    let value = +slider.value;
    // Si no se toca el botón del deslizador, salta a donde está el dedo.
    if (Math.abs(x - thumbX) > 26) value = 1 + clamp((x - r.left - THUMB / 2) / track, 0, 1) * (max - 1);
    t = { lastX: x, value, perPx: (max - 1) / track, top: r.top };
    sliding = true;
    showScrub(value, SCRUB_SPEEDS[0][2]);
  }, { passive: false });
  slider.addEventListener('touchmove', (e) => {
    if (!t) return;
    e.preventDefault();
    const touch = e.touches[0];
    const up = Math.max(0, t.top - touch.clientY);
    const [, factor, label] = SCRUB_SPEEDS.find(([lim]) => up < lim);
    t.value = clamp(t.value + (touch.clientX - t.lastX) * t.perPx * factor, 1, +slider.max);
    t.lastX = touch.clientX;
    showScrub(t.value, label);
  }, { passive: false });
  const end = () => {
    if (!t) return;
    const v = t.value;
    t = null;
    sliding = false;
    sliderJump(v);
  };
  slider.addEventListener('touchend', end);
  slider.addEventListener('touchcancel', end);
})();

// Tocar «Página X de N»: escribir el número exacto.
$('rPos').addEventListener('click', async () => {
  const max = +slider.max;
  const r = await alertDialog({
    title: 'Ir a la página',
    message: `1 – ${max}`,
    input: String(slider.value),
    numeric: true,
    buttons: [{ label: 'Cancelar', value: false }, { label: 'Ir', value: true, style: 'bold' }],
  });
  const n = parseInt(r.text, 10);
  if (r.value && n >= 1) sliderJump(Math.min(n, max));
});

/* ------------------------------- Marcadores ------------------------------- */

function updateMarkBtn(page) {
  const marks = (reader.book && reader.book.bookmarks) || [];
  $('rMark').classList.toggle('on', marks.some((m) => m.page === page));
}

$('rMark').onclick = async () => {
  const pos = currentPosition();
  if (!pos) return;
  const marks = [...(reader.book.bookmarks || [])];
  const k = marks.findIndex((m) => m.page === pos.page);
  if (k >= 0) {
    marks.splice(k, 1);
    toast('Marcador eliminado');
  } else {
    marks.push({ page: pos.page, at: Date.now(), snippet: snippetAt(pos) });
    marks.sort((a, b) => a.page - b.page);
    toast(`Página ${pos.page + 1} marcada`);
  }
  haptic();
  reader.book.bookmarks = marks;
  await db.patchBook(reader.id, { bookmarks: marks });
  updateMarkBtn(pos.page);
};

function snippetAt(pos) {
  if (!reader.text) return '';
  const i = pos.block != null ? pos.block : reader.text.pageStart[pos.page];
  const b = reader.text.blocks[i];
  return b ? b.s.replace(/\n/g, ' ').slice(0, 110) : '';
}

/* --------------------------------- Índice --------------------------------- */

/** Índice del libro abierto: el del archivo o, si no trae, los títulos detectados. */
async function readerOutline() {
  if (!reader.outline) {
    reader.outline = reader.book.kind === 'epub'
      ? (reader.text && reader.text.toc) || []
      : reader.doc ? await readOutline(reader.doc) : [];
  }
  if (reader.outline.length || !reader.text) return { outline: reader.outline, fromHeadings: false };
  const outline = reader.text.blocks
    .filter((b) => b.t === 'h' && b.s.length > 1 && b.s.length < 90)
    .map((b) => ({ title: b.s.replace(/\n/g, ' '), page: b.p, depth: 0 }));
  return { outline, fromHeadings: true };
}

/** «Capítulo 5. Título» → «Título». */
function chapterTitle(t) {
  const m = /^(?:cap[ií]tulo|chapter|parte|part)\s+(\d+|[ivxlc]+)\s*[.:\-–—]?\s*(.*)$/i.exec(t);
  return m && m[2] ? m[2] : t;
}

$('rToc').onclick = async () => {
  const epub = reader.book.kind === 'epub';
  const { outline, fromHeadings } = await readerOutline();
  const pos = currentPosition();
  const cur = pos ? pos.page : 0;
  let curIdx = -1;
  outline.forEach((o, i) => { if (o.page <= cur) curIdx = i; });

  const marks = reader.book.bookmarks || [];
  const items = outline.map((o) => ({ ...o, t: chapterTitle(o.title) }));
  const tocHTML = outline.length
    ? `<div class="group list">${items.map((o, i) => `
        <button class="row toc d${o.depth} ${i === curIdx ? 'current' : ''}" data-page="${o.page}">
          <span class="toc-t">${esc(o.t)}</span><span class="toc-p">${epub && !isPaged() ? '' : screenOfPage(o.page)}</span>
        </button>`).join('')}</div>
       ${fromHeadings ? '<p class="note">Índice detectado automáticamente.</p>' : ''}`
    : '<p class="placeholder">Este PDF no trae índice.</p>';
  const marksHTML = marks.length
    ? `<div class="group list">${marks.map((m) => `
        <div class="row mark" data-page="${m.page}">
          <div class="mark-t"><b>${epub ? 'Capítulo' : 'Página'} ${m.page + 1}</b>${m.snippet ? `<span>${esc(m.snippet)}…</span>` : ''}</div>
          <button class="mark-del" data-del="${m.page}" aria-label="Quitar">
            <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>
          </button>
        </div>`).join('')}</div>`
    : '<p class="placeholder">Sin marcadores.</p>';

  openSheet(`
    <div class="sheet-head">
      <div class="seg" id="tocSeg">
        <button class="on" data-tab="toc">Índice</button>
        <button data-tab="marks">Marcadores</button>
      </div>
    </div>
    <div id="tabToc">${tocHTML}</div>
    <div id="tabMarks" hidden>${marksHTML}</div>`, {
    cls: 'tall',
    onMount(body) {
      body.querySelectorAll('#tocSeg button').forEach((b) => {
        b.onclick = () => {
          body.querySelectorAll('#tocSeg button').forEach((x) => x.classList.toggle('on', x === b));
          body.querySelector('#tabToc').hidden = b.dataset.tab !== 'toc';
          body.querySelector('#tabMarks').hidden = b.dataset.tab !== 'marks';
        };
      });
      body.addEventListener('click', async (e) => {
        const del = e.target.closest('[data-del]');
        if (del) {
          const pg = +del.dataset.del;
          reader.book.bookmarks = (reader.book.bookmarks || []).filter((m) => m.page !== pg);
          await db.patchBook(reader.id, { bookmarks: reader.book.bookmarks });
          del.closest('.row').remove();
          updateMarkBtn(currentPosition().page);
          return;
        }
        const row = e.target.closest('[data-page]');
        if (!row) return;
        closeSheet();
        setChrome(false);
        goToPage(+row.dataset.page);
      });
      const curEl = body.querySelector('.row.current');
      if (curEl) setTimeout(() => curEl.scrollIntoView({ block: 'center' }), 30);
    },
  });
};

/* ---------------------------- Cambiar de modo ---------------------------- */

function switchMode(mode, at) {
  if (mode === reader.mode) { if (at) goToPage(at.page); return; }
  let pos = at || currentPosition();
  if (!at) {
    if (reader.mode === 'text') reader.lastTextPos = pos;
    else if (reader.lastTextPos && pos && reader.lastTextPos.page === pos.page) pos = reader.lastTextPos;
  }
  reader.mode = mode;
  const body = document.getElementById('sheetBody');
  body.querySelectorAll('#modeSeg button').forEach((x) => x.classList.toggle('on', x.dataset.mode === mode));
  const t = body.querySelector('#textOpts');
  const pg = body.querySelector('#pageOpts');
  if (t) t.hidden = mode !== 'text';
  if (pg) pg.hidden = mode !== 'pages';
  body.querySelectorAll('[data-only]').forEach((el) => { el.hidden = el.dataset.only !== mode; });
  buildMode(pos);
  saveProgress();
}

/* ----------------------------- Hoja «Aa» ----------------------------- */

$('rAa').onclick = () => {
  const textAvailable = reader.text && reader.book.hasText !== false;
  // Iconos: renglones juntos/normales/separados y márgenes estrechos/normales/amplios.
  const LH_ICON = { tight: 4, normal: 5.5, loose: 7 };
  const MG_ICON = { narrow: 4, normal: 6.5, wide: 9 };
  const lhIcon = (g) => `<svg viewBox="0 0 24 24"><path d="M5 ${12 - g}h14M5 12h14M5 ${12 + g}h14"/></svg>`;
  const mgIcon = (m) => `<svg viewBox="0 0 24 24"><rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M${3.5 + m} 9h${17 - 2 * m}M${3.5 + m} 12h${17 - 2 * m}M${3.5 + m} 15h${17 - 2 * m}"/></svg>`;
  const sw = (flag, label) => `<label class="aa-row"><span>${label}</span><input type="checkbox" class="switch" data-flag="${flag}" ${settings[flag] ? 'checked' : ''}></label>`;
  const themes = `
    <div class="aa-themes">
      ${Object.entries(THEMES).map(([k, t]) => `
        <button class="aa-theme t-${k} ${settings.theme === k ? 'on' : ''}" data-theme="${k}" aria-label="${t.label}" title="${t.label}"><span class="swatch"></span></button>`).join('')}
    </div>`;
  openSheet(`
    <div class="sheet-head">
      <div class="seg" id="modeSeg">
        <button data-mode="text" class="${reader.mode === 'text' ? 'on' : ''}" ${textAvailable ? '' : 'disabled'}>Texto</button>
        <button data-mode="pages" class="${reader.mode === 'pages' ? 'on' : ''}" ${reader.book.kind === 'epub' ? 'disabled' : ''}>Original</button>
      </div>
    </div>
    ${!reader.text ? '<p class="note">Texto: preparando…</p>' : ''}
    ${ocrTopBox() ? ocrBoxHTML(reader.book) : ''}

    ${themes}

    <div id="textOpts" ${reader.mode === 'text' ? '' : 'hidden'}>
      <div class="aa-row">
        <span>Tamaño</span>
        <div class="aa-step stepper">
          <button data-step="-1" aria-label="Letra más pequeña"><span style="font-size:13px">A</span></button>
          <div class="stepper-val" id="sizeVal">${settings.fontSize}</div>
          <button data-step="1" aria-label="Letra más grande"><span style="font-size:19px">A</span></button>
        </div>
      </div>

      <div class="aa-fonts">
        ${Object.entries(FONTS).map(([k, f]) => `
          <button class="aa-font ${settings.font === k ? 'on' : ''}" data-font="${k}">
            <span class="aa-font-aa" style="font-family:${f.css.replace(/"/g, '&quot;')}">Aa</span>
            <span class="aa-font-n">${f.label}</span>
          </button>`).join('')}
      </div>

      <div class="aa-row">
        <span>Interlineado</span>
        <div class="seg small aa-seg" data-key="lineHeight">
          ${['tight', 'normal', 'loose'].map((v) => `<button data-v="${v}" aria-label="${v}">${lhIcon(LH_ICON[v])}</button>`).join('')}
        </div>
      </div>
      <div class="aa-row">
        <span>Márgenes</span>
        <div class="seg small aa-seg" data-key="margins">
          ${['narrow', 'normal', 'wide'].map((v) => `<button data-v="${v}" aria-label="${v}">${mgIcon(MG_ICON[v])}</button>`).join('')}
        </div>
      </div>
    </div>

    <div id="pageOpts" ${reader.mode === 'pages' ? '' : 'hidden'}>
      <div class="aa-row">
        <span>Zoom</span>
        <div class="aa-step stepper">
          <button data-zoom="-1" aria-label="Alejar"><svg viewBox="0 0 24 24"><path d="M6 12h12"/></svg></button>
          <div class="stepper-val" id="zoomVal">${Math.round(settings.zoom * 100)} %</div>
          <button data-zoom="1" aria-label="Acercar"><svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg></button>
        </div>
      </div>
      ${sw('pdfColors', 'Adaptar colores al tema')}
    </div>

    ${['layout', 'pdfLayout'].map((key) => `
        <div class="aa-row" data-only="${key === 'layout' ? 'text' : 'pages'}">
          <span>Pasar</span>
          <div class="seg small aa-seg wide" data-key="${key}">
            <button data-v="pages">Páginas</button><button data-v="scroll">Scroll</button>
          </div>
        </div>`).join('')}

    ${!ocrTopBox() && reader.book.kind !== 'epub'
      ? `<div data-only="text" class="aa-ocr">${ocrBoxHTML(reader.book)}</div>`
      : ''}

    <details class="aa-more">
      <summary>Más opciones<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></summary>
      <div class="aa-more-body">
        <div data-only="text">
          ${sw('lines', 'Renglones como el original')}
          ${sw('justify', 'Justificar')}
        </div>
        ${sw('tapZones', 'Tocar bordes para avanzar')}
        ${sw('keepAwake', 'Pantalla siempre encendida')}
      </div>
    </details>`, {
    cls: 'aa-sheet',
    onMount(body) {
      body.querySelectorAll('[data-only]').forEach((el) => { el.hidden = el.dataset.only !== reader.mode; });
      const sync = () => {
        body.querySelectorAll('.seg[data-key]').forEach((s) => {
          s.querySelectorAll('button').forEach((b) => b.classList.toggle('on', settings[s.dataset.key] === b.dataset.v));
        });
        body.querySelectorAll('[data-font]').forEach((b) => b.classList.toggle('on', settings.font === b.dataset.font));
        body.querySelectorAll('[data-theme]').forEach((b) => b.classList.toggle('on', settings.theme === b.dataset.theme));
        body.querySelector('#sizeVal').textContent = settings.fontSize;
        body.querySelector('#zoomVal').textContent = Math.round(settings.zoom * 100) + ' %';
      };
      sync();
      const change = (fn) => { relayout(fn); saveSettings(); sync(); };

      body.querySelectorAll('#modeSeg button').forEach((b) => {
        b.onclick = () => {
          if (b.disabled || b.dataset.mode === reader.mode) return;
          switchMode(b.dataset.mode);
        };
      });
      const box = body.querySelector('#ocrBox');
      if (box) renderOcrBox(box);
      body.querySelectorAll('[data-step]').forEach((b) => {
        b.onclick = () => change(() => { settings.fontSize = clamp(settings.fontSize + +b.dataset.step, 13, 36); });
      });
      // Zoom de 5 en 5 %; manteniendo pulsado sigue solo.
      body.querySelectorAll('[data-zoom]').forEach((b) => {
        let hold = null;
        const step = () => {
          zoomAround(Math.round((settings.zoom + +b.dataset.zoom * 0.05) * 20) / 20);
          sync();
        };
        const stop = () => { clearTimeout(hold); clearInterval(hold); hold = null; };
        b.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          step();
          hold = setTimeout(() => { hold = setInterval(step, 90); }, 420);
        });
        ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, stop));
      });
      body.querySelectorAll('[data-font]').forEach((b) => {
        b.onclick = () => change(() => { settings.font = b.dataset.font; });
      });
      body.querySelectorAll('.seg[data-key] button').forEach((b) => {
        b.onclick = () => change(() => { settings[b.parentElement.dataset.key] = b.dataset.v; });
      });
      body.querySelectorAll('[data-theme]').forEach((b) => {
        b.onclick = () => change(() => { settings.theme = b.dataset.theme; });
      });
      body.querySelectorAll('[data-flag]').forEach((inp) => {
        inp.onchange = () => {
          const k = inp.dataset.flag;
          if (k === 'justify' || k === 'lines') change(() => { settings[k] = inp.checked; });
          else { settings[k] = inp.checked; saveSettings(); applyReaderLook(); }
          if (k === 'keepAwake') updateWakeLock();
        };
      });
    },
  });
};

/* ---------------------- Pantalla encendida (Wake Lock) ---------------------- */

async function updateWakeLock() {
  if (!settings.keepAwake || !reader.id || document.visibilityState !== 'visible') {
    releaseWakeLock();
    return;
  }
  if (reader.wake || !('wakeLock' in navigator)) return;
  try {
    reader.wake = await navigator.wakeLock.request('screen');
    reader.wake.addEventListener('release', () => { reader.wake = null; });
  } catch { /* no permitido */ }
}
function releaseWakeLock() {
  if (reader.wake) { reader.wake.release().catch(() => {}); reader.wake = null; }
}

/* --------------------------- Girar el teléfono --------------------------- */

let lastW = window.innerWidth;
window.addEventListener('resize', debounce(() => {
  if (!reader.id || window.innerWidth === lastW) return;
  lastW = window.innerWidth;
  relayout(() => {});
}, 150));

/* ================================ Favoritos ================================
   Se guardan en la ficha de cada libro (así entran en el respaldo):
     favs[]       → { id, kind: 'chapter' | 'page' | 'quote', page, block, bfrac,
                      at (número que mostraba el lector), title, text, ts }      */

const HEART_PATH = '<path d="M12 20s-7-4.4-9.2-9A4.8 4.8 0 0 1 12 6.6 4.8 4.8 0 0 1 21.2 11C19 15.6 12 20 12 20z"/>';

/** Número que muestra el lector para el bloque `i` (hoja si va por hojas). */
function screenOfBlock(i, page) {
  if (isPaged() && i != null && pg.starts[i] != null) return pg.starts[i] + 1;
  return screenOfPage(page);
}

function textFrom(block, max) {
  if (!reader.text || block == null) return '';
  let out = '';
  for (let i = block; i < reader.text.blocks.length && out.length < max; i++) {
    out += (out ? ' ' : '') + reader.text.blocks[i].s.replace(/\n/g, ' ');
  }
  return out.slice(0, max);
}

async function saveReaderFavs() {
  await db.patchBook(reader.id, { favs: reader.book.favs });
}

/* ---- ♡ en el lector: libro, capítulo o página ---- */
$('rFav').onclick = async () => {
  const pos = currentPosition();
  if (!pos) return;
  const b = reader.book;
  b.favs = b.favs || [];
  const { outline } = await readerOutline();
  let ch = null;
  for (const o of outline) if (o.page <= pos.page) ch = o;
  const at = isPaged() ? pg.cur + 1 : pos.page + 1;
  const find = {
    chapter: () => ch && b.favs.find((f) => f.kind === 'chapter' && f.page === ch.page),
    page: () => b.favs.find((f) => f.kind === 'page' && f.page === pos.page),
  };
  const opt = (k, label, sub) => `
    <button class="fav-opt ${find[k]() ? 'on' : ''}" data-k="${k}" type="button">
      <svg viewBox="0 0 24 24">${HEART_PATH}</svg>
      <span class="fav-opt-l">${label}</span><span class="fav-opt-s">${sub}</span>
    </button>`;
  openSheet(`
    <div class="sheet-head"><div class="sheet-title">Favoritos</div></div>
    ${ch ? opt('chapter', 'Capítulo', esc(chapterTitle(ch.title))) : ''}
    ${opt('page', 'Página', String(at))}
    ${reader.mode === 'text' ? '<p class="note fav-hint">Para subrayar, selecciona el texto.</p>' : ''}`, {
    cls: 'compact',
    onMount(body) {
      body.querySelectorAll('.fav-opt').forEach((btn) => {
        btn.onclick = async () => {
          const k = btn.dataset.k;
          const cur = find[k]();
          if (cur) b.favs = b.favs.filter((f) => f !== cur);
          else if (k === 'chapter') b.favs.push({ id: uid(), kind: 'chapter', page: ch.page, title: chapterTitle(ch.title), ts: Date.now() });
          else {
            const start = pos.block != null ? pos.block : reader.text ? reader.text.pageStart[pos.page] : null;
            b.favs.push({ id: uid(), kind: 'page', page: pos.page, block: pos.block, bfrac: pos.bfrac, at, text: textFrom(start, 320), ts: Date.now() });
          }
          btn.classList.toggle('on', !!find[k]());
          haptic();
          await saveReaderFavs();
        };
      });
    },
  });
};

/* ---------------- Subrayar, compartir y buscar dentro del libro ----------------
   Un subrayado es una frase de favoritos con color y su rango exacto:
     { kind: 'quote', block, o0, b1, o1, color, text, … }
   (block/o0 = inicio, b1/o1 = fin; desplazamientos dentro del texto del bloque).
   Se pintan con la API de resaltados de CSS: no tocan el HTML del libro, así
   que sobreviven a cambiar la letra o a repaginar.                          */

const HL_COLORS = { y: 'Amarillo', b: 'Azul', p: 'Rosa' };
const canHL = !!(window.CSS && CSS.highlights && window.Highlight);
const squash = (t) => String(t || '').replace(/\s+/g, '');

/** Nodo de texto y desplazamiento para el carácter `off` del bloque `i`. */
function blockPoint(i, off) {
  const el = reader.blockEls[i];
  if (!el) return null;
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = off;
  let last = null;
  let n;
  while ((n = w.nextNode())) {
    if (left <= n.data.length) return [n, left];
    left -= n.data.length;
    last = n;
  }
  return last ? [last, last.data.length] : null;
}

/** Al revés: punto del DOM → { block, off }. */
function pointOffset(node, off) {
  let el = node.nodeType === 1 ? node : node.parentElement;
  if (el === rText) {
    const kids = reader.blockEls;
    if (off < kids.length) return { block: off, off: 0 };
    const i = kids.length - 1;
    return i >= 0 ? { block: i, off: kids[i].textContent.length } : null;
  }
  while (el && el.parentElement !== rText) el = el.parentElement;
  if (!el || el.dataset.i == null) return null;
  const r = document.createRange();
  r.setStart(el, 0);
  r.setEnd(node, off);
  return { block: +el.dataset.i, off: r.toString().length };
}

function textRange(b0, o0, b1, o1) {
  const a = blockPoint(b0, o0);
  const z = blockPoint(b1, o1);
  if (!a || !z) return null;
  const r = document.createRange();
  try { r.setStart(a[0], a[1]); r.setEnd(z[0], z[1]); } catch { return null; }
  return r;
}

/** Rango de un subrayado, sólo si el texto sigue siendo el mismo (el OCR puede cambiarlo). */
function hlRange(f) {
  if (f.b1 == null || !reader.blockEls[f.block] || !reader.blockEls[f.b1]) return null;
  const r = textRange(f.block, f.o0, f.b1, f.o1);
  return r && squash(r.toString()).startsWith(squash(f.text)) ? r : null;
}

const readerHLs = () => (reader.book && reader.book.favs || []).filter((f) => f.kind === 'quote' && f.color);

function paintHighlights() {
  if (!canHL) return;
  const sets = { y: [], b: [], p: [] };
  if (reader.id && reader.mode === 'text' && reader.blockEls.length) {
    for (const f of readerHLs()) {
      const r = sets[f.color] && hlRange(f);
      if (r) sets[f.color].push(r);
    }
  }
  for (const k of Object.keys(sets)) CSS.highlights.set('hl-' + k, new Highlight(...sets[k]));
}

/** Subrayado bajo el dedo, si lo hay. */
function hlAt(x, y) {
  for (const f of readerHLs()) {
    const r = hlRange(f);
    if (!r) continue;
    for (const q of r.getClientRects()) {
      if (x >= q.left - 2 && x <= q.right + 2 && y >= q.top - 2 && y <= q.bottom + 2) return f;
    }
  }
  return null;
}

async function copyQuote(f, b) {
  const by = [b.title, b.author].filter(Boolean).join(', ');
  const text = f.kind === 'chapter' ? f.title : f.text;
  await navigator.clipboard.writeText(f.kind === 'quote' ? `“${text}”\n— ${by}` : `${text}\n— ${by}`);
}

/** Hoja con la imagen lista y un botón: el iPhone sólo deja compartir justo después de tocar. */
function shareSheet(f, b) {
  openSheet(`
    <div class="share-wrap">
      <img class="share-prev" id="sharePrev" alt="">
      <button class="btn-filled wide" id="shareGo" type="button" disabled>Creando imagen…</button>
    </div>`, {
    cls: 'compact',
    async onMount(body) {
      const file = await quoteImage(f, b);
      const img = body.querySelector('#sharePrev');
      if (!img || !img.isConnected) return;
      img.src = URL.createObjectURL(file);
      const go = body.querySelector('#shareGo');
      go.disabled = false;
      go.textContent = 'Compartir';
      go.onclick = async () => { if (await saveFile(file)) closeSheet(); };
    },
  });
}

/* ---- Al seleccionar texto: barra con colores para subrayar y compartir ---- */
let selInfo = null;
let selHide = null;
document.addEventListener('selectionchange', () => {
  if (!reader.id || reader.mode !== 'text') return;
  const sel = window.getSelection();
  const txt = sel && !sel.isCollapsed ? sel.toString().replace(/\s+/g, ' ').trim() : '';
  if (!txt || !rText.contains(sel.anchorNode)) {
    // Con retraso: en el iPhone, tocar el botón puede quitar la selección antes del clic.
    clearTimeout(selHide);
    selHide = setTimeout(() => { $('rSel').hidden = true; }, 350);
    return;
  }
  clearTimeout(selHide);
  const r = sel.getRangeAt(0);
  selInfo = { text: txt.slice(0, 1200), a: pointOffset(r.startContainer, r.startOffset), z: pointOffset(r.endContainer, r.endOffset) };
  $('rSel').hidden = false;
});

function endSelection() {
  selInfo = null;
  $('rSel').hidden = true;
  const sel = window.getSelection();
  if (sel) sel.removeAllRanges();
}

$('rSel').addEventListener('pointerdown', (e) => e.preventDefault()); // que no se pierda la selección
$('rSel').onclick = async (e) => {
  const btn = e.target.closest('button');
  if (!btn || !selInfo || !reader.id) return;
  const { text, a, z } = selInfo;
  const block = a ? a.block : ((currentPosition() || {}).block ?? null);
  const page = block != null ? reader.text.blocks[block].p : ((currentPosition() || {}).page || 0);
  const f = { id: uid(), kind: 'quote', page, block, bfrac: 0, at: screenOfBlock(block, page), text, ts: Date.now() };
  endSelection();
  if (btn.dataset.color) {
    f.color = btn.dataset.color;
    if (a && z) Object.assign(f, { o0: a.off, b1: z.block, o1: z.off });
    reader.book.favs = reader.book.favs || [];
    reader.book.favs.push(f);
    await saveReaderFavs();
    paintHighlights();
    haptic();
    toast('Subrayado');
  } else {
    shareSheet(f, reader.book);
  }
};

/* ---- Tocar un subrayado: color, compartir, copiar o quitar ---- */
function highlightSheet(f) {
  openSheet(`
    <div class="hl-pick">${Object.entries(HL_COLORS).map(([k, l]) =>
      `<button class="hl-dot big ${f.color === k ? 'on' : ''}" data-color="${k}" type="button" aria-label="${l}"></button>`).join('')}</div>
    <div class="group">
      <button class="row" data-act="share"><span>Compartir como imagen</span><svg viewBox="0 0 24 24"><path d="M12 15V4M8 8l4-4 4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg></button>
      <button class="row" data-act="copy"><span>Copiar</span><svg viewBox="0 0 24 24"><path d="M9 9h10v11H9zM5 15V4h10"/></svg></button>
    </div>
    <div class="group">
      <button class="row danger" data-act="remove"><span>Quitar subrayado</span><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>`, {
    cls: 'compact',
    onMount(body) {
      body.querySelectorAll('.hl-dot').forEach((d) => {
        d.onclick = async () => {
          f.color = d.dataset.color;
          body.querySelectorAll('.hl-dot').forEach((x) => x.classList.toggle('on', x === d));
          haptic();
          await saveReaderFavs();
          paintHighlights();
        };
      });
      body.querySelector('[data-act="share"]').onclick = () => { closeSheet(); setTimeout(() => shareSheet(f, reader.book), 250); };
      const cp = body.querySelector('[data-act="copy"]');
      cp.onclick = async () => {
        try {
          await copyQuote(f, reader.book);
          cp.querySelector('span').textContent = 'Copiado';
          haptic();
          setTimeout(closeSheet, 600);
        } catch { cp.querySelector('span').textContent = 'No se pudo copiar'; }
      };
      body.querySelector('[data-act="remove"]').onclick = async () => {
        reader.book.favs = (reader.book.favs || []).filter((x) => x !== f);
        closeSheet();
        await saveReaderFavs();
        paintHighlights();
        haptic();
      };
    },
  });
}

/* ---- Buscar en el libro ---- */

/** Minúsculas y sin tildes, carácter a carácter: las posiciones no cambian. */
function foldKeep(s) {
  let out = '';
  for (const c of s) {
    const d = c.normalize('NFD')[0].toLowerCase()[0] || c;
    out += c.length === 2 ? d + ' ' : d; // los caracteres dobles ocupan 2
  }
  return out;
}

function searchBook(q) {
  const t = reader.text;
  if (!t) return [];
  if (!reader.findIdx || reader.findIdx.text !== t) {
    reader.findIdx = { text: t, f: t.blocks.map((b) => (b.t === 'x' ? '' : foldKeep(b.s.replace(/\n/g, ' ')))) };
  }
  const needle = foldKeep(q.trim().replace(/\s+/g, ' '));
  if (needle.length < 2) return null;
  const out = [];
  const F = reader.findIdx.f;
  for (let i = 0; i < F.length && out.length < 300; i++) {
    let k = F[i].indexOf(needle);
    while (k >= 0 && out.length < 300) {
      out.push({ i, k, n: needle.length });
      k = F[i].indexOf(needle, k + needle.length);
    }
  }
  return out;
}

function findSnippet({ i, k, n }) {
  const s = reader.text.blocks[i].s.replace(/\n/g, ' ');
  const a = Math.max(0, k - 50);
  const pre = (a > 0 ? '…' + s.slice(a, k).replace(/^\S*\s/, '') : s.slice(0, k));
  return `${esc(pre)}<b>${esc(s.slice(k, k + n))}</b>${esc(s.slice(k + n, k + n + 110))}`;
}

let findTimer = null;
function flashFind(r) {
  if (!canHL) return;
  CSS.highlights.set('find', new Highlight(r));
  clearTimeout(findTimer);
  findTimer = setTimeout(() => CSS.highlights.delete('find'), 2600);
}

function goToFind({ i, k, n }) {
  const b = reader.text.blocks[i];
  if (reader.mode !== 'text') { goToPage(b.p); return; }
  restorePosition({ page: b.p, block: i, bfrac: 0 });
  const r = textRange(i, k, i, k + n);
  if (r) {
    const q = r.getClientRects()[0] || r.getBoundingClientRect();
    if (isPaged()) showPage(Math.floor((q.left - rText.getBoundingClientRect().left + 1) / pg.W));
    else rScroll.scrollTop += q.top - rScroll.clientHeight * 0.35;
    flashFind(r);
  }
  updatePosition();
  saveProgress();
}

$('rFind').onclick = () => {
  if (!reader.text) { toast('Este libro aún no tiene texto'); return; }
  const last = reader.findQ || '';
  openSheet(`
    <div class="sheet-head">
      <label class="search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/></svg>
        <input id="findQ" type="search" placeholder="Buscar en el libro" autocomplete="off" spellcheck="false" enterkeyhint="search">
      </label>
    </div>
    <p class="find-count" id="findCount" hidden></p>
    <div class="group list" id="findList" hidden></div>`, {
    cls: 'tall',
    onMount(body) {
      const input = body.querySelector('#findQ');
      const list = body.querySelector('#findList');
      const count = body.querySelector('#findCount');
      let hits = [];
      const run = () => {
        reader.findQ = input.value;
        const res = searchBook(input.value);
        hits = res || [];
        count.hidden = res === null;
        count.textContent = !hits.length ? 'Sin resultados' : hits.length >= 300 ? 'Más de 300' : `${hits.length} ${hits.length === 1 ? 'resultado' : 'resultados'}`;
        list.hidden = !hits.length;
        list.innerHTML = hits.map((h, j) => {
          const p = reader.text.blocks[h.i].p;
          return `<button class="row find-r" data-j="${j}" type="button"><span class="find-s">${findSnippet(h)}</span><span class="toc-p">${reader.mode === 'text' ? screenOfBlock(h.i, p) : p + 1}</span></button>`;
        }).join('');
      };
      input.value = last;
      if (last) run();
      input.addEventListener('input', debounce(run, 180));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
      list.onclick = (e) => {
        const row = e.target.closest('.find-r');
        if (!row) return;
        const h = hits[+row.dataset.j];
        closeSheet();
        setChrome(false);
        setTimeout(() => goToFind(h), 60);
      };
      if (!last) setTimeout(() => input.focus(), 320);
    },
  });
};

/* ---- Vista de favoritos (tipo Pinterest) ----
   Mural de tarjetas de distinto alto, lo último guardado primero. Arriba,
   control segmentado por tipo.                                            */
const fav = { kind: 'all' };

function favItems() {
  const items = [];
  for (const b of books) for (const f of b.favs || []) items.push({ ...f, b });
  return items.sort((x, y) => (y.ts || 0) - (x.ts || 0));
}

function favCardHTML(f) {
  const b = f.b;
  const attrs = `class="pin pin-${f.kind}" data-book="${b.id}" data-fid="${f.id}" role="button" tabindex="0"`;
  const by = `<div class="pin-by"><span class="pin-av">${b.cover ? `<img src="${coverURL(b)}" alt="" loading="lazy">` : ''}</span><span>${esc(b.title)}</span></div>`;
  if (f.kind === 'chapter') {
    return `<div ${attrs}><div class="pin-box"><div class="pin-ch">${esc(f.title)}</div></div>${by}</div>`;
  }
  if (f.kind === 'quote') {
    const n = (f.text || '').length;
    const size = n < 90 ? 'l' : n < 220 ? 'm' : 's';
    return `<div ${attrs}><div class="pin-box"${f.color ? ` data-hl="${f.color}"` : ''}><p class="pin-q pin-q-${size}">${esc(f.text)}</p></div>${by}</div>`;
  }
  return `<div ${attrs}><div class="pin-box pin-page"><span class="pin-n">${f.at || ''}</span><p class="pin-snip">${esc(f.text || '')}</p></div>${by}</div>`;
}

function renderFavs() {
  const all = favItems();
  $('favEmpty').hidden = all.length > 0;
  $('favBar').hidden = !all.length;

  const seg = $('favFilters');
  seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.k === fav.kind));
  requestAnimationFrame(() => placeFavThumb(seg));

  const items = all.filter((f) => fav.kind === 'all' || f.kind === fav.kind);
  $('favGrid').innerHTML = items.map(favCardHTML).join('');
  $('favNone').hidden = !all.length || items.length > 0;
}

/** Pastilla deslizante del control segmentado (como en las hojas). */
function placeFavThumb(seg) {
  let thumb = seg.querySelector(':scope > .seg-thumb');
  const first = !thumb;
  if (first) {
    thumb = document.createElement('i');
    thumb.className = 'seg-thumb';
    seg.prepend(thumb);
    thumb.style.transition = 'none';
  }
  const on = seg.querySelector(':scope > button.on');
  if (!on || !on.offsetWidth) { thumb.style.opacity = '0'; return; }
  thumb.style.opacity = '1';
  thumb.style.transform = `translateX(${on.offsetLeft}px)`;
  thumb.style.width = on.offsetWidth + 'px';
  if (first) requestAnimationFrame(() => { thumb.style.transition = ''; });
}
window.addEventListener('resize', () => { if (!$('favs').hidden) placeFavThumb($('favFilters')); });

function openFavs() {
  fav.kind = 'all';
  renderFavs();
  $('favs').hidden = false;
  $('favScroll').scrollTop = 0;
}
$('heartBtn').onclick = openFavs;
initLyrics({ toast, openSheet, closeSheet, alertDialog });
(window.requestIdleCallback || ((f) => setTimeout(f, 1500)))(() => { pdfLib().catch(() => {}); }, { timeout: 3000 });
$('favBack').onclick = () => { $('favs').hidden = true; };
$('favFilters').onclick = (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  fav.kind = btn.dataset.k;
  renderFavs();
};

function favOpen(bookId, fid) {
  const b = books.find((x) => x.id === bookId);
  const f = b && (b.favs || []).find((x) => x.id === fid);
  if (f) openBook(b.id, { page: f.page, block: f.block, bfrac: f.bfrac || 0, frac: 0 });
}

/** Acciones de una tarjeta: ir, compartir como imagen, copiar y quitar. */
function favActions(bookId, fid) {
  const b = books.find((x) => x.id === bookId);
  const f = b && (b.favs || []).find((x) => x.id === fid);
  if (!f) return;
  const text = f.kind === 'chapter' ? f.title : f.text;
  openSheet(`
    <div id="favActs">
      <div class="group">
        <button class="row" data-act="open"><span>Ir ${f.at ? 'a la página ' + f.at : 'al libro'}</span><svg viewBox="0 0 24 24"><path d="M5 5h6a2 2 0 0 1 2 2v12a2 2 0 0 0-2-2H5zM19 5h-6a2 2 0 0 0-2 2v12a2 2 0 0 1 2-2h6z"/></svg></button>
        <button class="row" data-act="share"><span>Compartir como imagen</span><svg viewBox="0 0 24 24"><path d="M12 15V4M8 8l4-4 4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg></button>
        ${text ? `<button class="row" data-act="copy"><span>Copiar</span><svg viewBox="0 0 24 24"><path d="M9 9h10v11H9zM5 15V4h10"/></svg></button>` : ''}
      </div>
      <div class="group">
        <button class="row danger" data-act="remove"><span>Quitar de favoritos</span><svg viewBox="0 0 24 24">${HEART_PATH}</svg></button>
      </div>
    </div>`, {
    cls: 'compact',
    onMount(body) {
      body.querySelector('[data-act="open"]').onclick = () => { closeSheet(); favOpen(bookId, fid); };
      body.querySelector('[data-act="remove"]').onclick = () => { closeSheet(); setTimeout(() => removeFav(bookId, fid), 250); };
      const cp = body.querySelector('[data-act="copy"]');
      if (cp) {
        cp.onclick = async () => {
          try {
            await copyQuote(f, b);
            cp.querySelector('span').textContent = 'Copiado';
            haptic();
            setTimeout(closeSheet, 600);
          } catch { cp.querySelector('span').textContent = 'No se pudo copiar'; }
        };
      }
      body.querySelector('[data-act="share"]').onclick = () => { closeSheet(); setTimeout(() => shareSheet(f, b), 250); };
    },
  });
}

/** Tarjeta 1080×1350 (formato de Instagram): la frase, el libro y la marca. */
async function quoteImage(f, b) {
  const W = 1080;
  const H = 1350;
  const PAD = 110;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const SERIF = 'ui-serif, "New York", Georgia, serif';
  try { await Promise.all([document.fonts.load('600 34px Inter'), document.fonts.load('400 28px Inter')]); } catch { /* sin Inter */ }

  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);

  // Marca arriba a la derecha y comilla grande arriba a la izquierda.
  g.fillStyle = '#4a4a4a';
  g.font = '600 24px Inter, system-ui, sans-serif';
  g.textAlign = 'right';
  g.fillText('ATR READING', W - PAD, PAD + 20);
  g.textAlign = 'left';

  const loadCover = async () => {
    if (!b.cover) return null;
    try {
      const img = new Image();
      img.src = coverURL(b);
      await img.decode();
      return img;
    } catch { return null; }
  };
  const fit = (t, w) => {
    if (g.measureText(t).width <= w) return t;
    while (t.length && g.measureText(t + '…').width > w) t = t.slice(0, -1);
    return t + '…';
  };
  const done = async (kind) => {
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const name = `${String(b.title).replace(/[\\/:*?"<>|]+/g, '').slice(0, 40).trim() || 'Libro'} - ${kind}.png`;
    return new File([blob], name, { type: 'image/png' });
  };

  // Arriba a la izquierda: comilla grande (frase) o etiqueta (capítulo / página).
  if (f.kind === 'quote') {
    g.fillStyle = '#2e2e2e';
    g.font = `400 240px ${SERIF}`;
    g.fillText('“', PAD - 14, PAD + 210);
  } else {
    g.fillStyle = '#7d7d7d';
    g.font = '600 26px Inter, system-ui, sans-serif';
    const label = f.kind === 'chapter' ? 'CAPÍTULO' : `PÁGINA${f.at ? ' ' + f.at : ''}`;
    if (g.letterSpacing !== undefined) g.letterSpacing = '4px';
    g.fillText(label, PAD, PAD + 20);
    if (g.letterSpacing !== undefined) g.letterSpacing = '0px';
  }
  const body = f.kind === 'chapter' ? f.title
    : f.kind === 'page' ? (f.text ? f.text + '…' : `Página ${f.at || ''}`)
      : f.text;

  // El texto: el mayor tamaño que quepa en la caja.
  const boxTop = 330;
  const boxBottom = 1040;
  const maxW = W - 2 * PAD;
  const wrap = (size) => {
    g.font = `400 ${size}px ${SERIF}`;
    const lines = [];
    for (const para of String(body || '').split(/\n+/)) {
      let line = '';
      for (const word of para.split(/\s+/)) {
        const t = line ? line + ' ' + word : word;
        if (g.measureText(t).width > maxW && line) { lines.push(line); line = word; } else line = t;
      }
      if (line) lines.push(line);
    }
    return lines;
  };
  let size = 66;
  let lines = wrap(size);
  while (size > 28 && lines.length * size * 1.42 > boxBottom - boxTop) { size -= 2; lines = wrap(size); }
  const lh = size * 1.42;
  const maxLines = Math.floor((boxBottom - boxTop) / lh);
  if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] += '…'; }
  g.fillStyle = '#f2f2f2';
  g.font = `400 ${size}px ${SERIF}`;
  g.textBaseline = 'top';
  let y = boxTop + (boxBottom - boxTop - lines.length * lh) / 2;
  for (const l of lines) { g.fillText(l, PAD, y); y += lh; }
  g.textBaseline = 'alphabetic';

  // Pie: portada pequeña, título y autor.
  let x = PAD;
  const footY = 1130;
  const img = await loadCover();
  if (img) {
    const cw = 76;
    const ch = 114;
    const r = Math.max(cw / img.width, ch / img.height);
    g.save();
    g.beginPath();
    g.rect(x, footY, cw, ch);
    g.clip();
    g.drawImage(img, x + (cw - img.width * r) / 2, footY + (ch - img.height * r) / 2, img.width * r, img.height * r);
    g.restore();
    x += cw + 28;
  }
  g.fillStyle = '#f2f2f2';
  g.font = '600 34px Inter, system-ui, sans-serif';
  g.fillText(fit(b.title, W - PAD - x), x, footY + 46);
  if (b.author) {
    g.fillStyle = '#7d7d7d';
    g.font = '400 28px Inter, system-ui, sans-serif';
    g.fillText(fit(b.author, W - PAD - x), x, footY + 90);
  }

  return done(f.kind === 'chapter' ? 'capitulo' : f.kind === 'page' ? 'pagina' : 'frase');
}

async function removeFav(bookId, fid) {
  const b = books.find((x) => x.id === bookId);
  if (!b) return;
  const r = await alertDialog({
    title: '¿Quitar de favoritos?',
    buttons: [{ label: 'Cancelar', value: false }, { label: 'Quitar', value: true, style: 'danger' }],
  });
  if (!r.value) return;
  await db.patchBook(bookId, { favs: (b.favs || []).filter((f) => f.id !== fid) });
  await loadLibrary();
  renderFavs();
}

// Toque: abre el libro ahí. Pulsación larga o clic derecho: acciones.
(() => {
  const grid = $('favGrid');
  let timer = null;
  let long = false;
  let start = null;
  const target = (e) => e.target.closest('.pin');
  grid.addEventListener('touchstart', (e) => {
    const card = target(e);
    if (!card) return;
    long = false;
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    timer = setTimeout(() => { long = true; haptic(); favActions(card.dataset.book, card.dataset.fid); }, 520);
  }, { passive: true });
  grid.addEventListener('touchmove', (e) => {
    if (start && Math.hypot(e.touches[0].clientX - start.x, e.touches[0].clientY - start.y) > 8) clearTimeout(timer);
  }, { passive: true });
  grid.addEventListener('touchend', () => { clearTimeout(timer); start = null; });
  grid.addEventListener('contextmenu', (e) => {
    const card = target(e);
    if (card) { e.preventDefault(); if (!long) favActions(card.dataset.book, card.dataset.fid); }
  });
  grid.addEventListener('click', (e) => {
    if (long) { long = false; return; }
    const card = target(e);
    if (!card) return;
    favOpen(card.dataset.book, card.dataset.fid);
  });
  grid.addEventListener('keydown', (e) => {
    const card = target(e);
    if (card && e.key === 'Enter' && e.target === card) favOpen(card.dataset.book, card.dataset.fid);
  });
})();

/* -------------------------------- Arranque -------------------------------- */

setThemeColor(getComputedStyle(document.body).getPropertyValue('--bg').trim() || '#000000');
loadLibrary();

/* ---- Actualizaciones ---- */
let swWaiting = null;
let updating = false;
function setUpdate(sw) {
  swWaiting = sw;
  $('updBadge').hidden = !sw;
}
function applyUpdate() {
  updating = true;
  if (swWaiting && swWaiting.postMessage) swWaiting.postMessage('skip');
  // Si el service worker no responde, recargar igual.
  setTimeout(() => location.reload(), 3000);
}

// En desarrollo (localhost o IP local) no hay caché: siempre se ve lo último.
const DEV = /^(localhost|127\.|192\.168\.|10\.)/.test(location.hostname);
if (DEV && 'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
  if (window.caches) caches.keys().then((ks) => ks.forEach((k) => caches.delete(k))).catch(() => {});
  // Para ver la viñeta en local: ?upd
  if (/[?&]upd\b/.test(location.search)) setUpdate({});
}
if (!DEV && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    // Una versión nueva queda esperando hasta que se toque «Actualizar».
    const hasOld = () => !!navigator.serviceWorker.controller;
    const watch = (sw) => {
      if (!sw) return;
      sw.addEventListener('statechange', () => { if (sw.state === 'installed' && hasOld()) setUpdate(sw); });
    };
    if (reg.waiting && hasOld()) setUpdate(reg.waiting);
    watch(reg.installing);
    reg.addEventListener('updatefound', () => watch(reg.installing));
    // Buscar versión nueva al volver a la app y cada 30 min.
    // Como mucho una vez cada 2 min (cada consulta baja sw.js, ~20 KB).
    let lastCheck = Date.now();
    const check = () => {
      if (!navigator.onLine || Date.now() - lastCheck < 2 * 60 * 1000) return;
      lastCheck = Date.now();
      reg.update().catch(() => {});
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    setInterval(check, 30 * 60 * 1000);
  }).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (updating) location.reload(); });
  // Unos segundos después de abrir, baja en segundo plano lo que falte para
  // abrir cualquier PDF sin internet (tipografías e imágenes de pdf.js, ~1 MB).
  setTimeout(() => {
    if (!navigator.onLine) return;
    navigator.serviceWorker.ready.then((reg) => reg.active && reg.active.postMessage('warm')).catch(() => {});
  }, 4000);
}
