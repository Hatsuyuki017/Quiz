// Pyodide kernel worker. Real CPython compiled to WebAssembly, running in a worker
// inside a sandboxed frame: it has no access to Omni's server process, cookies,
// database or the Mac's files. Only files the user attaches are copied into /data.
let pyodide = null;
let runtime = null;
const post = (type, payload = {}) => postMessage({ type, ...payload });
let current = null;

const PRELUDE = String.raw`
import sys, os, io, json, base64, traceback, importlib, importlib.metadata, types
os.makedirs('/data', exist_ok=True)
os.makedirs('/home/pyodide/results', exist_ok=True)
os.chdir('/home/pyodide')
import js

# Matplotlib backend: Agg rendering, and plt.show() sends the figures to the page at
# once (not only when the cell ends), so a figure is shown and saved during long runs.
os.makedirs('/omni', exist_ok=True)
with open('/omni/_omni_mpl.py', 'w') as _fh:
    _fh.write('''from matplotlib.backends.backend_agg import FigureCanvasAgg as FigureCanvas
from matplotlib.backend_bases import FigureManagerBase as FigureManager

def show(*args, **kwargs):
    import _omni_kernel
    _omni_kernel.flush_figures()
''')
if '/omni' not in sys.path:
    sys.path.append('/omni')
sys.modules['_omni_kernel'] = types.SimpleNamespace(flush_figures=lambda: _flush_figures())
os.environ['MPLBACKEND'] = 'module://_omni_mpl'

def _bundle(obj):
    data = {}
    for meth, mime in (('_repr_html_', 'text/html'), ('_repr_markdown_', 'text/markdown'), ('_repr_latex_', 'text/latex'),
                       ('_repr_svg_', 'image/svg+xml'), ('_repr_png_', 'image/png'), ('_repr_jpeg_', 'image/jpeg'),
                       ('_repr_json_', 'application/json')):
        fn = getattr(obj, meth, None)
        if not callable(fn):
            continue
        try:
            value = fn()
        except Exception:
            continue
        if value is None:
            continue
        if isinstance(value, tuple):
            value = value[0]
        if mime in ('image/png', 'image/jpeg') and isinstance(value, (bytes, bytearray)):
            value = base64.b64encode(value).decode('ascii')
        if mime == 'application/json':
            value = json.dumps(value)
        data[mime] = value
    try:
        data['text/plain'] = repr(obj)
    except Exception as exc:
        data['text/plain'] = '<unrepresentable: %s>' % exc
    return data

def display(*objs, **kwargs):
    for obj in objs:
        js.omniDisplay(json.dumps(_bundle(obj)))

class HTML:
    def __init__(self, data): self.data = data
    def _repr_html_(self): return self.data
class Markdown:
    def __init__(self, data): self.data = data
    def _repr_markdown_(self): return self.data
class Math:
    def __init__(self, data): self.data = data
    def _repr_latex_(self): return '$$' + self.data.strip('$') + '$$'
class Latex(Math):
    def _repr_latex_(self): return self.data
class Image:
    def __init__(self, data=None, filename=None):
        if filename:
            with open(filename, 'rb') as fh:
                data = fh.read()
        self.data = data
    def _repr_png_(self): return self.data

def _flush_figures():
    if 'matplotlib.pyplot' not in sys.modules:
        return
    import matplotlib.pyplot as plt
    for num in plt.get_fignums():
        fig = plt.figure(num)
        buf = io.BytesIO()
        # Pyodide's Agg build warns about its own float coordinates while saving; that
        # warning is not about the user's code, so it is kept out of the cell output.
        import warnings
        with warnings.catch_warnings():
            warnings.filterwarnings('ignore', message='The [xy] parameter as float')
            fig.savefig(buf, format='png', dpi=110, bbox_inches='tight')
        js.omniDisplay(json.dumps({'image/png': base64.b64encode(buf.getvalue()).decode('ascii'),
                                   'text/plain': '<Figure size %dx%d>' % tuple(fig.get_size_inches() * fig.dpi)}))
    plt.close('all')

def _patch_matplotlib():
    if 'matplotlib.pyplot' in sys.modules:
        import matplotlib.pyplot as plt
        if not getattr(plt.show, '_omni', False):
            def show(*args, **kwargs): _flush_figures()
            show._omni = True
            plt.show = show

_ns = {'__name__': '__main__', 'display': display, 'HTML': HTML, 'Markdown': Markdown, 'Math': Math,
       'Latex': Latex, 'Image': Image}

def _trim(tb):
    keep = [line for line in tb if '/_pyodide/' not in line and 'pyodide/code.py' not in line and '/lib/python3' not in line.split(',')[0]]
    return keep or tb

async def _run(code):
    from pyodide.code import eval_code_async
    try:
        result = await eval_code_async(code, globals=_ns, filename='<cell>')
        _patch_matplotlib()
        _flush_figures()
        reply = {'ok': True}
        if result is not None:
            _ns['_'] = result
            reply['result'] = _bundle(result)
        return json.dumps(reply)
    except BaseException as exc:
        try:
            _flush_figures()
        except Exception:
            pass
        tb = traceback.format_exception(type(exc), exc, exc.__traceback__)
        return json.dumps({'ok': False, 'ename': type(exc).__name__, 'evalue': str(exc), 'traceback': _trim(tb)})

def _environment():
    versions = {}
    for name in sorted({m.split('.')[0] for m in list(sys.modules)}):
        if name.startswith('_') or name in sys.stdlib_module_names:
            continue
        try:
            versions[name] = importlib.metadata.version(name)
        except Exception:
            pass
    return json.dumps({'python': sys.version.split()[0], 'packages': versions})

def _results():
    out = []
    for root, _, files in os.walk('/home/pyodide/results'):
        for name in files:
            path = os.path.join(root, name)
            out.append({'name': os.path.relpath(path, '/home/pyodide/results'), 'size': os.path.getsize(path)})
    return json.dumps(out)
`;

