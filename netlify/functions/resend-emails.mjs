
/**
 * ============================================================
 * NOTIFYUS WE CHAT — CENTRAL EMAIL SERVICE
 * ============================================================
 *
 * File:
 * netlify/functions/resend-emails.mjs
 *
 * Sending endpoint:
 * /.netlify/functions/resend-emails
 *
 * Webhook endpoint:
 * /.netlify/functions/resend-emails?webhook=1
 *
 * Provider: Resend
 * Hosting: Netlify Functions
 * Logging: Netlify Blobs
 * Anti-spam: Cloudflare Turnstile
 *
 * No Firebase login required.
 * No Resend API key exposed to browsers.
 *
 * IMPORTANT:
 * Public sending must be protected by Turnstile,
 * server-side quotas and appropriate monitoring.
 * ============================================================
 */

import { getStore } from "@netlify/blobs";

// ============================================================
// 1. CONFIGURATION
// ============================================================

const CONFIG = {
    RESEND_URL: "https://api.resend.com/emails",

    MAX_BODY_SIZE: 5_000_000,

    MAX_RECIPIENTS: 5,

    MAX_ATTACHMENTS: 5,

    MAX_ATTACHMENT_SIZE: 3_000_000,

    MAX_SUBJECT_LENGTH: 200,

    MAX_CONTENT_LENGTH: 500_000,

    // Basic per-IP daily limit.
    DAILY_LIMIT: 30,

    // Limit repeated sends in a short period.
    BURST_LIMIT: 5,

    BURST_WINDOW: 60,

    // Webhook timestamps older than this are rejected.
    WEBHOOK_TOLERANCE: 300
};

// ============================================================
// 2. ENVIRONMENT VARIABLES
// ============================================================

function env(name) {
    return process.env[name]?.trim() || "";
}

function getSender() {
    const sender = env("RESEND_FROM_EMAIL");

    if (!sender) {
        throw new Error("RESEND_FROM_EMAIL is not configured.");
    }

    return sender;
}

function getApiKey() {
    const key = env("RESEND_EMAIL_API");

    if (!key) {
        throw new Error("RESEND_EMAIL_API is not configured.");
    }

    return key;
}

// ============================================================
// 3. STORAGE
// ============================================================

function getEmailStore() {
    return getStore("notifyus-email-service");
}

async function saveRecord(key, data) {
    const store = getEmailStore();

    await store.setJSON(key, data);
}

async function readRecord(key) {
    const store = getEmailStore();

    return await store.get(key, {
        type: "json"
    });
}

// ============================================================
// 4. RESPONSE HELPERS
// ============================================================

function jsonResponse(status, data, headers = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            ...headers
        }
    });
}

function successResponse(data, cors) {
    return jsonResponse(200, {
        success: true,
        ...data
    }, cors);
}

function errorResponse(status, message, cors) {
    return jsonResponse(status, {
        success: false,
        message
    }, cors);
}

// ============================================================
// 5. CORS — CROSS-PLATFORM ACCESS
// ============================================================

function corsHeaders() {
    return {
        "Access-Control-Allow-Origin": "*",

        "Access-Control-Allow-Methods":
            "POST, OPTIONS",

        "Access-Control-Allow-Headers":
            "Content-Type, Authorization",

        "Access-Control-Max-Age": "86400"
    };
}

/*
 * This endpoint intentionally supports different origins.
 *
 * CORS is not authentication or abuse protection.
 * Turnstile and server-side limits protect the sending service.
 */

// ============================================================
// 6. VALIDATION
// ============================================================

