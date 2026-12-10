import { test } from 'node:test';
import assert from 'node:assert/strict';
import proxy from '../vm/proxy.js';

test('proxy: an unset ORIGIN is a clear 503, not a crash', async () => {
  const r = await proxy.fetch(new Request('https://frame-data.example.workers.dev/events'), {});
  assert.equal(r.status, 503);
  assert.match(await r.text(), /ORIGIN/);
});

test('proxy: only GET /photo and /tile ask Cloudflare to cache the origin response', async (t) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (target, init) => { seen.push({ target, cf: init.cf }); return new Response('ok'); });
  const env = { ORIGIN: 'https://vm.example/frame-data/' };
  await proxy.fetch(new Request('https://frame-data.example.workers.dev/photo?id=a&s=l&key=k'), env);
  await proxy.fetch(new Request('https://frame-data.example.workers.dev/tile?z=3&x=1&y=1&key=k'), env);
  await proxy.fetch(new Request('https://frame-data.example.workers.dev/photos?key=k'), env);
  await proxy.fetch(new Request('https://frame-data.example.workers.dev/photo?id=a', { method: 'POST', body: 'x' }), env);
  assert.equal(seen[0].target, 'https://vm.example/frame-data/photo?id=a&s=l&key=k');
  assert.deepEqual(seen.map((s) => !!s.cf?.cacheEverything), [true, true, false, false]);
});
