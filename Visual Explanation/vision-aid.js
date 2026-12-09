/**
 * Shared VisionAid AI Multimodal Controller
 * Used by both /Visual Explanation/index.html and /Visual Explanation/Visual Explanation/index.html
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
            scanBtn.innerHTML = '<span>⚙️ ANALYZING SCENE...</span>';
        }
        if (scanner) scanner.style.display = 'block';
        if (resultText) {
            resultText.innerText = 'VisionAid AI is analyzing the image with NVIDIA NIM... Please hold.';
        }
        const savedLang = localStorage.getItem('argus_language_preference') || 'en';
        const waitMsg =
            savedLang === 'te'
                ? 'చిత్రాన్ని విశ్లేషిస్తున్నాను. దయచేసి వేచి ఉండండి.'
                : savedLang === 'hi'
                  ? 'चित्र का विश्लेषण किया जा रहा है। कृपया प्रतीक्षा करें।'
                  : 'Analyzing image. Please wait.';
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
            const msg = `Unable to complete analysis: ${err.message}. Please check connection and try again.`;
            if (resultText) resultText.innerText = msg;
            speak(msg);
            if (confidenceInfo) confidenceInfo.innerText = 'Analysis failed';
            return false;
        } finally {
            isAnalyzing = false;
            if (scanBtn) {
                scanBtn.disabled = false;
                scanBtn.innerHTML = '<span>⚡ SCAN FOR AI ANALYSIS</span>';
            }
            if (scanner) scanner.style.display = 'none';
        }
    }

    async function initCamera(shouldAutoScan = false) {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            if (cameraStatus) cameraStatus.innerText = 'Camera Permission Required';
            if (resultText) {
                resultText.innerText = "Camera access unavailable in this browser. You can still use 'Upload Image' above to analyze photos.";
            }
            if (shouldAutoScan) {
                speak('Camera access is unavailable. Please upload an image to analyze.');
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
            cameraStatus.innerText = 'Camera Feed Active';
        } catch (err) {
            try {
                const fallbackStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
                activeStream = fallbackStream;
                video.srcObject = fallbackStream;
                video.style.display = 'block';
                imagePreview.style.display = 'none';
                cameraStatus.innerText = 'Webcam Active';
            } catch (e) {
                cameraStatus.innerText = 'Camera Permission Required';
                const savedLang = localStorage.getItem('argus_language_preference') || 'en';
                const deniedMsg =
                    savedLang === 'te'
                        ? 'కెమెరా అనుమతి నిరాకరించబడింది. దయచేసి కెమెరాకు అనుమతి ఇవ్వండి లేదా ఫోటోను అప్‌లోడ్ చేయండి.'
                        : savedLang === 'hi'
                          ? 'कैमरा अनुमति अस्वीकार कर दी गई है। कृपया कैमरा अनुमति दें या विश्लेषण के लिए फ़ोटो अपलोड करें।'
                          : "Camera permission not granted. You can still use 'Upload Image' above to analyze photos.";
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
                confidenceInfo.innerText = 'Image loaded. Ready for AI Analysis.';
                speak('Image loaded successfully. Ready for scan.');
            };
            reader.readAsDataURL(file);
        });
    }

    modeBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            modeBtns.forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
            currentMode = btn.dataset.mode;
            speak(`Switched to ${currentMode} mode`);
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
        const cleanText = String(text || '').replace(/[*#_~`]/g, '');

        const doSpeak = () => {
            const utterance = new SpeechSynthesisUtterance(cleanText);
            const savedLang = localStorage.getItem('argus_language_preference') || 'en';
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
            return 'AI Vision service is temporarily unreachable, and on-device neural detector could not be loaded. Please verify internet connection.';
        }

        try {
            const predictions = await cocoModel.detect(canvas);
            if (!predictions || predictions.length === 0) {
                return '[Local Fallback] No prominent foreground objects detected in this view.';
            }

            const labels = predictions.map((p) => `${p.class} (${Math.round(p.score * 100)}%)`).join(', ');
            return `[Local Neural Fallback] Detected objects: ${labels}. Connect to internet for detailed multimodal descriptions.`;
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
