/* v617 Everyday Adventures phone notifications (Klaus).
   Closed-app push = Web Push: this client subscribes and stores the
   subscription in Supabase (push-notifications.sql); a Supabase Edge
   Function + hourly cron (push-setup/) reads the live archive and
   sends at 10:00/16:00 incomplete, 00:00/02:00 claim warnings, in
   the device timezone. Without that server setup only the in-app /
   app-open local reminders below can fire — a closed PWA cannot wake
   itself (no periodic background sync on iOS).
   Sound: phone push sound is controlled by the OS notification
   settings (silent:false is requested). In-app/test sound is a
   generated WebAudio chime, toggleable, no external asset. */
(function () {
  'use strict';
  const ENABLED_KEY = 'destroyers-notifications-enabled';
  const SOUND_KEY = 'destroyers-notifications-sound';
  const UI_SOUND_KEY = 'destroyers-ui-sounds'; // v618 XP/level-up, default on
  const SENT_KEY = 'destroyers-notifications-local-sent';
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
    remove(k) { try { localStorage.removeItem(k); } catch {} }
  };
  const enabled = () => store.get(ENABLED_KEY) === '1';
  const soundOn = () => store.get(SOUND_KEY) !== '0';
  const uiSoundsOn = () => store.get(UI_SOUND_KEY) !== '0';
  const supported = () => 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function playChime() {
    if (!soundOn()) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = playChime.ctx || (playChime.ctx = new Ctx());
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const t = ctx.currentTime;
      [[880, 0], [1318.5, 0.14]].forEach(([freq, delay]) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'sine'; osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t + delay);
        gain.gain.exponentialRampToValueAtTime(0.22, t + delay + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.45);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t + delay); osc.stop(t + delay + 0.5);
      });
    } catch {}
  }

  /* v618 UI sounds (Klaus): soft XP chime + deep level-up boom,
     generated WebAudio, no asset. Separate toggle from notification
     sound, default on. XP gains are interaction-driven, so the
     AudioContext is allowed to start; resume() covers iOS. */
  function audioCtx() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    const ctx = playChime.ctx || (playChime.ctx = new Ctx());
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    return ctx;
  }
  /* v625 iOS unlock: XP popup fires after async save, outside the
     tap gesture, so iOS kept the context suspended and mobile was
     silent while PC played. Unlock on every real gesture: create +
     resume + play a silent buffer inside the gesture handler. */
  function unlockAudio() {
    try {
      const ctx = audioCtx(); if (!ctx) return;
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination); src.start(0);
    } catch {}
  }
  ['pointerdown', 'touchend', 'click', 'keydown'].forEach(ev =>
    document.addEventListener(ev, unlockAudio, { capture: true, passive: true }));
  function tone(ctx, { type = 'sine', from, to, delay = 0, peak = 0.1, decay = 0.4 }) {
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t + decay);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t); osc.stop(t + decay + 0.05);
  }
  let lastXpChimeAt = 0;
  function playXpChime() {
    if (!uiSoundsOn()) return;
    const now = Date.now();
    if (now - lastXpChimeAt < 1200) return; // rapid gains combine, no spam
    lastXpChimeAt = now;
    try {
      const ctx = audioCtx(); if (!ctx) return;
      const play = () => {
        tone(ctx, { from: 1046.5, peak: 0.18, decay: 0.35 });
        tone(ctx, { from: 1568, delay: 0.09, peak: 0.13, decay: 0.45 });
      };
      if (ctx.state === 'running') play();
      else ctx.resume().then(play).catch(() => {});
    } catch {}
  }
  function playLevelUpBoom() {
    if (!uiSoundsOn()) return;
    try {
      const ctx = audioCtx(); if (!ctx) return;
      // Deep destroyer boom: sub pitch-drop + low body + faint bell.
      tone(ctx, { from: 82, to: 36, peak: 0.5, decay: 1.4 });
      tone(ctx, { type: 'triangle', from: 164, to: 73, peak: 0.18, decay: 1.0 });
      tone(ctx, { from: 392, delay: 0.05, peak: 0.06, decay: 1.1 });
      tone(ctx, { from: 587.3, delay: 0.16, peak: 0.045, decay: 1.2 });
      if (navigator.vibrate) navigator.vibrate([80, 40, 140]);
    } catch {}
  }

  function urlBase64ToUint8Array(base64) {
    const padding = '='.repeat((4 - base64.length % 4) % 4);
    const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  }
  async function registration() {
    if (!('serviceWorker' in navigator)) return null;
    return navigator.serviceWorker.ready.catch(() => null);
  }
  async function saveSubscription(sub) {
    const json = sub.toJSON();
    await window.archiveOnline.restRequest('push_subscriptions?on_conflict=endpoint', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: [{
        user_id: window.archiveOnline.userId,
        endpoint: json.endpoint,
        p256dh: json.keys?.p256dh || '',
        auth: json.keys?.auth || '',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata',
        enabled: true,
        updated_at: new Date().toISOString()
      }]
    });
  }
  async function enable() {
    if (!supported()) throw new Error(isIOS() && !isStandalone()
      ? 'On iPhone, add Destroyer’s Domain to the Home Screen first, open it from there, then enable notifications.'
      : 'This browser does not support phone push notifications.');
    if (!window.archiveOnline?.signedIn) throw new Error('Sign in online first, then enable notifications.');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Notification permission was not allowed. Allow it in your phone/browser settings, then try again.');
    const reg = await registration();
    if (!reg) throw new Error('App service worker is not ready yet. Reopen the app and try again.');
    const key = window.ARCHIVE_ONLINE_CONFIG?.vapidPublicKey;
    if (!key) throw new Error('Push key is missing from online-config.js.');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) });
    await saveSubscription(sub);
    store.set(ENABLED_KEY, '1');
    return sub;
  }
  async function disable() {
    store.remove(ENABLED_KEY);
    const reg = await registration();
    const sub = reg && await reg.pushManager.getSubscription().catch(() => null);
    if (sub) {
      if (window.archiveOnline?.signedIn) {
        await window.archiveOnline.restRequest('push_subscriptions?endpoint=eq.' + encodeURIComponent(sub.endpoint), { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => {});
      }
      await sub.unsubscribe().catch(() => {});
    }
  }
  async function showLocal(title, body, tag) {
    const reg = await registration();
    const options = { body, tag, icon: './icon-192.png', badge: './icon-192.png', silent: false, vibrate: [120, 60, 120], data: { url: './#home' } };
    if (reg) await reg.showNotification(title, options);
    else new Notification(title, options);
    playChime();
  }
  async function test() {
    if (!('Notification' in window)) throw new Error('Notifications are not supported here.');
    if (Notification.permission !== 'granted') {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('Notification permission was not allowed.');
    }
    await showLocal('Destroyer’s Domain', 'Everyday Adventures notifications are working, Klaus.', 'destroyers-test');
  }

  /* App-open local reminders (fallback + sound): same schedule/logic
     as the server, deduped per day in localStorage. */
  function dailyState() {
    try {
      if (typeof currentAdventures !== 'function' || typeof ADVENTURE_TASKS === 'undefined') return null;
      const adventures = currentAdventures();
      const tasks = ADVENTURE_TASKS.filter(t => t.period === 'daily').map(t => ({ task: t, progress: adventureTaskProgress(t, adventures) }));
      return {
        unclaimed: tasks.filter(x => x.progress.complete && !x.progress.claimed).map(x => x.task.label),
        incomplete: tasks.filter(x => !x.progress.complete).map(x => x.task.label)
      };
    } catch { return null; }
  }
  function localCheck() {
    if (!enabled() || !('Notification' in window) || Notification.permission !== 'granted') return;
    const now = new Date(), hour = now.getHours();
    if (![0, 2, 10, 16].includes(hour)) return;
    const state = dailyState();
    if (!state) return;
    const kind = (hour === 0 || hour === 2) ? 'claim' : 'incomplete';
    const list = kind === 'claim' ? state.unclaimed : state.incomplete;
    if (!list.length) return;
    const dayKey = now.toISOString().slice(0, 10) + ':' + hour + ':' + kind;
    let sent = [];
    try { sent = JSON.parse(store.get(SENT_KEY) || '[]'); } catch {}
    if (sent.includes(dayKey)) return;
    sent = [...sent.slice(-20), dayKey];
    store.set(SENT_KEY, JSON.stringify(sent));
    showLocal('Everyday Adventures',
      kind === 'claim'
        ? 'Claim before 3 AM reset: ' + list.join(', ') + '. Unclaimed rewards expire.'
        : 'Daily adventures still incomplete: ' + list.join(', ') + '.',
      'destroyers-adventure-' + kind).catch(() => {});
  }
  setInterval(localCheck, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) localCheck(); });

  function settingsMarkup() {
    const permission = 'Notification' in window ? Notification.permission : 'unsupported';
    const status = !supported()
      ? (isIOS() && !isStandalone() ? 'Add the app to your Home Screen and open it from there to enable phone push on iPhone.' : 'Phone push is not supported in this browser.')
      : enabled() && permission === 'granted' ? 'On — claim warnings 12 AM & 2 AM, incomplete reminders 10 AM & 4 PM.'
      : permission === 'denied' ? 'Blocked in phone/browser settings. Allow notifications there, then enable here.'
      : 'Off — claim warnings 12 AM & 2 AM, incomplete reminders 10 AM & 4 PM.';
    return '<section class="panel settings-placeholder"><h2>Notifications</h2>' +
      '<p>Everyday Adventures phone notifications. Claim warning at <strong>12 AM</strong> and <strong>2 AM</strong> if a completed daily is unclaimed (resets 3 AM). Incomplete reminder at <strong>10 AM</strong> and <strong>4 PM</strong> if a daily is unfinished. Nothing is sent when everything is claimed/complete.</p>' +
      '<p data-notifications-status role="status">' + status + '</p>' +
      '<p><button type="button" class="primary" data-notifications-toggle>' + (enabled() ? 'Disable notifications' : 'Enable notifications') + '</button> ' +
      '<button type="button" data-notifications-test>Test notification</button></p>' +
      '<p><label><input type="checkbox" data-notifications-sound' + (soundOn() ? ' checked' : '') + '> Notification sound in app</label><br>' +
      '<small>Phone push sound is controlled by your phone’s notification settings for this app. This toggle controls the chime played in the app / on test.</small></p>' +
      '<p><label><input type="checkbox" data-ui-sounds' + (uiSoundsOn() ? ' checked' : '') + '> UI sounds (XP &amp; level up)</label><br>' +
      '<small>Soft chime when XP is earned, deep boom with the AGE art when you level up.</small></p></section>';
  }
  function refreshSettings() {
    const section = document.querySelector('[data-notifications-status]')?.closest('section');
    if (section) section.outerHTML = settingsMarkup();
  }
  document.addEventListener('click', async event => {
    const toggle = event.target.closest('[data-notifications-toggle]');
    const testBtn = event.target.closest('[data-notifications-test]');
    if (!toggle && !testBtn) return;
    const button = toggle || testBtn;
    button.disabled = true;
    try {
      if (toggle) { enabled() ? await disable() : await enable(); }
      else await test();
      if (toggle && enabled()) playChime();
    } catch (error) {
      const status = document.querySelector('[data-notifications-status]');
      if (status) status.textContent = error.message || 'Notifications could not be updated.';
      button.disabled = false;
      return;
    }
    refreshSettings();
  });
  document.addEventListener('change', event => {
    if (event.target.matches('[data-ui-sounds]')) {
      store.set(UI_SOUND_KEY, event.target.checked ? '1' : '0');
      if (event.target.checked) { lastXpChimeAt = 0; playXpChime(); }
      return;
    }
    if (!event.target.matches('[data-notifications-sound]')) return;
    store.set(SOUND_KEY, event.target.checked ? '1' : '0');
    if (event.target.checked) playChime();
  });
  /* Keep the stored timezone fresh if Klaus travels / reopens signed in. */
  setTimeout(async () => {
    if (!enabled() || !window.archiveOnline?.signedIn || !supported()) return;
    const reg = await registration();
    const sub = reg && await reg.pushManager.getSubscription().catch(() => null);
    if (sub) saveSubscription(sub).catch(() => {});
  }, 8000);

  window.archiveNotifications = Object.freeze({ settingsMarkup, enable, disable, test, playChime, playXpChime, playLevelUpBoom, uiSoundsOn });
})();
