/**
 * Argus.AI — Cinematic Obsidian-Crimson Intro & Morph Scroll Controller
 *
 * Timeline T in [0, 6]:
 *   0..1 : "Welcome to my world" blurs into focus
 *   1..2 : "Welcome" dissolves out as closed red-iris eyes emerge
 *   2..3 : Eyelids slowly open; live cursor eye tracking activates
 *   3..4 : Natural single blink
 *   4..5 : Eyes lift smoothly (-21vh) as "ARGUS AI" & tagline resolve below
 *   5..6 : Morph phase — forward scroll dissolves Eyes with blur while
 *          Argus settles up into the focal eye slot and the companion "form"
 *          (controls + 6 tools) rises smoothly beneath Argus.
 *
 * Optimizations:
 *   - Deterministic PRNG iris fibers (zero load flicker)
 *   - SVG DOM mutations run ONLY while eyesOpacity > 0.01 and values change
 *   - Cancels intro RAF completely once settled at T = 6 (0% idle CPU)
 *   - Coordinates lazy resume of Interactive3DRobot & deferred first-visit onboarding
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.ArgusIntroController = api;
  }
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function smoothstep(v) {
    const c = clamp01(v);
    return c * c * (3 - 2 * c);
  }

  function easeInOutCubic(v) {
    const c = clamp01(v);
    return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
  }

  function easeOutCubic(v) {
    const c = clamp01(v);
    return 1 - Math.pow(1 - c, 3);
  }

  function easeOutQuart(v) {
    const c = clamp01(v);
    return 1 - Math.pow(1 - c, 4);
  }

  function createSeededRandom(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function buildEyeSVG(index) {
    const rand = createSeededRandom(index === 0 ? 19037 : 48271);
    const fiberParts = [];
    for (let i = 0; i < 100; i++) {
      const a = (i / 100) * Math.PI * 2;
      const r1 = 26 + rand() * 6;
      const r2 = 52 + rand() * 12;
      const stroke = rand() > 0.5 ? '#ff9a8a' : '#3a0005';
      const op = (0.14 + rand() * 0.32).toFixed(2);
      const sw = (0.6 + rand() * 1.2).toFixed(1);
      fiberParts.push(
        `<line x1="${(Math.cos(a) * r1).toFixed(1)}" y1="${(Math.sin(a) * r1).toFixed(1)}" ` +
        `x2="${(Math.cos(a) * r2).toFixed(1)}" y2="${(Math.sin(a) * r2).toFixed(1)}" ` +
        `stroke="${stroke}" stroke-opacity="${op}" stroke-width="${sw}"/>`
      );
    }

    const lashParts = [];
    for (let j = 0; j < 15; j++) {
      lashParts.push(
        `<line class="lash" data-t="${((j + 0.5) / 15).toFixed(3)}" stroke="#1a0406" stroke-width="2" stroke-linecap="round"/>`
      );
    }

    return (
      `<svg class="eye" viewBox="0 0 400 220" aria-hidden="true"><defs>` +
      `<clipPath id="argus-eye-c${index}"><path class="cp" d=""/></clipPath>` +
      `<radialGradient id="argus-eye-s${index}" cx="50%" cy="50%" r="60%"><stop offset="0" stop-color="#f1e3df"/><stop offset=".7" stop-color="#c4a7a2"/><stop offset="1" stop-color="#5a3a38"/></radialGradient>` +
      `<radialGradient id="argus-eye-i${index}" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#2a0003"/><stop offset=".35" stop-color="#a50d15"/><stop offset=".7" stop-color="#ff3b3b"/><stop offset=".92" stop-color="#7a0a10"/><stop offset="1" stop-color="#1a0204"/></radialGradient>` +
      `<radialGradient id="argus-eye-l${index}" cx="50%" cy="0%" r="90%"><stop offset="0" stop-color="#000" stop-opacity=".88"/><stop offset=".55" stop-color="#000" stop-opacity="0"/></radialGradient>` +
      `<radialGradient id="argus-eye-h${index}" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
      `<linearGradient id="argus-eye-g${index}" x1="0" x2="1"><stop offset="0" stop-color="#ff2a2f" stop-opacity="0"/><stop offset=".5" stop-color="#ff7a70"/><stop offset="1" stop-color="#ff2a2f" stop-opacity="0"/></linearGradient>` +
      `</defs><g clip-path="url(#argus-eye-c${index})">` +
      `<rect width="400" height="220" fill="url(#argus-eye-s${index})"/>` +
      `<g class="iris" transform="translate(200 110)"><circle r="66" fill="url(#argus-eye-i${index})"/>` +
      fiberParts.join('') +
      `<circle r="66" fill="none" stroke="#0f0102" stroke-width="7" stroke-opacity=".9"/>` +
      `<circle class="pupil" r="23" fill="#020000"/>` +
      `<ellipse cx="-20" cy="-24" rx="15" ry="10" fill="url(#argus-eye-h${index})"/>` +
      `<circle cx="22" cy="24" r="4.5" fill="#fff" fill-opacity=".55"/></g>` +
      `<rect width="400" height="220" fill="url(#argus-eye-l${index})"/></g>` +
      `<path class="ol" d="" fill="none" stroke="#120304" stroke-width="5" stroke-linejoin="round"/>` +
      `<path class="gd" d="" fill="none" stroke="url(#argus-eye-g${index})" stroke-width="2.4" stroke-linecap="round"/>` +
      lashParts.join('') +
      `</svg>`
    );
  }

  class ArgusIntroController {
    constructor(options = {}) {
      this.doc = options.document || (typeof document !== 'undefined' ? document : null);
      this.win = options.window || (typeof window !== 'undefined' ? window : null);

      this.stage = null;
      this.welcomeEl = null;
      this.eyesEl = null;
      this.brandGroupEl = null;
      this.titleEl = null;
      this.tagEl = null;
      this.hintEl = null;
      this.hintTextEl = null;
      this.skipBtn = null;
      this.replayBtn = null;

      this.wrapperEl = null;
      this.heroEl = null;
      this.toolsEl = null;
      this.footerEl = null;

      this.eyeNodes = [];
      this._eyeCache = [];
      this._lastGeometryKey = '';
      this._lastRenderedT = -1;
      this._lastPupilKey = '';

      this.T = 0;
      this.targetT = 5;
      this.autoSpeed = options.autoSpeed || 1.18; // ~4.25s cinema intro
      this.morphSpeed = options.morphSpeed || 0.92; // ~1.08s exponential settle glide
      this.completed = false;
      this._introCompleteDispatched = false;

      this.mx = 0;
      this.my = 0;
      this.tmx = 0;
      this.tmy = 0;
      this.touchY = null;
      this._overscrollUp = 0;
      this._overscrollResetTimer = null;

      this._rafId = null;
      this._lastFrameTs = 0;
      this._boundHandlers = [];
    }

    init() {
      if (!this.doc) return false;
      this.stage = this.doc.getElementById('argus-intro-stage');
      this.wrapperEl = this.doc.querySelector('.companion-wrapper');
      if (!this.stage || !this.wrapperEl) {
        this._markCompletedImmediately({ skipped: true });
        return false;
      }

      this.welcomeEl = this.doc.getElementById('argus-intro-welcome');
      this.eyesEl = this.doc.getElementById('argus-intro-eyes');
      this.brandGroupEl = this.doc.getElementById('argus-intro-brand-group');
      this.titleEl = this.doc.getElementById('argus-intro-title');
      this.tagEl = this.doc.getElementById('argus-intro-tag');
      this.hintEl = this.doc.getElementById('argus-intro-hint');
      this.hintTextEl = this.doc.getElementById('argus-intro-hint-text');
      this.skipBtn = this.doc.getElementById('btn-skip-intro');
      this.replayBtn = this.doc.getElementById('btn-replay-intro');

      this.heroEl = this.doc.getElementById('companion-robot-stage');
      this.toolsEl = this.doc.querySelector('.tools-grid-section');
      this.footerEl = this.doc.querySelector('.companion-footer');

      if (this._shouldBypassIntro()) {
        this.skip({ immediate: true });
        return true;
      }

      this._mountEyes();
      this._bindEvents();
      this._setStageActive();
      this._pauseRobotForIntro();
      this.render(0);
      this._startLoop();
      return true;
    }

    _shouldBypassIntro() {
      if (this.win && this.win.location) {
        const search = String(this.win.location.search || '');
        const hash = String(this.win.location.hash || '');
        if (search.includes('nointro=1') || hash === '#dashboard') {
          return true;
        }
      }
      if (this.win && typeof this.win.matchMedia === 'function') {
        try {
          if (this.win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            return true;
          }
        } catch (_) {
          // Safe fallback when matchMedia mock omits .matches
        }
      }
      return false;
    }

    _mountEyes() {
      if (!this.eyesEl || this._eyeCache.length > 0) return;
      this.eyesEl.innerHTML = buildEyeSVG(0) + buildEyeSVG(1);
      const svgs = Array.prototype.slice.call(this.eyesEl.querySelectorAll('.eye'));
      if (svgs[1]) {
        svgs[1].style.transform = 'scaleX(-1)';
      }
      this.eyeNodes = svgs;
      this._eyeCache = svgs.map((svg) => ({
        svg,
        cp: svg.querySelector('.cp'),
        ol: svg.querySelector('.ol'),
        gd: svg.querySelector('.gd'),
        iris: svg.querySelector('.iris'),
        pupil: svg.querySelector('.pupil'),
        lashes: Array.prototype.slice.call(svg.querySelectorAll('.lash')).map((el) => ({
          el,
          t: Number(el.getAttribute('data-t')) || 0
        }))
      }));
    }

    _setStageActive() {
      this.completed = false;
      this.doc.documentElement.classList.add('intro-active');
      this.doc.body.classList.add('intro-active');
      this.doc.body.classList.remove('intro-morphing');
      this.stage.classList.remove('is-morphed-out');
      this.stage.removeAttribute('hidden');
      this.stage.setAttribute('aria-hidden', 'false');
    }

    _pauseRobotForIntro() {
      const robot = this.win && this.win.argusCompanion && this.win.argusCompanion.robot3D;
      if (robot && typeof robot.pause === 'function') {
        robot.pause();
      }
    }

    _resumeRobotAfterIntro() {
      const robot = this.win && this.win.argusCompanion && this.win.argusCompanion.robot3D;
      if (robot && typeof robot.resume === 'function') {
        robot.resume();
      }
    }

    _listen(target, eventName, handler, opts) {
      if (!target || typeof target.addEventListener !== 'function') return;
      target.addEventListener(eventName, handler, opts);
      this._boundHandlers.push({ target, eventName, handler, opts });
    }

    _bindEvents() {
      const win = this.win;
      if (!win) return;

      // Wheel: during intro/morph drive smoothly forward/back;
      // on dashboard at scrollY === 0, deliberate upward overscroll smoothly reverses back to Eyes.
      this._listen(win, 'wheel', (e) => {
        if (!this.completed) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (Math.abs(e.deltaY) < 4) return;
          if (e.deltaY > 0) {
            this.advanceForward();
          } else {
            this.stepBack();
          }
          return;
        }

        // Already settled on dashboard: do not block normal scrolling
        if ((win.scrollY || 0) <= 2 && e.deltaY < -4 && !this._isModalOpen()) {
          this._overscrollUp += Math.abs(e.deltaY);
          clearTimeout(this._overscrollResetTimer);
          this._overscrollResetTimer = setTimeout(() => {
            this._overscrollUp = 0;
          }, 260);
          if (this._overscrollUp >= 160) {
            this._overscrollUp = 0;
            this.reverseToEyes();
          }
        } else {
          this._overscrollUp = 0;
        }
      }, { passive: false });

      this._listen(win, 'touchstart', (e) => {
        if (e.touches && e.touches[0]) {
          this.touchY = e.touches[0].clientY;
        }
      }, { passive: true });

      this._listen(win, 'touchend', (e) => {
        if (this.touchY === null || !e.changedTouches || !e.changedTouches[0]) return;
        const dy = this.touchY - e.changedTouches[0].clientY;
        this.touchY = null;
        if (Math.abs(dy) < 28) return;

        if (!this.completed) {
          if (dy > 0) this.advanceForward();
          else this.stepBack();
        } else if ((win.scrollY || 0) <= 2 && dy < -95 && !this._isModalOpen()) {
          this.reverseToEyes();
        }
      }, { passive: true });

      this._listen(win, 'keydown', (e) => {
        if (this.completed) return;
        if (['ArrowDown', 'PageDown', ' '].includes(e.key)) {
          // Do not steal spacebar if focus is on Skip button
          if (e.key === ' ' && this.doc.activeElement === this.skipBtn) return;
          if (typeof e.preventDefault === 'function') e.preventDefault();
          this.advanceForward();
        } else if (['ArrowUp', 'PageUp'].includes(e.key)) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          this.stepBack();
        } else if (e.key === 'Escape') {
          this.skip();
        }
      });

      this._listen(win, 'pointermove', (e) => {
        if (this.completed || this.T < 2 || this.T >= 5.7) return;
        const vw = win.innerWidth || 1024;
        const vh = win.innerHeight || 768;
        this.tmx = (e.clientX / vw - 0.5) * 2;
        this.tmy = (e.clientY / vh - 0.5) * 2;
      }, { passive: true });

      if (this.hintEl) {
        this._listen(this.hintEl, 'click', () => {
          this.advanceForward();
        });
      }

      if (this.skipBtn) {
        this._listen(this.skipBtn, 'click', () => {
          this.skip();
        });
      }

      if (this.replayBtn) {
        this._listen(this.replayBtn, 'click', () => {
          this.replay();
        });
      }

      this._listen(this.doc, 'visibilitychange', () => {
        if (this.doc.hidden) {
          this._stopLoop();
        } else if (!this.completed && !this._rafId) {
          this._lastFrameTs = this.win.performance ? this.win.performance.now() : Date.now();
          this._startLoop();
        }
      });
    }

    _isModalOpen() {
      const profileModal = this.doc.getElementById('argus-profile-modal-overlay');
      const sosModal = this.doc.getElementById('sos-modal-overlay');
      return Boolean(
        (profileModal && profileModal.classList.contains('active')) ||
        (sosModal && sosModal.classList.contains('active'))
      );
    }

    advanceForward() {
      if (this.completed) return;
      // If user scrolls mid-intro (< 4.6s), accelerate cleanly to ARGUS reveal first, or straight to morph if reveal is already visible
      if (this.T < 4.5 && this.targetT <= 5) {
        this.T = Math.max(this.T, 4.35);
        this.targetT = 5;
      } else {
        this.doc.body.classList.add('intro-morphing');
        this.targetT = 6;
      }
      this._ensureLoopRunning();
    }

    stepBack() {
      if (this.completed) return;
      if (this.targetT > 5) {
        this.targetT = 5;
      } else if (this.T > 2) {
        this.targetT = Math.max(1, Math.floor(this.T - 0.1));
      }
      this._ensureLoopRunning();
    }

    reverseToEyes() {
      this._setStageActive();
      this.doc.body.classList.add('intro-morphing');
      this._pauseRobotForIntro();
      if (this.win && typeof this.win.scrollTo === 'function') {
        this.win.scrollTo({ top: 0, behavior: 'auto' });
      }
      this.T = 6;
      this.targetT = 5;
      this.render(6);
      this._ensureLoopRunning();
    }

    replay() {
      this._setStageActive();
      this._pauseRobotForIntro();
      if (this.win && typeof this.win.scrollTo === 'function') {
        this.win.scrollTo({ top: 0, behavior: 'auto' });
      }
      this.T = 0;
      this.targetT = 5;
      this.render(0);
      this._ensureLoopRunning();
    }

    skip(opts = {}) {
      this.T = 6;
      this.targetT = 6;
      this.render(6);
      this._finishToDashboard({ skipped: true, immediate: Boolean(opts.immediate) });
    }

    _markCompletedImmediately(detail = {}) {
      this.completed = true;
      if (this.doc) {
        this.doc.documentElement.classList.remove('intro-active');
        this.doc.body.classList.remove('intro-active', 'intro-morphing');
      }
      this._stopLoop();
      this._resumeRobotAfterIntro();
      this._dispatchComplete(detail);
    }

    _finishToDashboard(detail = {}) {
      this.completed = true;
      this._stopLoop();

      if (this.doc) {
        this.doc.documentElement.classList.remove('intro-active');
        this.doc.body.classList.remove('intro-active', 'intro-morphing');
      }

      if (this.stage) {
        this.stage.classList.add('is-morphed-out');
        this.stage.setAttribute('aria-hidden', 'true');
        this.stage.setAttribute('hidden', '');
      }

      // Release GPU compositor transforms so fixed modals & scroll behave crisply
      if (this.wrapperEl) {
        this.wrapperEl.style.opacity = '';
        this.wrapperEl.style.transform = '';
        this.wrapperEl.style.pointerEvents = '';
      }
      if (this.heroEl) {
        this.heroEl.style.opacity = '';
        this.heroEl.style.transform = '';
      }
      if (this.toolsEl) {
        this.toolsEl.style.opacity = '';
        this.toolsEl.style.transform = '';
      }
      if (this.footerEl) {
        this.footerEl.style.opacity = '';
        this.footerEl.style.transform = '';
      }

      this._resumeRobotAfterIntro();
      this._dispatchComplete(detail);
    }

    _dispatchComplete(detail) {
      if (this._introCompleteDispatched || !this.win || typeof this.win.dispatchEvent !== 'function') return;
      this._introCompleteDispatched = true;
      try {
        const Ev = this.win.CustomEvent || CustomEvent;
        this.win.dispatchEvent(new Ev('argus:intro-complete', { detail }));
      } catch (_) {
        // Fallback for minimal mock windows
      }
    }

    _startLoop() {
      if (this._rafId !== null || !this.win || typeof this.win.requestAnimationFrame !== 'function') return;
      this._lastFrameTs = this.win.performance ? this.win.performance.now() : Date.now();
      const tick = (now) => {
        this._rafId = null;
        if (this.completed) return;

        const dt = Math.min(0.05, Math.max(0.001, (now - this._lastFrameTs) / 1000));
        this._lastFrameTs = now;

        const inMorphZone = this.T > 5 || this.targetT > 5;
        const speed = inMorphZone ? this.morphSpeed : this.autoSpeed;

        if (this.T < this.targetT) {
          this.T = Math.min(this.targetT, this.T + dt * speed);
        } else if (this.T > this.targetT) {
          this.T = Math.max(this.targetT, this.T - dt * this.morphSpeed);
        }

        if (this.T > 5) {
          this.doc.body.classList.add('intro-morphing');
        }

        this.mx += (this.tmx - this.mx) * 0.08;
        this.my += (this.tmy - this.my) * 0.08;

        this.render(this.T);

        if (this.T >= 5.999 && this.targetT >= 6) {
          this._finishToDashboard({ skipped: false });
          return;
        }

        // Sleep RAF cleanly while resting idle at T=5 if pointer isn't still settling?
        // Keep lightweight pointer ease alive while eyes are visible (T >= 2 && T < 5.7),
        // or schedule next frame until morph settles back to T = 5.
        this._rafId = this.win.requestAnimationFrame(tick);
      };
      this._rafId = this.win.requestAnimationFrame(tick);
    }

    _ensureLoopRunning() {
      if (!this.completed && this._rafId === null) {
        this._startLoop();
      }
    }

    _stopLoop() {
      if (this._rafId !== null && this.win && typeof this.win.cancelAnimationFrame === 'function') {
        this.win.cancelAnimationFrame(this._rafId);
      }
      this._rafId = null;
    }

    render(T) {
      // 1. Welcome text (T = 0..2)
      if (this.welcomeEl && this.welcomeEl.style) {
        const wIn = smoothstep(T);
        const wOut = smoothstep(T - 1);
        const wOpacity = wIn * (1 - wOut);
        this.welcomeEl.style.opacity = wOpacity.toFixed(3);
        if (wOpacity > 0.005) {
          this.welcomeEl.style.filter = `blur(${(((1 - wIn) + wOut) * 18).toFixed(1)}px)`;
          this.welcomeEl.style.transform = `scale(${(1.05 - wIn * 0.05 + wOut * 0.05).toFixed(3)})`;
        }
      }

      // 2. Eyelid + Morph phases
      const f = easeInOutCubic(T - 1); // Eyes emerge (1..2)
      let o = easeInOutCubic(T - 2);   // Eyelids open (2..3)
      const u = T - 3;                 // Natural blink (3..4)
      if (u > 0 && u < 1) {
        const b = u < 0.28 ? smoothstep(u / 0.28) : 1 - smoothstep((u - 0.28) / 0.55);
        o = 1 - b * 0.97;
      }
      if (T < 2) o = 0;

      const rev = easeInOutCubic(Math.min(1, Math.max(0, T - 4))); // 4..5: Eyes lift + ARGUS AI reveal
      const rawMorph = clamp01(T - 5);                              // 5..6: Linear normalized morph progress
      const morphMotion = easeOutCubic(rawMorph);                   // Smooth exponential settle without double-S jump

      // Eyes visual opacity & transform (dissolves out smoothly during early-to-mid morph)
      const eyeFadeOut = 1 - smoothstep(rawMorph / 0.68);
      const eyeOpacity = f * eyeFadeOut;

      if (this.eyesEl && this.eyesEl.style) {
        this.eyesEl.style.opacity = eyeOpacity.toFixed(3);
        if (eyeOpacity > 0.005) {
          this.eyesEl.style.visibility = 'visible';
          const eyeBlur = ((1 - f) * 16) + (morphMotion * 20);
          const eyeY = (-rev * 21) - (morphMotion * 10);
          const eyeScale = (1 - rev * 0.4) + (morphMotion * 0.16);
          this.eyesEl.style.filter = `blur(${eyeBlur.toFixed(1)}px)`;
          this.eyesEl.style.transform = `translate3d(0, ${eyeY.toFixed(2)}vh, 0) scale(${eyeScale.toFixed(3)})`;
          this._renderEyeGeometry(o, f, rawMorph);
        } else {
          this.eyesEl.style.visibility = 'hidden';
        }
      }

      // 3. ARGUS AI Brand Group (glides smoothly into upper Eye focal zone and cross-fades cleanly)
      if (this.brandGroupEl && this.brandGroupEl.style) {
        const brandFade = 1 - smoothstep((rawMorph - 0.28) / 0.50);
        const brandTravelY = -morphMotion * 28;
        const brandScale = 1 - morphMotion * 0.12;
        const brandBlur = rawMorph > 0.28 ? smoothstep((rawMorph - 0.28) / 0.50) * 12 : 0;
        this.brandGroupEl.style.transform = `translate3d(0, ${brandTravelY.toFixed(2)}vh, 0) scale(${brandScale.toFixed(3)})`;
        this.brandGroupEl.style.filter = brandBlur > 0.1 ? `blur(${brandBlur.toFixed(1)}px)` : 'none';
        this.brandGroupEl.style.opacity = brandFade.toFixed(3);
      }

      if (this.titleEl && this.titleEl.style) {
        this.titleEl.style.opacity = rev.toFixed(3);
        if (rev > 0.005) {
          this.titleEl.style.filter = `blur(${((1 - rev) * 20).toFixed(1)}px)`;
          this.titleEl.style.transform = `translate3d(0, ${((1 - rev) * 28).toFixed(1)}px, 0) scale(${(1.08 - rev * 0.08).toFixed(3)})`;
          this.titleEl.style.letterSpacing = `${(0.42 - rev * 0.24).toFixed(3)}em`;
        }
      }

      if (this.tagEl && this.tagEl.style) {
        this.tagEl.style.opacity = smoothstep((T - 4.55) / 0.4).toFixed(3);
      }

      // 4. Scroll Hint Cue
      if (this.hintEl && this.hintEl.style) {
        const showHint = T >= 4.7 && T < 5.15;
        this.hintEl.style.opacity = showHint ? '1' : '0';
        this.hintEl.style.pointerEvents = showHint ? 'auto' : 'none';
        if (this.hintTextEl && T >= 4.75) {
          this.hintTextEl.textContent = 'SCROLL TO ENTER';
        }
      }

      // 5. Stage Background Cross-Fade & Exponential Dashboard Form Rise (rawMorph > 0)
      if (this.stage && this.stage.style) {
        const stageBgFade = 1 - smoothstep((rawMorph - 0.30) / 0.64);
        this.stage.style.opacity = stageBgFade.toFixed(3);
      }

      if (rawMorph > 0.05 && rawMorph < 1) {
        this._resumeRobotAfterIntro();
      } else if (rawMorph <= 0.01 && !this.completed) {
        this._pauseRobotForIntro();
      }

      if (this.wrapperEl && this.wrapperEl.style && rawMorph > 0.001) {
        const wrapperAlpha = easeOutCubic(clamp01((rawMorph - 0.08) / 0.62));
        const heroProgress = easeOutQuart(clamp01((rawMorph - 0.06) / 0.72));
        const formProgress = easeOutQuart(clamp01((rawMorph - 0.18) / 0.82));

        this.wrapperEl.style.opacity = wrapperAlpha.toFixed(3);
        this.wrapperEl.style.transform = `translate3d(0, ${((1 - heroProgress) * 26).toFixed(1)}px, 0)`;
        this.wrapperEl.style.pointerEvents = rawMorph > 0.84 ? 'auto' : 'none';

        if (this.heroEl && this.heroEl.style) {
          this.heroEl.style.opacity = heroProgress.toFixed(3);
          this.heroEl.style.transform = `translate3d(0, ${((1 - heroProgress) * 32).toFixed(1)}px, 0) scale(${(0.965 + 0.035 * heroProgress).toFixed(3)})`;
        }
        if (this.toolsEl && this.toolsEl.style) {
          this.toolsEl.style.opacity = formProgress.toFixed(3);
          this.toolsEl.style.transform = `translate3d(0, ${((1 - formProgress) * 62).toFixed(1)}px, 0)`;
        }
        if (this.footerEl && this.footerEl.style) {
          this.footerEl.style.opacity = formProgress.toFixed(3);
        }
      } else if (this.wrapperEl && this.wrapperEl.style) {
        this.wrapperEl.style.opacity = '';
        this.wrapperEl.style.transform = '';
        this.wrapperEl.style.pointerEvents = '';
        if (this.heroEl && this.heroEl.style) {
          this.heroEl.style.opacity = '';
          this.heroEl.style.transform = '';
        }
        if (this.toolsEl && this.toolsEl.style) {
          this.toolsEl.style.opacity = '';
          this.toolsEl.style.transform = '';
        }
        if (this.footerEl && this.footerEl.style) {
          this.footerEl.style.opacity = '';
        }
      }

      this._lastRenderedT = T;
    }

    _renderEyeGeometry(o, f, morph) {
      if (this._eyeCache.length === 0) return;

      const geomKey = `${o.toFixed(3)}|${f.toFixed(2)}`;
      const pupilKey = `${this.mx.toFixed(3)}|${this.my.toFixed(3)}|${o.toFixed(3)}`;
      const updatePaths = geomKey !== this._lastGeometryKey;
      const updateIris = pupilKey !== this._lastPupilKey;

      if (!updatePaths && !updateIris && morph > 0.01) return;

      const X0 = 20;
      const X1 = 380;
      const CY = 110;
      const up = CY - 96 * o - 2;
      const lo = CY + 52 * o + 2;
      const uPath = `M${X0},${CY} C120,${up.toFixed(2)} 280,${up.toFixed(2)} ${X1},${CY}`;
      const fillPath = `${uPath} C280,${lo.toFixed(2)} 120,${lo.toFixed(2)} ${X0},${CY}Z`;

      const ix = (200 + this.mx * 22 * o).toFixed(1);
      const iy = (110 + this.my * 10 * o).toFixed(1);
      const pupilR = (18 + 8 * (1 - o)).toFixed(1);
      const gdOpacity = (0.4 + (1 - o) * 0.6).toFixed(2);
      const lashOpacity = (0.2 + 0.8 * f).toFixed(2);

      for (let idx = 0; idx < this._eyeCache.length; idx++) {
        const entry = this._eyeCache[idx];
        if (updatePaths) {
          if (entry.cp) entry.cp.setAttribute('d', fillPath);
          if (entry.ol) entry.ol.setAttribute('d', fillPath);
          if (entry.gd) {
            entry.gd.setAttribute('d', uPath);
            entry.gd.style.opacity = gdOpacity;
          }
          if (entry.pupil) entry.pupil.setAttribute('r', pupilR);
          for (let i = 0; i < entry.lashes.length; i++) {
            const lash = entry.lashes[i];
            const t = lash.t;
            const m = 1 - t;
            const x = X0 + t * (X1 - X0);
            const y = m * m * m * CY + 3 * m * m * t * up + 3 * m * t * t * up + t * t * t * CY;
            const len = 5 + Math.sin(t * Math.PI) * 11;
            lash.el.setAttribute('x1', x.toFixed(1));
            lash.el.setAttribute('y1', y.toFixed(1));
            lash.el.setAttribute('x2', (x + (t - 0.5) * 14).toFixed(1));
            lash.el.setAttribute('y2', (y - len).toFixed(1));
            lash.el.setAttribute('opacity', lashOpacity);
          }
        }
        if (updateIris && entry.iris) {
          entry.iris.setAttribute('transform', `translate(${ix} ${iy})`);
        }
      }

      this._lastGeometryKey = geomKey;
      this._lastPupilKey = pupilKey;
    }

    destroy() {
      this._stopLoop();
      clearTimeout(this._overscrollResetTimer);
      for (let i = 0; i < this._boundHandlers.length; i++) {
        const item = this._boundHandlers[i];
        if (item.target && typeof item.target.removeEventListener === 'function') {
          item.target.removeEventListener(item.eventName, item.handler, item.opts);
        }
      }
      this._boundHandlers = [];
    }
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined' && typeof module !== 'object') {
    const bootIntro = () => {
      if (window.argusIntro) return;
      const controller = new ArgusIntroController();
      window.argusIntro = controller;
      controller.init();
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootIntro, { once: true });
    } else {
      bootIntro();
    }
  }

  return ArgusIntroController;
});
