
/* =========================================================
   NOTIFYUS LIVE FOOTBALL - YOUTUBE API BACKEND

   File: netlify/functions/football-live.mjs

   Environment variable:
   YOUTUBE_V3_API_KEY

   Supported actions:
   discover
   search
   details
   verify

   FEATURES:
   - Global live football discovery.
   - No country or region restriction.
   - Verifies that videos are actually live.
   - Excludes ended, upcoming and non-embeddable broadcasts.
   - Returns video and channel information.
   - Caches results to reduce YouTube API usage.
========================================================= */

const API_BASE = "https://www.googleapis.com/youtube/v3";

const REQUEST_TIMEOUT_MS = 15000;
const CACHE_TTL_MS = 45000;
const MAX_CACHE_SIZE = 100;

const localCache = new Map();
const inFlight = new Map();

/* =========================================================
   1. RESPONSE HELPERS
========================================================= */

function response(data, statusCode = 200) {
    return {
        statusCode,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type"
        },
        body: JSON.stringify(data)
    };
}

function getApiKey() {
    const key = process.env.YOUTUBE_V3_API_KEY;

    if (!key) {
        const error = new Error(
            "YOUTUBE_V3_API_KEY is missing from Netlify environment variables."
        );

        error.statusCode = 503;
        throw error;
    }

    return key;
}

function cleanText(value, max = 200) {
    return String(value || "").trim().slice(0, max);
}

function validVideoId(value) {
    return /^[a-zA-Z0-9_-]{11}$/.test(
        String(value || "")
    );
}

/* =========================================================
   2. CACHE SYSTEM
========================================================= */

function getCache(key) {
    const cached = localCache.get(key);

    if (!cached) return null;

    if (cached.expiresAt <= Date.now()) {
        localCache.delete(key);
        return null;
    }

    return cached.data;
}

function setCache(key, data) {
    localCache.set(key, {
        data,
        expiresAt: Date.now() + CACHE_TTL_MS
    });

    if (localCache.size > MAX_CACHE_SIZE) {
        const firstKey = localCache.keys().next().value;

        if (firstKey) {
            localCache.delete(firstKey);
        }
    }
}

async function cachedRequest(cacheKey, callback) {
    const cached = getCache(cacheKey);

    if (cached) {
        return {
            data: cached,
            cache: "HIT"
        };
    }

    if (inFlight.has(cacheKey)) {
        const data = await inFlight.get(cacheKey);

        return {
            data,
            cache: "COALESCED"
        };
    }

    const task = (async () => {
        const data = await callback();

        setCache(cacheKey, data);

        return data;
    })();

    inFlight.set(cacheKey, task);

    try {
        const data = await task;

        return {
            data,
            cache: "MISS"
        };

    } finally {
        inFlight.delete(cacheKey);
    }
}

/* =========================================================
   3. YOUTUBE API REQUEST
========================================================= */

async function youtubeRequest(endpoint, params = {}) {
    const url = new URL(`${API_BASE}/${endpoint}`);

    Object.entries({
        ...params,
        key: getApiKey()
    }).forEach(([name, value]) => {

        if (
            value !== undefined &&
            value !== null &&
            value !== ""
        ) {
            url.searchParams.set(name, String(value));
        }

    });

    const controller = new AbortController();

    const timeout = setTimeout(
        () => controller.abort(),
        REQUEST_TIMEOUT_MS
    );

    try {
        const res = await fetch(url.toString(), {
            method: "GET",
            signal: controller.signal
        });

        const data = await res.json();

        if (!res.ok || data.error) {
            const error = new Error(
                data?.error?.message ||
                "YouTube API request failed."
            );

            error.statusCode = res.status || 502;
            error.youtubeError = data?.error;

            throw error;
        }

        return data;

    } catch (error) {

        if (error.name === "AbortError") {
            const timeoutError = new Error(
                "YouTube API request timed out."
            );

            timeoutError.statusCode = 504;

            throw timeoutError;
        }

        throw error;

    } finally {
        clearTimeout(timeout);
    }
}

/* =========================================================
   4. FOOTBALL CONTENT FILTER
========================================================= */

