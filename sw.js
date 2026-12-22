// Golf Scores service worker: lets the app open on the course with no signal.
// The page: the newest one if it comes in whole within 1.2 s, else the phone's saved copy at once, while the newest is still fetched and kept for
// the next opening (22 Dec 2026: on one bar an update took 6 s to open, over 15 on a worse signal). Everything else cache-first.
// Live scores are NOT handled here: Firestore keeps its own offline copy and syncs when back online.
const V = 'gs-v8';   // v8: the icons' new address in the manifest (?v=2), so installed phones take the new icon (7 Dec 2026); v7: smoother screens, the new icon, security fixes (6 Dec 2026); v6: the redesign
const ROOT = new URL('./', self.location).pathname;   // e.g. /golf-scores/
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-192.png?v=2', './icon-512.png?v=2', './handicap/'];   // handicap/: the forward to the app, for an old shortcut opened with no signal

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === location.origin;
  // the scores page is the offline copy of the app. Any other page here (the handicap tracker) is fetched fresh and kept under its own address,
  // so opening it can never replace the scores page that opens with no signal.
  const isApp = sameOrigin && (url.pathname === ROOT || url.pathname === ROOT + 'index.html');
  const isOther = sameOrigin && !isApp && (req.mode === 'navigate' || url.pathname.startsWith(ROOT + 'handicap/'));
  const isPage = isApp || (req.mode === 'navigate' && !isOther);
  const isStatic = sameOrigin
    || url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com'
    || (url.host === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/'));
  if (!isPage && !isOther && !isStatic) return;            // Firestore / Auth traffic goes straight to the network
  if (isOther) {   // network first, its own cached copy when there is no signal
    e.respondWith((async () => {
      const c = await caches.open(V), key = url.origin + url.pathname;
      try {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);   // one bar of signal: use the saved copy after 4 s
        const res = await fetch(req.url, { signal: ctl.signal, cache: 'no-cache', credentials: 'same-origin' }); clearTimeout(t);
        if (res.redirected) return Response.redirect(res.url, 301);   // e.g. /handicap -> /handicap/: a page can't be handed a followed redirect
        if (res.ok) c.put(key, res.clone()); return res;
      } catch { return (await c.match(key)) || Response.error(); }
    })());
    return;
  }
  if (isPage) {
    // no-cache: always ask the server (a cheap 304 if unchanged). Saved whole before it is shown, so a page is never half there
    const fresh = (async () => {
      const c = await caches.open(V), res = await fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' });
      if (res.redirected) return Response.redirect(res.url, 301);
      // whole first (a cut-off download throws, and the saved copy shows); no room to save it on a full phone: shown all the same
      if (res.ok) { const keep = res.clone(); await res.clone().arrayBuffer(); await c.put('./index.html', keep).catch(() => { }); }
      return res;
    })();
    e.waitUntil(fresh.catch(() => { }));   // carries on after the saved copy has been shown
    // a reload, or the app's own "updated" button (?new), wants the newest: it waits longer for it
    const wait = req.cache === 'no-cache' || req.cache === 'reload' || url.searchParams.has('new') ? 8000 : 1200;
    e.respondWith((async () => {
      const c = await caches.open(V), saved = (await c.match('./index.html')) || (await c.match('./'));
      if (!saved) return fresh.catch(() => Response.error());
      return Promise.race([fresh.then(r => r.status >= 400 ? saved : r, () => saved), new Promise(r => setTimeout(() => r(saved), wait))]);
    })());
    return;
  }
  e.respondWith((async () => {
    const c = await caches.open(V);
    const hit = await c.match(req);
    const net = fetch(req).then(res => { if (res.ok || res.type === 'opaque') c.put(req, res.clone()); return res; }).catch(() => null);
    return hit || (await net) || Response.error();
  })());
});
