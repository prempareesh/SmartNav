(function () {
    'use strict';

    const video = document.getElementById('camera-video');
    const canvas = document.getElementById('camera-canvas');
    const context = canvas.getContext('2d');
    const stage = document.getElementById('camera-stage');
    const placeholder = document.getElementById('camera-placeholder');
    const loadingIndicator = document.getElementById('loading-indicator');
    const statusEl = document.getElementById('detection-status');
    const directionEl = document.getElementById('direction-readout');
    const healthEl = document.getElementById('detector-health');
    const langSelect = document.getElementById('staircase-language-select');
    const startButton = document.getElementById('start-detection');
    const analyzeNowButton = document.getElementById('analyze-now');
    const stopButton = document.getElementById('stop-detection');
    const voiceGuidance = document.getElementById('voice-guidance');

    const ANALYZE_ENDPOINT = '/api/staircase/analyze';
    const REQUEST_TIMEOUT_MS = 15000;
    const POLL_DELAY_MS = 4500;
    const ERROR_RETRY_DELAY_MS = 3200;

    const UI_TEXT = {
        en: {
            placeholder_idle: 'Start detection to open the camera preview and check for stairs.',
            off: 'Staircase Detection is off.',
            waiting_cam: 'Waiting for camera permission...',
            active_checking: 'Camera active. Analyzing view for staircases...',
            analyzing: 'Analyzing view...',
            loading_hint: 'Sending frame to NVIDIA Vision AI...',
            no_stairs: 'No staircase observed in this view.',
            unclear: 'Camera view is unclear or ambiguous. Check carefully.',
            unavailable: 'Staircase detection is unavailable. Do not rely on it.',
            upstairs: 'Staircase observed: going UP',
            downstairs: 'Staircase observed: going DOWN',
            unknown_dir: 'Possible stairs observed (direction uncertain)',
            dir_waiting: 'Waiting to start.',
            dir_none: 'Direction: None detected',
            dir_unknown: 'Direction: Unknown / Uncertain',
            pos_prefix: 'Position',
            pos_names: { ahead: 'ahead', left: 'on your left', right: 'on your right', center: 'ahead', unknown: 'unknown' },
            perm_denied: 'Camera permission denied. Allow camera access in browser settings, then retry.',
            cam_timeout: 'Camera permission request timed out. Dismiss the browser prompt and retry.',
            cam_pending: 'Camera request is still pending. Dismiss the browser prompt before retrying.',
            cam_unavailable: 'Camera unavailable. Check that a camera is connected and not in use by another app.',
            cam_no_frame: 'Camera started but did not provide a usable frame. Please retry.',
            cam_failed: 'Camera could not be started. Check permissions and camera availability.',
            canceled: 'Camera startup canceled. Any late stream has been stopped.',
            stopped_voice: 'Staircase detection stopped.',
            started_voice: 'Staircase detection started. Analyzing your view.'
        },
        te: {
            placeholder_idle: 'కెమెరా ప్రివ్యూ తెరచి మెట్లను తనిఖీ చేయడానికి గుర్తింపును ప్రారంభించండి.',
            off: 'మెట్ల గుర్తింపు ఆఫ్‌లో ఉంది.',
            waiting_cam: 'కెమెరా అనుమతి కోసం వేచి ఉంది...',
            active_checking: 'కెమెరా సిద్ధంగా ఉంది. మెట్ల కోసం పరిశీలిస్తోంది...',
            analyzing: 'దృశ్యాన్ని విశ్లేషిస్తోంది...',
            loading_hint: 'ఎన్‌విడియా విజన్ ఏఐకు ఫ్రేమ్ పంపుతోంది...',
            no_stairs: 'ఈ దృశ్యంలో మెట్లు కనిపించలేదు.',
            unclear: 'కెమెరా దృశ్యం అస్పష్టంగా లేదా సందేహాస్పదంగా ఉంది.',
            unavailable: 'మెట్ల గుర్తింపు అందుబాటులో లేదు. దీనిపై ఆధారపడవద్దు.',
            upstairs: 'మెట్లు గుర్తించబడ్డాయి: పైకి వెళ్తున్నాయి',
            downstairs: 'మెట్లు గుర్తించబడ్డాయి: కిందికి వెళ్తున్నాయి',
            unknown_dir: 'మెట్లు ఉండవచ్చు (దిశ స్పష్టంగా లేదు)',
            dir_waiting: 'ప్రారంభం కోసం వేచి ఉంది.',
            dir_none: 'దిశ: మెట్లు కనిపించలేదు',
            dir_unknown: 'దిశ: అస్పష్టం / తెలియదు',
            pos_prefix: 'స్థానం',
            pos_names: { ahead: 'ముందు', left: 'ఎడమవైపు', right: 'కుడివైపు', center: 'ముందు', unknown: 'తెలియదు' },
            perm_denied: 'కెమెరా అనుమతి నిరాకరించబడింది. బ్రౌజర్ సెట్టింగ్స్‌లో అనుమతి ఇచ్చి మళ్లీ ప్రయత్నించండి.',
            cam_timeout: 'కెమెరా అనుమతి సమయం ముగిసింది. బ్రౌజర్ ప్రాంప్ట్ మూసి మళ్లీ ప్రయత్నించండి.',
            cam_pending: 'కెమెరా అనుమతి అభ్యర్థన ఇంకా పెండింగ్‌లో ఉంది.',
            cam_unavailable: 'కెమెరా అందుబాటులో లేదు. కెమెరా కనెక్ట్ అయ్యిందా లేదా తనిఖీ చేయండి.',
            cam_no_frame: 'కెమెరా ప్రారంభమైంది కానీ ఫ్రేమ్ అందలేదు. దయచేసి మళ్లీ ప్రయత్నించండి.',
            cam_failed: 'కెమెరా ప్రారంభించలేకపోయాము. అనుమతులను తనిఖీ చేయండి.',
            canceled: 'కెమెరా ప్రారంభం రద్దు చేయబడింది.',
            stopped_voice: 'మెట్ల గుర్తింపు ఆపివేయబడింది.',
            started_voice: 'మెట్ల గుర్తింపు ప్రారంభమైంది. దృశ్యాన్ని పరిశీలిస్తున్నాను.'
        },
        hi: {
            placeholder_idle: 'कैमरा प्रीव्यू खोलने और सीढ़ियों की जांच करने के लिए पहचान शुरू करें।',
            off: 'सीढ़ी पहचान बंद है।',
            waiting_cam: 'कैमरा अनुमति की प्रतीक्षा है...',
            active_checking: 'कैमरा चालू है। सीढ़ियों की जांच की जा रही है...',
            analyzing: 'दृश्य का विश्लेषण हो रहा है...',
            loading_hint: 'एनवीडिया विज़न एआई को फ़्रेम भेजा जा रहा है...',
            no_stairs: 'इस दृश्य में कोई सीढ़ी दिखाई नहीं दी।',
            unclear: 'कैमरा दृश्य अस्पष्ट या अनिश्चित है। सावधानी से जांचें।',
            unavailable: 'सीढ़ी पहचान उपलब्ध नहीं है। इस पर निर्भर न रहें।',
            upstairs: 'सीढ़ियाँ दिखीं: ऊपर की ओर',
            downstairs: 'सीढ़ियाँ दिखीं: नीचे की ओर',
            unknown_dir: 'संभावित सीढ़ियाँ दिखीं (दिशा अनिश्चित)',
            dir_waiting: 'शुरू होने की प्रतीक्षा है।',
            dir_none: 'दिशा: कोई सीढ़ी नहीं मिली',
            dir_unknown: 'दिशा: अनिश्चित / स्पष्ट नहीं',
            pos_prefix: 'स्थिति',
            pos_names: { ahead: 'सामने', left: 'बाईं ओर', right: 'दाईं ओर', center: 'सामने', unknown: 'अज्ञात' },
            perm_denied: 'कैमरा अनुमति अस्वीकार कर दी गई है। कृपया ब्राउज़र सेटिंग्स में अनुमति दें।',
            cam_timeout: 'कैमरा अनुमति का समय समाप्त हो गया। कृपया पुनः प्रयास करें।',
            cam_pending: 'कैमरा अनुमति अनुरोध अभी लंबित है।',
            cam_unavailable: 'कैमरा उपलब्ध नहीं है। जांचें कि कैमरा जुड़ा है और किसी अन्य ऐप में उपयोग नहीं हो रहा है।',
            cam_no_frame: 'कैमरा शुरू हुआ लेकिन फ़्रेम प्राप्त नहीं हुआ। कृपया पुनः प्रयास करें।',
            cam_failed: 'कैमरा शुरू नहीं हो सका। अनुमतियां जांचें।',
            canceled: 'कैमरा स्टार्टअप रद्द कर दिया गया।',
            stopped_voice: 'सीढ़ी पहचान बंद कर दी गई है।',
            started_voice: 'सीढ़ी पहचान शुरू हो गई है। दृश्य की जांच कर रहे हैं।'
        }
    };

    function readInitialLanguage() {
        try {
            const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('argus_language_preference') : null;
            if (stored === 'te' || stored === 'hi' || stored === 'en') return stored;
        } catch (e) {}
        return 'en';
    }

    let activeLanguage = readInitialLanguage();
    if (langSelect) {
        langSelect.value = activeLanguage;
    }

    let stream = null;
    let isActive = false;
    let isStarting = false;
    let isHealthy = false;
    let hasResponse = false;
    let cameraErrorMessage = '';
    let apiErrorMessage = '';
    let requestInFlight = false;
    let activeRequestToken = null;
    let requestController = null;
    let pollTimer = null;
    let renderFrame = null;
    let generation = 0;
    let latestOverlay = null;
    let decision = null;
    let captureCanvas = null;

    const cameraSession = new window.ArgusCameraSession.CameraSession(
        navigator.mediaDevices || null,
        {
            timeoutMs: 15000,
            onPendingChange: updateControls
        }
    );

    function t(key) {
        const dict = UI_TEXT[activeLanguage] || UI_TEXT.en;
        return dict[key] || UI_TEXT.en[key] || '';
    }

    function setStatus(message) {
        statusEl.textContent = message;
    }

    function speak(message, langOverride = null) {
        if (!voiceGuidance.checked || !message) return;
        const clean = String(message).replace(/[*#_~`]/g, '').trim();
        if (!clean || typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
            return;
        }
        const targetLang = langOverride || activeLanguage || 'en';
        const bcp47 = targetLang === 'te' ? 'te-IN' : targetLang === 'hi' ? 'hi-IN' : 'en-IN';
        try {
            if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
                window.speechSynthesis.cancel();
            }
            const utterance = new SpeechSynthesisUtterance(clean);
            utterance.lang = bcp47;
            utterance.rate = 0.98;
            const voices = typeof window.speechSynthesis.getVoices === 'function' ? window.speechSynthesis.getVoices() : [];
            if (voices && voices.length > 0) {
                const match = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(targetLang));
                if (match) utterance.voice = match;
            }
            window.speechSynthesis.speak(utterance);
        } catch (e) {}
    }

    function setLoading(loading) {
        if (loadingIndicator) {
            loadingIndicator.hidden = !loading;
            if (loading) loadingIndicator.textContent = t('analyzing');
        }
        if (analyzeNowButton) {
            analyzeNowButton.disabled = !isActive || isStarting || loading;
        }
    }

    function updateControls() {
        startButton.disabled = isStarting || isActive || cameraSession.isPending;
        stopButton.disabled = !(isStarting || isActive || cameraSession.isPending);
        if (analyzeNowButton) {
            analyzeNowButton.disabled = !isActive || isStarting || requestInFlight;
        }
        startButton.setAttribute('aria-pressed', String(isActive || isStarting));

        healthEl.classList.toggle('is-error', Boolean(cameraErrorMessage || (hasResponse && !isHealthy)));
        if (cameraErrorMessage) {
            healthEl.textContent = cameraErrorMessage;
        } else if (isActive && requestInFlight && !hasResponse) {
            healthEl.textContent = t('loading_hint');
        } else if (isActive && isHealthy) {
            healthEl.textContent = 'NVIDIA Vision active. Multi-frame confirmation guards spoken alerts.';
        } else if (isActive && hasResponse) {
            healthEl.textContent = apiErrorMessage || t('unavailable');
        } else if (isStarting) {
            healthEl.textContent = t('waiting_cam');
        } else if (cameraSession.isPending) {
            healthEl.textContent = t('cam_pending');
        } else {
            healthEl.textContent = 'NVIDIA Vision staircase analyzer ready. Not started yet.';
        }
    }

    function drawOverlayHud() {
        if (!latestOverlay || !canvas.width || !canvas.height) return;
        const pad = 16;
        const text = latestOverlay.banner;
        if (!text) return;
        context.save();
        context.font = `700 ${Math.max(15, Math.round(canvas.width / 40))}px Inter, Arial, sans-serif`;
        const metrics = context.measureText(text);
        const boxW = Math.min(canvas.width - pad * 2, metrics.width + 28);
        const boxH = 40;
        context.fillStyle = latestOverlay.color || 'rgba(20, 18, 16, 0.85)';
        context.fillRect(pad, pad, boxW, boxH);
        context.strokeStyle = '#FF6B1A';
        context.lineWidth = 2;
        context.strokeRect(pad, pad, boxW, boxH);
        context.fillStyle = '#FFFFFF';
        context.fillText(text, pad + 14, pad + 26, boxW - 28);
        context.restore();
    }

    function drawFrame() {
        if (!isActive) return;
        if (video.videoWidth && video.videoHeight) {
            if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                stage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
            }
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            drawOverlayHud();
        }
        renderFrame = requestAnimationFrame(drawFrame);
    }

    function captureFrameDataUrl() {
        const minReady = typeof HTMLMediaElement !== 'undefined' ? HTMLMediaElement.HAVE_CURRENT_DATA : 2;
        if (video.readyState < minReady || !video.videoWidth || !video.videoHeight) {
            throw new Error('Camera frame is not ready.');
        }
        if (!captureCanvas) captureCanvas = document.createElement('canvas');
        const targetW = Math.min(448, video.videoWidth);
        const targetH = Math.max(1, Math.round(targetW * video.videoHeight / video.videoWidth));
        captureCanvas.width = targetW;
        captureCanvas.height = targetH;
        const captureCtx = captureCanvas.getContext('2d', { alpha: false }) || captureCanvas.getContext('2d');
        captureCtx.drawImage(video, 0, 0, targetW, targetH);
        const dataUrl = captureCanvas.toDataURL('image/jpeg', 0.7);
        if (!dataUrl || !dataUrl.startsWith('data:image/')) {
            throw new Error('Could not encode JPEG camera frame.');
        }
        return dataUrl;
    }

    function isValidAnalyzePayload(payload) {
        if (!payload || typeof payload !== 'object') return false;
        return ['observed', 'not_detected', 'uncertain'].includes(payload.status) &&
            typeof payload.stairs_detected === 'boolean';
    }

    function waitForVideoFrame(timeoutMs) {
        const minReady = typeof HTMLMediaElement !== 'undefined' ? HTMLMediaElement.HAVE_CURRENT_DATA : 2;
        if (video.readyState >= minReady && video.videoWidth > 0 && video.videoHeight > 0) {
            return Promise.resolve();
        }
        return new Promise((resolve, reject) => {
            let timer;
            let poll;
            const readyEvents = ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'resize'];
            const cleanup = () => {
                clearTimeout(timer);
                clearInterval(poll);
                readyEvents.forEach((ev) => video.removeEventListener(ev, checkReady));
                video.removeEventListener('error', handleError);
            };
            const checkReady = () => {
                if (video.readyState >= minReady && video.videoWidth > 0 && video.videoHeight > 0) {
                    cleanup();
                    resolve();
                }
            };
            const handleError = () => {
                cleanup();
                reject(new Error('Camera stream failed before producing a frame.'));
            };
            readyEvents.forEach((ev) => video.addEventListener(ev, checkReady));
            video.addEventListener('error', handleError);
            poll = setInterval(checkReady, 100);
            timer = setTimeout(() => {
                cleanup();
                reject(new Error('Camera stream did not produce a frame in time.'));
            }, timeoutMs);
            checkReady();
        });
    }

    function formatDirectionReadout(payload) {
        const dict = UI_TEXT[activeLanguage] || UI_TEXT.en;
        if (payload.status === 'observed') {
            const dirLabel = payload.direction === 'downstairs'
                ? dict.downstairs
                : payload.direction === 'upstairs'
                    ? dict.upstairs
                    : dict.unknown_dir;
            const posKey = payload.position || 'unknown';
            const posText = (dict.pos_names && dict.pos_names[posKey]) || posKey;
            return `${dirLabel} (${dict.pos_prefix}: ${posText})`;
        }
        if (payload.status === 'uncertain') {
            return payload.stairs_detected ? dict.unknown_dir : dict.dir_unknown;
        }
        return dict.dir_none;
    }

    function renderResult(payload) {
        isHealthy = true;
        hasResponse = true;
        apiErrorMessage = '';

        const dirText = formatDirectionReadout(payload);
        directionEl.textContent = dirText;
        setStatus(payload.observation || (payload.status === 'not_detected' ? t('no_stairs') : t('unclear')));

        if (payload.status === 'observed') {
            latestOverlay = {
                banner: payload.direction === 'downstairs' ? 'DOWNSTAIRS · CHECK CAREFULLY' : 'UPSTAIRS · CHECK CAREFULLY',
                color: 'rgba(194, 65, 12, 0.92)'
            };
        } else if (payload.status === 'uncertain') {
            latestOverlay = {
                banner: 'STAIRS UNCERTAIN · CHECK CAREFULLY',
                color: 'rgba(180, 83, 9, 0.9)'
            };
        } else {
            latestOverlay = {
                banner: 'NO STAIRS OBSERVED',
                color: 'rgba(20, 18, 16, 0.78)'
            };
        }

        updateControls();
        const decisionResult = decision.update(payload, { lang: activeLanguage });
        if (decisionResult && decisionResult.announcement) {
            speak(decisionResult.announcement, activeLanguage);
        }
    }

    function scheduleFrame(delay) {
        if (!isActive || pollTimer || requestInFlight) return;
        pollTimer = setTimeout(() => {
            pollTimer = null;
            runInference();
        }, delay);
    }

    async function runInference() {
        if (!isActive || requestInFlight) return;
        const currentGeneration = generation;
        const requestToken = {};
        activeRequestToken = requestToken;
        requestInFlight = true;
        setLoading(true);
        updateControls();

        try {
            const imageDataUrl = captureFrameDataUrl();
            if (!isActive || currentGeneration !== generation) return;

            const controller = new AbortController();
            requestController = controller;
            const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

            let response;
            let payload = null;
            try {
                response = await fetch(ANALYZE_ENDPOINT, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        image: imageDataUrl,
                        language: activeLanguage,
                        preferProvider: 'gemini'
                    }),
                    signal: controller.signal
                });
                payload = await response.json().catch(() => null);
            } finally {
                clearTimeout(timeout);
                if (requestController === controller) requestController = null;
            }

            if (!isActive || currentGeneration !== generation) return;
            if (!response.ok || !payload || payload.success === false || !isValidAnalyzePayload(payload)) {
                throw new Error((payload && payload.error) || 'Staircase analysis request failed.');
            }

            renderResult(payload);
        } catch (error) {
            if (!isActive || currentGeneration !== generation) return;
            isHealthy = false;
            hasResponse = true;
            apiErrorMessage = (error && error.name === 'AbortError')
                ? 'Staircase vision request timed out. Retrying...'
                : ((error && error.message) || t('unavailable'));
            latestOverlay = null;
            setStatus(t('unavailable'));
            directionEl.textContent = t('dir_unknown');
            updateControls();
            const decisionResult = decision.update(null, { unavailable: true, lang: activeLanguage });
            if (decisionResult && decisionResult.announcement) {
                speak(decisionResult.announcement, activeLanguage);
            }
        } finally {
            if (activeRequestToken === requestToken) {
                activeRequestToken = null;
                requestInFlight = false;
                setLoading(false);
                updateControls();
            }
            if (activeRequestToken === null && isActive) {
                scheduleFrame(isHealthy ? POLL_DELAY_MS : ERROR_RETRY_DELAY_MS);
            }
        }
    }

    async function startDetection() {
        if (isActive || isStarting) return;
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
            cameraErrorMessage = t('cam_unavailable');
            setStatus(cameraErrorMessage);
            updateControls();
            speak(cameraErrorMessage, activeLanguage);
            return;
        }
        if (cameraSession.isPending) {
            cameraErrorMessage = t('cam_pending');
            setStatus(cameraErrorMessage);
            updateControls();
            return;
        }
        if (typeof window.StaircaseDecision !== 'function') {
            setStatus(t('unavailable'));
            return;
        }

        isStarting = true;
        isHealthy = false;
        hasResponse = false;
        cameraErrorMessage = '';
        apiErrorMessage = '';
        latestOverlay = null;
        const startGeneration = ++generation;
        if (!decision) decision = new window.StaircaseDecision({ lang: activeLanguage });
        else decision.setLanguage(activeLanguage);

        setStatus(t('waiting_cam'));
        directionEl.textContent = t('dir_waiting');
        placeholder.hidden = false;
        placeholder.textContent = t('waiting_cam');
        updateControls();

        try {
            const cameraStream = await cameraSession.start({
                video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
                audio: false
            });
            if (!isStarting || startGeneration !== generation) {
                cameraSession.stop();
                return;
            }
            stream = cameraStream;
            video.srcObject = stream;
            try {
                await video.play();
            } catch (playErr) {
                if (!playErr || playErr.name !== 'AbortError') throw playErr;
            }
            await waitForVideoFrame(5000);
            if (!isStarting || startGeneration !== generation) {
                cameraSession.stop();
                stopStream();
                return;
            }
            isStarting = false;
            isActive = true;
            placeholder.hidden = true;
            drawFrame();
            setStatus(t('active_checking'));
            updateControls();
            speak(t('started_voice'), activeLanguage);
            scheduleFrame(150);
        } catch (error) {
            if (!isStarting || startGeneration !== generation) return;
            cameraSession.stop();
            isStarting = false;
            isActive = false;
            if (error && error.code === 'permission-denied') cameraErrorMessage = t('perm_denied');
            else if (error && error.code === 'timeout') cameraErrorMessage = t('cam_timeout');
            else if (error && error.code === 'pending') cameraErrorMessage = t('cam_pending');
            else if (error && error.code === 'unavailable') cameraErrorMessage = t('cam_unavailable');
            else if (error && /did not produce a frame|failed before producing a frame/i.test(error.message)) cameraErrorMessage = t('cam_no_frame');
            else cameraErrorMessage = t('cam_failed');

            stopStream();
            setStatus(cameraErrorMessage);
            updateControls();
            speak(cameraErrorMessage, activeLanguage);
        }
    }

    function stopStream() {
        if (stream) {
            stream.getTracks().forEach((track) => track.stop());
            stream = null;
        }
        video.pause();
        video.srcObject = null;
        if (renderFrame) cancelAnimationFrame(renderFrame);
        renderFrame = null;
        context.clearRect(0, 0, canvas.width, canvas.height);
        placeholder.hidden = false;
        placeholder.textContent = t('placeholder_idle');
    }

    function stopDetection({ shouldSpeak = true } = {}) {
        if (!isActive && !isStarting && !cameraSession.isPending) return;
        const wasWaiting = isStarting || cameraSession.isPending;
        isActive = false;
        isStarting = false;
        generation += 1;
        if (pollTimer) clearTimeout(pollTimer);
        pollTimer = null;
        if (requestController) requestController.abort();
        requestController = null;
        latestOverlay = null;
        if (decision) decision.reset();
        cameraSession.stop();
        stopStream();
        isHealthy = false;
        hasResponse = false;
        cameraErrorMessage = '';
        apiErrorMessage = '';
        setLoading(false);
        setStatus(wasWaiting ? t('canceled') : t('off'));
        directionEl.textContent = t('dir_waiting');
        updateControls();
        if (shouldSpeak) {
            speak(wasWaiting ? t('canceled') : t('stopped_voice'), activeLanguage);
        }
    }

    if (langSelect) {
        langSelect.addEventListener('change', () => {
            const val = langSelect.value;
            activeLanguage = (val === 'te' || val === 'hi') ? val : 'en';
            if (decision) decision.setLanguage(activeLanguage);
            if (!isActive && !isStarting) {
                setStatus(t('off'));
                directionEl.textContent = t('dir_waiting');
            }
        });
    }

    startButton.addEventListener('click', () => startDetection());
    stopButton.addEventListener('click', () => stopDetection({ shouldSpeak: true }));
    if (analyzeNowButton) {
        analyzeNowButton.addEventListener('click', () => {
            if (!isActive || requestInFlight) return;
            if (pollTimer) {
                clearTimeout(pollTimer);
                pollTimer = null;
            }
            runInference();
        });
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden && isActive) {
            stopDetection({ shouldSpeak: false });
        }
    });
    window.addEventListener('beforeunload', () => stopDetection({ shouldSpeak: false }));

    updateControls();
})();
