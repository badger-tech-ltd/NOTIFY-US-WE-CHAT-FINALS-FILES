
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";


// ==========================================
// 1. FIREBASE ADMIN INITIALIZATION
// ==========================================

function initializeFirebaseAdmin() {
  if (getApps().length) {
    return getApps()[0];
  }

  const serviceAccountText =
    process.env.FIREBASE_SERVICE_ACCOUNT;

  if (!serviceAccountText) {
    throw new Error(
      "FIREBASE_SERVICE_ACCOUNT is not configured."
    );
  }

  const serviceAccount = JSON.parse(serviceAccountText);

  return initializeApp({
    credential: cert(serviceAccount)
  });
}


// ==========================================
// 2. RESPONSE HELPER
// ==========================================

function sendResponse(statusCode, data) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    body: JSON.stringify(data)
  };
}


// ==========================================
// 3. SAFE NOTIFICATION URL
// ==========================================

function getSafeUrl(url) {
  if (
    typeof url !== "string" ||
    !url.startsWith("/") ||
    url.startsWith("//") ||
    url.includes("\\")
  ) {
    return "/notifications.html";
  }

  return url.slice(0, 500);
}


// ==========================================
// 4. ALLOWED NOTIFICATION TYPES
// ==========================================

const ALLOWED_TYPES = [
  "general",
  "message",
  "notice",
  "event",
  "invitation",
  "poll",
  "concern",
  "comment",
  "reaction",
  "announcement",
  "system"
];


// ==========================================
// 5. FIRESTORE INVALID TOKEN CLEANUP
// ==========================================

async function removeInvalidTokens(invalidReferences) {
  let removed = 0;

  // Firestore batches support up to 500 writes.
  for (
    let i = 0;
    i < invalidReferences.length;
    i += 500
  ) {
    const batch = getFirestore().batch();

    const currentBatch =
      invalidReferences.slice(i, i + 500);

    currentBatch.forEach(ref => {
      batch.delete(ref);
    });

    await batch.commit();

    removed += currentBatch.length;
  }

  return removed;
}


// ==========================================
// 6. MAIN NETLIFY FUNCTION
// ==========================================

