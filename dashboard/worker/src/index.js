// frame-data Worker: the frame's only data source for calendars, Reminders lists and photos.
//   GET  /events     ?key=READ_KEY  iCloud events, cached EVENTS_TTL seconds in KV
//   GET  /calendars  ?key=READ_KEY  calendar names visible to the Apple ID (setup aid)
//   GET  /reminders  ?key=READ_KEY  lists last pushed by the iPhone Shortcut (the frame's fallback
//        when Home Assistant can't be reached)
//   GET  /photos     ?key=READ_KEY  photos in the iCloud Shared Album(s) in secret PHOTO_ALBUM
//   GET  /photo      ?key=READ_KEY&id=GUID&s=l|s  the image itself (proxied; iCloud's URLs expire)
//   GET  /tile       ?key=READ_KEY&z=&x=&y=  an OpenStreetMap tile for the dog tab's route map (cached a week)
//   GET  /recipes    ?key=READ_KEY  the vault's recipe notes for the phones' Recipes tab, read through the Home
//        Brain gateway (recipes.js, ../../RECIPES.md; secrets VAULT_MCP_URL, VAULT_MCP_TOKEN)
//   POST /reminders  Authorization: Bearer PUSH_TOKEN; stored, then forwarded to Home Assistant's
//        reminders webhook (secret HA_REMINDERS_WEBHOOK_URL; reminders.js, ../ha/README.md), with "ack"
//   POST /reminders/ops  Bearer WALK_KEY (or PUSH_TOKEN): HA's ledger of to-do changes made on the frame
//   GET  /reminders/ops  Bearer PUSH_TOKEN: those changes, for the iPhone Shortcut to make in Reminders
//   /walk, /walks*  the dog walk log (walkapi.js, ../../WALKS.md): an adapter over the walks kept in
//        Lifelog (secrets LIFELOG_URL, LIFELOG_TOKEN), mirrored to the family calendar
//   GET  /dog        the dog tab's meals, weigh-ins and walk distances from Lifelog (dogapi.js)
//   GET  /funfact, PUT /funfact  the Today screen's daily fun fact, written each morning by Home
//        Assistant's Copilot Agent; GET /funfact/facts the milestone counters it's written from
//        (funfact.js, ../ha/fun-fact.yaml; READ_KEY or WALK_KEY in a header; secret FUN_DATES)
//   /agent/calendars, /agent/events*  calendar read/write for household agents via the Home Brain
//        gateway (agentcal.js; Bearer AGENT_CAL_KEY, calendars in secret AGENT_CALENDARS)
//   /copilot, /copilot/session, POST /copilot/push  Copilot sessions and usage for the Agents tab,
//        pushed by the Mac and the HA Copilot Agent add-on (copilot.js, ../../COPILOT.md; Bearer COPILOT_KEY)
//   /trips, /trips/api/*  Trip Desk, Harsh's itinerary app, for phones and browsers: its web build (uploaded to KV),
//        itinerary notes read/written through the Home Brain gateway, and Fare Hawk's flight prices
//        (trips.js, ../../TRIPS.md; secrets TRIPS_MCP_TOKEN, TRIPS_KEY)
//   /missions/api/*  the phones' Missions tab: a proxy to Life OS (missions + the concierge) on the VM, as the
//        person whose Home Assistant token is in X-HA-Token (missions.js, ../../MISSIONS.md; secrets LIFE_OS_URL, LIFE_OS_KEY)
//   POST /owntracks  the phones' OwnTracks app (Basic auth, secret OWNTRACKS_USERS): GPS fixes kept only
//        during walks, and the reply switches the phone to move mode while its person is on a walk
//   GET  /owntracks/setup/<user>  ?key=READ_KEY  the "Install in OwnTracks" page (owntracks.js, ../../WALKS.md)
//   GET  anything else: the dashboard itself (../dist, Workers static assets), for the frame and the
//        household's phones (../IPHONE.md). The kiosk opens /?key=READ_KEY once; that sets a cookie
//        that covers the page's own files. /manifest.webmanifest gets start_url /?key=READ_KEY so a
//        home-screen app (own cookie jar) signs itself in; the home-screen icons need no key.
// Secrets: ICLOUD_APPLE_ID, ICLOUD_APP_PASSWORD, READ_KEY, PUSH_TOKEN, PHOTO_ALBUM, HA_REMINDERS_WEBHOOK_URL,
// LIFELOG_URL, LIFELOG_TOKEN.
// Secret CALENDARS: {"Calendar name": ["person id", ...]} as JSON; only these calendars are read.
// Person ids match VITE_PEOPLE in the dashboard's .env.local.
// Optional: WALK_CALENDAR (calendar for walk events, or "none"; default: the CALENDARS entry with the
// most people), WALK_PLAN_CALENDARS (planned walks: {"id+id": "Calendar name"}; default: the CALENDARS
// entry with exactly those walkers), HA_WALK_WEBHOOK_URL (pinged on walk changes), WALK_KEY (default:
// derived from PUSH_TOKEN, see walkapi.js), LIFELOG_WALK_TYPE, DOG_BIRTHDAY (YYYY-MM-DD, for the food check in food.js), AGENT_CAL_KEY (default: derived from PUSH_TOKEN), AGENT_CALENDARS,
// COPILOT_KEY (default: derived from PUSH_TOKEN), VAULT_MCP_URL + VAULT_MCP_TOKEN (recipes), RECIPES_PATH,
// TRIPS_MCP_TOKEN, TRIPS_KEY (default: derived from PUSH_TOKEN), TRIPS_PATH (trips.js),
// FUN_DATES ({"label": "YYYY-MM-DD"}, the fun fact's milestones), LIFE_OS_URL + LIFE_OS_KEY (missions.js), OWNTRACKS_USERS ({"<user>": {"password", "walker"}}), OWNTRACKS_HOME ("lat,lon").
import { listCalendars, calendarObjects, calKey } from './icloud.js';
import { expandICS } from './ics.js';
import { readAlbum, attachPlaces, GEO_MAX_LOOKUPS } from './photos.js';
import { parseReminders, forwardToHA, cleanOps, opsForPhone } from './reminders.js';
import { walkAccess, walkRoute, walkKey } from './walkapi.js';
import { copilotRoute } from './copilot.js';
import { agentCalAccess, agentCalRoute } from './agentcal.js';
import { dogRoute, mapTile } from './dogapi.js';
import { mealRoute } from './meals.js';
import { funFactRoute } from './funfact.js';
import { recipesRoute } from './recipes.js';
import { tripsApi, tripsAsset } from './trips.js';
import { missionsRoute } from './missions.js';
import { owntracksPost, setupPage, forgetWalks, keepHaRoute } from './owntracks.js';

