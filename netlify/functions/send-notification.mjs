
// netlify/functions/send-notification.mjs
// ============================================================
// NOTIFYUS - SECURE PUSH NOTIFICATION DISPATCHER
// Firebase Admin SDK + Firestore + Firebase Cloud Messaging
//
// Supported events:
// 1. direct_message
// 2. group_message
// 3. community_notice
// 4. comment_on_notice
// 5. comment_on_post
// 6. badge_approved
// 7. verification_info_request
//
// Security:
// - Firebase ID token required.
// - Sender UID comes from verified token.
// - Recipients resolved server-side.
// - No client-supplied FCM tokens or recipient lists.
// - Data-only FCM payload.
// - Atomic event-level idempotency.
// ============================================================

import admin from "firebase-admin";

/* ============================================================
   1. FIREBASE INITIALIZATION
============================================================ */

if (!admin.apps.length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;

    if (!raw) {
        throw new Error(
            "FIREBASE_SERVICE_ACCOUNT environment variable is missing."
        );
    }

    let serviceAccount;

    try {
        serviceAccount = JSON.parse(raw);
    } catch {
        throw new Error(
            "FIREBASE_SERVICE_ACCOUNT contains invalid JSON."
        );
    }

    admin.initializeApp({
        credential: admin.credential.cert(serviceAccount)
    });
}

const db = admin.firestore();
const auth = admin.auth();
const messaging = admin.messaging();

const FieldValue = admin.firestore.FieldValue;
const FieldPath = admin.firestore.FieldPath;

const MAX_TOKENS = 500;
const IDEMPOTENCY_COLLECTION = "notification_dispatches";

const NOTICE_PERMISSIONS = new Set([
    "post_notices",
    "public_posts"
]);

const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map(email => email.trim().toLowerCase())
    .filter(Boolean);

/* ============================================================
   2. HTTP RESPONSE
============================================================ */

function respond(statusCode, data) {
    return {
        statusCode,
        headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
            "Access-Control-Allow-Methods": "POST, OPTIONS"
        },
        body: statusCode === 204
            ? ""
            : JSON.stringify(data)
    };
}

/* ============================================================
   3. INPUT VALIDATION AND SANITIZATION
============================================================ */

function validId(value) {
    return (
        typeof value === "string" &&
        value.length > 0 &&
        value.length <= 500 &&
        !value.includes("/")
    );
}

function cleanText(value, max = 160) {
    return String(value || "")
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .trim()
        .slice(0, max);
}

function safeLink(value) {
    if (typeof value !== "string") {
        return "/notifications.html";
    }

    if (
        value.startsWith("/") &&
        !value.startsWith("//") &&
        !value.includes("\\")
    ) {
        return value;
    }

    return "/notifications.html";
}

function isInvalidTokenError(error) {
    const code = error?.code || "";

    return (
        code === "messaging/invalid-registration-token" ||
        code === "messaging/registration-token-not-registered"
    );
}

/* ============================================================
   4. MAIN HTTP HANDLER
============================================================ */

