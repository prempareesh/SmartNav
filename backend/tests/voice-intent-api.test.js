const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const voiceIntentHandler = require('../api/voice-intent.js');
const { _resetSecurityStateForTests } = require('../api/_security.js');

function createReqRes(method = 'POST', body = {}, headers = {}) {
    const req = { method, body, headers };
    const res = {
        statusCode: 200,
        headers: {},
        body: null,
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
        status(code) { this.statusCode = code; return this; },
        json(data) { this.body = data; return this; },
        end() { return this; }
    };
    return { req, res };
}

function createCompanionHarness({ fetchImpl, speechErrorOnStart = null } = {}) {
    const store = new Map();
    const elements = new Map();
    const spoken = [];
    let sosModalTriggered = 0;

    function makeEl(id) {
        const classes = new Set();
        return {
            id,
            value: 'en',
            textContent: '',
            innerHTML: '',
            listeners: {},
            attributes: {},
            classList: {
                add: (...c) => c.forEach((x) => classes.add(x)),
                remove: (...c) => c.forEach((x) => classes.delete(x)),
                contains: (c) => classes.has(c),
                toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c)))
            },
            setAttribute: function (k, v) { this.attributes[k] = String(v); },
            getAttribute: function (k) { return this.attributes[k] || null; },
            addEventListener: function (ev, cb) { (this.listeners[ev] = this.listeners[ev] || []).push(cb); }
        };
    }

    [
        'companion-robot-stage', 'companion-robot-status', 'companion-status-text',
        'companion-greeting-text', 'btn-tap-to-speak', 'tap-to-speak-label',
        'voice-hint-text', 'voice-transcript-card', 'voice-transcript-text',
        'btn-header-profile', 'header-profile-name', 'header-language-select',
        'btn-wake-toggle', 'wake-toggle-label'
    ].forEach((id) => elements.set(id, makeEl(id)));

    const navHistory = [];
    let currentHref = '';
    const mockLocation = {
        get href() { return currentHref; },
        set href(v) { currentHref = v; navHistory.push(v); }
    };

    class MockSpeechRecognition {
        constructor() {
            this.lang = 'en-IN';
            this.continuous = false;
            this.interimResults = true;
            this.maxAlternatives = 3;
        }
        start() {
            if (speechErrorOnStart) {
                if (this.onerror) this.onerror({ error: speechErrorOnStart });
                return;
            }
            if (this.onstart) this.onstart();
        }
        stop() {}
        abort() {}
    }

    const mockWindow = {
        location: mockLocation,
        localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v)),
            removeItem: (k) => store.delete(k)
        },
        addEventListener: () => {},
        setInterval: () => ({ unref: () => {} }),
        SpeechRecognition: MockSpeechRecognition,
        webkitSpeechRecognition: MockSpeechRecognition,
        speechSynthesis: {
            speaking: false,
            pending: false,
            paused: false,
            getVoices: () => [
                { name: 'English India', lang: 'en-IN', default: true },
                { name: 'Telugu India', lang: 'te-IN', default: false },
                { name: 'Hindi India', lang: 'hi-IN', default: false }
            ],
            cancel: () => {},
            resume: () => {},
            speak: (u) => {
                spoken.push({ text: u.text, lang: u.lang });
                setTimeout(() => { if (u.onend) u.onend(); }, 5);
            }
        },
        SpeechSynthesisUtterance: function (text) { this.text = text; },
        triggerEmergencySOS: () => { sosModalTriggered++; },
        fetch: fetchImpl
    };

    global.window = mockWindow;
    global.document = {
        readyState: 'complete',
        getElementById: (id) => elements.get(id) || null,
        addEventListener: () => {}
    };
    global.localStorage = mockWindow.localStorage;
    global.SpeechSynthesisUtterance = mockWindow.SpeechSynthesisUtterance;

    // Replace window.speechSynthesis callback timing cleanly so tests are deterministic and fast
    mockWindow.speechSynthesis.speak = (u) => {
        spoken.push({ text: u.text, lang: u.lang });
        if (typeof u.onend === 'function') u.onend();
    };

    delete require.cache[require.resolve('../../frontend/assets/js/voice-profile-core.js')];
    delete require.cache[require.resolve('../../frontend/assets/js/companion-controller.js')];
    global.ArgusProfile = require('../../frontend/assets/js/voice-profile-core.js');
    require('../../frontend/assets/js/companion-controller.js');
    const controller = mockWindow.argusCompanion;
    // Also override speechService.speak directly in test harness so there are zero background cancel timers
    controller.speechService = {
        isSupported: () => true,
        setLanguage: (code) => {
            const map = { en: 'en-IN', te: 'te-IN', hi: 'hi-IN' };
            controller.speechService.lang = map[code] || 'en-IN';
        },
        lang: 'en-IN',
        speak: (text, onEnd) => {
            spoken.push({ text, lang: controller.speechService.lang });
            if (onEnd) onEnd();
        },
        startListening: (cb, opts) => {
            if (speechErrorOnStart) {
                controller._onError('Microphone permission was denied.');
                return;
            }
            controller._onListeningChange(true);
        },
        stopListening: () => {},
        cancel: () => {}
    };

    return {
        controller,
        mockWindow,
        elements,
        spoken,
        navHistory,
        getSosModalTriggered: () => sosModalTriggered
    };
}

