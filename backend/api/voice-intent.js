/**
 * Vercel Serverless Function: /api/voice-intent
 * AI-first multilingual voice understanding for SmartNav (Argus.AI).
 * Supports BOTH direct audio transcription + language detection + intent classification
 * in a single Gemini call, AND text transcript intent classification.
 * Primary: gemini-3.5-flash-lite | Fallback: gemini-3.5-flash
 */

const { GoogleGenAI, Type } = require('@google/genai');
const {
    applyCors,
    getClientIp,
    checkRateLimit,
    loadLocalEnv,
    resolveGeminiApiKey,
    resolveNvidiaApiKey,
    parseJsonBody
} = require('./_security');

loadLocalEnv('GEMINI_API_KEY');
loadLocalEnv('NVIDIA_API_KEY');

const GEMINI_MODELS = [
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash'
];

const NVIDIA_INTENT_MODELS = [
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'
];

const DEFAULT_INTENT_BUDGET = {
    overallTimeoutMs: 8800,
    audioPrimaryMs: 5500,
    textPrimaryMs: 4500,
    fallbackMaxMs: 3400,
    minRemainingMs: 1200
};

const ALLOWED_INTENTS = new Set([
    'visual_question',
    'describe_scene',
    'count_objects',
    'read_text',
    'navigation',
    'object_detection',
    'queue_analysis',
    'camera_check',
    'night_vision',
    'general_question',
    'language_switch',
    'open_profile',
    'clarification',
    'cancel',
    'sos_confirmation'
]);

const ALLOWED_MODULES = new Set([
    'none',
    'live_navigation',
    'pathguide',
    'object_detection',
    'vision_aid',
    'queue_detector',
    'optima_vision',
    'night_vision'
]);

const ALLOWED_VISION_MODES = new Set(['scene', 'medicine', 'document', 'navigation']);
const ALLOWED_LANGUAGES = new Set(['en', 'te', 'hi']);

const ALLOWED_AUDIO_MIMES = new Set([
    'audio/webm',
    'audio/ogg',
    'audio/mp4',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/aac',
    'audio/x-m4a'
]);

const MAX_AUDIO_BASE64_LENGTH = 4 * 1024 * 1024; // ~3 MB raw audio (~30-60s voice note)

// Map flexible intents to legacy action/module/task fields so existing callers remain compatible
const INTENT_COMPAT_MAP = {
    visual_question: { action: 'ask_vision', module: 'vision_aid', task: 'ask_question' },
    describe_scene: { action: 'ask_vision', module: 'vision_aid', task: 'describe_scene' },
    count_objects: { action: 'ask_vision', module: 'vision_aid', task: 'ask_question' },
    read_text: { action: 'ask_vision', module: 'vision_aid', task: 'read_text' },
    navigation: { action: 'open_module', module: 'pathguide', task: 'navigate' },
    object_detection: { action: 'open_module', module: 'object_detection', task: 'detect_objects' },
    queue_analysis: { action: 'open_module', module: 'queue_detector', task: 'detect_queue' },
    camera_check: { action: 'open_module', module: 'optima_vision', task: 'check_visibility' },
    night_vision: { action: 'open_module', module: 'night_vision', task: 'night_mode' },
    general_question: { action: 'general_help', module: 'none', task: 'none' },
    language_switch: { action: 'general_help', module: 'none', task: 'none' },
    open_profile: { action: 'open_profile', module: 'none', task: 'open_profile' },
    clarification: { action: 'clarify', module: 'none', task: 'none' },
    cancel: { action: 'cancel', module: 'none', task: 'none' },
    sos_confirmation: { action: 'trigger_sos', module: 'none', task: 'emergency_sos' }
};

