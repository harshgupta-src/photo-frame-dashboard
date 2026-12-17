import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { notePathOk, tripsApi, tripsAsset } from '../src/trips.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function kv() {
  const m = new Map();
  return {
    m,
    get: async (k, type) => (!m.has(k) ? null : type === 'json' ? JSON.parse(m.get(k)) : type === 'arrayBuffer' ? m.get(k).buffer : m.get(k)),
    put: async (k, v) => { m.set(k, v); },
    delete: async (k) => { m.delete(k); },
  };
}
const env = () => ({ DATA: kv(), VAULT_MCP_URL: 'https://gw/mcp', TRIPS_MCP_TOKEN: 'trip-tok' });
const READ = { read: true, push: false };
const PUSH = { read: false, push: true };
const call = (e, method, path, body, access = READ) =>
  tripsApi(new Request('https://w/trips/api' + path, { method, body: body === undefined ? undefined : JSON.stringify(body) }), new URL('https://w/trips/api' + path), e, access);

// A fake gateway: vault_list / vault_read / vault_write with version checks.
function gateway(notes) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const { params } = JSON.parse(init.body);
    const a = params.arguments;
    calls.push([params.name, a.path, init.headers.Authorization]);
    let text, isError = false;
    if (params.name === 'vault_list') text = JSON.stringify(Object.keys(notes).map((p) => p.split('/').pop()).concat('Itineraries.md', 'sub/'));
    else if (params.name === 'vault_read') text = JSON.stringify({ path: a.path, version: notes[a.path].v, content: notes[a.path].c });
    else if (a.ifMatch && a.ifMatch !== notes[a.path].v) { isError = true; text = 'Version mismatch: the file changed since you read it.'; }
    else { notes[a.path] = { v: 'v' + Math.random(), c: a.content }; text = JSON.stringify({ message: 'OK', version: notes[a.path].v }); }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }], isError } }));
  };
  return calls;
}

test('only notes directly inside the itineraries folder can be read or written', () => {
  const e = env();
  assert.ok(notePathOk(e, 'Areas/Travel/Itineraries/Cape Town 2027 Itinerary.md'));
  for (const p of ['Areas/Travel/Travel.md', 'Areas/Travel/Itineraries/../Travel.md', 'Areas/Travel/Itineraries/x/y.md', 'Areas/Travel/Itineraries/a.txt', null]) {
    assert.equal(notePathOk(e, p), false, String(p));
  }
});

test('itineraries are read with the trips token, skipping the format note and folders', async () => {
  const calls = gateway({ 'Areas/Travel/Itineraries/A.md': { v: '1', c: 'a' } });
  const r = await call(env(), 'GET', '/itineraries');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.notes, [{ path: 'Areas/Travel/Itineraries/A.md', version: '1', content: 'a' }]);
  assert.ok(calls.every((c) => c[2] === 'Bearer trip-tok'));
});

test('the last complete read is kept and served while the vault is unreachable', async () => {
  const e = env();
  assert.equal((await call(e, 'GET', '/itineraries/cached')).body, null);
  gateway({ 'Areas/Travel/Itineraries/A.md': { v: '1', c: 'a' } });
  const live = await call(e, 'GET', '/itineraries');
  globalThis.fetch = async () => { throw new Error('unreachable (timeout)'); };
  assert.equal((await call(e, 'GET', '/itineraries')).status, 500);
  assert.deepEqual((await call(e, 'GET', '/itineraries/cached')).body, live.body);
  assert.equal((await call(e, 'PUT', '/itineraries/cached', { at: 'x', notes: [] }, PUSH)).status, 400);
  assert.equal((await call(e, 'PUT', '/itineraries/cached', { at: 'x', notes: [{ path: 'p' }] }, PUSH)).status, 200);
  assert.equal((await call(e, 'GET', '/itineraries/cached')).body.at, 'x');
});

test('writes pass ifMatch through and a stale version becomes a 409', async () => {
  const notes = { 'Areas/Travel/Itineraries/A.md': { v: '1', c: 'a' } };
  gateway(notes);
  const e = env();
  const ok = await call(e, 'PUT', '/note', { path: 'Areas/Travel/Itineraries/A.md', content: 'b', ifMatch: '1' });
  assert.equal(ok.status, 200);
  assert.equal(notes['Areas/Travel/Itineraries/A.md'].c, 'b');
  const stale = await call(e, 'PUT', '/note', { path: 'Areas/Travel/Itineraries/A.md', content: 'c', ifMatch: '1' });
  assert.equal(stale.status, 409);
  assert.equal((await call(e, 'PUT', '/note', { path: 'Areas/Travel/Travel.md', content: 'x' })).status, 400);
});

test('the app needs the read key; Fare Hawk needs the push key', async () => {
  const e = env();
  assert.equal((await call(e, 'GET', '/flights', undefined, { read: false, push: false })).status, 401);
  assert.equal((await call(e, 'PUT', '/flights', { trips: [] }, READ)).status, 404);
  assert.equal((await call(e, 'PUT', '/flights', { trips: [] }, PUSH)).status, 200);
  assert.deepEqual((await call(e, 'GET', '/flights')).body.data, { trips: [] });
});

test('a search request goes queued → active → done, and duplicates share one request', async () => {
  const e = env();
  const { id } = (await call(e, 'POST', '/flights/search', { trip: 'banff-2027', leg: 'out' })).body;
  assert.equal((await call(e, 'POST', '/flights/search', { trip: 'banff-2027', leg: 'out' })).body.id, id);
  assert.equal((await call(e, 'POST', '/flights/search', { trip: 'bad trip; rm', leg: 'out' })).status, 400);
  assert.equal((await call(e, 'GET', '/flights/search?id=' + id)).body.state, 'queued');
  const handed = (await call(e, 'GET', '/flights/requests', undefined, PUSH)).body.requests;
  assert.deepEqual(handed, [{ id, trip: 'banff-2027', leg: 'out' }]);
  assert.deepEqual((await call(e, 'GET', '/flights/requests', undefined, PUSH)).body.requests, []);
  assert.equal((await call(e, 'GET', '/flights/search?id=' + id)).body.state, 'active');
  await call(e, 'POST', '/flights/requests', { id, state: 'done', result: '12 fares' }, PUSH);
  assert.deepEqual((await call(e, 'GET', '/flights/search?id=' + id)).body, { state: 'done', result: '12 fares' });
});

test('the uploaded web app is served from KV, with index.html for unknown paths', async () => {
  const e = env();
  const b64 = (s) => Buffer.from(s).toString('base64');
  const r = await call(e, 'PUT', '/assets', { files: { 'index.html': { type: 'text/html', b64: b64('<html>') }, 'assets/app.js': { type: 'text/javascript', b64: b64('x=1') } } }, PUSH);
  assert.equal(r.status, 200);
  const js = await tripsAsset(new URL('https://w/trips/assets/app.js'), e);
  assert.equal(await js.text(), 'x=1');
  assert.match(js.headers.get('Cache-Control'), /immutable/);
  const page = await tripsAsset(new URL('https://w/trips/some/route'), e);
  assert.equal(await page.text(), '<html>');
  assert.equal(page.headers.get('Cache-Control'), 'no-store');
  // A new build drops files it no longer has.
  await call(e, 'PUT', '/assets', { files: { 'index.html': { type: 'text/html', b64: b64('<html>2') } } }, PUSH);
  assert.equal([...e.DATA.m.keys()].filter((k) => k.startsWith('trips-file:')).length, 1);
});