test('Gemini Voice Intent Endpoint (/api/voice-intent) — Security & Validation', async (t) => {
    const prevKey = process.env.GEMINI_API_KEY;

    t.afterEach(() => {
        voiceIntentHandler._setClientFactoryForTests(null);
        _resetSecurityStateForTests();
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevKey;
    });

    await t.test('1. Enforces explicit trusted CORS, POST-only, transcript length, and missing key 503', async () => {
        const opt = createReqRes('OPTIONS', {}, { origin: 'https://smartnav-eight.vercel.app' });
        await voiceIntentHandler(opt.req, opt.res);
        assert.equal(opt.res.statusCode, 200);
        assert.equal(opt.res.headers['access-control-allow-origin'], 'https://smartnav-eight.vercel.app');

        const badOrigin = createReqRes('OPTIONS', {}, { origin: 'https://evil.example.com' });
        await voiceIntentHandler(badOrigin.req, badOrigin.res);
        assert.equal(badOrigin.res.statusCode, 403);

        const getRes = createReqRes('GET');
        await voiceIntentHandler(getRes.req, getRes.res);
        assert.equal(getRes.res.statusCode, 405);

        delete process.env.GEMINI_API_KEY;
        const noKey = createReqRes('POST', { transcript: 'hello' });
        await voiceIntentHandler(noKey.req, noKey.res);
        assert.equal(noKey.res.statusCode, 503);

        process.env.GEMINI_API_KEY = 'TEST_KEY_ONLY';
        const emptyTx = createReqRes('POST', { transcript: '   ' });
        await voiceIntentHandler(emptyTx.req, emptyTx.res);
        assert.equal(emptyTx.res.statusCode, 400);

        const longTx = createReqRes('POST', { transcript: 'a'.repeat(501) });
        await voiceIntentHandler(longTx.req, longTx.res);
        assert.equal(longTx.res.statusCode, 400);
    });

    await t.test('2. (J & M) Sanitizes invalid module values, XSS tags, and low-confidence SOS', () => {
        const badModule = voiceIntentHandler.validateIntentPayload({
            action: 'open_module',
            module: 'arbitrary_shell_exec',
            task: 'hack',
            language: 'en',
            confidence: 0.99,
            response: '<script>alert(1)</script>Opening fake module.'
        }, 'en');
        assert.equal(badModule.action, 'clarify');
        assert.equal(badModule.module, 'none');
        assert.equal(badModule.response.includes('<script>'), false);

        const lowConfSos = voiceIntentHandler.validateIntentPayload({
            action: 'trigger_sos',
            module: 'none',
            task: 'emergency_sos',
            language: 'en',
            confidence: 0.42,
            response: 'Sending SOS'
        }, 'en');
        assert.equal(lowConfSos.action, 'clarify');
    });

    await t.test('3. (I) Handles Gemini timeout, malformed JSON, and falls back to secondary Flash model', async () => {
        process.env.GEMINI_API_KEY = 'TEST_KEY_ONLY';
        let calls = [];
        voiceIntentHandler._setClientFactoryForTests(() => ({
            models: {
                generateContent: async ({ model }) => {
                    calls.push(model);
                    if (model === 'gemini-3.5-flash-lite') {
                        return { text: '{not valid json' };
                    }
                    return {
                        text: JSON.stringify({
                            action: 'open_module',
                            module: 'night_vision',
                            task: 'night_mode',
                            language: 'en',
                            confidence: 0.91,
                            response: 'Turning on Night Vision mode.'
                        })
                    };
                }
            }
        }));

        const { req, res } = createReqRes('POST', {
            transcript: 'I cannot see properly in this darkness',
            language: 'en'
        });
        await voiceIntentHandler(req, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(calls, ['gemini-3.5-flash-lite', 'gemini-3.5-flash']);
        assert.equal(res.body.intent.module, 'night_vision');

        // Timeout test
        voiceIntentHandler._setClientFactoryForTests(() => ({
            models: {
                generateContent: async () => {
                    const err = new Error('Timed out');
                    err.name = 'AbortError';
                    throw err;
                }
            }
        }));
        const tRes = createReqRes('POST', { transcript: 'Help me walk' });
        await voiceIntentHandler(tRes.req, tRes.res);
        assert.equal(tRes.res.statusCode, 504);
        assert.equal(tRes.res.body.success, false);
        voiceIntentHandler._setClientFactoryForTests(null);
    });

    await t.test('3b. Enforces /api/voice-intent shared budget with abortSignal & skips fallback when remaining budget is low', async () => {
        process.env.GEMINI_API_KEY = 'TEST_KEY_ONLY';
        let aborted = false;
        let attempts = 0;

        voiceIntentHandler._setBudgetForTests({
            overallTimeoutMs: 75,
            audioPrimaryMs: 65,
            textPrimaryMs: 65,
            fallbackMaxMs: 60,
            minRemainingMs: 40
        });
        voiceIntentHandler._setClientFactoryForTests(() => ({
            models: {
                generateContent: ({ config }) => {
                    attempts++;
                    return new Promise((_, reject) => {
                        if (config && config.abortSignal) {
                            config.abortSignal.addEventListener('abort', () => {
                                aborted = true;
                                const err = new Error('Aborted');
                                err.name = 'AbortError';
                                reject(err);
                            });
                        }
                    });
                }
            }
        }));

        try {
            const { req, res } = createReqRes('POST', { transcript: 'What is ahead of me?' });
            await voiceIntentHandler(req, res);
            assert.equal(aborted, true, 'Primary Gemini call must receive abortSignal abort');
            assert.equal(attempts, 1, 'Must NOT invoke fallback when remaining budget is below minRemainingMs');
            assert.equal(res.statusCode, 504);
            assert.equal(res.body.success, false);
        } finally {
            voiceIntentHandler._setBudgetForTests(null);
            voiceIntentHandler._setClientFactoryForTests(null);
        }
    });

    await t.test('4. Validates multimodal audio payloads (format, MIME, size) and runs single-call transcription + intent', async () => {
        process.env.GEMINI_API_KEY = 'TEST_KEY_ONLY';
        const badMime = createReqRes('POST', { audio: 'data:audio/flac;base64,' + 'A'.repeat(64) });
        await voiceIntentHandler(badMime.req, badMime.res);
        assert.equal(badMime.res.statusCode, 400);

        const tooBig = createReqRes('POST', { audio: 'data:audio/webm;base64,' + 'A'.repeat(4 * 1024 * 1024 + 10) });
        await voiceIntentHandler(tooBig.req, tooBig.res);
        assert.equal(tooBig.res.statusCode, 413);

        let sdkCalls = 0;
        voiceIntentHandler._setClientFactoryForTests(() => ({
            models: {
                generateContent: async () => {
                    sdkCalls++;
                    return {
                        text: JSON.stringify({
                            intent: 'visual_question',
                            transcript: 'నా ముందు ఎంతమంది ఉన్నారు?',
                            detectedLanguage: 'te',
                            responseLanguage: 'te',
                            targetModule: 'none',
                            visionMode: 'scene',
                            visionPrompt: 'నా ముందు ఎంతమంది ఉన్నారు?',
                            confidence: 0.96,
                            response: 'మీ ముందు ఎంతమంది ఉన్నారో చూస్తున్నాను.'
                        })
                    };
                }
            }
        }));

        const validAudio = createReqRes('POST', {
            audio: 'data:audio/webm;codecs=opus;base64,' + 'A'.repeat(120),
            language: 'en',
            autoDetectLanguage: true
        });
        await voiceIntentHandler(validAudio.req, validAudio.res);
        assert.equal(validAudio.res.statusCode, 200);
        assert.equal(sdkCalls, 1);
        assert.equal(validAudio.res.body.intent.detectedLanguage, 'te');
        assert.equal(validAudio.res.body.intent.intent, 'visual_question');
        assert.equal(validAudio.res.body.intent.transcript, 'నా ముందు ఎంతమంది ఉన్నారు?');
        voiceIntentHandler._setClientFactoryForTests(null);
    });
});

test('Companion Controller — Natural Intent, Multilingual Routing, Fallback & Safety (Mocked API)', async (t) => {
    await t.test('A-F. Maps EN/TE/HI/mixed/ASR-typo intents to exact modules & VisionAid medicine task', async () => {
        const scenarios = [
            {
                name: 'English medicine identification -> VisionAid medicine autoScan',
                lang: 'en',
                transcript: 'Can you tell me what medicine is in front of me?',
                intent: { action: 'ask_vision', module: 'vision_aid', task: 'identify_medicine', language: 'en', confidence: 0.96, response: 'Identifying the medicine in front of you.' },
                expectedUrl: './modules/visual-explanation/index.html?mode=medicine&autoScan=1'
            },
            {
                name: 'English obstacle walking guidance -> PathGuide Pro (distinct from Night Vision)',
                lang: 'en',
                transcript: 'Help me walk without hitting anything.',
                intent: { action: 'open_module', module: 'pathguide', task: 'navigate', language: 'en', confidence: 0.94, response: 'Starting PathGuide Pro navigation.' },
                expectedUrl: './modules/night-vision/index.html'
            },
            {
                name: 'English darkness -> Night Vision ON mode',
                lang: 'en',
                transcript: 'I cannot see properly in this darkness.',
                intent: { action: 'open_module', module: 'night_vision', task: 'night_mode', language: 'en', confidence: 0.93, response: 'Turning on Night Vision.' },
                expectedUrl: './modules/night-vision/index.html?mode=ON'
            },
            {
                name: 'Telugu natural reading -> VisionAid document autoScan',
                lang: 'te',
                transcript: 'ఈ ప్యాకెట్ మీద ఏమి రాసి ఉందో చదువు',
                intent: { action: 'ask_vision', module: 'vision_aid', task: 'read_text', language: 'te', confidence: 0.92, response: 'ప్యాకెట్ పై ఉన్న టెక్స్ట్ చదువుతున్నాను.' },
                expectedUrl: './modules/visual-explanation/index.html?mode=document&autoScan=1'
            },
            {
                name: 'Hindi natural queue -> Queue Detector',
                lang: 'hi',
                transcript: 'सामने लाइन में कितने लोग खड़े हैं?',
                intent: { action: 'open_module', module: 'queue_detector', task: 'detect_queue', language: 'hi', confidence: 0.91, response: 'कतार में लोगों की गिनती खोल रहा हूँ।' },
                expectedUrl: './modules/queue-detection/index.html'
            },
            {
                name: 'Mixed-language + ASR typo -> Optima Vision camera check',
                lang: 'hi',
                transcript: 'Argus camera blurry check karo visibility',
                intent: { action: 'open_module', module: 'optima_vision', task: 'check_visibility', language: 'hi', confidence: 0.89, response: 'कैमरा स्पष्टता जांच खोल रहा हूँ।' },
                expectedUrl: './modules/camera-check/index.html'
            }
        ];

        for (const sc of scenarios) {
            const { controller, mockWindow, spoken } = createCompanionHarness({
                fetchImpl: async () => ({
                    ok: true,
                    json: async () => ({ success: true, model: 'gemini-3.5-flash-lite', intent: sc.intent })
                })
            });
            controller.setLanguage(sc.lang, false);
            await controller.processNaturalVoiceCommand(sc.transcript);
            await new Promise((r) => setTimeout(r, 30));
            assert.equal(mockWindow.location.href, sc.expectedUrl, `Failed route for ${sc.name}`);
            assert.ok(spoken.some((s) => s.text === sc.intent.response), `Failed TTS for ${sc.name}`);
        }
    });

    await t.test('G & H. Ambiguous/low-confidence & unknown intents clarify without navigating', async () => {
        const { controller, mockWindow, spoken } = createCompanionHarness({
            fetchImpl: async () => ({
                ok: true,
                json: async () => ({
                    success: true,
                    intent: { action: 'open_module', module: 'vision_aid', task: 'describe_scene', language: 'en', confidence: 0.35, response: 'Could you clarify if you want object detection or reading?' }
                })
            })
        });
        await controller.processNaturalVoiceCommand('uh maybe something');
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(mockWindow.location.href, '');
        assert.ok(spoken[0].text.includes('clarify'));
    });

    await t.test('I & J. Falls back to keyword matcher when Gemini fails or returns unsafe module', async () => {
        const { controller, mockWindow } = createCompanionHarness({
            fetchImpl: async () => ({
                ok: false,
                status: 503,
                json: async () => ({ success: false, error: 'Unavailable' })
            })
        });
        await controller.processNaturalVoiceCommand('How many people are waiting in line?');
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(mockWindow.location.href, './modules/queue-detection/index.html');
    });

    await t.test('K. Microphone permission denial updates accessible status and disables hands-free', () => {
        const { controller, elements } = createCompanionHarness({
            speechErrorOnStart: 'not-allowed'
        });
        controller.toggleWakeWord(true);
        assert.equal(controller.wakeWordEnabled, false);
        assert.equal(elements.get('companion-status-text').textContent, 'Microphone blocked');
    });

    await t.test('L. Prevents simultaneous Gemini requests and duplicate module navigation', async () => {
        let resolveFirst;
        let fetchCount = 0;
        const { controller, navHistory } = createCompanionHarness({
            fetchImpl: () => {
                fetchCount++;
                return new Promise((r) => { resolveFirst = r; });
            }
        });

        const firstCall = controller.processNaturalVoiceCommand('What object is ahead?');
        const secondCall = await controller.processNaturalVoiceCommand('Another request');
        assert.equal(secondCall, null);
        assert.equal(fetchCount, 1);

        resolveFirst({
            ok: true,
            json: async () => ({
                success: true,
                intent: { action: 'open_module', module: 'object_detection', task: 'detect_objects', language: 'en', confidence: 0.9, response: 'Opening Object Detection Pro.' }
            })
        });
        await firstCall;
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(navHistory.length, 1);
        assert.equal(navHistory[0], './modules/object-detection/index.html');
    });

    await t.test('M. High-confidence SOS opens confirmation modal ONLY; never bypasses confirmation', async () => {
        const { controller, mockWindow, getSosModalTriggered } = createCompanionHarness({
            fetchImpl: async () => ({
                ok: true,
                json: async () => ({
                    success: true,
                    intent: { action: 'trigger_sos', module: 'none', task: 'emergency_sos', language: 'en', confidence: 0.95, response: 'Opening Emergency SOS confirmation.' }
                })
            })
        });
        await controller.processNaturalVoiceCommand('Emergency! Call my emergency contact!');
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(getSosModalTriggered(), 1);
        assert.equal(mockWindow.location.href, '');
    });

    await t.test('VisionAid auto-task reads ?mode=medicine&autoScan=1 and triggers /api/vision', async () => {
        const calls = [];
        const spoken = [];
        const resultTextEl = { innerText: '' };
        const cameraStatusEl = { innerText: '' };
        const confidenceEl = { innerText: '' };
        const tagEl = { innerText: '' };
        const customInputEl = { value: '' };
        const scanBtnEl = { disabled: false, innerHTML: '', addEventListener: () => {} };
        const speakBtnEl = { style: {}, addEventListener: () => {} };
        const modeButtons = ['scene', 'medicine', 'document', 'navigation'].map((m) => ({
            dataset: { mode: m },
            classList: {
                active: m === 'scene',
                toggle: function (cls, f) { if (cls === 'active') this.active = Boolean(f); },
                add: function () { this.active = true; },
                remove: function () { this.active = false; }
            },
            addEventListener: () => {}
        }));

        const mockCtx = { drawImage: () => {} };
        const mockCanvas = { width: 0, height: 0, getContext: () => mockCtx, toDataURL: () => 'data:image/jpeg;base64,AAAA' };
        const mockVideo = { videoWidth: 640, videoHeight: 480, readyState: 4, style: {}, pause: () => {}, srcObject: null, addEventListener: () => {} };

        const els = {
            'video': mockVideo,
            'image-preview': { style: {} },
            'canvas': mockCanvas,
            'scan-btn': scanBtnEl,
            'scanner': { style: {} },
            'result-text': resultTextEl,
            'speak-btn': speakBtnEl,
            'ai-engine-tag': tagEl,
            'confidence-info': confidenceEl,
            'voice-toggle': { checked: true },
            'custom-question': customInputEl,
            'camera-status': cameraStatusEl
        };

        global.document = {
            getElementById: (id) => els[id] || null,
            querySelectorAll: (sel) => (sel === '.mode-btn' ? modeButtons : []),
            addEventListener: () => {}
        };
        global.window = {
            location: { search: '?mode=medicine&autoScan=1' },
            addEventListener: () => {},
            speechSynthesis: {
                speaking: false,
                paused: false,
                getVoices: () => [],
                cancel: () => {},
                resume: () => {},
                speak: (u) => spoken.push(u.text)
            }
        };
        global.SpeechSynthesisUtterance = function (t) { this.text = t; };
        global.localStorage = { getItem: () => 'en' };
        const prevNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
        const prevFetch = global.fetch;
        Object.defineProperty(global, 'navigator', {
            configurable: true,
            value: {
                mediaDevices: {
                    getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] })
                }
            }
        });
        global.fetch = async (url, opts) => {
            calls.push({ url, body: JSON.parse(opts.body) });
            return {
                ok: true,
                json: async () => ({ success: true, model: 'nvidia/nemotron-3.5-super-vl-120b-a12b', description: 'Paracetamol 500mg tablets.' })
            };
        };

        try {
            delete require.cache[require.resolve('../../frontend/modules/visual-explanation/vision-aid.js')];
            const visionAid = require('../../frontend/modules/visual-explanation/vision-aid.js');
            const { autoScan } = visionAid.applyUrlTaskParams();
            assert.equal(autoScan, true);
            assert.equal(visionAid.getCurrentMode(), 'medicine');
            assert.equal(modeButtons.find((b) => b.dataset.mode === 'medicine').classList.active, true);

            const started = await visionAid.initCamera(autoScan);
            assert.equal(started, true);
            assert.equal(calls.length, 1);
            assert.equal(calls[0].url, '/api/vision');
            assert.equal(calls[0].body.mode, 'medicine');
            assert.equal(resultTextEl.innerText, 'Paracetamol 500mg tablets.');
            assert.ok(spoken.includes('Paracetamol 500mg tablets.'));
        } finally {
            global.fetch = prevFetch;
            if (prevNavDesc) Object.defineProperty(global, 'navigator', prevNavDesc);
        }
    });

    await t.test('VisionAid handles camera NotAllowedError cleanly without stuck state or auto-scan', async () => {
        let visionFetchCalled = 0;
        const spoken = [];
        const resultTextEl = { innerText: '' };
        const cameraStatusEl = { innerText: '' };
        const scanBtnEl = { disabled: false, innerHTML: '⚡ SCAN', addEventListener: () => {} };
        const scannerEl = { style: { display: 'none' } };
        const els = {
            'video': { style: {}, addEventListener: () => {} },
            'image-preview': { style: {} },
            'canvas': { getContext: () => ({ drawImage: () => {} }) },
            'scan-btn': scanBtnEl,
            'scanner': scannerEl,
            'result-text': resultTextEl,
            'speak-btn': { style: {}, addEventListener: () => {} },
            'ai-engine-tag': { innerText: '' },
            'confidence-info': { innerText: '' },
            'voice-toggle': { checked: true },
            'custom-question': { value: '' },
            'camera-status': cameraStatusEl
        };

        global.document = {
            getElementById: (id) => els[id] || null,
            querySelectorAll: () => [],
            addEventListener: () => {}
        };
        global.window = {
            location: { search: '?mode=medicine&autoScan=1' },
            addEventListener: () => {},
            speechSynthesis: {
                speaking: false,
                paused: false,
                getVoices: () => [],
                cancel: () => {},
                resume: () => {},
                speak: (u) => spoken.push(u.text)
            }
        };
        global.SpeechSynthesisUtterance = function (t) { this.text = t; };
        global.localStorage = { getItem: () => 'en' };
        const prevNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
        const prevFetch = global.fetch;
        Object.defineProperty(global, 'navigator', {
            configurable: true,
            value: {
                mediaDevices: {
                    getUserMedia: async () => {
                        const err = new Error('Permission denied by user');
                        err.name = 'NotAllowedError';
                        throw err;
                    }
                }
            }
        });
        global.fetch = async () => {
            visionFetchCalled++;
            return { ok: true, json: async () => ({}) };
        };

        try {
            delete require.cache[require.resolve('../../frontend/modules/visual-explanation/vision-aid.js')];
            const visionAid = require('../../frontend/modules/visual-explanation/vision-aid.js');
            const { autoScan } = visionAid.applyUrlTaskParams();
            const started = await visionAid.initCamera(autoScan);

            assert.equal(started, false);
            assert.equal(visionFetchCalled, 0);
            assert.equal(cameraStatusEl.innerText, 'Camera Permission Required');
            assert.ok(resultTextEl.innerText.includes('Camera permission not granted'));
            assert.ok(spoken.some((s) => s.includes('Camera permission not granted')));
            assert.equal(scanBtnEl.disabled, false);
            assert.equal(scannerEl.style.display, 'none');
        } finally {
            global.fetch = prevFetch;
            if (prevNavDesc) Object.defineProperty(global, 'navigator', prevNavDesc);
        }
    });

    await t.test('SpeechRecognition inspects up to 3 alternatives cleanly with fallback confidence handling', () => {
        const { controller } = createCompanionHarness();
        delete require.cache[require.resolve('../../frontend/assets/js/voice-profile-core.js')];
        const Core = require('../../frontend/assets/js/voice-profile-core.js');
        const svc = new Core.ArgusSpeechService('en');

        // 1. Higher confidence non-empty alternative wins (no concatenation)
        const best1 = svc._selectBestAlternative([
            { transcript: 'what medicine', confidence: 0.55 },
            { transcript: 'what medicine is in front of me', confidence: 0.92 },
            { transcript: 'extra', confidence: 0.4 }
        ]);
        assert.equal(best1, 'what medicine is in front of me');

        // 2. Skips empty alternatives cleanly
        const best2 = svc._selectBestAlternative([
            { transcript: '   ', confidence: 0.99 },
            { transcript: 'open queue detector', confidence: 0.7 }
        ]);
        assert.equal(best2, 'open queue detector');

        // 3. Missing / equal confidence falls back cleanly to earlier non-empty alternative
        const best3 = svc._selectBestAlternative([
            { transcript: 'first option' },
            { transcript: 'second option' }
        ]);
        assert.equal(best3, 'first option');

        // 4. All empty returns empty string
        assert.equal(svc._selectBestAlternative([{ transcript: '' }, { transcript: '  ' }]), '');
        assert.ok(controller);
    });

    await t.test('Direct commands bypass Gemini while natural-language questions invoke Gemini', async () => {
        let fetchCalls = 0;
        const { controller, mockWindow } = createCompanionHarness({
            fetchImpl: async () => {
                fetchCalls++;
                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        intent: {
                            action: 'ask_vision',
                            module: 'vision_aid',
                            task: 'ask_question',
                            language: 'en',
                            confidence: 0.94,
                            response: 'Checking what is in front of you.'
                        }
                    })
                };
            }
        });

        // Direct explicit command -> zero Gemini calls, immediate route
        controller.handleCommandSpeechResult('Open Queue Detector', true);
        assert.equal(fetchCalls, 0);
        assert.equal(mockWindow.location.href, './modules/queue-detection/index.html');

        // Natural-language questions must NOT be flagged as explicit fast-path commands
        const naturalSentences = [
            'What medicine is in front of me?',
            'Can you tell me who is standing here?',
            'I cannot see anything properly.',
            'Could you read this packet for me?'
        ];
        for (const s of naturalSentences) {
            const norm = controller._normalizeCommand(s);
            assert.equal(controller._isExplicitModuleCommand(norm, s), false, `Expected natural sentence to go to Gemini: ${s}`);
        }

        // ask_question forwards encoded prompt safely via URLSearchParams
        const { controller: c2, mockWindow: w2 } = createCompanionHarness({
            fetchImpl: async () => {
                fetchCalls++;
                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        intent: {
                            action: 'ask_vision',
                            module: 'vision_aid',
                            task: 'ask_question',
                            language: 'en',
                            confidence: 0.94,
                            response: 'Checking your question.'
                        }
                    })
                };
            }
        });
        await c2.processNaturalVoiceCommand('Is this <script>safe</script> paracetamol?');
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(fetchCalls, 1);
        assert.ok(w2.location.href.startsWith('./modules/visual-explanation/index.html?mode=scene&autoScan=1&prompt='));
        assert.equal(w2.location.href.includes('<script>'), false);
    });

    await t.test('Inline Visual Q&A captures live camera frame, handles follow-ups, language switch, and failures honestly', async () => {
        const apiRequests = [];
        let trackStopped = 0;
        const prevNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
        const prevCreateEl = global.document ? global.document.createElement : undefined;

        const { controller, mockWindow, spoken } = createCompanionHarness({
            fetchImpl: async (url, opts) => {
                const parsedBody = JSON.parse(opts.body);
                apiRequests.push({ url, body: parsedBody });
                if (url === '/api/voice-intent') {
                    if (parsedBody.transcript.includes('How many people')) {
                        return {
                            ok: true,
                            json: async () => ({
                                success: true,
                                intent: {
                                    intent: 'count_objects',
                                    transcript: parsedBody.transcript,
                                    detectedLanguage: 'en',
                                    responseLanguage: 'en',
                                    targetModule: 'none',
                                    visionMode: 'scene',
                                    visionPrompt: 'How many people are in front of me?',
                                    confidence: 0.95,
                                    response: 'Checking who is in front of you.'
                                }
                            })
                        };
                    }
                    if (parsedBody.transcript.includes('left')) {
                        return {
                            ok: true,
                            json: async () => ({
                                success: true,
                                intent: {
                                    intent: 'visual_question',
                                    transcript: parsedBody.transcript,
                                    detectedLanguage: 'en',
                                    responseLanguage: 'en',
                                    targetModule: 'none',
                                    visionMode: 'scene',
                                    visionPrompt: 'Look at the left side: is anyone or anything on the left?',
                                    confidence: 0.93,
                                    response: 'Checking your left side.'
                                }
                            })
                        };
                    }
                    if (parsedBody.transcript.includes('Telugu')) {
                        return {
                            ok: true,
                            json: async () => ({
                                success: true,
                                intent: {
                                    intent: 'language_switch',
                                    transcript: parsedBody.transcript,
                                    detectedLanguage: 'en',
                                    responseLanguage: 'te',
                                    targetModule: 'none',
                                    visionMode: 'scene',
                                    visionPrompt: '',
                                    confidence: 0.97,
                                    response: 'ఇకపై నేను తెలుగులో మాట్లాడుతాను.'
                                }
                            })
                        };
                    }
                    return {
                        ok: true,
                        json: async () => ({
                            success: true,
                            intent: {
                                intent: 'general_question',
                                transcript: parsedBody.transcript,
                                detectedLanguage: 'en',
                                responseLanguage: 'en',
                                targetModule: 'none',
                                visionMode: 'scene',
                                visionPrompt: '',
                                confidence: 0.92,
                                response: 'I am Argus, ready to help you explore your surroundings.'
                            }
                        })
                    };
                }
                if (url === '/api/vision') {
                    if (parsedBody.customPrompt.includes('left')) {
                        return {
                            ok: true,
                            json: async () => ({ success: true, model: 'gemini-3.5-flash-lite', description: 'There is a wooden chair on your left.' })
                        };
                    }
                    return {
                        ok: true,
                        json: async () => ({ success: true, model: 'gemini-3.5-flash-lite', description: 'There are 2 people standing ahead of you.' })
                    };
                }
                return { ok: false, status: 404 };
            }
        });

        Object.defineProperty(global, 'navigator', {
            configurable: true,
            value: {
                mediaDevices: {
                    getUserMedia: async () => ({
                        getTracks: () => [{ stop: () => { trackStopped++; } }]
                    })
                }
            }
        });
        global.document.createElement = (tag) => {
            if (tag === 'video') {
                return { muted: true, playsInline: true, readyState: 4, videoWidth: 640, videoHeight: 480, play: async () => {}, addEventListener: () => {} };
            }
            if (tag === 'canvas') {
                return { width: 0, height: 0, getContext: () => ({ drawImage: () => {} }), toDataURL: () => 'data:image/jpeg;base64,AAAA' };
            }
            return {};
        };

        try {
            // 1. Visual question -> captures frame, calls /api/vision with original prompt, does not navigate
            await controller.processNaturalVoiceCommand('How many people are in front of me?');
            await new Promise((r) => setTimeout(r, 25));
            assert.equal(mockWindow.location.href, '');
            assert.equal(trackStopped, 1);
            assert.ok(spoken.some((s) => s.text === 'There are 2 people standing ahead of you.'));

            // 2. Follow-up question -> receives prior conversationHistory and calls /api/vision again
            await controller.processNaturalVoiceCommand('What about on my left?');
            await new Promise((r) => setTimeout(r, 25));
            const visionCalls = apiRequests.filter((r) => r.url === '/api/vision');
            assert.equal(visionCalls.length, 2);
            assert.equal(visionCalls[1].body.preferProvider, 'gemini');
            assert.ok(visionCalls[1].body.conversationHistory.some((h) => h.text.includes('2 people')));
            assert.ok(spoken.some((s) => s.text === 'There is a wooden chair on your left.'));

            // 3. Language switch -> updates controller language to 'te' without reload
            await controller.processNaturalVoiceCommand('Tell me in Telugu.');
            await new Promise((r) => setTimeout(r, 25));
            assert.equal(controller.currentLanguage, 'te');
            assert.ok(spoken.some((s) => s.text.includes('తెలుగులో')));

            // 4. General conversational question -> answers directly without navigating or starting camera
            await controller.processNaturalVoiceCommand('What can you do for me?');
            await new Promise((r) => setTimeout(r, 25));
            assert.equal(trackStopped, 2); // camera was NOT started for general_question
            assert.ok(spoken.some((s) => s.text.includes('I am Argus')));
        } finally {
            if (prevCreateEl) global.document.createElement = prevCreateEl;
            if (prevNavDesc) Object.defineProperty(global, 'navigator', prevNavDesc);
        }
    });

    await t.test('Inline Visual Q&A reports camera denial & vision API failure honestly without fabricating answers', async () => {
        const prevNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
        const prevCreateEl = global.document ? global.document.createElement : undefined;
        let visionCalls = 0;

        const { controller, spoken } = createCompanionHarness({
            fetchImpl: async (url) => {
                if (url === '/api/voice-intent') {
                    return {
                        ok: true,
                        json: async () => ({
                            success: true,
                            intent: {
                                intent: 'describe_scene',
                                transcript: 'What does my surroundings look like?',
                                detectedLanguage: 'en',
                                responseLanguage: 'en',
                                targetModule: 'none',
                                visionMode: 'scene',
                                visionPrompt: 'Describe the surroundings.',
                                confidence: 0.95,
                                response: 'Describing your surroundings.'
                            }
                        })
                    };
                }
                visionCalls++;
                return { ok: false, status: 502, json: async () => ({ success: false, error: 'Upstream failed' }) };
            }
        });

        try {
            // Case A: Camera permission denied
            Object.defineProperty(global, 'navigator', {
                configurable: true,
                value: {
                    mediaDevices: {
                        getUserMedia: async () => {
                            const err = new Error('Denied');
                            err.name = 'NotAllowedError';
                            throw err;
                        }
                    }
                }
            });
            global.document.createElement = () => ({});
            await controller.processNaturalVoiceCommand('What does my surroundings look like?');
            await new Promise((r) => setTimeout(r, 20));
            assert.equal(visionCalls, 0);
            assert.ok(spoken.some((s) => s.text.includes('Camera permission was denied')));

            // Case B: Camera works, but /api/vision returns 502 -> must report failure honestly
            Object.defineProperty(global, 'navigator', {
                configurable: true,
                value: {
                    mediaDevices: {
                        getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] })
                    }
                }
            });
            global.document.createElement = (tag) =>
                tag === 'video'
                    ? { readyState: 4, videoWidth: 640, videoHeight: 480, play: async () => {} }
                    : { width: 0, height: 0, getContext: () => ({ drawImage: () => {} }), toDataURL: () => 'data:image/jpeg;base64,AAAA' };

            await controller.processNaturalVoiceCommand('What does my surroundings look like?');
            await new Promise((r) => setTimeout(r, 20));
            assert.equal(visionCalls, 1);
            assert.ok(spoken.some((s) => s.text.includes('could not analyze the camera image')));
        } finally {
            if (prevCreateEl) global.document.createElement = prevCreateEl;
            if (prevNavDesc) Object.defineProperty(global, 'navigator', prevNavDesc);
        }
    });

    await t.test('Audio-service 502/503/504 & network failures speak clear EN/TE/HI errors and return to standby', async () => {
        const cases = [
            { lang: 'en', status: 504, ok: false, expectText: 'timed out' },
            { lang: 'te', status: 503, ok: false, expectText: 'అందుబాటులో లేదు' },
            { lang: 'hi', status: 502, ok: false, expectText: 'उपलब्ध नहीं' },
            { lang: 'en', throwErr: new Error('Failed to fetch'), expectText: 'Network error' },
            { lang: 'en', throwErr: Object.assign(new Error('Aborted'), { name: 'AbortError' }), expectText: 'timed out' }
        ];

        for (const sc of cases) {
            const { controller, spoken } = createCompanionHarness({
                fetchImpl: async () => {
                    if (sc.throwErr) throw sc.throwErr;
                    return { ok: sc.ok, status: sc.status, json: async () => ({ success: false }) };
                }
            });
            controller.setLanguage(sc.lang, false);
            await controller.processAudioVoiceCommand('data:audio/webm;base64,' + 'A'.repeat(120), 'audio/webm');
            await new Promise((r) => setTimeout(r, 70));

            assert.equal(controller.isProcessingIntent, false, 'Must not stay stuck processing');
            assert.equal(controller.currentState, 'idle', 'Must recover cleanly to standby');
            assert.ok(spoken.some((s) => s.text.includes(sc.expectText)), `Expected spoken error including "${sc.expectText}" for ${sc.lang}, got: ${JSON.stringify(spoken)}`);
            assert.equal(spoken.filter((s) => s.text.includes(sc.expectText)).length, 1, 'Must not speak duplicate identical errors');
        }
    });

    await t.test('Wake-word natural visual questions go to Gemini + inline camera QA without redirecting to VisionAid', async () => {
        const apiRequests = [];
        const prevNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
        const prevCreateEl = global.document ? global.document.createElement : undefined;

        const { controller, mockWindow, navHistory, spoken } = createCompanionHarness({
            fetchImpl: async (url, opts) => {
                const parsedBody = JSON.parse(opts.body);
                apiRequests.push({ url, body: parsedBody });
                if (url === '/api/voice-intent') {
                    return {
                        ok: true,
                        json: async () => ({
                            success: true,
                            intent: {
                                intent: parsedBody.transcript.includes('read') ? 'read_text' : 'describe_scene',
                                transcript: parsedBody.transcript,
                                detectedLanguage: 'en',
                                responseLanguage: 'en',
                                targetModule: 'none',
                                visionMode: parsedBody.transcript.includes('read') ? 'document' : 'scene',
                                visionPrompt: parsedBody.transcript,
                                confidence: 0.95,
                                response: 'Checking your camera view.'
                            }
                        })
                    };
                }
                return {
                    ok: true,
                    json: async () => ({ success: true, provider: 'gemini', model: 'gemini-3.5-flash-lite', description: 'You are in a bright study room with a desk ahead.' })
                };
            }
        });

        Object.defineProperty(global, 'navigator', {
            configurable: true,
            value: {
                mediaDevices: {
                    getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] })
                }
            }
        });
        global.document.createElement = (tag) =>
            tag === 'video'
                ? { muted: true, playsInline: true, readyState: 4, videoWidth: 640, videoHeight: 480, play: async () => {}, addEventListener: () => {} }
                : { width: 0, height: 0, getContext: () => ({ drawImage: () => {} }), toDataURL: () => 'data:image/jpeg;base64,AAAA' };

        try {
            for (const phrase of [
                'Hey Argus, what do you see?',
                'Hey Argus, describe my surroundings.',
                'Hey Argus, read this.'
            ]) {
                apiRequests.length = 0;
                spoken.length = 0;
                controller.toggleWakeWord(true);
                controller._onListeningChange(true);

                // Interim event must be ignored (no duplicate execution / premature cut)
                controller.handleWakeSpeechResult('Hey Argus', false);
                assert.equal(apiRequests.length, 0);

                // Final utterance strips prefix and routes natural question to Gemini -> inline /api/vision
                controller.handleWakeSpeechResult(phrase, true);
                await new Promise((r) => setTimeout(r, 40));

                assert.equal(navHistory.length, 0, `Visual question "${phrase}" must NOT redirect to VisionAid`);
                assert.equal(mockWindow.location.href, '');
                assert.equal(apiRequests[0].url, '/api/voice-intent');
                assert.ok(!apiRequests[0].body.transcript.toLowerCase().includes('hey argus'), 'Wake-word prefix must be stripped');
                assert.equal(apiRequests[1].url, '/api/vision');
                assert.ok(spoken.some((s) => s.text.includes('bright study room')));

                // Duplicate rapid event within cooldown is suppressed
                controller.toggleWakeWord(true);
                controller.handleWakeSpeechResult(phrase, true);
                await new Promise((r) => setTimeout(r, 20));
                assert.equal(apiRequests.length, 2, 'Duplicate wake utterance within window must not re-fire');
                await new Promise((r) => setTimeout(r, 0));
            }
        } finally {
            if (prevCreateEl) global.document.createElement = prevCreateEl;
            if (prevNavDesc) Object.defineProperty(global, 'navigator', prevNavDesc);
        }
    });

    await t.test('Wake-word explicit module command navigates directly without Gemini', async () => {
        let intentCalls = 0;
        const { controller, mockWindow, spoken } = createCompanionHarness({
            fetchImpl: async () => {
                intentCalls++;
                return { ok: true, json: async () => ({}) };
            }
        });
        controller.toggleWakeWord(true);
        controller._onListeningChange(true);
        controller.handleWakeSpeechResult('Hey Argus, open VisionAid', true);
        await new Promise((r) => setTimeout(r, 25));

        assert.equal(intentCalls, 0);
        assert.equal(mockWindow.location.href, './modules/visual-explanation/index.html');
        assert.ok(spoken.some((s) => s.text.includes('VisionAid')));
    });

    await t.test('Camera unavailable or denied speaks localized notice for visual questions without legacy regex fallthrough', async () => {
        const prevNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
        for (const lang of ['en', 'te', 'hi']) {
            const { controller, mockWindow, spoken } = createCompanionHarness({
                fetchImpl: async () => ({
                    ok: true,
                    json: async () => ({
                        success: true,
                        intent: {
                            intent: 'describe_scene',
                            transcript: 'What does my surroundings look like?',
                            detectedLanguage: lang,
                            responseLanguage: lang,
                            targetModule: 'none',
                            visionMode: 'scene',
                            visionPrompt: 'Describe surroundings',
                            confidence: 0.94,
                            response: 'Looking around.'
                        }
                    })
                })
            });

            Object.defineProperty(global, 'navigator', { configurable: true, value: {} });
            await controller.processNaturalVoiceCommand('What is written on this label?');
            await new Promise((r) => setTimeout(r, 25));

            assert.equal(mockWindow.location.href, '', 'Must NOT navigate or fall back to legacy regex');
            assert.ok(spoken.length >= 1, `Must speak camera-unavailable notice in ${lang}`);
            assert.ok(!spoken.some((s) => s.text.includes("didn't recognize")), 'Must NOT invoke processVoiceCommand unrecognized message');
        }
        if (prevNavDesc) Object.defineProperty(global, 'navigator', prevNavDesc);
    });

    await t.test('MediaRecorder MIME detection preserves Safari MP4, rejects unsupported formats, handles onstop timeout, and always stops tracks', async () => {
        const prevKey = process.env.GEMINI_API_KEY;
        const prevNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
        const prevFileReader = global.FileReader;
        const { controller } = createCompanionHarness();
        delete require.cache[require.resolve('../../frontend/assets/js/voice-profile-core.js')];
        const Core = require('../../frontend/assets/js/voice-profile-core.js');
        const svc = new Core.ArgusSpeechService('en');
        assert.ok(controller);

        let trackStops = 0;
        const makeStream = () => ({ getTracks: () => [{ stop: () => { trackStops++; } }] });

        try {
            global.FileReader = class MockFileReader {
                readAsDataURL(blob) {
                    const mime = blob && blob.type ? blob.type : 'application/octet-stream';
                    this.result = `data:${mime};base64,` + 'A'.repeat(256);
                    if (this.onloadend) this.onloadend();
                }
            };
            Object.defineProperty(global, 'navigator', {
                configurable: true,
                value: { mediaDevices: { getUserMedia: async () => makeStream() } }
            });

            // 1. Safari MP4 container preserved verbatim without mislabeling as audio/webm
            global.window.MediaRecorder = class SafariMediaRecorder {
                static isTypeSupported(t) { return t.startsWith('audio/mp4'); }
                constructor() { this.state = 'inactive'; this.mimeType = 'audio/mp4;codecs=mp4a.40.2'; }
                start() { this.state = 'recording'; }
                stop() {
                    this.state = 'inactive';
                    if (this.ondataavailable) {
                        this.ondataavailable({ data: new Blob([new Uint8Array(256)], { type: 'audio/mp4;codecs=mp4a.40.2' }) });
                    }
                    if (this.onstop) this.onstop();
                }
            };
            const safariPromise = svc.recordAudioCommand({ maxDurationMs: 2000 });
            await new Promise((r) => setTimeout(r, 20));
            svc.stopAudioRecording();
            const safariRes = await safariPromise;
            assert.equal(safariRes.ok, true);
            assert.equal(safariRes.audioMimeType, 'audio/mp4');
            assert.equal(safariRes.audioFullMimeType, 'audio/mp4;codecs=mp4a.40.2');
            assert.ok(safariRes.audio.startsWith('data:audio/mp4;codecs=mp4a.40.2;base64,'));
            assert.equal(trackStops, 1);

            // Verify server accepts Safari MP4 codec data URL
            process.env.GEMINI_API_KEY = 'TEST_KEY_ONLY';
            const mp4Parsed = voiceIntentHandler.parseAudioInput(safariRes.audio, safariRes.audioMimeType);
            assert.equal(mp4Parsed.valid, true);
            assert.equal(mp4Parsed.mimeType, 'audio/mp4');

            // 2. Unsupported/empty format is rejected (NEVER mislabeled as audio/webm) and stops tracks
            global.window.MediaRecorder = class WeirdMediaRecorder {
                static isTypeSupported() { return false; }
                constructor() { this.state = 'inactive'; this.mimeType = 'audio/flac'; }
                start() { this.state = 'recording'; }
                stop() {
                    this.state = 'inactive';
                    if (this.ondataavailable) this.ondataavailable({ data: new Blob([new Uint8Array(256)], { type: 'audio/flac' }) });
                    if (this.onstop) this.onstop();
                }
            };
            const unsupPromise = svc.recordAudioCommand({ maxDurationMs: 2000 });
            await new Promise((r) => setTimeout(r, 20));
            svc.stopAudioRecording();
            const unsupRes = await unsupPromise;
            assert.equal(unsupRes.ok, false);
            assert.equal(unsupRes.reason, 'unsupported-format');
            assert.equal(trackStops, 2);

            // 3. Recorder stop() that hangs without onstop hits safety timeout and stops tracks cleanly
            global.window.MediaRecorder = class HangingMediaRecorder {
                static isTypeSupported(t) { return t === 'audio/webm'; }
                constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
                start() { this.state = 'recording'; }
                stop() { this.state = 'inactive'; /* intentionally never fires onstop */ }
            };
            const hangPromise = svc.recordAudioCommand({ maxDurationMs: 2000, onstopTimeoutMs: 60 });
            await new Promise((r) => setTimeout(r, 20));
            svc.stopAudioRecording();
            const hangRes = await hangPromise;
            assert.equal(hangRes.ok, false);
            assert.equal(hangRes.reason, 'audio-capture');
            assert.equal(trackStops, 3);
            assert.equal(svc.isListening, false);

            // 4. Recorder onerror and manual cancel() both stop all mic tracks cleanly
            global.window.MediaRecorder = class ErrorMediaRecorder {
                static isTypeSupported(t) { return t === 'audio/webm'; }
                constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
                start() { this.state = 'recording'; }
                stop() { this.state = 'inactive'; }
            };
            const errPromise = svc.recordAudioCommand({ maxDurationMs: 2000 });
            await new Promise((r) => setTimeout(r, 15));
            svc._activeAudioRecorder.onerror();
            const errRes = await errPromise;
            assert.equal(errRes.ok, false);
            assert.equal(trackStops, 4);

            const cancelPromise = svc.recordAudioCommand({ maxDurationMs: 2000 });
            await new Promise((r) => setTimeout(r, 15));
            svc.cancel();
            const cancelRes = await cancelPromise;
            assert.equal(cancelRes.ok, false);
            assert.equal(cancelRes.reason, 'cancelled');
            assert.equal(trackStops, 5);
        } finally {
            global.FileReader = prevFileReader;
            if (prevNavDesc) Object.defineProperty(global, 'navigator', prevNavDesc);
            if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
            else process.env.GEMINI_API_KEY = prevKey;
        }
    });

    await t.test('Accessible Tap-to-Speak flow speaks listening/processing cues & Telugu error on lastConfirmedLanguage', async () => {
        const { controller, spoken } = createCompanionHarness({
            fetchImpl: async () => ({
                ok: false,
                status: 503,
                json: async () => ({ success: false })
            })
        });
        controller.setLanguage('te', false);
        controller.speechService.supportsAudioRecording = () => true;
        controller.speechService.recordAudioCommand = async () => ({
            ok: true,
            audio: 'data:audio/webm;base64,' + 'A'.repeat(120),
            audioMimeType: 'audio/webm'
        });

        await controller._startMultilingualAudioCapture();
        await new Promise((r) => setTimeout(r, 70));

        assert.ok(spoken.some((s) => s.text.includes('వింటున్నాను')), 'Must speak Telugu listening prompt before mic opens');
        assert.ok(spoken.some((s) => s.text.includes('ప్రాసెస్ చేస్తున్నాను')), 'Must speak Telugu processing cue after recording');
        assert.ok(spoken.some((s) => s.text.includes('అందుబాటులో లేదు')), 'Must speak Telugu service unavailable error using lastConfirmedLanguage');
        assert.equal(controller.currentState, 'idle');
    });

    await t.test('Multilingual wake-word detection works across EN/TE/HI regardless of selected app language and avoids false activation', () => {
        const { controller } = createCompanionHarness();
        const crossLanguageCases = [
            { appLang: 'en', phrase: 'Hey Argus', expectWake: true, expectRem: '' },
            { appLang: 'en', phrase: 'heyargus', expectWake: true, expectRem: '' },
            { appLang: 'en', phrase: 'హే ఆర్గస్', expectWake: true, expectRem: '' },
            { appLang: 'en', phrase: 'హేఆర్గస్', expectWake: true, expectRem: '' },
            { appLang: 'en', phrase: 'సరే హే ఆర్గస్, నా ముందు ఏముంది?', expectWake: true, expectRem: 'నా ముందు ఏముంది?' },
            { appLang: 'en', phrase: 'हे आर्गस', expectWake: true, expectRem: '' },
            { appLang: 'en', phrase: 'हेआर्गस', expectWake: true, expectRem: '' },
            { appLang: 'en', phrase: 'अरे हे आर्गस जी, मेरे सामने क्या है?', expectWake: true, expectRem: 'मेरे सामने क्या है?' },
            { appLang: 'te', phrase: 'Hey Argus, what do you see?', expectWake: true, expectRem: 'what do you see?' },
            { appLang: 'hi', phrase: 'హే ఆర్గస్, నా ముందు ఏముంది?', expectWake: true, expectRem: 'నా ముందు ఏముంది?' },
            { appLang: 'te', phrase: 'हे आर्गस, मेरे सामने क्या है?', expectWake: true, expectRem: 'मेरे सामने क्या है?' },
            { appLang: 'en', phrase: 'My birthday is in August', expectWake: false, expectRem: '' },
            { appLang: 'te', phrase: 'ఆగస్టు నెలలో వస్తాను', expectWake: false, expectRem: '' },
            { appLang: 'hi', phrase: 'अगस्त का महीना', expectWake: false, expectRem: '' }
        ];

        for (const c of crossLanguageCases) {
            controller.setLanguage(c.appLang, false);
            assert.equal(
                controller._detectWakeWord(c.phrase),
                c.expectWake,
                `Wake detection mismatch for appLang=${c.appLang}, phrase="${c.phrase}"`
            );
            if (c.expectWake) {
                assert.equal(
                    controller._extractAfterWakeWord(c.phrase),
                    c.expectRem,
                    `Wake remainder mismatch for phrase="${c.phrase}"`
                );
            }
        }
    });

    await t.test('Wake-word inspects multi-alternative SpeechRecognition results & standalone Indic wake unlocks multilingual audio capture', async () => {
        const apiRequests = [];
        const prevNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
        const prevCreateEl = global.document ? global.document.createElement : undefined;

        const { controller, spoken } = createCompanionHarness({
            fetchImpl: async (url, opts) => {
                const body = JSON.parse(opts.body);
                apiRequests.push({ url, body });
                if (url === '/api/voice-intent') {
                    return {
                        ok: true,
                        json: async () => ({
                            success: true,
                            intent: {
                                intent: 'visual_question',
                                transcript: 'నా ముందు ఏముంది?',
                                detectedLanguage: 'te',
                                responseLanguage: 'te',
                                targetModule: 'none',
                                visionMode: 'scene',
                                visionPrompt: 'What is in front of the user?',
                                confidence: 0.96,
                                response: 'మీ ముందు ఉన్నది చూస్తున్నాను.'
                            }
                        })
                    };
                }
                return {
                    ok: true,
                    json: async () => ({ success: true, provider: 'gemini', description: 'మీ ముందు ఒక బల్ల ఉంది.' })
                };
            }
        });

        Object.defineProperty(global, 'navigator', {
            configurable: true,
            value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }) } }
        });
        global.document.createElement = (tag) =>
            tag === 'video'
                ? { muted: true, playsInline: true, readyState: 4, videoWidth: 640, videoHeight: 480, play: async () => {}, addEventListener: () => {} }
                : { width: 0, height: 0, getContext: () => ({ drawImage: () => {} }), toDataURL: () => 'data:image/jpeg;base64,AAAA' };

        try {
            // Part 1: Multi-alternative wake matching (app in English, alt[0] noisy "hay august birthday", alt[1] has Telugu wake + query)
            controller.setLanguage('en', false);
            controller.toggleWakeWord(true);
            controller._onListeningChange(true);
            controller.handleWakeSpeechResult('hay august birthday', true, ['hay august birthday', 'హే ఆర్గస్, నా ముందు ఏముంది?']);
            await new Promise((r) => setTimeout(r, 40));
            assert.equal(apiRequests[0].url, '/api/voice-intent');
            assert.equal(apiRequests[0].body.transcript, 'నా ముందు ఏముంది?');
            assert.equal(apiRequests[1].url, '/api/vision');
            assert.ok(spoken.some((s) => s.text === 'మీ ముందు ఒక బల్ల ఉంది.'));

            // Part 2: Standalone wake word while app is English -> switches follow-up capture to multilingual MediaRecorder -> Telugu Gemini answer
            apiRequests.length = 0;
            spoken.length = 0;
            controller.setLanguage('en', false);
            let recorderCalled = 0;
            controller.speechService.supportsAudioRecording = () => true;
            controller.speechService.recordAudioCommand = async () => {
                recorderCalled++;
                return { ok: true, audio: 'data:audio/webm;base64,' + 'A'.repeat(120), audioMimeType: 'audio/webm' };
            };
            controller.toggleWakeWord(true);
            controller._onListeningChange(true);
            controller.handleWakeSpeechResult('హే ఆర్గస్', true);
            await new Promise((r) => setTimeout(r, 270));

            assert.equal(recorderCalled, 1, 'Standalone wake word must capture follow-up via multilingual MediaRecorder when supported');
            assert.equal(apiRequests[0].url, '/api/voice-intent');
            assert.ok(apiRequests[0].body.audio, 'Raw audio reaches Gemini without English SpeechRecognition lock');
            assert.equal(controller.currentLanguage, 'te');
        } finally {
            if (prevCreateEl) global.document.createElement = prevCreateEl;
            if (prevNavDesc) Object.defineProperty(global, 'navigator', prevNavDesc);
        }
    });

    await t.test('Wake-word followed by explicit TE/HI/EN Object Detection & PathGuide commands navigates directly', async () => {
        const navCases = [
            { appLang: 'te', phrase: 'Hey Argus, open Object Detection.', url: './modules/object-detection/index.html' },
            { appLang: 'en', phrase: 'హే ఆర్గస్, ఆబ్జెక్ట్ డిటెక్షన్ తెరువు', url: './modules/object-detection/index.html' },
            { appLang: 'en', phrase: 'हे आर्गस, ऑब्जेक्ट डिटेक्शन खोलो', url: './modules/object-detection/index.html' },
            { appLang: 'en', phrase: 'Hey Argus, open PathGuide.', url: './modules/night-vision/index.html' },
            { appLang: 'en', phrase: 'హే ఆర్గస్, పాత్ గైడ్ తెరువు', url: './modules/night-vision/index.html' },
            { appLang: 'te', phrase: 'हे आर्गस, पाथगाइड खोलो', url: './modules/night-vision/index.html' }
        ];

        for (const nc of navCases) {
            let intentCalled = 0;
            const { controller, mockWindow } = createCompanionHarness({
                fetchImpl: async () => {
                    intentCalled++;
                    return { ok: true, json: async () => ({}) };
                }
            });
            controller.setLanguage(nc.appLang, false);
            controller.toggleWakeWord(true);
            controller._onListeningChange(true);
            controller.handleWakeSpeechResult(nc.phrase, true);
            await new Promise((r) => setTimeout(r, 20));
            assert.equal(intentCalled, 0, `Explicit module wake command should navigate directly: ${nc.phrase}`);
            assert.equal(mockWindow.location.href, nc.url, `Target route mismatch for: ${nc.phrase}`);
        }
    });

    await t.test('Long Telugu/Hindi TTS cue resolves/cancels cleanly before MediaRecorder starts (zero cueGuard vs isSpeaking busy race)', async () => {
        let cancelCalls = 0;
        let recorderCalls = 0;
        const { controller } = createCompanionHarness({
            fetchImpl: async () => ({
                ok: true,
                json: async () => ({
                    success: true,
                    intent: {
                        intent: 'general_question',
                        transcript: 'హలో ఆర్గస్',
                        detectedLanguage: 'te',
                        responseLanguage: 'te',
                        targetModule: 'none',
                        visionMode: 'scene',
                        visionPrompt: '',
                        confidence: 0.95,
                        response: 'నమస్కారం!'
                    }
                })
            })
        });
        controller.setLanguage('te', false);
        controller.speechService.isSpeaking = false;
        controller.speechService.speak = () => {
            // Simulate long TTS prompt that has NOT fired onEnd yet
            controller.speechService.isSpeaking = true;
        };
        controller.speechService.cancel = () => {
            cancelCalls++;
            controller.speechService.isSpeaking = false;
        };
        controller.speechService.supportsAudioRecording = () => true;
        controller.speechService.recordAudioCommand = async () => {
            recorderCalls++;
            assert.equal(controller.speechService.isSpeaking, false, 'Speech must NOT still be marked speaking when mic opens');
            return { ok: true, audio: 'data:audio/webm;base64,' + 'A'.repeat(120), audioMimeType: 'audio/webm' };
        };

        await controller._startMultilingualAudioCapture({ cueTimeoutMs: 110 });
        assert.equal(cancelCalls, 1, 'Stalled TTS cue must cancel before starting MediaRecorder');
        assert.equal(recorderCalls, 1, 'MediaRecorder must start cleanly after TTS settles');
    });

    await t.test('All six module entry HTML files and referenced local CSS/JS assets exist cleanly on disk', () => {
        const rootDir = path.join(__dirname, '../..');
        const checks = [
            { html: 'frontend/modules/night-vision/index.html', assets: ['frontend/modules/night-vision/style.css', 'frontend/modules/night-vision/script.js', 'frontend/assets/js/night-vision-core.js'] },
            { html: 'frontend/modules/object-detection/index.html', assets: ['frontend/modules/object-detection/style.css', 'frontend/modules/object-detection/app.js'] },
            { html: 'frontend/modules/visual-explanation/index.html', assets: ['frontend/modules/visual-explanation/vision-aid.css', 'frontend/modules/visual-explanation/vision-aid.js'] },
            { html: 'frontend/modules/queue-detection/index.html', assets: ['frontend/modules/queue-detection/style.css', 'frontend/modules/queue-detection/app.js'] },
            { html: 'frontend/modules/camera-check/index.html', assets: ['frontend/modules/camera-check/style.css', 'frontend/modules/camera-check/script.js'] }
        ];
        for (const c of checks) {
            const htmlPath = path.join(rootDir, c.html);
            assert.ok(fs.existsSync(htmlPath), `Missing module HTML: ${c.html}`);
            for (const asset of c.assets) {
                assert.ok(fs.existsSync(path.join(rootDir, asset)), `Missing module asset: ${asset}`);
            }
        }
    });
});

