const CACHE='destroyers-archive-v495-friend-popup-full-20261225';
const ART_CACHE='destroyers-artwork-v1';
const artRevalidated=new Set(); // one background refresh per cover per session
const FILES=['./','./index.html','./master-catalog-source.js','./catalog/master-catalog.json','./style.css','./online-config.js','./online-foundation.js','./app.js','./progression-page.js','./account-profile.js','./requests-page.js','./friends-page.js','./friends-page.css','./assets/friends-reference/friends-armory-banner.jpg','./assets/friends-reference/header-scene.png','./assets/friends-reference/header-background.png','./assets/friends-reference/friend-1.png','./assets/friends-reference/friend-2.png','./assets/friends-reference/friend-3.png','./assets/friends-reference/friend-4.png','./assets/friends-reference/friend-5.png','./assets/friends-reference/friend-6.png','./assets/friends-reference/request-1.png','./assets/friends-reference/request-2.png','./currently-expandable-cards.js','./manifest.webmanifest','./icon-192.png','./icon-512.png','./icon-maskable-192.png','./icon-maskable-512.png','./apple-touch-icon.png','./icon-144.png','./favicon.ico','./favicon-16.png','./favicon-32.png','./favicon-48.png','./gothic.css','./catalog-management.css','./catalog-management.js','./assets/eclipse-castle.webp','./assets/sidebar-ruins.webp','./assets/crest.webp','./assets/hero-clouds.webp','./assets/throne-void.png','./assets/throne-void-panoramic.png','./assets/about-throne-hall.png','./assets/concept-b-section-plate.svg','./assets/age-label.png','./assets/fonts/CormorantGaramond-Variable.ttf','./assets/age-digits/0.png','./assets/age-digits/1.png','./assets/age-digits/2.png','./assets/age-digits/3.png','./assets/age-digits/4.png','./assets/age-digits/5.png','./assets/age-digits/6.png','./assets/age-digits/7.png','./assets/age-digits/8.png','./assets/age-digits/9.png','./assets/rarities/1.%20Common.png','./assets/rarities/2.%20Uncommon.png','./assets/rarities/3.%20RARE.png','./assets/rarities/4.%20Epic.png','./assets/rarities/5.%20Legendary.png','./assets/rarities/6.%20Exotic.png','./assets/rarities/7.%20Mythic.png','./assets/rarities/8.%20Divine.png','./assets/rarities/9.%20Reality%20Breaker.png','./assets/rarities/10.%20King%20of%20Destruction.png','./assets/icons/games.png','./assets/icons/anime.png','./assets/icons/in-progress.png','./assets/icons/up-next.png','./assets/icons/planned.png','./assets/icons/activity.png','./assets/icons/home.png','./assets/icons/data-backup.png','./assets/icons/settings.png','./assets/icons/genre-overview.png','./assets/icons/friends.png','./assets/icons/total-friends.png','./assets/icons/new-messages.png','./assets/icons/total-entries.png','./assets/icons/trophies.png','./assets/trophies/common.png','./assets/trophies/uncommon.png','./assets/trophies/rare.png','./assets/trophies/epic.png','./assets/trophies/legendary.png','./assets/trophies/exotic.png','./assets/trophies/mythic.png','./assets/trophies/divine.png','./assets/trophies/reality-breaker.png','./assets/trophies/king-of-destruction.png','./assets/trophies/lock.png'];
async function cacheAppFile(cache, path) {
  const appScope = self.registration?.scope || new URL('/', self.location.origin).href;
  const request = new Request(new URL(path, appScope), { cache: 'reload' });
  const response = await fetch(request);
  if (!response.ok || response.type === 'opaque') throw new Error(`Unable to precache ${path}`);
  if (/\.png$/i.test(new URL(request.url).pathname) && !/^image\/png(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
    throw new Error(`Invalid PNG response for ${path}`);
  }
  await cache.put(request, response);
}
async function precacheAppFiles(cache) {
  // Best-effort: one missing optional asset must not fail SW install
  // (a failed install also blocks Chrome's PWA install prompt).
  // v490: retry each failed file once — a transient network/deploy-window
  // failure used to leave core CSS/icons out of the new cache, and the old
  // cache was then deleted, so a refresh rendered unstyled/huge AGE with
  // missing nav icons.
  const failed = [];
  for (let index = 0; index < FILES.length; index += 4) {
    const batch = FILES.slice(index, index + 4);
    const results = await Promise.allSettled(batch.map(path => cacheAppFile(cache, path)));
    results.forEach((result, i) => { if (result.status === 'rejected') failed.push(batch[i]); });
  }
  for (let index = 0; index < failed.length; index += 4) {
    await Promise.allSettled(failed.slice(index, index + 4).map(path => cacheAppFile(cache, path)));
  }
}
self.addEventListener('install', event => event.waitUntil(
  caches.open(CACHE).then(cache => precacheAppFiles(cache)).then(() => self.skipWaiting())
));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  // v490: never delete the old cache until every precache file missing from
  // the new cache has been copied over from it. A failed precache fetch must
  // not strand the next refresh without gothic.css or nav icons.
  const keys = await caches.keys();
  const oldKeys = keys.filter(k=>k.startsWith('destroyers-archive-')&&k!==CACHE&&k!==ART_CACHE);
  if (oldKeys.length) {
    const cache = await caches.open(CACHE);
    const appScope = self.registration?.scope || new URL('/', self.location.origin).href;
    for (const path of FILES) {
      const request = new Request(new URL(path, appScope));
      if (await cache.match(request)) continue;
      for (const oldKey of oldKeys) {
        const old = await caches.open(oldKey);
        const hit = await old.match(request);
        if (hit) { try { await cache.put(request, hit); } catch {} break; }
      }
    }
  }
  await Promise.all(oldKeys.map(k=>caches.delete(k)));
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET') return;
  // Artwork (Supabase Storage public bucket + local catalog art): cache-first
  // with stale-while-revalidate in a persistent cache that survives app
  // updates, so switching tabs never re-downloads covers already seen.
  const isSupabaseArt = /(^|\.)supabase\.co$/i.test(url.hostname) && url.pathname.includes('/storage/v1/object/public/artwork/');
  const isLocalCatalogArt = url.origin === self.location.origin && /\/catalog\/artwork\/[a-f0-9]{64}\.(?:webp|png|jpg)$/i.test(url.pathname);
  if (isSupabaseArt || isLocalCatalogArt) {
    event.respondWith((async () => {
      const cache = await caches.open(ART_CACHE);
      const cached = await cache.match(request.url);
      const network = (async () => {
        try {
          // CORS fetch (Supabase public storage sends ACAO:*) so the cached
          // response is real, not opaque (opaque entries carry huge quota padding).
          const response = await fetch(request.url, { mode: 'cors', credentials: 'omit' });
          if (response.ok && response.type !== 'opaque') {
            try { await cache.put(request.url, response.clone()); } catch {}
          }
          return response;
        } catch { return null; }
      })();
      if (cached) { if (!artRevalidated.has(request.url)) { artRevalidated.add(request.url); event.waitUntil(network); } return cached; }
      const fresh = await network;
      return fresh || new Response('Artwork unavailable', { status: 503 });
    })());
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => new Response(
      'Shared Archive is offline. Reconnect to the PC server before continuing.',
      { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } }
    )));
    return;
  }
  const appScope = self.registration?.scope || new URL('/', self.location.origin).href;
  const scopePath = new URL(appScope).pathname;
  const appPath = url.pathname.startsWith(scopePath)
    ? url.pathname.slice(scopePath.length)
    : url.pathname.replace(/^\//, '');
  const isAppPng = /\.png$/i.test(appPath) && (
    /^assets\//i.test(appPath) || /^(?:apple-touch-icon|favicon(?:-\d+)?|icon(?:-maskable)?(?:-\d+)?)\.png$/i.test(appPath)
  );
  const isCatalogResource = /^catalog\/(?:master-catalog\.json|artwork\/[a-f0-9]{64}\.(?:webp|png|jpg))$/i.test(appPath);
  const isMasterCatalogData = appPath.toLowerCase() === 'catalog/master-catalog.json';
  const isCoreVisualAsset = isAppPng || appPath.toLowerCase() === 'assets/crest.webp';
  const shouldCache = isCoreVisualAsset || isCatalogResource;
  const currentCacheMatch = async () => {
    try {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(request);
      if (hit) return hit;
      // v490: fall back to any surviving cache (e.g. previous version during
      // an update) rather than serving an error body as CSS/JS/an icon.
      return await caches.match(request);
    } catch {
      return null;
    }
  };
  const unavailable = () => new Response('Offline resource unavailable', { status: 503 });
  if (isMasterCatalogData) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: 'no-store' });
        if (response.ok) {
          try {
            const cache = await caches.open(CACHE);
            await cache.put(request, response.clone());
          } catch {
            // Keep the successful network response usable if local storage is full.
          }
          return response;
        }
        return await currentCacheMatch() || response;
      } catch {
        return await currentCacheMatch() || unavailable();
      }
    })());
    return;
  }
  const fetchWithFallback = async () => {
    try {
      const response = await fetch(request);
      if (!response.ok) return await currentCacheMatch() || response;
      if (isAppPng && !/^image\/png(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
        return await currentCacheMatch() || new Response('Invalid image response', { status: 502 });
      }
      const contentType = response.headers.get('content-type') || '';
      if ((/\.css$/i.test(appPath) && !/text\/css/i.test(contentType)) ||
          (/\.js$/i.test(appPath) && !/(?:java|ecma)script/i.test(contentType))) {
        return await currentCacheMatch() || response;
      }
      if (shouldCache) {
        try {
          const cache = await caches.open(CACHE);
          await cache.put(request, response.clone());
        } catch {
          // Keep the successful network response usable if local storage is full.
        }
      }
      return response;
    } catch {
      return await currentCacheMatch() || unavailable();
    }
  };
  if (shouldCache) {
    event.respondWith((async () => await currentCacheMatch() || fetchWithFallback())());
    return;
  }
  event.respondWith(fetchWithFallback());
});

