/**
 * Vercel Serverless Function: /api/staircase/analyze
 * Multimodal Vision gateway for the 7th module: Staircase Detection.
 * Supports NVIDIA NIM and Gemini Vision with cross-provider fallback under a shared deadline.
 */

const { GoogleGenAI } = require('@google/genai');
const {
    applyCors,
    getClientIp,
    checkRateLimit,
    loadLocalEnv,
    resolveGeminiApiKey,
    resolveNvidiaApiKey,
    parseJsonBody
} = require('../_security');

loadLocalEnv('NVIDIA_API_KEY');
loadLocalEnv('GEMINI_API_KEY');

// Candidate models matching SmartNav's existing /api/vision NVIDIA integration
const VISION_MODELS = [
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'
];

const GEMINI_VISION_MODELS = [
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash'
];

const NVIDIA_ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions';
const MAX_IMAGE_DATAURL_CHARS = 5 * 1024 * 1024; // ~3.75 MB raw image payload
const ALLOWED_DIRECTIONS = new Set(['upstairs', 'downstairs', 'unknown']);
const ALLOWED_POSITIONS = new Set(['ahead', 'left', 'right', 'center', 'unknown']);
const ALLOWED_STATUSES = new Set(['observed', 'not_detected', 'uncertain', 'unavailable']);

const DEFAULT_BUDGET = {
    overallTimeoutMs: 9200,
    nvidiaPrimaryTimeoutMs: 6200,
    geminiPrimaryTimeoutMs: 5500,
    fallbackMaxTimeoutMs: 2900,
    geminiFallbackMaxTimeoutMs: 5500,
    minRemainingMs: 1200
};

let customFetchImpl = null;
let customClientFactory = null;
let budgetOverride = null;

function _setTestHooksForTests({ fetchImpl = null, clientFactory = null, budget = null } = {}) {
    customFetchImpl = fetchImpl;
    customClientFactory = clientFactory;
    budgetOverride = budget;
}

function getGenAIClient(apiKey) {
    if (typeof customClientFactory === 'function') {
        return customClientFactory(apiKey);
    }
    return new GoogleGenAI({ apiKey });
}

function normalizeLanguage(lang) {
    const raw = String(lang || 'en').toLowerCase().trim();
    if (raw.startsWith('te')) return 'te';
    if (raw.startsWith('hi')) return 'hi';
    return 'en';
}

function sanitizeObservation(text, maxLen = 220) {
    return String(text || '')
        .replace(/<[^>]*>/g, '')
        .replace(/[*#_~`]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function extractJsonObject(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return null;
    try {
        const direct = JSON.parse(trimmed);
        return direct && typeof direct === 'object' && !Array.isArray(direct) ? direct : null;
    } catch (e) {
        const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fenced && fenced[1]) {
            try {
                const inside = JSON.parse(fenced[1].trim());
                return inside && typeof inside === 'object' && !Array.isArray(inside) ? inside : null;
            } catch (e2) {}
        }
        const firstBrace = trimmed.indexOf('{');
        const lastBrace = trimmed.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace > firstBrace) {
            try {
                const sliced = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
                return sliced && typeof sliced === 'object' && !Array.isArray(sliced) ? sliced : null;
            } catch (e3) {}
        }
        return null;
    }
}

