// The frame-data Worker on Cloudflare while the real one runs on the Azure VM (worker/vm/README.md).
// Every client (frames, iPhone app, Home Assistant, Shortcuts, Copilot pushers) keeps using
// frame-data.<account>.workers.dev; this streams each request through to ORIGIN unchanged and the
// response back. It does no parsing, so it stays far under the free plan's 10 ms CPU limit.
//
// Photos and map tiles are cached at Cloudflare's edge. Cloudflare only caches subrequests with a
// static file extension by default, and /photo?id=… has none, so every slide (~1 MB every 15 s)
// used to come from the VM again and cost Azure egress (~4–5 GB/day). `cacheEverything` makes
// Cloudflare honour the origin's Cache-Control (immutable, 30 days for photos; 7 days for tiles;
// errors are no-store). The cache key is the full origin URL, read key included, so a request with
// a wrong key never matches a cached image: it reaches the VM and gets its 401.
const EDGE_CACHED = new Set(['/photo', '/tile']);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!env.ORIGIN) return new Response('frame-data proxy is not configured (ORIGIN is unset)', { status: 503, headers: { 'Cache-Control': 'no-store' } });
    const target = env.ORIGIN.replace(/\/$/, '') + url.pathname + url.search;
    const headers = new Headers(request.headers);
    headers.set('X-Forwarded-Host', url.host);
    try {
      return await fetch(target, {
        method: request.method,
        headers,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        redirect: 'manual',
        ...(request.method === 'GET' && EDGE_CACHED.has(url.pathname) ? { cf: { cacheEverything: true } } : {}),
      });
    } catch (e) {
      return new Response(`frame-data origin unreachable: ${e.message}`, { status: 502, headers: { 'Cache-Control': 'no-store' } });
    }
  },
};
