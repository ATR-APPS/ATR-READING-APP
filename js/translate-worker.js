/* --------------------------------------------------------------------------
   Traductor dentro del teléfono (sin internet, sin servicios externos).

   Modelos Opus-MT de la Universidad de Helsinki (proyecto OPUS, CC-BY 4.0),
   uno por dirección: inglés → español y español → inglés. Corren con
   Transformers.js + ONNX Runtime (WebAssembly) en este worker, para no
   trabar la pantalla. Cada modelo se baja la primera vez que se usa
   (~114 MB) y el service worker lo deja guardado.
   -------------------------------------------------------------------------- */

import { pipeline, env } from '../vendor/transformers/transformers.min.js';

const V = (p) => new URL('../vendor/' + p, import.meta.url).href;

// Los modelos vienen con la app (vendor/opus-mt/). Transformers.js sólo
// comprueba que existan si los trata como «remotos», así que el «servidor
// remoto» es la propia carpeta de la app: nunca sale a internet.
env.allowLocalModels = false;
env.allowRemoteModels = true;
env.remoteHost = V('opus-mt/');
env.remotePathTemplate = '{model}/';
env.useBrowserCache = false; // ya lo guarda el service worker
env.backends.onnx.wasm.wasmPaths = {
  mjs: V('transformers/ort-wasm-simd-threaded.mjs'),
  wasm: V('transformers/ort-wasm-simd-threaded.wasm'),
};
env.backends.onnx.wasm.numThreads = 1; // GitHub Pages no permite hilos

const pipes = {};

/** Carga el modelo y avisa cuánto lleva bajado (en %, de todos sus archivos). */
function load(model) {
  if (pipes[model]) return pipes[model];
  const files = {};
  let last = -1;
  const progress_callback = (p) => {
    if (p.status !== 'progress' || !p.total) return;
    // Con archivos comprimidos (gzip) lo bajado puede pasar del total.
    files[p.file] = [Math.min(p.loaded, p.total), p.total];
    const [a, b] = Object.values(files).reduce((s, [l, t]) => [s[0] + l, s[1] + t], [0, 0]);
    const pct = Math.min(99, Math.floor((a / b) * 100));
    if (pct !== last) { last = pct; self.postMessage({ progress: pct }); }
  };
  return (pipes[model] = pipeline('translation', model, { dtype: 'q8', device: 'wasm', progress_callback })
    .catch((e) => { delete pipes[model]; throw e; }));
}

self.onmessage = async ({ data: { id, model, texts } }) => {
  try {
    const tr = await load(model);
    self.postMessage({ ready: true });
    const out = [];
    // De uno en uno: en lotes, el modelo comprimido mezcla unos textos con
    // otros y rellena los cortos con basura («dododo…»).
    for (const t of texts) {
      const [r] = await tr(t, { num_beams: 1, max_new_tokens: Math.min(128, 16 + t.length) });
      out.push((r.translation_text || '').trim());
      self.postMessage({ done: Math.floor((out.length / texts.length) * 100) });
    }
    self.postMessage({ id, out });
  } catch (e) {
    self.postMessage({ id, error: String(e && e.message || e) });
  }
};