const DEFAULT_MESSAGES = {
    en: {
        observed_upstairs: 'Staircase appears to go upstairs.',
        observed_downstairs: 'Staircase appears to go downstairs.',
        observed_unknown: 'Possible staircase ahead, but direction cannot be confirmed.',
        not_detected: 'No staircase observed in this camera view.',
        uncertain: 'Camera view is unclear or ambiguous for staircase detection.',
        unavailable: 'Staircase analysis is unavailable. Do not rely on it.'
    },
    te: {
        observed_upstairs: 'మెట్లు పైకి వెళ్తున్నట్లు కనిపిస్తున్నాయి.',
        observed_downstairs: 'మెట్లు కిందికి వెళ్తున్నట్లు కనిపిస్తున్నాయి.',
        observed_unknown: 'ముందు మెట్లు ఉండవచ్చు, కానీ దిశ స్పష్టంగా లేదు.',
        not_detected: 'ఈ కెమెరా దృశ్యంలో మెట్లు కనిపించలేదు.',
        uncertain: 'కెమెరా దృశ్యం అస్పష్టంగా లేదా సందేహాస్పదంగా ఉంది.',
        unavailable: 'మెట్ల విశ్లేషణ అందుబాటులో లేదు. దీనిపై ఆధారపడవద్దు.'
    },
    hi: {
        observed_upstairs: 'सीढ़ियाँ ऊपर की ओर जाती दिखाई दे रही हैं।',
        observed_downstairs: 'सीढ़ियाँ नीचे की ओर जाती दिखाई दे रही हैं।',
        observed_unknown: 'आगे सीढ़ियाँ हो सकती हैं, लेकिन दिशा स्पष्ट नहीं है।',
        not_detected: 'इस कैमरा दृश्य में कोई सीढ़ी दिखाई नहीं दी।',
        uncertain: 'सीढ़ी पहचान के लिए कैमरा दृश्य अस्पष्ट या अनिश्चित है।',
        unavailable: 'सीढ़ी विश्लेषण अभी उपलब्ध नहीं है। इस पर निर्भर न रहें।'
    }
};

function buildStaircasePrompt(lang = 'en') {
    const safeLang = normalizeLanguage(lang);
    const langInstruction = safeLang === 'te'
        ? 'Write ONLY the "observation" string concisely in Telugu script (తెలుగు). Keep JSON keys and enum values in English.'
        : safeLang === 'hi'
            ? 'Write ONLY the "observation" string concisely in Hindi Devanagari script (हिन्दी). Keep JSON keys and enum values in English.'
            : 'Write the "observation" string concisely in clear English (1 short sentence).';

    return [
        'You are the vision analyzer for SmartNav Staircase Detection assisting a blind user.',
        'Analyze ONLY what is visibly present in the main walking path of the supplied camera frame regarding staircases, steps, or stair flights.',
        'Do NOT claim exact distance in meters, exact step height, or whether the route is safe to walk.',
        'How to judge staircase direction accurately from camera perspective:',
        '- "upstairs": the viewer is looking UP a flight of steps ascending away (vertical step risers face toward the camera, steps climb upward in the frame).',
        '- "downstairs": the viewer is near the TOP looking DOWN over step treads/edges descending away toward a lower floor or landing.',
        '- "unknown": side angle, flat landing, mixed opposing flights without clear primary path direction, or unclear view.',
        'If the image is very dark, blurry, blank, glared, partially blocked, or lacks clear visual evidence, set "image_clear": false and "status": "uncertain".',
        langInstruction,
        'Respond strictly with a single valid JSON object matching this exact schema (no markdown, no extra text):',
        '{"stairs_detected":boolean,"direction":"upstairs"|"downstairs"|"unknown","position":"ahead"|"left"|"right"|"center"|"unknown","image_clear":boolean,"status":"observed"|"not_detected"|"uncertain","observation":"one concise sentence"}'
    ].join('\n');
}