const DEFAULT_PROMPTS = {
    en: {
        clarify: 'Could you please repeat that? You can ask me anything about what is in front of you, ask to read text or medicines, or ask for walking guidance.',
        help: 'I am Argus, your SmartNav assistant. Ask naturally in English, Telugu, or Hindi about what is around you, how many people are ahead, or ask to navigate safely.'
    },
    te: {
        clarify: 'దయచేసి మళ్లీ చెప్పండి. మీ ముందు ఏముందో, ఎంతమంది ఉన్నారో, లేదా మందులు/టెక్స్ట్ చదవమని నన్ను అడగవచ్చు.',
        help: 'నేను ఆర్గస్. మీ చుట్టూ ఏముంది, ఎదురుగా ఎంతమంది ఉన్నారు, లేదా దారి చూపమని తెలుగులో సహజంగా అడగవచ్చు.'
    },
    hi: {
        clarify: 'कृपया दोबारा बोलें। आप मुझसे पूछ सकते हैं कि आपके सामने क्या है, कितने लोग हैं, या टेक्स्ट/दवाई पढ़ने के लिए कह सकते हैं।',
        help: 'मैं आर्गस हूँ। आप हिंदी, तेलुगु या अंग्रेज़ी में स्वाभाविक रूप से पूछ सकते हैं कि आसपास क्या है, रास्ते में कोई रुकावट है या नहीं।'
    }
};

