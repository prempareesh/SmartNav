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

    delete require.cache[require.resolve('../assets/js/voice-profile-core.js')];
    delete require.cache[require.resolve('../assets/js/companion-controller.js')];
    global.ArgusProfile = require('../assets/js/voice-profile-core.js');
    require('../assets/js/companion-controller.js');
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
});

test('Companion Controller — Natural Intent, Multilingual Routing, Fallback & Safety (Mocked API)', async (t) => {
    await t.test('A-F. Maps EN/TE/HI/mixed/ASR-typo intents to exact modules & VisionAid medicine task', async () => {
        const scenarios = [
            {
                name: 'English medicine identification -> VisionAid medicine autoScan',
                lang: 'en',
                transcript: 'Can you tell me what medicine is in front of me?',
                intent: { action: 'ask_vision', module: 'vision_aid', task: 'identify_medicine', language: 'en', confidence: 0.96, response: 'Identifying the medicine in front of you.' },
                expectedUrl: './Visual%20Explanation/index.html?mode=medicine&autoScan=1'
            },
            {
                name: 'English obstacle walking guidance -> PathGuide Pro (distinct from Night Vision)',
                lang: 'en',
                transcript: 'Help me walk without hitting anything.',
                intent: { action: 'open_module', module: 'pathguide', task: 'navigate', language: 'en', confidence: 0.94, response: 'Starting PathGuide Pro navigation.' },
                expectedUrl: './Night-Vision/index.html'
            },
            {
                name: 'English darkness -> Night Vision ON mode',
                lang: 'en',
                transcript: 'I cannot see properly in this darkness.',
                intent: { action: 'open_module', module: 'night_vision', task: 'night_mode', language: 'en', confidence: 0.93, response: 'Turning on Night Vision.' },
                expectedUrl: './Night-Vision/index.html?mode=ON'
            },
            {
                name: 'Telugu natural reading -> VisionAid document autoScan',
                lang: 'te',
                transcript: 'ఈ ప్యాకెట్ మీద ఏమి రాసి ఉందో చదువు',
                intent: { action: 'ask_vision', module: 'vision_aid', task: 'read_text', language: 'te', confidence: 0.92, response: 'ప్యాకెట్ పై ఉన్న టెక్స్ట్ చదువుతున్నాను.' },
                expectedUrl: './Visual%20Explanation/index.html?mode=document&autoScan=1'
            },
            {
                name: 'Hindi natural queue -> Queue Detector',
                lang: 'hi',
                transcript: 'सामने लाइन में कितने लोग खड़े हैं?',
                intent: { action: 'open_module', module: 'queue_detector', task: 'detect_queue', language: 'hi', confidence: 0.91, response: 'कतार में लोगों की गिनती खोल रहा हूँ।' },
                expectedUrl: './queue-detection/index.html'
            },
            {
                name: 'Mixed-language + ASR typo -> Optima Vision camera check',
                lang: 'hi',
                transcript: 'Argus camera blurry check karo visibility',
                intent: { action: 'open_module', module: 'optima_vision', task: 'check_visibility', language: 'hi', confidence: 0.89, response: 'कैमरा स्पष्टता जांच खोल रहा हूँ।' },
                expectedUrl: './Camera%20Check/index.html'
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
        assert.equal(mockWindow.location.href, './queue-detection/index.html');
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
        assert.equal(navHistory[0], './object-detection-pro/index.html');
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
            delete require.cache[require.resolve('../Visual Explanation/vision-aid.js')];
            const visionAid = require('../Visual Explanation/vision-aid.js');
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
            delete require.cache[require.resolve('../Visual Explanation/vision-aid.js')];
            const visionAid = require('../Visual Explanation/vision-aid.js');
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
        delete require.cache[require.resolve('../assets/js/voice-profile-core.js')];
        const Core = require('../assets/js/voice-profile-core.js');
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
        assert.equal(mockWindow.location.href, './queue-detection/index.html');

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
        assert.ok(w2.location.href.startsWith('./Visual%20Explanation/index.html?mode=scene&autoScan=1&prompt='));
        assert.equal(w2.location.href.includes('<script>'), false);
    });
});

test('Live Gemini Intent Classification (Runs only when GEMINI_API_KEY env var is set)', {
    skip: !process.env.GEMINI_API_KEY
}, async () => {
    voiceIntentHandler._setClientFactoryForTests(null);
    _resetSecurityStateForTests();
    const cases = [
        { transcript: 'Can you tell me what medicine is in front of me?', language: 'en', expectedModule: 'vision_aid' },
        { transcript: 'నా ముందు ఎవరు ఉన్నారు?', language: 'te', expectedModule: 'object_detection' },
        { transcript: 'मुझे बहुत अंधेरा लग रहा है कुछ दिख नहीं रहा', language: 'hi', expectedModule: 'night_vision' }
    ];

    for (const c of cases) {
        const { req, res } = createReqRes('POST', { transcript: c.transcript, language: c.language });
        await voiceIntentHandler(req, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.success, true);
        assert.equal(res.body.intent.module, c.expectedModule);
    }
});