const FOOTBALL_KEYWORDS = [
    "football",
    "soccer",
    "premier league",
    "champions league",
    "uefa",
    "fifa",
    "world cup",
    "europa league",
    "conference league",
    "la liga",
    "serie a",
    "bundesliga",
    "ligue 1",
    "fa cup",
    "carabao cup",
    "afcon",
    "africa cup of nations",
    "caf",
    "epl",
    "live match",
    "football match",
    "soccer match",
    "matchday",
    "women's football",
    "women football"
];

function isFootballContent(video) {
    const title = video.snippet?.title || "";
    const description = video.snippet?.description || "";
    const channel = video.snippet?.channelTitle || "";

    const text = `${title} ${description} ${channel}`
        .toLowerCase();

    return FOOTBALL_KEYWORDS.some(keyword =>
        text.includes(keyword)
    );
}

/* =========================================================
   5. FORMAT LIVE VIDEO
========================================================= */

function formatLiveVideo(video) {
    const snippet = video.snippet || {};
    const details = video.liveStreamingDetails || {};
    const statistics = video.statistics || {};
    const status = video.status || {};

    return {
        videoId: video.id,

        title: snippet.title || "",

        description: snippet.description || "",

        channelId: snippet.channelId || "",

        channelTitle: snippet.channelTitle || "",

        publishedAt: snippet.publishedAt || null,

        thumbnails: snippet.thumbnails || {},

        liveBroadcastContent:
            snippet.liveBroadcastContent || "none",

        actualStartTime:
            details.actualStartTime || null,

        actualEndTime:
            details.actualEndTime || null,

        scheduledStartTime:
            details.scheduledStartTime || null,

        concurrentViewers: Number(
            details.concurrentViewers || 0
        ),

        views: Number(
            statistics.viewCount || 0
        ),

        likes: Number(
            statistics.likeCount || 0
        ),

        embeddable: status.embeddable === true,

        privacyStatus:
            status.privacyStatus || "unknown",

        live: (
            snippet.liveBroadcastContent === "live" &&
            Boolean(details.actualStartTime) &&
            !details.actualEndTime
        ),

        watchUrl:
            `https://www.youtube.com/watch?v=${video.id}`,

        embedUrl:
            `https://www.youtube.com/embed/${video.id}`
    };
}

/* =========================================================
   6. VERIFY LIVE VIDEOS
========================================================= */

async function verifyLiveVideos(videoIds) {
    const ids = [
        ...new Set(
            videoIds.filter(validVideoId)
        )
    ].slice(0, 50);

    if (!ids.length) {
        return [];
    }

    const result = await youtubeRequest("videos", {
        part: "snippet,liveStreamingDetails,statistics,status",
        id: ids.join(",")
    });

    return (result.items || [])
        .map(formatLiveVideo)

        .filter(video =>

            // Must currently be live.
            video.live === true &&

            // Must be public.
            video.privacyStatus === "public" &&

            // Must be playable in an embedded player.
            video.embeddable === true &&

            // Must be football-related.
            isFootballContent(video)

        );
}

/* =========================================================
   7. DISCOVER LIVE FOOTBALL WORLDWIDE
========================================================= */

async function discoverFootball(params) {

    const query = cleanText(
        params.q || "football live match",
        150
    );

    const limit = Math.min(
        Math.max(
            parseInt(params.limit || "12", 10) || 12,
            1
        ),
        50
    );

    const order = [
        "relevance",
        "date",
        "viewCount",
        "rating"
    ].includes(params.order)
        ? params.order
        : "relevance";

    const cacheKey = [
        "discover",
        query.toLowerCase(),
        limit,
        order,
        params.pageToken || ""
    ].join(":");

    const cachedResult = await cachedRequest(
        cacheKey,
        async () => {

            /* -----------------------------------------
               A. SEARCH LIVE YOUTUBE BROADCASTS
            ----------------------------------------- */

            const search = await youtubeRequest("search", {
                part: "snippet",

                q: query,

                type: "video",

                eventType: "live",

                videoEmbeddable: "true",

                maxResults: limit,

                order,

                safeSearch: "moderate",

                pageToken: params.pageToken || undefined
            });

            const ids = (search.items || [])
                .map(item => item.id?.videoId)
                .filter(validVideoId);

            /* -----------------------------------------
               B. VERIFY ACTUAL LIVE STATUS
            ----------------------------------------- */

            const videos = await verifyLiveVideos(ids);

            return {
                success: true,

                query,

                total: videos.length,

                videos,

                liveStreams: videos,

                nextPageToken:
                    search.nextPageToken || null,

                pageInfo: search.pageInfo || null,

                checkedAt: new Date().toISOString()
            };
        }
    );

    return response({
        ...cachedResult.data,
        cache: cachedResult.cache
    });
}

