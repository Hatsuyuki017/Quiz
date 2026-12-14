// Runs inside the sandboxed kernel frame (opaque origin). It restricts the frame's
// network access to the Python runtime files, starts the Pyodide worker and relays
// messages between the worker and the Omni page. The page can terminate the whole
// frame at any time, which stops the worker and frees its memory.
(() => {
  'use strict';
  const here = new URL(location.href);
  const index = new URL('./', here).href;
  const send = message => parent.postMessage(message, '*');
  let worker;
  fetch(new URL('kernel-worker.js', here).href)
    .then(r => { if (!r.ok) throw new Error('worker_unavailable'); return r.text(); })
    .then(source => {
      worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      worker.onmessage = event => send(event.data);
      worker.onerror = event => send({ type: 'fatal', error: event.message || 'worker_error' });
      worker.postMessage({ type: 'init', indexURL: index });
    })
    .catch(error => send({ type: 'fatal', error: String(error.message || error) }));
  addEventListener('message', event => {
    if (event.source !== parent || !worker) return;
    const data = event.data;
    if (!data || typeof data.type !== 'string') return;
    const transfer = data.type === 'files' ? data.files.map(f => f.buffer).filter(b => b instanceof ArrayBuffer) : [];
    worker.postMessage(data, transfer);
  });
})();
