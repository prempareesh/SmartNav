/**
 * Regression Tests for Telugu & Hindi Multilingual Voice & Microphone Fixes
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ArgusProfile = require('../assets/js/voice-profile-core.js');

describe('Multilingual Telugu & Hindi Voice/Mic Fixes', () => {
  test('1. _selectBestVoice returns null for te-IN/hi-IN when only English voices exist and keeps native utterance.lang', () => {
    const prevWin = global.window;
    const spoken = [];
    try {
      global.window = {
        speechSynthesis: {
          getVoices: () => [
            { name: 'Samantha', lang: 'en-US', default: true, localService: true }
          ],
          speaking: false,
          pending: false,
          paused: false,
          speak: (u) => { spoken.push(u); if (u.onend) u.onend(); },
          cancel: () => {}
        },
        SpeechSynthesisUtterance: class {
          constructor(text) { this.text = text; this.lang = ''; this.voice = null; }
        }
      };

      const svc = new ArgusProfile.ArgusSpeechService({ lang: 'te' });
      assert.equal(svc._selectBestVoice(), null, 'Telugu must NOT fall back to English voice Samantha');
      svc.speak('వింటున్నాను');
      assert.equal(spoken[0].lang, 'te-IN');
      assert.equal(spoken[0].voice, null);

      svc.setLanguage('hi');
      assert.equal(svc._selectBestVoice(), null, 'Hindi must NOT fall back to English voice Samantha');
      svc.speak('सुन रहा हूँ');
      assert.equal(spoken[1].lang, 'hi-IN');
      assert.equal(spoken[1].voice, null);
    } finally {
      global.window = prevWin;
    }
  });

  test('2. service-not-allowed is NOT misreported as microphone permission denied and not-allowed is localized', () => {
    const errors = [];
    const mockRec = { start: () => {}, stop: () => {}, abort: () => {}, lang: 'te-IN', continuous: false };
    const svc = new ArgusProfile.ArgusSpeechService({
      lang: 'te',
      onError: (msg) => errors.push(msg)
    });
    svc.recognition = mockRec;

    svc.startListening(() => {}, { isWakeWord: false });
    mockRec.onerror({ error: 'service-not-allowed' });
    const teErr = errors[errors.length - 1];
    assert.ok(teErr.includes('స్పీచ్ సేవ'), `Expected TE speech service error, got: ${teErr}`);
    assert.ok(!/permission was denied|మైక్రోఫోన్ అనుమతి నిరాకరించబడింది/i.test(teErr));

    svc.setLanguage('hi');
    svc.startListening(() => {}, { isWakeWord: false });
    mockRec.onerror({ error: 'not-allowed' });
    const hiErr = errors[errors.length - 1];
    assert.ok(hiErr.includes('माइक्रोफ़ोन अनुमति अस्वीकार'), `Expected localized HI mic denied error, got: ${hiErr}`);
  });

  test('3. Telugu & Hindi audio capture acquires mic synchronously inside tap gesture before awaiting slow TTS cue', async () => {
    const order = [];
    let released = false;
    const fakeStream = { getTracks: () => [{ stop: () => { released = true; } }] };

    const origNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
    try {
      Object.defineProperty(global, 'navigator', {
        configurable: true,
        value: {
          mediaDevices: {
            getUserMedia: () => {
              order.push('getUserMedia');
              return Promise.resolve(fakeStream);
            }
          }
        }
      });

      const code = fs.readFileSync(path.join(__dirname, '../assets/js/companion-controller.js'), 'utf8');
      const mockWin = {
        document: { readyState: 'loading', addEventListener: () => {}, getElementById: () => null },
        location: { href: 'http://localhost:3000/?nointro=1' },
        fetch: async () => ({ ok: true, json: async () => ({ success: false }) })
      };
      new Function('window', 'document', 'root', code)(mockWin, mockWin.document, mockWin);
      const comp = mockWin.argusCompanion;
      comp.setLanguage('te', false);
      comp.speechService = {
        lang: 'te-IN',
        isSpeaking: false,
        setLanguage: () => {},
        supportsAudioRecording: () => true,
        isSupported: () => true,
        cancel: () => {},
        speak: (_t, cb) => {
          order.push('tts-start');
          setTimeout(() => { order.push('tts-end'); if (cb) cb(); }, 25);
        },
        recordAudioCommand: async (opts) => {
          order.push('record-start');
          assert.equal(opts.preAcquiredStream, fakeStream, 'Must reuse pre-acquired stream from click gesture');
          return { ok: false, reason: 'cancelled' };
        },
        stopListening: () => {}
      };

      await comp._startMultilingualAudioCapture();
      assert.equal(order[0], 'getUserMedia', 'getUserMedia MUST run before awaiting TTS cue');
      assert.equal(order[1], 'tts-start');
      assert.equal(order[order.length - 1], 'record-start');
    } finally {
      if (origNavDesc) Object.defineProperty(global, 'navigator', origNavDesc);
      else delete global.navigator;
      void released;
    }
  });

  test('4. Direct audio 503 with fallbackToSpeechTranscript falls back to SpeechRecognition in selected TE/HI language', async () => {
    const code = fs.readFileSync(path.join(__dirname, '../assets/js/companion-controller.js'), 'utf8');
    const mockWin = {
      document: { readyState: 'loading', addEventListener: () => {}, getElementById: () => null },
      location: { href: 'http://localhost:3000/?nointro=1' },
      fetch: async () => ({ ok: false, status: 503, json: async () => ({ success: false, fallbackToSpeechTranscript: true }) })
    };
    new Function('window', 'document', 'root', code)(mockWin, mockWin.document, mockWin);
    const comp = mockWin.argusCompanion;
    comp.setLanguage('hi', false);

    let fallbackStarted = false;
    comp.speechService = {
      isSupported: () => true,
      setLanguage: () => {},
      speak: (_t, cb) => { if (cb) cb(); },
      stopListening: () => {}
    };
    comp.startCommandListening = () => { fallbackStarted = true; };

    await comp._sendIntentRequest({ audio: 'data:audio/webm;base64,AAA=', audioMimeType: 'audio/webm', language: 'hi' }, '');
    assert.equal(fallbackStarted, true, 'Must fall back to SpeechRecognition when direct audio hits HTTP 503');
  });

  test('5. Expanded Telugu & Hindi destination navigation phrasing extracts cleanly', () => {
    const code = fs.readFileSync(path.join(__dirname, '../assets/js/companion-controller.js'), 'utf8');
    const mockWin = {
      document: { readyState: 'loading', addEventListener: () => {}, getElementById: () => null },
      location: { href: 'http://localhost:3000/?nointro=1' }
    };
    new Function('window', 'document', 'root', code)(mockWin, mockWin.document, mockWin);
    const comp = mockWin.argusCompanion;

    assert.equal(comp._extractNavigationDestination('రైల్వే స్టేషన్ కు దారి చూపించు'), 'railway station');
    assert.equal(comp._extractNavigationDestination('ఆసుపత్రి కి వెళ్ళాలి'), 'hospital');
    assert.equal(comp._extractNavigationDestination('रेलवे स्टेशन ले चलो'), 'railway station');
    assert.equal(comp._extractNavigationDestination('अस्पताल का रास्ता दिखाओ'), 'hospital');
    assert.equal(comp._extractNavigationDestination('నెల్లూరు రైల్వే స్టేషన్‌కి ఎలా వెళ్ళాలి?'), 'Nellore railway station');
    assert.equal(comp._extractNavigationDestination('मुझे अस्पताल जाना है'), 'hospital');
  });

  test('6. Backend voice-intent preserves live_navigation + destination & frontend overrides Gemini general_question map refusals', async () => {
    const voiceIntentMod = require('../../backend/api/voice-intent.js');
    const validated = voiceIntentMod.validateIntentPayload({
      intent: 'navigation',
      targetModule: 'live_navigation',
      destination: 'Nellore Railway Station',
      detectedLanguage: 'te',
      responseLanguage: 'te',
      transcript: 'నెల్లూరు రైల్వే స్టేషన్‌కి ఎలా వెళ్ళాలి?',
      confidence: 0.94,
      response: 'నెల్లూరు రైల్వే స్టేషన్‌కు లైవ్ మ్యాప్ తెరుస్తున్నాను.'
    }, 'te');
    assert.equal(validated.targetModule, 'live_navigation');
    assert.equal(validated.destination, 'Nellore Railway Station');

    // Bare PathGuide Pro still stays pathguide
    const pg = voiceIntentMod.validateIntentPayload({
      intent: 'navigation',
      targetModule: 'pathguide',
      destination: '',
      detectedLanguage: 'en',
      responseLanguage: 'en',
      transcript: 'Open PathGuide Pro',
      confidence: 0.94,
      response: 'Starting PathGuide Pro.'
    }, 'en');
    assert.equal(pg.targetModule, 'pathguide');

    // Frontend launches Live Navigation even if Gemini answered general_question saying "I cannot use maps"
    const code = fs.readFileSync(path.join(__dirname, '../assets/js/companion-controller.js'), 'utf8');
    const navUrls = [];
    const mockWin = {
      document: { readyState: 'loading', addEventListener: () => {}, getElementById: () => null },
      location: { href: 'http://localhost:3000/?nointro=1' }
    };
    new Function('window', 'document', 'root', code)(mockWin, mockWin.document, mockWin);
    const comp = mockWin.argusCompanion;
    comp._speakAndExecuteRoute = (_r, _m, url) => { navUrls.push(url); };
    comp.setLanguage('hi', false);

    const refusalIntent = comp._validateClientIntent({
      intent: 'general_question',
      targetModule: 'none',
      confidence: 0.9,
      detectedLanguage: 'hi',
      responseLanguage: 'hi',
      transcript: 'मुझे रेलवे स्टेशन जाना है',
      response: 'मैं मैप का उपयोग नहीं कर सकता।'
    });
    const out = await comp._executeIntentResult(refusalIntent, refusalIntent.transcript, null);
    assert.equal(out.liveNavigationLaunched, true);
    assert.match(navUrls[0], /\/modules\/live-navigation\/index\.html\?destination=railway%20station&lang=hi/);

    // Bare map commands open live map cleanly
    navUrls.length = 0;
    assert.equal(comp._tryLiveNavigationLaunch('మ్యాప్ తెరువు'), true);
    assert.match(navUrls[0], /\/modules\/live-navigation\/index\.html\?lang=/);
    navUrls.length = 0;
    assert.equal(comp._tryLiveNavigationLaunch('मैप खोलो'), true);
    assert.match(navUrls[0], /\/modules\/live-navigation\/index\.html\?lang=/);

    // Live Navigation search normalizer also handles raw Telugu & Hindi terms
    const LiveNav = require('../modules/live-navigation/app.js');
    assert.equal(LiveNav.normalizeDestinationQuery('రైల్వే స్టేషన్'), 'railway station');
    assert.equal(LiveNav.normalizeDestinationQuery('अस्पताल'), 'hospital');
  });
});
