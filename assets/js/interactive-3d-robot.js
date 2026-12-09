/**
 * Argus.AI — Interactive 3D Robot Assistant
 * Procedural 3D Canvas engine with interactive physics, mouse/touch tracking,
 * and situational 3D actions (Idle, Listening, Processing, Speaking, Error).
 */

(function (root) {
  'use strict';

  class Interactive3DRobot {
    constructor(containerId, options = {}) {
      this.container = document.getElementById(containerId);
      if (!this.container) return;

      this.width = options.width || 280;
      this.height = options.height || 280;
      this.state = 'idle'; // idle | listening | listening-wake | processing | speaking | error
      this.targetState = 'idle';

      // 3D Rotation & Pointer tracking
      this.yaw = 0;          // Left-Right rotation (-0.4 to 0.4 rad)
      this.pitch = 0;        // Up-Down rotation (-0.25 to 0.25 rad)
      this.targetYaw = 0;
      this.targetPitch = 0;
      this.roll = 0;

      // Situational Action State Timers & Physics
      this.time = 0;
      this.blinkTimer = 180;
      this.isBlinking = false;
      this.scanOffset = 0;
      this.wavePulse = 0;
      this.hoverActive = false;

      // Mouse tracking bounds
      this.mouseX = 0;
      this.mouseY = 0;
      this._rafId = null;
      this._paused = Boolean(
        typeof document !== 'undefined' &&
        document.body &&
        document.body.classList &&
        document.body.classList.contains('intro-active')
      );
      this._boundMouseMove = null;
      this._boundTouchMove = null;
      this._boundVisibilityChange = null;

      this._initCanvas();
      this._bindEvents();
      this._draw();
      if (!this._paused) {
        this._startLoop();
      }
    }

    _initCanvas() {
      // Clear container and inject Canvas with obsidian-crimson ambient glow
      this.container.innerHTML = `
        <div class="robot-interactive-wrapper" id="robot-3d-wrapper" tabindex="0" role="button" aria-label="Argus assistant. Tap or press Enter to speak or stop." style="position: relative; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; cursor: pointer;">
          <div class="robot-ambient-glow" id="robot-3d-glow" aria-hidden="true" style="position: absolute; width: 230px; height: 230px; border-radius: 50%; background: radial-gradient(circle, rgba(255, 42, 47, 0.30) 0%, rgba(165, 13, 21, 0.14) 45%, transparent 72%); filter: blur(26px); pointer-events: none; transition: background 0.4s ease;"></div>
          <canvas id="robot-3d-canvas" width="${this.width * 2}" height="${this.height * 2}" style="width: ${this.width}px; height: ${this.height}px; display: block; z-index: 2;"></canvas>
        </div>
      `;

      this.wrapper = document.getElementById('robot-3d-wrapper');
      this.canvas = document.getElementById('robot-3d-canvas');
      this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
      this.glowElem = document.getElementById('robot-3d-glow');
    }

    _activateCompanionTap() {
      this.targetPitch = -0.2;
      this.roll = (Math.random() > 0.5 ? 0.15 : -0.15);
      setTimeout(() => {
        this.targetPitch = 0;
        this.roll = 0;
      }, 350);

      const companion = (typeof window !== 'undefined' && window.argusCompanion) ? window.argusCompanion : null;
      if (!companion || this.state === 'processing') return;

      if (typeof companion.handleTapToSpeak === 'function') {
        companion.handleTapToSpeak();
      } else if (typeof companion.handleTapToSpeakClick === 'function') {
        companion.handleTapToSpeakClick();
      }
    }

    _bindEvents() {
      // Track mouse/pointer to rotate head in 3D
      this._boundMouseMove = (e) => {
        if (!this.canvas || typeof this.canvas.getBoundingClientRect !== 'function') return;
        const rect = this.canvas.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const dx = (e.clientX - centerX) / ((window.innerWidth || 1024) / 2);
        const dy = (e.clientY - centerY) / ((window.innerHeight || 768) / 2);

        this.targetYaw = Math.max(-0.45, Math.min(0.45, dx * 0.55));
        this.targetPitch = Math.max(-0.28, Math.min(0.28, dy * 0.45));
      };
      window.addEventListener('mousemove', this._boundMouseMove);

      // Touch tracking on mobile
      this._boundTouchMove = (e) => {
        if (!e.touches || e.touches.length === 0 || !this.canvas || typeof this.canvas.getBoundingClientRect !== 'function') return;
        const touch = e.touches[0];
        const rect = this.canvas.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const dx = (touch.clientX - centerX) / ((window.innerWidth || 1024) / 2);
        const dy = (touch.clientY - centerY) / ((window.innerHeight || 768) / 2);

        this.targetYaw = Math.max(-0.4, Math.min(0.4, dx * 0.5));
        this.targetPitch = Math.max(-0.25, Math.min(0.25, dy * 0.4));
      };
      window.addEventListener('touchmove', this._boundTouchMove, { passive: true });

      // Visibility pause to eliminate off-tab GPU overhead
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        this._boundVisibilityChange = () => {
          if (document.hidden) {
            this._stopLoop();
          } else if (!this._paused && this._rafId === null) {
            this._startLoop();
          }
        };
        document.addEventListener('visibilitychange', this._boundVisibilityChange);
      }

      // Click/Tap & Keyboard activation using the unified companion voice lifecycle
      const targetEl = this.wrapper || this.canvas;
      if (targetEl) {
        targetEl.addEventListener('click', (e) => {
          if (e && typeof e.preventDefault === 'function') e.preventDefault();
          this._activateCompanionTap();
        });
        targetEl.addEventListener('keydown', (e) => {
          if (e && (e.key === 'Enter' || e.key === ' ')) {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            this._activateCompanionTap();
          }
        });
      }
    }

    setState(newState, statusText = '') {
      this.state = newState;
      this._updateAura(newState);
      if (this._paused) {
        this._draw();
      }
    }

    _updateAura(state) {
      if (!this.glowElem) return;
      if (state === 'listening' || state === 'listening-wake') {
        this.glowElem.style.background = 'radial-gradient(circle, rgba(255, 59, 59, 0.48) 0%, rgba(255, 122, 112, 0.20) 50%, transparent 72%)';
      } else if (state === 'speaking') {
        this.glowElem.style.background = 'radial-gradient(circle, rgba(255, 154, 138, 0.45) 0%, rgba(255, 42, 47, 0.22) 50%, transparent 72%)';
      } else if (state === 'processing') {
        this.glowElem.style.background = 'radial-gradient(circle, rgba(255, 179, 71, 0.38) 0%, rgba(255, 42, 47, 0.22) 50%, transparent 72%)';
      } else if (state === 'error') {
        this.glowElem.style.background = 'radial-gradient(circle, rgba(245, 158, 11, 0.42) 0%, rgba(239, 68, 68, 0.22) 50%, transparent 72%)';
      } else {
        this.glowElem.style.background = 'radial-gradient(circle, rgba(255, 42, 47, 0.30) 0%, rgba(165, 13, 21, 0.14) 45%, transparent 72%)';
      }
    }

    pause() {
      this._paused = true;
      this._stopLoop();
    }

    resume() {
      if (!this._paused && this._rafId !== null) return;
      this._paused = false;
      if (typeof document === 'undefined' || !document.hidden) {
        this._startLoop();
      }
    }

    _stopLoop() {
      if (this._rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this._rafId);
      }
      this._rafId = null;
    }

    _startLoop() {
      if (this._paused || this._rafId !== null) return;
      const render = () => {
        if (this._paused) {
          this._rafId = null;
          return;
        }
        this._updatePhysics();
        this._draw();
        if (typeof requestAnimationFrame === 'function') {
          this._rafId = requestAnimationFrame(render);
        }
      };
      if (typeof requestAnimationFrame === 'function') {
        this._rafId = requestAnimationFrame(render);
      }
    }

    destroy() {
      this._paused = true;
      this._stopLoop();
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        if (this._boundMouseMove) window.removeEventListener('mousemove', this._boundMouseMove);
        if (this._boundTouchMove) window.removeEventListener('touchmove', this._boundTouchMove);
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function' && this._boundVisibilityChange) {
        document.removeEventListener('visibilitychange', this._boundVisibilityChange);
      }
      this._boundMouseMove = null;
      this._boundTouchMove = null;
      this._boundVisibilityChange = null;
    }

    _updatePhysics() {
      this.time += 0.035;

      // Smooth pointer interpolation
      this.yaw += (this.targetYaw - this.yaw) * 0.08;
      this.pitch += (this.targetPitch - this.pitch) * 0.08;
      this.roll += (0 - this.roll) * 0.06;

      // Random Blink Timer
      this.blinkTimer--;
      if (this.blinkTimer <= 0) {
        this.isBlinking = true;
        if (this.blinkTimer < -6) {
          this.isBlinking = false;
          this.blinkTimer = Math.floor(140 + Math.random() * 220);
        }
      }

      // Situational dynamic variables
      if (this.state === 'listening' || this.state === 'listening-wake') {
        this.wavePulse = (this.wavePulse + 0.08) % (Math.PI * 2);
      } else if (this.state === 'processing') {
        this.scanOffset = Math.sin(this.time * 3.5) * 32;
      } else if (this.state === 'speaking') {
        this.wavePulse += 0.22;
      }
    }

    _draw() {
      if (!this.ctx || !this.canvas) return;
      const ctx = this.ctx;
      const w = this.canvas.width;
      const h = this.canvas.height;

      ctx.clearRect(0, 0, w, h);

      ctx.save();
      ctx.scale(2, 2); // Retina 2x coordinate system (0 to 280)

      const cx = 140;
      let cy = 138;

      // 1. Situational Motion & Floating Offset
      let floatY = Math.sin(this.time * 1.5) * 4.5;
      let bodyTilt = this.yaw * 12;

      if (this.state === 'listening' || this.state === 'listening-wake') {
        // Lean forward attentively towards user in 3D perspective
        cy += 4;
        floatY = Math.sin(this.time * 2.5) * 2;
      } else if (this.state === 'speaking') {
        // Rhythmic gentle nodding
        floatY = Math.sin(this.time * 4) * 3.5;
      } else if (this.state === 'processing') {
        // Subtle rotational thinking tilt
        bodyTilt += Math.sin(this.time * 2.5) * 5;
      } else if (this.state === 'error') {
        // Inquisitive head tilt
        bodyTilt += 8;
      }

      const headX = cx + this.yaw * 24;
      const headY = cy + floatY + this.pitch * 18;

      // 2. Soft Shadow beneath Robot
      const shadowW = Math.max(70, 96 - floatY * 2.5);
      const shadowGrad = ctx.createRadialGradient(cx, 245, 10, cx, 245, shadowW / 2);
      shadowGrad.addColorStop(0, 'rgba(0, 0, 0, 0.65)');
      shadowGrad.addColorStop(0.55, 'rgba(107, 0, 8, 0.24)');
      shadowGrad.addColorStop(1, 'transparent');
      ctx.fillStyle = shadowGrad;
      ctx.beginPath();
      ctx.ellipse(cx, 245, shadowW / 2, 9, 0, 0, Math.PI * 2);
      ctx.fill();

      // 3. Antenna Rod & Glowing Crimson Situational Beacon
      this._drawAntenna(ctx, headX, headY, bodyTilt);

      // 4. Head Shell (Obsidian-Titanium with Crimson Specular Rim)
      this._drawHead(ctx, headX, headY, bodyTilt);

      // 5. Visor Screen & Situational Crimson Eyes/Waveforms
      this._drawVisor(ctx, headX, headY, bodyTilt);

      // 6. Floating Obsidian-Titanium Hands
      this._drawHands(ctx, cx, cy, floatY);

      ctx.restore();
    }

    _drawAntenna(ctx, hx, hy, tilt) {
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate((tilt * Math.PI) / 180);

      // Antenna Rod (Dark Gunmetal Rose)
      ctx.strokeStyle = '#6B4C4E';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, -68);
      ctx.lineTo(0, -90);
      ctx.stroke();

      // Top Beacon (Radiates crimson pulse when listening)
      const beaconRadius = (this.state === 'listening' || this.state === 'listening-wake')
        ? 6 + Math.sin(this.wavePulse) * 1.5
        : 5.5;

      // Energy Pulse Rings when listening
      if (this.state === 'listening' || this.state === 'listening-wake') {
        const ringRad = 9 + ((this.time * 25) % 18);
        const ringAlpha = Math.max(0, 1 - ringRad / 27);
        ctx.strokeStyle = `rgba(255, 42, 47, ${ringAlpha})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(0, -92, ringRad, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Beacon Sphere Gradient
      const beaconGrad = ctx.createRadialGradient(-1.5, -93.5, 1, 0, -92, beaconRadius);
      if (this.state === 'error') {
        beaconGrad.addColorStop(0, '#FDE68A');
        beaconGrad.addColorStop(0.6, '#F59E0B');
        beaconGrad.addColorStop(1, '#D97706');
      } else {
        beaconGrad.addColorStop(0, '#FFD9D3');
        beaconGrad.addColorStop(0.5, '#FF2A2F');
        beaconGrad.addColorStop(1, '#6B0008');
      }

      ctx.fillStyle = beaconGrad;
      ctx.shadowColor = (this.state === 'error') ? '#F59E0B' : '#FF2A2F';
      ctx.shadowBlur = (this.state === 'listening') ? 16 : 9;
      ctx.beginPath();
      ctx.arc(0, -92, beaconRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.restore();
    }

    _drawHead(ctx, hx, hy, tilt) {
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate((tilt * Math.PI) / 180);

      // 1. Ear Sensors / Sound Cups (Crimson Accent Rings)
      const earW = 9;
      const earH = 34;

      // Left & Right Ear
      ctx.fillStyle = '#080102';
      ctx.strokeStyle = (this.state === 'listening') ? '#FF2A2F' : 'rgba(255, 42, 47, 0.55)';
      ctx.lineWidth = 2;
      this._roundRect(ctx, -74, -18, earW, earH, 5, true, true);
      this._roundRect(ctx, 65, -18, earW, earH, 5, true, true);

      // 2. Head Spherical Body (Obsidian-Titanium with Crimson Rim Highlight)
      const headRadiusX = 66;
      const headRadiusY = 62;

      const headGrad = ctx.createRadialGradient(-18, -24, 8, 0, 0, 72);
      headGrad.addColorStop(0, '#3D1B20');         // Warm rose-gunmetal specular
      headGrad.addColorStop(0.32, '#1F0B0E');      // Deep crimson obsidian
      headGrad.addColorStop(0.75, '#0E0305');      // Dark obsidian shell
      headGrad.addColorStop(1, '#040001');         // Deep rim occlusion

      ctx.fillStyle = headGrad;
      ctx.shadowColor = 'rgba(255, 42, 47, 0.16)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 8;

      ctx.beginPath();
      ctx.ellipse(0, 0, headRadiusX, headRadiusY, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      // Crimson contour rim highlight
      ctx.strokeStyle = 'rgba(255, 122, 112, 0.36)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.restore();
    }

    _drawVisor(ctx, hx, hy, tilt) {
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate((tilt * Math.PI) / 180);

      // Visor Perspective Offset based on 3D tracking
      const vx = this.yaw * 14;
      const vy = -4 + this.pitch * 10;
      const vw = 86;
      const vh = 56;

      // 1. Deep Obsidian Visor Glass Shell
      const visorGrad = ctx.createLinearGradient(0, vy - 28, 0, vy + 28);
      visorGrad.addColorStop(0, '#120205');
      visorGrad.addColorStop(0.65, '#050001');
      visorGrad.addColorStop(1, '#000000');

      ctx.fillStyle = visorGrad;
      ctx.strokeStyle = 'rgba(255, 42, 47, 0.45)';
      ctx.lineWidth = 1.5;
      this._roundRect(ctx, vx - vw / 2, vy - vh / 2, vw, vh, 24, true, true);

      // 2. Visor Curved Glass Rose-Pearl Specular Sheen
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(vx - 14, vy - 14, 22, 9, -0.25, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 217, 211, 0.12)';
      ctx.fill();
      ctx.restore();

      // 3. Situational Visor Content: Crimson Eyes, Scanning Laser, or Speech Wave
      ctx.save();
      ctx.beginPath();
      this._roundRect(ctx, vx - vw / 2 + 3, vy - vh / 2 + 3, vw - 6, vh - 6, 21, false, false);
      if (typeof ctx.clip === 'function') ctx.clip(); // Clip inside visor glass

      if (this.state === 'processing') {
        this._drawProcessingScan(ctx, vx, vy);
      } else if (this.state === 'speaking') {
        this._drawSpeakingWave(ctx, vx, vy);
      } else {
        this._drawEyes(ctx, vx, vy);
      }

      ctx.restore();
      ctx.restore();
    }

    _drawEyes(ctx, vx, vy) {
      const eyeSpacing = 19;
      const eyeY = vy - 1;
      let eyeW = 10;
      let eyeH = 14;

      // Blink animation
      if (this.isBlinking) {
        eyeH = 1.8;
      } else if (this.state === 'listening' || this.state === 'listening-wake') {
        eyeW = 11.5;
        eyeH = 15.5;
      }

      const isError = (this.state === 'error');
      const eyeColor = isError ? '#F59E0B' : '#FF2A2F';
      const eyeGlow = isError ? 'rgba(245, 158, 11, 0.7)' : 'rgba(255, 59, 59, 0.85)';

      ctx.fillStyle = eyeColor;
      ctx.shadowColor = eyeGlow;
      ctx.shadowBlur = 14;

      // Left Crimson Eye
      ctx.beginPath();
      ctx.ellipse(vx - eyeSpacing, eyeY, eyeW, eyeH, 0, 0, Math.PI * 2);
      ctx.fill();

      // Right Crimson Eye
      ctx.beginPath();
      ctx.ellipse(vx + eyeSpacing, eyeY, eyeW, eyeH, 0, 0, Math.PI * 2);
      ctx.fill();

      if (!this.isBlinking) {
        // Deep iris core ring echoing the intro eyes
        ctx.fillStyle = isError ? '#78350F' : '#2A0003';
        ctx.shadowBlur = 0;
        ctx.beginPath();
        ctx.arc(vx - eyeSpacing, eyeY, 4.2, 0, Math.PI * 2);
        ctx.arc(vx + eyeSpacing, eyeY, 4.2, 0, Math.PI * 2);
        ctx.fill();

        // Pearl specular catchlight
        ctx.fillStyle = '#FFD9D3';
        ctx.beginPath();
        ctx.arc(vx - eyeSpacing + 2.4, eyeY - 3.2, 2.5, 0, Math.PI * 2);
        ctx.arc(vx + eyeSpacing + 2.4, eyeY - 3.2, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.shadowBlur = 0;
    }

    _drawProcessingScan(ctx, vx, vy) {
      const laserX = vx + this.scanOffset;
      const grad = ctx.createLinearGradient(laserX - 22, 0, laserX + 22, 0);
      grad.addColorStop(0, 'transparent');
      grad.addColorStop(0.5, '#FF2A2F');
      grad.addColorStop(1, 'transparent');

      ctx.fillStyle = grad;
      ctx.shadowColor = '#FF3B3B';
      ctx.shadowBlur = 14;
      ctx.fillRect(laserX - 22, vy - 14, 44, 28);
      ctx.shadowBlur = 0;

      ctx.strokeStyle = '#FFD9D3';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(laserX, vy - 18);
      ctx.lineTo(laserX, vy + 18);
      ctx.stroke();
    }

    _drawSpeakingWave(ctx, vx, vy) {
      const bars = 7;
      const barW = 4;
      const gap = 3.5;
      const totalW = bars * barW + (bars - 1) * gap;
      const startX = vx - totalW / 2;

      ctx.fillStyle = '#FF9A8A';
      ctx.shadowColor = '#FF2A2F';
      ctx.shadowBlur = 12;

      for (let i = 0; i < bars; i++) {
        const heightFactor = Math.abs(Math.sin(this.wavePulse + i * 0.75));
        const barH = 5 + heightFactor * 18;
        const x = startX + i * (barW + gap);
        const y = vy - barH / 2;
        this._roundRect(ctx, x, y, barW, barH, 2, true, false);
      }
      ctx.shadowBlur = 0;
    }

    _drawHands(ctx, cx, cy, floatY) {
      ctx.save();

      // Floating Obsidian-Titanium Hands
      const handGrad = ctx.createRadialGradient(-3, -3, 2, 0, 0, 14);
      handGrad.addColorStop(0, '#3D1B20');
      handGrad.addColorStop(0.65, '#170609');
      handGrad.addColorStop(1, '#050001');

      let leftHandX = cx - 82 + this.yaw * 10;
      let leftHandY = cy + 42 + Math.sin(this.time * 2 + 1) * 3.5;

      ctx.translate(leftHandX, leftHandY);
      ctx.fillStyle = handGrad;
      ctx.strokeStyle = 'rgba(255, 122, 112, 0.25)';
      ctx.lineWidth = 1;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.ellipse(0, 0, 12, 11, -0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.restore();
      ctx.save();
      let rightHandX = cx + 82 + this.yaw * 10;
      let rightHandY = cy + 40 + Math.sin(this.time * 2 + 2) * 3.5;

      if (this.state === 'speaking') {
        rightHandY += Math.sin(this.time * 6) * 6;
      }

      ctx.translate(rightHandX, rightHandY);
      ctx.fillStyle = handGrad;
      ctx.strokeStyle = 'rgba(255, 122, 112, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(0, 0, 12, 11, 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.restore();
    }

    _roundRect(ctx, x, y, width, height, radius, fill, stroke) {
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.lineTo(x + width - radius, y);
      ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
      ctx.lineTo(x + width, y + height - radius);
      ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
      ctx.lineTo(x + radius, y + height);
      ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
      ctx.lineTo(x, y + radius);
      ctx.quadraticCurveTo(x, y, x + radius, y);
      ctx.closePath();
      if (fill) ctx.fill();
      if (stroke) ctx.stroke();
    }
  }

  // Export to global scope
  if (typeof window !== 'undefined') {
    window.Interactive3DRobot = Interactive3DRobot;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Interactive3DRobot };
  }
})(typeof window !== 'undefined' ? window : global);
