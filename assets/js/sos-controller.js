/**
 * Emergency SOS Modal & n8n Escalation Webhook Controller for SmartNav / Argus.AI
 * Sends emergency dispatches immediately to the n8n escalation webhook with E.164 normalization,
 * live high-accuracy GPS (with last-known location fallback), 10s request timeout,
 * 2s/4s/8s exponential retry backoff, Retry SOS button recovery, and 60s duplicate suppression.
 */
(function (root) {
    'use strict';

    const N8N_SOS_WEBHOOK_URL = 'https://preampareesh.app.n8n.cloud/webhook/trigger-sos';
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

    function formatLocationString(lat, lng) {
        const hasValidPair =
            lat !== null && lat !== undefined && String(lat).trim() !== '' &&
            lng !== null && lng !== undefined && String(lng).trim() !== '' &&
            Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));

        if (hasValidPair) {
            const latNum = Number(lat);
            const lngNum = Number(lng);
            saveLastKnownLocation(latNum, lngNum);
            return `${latNum},${lngNum}`;
        }

        const cached = getLastKnownLocation();
        if (cached) {
            return `${cached.latitude},${cached.longitude}`;
        }

        // Non-empty coordinate safeguard so payload.location is never empty
        return '0,0';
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

    function speakSOS(text) {
        if (typeof window === 'undefined' || !window.speechSynthesis) return;
        try {
            window.speechSynthesis.cancel();
            const clean = String(text || '').replace(/[*#_~`]/g, '');
            const UtteranceCtor = window.SpeechSynthesisUtterance || root.SpeechSynthesisUtterance;
            if (!UtteranceCtor) return;
            const utterance = new UtteranceCtor(clean);
            utterance.rate = 1.05;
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

    function getSavedEmergencyContact() {
        let legacyContact = null;
        try {
            const raw = safeStorageGet('argus_emergency_contact');
            if (raw) {
                legacyContact = JSON.parse(raw);
            }
        } catch (e) {}

        const profile = getSavedUserProfile();
        const profileContacts = (profile && Array.isArray(profile.emergencyContacts)) ? profile.emergencyContacts : [];

        const rawPhone1 = (legacyContact && legacyContact.phone) || (profileContacts[0] && profileContacts[0].phone) || '';
        const normPhone1 = normalizePhoneE164(rawPhone1);
        if (!normPhone1) return null;

        const rawPhone2 =
            (legacyContact && (legacyContact.phone2 || legacyContact.contact2)) ||
            (profileContacts[1] && profileContacts[1].phone) ||
            '';
        const normPhone2 = normalizePhoneE164(rawPhone2);

        return {
            name: (legacyContact && legacyContact.name) || (profileContacts[0] && profileContacts[0].name) || 'Emergency Contact 1',
            phone: normPhone1,
            phone2: normPhone2,
            relation: (legacyContact && legacyContact.relation) || (profileContacts[0] && profileContacts[0].relation) || 'Emergency Contact',
            isTestMode: legacyContact ? (legacyContact.isTestMode !== false) : true
        };
    }

    function getSOSEscalationContext() {
        const profile = getSavedUserProfile();
        const profileContacts = (profile && Array.isArray(profile.emergencyContacts)) ? profile.emergencyContacts : [];
        let legacyContact = null;
        try {
            const raw = safeStorageGet('argus_emergency_contact');
            if (raw) legacyContact = JSON.parse(raw);
        } catch (e) {}

        const userName = (profile && typeof profile.displayName === 'string' && profile.displayName.trim())
            ? profile.displayName.trim()
            : 'Argus User';

        const contact1 = normalizePhoneE164(
            (profileContacts[0] && profileContacts[0].phone) ||
            (legacyContact && legacyContact.phone) ||
            ''
        );

        const contact2 = normalizePhoneE164(
            (profileContacts[1] && profileContacts[1].phone) ||
            (legacyContact && (legacyContact.phone2 || legacyContact.contact2)) ||
            ''
        );

        const displayContactName =
            (profileContacts[0] && profileContacts[0].name) ||
            (legacyContact && legacyContact.name) ||
            'Emergency Contact';

        return {
            user_name: userName,
            contact_1: contact1,
            contact_2: contact2,
            contactName: displayContactName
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
        const overlay = getEl('sos-modal-overlay');
        if (overlay) overlay.classList.remove('active');
        if (shouldSpeak) {
            speakSOS('Emergency SOS cancelled.');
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
            if (testToggle) testToggle.checked = (contact.isTestMode !== false);
        } else if (!contact) {
            if (nameInput) nameInput.value = '';
            if (phoneInput) phoneInput.value = '';
            if (phone2Input) phone2Input.value = '';
            if (relationInput) relationInput.value = '';
            if (testToggle) testToggle.checked = true;
            speakSOS('No emergency contact saved. Please add an emergency contact first.');
        }

        setTimeout(() => {
            const el = getEl('sos-input-name');
            if (el && typeof el.focus === 'function') el.focus();
        }, 100);
    }

    function openSOSCountdownWorkflow(contact) {
        cancelSOS(false);
        const modalTitle = getEl('sos-modal-title');
        const setupView = getEl('sos-setup-view');
        const countdownView = getEl('sos-countdown-view');
        const resultView = getEl('sos-result-view');
        const overlay = getEl('sos-modal-overlay');

        if (modalTitle) modalTitle.innerText = '🚨 Emergency SOS Confirmation';
        if (setupView) setupView.style.display = 'none';
        if (countdownView) countdownView.style.display = 'block';
        if (resultView) resultView.style.display = 'none';
        if (overlay) overlay.classList.add('active');

        const displayName = getEl('sos-display-name');
        const displayPhone = getEl('sos-display-phone');
        if (displayName) displayName.innerText = contact.name;
        if (displayPhone) displayPhone.innerText = contact.phone;

        const modePill = getEl('sos-mode-pill');
        if (modePill) {
            if (contact.isTestMode !== false) {
                modePill.style.display = 'inline-flex';
                modePill.innerText = '🚨 Escalation Workflow Armed';
            } else {
                modePill.style.display = 'none';
            }
        }

        sosCountdownRemaining = 5;
        const numEl = getEl('sos-countdown-number');
        const secEl = getEl('sos-countdown-sec');
        if (numEl) numEl.innerText = sosCountdownRemaining;
        if (secEl) secEl.innerText = sosCountdownRemaining;

        speakSOS(`Emergency SOS initiated. Alerting ${contact.name} in 5 seconds. Press Escape or tap Cancel to abort.`);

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
                executeSOSDispatch();
            }
        }, 1000);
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

        const contactObj = { name, phone, phone2, relation, isTestMode };
        safeStorageSet('argus_emergency_contact', JSON.stringify(contactObj));

        // Synchronize with saved user profile contacts cleanly if profile exists
        try {
            const profile = getSavedUserProfile();
            if (profile) {
                const updated = Array.isArray(profile.emergencyContacts) ? profile.emergencyContacts.slice() : [];
                updated[0] = { name, phone, relation: relation || 'Emergency Contact 1', isTestMode };
                if (phone2) {
                    updated[1] = { name: (updated[1] && updated[1].name) || 'Emergency Contact 2', phone: phone2, relation: 'Emergency Contact 2', isTestMode };
                } else if (updated.length > 1) {
                    updated.splice(1, 1);
                }
                profile.emergencyContacts = updated;
                safeStorageSet('argus_user_profile', JSON.stringify(profile));
            }
        } catch (e) {}

        if (errorDiv) errorDiv.style.display = 'none';

        speakSOS(`Emergency contact ${name} saved successfully.`);
        openSOSCountdownWorkflow(contactObj);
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

            const resolveCachedOrDefault = (fallbackReason) => {
                const cached = getLastKnownLocation();
                if (cached) {
                    finish({
                        location: { latitude: cached.latitude, longitude: cached.longitude, accuracy: cached.accuracy },
                        isCached: true,
                        message: 'GPS unavailable; using last known location'
                    });
                    return;
                }
                finish({
                    location: { latitude: 0, longitude: 0, accuracy: null },
                    isCached: false,
                    isFallbackDefault: true,
                    message: fallbackReason
                });
            };

            if (typeof navigator === 'undefined' || !navigator.geolocation) {
                resolveCachedOrDefault('Geolocation not supported by device');
                return;
            }

            const overallBudgetMs = Math.max(100, Number(timeoutMs) || 4000) + 1500;
            hardGuardTimer = setTimeout(() => {
                resolveCachedOrDefault('GPS timed out; using fallback coordinates');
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
                            isCached: false,
                            message: 'Acquired live GPS coordinates'
                        });
                    },
                    (err) => {
                        const cached = getLastKnownLocation();
                        if (cached) {
                            finish({
                                location: { latitude: cached.latitude, longitude: cached.longitude, accuracy: cached.accuracy },
                                isCached: true,
                                message: 'GPS unavailable; using last known location'
                            });
                            return;
                        }
                        // Attempt OS cached location before falling back safely
                        navigator.geolocation.getCurrentPosition(
                            (cachedPos) => {
                                const lat = Number(cachedPos.coords.latitude);
                                const lng = Number(cachedPos.coords.longitude);
                                const acc = cachedPos.coords.accuracy;
                                saveLastKnownLocation(lat, lng, acc);
                                finish({
                                    location: { latitude: lat, longitude: lng, accuracy: acc },
                                    isCached: true,
                                    message: 'Using device cached GPS coordinates'
                                });
                            },
                            () => {
                                resolveCachedOrDefault(`GPS unavailable (${(err && err.message) || 'denied'}); using fallback coordinates`);
                            },
                            { enableHighAccuracy: false, timeout: 1200, maximumAge: 86400000 }
                        );
                    },
                    { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 }
                );
            } catch (e) {
                resolveCachedOrDefault('Geolocation unavailable; using fallback coordinates');
            }
        });
    }

    /**
     * Reusable n8n Emergency SOS Webhook sender.
     * Builds exact case-sensitive payload and posts to n8n with 10s timeout and 2s/4s/8s retry backoff.
     * Logs ONLY non-sensitive request metadata and HTTP status codes.
     */
    async function sendSOS(userName, lat, lng, contact1, contact2, options = {}) {
        const url = options.webhookUrl || N8N_SOS_WEBHOOK_URL;
        const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Number(options.timeoutMs) : SOS_REQUEST_TIMEOUT_MS;
        const retryDelays = Array.isArray(options.retryDelaysMs) ? options.retryDelaysMs : SOS_RETRY_BACKOFF_MS;
        const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
        const sleepFn = typeof options.sleepFn === 'function' ? options.sleepFn : sleep;

        const payload = {
            user_name: (typeof userName === 'string' && userName.trim()) ? userName.trim() : 'Argus User',
            location: formatLocationString(lat, lng),
            contact_1: normalizePhoneE164(contact1),
            contact_2: normalizePhoneE164(contact2)
        };

        if (!fetchImpl) {
            console.warn('[ArgusSOS] Webhook failed: fetch unavailable');
            return { ok: false, status: 0, attempts: 0, error: 'Fetch API unavailable', payload };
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
                console.info(`[ArgusSOS] POST ${url} (attempt ${attemptNum}/${totalAttempts})`);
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

                console.info(`[ArgusSOS] Webhook response status: ${lastStatus}`);

                if (response && (response.status === 200 || response.ok)) {
                    try {
                        if (typeof response.json === 'function') {
                            responseData = await response.json();
                        }
                    } catch (e) {}

                    recordSuccessfulSOS();
                    return {
                        ok: true,
                        status: lastStatus || 200,
                        attempts: attemptNum,
                        payload,
                        data: responseData
                    };
                }

                lastError = `HTTP ${lastStatus || 'non-2xx'}`;
                console.warn(`[ArgusSOS] Webhook attempt ${attemptNum} returned non-2xx status: ${lastStatus}`);
            } catch (err) {
                const isTimeout = Boolean(err && err.name === 'AbortError');
                lastError = isTimeout ? 'Request timed out (10s)' : 'Network error';
                lastStatus = 0;
                console.warn(`[ArgusSOS] Webhook attempt ${attemptNum} failed: ${isTimeout ? 'timeout' : 'network_error'}`);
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
            error: lastError,
            payload
        };
    }

    async function executeSOSDispatch(dispatchOptions = {}) {
        if (isSOSDispatching) return false;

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
                '✓ SOS ALREADY SENT',
                'SOS sent. Alerting your emergency contacts.',
                `Duplicate SOS ignored during 60s safety cooldown (${waitSec}s remaining).`
            );
            return false;
        }

        isSOSDispatching = true;

        if (sosCountdownTimer) {
            clearInterval(sosCountdownTimer);
            sosCountdownTimer = null;
        }

        const ctx = getSOSEscalationContext();
        if (!ctx.contact_1) {
            isSOSDispatching = false;
            openContactSetupModal(false);
            return false;
        }

        const overlay = getEl('sos-modal-overlay');
        const modalTitle = getEl('sos-modal-title');
        const setupView = getEl('sos-setup-view');
        const countdownView = getEl('sos-countdown-view');
        const resultView = getEl('sos-result-view');
        const badge = getEl('sos-result-badge');
        const locInfo = getEl('sos-location-info');
        const retryBtn = getEl('btn-sos-retry');

        if (overlay) overlay.classList.add('active');
        if (modalTitle) modalTitle.innerText = '🚨 Dispatching Emergency SOS...';
        if (setupView) setupView.style.display = 'none';
        if (countdownView) countdownView.style.display = 'none';
        if (resultView) resultView.style.display = 'block';
        if (retryBtn) retryBtn.style.display = 'none';

        renderSOSBadge(
            badge,
            'sos-alert-warning',
            '⏳ Dispatching...',
            'Acquiring live GPS and sending SOS alert...'
        );
        if (locInfo) locInfo.innerText = '📍 Acquiring device location...';

        speakSOS('Triggering emergency SOS. Alerting your emergency contacts.');

        try {
            const locResult = await acquireDeviceLocation(4000);
            if (locInfo) locInfo.innerText = `📍 ${locResult.message}`;

            const lat = locResult && locResult.location ? locResult.location.latitude : null;
            const lng = locResult && locResult.location ? locResult.location.longitude : null;

            const sendResult = await sendSOS(
                ctx.user_name,
                lat,
                lng,
                ctx.contact_1,
                ctx.contact_2,
                dispatchOptions
            );

            if (sendResult.ok) {
                if (modalTitle) modalTitle.innerText = '✓ Emergency SOS Sent';
                if (retryBtn) retryBtn.style.display = 'none';
                const extraMsg = (sendResult.data && typeof sendResult.data.message === 'string' && sendResult.data.message.trim())
                    ? sendResult.data.message.trim()
                    : '';
                renderSOSBadge(
                    badge,
                    'sos-alert-success',
                    '✓ SOS SENT',
                    'SOS sent. Alerting your emergency contacts.',
                    extraMsg && extraMsg !== 'SOS sent. Alerting your emergency contacts.' ? extraMsg : ''
                );
                speakSOS('SOS sent. Alerting your emergency contacts.');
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
                '✗ SOS DISPATCH FAILED',
                `Unable to send SOS alert after ${sendResult.attempts} attempts (${sendResult.error || 'error'}).`,
                'Press Retry SOS or dial 112 immediately if this is an emergency.'
            );
            speakSOS('Emergency SOS failed to dispatch. Press Retry SOS or dial 112 immediately.');
            return false;
        } catch (unexpectedErr) {
            if (modalTitle) modalTitle.innerText = '⚠️ Emergency SOS Error';
            if (retryBtn) retryBtn.style.display = 'inline-flex';
            renderSOSBadge(
                badge,
                'sos-alert-danger',
                '✗ NETWORK ERROR',
                'Unable to reach emergency webhook. If in immediate danger, dial 112 now.'
            );
            speakSOS('Network error dispatching emergency SOS. Press Retry SOS or dial 112 if in danger.');
            return false;
        } finally {
            isSOSDispatching = false;
        }
    }

    function retrySOS(options = {}) {
        return executeSOSDispatch(options);
    }

    function triggerEmergencySOS(options = {}) {
        const cooldownMs = getSOSCooldownRemainingMs();
        if (cooldownMs > 0) {
            return executeSOSDispatch(options);
        }

        const contact = getSavedEmergencyContact();
        if (!contact) {
            openContactSetupModal(false);
            return Promise.resolve(false);
        }

        return executeSOSDispatch(options);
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
            triggerEmergencySOS(options);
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

        window.getSavedEmergencyContact = getSavedEmergencyContact;
        window.getSOSEscalationContext = getSOSEscalationContext;
        window.normalizePhoneE164 = normalizePhoneE164;
        window.sendSOS = sendSOS;
        window.retrySOS = retrySOS;
        window.triggerEmergencySOS = triggerEmergencySOS;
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
        N8N_SOS_WEBHOOK_URL,
        SOS_REQUEST_TIMEOUT_MS,
        SOS_RETRY_BACKOFF_MS,
        SOS_COOLDOWN_MS,
        normalizePhoneE164,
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
        _resetCooldownForTests: () => {
            lastSuccessfulSOSTimestamp = 0;
            shakeTimestamps = [];
            lastShakePeakAt = 0;
            try {
                if (typeof localStorage !== 'undefined') localStorage.removeItem(LAST_SOS_SENT_KEY);
            } catch (e) {}
        }
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = exported;
    }
})(typeof window !== 'undefined' ? window : globalThis);
