import { createServer } from 'node:http';

export function httpServer(app,config) {
  const accountHost = new URL(config.origin).host;
  const publicHost = new URL(config.publicOrigin || config.origin).host;
  const server = createServer(async (req,res) => {
    try {
      const headers = {...req.headers};
      // Keep liveness reachable on the platform hostname. All session routes
      // and the UI run on the one canonical account hostname.
      if (config.secure && headers.host?.toLowerCase() !== accountHost) {
        const path = new URL(config.origin + req.url).pathname;
        const publicRead = headers.host?.toLowerCase() === publicHost && /^\/api\/public(?:\/|$)/.test(path);
        if (req.method !== 'GET' || (path !== '/api/health' && !publicRead)) {
          res.writeHead(404,{'Cache-Control':'no-store'}); res.end(); return;
        }
        delete headers.cookie;
      }
      // The production proxy is responsible for overwriting any incoming forwarding headers.
      const address = process.env.TRUST_PROXY === '1'
        ? req.headers['x-real-ip'] || req.socket.remoteAddress : req.socket.remoteAddress;
      const opts = {method:req.method,headers};
      if (req.method === 'POST') Object.assign(opts,{body:req,duplex:'half'});
      const request = new Request(config.origin + req.url,opts);
      const response = await app.fetch(request,address);
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(400); res.end(); }
  });
  server.requestTimeout = 30000;
  return server;
}
