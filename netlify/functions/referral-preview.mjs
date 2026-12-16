
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const SITE_URL = "https://notifyuswechat.com";

const FALLBACK_IMAGE =
  "https://res.cloudinary.com/dp81zzxlh/image/upload/v1797400209/cytdlmcu2byquccoojmp.jpg";

function getDatabase() {
  if (!getApps().length) {
    const serviceAccountJSON = process.env.FIREBASE_SERVICE_ACCOUNT;

    if (!serviceAccountJSON) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT is not configured.");
    }

    const serviceAccount = JSON.parse(serviceAccountJSON);

    initializeApp({
      credential: cert(serviceAccount)
    });
  }

  return getFirestore();
}

function escapeHTML(value = "") {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

export default async (request, context) => {
  try {
    const username = String(context.params?.username || "")
      .trim()
      .replace(/^@/, "")
      .toLowerCase();

    if (!/^[a-z0-9_.-]{1,40}$/.test(username)) {
      return new Response("Invalid referral username.", {
        status: 400
      });
    }

    const db = getDatabase();

    // Look up the referrer's username.
    const usernameSnapshot = await db
      .collection("usernames")
      .doc(username)
      .get();

    let owner = null;

    if (usernameSnapshot.exists) {
      const usernameData = usernameSnapshot.data() || {};
      const uid = String(usernameData.uid || "").trim();

      if (uid) {
        const userSnapshot = await db
          .collection("users")
          .doc(uid)
          .get();

        if (userSnapshot.exists) {
          owner = userSnapshot.data();
        }
      }
    }

    const displayName = owner?.fullName || username;
    const profilePicture = owner?.photoURL || FALLBACK_IMAGE;

    const title = "Join NotifyUs WeChat";

    const description =
      `Invited by @${username}. Everything in one app. ` +
      "Connect with people, organisations and communities. " +
      "Communicate, collaborate, network, share updates, " +
      "discover opportunities and participate in activities.";

    const signupURL =
      `${SITE_URL}/signup.html?r=${encodeURIComponent(username)}`;

    const userAgent = request.headers.get("user-agent") || "";

    const isCrawler =
      /whatsapp|facebookexternalhit|facebot|twitterbot|telegrambot|linkedinbot|discordbot|slackbot/i
        .test(userAgent);

    // Give social-media crawlers the preview metadata.
    if (isCrawler) {
      const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">

<title>${escapeHTML(title)}</title>
<meta name="description" content="${escapeHTML(description)}">

<meta property="og:type" content="website">
<meta property="og:site_name" content="NotifyUs WeChat">
<meta property="og:title" content="${escapeHTML(title)}">
<meta property="og:description" content="${escapeHTML(description)}">
<meta property="og:url" content="${escapeHTML(request.url)}">
<meta property="og:image" content="${escapeHTML(profilePicture)}">
<meta property="og:image:secure_url" content="${escapeHTML(profilePicture)}">
<meta property="og:image:alt" content="${escapeHTML(displayName)} on NotifyUs WeChat">

<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHTML(title)}">
<meta name="twitter:description" content="${escapeHTML(description)}">
<meta name="twitter:image" content="${escapeHTML(profilePicture)}">
</head>
<body>
<p>You have been invited to join NotifyUs WeChat by @${escapeHTML(username)}.</p>
<a href="${escapeHTML(signupURL)}">Create your NotifyUs account</a>
</body>
</html>`;

      return new Response(html, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "public, max-age=300, s-maxage=300"
        }
      });
    }

    // Real visitors proceed to your existing signup page.
    return Response.redirect(signupURL, 302);

  } catch (error) {
    console.error("Referral preview error:", error);

    return new Response(
      "Unable to load this referral invitation. Please try again.",
      {
        status: 500,
        headers: {
          "Content-Type": "text/plain; charset=utf-8"
        }
      }
    );
  }
};

export const config = {
  path: "/ref/:username"
};
