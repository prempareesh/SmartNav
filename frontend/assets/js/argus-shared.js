/**
 * Argus.AI — Shared Language, Speech, Capability & Module Runtime Service
 * Single source of truth for English ('en'), Telugu ('te'), and Hindi ('hi')
 * across the main Companion hub, all six assistive modules, and future modules.
 *
 * Security & Accessibility principles:
 * - Zero API keys or secrets stored here.
 * - Updates DOM via textContent/attributes only (never unsafe innerHTML).
 * - Strictly separates saved user preference from per-turn detected/response language.
 */

(function (root) {
  'use strict';

  const STORAGE_KEYS = {
    LANGUAGE: 'argus_language_preference',
    PROFILE: 'argus_user_profile',
    EMERGENCY_CONTACT: 'argus_emergency_contact',
    WAKE_WORD: 'argus_wake_word_enabled'
  };

  const LANGUAGES = {
    en: { code: 'en', bcp47: 'en-IN', recognitionLang: 'en-IN', speechLang: 'en-IN', name: 'English', nativeLabel: 'EN' },
    te: { code: 'te', bcp47: 'te-IN', recognitionLang: 'te-IN', speechLang: 'te-IN', name: 'Telugu', nativeLabel: 'తెలుగు' },
    hi: { code: 'hi', bcp47: 'hi-IN', recognitionLang: 'hi-IN', speechLang: 'hi-IN', name: 'Hindi', nativeLabel: 'हिन्दी' }
  };

  // Canonical module registry — single integration point for existing and future modules
  const MODULES = {
    pathguide: { id: 'pathguide', name: 'PathGuide Pro', url: './modules/night-vision/index.html', vercelPath: '/night-vision' },
    'object-detection': { id: 'object-detection', name: 'Object Detection Pro', url: './modules/object-detection/index.html', vercelPath: '/object-detection' },
    visionaid: { id: 'visionaid', name: 'VisionAid AI', url: './modules/visual-explanation/index.html', vercelPath: '/visual-explanation' },
    'queue-detector': { id: 'queue-detector', name: 'Queue Detector', url: './modules/queue-detection/index.html', vercelPath: '/queue-detection' },
    'optima-vision': { id: 'optima-vision', name: 'Optima Vision', url: './modules/camera-check/index.html', vercelPath: '/camera-check' },
    'night-vision': { id: 'night-vision', name: 'Night Vision', url: './modules/night-vision/index.html?mode=ON', vercelPath: '/night-vision' }
  };

  const AUDIO_MIME_CANDIDATES = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
    'audio/aac'
  ];

  const SUPPORTED_AUDIO_BASE_MIMES = [
    'audio/webm',
    'audio/ogg',
    'audio/mp4',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/aac',
    'audio/x-m4a'
  ];

  const MESSAGES = {
    en: {
      // Shared & Companion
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
      no_speech: 'No speech detected',
      mic_blocked: 'Microphone blocked',
      listening_prompt: 'Listening. Please speak now.',
      audio_fallback_speech: 'Switching to voice recognition. Please speak your question again.',
      processing_prompt: 'Processing your question.',
      err_no_speech: "I couldn't hear you. Please try again.",
      err_too_large: 'Voice recording was too long. Please keep it short and try again.',
      err_unsupported_audio: 'This audio format is not supported. Please try again.',
      err_network: 'Network error occurred. Please check your connection and try again.',
      err_timeout: 'The request timed out. Please try again.',
      err_service_unavailable: 'The AI service is temporarily unavailable. Please try again.',
      err_mic_denied: 'Microphone permission was denied. Please allow microphone access in your browser settings.',
      err_camera_denied: 'Camera permission was denied. Camera access is required to answer that visual question.',
      err_camera_unavailable: 'Camera access is required to answer that visual question. Camera is unavailable on this device.',
      err_vision_failed: 'I could not analyze the camera image right now. Please try again.',
      err_clarify: 'Could you please repeat that clearly?',
      wake_unsupported: 'Hands-free wake word requires Speech Recognition (Chrome, Edge, or Safari). Tap to Speak still works here.',

      // PathGuide Pro & Night Vision
      pg_back: '← BACK TO ARGUS HUB',
      pg_loading_title: 'Loading PathGuide AI...',
      pg_loading_sub: 'Initializing neural obstacle detector & vision enhancement...',
      pg_ready: 'PathGuide Pro Ready (AI Obstacle Vision)',
      pg_load_err: 'Detector Load Error - Check connection',
      pg_voice_label: 'Voice Guidance',
      pg_nv_label: '🌙 Night Vision:',
      pg_caution: 'Assists with visible obstacles. Use mobility cane for steps & drop-offs.',
      pg_start: 'Start Guidance',
      pg_stop: 'Stop',
      pg_paused: 'Guidance Paused',
      pg_cam_req: 'Requesting live camera feed...',
      pg_cam_active: 'PathGuide Active — Scanning Obstacles',
      pg_online: 'PathGuide online. Monitoring walking path for obstacles.',
      pg_cam_denied: 'Camera access denied. Please grant camera permission.',
      pg_cam_not_found: 'No camera hardware detected.',
      pg_near_darkness_status: 'Near Darkness — Sensor signal insufficient. Move cautiously.',
      pg_near_darkness_speech: 'Scene in near darkness. Visual detection unreliable. Use mobility cane.',
      pg_stop_status: 'STOP — {item} Directly Ahead [{prox}]',
      pg_stop_speech: 'Stop. {item} directly ahead. Check path before stepping.',
      pg_caution_left_status: 'Caution — {item} on Left',
      pg_caution_left_speech: 'Caution. {item} on your left.',
      pg_caution_right_status: 'Caution — {item} on Right',
      pg_caution_right_speech: 'Caution. {item} on your right.',
      pg_narrow_status: 'Narrow Passage — Obstacles on Both Sides',
      pg_narrow_speech: 'Narrow passage. Obstacles on both left and right. Proceed with caution.',
      pg_open_status: 'Possible Open Path (Move Cautiously)',
      pg_open_speech: 'Possible open path ahead. Move cautiously.',
      nv_mode_set: 'Night Vision mode set to {mode}.',
      nv_low_light_on: 'Low light detected. Night vision enhancement active.',
      nv_near_darkness: 'Scene is near darkness. Visual detection may be unreliable.',
      nv_normal_light: 'Normal lighting restored. Night vision enhancement deactivated.',

      // Object Detection Pro
      od_back: 'BACK TO DASHBOARD',
      od_status_loading: 'LOADING AI MODEL...',
      od_status_ready: 'MODEL READY',
      od_status_cam_off: 'CAMERA OFF',
      od_status_err: 'LOAD ERROR',
      od_online: 'Object detection online. Scanning your surroundings.',
      od_voice_title: 'Voice Guidance',
      od_voice_desc: 'Speaks detected objects in real-time.',
      od_thresh_title: 'Accuracy Threshold',
      od_thresh_desc: 'Minimum confidence for detection.',
      od_scene_title: 'Scene Intelligence',
      od_scene_desc: 'Analyze unfamiliar objects, scene context, or medicine with multimodal vision.',
      od_inspect_btn: 'INSPECT SCENE',
      od_analyzing_btn: 'ANALYZING SCENE...',
      od_analyzing_speech: 'Analyzing scene with Vision AI.',
      od_analyzing_panel: 'Capturing camera snapshot and analyzing scene with Vision AI...',
      od_scene_failed: 'Scene analysis unavailable. Please try again.',
      od_scene_prefix: 'Could not complete scene analysis: {err}',
      od_read_aloud: '🔊 READ ALOUD',
      od_scanning: 'SCANNING FOR OBJECTS...',
      od_i_see: 'I see {summary}.',
      od_pos_center: '{items} ahead in center',
      od_pos_left: '{items} on your left',
      od_pos_right: '{items} on your right',
      od_and: ' and ',

      // Queue Detector
      qd_back: 'Return',
      qd_start_btn: 'Tap to Start Assistant',
      qd_start_hint: 'Please allow camera permission when prompted.',
      qd_waiting_cam: 'Waiting for camera…',
      qd_init_engine: 'Initializing multi-person queue engine...',
      qd_req_cam: 'Requesting live camera feed...',
      qd_loading_model: 'Loading AI Multi-Person Detector...',
      qd_online_status: 'Queue Assistant Online',
      qd_online_speech: 'Queue assistant online. Monitoring personal distance and queue line.',
      qd_cam_denied: 'Camera Access Denied or Unavailable',
      qd_cam_denied_sub: 'Please allow camera access in browser permissions.',
      qd_init_err: 'Initialization Error: {err}',
      qd_banner_close: 'TOO CLOSE — MOVE BACK SLIGHTLY',
      qd_banner_optimal: 'CORRECT DISTANCE — HOLD POSITION',
      qd_banner_far: 'TOO FAR — MOVE FORWARD SLIGHTLY',
      qd_banner_clear: 'PATH CLEAR — NO PERSON AHEAD',
      qd_speech_close: 'Too close. Step back slightly.',
      qd_speech_far: 'Gap ahead. Move forward slightly.',
      qd_speech_optimal: 'Correct distance. Hold position.',
      qd_speech_clear: 'Queue path is clear ahead.',
      qd_speech_count_one: '1 person in queue line ahead.',
      qd_speech_count_many: '{count} people in queue line ahead.',
      qd_flow_clear_empty: 'Queue corridor clear. No people detected.',
      qd_flow_clear_outside: 'Queue corridor clear ({count} outside corridor).',
      qd_flow_advancing: '{count} in queue line. Queue advancing forward.',
      qd_flow_holding: '{count} in queue line. Queue line holding.',
      qd_status_too_close: 'TOO CLOSE',
      qd_status_optimal: 'OPTIMAL',
      qd_status_too_far: 'TOO FAR',
      qd_status_clear: 'CLEAR',
      qd_roi_full: 'Corridor: Full View',
      qd_roi_center: 'Corridor: Center',
      qd_roi_full_speech: 'Queue region set to full camera view.',
      qd_roi_center_speech: 'Queue region set to center corridor.',

      // Optima Vision (Camera Check)
      ov_back: '← BACK TO ARGUS HUB',
      ov_tap_hint: 'TAP SCREEN TO ENABLE VOICE GUIDANCE',
      ov_active_speech: 'Optima Vision Active. Monitoring camera clarity...',
      ov_active_desc: 'Optima Vision Monitoring Active',
      ov_cam_err: 'Unable to access camera. Please allow camera permissions.',
      ov_clear_badge: 'OPTIMAL VISION',
      ov_clear_text: 'CLEAR',
      ov_clear_title: 'Camera Vision Clear & Safe',
      ov_clear_desc: 'Camera lens is clear and unobstructed. All AI modules operational.',
      ov_clear_speech: 'Vision clear. All systems normal.',
      ov_blurry_badge: 'UNCLEAR / BLURRY',
      ov_blurry_text: 'BLURRY',
      ov_blurry_title: 'Warning: Lens Obstructed or Blurry',
      ov_blurry_desc: 'Warning. Lens partially obstructed or low light.',
      ov_blurry_speech: 'Warning. Camera vision is unclear.',
      ov_black_badge: 'VISION BLOCKED',
      ov_black_text: 'BLOCKED',
      ov_black_title: 'Alert: Camera Vision Completely Blocked',
      ov_black_desc: 'Alert. Camera vision blocked completely or dark.',
      ov_black_speech: 'Alert. Camera vision blocked completely.',

      // VisionAid AI extras
      va_back: '← ARGUS HUB',
      va_analyzing_wait: 'Analyzing image. Please wait.',
      va_analyzing_panel: 'VisionAid AI is analyzing the image... Please hold.',
      va_cam_unavailable: 'Camera access is unavailable. Please upload an image to analyze.',
      va_cam_denied: "Camera permission not granted. You can still use 'Upload Image' above to analyze photos.",
      va_cam_active: 'Camera Feed Active',
      va_cam_webcam: 'Webcam Active',
      va_cam_perm_req: 'Camera Permission Required',
      va_img_loaded: 'Image loaded successfully. Ready for scan.',
      va_img_ready_info: 'Image loaded. Ready for AI Analysis.',
      va_mode_switched: 'Switched to {mode} mode',
      va_scan_btn: '⚡ SCAN FOR AI ANALYSIS',
      va_analyzing_btn: '⚙️ ANALYZING SCENE...',
      va_err_prefix: 'Unable to complete analysis: {err}. Please check connection and try again.',
      va_failed_info: 'Analysis failed',
      va_local_offline: 'AI Vision service is temporarily unreachable, and on-device neural detector could not be loaded. Please verify internet connection.',
      va_local_none: '[Local Fallback] No prominent foreground objects detected in this view.',
      va_local_found: '[Local Neural Fallback] Detected objects: {labels}. Connect to internet for detailed multimodal descriptions.',
      va_mode_scene: 'Scene & Objects',
      va_mode_medicine: 'Medicine',
      va_mode_document: 'Document Read',
      va_mode_navigation: 'Path Guidance',
      va_btn_camera: '📷 Live Camera',
      va_btn_upload: '📁 Upload Image',
      va_replay: '🔊 Replay Speech'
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
      no_speech: 'మాట వినిపించలేదు',
      mic_blocked: 'మైక్రోఫోన్ అనుమతి లేదు',
      listening_prompt: 'వింటున్నాను. దయచేసి ఇప్పుడు మాట్లాడండి.',
      audio_fallback_speech: 'దయచేసి మీ ప్రశ్నను మళ్లీ స్పష్టంగా చెప్పండి.',
      processing_prompt: 'మీ ప్రశ్నను ప్రాసెస్ చేస్తున్నాను.',
      err_no_speech: 'మీ మాట వినిపించలేదు. దయచేసి మళ్లీ ప్రయత్నించండి.',
      err_too_large: 'వాయిస్ సందేశం చాలా పెద్దదిగా ఉంది. దయచేసి చిన్నగా చెప్పి మళ్లీ ప్రయత్నించండి.',
      err_unsupported_audio: 'ఈ ఆడియో ఫార్మాట్‌కు మద్దతు లేదు. దయచేసి మళ్లీ ప్రయత్నించండి.',
      err_network: 'నెట్‌వర్క్ లోపం వచ్చింది. దయచేసి ఇంటర్నెట్ తనిఖీ చేసి మళ్లీ ప్రయత్నించండి.',
      err_timeout: 'అభ్యర్థన సమయం ముగిసింది. దయచేసి మళ్లీ ప్రయత్నించండి.',
      err_service_unavailable: 'ఏఐ సేవ తాత్కాలికంగా అందుబాటులో లేదు. దయచేసి మళ్లీ ప్రయత్నించండి.',
      err_mic_denied: 'మైక్రోఫోన్ అనుమతి నిరాకరించబడింది. దయచేసి బ్రౌజర్ సెట్టింగ్స్‌లో మైక్రోఫోన్‌ను అనుమతించండి.',
      err_camera_denied: 'ఆ దృశ్య ప్రశ్నకు సమాధానం ఇవ్వడానికి కెమెరా అనుమతి అవసరం. కెమెరా అనుమతి నిరాకరించబడింది.',
      err_camera_unavailable: 'ఆ దృశ్య ప్రశ్నకు సమాధానం ఇవ్వడానికి కెమెరా యాక్సెస్ అవసరం, కానీ ఈ పరికరంలో కెమెరా అందుబాటులో లేదు.',
      err_vision_failed: 'ప్రస్తుతం దృశ్యాన్ని విశ్లేషించలేకపోయాను. దయచేసి మళ్లీ ప్రయత్నించండి.',
      err_clarify: 'దయచేసి మళ్లీ స్పష్టంగా చెప్పండి.',
      wake_unsupported: 'హ్యాండ్స్-ఫ్రీ వేక్ వర్డ్ కోసం స్పీచ్ రికగ్నిషన్ అవసరం (Chrome, Edge లేదా Safari). "మాట్లాడడానికి నొక్కండి" బటన్ పని చేస్తుంది.',

      // PathGuide Pro & Night Vision
      pg_back: '← ఆర్గస్ హబ్‌కు వెళ్ళండి',
      pg_loading_title: 'పాత్‌గైడ్ ఏఐ లోడ్ అవుతోంది...',
      pg_loading_sub: 'అడ్డంకుల గుర్తింపు & విజన్ మెరుగుదల ప్రారంభమవుతోంది...',
      pg_ready: 'పాత్‌గైడ్ ప్రో సిద్ధంగా ఉంది',
      pg_load_err: 'మోడల్ లోడ్ కాలేదు - ఇంటర్నెట్ తనిఖీ చేయండి',
      pg_voice_label: 'వాయిస్ మార్గదర్శనం',
      pg_nv_label: '🌙 నైట్ విజన్:',
      pg_caution: 'కనిపించే అడ్డంకులకు సహాయం చేస్తుంది. మెట్లు మరియు లోతుల కోసం వాకింగ్ కేన్ ఉపయోగించండి.',
      pg_start: 'మార్గదర్శనం ప్రారంభించు',
      pg_stop: 'ఆపు',
      pg_paused: 'మార్గదర్శనం ఆపబడింది',
      pg_cam_req: 'లైవ్ కెమెరా కోసం అభ్యర్థిస్తున్నాము...',
      pg_cam_active: 'పాత్‌గైడ్ యాక్టివ్ — అడ్డంకులను తనిఖీ చేస్తోంది',
      pg_online: 'పాత్‌గైడ్ ఆన్‌లైన్ లో ఉంది. నడిచే దారిలో అడ్డంకులను పరిశీలిస్తున్నాను.',
      pg_cam_denied: 'కెమెరా అనుమతి నిరాకరించబడింది. దయచేసి కెమెరా అనుమతి ఇవ్వండి.',
      pg_cam_not_found: 'కెమెరా హార్డ్‌వేర్ కనుగొనబడలేదు.',
      pg_near_darkness_status: 'చీకటి ఎక్కువగా ఉంది — దృశ్య సంకేతం సరిపోదు. జాగ్రత్తగా నడవండి.',
      pg_near_darkness_speech: 'దృశ్యం చాలా చీకటిగా ఉంది. గుర్తింపు నమ్మదగినది కాదు. జాగ్రత్తగా ఉండండి.',
      pg_stop_status: 'ఆగండి — ముందు {item} ఉంది [{prox}]',
      pg_stop_speech: 'ఆగండి. మీ ముందు {item} ఉంది. అడుగు వేసే ముందు దారిని తనిఖీ చేయండి.',
      pg_caution_left_status: 'జాగ్రత్త — ఎడమవైపు {item} ఉంది',
      pg_caution_left_speech: 'జాగ్రత్త. మీ ఎడమవైపు {item} ఉంది.',
      pg_caution_right_status: 'జాగ్రత్త — కుడివైపు {item} ఉంది',
      pg_caution_right_speech: 'జాగ్రత్త. మీ కుడివైపు {item} ఉంది.',
      pg_narrow_status: 'ఇరుకైన దారి — రెండు వైపులా అడ్డంకులు ఉన్నాయి',
      pg_narrow_speech: 'ఇరుకైన దారి. ఎడమ మరియు కుడి వైపులా అడ్డంకులు ఉన్నాయి. జాగ్రత్తగా ముందుకు సాగండి.',
      pg_open_status: 'ముందు దారి ఖాళీగా ఉండవచ్చు (జాగ్రత్తగా నడవండి)',
      pg_open_speech: 'ముందు దారి ఖాళీగా కనిపిస్తోంది. జాగ్రత్తగా ముందుకు సాగండి.',
      nv_mode_set: 'నైట్ విజన్ మోడ్ {mode} కు సెట్ చేయబడింది.',
      nv_low_light_on: 'తక్కువ వెలుతురు గుర్తించబడింది. నైట్ విజన్ మోడ్ ప్రారంభమైంది.',
      nv_near_darkness: 'దృశ్యం చాలా చీకటిగా ఉంది. గుర్తింపు నమ్మదగినది కాకపోవచ్చు.',
      nv_normal_light: 'సాధారణ వెలుతురు తిరిగి వచ్చింది. నైట్ విజన్ ఆపబడింది.',

      // Object Detection Pro
      od_back: 'డ్యాష్‌బోర్డ్‌కు వెళ్ళండి',
      od_status_loading: 'ఏఐ మోడల్ లోడ్ అవుతోంది...',
      od_status_ready: 'మోడల్ సిద్ధంగా ఉంది',
      od_status_cam_off: 'కెమెరా ఆఫ్‌లో ఉంది',
      od_status_err: 'లోడ్ లోపం',
      od_online: 'వస్తువుల గుర్తింపు ప్రారంభమైంది. మీ పరిసరాలను స్కాన్ చేస్తున్నాను.',
      od_voice_title: 'వాయిస్ మార్గదర్శనం',
      od_voice_desc: 'గుర్తించిన వస్తువులను వెంటనే చెప్తుంది.',
      od_thresh_title: 'ఖచ్చితత్వ స్థాయి',
      od_thresh_desc: 'గుర్తింపు కోసం కనీస నమ్మకం.',
      od_scene_title: 'దృశ్య విశ్లేషణ',
      od_scene_desc: 'తెలియని వస్తువులు లేదా మందులను మల్టీమోడల్ ఏఐతో విశ్లేషించండి.',
      od_inspect_btn: 'దృశ్యాన్ని పరిశీలించు',
      od_analyzing_btn: 'విశ్లేషిస్తున్నాము...',
      od_analyzing_speech: 'విజన్ ఏఐతో దృశ్యాన్ని విశ్లేషిస్తున్నాను.',
      od_analyzing_panel: 'కెమెరా చిత్రం తీసి విజన్ ఏఐతో విశ్లేషిస్తున్నాము...',
      od_scene_failed: 'దృశ్య విశ్లేషణ అందుబాటులో లేదు. దయచేసి మళ్లీ ప్రయత్నించండి.',
      od_scene_prefix: 'దృశ్య విశ్లేషణ పూర్తి కాలేదు: {err}',
      od_read_aloud: '🔊 మళ్లీ చదువు',
      od_scanning: 'వస్తువుల కోసం స్కాన్ చేస్తోంది...',
      od_i_see: 'నాకు {summary} కనిపిస్తున్నాయి.',
      od_pos_center: 'ముందు మధ్యలో {items}',
      od_pos_left: 'మీ ఎడమవైపు {items}',
      od_pos_right: 'మీ కుడివైపు {items}',
      od_and: ' మరియు ',

      // Queue Detector
      qd_back: 'వెనక్కి వెళ్ళు',
      qd_start_btn: 'అసిస్టెంట్ ప్రారంభించడానికి నొక్కండి',
      qd_start_hint: 'దయచేసి అడిగినప్పుడు కెమెరా అనుమతి ఇవ్వండి.',
      qd_waiting_cam: 'కెమెరా కోసం వేచి చూస్తోంది…',
      qd_init_engine: 'క్యూ డిటెక్షన్ ఇంజిన్ ప్రారంభమవుతోంది...',
      qd_req_cam: 'లైవ్ కెమెరా కోసం అభ్యర్థిస్తున్నాము...',
      qd_loading_model: 'క్యూ గుర్తింపు మోడల్ లోడ్ అవుతోంది...',
      qd_online_status: 'క్యూ అసిస్టెంట్ ఆన్‌లైన్‌లో ఉంది',
      qd_online_speech: 'క్యూ అసిస్టెంట్ సిద్ధంగా ఉంది. క్యూ లైన్ మరియు దూరాన్ని పరిశీలిస్తున్నాను.',
      qd_cam_denied: 'కెమెరా అనుమతి నిరాకరించబడింది లేదా అందుబాటులో లేదు',
      qd_cam_denied_sub: 'దయచేసి బ్రౌజర్ సెట్టింగ్స్‌లో కెమెరా అనుమతి ఇవ్వండి.',
      qd_init_err: 'ప్రారంభ లోపం: {err}',
      qd_banner_close: 'చాలా దగ్గరగా ఉన్నారు — కొంచెం వెనక్కి వెళ్ళండి',
      qd_banner_optimal: 'సరైన దూరం — అలాగే ఉండండి',
      qd_banner_far: 'దూరం ఎక్కువైంది — కొంచెం ముందుకు రండి',
      qd_banner_clear: 'దారి ఖాళీగా ఉంది — ముందు ఎవరూ లేరు',
      qd_speech_close: 'చాలా దగ్గరగా ఉన్నారు. కొంచెం వెనక్కి అడుగు వేయండి.',
      qd_speech_far: 'ముందు ఖాళీ ఉంది. కొంచెం ముందుకు నడవండి.',
      qd_speech_optimal: 'సరైన దూరం. అలాగే ఉండండి.',
      qd_speech_clear: 'క్యూ దారి ముందు ఖాళీగా ఉంది.',
      qd_speech_count_one: 'క్యూ లైన్‌లో మీ ముందు 1 వ్యక్తి ఉన్నారు.',
      qd_speech_count_many: 'క్యూ లైన్‌లో మీ ముందు {count} మంది ఉన్నారు.',
      qd_flow_clear_empty: 'క్యూ కారిడార్ ఖాళీగా ఉంది. ఎవరూ లేరు.',
      qd_flow_clear_outside: 'క్యూ కారిడార్ ఖాళీగా ఉంది ({count} బయట ఉన్నారు).',
      qd_flow_advancing: 'క్యూలో {count} మంది ఉన్నారు. లైన్ ముందుకు కదులుతోంది.',
      qd_flow_holding: 'క్యూలో {count} మంది ఉన్నారు. లైన్ ఆగి ఉంది.',
      qd_status_too_close: 'చాలా దగ్గర',
      qd_status_optimal: 'సరైన దూరం',
      qd_status_too_far: 'చాలా దూరం',
      qd_status_clear: 'ఖాళీ',
      qd_roi_full: 'కారిడార్: పూర్తి దృశ్యం',
      qd_roi_center: 'కారిడార్: మధ్య భాగం',
      qd_roi_full_speech: 'క్యూ ప్రాంతం పూర్తి కెమెరా దృశ్యానికి సెట్ చేయబడింది.',
      qd_roi_center_speech: 'క్యూ ప్రాంతం మధ్య కారిడార్‌కు సెట్ చేయబడింది.',

      // Optima Vision (Camera Check)
      ov_back: '← ఆర్గస్ హబ్‌కు వెళ్ళండి',
      ov_tap_hint: 'వాయిస్ మార్గదర్శనం కోసం స్క్రీన్‌ను నొక్కండి',
      ov_active_speech: 'ఆప్టిమా విజన్ సిద్ధంగా ఉంది. కెమెరా స్పష్టతను తనిఖీ చేస్తున్నాను.',
      ov_active_desc: 'ఆప్టిమా విజన్ పర్యవేక్షణ ప్రారంభమైంది',
      ov_cam_err: 'కెమెరాను యాక్సెస్ చేయడం సాధ్యం కాలేదు. దయచేసి కెమెరా అనుమతి ఇవ్వండి.',
      ov_clear_badge: 'స్పష్టమైన దృశ్యం',
      ov_clear_text: 'స్పష్టంగా ఉంది',
      ov_clear_title: 'కెమెరా దృశ్యం స్పష్టంగా మరియు సురక్షితంగా ఉంది',
      ov_clear_desc: 'కెమెరా లెన్స్ స్పష్టంగా ఉంది. అన్ని ఏఐ మాడ్యూల్స్ సిద్ధంగా ఉన్నాయి.',
      ov_clear_speech: 'దృశ్యం స్పష్టంగా ఉంది. అన్ని వ్యవస్థలు సరిగ్గా ఉన్నాయి.',
      ov_blurry_badge: 'అస్పష్టంగా ఉంది',
      ov_blurry_text: 'మసకగా ఉంది',
      ov_blurry_title: 'హెచ్చరిక: లెన్స్ మసకగా లేదా తక్కువ వెలుతురులో ఉంది',
      ov_blurry_desc: 'కెమెరా స్పష్టత తక్కువగా ఉంది. దయచేసి లెన్స్ శుభ్రం చేయండి.',
      ov_blurry_speech: 'హెచ్చరిక. కెమెరా దృశ్యం అస్పష్టంగా ఉంది.',
      ov_black_badge: 'దృశ్యం మూసుకుపోయింది',
      ov_black_text: 'కనిపించట్లేదు',
      ov_black_title: 'అప్రమత్తం: కెమెరా దృశ్యం పూర్తిగా మూసుకుపోయింది',
      ov_black_desc: 'కెమెరా పూర్తిగా చీకటిగా లేదా మూసుకుని ఉంది. లెన్స్ తనిఖీ చేయండి.',
      ov_black_speech: 'అప్రమత్తం. కెమెరా దృశ్యం పూర్తిగా మూసుకుపోయింది.',

      // VisionAid AI
      va_back: '← ఆర్గస్ హబ్',
      va_analyzing_wait: 'చిత్రాన్ని విశ్లేషిస్తున్నాను. దయచేసి వేచి ఉండండి.',
      va_analyzing_panel: 'విజన్ ఎయిడ్ ఏఐ చిత్రాన్ని విశ్లేషిస్తోంది... దయచేసి వేచి ఉండండి.',
      va_cam_unavailable: 'కెమెరా అందుబాటులో లేదు. దయచేసి ఫోటో అప్‌లోడ్ చేసి విశ్లేషించండి.',
      va_cam_denied: 'కెమెరా అనుమతి నిరాకరించబడింది. దయచేసి కెమెరాకు అనుమతి ఇవ్వండి లేదా ఫోటోను అప్‌లోడ్ చేయండి.',
      va_cam_active: 'కెమెరా ఫీడ్ యాక్టివ్',
      va_cam_webcam: 'వెబ్‌క్యామ్ యాక్టివ్',
      va_cam_perm_req: 'కెమెరా అనుమతి అవసరం',
      va_img_loaded: 'చిత్రం లోడ్ అయింది. స్కాన్ కోసం సిద్ధంగా ఉంది.',
      va_img_ready_info: 'చిత్రం లోడ్ అయింది. ఏఐ విశ్లేషణకు సిద్ధం.',
      va_mode_switched: '{mode} మోడ్‌లోకి మార్చబడింది',
      va_scan_btn: '⚡ ఏఐ విశ్లేషణ ప్రారంభించు',
      va_analyzing_btn: '⚙️ విశ్లేషిస్తున్నాము...',
      va_err_prefix: 'విశ్లేషణ పూర్తి కాలేదు: {err}. దయచేసి కనెక్షన్ తనిఖీ చేసి మళ్లీ ప్రయత్నించండి.',
      va_failed_info: 'విశ్లేషణ విఫలమైంది',
      va_local_offline: 'ఏఐ విజన్ సేవ అందుబాటులో లేదు మరియు ఆఫ్‌లైన్ డిటెక్టర్ లోడ్ కాలేదు. దయచేసి ఇంటర్నెట్ తనిఖీ చేయండి.',
      va_local_none: '[స్థానిక పరిశీలన] ఈ చిత్రంలో స్పష్టమైన వస్తువులు ఏవీ కనిపించలేదు.',
      va_local_found: '[స్థానిక పరిశీలన] గుర్తించిన వస్తువులు: {labels}. పూర్తి వివరాల కోసం ఇంటర్నెట్ కనెక్ట్ చేయండి.',
      va_mode_scene: 'దృశ్యం & వస్తువులు',
      va_mode_medicine: 'మందులు',
      va_mode_document: 'పత్రం చదవండి',
      va_mode_navigation: 'దారి మార్గదర్శనం',
      va_btn_camera: '📷 లైవ్ కెమెరా',
      va_btn_upload: '📁 ఫోటో అప్‌లోడ్',
      va_replay: '🔊 మళ్లీ వినండి'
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
      no_speech: 'कोई आवाज़ नहीं सुनी',
      mic_blocked: 'माइक्रोफ़ोन अनुमति नहीं',
      listening_prompt: 'सुन रहा हूँ। कृपया अब बोलें।',
      audio_fallback_speech: 'कृपया अपना प्रश्न फिर से स्पष्ट बोलें।',
      processing_prompt: 'आपके प्रश्न को समझ रहा हूँ।',
      err_no_speech: 'मैं आपकी आवाज़ नहीं सुन सका। कृपया पुनः प्रयास करें।',
      err_too_large: 'ऑडियो संदेश बहुत लंबा था। कृपया छोटा बोलकर पुनः प्रयास करें।',
      err_unsupported_audio: 'इस ऑडियो फ़ॉर्मेट का समर्थन नहीं है। कृपया पुनः प्रयास करें।',
      err_network: 'नेटवर्क त्रुटि हुई। कृपया इंटरनेट जांचें और फिर से प्रयास करें।',
      err_timeout: 'अनुरोध का समय समाप्त हो गया। कृपया फिर से प्रयास करें।',
      err_service_unavailable: 'एआई सेवा अस्थायी रूप से उपलब्ध नहीं है। कृपया फिर से प्रयास करें।',
      err_mic_denied: 'माइक्रोफ़ोन अनुमति अस्वीकार कर दी गई है। कृपया ब्राउज़र सेटिंग्स में अनुमति दें।',
      err_camera_denied: 'इस दृश्य प्रश्न का उत्तर देने के लिए कैमरा अनुमति आवश्यक है। कैमरा अनुमति अस्वीकार कर दी गई है।',
      err_camera_unavailable: 'इस दृश्य प्रश्न का उत्तर देने के लिए कैमरा आवश्यक है, लेकिन इस डिवाइस पर कैमरा उपलब्ध नहीं है।',
      err_vision_failed: 'अभी दृश्य का विश्लेषण नहीं हो सका। कृपया पुनः प्रयास करें।',
      err_clarify: 'कृपया दोबारा स्पष्ट बोलें।',
      wake_unsupported: 'हैंड्स-फ़्री वेक वर्ड के लिए स्पीच रिकग्निशन आवश्यक है (Chrome, Edge, या Safari)। बोलने के लिए टैप बटन यहाँ काम करता है।',

      // PathGuide Pro & Night Vision
      pg_back: '← आर्गस हब पर वापस जाएं',
      pg_loading_title: 'पाथगाइड एआई लोड हो रहा है...',
      pg_loading_sub: 'बाधा पहचान और लो-लाइट विज़न शुरू हो रहा है...',
      pg_ready: 'पाथगाइड प्रो तैयार है',
      pg_load_err: 'मॉडल लोड नहीं हुआ - इंटरनेट जांचें',
      pg_voice_label: 'आवाज़ मार्गदर्शन',
      pg_nv_label: '🌙 नाइट विज़न:',
      pg_caution: 'दिखने वाली बाधाओं में मदद करता है। सीढ़ियों और ढलान के लिए छड़ी का उपयोग करें।',
      pg_start: 'मार्गदर्शन शुरू करें',
      pg_stop: 'रोकें',
      pg_paused: 'मार्गदर्शन रुका हुआ है',
      pg_cam_req: 'लाइव कैमरा चालू किया जा रहा है...',
      pg_cam_active: 'पाथगाइड सक्रिय — रास्ता देख रहा है',
      pg_online: 'पाथगाइड ऑनलाइन है। रास्ते की बाधाओं की जांच कर रहा हूँ।',
      pg_cam_denied: 'कैमरा अनुमति अस्वीकार कर दी गई। कृपया कैमरा अनुमति दें।',
      pg_cam_not_found: 'कोई कैमरा डिवाइस नहीं मिला।',
      pg_near_darkness_status: 'बहुत अंधेरा — दृश्य स्पष्ट नहीं है। सावधानी से चलें।',
      pg_near_darkness_speech: 'बहुत अंधेरा है। विज़न पहचान विश्वसनीय नहीं है। छड़ी का उपयोग करें।',
      pg_stop_status: 'रुकें — सामने {item} है [{prox}]',
      pg_stop_speech: 'रुकें। ठीक सामने {item} है। कदम बढ़ाने से पहले रास्ता जांचें।',
      pg_caution_left_status: 'सावधान — बाईं ओर {item} है',
      pg_caution_left_speech: 'सावधान। आपकी बाईं ओर {item} है।',
      pg_caution_right_status: 'सावधान — दाईं ओर {item} है',
      pg_caution_right_speech: 'सावधान। आपकी दाईं ओर {item} है।',
      pg_narrow_status: 'संकरा रास्ता — दोनों तरफ बाधाएं हैं',
      pg_narrow_speech: 'संकरा रास्ता। बाईं और दाईं दोनों तरफ बाधाएं हैं। सावधानी से चलें।',
      pg_open_status: 'संभावित खुला रास्ता (सावधानी से चलें)',
      pg_open_speech: 'सामने रास्ता खुला लग रहा है। सावधानी से आगे बढ़ें।',
      nv_mode_set: 'नाइट विज़न मोड {mode} पर सेट किया गया है।',
      nv_low_light_on: 'कम रोशनी मिली। नाइट विज़न सक्रिय है।',
      nv_near_darkness: 'बहुत अंधेरा है। दृश्य पहचान विश्वसनीय नहीं हो सकती।',
      nv_normal_light: 'सामान्य रोशनी वापस आ गई। नाइट विज़न बंद किया गया।',

      // Object Detection Pro
      od_back: 'डैशबोर्ड पर वापस जाएं',
      od_status_loading: 'एआई मॉडल लोड हो रहा है...',
      od_status_ready: 'मॉडल तैयार है',
      od_status_cam_off: 'कैमरा बंद है',
      od_status_err: 'लोड त्रुटि',
      od_online: 'वस्तु पहचान ऑनलाइन है। आपके आसपास का दृश्य देख रहा हूँ।',
      od_voice_title: 'आवाज़ मार्गदर्शन',
      od_voice_desc: 'पहचानी गई वस्तुओं को तुरंत बताता है।',
      od_thresh_title: 'सटीकता स्तर',
      od_thresh_desc: 'पहचान के लिए न्यूनतम विश्वास।',
      od_scene_title: 'दृश्य बुद्धिमत्ता',
      od_scene_desc: 'मल्टीमॉडल विज़न से वस्तुओं या दवाई की जांच करें।',
      od_inspect_btn: 'दृश्य जांचें',
      od_analyzing_btn: 'दृश्य जांच रहा है...',
      od_analyzing_speech: 'विज़न एआई से दृश्य का विश्लेषण कर रहा हूँ।',
      od_analyzing_panel: 'कैमरा फोटो लेकर विज़न एआई से विश्लेषण कर रहे हैं...',
      od_scene_failed: 'दृश्य विश्लेषण उपलब्ध नहीं है। कृपया फिर से प्रयास करें।',
      od_scene_prefix: 'दृश्य विश्लेषण पूरा नहीं हो सका: {err}',
      od_read_aloud: '🔊 जोर से पढ़ें',
      od_scanning: 'वस्तुओं की तलाश कर रहा है...',
      od_i_see: 'मुझे {summary} दिख रहे हैं।',
      od_pos_center: 'सामने बीच में {items}',
      od_pos_left: 'आपकी बाईं ओर {items}',
      od_pos_right: 'आपकी दाईं ओर {items}',
      od_and: ' और ',

      // Queue Detector
      qd_back: 'वापस जाएं',
      qd_start_btn: 'सहायक शुरू करने के लिए टैप करें',
      qd_start_hint: 'कृपया पूछे जाने पर कैमरा अनुमति दें।',
      qd_waiting_cam: 'कैमरे की प्रतीक्षा कर रहा है…',
      qd_init_engine: 'कतार पहचान इंजन शुरू हो रहा है...',
      qd_req_cam: 'लाइव कैमरा चालू किया जा रहा है...',
      qd_loading_model: 'कतार पहचान मॉडल लोड हो रहा है...',
      qd_online_status: 'कतार सहायक ऑनलाइन है',
      qd_online_speech: 'कतार सहायक तैयार है। कतार और दूरी की निगरानी कर रहा हूँ।',
      qd_cam_denied: 'कैमरा अनुमति अस्वीकार कर दी गई या उपलब्ध नहीं है',
      qd_cam_denied_sub: 'कृपया ब्राउज़र सेटिंग्स में कैमरा अनुमति दें।',
      qd_init_err: 'प्रारंभिक त्रुटि: {err}',
      qd_banner_close: 'बहुत करीब — थोड़ा पीछे हटें',
      qd_banner_optimal: 'सही दूरी — यहीं रुकें',
      qd_banner_far: 'दूरी अधिक है — थोड़ा आगे बढ़ें',
      qd_banner_clear: 'रास्ता साफ है — आगे कोई नहीं है',
      qd_speech_close: 'बहुत करीब हैं। थोड़ा पीछे हटें।',
      qd_speech_far: 'आगे जगह खाली है। थोड़ा आगे बढ़ें।',
      qd_speech_optimal: 'सही दूरी है। अपनी जगह पर रुकें।',
      qd_speech_clear: 'आगे कतार का रास्ता साफ है।',
      qd_speech_count_one: 'आगे कतार में 1 व्यक्ति है।',
      qd_speech_count_many: 'आगे कतार में {count} लोग हैं।',
      qd_flow_clear_empty: 'कतार का रास्ता साफ है। कोई व्यक्ति नहीं दिख रहा।',
      qd_flow_clear_outside: 'कतार का रास्ता साफ है ({count} बाहर हैं)।',
      qd_flow_advancing: 'कतार में {count} लोग हैं। कतार आगे बढ़ रही है।',
      qd_flow_holding: 'कतार में {count} लोग हैं। कतार रुकी हुई है।',
      qd_status_too_close: 'बहुत करीब',
      qd_status_optimal: 'सही दूरी',
      qd_status_too_far: 'बहुत दूर',
      qd_status_clear: 'साफ',
      qd_roi_full: 'गलियारा: पूरा दृश्य',
      qd_roi_center: 'गलियारा: मध्य भाग',
      qd_roi_full_speech: 'कतार क्षेत्र पूरे कैमरा दृश्य पर सेट किया गया।',
      qd_roi_center_speech: 'कतार क्षेत्र मध्य गलियारे पर सेट किया गया।',

      // Optima Vision (Camera Check)
      ov_back: '← आर्गस हब पर वापस जाएं',
      ov_tap_hint: 'आवाज़ मार्गदर्शन चालू करने के लिए स्क्रीन पर टैप करें',
      ov_active_speech: 'ऑप्टिमा विज़न सक्रिय है। कैमरे की स्पष्टता जांच रहा हूँ।',
      ov_active_desc: 'ऑप्टिमा विज़न निगरानी सक्रिय है',
      ov_cam_err: 'कैमरा चालू नहीं हो सका। कृपया कैमरा अनुमति दें।',
      ov_clear_badge: 'स्पष्ट दृष्टि',
      ov_clear_text: 'साफ़ है',
      ov_clear_title: 'कैमरा दृश्य स्पष्ट और सुरक्षित है',
      ov_clear_desc: 'कैमरा लेंस साफ़ है। सभी एआई सुविधाएँ काम कर रही हैं।',
      ov_clear_speech: 'दृष्टि स्पष्ट है। सब कुछ ठीक है।',
      ov_blurry_badge: 'धुंधला / अस्पष्ट',
      ov_blurry_text: 'धुंधला',
      ov_blurry_title: 'चेतावनी: लेंस धुंधला या बाधित है',
      ov_blurry_desc: 'कैमरा दृश्य स्पष्ट नहीं है। कृपया लेंस साफ करें।',
      ov_blurry_speech: 'चेतावनी। कैमरा दृश्य अस्पष्ट है।',
      ov_black_badge: 'कैमरा बंद / अवरुद्ध',
      ov_black_text: 'अवरुद्ध',
      ov_black_title: 'अलर्ट: कैमरा दृश्य पूरी तरह अवरुद्ध है',
      ov_black_desc: 'कैमरा पूरी तरह काला या ढका हुआ है। लेंस जांचें।',
      ov_black_speech: 'अलर्ट। कैमरा दृश्य पूरी तरह अवरुद्ध है।',

      // VisionAid AI
      va_back: '← आर्गस हब',
      va_analyzing_wait: 'चित्र का विश्लेषण हो रहा है। कृपया प्रतीक्षा करें।',
      va_analyzing_panel: 'विज़नएड एआई चित्र का विश्लेषण कर रहा है... कृपया रुकें।',
      va_cam_unavailable: 'कैमरा उपलब्ध नहीं है। कृपया फोटो अपलोड करके विश्लेषण करें।',
      va_cam_denied: 'कैमरा अनुमति अस्वीकार कर दी गई है। कृपया कैमरा अनुमति दें या विश्लेषण के लिए फ़ोटो अपलोड करें।',
      va_cam_active: 'कैमरा फ़ीड सक्रिय',
      va_cam_webcam: 'वेबकैम सक्रिय',
      va_cam_perm_req: 'कैमरा अनुमति आवश्यक है',
      va_img_loaded: 'चित्र लोड हो गया है। स्कैन के लिए तैयार है।',
      va_img_ready_info: 'चित्र लोड हो गया। एआई विश्लेषण के लिए तैयार।',
      va_mode_switched: '{mode} मोड में बदल दिया गया',
      va_scan_btn: '⚡ एआई विश्लेषण शुरू करें',
      va_analyzing_btn: '⚙️ विश्लेषण कर रहा है...',
      va_err_prefix: 'विश्लेषण पूरा नहीं हो सका: {err}। कृपया इंटरनेट जांचें और फिर प्रयास करें।',
      va_failed_info: 'विश्लेषण विफल रहा',
      va_local_offline: 'एआई विज़न सेवा अभी उपलब्ध नहीं है और ऑफ़लाइन डिटेक्टर लोड नहीं हो सका। कृपया इंटरनेट जांचें।',
      va_local_none: '[स्थानीय पहचान] इस दृश्य में कोई प्रमुख वस्तु नहीं मिली।',
      va_local_found: '[स्थानीय पहचान] पहचानी गई वस्तुएँ: {labels}। विस्तृत जानकारी के लिए इंटरनेट से जुड़ें।',
      va_mode_scene: 'दृश्य और वस्तुएँ',
      va_mode_medicine: 'दवाई',
      va_mode_document: 'दस्तावेज़ पढ़ें',
      va_mode_navigation: 'रास्ता मार्गदर्शन',
      va_btn_camera: '📷 लाइव कैमरा',
      va_btn_upload: '📁 फ़ोटो अपलोड',
      va_replay: '🔊 फिर से सुनें'
    }
  };

  // Localized object labels for on-device COCO-SSD detections
  const OBJECT_LABELS = {
    te: {
      person: 'వ్యక్తి',
      chair: 'కుర్చీ',
      couch: 'సోఫా',
      bed: 'మంచం',
      'dining table': 'బల్ల',
      backpack: 'బ్యాగ్',
      suitcase: 'సూట్‌కేస్',
      handbag: 'హ్యాండ్‌బ్యాగ్',
      umbrella: 'గొడుగు',
      bottle: 'బాటిల్',
      cup: 'కప్పు',
      'cell phone': 'ఫోన్',
      book: 'పుస్తకం',
      laptop: 'ల్యాప్‌టాప్',
      tv: 'టీవీ',
      bicycle: 'సైకిల్',
      motorcycle: 'బైక్',
      car: 'కారు',
      bus: 'బస్సు',
      truck: 'లారీ',
      dog: 'కుక్క',
      cat: 'పిల్లి',
      keyboard: 'కీబోర్డ్',
      mouse: 'మౌస్',
      remote: 'రిమోట్',
      clock: 'గడియారం',
      bowl: 'గిన్నె',
      spoon: 'స్పూన్',
      fork: 'ఫోర్క్',
      knife: 'కత్తి',
      'traffic light': 'ట్రాఫిక్ లైట్',
      'stop sign': 'స్టాప్ సైన్'
    },
    hi: {
      person: 'व्यक्ति',
      chair: 'कुर्सी',
      couch: 'सोफा',
      bed: 'बिस्तर',
      'dining table': 'मेज़',
      backpack: 'बैग',
      suitcase: 'सूटकेस',
      handbag: 'हैंडबैग',
      umbrella: 'छाता',
      bottle: 'बोतल',
      cup: 'कप',
      'cell phone': 'फ़ोन',
      book: 'किताब',
      laptop: 'लैपटॉप',
      tv: 'टीवी',
      bicycle: 'साइकिल',
      motorcycle: 'बाइक',
      car: 'कार',
      bus: 'बस',
      truck: 'ट्रक',
      dog: 'कुत्ता',
      cat: 'बिल्ली',
      keyboard: 'कीबोर्ड',
      mouse: 'माउस',
      remote: 'रिमोट',
      clock: 'घड़ी',
      bowl: 'कटोरा',
      spoon: 'चम्मच',
      fork: 'काँटा',
      knife: 'चाकू',
      'traffic light': 'ट्रैफ़िक लाइट',
      'stop sign': 'स्टॉप साइन'
    }
  };

  function getSafeStorage(explicitStorage) {
    if (explicitStorage) return explicitStorage;
    try {
      if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
      if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch (e) {}
    return null;
  }

  function normalizeLanguage(lang) {
    const raw = String(lang || '').toLowerCase().trim();
    if (raw === 'te' || raw.startsWith('te-') || raw.includes('telugu') || raw.includes('తెలుగు')) return 'te';
    if (raw === 'hi' || raw.startsWith('hi-') || raw.includes('hindi') || raw.includes('हिन्दी') || raw.includes('हिंदी')) return 'hi';
    return 'en';
  }

  function getSavedLanguage(explicitStorage) {
    const storage = getSafeStorage(explicitStorage);
    if (!storage) return 'en';
    try {
      const saved = storage.getItem(STORAGE_KEYS.LANGUAGE);
      if (saved === 'te' || saved === 'hi' || saved === 'en') return saved;
      const rawProfile = storage.getItem(STORAGE_KEYS.PROFILE);
      if (rawProfile) {
        const parsed = JSON.parse(rawProfile);
        if (parsed && (parsed.preferredLanguage === 'te' || parsed.preferredLanguage === 'hi' || parsed.preferredLanguage === 'en')) {
          return parsed.preferredLanguage;
        }
      }
    } catch (e) {}
    return 'en';
  }

  function saveLanguage(langCode, explicitStorage, { dispatch = true } = {}) {
    const code = normalizeLanguage(langCode);
    const storage = getSafeStorage(explicitStorage);
    if (storage) {
      try {
        storage.setItem(STORAGE_KEYS.LANGUAGE, code);
        const rawProfile = storage.getItem(STORAGE_KEYS.PROFILE);
        if (rawProfile) {
          const parsed = JSON.parse(rawProfile);
          if (parsed && typeof parsed === 'object') {
            parsed.preferredLanguage = code;
            parsed.updatedAt = new Date().toISOString();
            storage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(parsed));
          }
        }
      } catch (e) {}
    }

    if (dispatch && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('argus_language_changed', { detail: { language: code } }));
      } catch (e) {}
    }
    return code;
  }

  function getRecognitionLang(langCode) {
    const code = normalizeLanguage(langCode);
    return LANGUAGES[code].recognitionLang;
  }

  function selectBestVoice(langCode, voiceList) {
    const code = normalizeLanguage(langCode);
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    const voices = Array.isArray(voiceList)
      ? voiceList
      : (synth && typeof synth.getVoices === 'function' ? synth.getVoices() : []);
    if (!voices || voices.length === 0) return null;

    if (code === 'te') {
      return voices.find((v) => (v.lang && v.lang.toLowerCase().startsWith('te')) || /telugu/i.test(v.name || '')) || null;
    }

    if (code === 'hi') {
      return voices.find((v) =>
        (v.lang && v.lang.toLowerCase().startsWith('hi')) ||
        /hindi/i.test(v.name || '') ||
        /(lekha|kalpana|neel)/i.test(v.name || '')
      ) || null;
    }

    const naturalPref = voices.find((v) => v.lang && v.lang.startsWith('en') && /(natural|enhanced|premium|neural)/i.test(v.name || ''));
    if (naturalPref) return naturalPref;

    const systemPref = voices.find((v) =>
      v.lang && v.lang.startsWith('en') &&
      /^(samantha|ava|serena|karen|daniel|oliver|kate|tessa|moira|alex)/i.test(v.name || '')
    );
    if (systemPref) return systemPref;

    const googlePref = voices.find((v) => v.lang && v.lang.startsWith('en') && (v.name || '').includes('Google'));
    if (googlePref) return googlePref;

    return voices.find((v) => (v.lang === 'en-IN' || v.lang === 'en-US') && v.localService) ||
           voices.find((v) => v.lang && v.lang.startsWith('en') && v.default) ||
           voices.find((v) => v.lang && v.lang.startsWith('en')) ||
           voices[0] ||
           null;
  }

  function getSpeechLang(langCode, voice) {
    const code = normalizeLanguage(langCode);
    if (voice && voice.lang) {
      if (code === 'te') return voice.lang.toLowerCase().startsWith('te') ? 'te-IN' : voice.lang;
      if (code === 'hi') return voice.lang.toLowerCase().startsWith('hi') ? 'hi-IN' : voice.lang;
      return voice.lang;
    }
    if (code === 'te') return 'te-IN';
    if (code === 'hi') return 'hi-IN';
    return 'en-US';
  }

  function t(key, langCode, vars = {}) {
    const code = normalizeLanguage(langCode || getSavedLanguage());
    const dict = MESSAGES[code] || MESSAGES.en;
    let template = dict[key];
    if (typeof template !== 'string') {
      template = MESSAGES.en[key] || '';
    }
    if (!template || !vars || typeof vars !== 'object') return template;
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ''));
  }

  function translateObjectLabel(label, langCode) {
    const clean = String(label || '').toLowerCase().trim();
    const code = normalizeLanguage(langCode || getSavedLanguage());
    if (code === 'en' || !OBJECT_LABELS[code]) return clean;
    return OBJECT_LABELS[code][clean] || clean;
  }

  /**
   * Lightweight capability probe for Chrome, Safari, Firefox, and mobile contexts.
   * Pure feature inspection (no fragile UA assumptions).
   */
  function detectCapabilities() {
    const win = typeof window !== 'undefined' ? window : null;
    const nav = typeof navigator !== 'undefined' ? navigator : null;

    const SpeechRecognitionCtor = win ? (win.SpeechRecognition || win.webkitSpeechRecognition || null) : null;
    const hasSpeechRecognition = typeof SpeechRecognitionCtor === 'function';
    const hasSpeechSynthesis = Boolean(
      win && win.speechSynthesis && typeof win.speechSynthesis.speak === 'function' &&
      (typeof win.SpeechSynthesisUtterance === 'function' || typeof SpeechSynthesisUtterance === 'function')
    );
    const hasMediaRecorder = Boolean(win && typeof win.MediaRecorder === 'function');
    const hasGetUserMedia = Boolean(nav && nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function');
    const hasAudioContext = Boolean(win && (typeof win.AudioContext === 'function' || typeof win.webkitAudioContext === 'function'));
    const isSecureContext = win && typeof win.isSecureContext === 'boolean' ? win.isSecureContext : true;

    const supportedAudioMimeTypes = [];
    if (hasMediaRecorder && typeof win.MediaRecorder.isTypeSupported === 'function') {
      for (const mime of AUDIO_MIME_CANDIDATES) {
        try {
          if (win.MediaRecorder.isTypeSupported(mime)) {
            supportedAudioMimeTypes.push(mime);
          }
        } catch (e) {}
      }
    }

    return {
      isSecureContext,
      hasSpeechRecognition,
      hasStandardSpeechRecognition: Boolean(win && win.SpeechRecognition),
      hasWebkitSpeechRecognition: Boolean(win && win.webkitSpeechRecognition),
      hasSpeechSynthesis,
      hasMediaRecorder,
      hasGetUserMedia,
      hasAudioContext,
      supportsAudioRecording: hasMediaRecorder && hasGetUserMedia,
      supportsWakeWord: hasSpeechRecognition && hasSpeechSynthesis,
      supportedAudioMimeTypes,
      preferredAudioMimeType: supportedAudioMimeTypes[0] || ''
    };
  }

  let _moduleCancelTimer = null;

  /**
   * Unified TTS helper for standalone modules so all 6 modules share identical
   * language mapping, TE/HI voice selection, Chromium pause/resume guard, and cleanup.
   */
  function speakText(rawText, options = {}) {
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    const UtteranceCtor = (typeof window !== 'undefined' && window.SpeechSynthesisUtterance) ||
      (typeof SpeechSynthesisUtterance !== 'undefined' ? SpeechSynthesisUtterance : null);

    const onEnd = typeof options.onEnd === 'function' ? options.onEnd : null;
    const onError = typeof options.onError === 'function' ? options.onError : null;

    if (!synth || !UtteranceCtor) {
      if (onEnd) onEnd();
      return false;
    }

    const cleanText = String(rawText || '').replace(/[*#_~`]/g, '').trim();
    if (!cleanText) {
      if (onEnd) onEnd();
      return false;
    }

    const lang = normalizeLanguage(options.lang || getSavedLanguage());
    const voice = selectBestVoice(lang);
    const bcp47 = getSpeechLang(lang, voice);
    const rate = typeof options.rate === 'number' ? options.rate : 1.0;
    const pitch = typeof options.pitch === 'number' ? options.pitch : 1.0;
    const volume = typeof options.volume === 'number' ? options.volume : 1.0;
    const globalKey = options.utteranceGlobalKey || '_argusModuleUtterance';

    const dispatch = () => {
      if (_moduleCancelTimer) {
        clearTimeout(_moduleCancelTimer);
        _moduleCancelTimer = null;
      }

      const utterance = new UtteranceCtor(cleanText);
      if (voice) utterance.voice = voice;
      utterance.lang = bcp47;
      utterance.rate = rate;
      utterance.pitch = pitch;
      utterance.volume = volume;

      if (typeof window !== 'undefined') {
        window[globalKey] = utterance;
      }

      let finished = false;
      const done = (wasError = false) => {
        if (finished) return;
        finished = true;
        if (typeof window !== 'undefined' && window[globalKey] === utterance) {
          window[globalKey] = null;
        }
        if (wasError && onError) {
          try { onError(); } catch (e) {}
        } else if (onEnd) {
          try { onEnd(); } catch (e) {}
        }
      };

      utterance.onend = () => done(false);
      utterance.onerror = () => done(true);

      try {
        if (synth.paused) synth.resume();
      } catch (e) {}

      try {
        synth.speak(utterance);
      } catch (e) {
        done(true);
      }
    };

    if (synth.speaking || synth.pending) {
      if (options.priority === false) {
        return false;
      }
      if (_moduleCancelTimer) {
        clearTimeout(_moduleCancelTimer);
        _moduleCancelTimer = null;
      }
      try {
        synth.cancel();
      } catch (e) {}
      _moduleCancelTimer = setTimeout(() => {
        _moduleCancelTimer = null;
        dispatch();
      }, 65);
      return true;
    }

    dispatch();
    return true;
  }

  /**
   * Reusable JSON POST helper with AbortController timeout and cleanup.
   */
  async function postJson(url, payload, options = {}) {
    const fetchFn = options.fetchImpl || (typeof window !== 'undefined' && window.fetch ? window.fetch.bind(window) : (typeof fetch === 'function' ? fetch : null));
    if (!fetchFn) {
      throw new Error('Fetch API is not available.');
    }

    const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || 10500, 1000), 60000);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;

    if (controller) {
      timer = setTimeout(() => controller.abort(), timeoutMs);
    }

    try {
      const response = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : undefined
      });
      const data = response && typeof response.json === 'function'
        ? await response.json().catch(() => null)
        : null;
      return { ok: Boolean(response && response.ok), status: response ? response.status : 0, data };
    } finally {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }
  }

  /**
   * Subscribes safely to language changes across tabs and custom events.
   * Returns an unsubscribe cleanup callback.
   */
  function subscribeLanguageChange(callback) {
    if (typeof callback !== 'function' || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return () => {};
    }

    const onCustom = (e) => {
      const lang = e && e.detail && e.detail.language ? normalizeLanguage(e.detail.language) : getSavedLanguage();
      callback(lang);
    };
    const onStorage = (e) => {
      if (e && (e.key === STORAGE_KEYS.LANGUAGE || e.key === STORAGE_KEYS.PROFILE)) {
        callback(getSavedLanguage());
      }
    };

    window.addEventListener('argus_language_changed', onCustom);
    window.addEventListener('storage', onStorage);

    return () => {
      try { window.removeEventListener('argus_language_changed', onCustom); } catch (e) {}
      try { window.removeEventListener('storage', onStorage); } catch (e) {}
    };
  }

  /**
   * Safely resolves a module's target URL with sanitized query parameters.
   */
  function resolveModuleUrl(moduleId, queryParams = {}) {
    const mod = MODULES[moduleId];
    if (!mod || !mod.url) return null;
    const entries = Object.entries(queryParams || {}).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '');
    if (entries.length === 0) return mod.url;

    const [basePath, existingQuery] = mod.url.split('?');
    const params = new URLSearchParams(existingQuery || '');
    for (const [k, v] of entries) {
      params.set(k, String(v).replace(/[<>]/g, '').trim());
    }
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  }

  const ArgusShared = {
    STORAGE_KEYS,
    LANGUAGES,
    MODULES,
    MESSAGES,
    AUDIO_MIME_CANDIDATES,
    SUPPORTED_AUDIO_BASE_MIMES,
    language: {
      normalize: normalizeLanguage,
      getSaved: getSavedLanguage,
      save: saveLanguage,
      getRecognitionLang,
      getSpeechLang,
      selectBestVoice,
      subscribe: subscribeLanguageChange
    },
    capabilities: {
      detect: detectCapabilities
    },
    speech: {
      speak: speakText
    },
    api: {
      postJson
    },
    navigation: {
      resolveModuleUrl
    },
    i18n: {
      t,
      translateObjectLabel
    }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ArgusShared;
  }
  if (typeof window !== 'undefined') {
    window.ArgusShared = ArgusShared;
  }
  if (typeof global !== 'undefined') {
    global.ArgusShared = ArgusShared;
  }
})(typeof window !== 'undefined' ? window : this);
