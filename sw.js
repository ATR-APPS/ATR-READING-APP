/* --------------------------------------------------------------------------
   Service worker: guarda la app en el teléfono para que funcione sin internet
   y gaste la menor cantidad de datos posible.

   Cada archivo se guarda con la huella de su contenido (FILES, la escribe
   scripts/build.mjs). Al publicar una versión nueva sólo se baja lo que
   cambió: normalmente un par de archivos de la app, no todo.

     CORE — lo mínimo para abrir la app sin internet. Se baja al instalar.
     WARM — lo que pdf.js usa con algunos PDF (tipografías, imágenes JPEG2000).
            Se baja en segundo plano, una sola vez.
     Lo demás (OCR, idiomas, alfabetos asiáticos) se baja la primera vez que
     se usa y queda guardado.
   -------------------------------------------------------------------------- */

const FILES = {"css/app.css":"fde80a1faf","icons/apple-touch-icon.png":"d004a8d0b0","icons/icon-192.png":"a75a3db3f9","icons/icon-512.png":"39853b9e53","icons/icon-maskable-512.png":"5780783326","index.html":"dfe564a32b","js/app.js":"8622f1650a","js/backup.js":"1810f8545f","js/db.js":"4e8ffdff8c","js/epub.js":"258a2ef348","js/lyrics-tr.js":"6197cc43d4","js/lyrics.js":"5a2320e88a","js/ocr.js":"de97c8d179","js/pdf.js":"68162c5f9b","js/reflow.js":"5238a0282b","js/translate-worker.js":"c7a13e9eaf","manifest.webmanifest":"3059513599","vendor/fonts/inter-latin.woff2":"393311bde2","vendor/opus-mt/opus-mt-en-es/config.json":"5228981f46","vendor/opus-mt/opus-mt-en-es/generation_config.json":"ba79a010b4","vendor/opus-mt/opus-mt-en-es/onnx/decoder_model_merged_quantized.onnx":"02a721440c","vendor/opus-mt/opus-mt-en-es/onnx/encoder_model_quantized.onnx":"596c1d6d0a","vendor/opus-mt/opus-mt-en-es/tokenizer.json":"4b64542e05","vendor/opus-mt/opus-mt-en-es/tokenizer_config.json":"bdf8822339","vendor/opus-mt/opus-mt-es-en/config.json":"5b4294e033","vendor/opus-mt/opus-mt-es-en/generation_config.json":"ba79a010b4","vendor/opus-mt/opus-mt-es-en/onnx/decoder_model_merged_quantized.onnx":"c4f9af5792","vendor/opus-mt/opus-mt-es-en/onnx/encoder_model_quantized.onnx":"f9df45af45","vendor/opus-mt/opus-mt-es-en/tokenizer.json":"4b64542e05","vendor/opus-mt/opus-mt-es-en/tokenizer_config.json":"4bd1465fa1","vendor/pdfjs/cmaps/78-EUC-H.bcmap":"c84a5fe05b","vendor/pdfjs/cmaps/78-EUC-V.bcmap":"678dcba872","vendor/pdfjs/cmaps/78-H.bcmap":"e77449427a","vendor/pdfjs/cmaps/78-RKSJ-H.bcmap":"5f0f202932","vendor/pdfjs/cmaps/78-RKSJ-V.bcmap":"3fa6830e3e","vendor/pdfjs/cmaps/78-V.bcmap":"c58a521bdf","vendor/pdfjs/cmaps/78ms-RKSJ-H.bcmap":"ef37df685e","vendor/pdfjs/cmaps/78ms-RKSJ-V.bcmap":"27d4570849","vendor/pdfjs/cmaps/83pv-RKSJ-H.bcmap":"c4474f77d9","vendor/pdfjs/cmaps/90ms-RKSJ-H.bcmap":"994ca6d623","vendor/pdfjs/cmaps/90ms-RKSJ-V.bcmap":"c4ed8e0b82","vendor/pdfjs/cmaps/90msp-RKSJ-H.bcmap":"d3f02d6724","vendor/pdfjs/cmaps/90msp-RKSJ-V.bcmap":"ddfc0fdb34","vendor/pdfjs/cmaps/90pv-RKSJ-H.bcmap":"76218acded","vendor/pdfjs/cmaps/90pv-RKSJ-V.bcmap":"7296d339f5","vendor/pdfjs/cmaps/Add-H.bcmap":"cd55ec3d56","vendor/pdfjs/cmaps/Add-RKSJ-H.bcmap":"9a17c268de","vendor/pdfjs/cmaps/Add-RKSJ-V.bcmap":"0e4ef11ed7","vendor/pdfjs/cmaps/Add-V.bcmap":"02ca7b80b5","vendor/pdfjs/cmaps/Adobe-CNS1-0.bcmap":"241cccfc85","vendor/pdfjs/cmaps/Adobe-CNS1-1.bcmap":"f37b5b6819","vendor/pdfjs/cmaps/Adobe-CNS1-2.bcmap":"a568bee71b","vendor/pdfjs/cmaps/Adobe-CNS1-3.bcmap":"ef567b5825","vendor/pdfjs/cmaps/Adobe-CNS1-4.bcmap":"5f81f4782a","vendor/pdfjs/cmaps/Adobe-CNS1-5.bcmap":"b7de7cea41","vendor/pdfjs/cmaps/Adobe-CNS1-6.bcmap":"4eaa2ec548","vendor/pdfjs/cmaps/Adobe-CNS1-UCS2.bcmap":"bee971d04c","vendor/pdfjs/cmaps/Adobe-GB1-0.bcmap":"86edf14508","vendor/pdfjs/cmaps/Adobe-GB1-1.bcmap":"83cc28efd5","vendor/pdfjs/cmaps/Adobe-GB1-2.bcmap":"a3ce0132af","vendor/pdfjs/cmaps/Adobe-GB1-3.bcmap":"c7b6cfbeac","vendor/pdfjs/cmaps/Adobe-GB1-4.bcmap":"cee3007bb4","vendor/pdfjs/cmaps/Adobe-GB1-5.bcmap":"a7d9440784","vendor/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap":"23366624ef","vendor/pdfjs/cmaps/Adobe-Japan1-0.bcmap":"ce5b494e80","vendor/pdfjs/cmaps/Adobe-Japan1-1.bcmap":"a766b29745","vendor/pdfjs/cmaps/Adobe-Japan1-2.bcmap":"78c4e86cff","vendor/pdfjs/cmaps/Adobe-Japan1-3.bcmap":"5b520d2cf3","vendor/pdfjs/cmaps/Adobe-Japan1-4.bcmap":"4136c902f4","vendor/pdfjs/cmaps/Adobe-Japan1-5.bcmap":"38970fd416","vendor/pdfjs/cmaps/Adobe-Japan1-6.bcmap":"dfba7ab251","vendor/pdfjs/cmaps/Adobe-Japan1-UCS2.bcmap":"d99c0d908b","vendor/pdfjs/cmaps/Adobe-Korea1-0.bcmap":"ca8e1774cd","vendor/pdfjs/cmaps/Adobe-Korea1-1.bcmap":"e9b7839631","vendor/pdfjs/cmaps/Adobe-Korea1-2.bcmap":"0b8d7fd848","vendor/pdfjs/cmaps/Adobe-Korea1-UCS2.bcmap":"15e4e07c96","vendor/pdfjs/cmaps/B5-H.bcmap":"771d71153b","vendor/pdfjs/cmaps/B5-V.bcmap":"dfc7362c15","vendor/pdfjs/cmaps/B5pc-H.bcmap":"29d5fd41dc","vendor/pdfjs/cmaps/B5pc-V.bcmap":"f12ae6ed23","vendor/pdfjs/cmaps/CNS-EUC-H.bcmap":"1da78eb527","vendor/pdfjs/cmaps/CNS-EUC-V.bcmap":"895fe03925","vendor/pdfjs/cmaps/CNS1-H.bcmap":"07f422b28c","vendor/pdfjs/cmaps/CNS1-V.bcmap":"7455bd92e1","vendor/pdfjs/cmaps/CNS2-H.bcmap":"0570a81863","vendor/pdfjs/cmaps/CNS2-V.bcmap":"c0870c3fad","vendor/pdfjs/cmaps/ETHK-B5-H.bcmap":"225205ad3a","vendor/pdfjs/cmaps/ETHK-B5-V.bcmap":"03e35e7fc1","vendor/pdfjs/cmaps/ETen-B5-H.bcmap":"9c3b70700d","vendor/pdfjs/cmaps/ETen-B5-V.bcmap":"5b637fa1b2","vendor/pdfjs/cmaps/ETenms-B5-H.bcmap":"1207c93129","vendor/pdfjs/cmaps/ETenms-B5-V.bcmap":"631c58a7f7","vendor/pdfjs/cmaps/EUC-H.bcmap":"f88729b6a4","vendor/pdfjs/cmaps/EUC-V.bcmap":"c47c42d909","vendor/pdfjs/cmaps/Ext-H.bcmap":"4b6a27e112","vendor/pdfjs/cmaps/Ext-RKSJ-H.bcmap":"e1c2563a6d","vendor/pdfjs/cmaps/Ext-RKSJ-V.bcmap":"5443591823","vendor/pdfjs/cmaps/Ext-V.bcmap":"0d88a75177","vendor/pdfjs/cmaps/GB-EUC-H.bcmap":"4231eab229","vendor/pdfjs/cmaps/GB-EUC-V.bcmap":"7d268732b3","vendor/pdfjs/cmaps/GB-H.bcmap":"3f1c2a68bd","vendor/pdfjs/cmaps/GB-V.bcmap":"b70477a973","vendor/pdfjs/cmaps/GBK-EUC-H.bcmap":"08986b370a","vendor/pdfjs/cmaps/GBK-EUC-V.bcmap":"4f0e0cfffa","vendor/pdfjs/cmaps/GBK2K-H.bcmap":"a36052b8b5","vendor/pdfjs/cmaps/GBK2K-V.bcmap":"d27b6916b7","vendor/pdfjs/cmaps/GBKp-EUC-H.bcmap":"a8785a4440","vendor/pdfjs/cmaps/GBKp-EUC-V.bcmap":"717f6d6585","vendor/pdfjs/cmaps/GBT-EUC-H.bcmap":"e2dda44896","vendor/pdfjs/cmaps/GBT-EUC-V.bcmap":"9d6ef5fa29","vendor/pdfjs/cmaps/GBT-H.bcmap":"62508bbc22","vendor/pdfjs/cmaps/GBT-V.bcmap":"2f0936e0bd","vendor/pdfjs/cmaps/GBTpc-EUC-H.bcmap":"388eb76b53","vendor/pdfjs/cmaps/GBTpc-EUC-V.bcmap":"ce125f5209","vendor/pdfjs/cmaps/GBpc-EUC-H.bcmap":"5c34efa7cc","vendor/pdfjs/cmaps/GBpc-EUC-V.bcmap":"36004a6bed","vendor/pdfjs/cmaps/H.bcmap":"149c08c0ea","vendor/pdfjs/cmaps/HKdla-B5-H.bcmap":"57ba02cf43","vendor/pdfjs/cmaps/HKdla-B5-V.bcmap":"035e406455","vendor/pdfjs/cmaps/HKdlb-B5-H.bcmap":"2be77ea4f4","vendor/pdfjs/cmaps/HKdlb-B5-V.bcmap":"3dc7910030","vendor/pdfjs/cmaps/HKgccs-B5-H.bcmap":"dbaa102622","vendor/pdfjs/cmaps/HKgccs-B5-V.bcmap":"6f22784990","vendor/pdfjs/cmaps/HKm314-B5-H.bcmap":"cbfb65ab0c","vendor/pdfjs/cmaps/HKm314-B5-V.bcmap":"3ef5f7e35e","vendor/pdfjs/cmaps/HKm471-B5-H.bcmap":"a75f2e32e5","vendor/pdfjs/cmaps/HKm471-B5-V.bcmap":"2a6f2cc4d1","vendor/pdfjs/cmaps/HKscs-B5-H.bcmap":"45f1793e77","vendor/pdfjs/cmaps/HKscs-B5-V.bcmap":"fa5b3a1f0b","vendor/pdfjs/cmaps/Hankaku.bcmap":"dfc2f635dd","vendor/pdfjs/cmaps/Hiragana.bcmap":"10e7a0f20c","vendor/pdfjs/cmaps/KSC-EUC-H.bcmap":"bc349367bb","vendor/pdfjs/cmaps/KSC-EUC-V.bcmap":"4529ddac78","vendor/pdfjs/cmaps/KSC-H.bcmap":"42e15fbce7","vendor/pdfjs/cmaps/KSC-Johab-H.bcmap":"3585accc6e","vendor/pdfjs/cmaps/KSC-Johab-V.bcmap":"e68b770b37","vendor/pdfjs/cmaps/KSC-V.bcmap":"22b097fd37","vendor/pdfjs/cmaps/KSCms-UHC-H.bcmap":"4e0ed017a2","vendor/pdfjs/cmaps/KSCms-UHC-HW-H.bcmap":"d410341b19","vendor/pdfjs/cmaps/KSCms-UHC-HW-V.bcmap":"6cfeb36f49","vendor/pdfjs/cmaps/KSCms-UHC-V.bcmap":"3de7c5c70c","vendor/pdfjs/cmaps/KSCpc-EUC-H.bcmap":"3705fd3621","vendor/pdfjs/cmaps/KSCpc-EUC-V.bcmap":"1d3a11932c","vendor/pdfjs/cmaps/Katakana.bcmap":"da100ad00f","vendor/pdfjs/cmaps/NWP-H.bcmap":"7d0f51c52d","vendor/pdfjs/cmaps/NWP-V.bcmap":"891a866c52","vendor/pdfjs/cmaps/RKSJ-H.bcmap":"a4f7d5cdd1","vendor/pdfjs/cmaps/RKSJ-V.bcmap":"16ae42a46e","vendor/pdfjs/cmaps/Roman.bcmap":"5755781c7e","vendor/pdfjs/cmaps/UniCNS-UCS2-H.bcmap":"7f289b94c6","vendor/pdfjs/cmaps/UniCNS-UCS2-V.bcmap":"6b19ece5c9","vendor/pdfjs/cmaps/UniCNS-UTF16-H.bcmap":"d73d55388c","vendor/pdfjs/cmaps/UniCNS-UTF16-V.bcmap":"0f7152f284","vendor/pdfjs/cmaps/UniCNS-UTF32-H.bcmap":"a5872864e2","vendor/pdfjs/cmaps/UniCNS-UTF32-V.bcmap":"debaa98aca","vendor/pdfjs/cmaps/UniCNS-UTF8-H.bcmap":"734ad1a000","vendor/pdfjs/cmaps/UniCNS-UTF8-V.bcmap":"019bd0716b","vendor/pdfjs/cmaps/UniGB-UCS2-H.bcmap":"868238e34c","vendor/pdfjs/cmaps/UniGB-UCS2-V.bcmap":"f5853ca83c","vendor/pdfjs/cmaps/UniGB-UTF16-H.bcmap":"28963866df","vendor/pdfjs/cmaps/UniGB-UTF16-V.bcmap":"1771376eef","vendor/pdfjs/cmaps/UniGB-UTF32-H.bcmap":"b9ea278eb4","vendor/pdfjs/cmaps/UniGB-UTF32-V.bcmap":"8167ba503a","vendor/pdfjs/cmaps/UniGB-UTF8-H.bcmap":"09cc7750f6","vendor/pdfjs/cmaps/UniGB-UTF8-V.bcmap":"e23616fa12","vendor/pdfjs/cmaps/UniJIS-UCS2-H.bcmap":"caf525125e","vendor/pdfjs/cmaps/UniJIS-UCS2-HW-H.bcmap":"97cbb8599c","vendor/pdfjs/cmaps/UniJIS-UCS2-HW-V.bcmap":"f36bad9c68","vendor/pdfjs/cmaps/UniJIS-UCS2-V.bcmap":"45396576a6","vendor/pdfjs/cmaps/UniJIS-UTF16-H.bcmap":"16499e93f0","vendor/pdfjs/cmaps/UniJIS-UTF16-V.bcmap":"44402b8f73","vendor/pdfjs/cmaps/UniJIS-UTF32-H.bcmap":"bc482114d2","vendor/pdfjs/cmaps/UniJIS-UTF32-V.bcmap":"2f5ec2584f","vendor/pdfjs/cmaps/UniJIS-UTF8-H.bcmap":"f47956c1c7","vendor/pdfjs/cmaps/UniJIS-UTF8-V.bcmap":"b3ea8d2172","vendor/pdfjs/cmaps/UniJIS2004-UTF16-H.bcmap":"b8b0cc6779","vendor/pdfjs/cmaps/UniJIS2004-UTF16-V.bcmap":"2872cb273d","vendor/pdfjs/cmaps/UniJIS2004-UTF32-H.bcmap":"f48723212d","vendor/pdfjs/cmaps/UniJIS2004-UTF32-V.bcmap":"ef16ccb310","vendor/pdfjs/cmaps/UniJIS2004-UTF8-H.bcmap":"385ab762d0","vendor/pdfjs/cmaps/UniJIS2004-UTF8-V.bcmap":"565560a59d","vendor/pdfjs/cmaps/UniJISPro-UCS2-HW-V.bcmap":"3f0a364246","vendor/pdfjs/cmaps/UniJISPro-UCS2-V.bcmap":"b1a47305fa","vendor/pdfjs/cmaps/UniJISPro-UTF8-V.bcmap":"ed6b571aee","vendor/pdfjs/cmaps/UniJISX0213-UTF32-H.bcmap":"15c953c364","vendor/pdfjs/cmaps/UniJISX0213-UTF32-V.bcmap":"dfbe3e2955","vendor/pdfjs/cmaps/UniJISX02132004-UTF32-H.bcmap":"c41dd50df0","vendor/pdfjs/cmaps/UniJISX02132004-UTF32-V.bcmap":"9c48a0c654","vendor/pdfjs/cmaps/UniKS-UCS2-H.bcmap":"50fcce1b2e","vendor/pdfjs/cmaps/UniKS-UCS2-V.bcmap":"6743b3e073","vendor/pdfjs/cmaps/UniKS-UTF16-H.bcmap":"4f46034089","vendor/pdfjs/cmaps/UniKS-UTF16-V.bcmap":"cfdbfbf0b0","vendor/pdfjs/cmaps/UniKS-UTF32-H.bcmap":"6b0e98e164","vendor/pdfjs/cmaps/UniKS-UTF32-V.bcmap":"73bd343b18","vendor/pdfjs/cmaps/UniKS-UTF8-H.bcmap":"8117d31e49","vendor/pdfjs/cmaps/UniKS-UTF8-V.bcmap":"586c64948a","vendor/pdfjs/cmaps/V.bcmap":"99790f12ca","vendor/pdfjs/cmaps/WP-Symbol.bcmap":"3a6417abad","vendor/pdfjs/pdf.min.mjs":"e03c44d583","vendor/pdfjs/pdf.worker.min.mjs":"c2e2872cf4","vendor/pdfjs/standard_fonts/FoxitDingbats.pfb":"b287e74c6f","vendor/pdfjs/standard_fonts/FoxitFixed.pfb":"4243340cbc","vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb":"15c97093fb","vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb":"bed3edc392","vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb":"b90b3fb18d","vendor/pdfjs/standard_fonts/FoxitSerif.pfb":"be4ddd22a9","vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb":"025fee3fb9","vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb":"b402fc7a75","vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb":"707bea637b","vendor/pdfjs/standard_fonts/FoxitSymbol.pfb":"8dc16c6d39","vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf":"39a96b7556","vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf":"47bc338b0f","vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf":"b48affb96d","vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf":"e8b7fa6605","vendor/pdfjs/wasm/jbig2.wasm":"827b7434b6","vendor/pdfjs/wasm/jbig2_nowasm_fallback.js":"d0fcb3b669","vendor/pdfjs/wasm/openjpeg.wasm":"70f2bc3d75","vendor/pdfjs/wasm/openjpeg_nowasm_fallback.js":"d3da56200d","vendor/pdfjs/wasm/qcms_bg.wasm":"64cbfa6aad","vendor/tesseract/core/tesseract-core-lstm.wasm.js":"3bcb00bce7","vendor/tesseract/core/tesseract-core-relaxedsimd-lstm.wasm.js":"97a21b93f6","vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js":"0aa3904869","vendor/tesseract/lang/eng.traineddata.gz":"02ac561f5b","vendor/tesseract/lang/spa.traineddata.gz":"68e7f20dce","vendor/tesseract/tesseract.min.js":"11c1561c02","vendor/tesseract/worker.min.js":"fcdfc690d7","vendor/transformers/ort-wasm-simd-threaded.mjs":"696bcfe35c","vendor/transformers/ort-wasm-simd-threaded.wasm":"10fc68bea2","vendor/transformers/transformers.min.js":"d77260ad6c"};
const CACHE = 'atr-reading-files';

