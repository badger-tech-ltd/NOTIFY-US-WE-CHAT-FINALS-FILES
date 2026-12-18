
/* =========================================================
   NOTIFYUS MOVIES - YOUTUBE API BACKEND
   File: netlify/functions/movies.mjs

   Environment variable:
   YOUTUBE_V3_API_KEY

   Supported actions:
   search
   details
   channels
   discover
========================================================= */

const API_BASE = "https://www.googleapis.com/youtube/v3";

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
        throw new Error(
            "YOUTUBE_V3_API_KEY is missing from Netlify environment variables."
        );
    }

    return key;
}

function cleanText(value, max = 200) {
    return String(value || "").trim().slice(0, max);
}

function validVideoId(value) {
    return /^[a-zA-Z0-9_-]{11}$/.test(String(value || ""));
}

function validChannelId(value) {
    return /^UC[a-zA-Z0-9_-]{20,}$/.test(String(value || ""));
}

function durationToSeconds(duration = "") {
    const match = duration.match(
        /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/
    );

    if (!match) return 0;

    return (
        Number(match[1] || 0) * 3600 +
        Number(match[2] || 0) * 60 +
        Number(match[3] || 0)
    );
}

/* =========================================================
   2. YOUTUBE API REQUEST
========================================================= */

async function youtubeRequest(endpoint, params = {}) {
    const url = new URL(`${API_BASE}/${endpoint}`);

    Object.entries({
        ...params,
        key: getApiKey()
    }).forEach(([key, value]) => {
        if (
            value !== undefined &&
            value !== null &&
            value !== ""
        ) {
            url.searchParams.set(key, String(value));
        }
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    try {
        const res = await fetch(url.toString(), {
            method: "GET",
            signal: controller.signal
        });

        const data = await res.json();

        if (!res.ok || data.error) {
            const error = new Error(
                data?.error?.message || "YouTube API request failed."
            );

            error.statusCode = res.status || 502;
            error.youtubeError = data?.error;

            throw error;
        }

        return data;

    } finally {
        clearTimeout(timeout);
    }
}

/* =========================================================
   3. SEARCH MOVIES
   GET ?action=search&q=full action movie
========================================================= */

async function searchMovies(params) {
    const query = cleanText(params.q);

    if (!query) {
        return response({
            success: false,
            error: "Enter a movie search term."
        }, 400);
    }

    const limit = Math.min(
        Math.max(parseInt(params.limit || "20", 10) || 20, 1),
        50
    );

    const search = await youtubeRequest("search", {
        part: "snippet",
        q: query,
        type: "video",
        videoDuration: "long",
        videoEmbeddable: "true",
        maxResults: limit,
        order: params.order || "relevance",
        pageToken: params.pageToken || undefined,
        regionCode: params.region || "UG",
        safeSearch: "moderate"
    });

    const ids = (search.items || [])
        .map(item => item.id?.videoId)
        .filter(Boolean);

    if (!ids.length) {
        return response({
            success: true,
            total: 0,
            movies: [],
            nextPageToken: null
        });
    }

    const result = await youtubeRequest("videos", {
        part: "snippet,contentDetails,statistics,status",
        id: ids.join(",")
    });

    const movies = (result.items || [])
        .map(video => ({
            videoId: video.id,
            title: video.snippet?.title || "",
            description: video.snippet?.description || "",
            channelId: video.snippet?.channelId || "",
            channelTitle: video.snippet?.channelTitle || "",
            publishedAt: video.snippet?.publishedAt || null,
            thumbnails: video.snippet?.thumbnails || {},
            duration: video.contentDetails?.duration || null,
            durationSeconds: durationToSeconds(
                video.contentDetails?.duration
            ),
            views: Number(video.statistics?.viewCount || 0),
            likes: Number(video.statistics?.likeCount || 0),
            embeddable: video.status?.embeddable === true,
            privacyStatus: video.status?.privacyStatus || "unknown"
        }))
        .filter(movie =>
            movie.durationSeconds >= 2400 &&
            movie.embeddable &&
            movie.privacyStatus === "public"
        );

    return response({
        success: true,
        total: movies.length,
        movies,
        nextPageToken: search.nextPageToken || null
    });
}

/* =========================================================
   4. GET MOVIE DETAILS
   GET ?action=details&id=VIDEO_ID
========================================================= */

async function movieDetails(params) {
    const id = params.id;

    if (!validVideoId(id)) {
        return response({
            success: false,
            error: "A valid YouTube video ID is required."
        }, 400);
    }

    const result = await youtubeRequest("videos", {
        part: "snippet,contentDetails,statistics,status",
        id
    });

    const video = result.items?.[0];

    if (!video) {
        return response({
            success: false,
            error: "Movie not found or unavailable."
        }, 404);
    }

    return response({
        success: true,
        movie: {
            videoId: video.id,
            title: video.snippet?.title || "",
            description: video.snippet?.description || "",
            channelId: video.snippet?.channelId || "",
            channelTitle: video.snippet?.channelTitle || "",
            publishedAt: video.snippet?.publishedAt || null,
            categoryId: video.snippet?.categoryId || null,
            tags: video.snippet?.tags || [],
            thumbnails: video.snippet?.thumbnails || {},
            duration: video.contentDetails?.duration || null,
            durationSeconds: durationToSeconds(
                video.contentDetails?.duration
            ),
            views: Number(video.statistics?.viewCount || 0),
            likes: Number(video.statistics?.likeCount || 0),
            embeddable: video.status?.embeddable === true,
            privacyStatus: video.status?.privacyStatus || "unknown"
        }
    });
}

/* =========================================================
   5. GET CHANNEL INFORMATION
   GET ?action=channels&ids=CHANNEL_ID
========================================================= */

async function channelDetails(params) {
    const ids = String(params.ids || "")
        .split(",")
        .map(id => id.trim())
        .filter(validChannelId)
        .slice(0, 50);

    if (!ids.length) {
        return response({
            success: false,
            error: "Provide valid YouTube channel IDs."
        }, 400);
    }

    const result = await youtubeRequest("channels", {
        part: "snippet,contentDetails,statistics,brandingSettings",
        id: ids.join(",")
    });

    const channels = (result.items || []).map(channel => ({
        channelId: channel.id,
        name: channel.snippet?.title || "",
        description: channel.snippet?.description || "",
        country: channel.snippet?.country || null,
        publishedAt: channel.snippet?.publishedAt || null,
        thumbnails: channel.snippet?.thumbnails || {},
        subscribers: Number(
            channel.statistics?.subscriberCount || 0
        ),
        totalViews: Number(
            channel.statistics?.viewCount || 0
        ),
        videoCount: Number(
            channel.statistics?.videoCount || 0
        ),
        uploadsPlaylistId:
            channel.contentDetails?.relatedPlaylists?.uploads || null
    }));

    return response({
        success: true,
        total: channels.length,
        channels
    });
}

/* =========================================================
   6. DISCOVER MOVIES AND CHANNELS
   GET ?action=discover&q=full African movie
========================================================= */

async function discoverMovies(params) {
    const query = cleanText(
        params.q || "full length movie"
    );

    const limit = Math.min(
        Math.max(parseInt(params.limit || "25", 10) || 25, 1),
        50
    );

    const search = await youtubeRequest("search", {
        part: "snippet",
        q: query,
        type: "video",
        videoDuration: "long",
        videoEmbeddable: "true",
        maxResults: limit,
        order: params.order || "date",
        pageToken: params.pageToken || undefined,
        regionCode: params.region || "UG",
        safeSearch: "moderate"
    });

    const ids = (search.items || [])
        .map(item => item.id?.videoId)
        .filter(Boolean);

    const channelIds = [
        ...new Set(
            (search.items || [])
                .map(item => item.snippet?.channelId)
                .filter(Boolean)
        )
    ].slice(0, 50);

    let movies = [];
    let channels = [];

    if (ids.length) {
        const result = await youtubeRequest("videos", {
            part: "snippet,contentDetails,statistics,status",
            id: ids.join(",")
        });

        movies = (result.items || [])
            .map(video => ({
                videoId: video.id,
                title: video.snippet?.title || "",
                description: video.snippet?.description || "",
                channelId: video.snippet?.channelId || "",
                channelTitle: video.snippet?.channelTitle || "",
                publishedAt: video.snippet?.publishedAt || null,
                thumbnails: video.snippet?.thumbnails || {},
                duration: video.contentDetails?.duration || null,
                durationSeconds: durationToSeconds(
                    video.contentDetails?.duration
                ),
                views: Number(video.statistics?.viewCount || 0),
                embeddable: video.status?.embeddable === true,
                privacyStatus: video.status?.privacyStatus || "unknown"
            }))
            .filter(movie =>
                movie.durationSeconds >= 2400 &&
                movie.embeddable &&
                movie.privacyStatus === "public"
            );
    }

    if (channelIds.length) {
        const result = await youtubeRequest("channels", {
            part: "snippet,contentDetails,statistics",
            id: channelIds.join(",")
        });

        channels = (result.items || []).map(channel => ({
            channelId: channel.id,
            name: channel.snippet?.title || "",
            description: channel.snippet?.description || "",
            country: channel.snippet?.country || null,
            thumbnails: channel.snippet?.thumbnails || {},
            uploadsPlaylistId:
                channel.contentDetails?.relatedPlaylists?.uploads || null,
            subscribers: Number(
                channel.statistics?.subscriberCount || 0
            ),
            videoCount: Number(
                channel.statistics?.videoCount || 0
            )
        }));
    }

    return response({
        success: true,
        query,
        moviesFound: movies.length,
        channelsFound: channels.length,
        movies,
        channels,
        nextPageToken: search.nextPageToken || null
    });
}

/* =========================================================
   7. MAIN NETLIFY HANDLER
========================================================= */

export const handler = async (event) => {
    if (event.httpMethod === "OPTIONS") {
        return response({ success: true });
    }

    if (event.httpMethod !== "GET") {
        return response({
            success: false,
            error: "Only GET requests are supported."
        }, 405);
    }

    try {
        const params = event.queryStringParameters || {};
        const action = cleanText(params.action, 30).toLowerCase();

        switch (action) {
            case "search":
                return await searchMovies(params);

            case "details":
                return await movieDetails(params);

            case "channels":
                return await channelDetails(params);

            case "discover":
                return await discoverMovies(params);

            default:
                return response({
                    success: false,
                    error: "Invalid action.",
                    availableActions: [
                        "search",
                        "details",
                        "channels",
                        "discover"
                    ]
                }, 400);
        }

    } catch (error) {
        console.error("NotifyUs Movies Error:", error);

        return response({
            success: false,
            error: error.message || "An unexpected error occurred.",
            details: error.youtubeError || undefined
        }, error.statusCode || 500);
    }
};
