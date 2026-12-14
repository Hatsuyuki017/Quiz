import { createServer } from 'node:http';

export function httpServer(app,config) {
  const accountSites = new Map([config.origin, config.renderOrigin, config.omniOrigin].filter(Boolean)
    .map(origin=>[new URL(origin).host,origin]));
  const publicHost = new URL(config.publicOrigin || config.origin).host;
  const server = createServer(async (req,res) => {
    try {
      const headers = {...req.headers};
      if (!req.url.startsWith('/')) { res.writeHead(400); res.end(); return; }
      const host = headers.host?.toLowerCase();
      const accountOrigin = accountSites.get(host);
      // Only known account sites receive sessions. The public API remains read-only.
      if (config.secure && !accountOrigin) {
        const path = new URL(config.origin + req.url).pathname;
        const publicRead = host === publicHost && /^\/api\/public(?:\/|$)/.test(path);
        if (req.method !== 'GET' || (path !== '/api/health' && path !== '/api/ready' && !publicRead)) {
          res.writeHead(404,{'Cache-Control':'no-store'}); res.end(); return;
        }
        delete headers.cookie;
      }
      // The production proxy is responsible for overwriting any incoming forwarding headers.
      const address = process.env.TRUST_PROXY === '1'
        ? req.headers['x-real-ip'] || req.socket.remoteAddress : req.socket.remoteAddress;
      const opts = {method:req.method,headers};
      if (req.method === 'POST' || req.method === 'PUT') Object.assign(opts,{body:req,duplex:'half'});
      const request = new Request((accountOrigin || config.origin) + req.url,opts);
      const response = await app.fetch(request,address);
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(400); res.end(); }
  });
  server.requestTimeout = 30000;
  return server;
}