function parseAndValidateStaircaseResponse(rawContent, lang = 'en') {
    const safeLang = normalizeLanguage(lang);
    const msgs = DEFAULT_MESSAGES[safeLang] || DEFAULT_MESSAGES.en;
    const rawObj = extractJsonObject(rawContent);
    if (!rawObj) {
        return { ok: false, error: 'Model returned malformed staircase JSON.' };
    }

    if (typeof rawObj.stairs_detected !== 'boolean') {
        return { ok: false, error: 'Model response missing boolean "stairs_detected".' };
    }

    const rawDir = String(rawObj.direction || 'unknown').toLowerCase().trim();
    const normalizedDir = ALLOWED_DIRECTIONS.has(rawDir) ? rawDir : 'unknown';

    const rawPos = String(rawObj.position || 'unknown').toLowerCase().trim();
    const normalizedPos = ALLOWED_POSITIONS.has(rawPos) ? (rawPos === 'center' ? 'ahead' : rawPos) : 'unknown';

    const imageClear = rawObj.image_clear !== false;
    const rawStatus = String(rawObj.status || '').toLowerCase().trim();

    let status;
    let stairsDetected = Boolean(rawObj.stairs_detected);
    let direction;

    if (!imageClear || rawStatus === 'uncertain') {
        status = 'uncertain';
        direction = 'unknown';
        if (!imageClear) stairsDetected = false;
    } else if (stairsDetected) {
        if (normalizedDir === 'upstairs' || normalizedDir === 'downstairs') {
            status = 'observed';
            direction = normalizedDir;
        } else {
            // Stairs spotted without identifiable ascent/descent direction -> keep uncertain honestly
            status = 'uncertain';
            direction = 'unknown';
        }
    } else {
        status = 'not_detected';
        direction = null;
    }

    if (!ALLOWED_STATUSES.has(status)) {
        status = 'uncertain';
    }

    let observation = sanitizeObservation(rawObj.observation);
    if (!observation) {
        if (status === 'observed') {
            observation = direction === 'downstairs' ? msgs.observed_downstairs : msgs.observed_upstairs;
        } else if (status === 'uncertain') {
            observation = stairsDetected ? msgs.observed_unknown : msgs.uncertain;
        } else {
            observation = msgs.not_detected;
        }
    }

    return {
        ok: true,
        result: {
            stairs_detected: stairsDetected,
            direction,
            position: stairsDetected ? normalizedPos : null,
            confidence: null,
            observation,
            status
        }
    };
}

async function runAbortableWithTimeout(timeoutMs, timeoutMessage, runner) {
    const controller = new AbortController();
    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            const err = new Error(timeoutMessage);
            err.name = 'AbortError';
            reject(err);
        }, timeoutMs);
    });
    try {
        return await Promise.race([runner(controller.signal), timeoutPromise]);
    } finally {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
    }
}