export const handler = async event => {

    if (event.httpMethod === "OPTIONS") {
        return respond(204, {});
    }

    if (event.httpMethod !== "POST") {
        return respond(405, {
            success: false,
            message: "Method not allowed."
        });
    }

    const headers = event.headers || {};

    const authorization =
        headers.authorization ||
        headers.Authorization ||
        "";

    if (!authorization.startsWith("Bearer ")) {
        return respond(401, {
            success: false,
            message: "Firebase authentication required."
        });
    }

    let caller;

    try {
        const idToken = authorization.slice(7).trim();

        caller = await auth.verifyIdToken(idToken);

    } catch (error) {

        return respond(401, {
            success: false,
            message: "Invalid or expired Firebase ID token."
        });
    }

    let payload;

    try {
        payload = JSON.parse(event.body || "{}");

    } catch (error) {

        return respond(400, {
            success: false,
            message: "Invalid JSON request."
        });
    }

    if (
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload)
    ) {
        return respond(400, {
            success: false,
            message: "Invalid request body."
        });
    }

    const callerUid = caller.uid;
    const callerEmail = String(caller.email || "").toLowerCase();

    try {

        switch (payload.type) {

            case "direct_message":
                return await handleDirectMessage(
                    payload,
                    callerUid
                );

            case "group_message":
                return await handleGroupMessage(
                    payload,
                    callerUid
                );

            case "community_notice":
                return await handleCommunityNotice(
                    payload,
                    callerUid
                );

            case "comment_on_notice":
                return await handleCommentOnNotice(
                    payload,
                    callerUid
                );

            case "comment_on_post":
                return await handleCommentOnPost(
                    payload,
                    callerUid
                );

            case "badge_approved":
                return await handleBadgeApproved(
                    payload,
                    callerUid,
                    callerEmail,
                    caller
                );

            case "verification_info_request":
                return await handleVerificationInfo(
                    payload,
                    callerUid,
                    callerEmail,
                    caller
                );

            default:
                return respond(400, {
                    success: false,
                    message: "Unsupported notification event."
                });
        }

    } catch (error) {

        console.error(
            "NotifyUs notification error:",
            error.message
        );

        return respond(500, {
            success: false,
            message: "Notification processing failed."
        });
    }
};

/* ============================================================
   5. DIRECT MESSAGE
============================================================ */

async function handleDirectMessage(payload, callerUid) {

    const { conversationId, messageId } = payload;

    if (
        !validId(conversationId) ||
        !validId(messageId)
    ) {
        return respond(400, {
            success: false,
            message: "Invalid conversationId or messageId."
        });
    }

    const [conversationSnap, messageSnap] = await Promise.all([

        db.collection("conversations")
            .doc(conversationId)
            .get(),

        db.collection("messages")
            .doc(messageId)
            .get()
    ]);

    if (!conversationSnap.exists || !messageSnap.exists) {
        return respond(404, {
            success: false,
            message: "Conversation or message not found."
        });
    }

    const conversation = conversationSnap.data();
    const message = messageSnap.data();

    const participants = Array.isArray(conversation.participants)
        ? [...new Set(
            conversation.participants.filter(
                uid => typeof uid === "string" && uid.length > 0
            )
        )]
        : [];

    if (
        participants.length !== 2 ||
        !participants.includes(callerUid)
    ) {
        return respond(403, {
            success: false,
            message: "Invalid direct conversation membership."
        });
    }

    if (
        message.senderId !== callerUid ||
        message.conversationId !== conversationId
    ) {
        return respond(403, {
            success: false,
            message: "Message ownership verification failed."
        });
    }

    if (
        Array.isArray(message.participants) &&
        (
            message.participants.length !== 2 ||
            participants.some(
                uid => !message.participants.includes(uid)
            )
        )
    ) {
        return respond(403, {
            success: false,
            message: "Message participants do not match conversation."
        });
    }

    const recipientUid = participants.find(
        uid => uid !== callerUid
    );

    if (!recipientUid) {
        return respond(200, {
            success: true,
            sent: 0
        });
    }

    const senderName = cleanText(
        message.senderName || "New message",
        80
    );

    return dispatch({
        idempotencyKey: `direct_message_${messageId}`,

        recipientUids: [recipientUid],

        title: senderName,

        // Privacy: do not expose private message text on lock screens.
        body: "You have a new message.",

        data: {
            type: "direct_message",
            conversationId,
            messageId,
            link:
                `/inbox.html?type=direct&id=${encodeURIComponent(conversationId)}`
        }
    });
}

/* ============================================================
   6. GROUP MESSAGE
============================================================ */

