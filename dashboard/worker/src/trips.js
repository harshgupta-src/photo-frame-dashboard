// Trips: Trip Desk's web app (../../TRIPS.md), Harsh's itinerary app, served to the household's phones and
// browsers. Its itinerary notes live in the Obsidian vault; flight prices come from Fare Hawk on the VM.
//   GET  /trips/*                  the app itself: a web build that trip-desk uploads (PUT /trips/api/assets),
//                                  kept in KV. Same key as the dashboard (frame_key cookie or ?key=).
//   GET  /trips/api/itineraries    {at, notes: [{path, version, content}]} for every note in TRIPS_PATH
//   GET  /trips/api/itineraries/cached  the last complete /itineraries answer (or null), for when the vault is down
//   GET  /trips/api/note?path=     one note {path, version, content}
//   PUT  /trips/api/note           {path, content, ifMatch} → the vault (only .md files inside TRIPS_PATH)
//   GET  /trips/api/geocode?q=     {lat, lng} or null, from OpenStreetMap's Nominatim, cached in KV
//   GET  /trips/api/flights        {received, data}: the last Fare Hawk export
//   POST /trips/api/flights/search {trip, leg} → {id}: asks Fare Hawk for a fresh award + cash search
//   GET  /trips/api/flights/search?id=  {state: queued | active | done | failed, result}
// Fare Hawk and trip-desk's deploy (Bearer TRIPS_KEY):
//   PUT  /trips/api/flights        the export JSON
//   GET  /trips/api/flights/requests   queued searches (marked active as they're handed out)
//   POST /trips/api/flights/requests   {id, state: done | failed, result}
//   PUT  /trips/api/itineraries/cached  {at, notes} seeds that snapshot (e.g. from the desktop app's cache)
//   PUT  /trips/api/assets         {files: {"index.html": {type, b64}, ...}} replaces the web app
// Secrets: VAULT_MCP_URL (shared with recipes), TRIPS_MCP_TOKEN (the gateway's trip-desk token: vault list/read/
// write under Areas/Travel), TRIPS_KEY. Optional: TRIPS_PATH (default Areas/Travel/Itineraries).
import { mcpCall, VaultError } from './recipes.js';

const DEFAULT_PATH = 'Areas/Travel/Itineraries';
const MAX_SEARCHES = 20;
const SEARCH_TTL = 2 * 3600e3; // a request Fare Hawk never finished is reported failed after this
const GEO_MISS_DAYS = 30;
const SNAPSHOT = 'trips-itineraries';

const folder = (env) => String(env.TRIPS_PATH || DEFAULT_PATH).replace(/\/+$/, '');
const out = (status, body) => ({ status, body });
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function notePathOk(env, p) {
  const root = folder(env) + '/';
  return typeof p === 'string' && p.startsWith(root) && /\.md$/i.test(p) && !p.split('/').some((s) => s === '..' || s === '.' || s === '')
    && !p.slice(root.length).includes('/');
}

async function readNote(env, path) {
  const n = JSON.parse(await mcpCall(env, 'vault_read', { path }, env.TRIPS_MCP_TOKEN));
  return { path: n.path || path, version: n.version, content: n.content };
}

async function itineraries(env) {
  const dir = folder(env);
  const files = JSON.parse(await mcpCall(env, 'vault_list', { path: dir }, env.TRIPS_MCP_TOKEN))
    .filter((f) => /\.md$/i.test(f) && !f.includes('/') && f !== 'Itineraries.md');
  const notes = [];
  for (let i = 0; i < files.length; i += 6) {
    notes.push(...await Promise.all(files.slice(i, i + 6).map((f) =>
      readNote(env, `${dir}/${f}`).catch((e) => ({ path: `${dir}/${f}`, error: e.message })))));
  }
  const r = { at: new Date().toISOString(), notes };
  // The vault lives on Home Assistant at home; keep the last full read so the app still shows trips when it's down.
  if (notes.length && notes.every((n) => !n.error)) await env.DATA.put(SNAPSHOT, JSON.stringify(r));
  return r;
}