const CORE = [
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js',
  'js/db.js',
  'js/pdf.js',
  'js/reflow.js',
  'js/ocr.js',
  'js/backup.js',
  'js/epub.js',
  'js/lyrics.js',
  'js/lyrics-tr.js',
  'js/translate-worker.js',
  'vendor/pdfjs/pdf.min.mjs',
  'vendor/pdfjs/pdf.worker.min.mjs',
  'vendor/fonts/inter-latin.woff2',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];
const WARM = Object.keys(FILES).filter((p) =>
  /^vendor\/pdfjs\/(standard_fonts|wasm)\//.test(p) && !/nowasm|quickjs/.test(p));

const SCOPE = new URL(self.registration.scope);
const keyOf = (p) => new URL(`${p}?h=${FILES[p]}`, SCOPE).href;

/** Ruta relativa a la app de una URL, o null si no es de la app. */
function pathOf(url) {
  const u = new URL(url);
  if (u.origin !== SCOPE.origin || !u.pathname.startsWith(SCOPE.pathname)) return null;
  let p = decodeURIComponent(u.pathname.slice(SCOPE.pathname.length));
  if (p === '' || p.endsWith('/')) p += 'index.html';
  return p;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Si ya hay una copia de `p` con el mismo contenido (de una versión anterior),
 * se reutiliza en vez de bajarla otra vez.
 */
async function adopt(cache, p) {
  const key = keyOf(p);
  if (await cache.match(key)) return true;
  const old = await caches.match(new URL(p, SCOPE).href, { ignoreSearch: true });
  if (!old) return false;
  try {
    const buf = await old.arrayBuffer();
    if (hex(await crypto.subtle.digest('SHA-1', buf)).slice(0, 10) !== FILES[p]) return false;
    await cache.put(key, new Response(buf, { headers: old.headers }));
    return true;
  } catch { return false; }
}

/** Baja lo que falte de `paths`. */
async function fetchMissing(paths) {
  const cache = await caches.open(CACHE);
  const missing = [];
  for (const p of paths) if (FILES[p] && !(await adopt(cache, p))) missing.push(keyOf(p));
  // cache: 'reload' para no tomar copias viejas de la caché HTTP.
  await cache.addAll(missing.map((u) => new Request(u, { cache: 'reload' })));
}

self.addEventListener('install', (e) => {
  // Sin skipWaiting: la versión nueva espera a que el usuario toque «Actualizar».
  if (!Object.keys(FILES).length) return; // sin compilar (desarrollo)
  e.waitUntil(fetchMissing(CORE));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Lo que ya estaba guardado en versiones anteriores pasa a la nueva sin bajarse.
    for (const p of Object.keys(FILES)) await adopt(cache, p);
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    const valid = new Set(Object.keys(FILES).map(keyOf));
    for (const req of await cache.keys()) if (!valid.has(req.url)) await cache.delete(req);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'skip') self.skipWaiting();
  if (e.data === 'warm') e.waitUntil(fetchMissing(WARM).catch(() => {}));
});

// Primero la copia guardada; lo que falte se baja una vez y se guarda.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const p = pathOf(req.url);
  if (!p || !FILES[p]) return; // desarrollo o algo que no es de la app: la red
  const key = keyOf(p);
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(key);
    if (hit) return hit;
    try {
      const res = await fetch(key);
      if (res.ok) e.waitUntil(cache.put(key, res.clone()));
      return res;
    } catch {
      if (req.mode === 'navigate') return (await cache.match(keyOf('index.html'))) || Response.error();
      return Response.error();
    }
  })());
});