async function handleGroupMessage(payload, callerUid) {

    const { groupId, messageId } = payload;

    if (!validId(groupId) || !validId(messageId)) {
        return respond(400, {
            success: false,
            message: "Invalid groupId or messageId."
        });
    }

    const groupRef = db.collection("groups").doc(groupId);

    const [
        groupSnap,
        messageSnap,
        callerMemberSnap
    ] = await Promise.all([

        groupRef.get(),

        db.collection("messages")
            .doc(messageId)
            .get(),

        groupRef.collection("members")
            .doc(callerUid)
            .get()
    ]);

    if (!groupSnap.exists || !messageSnap.exists) {
        return respond(404, {
            success: false,
            message: "Group or message not found."
        });
    }

    if (!callerMemberSnap.exists) {
        return respond(403, {
            success: false,
            message: "You are not a member of this group."
        });
    }

    const message = messageSnap.data();

    if (
        message.senderId !== callerUid ||
        message.groupId !== groupId
    ) {
        return respond(403, {
            success: false,
            message: "Group message verification failed."
        });
    }

    const membersSnap = await groupRef
        .collection("members")
        .get();

    const recipients = membersSnap.docs
        .map(doc => doc.id)
        .filter(uid => uid !== callerUid);

    const groupName = cleanText(
        groupSnap.data().name || "Group",
        80
    );

    const senderName = cleanText(
        message.senderName || "Someone",
        80
    );

    return dispatch({
        idempotencyKey: `group_message_${messageId}`,

        recipientUids: recipients,

        title: `${senderName} · ${groupName}`,

        body: buildPreview(message),

        data: {
            type: "group_message",
            groupId,
            messageId,
            link:
                `/inbox.html?type=group&id=${encodeURIComponent(groupId)}`
        }
    });
}

/* ============================================================
   7. COMMUNITY NOTICE
============================================================ */

async function handleCommunityNotice(payload, callerUid) {

    const { noticeId } = payload;

    if (!validId(noticeId)) {
        return respond(400, {
            success: false,
            message: "Invalid noticeId."
        });
    }

    const noticeSnap = await db.collection("notices")
        .doc(noticeId)
        .get();

    if (!noticeSnap.exists) {
        return respond(404, {
            success: false,
            message: "Notice not found."
        });
    }

    const notice = noticeSnap.data();

    if (notice.authorId !== callerUid) {
        return respond(403, {
            success: false,
            message: "You did not publish this notice."
        });
    }

    if (!validId(notice.communityId)) {
        return respond(400, {
            success: false,
            message: "Notice has no valid communityId."
        });
    }

    const authorised = await canPublishNotice(
        callerUid,
        notice.communityId
    );

    if (!authorised) {
        return respond(403, {
            success: false,
            message: "You do not have permission to publish notices."
        });
    }

    // Exclude the publisher from notification recipients.
    const recipients = (
        await getCommunityMembers(notice.communityId)
    ).filter(uid => uid !== callerUid);

    const title = cleanText(
        notice.title || "New Community Notice",
        100
    );

    const body = cleanText(
        notice.message ||
        notice.body ||
        notice.summary ||
        "A new community notice has been published.",
        160
    );

    return dispatch({
        idempotencyKey: `community_notice_${noticeId}`,

        recipientUids: recipients,

        title,
        body,

        data: {
            type: "community_notice",
            noticeId,
            communityId: notice.communityId,
            link:
                `/index.html#notice-${encodeURIComponent(noticeId)}`
        }
    });
}

/* ============================================================
   8. COMMENT ON NOTICE
============================================================ */