const DAY = 864e5;
const EVENTS_TTL = 300;
const PHOTOS_TTL = 600; // iCloud's signed image URLs last ~15-20 min; /photo refreshes on expiry anyway
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Frame-Key, X-Walk-Key, X-Agent, X-Agent-Person, X-HA-Token',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
};
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}
const canRead = (req, url, env) => same(req.headers.get('X-Frame-Key') || url.searchParams.get('key') || '', env.READ_KEY);
const cookieKey = (req) => {
  const m = (req.headers.get('Cookie') || '').match(/(?:^|;\s*)frame_key=([^;]+)/);
  try { return m ? decodeURIComponent(m[1]) : ''; } catch { return ''; }
};
const canPush = (req, env) => same((req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''), env.PUSH_TOKEN);

function calendarMap(env) {
  const m = typeof env.CALENDARS === 'string' ? JSON.parse(env.CALENDARS) : env.CALENDARS || {};
  const out = new Map();
  for (const [name, people] of Object.entries(m)) out.set(calKey(name), { name, people });
  return out;
}

export async function fetchEvents(env, now = new Date()) {
  const from = new Date(now.getTime() - 7 * DAY), to = new Date(now.getTime() + 45 * DAY);
  const wanted = calendarMap(env);
  const cals = (await listCalendars(env)).filter((c) => wanted.has(calKey(c.name)));
  const missing = [...wanted.values()].filter((w) => !cals.some((c) => calKey(c.name) === calKey(w.name))).map((w) => w.name);
  const events = [], errors = [];
  await Promise.all(cals.map(async (c) => {
    const meta = { name: c.name, people: wanted.get(calKey(c.name)).people };
    try {
      for (const t of await calendarObjects(env, c.url, from, to)) events.push(...expandICS(t, meta, from, to));
    } catch (e) { errors.push(c.name + ': ' + e.message); }
  }));
  events.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return { updated: now.toISOString(), from: from.toISOString(), to: to.toISOString(), events, missing, errors };
}

