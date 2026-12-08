/**
 * Vercel Serverless Function: /api/voice-intent
 * Secure server-side Gemini intent classification for SmartNav (Argus.AI).
 * Primary: gemini-3.5-flash-lite | Fallback: gemini-3.5-flash
 */

const { GoogleGenAI, Type } = require('@google/genai');
const {
    applyCors,
    getClientIp,
    checkRateLimit,
    loadLocalEnv,
    parseJsonBody
} = require('./_security');

loadLocalEnv('GEMINI_API_KEY');

const GEMINI_MODELS = [
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash'
];

const ALLOWED_ACTIONS = new Set([
    'open_module',
    'ask_vision',
    'general_help',
    'clarify',
    'unknown',
    'cancel',
    'open_profile',
    'trigger_sos'
]);

const ALLOWED_MODULES = new Set([
    'pathguide',
    'object_detection',
    'vision_aid',
    'queue_detector',
    'optima_vision',
    'night_vision',
    'none'
]);

const ASSISTIVE_MODULES = new Set([
    'pathguide',
    'object_detection',
    'vision_aid',
    'queue_detector',
    'optima_vision',
    'night_vision'
]);

const ALLOWED_TASKS = new Set([
    'none',
    'navigate',
    'detect_objects',
    'identify_medicine',
    'read_text',
    'describe_scene',
    'ask_question',
    'detect_queue',
    'check_visibility',
    'night_mode',
    'emergency_sos',
    'open_profile'
]);

const ALLOWED_LANGUAGES = new Set(['en', 'te', 'hi']);

const DEFAULT_PROMPTS = {
    en: {
        clarify: 'Could you please repeat that? You can ask me to navigate, identify objects, read text or medicine, check a queue, check camera visibility, or turn on night vision.',
        help: 'I am Argus, your SmartNav assistant. Ask naturally to navigate safely, identify objects or people, read text or medicines, check queues, inspect camera quality, or turn on night vision.'
    },
    te: {
        clarify: 'దయచేసి మళ్లీ చెప్పండి. దారి చూపమని, వస్తువులను గుర్తించమని, టెక్స్ట్ లేదా మందులు చదవమని, క్యూ చూడమని, లేదా నైట్ విజన్ ఆన్ చేయమని అడగవచ్చు.',
        help: 'నేను ఆర్గస్. మీరు నడవడానికి దారి, ఎదురుగా ఉన్న వస్తువులు, మందులు లేదా టెక్స్ట్ చదవడం, క్యూ, కెమెరా నాణ్యత, లేదా నైట్ విజన్ గురించి సహజంగా అడగవచ్చు.'
    },
    hi: {
        clarify: 'कृपया दोबारा बोलें। आप रास्ता बताने, वस्तु पहचानने, टेक्स्ट या दवाई पढ़ने, कतार जांचने, कैमरा जांचने या नाइट विज़न चालू करने के लिए कह सकते हैं।',
        help: 'मैं आर्गस हूँ। आप सुरक्षित चलने, सामने की वस्तुएं पहचानने, दवाई या टेक्स्ट पढ़ने, कतार गिनने, कैमरा गुणवत्ता या नाइट विज़न के लिए स्वाभाविक रूप से पूछ सकते हैं।'
    }
};

const SYSTEM_INSTRUCTION = `You are the voice intent classifier for SmartNav (assistant name: Argus.AI), an accessibility companion for blind and visually impaired users.
Classify the user's natural-language request (English, Telugu, Hindi, or mixed-language, possibly with minor speech-to-text typos) into a strict JSON intent object.

AVAILABLE MODULES (choose ONLY from these exact module IDs):
1. "pathguide" — walking guidance, obstacle avoidance, path safety, safe navigation ("help me walk", "obstacles ahead", "నాకు దారి చూపించు", "रास्ता बताओ").
2. "object_detection" — identifying nearby objects or people in front ("who is in front of me", "tell me what object I am holding", "నా ముందు ఎవరు ఉన్నారు", "मेरे सामने कौन है").
3. "vision_aid" — visual scene explanations, reading printed text/boards/documents, medicine/package/label identification, answering visual questions ("what medicine is this", "read this packet", "explain what is happening around me").
   - Use action "ask_vision" or "open_module" with task "identify_medicine", "read_text", "describe_scene", or "ask_question".
4. "queue_detector" — detecting queues, waiting lines, or counting people waiting ("is there a queue", "how many people are waiting", "లైన్లో ఎంతమంది ఉన్నారు", "कतार में कितने लोग हैं").
5. "optima_vision" — checking whether the camera sees clearly, blur, brightness, lens obstruction ("check if camera sees clearly", "is lens blurry").
6. "night_vision" — ONLY when the user mentions darkness, low light, night mode, or wanting to see in the dark ("cannot see in this darkness", "turn on night vision", "చీకటిగా ఉంది", "अंधेरा है"). Keep distinct from "pathguide".

OTHER ACTIONS:
- "open_profile": opening or editing user profile or language settings.
- "trigger_sos": ONLY for explicit danger or emergency help requests ("I am in danger", "emergency SOS", "call emergency contact"). NEVER classify casual "help" or unclear speech as SOS.
- "general_help": user asks what Argus can do.
- "cancel": user asks to stop/cancel listening or speech.
- "clarify" / "unknown": ambiguous, empty, or off-topic speech (set module="none").

LANGUAGE & RESPONSE RULES:
- Respond in the requested language ("en" = concise natural English, "te" = concise natural Telugu, "hi" = concise natural Hindi).
- Keep "response" short, clear, polite, and screen-reader/TTS friendly (1 short sentence, no markdown).
- Never output URLs, code, or executable instructions.`;

