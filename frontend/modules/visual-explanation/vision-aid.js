/**
 * Shared VisionAid AI Multimodal Controller
 * Used by both /frontend/modules/visual-explanation/index.html and /backend/python/visual-explanation/index.html
 */
(function () {
    'use strict';

    const video = document.getElementById('video');
    const imagePreview = document.getElementById('image-preview');
    const canvas = document.getElementById('canvas');
    const scanBtn = document.getElementById('scan-btn');
    const scanner = document.getElementById('scanner');
    const resultText = document.getElementById('result-text');
    const speakBtn = document.getElementById('speak-btn');
    const modeBtns = document.querySelectorAll('.mode-btn');
    const aiEngineTag = document.getElementById('ai-engine-tag');
    const confidenceInfo = document.getElementById('confidence-info');
    const voiceToggle = document.getElementById('voice-toggle');
    const customQuestionInput = document.getElementById('custom-question');
    const suggestionChips = document.querySelectorAll('.suggestion-chip');
    const btnSourceCamera = document.getElementById('btn-source-camera');
    const btnSourceUpload = document.getElementById('btn-source-upload');
    const fileInput = document.getElementById('file-input');
    const cameraStatus = document.getElementById('camera-status');

    let currentMode = 'scene';
    let currentSource = 'camera';
    let uploadedImageBase64 = null;
    let activeStream = null;
    let isAnalyzing = false;
    let cocoModel = null;
    let isCocoLoading = false;
    let autoScanTriggered = false;

    const ALLOWED_MODES = new Set(['scene', 'medicine', 'document', 'navigation']);
    const vaShared = (typeof window !== 'undefined' && window.ArgusShared) ? window.ArgusShared : null;

    function getSavedLang() {
        try {
            const raw = localStorage.getItem('argus_language_preference');
            if (raw === 'te' || raw === 'hi' || raw === 'en') return raw;
        } catch (e) {}
        return vaShared && vaShared.language ? vaShared.language.getSaved() : 'en';
    }

    function vaT(key, fallback, vars = {}) {
        const lang = getSavedLang();
        if (vaShared && vaShared.i18n) {
            const val = vaShared.i18n.t(key, lang, vars);
            if (val) return val;
        }
        return String(fallback || '').replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ''));
    }

    function applyVisionAidLocalization() {
        const hubLink = document.getElementById('hub-link');
        if (hubLink) hubLink.textContent = vaT('va_back', '← ARGUS HUB');
        if (btnSourceCamera) {
            const span = btnSourceCamera.querySelector && btnSourceCamera.querySelector('span');
            if (span) span.textContent = vaT('va_btn_camera', '📷 Live Camera');
        }
        if (btnSourceUpload) {
            const span = btnSourceUpload.querySelector && btnSourceUpload.querySelector('span');
            if (span) span.textContent = vaT('va_btn_upload', '📁 Upload Image');
        }
        if (scanBtn && !isAnalyzing) {
            scanBtn.textContent = vaT('va_scan_btn', '⚡ SCAN FOR AI ANALYSIS');
        }
        if (speakBtn) {
            speakBtn.textContent = vaT('va_replay', '🔊 Replay Speech');
        }
        if (modeBtns && typeof modeBtns.forEach === 'function') {
            modeBtns.forEach((btn) => {
                const label = btn.querySelector && btn.querySelector('.label');
                if (label && btn.dataset && btn.dataset.mode) {
                    const key = `va_mode_${btn.dataset.mode}`;
                    const localized = vaT(key, label.textContent);
                    if (localized) label.textContent = localized;
                }
            });
        }
    }

    function applyUrlTaskParams() {
        if (typeof window === 'undefined' || !window.location) return { autoScan: false };
        const params = new URLSearchParams(window.location.search || '');
        const modeParam = (params.get('mode') || '').toLowerCase().trim();
        const promptParam = (params.get('prompt') || '').replace(/[<>]/g, '').trim();
        const autoScan = params.get('autoScan') === '1' || params.get('autoScan') === 'true';

        if (ALLOWED_MODES.has(modeParam)) {
            currentMode = modeParam;
            modeBtns.forEach((btn) => {
                btn.classList.toggle('active', btn.dataset.mode === modeParam);
            });
            if (confidenceInfo) {
                confidenceInfo.innerText = `Mode: ${currentMode.toUpperCase()}`;
            }
        }

        if (promptParam && customQuestionInput) {
            customQuestionInput.value = promptParam.slice(0, 300);
        }

        return { autoScan };
    }

    async function triggerScanAnalysis() {
        if (isAnalyzing) return false;

        isAnalyzing = true;
        if (scanBtn) {
            scanBtn.disabled = true;
            scanBtn.textContent = vaT('va_analyzing_btn', '⚙️ ANALYZING SCENE...');
        }
        if (scanner) scanner.style.display = 'block';
        if (resultText) {
            resultText.innerText = vaT('va_analyzing_panel', 'VisionAid AI is analyzing the image with NVIDIA NIM... Please hold.');
        }
        const waitMsg = vaT('va_analyzing_wait', 'Analyzing image. Please wait.');
        speak(waitMsg);

        const imageBase64 = getValidatedImageBase64();
        const customQuestion = (customQuestionInput && customQuestionInput.value ? customQuestionInput.value : '').trim();

        try {
            const answer = await performMultimodalAnalysis(imageBase64, customQuestion);
            if (resultText) resultText.innerText = answer;
            speak(answer);
            if (speakBtn) speakBtn.style.display = 'inline-flex';
            return true;
        } catch (err) {
            console.error('Analysis exception:', err);
            const msg = vaT('va_err_prefix', `Unable to complete analysis: ${err.message}. Please check connection and try again.`, { err: err.message });
            if (resultText) resultText.innerText = msg;
            speak(msg);
            if (confidenceInfo) confidenceInfo.innerText = vaT('va_failed_info', 'Analysis failed');
            return false;
        } finally {
            isAnalyzing = false;
            if (scanBtn) {
                scanBtn.disabled = false;
                scanBtn.textContent = vaT('va_scan_btn', '⚡ SCAN FOR AI ANALYSIS');
            }
            if (scanner) scanner.style.display = 'none';
        }
    }

    async function initCamera(shouldAutoScan = false) {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            if (cameraStatus) cameraStatus.innerText = vaT('va_cam_perm_req', 'Camera Permission Required');
            if (resultText) {
                resultText.innerText = vaT('va_cam_unavailable', "Camera access unavailable in this browser. You can still use 'Upload Image' above to analyze photos.");
            }
            if (shouldAutoScan) {
                speak(vaT('va_cam_unavailable', 'Camera access is unavailable. Please upload an image to analyze.'));
            }
            return false;
        }
        try {
            if (activeStream) {
                activeStream.getTracks().forEach((track) => track.stop());
            }

            const stream = await navigator.mediaDevices.getUserMedia({
                video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'environment' }
            });

            activeStream = stream;
            video.srcObject = stream;
            video.style.display = 'block';
            imagePreview.style.display = 'none';
            cameraStatus.innerText = vaT('va_cam_active', 'Camera Feed Active');
        } catch (err) {
            try {
                const fallbackStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
                activeStream = fallbackStream;
                video.srcObject = fallbackStream;
                video.style.display = 'block';
                imagePreview.style.display = 'none';
                cameraStatus.innerText = vaT('va_cam_webcam', 'Webcam Active');
            } catch (e) {
                cameraStatus.innerText = vaT('va_cam_perm_req', 'Camera Permission Required');
                const deniedMsg = vaT('va_cam_denied', "Camera permission not granted. You can still use 'Upload Image' above to analyze photos.");
                resultText.innerText = deniedMsg;
                if (shouldAutoScan) {
                    speak(deniedMsg);
                }
                return false;
            }
        }

        if (shouldAutoScan && !autoScanTriggered) {
            autoScanTriggered = true;
            await new Promise((resolve) => {
                if (video.readyState >= 2 && video.videoWidth > 0) {
                    resolve();
                    return;
                }
                const timer = setTimeout(resolve, 1200);
                if (typeof video.addEventListener === 'function') {
                    video.addEventListener(
                        'loadeddata',
                        () => {
                            clearTimeout(timer);
                            resolve();
                        },
                        { once: true }
                    );
                }
            });
            await triggerScanAnalysis();
        }
        return true;
    }

    function stopCamera() {
        if (activeStream) {
            activeStream.getTracks().forEach((track) => track.stop());
            activeStream = null;
        }
        if (video) {
            video.pause();
            video.srcObject = null;
        }
    }

    if (btnSourceCamera) {
        btnSourceCamera.addEventListener('click', () => {
            currentSource = 'camera';
            btnSourceCamera.classList.add('active');
            btnSourceUpload.classList.remove('active');
            imagePreview.style.display = 'none';
            video.style.display = 'block';
            cameraStatus.innerText = 'Camera Feed Active';
            initCamera();
        });
    }

    if (btnSourceUpload && fileInput) {
        btnSourceUpload.addEventListener('click', () => {
            fileInput.click();
        });

        fileInput.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;

            if (!file.type.match(/^image\/(jpeg|png|webp|gif)$/i)) {
                alert('Please select a valid image file (JPEG, PNG, or WebP).');
                return;
            }

            const reader = new FileReader();
            reader.onload = (event) => {
                uploadedImageBase64 = event.target.result;
                imagePreview.src = uploadedImageBase64;
                imagePreview.style.display = 'block';
                video.style.display = 'none';
                stopCamera();

                currentSource = 'upload';
                btnSourceUpload.classList.add('active');
                btnSourceCamera.classList.remove('active');
                cameraStatus.innerText = `Uploaded: ${file.name.substring(0, 20)}`;
                confidenceInfo.innerText = vaT('va_img_ready_info', 'Image loaded. Ready for AI Analysis.');
                speak(vaT('va_img_loaded', 'Image loaded successfully. Ready for scan.'));
            };
            reader.readAsDataURL(file);
        });
    }

    modeBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            modeBtns.forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
            currentMode = btn.dataset.mode;
            const localizedMode = vaT(`va_mode_${currentMode}`, currentMode);
            speak(vaT('va_mode_switched', `Switched to ${localizedMode} mode`, { mode: localizedMode }));
            confidenceInfo.innerText = `Mode: ${currentMode.toUpperCase()}`;
        });
    });

    suggestionChips.forEach((chip) => {
        chip.addEventListener('click', () => {
            customQuestionInput.value = chip.dataset.query;
            customQuestionInput.focus();
        });
    });

    function speak(text) {
        if (typeof window === 'undefined' || !window.speechSynthesis || !voiceToggle || !voiceToggle.checked) return;

        if (vaShared && vaShared.speech && typeof vaShared.speech.speak === 'function') {
            vaShared.speech.speak(text, {
                lang: getSavedLang(),
                rate: 1.0,
                pitch: 1.0,
                priority: true,
                utteranceGlobalKey: '_visExpUtterance'
            });
            return;
        }

        const cleanText = String(text || '').replace(/[*#_~`]/g, '');

        const doSpeak = () => {
            const utterance = new SpeechSynthesisUtterance(cleanText);
            const savedLang = getSavedLang();
            const bcp47 = savedLang === 'te' ? 'te-IN' : savedLang === 'hi' ? 'hi-IN' : 'en-IN';
            utterance.lang = bcp47;
            const voices = window.speechSynthesis.getVoices() || [];
            if (savedLang === 'te') {
                const teVoice = voices.find((v) => v.lang.startsWith('te') || /telugu/i.test(v.name));
                if (teVoice) utterance.voice = teVoice;
            } else if (savedLang === 'hi') {
                const hiVoice = voices.find((v) => v.lang.startsWith('hi') || /hindi/i.test(v.name) || /(lekha|kalpana|neel)/i.test(v.name));
                if (hiVoice) utterance.voice = hiVoice;
            }
            utterance.rate = 1.0;
            utterance.pitch = 1.0;

            utterance.onend = () => { window._visExpUtterance = null; };
            utterance.onerror = () => { window._visExpUtterance = null; };
            window._visExpUtterance = utterance;

            try {
                if (window.speechSynthesis.paused) window.speechSynthesis.resume();
            } catch (e) {}

            window.speechSynthesis.speak(utterance);
        };

        if (window.speechSynthesis.speaking) {
            window.speechSynthesis.cancel();
            setTimeout(doSpeak, 50);
            return;
        }

        doSpeak();
    }

    function getValidatedImageBase64() {
        const ctx = canvas.getContext('2d');
        const isUpload = currentSource === 'upload' && uploadedImageBase64;
        const sourceEl = isUpload ? imagePreview : video;
        let targetW = isUpload ? (imagePreview.naturalWidth || 640) : (video.videoWidth || 640);
        let targetH = isUpload ? (imagePreview.naturalHeight || 480) : (video.videoHeight || 480);

        const maxDim = 1024;
        if (targetW > maxDim || targetH > maxDim) {
            const ratio = maxDim / Math.max(targetW, targetH);
            targetW = Math.round(targetW * ratio);
            targetH = Math.round(targetH * ratio);
        }
        targetW = Math.max(targetW, 48);
        targetH = Math.max(targetH, 48);

        canvas.width = targetW;
        canvas.height = targetH;
        ctx.drawImage(sourceEl, 0, 0, targetW, targetH);
        return canvas.toDataURL('image/jpeg', 0.88);
    }

    async function runLocalDetectionFallback() {
        if (!cocoModel && window.cocoSsd && !isCocoLoading) {
            isCocoLoading = true;
            try {
                cocoModel = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
            } catch (e) {
                console.warn('Local COCO model load error:', e);
            }
            isCocoLoading = false;
        }

        if (!cocoModel) {
            return vaT('va_local_offline', 'AI Vision service is temporarily unreachable, and on-device neural detector could not be loaded. Please verify internet connection.');
        }

        try {
            const predictions = await cocoModel.detect(canvas);
            if (!predictions || predictions.length === 0) {
                return vaT('va_local_none', '[Local Fallback] No prominent foreground objects detected in this view.');
            }

            const lang = getSavedLang();
            const labels = predictions.map((p) => {
                const objName = (vaShared && vaShared.i18n) ? vaShared.i18n.translateObjectLabel(p.class, lang) : p.class;
                return `${objName} (${Math.round(p.score * 100)}%)`;
            }).join(', ');
            return vaT('va_local_found', `[Local Neural Fallback] Detected objects: ${labels}. Connect to internet for detailed multimodal descriptions.`, { labels });
        } catch (err) {
            return `[Local Fallback Error] ${err.message}`;
        }
    }

    async function performMultimodalAnalysis(imageBase64, customQuestion) {
        confidenceInfo.innerText = 'Connecting to Vision AI Gateway...';
        const currentLang = localStorage.getItem('argus_language_preference') || 'en';

        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        let timeoutId = null;
        try {
            if (controller) {
                timeoutId = setTimeout(() => controller.abort(), 10500);
            }
            const response = await fetch('/api/vision', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    image: imageBase64,
                    mode: currentMode,
                    customPrompt: customQuestion || '',
                    language: currentLang,
                    preferProvider: 'gemini'
                }),
                signal: controller ? controller.signal : undefined
            });
            if (timeoutId) {
                clearTimeout(timeoutId);
                timeoutId = null;
            }

            if (response.ok) {
                const data = await response.json();
                if (data && data.success && data.description) {
                    aiEngineTag.innerText = data.model || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
                    confidenceInfo.innerText = 'Grounded Multimodal Response Received';
                    return data.description.trim();
                }
            }

            let errMsg = `Vision AI server returned error ${response.status}.`;
            try {
                const errData = await response.json();
                if (errData && errData.error) errMsg = errData.error;
            } catch (e) {}

            console.warn('Gateway error, attempting local fallback:', errMsg);
            aiEngineTag.innerText = 'Local Fallback';
            const localFallback = await runLocalDetectionFallback();
            return `${errMsg}\n\n${localFallback}`;
        } catch (networkErr) {
            console.error('Network request failed:', networkErr);
            aiEngineTag.innerText = 'Offline Mode';
            const localFallback = await runLocalDetectionFallback();
            return `Network error contacting Vision AI: ${networkErr.message}.\n\n${localFallback}`;
        } finally {
            if (timeoutId) {
                clearTimeout(timeoutId);
                timeoutId = null;
            }
        }
    }

    if (scanBtn) {
        scanBtn.addEventListener('click', () => {
            triggerScanAnalysis();
        });
    }

    if (speakBtn) {
        speakBtn.addEventListener('click', () => speak(resultText.innerText));
    }

    window.addEventListener('load', () => {
        applyVisionAidLocalization();
        if (vaShared && vaShared.language) {
            vaShared.language.subscribe(() => applyVisionAidLocalization());
        }
        const { autoScan } = applyUrlTaskParams();
        initCamera(autoScan);
    });

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            if (currentSource === 'camera') stopCamera();
        } else {
            if (currentSource === 'camera') initCamera(false);
        }
    });

    if (typeof window !== 'undefined') {
        window.VisionAidApp = {
            applyUrlTaskParams,
            initCamera,
            stopCamera,
            triggerScanAnalysis,
            getCurrentMode: () => currentMode
        };
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            applyUrlTaskParams,
            initCamera,
            stopCamera,
            triggerScanAnalysis,
            getCurrentMode: () => currentMode
        };
    }
})();
