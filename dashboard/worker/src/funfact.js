// The daily fun fact on the Today screen's tile (../../js/funfact.js, views/home.js).
//
// Every morning Home Assistant (../../ha/fun-fact.yaml) reads the household's vault notes and the
// coming fortnight's calendar, asks the HA Copilot Agent for one short, true fun fact about the
// household's life (anniversaries, the dog, places, family, or a real-world fact tied to them), and
// stores it here. The recent facts go back into the prompt so the agent doesn't repeat itself.
//
// The agent is bad at date arithmetic, so the Worker does it: GET /funfact/facts counts the days,
// weeks and months since each date in secret FUN_DATES ({"Harsh and Ambuja got married": "2026-05-22"}),
// flags the round ones (today and the next two weeks), and adds the dog's counters from Lifelog (days
// since her last <dog>_accident, walks and km logged) and the titles of the past week's Copilot
// sessions (copilot.js), so a fact can nod to what Harsh has been building or asking about.
//
// GET /funfact         { fact, history }   (READ_KEY or WALK_KEY, like the walk routes)
// GET /funfact/facts   { today, milestones: [{label, date, text, today}], dog, history }
// PUT /funfact   { fact, emoji?, kicker?, topic?, date? }  → { fact }  (one fact per date; a new one
//                for the same date replaces it)

import { localISO } from './ics.js';
import { Lifelog } from './walkstore.js';
import { dogPrefix } from './dogapi.js';

const KEY = 'fun-fact';
const KEEP = 60;
export const MAX_FACT = 240;

// Text from the agent: one line, no control characters, at most n characters.
function line(v, n) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

// → a stored fact, or { error }.
export function cleanFact(b, now = Date.now()) {
  if (!b || typeof b !== 'object') return { error: 'expected a JSON object' };
  const fact = line(b.fact, MAX_FACT + 1);
  if (fact.length < 12) return { error: 'fact is missing or too short' };
  if (fact.length > MAX_FACT) return { error: `fact is over ${MAX_FACT} characters` };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : localISO(now).slice(0, 10);
  return {
    date,
    fact,
    emoji: line(b.emoji, 8),
    kicker: line(b.kicker, 40),
    topic: line(b.topic, 30),
    source: line(b.source, 30) || null,
    at: new Date(now).toISOString(),
  };
}

// ---------------------------------------------------------------- milestones (pure date math)
const DAY = 864e5;
const utc = (iso) => Date.parse(iso + 'T00:00:00Z');
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const plural = (n, w) => n.toLocaleString('en-US') + ' ' + w + (n === 1 ? '' : 's');
const fmt = (iso) => new Date(utc(iso)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
// `from` plus n calendar months; a day the month doesn't have becomes its last day (Jan 31 + 1 → Feb 28).
function addMonths(from, n) {
  const [y, m, d] = from.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return isoOf(Date.UTC(y, m - 1 + n, Math.min(d, last)));
}
function monthsBetween(from, to) {
  let n = 0;
  while (addMonths(from, n + 1) <= to) n++;
  return n;
}
const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || 'th');

// One anchor date → { label, date, days, text, today } or null for a bad date. Past dates count up;
// future ones count down.
export function milestone(label, date, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  const days = Math.round((utc(today) - utc(date)) / DAY);
  if (days < 0) return { label, date, days, today: false, text: `${label}: ${fmt(date)}, in ${plural(-days, 'day')}.` };
  const months = monthsBetween(date, today), rest = Math.round((utc(today) - utc(addMonths(date, months))) / DAY);
  const years = Math.floor(months / 12);
  const parts = [`${plural(days, 'day')} ago`, `${plural(Math.floor(days / 7), 'week')}${days % 7 ? ' ' + plural(days % 7, 'day') : ''}`,
    `${years ? plural(years, 'year') + ' ' : ''}${plural(months % 12, 'month')}${rest ? ' ' + plural(rest, 'day') : ''}`];
  // Month counts only matter for the first two years; after that, anniversaries and every 1,000 days.
  const monthly = (m) => m % 12 === 0 || m < 24, step = days < 1000 ? 100 : 1000;
  const now = [], soon = [];
  if (days > 0 && rest === 0 && monthly(months)) now.push(months % 12 === 0 ? `exactly ${plural(years, 'year')} today (the ${ordinal(years)} anniversary)` : `exactly ${plural(months, 'month')} today`);
  if (days > 0 && days % step === 0) now.push(`day ${days.toLocaleString('en-US')} today`);
  if (days > 0 && days < 1000 && days % 7 === 0 && (days / 7) % 10 === 0) now.push(`exactly ${days / 7} weeks today`);
  for (let k = 1; k <= 14; k++) {
    const d = days + k, on = isoOf(utc(today) + k * DAY);
    const m = monthsBetween(date, on);
    if (addMonths(date, m) === on && monthly(m)) {
      soon.push(m % 12 === 0 ? `${ordinal(m / 12)} anniversary on ${fmt(on)} (in ${plural(k, 'day')})` : `${plural(m, 'month')} on ${fmt(on)} (in ${plural(k, 'day')})`);
    }
    if (d % step === 0) soon.push(`day ${d.toLocaleString('en-US')} on ${fmt(on)} (in ${plural(k, 'day')})`);
  }
  return { label, date, days, today: now.length > 0,
    text: `${label}: ${fmt(date)}, ${parts.join(' = ')}.` + (now.length ? ' TODAY: ' + now.join('; ') + '.' : '') + (soon.length ? ' Coming up: ' + soon.join('; ') + '.' : '') };
}

