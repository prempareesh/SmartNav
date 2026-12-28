/**
 * Vercel Serverless Function: /api/vision
 * Secure server-side gateway to NVIDIA NIM Multimodal Vision AI
 * (nvidia/nemotron-3.5-super-vl-120b-a12b & fallbacks)
 *
 * Protects private API keys from client-side exposure.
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
} = require('./_security');

loadLocalEnv('NVIDIA_API_KEY');
loadLocalEnv('GEMINI_API_KEY');

const GEMINI_VISION_MODELS = [
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash'
];

// Candidate models in priority order (verified active on NVIDIA NIM)
const VISION_MODELS = [
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'
];

const DEFAULT_BUDGET = {
    overallTimeoutMs: 8800,
    geminiPrimaryTimeoutMs: 5500,
    nvidiaPrimaryTimeoutMs: 7200,
    fallbackMaxTimeoutMs: 5500,
    minRemainingMs: 1200
};

let customGeminiClientFactory = null;
let customFetchImpl = null;
let budgetOverride = null;

function _setTestHooksForTests({ geminiClientFactory = null, fetchImpl = null, budget = null } = {}) {
    customGeminiClientFactory = geminiClientFactory;
    customFetchImpl = fetchImpl;
    budgetOverride = budget;
}

function getGenAIClient(apiKey) {
    if (typeof customGeminiClientFactory === 'function') {
        return customGeminiClientFactory(apiKey);
    }
    return new GoogleGenAI({ apiKey });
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
    // 1. Validate Trusted Origin CORS
    if (!applyCors(req, res, 'GET, POST, OPTIONS')) {
        return res.status(403).json({
            success: false,
            error: 'Origin not allowed.'
        });
    }

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    // Health check endpoint
    if (req.method === 'GET') {
        const hasKey = Boolean(resolveNvidiaApiKey() || resolveGeminiApiKey());
        return res.status(200).json({
            status: 'online',
            service: 'Argus Vision AI Gateway',
            primaryModel: VISION_MODELS[0],
            keyConfigured: hasKey,
            supportedMethods: ['POST', 'GET', 'OPTIONS']
        });
    }

    if (req.method !== 'POST') {
        return res.status(405).json({
            success: false,
            error: 'Method Not Allowed. Use POST.'
        });
    }

    // Per-IP rate limit (25 vision requests / minute)
    const rate = checkRateLimit(`vision:${getClientIp(req)}`, 25, 60000);
    if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        return res.status(429).json({
            success: false,
            error: `Too many vision requests. Please retry in ${rate.retryAfterSeconds} seconds.`
        });
    }

    // 2. Validate at least one server-side Vision API Key is configured
    const nvidiaKey = resolveNvidiaApiKey();
    const geminiKey = resolveGeminiApiKey();
    if (!nvidiaKey && !geminiKey) {
        return res.status(503).json({
            success: false,
            error: 'Vision API key not configured on server. Set GEMINI_API_KEY or NVIDIA_API_KEY in Vercel Environment Variables.'
        });
    }

    // 3. Parse and Validate Request Payload
    const parsed = parseJsonBody(req, res, 'Invalid JSON body.');
    if (!parsed.ok) return;

    const {
        image,
        mode = 'scene',
        customPrompt,
        language = 'en',
        conversationHistory = [],
        preferProvider = 'nvidia'
    } = parsed.body;

    if (!image || typeof image !== 'string') {
        return res.status(400).json({
            success: false,
            error: 'Missing required "image" field. Must be a base64 Data URL (e.g., data:image/jpeg;base64,...).'
        });
    }

    if (!image.startsWith('data:image/')) {
        return res.status(400).json({
            success: false,
            error: 'Invalid image format. Must start with data:image/ (e.g. data:image/jpeg;base64,...).'
        });
    }

    // Payload size guard (~10MB max)
    if (image.length > 14 * 1024 * 1024) {
        return res.status(413).json({
            success: false,
            error: 'Image payload too large. Maximum supported size is 10MB.'
        });
    }

    // 4. Construct System & User Prompt based on Assistive Goal
    let promptText = "";
    if (customPrompt && typeof customPrompt === 'string' && customPrompt.trim().length > 0) {
        promptText = `You are VisionAid AI, an assistive multimodal assistant for a blind individual. Answer the user's question directly and concisely based on the visible evidence in the supplied image. If an object or detail is not visible or cannot be confirmed from the image, explicitly state that it is not visible or unclear. Do not provide lengthy internal thoughts; provide your direct answer immediately.\nUser Question: "${customPrompt.trim()}"`;
    } else if (mode === 'medicine') {
        promptText = "You are VisionAid AI, an assistive medical vision assistant for a blind individual. Directly read and explain this medicine packaging or bottle. State the exact brand or generic medication name, dosage strength, formulation (tablet, capsule, syrup), instructions, and expiration date if visible. If text or numbers are blurred, partially cut off, or illegible, explicitly warn the user that they cannot be confirmed. Provide your direct answer immediately.";
    } else if (mode === 'ocr' || mode === 'document') {
        promptText = "You are VisionAid AI. Directly transcribe all readable text from this document, label, or sign accurately and verbatim. Preserve numbers, dates, and paragraph order. If any section is blurry, obstructed, or unreadable, explicitly state that the text cannot be read clearly. Provide your direct answer immediately.";
    } else {
        // General scene & object understanding
        promptText = "You are VisionAid AI, an assistive vision guide helping a blind person understand their immediate environment. Describe this scene clearly and concisely in 2 to 3 spoken sentences. Identify prominent objects, their relative positions (left, center, right, foreground), and distinguish visually similar objects (for instance, distinguish an AC remote from a smartphone by checking for physical rubber buttons vs a glass touchscreen). Highlight any obstacles ahead. Provide your direct spoken description immediately without internal thought preamble.";
    }

    // Append sanitized short conversation context for follow-up visual questions
    if (Array.isArray(conversationHistory) && conversationHistory.length > 0) {
        const cleanHistory = conversationHistory
            .slice(-4)
            .filter((item) => item && typeof item === 'object' && typeof item.text === 'string' && item.text.trim())
            .map((item) => `${item.role === 'assistant' ? 'Assistant' : 'User'}: ${item.text.replace(/<[^>]*>/g, '').trim().slice(0, 180)}`);
        if (cleanHistory.length > 0) {
            promptText += `\n\nRecent conversation context (use only to resolve follow-up references while describing ONLY what is visible in the current image):\n${cleanHistory.join('\n')}`;
        }
    }

    // Append localized response directive when Telugu or Hindi is selected
    if (language === 'te' || language === 'te-IN') {
        promptText += "\n\nImportant Directive: Directly respond completely and naturally in Telugu (తెలుగు). Use 2 to 3 clear, helpful spoken sentences.";
    } else if (language === 'hi' || language === 'hi-IN') {
        promptText += "\n\nImportant Directive: Directly respond completely and naturally in Hindi (हिन्दी). Use 2 to 3 clear, helpful spoken sentences.";
    }

    let lastError = null;
    const budget = { ...DEFAULT_BUDGET, ...(budgetOverride || {}) };
    const deadline = Date.now() + budget.overallTimeoutMs;

    // 5. Build bounded candidate plan: 1 primary provider/model attempt + at most 1 bounded fallback
    const candidates = [];
    const dataMatch = image.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/i);
    const geminiImagePart = dataMatch ? { mimeType: dataMatch[1].toLowerCase(), data: dataMatch[2] } : null;

    if (geminiKey && geminiImagePart && (preferProvider === 'gemini' || !nvidiaKey)) {
        candidates.push({ provider: 'gemini', model: GEMINI_VISION_MODELS[0], maxMs: budget.geminiPrimaryTimeoutMs });
        if (nvidiaKey) {
            candidates.push({ provider: 'nvidia', model: VISION_MODELS[0], maxMs: budget.fallbackMaxTimeoutMs });
        } else {
            candidates.push({ provider: 'gemini', model: GEMINI_VISION_MODELS[1], maxMs: budget.fallbackMaxTimeoutMs });
        }
    } else if (nvidiaKey) {
        candidates.push({ provider: 'nvidia', model: VISION_MODELS[0], maxMs: budget.nvidiaPrimaryTimeoutMs });
        if (geminiKey && geminiImagePart) {
            candidates.push({ provider: 'gemini', model: GEMINI_VISION_MODELS[0], maxMs: budget.fallbackMaxTimeoutMs });
        } else {
            candidates.push({ provider: 'nvidia', model: VISION_MODELS[1], maxMs: budget.fallbackMaxTimeoutMs });
        }
    }

    if (candidates.length === 0) {
        return res.status(400).json({
            success: false,
            error: 'Invalid or unsupported image payload for available vision providers.'
        });
    }

    const fetchFn = typeof customFetchImpl === 'function' ? customFetchImpl : fetch;
    const endpoint = 'https://integrate.api.nvidia.com/v1/chat/completions';

    for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i];
        const remainingMs = deadline - Date.now();
        if (remainingMs < budget.minRemainingMs) {
            lastError = {
                status: 504,
                message: 'Vision AI request exceeded execution budget before trying fallback.'
            };
            break;
        }

        const attemptTimeoutMs = Math.min(candidate.maxMs, remainingMs);

        if (candidate.provider === 'gemini') {
            const ai = getGenAIClient(geminiKey);
            try {
                const gResult = await runAbortableWithTimeout(
                    attemptTimeoutMs,
                    'Gemini vision request timed out.',
                    (signal) => ai.models.generateContent({
                        model: candidate.model,
                        contents: [
                            { inlineData: geminiImagePart },
                            { text: promptText }
                        ],
                        config: {
                            temperature: 0.15,
                            maxOutputTokens: 600,
                            thinkingConfig: { thinkingLevel: 'MINIMAL' },
                            abortSignal: signal
                        }
                    })
                );

                const gText = typeof gResult?.text === 'string' ? gResult.text.trim() : '';
                if (gText) {
                    return res.status(200).json({
                        success: true,
                        description: gText,
                        model: candidate.model,
                        provider: 'gemini',
                        mode
                    });
                }
                lastError = {
                    status: 502,
                    message: `Vision model ${candidate.model} returned an empty response.`
                };
            } catch (gErr) {
                const isTimeout = gErr?.name === 'AbortError';
                console.warn(`[Gemini Vision] Model ${candidate.model}:`, gErr?.message || gErr);
                lastError = {
                    status: isTimeout ? 504 : 502,
                    message: isTimeout ? 'Gemini vision request timed out.' : (gErr?.message || 'Gemini vision error.')
                };
            }
            continue;
        }

        // NVIDIA NIM provider attempt with AbortController cancellation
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
            max_tokens: 1024,
            temperature: 0.15
        };

        try {
            const nvidiaOutcome = await runAbortableWithTimeout(
                attemptTimeoutMs,
                'NVIDIA vision request timed out.',
                async (signal) => {
                    const response = await fetchFn(endpoint, {
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${nvidiaKey}`,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify(payload),
                        signal
                    });

                    if (!response.ok) {
                        const errText = await response.text();
                        console.warn(`[NVIDIA NIM Error] Model ${candidate.model} returned status ${response.status}:`, errText.slice(0, 150));
                        return {
                            ok: false,
                            status: response.status >= 500 || response.status === 429 ? 502 : response.status,
                            message: `Vision model ${candidate.model} returned status ${response.status}.`,
                            details: errText.slice(0, 200)
                        };
                    }

                    const data = await response.json();
                    const message = data?.choices?.[0]?.message;
                    let content = message?.content;

                    if (!content || typeof content !== 'string' || content.trim() === '') {
                        if (message?.reasoning_content && typeof message.reasoning_content === 'string') {
                            const reasoning = message.reasoning_content.trim();
                            const paragraphs = reasoning.split(/\n\s*\n/).filter(p => p.trim().length > 0);
                            if (paragraphs.length > 0) {
                                content = paragraphs[paragraphs.length - 1].replace(/^[\s*#-]+/gm, '').trim();
                            }
                        }
                    }

                    if (!content || content.trim() === '') {
                        console.warn(`[NVIDIA NIM] Model ${candidate.model} returned empty text, trying next candidate.`);
                        return {
                            ok: false,
                            status: 502,
                            message: `Vision model ${candidate.model} returned an empty response.`
                        };
                    }

                    return { ok: true, description: content.trim() };
                }
            );

            if (nvidiaOutcome.ok) {
                return res.status(200).json({
                    success: true,
                    description: nvidiaOutcome.description,
                    model: candidate.model,
                    provider: 'nvidia',
                    mode
                });
            }

            lastError = {
                status: 502,
                message: nvidiaOutcome.message,
                details: nvidiaOutcome.details || null
            };
        } catch (err) {
            const isTimeout = err?.name === 'AbortError';
            console.warn(`[Vision API Exception] Model ${candidate.model}:`, err?.message || err);
            lastError = {
                status: isTimeout ? 504 : 502,
                message: isTimeout ? 'Vision AI request timed out.' : (err?.message || 'Vision AI request failed.')
            };
        }
    }

    // Never fabricate visual answers — always return structured 502/504
    const returnStatus = lastError?.status === 504 ? 504 : 502;
    return res.status(returnStatus).json({
        success: false,
        error: lastError?.message || 'Vision AI service currently unavailable. Please try capturing the frame again.',
        details: lastError?.details || null
    });
}

handler.GEMINI_VISION_MODELS = GEMINI_VISION_MODELS;
handler.VISION_MODELS = VISION_MODELS;
handler.DEFAULT_BUDGET = DEFAULT_BUDGET;
handler._setTestHooksForTests = _setTestHooksForTests;

module.exports = handler;
