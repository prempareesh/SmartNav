/**
 * Emergency SOS Modal Controller for SmartNav / Argus.AI
 * Preserves global handlers for inline onclick attributes and voice triggers.
 */
(function (root) {
    'use strict';

    let sosCountdownTimer = null;
    let sosCountdownRemaining = 5;
    let isSOSDispatching = false;

    function getEl(id) {
        return typeof document !== 'undefined' ? document.getElementById(id) : null;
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

    function getSavedEmergencyContact() {
        try {
            const raw = localStorage.getItem('argus_emergency_contact');
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && parsed.phone && parsed.phone.startsWith('+')) {
                return parsed;
            }
            return null;
        } catch (e) {
            return null;
        }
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
        const relationInput = getEl('sos-input-relation');
        const testToggle = getEl('sos-input-test-mode');

        if (contact && isEditing) {
            if (nameInput) nameInput.value = contact.name || '';
            if (phoneInput) phoneInput.value = contact.phone || '';
            if (relationInput) relationInput.value = contact.relation || '';
            if (testToggle) testToggle.checked = (contact.isTestMode !== false);
        } else if (!contact) {
            if (nameInput) nameInput.value = '';
            if (phoneInput) phoneInput.value = '';
            if (relationInput) relationInput.value = '';
            if (testToggle) testToggle.checked = true;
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
                modePill.innerText = '🧪 Test Mode Active (Safe Simulation)';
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
        const phone = (getEl('sos-input-phone')?.value || '').trim().replace(/[\s\-()]/g, '');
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

        const contactObj = { name, phone, relation, isTestMode };
        localStorage.setItem('argus_emergency_contact', JSON.stringify(contactObj));
        if (errorDiv) errorDiv.style.display = 'none';

        speakSOS(`Emergency contact ${name} saved successfully.`);
        openSOSCountdownWorkflow(contactObj);
        return true;
    }

    function acquireDeviceLocation(timeoutMs = 4000) {
        return new Promise((resolve) => {
            if (typeof navigator === 'undefined' || !navigator.geolocation) {
                resolve({ location: null, message: 'Geolocation not supported by device' });
                return;
            }
            navigator.geolocation.getCurrentPosition(
                (position) => {
                    resolve({
                        location: {
                            latitude: position.coords.latitude,
                            longitude: position.coords.longitude,
                            accuracy: position.coords.accuracy
                        },
                        message: 'Acquired live GPS coordinates'
                    });
                },
                (err) => {
                    resolve({ location: null, message: `GPS unavailable: ${err.message}` });
                },
                { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 10000 }
            );
        });
    }

    async function executeSOSDispatch() {
        if (isSOSDispatching) return false;
        isSOSDispatching = true;

        if (sosCountdownTimer) {
            clearInterval(sosCountdownTimer);
            sosCountdownTimer = null;
        }

        const contact = getSavedEmergencyContact();
        if (!contact) {
            isSOSDispatching = false;
            openContactSetupModal(false);
            return false;
        }

        const modalTitle = getEl('sos-modal-title');
        const setupView = getEl('sos-setup-view');
        const countdownView = getEl('sos-countdown-view');
        const resultView = getEl('sos-result-view');
        const badge = getEl('sos-result-badge');
        const locInfo = getEl('sos-location-info');

        if (modalTitle) modalTitle.innerText = '🚨 Dispatching Emergency Alert...';
        if (setupView) setupView.style.display = 'none';
        if (countdownView) countdownView.style.display = 'none';
        if (resultView) resultView.style.display = 'block';

        renderSOSBadge(
            badge,
            'sos-alert-warning',
            '⏳ Dispatching...',
            'Inquiring GPS and submitting SOS request to backend...'
        );
        if (locInfo) locInfo.innerText = '📍 Acquiring device location...';

        speakSOS('Submitting emergency alert. Please hold.');

        const locResult = await acquireDeviceLocation(4000);
        if (locInfo) locInfo.innerText = `📍 ${locResult.message}`;

        try {
            const response = await fetch('/api/sos', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contactName: contact.name,
                    phoneNumber: contact.phone,
                    location: locResult.location,
                    isTestMode: !!contact.isTestMode
                })
            });

            const data = await response.json();

            if (response.ok && data.success) {
                if (data.isTestMode) {
                    renderSOSBadge(
                        badge,
                        'sos-alert-success',
                        '✓ TEST MODE SUCCESS',
                        data.message,
                        `Simulated recipient: ${data.recipient}`
                    );
                    speakSOS('Test Mode: Simulated emergency alert processed successfully. No real message sent.');
                } else {
                    renderSOSBadge(
                        badge,
                        'sos-alert-success',
                        '✓ ACCEPTED BY PROVIDER',
                        data.message,
                        `Message SID: ${data.messageSid || 'N/A'} • Provider Status: ${data.providerStatus || 'Queued'}`
                    );
                    speakSOS('Emergency alert accepted by WhatsApp provider. Delivery in progress.');
                }
            } else if (data.status === 'not_configured') {
                renderSOSBadge(
                    badge,
                    'sos-alert-warning',
                    '⚠️ REAL WHATSAPP NOT CONFIGURED',
                    data.error,
                    'Tip: You can enable Test Mode in settings to verify the emergency workflow safely.'
                );
                speakSOS('Real WhatsApp sending is not configured on server. Check Vercel environment variables.');
            } else {
                renderSOSBadge(
                    badge,
                    'sos-alert-danger',
                    '✗ ALERT DISPATCH FAILED',
                    data.error || 'Failed to dispatch alert.',
                    `Recipient: ${contact.phone}`
                );
                speakSOS('Emergency alert failed to dispatch. Dial 112 immediately if this is an emergency.');
            }
            return true;
        } catch (networkErr) {
            renderSOSBadge(
                badge,
                'sos-alert-danger',
                '✗ NETWORK ERROR',
                `Unable to contact server: ${networkErr.message}. If in immediate danger, dial 112 now.`
            );
            speakSOS('Network error connecting to emergency server. Dial 112 if in danger.');
            return false;
        } finally {
            isSOSDispatching = false;
        }
    }

    function triggerEmergencySOS() {
        const contact = getSavedEmergencyContact();
        if (!contact) {
            openContactSetupModal(false);
        } else {
            openSOSCountdownWorkflow(contact);
        }
    }

    function openProfileModalSafe() {
        if (typeof window !== 'undefined' && window.argusProfileUI && typeof window.argusProfileUI.openModal === 'function') {
            window.argusProfileUI.openModal();
        }
    }

    if (typeof window !== 'undefined') {
        window.addEventListener('keydown', (e) => {
            const overlay = getEl('sos-modal-overlay');
            if (e.key === 'Escape' && overlay && overlay.classList.contains('active')) {
                cancelSOS(true);
            }
        });

        window.getSavedEmergencyContact = getSavedEmergencyContact;
        window.triggerEmergencySOS = triggerEmergencySOS;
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
        getSavedEmergencyContact,
        triggerEmergencySOS,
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
        _hasActiveTimer: () => Boolean(sosCountdownTimer)
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = exported;
    }
})(typeof window !== 'undefined' ? window : globalThis);
