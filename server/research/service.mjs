// The application session, never a client-supplied ID, determines the research library.
import {randomBytes,createHmac} from 'node:crypto';
import {spawn} from 'node:child_process';
import {readFileSync, readdirSync} from 'node:fs';
import {extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {pipeline} from 'node:stream/promises';

const server = fileURLToPath(new URL('./', import.meta.url));
const mime = {'.mjs':'text/javascript', '.js':'text/javascript', '.json':'application/json',
  '.html':'text/html; charset=utf-8', '.wasm':'application/wasm', '.ttf':'font/ttf', '.css':'text/css'};
const error = (status, code) => Response.json({error:code}, {status,headers:{'Cache-Control':'no-store'}});
const mib = 1024 * 1024;
// Storage limits are configured on the host and handed to the worker unchanged; the worker
// validates them and falls back to the production defaults (see research_backend.configured).
const LIMIT_ENV = ['OMNI_RESEARCH_FILE_MIB','OMNI_RESEARCH_ACCOUNT_MIB','OMNI_RESEARCH_ACCOUNT_FILES',
  'OMNI_RESEARCH_SITE_MIB','OMNI_RESEARCH_RESERVE_MIB'];
const limitEnv = () => Object.fromEntries(LIMIT_ENV.filter(name => typeof process.env[name] === 'string')
  .map(name => [name, process.env[name]]));

// An opaque-origin sandbox cannot use gate cookies. A random, per-process path
// grants read-only access to the bundled runtime and nothing in the application.
function assets(origin) {
  const base = '/_kernel/' + randomBytes(24).toString('hex') + '/';
  const files = new Map();
  for (const [folder, prefix] of [['research','/research/'], ['pdfjs','/vendor/pdfjs/'], ['runtime',base]]) {
    const root = join(server, 'assets', folder);
    for (const entry of readdirSync(root, {recursive:true, withFileTypes:true})) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      files.set(prefix + path.slice(root.length+1), path);
    }
  }
  function serve(path, runtime) {
    if (!files.has(path) || path.startsWith(base) !== runtime) return null;
    const headers = {
      'Content-Type':mime[extname(path)] || 'application/octet-stream',
      'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow, noarchive'
    };
    if (runtime) {
      headers['Access-Control-Allow-Origin']='*';
      headers['Cross-Origin-Resource-Policy']='cross-origin';
      if (path === base+'kernel.html') {
        headers['Content-Security-Policy'] = "sandbox allow-scripts; default-src 'none'; frame-ancestors 'self'; "+
          "form-action 'none'; base-uri 'none'; worker-src blob:; script-src blob: 'unsafe-eval' 'wasm-unsafe-eval' "+
          origin+base+"; connect-src "+origin+base;
      }
    }
    let data = readFileSync(files.get(path));
    if (path === '/research/notebook.js') data = data.toString().replace('__RUNTIME_PATH__', base);
    return new Response(data, {headers});
  }
  return {runtime:path=>serve(path,true), protectedFile:path=>serve(path,false)};
}

async function invoke(directory, args, request) {
  const limit = (args.path.split('?')[0]==='/api/research/import' ? 52 : 16) * mib;
  if (Number(request?.headers.get('content-length')) > limit) return error(413,'size_limit');
  const worker = spawn('python3', ['-B', join(server,'research_backend.py'),directory],{
    env:{PATH:process.env.PATH, LANG:'C.UTF-8', PYTHONUTF8:'1', ...limitEnv()}, timeout:45000,
    stdio:['pipe','pipe','ignore']
  });
  worker.stdin.on('error', () => {});
  const chunks = [];
  let bytes = 0;
  worker.stdout.on('data', chunk => {
    bytes += chunk.length;
    if (bytes > 53*mib) worker.kill();
    else chunks.push(chunk);
  });
  const finished = once(worker,'close').catch(()=>[1]);
  try {
    async function* packet() {
      yield Buffer.from(JSON.stringify(args)+'\n');
      let size=0;
      if (request?.body) for await (const part of request.body) {
        size+=part.byteLength;
        if (size>limit) throw new RangeError('size_limit');
        yield part;
      }
    }
    await pipeline(packet(),worker.stdin);
    if ((await finished)[0] !== 0 || bytes > 53*mib) throw Error('worker');
    const output = Buffer.concat(chunks);
    const line = output.indexOf(10);
    if (line < 0 || line > 8192) throw Error('output');
    const {status,headers} = JSON.parse(output.subarray(0,line));
    const safe = new Headers(headers);
    safe.set('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; sandbox");
    safe.set('Referrer-Policy','no-referrer');
    safe.set('Cache-Control','no-store');
    return new Response(status===204 || args.method==='HEAD' ? null : output.subarray(line+1), {status,headers:safe});
  } catch (err) {
    worker.kill();
    if (err instanceof RangeError) return error(413,'size_limit');
    return error(503,'storage');
  }
}

export function researchService(config) {
  const hosts=new Map();
  const directory=config.researchDir;
  const key=uid=>createHmac('sha256',Buffer.from(config.key,'base64url'))
    .update('omni-research-v1/'+uid).digest('hex');
  // At most two workers, with exclusive access for file and archive operations.
  const waiting=[];
  let running=0, heavy=false;
  function pump() {
    while (waiting.length && !heavy && running<2) {
      if (waiting[0].large && running) return;
      const task=waiting.shift();
      running++;
      heavy=task.large;
      task.start();
    }
  }
  async function dispatch(args,request,check,large) {
    if (waiting.length>=24) return error(503,'busy');
    await new Promise(start=>{waiting.push({large,start});pump();});
    try {
      if (request?.signal.aborted) return error(408,'cancelled');
      check?.();
      const result=await invoke(directory,{...args,key:key(args.uid)},request);
      check?.();
      return result;
    } finally { running--; heavy=false; pump(); }
  }
  return {
    asset(origin,path) {
      if (!/^\/(?:research|vendor\/pdfjs|_kernel)\//.test(path)) return null;
      if (!hosts.has(origin)) hosts.set(origin,assets(origin));
      const files=hosts.get(origin);
      return path.startsWith('/_kernel/') ? files.runtime(path) : files.protectedFile(path);
    },
    handle(req,uid,check) {
      const url=new URL(req.url), method=req.method, path=url.pathname;
      const download=method==='GET' && /^\/api\/research\/(files\/|export$)/.test(path);
      const account=url.searchParams.get('account');
      const expected=req.headers.get('x-omni-user');
      if ((account && account!==uid) || (expected!==uid && !(download && account===uid && expected===null)))
        return error(403,'account_changed');
      if (!directory) return error(503,'storage');
      url.searchParams.delete('account');
      const large=/^\/api\/research\/(import|export|files|fetch-pdf)(\/|$)/.test(path);
      const headers={};
      for (const name of ['content-type','range']) if (req.headers.has(name)) headers[name]=req.headers.get(name);
      return dispatch({uid,method,path:path+url.search,headers},req,check,large);
    },
    async purge(uid) {
      if (!directory) return false;
      const result=await dispatch({uid,method:'PURGE',path:'/__internal/research',headers:{}},null,null,true);
      return result.ok;
    }
  };
}