// --- geocoding -------------------------------------------------------------------------------------------
let lastGeo = 0;
export async function geocode(env, q) {
  q = String(q || '').trim().slice(0, 200);
  if (!q) return null;
  const key = 'trips-geo:' + q.toLowerCase();
  const hit = await env.DATA.get(key, 'json');
  if (hit && (hit.lat !== undefined || Date.now() - hit.at < GEO_MISS_DAYS * 864e5)) return hit.lat !== undefined ? { lat: hit.lat, lng: hit.lng } : null;
  const wait = lastGeo + 1100 - Date.now(); // Nominatim's policy: at most one request per second
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastGeo = Date.now();
  const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' + encodeURIComponent(q), {
    headers: { 'User-Agent': 'frame-data trips (household dashboard)' },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error('geocoder answered ' + r.status);
  const row = (await r.json())[0];
  const found = row ? { lat: +(+row.lat).toFixed(5), lng: +(+row.lon).toFixed(5) } : null;
  await env.DATA.put(key, JSON.stringify(found ? { ...found, at: Date.now() } : { at: Date.now() }));
  return found;
}

// --- Fare Hawk searches ------------------------------------------------------------------------------------
async function searches(env) {
  const list = (await env.DATA.get('trips-searches', 'json')) || [];
  const now = Date.now();
  for (const s of list) {
    if ((s.state === 'queued' || s.state === 'active') && now - s.created > SEARCH_TTL) Object.assign(s, { state: 'failed', result: 'timed out' });
  }
  return list;
}
const saveSearches = (env, list) => env.DATA.put('trips-searches', JSON.stringify(list.slice(-MAX_SEARCHES)));

// --- the web app's files -------------------------------------------------------------------------------
const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

async function putAssets(env, body) {
  const files = body && body.files;
  if (!files || typeof files !== 'object' || !files['index.html']) return out(400, { error: 'expected {files: {"index.html": {type, b64}, ...}}' });
  const manifest = {};
  for (const [name, f] of Object.entries(files)) {
    if (!/^[\w.\-/]+$/.test(name) || name.includes('..') || typeof f.b64 !== 'string') return out(400, { error: 'bad file ' + name });
    const bytes = b64ToBytes(f.b64);
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
    await env.DATA.put('trips-file:' + digest, bytes);
    manifest[name] = { type: String(f.type || 'application/octet-stream'), id: digest };
  }
  const old = await env.DATA.get('trips-assets', 'json');
  await env.DATA.put('trips-assets', JSON.stringify({ at: new Date().toISOString(), files: manifest }));
  // Files the new build no longer uses.
  if (old) {
    const keep = new Set(Object.values(manifest).map((f) => f.id));
    for (const f of Object.values(old.files)) if (!keep.has(f.id)) await env.DATA.delete?.('trips-file:' + f.id);
  }
  return out(200, { ok: true, files: Object.keys(manifest).length });
}

