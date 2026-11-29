// Keep the app shell and its modules together for the life of this worker.
const VERSION = '1.0.0+18d979e';
const CACHE = `havan-crm-${VERSION}`;
const PAGES = ['checkin', 'common', 'customer', 'customers', 'forms', 'home', 'map', 'newcustomers', 'order', 'orders', 'sales', 'settings', 'visits'];
const modulePath = name => `/js/${name}.js?v=${encodeURIComponent(VERSION)}`;
const SHELL = [
  '/', '/manifest.webmanifest', '/icon.svg', '/img/slip-template.png',
  ...['css/app.css', 'js/app.js'].map(path => `/${path}?v=${VERSION}`),
  ...['data', 'slip', 'ttx', 'ui', 'version', 'shared/domain', 'shared/ops', 'shared/schema'].map(modulePath),
  ...PAGES.map(name => modulePath('pages/' + name)),
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(cache => Promise.all(SHELL.map(async url => {
    const request = new Request(url, { cache: 'reload' });
    const response = await fetch(request);
    if (!response.ok || response.redirected) throw new Error('Shell unavailable: ' + url);
    const type = response.headers.get('content-type') || '';
    if (url.includes('.js') && !/javascript|ecmascript/.test(type)) throw new Error('Invalid script: ' + url);
    if (url.includes('.css') && !type.includes('text/css')) throw new Error('Invalid stylesheet: ' + url);
    await cache.put(request, response);
  }))));
});
self.addEventListener('message',e=>{if(e.data?.type==='ACTIVATE_UPDATE')e.waitUntil(self.skipWaiting());});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const older = (await caches.keys()).filter(key => key.startsWith('havan-crm-') && key !== CACHE);
    // A different open tab may still need modules from the previous release.
    await Promise.all(older.slice(0, -1).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  const shellNavigation = e.request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html');
  // Authentication and explicit login recovery must reach Access, never cached HTML.
  if (url.pathname.startsWith('/cdn-cgi/')) return;
  if (shellNavigation && url.searchParams.has('login')) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(shellNavigation ? '/' : e.request);
    if (cached) return cached;
    if (e.request.destination === 'script' || e.request.destination === 'style') {
      const prior = (await caches.keys()).filter(key => key.startsWith('havan-crm-') && key !== CACHE).at(-1);
      if (prior) {
        const previousAsset = await caches.match(e.request, { cacheName: prior });
        if (previousAsset) return previousAsset;
      }
    }
    return fetch(e.request).catch(() => new Response('Offline asset unavailable', { status: 503 }));
  })());
});
