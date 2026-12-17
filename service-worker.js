
/* =========================================================
   NOTIFY US WE CHAT - SERVICE WORKER

   Handles:
   1. PWA installation support
   2. Offline caching
   3. Firebase Cloud Messaging
   4. Background push notifications
   5. Notification click navigation
   6. Cache management
   7. Receiving shared text, links and files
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


    // Notification title.
    const title =
        notification.title ||
        data.title ||
        "Notify Us We Chat";


    // The backend may send "link" or "url".
    const targetUrl =
        data.url ||
        data.link ||
        notification.click_action ||
        "/notifications.html";


    // Generate a unique notification tag.
    const notificationTag =
        data.tag ||
        (
            data.messageId
                ? `notifyus-${data.messageId}`
                : `notifyus-${data.dispatchedAt || Date.now()}`
        );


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

        image:
            notification.image ||
            data.image ||
            undefined,

        tag: notificationTag,

        renotify: true,

        data: {

            url: targetUrl,

            notificationId:
                data.notificationId || null,

            type:
                data.type || "general",

            conversationId:
                data.conversationId || null,

            messageId:
                data.messageId || null,

            groupId:
                data.groupId || null,

            noticeId:
                data.noticeId || null,

            commentId:
                data.commentId || null
        },

        actions: [
            {
                action: "open",
                title: "Open"
            }
        ]
    };


    // Display the notification.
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


    // Get the destination saved with the notification.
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

        console.error(
            "NotifyUs: Invalid notification URL:",
            error
        );

        targetUrl = "/notifications.html";

    }


    event.waitUntil(

        clients.matchAll({

            type: "window",

            includeUncontrolled: true

        }).then(async windowClients => {


            // Reuse an existing NotifyUs window.
            for (const client of windowClients) {

                if (
                    client.url.startsWith(self.location.origin) &&
                    "focus" in client
                ) {

                    try {

                        const windowClient =
                            await client.navigate(targetUrl);

                        if (windowClient) {

                            return windowClient.focus();

                        }

                    } catch (error) {

                        console.warn(
                            "NotifyUs: Existing window navigation failed:",
                            error
                        );

                    }

                }

            }


            // Open a new window if none can be reused.
            return clients.openWindow(targetUrl);

        })

    );

});


/* =========================================================
   4. NOTIFYUS SHARE TARGET
   Receives shared text, links and files from other apps.
========================================================= */

const SHARE_DB_NAME = "notifyus-share-target";
const SHARE_DB_VERSION = 1;
const SHARE_STORE_NAME = "shares";


// Open the Share Target database.
function openShareDatabase() {

    return new Promise((resolve, reject) => {

        const request = indexedDB.open(
            SHARE_DB_NAME,
            SHARE_DB_VERSION
        );


        request.onupgradeneeded = () => {

            const database = request.result;

            if (!database.objectStoreNames.contains(SHARE_STORE_NAME)) {

                database.createObjectStore(
                    SHARE_STORE_NAME,
                    {
                        keyPath: "id"
                    }
                );

            }

        };


        request.onsuccess = () => {

            resolve(request.result);

        };


        request.onerror = () => {

            reject(request.error);

        };

    });

}


// Save incoming shared content.
async function saveIncomingShare(request) {

    const formData = await request.formData();


    const title = String(
        formData.get("title") || ""
    );

    const text = String(
        formData.get("text") || ""
    );

    const url = String(
        formData.get("url") || ""
    );


    // Receive shared files.
    const files = formData
        .getAll("sharedFiles")
        .filter(file =>
            file instanceof File && file.size > 0
        );


    // Generate a unique share ID.
    const id = crypto.randomUUID();


    const shareRecord = {

        id,

        title: title.slice(0, 500),

        text: text.slice(0, 10000),

        url: url.slice(0, 4000),

        files,

        createdAt: Date.now()

    };


    const database = await openShareDatabase();


    try {

        await new Promise((resolve, reject) => {

            const transaction = database.transaction(
                SHARE_STORE_NAME,
                "readwrite"
            );


            transaction
                .objectStore(SHARE_STORE_NAME)
                .put(shareRecord);


            transaction.oncomplete = resolve;


            transaction.onerror = () => {

                reject(transaction.error);

            };


            transaction.onabort = () => {

                reject(transaction.error);

            };

        });

    } finally {

        database.close();

    }


    return id;

}


