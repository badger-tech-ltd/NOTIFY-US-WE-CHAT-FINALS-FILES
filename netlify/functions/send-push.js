
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";

function initializeFirebaseAdmin() {
  if (getApps().length) return getApps()[0];

  const serviceAccountText = process.env.FIREBASE_SERVICE_ACCOUNT;

  if (!serviceAccountText) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT is not configured.");
  }

  const serviceAccount = JSON.parse(serviceAccountText);

  return initializeApp({
    credential: cert(serviceAccount)
  });
}

export const handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store"
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers };
  }

  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({
        success: false,
        message: "Method not allowed."
      })
    };
  }

  try {
    initializeFirebaseAdmin();

    const authorization =
      event.headers.authorization ||
      event.headers.Authorization;

    if (!authorization?.startsWith("Bearer ")) {
      return {
        statusCode: 401,
        headers,
        body: JSON.stringify({
          success: false,
          message: "Authentication required."
        })
      };
    }

    const idToken = authorization.substring(7);
    const decodedToken = await getAuth().verifyIdToken(idToken);
    const senderUid = decodedToken.uid;

    let requestData;

    try {
      requestData = JSON.parse(event.body || "{}");
    } catch {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({
          success: false,
          message: "Invalid JSON request."
        })
      };
    }

    const { recipientUid, title, body, url } = requestData;

    if (
      typeof recipientUid !== "string" ||
      typeof title !== "string" ||
      typeof body !== "string" ||
      !recipientUid.trim() ||
      !title.trim() ||
      !body.trim()
    ) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({
          success: false,
          message: "recipientUid, title and body are required."
        })
      };
    }

    // Initial testing: users can notify only themselves.
    if (senderUid !== recipientUid) {
      return {
        statusCode: 403,
        headers,
        body: JSON.stringify({
          success: false,
          message: "You can currently send notifications only to your own devices."
        })
      };
    }

    const safeTitle = title.trim().slice(0, 100);
    const safeBody = body.trim().slice(0, 500);

    const safeUrl =
      typeof url === "string" &&
      url.startsWith("/") &&
      !url.startsWith("//")
        ? url.slice(0, 500)
        : "/";

    const db = getFirestore();

    const tokenSnapshot = await db
      .collection("users")
      .doc(recipientUid)
      .collection("fcmTokens")
      .get();

    if (tokenSnapshot.empty) {
      return {
        statusCode: 404,
        headers,
        body: JSON.stringify({
          success: false,
          message: "No registered notification devices found."
        })
      };
    }

    const tokenDocuments = [];
    const tokens = [];

    tokenSnapshot.forEach((doc) => {
      const tokenData = doc.data() || {};
      const token = tokenData.token || doc.id;

      if (typeof token === "string" && token.length > 0) {
        tokens.push(token);
        tokenDocuments.push(doc.ref);
      }
    });

    if (!tokens.length) {
      return {
        statusCode: 404,
        headers,
        body: JSON.stringify({
          success: false,
          message: "No valid FCM tokens found."
        })
      };
    }

    const result = await getMessaging().sendEachForMulticast({
      tokens,

      // Data-only payload: service worker displays the notification.
      data: {
        title: safeTitle,
        body: safeBody,
        url: safeUrl
      },

      webpush: {
        headers: {
          Urgency: "high",
          TTL: "86400"
        }
      }
    });

    const deletionTasks = [];

    result.responses.forEach((response, index) => {
      if (!response.success) {
        const errorCode = response.error?.code;

        if (
          errorCode === "messaging/registration-token-not-registered" ||
          errorCode === "messaging/invalid-registration-token"
        ) {
          deletionTasks.push(tokenDocuments[index].delete());
        }
      }
    });

    await Promise.all(deletionTasks);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        success: true,
        message: "Push notification sending completed.",
        totalDevices: tokens.length,
        successful: result.successCount,
        failed: result.failureCount,
        removedInvalidTokens: deletionTasks.length
      })
    };

  } catch (error) {
    console.error("NotifyUs push error:", error);

    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        success: false,
        message: "Unable to send push notification."
      })
    };
  }
};
