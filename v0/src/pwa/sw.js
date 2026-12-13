importScripts('libs/workbox-sw/build/workbox-sw.js')

// V0 独立缓存命名空间：不得与 V1（onepass-v1-*）或其他应用混用
const V0_CACHE_PREFIX = 'onepass-v0'

workbox.core.setCacheNameDetails({
  prefix: V0_CACHE_PREFIX
})

workbox.precaching.precacheAndRoute([])

workbox.routing.registerRoute(
  /^(?!.*(?:install|bundle))(?:.+)\.(?:js|html)/,
  workbox.strategies.cacheFirst()
);

workbox.routing.registerRoute(
  // Cache image files
  /.*\.(?:png|jpg|jpeg|svg|gif|ico)/,
  // Use the cache if it's available
  workbox.strategies.cacheFirst({
    // Use a custom cache name
    cacheName: `${V0_CACHE_PREFIX}-image`,
    plugins: [
      new workbox.expiration.Plugin({
        // Cache only 20 images
        maxEntries: 20,
        // Cache for a maximum of a week
        maxAgeSeconds: 7 * 24 * 60 * 60,
      })
    ],
  })
);

// 迁移清理：只删除有证据属于旧版 OnePass（根路径部署，Workbox prefix '1pass'）
// 的缓存；`image-cache` 名称存在历史歧义，保留不删。
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys
        .filter((key) => key.indexOf('1pass-precache') === 0 || key.indexOf('1pass-runtime') === 0)
        .map((key) => caches.delete(key))
    ))
  )
})

// var cacheName = '1pass-pwa-cache';

// self.addEventListener('install', function(e) {
//   console.log('[ServiceWorker] Install');
//   e.waitUntil(
//     caches.open(cacheName).then(function(cache) {
//       console.log('[ServiceWorker] Caching 1pass mobile');
//       return cache.addAll(filesToCache);
//     })
//   );
// });

// self.addEventListener('activate', function(e) {
//   console.log('[ServiceWorker] Activate');
//   e.waitUntil(
//     caches.keys().then(function(keyList) {
//       return Promise.all(keyList.map(function(key) {
//         console.log(key)
//         if (key !== cacheName) {
//           console.log('[ServiceWorker] Removing old cache', key);
//           return caches.delete(key);
//         }
//       }));
//     })
//   );
//   /*
//    * Fixes a corner case in which the app wasn't returning the latest data.
//    * You can reproduce the corner case by commenting out the line below and
//    * then doing the following steps: 1) load app for first time so that the
//    * initial New York City data is shown 2) press the refresh button on the
//    * app 3) go offline 4) reload the app. You expect to see the newer NYC
//    * data, but you actually see the initial data. This happens because the
//    * service worker is not yet activated. The code below essentially lets
//    * you activate the service worker faster.
//    */
//   return self.clients.claim();
// });

// // test update

// self.addEventListener('fetch', function(e) {
//   console.log('[ServiceWorker] Fetch', e.request.url);
//   e.respondWith(
//     caches.match(e.request).then(function(response) {
//       return response || fetch(e.request);
//     })
//   );
// });
