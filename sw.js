// Our Daily Bread service worker: keeps a saved copy of the app so it opens (and stays on the same
// page) even with no internet. Online, the newest files from GitHub are used first.
// Supabase (sign-in and data sync) is never cached or touched.
var VER = 'odbc-v5';
var SCOPE = self.registration.scope;
var SHELL = [SCOPE, SCOPE + 'index.html', SCOPE + 'supabase-config.js', SCOPE + 'supabase-sync.js', SCOPE + 'manifest.webmanifest',
  SCOPE + 'icons/icon-180.png', SCOPE + 'icons/icon-192.png', SCOPE + 'icons/icon-512.png'];
var LIBS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
  'https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Fraunces:ital,opsz,wght@0,9..144,500;0,9..144,600;1,9..144,400&display=swap'
];
var CDN = /^https:\/\/(cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//;

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VER).then(function (c) {
    // each file on its own, so one failure never blocks the rest
    return Promise.all(SHELL.concat(LIBS).map(function (u) { return c.add(u).catch(function () {}); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== VER; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function fromCache(req, nav) {
  return caches.open(VER).then(function (c) {
    return c.match(req, { ignoreSearch: true }).then(function (m) {
      if (m || !nav) return m;
      return c.match(SCOPE + 'index.html').then(function (i) { return i || c.match(SCOPE); });
    });
  });
}
// Online: newest file first (waits up to 5 s). Offline or slow: the saved copy.
function networkFirst(req, nav) {
  return new Promise(function (resolve) {
    var done = false;
    var t = setTimeout(function () {
      fromCache(req, nav).then(function (m) { if (m && !done) { done = true; resolve(m); } });
    }, 5000);
    fetch(req).then(function (res) {
      clearTimeout(t);
      if (res && res.ok) {
        var c1 = res.clone(), c2 = res.clone();
        caches.open(VER).then(function (c) {
          if (nav) { c.put(SCOPE + 'index.html', c1); c.put(SCOPE, c2); } else c.put(req, c1);
        }).catch(function () {});
      }
      if (!done) { done = true; resolve(res); }
    }).catch(function () {
      clearTimeout(t);
      if (done) return;
      fromCache(req, nav).then(function (m) { done = true; resolve(m || Response.error()); });
    });
  });
}
// Libraries and fonts: saved copy at once, refreshed quietly in the background.
function staleWhileRevalidate(req) {
  return caches.open(VER).then(function (c) {
    return c.match(req).then(function (m) {
      var net = fetch(req).then(function (res) { if (res && (res.ok || res.type === 'opaque')) c.put(req, res.clone()); return res; }).catch(function () { return m; });
      return m || net;
    });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (/supabase\.co$/.test(url.hostname)) return;              // sign-in and data sync: always straight to the network
  if (url.origin === location.origin) {
    if (url.pathname.indexOf(new URL(SCOPE).pathname) !== 0) return;
    e.respondWith(networkFirst(req, req.mode === 'navigate'));
  } else if (CDN.test(req.url)) {
    e.respondWith(staleWhileRevalidate(req));
  }
});
