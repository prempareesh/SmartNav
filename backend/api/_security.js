/**
 * Shared Security & Request Helpers for SmartNav / Argus.AI Serverless Functions
 * - Explicit Origin CORS Allowlist (avoids wildcard '*')
 * - Sliding-window per-IP rate limiting
 * - Live SOS duplicate-dispatch cooldown guard
 * - Local .env fallback loader and JSON body parser
 */

const fs = require('fs');
const path = require('path');

const rateBuckets = new Map();
const sosCooldowns = new Map();

/**
 * Loads environment variables from local .env candidates when not already set.
 */
function loadLocalEnv(primaryEnvVar) {
    if (primaryEnvVar && process.env[primaryEnvVar]) return;
    const candidates = [
        path.join(process.cwd(), '.env'),
        path.join(process.cwd(), 'backend', '.env'),
        path.join(process.cwd(), 'backend', 'python', 'visual-explanation', '.env'),
        path.join(__dirname, '..', '..', '.env'),
        path.join(__dirname, '..', '.env'),
        path.join(__dirname, '..', 'python', 'visual-explanation', '.env')
    ];
    for (const p of candidates) {
        if (!fs.existsSync(p)) continue;
        try {
            const lines = fs.readFileSync(p, 'utf-8').split('\n');
            for (const line of lines) {
                const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
                if (!match) continue;
                const key = match[1];
                let val = (match[2] || '').trim();
                if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                    val = val.slice(1, -1);
                }
                if (!process.env[key]) process.env[key] = val;
            }
        } catch (e) {
            // Ignore fallback read errors
        }
    }
}

/**
 * Resolves the server-side Gemini API key from GEMINI_API_KEY or common aliases.
 */
function resolveGeminiApiKey() {
    const candidates = [
        process.env.GEMINI_API_KEY,
        process.env.GOOGLE_GEMINI_API_KEY,
        process.env.GOOGLE_API_KEY,
        process.env.GEMINI_AI,
        process.env.Gemini_Ai
    ];
    for (const val of candidates) {
        if (typeof val === 'string' && val.trim()) {
            return val.trim();
        }
    }
    return '';
}

/**
 * Resolves the server-side NVIDIA API key.
 */
function resolveNvidiaApiKey() {
    return typeof process.env.NVIDIA_API_KEY === 'string' ? process.env.NVIDIA_API_KEY.trim() : '';
}

/**
 * Parses req.body safely whether already parsed or provided as a raw JSON string.
 * Returns { ok: true, body } or { ok: false } after sending 400 response.
 */
function parseJsonBody(req, res, invalidMessage = 'Invalid JSON body.') {
    let body = req?.body;
    if (typeof body === 'string') {
        try {
            body = JSON.parse(body);
        } catch (e) {
            res.status(400).json({
                success: false,
                error: invalidMessage
            });
            return { ok: false, body: null };
        }
    }
    if (body !== undefined && body !== null && (typeof body !== 'object' || Array.isArray(body))) {
        res.status(400).json({
            success: false,
            error: invalidMessage
        });
        return { ok: false, body: null };
    }
    return { ok: true, body: body || {} };
}

const DEFAULT_ORIGIN_PATTERNS = [
    /^https:\/\/smartnav-eight\.vercel\.app$/i,
    /^https:\/\/smartnav(-[a-z0-9-]+)?\.vercel\.app$/i,
    /^https:\/\/argus-ai(-[a-z0-9-]+)?\.vercel\.app$/i,
    /^http:\/\/localhost(:\d+)?$/i,
    /^http:\/\/127\.0\.0\.1(:\d+)?$/i
];

function isOriginAllowed(origin) {
    if (!origin) return true; // Same-origin or server-to-server request without Origin header
    if (DEFAULT_ORIGIN_PATTERNS.some((rx) => rx.test(origin))) return true;

    const extra = (process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    return extra.includes(origin);
}

/**
 * Applies strict origin-validated CORS headers.
 * Returns false if a disallowed cross-origin Origin header was supplied.
 */
function applyCors(req, res, methods = 'GET, POST, OPTIONS') {
    const origin = req?.headers?.origin;
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (!origin) {
        return true;
    }

    if (!isOriginAllowed(origin)) {
        return false;
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    return true;
}

/**
 * Extracts best-effort client IP from Vercel/Node request headers.
 */
function getClientIp(req) {
    const fwd = req?.headers?.['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) {
        return fwd.split(',')[0].trim();
    }
    return req?.headers?.['x-real-ip'] || req?.socket?.remoteAddress || 'local';
}

/**
 * Sliding-window rate limiter.
 */
function checkRateLimit(bucketKey, maxRequests, windowMs) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (rateBuckets.get(bucketKey) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= maxRequests) {
        const oldest = timestamps[0];
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
        rateBuckets.set(bucketKey, timestamps);
        return { allowed: false, retryAfterSeconds };
    }

    timestamps.push(now);
    rateBuckets.set(bucketKey, timestamps);
    return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Checks/records cooldown for repeated live SOS alerts to the same E.164 recipient.
 */
function checkSosCooldown(recipient, cooldownMs = 60000) {
    const now = Date.now();
    const lastSent = sosCooldowns.get(recipient) || 0;
    const elapsed = now - lastSent;
    if (lastSent > 0 && elapsed < cooldownMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
        return { allowed: false, retryAfterSeconds };
    }
    return { allowed: true, retryAfterSeconds: 0 };
}

function recordSosDispatch(recipient) {
    sosCooldowns.set(recipient, Date.now());
}

function _resetSecurityStateForTests() {
    rateBuckets.clear();
    sosCooldowns.clear();
}

module.exports = {
    applyCors,
    isOriginAllowed,
    getClientIp,
    checkRateLimit,
    checkSosCooldown,
    recordSosDispatch,
    loadLocalEnv,
    resolveGeminiApiKey,
    resolveNvidiaApiKey,
    parseJsonBody,
    _resetSecurityStateForTests
};