function isValidEmail(email) {
    if (typeof email !== "string") return false;

    if (email.length > 254) return false;

    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function cleanString(value, maxLength) {
    if (typeof value !== "string") {
        throw new Error("Invalid text value.");
    }

    const cleaned = value.trim();

    if (!cleaned || cleaned.length > maxLength) {
        throw new Error("Text is empty or exceeds the permitted length.");
    }

    return cleaned;
}

function normalizeRecipients(value, required = true) {
    if (value === undefined || value === null || value === "") {
        if (required) {
            throw new Error("Recipient email is required.");
        }

        return undefined;
    }

    const list = Array.isArray(value) ? value : [value];

    if (
        list.length === 0 ||
        list.length > CONFIG.MAX_RECIPIENTS
    ) {
        throw new Error(
            `A maximum of ${CONFIG.MAX_RECIPIENTS} recipients is allowed.`
        );
    }

    const normalized = list.map(email => {
        if (!isValidEmail(email)) {
            throw new Error("An invalid recipient email was supplied.");
        }

        return email.trim().toLowerCase();
    });

    return [...new Set(normalized)];
}

// ============================================================
// 7. CLOUDFLARE TURNSTILE VERIFICATION
// ============================================================

async function verifyTurnstile(token, ip) {
    const secret = env("TURNSTILE_SECRET_KEY");

    if (!secret) {
        throw new Error("Anti-spam verification is not configured.");
    }

    if (typeof token !== "string" || !token.trim()) {
        throw new Error("Please complete the security verification.");
    }

    const body = new URLSearchParams({
        secret,
        response: token.trim()
    });

    if (ip && ip !== "unknown") {
        body.set("remoteip", ip);
    }

    const response = await fetch(
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
        {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body
        }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
        throw new Error(
            "Security verification failed. Please try again."
        );
    }

    // Optional hostname restriction.
    const allowedHosts = env("TURNSTILE_ALLOWED_HOSTNAMES")
        .split(",")
        .map(host => host.trim().toLowerCase())
        .filter(Boolean);

    if (
        allowedHosts.length &&
        !allowedHosts.includes(
            String(result.hostname || "").toLowerCase()
        )
    ) {
        throw new Error("Unrecognized website hostname.");
    }

    return true;
}

// ============================================================
// 8. CLIENT IP DETECTION
// ============================================================

function getClientIP(request) {
    return (
        request.headers.get("x-nf-client-connection-ip") ||
        request.headers.get("cf-connecting-ip") ||
        "unknown"
    );
}

// ============================================================
// 9. SERVER-SIDE RATE LIMITING
// ============================================================

async function enforceRateLimit(ip) {
    if (!ip || ip === "unknown") {
        throw new Error("Unable to verify your network address.");
    }

    const store = getEmailStore();

    const now = Date.now();

    const day = new Date().toISOString().slice(0, 10);

    const safeIP = ip.replace(/[^a-zA-Z0-9_-]/g, "_");

    const dailyKey = `limit:daily:${day}:${safeIP}`;

    const burstKey = `limit:burst:${safeIP}`;

    const daily = await store.get(dailyKey, {
        type: "json"
    }) || {
        count: 0
    };

    if (daily.count >= CONFIG.DAILY_LIMIT) {
        throw new Error(
            "Daily email limit reached. Please try again tomorrow."
        );
    }

    const burst = await store.get(burstKey, {
        type: "json"
    }) || {
        count: 0,
        started: now
    };

    let nextBurst = burst;

    if (
        now - burst.started >
        CONFIG.BURST_WINDOW * 1000
    ) {
        nextBurst = {
            count: 0,
            started: now
        };
    }

    if (nextBurst.count >= CONFIG.BURST_LIMIT) {
        throw new Error(
            "Too many emails sent recently. Please wait a minute."
        );
    }

    /*
     * Netlify Blobs does not provide atomic increments.
     * This is a basic abuse-control layer, not a strict
     * high-concurrency quota system.
     */

    await store.setJSON(dailyKey, {
        count: daily.count + 1,
        updatedAt: new Date().toISOString()
    });

    await store.setJSON(burstKey, {
        count: nextBurst.count + 1,
        started: nextBurst.started
    });
}

// ============================================================
// 10. ATTACHMENTS
// ============================================================

function validateAttachments(files) {
    if (files === undefined) return undefined;

    if (
        !Array.isArray(files) ||
        files.length > CONFIG.MAX_ATTACHMENTS
    ) {
        throw new Error("Invalid attachment list.");
    }

    let totalSize = 0;

    return files.map(file => {
        if (
            !file ||
            typeof file.filename !== "string" ||
            typeof file.content !== "string"
        ) {
            throw new Error("Invalid attachment.");
        }

        const filename = file.filename.trim();

        if (
            !filename ||
            filename.length > 150 ||
            /[/\\\r\n]/.test(filename)
        ) {
            throw new Error("Invalid attachment filename.");
        }

        const content = file.content;

        if (
            !content ||
            content.length % 4 !== 0 ||
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(content)
        ) {
            throw new Error("Attachment must contain valid Base64.");
        }

        const size = Math.floor(content.length * 3 / 4);

        if (size > CONFIG.MAX_ATTACHMENT_SIZE) {
            throw new Error("An attachment exceeds the permitted size.");
        }

        totalSize += size;

        if (totalSize > CONFIG.MAX_ATTACHMENT_SIZE) {
            throw new Error("Total attachment size is too large.");
        }

        return {
            filename,
            content
        };
    });
}

// ============================================================
// 11. EMAIL CONTENT
// ============================================================

function buildEmailPayload(body) {
    const to = normalizeRecipients(body.to);

    const cc = normalizeRecipients(body.cc, false);

    const bcc = normalizeRecipients(body.bcc, false);

    const subject = cleanString(
        body.subject,
        CONFIG.MAX_SUBJECT_LENGTH
    );

    const html = body.html;

    const text = body.text;

    if (
        html !== undefined &&
        typeof html !== "string"
    ) {
        throw new Error("HTML content must be a string.");
    }

    if (
        text !== undefined &&
        typeof text !== "string"
    ) {
        throw new Error("Plain text content must be a string.");
    }

    if (
        !html?.trim() &&
        !text?.trim()
    ) {
        throw new Error("Email message cannot be empty.");
    }

    if (
        (html?.length || 0) > CONFIG.MAX_CONTENT_LENGTH ||
        (text?.length || 0) > CONFIG.MAX_CONTENT_LENGTH
    ) {
        throw new Error("Email message is too large.");
    }

    if (
        (cc || []).some(email => to.includes(email)) ||
        (bcc || []).some(email =>
            to.includes(email) || cc?.includes(email)
        )
    ) {
        throw new Error("Duplicate recipients across recipient fields.");
    }

    const payload = {
        from: getSender(),
        to,
        subject
    };

    if (cc) payload.cc = cc;

    if (bcc) payload.bcc = bcc;

    if (html?.trim()) payload.html = html;

    if (text?.trim()) payload.text = text;

    if (body.replyTo !== undefined) {
        if (!isValidEmail(body.replyTo)) {
            throw new Error("Invalid reply-to email.");
        }

        payload.reply_to = body.replyTo.trim();
    }

    const attachments = validateAttachments(body.attachments);

    if (attachments) {
        payload.attachments = attachments;
    }

    return {
        payload,
        subject,
        recipients: [...to, ...(cc || []), ...(bcc || [])]
    };
}

// ============================================================
// 12. RESEND API
// ============================================================

async function sendThroughResend(payload) {
    const response = await fetch(CONFIG.RESEND_URL, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${getApiKey()}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
    });

    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
        console.error("Resend rejected request:", {
            status: response.status,
            message: result.message
        });

        const error = new Error(
            result.message || "Resend could not accept the email."
        );

        error.statusCode =
            response.status === 429 ? 429 : 502;

        throw error;
    }

    if (!result.id) {
        throw new Error("Resend returned no email ID.");
    }

    return result;
}

