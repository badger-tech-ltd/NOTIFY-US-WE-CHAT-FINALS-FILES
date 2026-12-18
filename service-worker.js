
/* =========================================================
   NOTIFY US WE CHAT - SERVICE WORKER

   Handles:
   1. PWA installation support
   2. Offline caching
   3. Firebase Cloud Messaging
   4. Background push notifications
   5. Notification click navigation
   6. Cache management
========================================================= */


/* =========================================================
   1. FIREBASE CLOUD MESSAGING
========================================================= */

// Firebase SDK for service workers.
importScripts(
    "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js"
);

importScripts(
    "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js"
);


// NotifyUs Firebase configuration.
const firebaseConfig = {
    apiKey: "AIzaSyDpsMtyCLLzLHQ1tqdvgYczBqqNqTIuBUQ",
    authDomain: "notify-us-we-chat.firebaseapp.com",
    databaseURL: "https://notify-us-we-chat-default-rtdb.firebaseio.com",
    projectId: "notify-us-we-chat",
    storageBucket: "notify-us-we-chat.firebasestorage.app",
    messagingSenderId: "791536387032",
    appId: "1:791536387032:web:5a1aad497b4ebbc4a3e8ad",
    measurementId: "G-0PL9C5GG1W"
};


// Initialize Firebase only once.
if (!firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
}


// Initialize Firebase Messaging.
const messaging = firebase.messaging();


/* =========================================================
   2. BACKGROUND NOTIFICATIONS
========================================================= */

messaging.onBackgroundMessage(async (payload) => {

    console.log(
        "NotifyUs: Background message received:",
        payload
    );

    const notification = payload.notification || {};
    const data = payload.data || {};

    const title =
        notification.title ||
        data.title ||
        "Notify Us We Chat";

    const options = {
        body:
            notification.body ||
            data.body ||
            "You have a new notification.",

        icon:
            notification.icon ||
            data.icon ||
            "/android-chrome-192x192.png",

        badge: "/android-chrome-192x192.png",

        image: notification.image || data.image || undefined,

        tag: data.tag || "notifyus-notification",

        renotify: true,

        data: {
            url:
                data.url ||
                notification.click_action ||
                "/notifications.html",

            notificationId: data.notificationId || null,

            type: data.type || "general"
        },

        actions: [
            {
                action: "open",
                title: "Open"
            }
        ]
    };

    await self.registration.showNotification(
        title,
        options
    );
});


/* =========================================================
   3. NOTIFICATION CLICK HANDLING
========================================================= */

self.addEventListener("notificationclick", event => {

    event.notification.close();

    const notificationData =
        event.notification.data || {};

    let targetUrl =
        notificationData.url || "/notifications.html";

    // Only allow navigation within NotifyUs.
    try {
        const parsedUrl = new URL(
            targetUrl,
            self.location.origin
        );

        if (parsedUrl.origin !== self.location.origin) {
            targetUrl = "/notifications.html";
        } else {
            targetUrl = parsedUrl.href;
        }

    } catch (error) {
        targetUrl = "/notifications.html";
    }

    event.waitUntil(
        clients.matchAll({
            type: "window",
            includeUncontrolled: true
        }).then(windowClients => {

            // Reuse an existing NotifyUs window.
            for (const client of windowClients) {

                if (
                    client.url.startsWith(self.location.origin) &&
                    "focus" in client
                ) {
                    return client.navigate(targetUrl)
                        .then(windowClient =>
                            windowClient
                                ? windowClient.focus()
                                : clients.openWindow(targetUrl)
                        );
                }
            }

            // Open a new window if none exists.
            return clients.openWindow(targetUrl);
        })
    );
});


/* =========================================================
   4. NOTIFYUS PWA CACHE SETTINGS
========================================================= */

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


/* =========================================================
   5. INSTALL EVENT
========================================================= */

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


/* =========================================================
   6. ACTIVATE EVENT
========================================================= */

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


/* =========================================================
   7. REQUEST FILTERING
========================================================= */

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


/* =========================================================
   8. NETWORK-FIRST PAGE CACHING
========================================================= */

async function handlePageRequest(request) {

    try {

        const response = await fetch(request);

        if (response && response.ok) {

            const cache = await caches.open(CACHE_NAME);

            await cache.put(
                request,
                response.clone()
            );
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


/* =========================================================
   9. CACHE-FIRST STATIC FILE CACHING
========================================================= */

async function handleStaticRequest(request) {

    const cachedFile = await caches.match(request);

    if (cachedFile) return cachedFile;

    try {

        const response = await fetch(request);

        if (response && response.ok) {

            const cache = await caches.open(CACHE_NAME);

            await cache.put(
                request,
                response.clone()
            );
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


/* =========================================================
   10. FETCH EVENT
========================================================= */

self.addEventListener("fetch", event => {

    const request = event.request;
    const url = new URL(request.url);

    if (shouldIgnoreRequest(url, request)) return;

    if (request.mode === "navigate") {

        event.respondWith(
            handlePageRequest(request)
        );

        return;
    }

    const staticFile =
        /\.(css|js|png|jpg|jpeg|webp|svg|gif|ico|woff2?|ttf|json)$/i
            .test(url.pathname);

    if (staticFile) {

        event.respondWith(
            handleStaticRequest(request)
        );
    }
});


/* =========================================================
   11. CACHE MANAGER MESSAGES
========================================================= */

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

                const notifyUsCaches =
                    cacheNames.filter(name =>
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


console.log(
    "NotifyUs: Service worker and Firebase Messaging initialized."
);
