(() => {
  'use strict';

  const DEFAULT_META = {
    width: 1600,
    height: 900,
    firebox: {
      x: 0.2294,
      y: 0.4878,
      w: 0.2087,
      h: 0.3267,
      cx: 0.3337,
      cy: 0.6511,
      bottom: 0.8144
    },
    window: {
      x: 0.6525,
      y: 0.1722,
      w: 0.1762,
      h: 0.3689
    },
    candles: [
      { x: 0.2206, y: 0.1115 },
      { x: 0.4706, y: 0.1535 },
      { x: 0.5150, y: 0.1135 }
    ],
    props: {
      mug: { x: 0.160, y: 0.215, r: 0.044 },
      stockingLeft: { x: 0.172, y: 0.435, r: 0.068 },
      stockingRight: { x: 0.495, y: 0.435, r: 0.068 },
      book: { x: 0.192, y: 0.835, r: 0.072 },
      armchair: { x: 0.840, y: 0.720, r: 0.140 }
    }
  };

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function rand(lo, hi) {
    return lo + Math.random() * (hi - lo);
  }

  function getGravityLabel(g) {
    if (g >= 0.75) return 'Classic Hearth';
    if (g >= 0.10) return 'Lunar Embers';
    if (g > -0.10) return 'Weightless Orbit';
    return 'Reverse Snow';
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  class GravityHearthEngine {
    constructor() {
      this.canvas = document.getElementById('hearth-canvas');
      this.ctx = this.canvas.getContext('2d', { alpha: false });
      this.audio = new window.HearthAudioEngine();

      this.meta = structuredClone(DEFAULT_META);
      this.images = { scene: null, logs: [] };
      this.assetsReady = false;

      // Layout transform (scene 0..1 -> canvas CSS px)
      this.viewW = window.innerWidth;
      this.viewH = window.innerHeight;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.sceneRect = { x: 0, y: 0, w: this.viewW, h: this.viewH };

      // Physics & state
      const params = new URLSearchParams(window.location.search);
      const initG = params.has('g') ? clamp(parseFloat(params.get('g')) || 1.0, -0.3, 1.0) : 1.0;
      this.targetGravity = initG;
      this.gravity = initG;
      this.blizzard = params.get('blizzard') === '1';
      this.tvKiosk = Boolean(window.GRAVITY_HEARTH_RECEIVER_MODE) || params.get('tv') === '1';
      this.stirEnergy = 0;
      this.warmthBoost = 0;
      this.windowFlash = 0;
      this.time = 0;

      // Particles & entities (stored in normalized scene space 0..1)
      this.logs = [];
      this.flames = [];
      this.embers = [];
      this.smoke = [];
      this.snow = [];
      this.steam = [];
      this.magicMotes = [];
      this.candles = this.meta.candles.map((c, idx) => ({
        x: c.x,
        y: c.y,
        lit: true,
        phase: idx * 2.1 + Math.random(),
        smokeTimer: 0
      }));
      this.stockingPulse = [0, 0];

      // Pointer state
      this.pointer = { down: false, inFirebox: false, x: 0, y: 0, prevX: 0, prevY: 0 };

      // HUD state
      this.hudIdleTimer = null;
      this.hudHovered = false;
      this.drawerOpen = false;
      this.toastTimer = null;

      // Cast controller
      this.cast = new window.HearthCastController({
        onConnectionChange: (connected, deviceName) => this._onCastConnectionChange(connected, deviceName),
        getStateSnapshot: () => ({
          gravity: this.targetGravity,
          volume: this.audio.volume,
          muted: this.audio.muted,
          blizzard: this.blizzard
        }),
        shouldKeepAwake: () => this.tvKiosk || Boolean(document.fullscreenElement)
      });

      this._initEntities();
    }

    async start() {
      this._bindUI();
      this._bindCanvasEvents();
      this._resize();
      window.addEventListener('resize', () => this._resize());

      if (this.tvKiosk) {
        this.setTvKiosk(true, false);
      }

      // Load assets in parallel
      try {
        const [sceneImg, log1, log2, log3] = await Promise.all([
          loadImage('./assets/cabin-scene.webp'),
          loadImage('./assets/log-1.webp'),
          loadImage('./assets/log-2.webp'),
          loadImage('./assets/log-3.webp')
        ]);
        this.images.scene = sceneImg;
        this.images.logs = [log1, log2, log3];
        this.assetsReady = true;
      } catch (err) {
        console.error('Failed to load WebP artwork:', err);
      }

      const castId = await this.cast.init();
      const castInput = document.getElementById('cast-app-id-input');
      if (castInput && castId) {
        castInput.value = castId;
      }

      this._syncGravityUI(this.targetGravity);
      this._resetHudIdleTimer();

      // Expose global API for Cast receiver & testing
      window.GravityHearthApp = {
        setGravity: (g) => this.setGravity(g),
        setVolume: (v) => this.audio.setVolume(v),
        setMuted: (m) => {
          this.audio.setMuted(m);
          this._syncAudioUI();
        },
        toggleAudio: () => this._handleAudioToggle(),
        setBlizzard: (b) => {
          this.blizzard = Boolean(b);
          this.audio.setBlizzard(this.blizzard);
        },
        toggleWindowMode: () => this._toggleWindowWeather(),
        tossSparks: () => this.tossSparks(this.meta.firebox.cx, this.meta.firebox.cy + 0.05, 1.0),
        resetLogs: () => this.resetLogs(),
        setTvKiosk: (on) => this.setTvKiosk(on, true)
      };

      let lastTs = performance.now();
      const loop = (ts) => {
        const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
        lastTs = ts;
        this._update(dt);
        this._render();
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    }

    _initEntities() {
      const fb = this.meta.firebox;

      // 3 distinct firewood logs with resting poses + zero-g orbit parameters
      this.logs = [
        {
          spriteIdx: 2, // Chunky hardwood bottom-back
          homeX: fb.cx + 0.008,
          homeY: fb.bottom - 0.036,
          homeRot: 0.04,
          x: fb.cx + 0.008,
          y: fb.bottom - 0.036,
          vx: 0,
          vy: 0,
          rot: 0.04,
          vrot: 0,
          scale: 0.124,
          orbitRx: 0.036,
          orbitRy: 0.044,
          orbitSpeed: 0.42,
          orbitPhase: 0.4,
          depth: 0
        },
        {
          spriteIdx: 1, // Peeling birch middle-left
          homeX: fb.cx - 0.020,
          homeY: fb.bottom - 0.050,
          homeRot: -0.18,
          x: fb.cx - 0.020,
          y: fb.bottom - 0.050,
          vx: 0,
          vy: 0,
          rot: -0.18,
          vrot: 0,
          scale: 0.122,
          orbitRx: 0.042,
          orbitRy: 0.050,
          orbitSpeed: -0.36,
          orbitPhase: 2.5,
          depth: 1
        },
        {
          spriteIdx: 0, // Split oak front-right
          homeX: fb.cx + 0.022,
          homeY: fb.bottom - 0.052,
          homeRot: 0.21,
          x: fb.cx + 0.022,
          y: fb.bottom - 0.052,
          vx: 0,
          vy: 0,
          rot: 0.21,
          vrot: 0,
          scale: 0.118,
          orbitRx: 0.038,
          orbitRy: 0.046,
          orbitSpeed: 0.50,
          orbitPhase: 4.5,
          depth: 2
        }
      ];

      // Seed snow inside window
      const win = this.meta.window;
      this.snow = [];
      for (let i = 0; i < 128; i++) {
        const layer = Math.random();
        this.snow.push({
          x: rand(win.x - 0.02, win.x + win.w + 0.02),
          y: rand(win.y - 0.02, win.y + win.h + 0.02),
          r: lerp(0.0012, 0.0038, layer * layer),
          speed: lerp(0.024, 0.072, layer),
          driftPhase: rand(0, Math.PI * 2),
          driftAmp: lerp(0.006, 0.020, layer),
          alpha: lerp(0.32, 0.92, layer)
        });
      }

      // Seed initial flame puffs
      this.flames = [];
      for (let i = 0; i < 72; i++) {
        this.flames.push(this._spawnFlame(true));
      }

      // Seed initial embers
      this.embers = [];
      for (let i = 0; i < 68; i++) {
        this.embers.push(this._spawnEmber(true));
      }

      // Seed cozy mug steam wisps
      this.steam = [];
      for (let i = 0; i < 14; i++) {
        this.steam.push(this._spawnSteam(true));
      }
    }

    _spawnFlame(initial = false) {
      const fb = this.meta.firebox;
      // Anchor flame near one of the logs or the glowing coal bed
      const anchorLog = Math.random() < 0.65 ? this.logs[Math.floor(Math.random() * this.logs.length)] : null;
      const baseX = anchorLog ? anchorLog.x + rand(-0.052, 0.052) : fb.cx + rand(-0.068, 0.068);
      const baseY = anchorLog ? anchorLog.y + rand(-0.012, 0.016) : fb.bottom - rand(0.012, 0.042);

      const life = rand(0.52, 1.15);
      return {
        x: clamp(baseX, fb.x + 0.02, fb.x + fb.w - 0.02),
        y: clamp(baseY, fb.y + 0.05, fb.bottom - 0.005),
        vx: rand(-0.014, 0.014),
        vy: -rand(0.075, 0.165),
        size: rand(0.018, 0.044),
        age: initial ? rand(0, life) : 0,
        life,
        seed: rand(0, 100),
        core: Math.random() < 0.34
      };
    }

    _spawnEmber(initial = false, ox, oy, burst = false) {
      const fb = this.meta.firebox;
      const x = ox !== undefined ? ox : fb.cx + rand(-0.075, 0.075);
      const y = oy !== undefined ? oy : fb.bottom - rand(0.018, 0.085);
      const life = burst ? rand(0.9, 2.2) : rand(1.4, 3.6);
      return {
        x,
        y,
        px: x,
        py: y,
        vx: burst ? rand(-0.14, 0.14) : rand(-0.022, 0.022),
        vy: burst ? rand(-0.22, -0.04) : -rand(0.042, 0.115),
        r: burst ? rand(0.0018, 0.0038) : rand(0.0012, 0.0029),
        age: initial ? rand(0, life) : 0,
        life,
        orbitAngle: rand(0, Math.PI * 2),
        orbitRadius: rand(0.028, 0.092),
        orbitDir: Math.random() < 0.5 ? 1 : -1,
        flickerPhase: rand(0, Math.PI * 2)
      };
    }

    _spawnSteam(initial = false, extra = false) {
      const mug = this.meta.props.mug;
      const life = extra ? rand(1.4, 2.5) : rand(2.2, 3.8);
      return {
        x: mug.x + rand(-0.011, 0.011),
        y: mug.y - 0.018,
        vx: rand(-0.003, 0.003),
        vy: -rand(0.012, 0.022),
        r: rand(0.006, 0.014),
        age: initial ? rand(0, life) : 0,
        life,
        phase: rand(0, Math.PI * 2),
        alpha: extra ? 0.32 : 0.16
      };
    }

    _spawnMagicMotes(nx, ny, count, hue = 'gold') {
      for (let i = 0; i < count; i++) {
        this.magicMotes.push({
          x: nx + rand(-0.02, 0.02),
          y: ny + rand(-0.015, 0.015),
          vx: rand(-0.035, 0.035),
          vy: -rand(0.025, 0.085),
          r: rand(0.0016, 0.0036),
          age: 0,
          life: rand(0.9, 1.9),
          hue
        });
      }
    }

    _resize() {
      this.viewW = window.innerWidth;
      this.viewH = window.innerHeight;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(this.viewW * this.dpr);
      this.canvas.height = Math.round(this.viewH * this.dpr);
      this.canvas.style.width = `${this.viewW}px`;
      this.canvas.style.height = `${this.viewH}px`;

      // Cover-fit 16:9 cabin artwork to viewport
      const sceneAspect = this.meta.width / this.meta.height;
      const viewAspect = this.viewW / this.viewH;
      let sw, sh, sx, sy;
      if (viewAspect >= sceneAspect) {
        sw = this.viewW;
        sh = sw / sceneAspect;
        sx = 0;
        sy = (this.viewH - sh) * 0.45;
      } else {
        sh = this.viewH;
        sw = sh * sceneAspect;
        // Gently bias horizontally toward fireplace + window center on narrow screens
        sx = (this.viewW - sw) * 0.42;
        sy = 0;
      }
      this.sceneRect = { x: sx, y: sy, w: sw, h: sh };
    }

    toScreenX(nx) {
      return this.sceneRect.x + nx * this.sceneRect.w;
    }

    toScreenY(ny) {
      return this.sceneRect.y + ny * this.sceneRect.h;
    }

    toScene(clientX, clientY) {
      return {
        x: (clientX - this.sceneRect.x) / this.sceneRect.w,
        y: (clientY - this.sceneRect.y) / this.sceneRect.h
      };
    }

    setGravity(g, broadcast = true) {
      const clamped = clamp(Math.round(Number(g) * 100) / 100, -0.3, 1.0);
      this.targetGravity = clamped;
      this.audio.setGravity(clamped);
      this._syncGravityUI(clamped);

      // Gentle burst of embers when transitioning into low/zero/reverse gravity
      if (clamped < 0.25) {
        this.stirEnergy = Math.max(this.stirEnergy, 0.35);
      }

      if (broadcast && this.cast.connected) {
        this.cast.sendCommand('setGravity', { gravity: clamped });
      }
    }

    resetLogs() {
      const fb = this.meta.firebox;
      this.logs.forEach((log) => {
        log.vx = (log.homeX - log.x) * 3.8;
        log.vy = (log.homeY - log.y) * 3.8;
        log.vrot = (log.homeRot - log.rot) * 3.2;
      });
      this.candles.forEach((c) => {
        c.lit = true;
      });
      this.blizzard = false;
      this.audio.setBlizzard(false);
      this.setGravity(1.0);
      this.tossSparks(fb.cx, fb.bottom - 0.05, 0.55);
      this._showToast('Settled logs, candles & hearth props');
      if (this.cast.connected) {
        this.cast.sendCommand('resetLogs');
      }
    }

    tossSparks(nx, ny, intensity = 0.85, dx = 0, dy = 0) {
      const fb = this.meta.firebox;
      const sx = clamp(nx, fb.x + 0.02, fb.x + fb.w - 0.02);
      const sy = clamp(ny, fb.y + 0.03, fb.bottom - 0.01);
      const count = Math.round(14 + intensity * 20);
      for (let i = 0; i < count; i++) {
        const e = this._spawnEmber(false, sx + rand(-0.025, 0.025), sy + rand(-0.02, 0.02), true);
        e.vx += dx * 0.4;
        e.vy += dy * 0.3;
        this.embers.push(e);
      }
      if (this.embers.length > 220) {
        this.embers.splice(0, this.embers.length - 220);
      }
      this.stirEnergy = Math.min(1.5, this.stirEnergy + intensity * 0.65);
      this.audio.playStirBurst(intensity);
    }

    _toggleWindowWeather() {
      this.blizzard = !this.blizzard;
      this.windowFlash = 0.7;
      this.audio.setBlizzard(this.blizzard);
      this.audio.playWindowChime();
      const btn = document.getElementById('remote-btn-window');
      if (btn) btn.textContent = this.blizzard ? 'Window: Blizzard' : 'Window: Synced';
      this._showToast(this.blizzard ? 'Winter blizzard outside the window' : 'Gentle snowfall synced to gravity');
      if (this.cast.connected) {
        this.cast.sendCommand('toggleWindow');
      }
    }

    setTvKiosk(enabled, updateUrl = true) {
      this.tvKiosk = Boolean(enabled);
      document.body.classList.toggle('tv-kiosk', this.tvKiosk);
      const tvBtn = document.getElementById('btn-tv');
      if (tvBtn) tvBtn.classList.toggle('active', this.tvKiosk);

      if (this.tvKiosk) {
        this._closeCastDrawer();
        this.cast.requestWakeLock();
        document.body.classList.add('show-tv-hint');
        setTimeout(() => document.body.classList.remove('show-tv-hint'), 3600);
      } else {
        this.cast.releaseWakeLock();
        this._wakeHud();
      }

      if (updateUrl && !window.GRAVITY_HEARTH_RECEIVER_MODE) {
        const url = new URL(window.location.href);
        if (this.tvKiosk) {
          url.searchParams.set('tv', '1');
        } else {
          url.searchParams.delete('tv');
        }
        window.history.replaceState({}, '', url.toString());
      }
    }

    async _handleAudioToggle(alsoFullscreen = false) {
      const isPlaying = await this.audio.toggleMute();
      this._syncAudioUI();
      if (alsoFullscreen && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
        this.cast.requestWakeLock();
      }
      this._showToast(isPlaying ? 'Hearth crackle audio enabled' : 'Hearth audio muted');
    }

    _syncAudioUI() {
      const isOn = this.audio.enabled && !this.audio.muted;
      const mutedIcon = document.getElementById('icon-audio-muted');
      const onIcon = document.getElementById('icon-audio-on');
      const audioBtn = document.getElementById('btn-audio');
      const pill = document.getElementById('audio-pill');

      if (mutedIcon) mutedIcon.style.display = isOn ? 'none' : '';
      if (onIcon) onIcon.style.display = isOn ? '' : 'none';
      if (audioBtn) audioBtn.classList.toggle('active', isOn);
      if (pill && this.audio.enabled) pill.classList.add('hidden');
    }

    _syncGravityUI(g) {
      const formatted = `${g.toFixed(2)}g`;
      const subtitle = document.getElementById('gravity-subtitle');
      const readout = document.getElementById('gravity-readout');
      const slider = document.getElementById('gravity-slider');
      if (subtitle) subtitle.textContent = `${formatted} · ${getGravityLabel(g)}`;
      if (readout) readout.textContent = formatted;
      if (slider && Math.abs(parseFloat(slider.value) - g) > 0.005) {
        slider.value = g.toFixed(2);
      }

      document.querySelectorAll('.preset-btn').forEach((btn) => {
        const pv = parseFloat(btn.dataset.gravity);
        btn.classList.toggle('active', Math.abs(pv - g) < 0.025);
      });
    }

    _showToast(message) {
      if (this.tvKiosk) return;
      const el = document.getElementById('status-toast');
      if (!el) return;
      el.textContent = message;
      el.classList.add('visible');
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => el.classList.remove('visible'), 2200);
    }

    _wakeHud() {
      if (this.tvKiosk) return;
      document.body.classList.remove('hud-idle');
      this._resetHudIdleTimer();
    }

    _resetHudIdleTimer() {
      clearTimeout(this.hudIdleTimer);
      if (this.tvKiosk || this.hudHovered || this.drawerOpen) return;
      this.hudIdleTimer = setTimeout(() => {
        if (!this.hudHovered && !this.drawerOpen && !this.pointer.down) {
          document.body.classList.add('hud-idle');
        }
      }, 4500);
    }

    _openCastDrawer() {
      const drawer = document.getElementById('cast-drawer');
      const btn = document.getElementById('btn-cast');
      if (!drawer) return;
      this.drawerOpen = !this.drawerOpen;
      drawer.classList.toggle('open', this.drawerOpen);
      if (btn) btn.classList.toggle('active', this.drawerOpen || this.cast.connected);
      this._wakeHud();
    }

    _closeCastDrawer() {
      const drawer = document.getElementById('cast-drawer');
      const btn = document.getElementById('btn-cast');
      this.drawerOpen = false;
      if (drawer) drawer.classList.remove('open');
      if (btn) btn.classList.toggle('active', this.cast.connected);
    }

    _onCastConnectionChange(connected, deviceName) {
      const setupView = document.getElementById('cast-setup-view');
      const remoteView = document.getElementById('cast-remote-view');
      const label = document.getElementById('cast-device-label');
      const btn = document.getElementById('btn-cast');
      if (setupView) setupView.style.display = connected ? 'none' : 'flex';
      if (remoteView) remoteView.style.display = connected ? 'flex' : 'none';
      if (label) label.textContent = connected ? `Connected to ${deviceName}` : '';
      if (btn) btn.classList.toggle('active', connected || this.drawerOpen);
      this._showToast(connected ? `Casting to ${deviceName}` : 'Cast session ended');
    }

    _bindUI() {
      const hudCards = document.querySelectorAll('.hud-card, .audio-pill, .cast-drawer');
      hudCards.forEach((el) => {
        el.addEventListener('mouseenter', () => {
          this.hudHovered = true;
          this._wakeHud();
        });
        el.addEventListener('mouseleave', () => {
          this.hudHovered = false;
          this._resetHudIdleTimer();
        });
      });

      window.addEventListener('pointermove', () => this._wakeHud(), { passive: true });

      document.getElementById('btn-audio')?.addEventListener('click', () => this._handleAudioToggle(false));
      document.getElementById('audio-pill')?.addEventListener('click', () => this._handleAudioToggle(true));
      document.getElementById('btn-reset-logs')?.addEventListener('click', () => this.resetLogs());
      document.getElementById('btn-tv')?.addEventListener('click', () => this.setTvKiosk(!this.tvKiosk, true));
      document.getElementById('btn-cast')?.addEventListener('click', () => this._openCastDrawer());
      document.getElementById('cast-drawer-close')?.addEventListener('click', () => this._closeCastDrawer());
      document.getElementById('btn-enter-kiosk-from-drawer')?.addEventListener('click', () => this.setTvKiosk(true, true));

      document.getElementById('btn-save-cast-id')?.addEventListener('click', () => {
        const val = document.getElementById('cast-app-id-input')?.value || '';
        const saved = this.cast.setCastAppId(val);
        this._showToast(saved ? `Saved Cast App ID: ${saved}` : 'Cleared Cast App ID');
      });

      document.getElementById('btn-start-cast')?.addEventListener('click', async () => {
        const res = await this.cast.requestSession();
        if (!res.ok) {
          this._showToast(
            res.reason === 'no_app_id'
              ? 'Save a Google Cast App ID first, or use TV Kiosk Mode (?tv=1)'
              : `Cast unavailable: ${res.reason}`
          );
        }
      });

      document.getElementById('remote-btn-audio')?.addEventListener('click', () => {
        this.cast.sendCommand('toggleAudio');
      });
      document.getElementById('remote-btn-spark')?.addEventListener('click', () => {
        this.tossSparks(this.meta.firebox.cx, this.meta.firebox.cy, 0.9);
        this.cast.sendCommand('tossSparks');
      });
      document.getElementById('remote-btn-window')?.addEventListener('click', () => this._toggleWindowWeather());
      document.getElementById('remote-btn-reset')?.addEventListener('click', () => this.resetLogs());
      document.getElementById('remote-btn-disconnect')?.addEventListener('click', () => this.cast.disconnect());
      document.getElementById('remote-volume')?.addEventListener('input', (e) => {
        const pct = Number(e.target.value);
        const ro = document.getElementById('remote-volume-readout');
        if (ro) ro.textContent = `${pct}%`;
        this.cast.sendCommand('setVolume', { volume: pct / 100 });
      });

      document.getElementById('btn-fullscreen')?.addEventListener('click', () => {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen?.().catch(() => {});
          this.cast.requestWakeLock();
        } else {
          document.exitFullscreen?.().catch(() => {});
          if (!this.tvKiosk) this.cast.releaseWakeLock();
        }
      });

      document.querySelectorAll('.preset-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = parseFloat(btn.dataset.gravity);
          this.setGravity(val);
        });
      });

      document.getElementById('gravity-slider')?.addEventListener('input', (e) => {
        this.setGravity(parseFloat(e.target.value));
      });

      window.addEventListener('keydown', (e) => {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
        if (e.key === '1') this.setGravity(1.0);
        else if (e.key === '2') this.setGravity(0.16);
        else if (e.key === '3') this.setGravity(0.0);
        else if (e.key === '4') this.setGravity(-0.3);
        else if (e.key === 'm' || e.key === 'M') this._handleAudioToggle(false);
        else if (e.key === 'r' || e.key === 'R') this.resetLogs();
        else if (e.key === 'f' || e.key === 'F') document.getElementById('btn-fullscreen')?.click();
        else if (e.key === 't' || e.key === 'T') this.setTvKiosk(!this.tvKiosk, true);
        else if (e.key === 'Escape' && this.tvKiosk) this.setTvKiosk(false, true);
      });
    }

    _isInFirebox(nx, ny) {
      const fb = this.meta.firebox;
      return nx >= fb.x - 0.01 && nx <= fb.x + fb.w + 0.01 && ny >= fb.y - 0.01 && ny <= fb.bottom + 0.02;
    }

    _isInWindow(nx, ny) {
      const win = this.meta.window;
      return nx >= win.x && nx <= win.x + win.w && ny >= win.y && ny <= win.y + win.h;
    }

    _bindCanvasEvents() {
      const canvas = this.canvas;

      canvas.addEventListener('pointerdown', (e) => {
        if (this.drawerOpen) this._closeCastDrawer();
        const pt = this.toScene(e.clientX, e.clientY);
        this.pointer.down = true;
        this.pointer.x = pt.x;
        this.pointer.y = pt.y;
        this.pointer.prevX = pt.x;
        this.pointer.prevY = pt.y;

        if (this._isInFirebox(pt.x, pt.y)) {
          this.pointer.inFirebox = true;
          this._nudgeLogsAt(pt.x, pt.y, rand(-0.08, 0.08), -0.14);
          this.tossSparks(pt.x, pt.y, 0.85);
          return;
        }

        this.pointer.inFirebox = false;

        // Check candles
        for (const c of this.candles) {
          if (Math.hypot(pt.x - c.x, pt.y - c.y) < 0.032) {
            c.lit = !c.lit;
            if (!c.lit) c.smokeTimer = 1.6;
            this.audio.playCandlePuff(c.lit);
            this._spawnMagicMotes(c.x, c.y, 8, c.lit ? 'gold' : 'silver');
            this._showToast(c.lit ? 'Candle relit' : 'Candle blown out');
            return;
          }
        }

        // Check window
        if (this._isInWindow(pt.x, pt.y)) {
          this._toggleWindowWeather();
          return;
        }

        // Check cabin props
        const props = this.meta.props;
        if (Math.hypot(pt.x - props.mug.x, pt.y - props.mug.y) < props.mug.r) {
          for (let i = 0; i < 10; i++) this.steam.push(this._spawnSteam(false, true));
          this.audio.playPropTap();
          this._showToast('Fresh steam rises from the cocoa mug');
          return;
        }

        if (Math.hypot(pt.x - props.stockingLeft.x, pt.y - props.stockingLeft.y) < props.stockingLeft.r) {
          this.stockingPulse[0] = 1.0;
          this._spawnMagicMotes(props.stockingLeft.x, props.stockingLeft.y, 16, 'gold');
          this.audio.playPropTap();
          this._showToast('Holiday stocking jingles softly');
          return;
        }

        if (Math.hypot(pt.x - props.stockingRight.x, pt.y - props.stockingRight.y) < props.stockingRight.r) {
          this.stockingPulse[1] = 1.0;
          this._spawnMagicMotes(props.stockingRight.x, props.stockingRight.y, 16, 'gold');
          this.audio.playPropTap();
          this._showToast('Holiday stocking jingles softly');
          return;
        }

        if (Math.hypot(pt.x - props.book.x, pt.y - props.book.y) < props.book.r) {
          this._spawnMagicMotes(props.book.x, props.book.y - 0.01, 22, 'gold');
          this.audio.playWindowChime();
          this._showToast('Storybook pages shimmer in the firelight');
          return;
        }

        if (Math.hypot(pt.x - props.armchair.x, pt.y - props.armchair.y) < props.armchair.r) {
          this.warmthBoost = 1.0;
          this._spawnMagicMotes(props.armchair.x - 0.03, props.armchair.y - 0.04, 14, 'gold');
          this.audio.playPropTap();
          this._showToast('Cozy hearth warmth radiates across the armchair');
        }
      });

      window.addEventListener('pointermove', (e) => {
        if (!this.pointer.down || !this.pointer.inFirebox) return;
        const pt = this.toScene(e.clientX, e.clientY);
        const dx = pt.x - this.pointer.prevX;
        const dy = pt.y - this.pointer.prevY;
        this.pointer.prevX = pt.x;
        this.pointer.prevY = pt.y;
        this.pointer.x = pt.x;
        this.pointer.y = pt.y;

        const speed = Math.hypot(dx, dy);
        if (speed > 0.0025) {
          this._nudgeLogsAt(pt.x, pt.y, dx * 6.5, dy * 6.5);
          if (Math.random() < 0.65) {
            this.tossSparks(pt.x, pt.y, clamp(speed * 18, 0.2, 0.85), dx * 4.5, dy * 4.5);
          }
        }
      });

      window.addEventListener('pointerup', () => {
        this.pointer.down = false;
        this.pointer.inFirebox = false;
      });
    }

    _nudgeLogsAt(nx, ny, ix, iy) {
      this.logs.forEach((log) => {
        const dist = Math.hypot(log.x - nx, log.y - ny);
        const influence = clamp(1 - dist / 0.16, 0.15, 1.0);
        log.vx += ix * influence * 0.9;
        log.vy += iy * influence * 0.9 - 0.04 * influence;
        log.vrot += (ix * 8 + rand(-0.6, 0.6)) * influence;
      });
    }

    _update(dt) {
      this.time += dt;
      this.gravity = lerp(this.gravity, this.targetGravity, Math.min(1, dt * 4.5));
      this.stirEnergy = Math.max(0, this.stirEnergy - dt * 0.72);
      this.warmthBoost = Math.max(0, this.warmthBoost - dt * 0.65);
      this.windowFlash = Math.max(0, this.windowFlash - dt * 1.4);
      this.stockingPulse[0] = Math.max(0, this.stockingPulse[0] - dt * 1.2);
      this.stockingPulse[1] = Math.max(0, this.stockingPulse[1] - dt * 1.2);

      this._updateLogs(dt);
      this._updateFlames(dt);
      this._updateEmbers(dt);
      this._updateSnow(dt);
      this._updateSteamAndMotes(dt);
    }

    _updateLogs(dt) {
      const fb = this.meta.firebox;
      const g = this.gravity;
      const orbitCenterX = fb.cx;
      const orbitCenterY = fb.y + fb.h * 0.50;

      // Blend factor for how strongly zero-g orbit engages (peaks at g = 0.0)
      const zeroGStrength = clamp(1 - Math.abs(g) / 0.32, 0, 1);
      // Lunar buoyant hover around g = 0.16
      const lunarHover = clamp(1 - Math.abs(g - 0.16) / 0.28, 0, 1);

      this.logs.forEach((log, idx) => {
        if (g >= 0.45) {
          // Classic gravity: settle back smoothly into the hearth grate
          const pull = 8.5 * g;
          log.vx += (log.homeX - log.x) * pull * dt;
          log.vy += (log.homeY - log.y) * (pull * 1.35) * dt;
          log.vrot += (log.homeRot - log.rot) * 6.0 * dt;
          log.vx *= Math.pow(0.08, dt);
          log.vy *= Math.pow(0.06, dt);
          log.vrot *= Math.pow(0.06, dt);
        } else if (g >= -0.08) {
          // Lunar & Weightless orbital float
          const ang = this.time * log.orbitSpeed + log.orbitPhase;
          const lift = lerp(0.036, 0.0, zeroGStrength);
          const targetX = orbitCenterX + Math.cos(ang) * log.orbitRx * (0.45 + 0.65 * zeroGStrength);
          const targetY =
            orbitCenterY +
            lift +
            Math.sin(ang * 1.15) * log.orbitRy * (0.4 + 0.72 * zeroGStrength) +
            Math.sin(this.time * 1.4 + idx) * 0.012 * lunarHover;

          log.vx += (targetX - log.x) * (2.6 + zeroGStrength * 1.4) * dt;
          log.vy += (targetY - log.y) * (2.8 + zeroGStrength * 1.4) * dt;

          const targetRot = Math.sin(ang * 0.8 + idx) * (0.28 + 0.45 * zeroGStrength);
          log.vrot += (targetRot - log.rot) * 2.2 * dt;

          log.vx *= Math.pow(0.24, dt);
          log.vy *= Math.pow(0.24, dt);
          log.vrot *= Math.pow(0.25, dt);
        } else {
          // Reverse gravity (-0.3g): buoyant rise toward upper firebox arch with playful swirl
          const ang = this.time * (log.orbitSpeed * 1.35) + log.orbitPhase;
          const targetX = orbitCenterX + Math.cos(ang) * (log.orbitRx * 0.85);
          const targetY = fb.y + 0.095 + idx * 0.026 + Math.sin(ang * 1.5) * 0.018;
          log.vx += (targetX - log.x) * 3.1 * dt;
          log.vy += (targetY - log.y) * 3.4 * dt;
          log.vrot += (Math.sin(ang) * 0.48 - log.rot) * 2.4 * dt;
          log.vx *= Math.pow(0.22, dt);
          log.vy *= Math.pow(0.22, dt);
          log.vrot *= Math.pow(0.22, dt);
        }

        log.x += log.vx * dt;
        log.y += log.vy * dt;
        log.rot += log.vrot * dt;

        // Soft containment inside the stone firebox arch
        const minX = fb.x + 0.052;
        const maxX = fb.x + fb.w - 0.052;
        const minY = fb.y + 0.084;
        const maxY = fb.bottom - 0.028;

        if (log.x < minX) {
          log.x = minX;
          log.vx = Math.abs(log.vx) * 0.45;
        } else if (log.x > maxX) {
          log.x = maxX;
          log.vx = -Math.abs(log.vx) * 0.45;
        }
        if (log.y < minY) {
          log.y = minY;
          log.vy = Math.abs(log.vy) * 0.45;
        } else if (log.y > maxY) {
          log.y = maxY;
          log.vy = -Math.abs(log.vy) * 0.35;
        }
      });
    }

    _updateFlames(dt) {
      const fb = this.meta.firebox;
      const g = this.gravity;
      const zeroG = clamp(1 - Math.abs(g) / 0.28, 0, 1);

      for (let i = 0; i < this.flames.length; i++) {
        const f = this.flames[i];
        f.age += dt;
        if (f.age >= f.life) {
          this.flames[i] = this._spawnFlame(false);
          continue;
        }

        const swirl = Math.sin(this.time * 5.2 + f.seed + f.y * 28) * (0.018 + this.stirEnergy * 0.03);
        const riseFactor = g < -0.05 ? 1.45 : lerp(1.0, 0.35, zeroG);

        if (zeroG > 0.35) {
          // In weightless mode, flames curl softly around the firebox center like a floating ember nebula
          const dx = fb.cx - f.x;
          const dy = (fb.y + fb.h * 0.52) - f.y;
          f.vx += (dx * 1.4 - dy * 0.9) * zeroG * dt;
          f.vy += (dy * 1.2 + dx * 0.9) * zeroG * dt;
        }

        f.x += (f.vx + swirl) * dt;
        f.y += f.vy * riseFactor * dt;

        // Gentle inward chimney draft near top
        f.vx += (fb.cx - f.x) * 0.9 * dt;
      }
    }

    _updateEmbers(dt) {
      const fb = this.meta.firebox;
      const g = this.gravity;
      const zeroG = clamp(1 - Math.abs(g) / 0.30, 0, 1);
      const cx = fb.cx;
      const cy = fb.y + fb.h * 0.50;

      for (let i = this.embers.length - 1; i >= 0; i--) {
        const e = this.embers[i];
        e.age += dt;
        if (e.age >= e.life) {
          if (this.embers.length > 76) {
            this.embers.splice(i, 1);
          } else {
            this.embers[i] = this._spawnEmber(false);
          }
          continue;
        }

        e.px = e.x;
        e.py = e.y;

        if (zeroG > 0.25) {
          // Orbit around the floating logs
          e.orbitAngle += (1.1 + this.stirEnergy * 1.4) * e.orbitDir * dt;
          const tx = cx + Math.cos(e.orbitAngle) * e.orbitRadius;
          const ty = cy + Math.sin(e.orbitAngle * 1.15) * (e.orbitRadius * 1.18);
          e.vx += (tx - e.x) * (3.6 * zeroG) * dt;
          e.vy += (ty - e.y) * (3.6 * zeroG) * dt;
          e.vx *= Math.pow(0.32, dt);
          e.vy *= Math.pow(0.32, dt);
        } else {
          const turbulence = Math.sin(this.time * 4.5 + e.flickerPhase + e.y * 40) * 0.045;
          const buoyancy = g < 0 ? -0.18 : lerp(-0.085, -0.032, clamp(1 - g, 0, 1));
          e.vx += turbulence * dt;
          e.vy += buoyancy * dt;
          e.vx *= Math.pow(0.55, dt);
        }

        e.x += e.vx * dt;
        e.y += e.vy * dt;

        // Keep embers roughly inside firebox
        if (e.x < fb.x - 0.02 || e.x > fb.x + fb.w + 0.02 || e.y < fb.y - 0.03 || e.y > fb.bottom + 0.03) {
          this.embers[i] = this._spawnEmber(false);
        }
      }
    }

    _updateSnow(dt) {
      const win = this.meta.window;
      const g = this.gravity;
      const stormMult = this.blizzard ? 2.6 : 1.0;
      const windX = this.blizzard ? -0.095 : (g < 0 ? 0.012 : -0.010);

      for (const s of this.snow) {
        // Vertical snow direction directly mirrors the gravity dial!
        let vy;
        if (Math.abs(g) < 0.03) {
          vy = Math.sin(this.time * 1.2 + s.driftPhase) * 0.008;
        } else {
          vy = s.speed * g * (g < 0 ? 2.2 : 1.0) * stormMult;
        }
        const vx = windX * (0.7 + s.speed * 8) + Math.sin(this.time * 1.6 + s.driftPhase) * s.driftAmp;

        s.x += vx * dt;
        s.y += vy * dt;

        const pad = 0.015;
        if (s.y > win.y + win.h + pad) {
          s.y = win.y - pad;
          s.x = rand(win.x - pad, win.x + win.w + pad);
        } else if (s.y < win.y - pad) {
          s.y = win.y + win.h + pad;
          s.x = rand(win.x - pad, win.x + win.w + pad);
        }
        if (s.x < win.x - pad) {
          s.x = win.x + win.w + pad;
        } else if (s.x > win.x + win.w + pad) {
          s.x = win.x - pad;
        }
      }
    }

    _updateSteamAndMotes(dt) {
      for (let i = this.steam.length - 1; i >= 0; i--) {
        const st = this.steam[i];
        st.age += dt;
        if (st.age >= st.life) {
          if (this.steam.length > 16) {
            this.steam.splice(i, 1);
          } else {
            this.steam[i] = this._spawnSteam(false);
          }
          continue;
        }
        st.x += (st.vx + Math.sin(this.time * 2.1 + st.phase) * 0.006) * dt;
        st.y += st.vy * dt;
        st.r += 0.004 * dt;
      }

      for (const c of this.candles) {
        if (c.smokeTimer > 0) c.smokeTimer = Math.max(0, c.smokeTimer - dt);
      }

      for (let i = this.magicMotes.length - 1; i >= 0; i--) {
        const m = this.magicMotes[i];
        m.age += dt;
        if (m.age >= m.life) {
          this.magicMotes.splice(i, 1);
          continue;
        }
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        m.vx *= Math.pow(0.4, dt);
      }
    }

    _render() {
      const ctx = this.ctx;
      ctx.save();
      ctx.scale(this.dpr, this.dpr);

      // Fill background
      ctx.fillStyle = '#090604';
      ctx.fillRect(0, 0, this.viewW, this.viewH);

      // Compute living fire flicker intensity
      const fireFlicker =
        0.88 +
        0.09 * Math.sin(this.time * 7.3) +
        0.06 * Math.sin(this.time * 13.7 + 1.2) +
        0.04 * Math.cos(this.time * 21.1) +
        this.stirEnergy * 0.24 +
        this.warmthBoost * 0.18;

      // Layer 1: Outside snowy winter sky behind window cutout
      this._renderWindowExterior(ctx);

      // Layer 2: Firebox interior masonry, glowing coals, floating logs & live flames
      this._renderFireboxInterior(ctx, fireFlicker);

      // Layer 3: Cabin foreground artwork with transparent cutouts
      if (this.assetsReady && this.images.scene) {
        const r = this.sceneRect;
        ctx.drawImage(this.images.scene, r.x, r.y, r.w, r.h);
      }

      // Layer 4: Warm dynamic hearth light wash & interactive cabin overlays
      this._renderForegroundGlowAndProps(ctx, fireFlicker);

      ctx.restore();
    }

    _renderWindowExterior(ctx) {
      const win = this.meta.window;
      const wx = this.toScreenX(win.x - 0.008);
      const wy = this.toScreenY(win.y - 0.008);
      const ww = (win.w + 0.016) * this.sceneRect.w;
      const wh = (win.h + 0.016) * this.sceneRect.h;

      ctx.save();
      ctx.beginPath();
      ctx.rect(wx, wy, ww, wh);
      ctx.clip();

      // Deep winter night sky gradient
      const sky = ctx.createLinearGradient(wx, wy, wx, wy + wh);
      if (this.gravity < -0.05) {
        sky.addColorStop(0, '#07142b');
        sky.addColorStop(0.55, '#12294d');
        sky.addColorStop(1, '#1e3a5f');
      } else {
        sky.addColorStop(0, '#050b18');
        sky.addColorStop(0.6, '#0d1a31');
        sky.addColorStop(1, '#172844');
      }
      ctx.fillStyle = sky;
      ctx.fillRect(wx, wy, ww, wh);

      // Soft moonlight glow upper-right
      const moonX = wx + ww * 0.78;
      const moonY = wy + wh * 0.18;
      const moonGlow = ctx.createRadialGradient(moonX, moonY, ww * 0.02, moonX, moonY, ww * 0.65);
      moonGlow.addColorStop(0, 'rgba(188, 218, 255, 0.24)');
      moonGlow.addColorStop(0.5, 'rgba(110, 155, 225, 0.08)');
      moonGlow.addColorStop(1, 'rgba(10, 20, 40, 0)');
      ctx.fillStyle = moonGlow;
      ctx.fillRect(wx, wy, ww, wh);

      // Subtle aurora shimmer when weightless or reverse gravity
      if (this.gravity < 0.22) {
        const auroraAlpha = clamp((0.22 - this.gravity) / 0.52, 0, 1) * 0.22;
        const auroraY = wy + wh * (0.28 + 0.05 * Math.sin(this.time * 0.5));
        const ag = ctx.createLinearGradient(wx, auroraY - wh * 0.2, wx + ww, auroraY + wh * 0.2);
        ag.addColorStop(0, `rgba(60, 220, 190, 0)`);
        ag.addColorStop(0.45, `rgba(88, 225, 200, ${auroraAlpha})`);
        ag.addColorStop(0.75, `rgba(125, 150, 255, ${auroraAlpha * 0.85})`);
        ag.addColorStop(1, `rgba(90, 130, 255, 0)`);
        ctx.fillStyle = ag;
        ctx.fillRect(wx, wy, ww, wh * 0.65);
      }

      // Distant twinkling winter stars
      for (let i = 0; i < 18; i++) {
        const sx = wx + (((i * 73.13) % 100) / 100) * ww;
        const sy = wy + (((i * 39.71) % 58) / 100) * wh;
        const tw = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(this.time * (1.2 + (i % 4) * 0.5) + i));
        ctx.fillStyle = `rgba(225, 240, 255, ${tw})`;
        ctx.beginPath();
        ctx.arc(sx, sy, 1.1 + (i % 2) * 0.6, 0, Math.PI * 2);
        ctx.fill();
      }

      // Silhouetted snowy pine treeline along bottom of window
      ctx.fillStyle = '#091426';
      const baseLine = wy + wh * 0.96;
      const sway = Math.sin(this.time * (this.blizzard ? 2.6 : 0.7)) * (this.blizzard ? 5 : 1.5);
      for (let i = 0; i < 7; i++) {
        const tx = wx + (i / 6) * ww;
        const th = wh * (0.24 + ((i * 19) % 13) * 0.016);
        const tw = ww * 0.14;
        ctx.beginPath();
        ctx.moveTo(tx + sway, baseLine - th);
        ctx.lineTo(tx - tw, baseLine + 10);
        ctx.lineTo(tx + tw, baseLine + 10);
        ctx.closePath();
        ctx.fill();
      }

      // Falling / floating / rising snowflakes
      for (const s of this.snow) {
        const px = this.toScreenX(s.x);
        const py = this.toScreenY(s.y);
        const radius = Math.max(0.9, s.r * this.sceneRect.w);
        const grad = ctx.createRadialGradient(px, py, 0, px, py, radius * 1.6);
        grad.addColorStop(0, `rgba(242, 249, 255, ${s.alpha})`);
        grad.addColorStop(0.55, `rgba(210, 232, 255, ${s.alpha * 0.55})`);
        grad.addColorStop(1, 'rgba(210, 232, 255, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(px, py, radius * 1.6, 0, Math.PI * 2);
        ctx.fill();
      }

      // Subtle frost shimmer when clicking window
      if (this.windowFlash > 0.01) {
        ctx.fillStyle = `rgba(180, 225, 255, ${this.windowFlash * 0.22})`;
        ctx.fillRect(wx, wy, ww, wh);
      }

      ctx.restore();
    }

    _renderFireboxInterior(ctx, fireFlicker) {
      const fb = this.meta.firebox;
      const fx = this.toScreenX(fb.x - 0.012);
      const fy = this.toScreenY(fb.y - 0.012);
      const fw = (fb.w + 0.024) * this.sceneRect.w;
      const fh = (fb.h + 0.024) * this.sceneRect.h;

      ctx.save();
      ctx.beginPath();
      ctx.rect(fx, fy, fw, fh);
      ctx.clip();

      // 1. Dark soot-warmed brick back wall lit dynamically from below
      ctx.fillStyle = '#120804';
      ctx.fillRect(fx, fy, fw, fh);

      const glowCx = this.toScreenX(fb.cx);
      const glowCy = this.toScreenY(fb.bottom - 0.075);
      const backGlow = ctx.createRadialGradient(glowCx, glowCy, fw * 0.05, glowCx, glowCy - fh * 0.14, fh * 0.92);
      backGlow.addColorStop(0, `rgba(255, 132, 34, ${0.72 * fireFlicker})`);
      backGlow.addColorStop(0.38, `rgba(195, 58, 12, ${0.46 * fireFlicker})`);
      backGlow.addColorStop(0.75, `rgba(74, 18, 6, ${0.32 * fireFlicker})`);
      backGlow.addColorStop(1, 'rgba(16, 6, 3, 0.0)');
      ctx.fillStyle = backGlow;
      ctx.fillRect(fx, fy, fw, fh);

      // Subtle brick course texture on the back hearth wall
      ctx.strokeStyle = 'rgba(255, 140, 50, 0.06)';
      ctx.lineWidth = 1;
      const rows = 9;
      const rowH = fh / rows;
      for (let r = 0; r < rows; r++) {
        const y = fy + r * rowH;
        ctx.beginPath();
        ctx.moveTo(fx, y);
        ctx.lineTo(fx + fw, y);
        ctx.stroke();
        const offset = (r % 2) * (fw / 10);
        for (let c = 0; c < 6; c++) {
          const x = fx + offset + c * (fw / 5);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + rowH);
          ctx.stroke();
        }
      }

      // 2. Glowing hot coal bed along firebox floor
      const coalY = this.toScreenY(fb.bottom - 0.015);
      const coalGrad = ctx.createRadialGradient(glowCx, coalY, fw * 0.04, glowCx, coalY, fw * 0.56);
      coalGrad.addColorStop(0, `rgba(255, 226, 120, ${0.95 * fireFlicker})`);
      coalGrad.addColorStop(0.32, `rgba(255, 118, 22, ${0.82 * fireFlicker})`);
      coalGrad.addColorStop(0.72, `rgba(145, 28, 6, ${0.55 * fireFlicker})`);
      coalGrad.addColorStop(1, 'rgba(30, 8, 2, 0)');
      ctx.fillStyle = coalGrad;
      ctx.beginPath();
      ctx.ellipse(glowCx, coalY, fw * 0.54, fh * 0.16, 0, 0, Math.PI * 2);
      ctx.fill();

      // 3. Back layer of warm flames (behind the floating logs)
      this._renderFlames(ctx, true, fireFlicker);

      // 4. Physics-driven WebP firewood logs
      if (this.assetsReady && this.images.logs.length > 0) {
        const sortedLogs = [...this.logs].sort((a, b) => a.depth - b.depth);
        for (const log of sortedLogs) {
          const sprite = this.images.logs[log.spriteIdx % this.images.logs.length];
          if (!sprite) continue;
          const lx = this.toScreenX(log.x);
          const ly = this.toScreenY(log.y);
          const drawW = log.scale * this.sceneRect.w;
          const drawH = drawW * (sprite.height / sprite.width);

          ctx.save();
          ctx.translate(lx, ly);
          ctx.rotate(log.rot);

          // Soft under-glow halo around floating log
          const halo = ctx.createRadialGradient(0, drawH * 0.14, drawW * 0.05, 0, drawH * 0.14, drawW * 0.56);
          halo.addColorStop(0, `rgba(255, 148, 40, ${0.42 * fireFlicker})`);
          halo.addColorStop(1, 'rgba(255, 80, 10, 0)');
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.ellipse(0, drawH * 0.12, drawW * 0.55, drawH * 0.55, 0, 0, Math.PI * 2);
          ctx.fill();

          ctx.globalCompositeOperation = 'source-over';
          ctx.drawImage(sprite, -drawW / 2, -drawH / 2, drawW, drawH);
          ctx.restore();
        }
      }

      // 5. Front layer of bright flames licking over the logs
      this._renderFlames(ctx, false, fireFlicker);

      // 6. Glowing sparks & orbiting embers
      this._renderEmbers(ctx);

      ctx.restore();
    }

    _renderFlames(ctx, backPass, fireFlicker) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      for (const f of this.flames) {
        if (backPass && f.core) continue;
        if (!backPass && !f.core) continue;

        const t = f.age / f.life;
        const fade = Math.sin(t * Math.PI);
        const radius = f.size * this.sceneRect.w * (1.18 - t * 0.55) * (0.92 + this.stirEnergy * 0.18);
        const px = this.toScreenX(f.x);
        const py = this.toScreenY(f.y);
        const stretchY = this.gravity < 0.08 && this.gravity > -0.08 ? 1.15 : 1.62;

        ctx.save();
        ctx.translate(px, py);
        ctx.scale(1, stretchY);

        const grad = ctx.createRadialGradient(0, 0, radius * 0.06, 0, 0, radius);
        if (f.core) {
          grad.addColorStop(0, `rgba(255, 250, 215, ${0.72 * fade * fireFlicker})`);
          grad.addColorStop(0.35, `rgba(255, 196, 72, ${0.52 * fade * fireFlicker})`);
          grad.addColorStop(0.72, `rgba(255, 102, 18, ${0.24 * fade})`);
          grad.addColorStop(1, 'rgba(220, 42, 4, 0)');
        } else {
          grad.addColorStop(0, `rgba(255, 178, 54, ${0.56 * fade * fireFlicker})`);
          grad.addColorStop(0.45, `rgba(244, 88, 16, ${0.38 * fade})`);
          grad.addColorStop(0.82, `rgba(165, 28, 6, ${0.14 * fade})`);
          grad.addColorStop(1, 'rgba(90, 12, 2, 0)');
        }

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.restore();
    }

    _renderEmbers(ctx) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      for (const e of this.embers) {
        const t = e.age / e.life;
        const flicker = 0.55 + 0.45 * Math.sin(this.time * 18 + e.flickerPhase);
        const alpha = Math.sin(t * Math.PI) * flicker;
        if (alpha <= 0.03) continue;

        const x1 = this.toScreenX(e.px);
        const y1 = this.toScreenY(e.py);
        const x2 = this.toScreenX(e.x);
        const y2 = this.toScreenY(e.y);
        const r = Math.max(1.1, e.r * this.sceneRect.w);

        // Ember streak tail
        ctx.strokeStyle = `rgba(255, 152, 44, ${alpha * 0.65})`;
        ctx.lineWidth = r * 1.25;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        // Bright ember core
        const g = ctx.createRadialGradient(x2, y2, 0, x2, y2, r * 2.8);
        g.addColorStop(0, `rgba(255, 245, 190, ${alpha})`);
        g.addColorStop(0.45, `rgba(255, 148, 38, ${alpha * 0.72})`);
        g.addColorStop(1, 'rgba(255, 80, 10, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x2, y2, r * 2.8, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    _renderForegroundGlowAndProps(ctx, fireFlicker) {
      const fb = this.meta.firebox;
      const glowCx = this.toScreenX(fb.cx);
      const glowCy = this.toScreenY(fb.bottom - 0.08);

      // 1. Dynamic warm hearth radiance spilling out into the cabin room
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const roomR = this.sceneRect.w * 0.52;
      const roomGlow = ctx.createRadialGradient(glowCx, glowCy, this.sceneRect.w * 0.04, glowCx, glowCy, roomR);
      roomGlow.addColorStop(0, `rgba(255, 150, 48, ${0.22 * fireFlicker})`);
      roomGlow.addColorStop(0.35, `rgba(235, 104, 24, ${0.11 * fireFlicker})`);
      roomGlow.addColorStop(0.72, `rgba(155, 58, 12, ${0.045 * fireFlicker})`);
      roomGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = roomGlow;
      ctx.fillRect(0, 0, this.viewW, this.viewH);
      ctx.restore();

      // 2. Animated flickering candle flames on mantel
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const c of this.candles) {
        const cx = this.toScreenX(c.x);
        const cy = this.toScreenY(c.y);
        if (c.lit) {
          const fl = 0.85 + 0.15 * Math.sin(this.time * 11 + c.phase) + 0.08 * Math.cos(this.time * 19 + c.phase);
          const swayX = Math.sin(this.time * 6.5 + c.phase) * 1.4;
          const haloR = this.sceneRect.w * 0.046 * fl;

          // Warm golden ambient halo
          const halo = ctx.createRadialGradient(cx + swayX, cy - 4, 1, cx + swayX, cy - 4, haloR);
          halo.addColorStop(0, `rgba(255, 220, 120, ${0.42 * fl})`);
          halo.addColorStop(0.45, `rgba(255, 145, 42, ${0.16 * fl})`);
          halo.addColorStop(1, 'rgba(255, 110, 20, 0)');
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(cx + swayX, cy - 4, haloR, 0, Math.PI * 2);
          ctx.fill();

          // Crisp teardrop flame
          const fh = this.sceneRect.h * 0.025 * fl;
          const fw = fh * 0.42;
          ctx.beginPath();
          ctx.moveTo(cx, cy + 2);
          ctx.quadraticCurveTo(cx - fw, cy - fh * 0.35, cx + swayX, cy - fh);
          ctx.quadraticCurveTo(cx + fw, cy - fh * 0.35, cx, cy + 2);
          const fg = ctx.createLinearGradient(cx, cy + 2, cx, cy - fh);
          fg.addColorStop(0, 'rgba(255, 140, 32, 0.92)');
          fg.addColorStop(0.55, 'rgba(255, 232, 130, 0.96)');
          fg.addColorStop(1, 'rgba(255, 255, 240, 0.98)');
          ctx.fillStyle = fg;
          ctx.fill();
        } else if (c.smokeTimer > 0) {
          // Soft curling extinguished candle smoke
          ctx.globalCompositeOperation = 'source-over';
          const alpha = clamp(c.smokeTimer / 1.6, 0, 1) * 0.35;
          ctx.strokeStyle = `rgba(215, 215, 225, ${alpha})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          const progress = 1.6 - c.smokeTimer;
          ctx.bezierCurveTo(
            cx + Math.sin(this.time * 4) * 8,
            cy - 14 - progress * 14,
            cx - Math.sin(this.time * 3) * 10,
            cy - 28 - progress * 22,
            cx + 6,
            cy - 44 - progress * 28
          );
          ctx.stroke();
          ctx.globalCompositeOperation = 'lighter';
        }
      }
      ctx.restore();

      // 3. Cozy ceramic mug steam wisps
      ctx.save();
      for (const st of this.steam) {
        const t = st.age / st.life;
        const a = Math.sin(t * Math.PI) * st.alpha;
        if (a <= 0.01) continue;
        const px = this.toScreenX(st.x);
        const py = this.toScreenY(st.y);
        const rad = st.r * this.sceneRect.w;
        const grad = ctx.createRadialGradient(px, py, 0, px, py, rad);
        grad.addColorStop(0, `rgba(255, 244, 228, ${a})`);
        grad.addColorStop(1, 'rgba(255, 244, 228, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 4. Interactive magic motes (book, stockings, armchair)
      if (this.magicMotes.length > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const m of this.magicMotes) {
          const t = m.age / m.life;
          const a = Math.sin(t * Math.PI);
          const px = this.toScreenX(m.x);
          const py = this.toScreenY(m.y);
          const rad = Math.max(1.5, m.r * this.sceneRect.w * 2.4);
          const grad = ctx.createRadialGradient(px, py, 0, px, py, rad);
          if (m.hue === 'silver') {
            grad.addColorStop(0, `rgba(230, 240, 255, ${a})`);
            grad.addColorStop(1, 'rgba(180, 200, 230, 0)');
          } else {
            grad.addColorStop(0, `rgba(255, 242, 185, ${a})`);
            grad.addColorStop(0.5, `rgba(255, 175, 65, ${a * 0.65})`);
            grad.addColorStop(1, 'rgba(255, 120, 20, 0)');
          }
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(px, py, rad, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // 5. Subtle warm vignette around screen edges
      const vig = ctx.createRadialGradient(
        this.viewW * 0.48,
        this.viewH * 0.55,
        Math.min(this.viewW, this.viewH) * 0.34,
        this.viewW * 0.5,
        this.viewH * 0.5,
        Math.max(this.viewW, this.viewH) * 0.78
      );
      vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
      vig.addColorStop(1, 'rgba(6, 3, 2, 0.44)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, this.viewW, this.viewH);
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    const app = new GravityHearthEngine();
    app.start();
  });
})();
