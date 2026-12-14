/* NotifyUs Cache Manager
   Registers the service worker and provides cache controls.
*/

window.NotifyUsCache = (() => {

  const SERVICE_WORKER_PATH = "./service-worker.js";

  // Register the service worker.
  async function register() {
    if (!("serviceWorker" in navigator)) {
      console.warn("NotifyUs: Service workers are not supported.");
      return null;
    }

    try {
      const registration = await navigator.serviceWorker.register(
        SERVICE_WORKER_PATH,
        { scope: "./" }
      );

      console.log("NotifyUs: Caching system registered.");

      return registration;

    } catch (error) {
      console.error("NotifyUs: Service worker registration failed:", error);
      return null;
    }
  }

  // Send a command to the active service worker.
  async function sendCommand(action) {
    if (!("serviceWorker" in navigator)) {
      throw new Error("Service workers are not supported.");
    }

    await navigator.serviceWorker.ready;

    const worker = navigator.serviceWorker.controller;

    if (!worker) {
      throw new Error(
        "The service worker is not controlling this page yet. Reload the page and try again."
      );
    }

    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();

      const timeout = setTimeout(() => {
        channel.port1.close();
        reject(new Error("Cache operation timed out."));
      }, 10000);

      channel.port1.onmessage = event => {
        clearTimeout(timeout);
        channel.port1.close();
        resolve(event.data);
      };

      worker.postMessage(
        { action },
        [channel.port2]
      );
    });
  }

  // Get NotifyUs cache information.
  async function getStatus() {
    return sendCommand("GET_NOTIFYUS_CACHE_STATUS");
  }

  // Clear only NotifyUs-managed caches.
  async function clear() {
    return sendCommand("CLEAR_NOTIFYUS_CACHE");
  }

  // Check whether the browser is online.
  function isOnline() {
    return navigator.onLine;
  }

  // Listen for internet connection changes.
  function onConnectionChange(callback) {
    window.addEventListener("online", () => {
      callback(true);
    });

    window.addEventListener("offline", () => {
      callback(false);
    });
  }

  return {
    register,
    getStatus,
    clear,
    isOnline,
    onConnectionChange
  };

})();

// Automatically register the caching system.
window.addEventListener("load", () => {
  window.NotifyUsCache.register();
});