async function handleCommentOnNotice(payload, callerUid) {

    const { noticeId, commentId } = payload;

    if (
        !validId(noticeId) ||
        !validId(commentId)
    ) {
        return respond(400, {
            success: false,
            message: "Invalid noticeId or commentId."
        });
    }

    const noticeRef = db.collection("notices").doc(noticeId);

    const [noticeSnap, commentSnap] = await Promise.all([

        noticeRef.get(),

        noticeRef.collection("comments")
            .doc(commentId)
            .get()
    ]);

    if (!noticeSnap.exists || !commentSnap.exists) {
        return respond(404, {
            success: false,
            message: "Notice or comment not found."
        });
    }

    const notice = noticeSnap.data();
    const comment = commentSnap.data();

    if (comment.authorId !== callerUid) {
        return respond(403, {
            success: false,
            message: "Comment ownership verification failed."
        });
    }

    if (!notice.authorId || notice.authorId === callerUid) {
        return respond(200, {
            success: true,
            sent: 0
        });
    }

    return dispatch({
        idempotencyKey: `notice_comment_${commentId}`,

        recipientUids: [notice.authorId],

        title:
            `${cleanText(comment.authorName || "Someone", 80)} commented on your notice`,

        body: buildPreview({
            text: comment.text
        }),

        data: {
            type: "comment_on_notice",
            noticeId,
            commentId,
            link:
                `/index.html#notice-${encodeURIComponent(noticeId)}`
        }
    });
}

/* ============================================================
   9. COMMENT ON POST
============================================================ */

async function handleCommentOnPost(payload, callerUid) {

    const { postId, commentId } = payload;

    if (
        !validId(postId) ||
        !validId(commentId)
    ) {
        return respond(400, {
            success: false,
            message: "Invalid postId or commentId."
        });
    }

    const postRef = db.collection("posts").doc(postId);

    const [postSnap, commentSnap] = await Promise.all([

        postRef.get(),

        postRef.collection("comments")
            .doc(commentId)
            .get()
    ]);

    if (!postSnap.exists || !commentSnap.exists) {
        return respond(404, {
            success: false,
            message: "Post or comment not found."
        });
    }

    const post = postSnap.data();
    const comment = commentSnap.data();

    if (comment.authorId !== callerUid) {
        return respond(403, {
            success: false,
            message: "Comment ownership verification failed."
        });
    }

    if (!post.authorId || post.authorId === callerUid) {
        return respond(200, {
            success: true,
            sent: 0
        });
    }

    return dispatch({
        idempotencyKey: `post_comment_${commentId}`,

        recipientUids: [post.authorId],

        title:
            `${cleanText(comment.authorName || "Someone", 80)} commented on your post`,

        body: buildPreview({
            text: comment.text
        }),

        data: {
            type: "comment_on_post",
            postId,
            commentId,
            link:
                `/posts.html#post-${encodeURIComponent(postId)}`
        }
    });
}

/* ============================================================
   10. ADMIN AUTHORIZATION
============================================================ */

function isPlatformAdmin(caller) {

    // Preferred: Firebase custom claims.
    if (
        caller.admin === true ||
        caller.platformAdmin === true
    ) {
        return true;
    }

    // Backward compatibility with configured admin emails.
    const email = String(caller.email || "").toLowerCase();

    return Boolean(
        caller.email_verified &&
        ADMIN_EMAILS.includes(email)
    );
}

/* ============================================================
   11. BADGE APPROVAL
============================================================ */

async function handleBadgeApproved(
    payload,
    callerUid,
    callerEmail,
    caller
) {

    if (!isPlatformAdmin(caller)) {
        return respond(403, {
            success: false,
            message: "Platform administrator access required."
        });
    }

    const { userId, level } = payload;

    if (!validId(userId)) {
        return respond(400, {
            success: false,
            message: "Valid userId required."
        });
    }

    const safeLevel = cleanText(level || "verification", 50);

    return dispatch({
        idempotencyKey:
            `badge_approved_${userId}_${cleanText(level, 40)}`,

        recipientUids: [userId],

        title: "Badge Approved",

        body: `Your ${safeLevel} badge has been approved.`,

        data: {
            type: "badge_approved",
            level: cleanText(level, 40),
            link: "/profile.html"
        }
    });
}

/* ============================================================
   12. VERIFICATION INFORMATION REQUEST
============================================================ */

