(function () {
  'use strict';

  const STORAGE_KEY = 'destroyers-domain-local-profile.v1';
  const PREVIEW_USER_ID = 'local-preview-user';
  const DEFAULT_PROFILE = Object.freeze({
    id: PREVIEW_USER_ID,
    username: 'localpreview',
    displayName: 'Local Preview User',
    avatar: '',
    avatarCrop: null
  });
  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,24}$/;
  const MAX_IMAGE_FILE_BYTES = 5 * 1024 * 1024;
  const MAX_STORED_AVATAR_BYTES = 750 * 1024;

  let pendingAvatar = '';
  let pendingAvatarCrop = null;
  let hasPendingAvatar = false;
  let avatarReadSequence = 0;
  let activeCropEditor = null;
  let cropDrag = null;

  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

  function validAvatar(value) {
    return typeof value === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(value)
      ? value
      : '';
  }

  function validAvatarSource(value) {
    const source = typeof value === 'string' ? value.trim() : '';
    if (validAvatar(source)) return source;
    if (/^https:\/\/[^\s"'<>]+$/i.test(source)) return source;
    if (!/^(?:\.\/)?assets\/[A-Za-z0-9._/-]+$/.test(source) || source.split('/').includes('..')) return '';
    return source;
  }

  function normalizeCrop(value) {
    const requestedZoom = Number(value?.zoom);
    const zoom = Math.min(3, Math.max(1, Number.isFinite(requestedZoom) ? requestedZoom : 1));
    const edge = 0.5 / zoom;
    const max = 1 - edge;
    const requestedX = Number(value?.x);
    const requestedY = Number(value?.y);
    return {
      zoom,
      x: Math.min(max, Math.max(edge, Number.isFinite(requestedX) ? requestedX : 0.5)),
      y: Math.min(max, Math.max(edge, Number.isFinite(requestedY) ? requestedY : 0.5))
    };
  }

  function cropForImage(crop, image, wrapper) {
    const normalized = normalizeCrop(crop);
    const viewWidth = wrapper.clientWidth;
    const viewHeight = wrapper.clientHeight;
    if (!viewWidth || !viewHeight || !image.naturalWidth || !image.naturalHeight) return normalized;
    const rimScale = Math.max(1, Number(wrapper.dataset.avatarRimScale) || 1);
    const scale = Math.max(viewWidth / image.naturalWidth, viewHeight / image.naturalHeight) * normalized.zoom * rimScale;
    const renderedWidth = image.naturalWidth * scale;
    const renderedHeight = image.naturalHeight * scale;
    const minX = Math.min(0.5, viewWidth / (2 * renderedWidth));
    const minY = Math.min(0.5, viewHeight / (2 * renderedHeight));
    return {
      zoom: normalized.zoom,
      x: Math.min(1 - minX, Math.max(minX, normalized.x)),
      y: Math.min(1 - minY, Math.max(minY, normalized.y))
    };
  }

  function applyAvatarImage(image, cropOverride) {
    const wrapper = image?.closest('.avatar-frame-image');
    if (!wrapper || !image.complete || !image.naturalWidth || !image.naturalHeight) return;
    const viewWidth = wrapper.clientWidth;
    const viewHeight = wrapper.clientHeight;
    if (!viewWidth || !viewHeight) return;
    const requested = cropOverride || {
      zoom: wrapper.dataset.avatarCropZoom,
      x: wrapper.dataset.avatarCropX,
      y: wrapper.dataset.avatarCropY
    };
    const crop = cropForImage(requested, image, wrapper);
    const rimScale = Math.max(1, Number(wrapper.dataset.avatarRimScale) || 1);
    const scale = Math.max(viewWidth / image.naturalWidth, viewHeight / image.naturalHeight) * crop.zoom * rimScale;
    const renderedWidth = image.naturalWidth * scale;
    const renderedHeight = image.naturalHeight * scale;
    // Percentage sizing (v602): pixel sizes went stale when the same
    // avatar rendered at a different size (Settings 54px -> profile
    // 110px left the image filling only the left half). Percentages
    // scale with the frame at any size, crop preserved.
    const widthPercent = renderedWidth / viewWidth * 100;
    const heightPercent = renderedHeight / viewHeight * 100;
    image.style.width = widthPercent + '%';
    image.style.height = heightPercent + '%';
    image.style.left = (50 - crop.x * widthPercent) + '%';
    image.style.top = (50 - crop.y * heightPercent) + '%';
    if (wrapper.hasAttribute('data-avatar-editor-drag') && activeCropEditor) {
      activeCropEditor.crop = crop;
      wrapper.dataset.avatarCropZoom = String(crop.zoom);
      wrapper.dataset.avatarCropX = String(crop.x);
      wrapper.dataset.avatarCropY = String(crop.y);
      const slider = activeCropEditor.dialog.querySelector('[data-avatar-crop-zoom]');
      if (slider) slider.value = String(crop.zoom);
    }
  }

  function mountAvatarFrameImages(root) {
    const scope = root && root.querySelectorAll ? root : document;
    const images = [];
    if (scope.matches?.('img[data-avatar-frame-image]')) images.push(scope);
    images.push(...scope.querySelectorAll('img[data-avatar-frame-image]'));
    images.forEach(image => {
      if (!image.dataset.avatarFrameObserved) {
        image.dataset.avatarFrameObserved = 'true';
        image.addEventListener('load', () => applyAvatarImage(image));
        if (avatarFrameResizeObserver) avatarFrameResizeObserver.observe(image.closest('.avatar-frame-image'));
      }
      if (image.complete) applyAvatarImage(image);
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => applyAvatarImage(image));
    });
  }

  const avatarFrameResizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(entries => entries.forEach(entry => entry.target.querySelectorAll('img[data-avatar-frame-image]').forEach(image => applyAvatarImage(image))))
    : null;

  function avatarFrameMarkup(avatar, crop, size, className, options) {
    const source = validAvatarSource(avatar);
    const normalized = normalizeCrop(crop);
    const frameClass = String(className || '').trim();
    const pixels = Math.max(24, Math.min(260, Number(size) || 48));
    const sizeProperty = options?.sizeProperty || '--avatar-frame-size';
    const style = sizeProperty + ':' + pixels + 'px';
    const rimScale = options?.embeddedRim ? (Number(options.embeddedRim) || 1.22) : 1;
    const image = source
      ? '<span class="avatar-frame-image"' + (options?.editor ? ' data-avatar-editor-drag' : '') +
        ' data-avatar-crop-zoom="' + normalized.zoom + '" data-avatar-crop-x="' + normalized.x + '" data-avatar-crop-y="' + normalized.y +
        '" data-avatar-rim-scale="' + rimScale + '"><img data-avatar-frame-image src="' + esc(source) + '" alt="" draggable="false" decoding="async"></span>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"></circle><path d="M4.5 21a7.5 7.5 0 0 1 15 0"></path></svg>';
    return '<span class="avatar-frame ' + esc(frameClass) + '" style="' + esc(style) + '"' + (options?.editor ? ' role="img" aria-label="Circular profile picture crop preview"' : ' aria-hidden="true"') + '>' +
      '<span class="avatar-frame-opening">' + image + '</span></span>';
  }

  window.archiveAvatarFrames = Object.freeze({ normalizeCrop, frameMarkup: avatarFrameMarkup, mount: mountAvatarFrameImages });
  const avatarFrameObserver = new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
    if (node.nodeType === 1) mountAvatarFrameImages(node);
  })));
  avatarFrameObserver.observe(document.documentElement, { childList: true, subtree: true });
  document.querySelectorAll('img[data-avatar-frame-image]').forEach(image => mountAvatarFrameImages(image));

  function normalizeProfile(value) {
    if (!value || value.schemaVersion !== 1 || value.id !== PREVIEW_USER_ID) return { ...DEFAULT_PROFILE };
    const username = typeof value.username === 'string' ? value.username.trim().replace(/^@/, '').slice(0, 24) : DEFAULT_PROFILE.username;
    const displayName = typeof value.displayName === 'string' ? value.displayName.trim().slice(0, 48) : DEFAULT_PROFILE.displayName;
    const avatar = validAvatar(value.avatar);
    return {
      id: PREVIEW_USER_ID,
      username: username || DEFAULT_PROFILE.username,
      displayName: displayName || DEFAULT_PROFILE.displayName,
      avatar,
      avatarCrop: avatar ? normalizeCrop(value.avatarCrop) : null
    };
  }

  function readProfile() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? normalizeProfile(JSON.parse(raw)) : { ...DEFAULT_PROFILE };
    } catch {
      return { ...DEFAULT_PROFILE };
    }
  }

  function getIdentity() {
    const online = onlineProfile();
    if (online) return online;
    const profile = readProfile();
    return { ...profile, avatarCrop: profile.avatarCrop ? { ...profile.avatarCrop } : null };
  }

  // --- Online (Supabase) profile ---
  function onlineApi() {
    const api = window.archiveOnline;
    return api && api.enabled && api.enabled() && api.userId ? api : null;
  }
  function onlineCropKey() { return 'destroyers-domain-avatar-crop:' + (onlineApi()?.userId || ''); }
  function readOnlineCrop() {
    try { const raw = localStorage.getItem(onlineCropKey()); return raw ? normalizeCrop(JSON.parse(raw)) : null; } catch { return null; }
  }
  function onlineProfile() {
    const api = onlineApi();
    if (!api) return null;
    const profile = api.profile || {};
    const emailName = String(api.userEmail || '').split('@')[0];
    const username = String(profile.username || emailName || 'user').trim().replace(/^@/, '');
    const displayName = String(profile.display_name || username).trim();
    const avatar = validAvatarSource(profile.avatar || '');
    return {
      id: api.userId,
      username,
      displayName,
      avatar,
      avatarCrop: avatar ? readOnlineCrop() : null,
      email: api.userEmail || '',
      online: true
    };
  }
  function currentProfile() { return onlineProfile() || readProfile(); }

  function settingsMarkup() {
    const online = onlineProfile();
    const profile = online || readProfile();
    if (onlineApi() && !onlineApi().profile) {
      onlineApi().fetchProfile().then(() => refreshOnlineForm()).catch(() => {});
    }
    pendingAvatar = '';
    pendingAvatarCrop = null;
    hasPendingAvatar = false;
    return '<div class="account-settings-layout">' +
      '<section class="panel account-profile-panel" aria-labelledby="account-profile-title">' +
      '<div class="account-profile-title-row"><h2 id="account-profile-title">Account &amp; Profile</h2>' +
      '<button type="button" class="account-my-profile-btn" data-account-my-profile>My Profile</button></div>' +
      '<form id="local-account-profile-form" novalidate>' +
      '<input id="local-account-picture-input" type="file" accept="image/png,image/jpeg,image/webp" hidden>' +
      '<div class="account-profile-header">' +
      '<div class="account-profile-avatar-wrap" data-account-profile-avatar>' + avatarFrameMarkup(profile.avatar, profile.avatarCrop, 64, 'account-profile-avatar') + '</div>' +
      '<div class="account-profile-heading"><strong data-account-display-name>' + esc(profile.displayName) + '</strong>' +
      '<span data-account-username>@' + esc(profile.username) + '</span></div>' +
      '<div class="account-profile-picture-actions"><button type="button" data-account-change-picture>Change Picture</button>' +
      '<button type="button" data-account-adjust-picture' + (profile.avatar ? '' : ' disabled') + '>Adjust Picture</button>' +
      '<button type="button" class="danger account-remove-picture" data-account-remove-picture' + (profile.avatar ? '' : ' disabled') + '>Remove Picture</button>' +
      '</div></div>' +
      '<div class="account-profile-fields">' +
      '<label>Username<input name="username" type="text" value="' + esc(profile.username) + '" required minlength="3" maxlength="24" autocomplete="username" spellcheck="false"></label>' +
      '<label>Display Name<input name="displayName" type="text" value="' + esc(profile.displayName) + '" required maxlength="48" autocomplete="nickname"></label>' +
      '</div>' +
      '<p class="account-form-message" data-account-profile-message role="status" aria-live="polite"></p>' +
      '<div class="account-profile-actions"><button type="submit" class="primary" data-account-profile-save disabled>Save Changes</button>' +
      '<button type="button" data-account-profile-cancel>Cancel</button></div>' +
      '</form></section>' +
      '<section class="panel account-security-panel" aria-labelledby="account-security-title">' +
      '<h2 id="account-security-title">Account Security</h2>' +
      '<label>Email Address<input type="email" value="' + esc(online ? online.email : '') + '" disabled autocomplete="off"></label>' +
      (online
        ? '<label>New Password<input type="password" data-account-new-password autocomplete="new-password" minlength="8" placeholder="Leave blank to keep current password"></label>' +
          '<p class="account-form-message" data-account-security-message role="status" aria-live="polite"></p>' +
          '<div class="account-security-actions"><button type="button" disabled>Change Email</button>' +
          '<button type="button" data-account-change-password>Change Password</button>' +
          '<button type="button" data-account-sign-out>Sign Out</button></div>'
        : '<div class="account-security-actions"><button type="button" disabled>Change Email</button>' +
          '<button type="button" disabled>Change Password</button><button type="button" disabled>Sign Out</button></div>' +
          '<nav class="account-auth-preview-actions" aria-label="Authentication screen previews">' +
          '<a href="#account-login">Preview Log In</a><a href="#account-signup">Preview Sign Up</a></nav>') +
      '</section></div>';
  }

  function authHeader(title) {
    return '<a class="account-auth-back" href="#settings?section=account">← Back to Account &amp; Profile</a>' +
      '<h1 id="account-auth-title">' + title + '</h1>';
  }

  function screenMarkup(route) {
    if (route === 'account-signup') {
      return '<section class="account-auth-screen" aria-labelledby="account-auth-title">' + authHeader('Create Account') +
        '<form class="account-auth-form" data-account-auth-form="signup" novalidate>' +
        '<label>Username<input name="username" type="text" required minlength="3" maxlength="24" autocomplete="username" spellcheck="false"></label>' +
        '<label>Display Name<input name="displayName" type="text" required maxlength="48" autocomplete="nickname"></label>' +
        '<label>Email Address<input name="email" type="email" required autocomplete="email" inputmode="email"></label>' +
        '<label>Password<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>' +
        '<label>Confirm Password<input name="confirmPassword" type="password" required minlength="8" autocomplete="new-password"></label>' +
        '<button type="button" class="account-password-toggle" data-account-toggle-passwords aria-pressed="false">Show Passwords</button>' +
        '<p class="account-form-message" data-account-auth-message role="alert" aria-live="polite"></p>' +
        '<button type="submit" class="primary account-auth-submit">Create Account</button></form>' +
        '<p class="account-auth-switch">Already have an account? <a href="#account-login">Log In</a></p></section>';
    }
    if (route === 'account-recovery') {
      return '<section class="account-auth-screen" aria-labelledby="account-auth-title">' + authHeader('Forgot Password') +
        '<form class="account-auth-form" data-account-recovery-form novalidate>' +
        '<label>Email Address<input name="email" type="email" required autocomplete="email" inputmode="email"></label>' +
        '<p class="account-auth-unavailable">Secure password recovery is not connected yet.</p>' +
        '<button type="submit" class="primary account-auth-submit" disabled>Send Recovery Link</button></form>' +
        '<p class="account-auth-switch"><a href="#account-login">Back to Log In</a></p></section>';
    }
    return '<section class="account-auth-screen" aria-labelledby="account-auth-title">' + authHeader('Log In') +
      '<form class="account-auth-form" data-account-auth-form="login" novalidate>' +
      '<label>Email Address<input name="email" type="email" required autocomplete="email" inputmode="email"></label>' +
      '<label>Password<input name="password" type="password" required autocomplete="current-password"></label>' +
      '<button type="button" class="account-password-toggle" data-account-toggle-passwords aria-pressed="false">Show Password</button>' +
      '<p class="account-form-message" data-account-auth-message role="alert" aria-live="polite"></p>' +
      '<button type="submit" class="primary account-auth-submit">Log In</button></form>' +
      '<nav class="account-auth-links" aria-label="Account help"><a href="#account-recovery">Forgot Password</a>' +
      '<a href="#account-signup">Create Account</a></nav></section>';
  }

  function updateSaveButton(form) {
    if (!form) return;
    const submit = form.querySelector('[data-account-profile-save]');
    if (!submit) return;
    if (form.dataset.accountProfileSaving === 'true') {
      submit.disabled = true;
      submit.textContent = 'Saving…';
      return;
    }
    submit.textContent = 'Save Changes';
    const profile = currentProfile();
    const username = String(form.elements.namedItem('username')?.value || '').trim().replace(/^@/, '');
    const displayName = String(form.elements.namedItem('displayName')?.value || '').trim();
    const dirty = hasPendingAvatar || username !== profile.username || displayName !== profile.displayName;
    submit.disabled = !dirty;
    submit.classList.toggle('is-dirty', dirty);
  }

  function refreshOnlineForm() {
    const form = document.querySelector('#local-account-profile-form');
    const profile = onlineProfile();
    if (!form || !profile || hasPendingAvatar) return;
    form.elements.namedItem('username').value = profile.username;
    form.elements.namedItem('displayName').value = profile.displayName;
    const name = form.querySelector('[data-account-display-name]');
    const user = form.querySelector('[data-account-username]');
    if (name) name.textContent = profile.displayName;
    if (user) user.textContent = '@' + profile.username;
    updateAvatarPreview(form, profile.avatar, profile.avatarCrop);
    updateSaveButton(form);
  }

  function showProfileMessage(form, message, isError) {
    const node = form.querySelector('[data-account-profile-message]');
    if (!node) return;
    node.textContent = message;
    node.classList.toggle('is-error', Boolean(isError));
  }

  function updateAvatarPreview(form, avatar, crop) {
    const preview = form.querySelector('[data-account-profile-avatar]');
    const remove = form.querySelector('[data-account-remove-picture]');
    const adjust = form.querySelector('[data-account-adjust-picture]');
    if (preview) preview.innerHTML = avatarFrameMarkup(avatar, crop, 64, 'account-profile-avatar', { sizeProperty: '--avatar-frame-size' });
    if (remove) remove.disabled = !avatar;
    if (adjust) adjust.disabled = !avatar;
    if (preview) mountAvatarFrameImages(preview);
  }

  function resetProfileForm(form) {
    const profile = currentProfile();
    form.elements.namedItem('username').value = profile.username;
    form.elements.namedItem('displayName').value = profile.displayName;
    pendingAvatar = '';
    pendingAvatarCrop = null;
    hasPendingAvatar = false;
    avatarReadSequence++;
    const input = form.querySelector('#local-account-picture-input');
    if (input) input.value = '';
    updateAvatarPreview(form, profile.avatar, profile.avatarCrop);
    showProfileMessage(form, '', false);
    updateSaveButton(form);
  }

  function imageData(file) {
    if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      return Promise.reject(new Error('Choose a PNG, JPEG, or WebP image.'));
    }
    if (file.size > MAX_IMAGE_FILE_BYTES) return Promise.reject(new Error('Choose an image smaller than 5 MB.'));
    return createImageBitmap(file).then(async bitmap => {
      try {
        if (!bitmap.width || !bitmap.height || bitmap.width > 12000 || bitmap.height > 12000 || bitmap.width * bitmap.height > 40000000) {
          throw new Error('Choose an image with smaller dimensions.');
        }
        const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('The image could not be prepared.');
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.86));
        if (!blob) throw new Error('The image could not be prepared.');
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
          reader.onerror = () => reject(new Error('The image could not be read.'));
          reader.readAsDataURL(blob);
        });
        if (!validAvatar(data) || data.length > MAX_STORED_AVATAR_BYTES * 1.4) {
          throw new Error('This image is too large to save as a profile picture. Choose a smaller image.');
        }
        return data;
      } finally {
        bitmap.close?.();
      }
    }).catch(error => {
      if (error instanceof Error && error.message) throw error;
      throw new Error('The selected file is not a usable image.');
    });
  }

  function ensureCropDialog() {
    let dialog = document.querySelector('#account-avatar-crop-dialog');
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.id = 'account-avatar-crop-dialog';
    dialog.className = 'avatar-crop-dialog';
    dialog.setAttribute('aria-labelledby', 'account-avatar-crop-title');
    dialog.innerHTML = '<section class="avatar-crop-dialog-panel"><header class="avatar-crop-dialog-heading"><h2 id="account-avatar-crop-title">Adjust Profile Picture</h2>' +
      '<button type="button" data-avatar-crop-cancel aria-label="Cancel picture adjustment">×</button></header>' +
      '<div class="avatar-crop-preview" data-avatar-crop-preview></div>' +
      '<label class="avatar-crop-zoom-label">Zoom<input type="range" min="1" max="3" step="0.01" value="1" data-avatar-crop-zoom></label>' +
      '<div class="avatar-crop-actions"><button type="button" data-avatar-crop-cancel>Cancel</button>' +
      '<button type="button" class="primary" data-avatar-crop-save>Save Crop</button></div></section>';
    document.body.appendChild(dialog);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      closeCropEditor();
    });
    dialog.addEventListener('click', event => {
      if (event.target === dialog) closeCropEditor();
    });
    dialog.addEventListener('close', () => {
      activeCropEditor = null;
      cropDrag = null;
    });
    return dialog;
  }

  function openCropEditor(form, avatar, crop) {
    if (!form || !avatar) return;
    const dialog = ensureCropDialog();
    const normalized = normalizeCrop(crop);
    const preview = dialog.querySelector('[data-avatar-crop-preview]');
    preview.innerHTML = avatarFrameMarkup(avatar, normalized, 224, 'avatar-crop-editor-frame', {
      editor: true,
      sizeProperty: '--avatar-frame-size'
    });
    const slider = dialog.querySelector('[data-avatar-crop-zoom]');
    slider.value = String(normalized.zoom);
    activeCropEditor = { form, avatar, crop: normalized, dialog };
    try {
      dialog.showModal();
    } catch {
      activeCropEditor = null;
      return;
    }
    mountAvatarFrameImages(preview);
    requestAnimationFrame(() => mountAvatarFrameImages(preview));
  }

  function closeCropEditor() {
    const dialog = document.querySelector('#account-avatar-crop-dialog');
    cropDrag = null;
    if (dialog?.open) dialog.close();
    else activeCropEditor = null;
  }

  function cropImageDimensions(image, crop) {
    const wrapper = image?.closest('.avatar-frame-image');
    if (!wrapper || !image.naturalWidth || !image.naturalHeight || !wrapper.clientWidth || !wrapper.clientHeight) return null;
    const normalized = cropForImage(crop, image, wrapper);
    const rimScale = Math.max(1, Number(wrapper.dataset.avatarRimScale) || 1);
    const scale = Math.max(wrapper.clientWidth / image.naturalWidth, wrapper.clientHeight / image.naturalHeight) * normalized.zoom * rimScale;
    return {
      crop: normalized,
      width: image.naturalWidth * scale,
      height: image.naturalHeight * scale
    };
  }

  function validateEmail(value) {
    const email = String(value || '').trim();
    if (!email) return 'Enter your email address.';
    return EMAIL_PATTERN.test(email) ? '' : 'Enter a valid email address.';
  }

  function validateUsername(value) {
    const username = String(value || '').trim().replace(/^@/, '');
    if (!username) return 'Enter a username.';
    return USERNAME_PATTERN.test(username) ? '' : 'Use 3–24 letters, numbers, or underscores.';
  }

  function validateAuthForm(form) {
    const type = form.dataset.accountAuthForm;
    const emailError = validateEmail(form.elements.namedItem('email')?.value);
    if (type === 'login') {
      if (emailError) return { error: emailError, field: 'email' };
      if (!String(form.elements.namedItem('password')?.value || '')) return { error: 'Enter your password.', field: 'password' };
      return { error: '' };
    }
    const usernameError = validateUsername(form.elements.namedItem('username')?.value);
    if (usernameError) return { error: usernameError, field: 'username' };
    if (!String(form.elements.namedItem('displayName')?.value || '').trim()) return { error: 'Enter a display name.', field: 'displayName' };
    if (emailError) return { error: emailError, field: 'email' };
    const password = String(form.elements.namedItem('password')?.value || '');
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
      return { error: 'Use at least 8 characters, including a letter and a number.', field: 'password' };
    }
    if (password !== String(form.elements.namedItem('confirmPassword')?.value || '')) {
      return { error: 'Passwords do not match.', field: 'confirmPassword' };
    }
    return { error: '' };
  }

  function saveProfile(form) {
    const username = String(form.elements.namedItem('username')?.value || '').trim().replace(/^@/, '');
    const displayName = String(form.elements.namedItem('displayName')?.value || '').trim();
    const usernameError = validateUsername(username);
    if (usernameError) return { error: usernameError, field: 'username' };
    if (!displayName) return { error: 'Enter a display name.', field: 'displayName' };
    if (displayName.length > 48) return { error: 'Display Name must be 48 characters or fewer.', field: 'displayName' };
    const current = readProfile();
    const avatar = hasPendingAvatar ? pendingAvatar : current.avatar;
    const avatarCrop = avatar ? normalizeCrop(hasPendingAvatar ? pendingAvatarCrop : current.avatarCrop) : null;
    if (avatar && avatar.length > MAX_STORED_AVATAR_BYTES * 1.4) return { error: 'This profile picture is too large to store.', field: 'username' };
    const next = { schemaVersion: 1, id: PREVIEW_USER_ID, username, displayName, avatar, avatarCrop };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      return { error: 'The profile could not be saved on this device. No other data was changed.' };
    }
    pendingAvatar = '';
    pendingAvatarCrop = null;
    hasPendingAvatar = false;
    return { profile: next };
  }

  document.addEventListener('click', async event => {
    const signOutButton = event.target.closest('[data-account-sign-out]');
    if (signOutButton && onlineApi()) {
      signOutButton.disabled = true;
      try { await onlineApi().signOut(); location.replace(location.pathname + location.search + '#home'); location.reload(); }
      catch (error) { signOutButton.disabled = false; }
      return;
    }
    const passwordButton = event.target.closest('[data-account-change-password]');
    if (passwordButton && onlineApi()) {
      const panel = passwordButton.closest('.account-security-panel');
      const input = panel?.querySelector('[data-account-new-password]');
      const message = panel?.querySelector('[data-account-security-message]');
      const show = (text, isError) => { if (message) { message.textContent = text; message.classList.toggle('is-error', Boolean(isError)); } };
      if (!input?.value) { show('Enter a new password first.', true); input?.focus(); return; }
      passwordButton.disabled = true;
      try {
        await onlineApi().changePassword(input.value);
        input.value = '';
        show('Password changed.', false);
      } catch (error) { show(error.message || 'Password could not be changed.', true); }
      passwordButton.disabled = false;
      return;
    }
    const myProfileButton = event.target.closest('[data-account-my-profile]');
    if (myProfileButton) {
      location.hash = '#my-profile';
      return;
    }
    const pictureButton = event.target.closest('[data-account-change-picture]');
    if (pictureButton) {
      pictureButton.closest('form')?.querySelector('#local-account-picture-input')?.click();
      return;
    }
    const adjustButton = event.target.closest('[data-account-adjust-picture]');
    if (adjustButton) {
      const form = adjustButton.closest('form');
      const profile = currentProfile();
      const avatar = hasPendingAvatar ? pendingAvatar : profile.avatar;
      const crop = hasPendingAvatar ? pendingAvatarCrop : profile.avatarCrop;
      if (form && avatar) openCropEditor(form, avatar, crop);
      return;
    }
    if (event.target.closest('[data-avatar-crop-cancel]')) {
      closeCropEditor();
      return;
    }
    if (event.target.closest('[data-avatar-crop-save]')) {
      if (!activeCropEditor || !activeCropEditor.form.isConnected) {
        closeCropEditor();
        return;
      }
      pendingAvatar = activeCropEditor.avatar;
      pendingAvatarCrop = normalizeCrop(activeCropEditor.crop);
      hasPendingAvatar = true;
      const form = activeCropEditor.form;
      updateAvatarPreview(form, pendingAvatar, pendingAvatarCrop);
      showProfileMessage(form, 'Picture adjusted. Save Changes to apply it.', false);
      updateSaveButton(form);
      closeCropEditor();
      return;
    }
    const removeButton = event.target.closest('[data-account-remove-picture]');
    if (removeButton) {
      const form = removeButton.closest('form');
      if (!form) return;
      pendingAvatar = '';
      pendingAvatarCrop = null;
      hasPendingAvatar = true;
      avatarReadSequence++;
      const input = form.querySelector('#local-account-picture-input');
      if (input) input.value = '';
      updateAvatarPreview(form, '', null);
      showProfileMessage(form, '', false);
      updateSaveButton(form);
      return;
    }
    const cancelButton = event.target.closest('[data-account-profile-cancel]');
    if (cancelButton) {
      const form = cancelButton.closest('form');
      if (form) resetProfileForm(form);
      return;
    }
    const togglePasswordButton = event.target.closest('[data-account-toggle-passwords]');
    if (togglePasswordButton) {
      const form = togglePasswordButton.closest('form');
      const fields = [...(form?.querySelectorAll('input[type="password"],input[type="text"][data-account-password-shown]') || [])];
      const show = fields.some(input => input.type === 'password');
      fields.forEach(input => {
        input.type = show ? 'text' : 'password';
        input.toggleAttribute('data-account-password-shown', show);
      });
      togglePasswordButton.textContent = show
        ? (form?.dataset.accountAuthForm === 'login' ? 'Hide Password' : 'Hide Passwords')
        : (form?.dataset.accountAuthForm === 'login' ? 'Show Password' : 'Show Passwords');
      togglePasswordButton.setAttribute('aria-pressed', String(show));
    }
  });

  document.addEventListener('input', event => {
    if (event.target.matches('#local-account-profile-form input[name="username"], #local-account-profile-form input[name="displayName"]')) {
      updateSaveButton(event.target.closest('form'));
      return;
    }
    if (!event.target.matches('[data-avatar-crop-zoom]') || !activeCropEditor) return;
    const image = activeCropEditor.dialog.querySelector('[data-avatar-frame-image]');
    if (!image) return;
    activeCropEditor.crop = cropForImage({ ...activeCropEditor.crop, zoom: event.target.value }, image, image.closest('.avatar-frame-image'));
    applyAvatarImage(image, activeCropEditor.crop);
  });

  document.addEventListener('pointerdown', event => {
    const wrapper = event.target.closest('[data-avatar-editor-drag]');
    const image = wrapper?.querySelector('[data-avatar-frame-image]');
    if (!activeCropEditor || !wrapper || !image) return;
    const dimensions = cropImageDimensions(image, activeCropEditor.crop);
    if (!dimensions) return;
    cropDrag = {
      pointerId: event.pointerId,
      wrapper,
      image,
      x: event.clientX,
      y: event.clientY,
      crop: dimensions.crop,
      width: dimensions.width,
      height: dimensions.height
    };
    wrapper.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });

  document.addEventListener('pointermove', event => {
    if (!cropDrag || cropDrag.pointerId !== event.pointerId || !activeCropEditor) return;
    const next = cropForImage({
      ...cropDrag.crop,
      x: cropDrag.crop.x - (event.clientX - cropDrag.x) / cropDrag.width,
      y: cropDrag.crop.y - (event.clientY - cropDrag.y) / cropDrag.height
    }, cropDrag.image, cropDrag.wrapper);
    activeCropEditor.crop = next;
    applyAvatarImage(cropDrag.image, next);
    event.preventDefault();
  });

  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => document.addEventListener(type, event => {
    if (cropDrag && (event.pointerId === undefined || cropDrag.pointerId === event.pointerId)) cropDrag = null;
  }));

  window.addEventListener('hashchange', () => {
    if (activeCropEditor && !activeCropEditor.form.isConnected) closeCropEditor();
  });

  document.addEventListener('change', async event => {
    const input = event.target.closest('#local-account-picture-input');
    if (!input) return;
    const form = input.closest('form');
    const file = input.files?.[0];
    if (!form || !file) return;
    const sequence = ++avatarReadSequence;
    showProfileMessage(form, '', false);
    try {
      const avatar = await imageData(file);
      if (sequence !== avatarReadSequence || !form.isConnected) return;
      input.value = '';
      openCropEditor(form, avatar, null);
    } catch (error) {
      if (sequence !== avatarReadSequence || !form.isConnected) return;
      input.value = '';
      showProfileMessage(form, error.message || 'The image could not be used.', true);
    }
  });

  async function saveOnlineProfile(form) {
    const username = String(form.elements.namedItem('username')?.value || '').trim().replace(/^@/, '');
    const displayName = String(form.elements.namedItem('displayName')?.value || '').trim();
    const usernameError = validateUsername(username);
    if (usernameError) { showProfileMessage(form, usernameError, true); form.elements.namedItem('username')?.focus(); return; }
    if (!displayName) { showProfileMessage(form, 'Enter a display name.', true); form.elements.namedItem('displayName')?.focus(); return; }
    if (displayName.length > 48) { showProfileMessage(form, 'Display Name must be 48 characters or fewer.', true); return; }
    const current = onlineProfile();
    const avatar = hasPendingAvatar ? pendingAvatar : (current?.avatar || '');
    const avatarCrop = avatar ? normalizeCrop(hasPendingAvatar ? pendingAvatarCrop : current?.avatarCrop) : null;
    if (avatar && avatar.length > MAX_STORED_AVATAR_BYTES * 1.4) { showProfileMessage(form, 'This profile picture is too large to store.', true); return; }
    form.dataset.accountProfileSaving = 'true';
    updateSaveButton(form);
    showProfileMessage(form, 'Saving…', false);
    try {
      await onlineApi().updateProfile(username, displayName, avatar);
      try {
        if (avatarCrop) localStorage.setItem(onlineCropKey(), JSON.stringify(avatarCrop));
        else localStorage.removeItem(onlineCropKey());
      } catch {}
      pendingAvatar = ''; pendingAvatarCrop = null; hasPendingAvatar = false;
      const saved = onlineProfile();
      form.querySelector('[data-account-display-name]').textContent = saved.displayName;
      form.querySelector('[data-account-username]').textContent = '@' + saved.username;
      updateAvatarPreview(form, saved.avatar, saved.avatarCrop);
      showProfileMessage(form, 'Profile saved.', false);
      window.dispatchEvent(new CustomEvent('archive-local-profile-changed', { detail: getIdentity() }));
    } catch (error) {
      showProfileMessage(form, error.message || 'Profile could not be saved.', true);
    } finally { delete form.dataset.accountProfileSaving; updateSaveButton(form); }
  }

  document.addEventListener('submit', event => {
    const profileForm = event.target.closest('#local-account-profile-form');
    if (profileForm) {
      event.preventDefault();
      if (onlineApi()) { saveOnlineProfile(profileForm); return; }
      const result = saveProfile(profileForm);
      if (result.error) {
        showProfileMessage(profileForm, result.error, true);
        updateSaveButton(profileForm);
        if (result.field) profileForm.elements.namedItem(result.field)?.focus();
        return;
      }
      profileForm.querySelector('[data-account-display-name]').textContent = result.profile.displayName;
      profileForm.querySelector('[data-account-username]').textContent = '@' + result.profile.username;
      updateAvatarPreview(profileForm, result.profile.avatar, result.profile.avatarCrop);
      showProfileMessage(profileForm, 'Profile saved.', false);
      updateSaveButton(profileForm);
      window.dispatchEvent(new CustomEvent('archive-local-profile-changed', { detail: getIdentity() }));
      return;
    }
    const authForm = event.target.closest('[data-account-auth-form]');
    if (!authForm) return;
    event.preventDefault();
    if (authForm.dataset.submitting === 'true') return;
    const result = validateAuthForm(authForm);
    const message = authForm.querySelector('[data-account-auth-message]');
    if (result.error) {
      if (message) {
        message.textContent = result.error;
        message.classList.add('is-error');
      }
      if (result.field) authForm.elements.namedItem(result.field)?.focus();
      return;
    }
    const submitButton = authForm.querySelector('button[type="submit"]');
    authForm.dataset.submitting = 'true';
    if (submitButton) submitButton.disabled = true;
    if (message) {
      message.textContent = authForm.dataset.accountAuthForm === 'login'
        ? 'Sign-in is not connected yet.'
        : 'Account creation is not connected yet.';
      message.classList.remove('is-error');
    }
    authForm.dataset.submitting = 'false';
    if (submitButton) submitButton.disabled = false;
  });

  window.addEventListener('archive-local-profile-changed', () => {
    pendingAvatar = '';
    pendingAvatarCrop = null;
    hasPendingAvatar = false;
  });

  window.archiveLocalAccounts = Object.freeze({
    storageKey: STORAGE_KEY,
    previewUserId: PREVIEW_USER_ID,
    getIdentity,
    settingsMarkup,
    screenMarkup
  });
})();