const SYSTEM_INSTRUCTION = `You are the conversational AI brain for SmartNav (assistant name: Argus.AI), a warm, intelligent, multilingual accessibility companion for blind and visually impaired users.
Understand the user's natural meaning from either spoken audio or text in English ("en"), Telugu ("te"), Hindi ("hi"), or mixed speech (e.g. Tenglish/Hinglish). Never require the user to memorize module names.

If audio is supplied:
1. Accurately transcribe the spoken words into "transcript".
2. Identify the actual spoken language ("detectedLanguage": "en" | "te" | "hi"). If audio is silent, noise-only, or unintelligible, you MUST set "transcript": "", "intent": "clarification", and "confidence": 0.1. Never guess a visual task on silent audio.

INTENT CATEGORIES (choose the single best fit):
- "visual_question": User asks a specific question about their surroundings, people, medicine, food, colors, or follows up on the previous view (e.g. "How many people are in front of me?", "What about on my left?", "What medicine is this?", "Is there someone on my left?").
- "describe_scene": User wants a general description of the environment/surroundings (e.g. "What does my surroundings look like?", "Can you describe this place?", "Tell me what is happening around me.").
- "count_objects": User explicitly asks to count people or items ahead ("How many persons are there?").
- "read_text": User asks to read printed text, packet, board, label, or document ("Read the text in front of me.", "What is written on this board?").
- "navigation": User wants to go to a place, open the GPS map, get directions/route/distance to a location, check where a place is, OR wants continuous walking/obstacle guidance.
  * IMPORTANT: SmartNav (Argus.AI) HAS a built-in GPS Live Navigation Map module ("live_navigation") with interactive map, live GPS tracking, animated walking route, nearby landmark voice announcements, and background PathGuide + Object Detection!
  * NEVER say "I cannot open maps", "I don't have access to maps/GPS", or "please use Google Maps / another map app"!
  * Whenever the user speaks in English, Telugu, Hindi, Tenglish, or Hinglish asking to navigate, go to a destination, show route/directions, open the map/GPS, or find where a place/landmark is (e.g. "navigate to railway station", "open map", "take me to Apollo Hospital", "how do I go to the bus stop", "where is the nearest hospital", "నెల్లూరు రైల్వే స్టేషన్‌కి ఎలా వెళ్ళాలి?", "నేను హాస్పిటల్‌కి వెళ్ళాలి", "నాకు బస్ స్టాప్‌కి దారి చూపించు", "మ్యాప్ తెరువు", "జిపిఎస్ ఆన్ చేయి", "రైల్వే స్టేషన్ ఎక్కడ ఉంది?", "मुझे रेलवे स्टेशन जाना है", "अस्पताल का रास्ता बताओ", "बस स्टॉप कैसे जाऊं", "मैप खोलो", "नक्शा दिखाओ", "नजदीकी अस्पताल कहाँ है"):
    - Set "intent": "navigation"
    - Set "targetModule": "live_navigation"
    - Set "destination" to the clean, searchable destination name in English/romanized text (translate common Telugu/Hindi nouns like "రైల్వే స్టేషన్"/"रेलवे स्टेशन" -> "railway station", "ఆసుపత్రి"/"अस्पताल" -> "hospital", "బస్ స్టాప్"/"बस स्टॉप" -> "bus stop", "స్కూల్"/"स्कूल" -> "school", "కాలేజీ"/"कॉलेज" -> "college", "నెల్లూరు"/"नेल्लोर" -> "Nellore"). If user only asks to open the map/GPS with no destination, set "destination": "".
    - Set "response" to a brief confirmation in responseLanguage (e.g. "Opening live GPS navigation to railway station.").
  * ONLY set "targetModule": "pathguide" when the user explicitly asks to open PathGuide Pro or camera obstacle awareness with NO map or destination (e.g. "Open PathGuide Pro", "start obstacle awareness").
- "object_detection": User asks to open live continuous object detection mode.
- "queue_analysis": User asks about a waiting line or queue tracker ("Is there a queue?").
- "camera_check": User asks to inspect camera lens clarity, blur, or hardware visibility.
- "night_vision": User mentions darkness or low light and wants Night Vision enabled.
- "language_switch": User asks to switch or answer in English, Telugu, or Hindi ("Tell me in Telugu", "हिंदी में बोलो", "తెలుగులో చెప్పు"). Set responseLanguage to the requested language.
- "general_question": User asks ANY general knowledge, conversational, greeting, math, science, advice, story, capability, or unrelated topic question not requiring the camera (e.g. "Who are you?", "What is gravity?", "Tell me a joke in Telugu", "2 + 2 * 5", "భూమి గురించి చెప్పు", "भारत की राजधानी क्या है?"). Answer directly, accurately, and intelligently in "response" using 1 to 3 helpful spoken sentences in responseLanguage. Never force unrelated questions onto camera or navigation modules! If a question asks for live real-time web facts (live score, breaking news, current forecast), state what you can help with and politely note live internet data is unavailable.
- "open_profile": User wants to open/edit their profile or emergency contact settings.
- "clarification": Unclear, silent, or ambiguous input. Ask a short, polite clarifying question.
- "cancel": User asks to stop/cancel.
- "sos_confirmation": ONLY when the user explicitly states they are in danger, calls for Emergency SOS, asks to contact their emergency contact, or gives an urgent standalone distress cry like "Hey Argus, help", "Help me!", "సహాయం!", "बचाओ!", or "मदद!". NEVER trigger on task help requests like "help me walk" or "how can you help me?".

LANGUAGE, SCRIPT & VISUAL SAFETY RULES:
- Set "responseLanguage" to the language the user asked for (if switching or translating) or the language they spoke ("detectedLanguage"). For ambiguous single words, default to the user's preferred language setting.
- Write "response" STRICTLY in the pure native script of "responseLanguage": pure English for "en", pure Telugu script (తెలుగు) for "te", pure Devanagari script (हिन्दी) for "hi". NEVER mix foreign or Cyrillic characters. No markdown formatting, URLs, or code.
- For visual intents ("visual_question", "describe_scene", "count_objects", "read_text"):
  - Populate "visionMode" ("medicine" for medicine/pills/bottles, "document" for reading text/boards/signs, "navigation" for path obstacles, else "scene").
  - Populate "visionPrompt" with the complete, self-contained question for the vision AI (resolving follow-ups using conversationHistory).
  - Keep "response" as a brief acknowledgment ONLY (1 short sentence like "Checking your surroundings now."). NEVER invent object counts or visual observations before the camera runs.`;