test('/api/vision Shared Execution Deadline, AbortController Cancellation & Bounded Fallback (Mocked)', async (t) => {
    const visionHandler = require('../api/vision.js');
    const prevNvidia = process.env.NVIDIA_API_KEY;
    const prevGemini = process.env.GEMINI_API_KEY;

    t.afterEach(() => {
        visionHandler._setTestHooksForTests({});
        _resetSecurityStateForTests();
        if (prevNvidia === undefined) delete process.env.NVIDIA_API_KEY;
        else process.env.NVIDIA_API_KEY = prevNvidia;
        if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevGemini;
    });

    const sampleImage = 'data:image/jpeg;base64,' + 'A'.repeat(120);

    await t.test('1. Gemini primary times out with abortSignal -> bounded NVIDIA fallback succeeds within shared deadline', async () => {
        process.env.GEMINI_API_KEY = 'TEST_KEY';
        process.env.NVIDIA_API_KEY = 'TEST_NVIDIA';
        let geminiAborted = false;
        let fallbackCalls = 0;

        visionHandler._setTestHooksForTests({
            budget: { overallTimeoutMs: 240, geminiPrimaryTimeoutMs: 45, nvidiaPrimaryTimeoutMs: 120, fallbackMaxTimeoutMs: 150, minRemainingMs: 30 },
            geminiClientFactory: () => ({
                models: {
                    generateContent: ({ config }) => new Promise((_, reject) => {
                        if (config && config.abortSignal) {
                            config.abortSignal.addEventListener('abort', () => {
                                geminiAborted = true;
                                const err = new Error('Aborted');
                                err.name = 'AbortError';
                                reject(err);
                            });
                        }
                    })
                }
            }),
            fetchImpl: async () => {
                fallbackCalls++;
                return {
                    ok: true,
                    json: async () => ({ choices: [{ message: { content: 'A clear desk with a laptop.' } }] })
                };
            }
        });

        const { req, res } = createReqRes('POST', { image: sampleImage, mode: 'scene', preferProvider: 'gemini' });
        await visionHandler(req, res);
        assert.equal(geminiAborted, true, 'Primary Gemini request must receive AbortSignal abort');
        assert.equal(fallbackCalls, 1);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.provider, 'nvidia');
        assert.equal(res.body.description, 'A clear desk with a laptop.');
    });

    await t.test('2. Skips fallback completely when remaining budget is below minRemainingMs and returns 504 without fabricating', async () => {
        process.env.GEMINI_API_KEY = 'TEST_KEY';
        process.env.NVIDIA_API_KEY = 'TEST_NVIDIA';
        let fallbackCalls = 0;

        visionHandler._setTestHooksForTests({
            budget: { overallTimeoutMs: 70, geminiPrimaryTimeoutMs: 65, nvidiaPrimaryTimeoutMs: 65, fallbackMaxTimeoutMs: 65, minRemainingMs: 40 },
            geminiClientFactory: () => ({
                models: {
                    generateContent: () => new Promise((resolve) => setTimeout(() => resolve({ text: 'Late' }), 500))
                }
            }),
            fetchImpl: async () => {
                fallbackCalls++;
                return { ok: true, json: async () => ({ choices: [{ message: { content: 'Should not run' } }] }) };
            }
        });

        const { req, res } = createReqRes('POST', { image: sampleImage, mode: 'scene', preferProvider: 'gemini' });
        await visionHandler(req, res);
        assert.equal(fallbackCalls, 0, 'Must NOT attempt fallback when insufficient budget remains');
        assert.equal(res.statusCode, 504);
        assert.equal(res.body.success, false);
        assert.equal(res.body.description, undefined);
    });

    await t.test('3. Returns honest HTTP 502 (never 200 fabricated text) when both primary and fallback fail', async () => {
        process.env.GEMINI_API_KEY = 'TEST_KEY';
        delete process.env.NVIDIA_API_KEY;
        const modelsTried = [];

        visionHandler._setTestHooksForTests({
            budget: { overallTimeoutMs: 500, geminiPrimaryTimeoutMs: 200, nvidiaPrimaryTimeoutMs: 200, fallbackMaxTimeoutMs: 200, minRemainingMs: 20 },
            geminiClientFactory: () => ({
                models: {
                    generateContent: async ({ model }) => {
                        modelsTried.push(model);
                        throw new Error('503 Service Unavailable');
                    }
                }
            })
        });

        const { req, res } = createReqRes('POST', { image: sampleImage, mode: 'scene', preferProvider: 'gemini' });
        await visionHandler(req, res);
        assert.deepEqual(modelsTried, ['gemini-3.5-flash-lite', 'gemini-3.5-flash']);
        assert.equal(res.statusCode, 502);
        assert.equal(res.body.success, false);
        assert.equal(res.body.description, undefined);
    });

    await t.test('4. NVIDIA primary failure falls back to Gemini when GEMINI_API_KEY is configured, and Object Detection requests Gemini first', async () => {
        process.env.GEMINI_API_KEY = 'TEST_KEY';
        process.env.NVIDIA_API_KEY = 'TEST_NVIDIA';
        let nvidiaAttempts = 0;

        visionHandler._setTestHooksForTests({
            budget: { overallTimeoutMs: 500, geminiPrimaryTimeoutMs: 200, nvidiaPrimaryTimeoutMs: 120, fallbackMaxTimeoutMs: 250, minRemainingMs: 20 },
            fetchImpl: async () => {
                nvidiaAttempts++;
                return { ok: false, status: 401, text: async () => 'Expired key' };
            },
            geminiClientFactory: () => ({
                models: {
                    generateContent: async () => ({ text: 'A desk with a monitor ahead.' })
                }
            })
        });

        const { req, res } = createReqRes('POST', { image: sampleImage, mode: 'scene' });
        await visionHandler(req, res);
        assert.equal(nvidiaAttempts, 1);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.provider, 'gemini');
        assert.equal(res.body.description, 'A desk with a monitor ahead.');

        const objApp = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'modules', 'object-detection', 'app.js'), 'utf8');
        assert.ok(objApp.includes("preferProvider: 'gemini'"), 'Object Detection Pro must request Gemini primary');
    });
});

