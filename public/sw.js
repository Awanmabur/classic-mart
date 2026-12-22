'use strict';
const CACHE='classic-mart-public-v37';
// Signed-out pages a shopper already opened, kept for weak or lost connections.
const PAGES='classic-mart-pages-v1';
const PAGE_LIMIT=40;
const STATIC=['/offline','/favicon.ico','/favicon.png','/assets/apple-touch-icon.png','/assets/pwa-192.png','/assets/pwa-512.png','/assets/product-placeholder.svg'];
const PRIVATE_PREFIXES=['/dashboard','/orders','/wishlist','/addresses','/rewards','/wallet','/returns','/support','/profile','/categories','/notifications','/club','/seller','/promoter','/admin','/super-admin','/operations','/finance','/warehouse','/moderation','/business','/api/','/account','/cart','/checkout','/track-order','/payments','/ask-classic','/webhooks','/login','/mfa','/signup','/verify-','/onboarding'];
self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(STATIC)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',event=>{event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE&&k!==PAGES).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
function isPrivate(path){return PRIVATE_PREFIXES.some(prefix=>prefix.endsWith('/')||prefix.endsWith('-')?path.startsWith(prefix):path===prefix||path.startsWith(prefix+'/'));}
function cacheableResponse(response){const policy=String(response?.headers?.get('cache-control')||'').toLowerCase();return Boolean(response?.ok)&&!policy.includes('no-store')&&!policy.includes('private');}
function fingerprintedStaticAsset(url){
  return url.searchParams.size===1&&/^[a-f0-9]{16}$/.test(url.searchParams.get('v')||'')
    &&/\.(?:css|js|svg|png|ico|jpe?g|webp|woff2?)$/i.test(url.pathname)
    &&!url.pathname.startsWith('/media/');
}
async function immutableStaticAsset(request){
  const cached=await caches.match(request).catch(()=>null);
  // Only the origin can certify that this URL's content fingerprint matches.
  // A version-shaped query alone must never freeze an unversioned response.
  const policy=String(cached?.headers?.get('cache-control')||'').toLowerCase();
  if(cacheableResponse(cached)&&/(?:^|,)\s*immutable\s*(?:,|$)/.test(policy))return cached;
  const response=await fetch(request,{cache:'no-cache'});
  if(cacheableResponse(response))await caches.open(CACHE).then(cache=>cache.put(request,response.clone())).catch(()=>{});
  return response;
}
async function staleWhileRevalidate(request){const cached=await caches.match(request);const update=fetch(request,{cache:'no-cache'}).then(response=>{if(cacheableResponse(response)){const clone=response.clone();caches.open(CACHE).then(cache=>cache.put(request,clone));}return response;}).catch(()=>null);if(cached){eventually(update);return cached;}const response=await update;if(response)return response;throw new Error('Asset unavailable');}
function eventually(promise){promise.catch(()=>{});return promise;}
function browseNavigation(path) {
  return path === '/' || path === '/products' || /^\/categories(?:\/[a-z0-9-]{1,100})?$/.test(path) || /^\/products\/[A-Za-z0-9_-]{1,100}$/.test(path);
}
// The server grants an HTTP cache lifetime only to signed-out browsing, so a
// signed-in page never lands here. Old pages are trimmed oldest first.
async function rememberPage(request,response){
  if(!cacheableResponse(response))return;
  const cache=await caches.open(PAGES);
  await cache.put(request,response);
  const keys=await cache.keys();
  for(const key of keys.slice(0,Math.max(0,keys.length-PAGE_LIMIT)))await cache.delete(key);
}
async function browsePage(request){
  try{
    const response=await fetch(request);
    eventually(rememberPage(request,response.clone()));
    return response;
  }catch(error){
    const saved=await caches.open(PAGES).then(cache=>cache.match(request,{ignoreVary:true})).catch(()=>null);
    return saved||caches.match('/offline');
  }
}
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && browseNavigation(url.pathname)) {
    // The server only grants an HTTP cache lifetime to signed-out browsing.
    event.respondWith(browsePage(request));
    return;
  }
  if (isPrivate(url.pathname)) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => caches.match('/offline')));
    return;
  }
  if (url.pathname.startsWith('/media/catalogue/')) {
    event.respondWith(fetch(request, { cache: 'no-cache' }));
    return;
  }
  if (fingerprintedStaticAsset(url)) {
    event.respondWith(immutableStaticAsset(request));
    return;
  }
  const liveAsset = /\.(?:css|js)$/.test(url.pathname) || ['/favicon.ico', '/favicon.png'].includes(url.pathname);
  event.respondWith(liveAsset || url.pathname.startsWith('/assets/') ? staleWhileRevalidate(request) : fetch(request));
});
// Phone alerts: order moves, deliveries and price drops. Links stay on this site.
function sameSitePath(value,fallback){const text=String(value||'');return text.startsWith('/')&&!text.startsWith('//')?text:fallback;}
self.addEventListener('push',event=>{let data={};try{data=event.data?.json()||{};}catch{data={body:event.data?.text()||'Classic Mart update'};}const title=String(data.title||'Classic Mart');const options={body:String(data.body||''),icon:'/assets/pwa-192.png',badge:'/assets/pwa-192.png',lang:String(data.lang||''),dir:data.lang==='ar'?'rtl':'auto',data:{url:sameSitePath(data.deepLink,'/')},tag:String(data.tag||'classic-mart-update'),renotify:Boolean(data.tag),vibrate:[80,40,80]};event.waitUntil(self.registration.showNotification(title,options));});
self.addEventListener('notificationclick',event=>{event.notification.close();const target=sameSitePath(event.notification.data?.url,'/');event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(clients=>{for(const client of clients){if('focus'in client&&new URL(client.url).origin===self.location.origin){client.navigate(target);return client.focus();}}return self.clients.openWindow(target);}));});
