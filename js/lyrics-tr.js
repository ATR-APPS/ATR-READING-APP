/* --------------------------------------------------------------------------
   Prepara las letras para el traductor (puro; se puede probar en Node).

   El modelo traduce bien frases completas y en lenguaje corriente, pero una
   letra viene cortada en versos y llena de jerga. Por eso:

     1. Los versos que forman una sola frase se traducen juntos y el resultado
        se vuelve a repartir entre sus líneas.
     2. La jerga y los modismos se cambian antes por su forma corriente
        («I'm over you» → «I have forgotten you»).
     3. Coros («oh, na na na»), ecos («down, down, down») y voces entre
        paréntesis se tratan aparte, para que no ensucien la frase.
     4. Las frases de una estrofa se traducen juntas, separadas con « • », para
        que el modelo vea el contexto (quién habla, a quién, de qué, en qué
        tiempo). El modelo respeta ese separador, así que luego cada frase
        recupera su parte. Con un punto, en cambio, a veces se come frases.
   -------------------------------------------------------------------------- */

/** Súbela al cambiar las reglas: las canciones guardadas se retraducen. */
export const TR_VERSION = 4;

const MAX_LINES = 4;
const MAX_WORDS = 32;
// Bloque de contexto: frases de una misma estrofa que se traducen juntas.
const BLOCK_UNITS = 6;
const BLOCK_WORDS = 56;
const SEP = ' • ';

const set = (s) => new Set(s.split(' '));
const words = (s) => s.toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) || [];
const cap = (s) => s.replace(/\p{L}/u, (c) => c.toUpperCase());

/* --------------------------------- Idioma --------------------------------- */

const COMMON = {
  es: set('que el la los las de y en un una es por con para mi tu yo te se lo pero como más si ya estoy está eres soy quiero cuando porque muy todo nada amor al del'),
  en: set("the you i and to my it is of in your that on for with be all but love i'm don't we so this are it's you're can't was what when just never know"),
};
function langScore(s, lang) {
  let n = 0;
  for (const w of words(s.replace(/’/g, "'"))) if (COMMON[lang].has(w)) n++;
  return n + (lang === 'es' ? 2 * (s.match(/[ñáéíóú¿¡]/gi) || []).length : 0);
}
/** ¿La letra está en español? (sin internet: por letras y palabras comunes). */
export const isSpanish = (list) => langScore(list.join(' '), 'es') > langScore(list.join(' '), 'en');

/* ----------------------------- Jerga y modismos ----------------------------- */

