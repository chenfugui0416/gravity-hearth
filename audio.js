(() => {
  'use strict';

  class HearthAudioEngine {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.rumbleGain = null;
      this.flameGain = null;
      this.flameFilter = null;
      this.shimmerGain = null;
      this.windGain = null;
      this.crackleBus = null;

      this.enabled = false;
      this.muted = true;
      this.volume = 0.78;
      this.gravity = 1.0;
      this.fireIntensity = 1.0;
      this.blizzard = false;

      this._crackleTimer = null;
      this._stirBoost = 0;
    }

    async initAndStart() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return false;
        this.ctx = new AudioCtx();
        this._buildGraph();
      }

      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }

      this.enabled = true;
      this.muted = false;
      this._applyGainTargets(0.45);
      this._startCrackleLoop();
      return true;
    }

    _createBrownNoiseBuffer(seconds = 4) {
      const sr = this.ctx.sampleRate;
      const length = sr * seconds;
      const buffer = this.ctx.createBuffer(2, length, sr);
      for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        let lastOut = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          lastOut = (lastOut + 0.02 * white) / 1.02;
          data[i] = lastOut * 3.4;
        }
      }
      return buffer;
    }

    _createPinkNoiseBuffer(seconds = 4) {
      const sr = this.ctx.sampleRate;
      const length = sr * seconds;
      const buffer = this.ctx.createBuffer(2, length, sr);
      for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.085;
          b6 = white * 0.115926;
        }
      }
      return buffer;
    }

    _buildGraph() {
      const ctx = this.ctx;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.008;
      comp.release.value = 0.18;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = 0.0001;
      this.masterGain.connect(comp);
      comp.connect(ctx.destination);

      // Stereo pan slightly left toward the stone fireplace
      const hearthPan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      if (hearthPan) {
        hearthPan.pan.value = -0.18;
        hearthPan.connect(this.masterGain);
      }
      const hearthDest = hearthPan || this.masterGain;

      // 1. Deep Hearth Rumble (warm low-pass brown noise with slow breath LFO)
      const brownSrc = ctx.createBufferSource();
      brownSrc.buffer = this._createBrownNoiseBuffer(5);
      brownSrc.loop = true;

      const rumbleLP1 = ctx.createBiquadFilter();
      rumbleLP1.type = 'lowpass';
      rumbleLP1.frequency.value = 108;
      rumbleLP1.Q.value = 0.8;

      const rumbleLP2 = ctx.createBiquadFilter();
      rumbleLP2.type = 'lowpass';
      rumbleLP2.frequency.value = 155;

      this.rumbleGain = ctx.createGain();
      this.rumbleGain.gain.value = 0.44;

      const breathLfo = ctx.createOscillator();
      breathLfo.type = 'sine';
      breathLfo.frequency.value = 0.23;
      const breathDepth = ctx.createGain();
      breathDepth.gain.value = 18;
      breathLfo.connect(breathDepth);
      breathDepth.connect(rumbleLP1.frequency);

      brownSrc.connect(rumbleLP1);
      rumbleLP1.connect(rumbleLP2);
      rumbleLP2.connect(this.rumbleGain);
      this.rumbleGain.connect(hearthDest);
      brownSrc.start();
      breathLfo.start();

      // 2. Living Flame Whoosh (band-passed pink noise)
      const pinkSrc = ctx.createBufferSource();
      pinkSrc.buffer = this._createPinkNoiseBuffer(4);
      pinkSrc.loop = true;

      this.flameFilter = ctx.createBiquadFilter();
      this.flameFilter.type = 'bandpass';
      this.flameFilter.frequency.value = 340;
      this.flameFilter.Q.value = 0.7;

      const flameLfo = ctx.createOscillator();
      flameLfo.type = 'triangle';
      flameLfo.frequency.value = 0.57;
      const flameLfoGain = ctx.createGain();
      flameLfoGain.gain.value = 85;
      flameLfo.connect(flameLfoGain);
      flameLfoGain.connect(this.flameFilter.frequency);

      this.flameGain = ctx.createGain();
      this.flameGain.gain.value = 0.24;

      pinkSrc.connect(this.flameFilter);
      this.flameFilter.connect(this.flameGain);
      this.flameGain.connect(hearthDest);
      pinkSrc.start();
      flameLfo.start();

      // 3. Crackle & Wood Pop Bus
      this.crackleBus = ctx.createGain();
      this.crackleBus.gain.value = 0.82;
      this.crackleBus.connect(hearthDest);

      // 4. Winter Window Wind (panned slightly right toward the window)
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = this._createPinkNoiseBuffer(5);
      windSrc.loop = true;

      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 520;
      windFilter.Q.value = 3.2;

      const windLfo = ctx.createOscillator();
      windLfo.type = 'sine';
      windLfo.frequency.value = 0.14;
      const windLfoGain = ctx.createGain();
      windLfoGain.gain.value = 160;
      windLfo.connect(windLfoGain);
      windLfoGain.connect(windFilter.frequency);

      this.windGain = ctx.createGain();
      this.windGain.gain.value = 0.025;

      const windPan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      windSrc.connect(windFilter);
      windFilter.connect(this.windGain);
      if (windPan) {
        windPan.pan.value = 0.45;
        this.windGain.connect(windPan);
        windPan.connect(this.masterGain);
      } else {
        this.windGain.connect(this.masterGain);
      }
      windSrc.start();
      windLfo.start();

      // 5. Antigravity Shimmer (gentle warm harmonic pad in low/zero/reverse gravity)
      this.shimmerGain = ctx.createGain();
      this.shimmerGain.gain.value = 0.0001;

      const shimmerFilter = ctx.createBiquadFilter();
      shimmerFilter.type = 'lowpass';
      shimmerFilter.frequency.value = 620;
      shimmerFilter.connect(this.shimmerGain);
      this.shimmerGain.connect(this.masterGain);

      [146.83, 220.0, 293.66].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx === 1 ? 'triangle' : 'sine';
        osc.frequency.value = freq;
        const g = ctx.createGain();
        g.gain.value = idx === 0 ? 0.032 : 0.018;
        osc.connect(g);
        g.connect(shimmerFilter);
        osc.start();
      });
    }

    _startCrackleLoop() {
      if (this._crackleTimer) return;
      const tick = () => {
        if (!this.ctx || this.muted || this.ctx.state !== 'running') {
          this._crackleTimer = setTimeout(tick, 180);
          return;
        }

        const now = this.ctx.currentTime;
        const activity = Math.min(2.2, 0.85 + this._stirBoost * 1.1 + Math.abs(1 - this.gravity) * 0.25);
        this._stirBoost *= 0.92;

        // Fine crackle impulses
        const microCount = Math.random() < 0.72 * activity ? (1 + Math.floor(Math.random() * 3)) : 0;
        for (let i = 0; i < microCount; i++) {
          this._triggerCrackle(now + Math.random() * 0.14, 0.08 + Math.random() * 0.18);
        }

        // Occasional resonant wood pop / snap
        if (Math.random() < 0.16 * activity) {
          this._triggerWoodPop(now + Math.random() * 0.12, 0.24 + Math.random() * 0.28);
        }

        const nextMs = Math.max(45, (75 + Math.random() * 140) / activity);
        this._crackleTimer = setTimeout(tick, nextMs);
      };
      tick();
    }

    _triggerCrackle(startTime, amp) {
      const ctx = this.ctx;
      const len = Math.floor(ctx.sampleRate * (0.004 + Math.random() * 0.009));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const env = Math.pow(1 - i / len, 2.2);
        ch[i] = (Math.random() * 2 - 1) * env;
      }

      const src = ctx.createBufferSource();
      src.buffer = buf;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1800 + Math.random() * 4400;
      bp.Q.value = 2.2 + Math.random() * 3.5;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(amp, startTime);
      gain.gain.exponentialRampToValueAtTime(0.0008, startTime + len / ctx.sampleRate + 0.008);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(this.crackleBus);
      src.start(startTime);
    }

    _triggerWoodPop(startTime, amp) {
      const ctx = this.ctx;

      // Crisp woody transient
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      const baseFreq = 260 + Math.random() * 420;
      osc.frequency.setValueAtTime(baseFreq * 1.9, startTime);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.45, startTime + 0.042);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, startTime);
      g.gain.linearRampToValueAtTime(amp * 0.55, startTime + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0008, startTime + 0.058);

      osc.connect(g);
      g.connect(this.crackleBus);
      osc.start(startTime);
      osc.stop(startTime + 0.065);

      // Sharp ember snap
      this._triggerCrackle(startTime, amp * 0.95);
    }

    _applyGainTargets(rampSeconds = 0.25) {
      if (!this.ctx || !this.masterGain) return;
      const now = this.ctx.currentTime;
      const targetMaster = this.muted ? 0.0001 : Math.max(0.0001, this.volume);
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(targetMaster, now, rampSeconds * 0.35);

      const zeroGBlend = Math.max(0, 1 - Math.abs(this.gravity - 0.0) / 0.45);
      const reverseBlend = this.gravity < 0 ? Math.min(1, Math.abs(this.gravity) / 0.3) : 0;
      const shimmerTarget = 0.0001 + Math.max(zeroGBlend * 0.42, reverseBlend * 0.55);
      this.shimmerGain.gain.setTargetAtTime(shimmerTarget, now, 0.35);

      const windTarget = this.blizzard ? 0.16 : (this.gravity < 0 ? 0.08 : 0.025);
      this.windGain.gain.setTargetAtTime(windTarget, now, 0.4);
    }

    setGravity(g) {
      this.gravity = g;
      if (this.ctx && this.flameFilter) {
        const now = this.ctx.currentTime;
        const freq = g < 0.05 ? 430 : 340;
        this.flameFilter.frequency.setTargetAtTime(freq, now, 0.25);
        this._applyGainTargets(0.3);
      }
    }

    setBlizzard(flag) {
      this.blizzard = Boolean(flag);
      this._applyGainTargets(0.4);
    }

    setVolume(v) {
      this.volume = Math.max(0, Math.min(1, Number(v)));
      this._applyGainTargets(0.15);
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      this._applyGainTargets(0.2);
    }

    async toggleMute() {
      if (!this.enabled) {
        await this.initAndStart();
        return !this.muted;
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      this.muted = !this.muted;
      this._applyGainTargets(0.2);
      return !this.muted;
    }

    playStirBurst(intensity = 0.8) {
      if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
      this._stirBoost = Math.min(1.6, this._stirBoost + intensity * 0.7);
      const now = this.ctx.currentTime;
      const count = 3 + Math.floor(intensity * 4);
      for (let i = 0; i < count; i++) {
        this._triggerCrackle(now + i * 0.028 + Math.random() * 0.02, 0.16 + Math.random() * 0.22);
      }
      if (intensity > 0.5) {
        this._triggerWoodPop(now + 0.02, 0.28);
      }
      if (this.flameGain) {
        this.flameGain.gain.cancelScheduledValues(now);
        this.flameGain.gain.setTargetAtTime(0.36, now, 0.06);
        this.flameGain.gain.setTargetAtTime(0.24, now + 0.25, 0.35);
      }
    }

    playCandlePuff(lit) {
      if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      if (lit) {
        this._triggerCrackle(now, 0.22);
      } else {
        const len = Math.floor(this.ctx.sampleRate * 0.09);
        const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < len; i++) {
          ch[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI) * 0.35;
        }
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        const lp = this.ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 900;
        src.connect(lp);
        lp.connect(this.masterGain);
        src.start(now);
      }
    }

    playWindowChime() {
      if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1174.66, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.24);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.06, now + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0005, now + 0.28);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.3);
    }

    playPropTap() {
      if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      this._triggerWoodPop(now, 0.14);
    }
  }

  window.HearthAudioEngine = HearthAudioEngine;
})();