export function milestones(anchors, today) {
  return Object.entries(anchors || {}).map(([label, date]) => milestone(String(label).slice(0, 80), date, today)).filter(Boolean);
}

function anchorsOf(env) {
  try { return typeof env.FUN_DATES === 'string' ? JSON.parse(env.FUN_DATES) : env.FUN_DATES || {}; } catch { return {}; }
}

// The dog's counters from Lifelog. Any failure leaves them out; the fact still gets written.
async function dogCounters(env, today) {
  if (!env.LIFELOG_URL) return null;
  const p = dogPrefix(env), ll = new Lifelog(env), name = env.DOG_NAME || p.charAt(0).toUpperCase() + p.slice(1);
  const list = async (type, limit) => (await ll.req('GET', '/events?' + new URLSearchParams({ type, limit: String(limit) }))) || [];
  try {
    const [accidents, walks, routes] = await Promise.all([list(p + '_accident', 50), list(p + '_walk', 5000), list(p + '_walk_route', 5000)]);
    const last = accidents.map((e) => e.started_at).sort().pop();
    const km = routes.reduce((s, e) => s + (+(e.data || {}).snapped_m || +(e.data || {}).distance_m || 0), 0) / 1000;
    const out = { walks: walks.length, km: Math.round(km * 10) / 10, accidents: accidents.length, lastAccident: last ? localISO(Date.parse(last)).slice(0, 10) : null };
    out.lines = [`${name} has ${plural(out.walks, 'walk')} logged (about ${out.km} km with GPS routes) since walk logging started.`];
    if (out.lastAccident) out.lines.push(milestone(`${name}'s last accident in the house`, out.lastAccident, today).text);
    return out;
  } catch (e) {
    return { error: e.message, lines: [] };
  }
}

// Titles of Harsh's own Copilot sessions (not HA's automations) updated in the last `days` days.
export async function recentAgentTopics(env, now, days = 7) {
  const d = await env.DATA.get('copilot:src:mac', 'json');
  const since = new Date(now - days * DAY).toISOString(), seen = new Set();
  return ((d && d.sessions) || []).filter((x) => (x.updatedAt || '') >= since && x.origin !== 'ha')
    .sort((a, b) => ((a.updatedAt || '') < (b.updatedAt || '') ? 1 : -1))
    .map((x) => line(x.title, 120)).filter((t) => t && t !== 'Untitled session' && !seen.has(t) && seen.add(t)).slice(0, 25);
}

async function load(env) {
  const st = await env.DATA.get(KEY, 'json');
  return st && Array.isArray(st.history) ? st : { history: [] };
}

// → { status, body }
export async function funFactRoute(req, url, env, access, now = Date.now()) {
  if (url.pathname !== '/funfact' && url.pathname !== '/funfact/facts') return { status: 404, body: { error: 'not found' } };
  if (!access.read) return { status: 401, body: { error: 'unauthorized' } };
  const st = await load(env);
  if (url.pathname === '/funfact/facts') {
    if (req.method !== 'GET') return { status: 404, body: { error: 'not found' } };
    const today = localISO(now).slice(0, 10);
    return { status: 200, body: { today, milestones: milestones(anchorsOf(env), today), dog: await dogCounters(env, today),
      agents: await recentAgentTopics(env, now).catch(() => []), history: st.history.slice(-30).reverse() } };
  }
  if (req.method === 'GET') {
    return { status: 200, body: { fact: st.history[st.history.length - 1] || null, history: st.history.slice(-30).reverse() } };
  }
  if (req.method !== 'PUT') return { status: 404, body: { error: 'not found' } };
  if (!access.write) return { status: 401, body: { error: 'unauthorized' } };
  let b;
  try { b = JSON.parse((await req.text()) || '{}'); } catch { return { status: 400, body: { error: 'bad JSON' } }; }
  const f = cleanFact(b, now);
  if (f.error) return { status: 422, body: f };
  st.history = st.history.filter((h) => h.date !== f.date).concat(f)
    .sort((a, c) => (a.date < c.date ? -1 : a.date > c.date ? 1 : 0)).slice(-KEEP);
  await env.DATA.put(KEY, JSON.stringify(st));
  return { status: 200, body: { fact: f } };
}