// [expresión, forma corriente]. Van en orden: primero se abren las
// contracciones, para que los modismos sólo necesiten una forma.
const RULES = {
  en: [
    [/\b(\p{L}{2,})in'(?=[^\p{L}]|$)/giu, '$1ing'], // dancin' → dancing
    [/(^|[^\p{L}])'?(?:cause|cuz|coz)\b(?! of\b)/giu, '$1because'],
    [/(?<!\b(?:the|a|my) )(?<![\p{L}'])'?till?\b/giu, 'until'],
    [/(^|[^\p{L}])'em\b/giu, '$1them'],
    [/(^|[^\p{L}])'(?:bout)\b/giu, '$1about'],
    [/(^|[^\p{L}])'round\b/giu, '$1around'],
    [/\bgonna\b/gi, 'going to'],
    [/\bwanna\b/gi, 'want to'],
    [/\b(?:gotta|got to)\b/gi, 'have to'],
    [/\b(?:have|'ve) have to\b/gi, ' have to'],
    [/\bgimme\b/gi, 'give me'],
    [/\blemme\b/gi, 'let me'],
    [/\bkinda\b/gi, 'kind of'],
    [/\b(out|lot)ta\b/gi, '$1 of'],
    [/\bdunno\b/gi, "don't know"],
    [/\by'?all\b/gi, 'you all'],
    [/\bya\b/gi, 'you'],
    [/\b(I) ain't\b/g, "$1'm not"],
    [/\b(you|we|they) ain't\b/gi, "$1 aren't"],
    [/\b(he|she|it|that|this) ain't\b/gi, "$1 isn't"],
    [/\bain't (?:no|nothing)(?=\b)/gi, (m) => "there's " + m.split(' ')[1]],
    [/\bain't\b/gi, "isn't"],
    // «nena» supone que es una mujer. «A baby», «the baby» sí es un bebé.
    [/(?<!\b(?:a|the|like|little|new) )(?:\bmy )?\b(?:baby|babe)\b(?! (?:girl|boy|blue|steps?)\b)/gi, 'my love'],

    [/\bI(?:'m| am) (?:so |finally )?over you\b/gi, 'I have forgotten you'],
    [/\b(\p{L}+(?:'ll| will)) (?:ever |never )?be (?:so )?over (you|him|her)\b/giu, (m, a, b) => `${a} ${/never/i.test(m) ? 'never ' : ''}forget ${b}`],
    [/\bget over (you|him|her)\b/gi, 'forget $1'],
    [/\b(?:got|have) it (?:so )?bad for (you|him|her)\b/gi, 'am crazy about $1'],
    [/\bout of my league\b/gi, 'too good for me'],
    [/\bfell for (you|him|her)(?: so)? (?:hard|fast|deep)\b/gi, 'fell madly in love with $1'],
    [/\b(fall|fell|falling|fallen) for (you|him|her)\b/gi, '$1 in love with $2'],
    [/\b(?:go|take it) easy on me\b/gi, "don't be so hard on me"],
    [/(\bI swear) (?:I|it|you) (?:am|do|did|is|are)\b/gi, '$1'],
    [/\b(?:been |gone )?(?:through|to) hell and back\b/gi, (m) => (/^(been|gone)/i.test(m) ? 'I have been through hell' : 'through hell')],
    [/\b(?:on my own|all by myself|by myself)\b/gi, 'alone'],
    [/\bhold on (?:tight )?to me\b/gi, 'hug me tight'],
    [/\bmess(?:ing|ed)? with my (?:head|mind)\b/gi, 'driving me crazy'],
    [/\bhead over heels(?: in love)?\b/gi, 'madly in love'],
    [/\bmiss(?:ing)? you like crazy\b/gi, (m) => m.replace(/like crazy/i, 'so much')],
    [/\bworth the while\b/gi, 'worth it'],
    [/\bmean(s|t)? the world to\b/gi, 'mean$1 everything to'],
    [/\bgot your back\b/gi, 'will always be here for you'],
    [/\bput a spell on (me|you|him|her)\b/gi, 'bewitched $1'],
    [/\bthat's just the way it goes\b/gi, "that's life"],
    [/\b(we|you and I|you and me)((?:'re| are| were))? meant to be$/gi, '$1$2 meant to be together'],
    [/\b(feel|feeling|felt) (?:so )?blue\b/gi, '$1 sad'],
    [/\b(bring|brought) me (?:back )?to life\b/gi, (m, v) => (/^bring/i.test(v) ? 'give me back my life' : 'gave me back my life')],
    [/\bgive in to (me|you|love)\b/gi, 'surrender to $1'],
    [/\bonce in a blue moon\b/gi, 'almost never'],
    [/\bcry(?:ing)? my eyes out\b/gi, (m) => m.replace(/my eyes out/i, 'without stopping')],
    [/\bfor old times'? sake\b/gi, 'in memory of the old times'],
    [/\bleft me (?:high and dry|hanging)\b/gi, 'abandoned me'],
    [/\bcut me (?:some|a little) slack\b/gi, "don't be so hard on me"],
  ],
  es: [
    [/\bpa['’]l(?=\s)/gi, 'para el'],
    [/\bpa['’]?(?=\s)/gi, 'para'],
    [/\bto['’](?=[\s,.!?]|$)/gi, 'todo'],
    [/\bna['’](?=[\s,.!?]|$)/gi, 'nada'],
    [/(^|\s)['’]?toy(?=\s)/gi, '$1estoy'],
    [/(^|\s)['’](t[áa]s?)(?=\s|$)/gi, (m, a, b) => `${a}es${b.replace('a', 'á')}`],
    [/(\p{L}{2,})ao(?=[\s,.!?]|$)/giu, '$1ado'], // enamorao → enamorado
    [/\b(mam|pap)(?:i|ita|ito|acita|acito)(?![\p{L}])/giu, 'mi amor'],
    [/\b(?:bebé|bebe|bb|nena)(?![\p{L}])/giu, 'mi amor'],
    [/\bestoy hasta (?:la coronilla|las narices|la madre|el gorro)\b/gi, 'estoy harto'],
    [/\bme tienes mal\b/gi, 'me tienes loco'],
    [/\bse me fue la noche\b/gi, 'pasé la noche'],
    [/\bse me fue la vida\b/gi, 'pasé la vida'],
    [/\btengo ganas de\b/gi, 'quiero'],
    [/\bme muero de ganas de\b/gi, 'me muero por'],
    [/\bme haces falta\b/gi, 'te extraño'],
    [/\bme hace falta\b/gi, 'necesito'],
    [/\bme vale (?:madres?|verga)\b/gi, 'no me importa'],
    [/\bcon el corazón en la mano\b/gi, 'con mi corazón en mi mano'],
    [/\bme d[ai]s? la gana\b/gi, 'quiero'],
    [/\becharte al olvido\b/gi, 'olvidarte'],
    [/\bme la paso (?=\p{L}+ndo)/giu, 'siempre estoy '],
    [/\bno hay quien me pare\b/gi, 'nadie me puede parar'],
    [/\bme quedé con las ganas de\b/gi, 'nunca pude'],
    [/\bque me parta un rayo\b/gi, 'que me muera'],
    [/\bte quiero con locura\b/gi, 'te amo locamente'],
    [/\bni modo\b/gi, 'no hay remedio'],
  ],
};

/* ------------------------------ Coros y ecos ------------------------------ */

const VOCAL = /^(?:o+h*|a+h+|u+h+|o+o+h*|a+y+|e+h+|e+y+|h+e+y+|m+h*m+|w+h*o+a*h*|y+e+a+h*|y+e+h+|n+a+h*|l+a+|d+a+|d+o+o+|sh+a+|b+a+|hu+h+|w+o+w+|u+|o+|ye|yo|ay|ooh)$/i;
const isVocal = (s) => { const w = words(s); return !w.length || w.every((x) => VOCAL.test(x)) && (w.length > 1 || !/^(?:u|o|a|yo|la|da)$/i.test(w[0])); };

/** «Don't let me down, down, down» → sin el eco. */
function dropEcho(s) {
  const parts = s.split(/\s*,\s*/);
  const keep = [parts[0]];
  for (const p of parts.slice(1)) {
    const a = words(keep[keep.length - 1]).join(' ');
    const b = words(p).join(' ');
    if (b && (a === b || a.endsWith(' ' + b))) continue;
    keep.push(p);
  }
  return keep.join(', ') + (/[.!?…]$/.test(s) && !/[.!?…]$/.test(keep[keep.length - 1]) ? s.slice(-1) : '');
}

function plain(s, sl) {
  let t = s.replace(/[’‘`´]/g, "'").replace(/[“”"«»♪]/g, '').replace(/\s+/g, ' ').trim();
  const upper = t === t.toUpperCase() && t !== t.toLowerCase() && words(t).length > 1;
  if (upper) t = t.toLowerCase();
  for (const [re, to] of RULES[sl]) t = t.replace(re, to);
  t = dropEcho(t);
  if (sl === 'en') t = t.replace(/\bi\b/g, 'I');
  return cap(t.trim());
}

/* ----------------------------- Versos → frases ----------------------------- */

// Con estas palabras al final, el verso quedó a medias.
const OPEN = {
  en: set("a an the to of for with from at and or but if when than as my your his our their i'm you're we're they're into without like until because"),
  es: set('el la los las un una unos unas de del al a en con por para y e o pero si cuando que como mi tu su mis tus sus tan sin hasta desde porque me te se nos'),
};
// Con estas al principio, el verso sigue la frase del anterior. (Las que abren
// una oración completa, como «when» o «si», se traducen bien por separado.)
const CONT = {
  en: set('who whom whose that which to with without of for from in into on at by through than over under between beyond'),
  es: set('que quien quienes cual de del con sin en por para hasta desde entre sobre a al tras bajo'),
};
const NEW = {
  en: set('and but so or now then oh hey yeah when if because while as like'),
  es: set('y pero o ahora entonces ay oye así cuando si porque mientras como'),
};

function follows(a, b, sl) {
  if (/[.!?…;:]$/.test(a)) return false;
  const wa = words(a);
  const wb = words(b);
  if (!wa.length || !wb.length || wa.join(' ') === wb.join(' ')) return false;
  return (!/,$/.test(a) && OPEN[sl].has(wa[wa.length - 1])) || CONT[sl].has(wb[0]);
}

/** Une versos en una frase; el segundo va en minúscula si no es nombre propio. */
function join(list, names) {
  return list.reduce((s, t) => {
    const w = (t.match(/^[\p{L}']+/u) || [''])[0];
    const low = /^I(?:'|$)/.test(w) || names.has(w) ? t : t.charAt(0).toLowerCase() + t.slice(1);
    return s + ' ' + low;
  });
}

/* ----------------------------- Frase → versos ----------------------------- */

const stem = (w) => (w.length > 5 ? w.slice(0, 5) : w);
const weight = (w) => (w.length > 3 ? 1 : 0.5);

/**
 * Reparte la traducción de una frase entre sus versos. `refs` es cada verso
 * traducido por separado: no se muestra, sirve para saber dónde cortar.
 * Devuelve null si el reparto no es de fiar.
 */
export function split(text, refs, tl) {
  const W = text.split(/\s+/).filter(Boolean);
  const n = W.length;
  const K = refs.length;
  const lens = refs.map((r) => Math.max(1, r.length));
  const total = lens.reduce((a, b) => a + b, 0);
  if (n < K * 1.5 || text.length < total * 0.55 || text.length > total * 1.7) return null;
  const key = W.map((w) => stem(words(w)[0] || ''));
  const cum = [0];
  for (const w of W) cum.push(cum[cum.length - 1] + w.length + 1);

  const seg = (a, b, k) => {
    const left = new Map();
    for (const w of words(refs[k])) left.set(stem(w), (left.get(stem(w)) || 0) + 1);
    let s = 0;
    for (let i = a; i < b; i++) {
      const c = left.get(key[i]);
      if (c) { s += weight(key[i]); left.set(key[i], c - 1); }
    }
    s -= 2 * Math.abs((cum[b] - cum[a]) / cum[n] - lens[k] / total);
    if (b - a < 2) s -= 1;
    if (a > 0) {
      const prev = words(W[a - 1]).pop() || '';
      const first = words(W[a])[0] || '';
      if (/[.,;:!?…]$/.test(W[a - 1])) s += 1;
      else if (OPEN[tl].has(prev)) s -= 1.5;
      if (CONT[tl].has(first) || NEW[tl].has(first)) s += 0.5;
    }
    return s;
  };

  const best = Array.from({ length: K + 1 }, () => Array(n + 1).fill(-Infinity));
  const from = Array.from({ length: K + 1 }, () => Array(n + 1).fill(0));
  best[0][0] = 0;
  for (let k = 1; k <= K; k++) {
    for (let b = k; b <= n - (K - k); b++) {
      for (let a = k - 1; a < b; a++) {
        if (best[k - 1][a] === -Infinity) continue;
        const s = best[k - 1][a] + seg(a, b, k - 1);
        if (s > best[k][b]) { best[k][b] = s; from[k][b] = a; }
      }
    }
  }
  const out = [];
  for (let k = K, b = n; k > 0; k--) {
    const a = from[k][b];
    out.unshift(W.slice(a, b).join(' '));
    b = a;
  }
  return out;
}

/**
 * Cierra el texto con punto: sin él, el modelo lo toma por un título y pone
 * las peticiones en infinitivo («Stay alive» → «Permanecer con vida»). Los
 * versos a medias se dejan abiertos.
 */
function close(s, sl) {
  const t = s.replace(/[,;:\s-]+$/, '');
  return /[.!?…]$/.test(t) || OPEN[sl].has(words(t).pop()) ? t : t + '.';
}

/** Dentro de un bloque cada frase va cerrada, aunque el verso quede a medias. */
function fullStop(s) {
  const t = s.replace(/[,;:\s-]+$/, '');
  return /[.!?…]$/.test(t) ? t : t + '.';
}

/** ¿La parte del bloque tiene un largo creíble para esa frase? */
const plausible = (t, src) => !!t && t.length >= 0.3 * src.length && t.length <= 3 * Math.max(src.length, 4);

/** Formas que el modelo inventa: «temiré» → «temeré». */
const fixForms = (s) => s.replace(/\b(tem)i(r(?:é|ás|á|emos|án|ía|ías|íamos|ían))(?!\p{L})/giu, '$1e$2');

/* ---------------------------------- Todo ---------------------------------- */

/** «Come on, come on, come on» → 3: se traduce una vez y se repite. */
function repeats(s) {
  const parts = s.split(/\s*,\s*/).map((p) => words(p).join(' '));
  return parts.every((p) => p && p === parts[0]) ? parts.length : 1;
}

/** Deja la traducción con la puntuación y mayúsculas del verso original. */
function finish(s, orig) {
  const low = /^[^\p{L}]*\p{Ll}/u.test(orig);
  let t = s.replace(/^["«“]+|["»”]+$/g, '').trim();
  if (!/[.!?…]$/.test(orig)) t = t.replace(/[.…]+$/, '');
  if (!/[,;:]$/.test(orig)) t = t.replace(/[,;:]$/, '');
  const n = repeats(orig);
  if (n > 1) {
    const end = (t.match(/[.!?…]+$/) || [''])[0];
    const one = t.slice(0, t.length - end.length);
    t = [one, ...Array(n - 1).fill(one.charAt(0).toLowerCase() + one.slice(1))].join(', ') + end;
  }
  return low ? t.replace(/\p{L}/u, (c) => c.toLowerCase()) : cap(t);
}

/**
 * Traduce la letra completa. `lines` son los versos ('' = cambio de estrofa) y
 * `call(textos)` devuelve sus traducciones, en el mismo orden.
 * → { tl, lines } con '' donde no hace falta traducción.
 */
export async function translateSong(lines, call) {
  const sl = isSpanish(lines) ? 'es' : 'en';
  const tl = sl === 'es' ? 'en' : 'es';

  // Palabras con mayúscula en medio de un verso: nombres propios.
  const names = new Set();
  for (const l of lines) for (const m of l.matchAll(/[\p{L},] (\p{Lu}[\p{L}']+)/gu)) names.add(m[1]);

  // Cada verso: su parte principal y, aparte, las voces entre paréntesis.
  const items = lines.map((l) => {
    const side = [];
    const main = l.replace(/[([]([^)\]]*)[)\]]?/g, (_, x) => { side.push(x.trim()); return ' '; }).replace(/\s+/g, ' ').trim();
    const prep = (s) => {
      if (isVocal(s)) return '';
      // Versos que ya están en el otro idioma (spanglish).
      if (langScore(s, tl) >= 2 && !langScore(s, sl)) return '';
      return plain(s, sl);
    };
    return { main, src: prep(main), side: side.filter(Boolean).map((s) => ({ s, src: prep(s) })) };
  });

  const groups = [];
  let cur = null;
  items.forEach((it, i) => {
    if (!it.src) {
      // Una voz suelta «(oh, oh)» no corta la frase; una línea vacía sí.
      if (!lines[i] || it.main) cur = null;
      return;
    }
    const prev = cur && items[cur[cur.length - 1]].src;
    const size = cur ? cur.reduce((n, j) => n + words(items[j].src).length, 0) + words(it.src).length : 0;
    if (cur && cur.length < MAX_LINES && size <= MAX_WORDS && follows(prev, it.src, sl)) cur.push(i);
    else groups.push(cur = [i]);
  });

  const textOf = (g) => join(g.map((i) => items[i].src), names);

  // Frases → bloques de contexto, sin pasar de una estrofa a otra. Una
  // estrofa larga se parte en bloques parejos, para que ninguna frase quede
  // sola al final.
  const stanza = [];
  lines.reduce((s, l, i) => (stanza[i] = l ? s : s + 1), 0);
  const stanzas = [];
  for (const g of groups) {
    const last = stanzas.at(-1);
    if (last && stanza[last[0][0]] === stanza[g[0]]) last.push(g);
    else stanzas.push([g]);
  }
  const blocks = [];
  for (const st of stanzas) {
    const n = st.reduce((s, g) => s + words(textOf(g)).length, 0);
    const k = Math.max(Math.ceil(st.length / BLOCK_UNITS), Math.ceil(n / BLOCK_WORDS));
    const size = Math.ceil(st.length / k);
    for (let i = 0; i < st.length; i += size) blocks.push(st.slice(i, i + size));
  }
  const blockText = (b) => b.map((g) => fullStop(textOf(g))).join(SEP);

  // Se traduce cada texto distinto una sola vez (los estribillos se repiten).
  const model = sl === 'en' ? 'opus-mt-en-es' : 'opus-mt-es-en';
  const tr = new Map();
  const run = async (want) => {
    const list = [...want].filter((s) => !tr.has(s));
    const res = list.length ? await call(list.map((s) => close(s, sl)), model) : [];
    list.forEach((s, i) => tr.set(s, tl === 'es' ? fixForms(res[i] || '') : res[i] || ''));
  };
  const want = new Set();
  for (const b of blocks) {
    want.add(b.length > 1 ? blockText(b) : textOf(b[0]));
    // Cada verso suelto sirve de guía para repartir la frase entre sus versos.
    for (const g of b) if (g.length > 1) for (const i of g) want.add(items[i].src);
  }
  for (const it of items) for (const x of it.side) if (x.src) want.add(x.src);
  await run(want);

  // Cada frase recupera su parte del bloque. Si el reparto no cuadra, esa
  // frase se traduce sola, como antes.
  const unitTr = new Map();
  for (const b of blocks) {
    if (b.length === 1) { unitTr.set(b[0], tr.get(textOf(b[0]))); continue; }
    const parts = tr.get(blockText(b)).split(/\s*•\s*/).map((p) => p.replace(/^[-–—]\s*/, '').trim());
    const ok = parts.length === b.length;
    b.forEach((g, k) => { if (ok && plausible(parts[k], textOf(g))) unitTr.set(g, parts[k]); });
  }
  const missing = groups.filter((g) => !unitTr.has(g));
  if (missing.length) {
    await run(new Set(missing.map(textOf)));
    for (const g of missing) unitTr.set(g, tr.get(textOf(g)));
  }

  const out = items.map(() => '');
  for (const g of groups) {
    const refs = g.length > 1 ? g.map((i) => tr.get(items[i].src)) : [unitTr.get(g)];
    const parts = (g.length > 1 && split(unitTr.get(g), refs, tl)) || refs;
    g.forEach((i, k) => { out[i] = finish(parts[k], items[i].main); });
  }
  items.forEach((it, i) => {
    const side = it.side.filter((x) => x.src).map((x) => `(${finish(tr.get(x.src), x.s)})`).join(' ');
    if (side) out[i] = `${out[i] || it.main} ${side}`.trim();
  });
  return { tl, lines: out.map((s, i) => (s.toLowerCase() === lines[i].toLowerCase() ? '' : s)) };
}
