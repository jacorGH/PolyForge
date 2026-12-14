// PolyForge service worker: keeps the app working offline (and as a home-screen
// app). Files are served from the cache straight away and refreshed in the
// background, so a new version shows up on the next visit.
// Copyright (c) 2026 Jacob Cooper. All rights reserved.
const CACHE = 'polyforge-v2';
const CORE = [
  './', 'index.html', 'manifest.webmanifest', 'css/polyforge.css',
  'js/boot.js', 'js/app.js', 'js/profiles.js', 'js/prepare.js', 'js/toon.js', 'js/retarget.js',
  'js/decimate.js', 'js/autorig.js', 'js/rigui.js', 'js/paint.js', 'js/objexport.js',
  'js/weightsui.js', 'js/remesh.js', 'js/sources.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/favicon-64.png',
];
const VENDOR = [
  'three.module.js', 'addons/loaders/GLTFLoader.js', 'addons/loaders/FBXLoader.js', 'addons/loaders/OBJLoader.js', 'addons/loaders/BVHLoader.js',
  'addons/exporters/GLTFExporter.js', 'addons/utils/BufferGeometryUtils.js', 'addons/utils/SkeletonUtils.js',
  'addons/utils/TextureUtils.js', 'addons/curves/NURBSCurve.js', 'addons/curves/NURBSUtils.js',
  'addons/libs/fflate.module.js', 'addons/libs/meshopt_decoder.module.js', 'addons/controls/OrbitControls.js',
].map((f) => `js/vendor/three/${f}`);

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all([...CORE, ...VENDOR].map((u) => c.add(u).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  const mine = url.origin === location.origin;
  if (!mine && url.hostname !== 'cdn.jsdelivr.net') return;
  // boot.js asks (HEAD) whether the bundled three.js is there: answer from the cache when offline.
  if (req.method === 'HEAD') {
    e.respondWith(fetch(req).catch(() => caches.match(req.url, { ignoreMethod: true }).then((r) => (r ? new Response(null, { status: 200 }) : new Response(null, { status: 404 })))));
    return;
  }
  if (req.method !== 'GET') return;
  const isPage = req.mode === 'navigate';
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(isPage ? 'index.html' : req, { ignoreSearch: isPage });
    const fresh = fetch(req).then((r) => { if (r && r.ok && (r.type === 'basic' || r.type === 'cors')) c.put(isPage ? 'index.html' : req, r.clone()); return r; }).catch(() => null);
    if (hit) { e.waitUntil(fresh); return hit; }
    return (await fresh) || new Response('Offline, and this file was never saved.', { status: 503 });
  }));
});
