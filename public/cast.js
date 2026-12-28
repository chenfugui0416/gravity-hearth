(() => {
  'use strict';

  const CAST_NAMESPACE = 'urn:x-cast:com.antigravity.gravityhearth';
  const STORAGE_KEY = 'gravity_hearth_cast_app_id';

  class HearthCastController {
    constructor(hooks) {
      this.hooks = hooks;
      this.castAppId = '';
      this.castReady = false;
      this.connected = false;
      this.session = null;
      this.wakeLock = null;
    }

    async init() {
      const urlParams = new URLSearchParams(window.location.search);
      const paramId = (urlParams.get('castAppId') || '').trim();
      const storedId = (localStorage.getItem(STORAGE_KEY) || '').trim();

      let serverId = '';
      try {
        const res = await fetch('./api/config', { cache: 'no-store' });
        if (res.ok) {
          const cfg = await res.json();
          serverId = (cfg.castAppId || '').trim();
        }
      } catch {
        // Offline or static hosting fallback
      }

      this.castAppId = paramId || serverId || storedId;
      if (this.castAppId) {
        this._loadCastSenderSdk();
      }
      this._bindWakeLockRecovery();
      return this.castAppId;
    }

    setCastAppId(appId) {
      const clean = (appId || '').trim().toUpperCase();
      this.castAppId = clean;
      if (clean) {
        localStorage.setItem(STORAGE_KEY, clean);
        this._loadCastSenderSdk();
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
      return this.castAppId;
    }

    _loadCastSenderSdk() {
      if (!this.castAppId) return;
      if (window.cast && window.cast.framework) {
        this._initCastContext();
        return;
      }

      window.__onGCastApiAvailable = (isAvailable) => {
        if (isAvailable) {
          this._initCastContext();
        }
      };

      if (!document.getElementById('gcast-sender-sdk')) {
        const script = document.createElement('script');
        script.id = 'gcast-sender-sdk';
        script.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
        script.async = true;
        document.head.appendChild(script);
      }
    }

    _initCastContext() {
      if (!window.cast || !window.cast.framework || !this.castAppId) return;
      try {
        const context = window.cast.framework.CastContext.getInstance();
        context.setOptions({
          receiverApplicationId: this.castAppId,
          autoJoinPolicy: window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED
        });

        context.addEventListener(
          window.cast.framework.CastContextEventType.SESSION_STATE_CHANGED,
          (event) => {
            const state = event.sessionState;
            const SessionState = window.cast.framework.SessionState;
            if (state === SessionState.SESSION_STARTED || state === SessionState.SESSION_RESUMED) {
              this.session = context.getCurrentSession();
              this.connected = true;
              this.hooks.onConnectionChange?.(true, this.session?.getCastDevice()?.friendlyName || 'TV');
              this.sendStateSync();
            } else if (state === SessionState.SESSION_ENDED) {
              this.session = null;
              this.connected = false;
              this.hooks.onConnectionChange?.(false, '');
            }
          }
        );

        this.castReady = true;
      } catch (err) {
        console.warn('Google Cast init note:', err);
      }
    }

    async requestSession() {
      if (!this.castAppId || !this.castReady || !window.cast?.framework) {
        return { ok: false, reason: 'no_app_id' };
      }
      try {
        const context = window.cast.framework.CastContext.getInstance();
        await context.requestSession();
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: err?.message || 'cancelled' };
      }
    }

    disconnect() {
      if (this.session) {
        try {
          this.session.endSession(true);
        } catch {
          // ignore
        }
      }
      this.connected = false;
      this.session = null;
      this.hooks.onConnectionChange?.(false, '');
    }

    sendCommand(type, payload = {}) {
      if (!this.connected || !this.session) return false;
      try {
        this.session.sendMessage(CAST_NAMESPACE, { type, ...payload });
        return true;
      } catch {
        return false;
      }
    }

    sendStateSync() {
      const snapshot = this.hooks.getStateSnapshot?.();
      if (snapshot) {
        this.sendCommand('sync', snapshot);
      }
    }

    async requestWakeLock() {
      if (!('wakeLock' in navigator)) return false;
      try {
        if (this.wakeLock) return true;
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => {
          this.wakeLock = null;
        });
        return true;
      } catch {
        return false;
      }
    }

    async releaseWakeLock() {
      if (this.wakeLock) {
        try {
          await this.wakeLock.release();
        } catch {
          // ignore
        }
        this.wakeLock = null;
      }
    }

    _bindWakeLockRecovery() {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.hooks.shouldKeepAwake?.()) {
          this.requestWakeLock();
        }
      });
    }
  }

  window.HearthCastController = HearthCastController;
  window.GRAVITY_HEARTH_CAST_NAMESPACE = CAST_NAMESPACE;
})();