async function events(env, ctx) {
  const cached = await env.DATA.get('events', 'json');
  if (cached && Date.now() - Date.parse(cached.updated) < EVENTS_TTL * 1000) return json(cached);
  try {
    const fresh = await fetchEvents(env);
    if (!fresh.errors.length) ctx.waitUntil(env.DATA.put('events', JSON.stringify(fresh)));
    return json(fresh);
  } catch (e) {
    if (cached) return json({ ...cached, stale: true, errors: [e.message] });
    return json({ error: e.message }, 502);
  }
}

async function pushReminders(req, env) {
  let body;
  try { body = await req.json(); } catch { return json({ error: 'body must be JSON' }, 400); }
  const out = parseReminders(body);
  if (!out) return json({ error: 'expected {"List name": "item\\nitem"} or {"lists": {"List name": [...]}}' }, 400);
  const { ack, ...stored } = out;
  await env.DATA.put('reminders', JSON.stringify(stored));
  const ha = await forwardToHA(env, out.lists, fetch, ack);
  return json({ ok: true, ha, ack, counts: Object.fromEntries(Object.entries(out.lists).map(([k, v]) => [k, v.length])) });
}

// HA posts its ledger here (WALK_KEY, the key it already holds as secret frame_walk_auth); the
// Shortcut reads it with PUSH_TOKEN.
async function reminderOps(req, env) {
  const bearer = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (req.method === 'GET') {
    if (!canPush(req, env)) return json({ error: 'unauthorized' }, 401);
    return json(opsForPhone(await env.DATA.get('reminder-ops', 'json')));
  }
  if (req.method !== 'POST') return json({ error: 'not found' }, 404);
  if (!canPush(req, env) && !same(bearer, await walkKey(env, 'WALK_KEY'))) return json({ error: 'unauthorized' }, 401);
  let body;
  try { body = await req.json(); } catch { return json({ error: 'body must be JSON' }, 400); }
  const out = cleanOps(body);
  if (!out) return json({ error: 'expected {"seq": n, "ops": [...]}' }, 400);
  await env.DATA.put('reminder-ops', JSON.stringify(out));
  return json({ ok: true, seq: out.seq, count: out.ops.length });
}

// PHOTO_ALBUM: one or more shared album links, separated by spaces, commas or new lines.
// Each photo with a location gets a place name from the geo:* KV cache. Spots not named yet are
// geocoded after the response (ctx.waitUntil), at most GEO_MAX_LOOKUPS per refresh, and the cached
// list is rewritten with the new names; the next /photos returns them.
// Subrequests per refresh (Cloudflare's free plan allows 50): a CloudKit album is 1 resolve + 1 query
// page per ~100 photos (2 today; ≤6 at its 500-photo cap), an old sharedstreams one ≤2 + 1 per 25
// photos (≤22). Plus ≤15 geocodes: ≤37 for one album.
async function albumData(env, force, ctx) {
  const cached = await env.DATA.get('photos', 'json');
  if (!force && cached && Date.now() - Date.parse(cached.updated) < PHOTOS_TTL * 1000) return cached;
  const links = String(env.PHOTO_ALBUM || '').split(/[\s,]+/).filter(Boolean);
  if (!links.length) return { updated: new Date().toISOString(), photos: [] };
  try {
    const seen = new Set(), photos = [];
    for (const link of links) {
      for (const p of (await readAlbum(link)).photos) if (!seen.has(p.id)) { seen.add(p.id); photos.push(p); }
    }
    const { missing } = await attachPlaces(env.DATA, photos);
    const out = { updated: new Date().toISOString(), photos };
    await env.DATA.put('photos', JSON.stringify(out));
    if (missing && ctx) ctx.waitUntil(fillPlaces(env));
    return out;
  } catch (e) {
    if (cached) return { ...cached, stale: true };
    throw e;
  }
}

