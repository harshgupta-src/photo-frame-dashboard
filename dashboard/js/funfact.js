// The daily fun fact for the Today screen's tile (views/home.js), from the Worker's GET /funfact.
// Home Assistant's Copilot Agent writes a new one each morning (ha/fun-fact.yaml).
//   App.funfact.fact()      {date, fact, emoji, kicker, topic} or null
//   App.funfact.history()   recent facts, newest first
// Emits 'funfact' when it changes. Fetched at start and every 30 min while the page is visible
// (one small KV read); the last copy is kept in localStorage so the tile isn't empty on a reload.
import { every } from './poll.js';

(function () {
  'use strict';
  var API = import.meta.env.VITE_FRAME_API, KEY = import.meta.env.VITE_FRAME_KEY;
  var CACHE = 'funfact-v1';
  var F = App.funfact = { on: !!(API && KEY), data: null };

  function read() { try { return JSON.parse(localStorage.getItem(CACHE) || 'null'); } catch (e) { return null; } }
  function write(v) { try { localStorage.setItem(CACHE, v); } catch (e) { /* storage full or disabled */ } }

  F.fact = function () { return F.data && F.data.fact || null; };
  F.history = function () { return F.data && F.data.history || []; };

  if (!F.on) {
    var demo = { date: '', emoji: '🐾', kicker: 'Dogs', fact: 'A dog’s nose print is as unique as a human fingerprint, so no other puppy has quite the same boop.' };
    F.data = { fact: demo, history: [demo] };
    return;
  }

  var last = null;
  F.data = read();
  function load() {
    return fetch(API + '/funfact', { headers: { 'X-Frame-Key': KEY }, cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (t) {
        if (t === last) return;
        last = t;
        var j = JSON.parse(t);
        if (F.data && JSON.stringify(j) === JSON.stringify(F.data)) return;
        F.data = j;
        write(t);
        App.emit('funfact');
      }).catch(function (e) { console.warn('Fun fact sync failed', e); });
  }
  load();
  every(30 * 60e3, load, { delay: 3000 });
})();
