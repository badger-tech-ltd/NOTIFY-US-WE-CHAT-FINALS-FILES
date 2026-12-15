
/* NotifyUs Service Worker
   Handles PWA caching, installation support
   and basic offline functionality.
*/

const CACHE_PREFIX = "notifyus-";
const CACHE_VERSION = "v2";
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;

// Core application files.
const APP_SHELL = [
    "./",
    "./index.html",
    "./manifest.json",
    "./install.js",
    "./cache-manager.js"
];

// Install and cache the basic application shell.
self.addEventListener("install", event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(APP_SHELL))
            .catch(error => {
                console.error(
                    "NotifyUs: Initial caching failed:",
                    error
                );
            })
    );

    self.skipWaiting();
});

// Activate and remove old NotifyUs cache versions.
self.addEventListener("activate", event => {
    event.waitUntil(
        caches.keys().then(cacheNames => {
            return Promise.all(
                cacheNames
                    .filter(name =>
                        name.startsWith(CACHE_PREFIX) &&
                        name !== CACHE_NAME
                    )
                    .map(name => caches.delete(name))
            );
        }).then(() => self.clients.claim())
    );
});

// Do not cache external services or non-GET requests.
function shouldIgnoreRequest(url, request) {
    if (request.method !== "GET") return true;

    if (url.origin !== self.location.origin) return true;

    const ignoredPaths = [
        "/__/auth/",
        "/identitytoolkit.googleapis.com/",
        "/firestore.googleapis.com/",
        "/firebaseio.com/",
        "/googleapis.com/"
    ];

    return ignoredPaths.some(path =>
        url.href.includes(path)
    );
}

// Network-first strategy for website pages.
async function handlePageRequest(request) {
    try {
        const response = await fetch(request);

        if (response && response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, response.clone());
        }

        return response;

    } catch (error) {
        const cachedPage = await caches.match(request);

        if (cachedPage) return cachedPage;

        const homePage = await caches.match("./index.html");

        if (homePage) return homePage;

        return new Response(
            "You are offline. Please reconnect to the internet and try again.",
            {
                status: 503,
                statusText: "Offline",
                headers: {
                    "Content-Type": "text/plain; charset=utf-8"
                }
            }
        );
    }
}

// Cache-first strategy for static files.
async function handleStaticRequest(request) {
    const cachedFile = await caches.match(request);

    if (cachedFile) return cachedFile;

    try {
        const response = await fetch(request);

        if (response && response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, response.clone());
        }

        return response;

    } catch (error) {
        return new Response(
            "Resource unavailable offline.",
            {
                status: 503,
                statusText: "Offline"
            }
        );
    }
}

// Intercept website requests.
self.addEventListener("fetch", event => {
    const request = event.request;
    const url = new URL(request.url);

    if (shouldIgnoreRequest(url, request)) return;

    if (request.mode === "navigate") {
        event.respondWith(handlePageRequest(request));
        return;
    }

    const staticFile =
        /\.(css|js|png|jpg|jpeg|webp|svg|gif|ico|woff2?|ttf|json)$/i
            .test(url.pathname);

    if (staticFile) {
        event.respondWith(handleStaticRequest(request));
    }
});

// Receive commands from cache-manager.js.
self.addEventListener("message", event => {
    if (!event.data || !event.data.action) return;

    // Clear NotifyUs-managed caches.
    if (event.data.action === "CLEAR_NOTIFYUS_CACHE") {
        event.waitUntil(
            caches.keys().then(cacheNames => {
                return Promise.all(
                    cacheNames
                        .filter(name =>
                            name.startsWith(CACHE_PREFIX)
                        )
                        .map(name => caches.delete(name))
                );
            }).then(() => {
                if (event.ports && event.ports[0]) {
                    event.ports[0].postMessage({
                        success: true
                    });
                }
            })
        );
    }

    // Get NotifyUs cache status.
    if (event.data.action === "GET_NOTIFYUS_CACHE_STATUS") {
        event.waitUntil(
            caches.keys().then(cacheNames => {
                const notifyUsCaches = cacheNames.filter(name =>
                    name.startsWith(CACHE_PREFIX)
                );

                if (event.ports && event.ports[0]) {
                    event.ports[0].postMessage({
                        success: true,
                        caches: notifyUsCaches
                    });
                }
            })
        );
    }
});