function normalizeLanguage(lang) {
    const raw = String(lang || 'en').toLowerCase().trim();
    if (raw.startsWith('te')) return 'te';
    if (raw.startsWith('hi')) return 'hi';
    return 'en';
}

function sanitizePlainText(text, maxLen = 220) {
    return String(text || '')
        .replace(/<[^>]*>/g, '')
        .replace(/[*#_~`]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

/**
 * Validates and normalizes untrusted model JSON into a safe SmartNav intent object.
 */
function validateIntentPayload(raw, requestedLang = 'en') {
    const safeLang = normalizeLanguage(requestedLang);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {
            action: 'clarify',
            module: 'none',
            task: 'none',
            language: safeLang,
            confidence: 0,
            response: DEFAULT_PROMPTS[safeLang].clarify
        };
    }

    let action = ALLOWED_ACTIONS.has(raw.action) ? raw.action : 'clarify';
    let mod = ALLOWED_MODULES.has(raw.module) ? raw.module : 'none';
    let task = ALLOWED_TASKS.has(raw.task) ? raw.task : 'none';
    const language = ALLOWED_LANGUAGES.has(raw.language) ? raw.language : safeLang;

    let confidence = Number(raw.confidence);
    if (!Number.isFinite(confidence)) confidence = 0;
    confidence = Math.max(0, Math.min(1, confidence));

    // Reject module actions if module is not one of the 6 approved modules
    if ((action === 'open_module' || action === 'ask_vision') && !ASSISTIVE_MODULES.has(mod)) {
        action = 'clarify';
        mod = 'none';
        task = 'none';
    }

    // Never allow low-confidence or ambiguous SOS triggers
    if (action === 'trigger_sos' && confidence < 0.75) {
        action = 'clarify';
        mod = 'none';
        task = 'none';
    }

    if (action === 'open_profile') {
        mod = 'none';
        task = 'open_profile';
    } else if (action === 'trigger_sos') {
        mod = 'none';
        task = 'emergency_sos';
    } else if (action === 'general_help' || action === 'clarify' || action === 'unknown' || action === 'cancel') {
        mod = 'none';
        task = 'none';
    }

    let response = sanitizePlainText(raw.response, 240);
    if (!response) {
        response = action === 'general_help'
            ? DEFAULT_PROMPTS[safeLang].help
            : DEFAULT_PROMPTS[safeLang].clarify;
    }

    return {
        action,
        module: mod,
        task,
        language,
        confidence,
        response
    };
}

let customClientFactory = null;
function _setClientFactoryForTests(factory) {
    customClientFactory = factory;
}

function getGenAIClient(apiKey) {
    if (typeof customClientFactory === 'function') {
        return customClientFactory(apiKey);
    }
    return new GoogleGenAI({ apiKey });
}

function withTimeout(promise, timeoutMs) {
    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const err = new Error('Gemini intent request timed out.');
            err.name = 'AbortError';
            reject(err);
        }, timeoutMs);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => {
        if (timer) clearTimeout(timer);
    });
}