test('/api/voice-intent Resilience, Silent Audio Clamp, Alias Env, NVIDIA Fallback & UI Localization (Mocked)', async (t) => {
    const prevKey = process.env.GEMINI_API_KEY;
    const prevAlias = process.env.Gemini_Ai;
    const prevNvidia = process.env.NVIDIA_API_KEY;

    t.afterEach(() => {
        voiceIntentHandler._setClientFactoryForTests(null);
        voiceIntentHandler._setFetchImplForTests(null);
        voiceIntentHandler._setBudgetForTests(null);
        _resetSecurityStateForTests();
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevKey;
        if (prevAlias === undefined) delete process.env.Gemini_Ai;
        else process.env.Gemini_Ai = prevAlias;
        if (prevNvidia === undefined) delete process.env.NVIDIA_API_KEY;
        else process.env.NVIDIA_API_KEY = prevNvidia;
    });

    await t.test('1. Clamps silent empty audio transcripts to clarification and normalizes verbose language names', () => {
        const clamped = voiceIntentHandler.validateIntentPayload({
            intent: 'describe_scene',
            transcript: '',
            detectedLanguage: 'Telugu',
            responseLanguage: 'తెలుగు',
            confidence: 0,
            response: 'నేను మీ పరిసరాలను చూసి చెప్తాను.'
        }, 'en', '', { isAudioInput: true });

        assert.equal(clamped.intent, 'clarification');
        assert.equal(clamped.targetModule, 'none');
        assert.equal(clamped.detectedLanguage, 'te');
        assert.equal(clamped.responseLanguage, 'te');
        assert.ok(clamped.response.includes('మళ్లీ చెప్పండి'));

        const normHi = voiceIntentHandler.validateIntentPayload({
            intent: 'general_question',
            transcript: 'भारत की राजधानी क्या है',
            detectedLanguage: 'Hindi',
            responseLanguage: 'hi-IN',
            confidence: 0.96,
            response: 'भारत की राजधानी नई दिल्ली है।'
        }, 'en');
        assert.equal(normHi.detectedLanguage, 'hi');
        assert.equal(normHi.responseLanguage, 'hi');
    });

    await t.test('1b. Silent empty audio with high confidence (0.95) still classifies as clarification across EN/TE/HI while keeping valid transcripts', async () => {
        process.env.GEMINI_API_KEY = 'TEST_KEY_ONLY';
        for (const lang of ['en', 'te', 'hi']) {
            voiceIntentHandler._setClientFactoryForTests(() => ({
                models: {
                    generateContent: async () => ({
                        text: JSON.stringify({
                            intent: 'describe_scene',
                            transcript: '   ',
                            detectedLanguage: lang,
                            responseLanguage: lang,
                            targetModule: 'vision_aid',
                            visionMode: 'scene',
                            visionPrompt: 'Describe everything ahead',
                            confidence: 0.95,
                            response: 'Fake scene response that must not pass through.'
                        })
                    })
                }
            }));

            const { req, res } = createReqRes('POST', {
                audio: 'data:audio/webm;base64,' + 'A'.repeat(120),
                language: lang
            });
            await voiceIntentHandler(req, res);
            assert.equal(res.statusCode, 200);
            assert.equal(res.body.success, true);
            assert.equal(res.body.intent.intent, 'clarification');
            assert.equal(res.body.intent.action, 'clarify');
            assert.equal(res.body.intent.module, 'none');
            assert.equal(res.body.intent.targetModule, 'none');
            assert.equal(res.body.intent.visionPrompt, '');
            assert.equal(res.body.intent.responseLanguage, lang);
            assert.equal(res.body.intent.transcript, '');
            if (lang === 'en') assert.ok(res.body.intent.response.includes('repeat'));
            if (lang === 'te') assert.ok(res.body.intent.response.includes('మళ్లీ చెప్పండి'));
            if (lang === 'hi') assert.ok(res.body.intent.response.includes('दोबारा बोलें'));
        }

        // Non-empty valid audio transcript remains completely unaffected
        voiceIntentHandler._setClientFactoryForTests(() => ({
            models: {
                generateContent: async () => ({
                    text: JSON.stringify({
                        intent: 'count_objects',
                        transcript: 'నా ముందు ఎంతమంది ఉన్నారు?',
                        detectedLanguage: 'te',
                        responseLanguage: 'te',
                        targetModule: 'none',
                        visionMode: 'scene',
                        visionPrompt: 'How many people are in front of the user?',
                        confidence: 0.95,
                        response: 'చూసి చెప్తాను.'
                    })
                })
            }
        }));
        const validReqRes = createReqRes('POST', {
            audio: 'data:audio/webm;base64,' + 'A'.repeat(120),
            language: 'en'
        });
        await voiceIntentHandler(validReqRes.req, validReqRes.res);
        assert.equal(validReqRes.res.statusCode, 200);
        assert.equal(validReqRes.res.body.intent.intent, 'count_objects');
        assert.equal(validReqRes.res.body.intent.transcript, 'నా ముందు ఎంతమంది ఉన్నారు?');
    });

    await t.test('2. Resolves Gemini_Ai alias and falls back to NVIDIA NIM LLM on Gemini 503/missing key for unrelated EN/TE/HI queries', async () => {
        delete process.env.GEMINI_API_KEY;
        process.env.Gemini_Ai = 'ALIAS_TEST_KEY';
        process.env.NVIDIA_API_KEY = 'TEST_NVIDIA';

        let seenGeminiKey = '';
        voiceIntentHandler._setClientFactoryForTests((k) => {
            seenGeminiKey = k;
            return {
                models: {
                    generateContent: async () => {
                        throw Object.assign(new Error('503 UNAVAILABLE'), { status: 503 });
                    }
                }
            };
        });
        voiceIntentHandler._setFetchImplForTests(async () => ({
            ok: true,
            json: async () => ({
                choices: [{
                    message: {
                        content: '```json\n{"intent":"general_question","transcript":"గురుత్వాకర్షణ శక్తి అంటే ఏమిటి?","detectedLanguage":"te","responseLanguage":"te","targetModule":"none","visionMode":"scene","visionPrompt":"","confidence":0.95,"response":"వస్తువులను భూమి తనవైపు లాగే ప్రకృతి బలాన్ని గురుత్వాకర్షణ శక్తి అంటారు."}\n```'
                    }
                }]
            })
        }));

        const { req, res } = createReqRes('POST', {
            transcript: 'గురుత్వాకర్షణ శక్తి అంటే ఏమిటి?',
            language: 'te',
            allowProviderFallback: true
        });
        await voiceIntentHandler(req, res);
        assert.equal(seenGeminiKey, 'ALIAS_TEST_KEY');
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.provider, 'nvidia');
        assert.equal(res.body.intent.intent, 'general_question');
        assert.equal(res.body.intent.responseLanguage, 'te');
        assert.ok(res.body.intent.response.includes('గురుత్వాకర్షణ'));
    });

    await t.test('3. Empty 0-byte Safari recording returns no-speech (not unsupported-format) & audio error auto-recovers via SpeechRecognition', async () => {
        const prevNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
        delete require.cache[require.resolve('../../frontend/assets/js/voice-profile-core.js')];
        const Core = require('../../frontend/assets/js/voice-profile-core.js');
        const svc = new Core.ArgusSpeechService('te');

        let trackStops = 0;
        Object.defineProperty(global, 'navigator', {
            configurable: true,
            value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => { trackStops++; } }] }) } }
        });

        try {
            global.window.MediaRecorder = class EmptySafariRecorder {
                static isTypeSupported() { return false; }
                constructor() { this.state = 'inactive'; this.mimeType = ''; }
                start() { this.state = 'recording'; }
                stop() {
                    this.state = 'inactive';
                    if (this.onstop) this.onstop();
                }
            };
            const recPromise = svc.recordAudioCommand({ maxDurationMs: 2000 });
            await new Promise((r) => setTimeout(r, 15));
            svc.stopAudioRecording();
            const recRes = await recPromise;
            assert.equal(recRes.ok, false);
            assert.equal(recRes.reason, 'no-speech');
            assert.equal(trackStops, 1);

            // Audio service 503 with fallbackToSpeechTranscript hands off once to SpeechRecognition -> transcript endpoint
            const { controller, spoken } = createCompanionHarness({
                fetchImpl: async () => ({
                    ok: false,
                    status: 503,
                    json: async () => ({
                        success: false,
                        errorCode: 'GEMINI_KEY_MISSING',
                        fallbackToSpeechTranscript: true
                    })
                })
            });
            controller.setLanguage('te', false);
            assert.equal(controller.tapButtonLabel.textContent, 'మాట్లాడడానికి నొక్కండి');
            assert.equal(controller.robotStatusText.textContent, 'సిద్ధంగా ఉంది');

            let commandStarted = 0;
            controller.speechService.isSupported = () => true;
            controller.startCommandListening = () => { commandStarted++; };

            await controller.processAudioVoiceCommand('data:audio/mp4;base64,' + 'A'.repeat(120), 'audio/mp4');
            await new Promise((r) => setTimeout(r, 40));

            assert.equal(commandStarted, 1, 'Must automatically start SpeechRecognition once when audio backend flags fallbackToSpeechTranscript');
            assert.ok(spoken.some((s) => s.text.includes('స్పష్టంగా చెప్పండి')));
        } finally {
            if (prevNavDesc) Object.defineProperty(global, 'navigator', prevNavDesc);
        }
    });
});

