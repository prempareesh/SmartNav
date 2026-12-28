/**
 * Emergency SOS Modal & Centralized n8n Webhook Service for SmartNav / Argus.AI
 * Supports manual, voice, shake, and safe-test triggers through one central POST dispatch pipeline
 * with unique event_id idempotency, explicit 5s confirmation/cancellation, honest GPS/unavailable location,
 * 10s AbortController timeout, safe non-4xx retry backoff, CORS-compliant response parsing, and 60s cooldown.
 */
(function (root) {
    'use strict';

    const DEFAULT_SOS_WEBHOOK_URL = 'https://preampareesh.app.n8n.cloud/webhook/trigger-sos';
    const N8N_SOS_WEBHOOK_URL = DEFAULT_SOS_WEBHOOK_URL;
    const SOS_REQUEST_TIMEOUT_MS = 10000;
    const SOS_RETRY_BACKOFF_MS = [2000, 4000, 8000];
    const SOS_COOLDOWN_MS = 60000;
    const LAST_KNOWN_LOCATION_KEY = 'argus_last_known_location';
    const LAST_SOS_SENT_KEY = 'argus_sos_last_sent_at';

    let sosCountdownTimer = null;
    let sosCountdownRemaining = 5;
    let isSOSDispatching = false;
    let lastSuccessfulSOSTimestamp = 0;
    let shakeTimestamps = [];
    let lastShakePeakAt = 0;
    let isShakeListenerBound = false;
    let activePendingContext = null;
    let cachedPublicConfig = null;
    let configLoadPromise = null;
    const completedEventIds = new Set();

    const SOS_PROMPTS = {
        en: {
            no_contact: 'No emergency contact saved. Please add an emergency contact first.',
            countdown: (name) => `Emergency SOS initiated. Alerting ${name} in 5 seconds. Press Escape or tap Cancel to abort.`,
            countdown_test: (name) => `Safe Test SOS initiated for ${name} in 5 seconds. Press Escape or tap Cancel to abort.`,
            cancelled: 'Emergency SOS cancelled.',
            dispatching: 'Triggering emergency SOS. Sending request to emergency automation.',
            dispatching_test: 'Sending Safe Test SOS event to emergency automation.',
            received: 'SOS request received by automation.',
            received_no_loc: 'Location unavailable; SOS request received by automation.',
            delivered: 'Emergency notification delivered.',
            delivered_no_loc: 'Location unavailable; emergency notification delivered.',
            test_received: 'Safe test SOS event received by automation.',
            failed: 'Emergency SOS request failed. Press Retry SOS or dial 112 immediately.',
            network_err: 'Network or CORS error sending emergency SOS. Press Retry SOS or dial 112 if in danger.'
        },
        te: {
            no_contact: 'ఎమర్జెన్సీ కాంటాక్ట్ సేవ్ చేయలేదు. దయచేసి ముందుగా కాంటాక్ట్ జోడించండి.',
            countdown: (name) => `ఎమర్జెన్సీ ఎస్ఓఎస్ ప్రారంభమైంది. 5 సెకన్లలో ${name} కు అలర్ట్ పంపబడుతుంది. రద్దు చేయడానికి ఎస్కేప్ లేదా క్యాన్సిల్ నొక్కండి.`,
            countdown_test: (name) => `${name} కోసం సేఫ్ టెస్ట్ ఎస్ఓఎస్ 5 సెకన్లలో పంపబడుతుంది. రద్దు చేయడానికి క్యాన్సిల్ నొక్కండి.`,
            cancelled: 'ఎమర్జెన్సీ ఎస్ఓఎస్ రద్దు చేయబడింది.',
            dispatching: 'ఎమర్జెన్సీ ఎస్ఓఎస్ పంపుతున్నాము.',
            dispatching_test: 'సేఫ్ టెస్ట్ ఎస్ఓఎస్ పంపుతున్నాము.',
            received: 'ఎస్ఓఎస్ అభ్యర్థన ఆటోమేషన్‌కు అందింది.',
            received_no_loc: 'లొకేషన్ అందుబాటులో లేదు; ఎస్ఓఎస్ అభ్యర్థన ఆటోమేషన్‌కు అందింది.',
            delivered: 'ఎమర్జెన్సీ నోటిఫికేషన్ పంపబడింది.',
            delivered_no_loc: 'లొకేషన్ అందుబాటులో లేదు; ఎమర్జెన్సీ నోటిఫికేషన్ పంపబడింది.',
            test_received: 'సేఫ్ టెస్ట్ ఎస్ఓఎస్ ఆటోమేషన్‌కు అందింది.',
            failed: 'ఎస్ఓఎస్ పంపడం విఫలమైంది. దయచేసి రీట్రై ఎస్ఓఎస్ నొక్కండి లేదా 112 కు కాల్ చేయండి.',
            network_err: 'నెట్‌వర్క్ లోపం వచ్చింది. రీట్రై నొక్కండి లేదా 112 కు కాల్ చేయండి.'
        },
        hi: {
            no_contact: 'कोई आपातकालीन संपर्क सहेजा नहीं गया है। कृपया पहले एक संपर्क जोड़ें।',
            countdown: (name) => `इमरजेंसी एसओएस शुरू हो गया है। 5 सेकंड में ${name} को अलर्ट भेजा जाएगा। रद्द करने के लिए कैंसिल या एस्केप दबाएं।`,
            countdown_test: (name) => `${name} के लिए सेफ टेस्ट एसओएस 5 सेकंड में भेजा जाएगा। रद्द करने के लिए कैंसिल दबाएं।`,
            cancelled: 'इमरजेंसी एसओएस रद्द कर दिया गया है।',
            dispatching: 'इमरजेंसी एसओएस भेजा जा रहा है।',
            dispatching_test: 'सेफ टेस्ट एसओएस इवेंट भेजा जा रहा है।',
            received: 'एसओएस अनुरोध ऑटोमेशन को प्राप्त हो गया है।',
            received_no_loc: 'लोकेशन उपलब्ध नहीं है; एसओएस अनुरोध ऑटोमेशन को भेज दिया गया है।',
            delivered: 'आपातकालीन सूचना सफलतापूर्वक भेज दी गई है।',
            delivered_no_loc: 'लोकेशन उपलब्ध नहीं है; आपातकालीन सूचना भेज दी गई है।',
            test_received: 'सेफ टेस्ट एसओएस इवेंट ऑटोमेशन को प्राप्त हो गया है।',
            failed: 'एसओएस भेजने में विफल रहा। कृपया रीट्राई एसओएस दबाएं या तुरंत 112 पर कॉल करें।',
            network_err: 'नेटवर्क त्रुटि हुई। रीट्राई एसओएस दबाएं या खतरे में होने पर 112 पर कॉल करें।'
        }
    };

    function getEl(id) {
        return typeof document !== 'undefined' ? document.getElementById(id) : null;
    }

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function safeStorageGet(key) {
        try {
            return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
        } catch (e) {
            return null;
        }
    }

    function safeStorageSet(key, value) {
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(key, String(value));
            }
        } catch (e) {}
    }

    function getActiveLanguage() {
        try {
            if (root && root.ArgusShared && typeof root.ArgusShared.getLanguage === 'function') {
                const lang = root.ArgusShared.getLanguage();
                if (lang === 'te' || lang === 'hi' || lang === 'en') return lang;
            }
            const stored = safeStorageGet('argus_language_preference');
            if (stored === 'te' || stored === 'hi' || stored === 'en') return stored;
        } catch (e) {}
        return 'en';
    }

    function getPromptText(key, langOverride = null, ...args) {
        const lang = (langOverride === 'te' || langOverride === 'hi' || langOverride === 'en')
            ? langOverride
            : getActiveLanguage();
        const table = SOS_PROMPTS[lang] || SOS_PROMPTS.en;
        const entry = table[key] || SOS_PROMPTS.en[key] || '';
        return typeof entry === 'function' ? entry(...args) : entry;
    }

    function generateEventId() {
        try {
            if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
                return `sos_${crypto.randomUUID()}`;
            }
        } catch (e) {}
        const rand = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
        return `sos_${Date.now()}_${rand}`;
    }

    function deriveTestWebhookUrl(prodUrl) {
        const base = String(prodUrl || DEFAULT_SOS_WEBHOOK_URL).trim();
        if (base.includes('/webhook/')) {
            return base.replace('/webhook/', '/webhook-test/');
        }
        return base;
    }

    async function loadPublicSOSConfig() {
        if (cachedPublicConfig) return cachedPublicConfig;
        if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
            return null;
        }
        if (typeof window.location === 'undefined' || !window.location.origin || window.location.protocol === 'file:') {
            return null;
        }
        if (configLoadPromise) return configLoadPromise;

        configLoadPromise = (async () => {
            const AbortCtor = (typeof AbortController !== 'undefined') ? AbortController : root.AbortController;
            const ctrl = AbortCtor ? new AbortCtor() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), 1200) : null;
            if (timer && typeof timer.unref === 'function') timer.unref();
            try {
                const resp = await window.fetch('/api/config', {
                    method: 'GET',
                    signal: ctrl ? ctrl.signal : undefined
                });
                if (resp && resp.ok && typeof resp.json === 'function') {
                    const data = await resp.json().catch(() => null);
                    if (data && data.success && typeof data.sosWebhookUrl === 'string' && data.sosWebhookUrl.trim()) {
                        cachedPublicConfig = {
                            sosWebhookUrl: data.sosWebhookUrl.trim(),
                            sosWebhookTestUrl: typeof data.sosWebhookTestUrl === 'string' && data.sosWebhookTestUrl.trim()
                                ? data.sosWebhookTestUrl.trim()
                                : deriveTestWebhookUrl(data.sosWebhookUrl.trim())
                        };
                        return cachedPublicConfig;
                    }
                }
            } catch (e) {
            } finally {
                if (timer) clearTimeout(timer);
            }
            return null;
        })();

        return configLoadPromise;
    }

    function resolveWebhookUrl(options = {}) {
        if (options && typeof options.webhookUrl === 'string' && options.webhookUrl.trim()) {
            return options.webhookUrl.trim();
        }
        const useTestEndpoint = Boolean(options && options.useTestWebhookUrl);
        if (typeof root !== 'undefined') {
            if (useTestEndpoint && typeof root.SOS_WEBHOOK_TEST_URL === 'string' && root.SOS_WEBHOOK_TEST_URL.trim()) {
                return root.SOS_WEBHOOK_TEST_URL.trim();
            }
            if (typeof root.SOS_WEBHOOK_URL === 'string' && root.SOS_WEBHOOK_URL.trim()) {
                const configured = root.SOS_WEBHOOK_URL.trim();
                return useTestEndpoint ? deriveTestWebhookUrl(configured) : configured;
            }
            if (root.ARGUS_SOS_CONFIG && typeof root.ARGUS_SOS_CONFIG.sosWebhookUrl === 'string') {
                const cfgUrl = root.ARGUS_SOS_CONFIG.sosWebhookUrl.trim();
                if (cfgUrl) {
                    return useTestEndpoint
                        ? (root.ARGUS_SOS_CONFIG.sosWebhookTestUrl || deriveTestWebhookUrl(cfgUrl))
                        : cfgUrl;
                }
            }
        }
        if (cachedPublicConfig && cachedPublicConfig.sosWebhookUrl) {
            return useTestEndpoint
                ? (cachedPublicConfig.sosWebhookTestUrl || deriveTestWebhookUrl(cachedPublicConfig.sosWebhookUrl))
                : cachedPublicConfig.sosWebhookUrl;
        }
        return useTestEndpoint ? deriveTestWebhookUrl(DEFAULT_SOS_WEBHOOK_URL) : DEFAULT_SOS_WEBHOOK_URL;
    }

    /**
     * Normalizes phone inputs into strict E.164 format (+countrycode + digits only).
     * Example: "63049 82511" -> "+916304982511"
     */
    function normalizePhoneE164(rawPhone, defaultCountryCode = '+91') {
        if (typeof rawPhone !== 'string' && typeof rawPhone !== 'number') return '';
        const cleaned = String(rawPhone).trim();
        if (!cleaned) return '';

        const hasLeadingPlus = cleaned.startsWith('+');
        let digits = cleaned.replace(/\D/g, '');
        if (!digits) return '';

        if (hasLeadingPlus) {
            return /^\+[1-9]\d{7,14}$/.test(`+${digits}`) ? `+${digits}` : '';
        }

        if (digits.startsWith('00') && digits.length > 10) {
            digits = digits.slice(2);
            return /^\+[1-9]\d{7,14}$/.test(`+${digits}`) ? `+${digits}` : '';
        }

        // Domestic trunk 0 prefix + 10 digits (e.g. 06304982511 -> +916304982511)
        if (digits.length === 11 && digits.startsWith('0')) {
            digits = digits.slice(1);
        }

        // Standard 10-digit national number -> default +91 country code
        if (digits.length === 10) {
            const cc = String(defaultCountryCode || '+91').replace(/\D/g, '') || '91';
            return `+${cc}${digits}`;
        }

        const candidate = `+${digits}`;
        return /^\+[1-9]\d{7,14}$/.test(candidate) ? candidate : '';
    }

    function saveLastKnownLocation(lat, lng, accuracy = null) {
        const latNum = Number(lat);
        const lngNum = Number(lng);
        if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return false;
        safeStorageSet(LAST_KNOWN_LOCATION_KEY, JSON.stringify({
            latitude: latNum,
            longitude: lngNum,
            accuracy: Number.isFinite(Number(accuracy)) ? Number(accuracy) : null,
            timestamp: Date.now()
        }));
        return true;
    }

    function getLastKnownLocation() {
        try {
            const raw = safeStorageGet(LAST_KNOWN_LOCATION_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && Number.isFinite(Number(parsed.latitude)) && Number.isFinite(Number(parsed.longitude))) {
                return {
                    latitude: Number(parsed.latitude),
                    longitude: Number(parsed.longitude),
                    accuracy: parsed.accuracy != null ? Number(parsed.accuracy) : null,
                    timestamp: parsed.timestamp || null
                };
            }
            return null;
        } catch (e) {
            return null;
        }
    }

    /**
     * Resolves structured location object honestly without fabricating 0,0 when GPS failed.
     */
    function buildLocationPayload(lat, lng, accuracy = null, availabilityHint = null) {
        const hasValidPair =
            lat !== null && lat !== undefined && String(lat).trim() !== '' &&
            lng !== null && lng !== undefined && String(lng).trim() !== '' &&
            Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));

        if (hasValidPair && availabilityHint !== 'unavailable') {
            const latNum = Number(lat);
            const lngNum = Number(lng);
            const accNum = (accuracy !== null && accuracy !== undefined && Number.isFinite(Number(accuracy)))
                ? Math.round(Number(accuracy))
                : null;
            if (availabilityHint !== 'cached') {
                saveLastKnownLocation(latNum, lngNum, accNum);
            }
            return {
                latitude: latNum,
                longitude: lngNum,
                accuracy_meters: accNum,
                maps_url: `https://maps.google.com/?q=${latNum},${lngNum}`,
                availability: availabilityHint === 'cached' ? 'cached' : 'live'
            };
        }

        const cached = getLastKnownLocation();
        if (cached) {
            return {
                latitude: cached.latitude,
                longitude: cached.longitude,
                accuracy_meters: cached.accuracy != null ? Math.round(Number(cached.accuracy)) : null,
                maps_url: `https://maps.google.com/?q=${cached.latitude},${cached.longitude}`,
                availability: 'cached'
            };
        }

        return {
            latitude: null,
            longitude: null,
            accuracy_meters: null,
            maps_url: null,
            availability: 'unavailable'
        };
    }

    function formatLocationString(lat, lng) {
        const loc = buildLocationPayload(lat, lng);
        if (loc.availability === 'unavailable' || loc.latitude === null || loc.longitude === null) {
            return 'unavailable';
        }
        return `${loc.latitude},${loc.longitude}`;
    }

    function renderSOSBadge(badge, toneClass, title, message, detail) {
        if (!badge || typeof document === 'undefined') return;
        badge.className = `sos-status-alert ${toneClass}`;
        while (badge.firstChild) {
            badge.removeChild(badge.firstChild);
        }

        const strongEl = document.createElement('strong');
        strongEl.textContent = title;
        badge.appendChild(strongEl);
        badge.appendChild(document.createElement('br'));
        badge.appendChild(document.createTextNode(message || ''));

        if (detail) {
            badge.appendChild(document.createElement('br'));
            const smallEl = document.createElement('small');
            smallEl.textContent = detail;
            badge.appendChild(smallEl);
        }
    }

    function speakSOS(text, langOverride = null) {
        const clean = String(text || '').replace(/[*#_~`]/g, '').trim();
        if (!clean) return;
        if (root && root.ArgusShared && typeof root.ArgusShared.speak === 'function') {
            try {
                root.ArgusShared.speak(clean, { lang: langOverride || getActiveLanguage(), interrupt: true });
                return;
            } catch (e) {}
        }
        if (typeof window === 'undefined' || !window.speechSynthesis) return;
        try {
            window.speechSynthesis.cancel();
            const UtteranceCtor = window.SpeechSynthesisUtterance || root.SpeechSynthesisUtterance;
            if (!UtteranceCtor) return;
            const utterance = new UtteranceCtor(clean);
            const activeLang = langOverride || getActiveLanguage();
            utterance.lang = activeLang === 'te' ? 'te-IN' : (activeLang === 'hi' ? 'hi-IN' : 'en-IN');
            utterance.rate = 1.02;
            window.speechSynthesis.speak(utterance);
        } catch (e) {}
    }

    function getSavedUserProfile() {
        try {
            const raw = safeStorageGet('argus_user_profile');
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch (e) {
            return null;
        }
    }

    function _resolveStoredEscalationData() {
        const profile = getSavedUserProfile();
        const rawProfileContacts = (profile && Array.isArray(profile.emergencyContacts))
            ? profile.emergencyContacts
            : [];
        const validProfileContacts = rawProfileContacts
            .filter((item) => item && typeof item === 'object')
            .map((item, idx) => ({
                name: (typeof item.name === 'string' && item.name.trim()) ? item.name.trim() : `Emergency Contact ${idx + 1}`,
                phone: normalizePhoneE164(item.phone),
                relation: (typeof item.relation === 'string' && item.relation.trim()) ? item.relation.trim() : 'Emergency Contact',
                isTestMode: Boolean(item.isTestMode)
            }))
            .filter((item) => Boolean(item.phone));

        let legacyContact = null;
        try {
            const raw = safeStorageGet('argus_emergency_contact');
            if (raw) legacyContact = JSON.parse(raw);
        } catch (e) {}

        const legacyPhone1 = normalizePhoneE164(legacyContact && (legacyContact.phone || legacyContact.contact1 || ''));
        const legacyPhone2 = normalizePhoneE164(legacyContact && (legacyContact.phone2 || legacyContact.contact2 || ''));
        const legacyPhones = [legacyPhone1, legacyPhone2].filter((p, idx, arr) => Boolean(p) && arr.indexOf(p) === idx);

        const legacyTs = Number(legacyContact && legacyContact.updatedAt) || 0;
        const profileTs = (profile && profile.updatedAt) ? (Date.parse(profile.updatedAt) || 0) : 0;
        const preferProfile = validProfileContacts.length > 0 && (profileTs >= legacyTs || legacyPhones.length === 0);

        const userName = (profile && typeof profile.displayName === 'string' && profile.displayName.trim())
            ? profile.displayName.trim()
            : null;

        let contact1 = '';
        let contact2 = '';
        let contactName = 'Emergency Contact';
        let relation = 'Emergency Contact';
        let isTestMode = false;

        if (preferProfile) {
            contact1 = validProfileContacts[0].phone;
            contact2 = (validProfileContacts[1] && validProfileContacts[1].phone) || '';
            if (!contact2 && !legacyTs && legacyPhones.length > 0) {
                contact2 = legacyPhones.find((p) => p !== contact1) || '';
            }
            contactName = validProfileContacts[0].name || (legacyContact && legacyContact.name) || 'Emergency Contact 1';
            relation = validProfileContacts[0].relation || (legacyContact && legacyContact.relation) || 'Emergency Contact';
            isTestMode = Boolean(validProfileContacts[0].isTestMode);
        } else if (legacyPhones.length > 0) {
            contact1 = legacyPhones[0];
            contact2 = legacyPhones[1] || '';
            if (!contact2 && !legacyTs && validProfileContacts.length > 0) {
                const extra = validProfileContacts.find((c) => c.phone !== contact1);
                if (extra) contact2 = extra.phone;
            }
            contactName = (legacyContact && legacyContact.name) || (validProfileContacts[0] && validProfileContacts[0].name) || 'Emergency Contact 1';
            relation = (legacyContact && legacyContact.relation) || (validProfileContacts[0] && validProfileContacts[0].relation) || 'Emergency Contact';
            isTestMode = Boolean(legacyContact && legacyContact.isTestMode === true);
        }

        return {
            user_name: userName,
            contact_1: contact1 || '',
            contact_2: (contact2 && contact2 !== contact1) ? contact2 : '',
            contactName,
            relation,
            isTestMode
        };
    }

    function getSavedEmergencyContact() {
        const resolved = _resolveStoredEscalationData();
        if (!resolved.contact_1) return null;
        return {
            name: resolved.contactName,
            phone: resolved.contact_1,
            phone2: resolved.contact_2 || '',
            relation: resolved.relation,
            isTestMode: resolved.isTestMode
        };
    }

    function getSOSEscalationContext() {
        const resolved = _resolveStoredEscalationData();
        return {
            user_name: resolved.user_name,
            contact_1: resolved.contact_1,
            contact_2: resolved.contact_2,
            contactName: resolved.contactName,
            isTestMode: resolved.isTestMode
        };
    }

    function getSOSCooldownRemainingMs(nowMs = Date.now()) {
        const storedTs = Number(safeStorageGet(LAST_SOS_SENT_KEY)) || 0;
        const lastSent = Math.max(lastSuccessfulSOSTimestamp, storedTs);
        if (!lastSent || lastSent > nowMs) return 0;
        const elapsed = nowMs - lastSent;
        return elapsed < SOS_COOLDOWN_MS ? (SOS_COOLDOWN_MS - elapsed) : 0;
    }

    function isSOSInCooldown() {
        return getSOSCooldownRemainingMs() > 0;
    }

    function recordSuccessfulSOS(nowMs = Date.now()) {
        lastSuccessfulSOSTimestamp = nowMs;
        safeStorageSet(LAST_SOS_SENT_KEY, String(nowMs));
    }

    function cancelSOS(shouldSpeak = true) {
        if (sosCountdownTimer) {
            clearInterval(sosCountdownTimer);
            sosCountdownTimer = null;
        }
        isSOSDispatching = false;
        activePendingContext = null;
        const overlay = getEl('sos-modal-overlay');
        if (overlay) overlay.classList.remove('active');
        if (shouldSpeak) {
            speakSOS(getPromptText('cancelled'));
        }
    }

    function closeSOSModal() {
        cancelSOS(false);
    }

    function openContactSetupModal(isEditing = false) {
        cancelSOS(false);
        const modalTitle = getEl('sos-modal-title');
        const setupView = getEl('sos-setup-view');
        const countdownView = getEl('sos-countdown-view');
        const resultView = getEl('sos-result-view');
        const overlay = getEl('sos-modal-overlay');

        if (modalTitle) modalTitle.innerText = isEditing ? 'Edit Emergency Contact' : 'Emergency Contact Setup';
        if (setupView) setupView.style.display = 'block';
        if (countdownView) countdownView.style.display = 'none';
        if (resultView) resultView.style.display = 'none';
        if (overlay) overlay.classList.add('active');

        const contact = getSavedEmergencyContact();
        const errorDiv = getEl('sos-setup-error');
        if (errorDiv) errorDiv.style.display = 'none';

        const nameInput = getEl('sos-input-name');
        const phoneInput = getEl('sos-input-phone');
        const phone2Input = getEl('sos-input-phone-2');
        const relationInput = getEl('sos-input-relation');
        const testToggle = getEl('sos-input-test-mode');

        if (contact && isEditing) {
            if (nameInput) nameInput.value = contact.name || '';
            if (phoneInput) phoneInput.value = contact.phone || '';
            if (phone2Input) phone2Input.value = contact.phone2 || '';
            if (relationInput) relationInput.value = contact.relation || '';
            if (testToggle) testToggle.checked = Boolean(contact.isTestMode);
        } else if (!contact) {
            if (nameInput) nameInput.value = '';
            if (phoneInput) phoneInput.value = '';
            if (phone2Input) phone2Input.value = '';
            if (relationInput) relationInput.value = '';
            if (testToggle) testToggle.checked = false;
            speakSOS(getPromptText('no_contact'));
        }

        const focusTimer = setTimeout(() => {
            const el = getEl('sos-input-name');
            if (el && typeof el.focus === 'function') el.focus();
        }, 100);
        if (focusTimer && typeof focusTimer.unref === 'function') focusTimer.unref();
    }

    function openSOSCountdownWorkflow(contact, contextOptions = {}) {
        cancelSOS(false);

        const lang = contextOptions.language || getActiveLanguage();
        const isTestMode = contextOptions.testMode !== undefined ? Boolean(contextOptions.testMode) : Boolean(contact && contact.isTestMode);
        activePendingContext = {
            eventId: contextOptions.eventId || generateEventId(),
            triggerMethod: contextOptions.triggerMethod || (isTestMode ? 'test' : 'manual'),
            triggerPhrase: contextOptions.triggerPhrase || null,
            testMode: isTestMode,
            useTestWebhookUrl: Boolean(contextOptions.useTestWebhookUrl),
            language: lang
        };

        const modalTitle = getEl('sos-modal-title');
        const setupView = getEl('sos-setup-view');
        const countdownView = getEl('sos-countdown-view');
        const resultView = getEl('sos-result-view');
        const overlay = getEl('sos-modal-overlay');

        if (modalTitle) modalTitle.innerText = isTestMode ? '🧪 Safe Test SOS Confirmation' : '🚨 Emergency SOS Confirmation';
        if (setupView) setupView.style.display = 'none';
        if (countdownView) countdownView.style.display = 'block';
        if (resultView) resultView.style.display = 'none';
        if (overlay) overlay.classList.add('active');

        const displayName = getEl('sos-display-name');
        const displayPhone = getEl('sos-display-phone');
        if (displayName) displayName.innerText = (contact && contact.name) || 'Emergency Contact';
        if (displayPhone) displayPhone.innerText = (contact && contact.phone) || '';

        const modePill = getEl('sos-mode-pill');
        if (modePill) {
            modePill.style.display = 'inline-flex';
            modePill.innerText = isTestMode
                ? '🧪 Safe Test Mode Active (test_mode: true)'
                : '🚨 Live n8n Escalation Armed';
        }

        sosCountdownRemaining = 5;
        const numEl = getEl('sos-countdown-number');
        const secEl = getEl('sos-countdown-sec');
        if (numEl) numEl.innerText = sosCountdownRemaining;
        if (secEl) secEl.innerText = sosCountdownRemaining;

        speakSOS(
            getPromptText(isTestMode ? 'countdown_test' : 'countdown', lang, (contact && contact.name) || 'Emergency Contact'),
            lang
        );

        const pendingRef = activePendingContext;
        sosCountdownTimer = setInterval(() => {
            sosCountdownRemaining--;
            if (sosCountdownRemaining > 0) {
                const n = getEl('sos-countdown-number');
                const s = getEl('sos-countdown-sec');
                if (n) n.innerText = sosCountdownRemaining;
                if (s) s.innerText = sosCountdownRemaining;
            } else {
                clearInterval(sosCountdownTimer);
                sosCountdownTimer = null;
                executeSOSDispatch(pendingRef);
            }
        }, 1000);
        if (sosCountdownTimer && typeof sosCountdownTimer.unref === 'function') sosCountdownTimer.unref();
    }

    function handleSaveContact() {
        const name = (getEl('sos-input-name')?.value || '').trim();
        const rawPhone1 = (getEl('sos-input-phone')?.value || '').trim();
        const phone = rawPhone1.replace(/[\s\-()]/g, '');
        const rawPhone2 = (getEl('sos-input-phone-2')?.value || '').trim();
        const relation = (getEl('sos-input-relation')?.value || '').trim();
        const isTestMode = Boolean(getEl('sos-input-test-mode')?.checked);
        const errorDiv = getEl('sos-setup-error');

        if (!name) {
            if (errorDiv) {
                errorDiv.innerText = "Please enter the contact's full name.";
                errorDiv.style.display = 'block';
            }
            return false;
        }

        const e164Regex = /^\+[1-9]\d{7,14}$/;
        if (!e164Regex.test(phone)) {
            if (errorDiv) {
                errorDiv.innerText = 'Please enter a valid phone number with country code (e.g. +919876543210 for India).';
                errorDiv.style.display = 'block';
            }
            return false;
        }

        let phone2 = '';
        if (rawPhone2) {
            phone2 = normalizePhoneE164(rawPhone2);
            if (!phone2) {
                if (errorDiv) {
                    errorDiv.innerText = 'Please enter a valid secondary phone number or leave it blank.';
                    errorDiv.style.display = 'block';
                }
                return false;
            }
        }

        const contactObj = { name, phone, phone2, relation, isTestMode, updatedAt: Date.now() };
        safeStorageSet('argus_emergency_contact', JSON.stringify(contactObj));

        // Synchronize with saved user profile contacts cleanly (or create profile entry so contacts persist across both)
        try {
            const existingProfile = getSavedUserProfile();
            const updated = (existingProfile && Array.isArray(existingProfile.emergencyContacts))
                ? existingProfile.emergencyContacts.slice()
                : [];
            updated[0] = { name, phone, relation: relation || 'Emergency Contact 1', isTestMode };
            if (phone2) {
                updated[1] = { name: (updated[1] && updated[1].name) || 'Emergency Contact 2', phone: phone2, relation: 'Emergency Contact 2', isTestMode };
            } else if (updated.length > 1) {
                updated.splice(1, 1);
            }
            if (existingProfile) {
                existingProfile.emergencyContacts = updated;
                existingProfile.updatedAt = new Date().toISOString();
                safeStorageSet('argus_user_profile', JSON.stringify(existingProfile));
            }
        } catch (e) {}

        if (errorDiv) errorDiv.style.display = 'none';

        speakSOS(`Emergency contact ${name} saved successfully.`);
        openSOSCountdownWorkflow(contactObj, { triggerMethod: 'manual', testMode: isTestMode });
        return true;
    }

    function acquireDeviceLocation(timeoutMs = 4000) {
        return new Promise((resolve) => {
            let settled = false;
            let hardGuardTimer = null;

            const finish = (result) => {
                if (settled) return;
                settled = true;
                if (hardGuardTimer !== null) {
                    clearTimeout(hardGuardTimer);
                    hardGuardTimer = null;
                }
                resolve(result);
            };

            const resolveCachedOrUnavailable = (fallbackReason) => {
                const cached = getLastKnownLocation();
                if (cached) {
                    finish({
                        location: { latitude: cached.latitude, longitude: cached.longitude, accuracy: cached.accuracy },
                        availability: 'cached',
                        isCached: true,
                        message: 'GPS unavailable; using last known location'
                    });
                    return;
                }
                finish({
                    location: null,
                    availability: 'unavailable',
                    isCached: false,
                    message: fallbackReason
                });
            };

            if (typeof navigator === 'undefined' || !navigator.geolocation) {
                resolveCachedOrUnavailable('Geolocation unavailable on device; continuing SOS dispatch');
                return;
            }

            const overallBudgetMs = Math.max(100, Number(timeoutMs) || 4000) + 1500;
            hardGuardTimer = setTimeout(() => {
                resolveCachedOrUnavailable('GPS timed out; sending SOS without coordinates');
            }, overallBudgetMs);
            if (hardGuardTimer && typeof hardGuardTimer.unref === 'function') {
                hardGuardTimer.unref();
            }

            try {
                navigator.geolocation.getCurrentPosition(
                    (position) => {
                        const lat = Number(position.coords.latitude);
                        const lng = Number(position.coords.longitude);
                        const acc = position.coords.accuracy;
                        saveLastKnownLocation(lat, lng, acc);
                        finish({
                            location: { latitude: lat, longitude: lng, accuracy: acc },
                            availability: 'live',
                            isCached: false,
                            message: 'Acquired live GPS coordinates'
                        });
                    },
                    (err) => {
                        const cached = getLastKnownLocation();
                        if (cached) {
                            finish({
                                location: { latitude: cached.latitude, longitude: cached.longitude, accuracy: cached.accuracy },
                                availability: 'cached',
                                isCached: true,
                                message: 'GPS unavailable; using last known location'
                            });
                            return;
                        }
                        navigator.geolocation.getCurrentPosition(
                            (cachedPos) => {
                                const lat = Number(cachedPos.coords.latitude);
                                const lng = Number(cachedPos.coords.longitude);
                                const acc = cachedPos.coords.accuracy;
                                saveLastKnownLocation(lat, lng, acc);
                                finish({
                                    location: { latitude: lat, longitude: lng, accuracy: acc },
                                    availability: 'cached',
                                    isCached: true,
                                    message: 'Using device cached GPS coordinates'
                                });
                            },
                            () => {
                                resolveCachedOrUnavailable(`Location unavailable (${(err && err.message) || 'denied'}); sending SOS without coordinates`);
                            },
                            { enableHighAccuracy: false, timeout: 1200, maximumAge: 86400000 }
                        );
                    },
                    { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 }
                );
            } catch (e) {
                resolveCachedOrUnavailable('Geolocation unavailable; sending SOS without coordinates');
            }
        });
    }

    function buildSOSPayload(input = {}) {
        const userName = (typeof input.userName === 'string' && input.userName.trim()) ? input.userName.trim() : null;
        const primary = normalizePhoneE164(input.contact1) || null;
        const secondary = normalizePhoneE164(input.contact2) || null;
        const locObj = buildLocationPayload(input.lat, input.lng, input.accuracy, input.locationAvailability);
        const flatLocation = (locObj.availability !== 'unavailable' && locObj.latitude !== null && locObj.longitude !== null)
            ? `${locObj.latitude},${locObj.longitude}`
            : 'unavailable';
        const lang = (input.language === 'te' || input.language === 'hi' || input.language === 'en') ? input.language : 'en';

        return {
            user_name: userName,
            location: flatLocation,
            contact_1: primary,
            contact_2: secondary,
            event_id: input.eventId || generateEventId(),
            event_type: 'EMERGENCY_SOS',
            source: 'SmartNav',
            trigger_method: input.triggerMethod || (input.testMode ? 'test' : 'manual'),
            trigger_phrase: (typeof input.triggerPhrase === 'string' && input.triggerPhrase.trim()) ? input.triggerPhrase.trim() : null,
            timestamp: new Date().toISOString(),
            test_mode: Boolean(input.testMode),
            user: {
                name: userName
            },
            emergency_contacts: {
                primary,
                secondary
            },
            location_details: locObj,
            language: lang
        };
    }

    function classifyHttpFailure(status, responseData) {
        const serverMsg = responseData && typeof responseData.message === 'string' ? responseData.message.trim() : '';
        if (status === 404) {
            return serverMsg || 'Webhook endpoint not registered (HTTP 404). Activate the n8n workflow for Production URL or click "Listen for test event" for Test URL.';
        }
        if (status === 401 || status === 403) {
            return serverMsg || `Webhook rejected request authorization/CORS (HTTP ${status}).`;
        }
        if (status === 400) {
            return serverMsg || 'Webhook rejected SOS payload (HTTP 400).';
        }
        if (status === 429) {
            return serverMsg || 'Webhook rate limited (HTTP 429). Please retry shortly.';
        }
        return serverMsg ? `HTTP ${status}: ${serverMsg}` : `HTTP ${status || 'error'}`;
    }

    function isRetryableStatus(status) {
        return status === 408 || status >= 500;
    }

    /**
     * Centralized SOS POST webhook dispatcher.
     * Supports positional signature: sendSOS(userName, lat, lng, contact1, contact2, options)
     * or single structured options object: sendSOS({ userName, lat, lng, ... }).
     * Logs ONLY non-sensitive metadata (event_id, URL, HTTP status, attempt count).
     */
    async function sendSOS(userNameOrOpts, lat, lng, contact1, contact2, optionsArg = {}) {
        let params;
        let options;
        if (userNameOrOpts && typeof userNameOrOpts === 'object' && !Array.isArray(userNameOrOpts)) {
            options = userNameOrOpts;
            params = {
                eventId: options.eventId,
                userName: options.userName,
                lat: options.lat !== undefined ? options.lat : (options.location && options.location.latitude),
                lng: options.lng !== undefined ? options.lng : (options.location && options.location.longitude),
                accuracy: options.accuracy !== undefined ? options.accuracy : (options.location && options.location.accuracy),
                locationAvailability: options.locationAvailability,
                contact1: options.contact1,
                contact2: options.contact2,
                triggerMethod: options.triggerMethod,
                triggerPhrase: options.triggerPhrase,
                testMode: options.testMode,
                language: options.language
            };
        } else {
            options = optionsArg || {};
            params = {
                eventId: options.eventId,
                userName: userNameOrOpts,
                lat,
                lng,
                accuracy: options.accuracy,
                locationAvailability: options.locationAvailability,
                contact1,
                contact2,
                triggerMethod: options.triggerMethod,
                triggerPhrase: options.triggerPhrase,
                testMode: options.testMode,
                language: options.language
            };
        }

        const payload = buildSOSPayload(params);
        if (completedEventIds.has(payload.event_id)) {
            return {
                ok: true,
                duplicateSuppressed: true,
                status: 200,
                attempts: 0,
                event_id: payload.event_id,
                deliveryState: 'received',
                payload
            };
        }

        const url = resolveWebhookUrl(options);
        const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Number(options.timeoutMs) : SOS_REQUEST_TIMEOUT_MS;
        const retryDelays = Array.isArray(options.retryDelaysMs) ? options.retryDelaysMs : SOS_RETRY_BACKOFF_MS;
        const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
        const sleepFn = typeof options.sleepFn === 'function' ? options.sleepFn : sleep;

        if (!fetchImpl) {
            console.warn(`[ArgusSOS] Dispatch aborted for ${payload.event_id}: fetch unavailable`);
            return {
                ok: false,
                status: 0,
                attempts: 0,
                event_id: payload.event_id,
                error: 'Fetch API unavailable',
                payload
            };
        }

        const totalAttempts = retryDelays.length + 1;
        let lastStatus = 0;
        let lastError = 'Request failed';
        let responseData = null;

        for (let attemptIdx = 0; attemptIdx < totalAttempts; attemptIdx++) {
            const attemptNum = attemptIdx + 1;
            const AbortCtor = (typeof AbortController !== 'undefined') ? AbortController : root.AbortController;
            const controller = AbortCtor ? new AbortCtor() : null;
            let timerId = null;

            if (controller) {
                timerId = setTimeout(() => {
                    controller.abort();
                }, timeoutMs);
            }

            try {
                console.info(`[ArgusSOS] POST ${url} event_id=${payload.event_id} trigger=${payload.trigger_method} test_mode=${payload.test_mode} (attempt ${attemptNum}/${totalAttempts})`);
                const fetchOpts = {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                };
                if (controller) {
                    fetchOpts.signal = controller.signal;
                }

                const response = await fetchImpl(url, fetchOpts);
                lastStatus = response && typeof response.status === 'number'
                    ? response.status
                    : (response && response.ok ? 200 : 0);

                console.info(`[ArgusSOS] Webhook response status=${lastStatus} event_id=${payload.event_id}`);

                let rawText = null;
                let invalidJson = false;
                if (response && typeof response.text === 'function') {
                    rawText = await response.text().catch(() => null);
                    if (rawText !== null && rawText.trim() !== '') {
                        try {
                            responseData = JSON.parse(rawText);
                        } catch (e) {
                            const ct = (response.headers && typeof response.headers.get === 'function')
                                ? String(response.headers.get('content-type') || '').toLowerCase()
                                : '';
                            if (ct.includes('application/json') || /^[\s]*[\[{]/.test(rawText)) {
                                invalidJson = true;
                            } else {
                                responseData = { message: rawText.trim() };
                            }
                        }
                    }
                } else if (response && typeof response.json === 'function') {
                    try {
                        responseData = await response.json();
                    } catch (e) {
                        invalidJson = true;
                    }
                }

                const isHttpSuccess = Boolean(response && (lastStatus === 200 || lastStatus === 201 || lastStatus === 202 || response.ok));
                if (isHttpSuccess) {
                    if (invalidJson) {
                        lastError = 'Invalid JSON response returned by webhook';
                        console.warn(`[ArgusSOS] Invalid JSON body from HTTP ${lastStatus} event_id=${payload.event_id}`);
                        return {
                            ok: false,
                            status: lastStatus,
                            attempts: attemptNum,
                            event_id: payload.event_id,
                            error: lastError,
                            payload
                        };
                    }

                    if (responseData && responseData.success === false) {
                        lastError = (typeof responseData.error === 'string' && responseData.error) ||
                            (typeof responseData.message === 'string' && responseData.message) ||
                            'Automation workflow reported failure';
                        return {
                            ok: false,
                            status: lastStatus,
                            attempts: attemptNum,
                            event_id: payload.event_id,
                            error: lastError,
                            data: responseData,
                            payload
                        };
                    }

                    const deliveryState = (responseData && (responseData.delivered === true || responseData.status === 'delivered'))
                        ? 'delivered'
                        : 'received';

                    completedEventIds.add(payload.event_id);
                    if (!payload.test_mode) {
                        recordSuccessfulSOS();
                    }

                    return {
                        ok: true,
                        status: lastStatus || 200,
                        attempts: attemptNum,
                        event_id: payload.event_id,
                        deliveryState,
                        payload,
                        data: responseData
                    };
                }

                lastError = classifyHttpFailure(lastStatus, responseData);
                console.warn(`[ArgusSOS] Webhook non-2xx status=${lastStatus} event_id=${payload.event_id}`);

                if (lastStatus > 0 && !isRetryableStatus(lastStatus)) {
                    return {
                        ok: false,
                        status: lastStatus,
                        attempts: attemptNum,
                        event_id: payload.event_id,
                        error: lastError,
                        data: responseData,
                        payload
                    };
                }
            } catch (err) {
                const isTimeout = Boolean(err && err.name === 'AbortError');
                lastError = isTimeout
                    ? 'Request timed out after 10s (receipt unconfirmed)'
                    : 'Network or CORS error calling webhook';
                lastStatus = 0;
                console.warn(`[ArgusSOS] Webhook attempt ${attemptNum} failed: ${isTimeout ? 'timeout' : 'network_or_cors'} event_id=${payload.event_id}`);
            } finally {
                if (timerId !== null) {
                    clearTimeout(timerId);
                }
            }

            if (attemptIdx < retryDelays.length) {
                await sleepFn(retryDelays[attemptIdx]);
            }
        }

        return {
            ok: false,
            status: lastStatus,
            attempts: totalAttempts,
            event_id: payload.event_id,
            error: lastError,
            payload
        };
    }

    async function executeSOSDispatch(dispatchOptions = {}) {
        if (isSOSDispatching) return false;

        const merged = Object.assign({}, activePendingContext || {}, dispatchOptions || {});
        const isTestMode = Boolean(merged.testMode);
        const lang = merged.language || getActiveLanguage();

        if (!isTestMode) {
            const cooldownMs = getSOSCooldownRemainingMs();
            if (cooldownMs > 0) {
                const waitSec = Math.ceil(cooldownMs / 1000);
                const overlay = getEl('sos-modal-overlay');
                const setupView = getEl('sos-setup-view');
                const countdownView = getEl('sos-countdown-view');
                const resultView = getEl('sos-result-view');
                const badge = getEl('sos-result-badge');
                const retryBtn = getEl('btn-sos-retry');
                if (overlay) overlay.classList.add('active');
                if (setupView) setupView.style.display = 'none';
                if (countdownView) countdownView.style.display = 'none';
                if (resultView) resultView.style.display = 'block';
                if (retryBtn) retryBtn.style.display = 'none';
                renderSOSBadge(
                    badge,
                    'sos-alert-success',
                    '✓ SOS ALREADY RECEIVED',
                    getPromptText('received', lang),
                    `Duplicate trigger suppressed during 60s safety cooldown (${waitSec}s remaining).`
                );
                return false;
            }
        }

        const ctx = getSOSEscalationContext();
        if (!ctx.contact_1 && !merged.allowMissingContacts) {
            openContactSetupModal(false);
            return false;
        }

        isSOSDispatching = true;

        if (sosCountdownTimer) {
            clearInterval(sosCountdownTimer);
            sosCountdownTimer = null;
        }

        const eventId = merged.eventId || generateEventId();
        activePendingContext = {
            eventId,
            triggerMethod: merged.triggerMethod || (isTestMode ? 'test' : 'manual'),
            triggerPhrase: merged.triggerPhrase || null,
            testMode: isTestMode,
            useTestWebhookUrl: Boolean(merged.useTestWebhookUrl),
            language: lang
        };

        const overlay = getEl('sos-modal-overlay');
        const modalTitle = getEl('sos-modal-title');
        const setupView = getEl('sos-setup-view');
        const countdownView = getEl('sos-countdown-view');
        const resultView = getEl('sos-result-view');
        const badge = getEl('sos-result-badge');
        const locInfo = getEl('sos-location-info');
        const retryBtn = getEl('btn-sos-retry');

        if (overlay) overlay.classList.add('active');
        if (modalTitle) modalTitle.innerText = isTestMode ? '🧪 Sending Safe Test SOS...' : '🚨 Sending Emergency Alert...';
        if (setupView) setupView.style.display = 'none';
        if (countdownView) countdownView.style.display = 'none';
        if (resultView) resultView.style.display = 'block';
        if (retryBtn) retryBtn.style.display = 'none';

        renderSOSBadge(
            badge,
            'sos-alert-warning',
            '⏳ Sending Emergency Alert...',
            isTestMode ? 'Acquiring GPS and sending Safe Test SOS event to automation...' : 'Acquiring GPS and sending SOS request to emergency automation...'
        );
        if (locInfo) locInfo.innerText = '📍 Acquiring device location...';

        speakSOS(getPromptText(isTestMode ? 'dispatching_test' : 'dispatching', lang), lang);

        try {
            const locResult = await acquireDeviceLocation(4000);
            if (locInfo) locInfo.innerText = `📍 ${locResult.message}`;

            const lat = locResult && locResult.location ? locResult.location.latitude : null;
            const lng = locResult && locResult.location ? locResult.location.longitude : null;
            const accuracy = locResult && locResult.location ? locResult.location.accuracy : null;

            const sendResult = await sendSOS({
                eventId,
                userName: merged.userName !== undefined ? merged.userName : ctx.user_name,
                lat,
                lng,
                accuracy,
                locationAvailability: locResult.availability,
                contact1: merged.contact1 !== undefined ? merged.contact1 : ctx.contact_1,
                contact2: merged.contact2 !== undefined ? merged.contact2 : ctx.contact_2,
                triggerMethod: activePendingContext.triggerMethod,
                triggerPhrase: activePendingContext.triggerPhrase,
                testMode: isTestMode,
                useTestWebhookUrl: activePendingContext.useTestWebhookUrl,
                language: lang,
                webhookUrl: merged.webhookUrl,
                timeoutMs: merged.timeoutMs,
                retryDelaysMs: merged.retryDelaysMs,
                fetchImpl: merged.fetchImpl,
                sleepFn: merged.sleepFn
            });

            if (sendResult.ok) {
                activePendingContext = null;
                const noLocation = Boolean(
                    (sendResult.payload && sendResult.payload.location_details && sendResult.payload.location_details.availability === 'unavailable') ||
                    (sendResult.payload && sendResult.payload.location === 'unavailable')
                );
                const isDelivered = sendResult.deliveryState === 'delivered';

                let titleText = isDelivered ? '✓ EMERGENCY DELIVERED' : '✓ SOS RECEIVED BY AUTOMATION';
                if (isTestMode) titleText = '🧪 TEST EVENT RECEIVED BY N8N';

                const primaryMsg = isTestMode
                    ? getPromptText('test_received', lang)
                    : noLocation
                        ? getPromptText(isDelivered ? 'delivered_no_loc' : 'received_no_loc', lang)
                        : getPromptText(isDelivered ? 'delivered' : 'received', lang);

                const serverExtra = (sendResult.data && typeof sendResult.data.message === 'string' && sendResult.data.message.trim())
                    ? sendResult.data.message.trim()
                    : '';
                const detailMsg = [
                    `Event ID: ${sendResult.event_id}`,
                    serverExtra && serverExtra !== primaryMsg ? serverExtra : ''
                ].filter(Boolean).join(' — ');

                if (modalTitle) {
                    modalTitle.innerText = isTestMode
                        ? '✓ Safe Test SOS Received'
                        : isDelivered
                            ? '✓ Emergency Notification Delivered'
                            : '✓ SOS Request Received';
                }
                if (retryBtn) retryBtn.style.display = 'none';
                renderSOSBadge(badge, 'sos-alert-success', titleText, primaryMsg, detailMsg);
                speakSOS(primaryMsg, lang);
                return true;
            }

            if (modalTitle) modalTitle.innerText = '⚠️ Emergency SOS Failed';
            if (retryBtn) {
                retryBtn.style.display = 'inline-flex';
                if (typeof retryBtn.focus === 'function') retryBtn.focus();
            }
            renderSOSBadge(
                badge,
                'sos-alert-danger',
                '✗ SOS REQUEST FAILED',
                `Unable to reach automation after ${sendResult.attempts} attempt(s): ${sendResult.error || 'error'}.`,
                `Event ID: ${sendResult.event_id} — Press Retry SOS or dial 112 immediately.`
            );
            speakSOS(getPromptText('failed', lang), lang);
            return false;
        } catch (unexpectedErr) {
            if (modalTitle) modalTitle.innerText = '⚠️ Emergency SOS Error';
            if (retryBtn) retryBtn.style.display = 'inline-flex';
            renderSOSBadge(
                badge,
                'sos-alert-danger',
                '✗ NETWORK / CORS ERROR',
                'Unable to reach emergency webhook. If in immediate danger, dial 112 now.'
            );
            speakSOS(getPromptText('network_err', lang), lang);
            return false;
        } finally {
            isSOSDispatching = false;
        }
    }

    function retrySOS(options = {}) {
        const merged = Object.assign({}, activePendingContext || {}, options || {});
        return executeSOSDispatch(merged);
    }

    function triggerEmergencySOS(options = {}) {
        const lang = options.language || getActiveLanguage();
        const contact = getSavedEmergencyContact();
        const isTestMode = options.testMode !== undefined ? Boolean(options.testMode) : Boolean(contact && contact.isTestMode);

        if (!isTestMode && isSOSInCooldown()) {
            return executeSOSDispatch(Object.assign({}, options, { language: lang }));
        }

        if (!contact && !options.allowMissingContacts) {
            openContactSetupModal(false);
            return Promise.resolve(false);
        }

        const triggerContext = {
            eventId: options.eventId || generateEventId(),
            triggerMethod: options.triggerMethod || (isTestMode ? 'test' : 'manual'),
            triggerPhrase: options.triggerPhrase || null,
            testMode: isTestMode,
            useTestWebhookUrl: Boolean(options.useTestWebhookUrl),
            language: lang,
            userName: options.userName,
            contact1: options.contact1,
            contact2: options.contact2,
            allowMissingContacts: Boolean(options.allowMissingContacts),
            webhookUrl: options.webhookUrl,
            timeoutMs: options.timeoutMs,
            retryDelaysMs: options.retryDelaysMs,
            fetchImpl: options.fetchImpl,
            sleepFn: options.sleepFn
        };

        if (options.immediate === true) {
            return executeSOSDispatch(triggerContext);
        }

        openSOSCountdownWorkflow(contact || { name: 'Emergency Contact', phone: '', isTestMode }, triggerContext);
        return Promise.resolve(true);
    }

    function triggerSafeTestSOS(options = {}) {
        const mergedOpts = Object.assign({}, options, {
            triggerMethod: options.triggerMethod || 'test',
            testMode: true,
            allowMissingContacts: true
        });

        // If triggered directly from the Setup modal after filling inputs, read & persist those contacts cleanly
        const setupView = getEl('sos-setup-view');
        const rawName = (getEl('sos-input-name')?.value || '').trim();
        const rawPhone1 = (getEl('sos-input-phone')?.value || '').trim();
        const rawPhone2 = (getEl('sos-input-phone-2')?.value || '').trim();
        if (setupView && setupView.style && setupView.style.display !== 'none' && (rawPhone1 || rawPhone2)) {
            const p1 = normalizePhoneE164(rawPhone1);
            const p2 = normalizePhoneE164(rawPhone2);
            if (p1 && mergedOpts.contact1 === undefined) mergedOpts.contact1 = p1;
            if (p2 && mergedOpts.contact2 === undefined) mergedOpts.contact2 = p2;
            if (p1) {
                const relation = (getEl('sos-input-relation')?.value || '').trim();
                const contactObj = {
                    name: rawName || 'Emergency Contact 1',
                    phone: p1,
                    phone2: p2 || '',
                    relation,
                    isTestMode: Boolean(getEl('sos-input-test-mode')?.checked),
                    updatedAt: Date.now()
                };
                safeStorageSet('argus_emergency_contact', JSON.stringify(contactObj));
            }
        }

        return triggerEmergencySOS(mergedOpts);
    }

    function openProfileModalSafe() {
        if (typeof window !== 'undefined' && window.argusProfileUI && typeof window.argusProfileUI.openModal === 'function') {
            window.argusProfileUI.openModal();
        }
    }

    function _handleDeviceMotion(event, options = {}) {
        if (!event || isSOSDispatching || isSOSInCooldown()) return false;
        const overlay = getEl('sos-modal-overlay');
        if (overlay && overlay.classList && overlay.classList.contains('active')) return false;

        let deltaMag = 0;
        if (event.acceleration && (event.acceleration.x != null || event.acceleration.y != null || event.acceleration.z != null)) {
            const ax = Number(event.acceleration.x) || 0;
            const ay = Number(event.acceleration.y) || 0;
            const az = Number(event.acceleration.z) || 0;
            deltaMag = Math.sqrt(ax * ax + ay * ay + az * az);
            if (deltaMag < 18) return false;
        } else if (event.accelerationIncludingGravity) {
            const gx = Number(event.accelerationIncludingGravity.x) || 0;
            const gy = Number(event.accelerationIncludingGravity.y) || 0;
            const gz = Number(event.accelerationIncludingGravity.z) || 0;
            deltaMag = Math.abs(Math.sqrt(gx * gx + gy * gy + gz * gz) - 9.8);
            if (deltaMag < 20) return false;
        } else {
            return false;
        }

        const now = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
        if (now - lastShakePeakAt < 120) return false;
        lastShakePeakAt = now;

        shakeTimestamps = shakeTimestamps.filter((ts) => now - ts <= 1500);
        shakeTimestamps.push(now);

        if (shakeTimestamps.length >= 3) {
            shakeTimestamps = [];
            triggerEmergencySOS(Object.assign({}, options, { triggerMethod: 'shake' }));
            return true;
        }
        return false;
    }

    function setupShakeSOSTrigger() {
        if (isShakeListenerBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
            return;
        }
        window.addEventListener('devicemotion', _handleDeviceMotion);
        isShakeListenerBound = true;
    }

    async function requestShakePermission() {
        if (typeof root !== 'undefined' && root.DeviceMotionEvent && typeof root.DeviceMotionEvent.requestPermission === 'function') {
            try {
                const state = await root.DeviceMotionEvent.requestPermission();
                if (state === 'granted') {
                    setupShakeSOSTrigger();
                    return true;
                }
                return false;
            } catch (e) {
                return false;
            }
        }
        setupShakeSOSTrigger();
        return true;
    }

    function warmLastKnownLocationIfPermitted() {
        if (typeof navigator === 'undefined' || !navigator.geolocation || !navigator.permissions || typeof navigator.permissions.query !== 'function') {
            return;
        }
        try {
            navigator.permissions.query({ name: 'geolocation' }).then((status) => {
                if (status && status.state === 'granted') {
                    navigator.geolocation.getCurrentPosition(
                        (pos) => saveLastKnownLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy),
                        () => {},
                        { enableHighAccuracy: false, maximumAge: 300000, timeout: 3000 }
                    );
                }
            }).catch(() => {});
        } catch (e) {}
    }

    if (typeof window !== 'undefined') {
        window.addEventListener('keydown', (e) => {
            const overlay = getEl('sos-modal-overlay');
            if (e.key === 'Escape' && overlay && overlay.classList.contains('active')) {
                cancelSOS(true);
            }
        });

        setupShakeSOSTrigger();
        warmLastKnownLocationIfPermitted();
        loadPublicSOSConfig();

        window.getSavedEmergencyContact = getSavedEmergencyContact;
        window.getSOSEscalationContext = getSOSEscalationContext;
        window.normalizePhoneE164 = normalizePhoneE164;
        window.buildSOSPayload = buildSOSPayload;
        window.resolveWebhookUrl = resolveWebhookUrl;
        window.loadPublicSOSConfig = loadPublicSOSConfig;
        window.sendSOS = sendSOS;
        window.retrySOS = retrySOS;
        window.triggerEmergencySOS = triggerEmergencySOS;
        window.triggerSafeTestSOS = triggerSafeTestSOS;
        window.requestShakePermission = requestShakePermission;
        window.openContactSetupModal = openContactSetupModal;
        window.handleSaveContact = handleSaveContact;
        window.openSOSCountdownWorkflow = openSOSCountdownWorkflow;
        window.cancelSOS = cancelSOS;
        window.closeSOSModal = closeSOSModal;
        window.acquireDeviceLocation = acquireDeviceLocation;
        window.executeSOSDispatch = executeSOSDispatch;
        window.speakSOS = speakSOS;
        window.openProfileModalSafe = openProfileModalSafe;
    }

    const exported = {
        DEFAULT_SOS_WEBHOOK_URL,
        N8N_SOS_WEBHOOK_URL,
        SOS_REQUEST_TIMEOUT_MS,
        SOS_RETRY_BACKOFF_MS,
        SOS_COOLDOWN_MS,
        generateEventId,
        resolveWebhookUrl,
        loadPublicSOSConfig,
        normalizePhoneE164,
        buildLocationPayload,
        buildSOSPayload,
        formatLocationString,
        getLastKnownLocation,
        saveLastKnownLocation,
        getSavedEmergencyContact,
        getSOSEscalationContext,
        getSOSCooldownRemainingMs,
        isSOSInCooldown,
        sendSOS,
        retrySOS,
        triggerEmergencySOS,
        triggerSafeTestSOS,
        setupShakeSOSTrigger,
        requestShakePermission,
        _handleDeviceMotion,
        openContactSetupModal,
        handleSaveContact,
        openSOSCountdownWorkflow,
        cancelSOS,
        closeSOSModal,
        acquireDeviceLocation,
        executeSOSDispatch,
        speakSOS,
        openProfileModalSafe,
        renderSOSBadge,
        _isDispatching: () => isSOSDispatching,
        _hasActiveTimer: () => Boolean(sosCountdownTimer),
        _getPendingContext: () => activePendingContext,
        _resetCooldownForTests: () => {
            lastSuccessfulSOSTimestamp = 0;
            shakeTimestamps = [];
            lastShakePeakAt = 0;
            activePendingContext = null;
            completedEventIds.clear();
            cachedPublicConfig = null;
            configLoadPromise = null;
            try {
                if (typeof localStorage !== 'undefined') localStorage.removeItem(LAST_SOS_SENT_KEY);
            } catch (e) {}
        }
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = exported;
    }
})(typeof window !== 'undefined' ? window : globalThis);