function normalizeLanguage(lang) {
    const raw = String(lang || 'en').toLowerCase().trim();
    if (raw.startsWith('te') || raw.includes('telugu') || raw.includes('తెలుగు')) return 'te';
    if (raw.startsWith('hi') || raw.includes('hindi') || raw.includes('हिन्दी') || raw.includes('हिंदी')) return 'hi';
    return 'en';
}

function sanitizePlainText(text, maxLen = 480) {
    return String(text || '')
        .replace(/<[^>]*>/g, '')
        .replace(/[*#_~`]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function parseModelJson(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return null;
    try {
        return JSON.parse(trimmed);
    } catch (e) {
        const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fenced && fenced[1]) {
            try {
                return JSON.parse(fenced[1].trim());
            } catch (e2) {}
        }
        const firstBrace = trimmed.indexOf('{');
        const lastBrace = trimmed.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace > firstBrace) {
            try {
                return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
            } catch (e3) {}
        }
        return null;
    }
}

function parseAudioInput(audioRaw, mimeRaw) {
    if (!audioRaw || typeof audioRaw !== 'string') {
        return { present: false };
    }
    let mime = String(mimeRaw || '').toLowerCase().split(';')[0].trim();
    let base64Data = audioRaw.trim();

    if (base64Data.startsWith('data:')) {
        const match = base64Data.match(/^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/i);
        if (!match) {
            return { present: true, valid: false, status: 400, error: 'Invalid audio data URL format.' };
        }
        mime = match[1].toLowerCase().trim();
        base64Data = match[2].trim();
    }

    if (!ALLOWED_AUDIO_MIMES.has(mime)) {
        return { present: true, valid: false, status: 400, error: `Unsupported audio format: ${mime || 'unknown'}.` };
    }
    if (base64Data.length < 32) {
        return { present: true, valid: false, status: 400, error: 'Audio payload is empty.' };
    }
    if (base64Data.length > MAX_AUDIO_BASE64_LENGTH) {
        return { present: true, valid: false, status: 413, error: 'Audio recording too large. Keep voice requests under 3 MB.' };
    }
    if (!/^[A-Za-z0-9+/=\s]+$/.test(base64Data)) {
        return { present: true, valid: false, status: 400, error: 'Invalid base64 audio encoding.' };
    }
    return { present: true, valid: true, mimeType: mime, data: base64Data.replace(/\s+/g, '') };
}

function sanitizeHistory(history) {
    if (!Array.isArray(history)) return [];
    return history
        .slice(-4)
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({
            role: item.role === 'assistant' ? 'assistant' : 'user',
            text: sanitizePlainText(item.text, 200)
        }))
        .filter((item) => item.text.length > 0);
}

/**
 * Validates and normalizes untrusted model JSON into a safe SmartNav intent object.
 * Supports both new flexible schema (`intent`, `detectedLanguage`, `responseLanguage`,
 * `targetModule`, `visionMode`, `visionPrompt`) and legacy compat fields (`action`, `module`, `task`).
 */