// ============================================================
// 13. EMAIL HISTORY
// ============================================================

async function recordEmail({
    emailID,
    recipients,
    subject,
    status,
    sourceIP
}) {
    const record = {
        emailID,
        recipients,
        subject,
        status,

        provider: "Resend",

        createdAt: new Date().toISOString(),

        updatedAt: new Date().toISOString(),

        sourceIP
    };

    // Do not store the full email body or attachments.
    await saveRecord(`email:${emailID}`, record);

    return record;
}

// ============================================================
// 14. MAIN EMAIL SENDING ACTION
// ============================================================

async function handleSend(request, body) {
    const ip = getClientIP(request);

    // Security verification.
    await verifyTurnstile(body.turnstileToken, ip);

    // Server-side limits.
    await enforceRateLimit(ip);

    // Prepare validated email.
    const {
        payload,
        subject,
        recipients
    } = buildEmailPayload(body);

    // Send.
    const result = await sendThroughResend(payload);

    // Record accepted request.
    await recordEmail({
        emailID: result.id,
        recipients,
        subject,
        status: "accepted",
        sourceIP: ip
    });

    return {
        emailID: result.id,
        recipients,
        subject,
        status: "accepted",
        message: "Email successfully submitted to Resend."
    };
}

// ============================================================
// 15. WEBHOOK SIGNATURE VERIFICATION
// ============================================================