async function handleVerificationInfo(
    payload,
    callerUid,
    callerEmail,
    caller
) {

    if (!isPlatformAdmin(caller)) {
        return respond(403, {
            success: false,
            message: "Platform administrator access required."
        });
    }

    const { userId, message } = payload;

    if (
        !validId(userId) ||
        !cleanText(message, 180)
    ) {
        return respond(400, {
            success: false,
            message: "Valid userId and message required."
        });
    }

    const safeMessage = cleanText(message, 180);

    return dispatch({
        idempotencyKey:
            `verification_request_${userId}_${safeMessage}`,

        recipientUids: [userId],

        title: "Verification Information Requested",

        body: safeMessage,

        data: {
            type: "verification_info_request",
            link: "/get-verified.html"
        }
    });
}

/* ============================================================
   13. ORGANISATION RESOLUTION
============================================================ */

async function resolveOrganisation(communityId) {

    let orgSnap = await db.collection("organisations")
        .doc(communityId)
        .get();

    if (!orgSnap.exists) {

        const result = await db.collection("organisations")
            .where("id", "==", communityId)
            .limit(1)
            .get();

        if (!result.empty) {
            orgSnap = result.docs[0];
        }
    }

    return orgSnap;
}

/* ============================================================
   14. COMMUNITY PERMISSION CHECK
============================================================ */

async function canPublishNotice(uid, communityId) {

    const [userSnap, orgSnap] = await Promise.all([

        db.collection("users")
            .doc(uid)
            .get(),

        resolveOrganisation(communityId)
    ]);

    if (!userSnap.exists || !orgSnap.exists) {
        return false;
    }

    const user = userSnap.data();
    const org = orgSnap.data();

    if (org.founderId === uid) {
        return true;
    }

    const email = String(user.email || "").toLowerCase();

    if (!email) {
        return false;
    }

    const structure = Array.isArray(org.leadershipStructure)
        ? org.leadershipStructure
        : [];

    for (const level of structure) {

        if (!Array.isArray(level)) continue;

        for (const office of level) {

            if (!office || !office.occupantEmail) continue;

            if (
                String(office.occupantEmail).toLowerCase() !== email
            ) {
                continue;
            }

            const permissions = Array.isArray(office.permissions)
                ? office.permissions
                : [];

            if (
                permissions.some(permission =>
                    NOTICE_PERMISSIONS.has(permission)
                )
            ) {
                return true;
            }
        }
    }

    return false;
}

/* ============================================================
   15. COMMUNITY MEMBERS
============================================================ */

async function getCommunityMembers(communityId) {

    const orgSnap = await resolveOrganisation(communityId);

    const organisationIds = new Set([communityId]);

    if (orgSnap && orgSnap.exists) {

        const org = orgSnap.data();

        if (org.id) {
            organisationIds.add(org.id);
        }

        organisationIds.add(orgSnap.id);
    }

    const recipients = new Set();

    /*
       IMPORTANT:
       This implementation assumes the memberships collection
       uses these fields:

       {
           userId: "USER_UID",
           organisationId: "ORGANISATION_ID"
       }

       Confirm this against your live Firestore schema.
    */

    for (const organisationId of organisationIds) {

        let lastDocument = null;

        while (true) {

            let query = db.collection("memberships")
                .where("organisationId", "==", organisationId)
                .orderBy(FieldPath.documentId())
                .limit(400);

            if (lastDocument) {
                query = query.startAfter(lastDocument);
            }

            const snap = await query.get();

            if (snap.empty) break;

            snap.forEach(doc => {

                const uid = doc.data().userId;

                if (typeof uid === "string" && uid) {
                    recipients.add(uid);
                }
            });

            lastDocument = snap.docs[snap.docs.length - 1];

            if (snap.size < 400) break;
        }
    }

    return [...recipients];
}

/* ============================================================
   16. MESSAGE PREVIEW
============================================================ */