test('Live Gemini Intent + Vision Classification (Runs only when GEMINI_API_KEY env var is set)', {
    skip: !process.env.GEMINI_API_KEY
}, async () => {
    voiceIntentHandler._setClientFactoryForTests(null);
    _resetSecurityStateForTests();
    const cases = [
        { transcript: 'What does my surroundings look like?', language: 'en', expectedIntents: ['describe_scene', 'visual_question'] },
        { transcript: 'నా ముందు ఎంతమంది ఉన్నారు?', language: 'te', expectedIntents: ['visual_question', 'count_objects', 'queue_analysis'], expectedLang: 'te' },
        { transcript: 'मेरे सामने जो लिखा है वह पढ़ो।', language: 'hi', expectedIntents: ['read_text', 'visual_question'], expectedLang: 'hi' },
        { transcript: 'What is gravity?', language: 'en', expectedIntents: ['general_question'] }
    ];

    for (const c of cases) {
        const { req, res } = createReqRes('POST', { transcript: c.transcript, language: c.language });
        await voiceIntentHandler(req, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.success, true);
        assert.ok(c.expectedIntents.includes(res.body.intent.intent), `Unexpected intent ${res.body.intent.intent} for ${c.transcript}`);
        if (c.expectedLang) {
            assert.equal(res.body.intent.detectedLanguage, c.expectedLang);
        }
    }

    // Live Gemini Vision check with real image
    const visionHandler = require('../api/vision.js');
    const imgPath = path.join(__dirname, '..', '..', 'frontend', 'assets', 'img', 'live-view-pathway.jpg');
    const imgBase64 = fs.readFileSync(imgPath).toString('base64');
    const vReqRes = createReqRes('POST', {
        image: `data:image/jpeg;base64,${imgBase64}`,
        mode: 'scene',
        customPrompt: 'What does this pathway look like? Answer concisely.',
        language: 'en',
        preferProvider: 'gemini'
    });
    await visionHandler(vReqRes.req, vReqRes.res);
    assert.equal(vReqRes.res.statusCode, 200);
    assert.equal(vReqRes.res.body.success, true);
    assert.equal(vReqRes.res.body.provider, 'gemini');
    assert.ok(vReqRes.res.body.description.length > 10);
});