function validateIntentPayload(raw, requestedLang = 'en', fallbackTranscript = '', options = {}) {
    const safeReqLang = normalizeLanguage(requestedLang);
    const isAudioInput = Boolean(options && options.isAudioInput);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {
            intent: 'clarification',
            action: 'clarify',
            module: 'none',
            targetModule: 'none',
            task: 'none',
            visionMode: 'scene',
            visionPrompt: '',
            transcript: sanitizePlainText(fallbackTranscript, 500),
            language: safeReqLang,
            detectedLanguage: safeReqLang,
            responseLanguage: safeReqLang,
            confidence: 0,
            response: DEFAULT_PROMPTS[safeReqLang].clarify
        };
    }

    // Support both new `intent` field and legacy `action`/`module` input for compatibility
    let intent = ALLOWED_INTENTS.has(raw.intent) ? raw.intent : null;
    if (!intent) {
        if (raw.action === 'open_module' || raw.action === 'ask_vision') {
            if (raw.module === 'pathguide') intent = 'navigation';
            else if (raw.module === 'object_detection') intent = 'object_detection';
            else if (raw.module === 'queue_detector') intent = 'queue_analysis';
            else if (raw.module === 'optima_vision') intent = 'camera_check';
            else if (raw.module === 'night_vision') intent = 'night_vision';
            else if (raw.module === 'vision_aid') {
                intent = raw.task === 'read_text' ? 'read_text' : raw.task === 'describe_scene' ? 'describe_scene' : 'visual_question';
            } else {
                intent = 'clarification';
            }
        } else if (raw.action === 'trigger_sos') {
            intent = 'sos_confirmation';
        } else if (raw.action === 'open_profile') {
            intent = 'open_profile';
        } else if (raw.action === 'general_help') {
            intent = 'general_question';
        } else if (raw.action === 'cancel') {
            intent = 'cancel';
        } else {
            intent = 'clarification';
        }
    }

    let confidence = Number(raw.confidence);
    if (!Number.isFinite(confidence)) confidence = 0;
    confidence = Math.max(0, Math.min(1, confidence));

    // Safety guard: never trigger SOS on low confidence
    if (intent === 'sos_confirmation' && confidence < 0.75) {
        intent = 'clarification';
    }

    const detectedLanguage = raw.detectedLanguage ? normalizeLanguage(raw.detectedLanguage) : safeReqLang;
    const responseLanguage = raw.responseLanguage
        ? normalizeLanguage(raw.responseLanguage)
        : (raw.language ? normalizeLanguage(raw.language) : detectedLanguage);

    const cleanTranscript = sanitizePlainText(raw.transcript || fallbackTranscript, 500);

    // Prevent silent or empty audio clips from misfiring visual/module actions regardless of confidence
    if (isAudioInput && !cleanTranscript) {
        intent = 'clarification';
    }

    const compat = INTENT_COMPAT_MAP[intent] || INTENT_COMPAT_MAP.clarification;
    const isVisualInlineIntent =
        intent === 'visual_question' ||
        intent === 'describe_scene' ||
        intent === 'count_objects' ||
        intent === 'read_text';
    let targetModule = ALLOWED_MODULES.has(raw.targetModule)
        ? raw.targetModule
        : (isVisualInlineIntent && ALLOWED_INTENTS.has(raw.intent) ? 'none' : compat.module);
    if (intent === 'navigation') {
        targetModule = (raw.targetModule === 'live_navigation' || raw.targetModule === 'pathguide')
            ? raw.targetModule
            : (sanitizePlainText(raw.destination, 120) ? 'live_navigation' : compat.module);
    } else if (intent === 'object_detection' || intent === 'queue_analysis' || intent === 'camera_check' || intent === 'night_vision') {
        targetModule = compat.module;
    } else if (
        intent === 'general_question' ||
        intent === 'language_switch' ||
        intent === 'clarification' ||
        intent === 'cancel' ||
        intent === 'open_profile' ||
        intent === 'sos_confirmation' ||
        (isVisualInlineIntent && ALLOWED_INTENTS.has(raw.intent))
    ) {
        targetModule = 'none';
    }

    const destination = intent === 'navigation'
        ? sanitizePlainText(raw.destination, 120)
        : '';

    const visionMode = ALLOWED_VISION_MODES.has(raw.visionMode)
        ? raw.visionMode
        : (intent === 'read_text' ? 'document' : 'scene');

    const visionPrompt = intent === 'clarification'
        ? ''
        : sanitizePlainText(raw.visionPrompt || cleanTranscript, 300);

    let response = sanitizePlainText(raw.response, 480);
    if (!response || (intent === 'clarification' && isAudioInput && !cleanTranscript)) {
        response = intent === 'general_question'
            ? DEFAULT_PROMPTS[responseLanguage].help
            : DEFAULT_PROMPTS[responseLanguage].clarify;
    }

    return {
        intent,
        action: compat.action,
        module: targetModule,
        targetModule,
        destination,
        task: compat.task,
        visionMode,
        visionPrompt,
        transcript: cleanTranscript,
        language: responseLanguage,
        detectedLanguage,
        responseLanguage,
        confidence,
        response
    };
}

