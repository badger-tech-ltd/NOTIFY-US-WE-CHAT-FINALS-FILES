
/* Notify Us We Chat - PWA Installation */

document.addEventListener("DOMContentLoaded", () => {
    const installButton = document.getElementById("installAppBtn");

    if (!installButton) return;

    let deferredPrompt = null;

    // Always show the installation symbol.
    installButton.hidden = false;

    // Capture Chrome's native installation prompt.
    window.addEventListener("beforeinstallprompt", event => {
        event.preventDefault();
        deferredPrompt = event;
    });

    installButton.addEventListener("click", async () => {

        // Use native installation prompt when available.
        if (deferredPrompt) {
            const promptEvent = deferredPrompt;
            deferredPrompt = null;

            try {
                await promptEvent.prompt();
                await promptEvent.userChoice;
            } catch (error) {
                console.error("Installation error:", error);
            }

            return;
        }

        // iPhone and iPad instructions.
        if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
            alert(
                "Install Notify Us We Chat:\n\n" +
                "1. Open in Safari.\n" +
                "2. Tap Share.\n" +
                "3. Select Add to Home Screen.\n" +
                "4. Tap Add."
            );
            return;
        }

        // Android Chrome fallback.
        alert(
            "To install or reinstall Notify Us We Chat:\n\n" +
            "Open Chrome's three-dot menu and select " +
            "Install app or Add to Home screen, if available."
        );
    });

    window.addEventListener("appinstalled", () => {
        deferredPrompt = null;
        installButton.hidden = false;
    });
});
