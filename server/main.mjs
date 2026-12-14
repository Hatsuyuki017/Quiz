import { httpServer } from './http.mjs';
import { once } from 'node:events';
import { mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.mjs';
import { readConfig } from './config.mjs';

process.umask(0o077);
const config = readConfig(process.env);
const folder = resolve(process.env.DATA_DIR || join(homedir(),'.quiz-ledger'));
if (process.env.RENDER && folder !== '/data') throw Error('Render requires the mounted /data directory');
if (process.env.CI && folder === '/data') throw Error('Refusing production path during CI');
mkdirSync(folder,{recursive:true,mode:0o700});
const outside = relative(realpathSync(fileURLToPath(new URL('../',import.meta.url))),realpathSync(folder));
if (!outside.startsWith('..' + sep)) throw Error('Keep DATA_DIR outside the website and repository');
// Opt-outs and deletions are also appended here so a restore from an older backup can replay them.
config.researchDir = join(folder,'research');
config.privacyJournal = join(folder,'privacy-journal.jsonl');
// One JSON line per request on stdout: route template, status, duration and size only.
if (process.env.ACCESS_LOG === '1') config.accessLog = line => console.log(line);
if (process.env.RANKINGS_PAUSED === '1') config.rankingsPaused = true;
// Alerts (5xx bursts, low disk, stale backup) go to stderr and, when set, to a
// webhook as {kind, detail, at}. The payload never carries user data.
const hook = process.env.ALERT_WEBHOOK;
if (hook && !/^https:\/\//.test(hook)) throw Error('ALERT_WEBHOOK must be an https URL');
config.alert = event => {
  console.error('[alert] ' + event.kind + ': ' + event.detail);
  if (hook) fetch(hook, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(event), signal: AbortSignal.timeout(5000)}).catch(() => console.error('[alert] webhook failed'));
};
const app = createApp(join(folder,'ledger.sqlite'),config);
const server = httpServer(app,config);
const port = Number(process.env.PORT || 8787);
const ready = once(server, 'listening');
server.listen(port, config.secure ? '0.0.0.0' : '127.0.0.1');
await ready;
console.log('Quiz Ledger · ' + config.origin);
for (const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>server.close(()=>app.close()));
