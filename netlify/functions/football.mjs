
import { getStore } from "@netlify/blobs";

const API_BASE = "https://v3.football.api-sports.io";
const CACHE_NAME = "notifyus-football-cache";
const store = getStore(CACHE_NAME);

const ALLOWED_ENDPOINTS = new Set([
    "/status",
    "/timezone",
    "/countries",
    "/leagues",
    "/leagues/seasons",
    "/teams",
    "/teams/statistics",
    "/teams/seasons",
    "/teams/countries",
    "/venues",
    "/standings",
    "/fixtures",
    "/fixtures/statistics",
    "/fixtures/events",
    "/fixtures/lineups",
    "/fixtures/players",
    "/fixtures/headtohead",
    "/injuries",
    "/predictions",
    "/coachs",
    "/players",
    "/players/profiles",
    "/players/teams",
    "/players/squads",
    "/players/topscorers",
    "/players/topassists",
    "/players/topyellowcards",
    "/players/topredcards",
    "/transfers",
    "/trophies",
    "/sidelined",
    "/odds",
    "/odds/live"
]);

const ALLOWED_PARAMS = new Set([
    "id", "ids", "live", "date", "league", "season",
    "team", "last", "next", "from", "to", "round",
    "status", "venue", "timezone", "search", "country",
    "code", "name", "city", "current", "page", "player",
    "type", "fixture", "h2h", "bookmaker", "bet",
    "event", "coach", "limit"
]);

function json(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            ...headers
        }
    });
}

function fail(message, status = 400, code = "BAD_REQUEST") {
    return json({
        get: null,
        errors: { code, message },
        results: 0,
        response: []
    }, status);
}

// Cache duration depends on how frequently the information changes.
function cacheDuration(endpoint, params) {
    if (endpoint === "/status") return 60;

    if (endpoint === "/fixtures" && params.has("live")) {
        return 25;
    }

    if (
        endpoint === "/fixtures/events" ||
        endpoint === "/fixtures/statistics" ||
        endpoint === "/fixtures/players"
    ) return 45;

    if (endpoint === "/fixtures/lineups") return 90;

    if (endpoint === "/fixtures" && params.has("date")) {
        const date = params.get("date");
        const today = new Date().toISOString().slice(0, 10);

        return date < today ? 21600 : 300;
    }

    if (endpoint === "/fixtures") return 300;

    if (
        endpoint === "/standings" ||
        endpoint === "/teams/statistics"
    ) return 3600;

    if (endpoint.startsWith("/players/top")) return 21600;

    if (
        endpoint === "/leagues" ||
        endpoint === "/teams" ||
        endpoint === "/players" ||
        endpoint === "/countries" ||
        endpoint === "/venues" ||
        endpoint === "/timezone"
    ) return 86400;

    return 600;
}

function makeCacheKey(endpoint, params) {
    const query = [...params.entries()]
        .sort(([a, av], [b, bv]) =>
            a.localeCompare(b) || av.localeCompare(bv)
        )
        .map(([k, v]) =>
            `${encodeURIComponent(k)}=${encodeURIComponent(v)}`
        )
        .join("&");

    return `football:v1:${endpoint}?${query}`;
}

async function getCached(key) {
    try {
        const saved = await store.get(key, { type: "json" });

        if (saved && saved.expiresAt > Date.now()) {
            return saved.data;
        }

        if (saved) {
            await store.delete(key);
        }
    } catch (error) {
        console.error("Football cache read error:", error);
    }

    return null;
}

async function saveCached(key, data, seconds) {
    try {
        await store.set(key, JSON.stringify({
            expiresAt: Date.now() + seconds * 1000,
            data
        }));
    } catch (error) {
        console.error("Football cache save error:", error);
    }
}

async function fetchProvider(endpoint, params) {
    const apiKey = process.env.FOOTBALL_API_KEY;

    if (!apiKey) {
        throw Object.assign(
            new Error("FOOTBALL_API_KEY is missing from Netlify."),
            { status: 503, code: "MISSING_API_KEY" }
        );
    }

    const url = new URL(API_BASE + endpoint);

    for (const [key, value] of params.entries()) {
        url.searchParams.append(key, value);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    let response;

    try {
        response = await fetch(url, {
            method: "GET",
            headers: {
                "x-apisports-key": apiKey,
                "Accept": "application/json"
            },
            signal: controller.signal
        });
    } catch (error) {
        throw Object.assign(
            new Error(
                error.name === "AbortError"
                    ? "Football provider timed out."
                    : "Could not connect to football provider."
            ),
            {
                status: 502,
                code: "UPSTREAM_CONNECTION_ERROR"
            }
        );
    } finally {
        clearTimeout(timeout);
    }

    const body = await response.text();

    let data;

    try {
        data = JSON.parse(body);
    } catch {
        throw Object.assign(
            new Error("Football provider returned invalid JSON."),
            { status: 502, code: "INVALID_PROVIDER_RESPONSE" }
        );
    }

    if (!response.ok) {
        throw Object.assign(
            new Error(`Football provider returned HTTP ${response.status}.`),
            {
                status: response.status === 429 ? 429 : 502,
                code: "PROVIDER_HTTP_ERROR",
                provider: data
            }
        );
    }

    if (data.errors && Object.keys(data.errors).length) {
        const message = JSON.stringify(data.errors);

        throw Object.assign(
            new Error(message),
            {
                status: /limit|quota|rate/i.test(message) ? 429 : 502,
                code: "PROVIDER_API_ERROR",
                provider: data
            }
        );
    }

    return data;
}

export default async function handler(request) {
    if (request.method !== "GET") {
        return fail("Only GET requests are supported.", 405, "METHOD_NOT_ALLOWED");
    }

    const url = new URL(request.url);
    const endpoint = url.searchParams.get("endpoint");

    if (!endpoint || !ALLOWED_ENDPOINTS.has(endpoint)) {
        return fail("Invalid or unsupported football endpoint.", 400, "INVALID_ENDPOINT");
    }

    const params = new URLSearchParams();

    for (const [key, value] of url.searchParams.entries()) {
        if (key === "endpoint") continue;

        if (!ALLOWED_PARAMS.has(key)) {
            return fail(`Unsupported parameter: ${key}`, 400, "INVALID_PARAMETER");
        }

        if (value.length > 120 || /[\r\n]/.test(value)) {
            return fail(`Invalid value for ${key}.`, 400, "INVALID_VALUE");
        }

        params.append(key, value);
    }

    if ([...params].length > 25) {
        return fail("Too many query parameters.", 400, "TOO_MANY_PARAMETERS");
    }

    const key = makeCacheKey(endpoint, params);

    try {
        const cached = await getCached(key);

        if (cached) {
            return json(cached, 200, {
                "X-Football-Cache": "HIT"
            });
        }

        const data = await fetchProvider(endpoint, params);

        await saveCached(
            key,
            data,
            cacheDuration(endpoint, params)
        );

        return json(data, 200, {
            "X-Football-Cache": "MISS"
        });

    } catch (error) {
        console.error("NotifyUs football server:", error);

        return json({
            get: null,
            errors: {
                code: error.code || "FOOTBALL_SERVER_ERROR",
                message: error.message || "Football service is temporarily unavailable."
            },
            results: 0,
            response: [],
            ...(error.provider ? { provider: error.provider } : {})
        }, error.status || 500);
    }
}
