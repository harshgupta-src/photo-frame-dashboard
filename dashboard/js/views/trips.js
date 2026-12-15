// Trips: Trip Desk, Harsh's itinerary app (TRIPS.md), embedded full size. Like Recipes, only on phones, iPads
// and browsers: the frame (the kiosk, window.HomeHQ) never shows the tab. The app is served by the same
// Worker at /trips/ and signs in with the dashboard's own cookie, so it needs nothing from this page but a
// frame to live in. The iframe is kept between visits, so going back to the tab is instant.
(function () {
  'use strict';
  if (window.HomeHQ) {
    var tab = document.querySelector('.rail-item[data-go="trips"]');
    if (tab) tab.remove();
    return;
  }
  var API = import.meta.env.VITE_FRAME_API, KEY = import.meta.env.VITE_FRAME_KEY;
  var frame = null;

  function src() {
    var same = !API || location.origin === new URL(API).origin;
    // In dev the dashboard runs on localhost: point at the Worker and pass the key (no shared cookie).
    return (same ? '' : API) + '/trips/?embed=1' + (same || !KEY ? '' : '&key=' + encodeURIComponent(KEY)) +
      (document.documentElement.dataset.theme === 'dark' ? '&theme=dark' : '');
  }

  App.register('trips', {
    stay: true, // an iPad doesn't idle back to Today while a trip is open
    show: function (el) {
      if (frame && frame.isConnected) return;
      el.innerHTML = '<iframe class="trips-frame" title="Trips" allow="clipboard-write; geolocation"></iframe>';
      frame = el.firstChild;
      frame.src = src();
    },
    resume: function () { /* kept as is */ }
  });
})();