export async function tripsAsset(url, env) {
  const m = await env.DATA.get('trips-assets', 'json');
  if (!m) return new Response('Trips is not deployed yet (trip-desk: npm run deploy:web)', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  let name = url.pathname.replace(/^\/trips\/?/, '') || 'index.html';
  if (!m.files[name]) name = 'index.html'; // client-side routes
  const f = m.files[name];
  const body = await env.DATA.get('trips-file:' + f.id, 'arrayBuffer');
  if (!body) return new Response('missing file', { status: 500 });
  const immutable = name.startsWith('assets/');
  return new Response(body, {
    headers: { 'Content-Type': f.type, 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

async function json(req) {
  try { return await req.json(); } catch { return null; }
}

/** access: {read: READ_KEY by cookie/header/query, push: Bearer TRIPS_KEY}. Returns {status, body}. */
export async function tripsApi(req, url, env, access) {
  const p = url.pathname.replace(/^\/trips\/api/, '');
  const m = req.method;
  try {
    if (access.push) {
      if (p === '/flights' && m === 'PUT') {
        const data = await json(req);
        if (!data || !Array.isArray(data.trips)) return out(400, { error: 'expected a Fare Hawk export' });
        await env.DATA.put('trips-flights', JSON.stringify({ received: new Date().toISOString(), data }));
        return out(200, { ok: true });
      }
      if (p === '/flights/requests' && m === 'GET') {
        const list = await searches(env);
        const todo = list.filter((s) => s.state === 'queued');
        for (const s of todo) Object.assign(s, { state: 'active', started: Date.now() });
        await saveSearches(env, list);
        return out(200, { requests: todo.map(({ id, trip, leg }) => ({ id, trip, leg })) });
      }
      if (p === '/flights/requests' && m === 'POST') {
        const b = await json(req);
        const list = await searches(env);
        const s = b && list.find((x) => x.id === b.id);
        if (!s) return out(404, { error: 'no such request' });
        Object.assign(s, { state: b.state === 'done' ? 'done' : 'failed', result: String(b.result || '').slice(0, 300), finished: Date.now() });
        await saveSearches(env, list);
        return out(200, { ok: true });
      }
      if (p === '/itineraries/cached' && m === 'PUT') {
        const b = await json(req);
        if (!b || typeof b.at !== 'string' || !Array.isArray(b.notes) || !b.notes.length) return out(400, { error: 'expected {at, notes}' });
        await env.DATA.put(SNAPSHOT, JSON.stringify({ at: b.at, notes: b.notes }));
        return out(200, { ok: true });
      }
      if (p === '/assets' && m === 'PUT') return await putAssets(env, await json(req));
    }
    if (!access.read) return out(401, { error: 'unauthorized' });
    const vault = () => {
      if (!env.VAULT_MCP_URL || !env.TRIPS_MCP_TOKEN) throw new VaultError('trips are not configured (VAULT_MCP_URL, TRIPS_MCP_TOKEN)');
    };
    if (p === '/itineraries' && m === 'GET') { vault(); return out(200, await itineraries(env)); }
    if (p === '/itineraries/cached' && m === 'GET') return out(200, await env.DATA.get(SNAPSHOT, 'json'));
    if (p === '/note' && m === 'GET') {
      vault();
      const path = url.searchParams.get('path');
      if (!notePathOk(env, path)) return out(400, { error: 'path must be a note in ' + folder(env) });
      return out(200, await readNote(env, path));
    }
    if (p === '/note' && m === 'PUT') {
      vault();
      const b = await json(req);
      if (!b || !notePathOk(env, b.path) || typeof b.content !== 'string') return out(400, { error: 'expected {path, content, ifMatch}' });
      if (b.content.length > 500000) return out(413, { error: 'note too large' });
      const args = { path: b.path, content: b.content };
      if (b.ifMatch) args.ifMatch = String(b.ifMatch);
      const r = JSON.parse(await mcpCall(env, 'vault_write', args, env.TRIPS_MCP_TOKEN));
      return out(200, { version: r.version });
    }
    if (p === '/geocode' && m === 'GET') return out(200, await geocode(env, url.searchParams.get('q')));
    if (p === '/flights' && m === 'GET') return out(200, (await env.DATA.get('trips-flights', 'json')) || { received: null, data: null });
    if (p === '/flights/search' && m === 'POST') {
      const b = await json(req);
      if (!b || !SLUG.test(b.trip || '') || (b.leg && !SLUG.test(b.leg))) return out(400, { error: 'expected {trip, leg}' });
      const list = await searches(env);
      const dup = list.find((s) => s.trip === b.trip && s.leg === (b.leg || null) && (s.state === 'queued' || s.state === 'active'));
      if (dup) return out(200, { id: dup.id });
      const id = crypto.randomUUID();
      list.push({ id, trip: b.trip, leg: b.leg || null, state: 'queued', created: Date.now() });
      await saveSearches(env, list);
      return out(200, { id });
    }
    if (p === '/flights/search' && m === 'GET') {
      const s = (await searches(env)).find((x) => x.id === url.searchParams.get('id'));
      return s ? out(200, { state: s.state, result: s.result || '' }) : out(404, { error: 'no such request' });
    }
    return out(404, { error: 'not found' });
  } catch (e) {
    // The gateway's "Version mismatch" for a stale ifMatch becomes a 409 the app retries on.
    if (/version mismatch|changed since/i.test(e.message)) return out(409, { error: e.message });
    return out(e instanceof VaultError ? 502 : 500, { error: e.message });
  }
}
