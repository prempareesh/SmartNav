const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const handler = require('../api/staircase/analyze.js');
const { _resetSecurityStateForTests, loadLocalEnv, resolveNvidiaApiKey } = require('../api/_security.js');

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

const VALID_SAMPLE_DATA_URL = 'data:image/jpeg;base64,' + 'AAAA'.repeat(20);

test('Staircase Analyze Endpoint (/api/staircase/analyze)', async (t) => {
    const prevNvidiaKey = process.env.NVIDIA_API_KEY;
    const prevGeminiKey = process.env.GEMINI_API_KEY;

    t.afterEach(() => {
        handler._setTestHooksForTests({ fetchImpl: null, clientFactory: null, budget: null });
        _resetSecurityStateForTests();
        if (prevNvidiaKey === undefined) delete process.env.NVIDIA_API_KEY;
        else process.env.NVIDIA_API_KEY = prevNvidiaKey;
        if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevGeminiKey;
    });

    await t.test('1. Enforces trusted CORS, GET health, POST-only, and valid base64/size validation', async () => {
        const opt = createReqRes('OPTIONS', {}, { origin: 'https://smartnav-eight.vercel.app' });
        await handler(opt.req, opt.res);
        assert.equal(opt.res.statusCode, 200);
        assert.equal(opt.res.headers['access-control-allow-origin'], 'https://smartnav-eight.vercel.app');

        const badOrigin = createReqRes('OPTIONS', {}, { origin: 'https://untrusted.example.org' });
        await handler(badOrigin.req, badOrigin.res);
        assert.equal(badOrigin.res.statusCode, 403);

        const getHealth = createReqRes('GET');
        await handler(getHealth.req, getHealth.res);
        assert.equal(getHealth.res.statusCode, 200);
        assert.equal(getHealth.res.body.status, 'online');
        assert.equal(getHealth.res.body.primaryModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');

        const putRes = createReqRes('PUT');
        await handler(putRes.req, putRes.res);
        assert.equal(putRes.res.statusCode, 405);

        process.env.NVIDIA_API_KEY = 'nvapi-test-key';
        const missingImg = createReqRes('POST', {});
        await handler(missingImg.req, missingImg.res);
        assert.equal(missingImg.res.statusCode, 400);

        const badImg = createReqRes('POST', { image: 'not-a-valid-image' });
        await handler(badImg.req, badImg.res);
        assert.equal(badImg.res.statusCode, 400);

        const oversizedImg = createReqRes('POST', {
            image: 'data:image/jpeg;base64,' + 'A'.repeat(5 * 1024 * 1024)
        });
        await handler(oversizedImg.req, oversizedImg.res);
        assert.equal(oversizedImg.res.statusCode, 413);
    });

    await t.test('2. Returns honest 503 unavailable without fabricating when Vision API keys are missing', async () => {
        delete process.env.NVIDIA_API_KEY;
        delete process.env.GEMINI_API_KEY;
        const { req, res } = createReqRes('POST', { image: VALID_SAMPLE_DATA_URL, language: 'te' });
        await handler(req, res);
        assert.equal(res.statusCode, 503);
        assert.equal(res.body.success, false);
        assert.equal(res.body.status, 'unavailable');
        assert.equal(res.body.stairs_detected, false);
        assert.equal(res.body.confidence, null);
        assert.match(res.body.observation, /మెట్ల/);
    });

    await t.test('3. Parses valid NVIDIA observed/not_detected/uncertain payloads with confidence=null and XSS stripping', async () => {
        process.env.NVIDIA_API_KEY = 'nvapi-test-key';
        let capturedModelPayload = null;

        handler._setTestHooksForTests({
            fetchImpl: async (_url, opts) => {
                capturedModelPayload = JSON.parse(opts.body);
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        choices: [{
                            message: {
                                content: JSON.stringify({
                                    stairs_detected: true,
                                    direction: 'upstairs',
                                    position: 'ahead',
                                    image_clear: true,
                                    status: 'observed',
                                    observation: '<b>A staircase</b> goes upward directly ahead.'
                                })
                            }
                        }]
                    })
                };
            }
        });

        const obs = createReqRes('POST', { image: VALID_SAMPLE_DATA_URL, language: 'en' });
        await handler(obs.req, obs.res);
        assert.equal(obs.res.statusCode, 200);
        assert.equal(obs.res.body.success, true);
        assert.equal(obs.res.body.model, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
        assert.equal(obs.res.body.stairs_detected, true);
        assert.equal(obs.res.body.direction, 'upstairs');
        assert.equal(obs.res.body.position, 'ahead');
        assert.equal(obs.res.body.confidence, null);
        assert.equal(obs.res.body.status, 'observed');
        assert.equal(obs.res.body.observation, 'A staircase goes upward directly ahead.');
        assert.equal(capturedModelPayload.messages[0].content[1].type, 'image_url');

        // Ambiguous dark/unclear frame never claims direction or clear path
        handler._setTestHooksForTests({
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                json: async () => ({
                    choices: [{
                        message: {
                            content: JSON.stringify({
                                stairs_detected: true,
                                direction: 'downstairs',
                                position: 'left',
                                image_clear: false,
                                status: 'uncertain',
                                observation: 'Image is too dark and blurry to confirm steps.'
                            })
                        }
                    }]
                })
            })
        });
        const dark = createReqRes('POST', { image: VALID_SAMPLE_DATA_URL, language: 'hi' });
        await handler(dark.req, dark.res);
        assert.equal(dark.res.statusCode, 200);
        assert.equal(dark.res.body.status, 'uncertain');
        assert.equal(dark.res.body.stairs_detected, false);
        assert.equal(dark.res.body.direction, 'unknown');
    });

    await t.test('4. Handles malformed NVIDIA output (502) and timeout/AbortController cancellation (504) honestly', async () => {
        process.env.NVIDIA_API_KEY = 'nvapi-test-key';
        handler._setTestHooksForTests({
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                json: async () => ({ choices: [{ message: { content: 'Sure, here are stairs not json!' } }] })
            })
        });
        const bad = createReqRes('POST', { image: VALID_SAMPLE_DATA_URL });
        await handler(bad.req, bad.res);
        assert.equal(bad.res.statusCode, 502);
        assert.equal(bad.res.body.success, false);
        assert.equal(bad.res.body.status, 'unavailable');
        assert.equal(bad.res.body.stairs_detected, false);

        // Timeout triggers abort signal and skips second attempt when remaining budget is below minRemainingMs
        let aborted = false;
        let attempts = 0;
        handler._setTestHooksForTests({
            budget: { overallTimeoutMs: 70, nvidiaPrimaryTimeoutMs: 40, fallbackMaxTimeoutMs: 40, minRemainingMs: 60 },
            fetchImpl: async (_url, opts) => {
                attempts += 1;
                return new Promise((_resolve, reject) => {
                    opts.signal.addEventListener('abort', () => {
                        aborted = true;
                        const err = new Error('Aborted');
                        err.name = 'AbortError';
                        reject(err);
                    });
                });
            }
        });
        const timedOut = createReqRes('POST', { image: VALID_SAMPLE_DATA_URL });
        await handler(timedOut.req, timedOut.res);
        assert.equal(aborted, true);
        assert.equal(attempts, 1);
        assert.equal(timedOut.res.statusCode, 504);
        assert.equal(timedOut.res.body.status, 'unavailable');
    });

    await t.test('4b. Falls back from slow primary model to fast 30B model within shared 9200ms budget', async () => {
        process.env.NVIDIA_API_KEY = 'nvapi-test-key';
        const seenModels = [];
        handler._setTestHooksForTests({
            budget: { overallTimeoutMs: 180, nvidiaPrimaryTimeoutMs: 35, fallbackMaxTimeoutMs: 120, minRemainingMs: 40 },
            fetchImpl: async (_url, opts) => {
                const parsed = JSON.parse(opts.body);
                seenModels.push(parsed.model);
                if (parsed.model === 'nvidia/nemotron-3.5-super-vl-120b-a12b') {
                    return new Promise((_resolve, reject) => {
                        opts.signal.addEventListener('abort', () => {
                            const err = new Error('Primary timed out');
                            err.name = 'AbortError';
                            reject(err);
                        });
                    });
                }
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        choices: [{
                            message: {
                                content: JSON.stringify({
                                    stairs_detected: true,
                                    direction: 'downstairs',
                                    position: 'ahead',
                                    image_clear: true,
                                    status: 'observed',
                                    observation: 'Steps descend ahead from the top landing.'
                                })
                            }
                        }]
                    })
                };
            }
        });

        const resObj = createReqRes('POST', { image: VALID_SAMPLE_DATA_URL, language: 'en' });
        await handler(resObj.req, resObj.res);
        assert.equal(seenModels.length, 2);
        assert.equal(seenModels[0], 'nvidia/nemotron-3.5-super-vl-120b-a12b');
        assert.equal(seenModels[1], 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
        assert.equal(resObj.res.statusCode, 200);
        assert.equal(resObj.res.body.model, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
        assert.equal(resObj.res.body.direction, 'downstairs');
    });

    await t.test('5. Preserves all 6 existing dashboard cards, /api/vision, and adds isolated 7th staircase card + Vercel route', () => {
        const root = path.join(__dirname, '../..');
        const indexHtml = fs.readFileSync(path.join(root, 'frontend', 'index.html'), 'utf8');
        const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));

        const existingIds = [
            'launcher-pathguide',
            'launcher-object',
            'launcher-visionaid',
            'launcher-queue',
            'launcher-optima',
            'launcher-nightvision',
            'launcher-emergency-sos'
        ];
        existingIds.forEach((id) => {
            assert.ok(indexHtml.includes(`id="${id}"`), `Existing card ${id} must remain intact`);
        });
        assert.ok(indexHtml.includes('id="launcher-staircase"'));
        assert.ok(indexHtml.includes('href="./modules/staircase-detection/index.html"'));

        assert.ok(fs.existsSync(path.join(root, 'frontend', 'modules', 'staircase-detection', 'index.html')));
        assert.ok(fs.existsSync(path.join(root, 'frontend', 'modules', 'staircase-detection', 'app.js')));
        assert.ok(fs.existsSync(path.join(root, 'frontend', 'modules', 'staircase-detection', 'style.css')));
        const stairHtml = fs.readFileSync(path.join(root, 'frontend', 'modules', 'staircase-detection', 'index.html'), 'utf8');
        assert.ok(stairHtml.includes('href="/frontend/modules/staircase-detection/style.css"'));
        assert.ok(stairHtml.includes('src="/frontend/modules/staircase-detection/app.js"'));
        assert.ok((vercel.routes || vercel.rewrites || []).some((r) => (r.src ? new RegExp(r.src).test('/staircase-detection') : r.source === '/staircase-detection') && (r.dest || r.destination) === '/frontend/modules/staircase-detection/index.html'));
        assert.ok((vercel.routes || vercel.rewrites || []).some((r) => (r.src ? new RegExp(r.src).test('/visual-explanation') : r.source === '/visual-explanation')));
    });

    await t.test('6. Frontend staircase app captures camera frame, respects multi-frame EN/TE/HI speech, and cleans up on stop', async () => {
        const listeners = {};
        const track = { stopped: false, stop() { this.stopped = true; } };
        const fakeStream = { getTracks: () => [track] };
        const spoken = [];
        const postedBodies = [];

        const makeEl = (id, props = {}) => ({
            id,
            textContent: '',
            value: 'en',
            disabled: false,
            hidden: false,
            checked: true,
            attributes: {},
            classList: { toggle: () => {} },
            style: {},
            listeners: {},
            setAttribute(k, v) { this.attributes[k] = String(v); },
            addEventListener(ev, cb) { (this.listeners[ev] = this.listeners[ev] || []).push(cb); },
            removeEventListener() {},
            click() { (this.listeners.click || []).forEach((cb) => cb()); },
            getContext: () => ({ drawImage: () => {}, clearRect: () => {}, save: () => {}, restore: () => {}, fillRect: () => {}, strokeRect: () => {}, fillText: () => {}, measureText: () => ({ width: 100 }) }),
            toDataURL: () => VALID_SAMPLE_DATA_URL,
            ...props
        });

        const els = new Map([
            ['camera-video', makeEl('camera-video', { readyState: 4, videoWidth: 640, videoHeight: 480, play: async () => {}, pause: () => {} })],
            ['camera-canvas', makeEl('camera-canvas', { width: 640, height: 480 })],
            ['camera-stage', makeEl('camera-stage')],
            ['camera-placeholder', makeEl('camera-placeholder')],
            ['loading-indicator', makeEl('loading-indicator', { hidden: true })],
            ['detection-status', makeEl('detection-status')],
            ['direction-readout', makeEl('direction-readout')],
            ['detector-health', makeEl('detector-health')],
            ['staircase-language-select', makeEl('staircase-language-select', { value: 'te' })],
            ['start-detection', makeEl('start-detection')],
            ['analyze-now', makeEl('analyze-now')],
            ['stop-detection', makeEl('stop-detection')],
            ['voice-guidance', makeEl('voice-guidance', { checked: true })]
        ]);

        const prevWindow = global.window;
        const prevDoc = global.document;
        const prevStorage = global.localStorage;
        const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
        const prevFetch = global.fetch;
        const prevRAF = global.requestAnimationFrame;
        const prevCAF = global.cancelAnimationFrame;
        const prevUtt = global.SpeechSynthesisUtterance;

        try {
            global.localStorage = { getItem: (k) => (k === 'argus_language_preference' ? 'te' : null) };
            global.SpeechSynthesisUtterance = function (text) { this.text = text; this.lang = 'en-IN'; };
            global.requestAnimationFrame = () => 1;
            global.cancelAnimationFrame = () => {};
            global.fetch = async (_url, opts) => {
                postedBodies.push(JSON.parse(opts.body));
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        status: 'observed',
                        stairs_detected: true,
                        direction: 'upstairs',
                        position: 'ahead',
                        confidence: null,
                        observation: 'ముందు పైకి వెళ్లే మెట్లు కనిపించాయి.'
                    })
                };
            };
            Object.defineProperty(globalThis, 'navigator', {
                value: { mediaDevices: { getUserMedia: async () => fakeStream } },
                configurable: true,
                writable: true
            });
            global.document = {
                hidden: false,
                getElementById: (id) => els.get(id),
                createElement: () => makeEl('canvas-capture'),
                addEventListener: (ev, cb) => { listeners[ev] = cb; }
            };
            let idleCancelCalls = 0;
            global.window = {
                ArgusCameraSession: require('../../frontend/modules/staircase-detection/camera-session.js'),
                StaircaseDecision: require('../../frontend/modules/staircase-detection/decision.js').StaircaseDecision,
                speechSynthesis: {
                    speaking: false,
                    pending: false,
                    cancel: () => { idleCancelCalls += 1; },
                    getVoices: () => [{ lang: 'te-IN', name: 'Telugu' }],
                    speak: (u) => spoken.push({ text: u.text, lang: u.lang })
                },
                addEventListener: () => {}
            };

            delete require.cache[require.resolve('../../frontend/modules/staircase-detection/app.js')];
            require('../../frontend/modules/staircase-detection/app.js');

            assert.equal(els.get('staircase-language-select').value, 'te');
            els.get('start-detection').click();
            await new Promise((r) => setTimeout(r, 200));

            assert.equal(idleCancelCalls, 0);
            assert.equal(postedBodies.length >= 1, true);
            assert.equal(postedBodies[0].language, 'te');
            assert.equal(els.get('detection-status').textContent, 'ముందు పైకి వెళ్లే మెట్లు కనిపించాయి.');

            // Trigger 2 more manual analyses to reach 3/5 repeated-frame Telugu speech confirmation
            els.get('analyze-now').click();
            await new Promise((r) => setTimeout(r, 30));
            els.get('analyze-now').click();
            await new Promise((r) => setTimeout(r, 30));

            assert.ok(spoken.some((s) => s.lang === 'te-IN' && s.text.includes('మెట్లు')));

            els.get('stop-detection').click();
            assert.equal(track.stopped, true);
            assert.equal(els.get('start-detection').disabled, false);
        } finally {
            global.window = prevWindow;
            global.document = prevDoc;
            global.localStorage = prevStorage;
            if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
            else delete globalThis.navigator;
            global.fetch = prevFetch;
            global.requestAnimationFrame = prevRAF;
            global.cancelAnimationFrame = prevCAF;
            global.SpeechSynthesisUtterance = prevUtt;
        }
    });

    await t.test('7. Live NVIDIA NIM real image analysis check (when NVIDIA_API_KEY configured)', async (tCtx) => {
        loadLocalEnv('NVIDIA_API_KEY');
        const key = resolveNvidiaApiKey();
        if (!key) {
            tCtx.skip('NVIDIA_API_KEY not configured');
            return;
        }
        process.env.NVIDIA_API_KEY = key;
        const imgPath = path.join(__dirname, '..', '..', 'frontend', 'assets', 'img', 'live-view-pathway.jpg');
        const imgDataUrl = `data:image/jpeg;base64,${fs.readFileSync(imgPath).toString('base64')}`;

        const { req, res } = createReqRes('POST', { image: imgDataUrl, language: 'en' });
        await handler(req, res);

        assert.equal(res.statusCode, 200, `Expected 200 from live NVIDIA staircase analyze, got ${res.statusCode}: ${JSON.stringify(res.body)}`);
        assert.equal(res.body.success, true);
        assert.equal(res.body.provider, 'nvidia');
        assert.equal(res.body.confidence, null);
        assert.ok(['observed', 'not_detected', 'uncertain'].includes(res.body.status));
        assert.equal(typeof res.body.stairs_detected, 'boolean');
        assert.ok(typeof res.body.observation === 'string' && res.body.observation.length > 0);
    });

    await t.test('8. Supports Gemini fallback when NVIDIA returns 503 and direct preferProvider="gemini"', async () => {
        process.env.NVIDIA_API_KEY = 'nvapi-test-key';
        process.env.GEMINI_API_KEY = 'fake-gemini-key';
        const callOrder = [];

        handler._setTestHooksForTests({
            fetchImpl: async () => {
                callOrder.push('nvidia');
                return {
                    ok: false,
                    status: 503,
                    text: async () => '{"error":{"message":"content safety screening is temporarily unavailable"}}'
                };
            },
            clientFactory: () => ({
                models: {
                    generateContent: async ({ model }) => {
                        callOrder.push(`gemini:${model}`);
                        return {
                            text: JSON.stringify({
                                stairs_detected: true,
                                direction: 'upstairs',
                                position: 'ahead',
                                image_clear: true,
                                status: 'observed',
                                observation: 'Stairs ascend ahead.'
                            })
                        };
                    }
                }
            })
        });

        const failoverRes = createReqRes('POST', { image: VALID_SAMPLE_DATA_URL, language: 'en' });
        await handler(failoverRes.req, failoverRes.res);
        assert.equal(failoverRes.res.statusCode, 200);
        assert.equal(failoverRes.res.body.provider, 'gemini');
        assert.equal(failoverRes.res.body.model, 'gemini-3.5-flash-lite');
        assert.deepEqual(callOrder, ['nvidia', 'gemini:gemini-3.5-flash-lite']);

        callOrder.length = 0;
        const preferGeminiRes = createReqRes('POST', { image: VALID_SAMPLE_DATA_URL, language: 'en', preferProvider: 'gemini' });
        await handler(preferGeminiRes.req, preferGeminiRes.res);
        assert.equal(preferGeminiRes.res.statusCode, 200);
        assert.equal(preferGeminiRes.res.body.provider, 'gemini');
        assert.deepEqual(callOrder, ['gemini:gemini-3.5-flash-lite']);
    });
});
