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
  let rememberMe = true;
  let presenceTimer = null;
  let lastSeenAt = null;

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
    try {
      if (value) {
        // Remember me: localStorage survives browser restarts; sessionStorage
        // is cleared when the tab/browser session ends.
        (rememberMe ? localStorage : sessionStorage).setItem(sessionKey, JSON.stringify(value));
        (rememberMe ? sessionStorage : localStorage).removeItem(sessionKey);
      } else {
        localStorage.removeItem(sessionKey);
        sessionStorage.removeItem(sessionKey);
      }
    } catch {}
  }
  async function restoreSession() {
    if (!enabled) fail('Online mode is not configured.');
    let raw = null;
    try { raw = localStorage.getItem(sessionKey); if (raw) rememberMe = true; } catch {}
    if (!raw) { try { raw = sessionStorage.getItem(sessionKey); if (raw) rememberMe = false; } catch {} }
    if (!raw) return null;
    try { session = JSON.parse(raw); } catch { persistSession(null); return null; }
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
    const hashes = readArtworkHashes();
    const jobs = [];
    for (const entry of safe.entries || []) {
      for (const field of ['coverImage', 'homeFeatureImage']) {
        const value = entry[field];
        if (typeof value === 'string' && /^data:image\//i.test(value)) jobs.push({ entry, field, value });
        else if (!value) await removeMedia(mediaKey(entry.id, field));
        // https artwork URLs are stored as-is and render on every device.
      }
    }
    for (let i = 0; i < jobs.length; i += 4) {
      await Promise.all(jobs.slice(i, i + 4).map(async job => {
        try {
          job.entry[job.field] = await uploadArtwork(job.value, job.entry.id, job.field, hashes);
        } catch (error) {
          // Bucket not set up yet: keep the art on this device instead of
          // blocking the whole archive save. Run supabase-artwork.sql, then
          // use "Upload all artwork" to push it online.
          console.warn('Artwork upload failed, keeping local copy:', error.message);
          await putMedia(mediaKey(job.entry.id, job.field), job.value);
          delete job.entry[job.field];
        }
      }));
    }
    for (const category of safe.categories || []) {
      const field = 'icon';
      const value = category[field];
      if (typeof value === 'string' && /^data:image\//i.test(value)) {
        try {
          // Custom collection icons sync like entry artwork: upload to the
          // user's storage folder and store the public URL in the category,
          // so Game DLCs / Anime Movies logos render on every device.
          category[field] = await uploadArtwork(value, `category-${category.id}`, field, hashes);
          await removeMedia(mediaKey(category.id, field));
        } catch (error) {
          console.warn('Collection icon upload failed, keeping local copy:', error.message);
          await putMedia(mediaKey(category.id, field), value);
          delete category[field];
        }
      } else if (!value) await removeMedia(mediaKey(category.id, field));
      // https icon URLs are stored as-is and render on every device.
    }
    writeArtworkHashes(hashes);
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
      if (profile?.last_seen_at) lastSeenAt = profile.last_seen_at;
    } catch { profile = null; }
    if (session?.access_token) startPresence();
    window.dispatchEvent(new CustomEvent('archive:developer-profile', { detail: profile }));
    return profile;
  }

  // --- Presence heartbeat (supabase-presence.sql) ---
  // While signed in online, touch profiles.last_seen_at on load and every
  // 60s; the profile pill shows Online when last_seen is within 2 minutes.
  // Silent if the SQL has not been run yet (pill simply stays Offline).
  async function touchPresence() {
    if (!enabled || !session?.access_token) return null;
    try {
      const value = await rpc('touch_presence');
      const stamp = Array.isArray(value) ? (value[0]?.last_seen_at || value[0]) : (value?.last_seen_at || value);
      lastSeenAt = typeof stamp === 'string' ? stamp : new Date().toISOString();
      if (profile) profile = { ...profile, last_seen_at: lastSeenAt };
      window.dispatchEvent(new CustomEvent('archive:presence', { detail: { lastSeenAt, online: true } }));
      return lastSeenAt;
    } catch { return null; }
  }
  function startPresence() {
    if (!enabled || presenceTimer) return;
    touchPresence();
    presenceTimer = setInterval(() => { if (!document.hidden) touchPresence(); }, 60000);
  }
  function stopPresence() {
    if (presenceTimer) clearInterval(presenceTimer);
    presenceTimer = null;
    lastSeenAt = null;
    window.dispatchEvent(new CustomEvent('archive:presence', { detail: { lastSeenAt: null, online: false } }));
  }
  if (enabled) {
    document.addEventListener('visibilitychange', () => { if (!document.hidden && session?.access_token) touchPresence(); });
    window.addEventListener('online', () => { if (session?.access_token) touchPresence(); });
  }
  async function signIn(email, password, remember = true) {
    rememberMe = remember !== false;
    if (!enabled) fail('Online mode is not configured.');
    if (!String(email || '').trim() || !password) fail('Enter your invited account email and password.');
    const value = await authRequest('token?grant_type=password', { email: String(email).trim(), password });
    value.expires_at = Math.floor(Date.now() / 1000) + Number(value.expires_in || 3600);
    persistSession(value);
    await fetchProfile();
    return value.user;
  }
  async function signUp(email, password, remember = true) {
    rememberMe = remember !== false;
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
      try { await fetch(`${base}/auth/v1/logout?scope=local`, { method: 'POST', cache: 'no-store', headers: { apikey: config.anonKey, Authorization: `Bearer ${session.access_token}` } }); } catch {}
    }
    stopPresence();
    persistSession(null);
    userId = null;
    profile = null;
  }

  // --- Artwork sync (Supabase Storage bucket 'artwork', public read) ---
  const artworkHashKey = () => `destroyers-archive-artwork-hashes:${userId}`;
  function artworkHash(value) {
    let h = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) { h ^= value.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16) + ':' + value.length;
  }
  function readArtworkHashes() {
    try { return JSON.parse(localStorage.getItem(artworkHashKey()) || '{}') || {}; } catch { return {}; }
  }
  function writeArtworkHashes(map) {
    try { localStorage.setItem(artworkHashKey(), JSON.stringify(map)); } catch {}
  }
  const artworkFieldName = field => field === 'coverImage' ? 'cover' : field === 'icon' ? 'icon' : 'home-feature';
  function artworkPublicUrl(entryId, field, ext, hash) {
    // v599: versioned filename (content hash) so a changed cover gets a new
    // URL and the service worker can cache artwork forever without
    // revalidating. Existing unversioned URLs in archives keep working.
    const version = hash ? '-' + String(hash).split(':')[0] : '';
    return `${base}/storage/v1/object/public/artwork/${userId}/${encodeURIComponent(entryId)}-${artworkFieldName(field)}${version}.${ext}`;
  }
  async function uploadArtwork(dataUrl, entryId, field, hashes) {
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl || '');
    if (!match) fail('Artwork is not a supported image.');
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const hash = artworkHash(dataUrl);
    const url = artworkPublicUrl(entryId, field, ext, hash);
    const key = `${entryId}:${field}`;
    if (hashes && hashes[key] === hash) return url; // unchanged since last upload
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const token = await accessToken();
    const response = await fetch(`${base}/storage/v1/object/artwork/${userId}/${encodeURIComponent(entryId)}-${artworkFieldName(field)}-${hash.split(':')[0]}.${ext}`, {
      method: 'POST', cache: 'no-store',
      headers: { apikey: config.anonKey, Authorization: `Bearer ${token}`, 'Content-Type': `image/${match[1].toLowerCase()}`, 'x-upsert': 'true', 'Cache-Control': 'public, max-age=31536000, immutable' },
      body: bytes
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      fail(data.message || data.error || `Artwork upload failed (${response.status}). Run supabase-artwork.sql first.`, response.status);
    }
    if (hashes) hashes[key] = hash;
    return url;
  }
  async function uploadAllArtwork(archive, onProgress) {
    if (!userId) fail('Sign in before uploading artwork.');
    const next = structuredClone(archive);
    const jobs = [];
    for (const entry of next.entries || []) {
      for (const field of ['coverImage', 'homeFeatureImage']) {
        let value = entry[field];
        if (!(typeof value === 'string' && /^(data:image\/|https:\/\/)/i.test(value))) {
          try { value = await getMedia(mediaKey(entry.id, field)); } catch { value = null; } // legacy per-device art
        }
        if (typeof value === 'string' && /^data:image\//i.test(value)) jobs.push({ entry, field, value });
      }
    }
    for (const category of next.categories || []) {
      let value = category.icon;
      if (!(typeof value === 'string' && /^(data:image\/|https:\/\/)/i.test(value))) {
        try { value = await getMedia(mediaKey(category.id, 'icon')); } catch { value = null; } // legacy per-device icon
      }
      if (typeof value === 'string' && /^data:image\//i.test(value)) jobs.push({ entry: category, field: 'icon', value, uploadId: `category-${category.id}` });
    }
    const hashes = readArtworkHashes();
    let done = 0, uploaded = 0, failed = 0;
    const total = jobs.length;
    if (onProgress) onProgress(0, total);
    for (let i = 0; i < jobs.length; i += 4) {
      await Promise.all(jobs.slice(i, i + 4).map(async job => {
        try {
          job.entry[job.field] = await uploadArtwork(job.value, job.uploadId || job.entry.id, job.field, hashes);
          uploaded++;
        } catch (error) { failed++; console.warn('Artwork upload failed:', job.entry.id, job.field, error.message); }
        done++;
        if (onProgress) onProgress(done, total);
      }));
      writeArtworkHashes(hashes);
    }
    return { archive: next, total, uploaded, failed };
  }
  async function updateProfile(username, displayName, avatar) {
    const value = await rpc('update_my_profile', {
      p_username: username || null, p_display_name: displayName || null, p_avatar: avatar || ''
    });
    profile = Array.isArray(value) ? (value[0] || profile) : (value || profile);
    if (profile?.last_seen_at) lastSeenAt = profile.last_seen_at;
    window.dispatchEvent(new CustomEvent('archive:developer-profile', { detail: profile }));
    return profile;
  }
  async function changePassword(newPassword) {
    if (!newPassword || String(newPassword).length < 8) fail('Use a password of at least 8 characters.');
    const token = await accessToken();
    const response = await fetch(`${base}/auth/v1/user`, {
      method: 'PUT', cache: 'no-store',
      headers: { apikey: config.anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: String(newPassword) })
    });
    const user = await json(response);
    if (session) { session.user = user; persistSession(session); }
    return user;
  }
  // v599 egress fix: the 15s sync poll used to download the full archive
  // JSON every time and discard it when the revision was unchanged
  // (multiple GB of Supabase egress). Now it asks for the revision only
  // (egress-fix.sql) and downloads the archive solely when it changed.
  // If that SQL has not been run yet, fall back to the old full download
  // but at most once a minute for background polls; a manual Sync now
  // (force) always downloads.
  let revisionRpcMissing = false;
  let lastFullPollAt = 0;
  async function loadArchive(since = null, force = false) {
    if (since !== null && since !== undefined && since !== '' && !force) {
      if (!revisionRpcMissing) {
        try {
          const rows = await rpc('read_my_archive_current_revision');
          const row = Array.isArray(rows) ? rows[0] : rows;
          if (row && Number.isInteger(Number(row.revision))) {
            if (Number(row.revision) === Number(since)) return null;
          } else revisionRpcMissing = true;
        } catch (error) {
          if (error?.status === 404 || /read_my_archive_current_revision|schema cache/i.test(error?.message || '')) revisionRpcMissing = true;
          else throw error;
        }
      }
      if (revisionRpcMissing && Date.now() - lastFullPollAt < 60000) return null;
    }
    if (since !== null && since !== undefined && since !== '') lastFullPollAt = Date.now();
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

  async function restRequest(path, options = {}) {
    const token = await accessToken();
    const response = await fetch(`${base}/rest/v1/${path}`, {
      method: options.method || 'GET', cache: 'no-store',
      headers: { apikey: config.anonKey, Authorization: `Bearer ${token}`,
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}) },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined
    });
    if (response.status === 204) return null;
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const message = data?.message || data?.error || `Request failed (${response.status}).`;
      fail(/catalog_entries|schema cache/i.test(message)
        ? 'Master Catalog table is missing online. Run supabase-catalog.sql in Supabase first.'
        : message, response.status);
    }
    return data;
  }
  async function uploadStorageObject(objectPath, dataUrl) {
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl || '');
    if (!match) fail('Artwork is not a supported image.');
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const fullPath = `${objectPath}.${ext}`;
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const token = await accessToken();
    const response = await fetch(`${base}/storage/v1/object/artwork/${fullPath.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'POST', cache: 'no-store',
      headers: { apikey: config.anonKey, Authorization: `Bearer ${token}`,
        'Content-Type': `image/${match[1].toLowerCase()}`, 'x-upsert': 'true', 'Cache-Control': 'public, max-age=31536000, immutable' },
      body: bytes
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      fail(data.message || data.error || `Artwork upload failed (${response.status}). Run supabase-artwork.sql and supabase-catalog.sql first.`, response.status);
    }
    return `${base}/storage/v1/object/public/artwork/${fullPath.split('/').map(encodeURIComponent).join('/')}`;
  }
  function publicStorageUrl(objectPath) {
    return `${base}/storage/v1/object/public/artwork/${String(objectPath).split('/').map(encodeURIComponent).join('/')}`;
  }
  async function listStorageFolder(prefix) {
    const token = await accessToken();
    const objects = [];
    for (let offset = 0; ; offset += 1000) {
      const response = await fetch(`${base}/storage/v1/object/list/artwork`, {
        method: 'POST', cache: 'no-store',
        headers: { apikey: config.anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } })
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) fail(data?.message || data?.error || `Artwork list failed (${response.status}).`, response.status);
      if (!Array.isArray(data)) break;
      objects.push(...data.filter(item => item && item.id));
      if (data.length < 1000) break;
    }
    return objects;
  }
  async function deleteStorageObject(objectPath) {
    const token = await accessToken();
    const response = await fetch(`${base}/storage/v1/object/artwork`, {
      method: 'DELETE', cache: 'no-store',
      headers: { apikey: config.anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: [objectPath] })
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      fail(data.message || data.error || `Artwork delete failed (${response.status}).`, response.status);
    }
    return true;
  }
  // --- Friends Phase 1 (friends-phase1.sql) ---
  const firstRow = value => Array.isArray(value) ? (value[0] || null) : value;
  async function listFriends() { const rows = await rpc('list_friends'); return Array.isArray(rows) ? rows : []; }
  async function searchUsers(query) { const rows = await rpc('search_users', { p_query: String(query || '') }); return Array.isArray(rows) ? rows : []; }
  async function sendFriendRequest(userId) { return rpc('send_friend_request', { p_user_id: userId }); }
  async function acceptFriendRequest(userId) { return rpc('accept_friend_request', { p_user_id: userId }); }
  async function declineFriendRequest(userId) { return rpc('decline_friend_request', { p_user_id: userId }); }
  async function cancelFriendRequest(userId) { return rpc('cancel_friend_request', { p_user_id: userId }); }
  async function removeFriend(userId) { return rpc('remove_friend', { p_user_id: userId }); }
  async function getFriendProfile(userId) { return firstRow(await rpc('get_friend_profile', { p_user_id: userId })); }
  const friendArchiveCache = new Map(); // v599: one download per friend per session
  async function getFriendArchive(userId) {
    const cached = friendArchiveCache.get(userId);
    if (cached) {
      const entries = cached.value?.entries;
      /* v606: never pin a null/empty result for the whole session —
         it may predate the friendship being accepted or the friend
         saving their first entries. Empty results expire in 60s. */
      if (Array.isArray(entries) && entries.length) return cached.value;
      if (Date.now() - cached.at < 60000) return cached.value;
      friendArchiveCache.delete(userId);
    }
    let archive = await rpc('get_friend_archive', { p_user_id: userId });
    if (Array.isArray(archive)) archive = archive[0] || null;
    if (archive && typeof archive === 'object' && archive.data && typeof archive.data === 'object' && !Array.isArray(archive.entries)) archive = archive.data;
    friendArchiveCache.set(userId, { value: archive, at: Date.now() });
    return archive;
  }
  async function publishMySummary(summary) { return rpc('publish_my_summary', { p_summary: summary || {} }); }
  window.archiveOnline = Object.freeze({
    enabled: () => enabled,
    get userId() { return userId; },
    get signedIn() { return !!(session?.access_token && userId); },
    get userEmail() { return session?.user?.email || ''; },
    get profile() { return profile; },
    get isDeveloper() { return profile?.is_developer === true; },
    get lastSeenAt() { return lastSeenAt || profile?.last_seen_at || null; },
    get isOnline() { const t = Date.parse(lastSeenAt || profile?.last_seen_at || ''); return !!session?.access_token && Number.isFinite(t) && Date.now() - t < 120000; },
    touchPresence,
    fetchProfile,
    signIn, signUp, restoreSession, signOut, loadArchive, saveArchive, loadSetting, saveSetting, listBackups, readBackup,
    updateProfile, changePassword, uploadAllArtwork, listFriends, searchUsers, sendFriendRequest, acceptFriendRequest, declineFriendRequest, cancelFriendRequest, removeFriend, getFriendProfile, getFriendArchive, publishMySummary, restRequest, uploadStorageObject, listStorageFolder, deleteStorageObject, publicStorageUrl,
    get rememberMe() { return rememberMe; },
    prepareArchive, hydrateArchive,
    async session() { return session ? { authenticated: true, userId, email: session.user?.email || '' } : { authenticated: false }; }
  });
})();