async function fillPlaces(env) {
  try {
    const d = await env.DATA.get('photos', 'json');
    if (!d) return;
    const { added } = await attachPlaces(env.DATA, d.photos, { lookups: GEO_MAX_LOOKUPS });
    if (!added) return;
    // Another refresh may have stored a newer list meanwhile: name that one instead.
    const now = await env.DATA.get('photos', 'json');
    const latest = now && now.updated !== d.updated ? now : d;
    if (latest !== d) await attachPlaces(env.DATA, latest.photos);
    await env.DATA.put('photos', JSON.stringify(latest));
  } catch (e) {
    console.warn('photo places:', e.message);
  }
}

async function photoList(env, ctx) {
  const d = await albumData(env, false, ctx);
  return json({ updated: d.updated, stale: !!d.stale, photos: d.photos.map(({ url, lat, lon, ...p }) => ({ ...p, place: p.place || '' })) });
}

async function photoImage(url, env, ctx) {
  const id = url.searchParams.get('id'), size = url.searchParams.get('s') === 's' ? 's' : 'l';
  for (const force of [false, true]) {
    const p = (await albumData(env, force, ctx)).photos.find((x) => x.id === id);
    if (!p) return json({ error: 'no such photo' }, 404);
    const r = await fetch(p.url[size] || p.url.l);
    if (r.ok) {
      return new Response(r.body, {
        headers: { ...CORS, 'Content-Type': r.headers.get('Content-Type') || 'image/jpeg', 'Cache-Control': 'public, max-age=2592000, immutable' },
      });
    }
    // Signed URL expired: refresh the album once and retry.
  }
  return json({ error: 'image unavailable' }, 502);
}

// Home-screen icons hold nothing private, and iOS fetches them without the page's cookie.
const PUBLIC_ASSETS = ['/apple-touch-icon.png', '/icon-192.png', '/icon-512.png'];