function buildPreview(message) {

    const text = cleanText(message.text, 160);

    if (text) {
        return text;
    }

    const mediaType = String(
        message.mediaType || ""
    ).toLowerCase();

    if (mediaType.startsWith("image")) {
        return "Sent you a photo.";
    }

    if (mediaType.startsWith("video")) {
        return "Sent you a video.";
    }

    if (mediaType.startsWith("audio")) {
        return "Sent you a voice message.";
    }

    if (message.mediaURL || message.fileURL) {
        return "Sent you an attachment.";
    }

    return "You have a new message.";
}

/* ============================================================
   17. LOAD AND DEDUPLICATE RECIPIENT TOKENS
============================================================ */

async function getRecipientTokens(recipientUids) {

    const tokenEntries = [];

    for (const uid of recipientUids) {

        const snap = await db.collection("users")
            .doc(uid)
            .collection("fcmTokens")
            .get();

        snap.forEach(doc => {

            const token = doc.data().token;

            if (
                typeof token === "string" &&
                token.trim()
            ) {
                tokenEntries.push({
                    token: token.trim(),
                    uid,
                    ref: doc.ref
                });
            }
        });
    }

    // A device token should only be sent once per event.
    const unique = new Map();

    for (const entry of tokenEntries) {

        if (!unique.has(entry.token)) {
            unique.set(entry.token, entry);
        }
    }

    return [...unique.values()];
}

/* ============================================================
   18. ATOMIC IDEMPOTENCY CLAIM
============================================================ */

/*
   States:

   processing:
   A request currently owns the event.

   completed:
   Delivery was processed. Do not send again.

   retryable:
   FCM definitively rejected every token. A later request
   can safely try the event again.

   uncertain:
   The outcome could not be established. Do not automatically
   resend because some devices may already have received it.

   completed_partial:
   Some tokens received the notification and others failed.
   Do not resend the entire event because that would duplicate
   notifications for successful devices.
*/

async function claimEvent(key) {

    const ref = db.collection(IDEMPOTENCY_COLLECTION)
        .doc(key);

    return db.runTransaction(async transaction => {

        const snap = await transaction.get(ref);

        if (snap.exists) {

            const existing = snap.data();

            if (existing.status === "retryable") {

                transaction.update(ref, {
                    status: "processing",
                    retryCount: FieldValue.increment(1),
                    processingAt: FieldValue.serverTimestamp(),
                    lastAttemptAt: FieldValue.serverTimestamp()
                });

                return {
                    claimed: true,
                    ref
                };
            }

            return {
                claimed: false,
                status: existing.status || "unknown",
                ref
            };
        }

        transaction.create(ref, {
            status: "processing",
            retryCount: 0,
            createdAt: FieldValue.serverTimestamp(),
            processingAt: FieldValue.serverTimestamp()
        });

        return {
            claimed: true,
            ref
        };
    });
}

/* ============================================================
   19. INVALID TOKEN CLEANUP
============================================================ */

async function removeInvalidToken(entry) {

    try {

        await entry.ref.delete();

        return true;

    } catch (error) {

        console.warn(
            "NotifyUs: Could not remove invalid FCM token:",
            error.message
        );

        return false;
    }
}

/* ============================================================
   20. PUSH DISPATCHER
============================================================ */