function decodeBase64(value) {
    const binary = atob(value);

    return Uint8Array.from(
        binary,
        char => char.charCodeAt(0)
    );
}

function bytesToBase64(bytes) {
    let binary = "";

    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }

    return btoa(binary);
}

function safeEqual(a, b) {
    if (a.length !== b.length) return false;

    let difference = 0;

    for (let i = 0; i < a.length; i++) {
        difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }

    return difference === 0;
}

async function verifyWebhookSignature(request, rawBody) {
    const secret = env("RESEND_WEBHOOK_SECRET");

    if (!secret) {
        throw new Error("Webhook secret is not configured.");
    }

    const messageID = request.headers.get("svix-id");

    const timestamp = request.headers.get("svix-timestamp");

    const signatureHeader = request.headers.get("svix-signature");

    if (!messageID || !timestamp || !signatureHeader) {
        throw new Error("Missing webhook signature headers.");
    }

    const timestampNumber = Number(timestamp);

    if (!Number.isFinite(timestampNumber)) {
        throw new Error("Invalid webhook timestamp.");
    }

    const now = Math.floor(Date.now() / 1000);

    if (
        Math.abs(now - timestampNumber) >
        CONFIG.WEBHOOK_TOLERANCE
    ) {
        throw new Error("Webhook timestamp expired.");
    }

    const encodedSecret = secret.replace(/^whsec_/, "");

    const secretBytes = decodeBase64(encodedSecret);

    const key = await crypto.subtle.importKey(
        "raw",
        secretBytes,
        {
            name: "HMAC",
            hash: "SHA-256"
        },
        false,
        ["sign"]
    );

    const signedContent =
        `${messageID}.${timestamp}.${rawBody}`;

    const signature = await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(signedContent)
    );

    const expected = bytesToBase64(
        new Uint8Array(signature)
    );

    const valid = signatureHeader
        .split(" ")
        .filter(part => part.startsWith("v1,"))
        .some(part =>
            safeEqual(part.slice(3), expected)
        );

    if (!valid) {
        throw new Error("Invalid webhook signature.");
    }

    return messageID;
}

// ============================================================
// 16. DELIVERY WEBHOOK PROCESSING
// ============================================================

