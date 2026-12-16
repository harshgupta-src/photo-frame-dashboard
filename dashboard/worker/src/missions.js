// Missions: the phones' Missions tab (../../MISSIONS.md) talks to Life OS, the missions + concierge service
// that runs next to this Worker on the VM (harshgupta-src/life-os, 127.0.0.1:8792). This is a thin proxy:
//   GET  /missions/api/me                who the signed-in person is
//   POST /missions/api/tools/<name>      a missions tool (overview, save, check, triage, focus…)
//   GET|POST|DELETE /missions/api/chat   the concierge conversation; POST streams server-sent events
// Callers need the dashboard key (X-Frame-Key or the frame_key cookie) AND their own Home Assistant access
// token (X-HA-Token, from the HA sign-in on the phone). Life OS checks that token with HA to learn who is
// asking, so each person only sees their own and joint missions. The Worker adds LIFE_OS_KEY, which Life
// OS requires, so Life OS can't be called around the Worker.
// Secrets: LIFE_OS_URL (http://127.0.0.1:8792 on the VM), LIFE_OS_KEY (Life OS's serviceKey).
const PATHS = /^\/api\/(me|chat|tools\/[a-z_]{1,64})$/;
const METHODS = { me: ['GET'], chat: ['GET', 'POST', 'DELETE'], tools: ['POST'] };

export async function missionsRoute(req, url, env, keyOk, cors = {}) {
  const fail = (status, error) => new Response(JSON.stringify({ error }), {
    status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
  if (!keyOk) return fail(401, 'unauthorized');
  if (!env.LIFE_OS_URL || !env.LIFE_OS_KEY) return fail(503, 'Missions isn\u2019t set up (LIFE_OS_URL, LIFE_OS_KEY)');
  const sub = url.pathname.slice('/missions'.length);
  const m = PATHS.exec(sub);
  if (!m || !METHODS[m[1].split('/')[0]].includes(req.method)) return fail(404, 'not found');
  const ha = req.headers.get('X-HA-Token') || '';
  if (!ha) return fail(401, 'sign in to Home Assistant first');
  let r;
  try {
    r = await fetch(env.LIFE_OS_URL.replace(/\/+$/, '') + sub, {
      method: req.method,
      headers: { 'X-Life-Key': env.LIFE_OS_KEY, 'X-HA-Token': ha, 'Content-Type': 'application/json' },
      body: req.method === 'POST' ? await req.text() : undefined,
    });
  } catch (e) {
    return fail(502, 'Life OS is unreachable');
  }
  // Streamed straight through, so the concierge's answer appears as it's written.
  return new Response(r.body, {
    status: r.status,
    headers: { ...cors, 'Content-Type': r.headers.get('Content-Type') || 'application/json', 'Cache-Control': 'no-store' },
  });
}
