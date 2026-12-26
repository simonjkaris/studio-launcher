const CACHE='studio-launcher-2026-12-26T05-20-35.039Z';
const ASSETS=['./','./index.html','./manifest.webmanifest','./icon.svg','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;const p=new URL(e.request.url).pathname;const fresh=e.request.mode==='navigate'||p.endsWith('/')||p.endsWith('index.html')||p.endsWith('catalog.json')||p.endsWith('version.json')||p.endsWith('sw.js');e.respondWith(fetch(e.request,fresh?{cache:'no-store'}:undefined).then(r=>{if(r&&r.ok){const cp=r.clone();caches.open(CACHE).then(c=>c.put(e.request,cp)).catch(()=>{});}return r;}).catch(()=>caches.match(e.request).then(m=>m||caches.match('./index.html'))));});
