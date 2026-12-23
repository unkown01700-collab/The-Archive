/* Optional Supabase adapter for the shared, buildless Archive frontend. */
(() => {
  'use strict';
  const config = window.ARCHIVE_ONLINE_CONFIG || {};
  const enabled = config.enabled === true && typeof config.supabaseUrl === 'string' &&
    /^https:\/\/[a-z0-9.-]+$/i.test(config.supabaseUrl) &&
    typeof config.anonKey === 'string' && config.anonKey.length > 20;
  const base = enabled ? config.supabaseUrl.replace(/\/$/, '') : '';
  const sessionKey = enabled ? `destroyers-archive-online:${base}` : '';
  const mediaDbName = 'destroyers-archive-online-media-v1';
  let session = null;
  let refreshInFlight = null;
  let userId = null;
  let profile = null;

  function fail(message, status = 0) { throw Object.assign(new Error(message), { status }); }
  async function json(response) {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) fail(data.msg || data.message || data.error_description || data.error || `Online request failed (${response.status}).`, response.status);
    return data;
  }
  async function authRequest(path, body, token = config.anonKey) {
    return json(await fetch(`${base}/auth/v1/${path}`, {
      method: 'POST', cache: 'no-store',
      headers: { apikey: config.anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }));
  }
  function persistSession(value) {
    session = value;
    userId = value?.user?.id || null;
    if (value) localStorage.setItem(sessionKey, JSON.stringify(value));
    else localStorage.removeItem(sessionKey);
  }
  async function restoreSession() {
    if (!enabled) fail('Online mode is not configured.');
    const raw = localStorage.getItem(sessionKey);
    if (!raw) return null;
    try { session = JSON.parse(raw); } catch { localStorage.removeItem(sessionKey); return null; }
    if (!session?.access_token || !session?.refresh_token || !session?.user?.id) { persistSession(null); return null; }
    try {
      userId = session.user.id;
      if ((session.expires_at || 0) * 1000 <= Date.now() + 30000) await refreshSession();
      const response = await fetch(`${base}/auth/v1/user`, { cache: 'no-store', headers: { apikey: config.anonKey, Authorization: `Bearer ${session.access_token}` } });
      const user = await json(response);
      session.user = user;
      persistSession(session);
      await fetchProfile();
      return user;
    } catch (error) {
      if ([400, 401, 403].includes(error.status)) { persistSession(null); userId = null; return null; }
      throw error;
    }
  }
  async function refreshSession() {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async () => {
      if (!session?.refresh_token) fail('Your online session has ended. Sign in again.', 401);
      const refreshed = await authRequest('token?grant_type=refresh_token', { refresh_token: session.refresh_token });
      refreshed.expires_at = Math.floor(Date.now() / 1000) + Number(refreshed.expires_in || 3600);
      persistSession(refreshed);
      return session;
    })().finally(() => { refreshInFlight = null; });
    return refreshInFlight;
  }
  async function accessToken() {
    if (!session?.access_token) fail('Sign in to your online Archive.', 401);
    if ((session.expires_at || 0) * 1000 <= Date.now() + 30000) await refreshSession();
    return session.access_token;
  }
  async function rpc(name, args = {}) {
    const token = await accessToken();
    return json(await fetch(`${base}/rest/v1/rpc/${name}`, {
      method: 'POST', cache: 'no-store',
      headers: { apikey: config.anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify(args)
    }));
  }
  function openMediaDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(mediaDbName, 1);
      request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('media')) request.result.createObjectStore('media', { keyPath: 'id' }); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function mediaOperation(mode, operation) {
    const db = await openMediaDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('media', mode), store = tx.objectStore('media');
        let result;
        operation(store, value => { result = value; });
        tx.oncomplete = () => resolve(result);
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('Local artwork storage failed.'));
      });
    } finally { db.close(); }
  }
  const mediaKey = (entryId, field) => `${userId}:${entryId}:${field}`;
  async function putMedia(key, value) { await mediaOperation('readwrite', (store) => store.put({ id: key, value })); }
  async function getMedia(key) { return mediaOperation('readonly', (store, set) => { const r = store.get(key); r.onsuccess = () => set(r.result?.value || null); }); }
  async function removeMedia(key) { await mediaOperation('readwrite', store => store.delete(key)); }
  async function prepareArchive(archive) {
    if (!userId) fail('Sign in before saving online.');
    const safe = structuredClone(archive);
    for (const entry of safe.entries || []) {
      for (const field of ['coverImage', 'homeFeatureImage']) {
        const value = entry[field];
        if (typeof value === 'string' && /^data:image\//i.test(value)) {
          await putMedia(mediaKey(entry.id, field), value);
          delete entry[field];
        } else if (!value) await removeMedia(mediaKey(entry.id, field));
      }
    }
    for (const category of safe.categories || []) {
      const field = 'icon';
      const value = category[field];
      if (typeof value === 'string' && /^data:image\//i.test(value)) {
        await putMedia(mediaKey(category.id, field), value);
        delete category[field];
      } else if (!value) await removeMedia(mediaKey(category.id, field));
    }
    return safe;
  }
  async function hydrateArchive(archive) {
    if (!userId) fail('Sign in to load this account.');
    const local = structuredClone(archive);
    for (const entry of local.entries || []) {
      for (const field of ['coverImage', 'homeFeatureImage']) {
        if (!entry[field]) {
          const image = await getMedia(mediaKey(entry.id, field));
          if (image) entry[field] = image;
        }
      }
    }
    for (const category of local.categories || []) {
      if (!category.icon) {
        const image = await getMedia(mediaKey(category.id, 'icon'));
        if (image) category.icon = image;
      }
    }
    return local;
  }
  async function fetchProfile() {
    if (!session?.access_token) { profile = null; return null; }
    try {
      const value = await rpc('my_profile');
      profile = Array.isArray(value) ? (value[0] || null) : value;
    } catch { profile = null; }
    window.dispatchEvent(new CustomEvent('archive:developer-profile', { detail: profile }));
    return profile;
  }
  async function signIn(email, password) {
    if (!enabled) fail('Online mode is not configured.');
    if (!String(email || '').trim() || !password) fail('Enter your invited account email and password.');
    const value = await authRequest('token?grant_type=password', { email: String(email).trim(), password });
    value.expires_at = Math.floor(Date.now() / 1000) + Number(value.expires_in || 3600);
    persistSession(value);
    await fetchProfile();
    return value.user;
  }
  async function signUp(email, password) {
    if (!enabled) fail('Online mode is not configured.');
    if (!String(email || '').trim() || !password) fail('Enter an email and a password to create your account.');
    const value = await authRequest('signup', { email: String(email).trim(), password });
    if (value?.access_token) {
      value.expires_at = Math.floor(Date.now() / 1000) + Number(value.expires_in || 3600);
      persistSession(value);
      await fetchProfile();
      return { user: value.user, session: true };
    }
    return { user: value?.user || value, session: false };
  }
  async function signOut() {
    if (session?.access_token) {
      try { await fetch(`${base}/auth/v1/logout`, { method: 'POST', cache: 'no-store', headers: { apikey: config.anonKey, Authorization: `Bearer ${session.access_token}` } }); } catch {}
    }
    persistSession(null);
    userId = null;
    profile = null;
  }
  async function loadArchive(since = null) {
    const value = await rpc('read_my_archive');
    const row = Array.isArray(value) ? value[0] : value;
    if (!row || !Number.isInteger(Number(row.revision)) || !row.archive) fail('The online Archive returned an invalid archive revision.');
    if (since !== null && Number(row.revision) === Number(since)) return null;
    return { revision: String(row.revision), archive: await hydrateArchive(row.archive) };
  }
  async function saveArchive(expectedRevision, archive) {
    const safe = await prepareArchive(archive);
    const value = await rpc('save_my_archive', { p_expected_revision: Number(expectedRevision), p_archive: safe });
    const row = Array.isArray(value) ? value[0] : value;
    if (row?.conflict) fail(`This account has a newer archive revision (${row.revision}). Reload before saving.`, 409);
    if (!row || !Number.isInteger(Number(row.revision))) fail('The online Archive did not confirm the save.');
    return { revision: String(row.revision) };
  }
  async function loadSetting(key) { const value = await rpc('read_my_setting', { p_key: key }); return value ?? null; }
  async function saveSetting(key, value) { return rpc('save_my_setting', { p_key: key, p_value: value }); }
  async function listBackups() {
    const rows = await rpc('list_my_archive_revisions');
    return (rows || []).map(row => ({ id: String(row.revision), createdAt: row.created_at, entryCount: Number(row.entry_count) || 0 }));
  }
  async function readBackup(revision) {
    const rows = await rpc('read_my_archive_revision', { p_revision: Number(revision) });
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row?.archive) fail('That recovery point is no longer available.');
    return { id: String(row.revision), createdAt: row.created_at, data: await hydrateArchive(row.archive) };
  }
  window.archiveOnline = Object.freeze({
    enabled: () => enabled,
    get userId() { return userId; },
    get userEmail() { return session?.user?.email || ''; },
    get profile() { return profile; },
    get isDeveloper() { return profile?.is_developer === true; },
    fetchProfile,
    signIn, signUp, restoreSession, signOut, loadArchive, saveArchive, loadSetting, saveSetting, listBackups, readBackup,
    prepareArchive, hydrateArchive,
    async session() { return session ? { authenticated: true, userId, email: session.user?.email || '' } : { authenticated: false }; }
  });
})();
