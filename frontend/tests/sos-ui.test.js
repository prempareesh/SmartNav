const assert = require('node:assert/strict');
const test = require('node:test');

const nativeFetch = globalThis.fetch;

function setupMockDOM({ fetchImpl, hasGeo = false } = {}) {
    const elements = new Map();
    const storage = new Map();
    const spoken = [];

    function makeEl(id) {
        const classes = new Set();
        const children = [];
        const el = {
            id,
            style: {},
            value: '',
            checked: true,
            innerText: '',
            textContent: '',
            className: '',
            children,
            classList: {
                add: (c) => classes.add(c),
                remove: (c) => classes.delete(c),
                contains: (c) => classes.has(c)
            },
            focus: () => {},
            appendChild: (node) => { children.push(node); return node; },
            removeChild: (node) => {
                const idx = children.indexOf(node);
                if (idx !== -1) children.splice(idx, 1);
            },
            get firstChild() { return children[0] || null; }
        };
        return el;
    }

    const ids = [
        'sos-modal-overlay', 'sos-setup-view', 'sos-countdown-view', 'sos-result-view',
        'sos-modal-title', 'sos-setup-error', 'sos-input-name', 'sos-input-phone',
        'sos-input-relation', 'sos-input-test-mode', 'sos-display-name', 'sos-display-phone',
        'sos-input-phone-2', 'sos-mode-pill', 'sos-countdown-number', 'sos-countdown-sec',
        'sos-result-badge', 'sos-location-info', 'btn-sos-retry'
    ];
    for (const id of ids) elements.set(id, makeEl(id));

    global.document = {
        getElementById: (id) => elements.get(id) || null,
        createElement: (tag) => makeEl(tag),
        createTextNode: (text) => ({ nodeType: 3, textContent: String(text) })
    };

    global.localStorage = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k)
    };

    global.window = {
        addEventListener: () => {},
        speechSynthesis: {
            cancel: () => {},
            speak: (u) => spoken.push(u.text)
        },
        SpeechSynthesisUtterance: function (text) { this.text = text; }
    };
    global.SpeechSynthesisUtterance = global.window.SpeechSynthesisUtterance;
    const setNavigator = (navObj) => {
        Object.defineProperty(globalThis, 'navigator', {
            value: navObj,
            configurable: true,
            writable: true
        });
    };

    setNavigator(hasGeo
        ? { geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 14.4, longitude: 79.9, accuracy: 10 } }) } }
        : {});
    global.fetch = fetchImpl || (async () => ({
        ok: true,
        json: async () => ({ success: true, isTestMode: true, message: 'OK', recipient: '+919876543210' })
    }));

    delete require.cache[require.resolve('../assets/js/sos-controller.js')];
    const controller = require('../assets/js/sos-controller.js');
    return { controller, elements, storage, spoken, setNavigator };
}

