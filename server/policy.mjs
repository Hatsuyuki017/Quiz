// Route access policy. Every request must match one entry or it is refused (404).
//
// access:  public  – anyone, no session needed
//          optional – works for guests and signed-in users
//          session – a valid account session (401 otherwise)
//          owner   – the site owner only (403 otherwise)
//          device  – scoped Omni bearer token, never a browser session
//          oauth   – provider callback, bound to the initiating session inside the handler
// hosts:   account – only the account origins; both – also the read-only public API host
// origin:  same-origin requirement for state-changing or credentialed calls
// body:    the largest request body accepted, in bytes (0 for GET)
// cache:   the Cache-Control family the response may use
// limit:   the budget name used by the handler, for the route inventory
const KB = 1024, MB = 1024 * KB;
const id = '[a-f0-9-]{36}';
export const routes = [
  ...['GET','POST','PUT','DELETE'].map(method=>({
    name:'research.'+method.toLowerCase(), method, pattern:/^\/api\/research\/(?:items|positions|files|collect|metadata|fetch-pdf|search|export|import)(?:\/|$)/,
    access:'session',hosts:'account',origin:true,body:method==='POST'?52*MB:method==='PUT'?16*MB:0,
    cache:'no-store',limit:'research'
  })),
  {name: 'asset', method: 'GET', pattern: /^\/(?!api\/)/, access: 'public', hosts: 'account', origin: false, body: 0, cache: 'static', limit: ''},
  {name: 'health', method: 'GET', pattern: /^\/api\/health$/, access: 'public', hosts: 'any', origin: false, body: 0, cache: 'no-store', limit: ''},
  {name: 'health.ready', method: 'GET', pattern: /^\/api\/ready$/, access: 'public', hosts: 'any', origin: false, body: 0, cache: 'no-store', limit: ''},
  {name: 'directory', method: 'GET', pattern: /^\/api\/directory$/, access: 'public', hosts: 'account', origin: false, body: 0, cache: 'public-short', limit: ''},
  {name: 'public.list', method: 'GET', pattern: /^\/api\/public$/, access: 'public', hosts: 'both', origin: false, body: 0, cache: 'public-short', limit: 'public'},
  {name: 'public.detail', method: 'GET', pattern: new RegExp('^/api/public/public-' + id + '$'), access: 'public', hosts: 'both', origin: false, body: 0, cache: 'public-short', limit: 'public'},
  {name: 'public.versions', method: 'GET', pattern: new RegExp('^/api/public/public-' + id + '/versions(?:/\\d+)?$'), access: 'public', hosts: 'both', origin: false, body: 0, cache: 'public-short', limit: 'public'},
  {name: 'reset', method: 'POST', pattern: /^\/api\/reset\/(?:request|confirm)$/, access: 'public', hosts: 'account', origin: true, body: 4 * KB, cache: 'no-store', limit: 'reset,forgot'},
  // Sign-up carries the avatar collection (avatarBodyLimit in server/app.mjs); login itself reads at most 8 KiB.
  {name: 'auth', method: 'POST', pattern: /^\/api\/(?:register|login|activate)$/, access: 'public', hosts: 'account', origin: true, body: 32 * KB, cache: 'no-store', limit: 'address,signup,login'},
  {name: 'omni.agent', method: 'POST', pattern: /^\/api\/omni\/agent$/, access: 'device', hosts: 'account', origin: true, body: 128 * KB, cache: 'no-store', limit: 'agent-address'},
  {name: 'omni.callback', method: 'GET', pattern: /^\/api\/omni\/outlook\/callback$/, access: 'oauth', hosts: 'account', origin: false, body: 0, cache: 'no-store', limit: ''},
  {name: 'omni.certificate', method: 'GET', pattern: /^\/api\/omni\/outlook\/certificate\.cer$/, access: 'public', hosts: 'account', origin: false, body: 0, cache: 'no-store', limit: ''},
  // The web client posts an empty JSON object when signing out.
  {name: 'auth.logout', method: 'POST', pattern: /^\/api\/logout$/, access: 'optional', hosts: 'account', origin: true, body: 2, cache: 'no-store', limit: ''},
  {name: 'account.me', method: 'GET', pattern: /^\/api\/me$/, access: 'optional', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'directory.request', method: 'POST', pattern: /^\/api\/directory\/request$/, access: 'optional', hosts: 'account', origin: true, body: 4 * KB, cache: 'no-store', limit: 'missing'},
  {name: 'account.avatar', method: 'POST', pattern: /^\/api\/account\/avatar$/, access: 'session', hosts: 'account', origin: true, body: 32 * KB, cache: 'no-store', limit: ''},
  {name: 'account.email', method: 'POST', pattern: /^\/api\/email\/(?:request|confirm)$/, access: 'session', hosts: 'account', origin: true, body: 8 * KB, cache: 'no-store', limit: 'mail,verify'},
  {name: 'account.password', method: 'POST', pattern: /^\/api\/account\/password$/, access: 'session', hosts: 'account', origin: true, body: 8 * KB, cache: 'no-store', limit: 'reauth'},
  {name: 'account.sessions', method: 'GET', pattern: /^\/api\/account\/sessions$/, access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'account.sessions.revoke', method: 'POST', pattern: /^\/api\/account\/sessions\/revoke$/, access: 'session', hosts: 'account', origin: true, body: 4 * KB, cache: 'no-store', limit: ''},
  {name: 'account.storage', method: 'GET', pattern: /^\/api\/account\/storage$/, access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'account.export', method: 'GET', pattern: /^\/api\/account\/export$/, access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: 'export'},
  {name: 'account.delete', method: 'POST', pattern: /^\/api\/account\/delete$/, access: 'session', hosts: 'account', origin: true, body: 8 * KB, cache: 'no-store', limit: 'reauth'},
  {name: 'owner.mfa', method: 'POST', pattern: /^\/api\/owner\/mfa\/(?:begin|enable|disable)$/, access: 'owner', hosts: 'account', origin: true, body: 8 * KB, cache: 'no-store', limit: 'mfa'},
  {name: 'practice', method: 'GET', pattern: /^\/api\/practice$/, access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'practice.write', method: 'POST', pattern: /^\/api\/practice$/, access: 'session', hosts: 'account', origin: true, body: 8 * MB, cache: 'no-store', limit: 'practice'},
  {name: 'templates', method: 'GET', pattern: /^\/api\/question-templates$/, access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'templates.write', method: 'POST', pattern: /^\/api\/question-templates$/, access: 'session', hosts: 'account', origin: true, body: 8 * MB + 1024, cache: 'no-store', limit: 'practice'},
  {name: 'practice.ops', method: 'POST', pattern: /^\/api\/practice\/ops$/, access: 'session', hosts: 'account', origin: true, body: 1 * MB, cache: 'no-store', limit: 'practice'},
  {name: 'rankings.settings', method: 'GET', pattern: /^\/api\/rankings\/settings$/, access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'rankings.settings.write', method: 'POST', pattern: /^\/api\/rankings\/settings$/, access: 'session', hosts: 'account', origin: true, body: 1 * KB, cache: 'no-store', limit: ''},
  {name: 'rankings.read', method: 'GET', pattern: /^\/api\/rankings\/(?:accuracy|volume|banks)$/, access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: 'rank-read'},
  {name: 'rankings.rounds', method: 'POST', pattern: /^\/api\/rankings\/rounds$/, access: 'session', hosts: 'account', origin: true, body: 512 * KB, cache: 'no-store', limit: 'rank-round'},
  {name: 'rankings.finish', method: 'POST', pattern: /^\/api\/rankings\/rounds\/rr-[a-f0-9-]{36}\/finish$/, access: 'session', hosts: 'account', origin: true, body: 1 * KB, cache: 'no-store', limit: ''},
  {name: 'rankings.answers', method: 'POST', pattern: /^\/api\/rankings\/answers$/, access: 'session', hosts: 'account', origin: true, body: 8 * KB, cache: 'no-store', limit: 'rank-answer'},
  {name: 'omni', method: 'GET', pattern: /^\/api\/omni\/[\w/.-]+$/, access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: 'omni'},
  // Omni documents: the budget mirrors server/omni/service.mjs (its per-kind limit plus the 1 KiB the handler
  // allows for the envelope). A smaller route budget used to cut a 10 KB blog draft off at 413 (acceptance 07).
  {name: 'omni.write.large', method: 'POST', pattern: /^\/api\/omni\/(?:calendar|blog)$/, access: 'session', hosts: 'account', origin: true, body: 2 * MB + 1 * KB, cache: 'no-store', limit: 'omni'},
  {name: 'omni.write.conference', method: 'POST', pattern: /^\/api\/omni\/conference$/, access: 'session', hosts: 'account', origin: true, body: 1 * MB + 1 * KB, cache: 'no-store', limit: 'omni'},
  {name: 'omni.write', method: 'POST', pattern: /^\/api\/omni\/[\w/.-]+$/, access: 'session', hosts: 'account', origin: true, body: 9 * KB, cache: 'no-store', limit: 'omni'},
  {name: 'tickets', method: 'GET', pattern: /^\/api\/tickets$/, access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'tickets.create', method: 'POST', pattern: /^\/api\/tickets$/, access: 'session', hosts: 'account', origin: true, body: 8 * KB, cache: 'no-store', limit: 'tickets'},
  {name: 'owner.tickets', method: 'POST', pattern: /^\/api\/owner\/tickets$/, access: 'owner', hosts: 'account', origin: true, body: 8 * KB, cache: 'no-store', limit: ''},
  {name: 'banks', method: 'GET', pattern: /^\/api\/banks$/, access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'banks.upload', method: 'POST', pattern: /^\/api\/banks$/, access: 'session', hosts: 'account', origin: true, body: 2 * MB, cache: 'no-store', limit: 'upload'},
  {name: 'banks.versions', method: 'GET', pattern: new RegExp('^/api/banks/private-' + id + '/versions(?:/\\d+)?$'), access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'banks.revise', method: 'POST', pattern: new RegExp('^/api/banks/private-' + id + '/versions$'), access: 'session', hosts: 'account', origin: true, body: 2 * MB + 4 * KB, cache: 'no-store', limit: 'upload'},
  {name: 'banks.read', method: 'GET', pattern: new RegExp('^/api/banks/private-' + id + '(?:/preview)?$'), access: 'session', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'banks.change', method: 'POST', pattern: new RegExp('^/api/banks/private-' + id + '/(?:submit|withdraw|remove|grant)$'), access: 'session', hosts: 'account', origin: true, body: 8 * KB, cache: 'no-store', limit: ''},
  {name: 'owner.queue', method: 'GET', pattern: /^\/api\/owner\/queue$/, access: 'owner', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'owner.review', method: 'POST', pattern: new RegExp('^/api/owner/review/private-' + id + '$'), access: 'owner', hosts: 'account', origin: true, body: 8 * KB, cache: 'no-store', limit: ''},
  {name: 'owner.original', method: 'GET', pattern: new RegExp('^/api/owner/original/private-' + id + '$'), access: 'owner', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'owner.users', method: 'GET', pattern: /^\/api\/owner\/users\/\d{9}$/, access: 'owner', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'owner.takedown', method: 'POST', pattern: new RegExp('^/api/owner/public/public-' + id + '/(?:takedown|restore)$'), access: 'owner', hosts: 'account', origin: true, body: 4 * KB, cache: 'no-store', limit: ''},
  {name: 'owner.rankings', method: 'GET', pattern: /^\/api\/owner\/rankings\/verify$/, access: 'owner', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'owner.rankings.rebuild', method: 'POST', pattern: /^\/api\/owner\/rankings\/rebuild$/, access: 'owner', hosts: 'account', origin: true, body: 1 * KB, cache: 'no-store', limit: ''},
  {name: 'owner.metrics', method: 'GET', pattern: /^\/api\/owner\/metrics$/, access: 'owner', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''},
  {name: 'owner.audit', method: 'GET', pattern: /^\/api\/owner\/audit$/, access: 'owner', hosts: 'account', origin: true, body: 0, cache: 'no-store', limit: ''}
];

export function policyFor(method, path) {
  // Omni's static pages are assets too; everything else under /api must be declared.
  return routes.find(r => r.method === method && r.pattern.test(path)) || null;
}