// The built dashboard bakes in READ_KEY, so it is only served to the frame and the household's phones.
async function dashboard(req, url, env) {
  if (PUBLIC_ASSETS.includes(url.pathname)) return env.ASSETS.fetch(new Request(new URL(url.pathname, url), req));
  const viaQuery = same(url.searchParams.get('key') || '', env.READ_KEY);
  if (!viaQuery && !same(cookieKey(req), env.READ_KEY)) {
    return new Response('Not authorised', { status: 401, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
  }
  const assetUrl = new URL(url);
  assetUrl.search = '';
  const res = await env.ASSETS.fetch(new Request(assetUrl, req));
  // An app installed on a phone home screen (../../IPHONE.md) keeps its own cookies, apart from the
  // browser's, so it starts from /?key=… and sets the cookie itself on every launch.
  if (url.pathname === '/manifest.webmanifest' && res.ok) {
    const m = await res.json();
    m.id = '/';
    m.start_url = '/?key=' + encodeURIComponent(env.READ_KEY);
    return new Response(JSON.stringify(m), { headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' } });
  }
  if (!viaQuery) return res;
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', 'no-store');
  out.headers.append('Set-Cookie', `frame_key=${encodeURIComponent(env.READ_KEY)}; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax`);
  return out;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (req.method === 'POST' && url.pathname === '/reminders') {
      return canPush(req, env) ? pushReminders(req, env) : json({ error: 'unauthorized' }, 401);
    }
    if (url.pathname === '/reminders/ops') return reminderOps(req, env);
    if (url.pathname === '/owntracks' && req.method === 'POST') {
      try { return await owntracksPost(req, env, ctx, same); } catch (e) { return json({ error: e.message }, 500); }
    }
    const otSetup = /^\/owntracks\/setup\/([a-z0-9_-]{1,32})$/.exec(url.pathname);
    if (otSetup && req.method === 'GET') return canRead(req, url, env) ? setupPage(req, url, env, otSetup[1]) : json({ error: 'unauthorized' }, 401);
    if (url.pathname === '/walk' || url.pathname.startsWith('/walks')) {
      try {
        // HA's own route, kept for re-saving it when late OwnTracks fixes arrive (owntracks.js).
        const haRoute = req.method === 'PUT' && /^\/walks\/[A-Za-z0-9_-]{6,64}\/route$/.test(url.pathname) ? await req.clone().text() : null;
        const r = await walkRoute(req, url, env, ctx, await walkAccess(req, env, same));
        if (req.method !== 'GET' && !(r instanceof Response) && r.status < 300) {
          if (haRoute != null) ctx.waitUntil(keepHaRoute(env, url.pathname.split('/')[2], haRoute).catch(() => {}));
          else if (!url.pathname.startsWith('/walks/plan')) await forgetWalks(env).catch(() => {});
        }
        if (r instanceof Response) { for (const [k, v] of Object.entries(CORS)) r.headers.set(k, v); return r; }
        return r.body === null ? new Response(null, { status: r.status, headers: CORS }) : json(r.body, r.status);
      } catch (e) {
        return json({ error: e.message }, 500);
      }
    }
    if (url.pathname === '/meals' || url.pathname.startsWith('/meals/')) {
      try {
        const r = await mealRoute(req, url, env, ctx, await walkAccess(req, env, same));
        return json(r.body, r.status);
      } catch (e) {
        return json({ error: e.message }, 500);
      }
    }
    if (url.pathname === '/dog' || url.pathname.startsWith('/dog/food')) {
      const r = await dogRoute(req, url, env, await walkAccess(req, env, same));
      return json(r.body, r.status);
    }
    if (url.pathname === '/funfact' || url.pathname === '/funfact/facts') {
      const r = await funFactRoute(req, url, env, await walkAccess(req, env, same));
      return json(r.body, r.status);
    }
    if (url.pathname === '/copilot' || url.pathname.startsWith('/copilot/')) {
      const bearer = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      try {
        const r = await copilotRoute(req, url, env, { read: canRead(req, url, env), push: same(bearer, await walkKey(env, 'COPILOT_KEY')) });
        return json(r.body, r.status);
      } catch (e) {
        return json({ error: e.message }, 500);
      }
    }
    if (url.pathname === '/trips' || url.pathname.startsWith('/trips/')) {
      const keyOk = same(req.headers.get('X-Frame-Key') || url.searchParams.get('key') || '', env.READ_KEY) || same(cookieKey(req), env.READ_KEY);
      if (url.pathname.startsWith('/trips/api/')) {
        const bearer = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
        const r = await tripsApi(req, url, env, { read: keyOk, push: same(bearer, await walkKey(env, 'TRIPS_KEY')) });
        return json(r.body, r.status);
      }
      if (req.method !== 'GET') return json({ error: 'not found' }, 404);
      if (!keyOk) return new Response('Not authorised', { status: 401, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
      if (url.pathname === '/trips') return Response.redirect(new URL('/trips/' + url.search, url).toString(), 302);
      const res = await tripsAsset(url, env);
      if (!same(url.searchParams.get('key') || '', env.READ_KEY)) return res;
      // Opened straight from a link with ?key=: sign the browser in, as the dashboard does.
      const signed = new Response(res.body, res);
      signed.headers.set('Cache-Control', 'no-store');
      signed.headers.append('Set-Cookie', `frame_key=${encodeURIComponent(env.READ_KEY)}; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax`);
      return signed;
    }
    if (url.pathname.startsWith('/missions/api/')) {
      const keyOk = canRead(req, url, env) || same(cookieKey(req), env.READ_KEY);
      return missionsRoute(req, url, env, keyOk, CORS);
    }
    if (url.pathname.startsWith('/agent/')) {
      const r = await agentCalRoute(req, url, env, ctx, await agentCalAccess(req, env, same));
      if (r) return json(r.body, r.status);
    }
    if (req.method !== 'GET') return json({ error: 'not found' }, 404);
    if (!['/events', '/calendars', '/reminders', '/photos', '/photo', '/tile', '/recipes'].includes(url.pathname)) return dashboard(req, url, env);
    if (!canRead(req, url, env)) return json({ error: 'unauthorized' }, 401);
    try {
      if (url.pathname === '/events') return await events(env, ctx);
      if (url.pathname === '/photos') return await photoList(env, ctx);
      if (url.pathname === '/photo') return await photoImage(url, env, ctx);
      if (url.pathname === '/tile') return await mapTile(url, ctx);
      if (url.pathname === '/recipes') { const r = await recipesRoute(url, env, ctx); return json(r.body, r.status); }
      if (url.pathname === '/calendars') return json((await listCalendars(env)).map((c) => ({ name: c.name, shared: c.shared })));
      return json((await env.DATA.get('reminders', 'json')) || { updated: null, lists: {} });
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  },
};