let customClientFactory = null;
let customFetchImpl = null;
let intentBudgetOverride = null;
function _setClientFactoryForTests(factory) {
    customClientFactory = factory;
}
function _setFetchImplForTests(fetchImpl) {
    customFetchImpl = fetchImpl;
}
function _setBudgetForTests(budget) {
    intentBudgetOverride = budget;
}

async function queryNvidiaIntentFallback({ nvidiaKey, contextHeader, cleanTranscript, safeLang, timeoutMs }) {
    const fetchFn = typeof customFetchImpl === 'function' ? customFetchImpl : fetch;
    const endpoint = 'https://integrate.api.nvidia.com/v1/chat/completions';
    const jsonSchemaHint = `Respond ONLY with valid JSON matching this schema (no markdown fences):
{"intent":"${Array.from(ALLOWED_INTENTS).join('|')}","transcript":"${cleanTranscript}","detectedLanguage":"en|te|hi","responseLanguage":"en|te|hi","targetModule":"none|live_navigation|pathguide|object_detection|vision_aid|queue_detector|optima_vision|night_vision","destination":"","visionMode":"scene|medicine|document|navigation","visionPrompt":"...","confidence":0.9,"response":"concise spoken answer in responseLanguage"}`;

    return withTimeoutAbortable(timeoutMs, async (signal) => {
        const resp = await fetchFn(endpoint, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${nvidiaKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                model: NVIDIA_INTENT_MODELS[0],
                messages: [
                    { role: 'system', content: `${SYSTEM_INSTRUCTION}\n\n${jsonSchemaHint}` },
                    { role: 'user', content: `${contextHeader}\nSpoken transcript: "${cleanTranscript}"` }
                ],
                chat_template_kwargs: { enable_thinking: false },
                max_tokens: 512,
                temperature: 0.1
            }),
            signal
        });

        if (!resp || !resp.ok) {
            return { ok: false, status: 502, message: `NVIDIA intent model returned status ${resp?.status || 'unknown'}.` };
        }
        const data = await resp.json();
        const rawText = data?.choices?.[0]?.message?.content;
        const parsedIntent = parseModelJson(rawText);
        if (!parsedIntent) {
            return { ok: false, status: 502, message: 'NVIDIA fallback returned malformed JSON.' };
        }
        return {
            ok: true,
            model: NVIDIA_INTENT_MODELS[0],
            provider: 'nvidia',
            intent: validateIntentPayload(parsedIntent, safeLang, cleanTranscript, { isAudioInput: false })
        };
    });
}

function getGenAIClient(apiKey) {
    if (typeof customClientFactory === 'function') {
        return customClientFactory(apiKey);
    }
    return new GoogleGenAI({ apiKey });
}