async function handler(req, res) {
    if (!applyCors(req, res, 'POST, OPTIONS')) {
        return res.status(403).json({
            success: false,
            error: 'Origin not allowed.'
        });
    }

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method !== 'POST') {
        return res.status(405).json({
            success: false,
            error: 'Method Not Allowed. Use POST.'
        });
    }

    const rate = checkRateLimit(`voice-intent:${getClientIp(req)}`, 30, 60000);
    if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        return res.status(429).json({
            success: false,
            error: `Too many voice requests. Please retry in ${rate.retryAfterSeconds} seconds.`
        });
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
        return res.status(503).json({
            success: false,
            error: 'GEMINI_API_KEY is not configured on server.'
        });
    }

    const parsed = parseJsonBody(req, res, 'Invalid JSON body.');
    if (!parsed.ok) return;

    const { transcript, language = 'en', userName = '' } = parsed.body;
    if (!transcript || typeof transcript !== 'string' || !transcript.trim()) {
        return res.status(400).json({
            success: false,
            error: 'Missing required "transcript" string.'
        });
    }

    const cleanTranscript = transcript.trim();
    if (cleanTranscript.length > 500) {
        return res.status(400).json({
            success: false,
            error: 'Transcript exceeds maximum length of 500 characters.'
        });
    }

    const safeLang = normalizeLanguage(language);
    const cleanName = sanitizePlainText(userName, 60);
    const userPrompt = `Preferred language: "${safeLang}"${cleanName ? ` | User name: "${cleanName}"` : ''}\nSpoken transcript: "${cleanTranscript}"`;

    const ai = getGenAIClient(apiKey);
    const OVERALL_TIMEOUT_MS = 8500; // Fits within Vercel 10s Hobby limit across both attempts
    const PRIMARY_ATTEMPT_MS = 4500;
    const deadline = Date.now() + OVERALL_TIMEOUT_MS;
    let lastError = null;

    for (let i = 0; i < GEMINI_MODELS.length; i++) {
        const modelName = GEMINI_MODELS[i];
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 250) {
            lastError = { status: 504, message: 'Voice intent classification exceeded request budget.' };
            break;
        }
        const attemptTimeoutMs = i === 0 ? Math.min(PRIMARY_ATTEMPT_MS, remainingMs) : remainingMs;

        try {
            const result = await withTimeout(
                ai.models.generateContent({
                    model: modelName,
                    contents: userPrompt,
                    config: {
                        systemInstruction: SYSTEM_INSTRUCTION,
                        temperature: 0.1,
                        maxOutputTokens: 256,
                        responseMimeType: 'application/json',
                        responseSchema: {
                            type: Type.OBJECT,
                            properties: {
                                action: {
                                    type: Type.STRING,
                                    enum: Array.from(ALLOWED_ACTIONS)
                                },
                                module: {
                                    type: Type.STRING,
                                    enum: Array.from(ALLOWED_MODULES)
                                },
                                task: {
                                    type: Type.STRING,
                                    enum: Array.from(ALLOWED_TASKS)
                                },
                                language: {
                                    type: Type.STRING,
                                    enum: Array.from(ALLOWED_LANGUAGES)
                                },
                                confidence: { type: Type.NUMBER },
                                response: { type: Type.STRING }
                            },
                            required: ['action', 'module', 'task', 'language', 'confidence', 'response']
                        }
                    }
                }),
                attemptTimeoutMs
            );

            const rawText = typeof result?.text === 'string' ? result.text.trim() : '';
            if (!rawText) {
                lastError = { status: 502, message: `Model ${modelName} returned an empty response.` };
                continue;
            }

            let parsedIntent;
            try {
                parsedIntent = JSON.parse(rawText);
            } catch (jsonErr) {
                lastError = { status: 502, message: `Model ${modelName} returned malformed JSON.` };
                continue;
            }

            const intent = validateIntentPayload(parsedIntent, safeLang);
            return res.status(200).json({
                success: true,
                model: modelName,
                intent
            });
        } catch (err) {
            const isTimeout = err?.name === 'AbortError';
            lastError = {
                status: isTimeout ? 504 : 502,
                message: isTimeout ? 'Voice intent classification timed out.' : 'Voice intent service error.'
            };
        }
    }

    const status = lastError?.status === 504 ? 504 : 502;
    return res.status(status).json({
        success: false,
        error: lastError?.message || 'Unable to classify voice intent.'
    });
}

handler.validateIntentPayload = validateIntentPayload;
handler.ALLOWED_ACTIONS = ALLOWED_ACTIONS;
handler.ALLOWED_MODULES = ALLOWED_MODULES;
handler.ASSISTIVE_MODULES = ASSISTIVE_MODULES;
handler.GEMINI_MODELS = GEMINI_MODELS;
handler._setClientFactoryForTests = _setClientFactoryForTests;

module.exports = handler;