export const handler = async (event) => {

  if (event.httpMethod === "OPTIONS") {
    return {
      statusCode: 204,
      headers: {
        "Cache-Control": "no-store"
      }
    };
  }

  if (event.httpMethod !== "POST") {
    return sendResponse(405, {
      success: false,
      message: "Method not allowed."
    });
  }

  try {

    // --------------------------------------
    // Initialize Firebase
    // --------------------------------------

    initializeFirebaseAdmin();

    const auth = getAuth();
    const db = getFirestore();
    const messaging = getMessaging();


    // --------------------------------------
    // Authenticate sender
    // --------------------------------------

    const authorization =
      event.headers?.authorization ||
      event.headers?.Authorization;

    if (
      typeof authorization !== "string" ||
      !authorization.startsWith("Bearer ")
    ) {
      return sendResponse(401, {
        success: false,
        message: "Authentication required."
      });
    }

    const idToken = authorization.substring(7);

    const decodedToken =
      await auth.verifyIdToken(idToken);

    const senderUid = decodedToken.uid;


    // --------------------------------------
    // Parse request
    // --------------------------------------

    let requestData;

    try {
      requestData = JSON.parse(event.body || "{}");
    } catch {
      return sendResponse(400, {
        success: false,
        message: "Invalid JSON request."
      });
    }

    const {
      recipientUid,
      title,
      body,
      url,
      type,
      notificationId
    } = requestData;


    // --------------------------------------
    // Validate required fields
    // --------------------------------------

    if (
      typeof recipientUid !== "string" ||
      typeof title !== "string" ||
      typeof body !== "string" ||
      !recipientUid.trim() ||
      !title.trim() ||
      !body.trim()
    ) {
      return sendResponse(400, {
        success: false,
        message: "recipientUid, title and body are required."
      });
    }

    const safeRecipientUid = recipientUid.trim();

    const safeTitle = title.trim().slice(0, 100);
    const safeBody = body.trim().slice(0, 500);


    // --------------------------------------
    // SELF-NOTIFICATION RESTRICTION
    // --------------------------------------

    if (senderUid !== safeRecipientUid) {
      return sendResponse(403, {
        success: false,
        message:
          "You can currently send notifications only to your own devices."
      });
    }


    // --------------------------------------
    // Validate notification type
    // --------------------------------------

    const safeType =
      typeof type === "string" &&
      ALLOWED_TYPES.includes(type)
        ? type
        : "general";


    // --------------------------------------
    // Generate or validate notification ID
    // --------------------------------------

    const validNotificationId =
      typeof notificationId === "string" &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(notificationId);

    const safeNotificationId =
      validNotificationId
        ? notificationId
        : db
            .collection("users")
            .doc(safeRecipientUid)
            .collection("notifications")
            .doc().id;


    // --------------------------------------
    // Prepare safe notification URL
    // --------------------------------------

    const safeUrl = getSafeUrl(url);


    // --------------------------------------
    // Retrieve registered FCM tokens
    // --------------------------------------

    const tokenSnapshot = await db
      .collection("users")
      .doc(safeRecipientUid)
      .collection("fcmTokens")
      .get();

    if (tokenSnapshot.empty) {
      return sendResponse(404, {
        success: false,
        message: "No registered notification devices found."
      });
    }


    // --------------------------------------
    // Collect and deduplicate tokens
    // --------------------------------------

    const tokenMap = new Map();

    tokenSnapshot.forEach(doc => {
      const tokenData = doc.data() || {};

      const token = tokenData.token || doc.id;

      if (
        typeof token === "string" &&
        token.length > 0 &&
        !tokenMap.has(token)
      ) {
        tokenMap.set(token, doc.ref);
      }
    });

    const tokenRecords = Array.from(
      tokenMap.entries()
    ).map(([token, ref]) => ({
      token,
      ref
    }));

    if (!tokenRecords.length) {
      return sendResponse(404, {
        success: false,
        message: "No valid FCM tokens found."
      });
    }


    // --------------------------------------
    // Prepare DATA-ONLY FCM PAYLOAD
    // --------------------------------------

    const notificationData = {
      title: safeTitle,
      body: safeBody,

      url: safeUrl,

      type: safeType,

      notificationId: safeNotificationId,

      tag: `notifyus-${safeNotificationId}`,

      icon: "/android-chrome-192x192.png"
    };


    // --------------------------------------
    // SEND IN BATCHES OF 500
    // --------------------------------------

    let successful = 0;
    let failed = 0;

    const invalidTokenReferences = [];

    const BATCH_SIZE = 500;

    for (
      let i = 0;
      i < tokenRecords.length;
      i += BATCH_SIZE
    ) {

      const currentBatch =
        tokenRecords.slice(i, i + BATCH_SIZE);

      const tokens = currentBatch.map(
        item => item.token
      );

      const result =
        await messaging.sendEachForMulticast({

          tokens,

          // Data-only payload.
          // Existing service worker displays it.
          data: notificationData,

          webpush: {
            headers: {
              Urgency: "high",
              TTL: "86400"
            }
          }
        });


      // ------------------------------------
      // Count successful and failed sends
      // ------------------------------------

      successful += result.successCount;
      failed += result.failureCount;


      // ------------------------------------
      // Identify invalid tokens
      // ------------------------------------

      result.responses.forEach(
        (sendResult, index) => {

          if (!sendResult.success) {

            const errorCode =
              sendResult.error?.code;

            if (
              errorCode ===
                "messaging/registration-token-not-registered" ||
              errorCode ===
                "messaging/invalid-registration-token"
            ) {
              invalidTokenReferences.push(
                currentBatch[index].ref
              );
            }
          }
        }
      );
    }


    // --------------------------------------
    // DELETE INVALID TOKENS
    // --------------------------------------

    const removedInvalidTokens =
      await removeInvalidTokens(
        invalidTokenReferences
      );


    // --------------------------------------
    // FINAL RESPONSE
    // --------------------------------------

    return sendResponse(200, {

      success: true,

      message:
        "NotifyUs push notification sending completed.",

      notificationId: safeNotificationId,

      type: safeType,

      totalDevices: tokenRecords.length,

      successful,

      failed,

      removedInvalidTokens

    });

  } catch (error) {

    console.error(
      "NotifyUs push notification error:",
      error
    );

    return sendResponse(500, {
      success: false,
      message: "Unable to send push notification."
    });
  }
};