test('SOS UI Controller (assets/js/sos-controller.js)', async (t) => {
    await t.test('1. Validates required name and E.164 phone before saving contact', () => {
        const { controller, elements } = setupMockDOM();
        elements.get('sos-input-name').value = '';
        elements.get('sos-input-phone').value = '9876543210';

        assert.equal(controller.handleSaveContact(), false);
        assert.equal(elements.get('sos-setup-error').style.display, 'block');

        elements.get('sos-input-name').value = 'Prem Guardian';
        elements.get('sos-input-phone').value = '9876543210'; // missing +
        assert.equal(controller.handleSaveContact(), false);
        assert.ok(elements.get('sos-setup-error').innerText.includes('country code'));
    });

    await t.test('2. Saves valid contact, starts countdown, and cancels cleanly with spoken alert', () => {
        const { controller, elements, spoken } = setupMockDOM();
        elements.get('sos-input-name').value = 'Prem Guardian';
        elements.get('sos-input-phone').value = '+91 98765-43210';
        elements.get('sos-input-test-mode').checked = true;

        assert.equal(controller.handleSaveContact(), true);
        assert.equal(elements.get('sos-modal-overlay').classList.contains('active'), true);
        assert.equal(controller._hasActiveTimer(), true);
        assert.ok(spoken.some((s) => s.includes('saved successfully')));
        assert.ok(spoken.some((s) => s.includes('5 seconds')));

        controller.cancelSOS(true);
        assert.equal(controller._hasActiveTimer(), false);
        assert.equal(elements.get('sos-modal-overlay').classList.contains('active'), false);
        assert.ok(spoken.some((s) => s.includes('cancelled')));
    });

    await t.test('3. Dispatches Safe Test SOS, shows honest receipt, and escapes untrusted HTML via textContent', async () => {
        const xssPayload = '<img src=x onerror=alert(1)>';
        const { controller, elements, storage, spoken } = setupMockDOM({
            hasGeo: true,
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                json: async () => ({
                    success: true,
                    message: xssPayload
                })
            })
        });

        storage.set('argus_emergency_contact', JSON.stringify({
            name: 'Guardian',
            phone: '+919876543210',
            isTestMode: true
        }));

        const ok = await controller.executeSOSDispatch({ testMode: true });
        assert.equal(ok, true);
        const badge = elements.get('sos-result-badge');
        assert.equal(badge.className, 'sos-status-alert sos-alert-success');
        assert.ok(badge.children.some((n) => n.nodeType === 3 && n.textContent === 'Safe test SOS event received by automation.'));
        assert.ok(badge.children.some((n) => n.textContent && n.textContent.includes(xssPayload)));
        assert.equal(badge.children.some((n) => n.id === 'img'), false);
        assert.ok(spoken.some((s) => s.includes('Safe test SOS event received by automation.')));
    });

    await t.test('4. Prevents concurrent duplicate SOS dispatch calls', async () => {
        let resolveFetch;
        let fetchCount = 0;
        const { controller, storage } = setupMockDOM({
            fetchImpl: () => {
                fetchCount++;
                return new Promise((r) => { resolveFetch = r; });
            }
        });
        storage.set('argus_emergency_contact', JSON.stringify({
            name: 'Guardian',
            phone: '+919876543210',
            isTestMode: false
        }));

        const firstPromise = controller.executeSOSDispatch();
        const secondResult = await controller.executeSOSDispatch();
        assert.equal(secondResult, false);
        assert.equal(fetchCount, 1);

        resolveFetch({ ok: true, status: 200, json: async () => ({ success: true }) });
        await firstPromise;
    });

    await t.test('5. sendSOS posts structured JSON schema to n8n webhook and normalizes E.164 phones', async () => {
        let capturedRequest = null;
        const { controller } = setupMockDOM({
            fetchImpl: async (url, opts) => {
                capturedRequest = { url, opts };
                return { ok: true, status: 200, json: async () => ({ success: true, event_id: 'evt_1', message: 'Workflow was started' }) };
            }
        });

        assert.equal(controller.normalizePhoneE164('63049 82511'), '+916304982511');
        assert.equal(controller.normalizePhoneE164('097016-37711'), '+919701637711');
        assert.equal(controller.normalizePhoneE164('+1 (415) 555-0199'), '+14155550199');

        const result = await controller.sendSOS('Ravi', 14.1466, 79.8506, '63049 82511', '09701637711', {
            accuracy: 12.4,
            triggerMethod: 'voice',
            triggerPhrase: 'Hey Argus, help',
            testMode: false,
            language: 'te'
        });
        assert.equal(result.ok, true);
        assert.equal(result.status, 200);
        assert.equal(result.deliveryState, 'received');
        assert.equal(capturedRequest.url, 'https://preampareesh.app.n8n.cloud/webhook/trigger-sos');
        assert.equal(capturedRequest.opts.method, 'POST');
        assert.equal(capturedRequest.opts.headers['Content-Type'], 'application/json');

        const parsedBody = JSON.parse(capturedRequest.opts.body);
        assert.ok(parsedBody.event_id.startsWith('sos_'));
        assert.equal(parsedBody.event_type, 'EMERGENCY_SOS');
        assert.equal(parsedBody.source, 'SmartNav');
        assert.equal(parsedBody.trigger_method, 'voice');
        assert.equal(parsedBody.trigger_phrase, 'Hey Argus, help');
        assert.ok(!Number.isNaN(Date.parse(parsedBody.timestamp)));
        assert.equal(parsedBody.test_mode, false);
        assert.equal(parsedBody.user_name, 'Ravi');
        assert.equal(parsedBody.location, '14.1466,79.8506');
        assert.equal(parsedBody.contact_1, '+916304982511');
        assert.equal(parsedBody.contact_2, '+919701637711');
        assert.deepEqual(parsedBody.user, { name: 'Ravi' });
        assert.deepEqual(parsedBody.emergency_contacts, {
            primary: '+916304982511',
            secondary: '+919701637711'
        });
        assert.deepEqual(parsedBody.location_details, {
            latitude: 14.1466,
            longitude: 79.8506,
            accuracy_meters: 12,
            maps_url: 'https://maps.google.com/?q=14.1466,79.8506',
            availability: 'live'
        });
        assert.equal(parsedBody.language, 'te');
    });

    await t.test('6. Uses live/cached GPS and marks failed location honestly as unavailable (never 0,0)', async () => {
        const firstRun = setupMockDOM({ hasGeo: true });
        const liveLoc = await firstRun.controller.acquireDeviceLocation(1000);
        assert.equal(liveLoc.availability, 'live');
        assert.equal(liveLoc.location.latitude, 14.4);
        assert.equal(liveLoc.location.longitude, 79.9);
        assert.equal(firstRun.controller.formatLocationString(liveLoc.location.latitude, liveLoc.location.longitude), '14.4,79.9');

        const savedRaw = firstRun.storage.get('argus_last_known_location');
        assert.ok(savedRaw);

        // Live GPS unavailable -> falls back to cached storage honestly
        const { controller, storage, setNavigator } = setupMockDOM({ hasGeo: false });
        storage.set('argus_last_known_location', savedRaw);
        setNavigator({
            geolocation: {
                getCurrentPosition: (_ok, errCb) => errCb({ message: 'Position unavailable' })
            }
        });
        const fallbackLoc = await controller.acquireDeviceLocation(500);
        assert.equal(fallbackLoc.availability, 'cached');
        assert.equal(fallbackLoc.isCached, true);
        assert.equal(fallbackLoc.location.latitude, 14.4);
        assert.equal(fallbackLoc.location.longitude, 79.9);
        assert.equal(controller.buildLocationPayload(null, null).availability, 'cached');

        // When neither live GPS nor cached location exists, availability is unavailable and coordinates are null (never 0,0)
        storage.delete('argus_last_known_location');
        const unavailableLoc = await controller.acquireDeviceLocation(300);
        assert.equal(unavailableLoc.availability, 'unavailable');
        assert.equal(unavailableLoc.location, null);
        assert.deepEqual(controller.buildLocationPayload(null, null), {
            latitude: null,
            longitude: null,
            accuracy_meters: null,
            maps_url: null,
            availability: 'unavailable'
        });
        assert.equal(controller.formatLocationString('', ''), 'unavailable');
    });

    await t.test('7. Retries 5xx/timeout with same event_id (2s/4s/8s backoff) and reveals Retry SOS button on failure', async () => {
        assert.equal(setupMockDOM().controller.SOS_REQUEST_TIMEOUT_MS, 10000);

        const sleepCalls = [];
        const sentEventIds = [];
        let attempts = 0;
        const { controller, elements, storage, spoken } = setupMockDOM({
            hasGeo: true,
            fetchImpl: async (_url, opts) => {
                attempts++;
                assert.ok(opts.signal);
                sentEventIds.push(JSON.parse(opts.body).event_id);
                return { ok: false, status: 503 };
            }
        });
        storage.set('argus_emergency_contact', JSON.stringify({
            name: 'Ravi Guardian',
            phone: '+916304982511'
        }));

        const failedOk = await controller.executeSOSDispatch({
            sleepFn: async (ms) => { sleepCalls.push(ms); }
        });

        assert.equal(failedOk, false);
        assert.equal(attempts, 4); // 1 initial attempt + 3 retries
        assert.deepEqual(sleepCalls, [2000, 4000, 8000]);
        assert.equal(new Set(sentEventIds).size, 1, 'All retry attempts must preserve the exact same event_id');

        const retryBtn = elements.get('btn-sos-retry');
        assert.equal(retryBtn.style.display, 'inline-flex');
        assert.equal(elements.get('sos-result-badge').className, 'sos-status-alert sos-alert-danger');
        assert.ok(spoken.some((s) => s.includes('Retry SOS')));

        // Manual Retry SOS uses the exact same pending event_id and clears on HTTP 200
        let retryBody = null;
        const recoveredOk = await controller.retrySOS({
            fetchImpl: async (_url, opts) => {
                retryBody = JSON.parse(opts.body);
                return { ok: true, status: 200, json: async () => ({ success: true, event_id: retryBody.event_id }) };
            },
            sleepFn: async () => {}
        });
        assert.equal(recoveredOk, true);
        assert.equal(retryBody.event_id, sentEventIds[0]);
        assert.equal(retryBtn.style.display, 'none');
        assert.equal(elements.get('sos-result-badge').className, 'sos-status-alert sos-alert-success');

        // Timeout test using AbortController
        controller._resetCooldownForTests();
        let timeoutAttempts = 0;
        const timedOutResult = await controller.sendSOS('Ravi', 14.1, 79.8, '6304982511', '', {
            timeoutMs: 15,
            retryDelaysMs: [1],
            sleepFn: async () => {},
            fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
                timeoutAttempts++;
                opts.signal.addEventListener('abort', () => {
                    const abortErr = new Error('The operation was aborted');
                    abortErr.name = 'AbortError';
                    reject(abortErr);
                });
            })
        });
        assert.equal(timedOutResult.ok, false);
        assert.ok(timedOutResult.error.includes('timed out after 10s'));
        assert.equal(timeoutAttempts, 2);
    });

    await t.test('8. Prevents duplicate SOS triggers for 60s after a successful send', async () => {
        let fetchCount = 0;
        const { controller, elements, storage } = setupMockDOM({
            hasGeo: true,
            fetchImpl: async () => {
                fetchCount++;
                return { ok: true, status: 200, json: async () => ({ success: true }) };
            }
        });
        storage.set('argus_emergency_contact', JSON.stringify({
            name: 'Contact 1',
            phone: '+916304982511'
        }));

        const firstSend = await controller.triggerEmergencySOS({ immediate: true });
        assert.equal(firstSend, true);
        assert.equal(fetchCount, 1);
        assert.equal(controller.isSOSInCooldown(), true);
        assert.ok(controller.getSOSCooldownRemainingMs() > 0);

        const secondSend = await controller.triggerEmergencySOS({ immediate: true });
        assert.equal(secondSend, false);
        assert.equal(fetchCount, 1);
        assert.ok(elements.get('sos-result-badge').children.some((n) => n.textContent === '✓ SOS ALREADY RECEIVED'));
        assert.equal(controller.getSOSCooldownRemainingMs(Date.now() + 61000), 0);

        controller._resetCooldownForTests();
        storage.set('argus_sos_last_sent_at', String(Date.now() - 5000));
        assert.equal(controller.isSOSInCooldown(), true);
        storage.set('argus_sos_last_sent_at', String(Date.now() - 61000));
        assert.equal(controller.isSOSInCooldown(), false);
        const thirdSend = await controller.triggerEmergencySOS({ immediate: true });
        assert.equal(thirdSend, true);
        assert.equal(fetchCount, 2);
    });

    await t.test('9. Reads profile/contacts cleanly and never logs sensitive user details or numbers', async () => {
        let postedBody = null;
        const loggedMessages = [];
        const origInfo = console.info;
        const origWarn = console.warn;
        console.info = (...args) => loggedMessages.push(args.join(' '));
        console.warn = (...args) => loggedMessages.push(args.join(' '));

        try {
            const { controller, storage } = setupMockDOM({
                hasGeo: true,
                fetchImpl: async (_url, opts) => {
                    postedBody = JSON.parse(opts.body);
                    return { ok: true, status: 200, json: async () => ({ ok: true }) };
                }
            });

            storage.set('argus_user_profile', JSON.stringify({
                displayName: 'Ravi Kumar',
                emergencyContacts: [
                    { name: 'Primary', phone: '63049 82511', isTestMode: false },
                    { name: 'Backup', phone: '97016-37711', isTestMode: false }
                ]
            }));

            const sent = await controller.triggerEmergencySOS({ immediate: true, triggerMethod: 'manual' });
            assert.equal(sent, true);
            assert.equal(postedBody.user_name, 'Ravi Kumar');
            assert.equal(postedBody.contact_1, '+916304982511');
            assert.equal(postedBody.contact_2, '+919701637711');
            assert.equal(postedBody.location, '14.4,79.9');
            assert.equal(postedBody.user.name, 'Ravi Kumar');
            assert.equal(postedBody.emergency_contacts.primary, '+916304982511');
            assert.equal(postedBody.emergency_contacts.secondary, '+919701637711');
            assert.equal(postedBody.location_details.latitude, 14.4);
            assert.equal(postedBody.location_details.longitude, 79.9);
            assert.equal(postedBody.location_details.availability, 'live');
            assert.equal(postedBody.test_mode, false);

            const combinedLogs = loggedMessages.join('\n');
            assert.ok(combinedLogs.includes('https://preampareesh.app.n8n.cloud/webhook/trigger-sos'));
            assert.ok(combinedLogs.includes('status=200'));
            assert.equal(combinedLogs.includes('Ravi Kumar'), false);
            assert.equal(combinedLogs.includes('6304982511'), false);
            assert.equal(combinedLogs.includes('9701637711'), false);
            assert.equal(combinedLogs.includes('14.4'), false);
            assert.equal(combinedLogs.includes('79.9'), false);
        } finally {
            console.info = origInfo;
            console.warn = origWarn;
        }
    });

    await t.test('10. triggerEmergencySOS respects 5s cancellation flow when contacts exist, and opens setup when missing', async () => {
        const missingSetup = setupMockDOM({ hasGeo: true });
        const resultNoContact = await missingSetup.controller.triggerEmergencySOS();
        assert.equal(resultNoContact, false);
        assert.equal(missingSetup.elements.get('sos-setup-view').style.display, 'block');
        assert.equal(missingSetup.controller._hasActiveTimer(), false);
        assert.ok(missingSetup.spoken.some((s) => s.includes('No emergency contact saved')));

        let fetchCount = 0;
        const readySetup = setupMockDOM({
            hasGeo: true,
            fetchImpl: async () => {
                fetchCount++;
                return { ok: true, status: 200, json: async () => ({}) };
            }
        });
        readySetup.storage.set('argus_emergency_contact', JSON.stringify({
            name: 'Guardian',
            phone: '+916304982511'
        }));

        // Opens 5s countdown by default; canceling aborts with ZERO webhook calls
        const startedCountdown = await readySetup.controller.triggerEmergencySOS({ triggerMethod: 'manual' });
        assert.equal(startedCountdown, true);
        assert.equal(readySetup.controller._hasActiveTimer(), true);
        assert.equal(fetchCount, 0);
        readySetup.controller.cancelSOS(true);
        assert.equal(readySetup.controller._hasActiveTimer(), false);
        assert.equal(fetchCount, 0);
    });

    await t.test('11. Clearing secondary contact removes stale contact_2 from synced profile', () => {
        const { controller, elements, storage } = setupMockDOM();
        storage.set('argus_user_profile', JSON.stringify({
            displayName: 'Ravi',
            emergencyContacts: [
                { name: 'Primary', phone: '+916304982511' },
                { name: 'Backup', phone: '+919701637711' }
            ]
        }));
        elements.get('sos-input-name').value = 'Primary Updated';
        elements.get('sos-input-phone').value = '+916304982511';
        elements.get('sos-input-phone-2').value = '';

        assert.equal(controller.handleSaveContact(), true);
        controller.cancelSOS(false);

        const ctx = controller.getSOSEscalationContext();
        assert.equal(ctx.contact_1, '+916304982511');
        assert.equal(ctx.contact_2, '');

        const updatedProfile = JSON.parse(storage.get('argus_user_profile'));
        assert.equal(updatedProfile.emergencyContacts.length, 1);
    });

    await t.test('12. acquireDeviceLocation settles cleanly via hard timer if browser geolocation prompt hangs', async () => {
        const { controller, setNavigator, storage } = setupMockDOM({ hasGeo: false });
        storage.set('argus_last_known_location', JSON.stringify({ latitude: 17.4, longitude: 78.5, accuracy: 25 }));
        setNavigator({
            geolocation: {
                getCurrentPosition: () => { /* Simulate unanswered permission dialog */ }
            }
        });

        const res = await controller.acquireDeviceLocation(100);
        assert.equal(res.availability, 'cached');
        assert.equal(res.isCached, true);
        assert.equal(res.location.latitude, 17.4);
        assert.equal(res.location.longitude, 78.5);
    });

    await t.test('13. Shake detection requires sustained multi-peak high-G motion and uses shake trigger_method', async () => {
        let capturedTriggerMethod = null;
        const { controller, storage } = setupMockDOM({
            hasGeo: true,
            fetchImpl: async (_url, opts) => {
                capturedTriggerMethod = JSON.parse(opts.body).trigger_method;
                return { ok: true, status: 200, json: async () => ({ success: true }) };
            }
        });
        storage.set('argus_emergency_contact', JSON.stringify({
            name: 'Guardian',
            phone: '+916304982511'
        }));

        assert.equal(controller._handleDeviceMotion({ acceleration: { x: 2, y: 1, z: 3 } }, { nowMs: 1000 }), false);
        assert.equal(controller._handleDeviceMotion({ acceleration: { x: 25, y: 0, z: 0 } }, { nowMs: 1200 }), false);
        assert.equal(controller._handleDeviceMotion({ acceleration: { x: -24, y: 0, z: 0 } }, { nowMs: 1250 }), false);
        assert.equal(controller._handleDeviceMotion({ acceleration: { x: -25, y: 2, z: 0 } }, { nowMs: 1450 }), false);
        assert.equal(controller._hasActiveTimer(), false);

        // 3rd real shake peak starts SOS confirmation workflow with trigger_method='shake'
        assert.equal(controller._handleDeviceMotion({ acceleration: { x: 24, y: 5, z: 0 } }, { nowMs: 1700 }), true);
        assert.equal(controller._hasActiveTimer(), true);
        assert.equal(controller._getPendingContext().triggerMethod, 'shake');

        const ok = await controller.executeSOSDispatch();
        assert.equal(ok, true);
        assert.equal(capturedTriggerMethod, 'shake');
    });

    await t.test('14. Handles 404/401/403/400/429 without wasteful retries, distinguishes receipt vs delivery, and rejects invalid JSON', async () => {
        for (const statusCode of [400, 401, 403, 404, 429]) {
            let calls = 0;
            const { controller } = setupMockDOM({
                fetchImpl: async () => {
                    calls++;
                    return { ok: false, status: statusCode, text: async () => JSON.stringify({ message: `Err ${statusCode}` }) };
                }
            });
            const res = await controller.sendSOS('Ravi', null, null, '6304982511', '', {
                retryDelaysMs: [10, 20],
                sleepFn: async () => {}
            });
            assert.equal(res.ok, false);
            assert.equal(res.status, statusCode);
            assert.equal(calls, 1, `HTTP ${statusCode} must fail immediately without retry`);
        }

        // Invalid JSON response on HTTP 200 fails safely instead of pretending success
        const badJsonEnv = setupMockDOM({
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                text: async () => '{broken-json'
            })
        });
        const badJsonRes = await badJsonEnv.controller.sendSOS('Ravi', null, null, '6304982511', '');
        assert.equal(badJsonRes.ok, false);
        assert.ok(badJsonRes.error.includes('Invalid JSON'));

        // HTTP 202 vs explicit delivered=true + unavailable GPS status message
        const unavailableEnv = setupMockDOM({
            hasGeo: false,
            fetchImpl: async () => ({
                ok: true,
                status: 202,
                text: async () => JSON.stringify({ success: true, message: 'SOS event queued' })
            })
        });
        unavailableEnv.storage.set('argus_emergency_contact', JSON.stringify({ name: 'Contact', phone: '+916304982511' }));
        await unavailableEnv.controller.executeSOSDispatch();
        const badgeText = unavailableEnv.elements.get('sos-result-badge').children.map((c) => c.textContent).join(' ');
        assert.ok(badgeText.includes('SOS RECEIVED BY AUTOMATION'));
        assert.ok(badgeText.includes('Location unavailable; SOS request received by automation.'));

        // Explicit delivered=true sets delivered status
        const deliveredEnv = setupMockDOM({
            hasGeo: true,
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ success: true, delivered: true })
            })
        });
        const deliveredRes = await deliveredEnv.controller.sendSOS('Ravi', 14.4, 79.9, '6304982511', '');
        assert.equal(deliveredRes.ok, true);
        assert.equal(deliveredRes.deliveryState, 'delivered');

        // Duplicate event_id suppression after completion
        const dupRes = await deliveredEnv.controller.sendSOS({ eventId: deliveredRes.event_id, userName: 'Ravi', contact1: '6304982511' });
        assert.equal(dupRes.duplicateSuppressed, true);
        assert.equal(dupRes.attempts, 0);
    });

    await t.test('15. Safe Test Mode routes test_mode:true / test endpoint cleanly and /api/config exposes SOS_WEBHOOK_URL without secrets', async () => {
        let capturedUrl = '';
        let capturedBody = null;
        const { controller } = setupMockDOM({
            hasGeo: false,
            fetchImpl: async (url, opts) => {
                capturedUrl = url;
                capturedBody = JSON.parse(opts.body);
                return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, event_id: capturedBody.event_id }) };
            }
        });

        const ok = await controller.triggerSafeTestSOS({ immediate: true, useTestWebhookUrl: true });
        assert.equal(ok, true);
        assert.equal(capturedUrl, 'https://preampareesh.app.n8n.cloud/webhook-test/trigger-sos');
        assert.equal(capturedBody.test_mode, true);
        assert.equal(capturedBody.trigger_method, 'test');

        // Verify /api/config handler exposes public SOS_WEBHOOK_URL without leaking secrets
        const configHandler = require('../../backend/api/config.js');
        const prevUrl = process.env.SOS_WEBHOOK_URL;
        const prevGemini = process.env.GEMINI_API_KEY;
        process.env.SOS_WEBHOOK_URL = 'https://example.n8n.cloud/webhook/custom-sos';
        process.env.GEMINI_API_KEY = 'secret-must-never-leak';
        try {
            let statusCode = 0;
            let jsonBody = null;
            const mockReq = { method: 'GET', headers: { origin: 'http://localhost:3000' } };
            const mockRes = {
                setHeader: () => {},
                status: (s) => { statusCode = s; return mockRes; },
                json: (b) => { jsonBody = b; return mockRes; },
                end: () => {}
            };
            await configHandler(mockReq, mockRes);
            assert.equal(statusCode, 200);
            assert.equal(jsonBody.sosWebhookUrl, 'https://example.n8n.cloud/webhook/custom-sos');
            assert.equal(jsonBody.sosWebhookTestUrl, 'https://example.n8n.cloud/webhook-test/custom-sos');
            assert.equal(JSON.stringify(jsonBody).includes('secret-must-never-leak'), false);
        } finally {
            if (prevUrl === undefined) delete process.env.SOS_WEBHOOK_URL;
            else process.env.SOS_WEBHOOK_URL = prevUrl;
            if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
            else process.env.GEMINI_API_KEY = prevGemini;
        }
    });

    await t.test('16. Local HTTP server end-to-end POST test verifies real wire payload and JSON response handling', async () => {
        const http = require('node:http');
        const receivedPayloads = [];
        const server = http.createServer((req, res) => {
            if (req.method === 'POST' && req.url === '/webhook/trigger-sos') {
                let raw = '';
                req.on('data', (chunk) => { raw += chunk; });
                req.on('end', () => {
                    const parsed = JSON.parse(raw);
                    receivedPayloads.push({ headers: req.headers, body: parsed });
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        success: true,
                        event_id: parsed.event_id,
                        message: 'SOS event received'
                    }));
                });
                return;
            }
            res.writeHead(404);
            res.end();
        });

        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const port = server.address().port;
        try {
            const { controller } = setupMockDOM({ hasGeo: false, fetchImpl: nativeFetch });
            const localRes = await controller.sendSOS({
                userName: 'Prem',
                lat: 14.1466,
                lng: 79.8506,
                accuracy: 15,
                contact1: '63049 82511',
                contact2: '97016 37711',
                triggerMethod: 'voice',
                triggerPhrase: 'Hey Argus, help',
                testMode: true,
                webhookUrl: `http://127.0.0.1:${port}/webhook/trigger-sos`,
                retryDelaysMs: [],
                fetchImpl: nativeFetch
            });
            assert.equal(localRes.ok, true);
            assert.equal(localRes.status, 200);
            assert.equal(receivedPayloads.length, 1);
            assert.equal(receivedPayloads[0].headers['content-type'], 'application/json');
            assert.equal(receivedPayloads[0].body.trigger_method, 'voice');
            assert.equal(receivedPayloads[0].body.trigger_phrase, 'Hey Argus, help');
            assert.equal(receivedPayloads[0].body.test_mode, true);
            assert.equal(receivedPayloads[0].body.user_name, 'Prem');
            assert.equal(receivedPayloads[0].body.contact_1, '+916304982511');
            assert.equal(receivedPayloads[0].body.contact_2, '+919701637711');
            assert.equal(receivedPayloads[0].body.location, '14.1466,79.8506');
            assert.equal(receivedPayloads[0].body.user.name, 'Prem');
            assert.equal(receivedPayloads[0].body.emergency_contacts.primary, '+916304982511');
            assert.equal(receivedPayloads[0].body.emergency_contacts.secondary, '+919701637711');
            assert.equal(localRes.data.event_id, receivedPayloads[0].body.event_id);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });

    await t.test('17. Saving both contacts via SOS Setup or Safe Test reads & forwards both contact_1 and contact_2 cleanly to n8n', async () => {
        const sentBodies = [];
        const { controller, elements, storage } = setupMockDOM({
            hasGeo: true,
            fetchImpl: async (_url, opts) => {
                sentBodies.push(JSON.parse(opts.body));
                return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
            }
        });

        // Open setup form, type BOTH contacts, and click Safe Test POST directly
        controller.openContactSetupModal(false);
        elements.get('sos-input-name').value = 'Family Contact';
        elements.get('sos-input-phone').value = '+91 63049 82511';
        elements.get('sos-input-phone-2').value = '97016 37711';
        elements.get('sos-input-test-mode').checked = false;

        const testOk = await controller.triggerSafeTestSOS({ immediate: true });
        assert.equal(testOk, true);
        assert.equal(sentBodies.length, 1);
        assert.equal(sentBodies[0].contact_1, '+916304982511');
        assert.equal(sentBodies[0].contact_2, '+919701637711');
        assert.equal(sentBodies[0].location, '14.4,79.9');

        // Re-verify Save Emergency Contact stores both and triggers live (test_mode=false) when checkbox unchecked
        elements.get('sos-input-test-mode').checked = false;
        assert.equal(controller.handleSaveContact(), true);
        controller.cancelSOS(false);
        const savedCtx = controller.getSOSEscalationContext();
        assert.equal(savedCtx.contact_1, '+916304982511');
        assert.equal(savedCtx.contact_2, '+919701637711');
        assert.equal(savedCtx.isTestMode, false);

        // Even if profile is updated later with newer timestamp, newer profile contacts win
        storage.set('argus_user_profile', JSON.stringify({
            displayName: 'Prem',
            updatedAt: new Date(Date.now() + 60000).toISOString(),
            emergencyContacts: [
                { name: 'Mom', phone: '+919876543210', isTestMode: false },
                { name: 'Dad', phone: '+919123456780', isTestMode: false }
            ]
        }));
        const okLive = await controller.triggerEmergencySOS({ immediate: true });
        assert.equal(okLive, true);
        assert.equal(sentBodies.length, 2);
        assert.equal(sentBodies[1].user_name, 'Prem');
        assert.equal(sentBodies[1].contact_1, '+919876543210');
        assert.equal(sentBodies[1].contact_2, '+919123456780');
        assert.equal(sentBodies[1].test_mode, false);
    });

    await t.test('18. Never drops startup survey contacts on sparse holes, name-only slots, or same-ms storage timestamps', async () => {
        const sentBodies = [];
        const { controller, storage } = setupMockDOM({
            hasGeo: true,
            fetchImpl: async (_url, opts) => {
                sentBodies.push(JSON.parse(opts.body));
                return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
            }
        });

        // Case A: Sparse array [null, contact] from older profile state
        const nowMs = Date.now();
        storage.set('argus_user_profile', JSON.stringify({
            displayName: 'Ravi',
            updatedAt: new Date(nowMs).toISOString(),
            emergencyContacts: [
                null,
                { name: 'Second Only', phone: '97016 37711', isTestMode: false }
            ]
        }));
        const sparseCtx = controller.getSOSEscalationContext();
        assert.equal(sparseCtx.contact_1, '+919701637711');
        assert.equal(sparseCtx.contact_2, '');

        // Case B: Contact 1 has name only without phone while Contact 2 has valid phone
        storage.set('argus_user_profile', JSON.stringify({
            displayName: 'Ravi',
            updatedAt: new Date(nowMs + 1000).toISOString(),
            emergencyContacts: [
                { name: 'Incomplete', phone: '', isTestMode: false },
                { name: 'Guardian Two', phone: '63049 82511', isTestMode: false }
            ]
        }));
        const savedC = controller.getSavedEmergencyContact();
        assert.ok(savedC, 'Saved contact must resolve to valid phone entry');
        assert.equal(savedC.phone, '+916304982511');

        // Case C: Exact same millisecond updatedAt across argus_user_profile and argus_emergency_contact prefers complete profile contacts
        const sameIso = new Date(nowMs + 2000).toISOString();
        const sameMs = Date.parse(sameIso);
        storage.set('argus_emergency_contact', JSON.stringify({
            name: 'Old Single',
            phone: '+916304982511',
            phone2: '',
            updatedAt: sameMs
        }));
        storage.set('argus_user_profile', JSON.stringify({
            displayName: 'Ravi',
            updatedAt: sameIso,
            emergencyContacts: [
                { name: 'C1', phone: '63049 82511', isTestMode: false },
                { name: 'C2', phone: '97016 37711', isTestMode: false }
            ]
        }));

        const okVoice = await controller.triggerEmergencySOS({
            triggerMethod: 'voice',
            triggerPhrase: 'Hey Argus, help',
            immediate: true
        });
        assert.equal(okVoice, true);
        assert.equal(sentBodies.length, 1);
        assert.equal(sentBodies[0].user_name, 'Ravi');
        assert.equal(sentBodies[0].contact_1, '+916304982511');
        assert.equal(sentBodies[0].contact_2, '+919701637711');
        assert.equal(sentBodies[0].test_mode, false);
        assert.equal(sentBodies[0].location, '14.4,79.9');
    });
});