// Printed text is sent as it is written, so progress shows during long runs. A tight
// print loop is batched (at most ~64 messages per 100 ms) and capped per run, so it
// cannot flood the page; the page keeps at most 256 KiB of text per cell anyway.
const STREAM_RUN_LIMIT = 1024 * 1024;
let buffered = [], window0 = 0, sent = 0, streamBytes = 0, streamCut = false;
function flushStream() {
  if (!buffered.length || !current) { buffered = []; return; }
  // Merge consecutive chunks of the same stream, keeping stdout/stderr order.
  const merged = [];
  for (const chunk of buffered) {
    const last = merged[merged.length - 1];
    if (last && last.name === chunk.name) last.text += chunk.text; else merged.push({ ...chunk });
  }
  buffered = [];
  for (const chunk of merged) post('stream', { id: current, name: chunk.name, text: chunk.text });
}
function writeStream(name, text) {
  if (!current || streamCut) return;
  streamBytes += text.length;
  if (streamBytes > STREAM_RUN_LIMIT) {
    streamCut = true;
    buffered.push({ name, text: text.slice(0, Math.max(0, text.length - (streamBytes - STREAM_RUN_LIMIT))) });
    return flushStream();
  }
  buffered.push({ name, text });
  const now = performance.now();
  if (now - window0 > 100) { window0 = now; sent = 0; }
  if (sent < 64) { sent++; flushStream(); }
}

globalThis.omniDisplay = json => {
  if (!current) return;
  flushStream();
  post('display', { id: current, data: JSON.parse(json) });
};

async function init(indexURL) {
  // A classic worker: Chrome cannot start module workers from blob URLs in an opaque
  // (sandboxed) origin, so the UMD build is loaded with importScripts.
  importScripts(indexURL + 'pyodide.js');
  const { loadPyodide } = self;
  const decoder = new TextDecoder();
  pyodide = await loadPyodide({ indexURL, fullStdLib: false });
  const writer = name => ({ write: buffer => { writeStream(name, decoder.decode(buffer)); return buffer.length; } });
  pyodide.setStdout(writer('stdout'));
  pyodide.setStderr(writer('stderr'));
  pyodide.setStdin({ error: true });
  pyodide.runPython(PRELUDE);
  runtime = { pyodide: pyodide.version, python: JSON.parse(pyodide.runPython('_environment()')).python, index: indexURL };
  post('ready', { env: runtime });
}

async function run(id, code) {
  current = id;
  buffered = []; sent = 0; streamBytes = 0; streamCut = false;
  const started = performance.now();
  try {
    await pyodide.loadPackagesFromImports(code, { messageCallback: msg => post('status', { id, text: msg }), errorCallback: msg => post('stream', { id, name: 'stderr', text: msg + '\n' }) });
    const reply = JSON.parse(await pyodide.globals.get('_run')(code));
    const env = JSON.parse(pyodide.runPython('_environment()'));
    const results = JSON.parse(pyodide.runPython('_results()'));
    flushStream();
    post('done', { id, ...reply, env: { ...runtime, ...env }, results, ms: Math.round(performance.now() - started) });
  } catch (error) {
    flushStream();
    post('done', { id, ok: false, ename: 'KernelError', evalue: String(error.message || error), traceback: [], ms: Math.round(performance.now() - started) });
  } finally {
    current = null;
  }
}

let queue = Promise.resolve();
onmessage = event => {
  const data = event.data || {};
  if (data.type === 'init') {
    queue = queue.then(() => init(data.indexURL)).catch(error => post('fatal', { error: String(error.message || error) }));
  } else if (data.type === 'run') {
    queue = queue.then(() => run(data.id, String(data.code)));
  } else if (data.type === 'files') {
    queue = queue.then(() => {
      for (const file of data.files) {
        const name = String(file.name).replace(/[\\/]/g, '_').replace(/^\.+/, '_').slice(0, 200);
        pyodide.FS.writeFile('/data/' + name, new Uint8Array(file.buffer));
      }
      post('files-ready', { names: data.files.map(f => f.name) });
    }).catch(error => post('fatal', { error: String(error.message || error) }));
  } else if (data.type === 'read') {
    queue = queue.then(() => {
      const path = '/home/pyodide/results/' + String(data.name).replace(/\.\.+/g, '_');
      const bytes = pyodide.FS.readFile(path);
      postMessage({ type: 'file', name: data.name, buffer: bytes.buffer }, [bytes.buffer]);
    }).catch(error => post('file', { name: data.name, error: String(error.message || error) }));
  }
};
