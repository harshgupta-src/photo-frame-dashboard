// Missions: life goals broken into deliverables, tasks and habits, and the concierge that plans across them
// (MISSIONS.md). The data and the concierge live in Life OS on the VM; this tab reaches it through the
// Worker's /missions/api proxy with the dashboard key plus the person's own Home Assistant sign-in, which is
// how Life OS knows whose missions to show. Only on phones, iPads and browsers: the frame (window.HomeHQ)
// never shows the tab.
//   Today     today's focus (or suggestions), check things off, habits this week
//   Missions  one card per mission (season, outcome, floor, progress); tap for every item in it
//   Inbox     proposals from the concierge and the background agents: accept or dismiss
//   Concierge chat, streamed. On an iPad in landscape it sits next to the other panes.
(function () {
  'use strict';
  if (window.HomeHQ) {
    var tab = document.querySelector('.rail-item[data-go="missions"]');
    if (tab) tab.remove();
    return;
  }
  var API = import.meta.env.VITE_FRAME_API, KEY = import.meta.env.VITE_FRAME_KEY, esc = App.esc;
  var S = { me: null, ov: null, chat: null, error: null, loading: false, sending: false, updated: 0 };
  var V = { el: null, pane: 'today', draft: '' };
  var SEASON = { primary: 'Primary', maintenance: 'Maintenance', paused: 'Paused' };
  var KIND = { deliverable: 'Deliverable', task: 'Task', habit: 'Habit' };

  function web() { return App.ha && App.ha.web; }
  function signedIn() { return !!(web() && web().signedIn); }
  function ready() { return !!(API && KEY && signedIn()); }
  function split() { return !App.phone && !App.portrait; }

  // ---------------------------------------------------------------- server
  function request(method, path, body) {
    return web().token().then(function (t) {
      return fetch(API + '/missions/api/' + path, {
        method: method, cache: 'no-store',
        headers: { 'X-Frame-Key': KEY, 'X-HA-Token': t, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    });
  }
  function api(method, path, body) {
    return request(method, path, body).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j; });
    });
  }
  function tool(name, args) { return api('POST', 'tools/' + name, args || {}); }

  function load() {
    if (!ready() || S.loading) return Promise.resolve();
    S.loading = true;
    var first = !S.me;
    return Promise.all([first ? api('GET', 'me') : Promise.resolve(S.me), tool('missions_overview'), S.chat ? null : api('GET', 'chat')])
      .then(function (r) {
        S.me = r[0]; S.ov = r[1]; if (r[2]) S.chat = r[2].messages; S.error = null; S.updated = Date.now();
      })
      .catch(function (e) { S.error = e.message; })
      .then(function () {
        S.loading = false;
        if (!App.onScreen('missions')) { if (App.views.missions._built) App.views.missions._dirty = true; return; }
        if (first || !V.el.querySelector('.missions')) render(); else { renderPane(); renderTabs(); }
      });
  }
  var soon = null;
  function refreshSoon() { clearTimeout(soon); soon = setTimeout(load, 300); }
  function act(p, okMsg) {
    return p.then(function (r) { if (okMsg) App.toast(okMsg, { icon: 'check' }); refreshSoon(); return r; })
      .catch(function (e) { App.toast(esc(e.message), { tone: 'error', icon: 'bolt' }); refreshSoon(); throw e; });
  }

  // ---------------------------------------------------------------- bits
  function dateLabel(d) {
    var x = new Date(d + 'T12:00:00');
    return isNaN(x) ? d : App.fmt.monthShort(x) + ' ' + x.getDate();
  }
  function sub(it) {
    var bits = [];
    if (it.mission) bits.push(esc(it.mission));
    if (it.deliverable) bits.push(esc(it.deliverable));
    if (it.kind === 'habit') bits.push(it.this_week + ' of ' + it.target_per_week + ' this week');
    if (it.effort_min) bits.push(it.effort_min < 60 ? it.effort_min + ' min' : Math.round(it.effort_min / 6) / 10 + ' h');
    if (it.due) bits.push((it.due < S.ov.date ? '<b class="ms-late">due ' : 'due ') + dateLabel(it.due) + (it.due < S.ov.date ? '</b>' : ''));
    return bits.join(' · ');
  }
  function doneNow(it) { return it.kind === 'habit' ? !!it.done_today : !!it.done || it.status === 'done'; }
  function itemRow(it, opts) {
    opts = opts || {};
    var d = doneNow(it);
    return '<div class="ms-item' + (d ? ' is-done' : '') + '" data-item="' + esc(it.id) + '" data-kind="' + it.kind + '" data-done="' + (d ? 1 : 0) + '">' +
      '<button class="ms-check" data-check aria-label="' + (d ? 'Not done' : 'Done') + '">' + App.icon('check', 18) + '</button>' +
      '<div class="ms-item-t"><b>' + esc(it.title) + '</b>' + (opts.sub !== false ? '<span class="ms-sub">' + (opts.subHtml || sub(it)) + '</span>' : '') + '</div>' +
      (opts.drop ? '<button class="ms-drop" data-drop aria-label="Drop">' + App.icon('x', 16) + '</button>' : '') + '</div>';
  }
  function tools2words(name) {
    if (/^calendar_/.test(name)) return 'Checking your calendar';
    if (/^lifelog_/.test(name)) return 'Looking at Lifelog';
    if (/^vault_/.test(name)) return 'Reading your notes';
    if (name === 'missions_set_focus') return 'Setting today\u2019s focus';
    if (name === 'missions_save_plan') return 'Saving the week\u2019s plan';
    if (name === 'missions_propose') return 'Adding ideas to your inbox';
    if (/^missions_(overview|get|week)$/.test(name)) return 'Looking at your missions';
    return 'Updating your missions';
  }
  // The concierge writes short markdown: paragraphs, - and 1. lists, **bold**, _italic_, `code`.
  function inline(s) {
    return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])[_*]([^_*\n]+)[_*](?=[\s).,;:!?]|$)/g, '$1<i>$2</i>');
  }
  function md(text) {
    var out = [], list = null, para = [];
    function flush() {
      if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; }
      if (list) { out.push('</' + list + '>'); list = null; }
    }
    String(text || '').split('\n').forEach(function (line) {
      var li = line.match(/^\s*[-*\u2022]\s+(.*)$/), ol = line.match(/^\s*\d+[.)]\s+(.*)$/), h = line.match(/^#{1,4}\s+(.*)$/);
      if (li || ol) {
        if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; }
        var want = li ? 'ul' : 'ol';
        if (list !== want) { if (list) out.push('</' + list + '>'); out.push('<' + want + '>'); list = want; }
        out.push('<li>' + inline((li || ol)[1]) + '</li>');
      } else if (h) { flush(); out.push('<p><b>' + inline(h[1]) + '</b></p>'); }
      else if (!line.trim()) flush();
      else { if (list) { out.push('</' + list + '>'); list = null; } para.push(line); }
    });
    flush();
    return out.join('');
  }

  // ---------------------------------------------------------------- panes
  function paneToday() {
    var o = S.ov, f = o.focus, list = f ? f.items : o.suggested;
    var head = '<div class="ms-sec-h"><h2>' + (f ? 'Today\u2019s focus' : 'Suggested for today') + '</h2>' +
      (!f && list.length ? '<button class="ms-link" data-pin>Use these</button>' : '') + '</div>';
    var body = list.length ? '<div class="ms-list">' + list.map(function (it) { return itemRow(it); }).join('') + '</div>' +
      (f && f.note ? '<p class="ms-note">' + esc(f.note) + '</p>' : '')
      : '<div class="ms-empty"><p>' + (o.missions.length ? 'Nothing planned yet.' : 'No missions yet.') + '</p></div>';
    var habits = [];
    o.missions.forEach(function (m) { m.habits.forEach(function (h) { habits.push({ id: h.id, kind: 'habit', title: h.title, mission: m.title, this_week: h.this_week, target_per_week: h.target_per_week, done_today: h.done_today, behind: h.behind }); }); });
    var hab = habits.length ? '<div class="ms-sec-h"><h2>Habits this week</h2></div><div class="ms-list">' + habits.map(function (h) {
      return itemRow(h, { subHtml: esc(h.mission) + ' · ' + bar(h.this_week, h.target_per_week) + (h.behind ? ' <b class="ms-late">behind</b>' : '') });
    }).join('') + '</div>' : '';
    var plan = o.plan ? '<details class="ms-plan"><summary>This week\u2019s plan</summary><div class="ms-md">' + md(o.plan.summary) + '</div></details>' : '';
    var ask = '<div class="ms-asks">' + chip('What should I do today?') + (o.plan ? '' : chip('Plan my week')) + '</div>';
    return head + body + ask + hab + plan;
  }
  function bar(n, of) {
    var out = '<span class="ms-bar">';
    for (var i = 0; i < of; i++) out += '<i' + (i < n ? ' class="on"' : '') + '></i>';
    return out + '</span> ' + n + '/' + of;
  }
  function chip(text) { return '<button class="ms-ask" data-ask="' + esc(text) + '">' + esc(text) + '</button>'; }

  function missionCard(m) {
    var bits = [];
    if (m.deliverables.length) {
      var done = 0, total = 0;
      m.deliverables.forEach(function (d) { done += d.tasks_done; total += d.tasks_total; });
      bits.push(m.deliverables.length + (m.deliverables.length === 1 ? ' deliverable' : ' deliverables') + (total ? ' · ' + done + '/' + total + ' tasks' : ''));
    }
    if (m.open_tasks) bits.push(m.open_tasks + ' open ' + (m.open_tasks === 1 ? 'task' : 'tasks'));
    if (m.proposals) bits.push(m.proposals + ' in inbox');
    var habits = m.habits.map(function (h) { return '<span class="ms-hab">' + esc(h.title) + ' ' + bar(h.this_week, h.target_per_week) + '</span>'; }).join('');
    return '<button class="ms-card ms-card--' + m.season + '" data-mission="' + esc(m.id) + '">' +
      '<div class="ms-card-top"><b>' + esc(m.title) + '</b><span class="ms-tags">' + (m.owner === 'joint' ? '<span class="ms-tag">Joint</span>' : '') +
      '<span class="ms-tag ms-tag--' + m.season + '">' + SEASON[m.season] + '</span></span></div>' +
      '<p class="ms-outcome' + (m.outcome ? '' : ' is-missing') + '">' + (m.outcome ? esc(m.outcome) : 'No outcome yet') + '</p>' +
      (m.floor ? '<p class="ms-floor"><span>Floor</span> ' + esc(m.floor) + '</p>' : '') +
      (habits ? '<div class="ms-habs">' + habits + '</div>' : '') +
      (bits.length ? '<p class="ms-meta">' + bits.join(' · ') + '</p>' : '') +
      (m.overdue.length ? '<p class="ms-warn">' + m.overdue.length + ' overdue</p>' : '') +
      (m.stale ? '<p class="ms-warn">No progress for 2+ weeks</p>' : '') + '</button>';
  }
  function paneMissions() {
    var o = S.ov;
    return '<div class="ms-cards">' + o.missions.map(missionCard).join('') + '</div>' +
      '<div class="ms-asks">' + '<button class="ms-ask ms-ask--solid" data-newmission>' + App.icon('plus', 18) + ' New mission</button>' +
      (o.missions.some(function (m) { return !m.outcome && m.season !== 'paused'; }) ? chip('Help me set outcomes and floors') : '') + '</div>';
  }
  function paneInbox() {
    var l = S.ov.inbox;
    if (!l.length) return '<div class="ms-empty"><p>Nothing waiting.</p><p class="ms-sub">The concierge and your background agents put suggestions here for a yes or no.</p></div>';
    return '<div class="ms-list">' + l.map(function (it) {
      return '<div class="ms-prop" data-item="' + esc(it.id) + '"><div class="ms-item-t"><span class="ms-kind">' + KIND[it.kind] + ' · ' + esc(it.mission) + (it.deliverable ? ' · ' + esc(it.deliverable) : '') + '</span>' +
        '<b>' + esc(it.title) + '</b>' + (it.reason ? '<span class="ms-sub">' + esc(it.reason) + '</span>' : '') +
        '<span class="ms-from">From ' + esc(String(it.source || '').replace(/^agent:/, '')) + '</span></div>' +
        '<div class="ms-prop-b"><button class="ms-yes" data-triage="1">Add</button><button class="ms-no" data-triage="0">Dismiss</button></div></div>';
    }).join('') + '</div>';
  }

  // ---------------------------------------------------------------- concierge chat
  function chatHtml() {
    return '<div class="ms-chat-h"><div><b>Concierge</b><span class="ms-sub">Plans across all your missions</span></div>' +
      '<button class="ms-link" data-newchat>New chat</button></div>' +
      '<div class="ms-msgs"></div><div class="ms-sugs"></div>' +
      '<form class="ms-compose"><textarea rows="1" placeholder="Ask your concierge\u2026" enterkeyhint="send"></textarea>' +
      '<button class="ms-send" aria-label="Send">' + App.icon('right', 22) + '</button></form>';
  }
  function suggestions() {
    var o = S.ov, out = [];
    if (!o) return out;
    if (!(S.chat && S.chat.length)) out.push('What should I do today?');
    if (!o.plan) out.push('Plan my week');
    var missing = o.missions.filter(function (m) { return !m.outcome && m.season !== 'paused'; })[0];
    if (missing) out.push('Help me set an outcome for ' + missing.title);
    if (o.inbox.length) out.push('Go through my inbox with me');
    out.push('I have an hour free');
    // Mid-conversation the chips make way for the conversation.
    return out.slice(0, S.chat && S.chat.length ? 2 : 4);
  }
  function msgHtml(m) {
    if (m.role === 'user') return '<div class="ms-msg ms-msg--me">' + esc(m.content).replace(/\n/g, '<br>') + '</div>';
    var body = m.error ? '<p class="ms-err">' + esc(m.error) + '</p>' : m.content ? md(m.content) : '';
    return '<div class="ms-msg ms-msg--bot' + (m.live ? ' is-live' : '') + '">' + body +
      (m.live && m.status ? '<span class="ms-status">' + esc(m.status) + '\u2026</span>' : '') +
      (m.live && !m.content && !m.status ? '<span class="ms-typing"><i></i><i></i><i></i></span>' : '') + '</div>';
  }
  function renderMsgs(scroll) {
    var box = V.el && V.el.querySelector('.ms-msgs');
    if (!box) return;
    var l = S.chat || [];
    box.innerHTML = l.length ? l.map(msgHtml).join('') :
      '<div class="ms-hello"><p>Hi' + (S.me ? ' ' + esc(S.me.name) : '') + '. I keep all your missions moving without overloading you.</p>' +
      '<p class="ms-sub">Ask me to plan your week, pick today\u2019s focus, or break a mission down.</p></div>';
    var sg = V.el.querySelector('.ms-sugs');
    if (sg) sg.innerHTML = S.sending ? '' : suggestions().map(chip).join('');
    if (scroll !== false) scrollChat();
  }
  function scrollChat() {
    var box = V.el.querySelector('.ms-msgs');
    if (!box) return;
    if (App.phone) { var last = box.lastElementChild; if (last) last.scrollIntoView({ block: 'end' }); }
    else box.scrollTop = box.scrollHeight;
  }
  var paintQueued = false;
  function paintLive() {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(function () {
      paintQueued = false;
      var box = V.el && V.el.querySelector('.ms-msgs'), m = S.chat[S.chat.length - 1];
      if (!box || !box.lastElementChild || !m) return;
      box.lastElementChild.outerHTML = msgHtml(m);
      scrollChat();
    });
  }

  function send(text) {
    text = String(text || '').trim();
    if (!text || S.sending || !ready()) return;
    if (!split() && V.pane !== 'chat') { V.pane = 'chat'; render(); }
    S.chat = S.chat || [];
    S.chat.push({ role: 'user', content: text });
    var bot = { role: 'assistant', content: '', live: true, status: '' };
    S.chat.push(bot);
    S.sending = true;
    V.draft = '';
    var ta = V.el.querySelector('.ms-compose textarea');
    if (ta) { ta.value = ''; grow(ta); }
    renderMsgs();
    syncCompose();
    var changed = false;
    request('POST', 'chat', { message: text }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'HTTP ' + r.status); });
      var reader = r.body.getReader(), dec = new TextDecoder(), buf = '';
      function handle(chunk) {
        chunk.split('\n').forEach(function (line) {
          if (line.indexOf('data: ') !== 0) return;
          var e;
          try { e = JSON.parse(line.slice(6)); } catch (x) { return; }
          if (e.type === 'delta') { bot.content += e.text; bot.status = ''; paintLive(); }
          else if (e.type === 'message_end') { bot.content = bot.content.replace(/\s*$/, '') + '\n\n'; }
          else if (e.type === 'tool') { bot.status = tools2words(e.name); paintLive(); }
          else if (e.type === 'changed') { changed = true; refreshSoon(); }
          else if (e.type === 'done') { bot.content = e.reply; }
          else if (e.type === 'error') { bot.error = e.error; }
        });
      }
      function pump() {
        return reader.read().then(function (x) {
          if (x.done) { if (buf) handle(buf); return; }
          buf += dec.decode(x.value, { stream: true });
          var parts = buf.split('\n\n');
          buf = parts.pop();
          parts.forEach(handle);
          return pump();
        });
      }
      return pump();
    }).catch(function (e) {
      bot.error = /Failed to fetch|NetworkError|Load failed/i.test(e.message) ? 'Lost the connection. Your answer is saved; reopen the tab to see it.' : e.message;
    }).then(function () {
      bot.live = false;
      if (!bot.content.trim() && !bot.error) bot.error = 'No answer came back.';
      S.sending = false;
      renderMsgs();
      syncCompose();
      if (changed) refreshSoon();
    });
  }
  function syncCompose() {
    var b = V.el && V.el.querySelector('.ms-send');
    if (b) b.disabled = S.sending;
  }
  function grow(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; }

  // ---------------------------------------------------------------- mission sheet
  function openMission(id) {
    var close = App.sheet('<div class="sheet-pad ms-sheet"><p class="ms-sub">Loading\u2026</p></div>', { cls: 'sheet--wide ms-sheet-wrap', onMount: function (el) {
      el.addEventListener('click', function (e) { sheetClick(e, el, id); });
      el.addEventListener('submit', function (e) { e.preventDefault(); sheetSubmit(e, el, id); });
    } });
    drawMission(id);
    return close;
  }
  function drawMission(id) {
    return tool('missions_get', { mission_id: id }).then(function (m) {
      var el = document.querySelector('.ms-sheet');
      if (!el) return;
      var date = S.ov.date;
      var row = function (it) { it.mission = null; return itemRow(it, { drop: true, subHtml: sheetSub(it, date) }); };
      el.innerHTML = '<div class="label">' + (m.owner === 'joint' ? 'Joint mission' : 'Your mission') + '</div>' +
        '<h1 class="sheet-h serif">' + esc(m.title) + '</h1>' +
        '<div class="ms-seasons">' + Object.keys(SEASON).map(function (k) { return '<button class="ms-season' + (m.season === k ? ' is-on' : '') + '" data-season="' + k + '">' + SEASON[k] + '</button>'; }).join('') + '</div>' +
        '<form class="ms-fields" data-form="mission">' +
        '<label><span>Outcome</span><input name="outcome" value="' + esc(m.outcome) + '" placeholder="What does success look like in 6\u201312 months?"></label>' +
        '<label><span>Weekly floor</span><input name="floor" value="' + esc(m.floor) + '" placeholder="The minimum that keeps it alive, e.g. 3 workouts"></label>' +
        '<label><span>Why</span><input name="why" value="' + esc(m.why) + '" placeholder="Why it matters to you"></label>' +
        '<button class="ms-save" type="submit">Save</button></form>' +
        group('Deliverables', m.deliverables.map(function (d) {
          return '<div class="ms-deliv">' + row(d) + (d.tasks.length ? '<div class="ms-sublist">' + d.tasks.map(row).join('') + '</div>' : '') + '</div>';
        }).join('')) +
        group('Tasks', m.tasks.map(row).join('')) +
        group('Habits', m.habits.map(row).join('')) +
        '<form class="ms-add" data-form="add"><select name="kind"><option value="task">Task</option><option value="deliverable">Deliverable</option><option value="habit">Habit</option></select>' +
        (m.deliverables.length ? '<select name="parent"><option value="">No deliverable</option>' + m.deliverables.map(function (d) { return '<option value="' + esc(d.id) + '">' + esc(d.title) + '</option>'; }).join('') + '</select>' : '') +
        '<input name="title" placeholder="Add something concrete" autocomplete="off"><button class="ms-save" type="submit">Add</button></form>' +
        '<div class="ms-asks">' + '<button class="ms-ask" data-ask="Help me break down my ' + esc(m.title) + ' mission">Break it down with the concierge</button>' +
        (m.note_path ? '<span class="ms-sub ms-notep">Playbook: ' + esc(m.note_path.replace(/\.md$/, '')) + '</span>' : '') + '</div>';
    }).catch(function (e) {
      var el = document.querySelector('.ms-sheet');
      if (el) el.innerHTML = '<p class="ms-err">' + esc(e.message) + '</p>';
    });
  }
  function group(title, html) { return html ? '<div class="ms-sec-h"><h2>' + title + '</h2></div><div class="ms-list">' + html + '</div>' : ''; }
  function sheetSub(it, date) {
    var bits = [];
    if (it.kind === 'habit') bits.push(bar(it.this_week, it.target_per_week));
    if (it.status === 'proposed') bits.push('in your inbox');
    if (it.status === 'done' && it.kind !== 'habit') bits.push('done');
    if (it.effort_min) bits.push(it.effort_min + ' min');
    if (it.due) bits.push('due ' + dateLabel(it.due));
    if (it.assignee && S.me && it.assignee !== S.me.person) bits.push(esc((App.person(it.assignee) || {}).name || it.assignee));
    return bits.join(' · ');
  }
  function sheetClick(e, el, id) {
    var t = e.target, s = t.closest('[data-season]');
    if (s) { act(tool('missions_save_mission', { id: id, season: s.dataset.season })).then(function () { drawMission(id); }); return; }
    var ask = t.closest('[data-ask]');
    if (ask) { App.closeSheet(); send(ask.dataset.ask); return; }
    var row = t.closest('.ms-item');
    if (!row) return;
    if (t.closest('[data-check]')) { toggle(row).then(function () { drawMission(id); }); return; }
    if (t.closest('[data-drop]')) {
      act(tool('missions_save_item', { id: row.dataset.item, status: 'dropped' })).then(function () {
        drawMission(id);
        App.toast('Dropped', { undo: function () { act(tool('missions_save_item', { id: row.dataset.item, status: 'active' })).then(function () { drawMission(id); }); } });
      });
    }
  }
  // form.elements, not form.title: a form's own title property would shadow the field.
  function fv(f, name) { var x = f.elements.namedItem(name); return x ? String(x.value || '') : ''; }
  function sheetSubmit(e, el, id) {
    var f = e.target;
    if (f.dataset.form === 'mission') {
      act(tool('missions_save_mission', { id: id, outcome: fv(f, 'outcome'), floor: fv(f, 'floor'), why: fv(f, 'why') }), 'Saved');
    } else if (f.dataset.form === 'add') {
      var title = fv(f, 'title').trim();
      if (!title) return;
      var args = { mission_id: id, kind: fv(f, 'kind'), title: title };
      if (fv(f, 'parent') && args.kind === 'task') args.parent_id = fv(f, 'parent');
      act(tool('missions_save_item', args)).then(function () { drawMission(id); });
    }
  }
  function newMission() {
    App.sheet('<div class="sheet-pad ms-sheet"><div class="label">New mission</div><h1 class="sheet-h serif">A life goal</h1>' +
      '<form class="ms-fields" data-form="new"><label><span>Title</span><input name="title" placeholder="e.g. Learn French" autocomplete="off"></label>' +
      '<div class="ms-seasons"><label class="ms-season"><input type="radio" name="owner" value="me" checked> Just me</label><label class="ms-season"><input type="radio" name="owner" value="joint"> Joint</label></div>' +
      '<div class="ms-seasons"><label class="ms-season"><input type="radio" name="season" value="maintenance" checked> Maintenance</label><label class="ms-season"><input type="radio" name="season" value="paused"> Paused</label><label class="ms-season"><input type="radio" name="season" value="primary"> Primary</label></div>' +
      '<button class="ms-save" type="submit">Create</button></form></div>', { cls: 'ms-sheet-wrap', onMount: function (el, close) {
      el.addEventListener('submit', function (e) {
        e.preventDefault();
        var f = e.target, title = fv(f, 'title').trim();
        if (!title) return;
        act(tool('missions_save_mission', { title: title, owner: fv(f, 'owner'), season: fv(f, 'season') })).then(function (m) { close(); openMission(m.id); });
      });
    } });
  }

  // ---------------------------------------------------------------- render + events
  function toggle(row) {
    var done = row.dataset.done === '1', id = row.dataset.item;
    row.classList.toggle('is-done', !done);
    row.dataset.done = done ? '0' : '1';
    return act(tool(done ? 'missions_uncheck' : 'missions_check', { item_id: id })).then(function () {
      if (!done && row.dataset.kind !== 'habit') App.toast('Done \u2014 nice.', { icon: 'check', undo: function () { act(tool('missions_uncheck', { item_id: id })); } });
    });
  }
  function tabs() {
    var t = [['today', 'Today'], ['missions', 'Missions'], ['inbox', 'Inbox']];
    if (!split()) t.push(['chat', 'Concierge']);
    var n = S.ov ? S.ov.inbox.length : 0;
    return t.map(function (x) {
      return '<button class="' + (V.pane === x[0] ? 'is-on' : '') + '" data-pane="' + x[0] + '">' + x[1] + (x[0] === 'inbox' && n ? '<span class="num">' + n + '</span>' : '') + '</button>';
    }).join('');
  }
  function renderTabs() { var s = V.el.querySelector('.ms-tabs'); if (s) s.innerHTML = tabs(); }
  function renderPane() {
    var p = V.el.querySelector('.ms-main');
    if (!p || !S.ov) return;
    p.innerHTML = V.pane === 'missions' ? paneMissions() : V.pane === 'inbox' ? paneInbox() : paneToday();
    if (V.el.querySelector('.ms-sugs') && !S.sending) V.el.querySelector('.ms-sugs').innerHTML = suggestions().map(chip).join('');
  }
  function gate() {
    if (!API || !KEY) return '<div class="ms-gate"><h2 class="serif">Missions</h2><p>Missions needs the Home HQ server (VITE_FRAME_API).</p></div>';
    if (!web()) return '<div class="ms-gate"><h2 class="serif">Missions</h2><p>Open Home HQ on your phone or iPad to see your missions.</p></div>';
    if (!signedIn()) return '<div class="ms-gate"><h2 class="serif">Your missions</h2><p>Sign in to Home Assistant so Home HQ knows whose missions to show.</p>' +
      '<button class="btn btn--solid" data-signin>Sign in</button></div>';
    if (!S.ov) return '<div class="ms-gate">' + (S.error ? '<p class="ms-err">' + esc(S.error) + '</p><button class="btn" data-retry>Try again</button>' : '<p class="ms-sub">Loading\u2026</p>') + '</div>';
    return '';
  }
  function render() {
    if (!V.el) return;
    if (split() && V.pane === 'chat') V.pane = 'today';
    var g = gate();
    if (g) { V.el.innerHTML = '<div class="missions">' + g + '</div>'; return; }
    var chatOn = split() || V.pane === 'chat';
    V.el.innerHTML = '<div class="missions' + (split() ? ' is-split' : '') + (V.pane === 'chat' ? ' is-chat' : '') + '">' +
      '<header class="ms-top"><div><div class="label">' + esc(S.ov.weekday) + ' · ' + esc(S.ov.name) + '</div><h1 class="serif">Missions</h1></div>' +
      '<div class="seg ms-tabs">' + tabs() + '</div></header>' +
      '<div class="ms-body"><section class="ms-main"></section>' + (chatOn ? '<section class="ms-chat">' + chatHtml() + '</section>' : '') + '</div></div>';
    renderPane();
    if (chatOn) {
      renderMsgs();
      var ta = V.el.querySelector('.ms-compose textarea');
      ta.value = V.draft; grow(ta);
      syncCompose();
    }
  }

  function click(e) {
    var t = e.target;
    if (t.closest('[data-signin]')) return web().signIn();
    if (t.closest('[data-retry]')) { S.error = null; render(); return load(); }
    var p = t.closest('[data-pane]');
    if (p) { V.pane = p.dataset.pane; render(); return; }
    var ask = t.closest('[data-ask]');
    if (ask) return send(ask.dataset.ask);
    if (t.closest('[data-newchat]')) {
      if (S.sending) return;
      return act(api('DELETE', 'chat')).then(function () { S.chat = []; renderMsgs(); });
    }
    if (t.closest('[data-pin]')) return act(tool('missions_set_focus', { item_ids: S.ov.suggested.map(function (x) { return x.id; }) }), 'Today\u2019s focus is set');
    if (t.closest('[data-newmission]')) return newMission();
    var card = t.closest('[data-mission]');
    if (card) return openMission(card.dataset.mission);
    var tri = t.closest('[data-triage]');
    if (tri) {
      var prop = tri.closest('.ms-prop');
      prop.classList.add('is-going');
      return act(tool('missions_triage', { item_id: prop.dataset.item, accept: tri.dataset.triage === '1' }), tri.dataset.triage === '1' ? 'Added' : null);
    }
    var row = t.closest('.ms-item');
    if (row && t.closest('[data-check]') && V.el.contains(row)) return toggle(row);
  }
  function input(e) {
    if (!e.target.matches('.ms-compose textarea')) return;
    V.draft = e.target.value;
    grow(e.target);
  }
  function keydown(e) {
    // Enter sends on iPads and browsers with a keyboard; on a phone Enter is a new line and the button sends.
    if (e.target.matches('.ms-compose textarea') && e.key === 'Enter' && !e.shiftKey && !App.phone) { e.preventDefault(); send(e.target.value); }
  }
  function submit(e) {
    if (!e.target.matches('.ms-compose')) return;
    e.preventDefault();
    send(e.target.querySelector('textarea').value);
  }

  App.register('missions', {
    stay: true, // an iPad doesn't idle back to Today mid-conversation
    show: function (el) {
      if (!V.el) {
        V.el = el;
        el.addEventListener('click', click);
        el.addEventListener('input', input);
        el.addEventListener('keydown', keydown);
        el.addEventListener('submit', submit);
      }
      render();
      if (ready() && !S.loading && Date.now() - S.updated > 30e3) load();
    },
    resume: function () { if (ready() && !S.loading && Date.now() - S.updated > 60e3) load(); },
  });
  App.on('orient', function () { if (V.el && V.el.firstChild && App.onScreen('missions')) render(); });
})();
