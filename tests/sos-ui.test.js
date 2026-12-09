const assert = require('node:assert/strict');
const test = require('node:test');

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

    await t.test('3. Dispatches to n8n webhook, speaks confirmation, and escapes untrusted HTML via textContent', async () => {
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

        const ok = await controller.executeSOSDispatch();
        assert.equal(ok, true);
        const badge = elements.get('sos-result-badge');
        assert.equal(badge.className, 'sos-status-alert sos-alert-success');
        assert.ok(badge.children.some((n) => n.nodeType === 3 && n.textContent === 'SOS sent. Alerting your emergency contacts.'));
        // Verify detail element stored untrusted payload literally via textContent rather than parsing HTML
        assert.ok(badge.children.some((n) => n.textContent === xssPayload));
        assert.equal(badge.children.some((n) => n.id === 'img'), false);
        assert.ok(spoken.some((s) => s.includes('SOS sent. Alerting your emergency contacts.')));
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
            isTestMode: true
        }));

        const firstPromise = controller.executeSOSDispatch();
        const secondResult = await controller.executeSOSDispatch();
        assert.equal(secondResult, false);
        assert.equal(fetchCount, 1);

        resolveFetch({ ok: true, status: 200, json: async () => ({ success: true }) });
        await firstPromise;
    });

    await t.test('5. sendSOS posts exact case-sensitive JSON body to n8n webhook and normalizes phone numbers to E.164', async () => {
        let capturedRequest = null;
        const { controller } = setupMockDOM({
            fetchImpl: async (url, opts) => {
                capturedRequest = { url, opts };
                return { ok: true, status: 200, json: async () => ({ status: 'started' }) };
            }
        });

        assert.equal(controller.normalizePhoneE164('63049 82511'), '+916304982511');
        assert.equal(controller.normalizePhoneE164('097016-37711'), '+919701637711');
        assert.equal(controller.normalizePhoneE164('+1 (415) 555-0199'), '+14155550199');

        const result = await controller.sendSOS('Ravi', 14.1466, 79.8506, '63049 82511', '09701637711');
        assert.equal(result.ok, true);
        assert.equal(result.status, 200);
        assert.equal(capturedRequest.url, 'https://preampareesh.app.n8n.cloud/webhook/trigger-sos');
        assert.equal(capturedRequest.opts.method, 'POST');
        assert.equal(capturedRequest.opts.headers['Content-Type'], 'application/json');

        const parsedBody = JSON.parse(capturedRequest.opts.body);
        assert.deepEqual(Object.keys(parsedBody), ['user_name', 'location', 'contact_1', 'contact_2']);
        assert.deepEqual(parsedBody, {
            user_name: 'Ravi',
            location: '14.1466,79.8506',
            contact_1: '+916304982511',
            contact_2: '+919701637711'
        });
    });

    await t.test('6. Uses live GPS and falls back to last known location (never empty location)', async () => {
        // Live GPS succeeds and caches last known location
        const firstRun = setupMockDOM({ hasGeo: true });
        const liveLoc = await firstRun.controller.acquireDeviceLocation(1000);
        assert.equal(liveLoc.location.latitude, 14.4);
        assert.equal(liveLoc.location.longitude, 79.9);
        assert.equal(firstRun.controller.formatLocationString(liveLoc.location.latitude, liveLoc.location.longitude), '14.4,79.9');

        const savedRaw = firstRun.storage.get('argus_last_known_location');
        assert.ok(savedRaw);

        // Live GPS unavailable on both high-accuracy and cached-OS attempts -> falls back to cached storage
        const { controller, storage, setNavigator } = setupMockDOM({ hasGeo: false });
        storage.set('argus_last_known_location', savedRaw);
        setNavigator({
            geolocation: {
                getCurrentPosition: (_ok, errCb) => errCb({ message: 'Position unavailable' })
            }
        });
        const fallbackLoc = await controller.acquireDeviceLocation(500);
        assert.equal(fallbackLoc.isCached, true);
        assert.equal(fallbackLoc.location.latitude, 14.4);
        assert.equal(fallbackLoc.location.longitude, 79.9);
        assert.equal(controller.formatLocationString(null, null), '14.4,79.9');

        // When neither live GPS nor cached location exists, location is still non-empty and spaceless
        storage.delete('argus_last_known_location');
        assert.equal(controller.formatLocationString('', ''), '0,0');
    });

    await t.test('7. Retries up to 3 times with 2s/4s/8s backoff, enforces 10s timeout, and shows Retry SOS button on failure', async () => {
        assert.equal(setupMockDOM().controller.SOS_REQUEST_TIMEOUT_MS, 10000);

        const sleepCalls = [];
        let attempts = 0;
        const { controller, elements, storage, spoken } = setupMockDOM({
            hasGeo: true,
            fetchImpl: async (_url, opts) => {
                attempts++;
                assert.ok(opts.signal);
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

        const retryBtn = elements.get('btn-sos-retry');
        assert.equal(retryBtn.style.display, 'inline-flex');
        assert.equal(elements.get('sos-result-badge').className, 'sos-status-alert sos-alert-danger');
        assert.ok(spoken.some((s) => s.includes('Retry SOS')));

        // Retry button recovers cleanly on HTTP 200
        let retryAttempted = 0;
        const recoveredOk = await controller.retrySOS({
            fetchImpl: async () => {
                retryAttempted++;
                return { ok: true, status: 200, json: async () => ({ success: true }) };
            },
            sleepFn: async () => {}
        });
        assert.equal(recoveredOk, true);
        assert.equal(retryAttempted, 1);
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
        assert.equal(timedOutResult.error, 'Request timed out (10s)');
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

        const firstSend = await controller.triggerEmergencySOS();
        assert.equal(firstSend, true);
        assert.equal(fetchCount, 1);
        assert.equal(controller.isSOSInCooldown(), true);
        assert.ok(controller.getSOSCooldownRemainingMs() > 0);

        // Second SOS press within 60 seconds is ignored without sending another request
        const secondSend = await controller.triggerEmergencySOS();
        assert.equal(secondSend, false);
        assert.equal(fetchCount, 1);
        assert.ok(elements.get('sos-result-badge').children.some((n) => n.textContent === '✓ SOS ALREADY SENT'));
        assert.equal(controller.getSOSCooldownRemainingMs(Date.now() + 61000), 0);

        // Persisted cooldown timestamp from 5s ago blocks even across fresh reload; >60s ago clears cleanly
        controller._resetCooldownForTests();
        storage.set('argus_sos_last_sent_at', String(Date.now() - 5000));
        assert.equal(controller.isSOSInCooldown(), true);
        storage.set('argus_sos_last_sent_at', String(Date.now() - 61000));
        assert.equal(controller.isSOSInCooldown(), false);
        const thirdSend = await controller.triggerEmergencySOS();
        assert.equal(thirdSend, true);
        assert.equal(fetchCount, 2);
    });

    await t.test('9. Reads user_name, contact_1, contact_2 from saved profile and never logs sensitive info', async () => {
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

            // Save solely via argus_user_profile (no legacy argus_emergency_contact key)
            storage.set('argus_user_profile', JSON.stringify({
                displayName: 'Ravi Kumar',
                emergencyContacts: [
                    { name: 'Primary', phone: '63049 82511', isTestMode: true },
                    { name: 'Backup', phone: '97016-37711', isTestMode: true }
                ]
            }));

            const sent = await controller.triggerEmergencySOS();
            assert.equal(sent, true);
            assert.deepEqual(postedBody, {
                user_name: 'Ravi Kumar',
                location: '14.4,79.9',
                contact_1: '+916304982511',
                contact_2: '+919701637711'
            });

            const combinedLogs = loggedMessages.join('\n');
            assert.ok(combinedLogs.includes('https://preampareesh.app.n8n.cloud/webhook/trigger-sos'));
            assert.ok(combinedLogs.includes('200'));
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

    await t.test('10. triggerEmergencySOS dispatches immediately without 5s countdown when contacts exist, and opens setup otherwise', async () => {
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
        const dispatched = await readySetup.controller.triggerEmergencySOS();
        assert.equal(dispatched, true);
        assert.equal(fetchCount, 1);
        assert.equal(readySetup.controller._hasActiveTimer(), false);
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
        assert.equal(res.isCached, true);
        assert.equal(res.location.latitude, 17.4);
        assert.equal(res.location.longitude, 78.5);
    });

    await t.test('13. Shake detection requires sustained multi-peak high-G motion and ignores single bumps', async () => {
        let fetchCount = 0;
        const { controller, storage } = setupMockDOM({
            hasGeo: true,
            fetchImpl: async () => {
                fetchCount++;
                return { ok: true, status: 200, json: async () => ({}) };
            }
        });
        storage.set('argus_emergency_contact', JSON.stringify({
            name: 'Guardian',
            phone: '+916304982511'
        }));

        // Mild motion and single bump should not trigger SOS
        assert.equal(controller._handleDeviceMotion({ acceleration: { x: 2, y: 1, z: 3 } }, { nowMs: 1000 }), false);
        assert.equal(controller._handleDeviceMotion({ acceleration: { x: 25, y: 0, z: 0 } }, { nowMs: 1200 }), false);
        // Sub-120ms debounce duplicate should not double-count
        assert.equal(controller._handleDeviceMotion({ acceleration: { x: -24, y: 0, z: 0 } }, { nowMs: 1250 }), false);
        // Second real shake peak -> still needs 3rd peak
        assert.equal(controller._handleDeviceMotion({ acceleration: { x: -25, y: 2, z: 0 } }, { nowMs: 1450 }), false);
        assert.equal(fetchCount, 0);

        // Third real shake peak -> triggers SOS dispatch
        assert.equal(controller._handleDeviceMotion({ acceleration: { x: 24, y: 5, z: 0 } }, { nowMs: 1700 }), true);
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(fetchCount, 1);
    });
});