async function handleWebhook(request) {
    const rawBody = await request.text();

    if (rawBody.length > CONFIG.MAX_BODY_SIZE) {
        throw new Error("Webhook payload is too large.");
    }

    const webhookID = await verifyWebhookSignature(
        request,
        rawBody
    );

    // Ignore previously processed webhook IDs.
    const existing = await readRecord(
        `webhook:${webhookID}`
    );

    if (existing) {
        return {
            received: true,
            duplicate: true
        };
    }

    let event;

    try {
        event = JSON.parse(rawBody);
    } catch {
        throw new Error("Invalid webhook JSON.");
    }

    const eventType = event.type;

    const emailID = event.data?.email_id;

    if (!eventType || !emailID) {
        throw new Error("Incomplete webhook event.");
    }

    const recordKey = `email:${emailID}`;

    const existingRecord = await readRecord(recordKey);

    const record = existingRecord || {
        emailID,
        recipients: event.data?.to || [],
        subject: event.data?.subject || "",
        createdAt: new Date().toISOString()
    };

    const statusMap = {
        "email.sent": "sent",
        "email.delivered": "delivered",
        "email.delivery_delayed": "delayed",
        "email.bounced": "bounced",
        "email.complained": "complained",
        "email.failed": "failed",
        "email.suppressed": "suppressed",
        "email.opened": "opened",
        "email.clicked": "clicked"
    };

    const newStatus = statusMap[eventType];

    if (newStatus) {
        record.status = newStatus;
    }

    record.lastEvent = eventType;

    record.updatedAt = new Date().toISOString();

    record.events = [
        ...(record.events || []).slice(-19),
        {
            type: eventType,
            occurredAt: new Date().toISOString()
        }
    ];

    await saveRecord(recordKey, record);

    await saveRecord(`webhook:${webhookID}`, {
        eventType,
        emailID,
        processedAt: new Date().toISOString()
    });

    return {
        received: true,
        eventType,
        emailID
    };
}

// ============================================================
// 17. ERROR STATUS CLASSIFICATION
// ============================================================

function classifyError(error) {
    if (error.statusCode) return error.statusCode;

    const message = error.message || "";

    if (
        /security verification|turnstile|captcha/i.test(message)
    ) return 403;

    if (
        /too many|daily email limit|wait a minute/i.test(message)
    ) return 429;

    if (
        /required|invalid|empty|exceeds|too large|cannot be empty|maximum|duplicate|base64|filename|address|length|unrecognized/i.test(message)
    ) return 400;

    if (
        /not configured/i.test(message)
    ) return 503;

    return 500;
}

// ============================================================
// 18. NETLIFY FUNCTION ENTRY POINT
// ============================================================

export default async function handler(request, context) {
    const cors = corsHeaders();

    // --------------------------------------------------------
    // OPTIONS
    // --------------------------------------------------------

    if (request.method === "OPTIONS") {
        return new Response(null, {
            status: 204,
            headers: cors
        });
    }

    // --------------------------------------------------------
    // ONLY POST
    // --------------------------------------------------------

    if (request.method !== "POST") {
        return errorResponse(
            405,
            "Only POST requests are supported.",
            cors
        );
    }

    // --------------------------------------------------------
    // BODY SIZE
    // --------------------------------------------------------

    const contentLength = Number(
        request.headers.get("content-length") || 0
    );

    if (contentLength > CONFIG.MAX_BODY_SIZE) {
        return errorResponse(
            413,
            "Request payload is too large.",
            cors
        );
    }

    try {
        // ----------------------------------------------------
        // WEBHOOK MODE
        // ----------------------------------------------------

        const url = new URL(request.url);

        if (url.searchParams.get("webhook") === "1") {
            const result = await handleWebhook(request);

            return successResponse(result, cors);
        }

        // ----------------------------------------------------
        // EMAIL SENDING MODE
        // ----------------------------------------------------

        const rawBody = await request.text();

        if (rawBody.length > CONFIG.MAX_BODY_SIZE) {
            return errorResponse(
                413,
                "Request payload is too large.",
                cors
            );
        }

        let body;

        try {
            body = JSON.parse(rawBody);
        } catch {
            return errorResponse(
                400,
                "Invalid JSON.",
                cors
            );
        }

        if (
            !body ||
            typeof body !== "object" ||
            Array.isArray(body)
        ) {
            return errorResponse(
                400,
                "Invalid request data.",
                cors
            );
        }

        const result = await handleSend(request, body);

        return successResponse(result, cors);

    } catch (error) {
        console.error(
            "NotifyUs Email Service:",
            error.message
        );

        return errorResponse(
            classifyError(error),
            error.message || "Email service error.",
            cors
        );
    }
}
