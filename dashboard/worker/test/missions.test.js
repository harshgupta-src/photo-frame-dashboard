import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { missionsRoute } from '../src/missions.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const env = { LIFE_OS_URL: 'http://127.0.0.1:8792/', LIFE_OS_KEY: 'life-key' };
const req = (method, path, { body, ha = 'ha-token' } = {}) => {
  const r = new Request('https://w/missions' + path, { method, body, headers: ha ? { 'X-HA-Token': ha } : {} });
  return [r, new URL(r.url)];
};

test('forwards to Life OS with its key and the person\'s HA token, streaming the reply', async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push([url, init.method, init.headers['X-Life-Key'], init.headers['X-HA-Token'], init.body]);
    return new Response('data: {"type":"start"}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const r = await missionsRoute(...req('POST', '/api/chat', { body: '{"message":"hi"}' }), env, true, { 'Access-Control-Allow-Origin': '*' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Content-Type'), 'text/event-stream');
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(await r.text(), 'data: {"type":"start"}\n\n');
  assert.deepEqual(seen, [['http://127.0.0.1:8792/api/chat', 'POST', 'life-key', 'ha-token', '{"message":"hi"}']]);
});

test('needs the dashboard key, an HA token, and one of the known paths', async () => {
  globalThis.fetch = async () => { throw new Error('should not be called'); };
  assert.equal((await missionsRoute(...req('GET', '/api/me'), env, false)).status, 401);
  assert.equal((await missionsRoute(...req('GET', '/api/me', { ha: '' }), env, true)).status, 401);
  assert.equal((await missionsRoute(...req('GET', '/api/tools/missions_overview'), env, true)).status, 404);
  assert.equal((await missionsRoute(...req('GET', '/api/../health'), env, true)).status, 404);
  assert.equal((await missionsRoute(...req('POST', '/api/tools/Missions_Overview'), env, true)).status, 404);
  assert.equal((await missionsRoute(...req('GET', '/api/me'), {}, true)).status, 503);
});

test('Life OS being down is a clean 502', async () => {
  globalThis.fetch = async () => { throw new TypeError('connect ECONNREFUSED'); };
  const r = await missionsRoute(...req('GET', '/api/me'), env, true);
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /unreachable/);
});
