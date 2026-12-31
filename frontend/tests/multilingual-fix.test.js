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

  test('4. Direct audio 503/network failure falls back to SpeechRecognition in selected TE/HI language', async () => {
    const code = fs.readFileSync(path.join(__dirname, '../assets/js/companion-controller.js'), 'utf8');
    const mockWin = {
      document: { readyState: 'loading', addEventListener: () => {}, getElementById: () => null },
      location: { href: 'http://localhost:3000/?nointro=1' },
      fetch: async () => ({ ok: false, status: 503, json: async () => ({ success: false }) })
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

    assert.equal(comp._extractNavigationDestination('రైల్వే స్టేషన్ కు దారి చూపించు'), 'రైల్వే స్టేషన్');
    assert.equal(comp._extractNavigationDestination('ఆసుపత్రి కి వెళ్ళాలి'), 'ఆసుపత్రి');
    assert.equal(comp._extractNavigationDestination('रेलवे स्टेशन ले चलो'), 'रेलवे स्टेशन');
    assert.equal(comp._extractNavigationDestination('अस्पताल का रास्ता दिखाओ'), 'अस्पताल');
  });
});
