var CACHE_NAME = 'kota-nation-offline-v1';
var PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/KOTA.png',
  '/NATION.png',
  '/manifest.json'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(function (cache) {
        return Promise.all(
          PRECACHE_ASSETS.map(function (url) {
            return cache.add(url).catch(function () {});
          })
        );
      })
      .then(function () {
        return self.skipWaiting();
      })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (cacheNames) {
      return Promise.all(
        cacheNames.map(function (cacheName) {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET' || event.request.url.indexOf('http') !== 0) {
    return;
  }

  var url = new URL(event.request.url);
  if (url.pathname.indexOf('/api/') === 0) {
    return;
  }

  var isNavigate = event.request.mode === 'navigate' ||
    (event.request.headers.get('Accept') && event.request.headers.get('Accept').indexOf('text/html') !== -1);

  if (isNavigate) {
    event.respondWith(
      fetch(event.request)
        .then(function (response) {
          var responseClone = response.clone();
          caches.open(CACHE_NAME).then(function (cache) {
            cache.put(event.request.url, responseClone);
          });
          return response;
        })
        .catch(function () {
          return caches.match('/', { ignoreSearch: true })
            .then(function (cachedResponse) {
              if (cachedResponse) return cachedResponse;
              return caches.match('/index.html', { ignoreSearch: true });
            });
        })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request, { ignoreSearch: true })
      .then(function (cachedResponse) {
        if (cachedResponse) {
          fetch(event.request)
            .then(function (networkResponse) {
              if (networkResponse.status === 200) {
                var responseClone = networkResponse.clone();
                caches.open(CACHE_NAME).then(function (cache) {
                  cache.put(event.request.url, responseClone);
                });
              }
            })
            .catch(function () {});
          return cachedResponse;
        }

        return fetch(event.request)
          .then(function (networkResponse) {
            if (!networkResponse || networkResponse.status !== 200 || networkResponse.type === 'error') {
              return networkResponse;
            }
            var responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then(function (cache) {
              cache.put(event.request.url, responseToCache);
            });
            return networkResponse;
          })
          .catch(function () {
            if (event.request.destination === 'image') {
              return caches.match('/KOTA.png');
            }
          });
      })
  );
});