async function withTimeoutAbortable(timeoutMs, runner) {
    const controller = new AbortController();
    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            const err = new Error('Gemini intent request timed out.');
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

    const apiKey = resolveGeminiApiKey();
    const nvidiaKey = resolveNvidiaApiKey();

    const parsed = parseJsonBody(req, res, 'Invalid JSON body.');
    if (!parsed.ok) return;

    const {
        transcript = '',
        audio = '',
        audioMimeType = '',
        language = 'en',
        autoDetectLanguage = true,
        conversationHistory = [],
        userName = '',
        allowProviderFallback = false
    } = parsed.body;

    const audioCheck = parseAudioInput(audio, audioMimeType);
    if (audioCheck.present && !audioCheck.valid) {
        return res.status(audioCheck.status).json({
            success: false,
            error: audioCheck.error
        });
    }

    const cleanTranscript = typeof transcript === 'string' ? transcript.trim() : '';
    const canUseNvidiaTextFallback = Boolean(allowProviderFallback && nvidiaKey && cleanTranscript);

    if (!apiKey && !canUseNvidiaTextFallback) {
        return res.status(503).json({
            success: false,
            errorCode: 'GEMINI_KEY_MISSING',
            fallbackToSpeechTranscript: Boolean(nvidiaKey && audioCheck.present),
            error: 'GEMINI_API_KEY is not configured on server.'
        });
    }

    if (!audioCheck.present && !cleanTranscript) {
        return res.status(400).json({
            success: false,
            error: 'Missing required "transcript" string or "audio" payload.'
        });
    }

    if (cleanTranscript.length > 500) {
        return res.status(400).json({
            success: false,
            error: 'Transcript exceeds maximum length of 500 characters.'
        });
    }

    const safeLang = normalizeLanguage(language);
    const cleanName = sanitizePlainText(userName, 60);
    const safeHistory = sanitizeHistory(conversationHistory);
    const historyBlock = safeHistory.length
        ? `\nRecent conversation context:\n${safeHistory.map((h) => `${h.role}: ${h.text}`).join('\n')}`
        : '';

    const contextHeader = `User preferred language setting: "${safeLang}" | Auto-detect spoken language: ${Boolean(autoDetectLanguage)}${cleanName ? ` | User name: "${cleanName}"` : ''}${historyBlock}`;

    const contents = audioCheck.present
        ? [
              { inlineData: { mimeType: audioCheck.mimeType, data: audioCheck.data } },
              { text: `${contextHeader}\nTranscribe the spoken audio, detect the spoken language, and classify the user's intent.` }
          ]
        : `${contextHeader}\nSpoken transcript: "${cleanTranscript}"`;

    const budget = { ...DEFAULT_INTENT_BUDGET, ...(intentBudgetOverride || {}) };
    const PRIMARY_ATTEMPT_MS = audioCheck.present ? budget.audioPrimaryMs : budget.textPrimaryMs;
    const deadline = Date.now() + budget.overallTimeoutMs;
    let lastError = null;

    if (apiKey) {
        const ai = getGenAIClient(apiKey);
        for (let i = 0; i < GEMINI_MODELS.length; i++) {
            const modelName = GEMINI_MODELS[i];
            const remainingMs = deadline - Date.now();
            if (remainingMs < budget.minRemainingMs) {
                lastError = { status: 504, message: 'Voice intent classification exceeded request budget.' };
                break;
            }
            const attemptTimeoutMs = i === 0
                ? Math.min(PRIMARY_ATTEMPT_MS, remainingMs)
                : Math.min(budget.fallbackMaxMs, remainingMs);

            try {
                const result = await withTimeoutAbortable(
                    attemptTimeoutMs,
                    (signal) => ai.models.generateContent({
                        model: modelName,
                        contents,
                        config: {
                            systemInstruction: SYSTEM_INSTRUCTION,
                            temperature: 0.1,
                            maxOutputTokens: 1024,
                            thinkingConfig: { thinkingLevel: 'MINIMAL' },
                            abortSignal: signal,
                            responseMimeType: 'application/json',
                            responseSchema: {
                                type: Type.OBJECT,
                                properties: {
                                    intent: {
                                        type: Type.STRING,
                                        enum: Array.from(ALLOWED_INTENTS)
                                    },
                                    transcript: { type: Type.STRING },
                                    detectedLanguage: {
                                        type: Type.STRING,
                                        enum: Array.from(ALLOWED_LANGUAGES)
                                    },
                                    responseLanguage: {
                                        type: Type.STRING,
                                        enum: Array.from(ALLOWED_LANGUAGES)
                                    },
                                    targetModule: {
                                        type: Type.STRING,
                                        enum: Array.from(ALLOWED_MODULES)
                                    },
                                    destination: { type: Type.STRING },
                                    visionMode: {
                                        type: Type.STRING,
                                        enum: Array.from(ALLOWED_VISION_MODES)
                                    },
                                    visionPrompt: { type: Type.STRING },
                                    confidence: { type: Type.NUMBER },
                                    response: { type: Type.STRING }
                                },
                                required: [
                                    'intent',
                                    'transcript',
                                    'detectedLanguage',
                                    'responseLanguage',
                                    'targetModule',
                                    'visionMode',
                                    'visionPrompt',
                                    'confidence',
                                    'response'
                                ]
                            }
                        }
                    })
                );

                const rawText = typeof result?.text === 'string' ? result.text.trim() : '';
                if (!rawText) {
                    lastError = { status: 502, message: `Model ${modelName} returned an empty response.` };
                    continue;
                }

                const parsedIntent = parseModelJson(rawText);
                if (!parsedIntent) {
                    lastError = { status: 502, message: `Model ${modelName} returned malformed JSON.` };
                    continue;
                }

                const intent = validateIntentPayload(parsedIntent, safeLang, cleanTranscript, {
                    isAudioInput: audioCheck.present
                });
                return res.status(200).json({
                    success: true,
                    model: modelName,
                    provider: 'gemini',
                    intent
                });
            } catch (err) {
                const isTimeout = err?.name === 'AbortError';
                const errStatus = Number(err?.status || err?.code || 0);
                const errMsg = String(err?.message || '');
                const isBadAudio = audioCheck.present && errStatus === 400 && /unable to process input|empty, corrupted, or malformed|invalid_argument/i.test(errMsg);
                if (isBadAudio) {
                    return res.status(422).json({
                        success: false,
                        errorCode: 'AUDIO_UNINTELLIGIBLE',
                        fallbackToSpeechTranscript: true,
                        error: 'Recorded audio was unclear or corrupted.'
                    });
                }
                lastError = {
                    status: isTimeout ? 504 : 502,
                    message: isTimeout ? 'Voice intent classification timed out.' : 'Voice intent service error.'
                };
            }
        }
    }

    // Bounded NVIDIA NIM fallback when text transcript is available and budget remains
    const nvidiaRemainingMs = deadline - Date.now();
    if (canUseNvidiaTextFallback && nvidiaRemainingMs >= budget.minRemainingMs) {
        try {
            const fallbackOutcome = await queryNvidiaIntentFallback({
                nvidiaKey,
                contextHeader,
                cleanTranscript,
                safeLang,
                timeoutMs: Math.min(budget.fallbackMaxMs, nvidiaRemainingMs)
            });
            if (fallbackOutcome && fallbackOutcome.ok) {
                return res.status(200).json({
                    success: true,
                    model: fallbackOutcome.model,
                    provider: fallbackOutcome.provider,
                    intent: fallbackOutcome.intent
                });
            }
        } catch (fbErr) {
            const isTimeout = fbErr?.name === 'AbortError';
            if (!lastError || isTimeout) {
                lastError = {
                    status: isTimeout ? 504 : 502,
                    message: isTimeout ? 'Voice intent classification timed out.' : 'Voice intent service error.'
                };
            }
        }
    }

    const status = lastError?.status === 504 ? 504 : 502;
    return res.status(status).json({
        success: false,
        errorCode: status === 504 ? 'GEMINI_TIMEOUT' : 'GEMINI_UNAVAILABLE',
        fallbackToSpeechTranscript: Boolean(audioCheck.present && nvidiaKey),
        error: lastError?.message || 'Unable to classify voice intent.'
    });
}

handler.validateIntentPayload = validateIntentPayload;
handler.parseAudioInput = parseAudioInput;
handler.ALLOWED_INTENTS = ALLOWED_INTENTS;
handler.ALLOWED_MODULES = ALLOWED_MODULES;
handler.GEMINI_MODELS = GEMINI_MODELS;
handler.NVIDIA_INTENT_MODELS = NVIDIA_INTENT_MODELS;
handler.DEFAULT_INTENT_BUDGET = DEFAULT_INTENT_BUDGET;
handler._setClientFactoryForTests = _setClientFactoryForTests;
handler._setFetchImplForTests = _setFetchImplForTests;
handler._setBudgetForTests = _setBudgetForTests;

module.exports = handler;