// Process incoming shared content.
async function handleNotifyUsShare(request) {

    try {

        const shareId = await saveIncomingShare(request);


        // Redirect to the Share Target receiving page.
        return Response.redirect(

            new URL(
                "/share-target.html?shareId=" +
                encodeURIComponent(shareId),

                self.location.origin
            ),

            303

        );

    } catch (error) {

        console.error(
            "NotifyUs: Could not receive shared content:",
            error
        );


        return Response.redirect(

            new URL(
                "/share-target.html?shareError=1",
                self.location.origin
            ),

            303

        );

    }

}


/* =========================================================
   5. NOTIFYUS PWA CACHE SETTINGS
========================================================= */

const CACHE_PREFIX = "notifyus-";


// Increased version to refresh previously cached files.
const CACHE_VERSION = "v4";

const CACHE_NAME =
    CACHE_PREFIX + CACHE_VERSION;


// Core application files.
const APP_SHELL = [

    "./",

    "./index.html",

    "./manifest.json",

    "./share-target.html",

    "./install.js",

    "./cache-manager.js"

];


/* =========================================================
   6. INSTALL EVENT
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


    // Activate the new service worker immediately.
    self.skipWaiting();

});


/* =========================================================
   7. ACTIVATE EVENT
========================================================= */

self.addEventListener("activate", event => {

    event.waitUntil(

        caches.keys()

            .then(cacheNames => {

                return Promise.all(

                    cacheNames

                        .filter(name =>

                            name.startsWith(CACHE_PREFIX) &&

                            name !== CACHE_NAME

                        )

                        .map(name => caches.delete(name))

                );

            })

            .then(() => self.clients.claim())

    );

});


/* =========================================================
   8. REQUEST FILTERING
========================================================= */

function shouldIgnoreRequest(url, request) {

    // Ignore non-GET requests.
    // Share Target POST is handled BEFORE this function.
    if (request.method !== "GET") {

        return true;

    }


    // Ignore external requests.
    if (url.origin !== self.location.origin) {

        return true;

    }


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
   9. NETWORK-FIRST PAGE CACHING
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

        console.warn(
            "NotifyUs: Network unavailable. Checking cache.",
            error
        );


        const cachedPage = await caches.match(request);

        if (cachedPage) {

            return cachedPage;

        }


        const homePage = await caches.match("./index.html");

        if (homePage) {

            return homePage;

        }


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
   10. CACHE-FIRST STATIC FILE CACHING
========================================================= */

async function handleStaticRequest(request) {

    const cachedFile = await caches.match(request);

    if (cachedFile) {

        return cachedFile;

    }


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

        console.warn(
            "NotifyUs: Static resource unavailable.",
            error
        );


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
   11. FETCH EVENT
========================================================= */

self.addEventListener("fetch", event => {

    const request = event.request;

    const url = new URL(request.url);


    /* -----------------------------------------------------
       IMPORTANT:
       HANDLE SHARE TARGET POST BEFORE REQUEST FILTERING.

       Otherwise shouldIgnoreRequest() would ignore the POST.
    ----------------------------------------------------- */

    if (

        request.method === "POST" &&

        url.origin === self.location.origin &&

        url.pathname === "/share-target.html"

    ) {

        event.respondWith(

            handleNotifyUsShare(request)

        );

        return;

    }


    // Ignore requests that should not be cached.
    if (shouldIgnoreRequest(url, request)) {

        return;

    }


    // Network-first strategy for pages.
    if (request.mode === "navigate") {

        event.respondWith(

            handlePageRequest(request)

        );

        return;

    }


    // Cache-first strategy for static resources.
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
   12. CACHE MANAGER MESSAGES
========================================================= */

self.addEventListener("message", event => {

    if (!event.data || !event.data.action) {

        return;

    }


    // Clear NotifyUs-managed caches.
    if (event.data.action === "CLEAR_NOTIFYUS_CACHE") {

        event.waitUntil(

            caches.keys()

                .then(cacheNames => {

                    return Promise.all(

                        cacheNames

                            .filter(name =>

                                name.startsWith(CACHE_PREFIX)

                            )

                            .map(name => caches.delete(name))

                    );

                })

                .then(() => {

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

            caches.keys()

                .then(cacheNames => {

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


/* =========================================================
   13. INITIALIZATION CONFIRMATION
========================================================= */

console.log(
    "NotifyUs: Service worker, PWA caching, Firebase Messaging and Share Target initialized."
);
