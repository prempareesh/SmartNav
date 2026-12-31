/**
 * Argus.AI — Companion Controller (Phase D: Natural Wake Word + Light UI + Robust Routes)
 * Manages homepage single-page assistive companion interaction:
 * - Hands-Free "Hey Argus" two-stage voice engine:
 *   1. WAKE STAGE: Listens for "Hey Argus" / "Argus" with automatic timeout recovery.
 *   2. GREETING STAGE: Greets user by saved name: "I'm here, Prem. What kind of help do you need?"
 *   3. COMMAND STAGE: Acoustic guard delay (prevents audio feedback loops), then listens for module command.
 *   4. NAVIGATION STAGE: Spoken confirmation and clean navigation to all verified routes.
 * - Manual "Tap to Speak" button integration for accessible alternative.
 * - Comprehensive command dictionary & natural spoken aliases for all 6 modules, SOS, and Profile.
 * - Reliable navigation to percent-encoded canonical routes (`Visual%20Explanation`, `Camera%20Check`, Night Vision `mode=ON`).
 * - Modal lock preventing speech collisions when Profile or SOS dialog is active.
 * - Full status transitions: Ready, Listening, Processing, Speaking, Error.
 */

(function (root) {
  'use strict';

  const ArgusShared = (typeof window !== 'undefined' && window.ArgusShared) ||
                      (typeof global !== 'undefined' && global.ArgusShared) ||
                      (typeof require !== 'undefined' ? require('./argus-shared.js') : null);

  class ArgusCompanionController {
    constructor() {
      this.speechService = null;
      this.isListening = false;
      this.isSpeaking = false;
      this.wakeWordEnabled = false;
      this.isListeningWakeWord = false;
      this.isListeningCommand = false;
      this._isStartingListening = false;
      this.isRecordingAudio = false;
      this._isPreparingAudioCapture = false;
      this._audioCaptureCancelled = false;
      this.isProcessingIntent = false;
      this._isNavigating = false;
      this.autoDetectLanguage = true;
      this.conversationHistory = [];
      this.INTENT_CONFIDENCE_THRESHOLD = 0.55;
      this.INTENT_ENDPOINT = '/api/voice-intent';
      this.VISION_ENDPOINT = '/api/vision';
      this.INTENT_REQUEST_TIMEOUT_MS = 10500;
      this.VISION_REQUEST_TIMEOUT_MS = 10500;
      this._wakeCommandDelayTimer = null;
      this._tapCommandDelayTimer = null;
      this._wakeInitTimer = null;
      this._standbyRecoveryTimer = null;
      this._profileSyncTimer = null;
      this._windowListeners = [];
      this._interactionEpoch = 0;
      this._wakeSessionId = 0;
      this._commandSessionId = 0;
      this._lastWakeUtterance = '';
      this._lastWakeTimestamp = 0;
      this._errorRecoveryTimer = null;
      this._lastErrorSpokenText = '';
      this._lastErrorSpokenAt = 0;
      this._lastScreenTapAt = 0;
      this._screenTapHandler = null;
      this._audioFallbackRetried = false;
      this.currentState = 'idle'; // idle | listening-wake | listening | processing | speaking | error

      // Strict separation:
      // 1. savedAppLanguage: user's saved application preference in localStorage
      // 2. detectedRequestLanguage: language detected in the most recent spoken utterance
      // 3. activeResponseLanguage: language used for the current response & TTS
      const initialSavedLang = (root.ArgusProfile && root.ArgusProfile.ProfileStorage)
        ? root.ArgusProfile.ProfileStorage.getLanguagePreference()
        : (ArgusShared ? ArgusShared.language.getSaved() : 'en');
      this.savedAppLanguage = initialSavedLang || 'en';
      this.currentLanguage = this.savedAppLanguage;
      this.detectedRequestLanguage = this.savedAppLanguage;
      this.activeResponseLanguage = this.savedAppLanguage;
      this.lastConfirmedLanguage = this.savedAppLanguage;

      this.commandTimeoutTimer = null;
      this.wakeRestartTimer = null;

      // DOM Elements
      this.robotStage = null;
      this.robotStatusPill = null;
      this.robotStatusText = null;
      this.robotGreeting = null;
      this.tapButton = null;
      this.tapButtonLabel = null;
      this.voiceHintText = null;
      this.transcriptCard = null;
      this.transcriptText = null;
      this.profileHeaderBtn = null;
      this.profileNameLabel = null;
      this.headerLanguageSelect = null;
      this.wakeToggleBtn = null;
      this.wakeToggleLabel = null;

      // Verified Canonical Routes & Comprehensive Multilingual Command Aliases
      this.routes = [
        {
          id: 'pathguide',
          name: 'PathGuide Pro',
          url: './modules/night-vision/index.html',
          regex: /(open pathguide|start pathguide|pathguide pro|pathguide|path guide|navigation mode|walking guidance|start navigation|navigate|obstacle awareness|obstacles|పాత్గైడ్ తెరువు|పాత్ గైడ్ ఓపెన్ చేయి|పాత్గైడ్ ప్రారంభించు|దారి చూపించు|నావిగేట్ చేయి|దారి చూపు|పాత్గైడ్ ప్రో|పాత్గైడ్|పాత్ గైడ్|पाथगाइड खोलो|पाथगाइड शुरू करो|पाथगाइड खोलें|रास्ता दिखाओ|नेविगेट करो|पाथगाइड प्रो|पाथगाइड|पाथ गाइड)/i,
          spokenConfirm: 'Starting PathGuide Pro navigation.',
          spokenConfirms: {
            en: 'Starting PathGuide Pro navigation.',
            te: 'పాత్గైడ్ ప్రో నావిగేషన్ ప్రారంభిస్తున్నాను.',
            hi: 'पाथगाइड प्रो नेविगेशन शुरू कर रहा हूँ।'
          }
        },
        {
          id: 'object-detection',
          name: 'Object Detection Pro',
          url: './modules/object-detection/index.html',
          regex: /(open object detection|start object detection|object detection pro|object detection|object detector|detect objects?|identify objects?|find objects?|object scanner|can you identify this object|what is in front of me|ఆబ్జెక్ట్ డిటెక్షన్ తెరువు|ఆబ్జెక్ట్ డిటెక్షన్ ఓపెన్ చేయి|ఇది ఏ వస్తువో చెప్పు|వస్తువులను గుర్తించు|వస్తువును గుర్తించు|నా ముందు ఏముంది|వస్తువులను స్కాన్ చేయి|ఆబ్జెక్ట్ డిటెక్టర్|ऑब्जेक्ट डिटेक्शन खोलो|ऑब्जेक्ट डिटेक्शन शुरू करो|यह कौन सी वस्तु है|वस्तु पहचानो|वस्तुओं की पहचान करो|मेरे सामने क्या है|ऑब्जेक्ट डिटेक्टर)/i,
          spokenConfirm: 'Opening Object Detection Pro.',
          spokenConfirms: {
            en: 'Opening Object Detection Pro.',
            te: 'ఆబ్జెక్ట్ డిటెక్షన్ ప్రో తెరుస్తున్నాను.',
            hi: 'ऑब्जेक्ट डिटेक्शन प्रो खोल रहा हूँ।'
          }
        },
        {
          id: 'visionaid',
          name: 'VisionAid AI',
          url: './modules/visual-explanation/index.html',
          regex: /(open visionaid|start visionaid|open vision aid|start vision aid|visionaid ai|visionaid|vision aid|visual explanation|explain surroundings|explain my surroundings|describe scene|describe surroundings|read text|read document|medicine scanner|multimodal|విజన్ ఎయిడ్ తెరువు|విజన్ఎయిడ్ ఓపెన్ చేయి|విజన్ ఎయిడ్ ప్రారంభించు|దృశ్యాన్ని వివరించు|పరిసరాలను వివరించు|వివరించు|విజన్ ఎయిడ్|విజన్ఎయిడ్|विज़नएड खोलो|विज़न एड खोलो|विज़नएड शुरू करो|विज़न एड शुरू करो|दृश्य समझाओ|आसपास का दृश्य बताओ|चित्र का वर्णन करो|वर्णन करो|विज़नएड|विज़न एड)/i,
          spokenConfirm: 'Opening VisionAid AI.',
          spokenConfirms: {
            en: 'Opening VisionAid AI.',
            te: 'ఇప్పుడే విజన్ ఎయిడ్ తెరుస్తున్నాను.',
            hi: 'अब विज़नएड खोल रहा हूँ।'
          }
        },
        {
          id: 'queue-detector',
          name: 'Queue Detector',
          url: './modules/queue-detection/index.html',
          regex: /(open queue detector|start queue detector|open queue|start queue|check queue|check the queue|queue detector|queue detection|detect people in line|people in line|distance tracker|track queue|check line|line check|queue|క్యూ డిటెక్టర్ తెరువు|క్యూ తనిఖీ చేయి|క్యూ చెక్ చేయి|లైన్ చెక్ చేయి|లైన్లో ఎంతమంది ఉన్నారు|క్యూలో ఎంతమంది ఉన్నారు|క్యూ డిటెక్టర్|క్యూ|कतार डिटेक्टर खोलो|क्यू डिटेक्टर खोलो|कतार जांचो|कतार चेक करो|लाइन चेक करो|लाइन में कितने लोग हैं|कतार में कितने लोग हैं|कतार|क्यू)/i,
          spokenConfirm: 'Opening Queue Detector.',
          spokenConfirms: {
            en: 'Opening Queue Detector.',
            te: 'క్యూ డిటెక్టర్ తెరుస్తున్నాను.',
            hi: 'कतार डिटेक्टर खोल रहा हूँ।'
          }
        },
        {
          id: 'optima-vision',
          name: 'Optima Vision',
          url: './modules/camera-check/index.html',
          regex: /(open optima vision|start optima vision|open optima|start optima|check camera quality|camera quality|check camera|check lens|check visibility|optima vision|optima|camera check|optical monitor|blur check|read this text|read text|ఆప్టిమా విజన్ తెరువు|ఆప్టిమా విజన్ ఓపెన్ చేయి|కెమెరా నాణ్యత తనిఖీ చేయి|కెమెరా చెక్ చేయి|లెన్స్ చెక్ చేయి|ఈ టెక్స్ట్ చదువు|టెక్స్ట్ చదువు|ఆప్టిమా విజన్|ఆప్టిమా|కెమెరా చెక్|ऑप्टिमा विज़न खोलो|ऑप्टिमा विज़न शुरू करो|कैमरा गुणवत्ता जांचो|कैमरा चेक करो|लेंस चेक करो|यह टेक्स्ट पढ़ो|टेक्स्ट पढ़ो|ऑप्टिमा विज़न|ऑप्टिमा|कैमरा चेक)/i,
          spokenConfirm: 'Opening Optima Vision camera check.',
          spokenConfirms: {
            en: 'Opening Optima Vision camera check.',
            te: 'ఆప్టిమా విజన్ కెమెరా చెక్ తెరుస్తున్నాను.',
            hi: 'ऑप्टिमा विज़न कैमरा चेक खोल रहा हूँ।'
          }
        },
        {
          id: 'night-vision',
          name: 'Night Vision',
          url: './modules/night-vision/index.html?mode=ON',
          regex: /(turn on night vision|turn night vision on|activate night vision|enable night vision|start night vision|open night vision|night vision|night mode|dark mode|low light mode|photon enhancement|నైట్ విజన్ ఆన్ చేయి|నైట్ విజన్ తెరువు|నైట్ విజన్ ప్రారంభించు|తక్కువ వెలుతురు మోడ్|నైట్ విజన్|नाइट विज़न चालू करो|नाइट विज़न खोलो|नाइट विज़न शुरू करो|कम रोशनी मोड|नाइट विज़न)/i,
          spokenConfirm: 'Turning on Night Vision mode.',
          spokenConfirms: {
            en: 'Turning on Night Vision mode.',
            te: 'నైట్ విజన్ మోడ్ ఆన్ చేస్తున్నాను.',
            hi: 'नाइट विज़न मोड चालू कर रहा हूँ।'
          }
        },
        {
          id: 'emergency-sos',
          name: 'Emergency SOS',
          action: (actionMeta = {}) => {
            if (typeof root.triggerEmergencySOS === 'function') {
              root.triggerEmergencySOS({
                triggerMethod: actionMeta.triggerMethod || 'voice',
                triggerPhrase: actionMeta.triggerPhrase || null,
                language: actionMeta.language || undefined
              });
            }
          },
          regex: /^(?:help|సహాయం|మదద్|मदद)$|(emergency sos|call my emergency contact|call emergency contact|trigger emergency sos|trigger sos|help me\b(?!\s*(walk|navigate|read|see|find|identify|guide|with|understand|look|check))|call 112|send help|danger|emergency|ఎమర్జెన్సీ ఎస్ఓఎస్|నా అత్యవసర కాంటాక్ట్‌కు కాల్ చేయి|సహాయం కావాలి|నాకు సహాయం చేయండి(?!\s*(నడవడానికి|చదవడానికి))|అత్యవసరం|ఎమర్జెన్సీ|इमरजेंसी एसओएस|मेरे आपातकालीन संपर्क को कॉल करो|मदद चाहिए|मेरी मदद करो(?!\s*(चलने|पढ़ने))|आपातकाल|इमरजेंसी)/i,
          spokenConfirm: 'Opening Emergency SOS. You have 5 seconds to cancel.',
          spokenConfirms: {
            en: 'Opening Emergency SOS. You have 5 seconds to cancel.',
            te: 'ఎమర్జెన్సీ ఎస్ఓఎస్ తెరుస్తున్నాను. రద్దు చేయడానికి 5 సెకన్ల సమయం ఉంది.',
            hi: 'इमरजेंसी एसओएस खोल रहा हूँ। रद्द करने के लिए आपके पास 5 सेकंड हैं।'
          }
        },
        {
          id: 'live-navigation',
          name: 'GPS Navigation',
          url: './modules/live-navigation/index.html',
          regex: /(open\s+gps\s+navigation|open\s+live\s+navigation|open\s+live\s+map|open\s+the\s+map|open\s+map|show\s+map|open\s+gps|gps\s+navigation|live\s+navigation|live\s+map|మ్యాప్\s*తెరువు|మ్యాప్\s*ఓపెన్\s*చేయి|లైవ్\s*మ్యాప్|జిపిఎస్\s*నావిగేషన్|నావిగేషన్\s*మ్యాప్|లొకేషన్\s*మ్యాప్|मैप\s*खोलो|नक्शा\s*खोलो|नक्शा\s*दिखाओ|लाइव\s*मैप|जीपीएस\s*नेविगेशन|नेविगेशन\s*मैप)/i,
          spokenConfirm: 'Opening live GPS navigation map.',
          spokenConfirms: {
            en: 'Opening live GPS navigation map.',
            te: 'లైవ్ జిపిఎస్ నావిగేషన్ మ్యాప్ తెరుస్తున్నాను.',
            hi: 'लाइव जीपीएस नेविगेशन मैप खोल रहा हूँ।'
          }
        },
        {
          id: 'profile-setup',
          name: 'Profile Setup',
          action: () => {
            if (typeof root.openProfileModalSafe === 'function') {
              root.openProfileModalSafe();
            } else if (root.argusProfileUI && typeof root.argusProfileUI.openModal === 'function') {
              root.argusProfileUI.openModal();
            }
          },
          regex: /(open my profile|open profile|edit my details|set up profile|edit profile|change my name|profile settings|user profile|my profile|settings|నా ప్రొఫైల్ తెరువు|ప్రొఫైల్ తెరువు|ప్రొఫైల్ సెట్టింగ్స్|నా వివరాలు మార్చు|నా పేరు మార్చు|సెట్టింగ్స్|ప్రొఫైల్|मेरी प्रोफ़ाइल खोलो|प्रोफ़ाइल खोलो|प्रोफ़ाइल सेटिंग्स|मेरा विवरण बदलो|मेरा नाम बदलो|सेटिंग्स|प्रोफ़ाइल)/i,
          spokenConfirm: 'Opening your profile settings.',
          spokenConfirms: {
            en: 'Opening your profile settings.',
            te: 'మీ ప్రొఫైల్ సెట్టింగ్స్ తెరుస్తున్నాను.',
            hi: 'आपकी प्रोफ़ाइल सेटिंग्स खोल रहा हूँ।'
          }
        }
      ];

      this._init();
    }

    _init() {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => this._bind());
      } else {
        this._bind();
      }
    }

    _bind() {
      // Cache DOM elements
      this.robotStage = document.getElementById('companion-robot-stage');
      this.robotStatusPill = document.getElementById('companion-robot-status');
      this.robotStatusText = document.getElementById('companion-status-text');
      this.robotGreeting = document.getElementById('companion-greeting-text');
      this.tapButton = document.getElementById('btn-tap-to-speak');
      this.tapButtonLabel = document.getElementById('tap-to-speak-label');
      this.voiceHintText = document.getElementById('voice-hint-text');
      this.transcriptCard = document.getElementById('voice-transcript-card');
      this.transcriptText = document.getElementById('voice-transcript-text');
      this.profileHeaderBtn = document.getElementById('btn-header-profile');
      this.profileNameLabel = document.getElementById('header-profile-name');
      this.headerLanguageSelect = document.getElementById('header-language-select');
      this.wakeToggleBtn = document.getElementById('btn-wake-toggle');
      this.wakeToggleLabel = document.getElementById('wake-toggle-label');

      // Bind header language selector
      if (this.headerLanguageSelect) {
        this.headerLanguageSelect.value = this.currentLanguage;
        this.headerLanguageSelect.addEventListener('change', (e) => {
          this.setLanguage(e.target.value);
        });
      }

      // Initialize speech coordination
      this._initSpeechService();

      // Bind Tap to Speak button
      if (this.tapButton) {
        this.tapButton.addEventListener('click', (e) => {
          e.preventDefault();
          this.handleTapToSpeak();
        });

        this.tapButton.addEventListener('keydown', (e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            this.handleTapToSpeak();
          }
        });
      }

      // Accessibility: Tap/click anywhere on non-interactive dashboard areas triggers Tap to Speak
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !this._screenTapHandler) {
        this._screenTapHandler = (e) => this._handleScreenTapAnywhere(e);
        document.addEventListener('click', this._screenTapHandler);
      }

      // Bind Hands-Free "Hey Argus" Toggle button
      if (this.wakeToggleBtn) {
        this.wakeToggleBtn.addEventListener('click', (e) => {
          e.preventDefault();
          this.toggleWakeWord();
        });
      }

      // Sync user profile display name
      this.syncUserProfile();
      this.setRobotState('idle');

      // Initialize interactive 3D robot companion if container exists
      const robotContainer = document.getElementById('interactive-3d-robot-container');
      if (robotContainer && typeof root.Interactive3DRobot === 'function') {
        try {
          this.robot3D = new root.Interactive3DRobot('interactive-3d-robot-container', { width: 260, height: 260 });
          if (typeof root !== 'undefined') {
            root.argus3DRobot = this.robot3D;
          }
        } catch (e) {
          console.warn('[ArgusCompanion] 3D robot init notice:', e);
        }
      }

      // Restore saved Hands-Free preference only when SpeechRecognition is genuinely available
      try {
        const savedWake = localStorage.getItem('argus_wake_word_enabled');
        const supportsWake = Boolean(this.speechService && typeof this.speechService.isSupported === 'function' && this.speechService.isSupported());
        if (!supportsWake && this.wakeToggleLabel) {
          this.wakeToggleLabel.textContent = this._getUiLabel('wake_unsupported');
        }
        if (savedWake === 'true' && supportsWake) {
          // Defer activation slightly to let page settle
          this._wakeInitTimer = setTimeout(() => {
            this._wakeInitTimer = null;
            this.toggleWakeWord(true);
          }, 600);
          if (this._wakeInitTimer && typeof this._wakeInitTimer.unref === 'function') {
            this._wakeInitTimer.unref();
          }
        }
      } catch (e) {}

      // Listen for profile save, language change, and page teardown events cleanly
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        const onStorage = (e) => {
          if (e.key === 'argus_user_profile') {
            this.syncUserProfile();
          }
          if (e.key === 'argus_language_preference' && e.newValue) {
            this.setLanguage(e.newValue, false);
          }
        };
        const onProfileUpdated = () => {
          this.syncUserProfile();
        };
        const onLanguageChanged = (e) => {
          if (e.detail && e.detail.language) {
            this.setLanguage(e.detail.language, false);
          }
        };
        const onPageTeardown = () => {
          this._stopAllListening();
        };
        window.addEventListener('storage', onStorage);
        window.addEventListener('argus_profile_updated', onProfileUpdated);
        window.addEventListener('argus_language_changed', onLanguageChanged);
        window.addEventListener('pagehide', onPageTeardown);
        window.addEventListener('beforeunload', onPageTeardown);
        this._windowListeners.push(
          ['storage', onStorage],
          ['argus_profile_updated', onProfileUpdated],
          ['argus_language_changed', onLanguageChanged],
          ['pagehide', onPageTeardown],
          ['beforeunload', onPageTeardown]
        );
      }

      // Fast periodic check (600ms) to ensure instantaneous update across all components
      if (typeof root !== 'undefined' && typeof root.setInterval === 'function') {
        this._profileSyncTimer = root.setInterval(() => this.syncUserProfile(), 600);
        if (this._profileSyncTimer && typeof this._profileSyncTimer.unref === 'function') {
          this._profileSyncTimer.unref();
        }
      }
    }

    destroy() {
      this._stopAllListening();
      if (this._profileSyncTimer && typeof clearInterval === 'function') {
        clearInterval(this._profileSyncTimer);
        this._profileSyncTimer = null;
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        for (const [ev, fn] of this._windowListeners) {
          try { window.removeEventListener(ev, fn); } catch (e) {}
        }
      }
      this._windowListeners = [];
      if (this.robot3D && typeof this.robot3D.destroy === 'function') {
        this.robot3D.destroy();
      }
    }

    setLanguage(langCode, syncStorage = true, options = {}) {
      const code = (langCode === 'te' || langCode === 'hi') ? langCode : 'en';
      const preserveSavedPreference = Boolean(options && options.preserveSavedPreference);
      const preserveHeaderSelect = Boolean(options && options.preserveHeaderSelect);

      this.currentLanguage = code;
      this.activeResponseLanguage = code;
      this.lastConfirmedLanguage = code;

      if (!preserveSavedPreference) {
        this.savedAppLanguage = code;
      }

      const storage = (typeof root !== 'undefined' && root.localStorage)
        ? root.localStorage
        : ((typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null);

      if (syncStorage && !preserveSavedPreference) {
        if (root.ArgusProfile && root.ArgusProfile.ProfileStorage) {
          root.ArgusProfile.ProfileStorage.setLanguagePreference(code, storage);
        } else if (storage) {
          try {
            storage.setItem('argus_language_preference', code);
          } catch (e) {}
        }
      }

      if (!preserveHeaderSelect && this.headerLanguageSelect && this.headerLanguageSelect.value !== code) {
        this.headerLanguageSelect.value = code;
      }

      if (!preserveSavedPreference) {
        const modalLangSelect = document.getElementById('manual-language-select');
        if (modalLangSelect && modalLangSelect.value !== code) {
          modalLangSelect.value = code;
        }
      }

      if (this.speechService && typeof this.speechService.setLanguage === 'function') {
        this.speechService.setLanguage(code);
      }

      if (this.currentState === 'idle') {
        this.setRobotState('idle');
      }

      return code;
    }

    _getUiLabel(key, langOverride = null) {
      const lang = langOverride || this.currentLanguage || this.lastConfirmedLanguage || 'en';
      if (ArgusShared && ArgusShared.i18n) {
        const sharedVal = ArgusShared.i18n.t(key, lang);
        if (sharedVal) return sharedVal;
      }
      const labels = {
        en: {
          ready: 'Ready',
          tap_to_speak: 'Tap to Speak',
          tap_retry: 'Tap to try again',
          listening: "I'm listening...",
          listening_multi: 'Listening (EN / TE / HI)...',
          listening_wake: 'Listening for "Hey Argus"...',
          processing: 'Understanding...',
          processing_req: 'Understanding request...',
          speaking: 'Argus is responding...',
          service_unavailable: 'AI service unavailable',
          timeout: 'Request timed out',
          network_error: 'Network error',
          too_large: 'Audio too large',
          unsupported_audio: 'Audio format error',
          no_speech: 'No speech detected'
        },
        te: {
          ready: 'సిద్ధంగా ఉంది',
          tap_to_speak: 'మాట్లాడడానికి నొక్కండి',
          tap_retry: 'మళ్లీ ప్రయత్నించండి',
          listening: 'వింటున్నాను...',
          listening_multi: 'వింటున్నాను (EN / TE / HI)...',
          listening_wake: '"హే ఆర్గస్" కోసం వింటున్నాను...',
          processing: 'అర్థం చేసుకుంటున్నాను...',
          processing_req: 'మీ అభ్యర్థనను అర్థం చేసుకుంటున్నాను...',
          speaking: 'ఆర్గస్ సమాధానం ఇస్తోంది...',
          service_unavailable: 'ఏఐ సేవ అందుబాటులో లేదు',
          timeout: 'సమయం ముగిసింది',
          network_error: 'నెట్‌వర్క్ లోపం',
          too_large: 'ఆడియో చాలా పెద్దది',
          unsupported_audio: 'ఆడియో ఫార్మాట్ లోపం',
          no_speech: 'మాట వినిపించలేదు'
        },
        hi: {
          ready: 'तैयार है',
          tap_to_speak: 'बोलने के लिए टैप करें',
          tap_retry: 'फिर से प्रयास करें',
          listening: 'सुन रहा हूँ...',
          listening_multi: 'सुन रहा हूँ (EN / TE / HI)...',
          listening_wake: '"हे आर्गस" सुन रहा हूँ...',
          processing: 'समझ रहा हूँ...',
          processing_req: 'आपका अनुरोध समझ रहा हूँ...',
          speaking: 'आर्गस जवाब दे रहा है...',
          service_unavailable: 'एआई सेवा उपलब्ध नहीं है',
          timeout: 'समय समाप्त हो गया',
          network_error: 'नेटवर्क त्रुटि',
          too_large: 'ऑडियो बहुत लंबा है',
          unsupported_audio: 'ऑडियो फ़ॉर्मेट त्रुटि',
          no_speech: 'कोई आवाज़ नहीं सुनी'
        }
      };
      const dict = labels[lang] || labels.en;
      return dict[key] || labels.en[key] || '';
    }

    _getSpokenConfirm(route) {
      if (!route) return '';
      const lang = this.currentLanguage || 'en';
      if (route.spokenConfirms && route.spokenConfirms[lang]) {
        return route.spokenConfirms[lang];
      }
      if (typeof route.spokenConfirm === 'string') return route.spokenConfirm;
      if (route.spokenConfirm && typeof route.spokenConfirm === 'object') {
        return route.spokenConfirm[lang] || route.spokenConfirm.en || '';
      }
      return '';
    }

    _initSpeechService() {
      const ArgusProfile = root.ArgusProfile;
      if (!ArgusProfile || !ArgusProfile.ArgusSpeechService) {
        console.warn('[ArgusCompanion] ArgusProfile.ArgusSpeechService not found.');
        return;
      }

      this.speechService = (typeof ArgusProfile.ArgusSpeechService.getSharedInstance === 'function')
        ? ArgusProfile.ArgusSpeechService.getSharedInstance({
            onListeningChange: (listening) => this._onListeningChange(listening),
            onSpeakingChange: (speaking) => this._onSpeakingChange(speaking),
            onError: (errMsg) => this._onError(errMsg)
          })
        : (root.argusProfileUI && root.argusProfileUI.speechService)
          ? root.argusProfileUI.speechService
          : new ArgusProfile.ArgusSpeechService({
              onListeningChange: (listening) => this._onListeningChange(listening),
              onSpeakingChange: (speaking) => this._onSpeakingChange(speaking),
              onError: (errMsg) => this._onError(errMsg)
            });

      if (this.speechService && typeof this.speechService.setLanguage === 'function') {
        this.speechService.setLanguage(this.savedAppLanguage || this.currentLanguage || 'en');
      }
    }

    syncUserProfile() {
      const ArgusProfile = root.ArgusProfile;
      if (!ArgusProfile || !ArgusProfile.ProfileStorage) return;

      const storage = (typeof root !== 'undefined' && root.localStorage) ? root.localStorage : undefined;
      const profile = ArgusProfile.ProfileStorage.loadProfile(storage);
      const hasName = profile && profile.displayName && profile.displayName.trim().length > 0;
      const displayName = hasName ? profile.displayName.trim() : '';

      // Update greeting in DOM
      const greetingNameElem = document.getElementById('hero-greeting-name');
      if (greetingNameElem) {
        greetingNameElem.textContent = hasName ? displayName : 'there';
      }

      if (this.robotGreeting) {
        if (hasName) {
          this.robotGreeting.innerHTML = `Hi <span id="hero-greeting-name" class="greeting-name-highlight">${this._escapeHTML(displayName)}</span>,<br>I'm Argus.`;
        } else {
          this.robotGreeting.innerHTML = `Hi <span id="hero-greeting-name" class="greeting-name-highlight">there</span>,<br>I'm Argus.`;
        }
      }

      // Update header profile button
      if (this.profileNameLabel) {
        this.profileNameLabel.textContent = hasName ? displayName : 'Profile';
      }
    }

    getUserDisplayName() {
      try {
        const ArgusProfile = root.ArgusProfile;
        if (!ArgusProfile || !ArgusProfile.ProfileStorage) return '';
        const storage = (typeof root !== 'undefined' && root.localStorage) ? root.localStorage : undefined;
        const profile = ArgusProfile.ProfileStorage.loadProfile(storage);
        if (profile && profile.displayName && profile.displayName.trim().length > 0) {
          return profile.displayName.trim();
        }
      } catch (e) {}
      return '';
    }

    /**
     * Checks if either Profile or Emergency SOS modal is currently active
     */
    isModalActive() {
      const profileModal = document.getElementById('argus-profile-modal-overlay');
      if (profileModal && profileModal.classList.contains('active')) return true;

      const sosModal = document.getElementById('sos-modal-overlay');
      if (sosModal && sosModal.classList.contains('active')) return true;

      return false;
    }

    /**
     * Toggles Hands-Free "Hey Argus" listening mode
     */
    toggleWakeWord(forceState) {
      if (this.isModalActive()) return;

      if (!this.speechService || !this.speechService.isSupported()) {
        const lang = this.savedAppLanguage || this.currentLanguage || 'en';
        this.wakeWordEnabled = false;
        this.isListeningWakeWord = false;
        this.setRobotState('error', 'Speech not supported in browser');
        this.setTranscript(this._getUiLabel('wake_unsupported', lang) || 'Hands-free mode requires Speech Recognition support (Chrome, Edge, or Safari). Tap to Speak still works.');
        if (this.wakeToggleBtn) {
          this.wakeToggleBtn.classList.remove('is-active');
          this.wakeToggleBtn.setAttribute('aria-pressed', 'false');
        }
        if (this.wakeToggleLabel) {
          this.wakeToggleLabel.textContent = 'Speech Not Supported';
        }
        return;
      }

      const nextState = (typeof forceState === 'boolean') ? forceState : !this.wakeWordEnabled;
      this.wakeWordEnabled = nextState;

      try {
        localStorage.setItem('argus_wake_word_enabled', nextState ? 'true' : 'false');
      } catch (e) {}

      // Update toggle button UI
      if (this.wakeToggleBtn) {
        this.wakeToggleBtn.classList.toggle('is-active', nextState);
        this.wakeToggleBtn.setAttribute('aria-pressed', nextState ? 'true' : 'false');
      }

      if (nextState) {
        this._interactionEpoch++;
        if (this.wakeToggleLabel) {
          this.wakeToggleLabel.textContent = 'Hands-Free: Starting Microphone...';
        }
        this.setRobotState('processing', 'Starting microphone...');
        this.setTranscript('Requesting microphone access for Hands-Free mode...');

        // Start listening directly without blocking speech delay
        this.startWakeWordListening();
      } else {
        // Disabled
        this._interactionEpoch++;
        this._stopAllListening();
        if (this.wakeToggleLabel) {
          this.wakeToggleLabel.textContent = 'Hands-Free: Tap to Enable "Hey Argus"';
        }
        this.setRobotState('idle', 'Ready');
        this.setTranscript('Hands-Free Mode disabled. Tap to Speak is always available.');
      }
    }

    /**
     * Starts listening strictly for the wake word: "Hey Argus" or "Argus"
     */
    startWakeWordListening() {
      if (!this.wakeWordEnabled || this.isModalActive() || this.isSpeaking || this.isRecordingAudio || this.isProcessingIntent) {
        return;
      }

      if (!this.speechService || !this.speechService.isSupported()) return;

      // Ensure passive ASR tracks user's chosen application language unless explicitly switched
      if (this.savedAppLanguage && typeof this.speechService.setLanguage === 'function') {
        this.speechService.setLanguage(this.savedAppLanguage);
      }

      const wakeSessionId = ++this._wakeSessionId;
      this.isListeningWakeWord = true;
      this.isListeningCommand = false;

      // Clearly indicate microphone starting state until onstart confirms listening
      if (this.currentState !== 'listening-wake') {
        this.setRobotState('processing', 'Starting microphone...');
        if (this.wakeToggleLabel) {
          this.wakeToggleLabel.textContent = 'Hands-Free: Starting Microphone...';
        }
      }

      this.speechService.startListening((transcript, isFinal, alternatives) => {
        if (wakeSessionId !== this._wakeSessionId || !this.isListeningWakeWord) return;
        this.handleWakeSpeechResult(transcript, isFinal, alternatives);
      }, { isWakeWord: true });
    }

    /**
     * Normalizes multilingual wake-word text (Unicode NFC, invisible joiners, punctuation, spacing)
     * without erasing script identity.
     */
    _normalizeWakeInput(rawText) {
      if (!rawText || typeof rawText !== 'string') return '';
      let text = typeof rawText.normalize === 'function' ? rawText.normalize('NFC') : rawText;
      text = text.replace(/[\u200B-\u200D\uFEFF]/g, '');
      text = text.replace(/[’‘`]/g, "'");
      return text.replace(/\s+/g, ' ').trim();
    }

    /**
     * Exact canonical multilingual wake-word body (English, Telugu, Hindi + spaced/polite variants).
     */
    _getExactWakeBody() {
      const enExact = "(?:(?:hey|hay|hi|hello|halo|ok|okay|yo|dear)[\\s-]*)?(?:heyargus|hayargus|hiargus|heyargas|argus|argas|argos|aargas|arguss|aargus|urgus|orgus|orgas|argis)";
      const teExact = "(?:(?:హే|హాయ్|హై|నమస్తే|నమస్కారం|ఓకే)[\\s-]*)?(?:ఆర్గస్|ఆరగ్స్|ఆర్గుస్|ఆరగస్|అర్గస్|ఆర్గూస్)(?:[\\s-]+(?:గారు|జీ))?";
      const hiExact = "(?:(?:हे|हाय|है|हलो|हेलो|नमस्ते|ओके|सुनो)[\\s-]*)?(?:आर्गस|आर्गुस|अरगस|आरगस|ऑर्गस|आर्गूस)(?:[\\s-]+जी)?";
      return `${enExact}|${teExact}|${hiExact}`;
    }

    /**
     * Guarded phonetic ASR wake approximations (require greeting prefix so bare month names never trigger).
     */
    _getApproxWakeBody() {
      const enApprox = "(?:he|hey|hay|hi|hello|halo|ok|okay|ai|ye)[\\s-]+(?:august|argo|arkas|augus|argas|argos|orgus|urgus)";
      const teApprox = "(?:హే|హాయ్|హై|ఓకే)[\\s-]+(?:ఆగస్|ఆగస్ట్|ఆగస్టు)";
      const hiApprox = "(?:हे|हाय|है|हलो|हेलो|ओके)[\\s-]+(?:अगस्त|आगस)";
      return `${enApprox}|${teApprox}|${hiApprox}`;
    }

    /**
     * Shared multilingual wake-phrase pattern combining exact and phonetic wake variants.
     */
    _getWakePhraseSource() {
      return `(?<![\\p{L}\\p{N}])(?:${this._getExactWakeBody()}|${this._getApproxWakeBody()})(?![\\p{L}\\p{N}])`;
    }

    _detectExactWakeWord(normalizedText) {
      const cleaned = this._normalizeWakeInput(normalizedText);
      if (!cleaned) return false;
      try {
        return new RegExp(`(?<![\\p{L}\\p{N}])(?:${this._getExactWakeBody()})(?![\\p{L}\\p{N}])`, 'iu').test(cleaned);
      } catch (e) {
        return /\bargus\b/i.test(cleaned);
      }
    }

    /**
     * Handles speech recognition events during Wake Word mode.
     * Evaluates primary and alternate recognition candidates across EN, TE, and HI,
     * strips wake prefixes safely regardless of UI language, and routes natural
     * questions through Gemini AI + live camera QA.
     */
    handleWakeSpeechResult(transcript, isFinal, alternatives = null) {
      if (!this.isListeningWakeWord) return;
      // Wait for finalized speech so single-breath utterances ("Hey Argus, what do you see?")
      // are never truncated or double-processed during interim results.
      if (isFinal === false) return;

      const candidateList = [];
      if (typeof transcript === 'string' && transcript.trim()) {
        candidateList.push(transcript.trim());
      }
      if (Array.isArray(alternatives)) {
        for (const alt of alternatives) {
          if (typeof alt === 'string' && alt.trim() && !candidateList.includes(alt.trim())) {
            candidateList.push(alt.trim());
          }
        }
      }
      if (candidateList.length === 0) return;

      // Prefer exact canonical wake matches over phonetic approximations ("august"/"ఆగస్టు"/"अगस्त")
      // and prefer candidates carrying an actionable trailing command.
      let bestScore = -1;
      let selectedText = '';
      let selectedRemainder = '';
      for (const cand of candidateList) {
        const normCand = this._normalizeCommand(cand);
        const isWake = this._detectWakeWord(cand) || this._detectWakeWord(normCand);
        if (!isWake) continue;
        const isExact = this._detectExactWakeWord(cand) || this._detectExactWakeWord(normCand);
        const rem = this._extractAfterWakeWord(cand);
        const score = (isExact ? 2 : 1) + (rem ? 0.5 : 0);
        if (score > bestScore) {
          bestScore = score;
          selectedText = cand;
          selectedRemainder = rem;
        }
      }

      if (!selectedText) {
        this.setRobotState('listening-wake', 'Listening for "Hey Argus"...');
        return;
      }

      // Deduplicate identical rapid SpeechRecognition events using normalized wake + remainder
      const now = Date.now();
      const dedupeKey = `${this._normalizeWakeInput(selectedText).toLowerCase()}::${selectedRemainder.toLowerCase()}`;
      if (dedupeKey === this._lastWakeUtterance && (now - this._lastWakeTimestamp) < 1500) {
        return;
      }
      this._lastWakeUtterance = dedupeKey;
      this._lastWakeTimestamp = now;

      if (!selectedRemainder) {
        // Standalone wake word ("Hey Argus" / "హే ఆర్గస్" / "हे आर्गस") -> greet & capture follow-up command
        this._triggerWakeWordReaction();
        return;
      }

      this._stopAllListening();
      const normRem = this._normalizeCommand(selectedRemainder);
      const explicitCanonical = this._isExplicitModuleCommand(normRem, selectedRemainder)
        ? this._resolveCanonicalRoute(normRem, selectedRemainder)
        : null;
      const hasWindowFetch = typeof window !== 'undefined' && typeof window.fetch === 'function';

      if (!explicitCanonical && hasWindowFetch) {
        this.setRobotState('processing', 'Understanding request...');
        this.processNaturalVoiceCommand(selectedRemainder);
      } else {
        this.setRobotState('processing', 'Processing command...');
        this.processVoiceCommand(selectedRemainder);
      }
    }

    _extractAfterWakeWord(rawTranscript) {
      const cleaned = this._normalizeWakeInput(rawTranscript);
      if (!cleaned) return '';
      try {
        const prefixRe = new RegExp(`^.*?${this._getWakePhraseSource()}[\\s,.:;!?।॥\\-]*`, 'iu');
        const match = cleaned.match(prefixRe);
        if (!match) return '';
        return cleaned.slice(match[0].length).replace(/^[\s,.:;!?।॥-]+/, '').trim();
      } catch (e) {
        return '';
      }
    }

    _detectWakeWord(normalizedText) {
      const cleaned = this._normalizeWakeInput(normalizedText);
      if (!cleaned) return false;
      try {
        const wakeRe = new RegExp(this._getWakePhraseSource(), 'iu');
        return wakeRe.test(cleaned);
      } catch (e) {
        return /\b(hey\s+argus|hi\s+argus|argus)\b/i.test(cleaned);
      }
    }

    /**
     * Executes conversational reaction when voice interaction or "Hey Argus" is triggered:
     * English: "I'm here, [Name]. What kind of help do you need?"
     * Telugu: "నేను ఇక్కడే ఉన్నాను, [Name]. మీకు ఎలాంటి సహాయం కావాలి?"
     * Hindi: "मैं यहाँ हूँ, [Name]। आपको किस प्रकार की मदद चाहिए?"
     */
    _triggerWakeWordReaction() {
      this._stopAllListening();

      const displayName = this.getUserDisplayName();
      let greeting;
      if (this.currentLanguage === 'te') {
        greeting = displayName
          ? `నేను ఇక్కడే ఉన్నాను, ${displayName}. మీకు ఎలాంటి సహాయం కావాలి?`
          : `నేను ఇక్కడే ఉన్నాను. మీకు ఎలాంటి సహాయం కావాలి?`;
      } else if (this.currentLanguage === 'hi') {
        greeting = displayName
          ? `मैं यहाँ हूँ, ${displayName}। आपको किस प्रकार की मदद चाहिए?`
          : `मैं यहाँ हूँ। आपको किस प्रकार की मदद चाहिए?`;
      } else {
        greeting = displayName
          ? `I'm here, ${displayName}. What kind of help do you need?`
          : `I'm here. What kind of help do you need?`;
      }

      this.setRobotState('speaking', 'Argus is responding...');
      this.setTranscript(
        this.currentLanguage === 'te' ? '✓ "ఆర్గస్" గుర్తించబడింది' :
        this.currentLanguage === 'hi' ? '✓ "आर्गस" पहचाना गया' :
        '✓ "Hey Argus" detected'
      );

      const epoch = this._interactionEpoch;
      const launchWakeCommandCapture = () => {
        if (epoch !== this._interactionEpoch || this.isModalActive()) return;
        const hasAudioCapture = Boolean(
          this.speechService &&
          typeof this.speechService.supportsAudioRecording === 'function' &&
          this.speechService.supportsAudioRecording() &&
          typeof window !== 'undefined' &&
          typeof window.fetch === 'function'
        );
        if (hasAudioCapture) {
          this._startMultilingualAudioCapture({ skipListeningPrompt: true });
        } else {
          this.startCommandListening();
        }
      };

      if (this.speechService) {
        this.speechService.speak(greeting, () => {
          if (epoch !== this._interactionEpoch) return;
          // Acoustic guard delay (200ms) so speaker resonance finishes completely
          this._wakeCommandDelayTimer = setTimeout(() => {
            this._wakeCommandDelayTimer = null;
            if (epoch !== this._interactionEpoch) return;
            launchWakeCommandCapture();
          }, 200);
        });
      } else {
        launchWakeCommandCapture();
      }
    }

    /**
     * Starts focused command listening session (after wake word OR after Tap to Speak)
     */
    startCommandListening() {
      if (this.isModalActive() || this.isSpeaking) return;

      const epoch = ++this._interactionEpoch;
      const cmdSessionId = ++this._commandSessionId;
      this.isListeningWakeWord = false;
      this.isListeningCommand = true;
      this._isStartingListening = false;

      if (this.savedAppLanguage && this.speechService && typeof this.speechService.setLanguage === 'function') {
        this.speechService.setLanguage(this.savedAppLanguage);
      }

      this.setRobotState('listening', this._getUiLabel('listening', this.savedAppLanguage || this.currentLanguage));
      this.setTranscript('Listening for your command (e.g. "Open VisionAid")...');

      if (this.voiceHintText) {
        this.voiceHintText.innerHTML = '<strong>Listening now...</strong> Speak your command.';
      }

      // Clear any prior command timeout
      if (this.commandTimeoutTimer) {
        clearTimeout(this.commandTimeoutTimer);
        this.commandTimeoutTimer = null;
      }

      // Command timeout guard (7.5 seconds of silence)
      this.commandTimeoutTimer = setTimeout(() => {
        this.commandTimeoutTimer = null;
        if (epoch === this._interactionEpoch && cmdSessionId === this._commandSessionId && this.isListeningCommand) {
          this.handleCommandTimeout();
        }
      }, 7500);

      this.speechService.startListening((transcript, isFinal) => {
        if (cmdSessionId !== this._commandSessionId || !this.isListeningCommand) return;
        this.handleCommandSpeechResult(transcript, isFinal);
      }, { isWakeWord: false });
    }

    handleCommandSpeechResult(transcript, isFinal) {
      if (!transcript || !transcript.trim()) {
        if (isFinal) {
          this.handleCommandTimeout();
        }
        return;
      }

      // Speech active, clear timeout
      if (this.commandTimeoutTimer) {
        clearTimeout(this.commandTimeoutTimer);
        this.commandTimeoutTimer = null;
      }

      this.setTranscript(transcript, !isFinal);

      if (isFinal) {
        this.isListeningCommand = false;
        const processingLabel = this.currentLanguage === 'te' ? 'మీ అభ్యర్థనను అర్థం చేసుకుంటున్నాను...' :
          this.currentLanguage === 'hi' ? 'आपका अनुरोध समझ रहा हूँ...' :
          'Understanding request...';
        this.setRobotState('processing', processingLabel);

        const normalized = this._normalizeCommand(transcript);
        const exactCanonical = this._isExplicitModuleCommand(normalized, transcript)
          ? this._resolveCanonicalRoute(normalized, transcript)
          : null;
        const hasWindowFetch = typeof window !== 'undefined' && typeof window.fetch === 'function';

        if (!exactCanonical && hasWindowFetch) {
          this.processNaturalVoiceCommand(transcript);
        } else {
          this.processVoiceCommand(transcript);
        }
      }
    }

    handleCommandTimeout() {
      if (this.commandTimeoutTimer) {
        clearTimeout(this.commandTimeoutTimer);
        this.commandTimeoutTimer = null;
      }

      const epoch = ++this._interactionEpoch;
      this._stopAllListening();
      let timeoutMsg;
      const errLang = this.lastConfirmedLanguage || this.currentLanguage || 'en';
      if (errLang === 'te') {
        timeoutMsg = "నాకు ఎలాంటి ఆదేశం వినిపించలేదు. మాట్లాడటానికి నొక్కండి లేదా 'హాయ్ ఆర్గస్' అనండి.";
      } else if (errLang === 'hi') {
        timeoutMsg = "मुझे कोई कमांड नहीं सुनाई दी। बोलने के लिए टैप करें या 'हाय आर्गस' कहें।";
      } else {
        timeoutMsg = "I didn't hear a command. Tap to speak or say 'Hey Argus' anytime.";
      }
      this.setTranscript(timeoutMsg);

      if (this.speechService) {
        this.speechService.speak(timeoutMsg, () => {
          if (epoch !== this._interactionEpoch) return;
          this._returnToStandby();
        });
      } else {
        this._returnToStandby();
      }
    }

    _returnToStandby() {
      if (this.wakeRestartTimer) {
        clearTimeout(this.wakeRestartTimer);
        this.wakeRestartTimer = null;
      }
      const epoch = this._interactionEpoch;
      this.setRobotState('idle', this._getUiLabel('ready', this.savedAppLanguage || this.currentLanguage));
      if (this.wakeWordEnabled && !this.isModalActive() && !this.isRecordingAudio && !this.isProcessingIntent) {
        this.wakeRestartTimer = setTimeout(() => {
          this.wakeRestartTimer = null;
          if (epoch === this._interactionEpoch && this.wakeWordEnabled && !this.isModalActive() && !this.isSpeaking && !this.isRecordingAudio && !this.isProcessingIntent) {
            this.startWakeWordListening();
          }
        }, 300);
        if (this.wakeRestartTimer && typeof this.wakeRestartTimer.unref === 'function') {
          this.wakeRestartTimer.unref();
        }
      }
    }

    _stopAllListening() {
      this._wakeSessionId++;
      this._commandSessionId++;
      this.isListeningWakeWord = false;
      this.isListeningCommand = false;
      this._isStartingListening = false;
      if (this.commandTimeoutTimer) {
        clearTimeout(this.commandTimeoutTimer);
        this.commandTimeoutTimer = null;
      }
      if (this.wakeRestartTimer) {
        clearTimeout(this.wakeRestartTimer);
        this.wakeRestartTimer = null;
      }
      if (this._wakeInitTimer) {
        clearTimeout(this._wakeInitTimer);
        this._wakeInitTimer = null;
      }
      if (this._tapCommandDelayTimer) {
        clearTimeout(this._tapCommandDelayTimer);
        this._tapCommandDelayTimer = null;
      }
      if (this._wakeCommandDelayTimer) {
        clearTimeout(this._wakeCommandDelayTimer);
        this._wakeCommandDelayTimer = null;
      }
      if (this._standbyRecoveryTimer) {
        clearTimeout(this._standbyRecoveryTimer);
        this._standbyRecoveryTimer = null;
      }
      if (this._errorRecoveryTimer) {
        clearTimeout(this._errorRecoveryTimer);
        this._errorRecoveryTimer = null;
      }
      if (this.speechService) {
        this.speechService.stopListening();
      }
    }

    /**
     * Accessible Full-Screen Tap-to-Speak guard.
     * Returns true when a click targeted an interactive control, modal, intro stage,
     * 3D robot (which handles its own tap), or active text selection.
     */
    _shouldIgnoreScreenTapTarget(target) {
      if (!target) return false;
      if (typeof document !== 'undefined') {
        const html = document.documentElement;
        const body = document.body;
        if (html && html.classList && html.classList.contains('intro-active')) return true;
        if (body && body.classList && body.classList.contains('intro-active')) return true;
      }
      if (this.isModalActive() || this.isProcessingIntent) return true;

      if (typeof target.closest === 'function') {
        const blocked = target.closest(
          'a, button, input, select, textarea, label, summary, details, ' +
          '[role="button"], [role="link"], [contenteditable="true"], ' +
          '#btn-tap-to-speak, #btn-wake-toggle, #interactive-3d-robot-container, ' +
          '#argus-intro-stage, #argus-profile-modal-overlay, #sos-modal-overlay, ' +
          '#spatial-settings-section'
        );
        if (blocked) return true;
      } else {
        const tag = String(target.tagName || '').toLowerCase();
        if (['a', 'button', 'input', 'select', 'textarea', 'label', 'summary', 'details'].includes(tag)) {
          return true;
        }
        const role = typeof target.getAttribute === 'function' ? target.getAttribute('role') : null;
        if (role === 'button' || role === 'link') return true;
      }

      if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
        try {
          if (String(window.getSelection() || '').trim().length > 0) return true;
        } catch (e) {}
      }
      return false;
    }

    _handleScreenTapAnywhere(event) {
      if (!event) return;
      if (event.defaultPrevented) return;
      if (this._shouldIgnoreScreenTapTarget(event.target)) return;

      const now = Date.now();
      if ((now - this._lastScreenTapAt) < 400) return;
      this._lastScreenTapAt = now;

      this.handleTapToSpeak();
    }

    /**
     * Manual Tap to Speak handler.
     * Supports multilingual direct audio capture (MediaRecorder -> Gemini) when available,
     * falling back cleanly to browser SpeechRecognition.
     */
    handleTapToSpeak() {
      if (this.isModalActive() || this.isProcessingIntent) return;
      this._interactionEpoch++;
      this._audioFallbackRetried = false;

      // Second tap during audio recording stops recording early to submit right away
      if (this.isRecordingAudio && this.speechService && typeof this.speechService.stopAudioRecording === 'function') {
        this.speechService.stopAudioRecording();
        return;
      }

      // If still playing the pre-recording spoken prompt, cancel cleanly on second tap
      if (this._isPreparingAudioCapture) {
        this._audioCaptureCancelled = true;
        this._isPreparingAudioCapture = false;
        if (this.speechService && typeof this.speechService.cancel === 'function') {
          this.speechService.cancel();
        }
        this._returnToStandby();
        return;
      }

      // If currently listening via SpeechRecognition, toggle off
      if (this.isListeningCommand) {
        this._stopAllListening();
        this._returnToStandby();
        return;
      }

      // If currently speaking, stop speech
      if (this.isSpeaking) {
        this._stopAllListening();
        if (this.speechService) this.speechService.cancel();
        this._returnToStandby();
        return;
      }

      const hasAudioCapture = Boolean(
        this.speechService &&
        typeof this.speechService.supportsAudioRecording === 'function' &&
        this.speechService.supportsAudioRecording() &&
        typeof window !== 'undefined' &&
        typeof window.fetch === 'function'
      );

      if (hasAudioCapture) {
        this._startMultilingualAudioCapture();
        return;
      }

      if (!this.speechService || !this.speechService.isSupported()) {
        this.setRobotState('error', 'Speech not supported in browser');
        this.setTranscript('Speech recognition is unavailable. Please click any feature card below to navigate.');
        return;
      }

      // If in wake-word listening mode, tapping Tap to Speak directly activates command listening!
      if (this.isListeningWakeWord) {
        const tapEpoch = this._interactionEpoch;
        this._stopAllListening();
        this._tapCommandDelayTimer = setTimeout(() => {
          this._tapCommandDelayTimer = null;
          if (tapEpoch !== this._interactionEpoch) return;
          this.startCommandListening();
        }, 120);
        return;
      }

      if (this._isStartingListening) return;

      this._isStartingListening = true;
      this.startCommandListening();
    }

    async _startMultilingualAudioCapture(options = {}) {
      if (this.isRecordingAudio || this._isPreparingAudioCapture || this.isProcessingIntent) return;
      const epoch = ++this._interactionEpoch;
      this._stopAllListening();
      this._audioCaptureCancelled = false;
      this._isPreparingAudioCapture = true;

      const lang = this.lastConfirmedLanguage || this.savedAppLanguage || this.currentLanguage || 'en';
      if (this.speechService && typeof this.speechService.setLanguage === 'function') {
        this.speechService.setLanguage(lang);
      }
      const skipListeningPrompt = Boolean(options && options.skipListeningPrompt);
      const cueTimeoutMs = Math.min(Math.max(Number(options && options.cueTimeoutMs) || 2200, 100), 12000);
      const maxDurationMs = Math.min(Math.max(Number(options && options.maxDurationMs) || 8500, 1500), 12000);
      const listenCue = this._getLocalizedFallbackPrompt('listening_prompt', lang);
      this.setRobotState('listening', this._getUiLabel('listening_multi', lang) || 'Listening (EN / TE / HI)...');
      this.setTranscript(`${listenCue} Speak naturally in English, Telugu, or Hindi, then tap again when done.`);

      // CRITICAL: Acquire microphone IMMEDIATELY inside the user's tap gesture so slow
      // Telugu/Hindi TTS prompts never expire transient activation and cause NotAllowedError.
      let preStreamPromise = null;
      const canPreAcquire = Boolean(
        typeof navigator !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function'
      );
      if (canPreAcquire) {
        preStreamPromise = navigator.mediaDevices.getUserMedia({ audio: true, video: false })
          .then((stream) => ({ ok: true, stream }))
          .catch((err) => ({ ok: false, err }));
      }

      // Play short listening cue in selected language with a bounded cap
      if (!skipListeningPrompt && this.speechService && typeof this.speechService.speak === 'function') {
        await new Promise((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(cueGuard);
            resolve();
          };
          const cueGuard = setTimeout(() => {
            if (this.speechService && this.speechService.isSpeaking && typeof this.speechService.cancel === 'function') {
              try { this.speechService.cancel(); } catch (e) {}
              setTimeout(finish, 80);
            } else {
              finish();
            }
          }, cueTimeoutMs);
          try {
            this.speechService.speak(listenCue, finish);
          } catch (e) {
            finish();
          }
        });
      }

      // Defensive guard: if speechService is still marked speaking, settle/cancel before starting mic
      if (this.speechService && this.speechService.isSpeaking && typeof this.speechService.cancel === 'function') {
        try { this.speechService.cancel(); } catch (e) {}
        await new Promise((r) => setTimeout(r, 60));
      }

      let preAcquiredStream = null;
      if (preStreamPromise) {
        const acquired = await preStreamPromise;
        if (!acquired.ok) {
          this._isPreparingAudioCapture = false;
          if (epoch !== this._interactionEpoch || this._audioCaptureCancelled || this.isModalActive()) {
            return;
          }
          const isDenied = acquired.err && (acquired.err.name === 'NotAllowedError' || acquired.err.name === 'PermissionDeniedError');
          if (isDenied) {
            this._onError(this._getLocalizedFallbackPrompt('mic_denied', lang), {
              isPermissionDenied: true,
              lang,
              statusLabel: this._getUiLabel('mic_blocked', lang) || 'Microphone blocked'
            });
            return;
          }
          // Fall back cleanly to SpeechRecognition if getUserMedia had a non-permission device error
          if (this.speechService && this.speechService.isSupported()) {
            this.startCommandListening();
            return;
          }
          this._onError(this._getLocalizedFallbackPrompt('network_error', lang), { kind: 'network_error', lang });
          return;
        }
        preAcquiredStream = acquired.stream;
      }

      this._isPreparingAudioCapture = false;
      if (epoch !== this._interactionEpoch || this._audioCaptureCancelled || this.isModalActive()) {
        if (preAcquiredStream && typeof preAcquiredStream.getTracks === 'function') {
          preAcquiredStream.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} });
        }
        return;
      }

      this.isRecordingAudio = true;
      this.setRobotState('listening', this._getUiLabel('listening_multi', lang) || 'Listening (EN / TE / HI)...');

      try {
        const rec = await this.speechService.recordAudioCommand({
          maxDurationMs,
          preAcquiredStream: preAcquiredStream || undefined
        });
        this.isRecordingAudio = false;

        if (epoch !== this._interactionEpoch || this._audioCaptureCancelled) {
          return;
        }

        if (!rec || !rec.ok) {
          const reason = (rec && rec.reason) || 'no-speech';
          if (reason === 'cancelled' || reason === 'busy') {
            this._returnToStandby();
            return;
          }
          if (reason === 'not-allowed') {
            this._onError(this._getLocalizedFallbackPrompt('mic_denied', lang), {
              isPermissionDenied: true,
              lang,
              statusLabel: this._getUiLabel('mic_blocked', lang) || 'Microphone blocked'
            });
            return;
          }
          // Fall back to SpeechRecognition if MediaRecorder unavailable and SpeechRecognition exists
          if (reason === 'unsupported' && this.speechService && this.speechService.isSupported()) {
            this.startCommandListening();
            return;
          }
          const errKind = reason === 'too-large'
            ? 'too_large'
            : (reason === 'unsupported-format' || reason === 'unsupported')
              ? 'unsupported_audio'
              : 'no_speech';
          const statusLabel = this._getUiLabel(errKind, lang) || (
            errKind === 'too_large' ? 'Recording too long' : errKind === 'unsupported_audio' ? 'Audio format unsupported' : 'No speech detected'
          );
          this._onError(this._getLocalizedFallbackPrompt(errKind, lang), { kind: errKind, lang, statusLabel });
          return;
        }

        const processingCue = this._getLocalizedFallbackPrompt('processing_prompt', lang);
        this.setRobotState('processing', processingCue);
        if (this.speechService && typeof this.speechService.speak === 'function') {
          try { this.speechService.speak(processingCue); } catch (e) {}
        }

        await this.processAudioVoiceCommand(rec.audio, rec.audioMimeType);
      } catch (err) {
        this.isRecordingAudio = false;
        this._isPreparingAudioCapture = false;
        if (epoch !== this._interactionEpoch) return;
        this._onError(this._getLocalizedFallbackPrompt('network_error', lang), {
          kind: 'network_error',
          lang,
          statusLabel: this._getUiLabel('network_error', lang) || 'Audio capture error'
        });
      }
    }

    /**
     * Normalizes spoken input text:
     * - Converts to lowercase and trims
     * - Replaces curly apostrophes
     * - Removes punctuation (including Latin and Indic dandas ।॥)
     * - Strips conversational prefixes (e.g. "hey argus", "please", "can you", Telugu/Hindi equivalents)
     * - Collapses multiple spaces
     */
    _normalizeCommand(rawText) {
      if (!rawText || typeof rawText !== 'string') return '';
      let str = rawText.toLowerCase().trim();
      str = str.replace(/[’`]/g, "'");
      // Clean punctuation while preserving Indic Unicode letters and vowels
      str = str.replace(/[.,\/#!$%\^&\*;:{}=\-_~()?"`।॥]/g, ' ');
      str = str.replace(/\s+/g, ' ').trim();

      // Iteratively strip conversational prefixes across English, Telugu, and Hindi
      let prev;
      do {
        prev = str;
        str = str.replace(/^(hey argus|hi argus|hello argus|argus|can you please|could you please|please can you|can you|could you|please|i want to|i need to|హాయ్ ఆర్గస్|హే ఆర్గస్|ఆర్గస్|దయచేసి|నాకు|నేను|ఒక్కసారి|हाय आर्गस|हे आर्गस|नमस्ते आर्गस|आर्गस|कृपया|जरा|मुझे)\s+/i, '');
      } while (str !== prev);

      return str.trim();
    }

    /**
     * Resolves voice command against routes and triggers navigation
     */
    processVoiceCommand(rawTranscript) {
      const normalized = this._normalizeCommand(rawTranscript);
      if (!normalized) {
        this._returnToStandby();
        return;
      }

      if (this._tryLiveNavigationLaunch(rawTranscript)) {
        return;
      }

      if (this._tryOfflineLandmarkQuery(rawTranscript)) {
        return;
      }

      const matched = this._resolveCommand(normalized, rawTranscript);

      if (matched) {
        this.setRobotState('speaking', `Launching ${matched.name}...`);
        this.setTranscript(`✓ Command recognized: "${matched.name}"`);
        this._speakAndExecuteRoute(matched, this._getSpokenConfirm(matched), null, {
          triggerMethod: 'voice',
          triggerPhrase: rawTranscript,
          language: this.lastConfirmedLanguage || this.currentLanguage || 'en'
        });
      } else {
        // Check for ambiguous query to ask a helpful clarifying question
        const isAmbiguous = /\b(help|assist|what can you do|how to use|options)\b/i.test(normalized) ||
                            /(సహాయం|ఏమి చేయగలవు|ఎలా ఉపయోగించాలి)/i.test(normalized) ||
                            /(मदद|सहायता|क्या कर सकते हो|कैसे उपयोग करें)/i.test(normalized);

        let unrecMsg;
        if (isAmbiguous) {
          this.setRobotState('speaking', 'Clarifying request...');
          if (this.currentLanguage === 'te') {
            unrecMsg = "మీకు నావిగేషన్, వస్తువులను గుర్తించడం, లేదా టెక్స్ట్ చదవడంలో సహాయం కావాలా?";
            this.setTranscript('వస్తువులను గుర్తించాలా, దారి చూపించాలా, లేదా టెక్స్ట్ చదవాలా?');
          } else if (this.currentLanguage === 'hi') {
            unrecMsg = "क्या आपको नेविगेशन, वस्तु पहचानने या टेक्स्ट पढ़ने में मदद चाहिए?";
            this.setTranscript('क्या आपको नेविगेशन, वस्तु पहचानने या टेक्स्ट पढ़ने में मदद चाहिए?');
          } else {
            unrecMsg = "Would you like help with navigation, identifying objects, or reading text?";
            this.setTranscript('Would you like help with navigation, identifying objects, or reading text?');
          }
        } else {
          this.setRobotState('error', 'Command not recognized');
          if (this.currentLanguage === 'te') {
            unrecMsg = "ఆ ఆదేశం నాకు అర్థం కాలేదు. మీరు 'విజన్ ఎయిడ్ తెరువు' లేదా 'పాత్గైడ్ తెరువు' అని అనవచ్చు.";
            this.setTranscript(`"${rawTranscript.trim()}" అర్థం కాలేదు. 'విజన్ ఎయిడ్ తెరువు' లేదా 'పాత్గైడ్ తెరువు' అని ప్రయత్నించండి.`);
          } else if (this.currentLanguage === 'hi') {
            unrecMsg = "मुझे यह कमांड समझ नहीं आई। आप 'विज़नएड खोलो' या 'पाथगाइड खोलो' कह सकते हैं।";
            this.setTranscript(`"${rawTranscript.trim()}" समझ नहीं आई। 'विज़नएड खोलो' या 'पाथगाइड खोलो' बोलें।`);
          } else {
            unrecMsg = "I didn't recognize that command. You can say 'Open VisionAid', 'Open PathGuide', or tap any feature below.";
            this.setTranscript(`Could not match "${rawTranscript.trim()}". Try saying "Open VisionAid", "Open PathGuide", or "Detect Objects".`);
          }
        }

        if (this.speechService) {
          this.speechService.speak(unrecMsg, () => {
            setTimeout(() => this._returnToStandby(), 1000);
          });
        } else {
          setTimeout(() => this._returnToStandby(), 2200);
        }
      }
    }

    /**
     * Checks if a spoken transcript is an explicit direct module command
     * (e.g. "Open Queue Detector", "Turn on Night Vision") rather than a
     * natural conversational question that should go through Gemini intent parsing.
     */
    _isExplicitModuleCommand(normalizedText, rawTranscript = '') {
      const candidate = (normalizedText || rawTranscript || '').toLowerCase().trim();
      if (!candidate) return false;
      const enMod = "(?:path\\s*guide(?:\\s+pro)?|object\\s+detection(?:\\s+pro)?|vision\\s*aid(?:\\s+ai)?|visual\\s+explanation|queue\\s+detector|queue\\s+detection|optima(?:\\s+vision)?|camera\\s+check|night\\s+vision|emergency\\s+sos|profile(?:\\s+settings|\\s+setup)?)";
      const teMod = "(?:పాత్\\s*గైడ్(?:\\s+ప్రో)?|ఆబ్జెక్ట్\\s*డిటెక్షన్(?:\\s+ప్రో)?|విజన్\\s*ఎయిడ్|క్యూ\\s+డిటెక్టర్|ఆప్టిమా\\s+విజన్|నైట్\\s+విజన్|ఎమర్జెన్సీ\\s+ఎస్ఓఎస్|ప్రొఫైల్)";
      const hiMod = "(?:पाथ\\s*गाइड(?:\\s+प्रो)?|ऑब्जेक्ट\\s*डिटेक्शन(?:\\s+प्रो)?|विज़न\\s*एड|कतार\\s+डिटेक्टर|क्यू\\s+डिटेक्टर|ऑप्टिमा\\s+विज़न|नाइट\\s+विज़न|इमरजेंसी\\s+एसओएस|प्रोफ़ाइल)";
      const teVerb = "(?:తెరువు|ఓపెన్\\s+చేయి|ప్రారంభించు|ఆన్\\s+చేయి)";
      const hiVerb = "(?:खोलो|खोलें|शुरू\\s+करो|चालू\\s+करो)";
      const explicitRe = new RegExp(
        `^(?:(?:open|start|launch|turn\\s+on|enable|activate)\\s+)?${enMod}$|` +
        `^(?:${teVerb}\\s+)?${teMod}(?:\\s+${teVerb})?$|` +
        `^(?:${hiVerb}\\s+)?${hiMod}(?:\\s+${hiVerb})?$`,
        'i'
      );
      return explicitRe.test(candidate);
    }

    _resolveCanonicalRoute(normalizedText, rawTranscript = '') {
      if (!normalizedText && !rawTranscript) return null;
      const norm = (normalizedText || '').toLowerCase().trim();
      const raw = (rawTranscript || '').toLowerCase().trim();
      for (const route of this.routes) {
        if (route.regex.test(norm) || (raw && route.regex.test(raw))) {
          return route;
        }
      }
      return null;
    }

    _buildTargetUrlForIntent(route, intent, rawTranscript = '') {
      if (!route || !route.url) return null;
      if (intent && intent.module === 'vision_aid') {
        const params = new URLSearchParams();
        if (intent.task === 'identify_medicine') {
          params.set('mode', 'medicine');
          params.set('autoScan', '1');
        } else if (intent.task === 'read_text') {
          params.set('mode', 'document');
          params.set('autoScan', '1');
        } else if (intent.task === 'describe_scene') {
          params.set('mode', 'scene');
          params.set('autoScan', '1');
        } else if (intent.task === 'ask_question') {
          params.set('mode', 'scene');
          params.set('autoScan', '1');
          const safePrompt = String(rawTranscript || '')
            .replace(/[<>]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 300);
          if (safePrompt) {
            params.set('prompt', safePrompt);
          }
        }
        const qs = params.toString();
        return qs ? `${route.url}?${qs}` : route.url;
      }
      return route.url;
    }

    _validateClientIntent(intent) {
      if (!intent || typeof intent !== 'object') return null;
      const ALLOWED_INTENTS = new Set([
        'visual_question', 'describe_scene', 'count_objects', 'read_text',
        'navigation', 'object_detection', 'queue_analysis', 'camera_check',
        'night_vision', 'general_question', 'language_switch', 'open_profile',
        'clarification', 'cancel', 'sos_confirmation'
      ]);
      const ALLOWED_ACTIONS = new Set([
        'open_module', 'ask_vision', 'general_help',
        'clarify', 'unknown', 'cancel', 'open_profile', 'trigger_sos'
      ]);
      const MODULE_TO_ROUTE = {
        live_navigation: 'live-navigation',
        pathguide: 'pathguide',
        object_detection: 'object-detection',
        vision_aid: 'visionaid',
        queue_detector: 'queue-detector',
        optima_vision: 'optima-vision',
        night_vision: 'night-vision'
      };

      const confidence = Number(intent.confidence);
      if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;

      // Support rich conversational intents from upgraded /api/voice-intent as well as legacy mocked test payloads
      let resolvedIntent = ALLOWED_INTENTS.has(intent.intent) ? intent.intent : null;
      const targetModule = intent.targetModule || intent.module;

      if (!resolvedIntent) {
        if (!ALLOWED_ACTIONS.has(intent.action)) return null;
        if (intent.action === 'open_module' || intent.action === 'ask_vision') {
          if (!MODULE_TO_ROUTE[targetModule]) return null;
          if (targetModule === 'pathguide') resolvedIntent = 'navigation';
          else if (targetModule === 'object_detection') resolvedIntent = 'object_detection';
          else if (targetModule === 'queue_detector') resolvedIntent = 'queue_analysis';
          else if (targetModule === 'optima_vision') resolvedIntent = 'camera_check';
          else if (targetModule === 'night_vision') resolvedIntent = 'night_vision';
          else if (intent.task === 'read_text') resolvedIntent = 'read_text';
          else if (intent.task === 'describe_scene') resolvedIntent = 'describe_scene';
          else resolvedIntent = 'visual_question';
        } else if (intent.action === 'trigger_sos') {
          resolvedIntent = 'sos_confirmation';
        } else if (intent.action === 'open_profile') {
          resolvedIntent = 'open_profile';
        } else if (intent.action === 'general_help') {
          resolvedIntent = 'general_question';
        } else if (intent.action === 'cancel') {
          resolvedIntent = 'cancel';
        } else {
          resolvedIntent = 'clarification';
        }
      }

      const routeId = MODULE_TO_ROUTE[targetModule] || null;
      if (
        (resolvedIntent === 'navigation' || resolvedIntent === 'object_detection' ||
         resolvedIntent === 'queue_analysis' || resolvedIntent === 'camera_check' ||
         resolvedIntent === 'night_vision') &&
        !routeId
      ) {
        return null;
      }

      // Track whether the payload came explicitly from legacy module-routing schema (`action: 'ask_vision', module: 'vision_aid'` without `intent`)
      const isLegacyExplicitVisionAid = Boolean(
        !ALLOWED_INTENTS.has(intent.intent) &&
        intent.action === 'ask_vision' &&
        targetModule === 'vision_aid'
      );

      return {
        ...intent,
        intent: resolvedIntent,
        routeId,
        isLegacyExplicitVisionAid,
        detectedLanguage: intent.detectedLanguage || intent.language || this.currentLanguage || 'en',
        responseLanguage: intent.responseLanguage || intent.language || this.currentLanguage || 'en',
        visionMode: intent.visionMode || (resolvedIntent === 'read_text' ? 'document' : 'scene'),
        visionPrompt: intent.visionPrompt || intent.transcript || '',
        confidence
      };
    }

    _getLocalizedFallbackPrompt(kind, langOverride = null) {
      const lang = langOverride || this.lastConfirmedLanguage || this.currentLanguage || 'en';
      if (kind === 'listening_prompt') {
        if (lang === 'te') return 'వింటున్నాను. దయచేసి ఇప్పుడు మాట్లాడండి.';
        if (lang === 'hi') return 'सुन रहा हूँ। कृपया अब बोलें।';
        return 'Listening. Please speak now.';
      }
      if (kind === 'audio_fallback_speech') {
        if (lang === 'te') return 'దయచేసి మీ ప్రశ్నను మళ్లీ స్పష్టంగా చెప్పండి.';
        if (lang === 'hi') return 'कृपया अपना प्रश्न फिर से स्पष्ट बोलें।';
        return 'Switching to voice recognition. Please speak your question again.';
      }
      if (kind === 'processing_prompt') {
        if (lang === 'te') return 'మీ ప్రశ్నను ప్రాసెస్ చేస్తున్నాను.';
        if (lang === 'hi') return 'आपके प्रश्न को समझ रहा हूँ।';
        return 'Processing your question.';
      }
      if (kind === 'no_speech' || kind === 'empty_audio') {
        if (lang === 'te') return 'మీ మాట వినిపించలేదు. దయచేసి మళ్లీ ప్రయత్నించండి.';
        if (lang === 'hi') return 'मैं आपकी आवाज़ नहीं सुन सका। कृपया पुनः प्रयास करें।';
        return "I couldn't hear you. Please try again.";
      }
      if (kind === 'too_large') {
        if (lang === 'te') return 'వాయిస్ సందేశం చాలా పెద్దదిగా ఉంది. దయచేసి చిన్నగా చెప్పి మళ్లీ ప్రయత్నించండి.';
        if (lang === 'hi') return 'ऑडियो संदेश बहुत लंबा था। कृपया छोटा बोलकर पुनः प्रयास करें।';
        return 'Voice recording was too long. Please keep it short and try again.';
      }
      if (kind === 'unsupported_audio') {
        if (lang === 'te') return 'ఈ ఆడియో ఫార్మాట్‌కు మద్దతు లేదు. దయచేసి మళ్లీ ప్రయత్నించండి.';
        if (lang === 'hi') return 'इस ऑडियो फ़ॉर्मेट का समर्थन नहीं है। कृपया पुनः प्रयास करें।';
        return 'This audio format is not supported. Please try again.';
      }
      if (kind === 'network_error') {
        if (lang === 'te') return 'నెట్‌వర్క్ లోపం వచ్చింది. దయచేసి ఇంటర్నెట్ తనిఖీ చేసి మళ్లీ ప్రయత్నించండి.';
        if (lang === 'hi') return 'नेटवर्क त्रुटि हुई। कृपया इंटरनेट जांचें और फिर से प्रयास करें।';
        return 'Network error occurred. Please check your connection and try again.';
      }
      if (kind === 'timeout') {
        if (lang === 'te') return 'అభ్యర్థన సమయం ముగిసింది. దయచేసి మళ్లీ ప్రయత్నించండి.';
        if (lang === 'hi') return 'अनुरोध का समय समाप्त हो गया। कृपया फिर से प्रयास करें।';
        return 'The request timed out. Please try again.';
      }
      if (kind === 'service_unavailable') {
        if (lang === 'te') return 'ఏఐ సేవ తాత్కాలికంగా అందుబాటులో లేదు. దయచేసి మళ్లీ ప్రయత్నించండి.';
        if (lang === 'hi') return 'एआई सेवा अस्थायी रूप से उपलब्ध नहीं है। कृपया फिर से प्रयास करें।';
        return 'The AI service is temporarily unavailable. Please try again.';
      }
      if (kind === 'mic_denied') {
        if (lang === 'te') return 'మైక్రోఫోన్ అనుమతి నిరాకరించబడింది. దయచేసి బ్రౌజర్ సెట్టింగ్స్‌లో మైక్రోఫోన్‌ను అనుమతించండి.';
        if (lang === 'hi') return 'माइक्रोफ़ोन अनुमति अस्वीकार कर दी गई है। कृपया ब्राउज़र सेटिंग्स में अनुमति दें।';
        return 'Microphone permission was denied. Please allow microphone access in your browser settings.';
      }
      if (kind === 'camera_denied') {
        if (lang === 'te') return 'ఆ దృశ్య ప్రశ్నకు సమాధానం ఇవ్వడానికి కెమెరా అనుమతి అవసరం. కెమెరా అనుమతి నిరాకరించబడింది.';
        if (lang === 'hi') return 'इस दृश्य प्रश्न का उत्तर देने के लिए कैमरा अनुमति आवश्यक है। कैमरा अनुमति अस्वीकार कर दी गई है।';
        return 'Camera permission was denied. Camera access is required to answer that visual question.';
      }
      if (kind === 'camera_unavailable') {
        if (lang === 'te') return 'ఆ దృశ్య ప్రశ్నకు సమాధానం ఇవ్వడానికి కెమెరా యాక్సెస్ అవసరం, కానీ ఈ పరికరంలో కెమెరా అందుబాటులో లేదు.';
        if (lang === 'hi') return 'इस दृश्य प्रश्न का उत्तर देने के लिए कैमरा आवश्यक है, लेकिन इस डिवाइस पर कैमरा उपलब्ध नहीं है।';
        return 'Camera access is required to answer that visual question. Camera is unavailable on this device.';
      }
      if (kind === 'vision_failed') {
        if (lang === 'te') return 'ప్రస్తుతం దృశ్యాన్ని విశ్లేషించలేకపోయాను. దయచేసి మళ్లీ ప్రయత్నించండి.';
        if (lang === 'hi') return 'अभी दृश्य का विश्लेषण नहीं हो सका। कृपया पुनः प्रयास करें।';
        return 'I could not analyze the camera image right now. Please try again.';
      }
      if (lang === 'te') return 'దయచేసి మళ్లీ స్పష్టంగా చెప్పండి.';
      if (lang === 'hi') return 'कृपया दोबारा स्पष्ट बोलें।';
      return 'Could you please repeat that clearly?';
    }

    _appendConversationTurn(role, text) {
      const clean = String(text || '').trim().slice(0, 200);
      if (!clean) return;
      this.conversationHistory.push({ role, text: clean });
      if (this.conversationHistory.length > 4) {
        this.conversationHistory = this.conversationHistory.slice(-4);
      }
    }

    /**
     * Captures a single live JPEG frame from the camera for inline visual questions,
     * then immediately stops all camera tracks so hardware never stays locked.
     */
    async captureLiveCameraFrame() {
      const nav = typeof navigator !== 'undefined' ? navigator : null;
      if (!nav || !nav.mediaDevices || typeof nav.mediaDevices.getUserMedia !== 'function') {
        return { ok: false, reason: 'unavailable', error: this._getLocalizedFallbackPrompt('camera_unavailable') };
      }
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
        return { ok: false, reason: 'unavailable', error: this._getLocalizedFallbackPrompt('camera_unavailable') };
      }

      let stream = null;
      try {
        try {
          stream = await nav.mediaDevices.getUserMedia({
            video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'environment' },
            audio: false
          });
        } catch (primaryErr) {
          if (primaryErr && (primaryErr.name === 'NotAllowedError' || primaryErr.name === 'PermissionDeniedError')) {
            throw primaryErr;
          }
          stream = await nav.mediaDevices.getUserMedia({ video: true, audio: false });
        }

        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        if (typeof video.play === 'function') {
          try { await video.play(); } catch (e) {}
        }

        await new Promise((resolve) => {
          if (video.readyState >= 2 && video.videoWidth > 0) {
            resolve();
            return;
          }
          const timer = setTimeout(resolve, 1400);
          if (typeof video.addEventListener === 'function') {
            video.addEventListener('loadeddata', () => { clearTimeout(timer); resolve(); }, { once: true });
          }
        });

        const vw = video.videoWidth || 640;
        const vh = video.videoHeight || 480;
        const maxDim = 1024;
        let tw = vw;
        let th = vh;
        if (vw > maxDim || vh > maxDim) {
          const ratio = maxDim / Math.max(vw, vh);
          tw = Math.round(vw * ratio);
          th = Math.round(vh * ratio);
        }

        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext && canvas.getContext('2d');
        if (!ctx) {
          return { ok: false, reason: 'unavailable', error: this._getLocalizedFallbackPrompt('camera_unavailable') };
        }
        ctx.drawImage(video, 0, 0, tw, th);
        const image = canvas.toDataURL('image/jpeg', 0.85);
        if (!image || !image.startsWith('data:image/')) {
          return { ok: false, reason: 'unavailable', error: this._getLocalizedFallbackPrompt('camera_unavailable') };
        }
        return { ok: true, image };
      } catch (err) {
        const isDenied = err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError');
        return {
          ok: false,
          reason: isDenied ? 'denied' : 'unavailable',
          error: this._getLocalizedFallbackPrompt(isDenied ? 'camera_denied' : 'camera_unavailable')
        };
      } finally {
        if (stream && typeof stream.getTracks === 'function') {
          stream.getTracks().forEach((t) => {
            try { t.stop(); } catch (e) {}
          });
        }
      }
    }

    _tryOfflineLandmarkQuery(rawTranscript) {
      const spatialSvc = typeof root !== 'undefined' ? root.argusSpatialService : null;
      if (!spatialSvc || !spatialSvc.featureFlagEnabled) {
        return false;
      }
      const snap = spatialSvc.getStatusSnapshot ? spatialSvc.getStatusSnapshot() : null;
      if (!snap || !snap.loadedLandmarkCount) return false;

      const q = String(rawTranscript || '').trim();
      const lang = this.lastConfirmedLanguage || this.currentLanguage || 'en';

      const speakAndStandby = (prefix, msg) => {
        this.setRobotState('speaking', 'Argus is responding...');
        this.setTranscript(`✓ ${prefix}: ${msg}`);
        if (this.speechService && typeof this.speechService.speak === 'function') {
          this.speechService.speak(msg, () => {
            setTimeout(() => this._returnToStandby(), 700);
          });
        } else {
          setTimeout(() => this._returnToStandby(), 1200);
        }
      };

      // 1. Stop active offline navigation (when toggle is ON or active navigation exists)
      if (/\b(stop|cancel|end|quit)\s+(offline\s+)?navigation\b/i.test(q) || /(నావిగేషన్\s*ఆపు|नेविगेशन\s*रोको)/i.test(q)) {
        if (snap.activeNavigation || snap.enabled) {
          const stopRes = spatialSvc.stopNavigation ? spatialSvc.stopNavigation(lang) : { spokenText: 'Navigation stopped.' };
          speakAndStandby('Offline Navigation', stopRes.spokenText);
          return true;
        }
      }

      // 2. Destination- or direction-based offline voice navigation (ONLY when Spatial Awareness toggle is ON)
      if (snap.enabled && typeof spatialSvc.startNavigationTo === 'function') {
        const navMatch =
          q.match(/^(?:please\s+)?(?:navigate|take\s+me|guide\s+me|walk|head|go|give\s+(?:me\s+)?directions)\s+(?:to|towards|toward|into)\s+(.+)$/i) ||
          q.match(/^(?:please\s+)?(?:navigate|head|go)\s+(north[\s-]?east|north[\s-]?west|south[\s-]?east|south[\s-]?west|north|south|east|west)\b/i) ||
          q.match(/^(.+?)\s+(?:కు\s*దారి\s*చూపు|కు\s*వెళ్ళు|కి\s*దారి)/i) ||
          q.match(/^(.+?)\s+(?:का\s*रास्ता\s*बताओ|जाना\s*है|ले\s*चलो)/i);

        if (navMatch && navMatch[1]) {
          const destination = navMatch[1].replace(/^(?:the|my)\s+/i, '').trim();
          // Leave bare PathGuide module requests untouched
          if (destination && !/^(path\s*guide|night\s*vision|vision\s*aid|object\s*detection|queue|camera\s*check|optima)/i.test(destination)) {
            this.setRobotState('processing', 'Starting offline navigation...');
            spatialSvc.startNavigationTo(destination, { language: lang }).then((res) => {
              const msg = (res && (res.spokenText || res.message)) || 'Offline navigation updated.';
              speakAndStandby('Offline Navigation', msg);
            }).catch(() => {
              this._returnToStandby();
            });
            return true;
          }
        }
      }

      // 3. On-demand nearby landmark query (works even if continuous toggle is off, as long as datasets are loaded)
      if (typeof spatialSvc.answerOfflineLandmarkQuery !== 'function') {
        return false;
      }
      const isLandmarkQuery =
        /\b(nearest|closest|nearby|any)\s+(?:to me\s+|around me\s+|here\s+)?(?:the\s+|a\s+|an\s+)?(hospital|clinic|pharmacy|medical\s+shop|school|college|university|bus\s*stop|bus\s*station|railway\s*station|police\s*station|police|fire\s*station|bank|atm|pedestrian\s*crossing|railway\s*crossing|traffic\s*signal|public\s*toilet|toilet|landmarks?)\b/i.test(q) ||
        /\bwhat\s+landmarks\s+are\s+(around|near)/i.test(q) ||
        /(దగ్గర్లో|సమీపంలో).*(ఆసుపత్రి|స్కూల్|పాఠశాల|బస్|రైల్వే|ఫార్మసీ|బ్యాంక్|ఏటీఎం|పోలీస్|ల్యాండ్)/i.test(q) ||
        /(पास|नजदीकी|नज़दीकी).*(अस्पताल|स्कूल|बस|रेलवे|दवाखाना|बैंक|एटीएम|पुलिस|लैंडमार्क)/i.test(q);

      if (!isLandmarkQuery) return false;

      this.setRobotState('processing', 'Checking offline landmarks...');
      spatialSvc.answerOfflineLandmarkQuery(q, { language: lang }).then((res) => {
        const msg = (res && (res.spokenText || res.message)) || 'Offline spatial lookup complete.';
        speakAndStandby('Offline Landmarks', msg);
      }).catch(() => {
        this._returnToStandby();
      });
      return true;
    }

    /**
     * Launches the isolated Live Navigation Map view (animated route map,
     * blind-user avatar, nearby landmark voice announcements, and simultaneous
     * camera obstacle guard) ONLY on explicit destination/direction commands.
     * Leaves all 6 existing modules and bare "Open PathGuide" untouched.
     */
    _normalizeMultilingualPlaceWords(raw) {
      let s = String(raw || '').trim();
      const map = [
        [/రైల్వే\s*స్టేషన్|రైల్వేస్టేషన్|ట్రైన్\s*స్టేషన్/g, 'railway station'],
        [/బస్\s*స్టాప్|బస్టాండ్|బస్\s*స్టాండ్|బస్\s*స్టేషన్/g, 'bus stop'],
        [/ఆసుపత్రి|హాస్పిటల్|ఆస్పత్రి/g, 'hospital'],
        [/క్లినిక్/g, 'clinic'],
        [/ఫార్మసీ|మెడికల్\s*షాప్|మందుల\s*షాప్/g, 'pharmacy'],
        [/పాఠశాల|స్కూల్/g, 'school'],
        [/కళాశాల|కాలేజీ|కాలేజ్/g, 'college'],
        [/పోలీస్\s*స్టేషన్/g, 'police station'],
        [/బ్యాంక్/g, 'bank'],
        [/ఏటీఎం/g, 'atm'],
        [/నెల్లూరు/g, 'Nellore'],
        [/रेलवे\s*स्टेशन|रेलवेस्टेशन|ट्रेन\s*स्टेशन/g, 'railway station'],
        [/बस\s*स्टॉप|बस\s*स्टैंड|बस\s*स्टेशन/g, 'bus stop'],
        [/अस्पताल|हॉस्पिटल/g, 'hospital'],
        [/क्लिनिक/g, 'clinic'],
        [/दवाखाना|मेडिकल\s*स्टोर|फार्मेसी/g, 'pharmacy'],
        [/स्कूल|विद्यालय/g, 'school'],
        [/कॉलेज|महाविद्यालय/g, 'college'],
        [/पुलिस\s*स्टेशन|थाना/g, 'police station'],
        [/बैंक/g, 'bank'],
        [/एटीएम/g, 'atm'],
        [/नेल्लोर/g, 'Nellore']
      ];
      for (const [re, rep] of map) {
        s = s.replace(re, rep);
      }
      return s.replace(/\s+/g, ' ').trim();
    }

    _extractNavigationDestination(rawTranscript) {
      const q = String(rawTranscript || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/[.?!,।॥]+$/g, '')
        .replace(/^(?:(?:నాకు|నేను|मुझे|मैं|please|can you|could you)\s+)+/i, '')
        .trim();
      if (!q) return null;

      // Ignore stop commands and bare module launchers
      if (/\b(stop|cancel|end|quit)\s+(offline\s+)?navigation\b/i.test(q)) return null;

      const navMatch =
        q.match(/(?:^|\b)(?:navigate|take\s+me|guide\s+me|walk|head|go|route\s+me|show\s+(?:me\s+)?(?:the\s+)?(?:route|way|map|directions)|find\s+(?:the\s+)?(?:route|way|directions)|give\s+(?:me\s+)?directions|direct\s+me)\s+(?:to|towards|toward|into)\s+(.+)$/i) ||
        q.match(/(?:^|\b)(?:open\s+map|show\s+map)\s+(?:to|for)\s+(.+)$/i) ||
        q.match(/(?:^|\b)(?:where\s+is|location\s+of)\s+(.+)$/i) ||
        q.match(/(?:^|\b)(?:please\s+)?(?:navigate|head|go)\s+(north[\s-]?east|north[\s-]?west|south[\s-]?east|south[\s-]?west|north|south|east|west)\b/i) ||
        q.match(/^(.+?)\s*(?:కు|కి)\s*(?:దారి\s*చూపించు|దారి\s*చూపు|రూట్\s*చూపించు|ఎలా\s*వెళ్ళాలి|వెళ్ళాలి|వెళ్ళు|దారి|తీసుకెళ్ళు)/i) ||
        q.match(/^(.+?)\s+(?:ఎక్కడ\s*ఉంది|మ్యాప్\s*చూపించు|లొకేషన్\s*చూపించు)/i) ||
        q.match(/^(?:నావిగేట్\s*టు|దారి\s*చూపించు|మ్యాప్\s*చూపించు)\s+(.+)$/i) ||
        q.match(/^(.+?)\s+(?:के\s*लिए\s*रास्ता\s*दिखाओ|का\s*रास्ता\s*दिखाओ|का\s*रास्ता\s*बताओ|तक\s*ले\s*चलो|पर\s*ले\s*चलो|कैसे\s*जाएं|कैसे\s*जाऊं|जाना\s*है|ले\s*चलो|की\s*ओर\s*चलो|कहाँ\s*है|कहां\s*है|का\s*मैप\s*दिखाओ|की\s*लोकेशन\s*दिखाओ)/i) ||
        q.match(/^(?:नेविगेट\s*करो|रास्ता\s*दिखाओ|मैप\s*दिखाओ)\s+(.+)$/i);

      if (!navMatch || !navMatch[1]) return null;

      let dest = navMatch[1]
        .replace(/^(?:(?:the|my|a|an|nearest|closest|nearby|to|for)\s+)+/i, '')
        .replace(/\s+(?:please|now|from\s+here|for\s+me|right\s+now|on\s+(?:the\s+)?map|in\s+(?:the\s+)?map|మ్యాప్\s*లో|मैप\s*में|पर)$/i, '')
        .replace(/(?:కు|కి|లో|కా|के|को)$/i, '')
        .trim();
      if (!dest) return null;

      // Never intercept the existing 6 camera/module names
      if (/^(path\s*guide|night\s*vision|vision\s*aid|object\s*detection|queue|camera\s*check|optima|staircase|sos|settings|profile|this|here|there|my\s*name|me)/i.test(dest)) {
        return null;
      }

      // Normalize joined English tokens & common Telugu/Hindi place nouns
      const joinedMap = [
        [/\brailwaystation\b/gi, 'railway station'],
        [/\btrainstation\b/gi, 'train station'],
        [/\bbusstop\b/gi, 'bus stop'],
        [/\bbusstand\b/gi, 'bus stand'],
        [/\bbusstation\b/gi, 'bus station'],
        [/\bpolicestation\b/gi, 'police station'],
        [/\bfirestation\b/gi, 'fire station'],
        [/\bmedicalshop\b/gi, 'medical shop'],
        [/\bmetrostation\b/gi, 'metro station']
      ];
      for (const [re, rep] of joinedMap) {
        dest = dest.replace(re, rep);
      }
      dest = this._normalizeMultilingualPlaceWords(dest);
      return dest.replace(/\s+/g, ' ').trim();
    }

    _launchLiveNavigationUrl(dest, langOverride = null, spokenOverride = null, rawTranscript = '') {
      const lang = langOverride || this.lastConfirmedLanguage || this.currentLanguage || 'en';
      const cleanDest = dest ? this._normalizeMultilingualPlaceWords(dest) : '';
      const targetUrl = cleanDest
        ? `./modules/live-navigation/index.html?destination=${encodeURIComponent(cleanDest)}&lang=${encodeURIComponent(lang)}`
        : `./modules/live-navigation/index.html?lang=${encodeURIComponent(lang)}`;
      const defaultMsg = cleanDest
        ? (lang === 'te' ? `${cleanDest} కు లైవ్ నావిగేషన్ మ్యాప్ తెరుస్తున్నాను.`
          : lang === 'hi' ? `${cleanDest} के लिए लाइव नेविगेशन मैप खोल रहा हूँ।`
            : `Opening live navigation to ${cleanDest}.`)
        : (lang === 'te' ? 'లైవ్ జిపిఎస్ నావిగేషన్ మ్యాప్ తెరుస్తున్నాను.'
          : lang === 'hi' ? 'लाइव जीपीएस नेविगेशन मैप खोल रहा हूँ।'
            : 'Opening live GPS navigation map.');
      const confirmMsg = spokenOverride || defaultMsg;

      this.setRobotState('speaking', cleanDest ? `Opening route to ${cleanDest}...` : 'Opening live map...');
      this.setTranscript(`✓ Live Navigation: ${cleanDest ? `"${cleanDest}"` : 'Map Ready'}`);
      this._speakAndExecuteRoute(
        { id: 'live-navigation', name: 'GPS Navigation', url: targetUrl, spokenConfirm: confirmMsg },
        confirmMsg,
        targetUrl,
        { triggerMethod: 'voice', triggerPhrase: rawTranscript, language: lang }
      );
      return true;
    }

    _tryLiveNavigationLaunch(rawTranscript) {
      const q = String(rawTranscript || '').trim();
      const dest = this._extractNavigationDestination(q);
      if (dest) {
        return this._launchLiveNavigationUrl(dest, null, null, q);
      }
      // Bare map / GPS requests in EN, TE, HI
      if (/(open\s+(?:the\s+)?(?:live\s+)?(?:gps|map|navigation\s+map)|show\s+(?:the\s+)?map|మ్యాప్\s*(?:తెరువు|ఓపెన్\s*చేయి|చూపించు)|జిపిఎస్\s*(?:తెరువు|ఆన్\s*చేయి)|मैप\s*(?:खोलो|दिखाओ)|नक्शा\s*(?:खोलो|दिखाओ)|जीपीएस\s*(?:खोलो|चालू\s*करो))/i.test(q)) {
        return this._launchLiveNavigationUrl('', null, null, q);
      }
      return false;
    }

    /**
     * Direct audio pipeline: sends recorded audio to /api/voice-intent so Gemini
     * detects spoken language, transcribes, and classifies intent in one call.
     */
    async processAudioVoiceCommand(audioDataUrl, audioMimeType) {
      return this._sendIntentRequest({
        audio: audioDataUrl,
        audioMimeType,
        language: this.savedAppLanguage || this.currentLanguage || 'en',
        autoDetectLanguage: this.autoDetectLanguage,
        conversationHistory: this.conversationHistory,
        userName: this.getUserDisplayName()
      }, '');
    }

    /**
     * Async Gemini-backed natural language intent handler with strict validation
     * and automatic fallback to local keyword/regex intent matching.
     */
    async processNaturalVoiceCommand(rawTranscript) {
      const cleaned = this._normalizeCommand(rawTranscript);
      if (!cleaned && (!rawTranscript || !rawTranscript.trim())) {
        this._returnToStandby();
        return null;
      }
      if (this._tryLiveNavigationLaunch(rawTranscript)) {
        return { liveNavigationLaunched: true };
      }
      if (this._tryOfflineLandmarkQuery(rawTranscript)) {
        return { offlineLandmarkHandled: true };
      }
      return this._sendIntentRequest({
        transcript: String(rawTranscript || '').trim().slice(0, 500),
        language: this.savedAppLanguage || this.currentLanguage || 'en',
        autoDetectLanguage: this.autoDetectLanguage,
        conversationHistory: this.conversationHistory,
        userName: this.getUserDisplayName(),
        allowProviderFallback: true
      }, rawTranscript);
    }

    async _sendIntentRequest(payload, fallbackTranscript) {
      if (this.isProcessingIntent) return null;

      const fetchFn = (typeof window !== 'undefined' && typeof window.fetch === 'function')
        ? window.fetch.bind(window)
        : (typeof fetch === 'function' ? fetch : null);

      if (!fetchFn) {
        if (fallbackTranscript) this.processVoiceCommand(fallbackTranscript);
        return null;
      }

      this.isProcessingIntent = true;
      let timer = null;
      const errLang = this.lastConfirmedLanguage || this.currentLanguage || 'en';

      const handleIntentFailure = (kind, statusLabel) => {
        this.isProcessingIntent = false;
        if (fallbackTranscript) {
          const matchedFallback = this._resolveCommand(this._normalizeCommand(fallbackTranscript), fallbackTranscript);
          if (matchedFallback) {
            this.processVoiceCommand(fallbackTranscript);
            return null;
          }
        }
        const msg = this._getLocalizedFallbackPrompt(kind, errLang);
        this._onError(msg, { kind, lang: errLang, statusLabel });
        return null;
      };

      try {
        this.setRobotState('processing', this._getUiLabel('processing_req', errLang));
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        if (controller) {
          timer = setTimeout(() => controller.abort(), this.INTENT_REQUEST_TIMEOUT_MS);
        }

        const resp = await fetchFn(this.INTENT_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller ? controller.signal : undefined
        });

        if (timer) {
          clearTimeout(timer);
          timer = null;
        }

        const data = (resp && typeof resp.json === 'function')
          ? await resp.json().catch(() => null)
          : null;

        if (!resp || !resp.ok) {
          const status = resp && Number(resp.status);
          const canRecoverAudioWithSpeech = Boolean(
            !fallbackTranscript &&
            !this._audioFallbackRetried &&
            data &&
            data.fallbackToSpeechTranscript === true &&
            this.speechService &&
            typeof this.speechService.isSupported === 'function' &&
            this.speechService.isSupported()
          );
          if (canRecoverAudioWithSpeech) {
            this._audioFallbackRetried = true;
            this.isProcessingIntent = false;
            const retryPrompt = this._getLocalizedFallbackPrompt('audio_fallback_speech', errLang);
            this.setRobotState('speaking', this._getUiLabel('speaking', errLang));
            this.setTranscript(retryPrompt);
            if (typeof this.speechService.speak === 'function') {
              this.speechService.speak(retryPrompt, () => {
                this.startCommandListening();
              });
            } else {
              this.startCommandListening();
            }
            return null;
          }

          const kind = status === 504
            ? 'timeout'
            : status === 413
              ? 'too_large'
              : status === 422
                ? 'no_speech'
                : status === 400
                  ? 'unsupported_audio'
                  : 'service_unavailable';
          const statusLabel = this._getUiLabel(kind, errLang);
          return handleIntentFailure(kind, statusLabel);
        }

        const validIntent = data && data.success ? this._validateClientIntent(data.intent) : null;
        if (!validIntent) {
          return handleIntentFailure('service_unavailable', this._getUiLabel('service_unavailable', errLang));
        }

        const spokenTranscript = validIntent.transcript || fallbackTranscript || '';
        if (spokenTranscript) {
          this.setTranscript(`"${spokenTranscript}"`);
        }

        return await this._executeIntentResult(validIntent, spokenTranscript, fetchFn);
      } catch (err) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        const isTimeout = err && err.name === 'AbortError';
        return handleIntentFailure(
          isTimeout ? 'timeout' : 'network_error',
          isTimeout ? 'Request timed out' : 'Network error'
        );
      } finally {
        if (timer) clearTimeout(timer);
        this.isProcessingIntent = false;
      }
    }

    async _executeIntentResult(validIntent, spokenTranscript, fetchFn) {
      const execEpoch = this._interactionEpoch;
      const speakAndStandby = (msg, state = 'speaking', label = 'Argus is responding...') => {
        if (execEpoch !== this._interactionEpoch) return;
        this.setRobotState(state, label);
        this.setTranscript(msg);
        if (this._standbyRecoveryTimer) {
          clearTimeout(this._standbyRecoveryTimer);
          this._standbyRecoveryTimer = null;
        }
        const queueStandby = (delayMs) => {
          if (execEpoch !== this._interactionEpoch) return;
          this._standbyRecoveryTimer = setTimeout(() => {
            this._standbyRecoveryTimer = null;
            if (execEpoch === this._interactionEpoch && !this.isRecordingAudio && !this.isProcessingIntent && !this.isListeningCommand && !this._isPreparingAudioCapture) {
              this._returnToStandby();
            }
          }, delayMs);
          if (this._standbyRecoveryTimer && typeof this._standbyRecoveryTimer.unref === 'function') {
            this._standbyRecoveryTimer.unref();
          }
        };
        if (this.speechService) {
          this.speechService.speak(msg, () => queueStandby(800));
        } else {
          queueStandby(1200);
        }
      };

      // Strictly separate savedAppLanguage vs per-turn detected/response language
      const detectedLang = (validIntent.detectedLanguage === 'en' || validIntent.detectedLanguage === 'te' || validIntent.detectedLanguage === 'hi')
        ? validIntent.detectedLanguage
        : (this.currentLanguage || 'en');
      this.detectedRequestLanguage = detectedLang;

      const targetLang = validIntent.responseLanguage || detectedLang || this.lastConfirmedLanguage || this.currentLanguage;
      if (targetLang === 'en' || targetLang === 'te' || targetLang === 'hi') {
        this.lastConfirmedLanguage = targetLang;
        this.activeResponseLanguage = targetLang;
      }

      if (validIntent.intent === 'language_switch') {
        this.setLanguage(targetLang, true);
      } else if (this.autoDetectLanguage && targetLang && targetLang !== this.currentLanguage) {
        // Speak current response in the detected/requested language without overwriting user's saved preference
        this.setLanguage(targetLang, false, { preserveSavedPreference: true, preserveHeaderSelect: true });
      }

      if (validIntent.intent === 'cancel') {
        speakAndStandby(validIntent.response || 'Cancelled.', 'idle', 'Ready');
        return validIntent;
      }

      if (
        validIntent.intent === 'clarification' ||
        validIntent.confidence < this.INTENT_CONFIDENCE_THRESHOLD
      ) {
        speakAndStandby(validIntent.response, 'speaking', 'Clarifying request...');
        return validIntent;
      }

      if (validIntent.intent === 'general_question' || validIntent.intent === 'language_switch') {
        // Safety net: if Gemini answered a map/location/destination command as general_question
        // (e.g. "I cannot use maps"), launch our built-in Live Navigation map instead!
        if (validIntent.intent === 'general_question' && spokenTranscript && this._tryLiveNavigationLaunch(spokenTranscript)) {
          return { ...validIntent, liveNavigationLaunched: true };
        }
        if (spokenTranscript) this._appendConversationTurn('user', spokenTranscript);
        this._appendConversationTurn('assistant', validIntent.response);
        speakAndStandby(validIntent.response, 'speaking', 'Argus is responding...');
        return validIntent;
      }

      if (validIntent.intent === 'open_profile') {
        const profileRoute = this.routes.find((r) => r.id === 'profile-setup');
        if (profileRoute) {
          this._speakAndExecuteRoute(profileRoute, validIntent.response || this._getSpokenConfirm(profileRoute));
        }
        return validIntent;
      }

      if (validIntent.intent === 'sos_confirmation') {
        if (validIntent.confidence < 0.75) {
          speakAndStandby(validIntent.response, 'speaking', 'Clarifying request...');
          return validIntent;
        }
        const sosRoute = this.routes.find((r) => r.id === 'emergency-sos');
        if (sosRoute) {
          // Safety: Opens explicit 5-second confirmation/cancellation workflow cleanly
          this._speakAndExecuteRoute(sosRoute, this._getSpokenConfirm(sosRoute), null, {
            triggerMethod: 'voice',
            triggerPhrase: spokenTranscript || validIntent.transcript || null,
            language: targetLang
          });
        }
        return validIntent;
      }

      // Inline Visual Question Answering (captures live camera frame and calls /api/vision directly!)
      const isInlineVisualIntent =
        validIntent.intent === 'visual_question' ||
        validIntent.intent === 'describe_scene' ||
        validIntent.intent === 'count_objects' ||
        validIntent.intent === 'read_text';

      const hasGetUserMedia = Boolean(
        typeof navigator !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function'
      );

      if (isInlineVisualIntent && !(validIntent.isLegacyExplicitVisionAid && !hasGetUserMedia)) {
        if (!hasGetUserMedia) {
          const unavailableMsg = this._getLocalizedFallbackPrompt('camera_unavailable', targetLang);
          speakAndStandby(unavailableMsg, 'error', 'Camera notice');
          return { ...validIntent, cameraError: 'unavailable' };
        }

        this.setRobotState('processing', 'Capturing view...');
        const frame = await this.captureLiveCameraFrame();
        if (!frame.ok) {
          const camMsg = frame.reason === 'denied'
            ? this._getLocalizedFallbackPrompt('camera_denied', targetLang)
            : this._getLocalizedFallbackPrompt('camera_unavailable', targetLang);
          speakAndStandby(camMsg, 'error', 'Camera notice');
          return { ...validIntent, cameraError: frame.reason || 'unavailable' };
        }

        this.setRobotState('processing', 'Analyzing view...');
        const visionController = typeof AbortController === 'function' ? new AbortController() : null;
        let visionTimer = null;
        if (visionController) {
          visionTimer = setTimeout(() => visionController.abort(), this.VISION_REQUEST_TIMEOUT_MS);
        }

        try {
          const visionResp = await fetchFn(this.VISION_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              image: frame.image,
              mode: validIntent.visionMode || 'scene',
              customPrompt: validIntent.visionPrompt || spokenTranscript,
              language: targetLang || 'en',
              conversationHistory: this.conversationHistory,
              preferProvider: 'gemini'
            }),
            signal: visionController ? visionController.signal : undefined
          });

          const visionData = visionResp && typeof visionResp.json === 'function' ? await visionResp.json() : null;
          if (!visionResp || !visionResp.ok || !visionData || !visionData.success || !visionData.description) {
            const failMsg = this._getLocalizedFallbackPrompt('vision_failed', targetLang);
            speakAndStandby(failMsg, 'error', 'Vision error');
            return validIntent;
          }

          if (spokenTranscript) this._appendConversationTurn('user', spokenTranscript);
          this._appendConversationTurn('assistant', visionData.description);
          speakAndStandby(visionData.description, 'speaking', 'Argus is answering...');
          return { ...validIntent, visionAnswer: visionData.description };
        } catch (vErr) {
          const failKind = vErr && vErr.name === 'AbortError' ? 'timeout' : 'vision_failed';
          const failMsg = this._getLocalizedFallbackPrompt(failKind, targetLang);
          speakAndStandby(failMsg, 'error', 'Vision error');
          return validIntent;
        } finally {
          if (visionTimer) {
            clearTimeout(visionTimer);
            visionTimer = null;
          }
        }
      }

      // Route Gemini `live_navigation` (or any navigation with a destination) straight to the built-in GPS Live Map!
      if (
        validIntent.routeId === 'live-navigation' ||
        validIntent.targetModule === 'live_navigation' ||
        (validIntent.intent === 'navigation' && validIntent.destination)
      ) {
        const destVal = validIntent.destination || this._extractNavigationDestination(spokenTranscript) || '';
        this._launchLiveNavigationUrl(destVal, targetLang, validIntent.response, spokenTranscript);
        return { ...validIntent, liveNavigationLaunched: true };
      }

      const targetRoute = this.routes.find((r) => r.id === validIntent.routeId);
      if (!targetRoute) {
        if (spokenTranscript) this.processVoiceCommand(spokenTranscript);
        return null;
      }

      // Crucial: If Gemini classified a destination/direction request (e.g. "navigate to railway station")
      // as "pathguide", launch the Live Navigation animated route map instead of bare PathGuide Pro!
      if (targetRoute.id === 'pathguide' && spokenTranscript && this._tryLiveNavigationLaunch(spokenTranscript)) {
        return { ...validIntent, liveNavigationLaunched: true };
      }

      const targetUrl = this._buildTargetUrlForIntent(targetRoute, validIntent, spokenTranscript);
      const spokenMsg = validIntent.response || this._getSpokenConfirm(targetRoute);
      this.setRobotState('speaking', `Opening ${targetRoute.name}...`);
      this.setTranscript(`✓ ${targetRoute.name}: "${spokenMsg}"`);
      this._speakAndExecuteRoute(targetRoute, spokenMsg, targetUrl);
      return validIntent;
    }

    _speakAndExecuteRoute(route, spokenText, overrideUrl = null, actionMeta = {}) {
      let hasExecuted = false;
      const doNavigate = () => {
        if (hasExecuted) return;
        hasExecuted = true;
        this._executeRoute(route, overrideUrl, actionMeta);
      };

      // Emergency SOS opens the explicit 5-second confirmation modal immediately without waiting 3s for prior TTS
      if (route && route.id === 'emergency-sos') {
        doNavigate();
        if (typeof root.triggerEmergencySOS !== 'function' && this.speechService) {
          this.speechService.speak(spokenText);
        }
        return;
      }

      if (this.speechService) {
        const fallbackTimer = setTimeout(doNavigate, 3000);
        this.speechService.speak(spokenText, () => {
          clearTimeout(fallbackTimer);
          doNavigate();
        });
      } else {
        doNavigate();
      }
    }

    _resolveCommand(normalizedText, rawTranscript = '') {
      if (!normalizedText && !rawTranscript) return null;

      const norm = (normalizedText || '').toLowerCase().trim();
      const raw = (rawTranscript || '').toLowerCase().trim();
      const combined = `${norm} ${raw}`.trim();

      // Tier 1: Canonical Regex Match across registered routes
      const exact = this._resolveCanonicalRoute(norm, raw);
      if (exact) return exact;

      // Tier 2: Natural-Language Intent Mapping
      const findRoute = (id) => this.routes.find(r => r.id === id);

      // Intent A: Person & Object Identification -> Object Detection Pro
      // "Who is in front of me? Please identify them", "Who is standing in front of me",
      // "Can you tell me what this object is", "Who is there", "What is ahead",
      // Telugu: "నా ముందు ఎవరు ఉన్నారు?", "ఈ వస్తువు ఏమిటో చెప్పు", "ఎవరు ఉన్నారు"
      // Hindi: "मेरे सामने कौन है? कृपया पहचानें", "सामने कौन खड़ा है", "यह कौन सी वस्तु है", "यह वस्तु क्या है"
      const isPersonOrObjectIntent = 
        /\b(who\s+is\s+(in\s+front|standing|there|here|ahead)|who\s+are\s+they|identify\s+(them|person|people|who|this|object|face|item)|what\s+is\s+this(\s+object)?|what\s+object|tell\s+me\s+what\s+this\s+is|what('s|\s+is)\s+in\s+front|what\s+do\s+you\s+see|detect\s+objects?|find\s+objects?|look\s+for\s+objects?)\b/i.test(combined) ||
        /(నా\s+ముందు\s+ఎవరు\s+ఉన్నారు|ఎవరు\s+ఉన్నారు|ఎవరు\s+నిలబడి\s+ఉన్నారు|ఈ\s+వస్తువు\s+ఏమిటి|ఈ\s+వస్తువు\s+ఏమిటో\s+చెప్పు|ఇది\s+ఏ\s+వస్తువో\s+చెప్పు|వస్తువును\s+గుర్తించు|వస్తువులను\s+గుర్తించు|నా\s+ముందు\s+ఏముంది|ఏమి\s+కనిపిస్తోంది)/i.test(combined) ||
        /(मेरे\s+सामने\s+कौन\s+है|सामने\s+कौन\s+है|सामने\s+कौन\s+खड़ा\s+है|कौन\s+है\s+यहाँ|यह\s+कौन\s+सी\s+वस्तु\s+है|यह\s+वस्तु\s+क्या\s+है|यह\s+क्या\s+है|वस्तु\s+पहचानो|वस्तुओं\s+की\s+पहचान\s+करो|पहचान\s+करो|पहचानें|मेरे\s+सामने\s+क्या\s+है)/i.test(combined);

      if (isPersonOrObjectIntent) {
        return findRoute('object-detection');
      }

      // Intent B: Reading / OCR / Text Inspection -> VisionAid AI
      // "Can you read what's written here?", "Please read this document", "Read this text", "Read label",
      // Telugu: "ఇక్కడ ఏమి రాసి ఉందో చదువు", "ఈ పత్రాన్ని చదువు", "ఈ టెక్స్ట్ చదువు", "లేబుల్ చదువు", "నాకు చదివి వినిపించు"
      // Hindi: "यहाँ क्या लिखा है पढ़ो", "यह दस्तावेज़ पढ़ो", "यह टेक्स्ट पढ़ो", "दवा की पर्ची पढ़ो", "मुझे पढ़कर सुनाओ"
      const isReadingIntent =
        /\b(read\s+(what('s|\s+is)\s+written|this(\s+text|\s+document|\s+label|\s+page|\s+book|\s+letter|\s+sign)?|text|document|label|prescription|medicine|to\s+me|for\s+me)|can\s+you\s+read|what\s+does\s+it\s+say|ocr|read\s+it)\b/i.test(combined) ||
        /(ఇక్కడ\s+ఏమి\s+రాసి\s+ఉందో\s+చదువు|ఈ\s+పత్రాన్ని\s+చదువు|ఈ\s+టెక్స్ట్\s+చదువు|టెక్స్ట్\s+చదువు|పత్రం\s+చదువు|లేబుల్\s+చదువు|నాకు\s+చదివి\s+వినిపించు|చదివి\s+చెప్పు|ఏమి\s+రాసి\s+ఉంది)/i.test(combined) ||
        /(यहाँ\s+क्या\s+लिखा\s+है\s+पढ़ो|यह\s+दस्तावेज़\s+पढ़ो|यह\s+टेक्स्ट\s+पढ़ो|टेक्स्ट\s+पढ़ो|दस्तावेज़\s+पढ़ो|दवा\s+की\s+पर्ची\s+पढ़ो|लेबल\s+पढ़ो|मुझे\s+पढ़कर\s+सुनाओ|पढ़कर\s+बताओ|क्या\s+लिखा\s+है)/i.test(combined);

      if (isReadingIntent) {
        return findRoute('visionaid');
      }

      // Intent C: Navigation Guidance / Walking / Obstacles -> PathGuide Pro
      // "Help me walk safely", "Help me navigate", "Guide me as I walk", "Show me the way",
      // "Are there obstacles in my way?", "Guide my path",
      // Telugu: "నాకు దారి చూపించు", "దారి చూపు", "నేను సురక్షితంగా నడవడానికి సహాయం చేయి", "అడ్డంకులు ఏమైనా ఉన్నాయా", "దారి"
      // Hindi: "मुझे रास्ता बताओ", "रास्ता दिखाओ", "मुझे सुरक्षित चलने में मदद करो", "चलने में मदद करो", "क्या रास्ते में कोई रुकावट है"
      const isNavigationIntent =
        /\b(help\s+me\s+(walk|navigate|move)|walk\s+safely|guide\s+(me|my\s+walking|my\s+steps|my\s+path)|show\s+(me\s+the\s+way|direction)|(check|watch|are\s+there)\s+obstacles?|obstacle\s+avoidance|safe\s+walking|walking\s+guidance)\b/i.test(combined) ||
        /(నాకు\s+దారి\s+చూపించు|దారి\s+చూపు|దారి\s+చూపించు|సురక్షితంగా\s+నడవడానికి\s+సహాయం|నడవడానికి\s+సహాయం|అడ్డంకులు\s+ఏమైనా\s+ఉన్నాయా|అడ్డంకులు\s+తనిఖీ\s+చేయి|దారి)/i.test(combined) ||
        /(मुझे\s+रास्ता\s+बताओ|रास्ता\s+दिखाओ|रास्ता\s+बताओ|सुरक्षित\s+चलने\s+में\s+मदद|चलने\s+में\s+मदद\s+करो|क्या\s+रास्ते\s+में\s+कोई\s+रुकावट\s+है|रुकावट\s+जांचो|रास्ता)/i.test(combined);

      if (isNavigationIntent) {
        return findRoute('pathguide');
      }

      // Intent D: Queue / Waiting Line Analysis -> Queue Detector
      // "Check the queue", "How many people in line", "Is there a line", "Wait line check",
      // Telugu: "క్యూ తనిఖీ చేయి", "లైన్లో ఎంతమంది ఉన్నారు", "క్యూలో ఎంతమంది ఉన్నారు", "లైన్ చెక్ చేయి"
      // Hindi: "कतार जांचो", "लाइन में कितने लोग हैं", "कतार में कितने लोग हैं", "लाइन चेक करो"
      const isQueueIntent =
        /\b(how\s+many\s+people\s+(are\s+)?(in\s+line|in\s+the\s+queue|waiting)|(check|track|is\s+there\s+a)\s+(queue|line|waiting\s+line)|queue\s+length|line\s+length)\b/i.test(combined) ||
        /(క్యూ\s+తనిఖీ\s+చేయి|క్యూ\s+చెక్\s+చేయి|లైన్\s+చెక్\s+చేయి|లైన్లో\s+ఎంతమంది\s+ఉన్నారు|క్యూలో\s+ఎంతమంది\s+ఉన్నారు|క్యూ)/i.test(combined) ||
        /(कतार\s+जांचो|कतार\s+चेक\s+करो|लाइन\s+चेक\s+करो|लाइन\s+में\s+कितने\s+लोग\s+हैं|कतार\s+में\s+कितने\s+लोग\s+हैं|कतार|क्यू)/i.test(combined);

      if (isQueueIntent) {
        return findRoute('queue-detector');
      }

      // Intent E: Darkness / Night Mode / Low Light Visibility -> Night Vision
      // "Is it too dark to see clearly?", "It's too dark", "Can't see in dark", "Turn on night vision",
      // Telugu: "చాలా చీకటిగా ఉంది", "స్పష్టంగా కనిపించడం లేదు", "చీకటి", "నైట్ విజన్"
      // Hindi: "बहुत अंधेरा है", "क्या साफ देखने के लिए बहुत अंधेरा है", "अंधेरा", "कम रोशनी"
      const isNightVisionIntent =
        /\b((too\s+dark|very\s+dark|can't\s+see|cannot\s+see|darkness|hard\s+to\s+see)\s+(to\s+see|clearly|here|around|outside)?|night\s+mode|low\s+light(\s+mode)?|night\s+vision)\b/i.test(combined) ||
        /(చాలా\s+చీకటిగా\s+ఉంది|స్పష్టంగా\s+కనిపించడం\s+లేదు|చీకటిగా\s+ఉంది|చీకటి|నైట్\s+విజన్)/i.test(combined) ||
        /(बहुत\s+अंधेरा\s+है|साफ\s+देखने\s+के\s+लिए\s+बहुत\s+अंधेरा|अंधेरा\s+है|अंधेरा|नाइट\s+विज़न|कम\s+रोशनी)/i.test(combined);

      if (isNightVisionIntent) {
        return findRoute('night-vision');
      }

      // Intent F: Camera Quality / Blur / Lens Clarity -> Optima Vision
      // "Check camera quality", "Is camera working", "Check lens", "Is camera blurry",
      // Telugu: "కెమెరా నాణ్యత తనిఖీ చేయి", "లెన్స్ చెక్ చేయి", "కెమెరా సరిగ్గా పనిచేస్తోందా"
      // Hindi: "कैमरा गुणवत्ता जांचो", "लेंस चेक करो", "क्या कैमरा ठीक काम कर रहा है"
      const isCameraQualityIntent =
        /\b((check|test|verify|inspect)\s+(camera(\s+quality)?|lens|visibility)|is\s+(the\s+camera|my\s+camera|lens)\s+(working|blurry|dirty|clean)|camera\s+check|optima)\b/i.test(combined) ||
        /(కెమెరా\s+నాణ్యత\s+తనిఖీ\s+చేయి|కెమెరా\s+చెక్\s+చేయి|లెన్స్\s+చెక్\s+చేయి|కెమెరా\s+సరిగ్గా\s+పనిచేస్తోందా|ఆప్టిమా)/i.test(combined) ||
        /(कैमरा\s+गुणवत्ता\s+जांचो|कैमरा\s+चेक\s+करो|लेंस\s+चेक\s+करो|क्या\s+कैमरा\s+ठीक\s+काम\s+कर\s+रहा\s+है|ऑप्टिमा)/i.test(combined);

      if (isCameraQualityIntent) {
        return findRoute('optima-vision');
      }

      // Intent G: Emergency SOS (matches distress cries & standalone "help", not "help me walk/read")
      const isSosIntent =
        /^(?:help|సహాయం|మదద్|मदद)$/i.test(norm) ||
        /\b(help\s+me\b(?!\s*(?:walk|navigate|read|see|find|identify|guide|with|understand|look|check))|i('m|\s+am)\s+in\s+danger|emergency|call\s+112|call\s+(my\s+)?(emergency\s+)?contact|need\s+urgent\s+help|save\s+me)\b/i.test(combined) ||
        /(సహాయం\s+కావాలి|నాకు\s+సహాయం\s+చేయండి|అత్యవసరం|నేను\s+ప్రమాదంలో\s+ఉన్నాను|కాపాడండి)/i.test(combined) ||
        /(मदद\s+चाहिए|मेरी\s+मदद\s+करो|आपातकाल|खतरे\s+में\s+हूँ|बचाओ|इमरजेंसी)/i.test(combined);

      if (isSosIntent) {
        return findRoute('emergency-sos');
      }

      // Intent H: Profile Settings
      const isProfileIntent =
        /\b(profile\s+settings|my\s+profile|edit\s+(my\s+)?(details|profile|name)|change\s+my\s+name|user\s+settings)\b/i.test(combined) ||
        /(నా\s+ప్రొఫైల్|ప్రొఫైల్\s+సెట్టింగ్స్|నా\s+పేరు\s+మార్చు|నా\s+వివరాలు\s+మార్చు)/i.test(combined) ||
        /(मेरी\s+प्रोफ़ाइल|प्रोफ़ाइल\s+सेटिंग्स|मेरा\s+नाम\s+बदलो|मेरा\s+विवरण\s+बदलो)/i.test(combined);

      if (isProfileIntent) {
        return findRoute('profile-setup');
      }

      return null;
    }

    _executeRoute(route, overrideUrl = null, actionMeta = {}) {
      try {
        if (typeof route.action === 'function') {
          route.action(actionMeta);
          this.setRobotState('idle', 'Ready');
        } else if (overrideUrl || route.url) {
          if (this._isNavigating) return;
          this._isNavigating = true;
          window.location.href = overrideUrl || route.url;
        }
      } catch (err) {
        this._isNavigating = false;
        console.error('[ArgusCompanion] Navigation error:', err);
        this.setRobotState('error', 'Navigation failed');
        this.setTranscript(`Unable to open ${route.name}. Please tap the feature card directly.`);
      }
    }

    setRobotState(state, statusText) {
      this.currentState = state;

      if (this.robotStage) {
        this.robotStage.classList.remove(
          'state-idle',
          'state-listening',
          'state-listening-wake',
          'state-processing',
          'state-speaking',
          'state-error'
        );
        this.robotStage.classList.add(`state-${state}`);
      }

      if (this.robotStatusText) {
        if (statusText) {
          this.robotStatusText.textContent = statusText;
        } else if (state === 'idle') {
          this.robotStatusText.textContent = this._getUiLabel('ready');
        }
      }

      // Update interactive 3D robot companion actions
      if (this.robot3D && typeof this.robot3D.setState === 'function') {
        this.robot3D.setState(state, statusText);
      }

      // Sync status pill / waveform indicator attributes & visibility
      if (this.wakeToggleBtn && this.wakeToggleBtn.classList) {
        this.wakeToggleBtn.classList.toggle('active-listening', state === 'listening' || state === 'listening-wake');
        this.wakeToggleBtn.classList.toggle('state-error', state === 'error');
        this.wakeToggleBtn.classList.toggle('state-processing', state === 'processing');
        this.wakeToggleBtn.classList.toggle('state-speaking', state === 'speaking');
      }
      if (this.robotStatusPill && this.robotStatusPill.style) {
        this.robotStatusPill.style.display = (state === 'listening' || state === 'listening-wake') ? 'inline-flex' : 'none';
      }
      if (this.transcriptCard && this.transcriptCard.classList) {
        this.transcriptCard.classList.toggle('has-error', state === 'error');
      }

      // Update button visual state
      if (this.tapButton) {
        this.tapButton.classList.toggle('is-listening', state === 'listening' || state === 'listening-wake');
        this.tapButton.classList.toggle('is-speaking', state === 'speaking');
        this.tapButton.classList.toggle('is-error', state === 'error');
        this.tapButton.classList.toggle('is-processing', state === 'processing');
      }

      if (this.tapButtonLabel) {
        switch (state) {
          case 'listening':
            this.tapButtonLabel.textContent = this._getUiLabel('listening');
            break;
          case 'listening-wake':
            this.tapButtonLabel.textContent = this._getUiLabel('listening_wake');
            break;
          case 'processing':
            this.tapButtonLabel.textContent = this._getUiLabel('processing');
            break;
          case 'speaking':
            this.tapButtonLabel.textContent = this._getUiLabel('speaking');
            break;
          case 'error':
            this.tapButtonLabel.textContent = this._getUiLabel('tap_retry');
            break;
          case 'idle':
          default:
            this.tapButtonLabel.textContent = this._getUiLabel('tap_to_speak');
            break;
        }
      }

      // Sync footer microphone status indicator if present
      const footerMicText = document.getElementById('footer-mic-status-text');
      if (footerMicText) {
        if (state === 'listening' || state === 'listening-wake') {
          footerMicText.textContent = 'Microphone Active';
        } else if (state === 'error') {
          footerMicText.textContent = 'Microphone Notice';
        } else {
          footerMicText.textContent = 'Microphone Ready';
        }
      }

      // Update hint text when idle
      if (state === 'idle' && this.voiceHintText) {
        this.voiceHintText.innerHTML = 'or say <strong>"Hey Argus"</strong>';
      }
    }

    setTranscript(text, isInterim = false) {
      if (!this.transcriptText || !this.transcriptCard) return;

      this.transcriptText.textContent = text;
      this.transcriptText.classList.toggle('is-interim', isInterim);
      this.transcriptCard.classList.toggle('has-content', Boolean(text && text.trim()));
    }

    _onListeningChange(listening) {
      this.isListening = listening;
      const uiLang = this.savedAppLanguage || this.currentLanguage || 'en';

      if (listening) {
        this._isStartingListening = false;
        if (this.wakeWordEnabled && this.isListeningWakeWord) {
          this.setRobotState('listening-wake', this._getUiLabel('listening_wake', uiLang) || 'Listening for "Hey Argus"...');
          if (this.wakeToggleLabel) {
            this.wakeToggleLabel.textContent = 'Hands-Free: Listening for "Hey Argus"';
          }
        } else if (this.isListeningCommand) {
          this.setRobotState('listening', this._getUiLabel('listening', uiLang) || "I'm listening...");
        }
      } else {
        this._isStartingListening = false;

        // If in wake-listening mode and browser session timed out due to silence, safely restart
        if (this.wakeWordEnabled && this.isListeningWakeWord && !this.isModalActive() && !this.isSpeaking && !this.isRecordingAudio && !this.isProcessingIntent) {
          if (this.wakeRestartTimer) clearTimeout(this.wakeRestartTimer);
          const restartEpoch = this._interactionEpoch;
          this.wakeRestartTimer = setTimeout(() => {
            this.wakeRestartTimer = null;
            if (restartEpoch === this._interactionEpoch && this.wakeWordEnabled && this.isListeningWakeWord && !this.isModalActive() && !this.isSpeaking && !this.isRecordingAudio && !this.isProcessingIntent) {
              this.startWakeWordListening();
            }
          }, 200);
          if (this.wakeRestartTimer && typeof this.wakeRestartTimer.unref === 'function') {
            this.wakeRestartTimer.unref();
          }
        } else if (this.currentState === 'listening' || this.currentState === 'listening-wake') {
          if (!this.isListeningCommand && !this.isRecordingAudio && !this._isPreparingAudioCapture && !this.isProcessingIntent) {
            this.setRobotState('idle', this._getUiLabel('ready', uiLang));
          }
        }
      }
    }

    _onSpeakingChange(speaking) {
      this.isSpeaking = speaking;
      const uiLang = this.savedAppLanguage || this.currentLanguage || 'en';
      if (!speaking && this.currentState === 'speaking') {
        if (!this.isListeningCommand && !this.isRecordingAudio && !this._isPreparingAudioCapture && !this.isProcessingIntent && !this._wakeCommandDelayTimer) {
          this.setRobotState('idle', this._getUiLabel('ready', uiLang));
        }
      }
    }

    _onError(errMsg, options = {}) {
      const errorEpoch = this._interactionEpoch;
      this._isStartingListening = false;
      this.isListeningCommand = false;
      this.isRecordingAudio = false;
      this._isPreparingAudioCapture = false;
      this.isProcessingIntent = false;

      if (this._errorRecoveryTimer) {
        clearTimeout(this._errorRecoveryTimer);
        this._errorRecoveryTimer = null;
      }

      const lang = (options && options.lang) || this.lastConfirmedLanguage || this.currentLanguage || 'en';
      const isPermissionDenied = Boolean(
        (options && options.isPermissionDenied) ||
        (errMsg && (errMsg.includes('denied') || errMsg.includes('permission') || errMsg.includes('not-allowed') || errMsg.includes('నిరాకరించ') || errMsg.includes('अस्वीकार')))
      );

      if (isPermissionDenied) {
        // Fatal permission error: disable hands-free mode
        this.wakeWordEnabled = false;
        this.isListeningWakeWord = false;
        try {
          localStorage.setItem('argus_wake_word_enabled', 'false');
        } catch (e) {}

        if (this.wakeToggleBtn) {
          this.wakeToggleBtn.classList.remove('is-active');
          this.wakeToggleBtn.setAttribute('aria-pressed', 'false');
        }
        if (this.wakeToggleLabel) {
          this.wakeToggleLabel.textContent = 'Hands-Free: Microphone Access Denied';
        }
        const permMsg = errMsg || this._getLocalizedFallbackPrompt('mic_denied', lang);
        this.setRobotState('error', 'Microphone blocked');
        this.setTranscript(permMsg);
        if (this.speechService && typeof this.speechService.speak === 'function') {
          this._speakErrorOnce(permMsg);
        }
        return;
      }

      // If in wake mode, non-fatal errors should not permanently abort wake listening
      if (this.wakeWordEnabled && this.isListeningWakeWord) {
        return;
      }

      const displayMsg = errMsg || this._getLocalizedFallbackPrompt('service_unavailable', lang);
      const statusLabel = (options && options.statusLabel) || 'Audio notice';
      this.setRobotState('error', statusLabel);
      this.setTranscript(displayMsg);

      let ttsFinished = false;
      const scheduleStandby = (delayMs = 400) => {
        if (errorEpoch !== this._interactionEpoch) return;
        ttsFinished = true;
        if (this._errorRecoveryTimer) clearTimeout(this._errorRecoveryTimer);
        this._errorRecoveryTimer = setTimeout(() => {
          this._errorRecoveryTimer = null;
          if (errorEpoch === this._interactionEpoch && this.currentState === 'error') {
            this._returnToStandby();
          }
        }, delayMs);
        if (this._errorRecoveryTimer && typeof this._errorRecoveryTimer.unref === 'function') {
          this._errorRecoveryTimer.unref();
        }
      };

      if (this.speechService && typeof this.speechService.speak === 'function') {
        this._speakErrorOnce(displayMsg, () => scheduleStandby(50));
        if (!ttsFinished) {
          this._errorRecoveryTimer = setTimeout(() => {
            this._errorRecoveryTimer = null;
            if (errorEpoch === this._interactionEpoch && this.currentState === 'error') {
              this._returnToStandby();
            }
          }, 6000);
          if (this._errorRecoveryTimer && typeof this._errorRecoveryTimer.unref === 'function') {
            this._errorRecoveryTimer.unref();
          }
        }
      } else {
        scheduleStandby(1500);
      }
    }

    _speakErrorOnce(msg, onEnd) {
      if (!this.speechService || typeof this.speechService.speak !== 'function') {
        if (onEnd) onEnd();
        return;
      }
      const now = Date.now();
      const normalized = String(msg || '').trim();
      if (normalized && normalized === this._lastErrorSpokenText && (now - this._lastErrorSpokenAt) < 1200) {
        if (onEnd) onEnd();
        return;
      }
      this._lastErrorSpokenText = normalized;
      this._lastErrorSpokenAt = now;
      this.speechService.speak(normalized, onEnd);
    }

    _escapeHTML(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }
  }

  // Auto-instantiate and export
  const controller = new ArgusCompanionController();
  root.argusCompanion = controller;

})(typeof window !== 'undefined' ? window : this);