async function dispatch({
    idempotencyKey,
    recipientUids,
    title,
    body,
    data
}) {

    const key = String(idempotencyKey)
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .slice(0, 400);

    const recipients = [
        ...new Set(
            (recipientUids || []).filter(
                uid =>
                    typeof uid === "string" &&
                    uid.length > 0
            )
        )
    ];

    if (!recipients.length) {
        return respond(200, {
            success: true,
            sent: 0,
            message: "No notification recipients."
        });
    }

    /*
       IMPORTANT:
       Load tokens BEFORE claiming the event.

       This allows a later retry if the recipient registers
       their device after the original message was sent.
    */

    const entries = await getRecipientTokens(recipients);

    if (!entries.length) {

        return respond(200, {
            success: true,
            sent: 0,
            totalTokens: 0,
            recipients: recipients.length,
            message: "No registered devices for these recipients."
        });
    }

    // Claim only after at least one registered device exists.
    const claim = await claimEvent(key);

    if (!claim.claimed) {

        return respond(200, {
            success: true,
            duplicate: true,
            status: claim.status,
            message:
                "This notification event is already being processed or has been processed."
        });
    }

    let sent = 0;
    let failed = 0;
    let removed = 0;

    try {

        // Construct FCM data-only payload.
        const notificationData = {

            title: cleanText(
                title || "NotifyUs",
                100
            ),

            body: cleanText(
                body || "You have a new notification.",
                180
            )
        };

        for (const [field, value] of Object.entries(data || {})) {

            if (
                field === "title" ||
                field === "body"
            ) {
                continue;
            }

            notificationData[field] =
                String(value ?? "").slice(0, 1000);
        }

        notificationData.link = safeLink(
            notificationData.link
        );

        notificationData.dispatchedAt = String(Date.now());

        /*
           Send in batches of at most 500 tokens.
        */

        for (
            let i = 0;
            i < entries.length;
            i += MAX_TOKENS
        ) {

            const batchEntries = entries.slice(
                i,
                i + MAX_TOKENS
            );

            const tokens = batchEntries.map(
                entry => entry.token
            );

            /*
               If this call throws, the result may be uncertain.
               Do not blindly retry the same event.
            */

            const result = await messaging.sendEachForMulticast({

                tokens,

                data: notificationData,

                webpush: {
                    headers: {
                        Urgency: "high"
                    }
                }
            });

            sent += result.successCount;
            failed += result.failureCount;

            // Remove only tokens FCM confirms are invalid.
            for (
                let index = 0;
                index < result.responses.length;
                index++
            ) {

                const response = result.responses[index];

                if (response.success) {
                    continue;
                }

                if (isInvalidTokenError(response.error)) {

                    const entry = batchEntries[index];

                    const removedSuccessfully =
                        await removeInvalidToken(entry);

                    if (removedSuccessfully) {
                        removed++;
                    }
                }
            }
        }

        /*
           Determine final event status.

           All explicit failures:
           Safe to retry because FCM returned a response
           confirming that no token accepted the message.

           Partial success:
           Do not retry the whole event because successful
           devices would receive duplicates.
        */

        let finalStatus;

        if (sent === 0 && failed > 0) {
            finalStatus = "retryable";
        } else if (sent > 0 && failed > 0) {
            finalStatus = "completed_partial";
        } else {
            finalStatus = "completed";
        }

        await claim.ref.update({

            status: finalStatus,

            sent,
            failed,

            removedInvalidTokens: removed,

            recipientCount: recipients.length,
            totalTokens: entries.length,

            completedAt: FieldValue.serverTimestamp(),

            lastError: null
        });

        return respond(200, {

            success: sent > 0 || failed === 0,

            sent,
            failed,

            totalTokens: entries.length,
            recipients: recipients.length,

            removedInvalidTokens: removed,

            status: finalStatus,

            retryable: finalStatus === "retryable"
        });

    } catch (error) {

        /*
           A thrown FCM/network error can have an uncertain
           delivery outcome. Keep the event blocked from
           automatic retry to avoid duplicate notifications.
        */

        console.error(
            "NotifyUs FCM dispatch error:",
            error.message
        );

        await claim.ref.update({

            status: "uncertain",

            sent,
            failed,

            error: cleanText(error.message, 200),

            uncertainAt: FieldValue.serverTimestamp()

        }).catch(updateError => {

            console.error(
                "Could not update notification dispatch status:",
                updateError.message
            );
        });

        return respond(200, {

            success: false,

            sent,
            failed,

            status: "uncertain",

            message:
                "Notification delivery could not be confirmed. Automatic retry has been blocked to prevent duplicates."
        });
    }
}
