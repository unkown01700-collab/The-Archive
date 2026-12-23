(function () {
  'use strict';

  const STORAGE_KEY = 'destroyers-domain-local-requests.v1';
  const LOCAL_REQUESTER = Object.freeze({
    id: 'local-preview-user',
    displayName: 'Local Preview User',
    avatar: null
  });
  function currentLocalRequester() {
    const profile = window.archiveLocalAccounts?.getIdentity?.();
    return {
      id: LOCAL_REQUESTER.id,
      username: typeof profile?.username === 'string' ? profile.username : 'localpreview',
      displayName: typeof profile?.displayName === 'string' ? profile.displayName : LOCAL_REQUESTER.displayName,
      avatar: typeof profile?.avatar === 'string' ? profile.avatar : null,
      avatarCrop: profile?.avatarCrop || null
    };
  }
  function requesterFor(request) {
    const requester = request?.requester || LOCAL_REQUESTER;
    return requester.id === LOCAL_REQUESTER.id ? currentLocalRequester() : requester;
  }
  const COLLECTIONS = Object.freeze([
    ['gaming', 'Gaming Bookshelf'],
    ['dlc', 'DLCs & Expansions'],
    ['anime', 'Anime Library'],
    ['anime movies', 'Anime Movies']
  ]);
  const TYPE_LABELS = Object.freeze({
    'ready-made-card': 'Ready-Made Card',
    artwork: 'Artwork'
  });
  const STATUS_LABELS = Object.freeze({
    pending: 'Pending',
    approved: 'Approved',
    fulfilled: 'Fulfilled',
    declined: 'Declined'
  });
  const ART_LABELS = Object.freeze({
    card: 'Card Artwork · 2:3',
    homeFeature: 'Home Feature Artwork · 16:9'
  });

  let catalogCachePromise = null;
  let adminRoot = null;
  let adminPane = 'active';
  let activeFilter = 'all';
  let historyFilter = 'all';
  let adminSort = 'newest';

  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const norm = value => String(value || '').trim().toLocaleLowerCase();
  const labelForCollection = id => COLLECTIONS.find(item => item[0] === id)?.[1] || String(id || '');
  const typeLabel = type => TYPE_LABELS[type] || 'Request';
  const statusLabel = status => STATUS_LABELS[status] || 'Pending';
  const artLabels = artwork => {
    const result = [];
    if (artwork?.card) result.push(ART_LABELS.card);
    if (artwork?.homeFeature) result.push(ART_LABELS.homeFeature);
    return result.length ? result.join(' · ') : 'None';
  };
  const dateLabel = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleDateString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric'
    });
  };
  const dateTimeLabel = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString();
  };
  function makeId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return 'local-request-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  }
  function readStoredRequests() {
    let raw;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.requests)) {
        throw new Error('The local Requests data has an unsupported format. It was left unchanged.');
      }
      return parsed.requests;
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error('The local Requests data could not be read. It was left unchanged.');
      throw error;
    }
  }
  function writeStoredRequests(requests) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 1, requests }));
    } catch (error) {
      throw new Error(error?.name === 'QuotaExceededError'
        ? 'This device is low on storage. The request was not saved.'
        : 'The local request could not be saved on this device.');
    }
  }
  function listRequests() {
    return readStoredRequests().slice().sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
  }
  function submitRequest(input) {
    if (!input || !['ready-made-card', 'artwork'].includes(input.type)) throw new Error('Choose a valid request type.');
    const title = String(input.title || '').trim();
    if (!title) throw new Error('Enter a title before submitting.');
    const record = {
      id: makeId(),
      requester: currentLocalRequester(),
      type: input.type,
      title,
      submittedAt: new Date().toISOString(),
      status: 'pending',
      declineReason: ''
    };
    if (input.type === 'ready-made-card') {
      if (!COLLECTIONS.some(item => item[0] === input.collectionId)) throw new Error('Select one of the four existing collections.');
      record.collectionId = input.collectionId;
      record.requestedArtwork = {
        card: input.requestedArtwork?.card === true,
        homeFeature: input.requestedArtwork?.homeFeature === true
      };
    } else {
      const catalogId = String(input.catalogId || '').trim();
      if (!catalogId) throw new Error('Select the exact existing Master Catalog entry.');
      if (!['card', 'homeFeature'].includes(input.artworkAspect)) throw new Error('Select one artwork aspect ratio.');
      record.catalogId = catalogId;
      record.artworkAspect = input.artworkAspect;
    }
    const requests = readStoredRequests();
    requests.push(record);
    writeStoredRequests(requests);
    return record;
  }
  function updateRequestStatus(id, status, reason) {
    const allowed = ['approved', 'declined', 'fulfilled'];
    if (!allowed.includes(status)) throw new Error('Choose a valid request decision.');
    const requests = readStoredRequests();
    const index = requests.findIndex(item => item.id === id);
    if (index < 0) throw new Error('This request could not be found.');
    const request = requests[index];
    if (!['pending', 'approved'].includes(request.status)) throw new Error('This request is already in history.');
    if (status === 'fulfilled' && request.status !== 'approved') throw new Error('Approve the request before marking it fulfilled.');
    requests[index] = {
      ...request,
      status,
      statusUpdatedAt: new Date().toISOString(),
      declineReason: status === 'declined' ? String(reason || '').trim() : ''
    };
    writeStoredRequests(requests);
    return requests[index];
  }
  const dataAdapter = Object.freeze({
    storageKey: STORAGE_KEY,
    list: listRequests,
    listMine(requesterId) {
      return listRequests().filter(item => item.requester?.id === (requesterId || LOCAL_REQUESTER.id));
    },
    get(id) {
      return listRequests().find(item => item.id === id) || null;
    },
    submit: submitRequest,
    updateStatus: updateRequestStatus,
    get localRequester() { return currentLocalRequester(); }
  });
  window.archiveRequestData = dataAdapter;

  function notify(message) {
    const node = document.querySelector('#toast');
    if (!node) return;
    node.textContent = message;
    node.style.display = 'block';
    clearTimeout(notify.timer);
    notify.timer = setTimeout(() => { node.style.display = 'none'; }, 4200);
  }
  function defaultAvatar(size) {
    const pixels = Number(size) || 42;
    const frame = window.archiveAvatarFrames?.frameMarkup?.('', null, pixels, 'local-request-avatar local-request-avatar-default', {
      sizeProperty: '--request-avatar-size'
    });
    if (frame) return frame;
    return '<span class="local-request-avatar local-request-avatar-default" aria-hidden="true" style="--request-avatar-size:' + pixels + 'px">' +
      '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5"></circle><path d="M4.8 20c.6-3.6 3.2-5.6 7.2-5.6s6.6 2 7.2 5.6"></path></svg></span>';
  }
  function avatarMarkup(requester, size) {
    const avatar = typeof requester?.avatar === 'string' ? requester.avatar.trim() : '';
    if (avatar && (/^\.\/assets\/[A-Za-z0-9._/-]+$/.test(avatar) || /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(avatar))) {
      const embeddedRim = avatar.replace(/^\.\//, '').startsWith('assets/friends-reference/') ? 1.22 : false;
      const frame = window.archiveAvatarFrames?.frameMarkup?.(avatar, requester?.avatarCrop, Number(size) || 42, 'local-request-avatar', {
        sizeProperty: '--request-avatar-size',
        embeddedRim
      });
      if (frame) return frame;
      return '<span class="local-request-avatar" style="--request-avatar-size:' + (Number(size) || 42) + 'px"><img src="' + esc(avatar) + '" alt=""></span>';
    }
    return defaultAvatar(size);
  }
  function statusPill(status) {
    return '<span class="local-request-status is-' + esc(status) + '">' + esc(statusLabel(status)) + '</span>';
  }
  function collectionValue(request) {
    return request.type === 'ready-made-card' ? labelForCollection(request.collectionId) : '';
  }
  function requestedArtworkText(request) {
    if (request.type === 'artwork') return ART_LABELS[request.artworkAspect] || 'None';
    return artLabels(request.requestedArtwork);
  }
  function requestCardMarkup(request) {
    return '<article class="local-request-card">' +
      '<div class="local-request-card-main"><h2>' + esc(request.title) + '</h2>' +
      '<p class="local-request-card-meta">' + esc(typeLabel(request.type)) +
      (collectionValue(request) ? ' · ' + esc(collectionValue(request)) : '') +
      ' · ' + esc(dateLabel(request.submittedAt)) + '</p>' +
      (request.type === 'ready-made-card' ? '<p class="local-request-card-meta">Artwork: ' + esc(requestedArtworkText(request)) + '</p>' : '') +
      (request.status === 'declined' && request.declineReason ? '<p class="local-request-decline-reason"><strong>Reason:</strong> ' + esc(request.declineReason) + '</p>' : '') +
      '</div><div class="local-request-card-status">' + statusPill(request.status) + '</div></article>';
  }
  function pageMarkup() {
    return '<section class="requests-page" aria-labelledby="requests-page-title">' +
      '<header class="requests-page-header"><div><h1 id="requests-page-title">Requests</h1>' +
      '</div><div class="requests-page-actions">' +
      '<button type="button" data-request-new="ready-made-card">Ready-Made Card</button>' +
      '<button type="button" class="primary" data-request-new="artwork">Artwork</button></div></header>' +
      '<div class="local-request-list" data-my-request-list aria-live="polite"></div></section>';
  }
  function openDialog(title, content, className, options) {
    const dialog = document.createElement('dialog');
    dialog.className = 'local-requests-dialog ' + (className || '');
    dialog.setAttribute('aria-label', title);
    const headerCloseButton = options?.hideCloseButton ? '' : options?.closeLabel
      ? '<button type="button" class="local-request-dialog-close" data-request-dialog-close aria-label="' + esc(options.closeLabel) + '">' + esc(options.closeLabel) + '</button>'
      : '<button type="button" class="close" data-request-dialog-close aria-label="Close">×</button>';
    dialog.innerHTML = '<section class="local-requests-dialog-panel"><header class="local-requests-dialog-header"><h2>' +
      esc(title) + '</h2>' + headerCloseButton + '</header>' +
      '<div class="local-requests-dialog-content">' + content + '</div></section>';
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close();
    });
    dialog.querySelector('[data-request-dialog-close]').addEventListener('click', () => dialog.close());
    document.body.append(dialog);
    dialog.showModal();
    if (options?.focusSelector) dialog.querySelector(options.focusSelector)?.focus({ preventScroll: true });
    return dialog;
  }
  function showFormError(dialog, message) {
    const error = dialog.querySelector('[data-request-form-error]');
    if (error) {
      error.textContent = message;
      error.hidden = false;
    }
  }
  function wireSubmit(dialog, buildInput, afterSuccess) {
    const form = dialog.querySelector('form');
    const submitButton = form?.querySelector('[type="submit"]');
    let submitting = false;
    let submitted = false;
    form?.addEventListener('submit', event => {
      event.preventDefault();
      if (submitting || submitted) return;
      if (!form.reportValidity()) return;
      submitting = true;
      if (submitButton) submitButton.disabled = true;
      try {
        dataAdapter.submit(buildInput(new FormData(form)));
        submitted = true;
        dialog.close();
        afterSuccess?.();
        notify('Request submitted. It is now Pending.');
      } catch (error) {
        showFormError(dialog, error.message || 'The request could not be saved.');
      } finally {
        submitting = false;
        if (submitButton?.isConnected) submitButton.disabled = submitted;
      }
    });
  }
  function openReadyMadeDialog() {
    const collectionOptions = COLLECTIONS.map(item => '<option value="' + esc(item[0]) + '">' + esc(item[1]) + '</option>').join('');
    const dialog = openDialog('Ready-Made Card', '<form class="local-request-form" novalidate>' +
      '<label>Select Catalog<select name="collectionId" required><option value="">Choose a collection…</option>' + collectionOptions + '</select></label>' +
      '<label>Title<input name="title" type="text" maxlength="250" placeholder="Enter title..." required></label>' +
      '<fieldset class="local-request-artwork-options"><legend>Optional Artwork</legend><label class="local-request-checkbox"><input name="card" type="checkbox"> <span>Card Artwork — 2:3</span></label>' +
      '<label class="local-request-checkbox"><input name="homeFeature" type="checkbox"> <span>Home Feature Artwork — 16:9</span></label></fieldset>' +
      '<p class="local-request-form-error" data-request-form-error role="alert" hidden></p>' +
      '<footer class="local-requests-dialog-actions"><button type="button" data-request-dialog-close>Cancel</button><button type="submit" class="primary">Submit Request</button></footer></form>',
      'local-request-compose-dialog', { focusSelector: 'select[name="collectionId"]', hideCloseButton: true });
    wireSubmit(dialog, form => ({
      type: 'ready-made-card',
      collectionId: form.get('collectionId'),
      title: form.get('title'),
      requestedArtwork: { card: form.get('card') === 'on', homeFeature: form.get('homeFeature') === 'on' }
    }), renderMyRequests);
  }
  function masterCollectionName(entry) {
    const value = norm(entry.collectionId || entry.collection || entry.category);
    if (['gaming', 'games', 'gaming bookshelf'].includes(value)) return 'Gaming Bookshelf';
    if (['dlc', 'dlcs', 'dlcs & expansions', 'dlcs and expansions'].includes(value)) return 'DLCs & Expansions';
    if (['anime', 'anime library'].includes(value)) return 'Anime Library';
    if (['anime movies', 'anime-movies', 'movies'].includes(value)) return 'Anime Movies';
    return String(entry.collectionId || entry.collection || entry.category || 'Catalog');
  }
  async function loadCatalogEntries() {
    if (!catalogCachePromise) {
      catalogCachePromise = Promise.resolve().then(async () => {
        const source = window.archiveMasterCatalogDataSource;
        if (!source?.listEntries) throw new Error('The local Master Catalog search is unavailable.');
        const result = await source.listEntries();
        if (!Array.isArray(result?.entries)) throw new Error('The Master Catalog returned no entry list.');
        return result.entries.filter(entry => entry && entry.published !== false && String(entry.catalogId || entry.id || '').trim());
      }).catch(error => {
        catalogCachePromise = null;
        throw error;
      });
    }
    return catalogCachePromise;
  }
  function openArtworkDialog() {
    let selected = null;
    let matches = [];
    const dialog = openDialog('Artwork Request', '<form class="local-request-form" novalidate>' +
      '<label>Title<input name="catalogTitle" type="search" maxlength="250" placeholder="Search existing Master Catalog titles..." autocomplete="off" required></label>' +
      '<div class="local-request-catalog-results" data-catalog-results role="listbox" aria-label="Matching Master Catalog entries"><p>Loading the published Master Catalog…</p></div>' +
      '<div class="local-request-selected-catalog" data-selected-catalog aria-live="polite" hidden></div>' +
      '<fieldset class="local-request-artwork-options"><legend>Artwork Aspect Ratio</legend><label class="local-request-radio"><input type="radio" name="artworkAspect" value="card" required> <span>Card Artwork — 2:3</span></label>' +
      '<label class="local-request-radio"><input type="radio" name="artworkAspect" value="homeFeature" required> <span>Home Feature Artwork — 16:9</span></label></fieldset>' +
      '<p class="local-request-form-error" data-request-form-error role="alert" hidden></p>' +
      '<footer class="local-requests-dialog-actions"><button type="button" data-request-dialog-close>Cancel</button><button type="submit" class="primary">Submit Request</button></footer></form>',
      'local-request-compose-dialog local-artwork-request-dialog', { focusSelector: 'input[name="catalogTitle"]', hideCloseButton: true });
    const input = dialog.querySelector('[name="catalogTitle"]');
    const results = dialog.querySelector('[data-catalog-results]');
    const selectedNode = dialog.querySelector('[data-selected-catalog]');
    function renderMatches() {
      selected = null;
      selectedNode.textContent = '';
      selectedNode.hidden = true;
      const query = norm(input.value);
      if (!query) {
        matches = [];
        results.innerHTML = '';
        results.hidden = true;
        return;
      }
      results.hidden = false;
      const all = dialog._catalogEntries || [];
      matches = all.filter(entry => norm(entry.title).includes(query))
        .sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), undefined, { sensitivity: 'base' }));
      results.innerHTML = matches.length ? matches.map((entry, index) => {
        const id = String(entry.catalogId || entry.id);
        const suffix = id.length > 8 ? id.slice(0, 8) : id;
        return '<button type="button" role="option" aria-selected="false" data-catalog-candidate="' + index + '">' +
          '<strong>' + esc(entry.title) + '</strong><small>' + esc(masterCollectionName(entry)) + ' · ' + esc(suffix) + '</small></button>';
      }).join('') : '<p>No matching published catalog entries.</p>';
    }
    input.addEventListener('input', renderMatches);
    results.addEventListener('click', event => {
      const choice = event.target.closest('[data-catalog-candidate]');
      if (!choice) return;
      selected = matches[Number(choice.dataset.catalogCandidate)] || null;
      if (!selected) return;
      results.querySelectorAll('[data-catalog-candidate]').forEach(node => node.setAttribute('aria-selected', String(node === choice)));
      selectedNode.textContent = 'Selected: ' + selected.title + ' · ' + masterCollectionName(selected);
      selectedNode.hidden = false;
    });
    loadCatalogEntries().then(entries => {
      if (!dialog.isConnected) return;
      dialog._catalogEntries = entries;
      renderMatches();
    }).catch(error => {
      if (dialog.isConnected) {
        results.innerHTML = '<p role="status">' + esc(error.message) + '</p>';
        results.hidden = false;
      }
    });
    wireSubmit(dialog, form => ({
      type: 'artwork',
      title: selected?.title || form.get('catalogTitle') || '',
      catalogId: selected?.catalogId || selected?.id || '',
      artworkAspect: form.get('artworkAspect')
    }), renderMyRequests);
  }
  function renderMyRequests() {
    const list = document.querySelector('[data-my-request-list]');
    if (!list) return;
    try {
      const mine = dataAdapter.listMine(LOCAL_REQUESTER.id);
      list.innerHTML = mine.length ? mine.map(requestCardMarkup).join('') :
        '<div class="local-request-empty">You have not submitted any requests yet.</div>';
    } catch (error) {
      list.innerHTML = '<p class="local-request-error" role="alert">' + esc(error.message) + '</p>';
    }
  }
  function setupPage() {
    const page = document.querySelector('.requests-page');
    if (!page) return;
    if (!page.dataset.bound) {
      page.dataset.bound = 'true';
      page.addEventListener('click', event => {
        const button = event.target.closest('[data-request-new]');
        if (!button || !page.contains(button)) return;
        if (button.dataset.requestNew === 'ready-made-card') openReadyMadeDialog();
        if (button.dataset.requestNew === 'artwork') openArtworkDialog();
      });
    }
    renderMyRequests();
  }

  function adminMarkup() {
    return '<section class="local-request-admin" id="local-user-requests-admin" aria-labelledby="local-user-requests-title">' +
      '<header class="local-request-admin-heading"><h2 id="local-user-requests-title">User Requests</h2></header>' +
      '<div class="local-request-admin-tabs" role="tablist" aria-label="Request status groups">' +
      '<button type="button" role="tab" aria-selected="true" class="is-active" data-admin-pane="active">Active <span data-active-count>0</span></button>' +
      '<button type="button" role="tab" aria-selected="false" data-admin-pane="history">History <span data-history-count>0</span></button></div>' +
      '<div class="local-request-admin-tools"><label>Sort by<select data-admin-sort>' +
      '<option value="newest">Newest First</option><option value="oldest">Oldest First</option>' +
      '<option value="username">Username</option><option value="type">Request Type</option></select></label>' +
      '<label>Status<select data-admin-filter></select></label></div>' +
      '<div class="local-request-admin-list" data-admin-list aria-live="polite"></div></section>';
  }
  function currentAdminFilter() {
    return adminPane === 'active' ? activeFilter : historyFilter;
  }
  function setAdminFilter(value) {
    if (adminPane === 'active') activeFilter = value;
    else historyFilter = value;
  }
  function sortRequests(requests) {
    return requests.sort((a, b) => {
      if (adminSort === 'username') return String(a.requester?.displayName || '').localeCompare(String(b.requester?.displayName || ''), undefined, { sensitivity: 'base' }) || String(a.title).localeCompare(String(b.title));
      if (adminSort === 'type') return typeLabel(a.type).localeCompare(typeLabel(b.type)) || String(a.title).localeCompare(String(b.title));
      const difference = new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime();
      return adminSort === 'oldest' ? difference : -difference;
    });
  }
  function adminCardMarkup(request) {
    const collection = collectionValue(request);
    const requester = requesterFor(request);
    return '<article class="local-request-admin-card"><div class="local-request-admin-requester">' +
      '<button type="button" class="local-request-profile-button local-request-avatar-button" data-open-requester="' + esc(request.id) + '" aria-label="View profile for ' + esc(requester.displayName || 'Local Preview User') + '">' +
      avatarMarkup(requester, 38) + '</button><div><button type="button" class="local-request-profile-button local-request-name-button" data-open-requester="' + esc(request.id) + '">' +
      esc(requester.displayName || 'Local Preview User') + '</button><small>Local preview identity</small></div></div>' +
      '<div class="local-request-admin-copy"><h3>' + esc(request.title) + '</h3><p>' + esc(typeLabel(request.type)) +
      (collection ? ' · ' + esc(collection) : '') + ' · ' + esc(dateLabel(request.submittedAt)) + '</p>' +
      '<p>Artwork: ' + esc(requestedArtworkText(request)) + '</p></div><div class="local-request-admin-status">' +
      statusPill(request.status) + '<button type="button" data-review-request="' + esc(request.id) + '">Review Request</button></div></article>';
  }
  function renderAdmin(root) {
    if (!root?.isConnected) return;
    let requests;
    try {
      requests = dataAdapter.list();
    } catch (error) {
      root.querySelector('[data-admin-list]').innerHTML = '<p class="local-request-error" role="alert">' + esc(error.message) + '</p>';
      return;
    }
    const activeCount = requests.filter(item => ['pending', 'approved'].includes(item.status)).length;
    const historyCount = requests.filter(item => ['fulfilled', 'declined'].includes(item.status)).length;
    root.querySelector('[data-active-count]').textContent = String(activeCount);
    root.querySelector('[data-history-count]').textContent = String(historyCount);
    root.querySelectorAll('[data-admin-pane]').forEach(button => {
      const active = button.dataset.adminPane === adminPane;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    const filter = root.querySelector('[data-admin-filter]');
    const options = adminPane === 'active'
      ? [['all', 'All Active'], ['pending', 'Pending'], ['approved', 'Approved']]
      : [['all', 'All History'], ['fulfilled', 'Fulfilled'], ['declined', 'Declined']];
    filter.innerHTML = options.map(item => '<option value="' + item[0] + '">' + item[1] + '</option>').join('');
    filter.value = currentAdminFilter();
    root.querySelector('[data-admin-sort]').value = adminSort;
    const statuses = adminPane === 'active' ? ['pending', 'approved'] : ['fulfilled', 'declined'];
    const chosen = currentAdminFilter();
    const visible = sortRequests(requests.filter(item => statuses.includes(item.status) && (chosen === 'all' || item.status === chosen)));
    root.querySelector('[data-admin-list]').innerHTML = visible.length ? visible.map(adminCardMarkup).join('') :
      '<div class="local-request-empty">No requests in this section.</div>';
  }
  function showProfile(request) {
    const requester = requesterFor(request);
    openDialog('Requester Profile', '<div class="local-request-profile-preview">' +
      avatarMarkup(requester, 74) + '<h3>' + esc(requester.displayName || 'Local Preview User') + '</h3>' +
      '<p>@' + esc(requester.username || 'localpreview') + '</p>' +
      '<p>Local preview identity</p><p class="local-request-profile-note">No online account or private profile information is connected to this prototype.</p>' +
      '</div>',
      'local-request-profile-dialog');
  }
  function possibleMatchesMarkup() {
    return '<section class="local-request-matches"><h3>Possible Master Catalog matches</h3><div data-request-matches role="status">Checking the published catalog…</div></section>';
  }
  function showReview(requestId) {
    const request = dataAdapter.get(requestId);
    if (!request) { notify('This request could not be found.'); return; }
    const requester = requesterFor(request);
    const collection = collectionValue(request);
    const reviewActions = request.status === 'pending'
      ? '<button type="button" class="primary" data-review-action="approve">Approve</button><button type="button" data-review-action="decline">Decline</button>'
      : request.status === 'approved'
        ? '<button type="button" class="primary" data-review-action="fulfill">Mark Fulfilled</button><button type="button" data-review-action="decline">Decline</button>'
        : '';
    const actionFooter = reviewActions
      ? '<footer class="local-requests-dialog-actions local-request-review-actions">' + reviewActions + '</footer>'
      : '';
    const dialog = openDialog('Review Request', '<div class="local-request-review-details">' +
      '<dl><dt>Requested Title</dt><dd>' + esc(request.title) + '</dd>' +
      '<dt>Request Type</dt><dd>' + esc(typeLabel(request.type)) + '</dd>' +
      (collection ? '<dt>Collection</dt><dd>' + esc(collection) + '</dd>' : '') +
      '<dt>Requested Artwork</dt><dd>' + esc(requestedArtworkText(request)) + '</dd>' +
      '<dt>Requested By</dt><dd><button type="button" class="local-request-profile-button local-request-reviewer" data-reviewer-profile>' +
      avatarMarkup(requester, 36) + '<span>' + esc(requester.displayName || 'Local Preview User') + '</span></button></dd>' +
      '<dt>Submitted On</dt><dd>' + esc(dateTimeLabel(request.submittedAt)) + '</dd>' +
      '<dt>Current Status</dt><dd>' + statusPill(request.status) + '</dd></dl>' +
      (request.declineReason ? '<p class="local-request-decline-reason"><strong>Reason:</strong> ' + esc(request.declineReason) + '</p>' : '') +
      (request.type === 'ready-made-card' ? possibleMatchesMarkup() : '') +
      '</div>' + actionFooter,
      'local-request-review-dialog', { closeLabel: 'Close' });
    dialog.addEventListener('click', event => {
      if (event.target.closest('[data-reviewer-profile]')) { showProfile(request); return; }
      const action = event.target.closest('[data-review-action]')?.dataset.reviewAction;
      if (!action) return;
      if (action === 'approve') {
        try {
          dataAdapter.updateStatus(request.id, 'approved');
          dialog.close();
          renderAdmin(adminRoot);
          notify('Request approved. It remains in Active.');
        } catch (error) { notify(error.message); }
      } else if (action === 'decline') {
        dialog.close();
        showDecline(request);
      } else if (action === 'fulfill') {
        dialog.close();
        showFulfill(request);
      }
    });
    if (request.type === 'ready-made-card') {
      loadCatalogEntries().then(entries => {
        if (!dialog.isConnected) return;
        const query = norm(request.title);
        const matches = entries.filter(entry => norm(entry.title).includes(query)).slice(0, 5);
        const target = dialog.querySelector('[data-request-matches]');
        target.innerHTML = matches.length ? '<ul>' + matches.map(entry =>
          '<li><strong>' + esc(entry.title) + '</strong><small>' + esc(masterCollectionName(entry)) + '</small></li>').join('') +
          '</ul>' : '<p>No matching published catalog titles were found.</p>';
      }).catch(error => {
        const target = dialog.isConnected && dialog.querySelector('[data-request-matches]');
        if (target) target.textContent = 'Catalog matching is unavailable: ' + error.message;
      });
    }
  }
  function showDecline(request) {
    const dialog = openDialog('Decline Request', '<form class="local-request-form" novalidate>' +
      '<label>Reason for declining (optional)<textarea name="reason" rows="4" maxlength="1000" placeholder="Give a reason for declining this request..."></textarea></label>' +
      '<p class="local-request-form-error" data-request-form-error role="alert" hidden></p>' +
      '<footer class="local-requests-dialog-actions"><button type="button" data-request-dialog-close>Cancel</button><button type="submit" class="danger">Confirm Decline</button></footer></form>',
      'local-request-decline-dialog', { focusSelector: 'textarea[name="reason"]' });
    dialog.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      const button = dialog.querySelector('[type="submit"]');
      button.disabled = true;
      try {
        const reason = new FormData(event.currentTarget).get('reason') || '';
        dataAdapter.updateStatus(request.id, 'declined', reason);
        dialog.close();
        renderAdmin(adminRoot);
        notify('Request declined.');
      } catch (error) {
        showFormError(dialog, error.message);
        button.disabled = false;
      }
    });
  }
  function showFulfill(request) {
    const dialog = openDialog('Mark Request Fulfilled', '<p>Confirm that the requested card or artwork has already been supplied through the existing management tools.</p>' +
      '<p>This only updates the request status. It will not publish or change catalog content.</p>' +
      '<footer class="local-requests-dialog-actions"><button type="button" data-request-dialog-close>Cancel</button><button type="button" class="primary" data-confirm-fulfilled>Confirm Fulfilled</button></footer>',
      'local-request-fulfill-dialog');
    dialog.querySelector('[data-confirm-fulfilled]').addEventListener('click', () => {
      try {
        dataAdapter.updateStatus(request.id, 'fulfilled');
        dialog.close();
        renderAdmin(adminRoot);
        notify('Request moved to History as Fulfilled.');
      } catch (error) {
        notify(error.message);
      }
    });
  }
  function setupAdmin(root) {
    if (!root || !window.archiveCatalogManagement?.isEnabled()) return;
    adminRoot = root;
    if (!root.dataset.bound) {
      root.dataset.bound = 'true';
      root.addEventListener('click', event => {
        const pane = event.target.closest('[data-admin-pane]');
        if (pane) {
          adminPane = pane.dataset.adminPane;
          renderAdmin(root);
          return;
        }
        const profile = event.target.closest('[data-open-requester]');
        if (profile) {
          const request = dataAdapter.get(profile.dataset.openRequester);
          if (request) showProfile(request);
          return;
        }
        const review = event.target.closest('[data-review-request]');
        if (review) showReview(review.dataset.reviewRequest);
      });
      root.addEventListener('change', event => {
        if (event.target.matches('[data-admin-sort]')) adminSort = event.target.value;
        if (event.target.matches('[data-admin-filter]')) setAdminFilter(event.target.value);
        renderAdmin(root);
      });
    }
    renderAdmin(root);
  }

  window.addEventListener('hashchange', () => {
    if (location.hash.slice(1).split('?')[0] !== 'requests') {
      document.querySelectorAll('dialog.local-requests-dialog[open]').forEach(dialog => dialog.close());
    }
  });
  window.addEventListener('storage', event => {
    if (event.key !== STORAGE_KEY) return;
    renderMyRequests();
    renderAdmin(adminRoot);
  });
  window.addEventListener('archive-local-profile-changed', () => {
    renderMyRequests();
    renderAdmin(adminRoot);
  });

  window.archiveRequestsUi = Object.freeze({ pageMarkup, setupPage, adminMarkup, setupAdmin });
})();
