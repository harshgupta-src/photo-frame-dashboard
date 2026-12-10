import { test } from 'node:test';
import assert from 'node:assert/strict';
import { funFactRoute, MAX_FACT } from '../src/funfact.js';

const NOW = Date.parse('2026-12-10T23:30:00Z'); // 6:30 PM Eastern: still Dec 10 at home

function kv() {
  const m = new Map();
  return { get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, v); } };
}
const route = (env, access = { read: true, write: true }) => (method, body, now = NOW) =>
  funFactRoute(new Request('https://x/funfact', { method, body: body && JSON.stringify(body) }), new URL('https://x/funfact'), env, access, now);

test('stores one fact per home date, newest first, and cleans the agent text', async () => {
  const call = route({ DATA: kv() });
  assert.deepEqual((await call('GET')).body, { fact: null, history: [] });
  const put = await call('PUT', { emoji: '🐾', kicker: 'Maya', fact: '  Maya turns\n7 months old on Dec 17.  ' });
  assert.equal(put.status, 200);
  assert.deepEqual([put.body.fact.date, put.body.fact.fact], ['2026-12-10', 'Maya turns 7 months old on Dec 17.']);
  // A rerun the same day replaces that day's fact; another date is added.
  await call('PUT', { fact: 'Cape Town is 12,800 km from Toronto.' });
  await call('PUT', { fact: 'Honey never spoils, archaeologists say.', date: '2026-12-09' });
  const got = (await call('GET')).body;
  assert.equal(got.fact.fact, 'Cape Town is 12,800 km from Toronto.');
  assert.deepEqual(got.history.map((h) => h.date), ['2026-12-10', '2026-12-09']);
});

test('rejects missing, short or overlong facts and readers without the key', async () => {
  const env = { DATA: kv() }, call = route(env);
  assert.equal((await call('PUT', { emoji: '🎉' })).status, 422);
  assert.equal((await call('PUT', { fact: 'x'.repeat(MAX_FACT + 1) })).status, 422);
  assert.equal((await route(env, { read: false, write: false })('GET')).status, 401);
});

test('milestones: the Worker does the date math and flags round numbers', async () => {
  const { milestone } = await import('../src/funfact.js');
  const wed = milestone('Married', '2026-05-22', '2026-12-10');
  assert.equal(wed.days, 202);
  assert.match(wed.text, /202 days ago = 28 weeks 6 days = 6 months 18 days\./);
  assert.match(wed.text, /Coming up: 7 months on Dec 22, 2026 \(in 12 days\)/);
  assert.equal(wed.today, false);
  const m6 = milestone('Moved', '2026-06-05', '2026-12-05');
  assert.match(m6.text, /TODAY: exactly 6 months today/);
  assert.ok(m6.today);
  assert.match(milestone('Married', '2026-05-22', '2026-12-01').text, /day 200 on Dec 8, 2026 \(in 7 days\)/);
  assert.match(milestone('Born', '2025-12-10', '2026-12-10').text, /exactly 1 year today \(the 1st anniversary\)/);
  // A day the month doesn't have: Jan 31 + 1 month is Feb 28.
  assert.match(milestone('X', '2026-01-31', '2026-02-28').text, /exactly 1 month today/);
  assert.match(milestone('Trip', '2027-01-19', '2026-12-10').text, /in 40 days/);
  assert.equal(milestone('Bad', 'June', '2026-12-10'), null);
  // Long ago: no month counts, 1,000-day marks.
  const born = milestone('Born', '1998-04-16', '2026-12-10').text;
  assert.doesNotMatch(born, /months on/);
  assert.match(born, /10,465 days ago/);
  assert.match(milestone('Born', '1998-04-16', '2025-08-25').text, /day 10,000 on Sep 1, 2025 \(in 7 days\)/);
});