/* =========================================================
   8. SEARCH LIVE FOOTBALL
   GET ?action=search&q=football live match
========================================================= */

async function searchFootball(params) {
    return discoverFootball(params);
}

/* =========================================================
   9. VERIFY LIVE VIDEOS
   GET ?action=verify&ids=VIDEO_ID,VIDEO_ID
========================================================= */

async function verifyVideosAction(params) {

    const rawIds = cleanText(
        params.ids || params.id,
        1000
    )
        .split(",")
        .map(id => id.trim())
        .filter(validVideoId);

    const ids = [...new Set(rawIds)].slice(0, 50);

    if (!ids.length) {
        return response({
            success: false,
            error: "Provide one or more valid YouTube video IDs."
        }, 400);
    }

    const cacheKey = `verify:${ids.slice().sort().join(",")}`;

    const cachedResult = await cachedRequest(
        cacheKey,
        async () => {

            const videos = await verifyLiveVideos(ids);

            return {
                success: true,
                total: videos.length,
                videos,
                liveStreams: videos,
                checkedAt: new Date().toISOString()
            };
        }
    );

    return response({
        ...cachedResult.data,
        cache: cachedResult.cache
    });
}

/* =========================================================
   10. GET LIVE VIDEO DETAILS
   GET ?action=details&id=VIDEO_ID
========================================================= */

async function liveVideoDetails(params) {

    const id = cleanText(params.id, 20);

    if (!validVideoId(id)) {
        return response({
            success: false,
            error: "A valid YouTube video ID is required."
        }, 400);
    }

    const cacheKey = `details:${id}`;

    const cachedResult = await cachedRequest(
        cacheKey,
        async () => {

            const result = await youtubeRequest("videos", {
                part: "snippet,liveStreamingDetails,statistics,status",
                id
            });

            const video = result.items?.[0];

            if (!video) {
                return {
                    success: false,
                    error: "Live video not found or unavailable."
                };
            }

            const formatted = formatLiveVideo(video);

            return {
                success: true,
                video: formatted
            };
        }
    );

    return response({
        ...cachedResult.data,
        cache: cachedResult.cache
    }, cachedResult.data.success ? 200 : 404);
}

/* =========================================================
   11. MAIN NETLIFY HANDLER
========================================================= */

export const handler = async (event) => {

    if (event.httpMethod === "OPTIONS") {
        return response({
            success: true
        });
    }

    if (event.httpMethod !== "GET") {
        return response({
            success: false,
            error: "Only GET requests are supported."
        }, 405);
    }

    try {

        const params = event.queryStringParameters || {};

        const action = cleanText(
            params.action || "discover",
            30
        ).toLowerCase();

        switch (action) {

            case "discover":
                return await discoverFootball(params);

            case "search":
                return await searchFootball(params);

            case "details":
                return await liveVideoDetails(params);

            case "verify":
                return await verifyVideosAction(params);

            default:
                return response({
                    success: false,

                    error: "Invalid action.",

                    availableActions: [
                        "discover",
                        "search",
                        "details",
                        "verify"
                    ]
                }, 400);
        }

    } catch (error) {

        console.error(
            "NotifyUs Live Football Error:",
            error
        );

        return response({
            success: false,

            error: error.message ||
                "Live football service is temporarily unavailable.",

            details: error.youtubeError || undefined

        }, error.statusCode || 500);
    }
};
