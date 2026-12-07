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
        'sos-mode-pill', 'sos-countdown-number', 'sos-countdown-sec',
        'sos-result-badge', 'sos-location-info'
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
    global.navigator = hasGeo
        ? { geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 14.4, longitude: 79.9, accuracy: 10 } }) } }
        : {};
    global.fetch = fetchImpl || (async () => ({
        ok: true,
        json: async () => ({ success: true, isTestMode: true, message: 'OK', recipient: '+919876543210' })
    }));

    delete require.cache[require.resolve('../assets/js/sos-controller.js')];
    const controller = require('../assets/js/sos-controller.js');
    return { controller, elements, storage, spoken };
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

    await t.test('3. Dispatches Test Mode safely and escapes untrusted HTML via textContent', async () => {
        const xssPayload = '<img src=x onerror=alert(1)>';
        const { controller, elements, storage } = setupMockDOM({
            hasGeo: true,
            fetchImpl: async () => ({
                ok: true,
                json: async () => ({
                    success: true,
                    isTestMode: true,
                    message: xssPayload,
                    recipient: '+919876543210'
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
        // Verify text node stored payload literally rather than parsing as HTML element
        assert.ok(badge.children.some((n) => n.nodeType === 3 && n.textContent === xssPayload));
        assert.equal(badge.children.some((n) => n.id === 'img'), false);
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

        resolveFetch({ ok: true, json: async () => ({ success: true, isTestMode: true, message: 'Done', recipient: '+919876543210' }) });
        await firstPromise;
    });
});