async function handler(req, res) {
    if (!applyCors(req, res, 'GET, POST, OPTIONS')) {
        return res.status(403).json({
            success: false,
            status: 'unavailable',
            stairs_detected: false,
            direction: null,
            position: null,
            confidence: null,
            observation: DEFAULT_MESSAGES.en.unavailable,
            error: 'Origin not allowed.'
        });
    }

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method === 'GET') {
        const keyConfigured = Boolean(resolveNvidiaApiKey() || resolveGeminiApiKey());
        return res.status(200).json({
            status: 'online',
            service: 'Argus Staircase Vision Gateway',
            primaryModel: VISION_MODELS[0],
            fallbackModel: GEMINI_VISION_MODELS[0],
            keyConfigured,
            supportedMethods: ['POST', 'GET', 'OPTIONS']
        });
    }

    if (req.method !== 'POST') {
        return res.status(405).json({
            success: false,
            status: 'unavailable',
            stairs_detected: false,
            direction: null,
            position: null,
            confidence: null,
            observation: DEFAULT_MESSAGES.en.unavailable,
            error: 'Method Not Allowed. Use POST.'
        });
    }

    const rate = checkRateLimit(`staircase:${getClientIp(req)}`, 40, 60000);
    if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        return res.status(429).json({
            success: false,
            status: 'unavailable',
            stairs_detected: false,
            direction: null,
            position: null,
            confidence: null,
            observation: DEFAULT_MESSAGES.en.unavailable,
            error: `Too many staircase requests. Please retry in ${rate.retryAfterSeconds} seconds.`
        });
    }

    const parsed = parseJsonBody(req, res, 'Invalid JSON body.');
    if (!parsed.ok) return;

    const body = parsed.body || {};
    const safeLang = normalizeLanguage(body.language);
    const msgs = DEFAULT_MESSAGES[safeLang] || DEFAULT_MESSAGES.en;

    const nvidiaKey = resolveNvidiaApiKey();
    const geminiKey = resolveGeminiApiKey();
    if (!nvidiaKey && !geminiKey) {
        return res.status(503).json({
            success: false,
            status: 'unavailable',
            stairs_detected: false,
            direction: null,
            position: null,
            confidence: null,
            observation: msgs.unavailable,
            error: 'No Vision API key configured on server. Set GEMINI_API_KEY or NVIDIA_API_KEY.'
        });
    }

    const image = body.image;
    if (!image || typeof image !== 'string') {
        return res.status(400).json({
            success: false,
            status: 'unavailable',
            stairs_detected: false,
            direction: null,
            position: null,
            confidence: null,
            observation: msgs.unavailable,
            error: 'Missing required "image" field. Must be a base64 Data URL.'
        });
    }

    const dataMatch = image.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
    if (!dataMatch || dataMatch[2].trim().length < 24 || !/^[A-Za-z0-9+/=\s]+$/.test(dataMatch[2])) {
        return res.status(400).json({
            success: false,
            status: 'unavailable',
            stairs_detected: false,
            direction: null,
            position: null,
            confidence: null,
            observation: msgs.unavailable,
            error: 'Invalid image format. Supply a valid JPEG, PNG, or WebP base64 Data URL.'
        });
    }

    if (image.length > MAX_IMAGE_DATAURL_CHARS) {
        return res.status(413).json({
            success: false,
            status: 'unavailable',
            stairs_detected: false,
            direction: null,
            position: null,
            confidence: null,
            observation: msgs.unavailable,
            error: 'Image payload too large. Maximum supported size is ~3.75 MB.'
        });
    }

    const mimeType = dataMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataMatch[1].toLowerCase();
    const geminiImagePart = {
        inlineData: {
            mimeType,
            data: dataMatch[2].replace(/\s+/g, '')
        }
    };
    const preferProvider = String(body.preferProvider || '').toLowerCase().trim();
    const promptText = buildStaircasePrompt(safeLang);
    const budget = { ...DEFAULT_BUDGET, ...(budgetOverride || {}) };
    const deadline = Date.now() + budget.overallTimeoutMs;
    const fetchFn = typeof customFetchImpl === 'function' ? customFetchImpl : fetch;

    const candidates = [];
    if (geminiKey && (preferProvider === 'gemini' || !nvidiaKey)) {
        candidates.push({ provider: 'gemini', model: GEMINI_VISION_MODELS[0], maxMs: budget.geminiPrimaryTimeoutMs });
        if (nvidiaKey) {
            candidates.push({ provider: 'nvidia', model: VISION_MODELS[0], maxMs: budget.fallbackMaxTimeoutMs });
        } else {
            candidates.push({ provider: 'gemini', model: GEMINI_VISION_MODELS[1], maxMs: budget.geminiFallbackMaxTimeoutMs });
        }
    } else if (nvidiaKey) {
        candidates.push({ provider: 'nvidia', model: VISION_MODELS[0], maxMs: budget.nvidiaPrimaryTimeoutMs });
        if (geminiKey) {
            candidates.push({ provider: 'gemini', model: GEMINI_VISION_MODELS[0], maxMs: budget.geminiFallbackMaxTimeoutMs });
        } else {
            candidates.push({ provider: 'nvidia', model: VISION_MODELS[1], maxMs: budget.fallbackMaxTimeoutMs });
        }
    }

    let lastError = null;
    for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i];
        const remainingMs = deadline - Date.now();
        if (remainingMs < budget.minRemainingMs) {
            lastError = { status: 504, message: 'Staircase analysis exceeded request timeout budget.' };
            break;
        }
        const attemptTimeoutMs = Math.min(candidate.maxMs, remainingMs);

        try {
            const outcome = await runAbortableWithTimeout(
                attemptTimeoutMs,
                'Staircase vision request timed out.',
                async (signal) => {
                    let content = '';

                    if (candidate.provider === 'gemini') {
                        const ai = getGenAIClient(geminiKey);
                        const result = await ai.models.generateContent({
                            model: candidate.model,
                            contents: [{
                                role: 'user',
                                parts: [
                                    { text: promptText },
                                    geminiImagePart
                                ]
                            }],
                            config: {
                                temperature: 0.1,
                                maxOutputTokens: 350,
                                responseMimeType: 'application/json',
                                abortSignal: signal
                            }
                        });
                        content = (typeof result?.text === 'string' && result.text.trim())
                            ? result.text.trim()
                            : (Array.isArray(result?.candidates?.[0]?.content?.parts)
                                ? result.candidates[0].content.parts.map((p) => p?.text || '').join('').trim()
                                : '');
                    } else {
                        const payload = {
                            model: candidate.model,
                            messages: [
                                {
                                    role: 'user',
                                    content: [
                                        { type: 'text', text: promptText },
                                        { type: 'image_url', image_url: { url: image } }
                                    ]
                                }
                            ],
                            chat_template_kwargs: { enable_thinking: false },
                            max_tokens: 350,
                            temperature: 0.1
                        };

                        const response = await fetchFn(NVIDIA_ENDPOINT, {
                            method: 'POST',
                            headers: {
                                'Authorization': `Bearer ${nvidiaKey}`,
                                'Content-Type': 'application/json'
                            },
                            body: JSON.stringify(payload),
                            signal
                        });

                        if (!response.ok) {
                            const errText = await response.text().catch(() => '');
                            return {
                                ok: false,
                                status: response.status >= 500 || response.status === 429 ? 502 : response.status,
                                message: `Staircase vision model ${candidate.model} returned status ${response.status}.`,
                                details: errText.slice(0, 160)
                            };
                        }

                        const data = await response.json();
                        const message = data?.choices?.[0]?.message;
                        content = (typeof message?.content === 'string' && message.content.trim())
                            ? message.content.trim()
                            : (typeof message?.reasoning_content === 'string' ? message.reasoning_content.trim() : '');
                    }

                    if (!content) {
                        return {
                            ok: false,
                            status: 502,
                            message: `Staircase vision model ${candidate.model} returned an empty response.`
                        };
                    }

                    const validated = parseAndValidateStaircaseResponse(content, safeLang);
                    if (!validated.ok) {
                        return {
                            ok: false,
                            status: 502,
                            message: validated.error
                        };
                    }

                    return { ok: true, result: validated.result };
                }
            );

            if (outcome.ok) {
                return res.status(200).json({
                    success: true,
                    provider: candidate.provider,
                    model: candidate.model,
                    language: safeLang,
                    ...outcome.result
                });
            }

            lastError = {
                status: outcome.status === 504 ? 504 : 502,
                message: outcome.message
            };
        } catch (err) {
            const isTimeout = err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('timed out');
            lastError = {
                status: isTimeout ? 504 : 502,
                message: isTimeout ? 'Staircase vision request timed out.' : (err?.message || 'Staircase vision request failed.')
            };
        }
    }

    const returnStatus = lastError?.status === 504 ? 504 : 502;
    return res.status(returnStatus).json({
        success: false,
        status: 'unavailable',
        stairs_detected: false,
        direction: null,
        position: null,
        confidence: null,
        observation: msgs.unavailable,
        error: lastError?.message || 'Staircase analysis service unavailable.'
    });
}

handler.VISION_MODELS = VISION_MODELS;
handler.GEMINI_VISION_MODELS = GEMINI_VISION_MODELS;
handler.DEFAULT_BUDGET = DEFAULT_BUDGET;
handler.buildStaircasePrompt = buildStaircasePrompt;
handler.parseAndValidateStaircaseResponse = parseAndValidateStaircaseResponse;
handler._setTestHooksForTests = _setTestHooksForTests;

module.exports = handler;
