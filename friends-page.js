(function () {
  'use strict';

  /* v598 Friends Phase 1: real server data (friends-phase1.sql).
     Layout/markup unchanged from the polished preview; only the data
     source changed. Offline or signed out shows an empty state with a
     sign-in note instead of fake people. Message stays disabled (Phase 2). */
  const FRIEND_COLLECTIONS = Object.freeze([
    { id: 'games', label: 'Gaming Bookshelf', keys: ['games'] },
    { id: 'game_dlc', label: 'DLCs & Expansions', keys: ['game_dlc', 'dlc', 'dlcs', 'DLCs & Expansions'] },
    { id: 'anime', label: 'Anime', keys: ['anime'] },
    { id: 'anime_movies', label: 'Anime Movies', keys: ['anime_movies', 'anime-movies', 'movies'] }
  ]);
  const PERSON_BY_ID = new Map();
  let state = { friends: [], incoming: [], outgoing: [] };
  let searchResultIds = [];
  let friendsLoadedFor = '';
  let friendsLoading = false;
  let friendsLoadError = '';
  let friendsSearchedFor = null;
  let friendsSearchTimer = 0;
  let friendsSearchSeq = 0;
  let friendsRequestTab = 'friend-requests';
  let friendsUserSearch = '';
  let selectedFriendId = '';
  let friendsPageView = { kind: 'friends' };
  let friendsArchiveFilter = '';
  let friendsArchiveSort = 'title';
  let friendsArchiveNavigationStack = [];
  const friendsArchiveRelatedCollapsed = new Set();
  const friendsArchiveRelatedExpanded = new Set();

  function friendsOnline() {
    return !!(window.archiveOnline?.enabled?.() && window.archiveOnline?.signedIn);
  }

  function friendsErrorText(error) {
    const message = String(error?.message || error || '');
    if (/list_friends|search_users|friend_request|remove_friend|get_friend|publish_my_summary|schema cache|does not exist/i.test(message)) {
      return 'Friends setup is not finished online yet. Run friends-phase1.sql in Supabase, then reopen this page.';
    }
    return message || 'Friends could not be loaded.';
  }

  function personFromRow(row) {
    if (!row || !row.id) return null;
    const lastSeen = row.last_seen_at || null;
    const seenAt = Date.parse(lastSeen || '');
    const username = String(row.username || '').trim() || ('user-' + String(row.id).slice(0, 8));
    return {
      id: row.id,
      displayName: String(row.display_name || '').trim() || username,
      username,
      avatar: typeof row.avatar === 'string' && row.avatar.trim() ? row.avatar : null,
      online: Number.isFinite(seenAt) && Date.now() - seenAt < 120000,
      lastSeenAt: lastSeen,
      age: Number(row.age) || 1,
      rarity: row.rarity || null,
      equippedRarityEmblem: row.equipped_rarity || row.rarity || null,
      title: row.title_id ? { id: row.title_id, name: row.title_name || row.title_id, rarity: row.title_rarity || null } : null,
      relationship: row.relationship || 'none',
      stats: {
        gaming: Number(row.games_count) || 0,
        games: Number(row.games_count) || 0,
        dlcs: Number(row.dlcs_count) || 0,
        anime: Number(row.anime_count) || 0,
        animeMovies: Number(row.anime_movies_count) || 0,
        episodesWatched: Number(row.episodes_watched) || 0,
        trophies: Number(row.trophies_count) || 0,
        totalEntries: Number(row.total_entries) || 0,
        gamesCompleted: Number(row.games_completed) || 0,
        animeCompleted: Number(row.anime_completed) || 0,
        playWatchMinutes: Number(row.play_watch_minutes) || 0,
        hasRecordedTime: row.has_recorded_time === true
      }
    };
  }

  function registerPerson(row) {
    const person = personFromRow(row);
    if (!person) return null;
    const existing = PERSON_BY_ID.get(person.id);
    if (existing?.collections) person.collections = existing.collections;
    if (existing?.collectionAccess) person.collectionAccess = existing.collectionAccess;
    PERSON_BY_ID.set(person.id, person);
    return person;
  }

  function refreshFriendsView() {
    if (!lastRoot || !document.body.classList.contains('friends-page-active')) return;
    if (friendsPageView.kind === 'friends') updateTabContent(lastRoot);
    else renderFriendPage(lastRoot);
  }

  async function loadFriends(force) {
    if (!friendsOnline()) {
      state = { friends: [], incoming: [], outgoing: [] };
      searchResultIds = [];
      friendsLoadedFor = '';
      friendsLoadError = '';
      return;
    }
    const userId = window.archiveOnline.userId;
    if (friendsLoading || (!force && friendsLoadedFor === userId)) return;
    friendsLoading = true;
    try {
      const rows = await window.archiveOnline.listFriends();
      const next = { friends: [], incoming: [], outgoing: [] };
      for (const row of rows || []) {
        const person = registerPerson(row);
        if (!person) continue;
        if (row.relationship === 'friend') next.friends.push(person.id);
        else if (row.relationship === 'incoming') next.incoming.push(person.id);
        else if (row.relationship === 'outgoing') next.outgoing.push(person.id);
      }
      state = next;
      if (!state.friends.includes(selectedFriendId)) selectedFriendId = state.friends[0] || '';
      friendsLoadedFor = userId;
      friendsLoadError = '';
    } catch (error) {
      friendsLoadError = friendsErrorText(error);
      console.warn('Friends could not be loaded:', error);
    } finally {
      friendsLoading = false;
      refreshFriendsView();
    }
  }

  function ensureFriendsLoaded() {
    if (friendsOnline() && friendsLoadedFor !== window.archiveOnline.userId) loadFriends(false);
  }

  async function runUserSearch(query) {
    if (!friendsOnline()) { searchResultIds = []; return; }
    const seq = ++friendsSearchSeq;
    try {
      const rows = await window.archiveOnline.searchUsers(query);
      if (seq !== friendsSearchSeq) return;
      searchResultIds = (rows || []).map(row => registerPerson(row)?.id).filter(Boolean);
      friendsSearchedFor = String(query || '');
      friendsLoadError = '';
    } catch (error) {
      if (seq !== friendsSearchSeq) return;
      searchResultIds = [];
      friendsLoadError = friendsErrorText(error);
      console.warn('User search failed:', error);
    }
    const results = lastRoot?.querySelector('.friends-user-results');
    if (results) results.innerHTML = findUsersResultsMarkup(friendsUserSearch);
    scheduleFriendsRequestListLimit(lastRoot);
  }

  function scheduleUserSearch() {
    clearTimeout(friendsSearchTimer);
    friendsSearchTimer = setTimeout(() => runUserSearch(friendsUserSearch), 300);
  }

  function unwrapArchive(value) {
    let archive = Array.isArray(value) ? value[0] : value;
    if (archive && typeof archive === 'object') {
      if (archive.data && typeof archive.data === 'object' && !Array.isArray(archive.entries)) archive = archive.data;
      else if (archive.archive && typeof archive.archive === 'object') archive = archive.archive;
    }
    return archive && typeof archive === 'object' ? archive : null;
  }

  const COLLECTION_ALIASES = {
    games: 'games', game: 'games', gaming: 'games',
    game_dlc: 'game_dlc', dlc: 'game_dlc', dlcs: 'game_dlc', 'game dlcs': 'game_dlc', 'dlcs & expansions': 'game_dlc',
    anime: 'anime',
    anime_movies: 'anime_movies', 'anime-movies': 'anime_movies', 'anime movies': 'anime_movies', movies: 'anime_movies', movie: 'anime_movies'
  };
  function collectionTypeOf(value) {
    return COLLECTION_ALIASES[String(value || '').trim().toLowerCase()] || null;
  }

  function collectionsFromArchive(rawArchive) {
    const collections = { games: [], game_dlc: [], anime: [], anime_movies: [] };
    const archive = unwrapArchive(rawArchive);
    if (!archive) return collections;
    const typeByCategory = new Map();
    for (const category of Array.isArray(archive.categories) ? archive.categories : []) {
      const type = collectionTypeOf(category?.type) || collectionTypeOf(category?.id) || collectionTypeOf(category?.name);
      if (category?.id && type) typeByCategory.set(category.id, type);
      if (category?.name && type) typeByCategory.set(category.name, type);
    }
    const franchiseName = new Map((Array.isArray(archive.franchises) ? archive.franchises : [])
      .filter(item => item?.id).map(item => [item.id, item.name || '']));
    let entries = Array.isArray(archive.entries) ? archive.entries : [];
    if (!entries.length && archive.collections && typeof archive.collections === 'object') {
      entries = Object.entries(archive.collections).flatMap(([key, value]) =>
        (Array.isArray(value) ? value : value?.entries || []).map(entry => ({ category: key, ...entry })));
    }
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const type = collectionTypeOf(entry.category) || typeByCategory.get(entry.category) ||
        collectionTypeOf(entry.collectionId) || collectionTypeOf(entry.categoryId) ||
        collectionTypeOf(entry.collection) || collectionTypeOf(entry.type);
      if (!type) continue;
      collections[type].push({
        ...entry,
        category: type,
        franchise: entry.franchise || franchiseName.get(entry.franchiseId) || '',
        coverImage: typeof entry.coverImage === 'string' && !entry.coverImage.startsWith('data:') ? entry.coverImage : '',
        homeFeatureImage: ''
      });
    }
    return collections;
  }

  async function loadPersonDetails(id) {
    if (!friendsOnline() || !id) return;
    try {
      /* v606: relationship comes from get_friend_profile, not only the
         local friends list. Opening a friend via Find Users
         (directoryPreview) or before list_friends finished used to
         skip the archive fetch entirely, leaving "No collection data"
         even for accepted friends. */
      const row = await window.archiveOnline.getFriendProfile(id).catch(() => null);
      const person = row ? registerPerson(row) : PERSON_BY_ID.get(id);
      if (!person) return;
      const relationship = row?.relationship || person.relationship || '';
      const canView = relationship === 'friend' || relationship === 'self' || state.friends.includes(id);
      if (!canView) {
        person.collectionAccess = relationship === 'incoming' ? 'incoming'
          : relationship === 'outgoing' ? 'outgoing' : 'not-friend';
      } else {
        person.collectionAccess = 'loading';
        const archive = unwrapArchive(await window.archiveOnline.getFriendArchive(id).catch(error => {
          console.warn('Friend archive could not be loaded:', error);
          return null;
        }));
        if (archive) {
          person.collections = collectionsFromArchive(archive);
          person.collectionAccess = 'ready';
          /* v642: catalog-added entries carry no coverImage of their
             own; make sure Master Catalog artwork records are loaded
             so their covers resolve on friend cards/details too. */
          const needsCatalogArt = Object.values(person.collections).some(entries =>
            entries.some(entry => !entry.coverImage && (entry.masterCatalogId || entry.catalogSourceId)));
          if (needsCatalogArt && typeof window.archiveRefreshCatalogArtwork === 'function') {
            window.archiveRefreshCatalogArtwork().catch(() => {});
          }
        } else {
          person.collectionAccess = 'unavailable';
        }
      }
      if (friendsPageView.personId === id && friendsPageView.kind !== 'friends') {
        renderFriendPage(lastRoot);
      }
    } catch (error) {
      console.warn('Friend profile could not be loaded:', error);
    }
  }

  let ownerProfilePerson = null;
  let lastRoot = null;
  let friendsRequestResizeObserver = null;
  let friendsRequestObservedNodes = [];
  let friendsRequestLayoutFrame = 0;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
  }

  function formatFriendsNumber(value) {
    const number = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() ? Number(value) : NaN);
    return Number.isFinite(number) ? number.toLocaleString('en-US') : '—';
  }

  function unreadMessageCount(personId) {
    try {
      const provider = window.archiveMessagingUnreadProvider;
      if (!provider || typeof provider.getUnreadCount !== 'function') return 0;
      const count = Number(provider.getUnreadCount(personId));
      return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    } catch {
      return 0;
    }
  }

  function messageButtonMarkup(person) {
    const unread = unreadMessageCount(person.id);
    const label = unread ? 'Message, ' + formatFriendsNumber(unread) + ' unread ' + (unread === 1 ? 'message' : 'messages') : 'Message';
    return '<button type="button" class="friends-message" data-friends-message-id="' + esc(person.id) + '" aria-label="' + esc(label) + '" disabled>Message' +
      (unread ? '<span class="friends-message-unread-dot" aria-hidden="true"></span>' : '') + '</button>';
  }

  function totalUnreadMessages(friends) {
    return friends.reduce((total, person) => total + unreadMessageCount(person.id), 0);
  }

  function personAvatar(person, size) {
    const pixels = Number(size) || 48;
    const avatar = person && typeof person.avatar === 'string' ? person.avatar : '';
    const embeddedRim = avatar.startsWith('assets/friends-reference/') ? 1.22 : false;
    const frame = window.archiveAvatarFrames?.frameMarkup?.(avatar, person?.avatarCrop, pixels, 'friends-avatar', {
      sizeProperty: '--friends-avatar-size',
      embeddedRim
    });
    if (frame) return frame;
    const fallback = avatar
      ? '<img src="' + esc(avatar) + '" alt="" draggable="false">'
      : '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.6"></circle><path d="M4.5 20.5c.6-3.7 3.2-5.8 7.5-5.8s6.9 2.1 7.5 5.8"></path></svg>';
    return '<span class="friends-avatar" style="--friends-avatar-size:' + pixels + 'px" aria-hidden="true">' + fallback + '</span>';
  }

  function personStatus(person) {
    return '<span class="friends-presence ' + (person.online ? 'is-online' : 'is-offline') + '"><i aria-hidden="true"></i>' +
      (person.online ? 'Online' : 'Offline') + '</span>';
  }

  function personCard(person, selected) {
    return '<button type="button" class="friends-card ' + (selected ? 'is-selected' : '') + '" data-friends-select="' + esc(person.id) +
      '" aria-pressed="' + (selected ? 'true' : 'false') + '">' + personAvatar(person, 98) +
      '<span class="friends-card-copy"><strong>' + esc(person.displayName) + '</strong><span class="friends-username">@' +
      esc(person.username) + '</span>' + personStatus(person) + '</span>' +
      '<span class="friends-card-age"><span>AGE</span><strong>' + esc(formatFriendsNumber(person.age)) + '</strong></span></button>';
  }

  function friendCardsMarkup(query) {
    const needle = String(query || '').trim().toLowerCase();
    const friends = state.friends.map(id => PERSON_BY_ID.get(id)).filter(Boolean).filter(person =>
      !needle || (person.displayName + ' ' + person.username).toLowerCase().includes(needle));
    if (!friends.length) return '<div class="friends-empty" role="status">' +
      (!friendsOnline() ? 'Sign in online to see your real friends.'
        : friendsLoading ? 'Loading friends…'
        : friendsLoadError ? esc(friendsLoadError)
        : state.friends.length ? 'No friends match this search.' : 'No friends yet. Find users and send a request.') + '</div>';
    return friends.map(person => personCard(person, person.id === selectedFriendId)).join('');
  }

  function profileStatIcon(kind) {
    if (kind === 'gaming') return '<img src="assets/icons/games.png" alt="" aria-hidden="true" draggable="false">';
    if (kind === 'anime' || kind === 'episodes') return '<img src="assets/icons/anime.png" alt="" aria-hidden="true" draggable="false">';
    if (kind === 'trophies') return '<img src="assets/icons/trophies.png" alt="" aria-hidden="true" draggable="false">';
    if (kind === 'time') return '<img src="assets/icons/activity.png" alt="" aria-hidden="true" draggable="false">';
    if (kind === 'entries') return '<img src="assets/icons/total-entries.png" alt="" aria-hidden="true" draggable="false">';
    return '<svg viewBox="0 0 26 26" aria-hidden="true"><path d="M7 4h12v4c0 4.5-2.4 7-6 7s-6-2.5-6-7zM7 6H4v2c0 3 1.4 4.5 4 5M19 6h3v2c0 3-1.4 4.5-4 5M13 15v5M9 22h8M10 20h6"/></svg>';
  }

  function profileStats(person) {
    const stats = person.stats || {};
    return '<div class="friends-profile-stats" aria-label="Statistics">' +
      [['gaming', 'Games', stats.gaming], ['anime', 'Anime', stats.anime], ['entries', 'Total Entries', stats.totalEntries]].map(([kind, label, value]) =>
        '<div class="friends-profile-stat"><span class="friends-profile-stat-icon">' + profileStatIcon(kind) +
        '</span><span class="friends-profile-stat-copy"><span class="friends-profile-stat-heading">' + label + '</span><strong>' + esc(formatFriendsNumber(value)) + '</strong></span></div>').join('') + '</div>';
  }

  function profileTitleMarkup(person) {
    const title = canonicalEquippedFriendTitle(person);
    return title ? '<div class="friends-profile-title">' + esc(title.name) + '</div>' : '';
  }

  function profilePanelMarkup(person) {
    if (!person) return '<section class="friends-panel friends-profile-panel" aria-labelledby="friends-profile-heading"><header class="friends-profile-heading-row"><h2 id="friends-profile-heading">Friend Profile</h2></header><div class="friends-empty">Select a friend to view their profile.</div></section>';
    const rarityEmblem = friendRarityEmblemMarkup(person);
    return '<section class="friends-panel friends-profile-panel" aria-labelledby="friends-profile-heading"><header class="friends-profile-heading-row"><h2 id="friends-profile-heading">Friend Profile</h2>' + personStatus(person) + '</header>' +
      '<div class="friends-profile-identity">' + personAvatar(person, 126) + '<div class="friends-profile-copy"><div class="friends-profile-name-line"><strong>' + esc(person.displayName) +
      '</strong></div><span class="friends-username">@' + esc(person.username) + '</span>' +
      '<span class="friends-profile-age"><span>AGE</span><strong>' + esc(formatFriendsNumber(person.age)) + '</strong></span>' + profileTitleMarkup(person) + '</div>' +
      '<div class="friend-profile-rarity-slot">' + rarityEmblem + '</div></div>' +
      '<div class="friends-profile-divider" aria-hidden="true"></div>' + profileStats(person) +
      '<div class="friends-profile-actions"><button type="button" class="friends-view-profile" data-friends-open-profile="' + esc(person.id) + '">View Profile</button>' +
      messageButtonMarkup(person) + '</div></section>';
  }

  function requestRow(person, direction) {
    const actions = direction === 'incoming'
      ? '<span class="friends-request-actions"><button type="button" class="primary" data-friends-action="accept" data-friends-id="' + esc(person.id) + '">✓ Accept</button><button type="button" data-friends-action="decline" data-friends-id="' + esc(person.id) + '">× Decline</button></span>'
      : '<span class="friends-request-actions"><button type="button" data-friends-action="cancel" data-friends-id="' + esc(person.id) + '">Cancel</button></span>';
    return '<article class="friends-request-row">' + personAvatar(person, 56) + '<span class="friends-request-copy"><strong>' + esc(person.displayName) +
      '</strong><span class="friends-username">@' + esc(person.username) + '</span></span>' + actions + '</article>';
  }

  function requestsPanelContentMarkup() {
    if (friendsRequestTab === 'find-users') {
      return '<label class="friends-search-label friends-user-search-label"><span class="sr-only">Search users</span><input type="search" data-friends-user-search value="' + esc(friendsUserSearch) + '" placeholder="Search users..." autocomplete="off"></label>' +
        '<div class="friends-user-results" aria-live="polite">' + findUsersResultsMarkup(friendsUserSearch) + '</div>';
    }
    const incoming = state.incoming.map(id => PERSON_BY_ID.get(id)).filter(Boolean);
    const outgoing = state.outgoing.map(id => PERSON_BY_ID.get(id)).filter(Boolean);
    const incomingMarkup = incoming.length
      ? '<div class="friends-request-list" role="region" tabindex="0" aria-label="Incoming friend requests">' + incoming.map(person => requestRow(person, 'incoming')).join('') + '</div>'
      : '<div class="friends-empty friends-empty-compact" role="status">No incoming requests.</div>';
    const outgoingMarkup = outgoing.length
      ? '<section class="friends-request-group" aria-label="Outgoing friend requests"><h3>Outgoing</h3><div class="friends-request-list">' + outgoing.map(person => requestRow(person, 'outgoing')).join('') + '</div></section>'
      : '';
    return incomingMarkup + outgoingMarkup;
  }

  function requestsPanelMarkup() {
    return '<section class="friends-panel friends-requests-panel" aria-label="Friend requests and user discovery">' +
      '<div class="friends-connection-tabs" role="tablist" aria-label="Friends tools">' +
      '<button type="button" role="tab" class="friends-connection-tab' + (friendsRequestTab === 'friend-requests' ? ' is-active' : '') + '" data-friends-subview="friend-requests" aria-selected="' + (friendsRequestTab === 'friend-requests' ? 'true' : 'false') + '" aria-controls="friends-subview-panel" tabindex="' + (friendsRequestTab === 'friend-requests' ? '0' : '-1') + '">Friend Requests</button>' +
      '<button type="button" role="tab" class="friends-connection-tab' + (friendsRequestTab === 'find-users' ? ' is-active' : '') + '" data-friends-subview="find-users" aria-selected="' + (friendsRequestTab === 'find-users' ? 'true' : 'false') + '" aria-controls="friends-subview-panel" tabindex="' + (friendsRequestTab === 'find-users' ? '0' : '-1') + '">Find Users</button>' +
      '</div><div class="friends-subview-content" id="friends-subview-panel" role="tabpanel">' + requestsPanelContentMarkup() + '</div></section>';
  }

  function friendsTabMarkup() {
    const selected = PERSON_BY_ID.get(selectedFriendId);
    return '<div class="friends-main-grid">' + summaryMarkup() + '<section class="friends-panel friends-list-panel" aria-labelledby="friends-list-heading">' +
      '<label class="friends-search-label"><span class="sr-only">Search friends</span><input type="search" data-friends-search placeholder="Search friends by name or @username..." autocomplete="off"></label>' +
      '<div class="friends-grid" role="region" tabindex="0" aria-label="Friends list" aria-live="polite">' + friendCardsMarkup('') + '</div></section>' +
      '<aside class="friends-side-column">' + profilePanelMarkup(selected) + requestsPanelMarkup() + '</aside></div>';
  }

  function requestStateLabel(id) {
    if (state.friends.includes(id)) return 'Friends';
    if (state.incoming.includes(id)) return 'Incoming Request';
    if (state.outgoing.includes(id)) return 'Request Sent';
    return '';
  }


  /* v617: send/accept also inside the profile popup. On mobile the
     popup is where Klaus lands from Find Users and it had no request
     button at all; list buttons could also overflow/clip. */
  function relationshipActionMarkup(person, extraClass) {
    const relationship = requestStateLabel(person.id);
    const cls = extraClass ? ' class="' + extraClass + '"' : '';
    if (relationship === 'Friends') return '';
    if (relationship === 'Incoming Request') return '<button type="button"' + cls + ' data-friends-action="accept" data-friends-id="' + esc(person.id) + '">Accept Request</button>';
    if (relationship === 'Request Sent') return '<button type="button"' + cls + ' data-friends-action="cancel" data-friends-id="' + esc(person.id) + '">Cancel Request</button>';
    return '<button type="button"' + cls + ' data-friends-action="send" data-friends-id="' + esc(person.id) + '">Send Friend Request</button>';
  }

  function userResultMarkup(person) {
    const relationship = requestStateLabel(person.id);
    const action = relationship === 'Friends'
      ? '<button type="button" data-friends-action="remove" data-friends-id="' + esc(person.id) + '">Remove Friend</button>'
      : relationship === 'Incoming Request'
        ? '<button type="button" class="primary" data-friends-action="accept" data-friends-id="' + esc(person.id) + '">Accept Request</button>'
        : relationship === 'Request Sent'
          ? '<button type="button" data-friends-action="cancel" data-friends-id="' + esc(person.id) + '">Cancel Request</button>'
          : '<button type="button" class="primary" data-friends-action="send" data-friends-id="' + esc(person.id) + '">Send Friend Request</button>';
    return '<article class="friends-user-result">' + personAvatar(person, 48) + '<span class="friends-user-result-copy"><strong>' + esc(person.displayName) +
      '</strong><span class="friends-username">@' + esc(person.username) + '</span>' + personStatus(person) + '</span>' +
      '<span class="friends-user-result-actions"><button type="button" data-friends-open-directory-profile="' + esc(person.id) + '">View Profile</button>' +
      action + '</span></article>';
  }

  function findUsersResultsMarkup(query) {
    if (!friendsOnline()) return '<div class="friends-empty" role="status">Sign in online to find real users.</div>';
    if (friendsLoadError) return '<div class="friends-empty" role="status">' + esc(friendsLoadError) + '</div>';
    if (friendsSearchedFor === null) return '<div class="friends-empty" role="status">Loading users…</div>';
    const results = searchResultIds.map(id => PERSON_BY_ID.get(id)).filter(Boolean);
    if (!results.length) return '<div class="friends-empty" role="status">' +
      (String(query || '').trim() ? 'No users match this search.' : 'No other users yet.') + '</div>';
    return results.map(userResultMarkup).join('');
  }

  function currentFriendForPage(id) {
    const person = PERSON_BY_ID.get(id || selectedFriendId);
    return person && state.friends.includes(person.id) ? person : null;
  }

  function currentPersonForPage() {
    if (friendsPageView.kind.startsWith('owner-')) return ownerProfilePerson;
    if (friendsPageView.directoryPreview === true) {
      return PERSON_BY_ID.get(friendsPageView.personId) || null;
    }
    return currentFriendForPage(friendsPageView.personId);
  }

  function friendCollectionDefinition(id) {
    return FRIEND_COLLECTIONS.find(collection => collection.id === id) || null;
  }

  function friendCollectionData(person, definition) {
    const source = person && person.collections;
    if (!source || typeof source !== 'object') return { available: false, entries: [] };
    let value;
    if (Array.isArray(source)) {
      value = source.find(collection => collection && typeof collection === 'object' &&
        definition.keys.includes(collection.id || collection.type || collection.name));
    } else {
      for (const key of definition.keys) {
        if (Object.prototype.hasOwnProperty.call(source, key)) {
          value = source[key];
          break;
        }
      }
    }
    if (Array.isArray(value)) return { available: true, entries: value.filter(entry => entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.title === 'string' && entry.title.trim()) };
    if (!value || typeof value !== 'object' || value.available === false || !Array.isArray(value.entries)) return { available: false, entries: [] };
    return { available: true, entries: value.entries.filter(entry => entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.title === 'string' && entry.title.trim()) };
  }

  function friendEntryArtwork(entry, kind) {
    const artwork = entry && entry.artwork && typeof entry.artwork === 'object' ? entry.artwork : {};
    const source = kind === 'feature'
      ? (entry.homeFeatureArtwork || entry.homeFeatureImage || entry.homeFeature || artwork.homeFeature || artwork.feature)
      : (entry.cardArtwork || entry.coverImage || entry.cover || artwork.card || artwork.cover || (typeof entry.artwork === 'string' ? entry.artwork : ''));
    return typeof source === 'string' ? source.trim() : '';
  }

  function canonicalEquippedFriendTitle(person) {
    const supplied = person && person.title && typeof person.title === 'object' ? person.title : null;
    const id = supplied && typeof supplied.id === 'string' ? supplied.id.trim() : '';
    if (!id) return null;
    const canonicalTitles = typeof window.progressionAllTitles === 'function' ? window.progressionAllTitles() : [];
    const canonical = canonicalTitles.find(item => item && item.id === id) || null;
    if (!canonical) return null;
    const artwork = typeof canonical.artwork === 'string' ? canonical.artwork.trim() : '';
    return { id: canonical.id, name: canonical.name, rarity: canonical.rarity, description: canonical.description || '', artwork };
  }

  function friendTitleArtMarkup(title) {
    if (!title || typeof title !== 'object') return '';
    // v633: full supplied panel art, or the rarity placeholder panel
    // (emblem + name + divider + subtitle) until Klaus supplies it.
    if (typeof window.progressionTitlePanelMarkup === 'function') {
      return window.progressionTitlePanelMarkup(title, 'friend-equipped-title-panel');
    }
    const artwork = typeof title.artwork === 'string' ? title.artwork.trim() : '';
    return artwork ? '<img class="friend-equipped-title-art-image" src="' + esc(artwork) + '" alt="' + esc(title.name || 'Equipped Title') + ' artwork" loading="lazy">' : '';
  }

  function friendTopNavigation(backKind, backLabel, pageLabel) {
    return '<nav class="friend-archive-nav" aria-label="Friend archive navigation"><button type="button" data-friends-back="' + backKind + '">' +
      esc(backLabel) + '</button><span class="friend-archive-page-label">' + esc(pageLabel) + '</span></nav>';
  }

  function friendCompletedHours(stats) {
    if (!stats || stats.hasRecordedTime === false) return '—';
    const minutes = Number(stats.playWatchMinutes);
    return Number.isFinite(minutes) && minutes >= 0 ? Math.floor(minutes / 60).toLocaleString('en-US') + 'H' : '—';
  }

  function friendRarityEmblemMarkup(person) {
    const selectedRarity = typeof person.equippedRarityEmblem === 'string' ? person.equippedRarityEmblem.trim() : '';
    return selectedRarity && typeof window.progressionRarityImageMarkup === 'function'
      ? window.progressionRarityImageMarkup(selectedRarity, 'friend-profile-rarity-emblem', true) : '';
  }

  function friendAgeRarityMarkup(person) {
    return '<span class="friend-profile-age"><span>AGE</span><strong>' + esc(formatFriendsNumber(person.age)) + '</strong></span>';
  }

  function friendExpandedStatsMarkup(person) {
    const stats = person.stats && typeof person.stats === 'object' ? person.stats : {};
    const values = [
      ['gaming', ['Games'], stats.games === undefined ? stats.gaming : stats.games, false],
      ['episodes', ['Episodes Watched'], stats.episodesWatched, false],
      ['trophies', ['Trophies'], stats.trophies, false],
      ['gaming', ['Games', 'Completed'], stats.gamesCompleted, false],
      ['anime', ['Anime', 'Completed'], stats.animeCompleted, false],
      ['time', ['Total Play/', 'Watch Time'], friendCompletedHours(stats), true]
    ];
    return '<div class="friend-profile-statistics" aria-label="Collection statistics">' + [values.slice(0, 3), values.slice(3)].map((row, index) =>
      '<div class="friend-archive-stats-row" aria-label="Statistics row ' + (index + 1) + '">' + row.map(([kind, labelLines, value, formatted]) =>
        '<div class="friends-profile-stat" role="group" aria-label="' + esc(labelLines.join(' ')) + '"><span class="friends-profile-stat-icon">' + profileStatIcon(kind) +
        '</span><strong>' + esc(formatted ? value : formatFriendsNumber(value)) + '</strong><span class="friends-profile-stat-copy"><span class="friends-profile-stat-heading">' +
        labelLines.map(line => '<span>' + esc(line) + '</span>').join('') + '</span></span></div>').join('') + '</div>').join('') + '</div>';
  }

  function friendProfilePageMarkup(person) {
    const owner = person.owner === true;
    const title = canonicalEquippedFriendTitle(person);
    const titleArt = friendTitleArtMarkup(title);
    const titlePanelContent = titleArt || (title ? '' : '<span class="friend-equipped-title-empty">No Title Equipped</span>');
    const rarityEmblem = friendRarityEmblemMarkup(person);
    return '<aside class="friends-panel friend-profile-summary' + (owner ? ' friend-owner-profile' : '') + '" aria-label="' + (owner ? 'My Profile' : 'Friend Profile') + '">' +
      (owner ? '' : '<button type="button" class="friend-profile-close" data-friends-close-profile aria-label="Close friend profile">\u00d7</button>') +
      '<header class="friend-profile-identity"><span class="friend-archive-avatar">' + personAvatar(person, 110) + '</span>' +
      '<div class="friend-archive-identity-copy"><strong>' + esc(person.displayName) + '</strong><span class="friends-username">@' + esc(person.username) + '</span>' +
      friendAgeRarityMarkup(person) + '<div class="friend-profile-status-row">' + personStatus(person) + '</div></div><div class="friend-profile-rarity-slot">' + rarityEmblem + '</div>' +
      (owner ? '<div class="friend-profile-identity-actions"><button type="button" class="friend-owner-edit-profile" data-owner-edit-profile>Edit Profile</button></div>' : '') + '</header>' +
      '<section class="friend-profile-equipped-title" aria-label="Equipped Title">' +
      '<div class="friend-equipped-title-art">' + titlePanelContent + '</div></section>' +
      friendExpandedStatsMarkup(person) +
      '<div class="friends-profile-actions"><button type="button" class="friends-view-profile" data-friends-view-collection>View Collection</button>' +
      (owner ? '' : relationshipActionMarkup(person, 'friends-mobile-request-action')) +
      messageButtonMarkup(person) + '</div></aside>';
  }

  function friendEntryDetailPageMarkup(person, definition, entry) {
    if (!entry) return '<div class="friends-empty friend-archive-empty" role="status">This entry is not available in this profile.</div>';
    const collections = Object.fromEntries(FRIEND_COLLECTIONS.map(collection => [
      collection.id,
      friendCollectionData(person, collection).entries.map(item => ({
        ...item,
        coverImage: friendEntryArtwork(item, 'card'),
        homeFeatureImage: friendEntryArtwork(item, 'feature')
      }))
    ]));
    const rendered = window.archiveProfileCollectionUi?.renderDetail(collections, definition.id, friendsPageView.entryIndex, {
      personId: person.id,
      owner: person.owner === true,
      collapsed: [...friendsArchiveRelatedCollapsed],
      expanded: [...friendsArchiveRelatedExpanded]
    });
    if (!rendered || typeof rendered.html !== 'string' || !rendered.html) {
      return '<div class="friends-empty friend-archive-empty" role="status">This entry is not available in this profile.</div>';
    }
    const template = document.createElement('template');
    template.innerHTML = rendered.html;
    const owner = person.owner === true;
    template.content.querySelectorAll('[data-open-entry]').forEach(control => {
      const id = control.getAttribute('data-open-entry');
      const target = rendered.relatedEntries && rendered.relatedEntries[id];
      control.removeAttribute('data-open-entry');
      if (target) {
        control.dataset.friendsRelatedCollection = target.collectionId;
        control.dataset.friendsRelatedIndex = String(target.index);
      } else {
        control.setAttribute('aria-disabled', 'true');
        if ('disabled' in control) control.disabled = true;
      }
    });
    template.content.querySelectorAll('[data-open-related-entry]').forEach(control => {
      const id = control.getAttribute('data-open-related-entry');
      const target = rendered.relatedEntries && rendered.relatedEntries[id];
      control.removeAttribute('data-open-related-entry');
      if (target) {
        control.dataset.friendsRelatedCollection = target.collectionId;
        control.dataset.friendsRelatedIndex = String(target.index);
      } else {
        control.setAttribute('aria-disabled', 'true');
        if ('disabled' in control) control.disabled = true;
      }
    });
    template.content.querySelectorAll('[data-related-toggle]').forEach(control => {
      control.dataset.friendsRelatedToggle = control.getAttribute('data-related-toggle');
      control.removeAttribute('data-related-toggle');
    });
    template.content.querySelectorAll('[data-related-more]').forEach(control => {
      control.dataset.friendsRelatedMore = control.getAttribute('data-related-more');
      control.removeAttribute('data-related-more');
    });
    if (!owner) {
      template.content.querySelectorAll('[data-edit]').forEach(control => {
        control.removeAttribute('data-edit');
        if ('disabled' in control) control.disabled = true;
      });
      template.content.querySelectorAll('[data-episode-picker]').forEach(control => {
        control.removeAttribute('data-episode-picker');
        if ('disabled' in control) control.disabled = true;
      });
    }
    template.content.querySelectorAll('a.game-back-link').forEach(anchor => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = anchor.className;
      button.dataset.friendsBrowserBack = '';
      button.innerHTML = anchor.innerHTML;
      anchor.replaceWith(button);
    });
    return '<div class="friend-archive-entry-detail-view"><button type="button" class="friend-archive-browser-back" data-friends-browser-back>← ' + esc(definition.label) + '</button>' +
      '<div class="friend-archive-canonical-detail">' + template.innerHTML + '</div></div>';
  }

  function friendCollectionResultsMarkup(person, definition) {
    const data = friendCollectionData(person, definition);
    const items = data.entries.map((entry, index) => ({ entry, index }));
    const matches = window.archiveProfileCollectionUi?.filterSortItems
      ? window.archiveProfileCollectionUi.filterSortItems(items, definition.id, friendsArchiveFilter, friendsArchiveSort)
      : items;
    if (!data.available) {
      const access = person && person.collectionAccess;
      const message = access === 'incoming' ? 'Accept their friend request to view this collection.'
        : access === 'outgoing' ? 'They need to accept your friend request before you can view this collection.'
        : access === 'not-friend' ? 'Only accepted friends can view this collection. Send a friend request first.'
        : access === 'loading' ? 'Loading collection…'
        : 'No collection data is available for this profile yet. Reopen this profile to retry.';
      return '<div class="friends-empty friend-archive-empty" role="status">' + message + '</div>';
    }
    if (!data.entries.length) return '<div class="friends-empty friend-archive-empty" role="status">No entries are available in this collection.</div>';
    if (!matches.length) return '<div class="friends-empty friend-archive-empty" role="status">No entries match this filter.</div>';
    const cards = window.archiveProfileCollectionUi?.renderCards(matches.map(({ entry, index }) => ({ entry, index })), definition.id);
    return typeof cards === 'string' ? cards : '<div class="friends-empty friend-archive-empty" role="status">This collection is unavailable right now.</div>';
  }

  function friendCollectionPageMarkup(person, definition) {
    return '<section class="friend-archive-collection-view"><header class="friend-archive-section-heading"><h2>' + esc(definition.label) + '</h2></header>' +
      '<div class="friend-archive-toolbar">' + (window.archiveProfileCollectionUi?.collectionToolbar
        ? window.archiveProfileCollectionUi.collectionToolbar(definition.id, friendsArchiveFilter, friendsArchiveSort)
        : '') + '</div>' +
      '<div class="friend-archive-browser-results">' + friendCollectionResultsMarkup(person, definition) + '</div></section>';
  }

  function friendArchiveBrowserMarkup(person, definition) {
    const owner = person.owner === true;
    const isEntry = friendsPageView.kind === 'entry' || friendsPageView.kind === 'owner-entry';
    return '<section class="friends-panel friend-archive-browser" tabindex="-1" aria-label="' + (owner ? 'Your collections' : 'Friend collections') + '">' +
      '<nav class="friend-collection-tabs" aria-label="Collections">' + FRIEND_COLLECTIONS.map(collection => {
        const data = friendCollectionData(person, collection);
        const count = owner && data.available ? '<span>' + formatFriendsNumber(data.entries.length) + '</span>' : '';
        return '<button type="button" data-friends-open-collection="' + collection.id + '" aria-pressed="' + (collection.id === definition.id ? 'true' : 'false') + '"><strong>' + esc(collection.label) + '</strong>' + count + '</button>';
      }).join('') + '</nav>' +
      (isEntry
        ? '<div class="friend-archive-browser-results friend-archive-detail-results">' + friendEntryDetailPageMarkup(person, definition, friendCollectionData(person, definition).entries[friendsPageView.entryIndex]) + '</div>'
        : friendCollectionPageMarkup(person, definition)) + '</section>';
  }

  function friendPageMarkup() {
    const owner = friendsPageView.kind.startsWith('owner-');
    const person = currentPersonForPage();
    const definition = friendCollectionDefinition(friendsPageView.collectionId) || FRIEND_COLLECTIONS[0];
    if (!person) return '<section class="friends-page friend-archive-page" aria-label="' + (owner ? 'My profile unavailable' : 'Friend profile unavailable') + '">' +
      friendTopNavigation(owner ? 'account' : 'friends', owner ? '← Account & Profile' : '← Friends', owner ? 'My Profile' : 'Friend Profile') +
      '<div class="friends-empty friend-archive-empty" role="status">' + (owner ? 'Your profile is unavailable right now.' : 'This friend profile is no longer available.') + '</div></section>';
    const isEntry = friendsPageView.kind === 'entry' || friendsPageView.kind === 'owner-entry';
    if (isEntry) {
      const data = friendCollectionData(person, definition);
      if (!data.available || !data.entries[friendsPageView.entryIndex]) friendsPageView = { kind: owner ? 'owner-profile' : 'profile', personId: person.id, collectionId: definition.id, ...(friendsPageView.directoryPreview ? { directoryPreview: true } : {}) };
    }
    return '<section class="friends-page friend-archive-page' + (owner ? ' friend-owner-profile' : ' friend-view-' + friendsPageView.kind) + '" aria-label="' + (owner ? 'My Profile' : 'Friend Profile') + '">' +
      (owner ? '' : '<div class="friend-profile-backdrop" data-friends-close-profile aria-hidden="true"></div>') +
      friendTopNavigation(owner ? 'account' : (isEntry ? 'collection' : (friendsPageView.kind === 'collection' ? 'profile' : 'friends')), owner ? '← Account & Profile' : (isEntry ? '← ' + definition.label : (friendsPageView.kind === 'collection' ? '← Profile' : (friendsPageView.directoryPreview ? '← Find Users' : '← Friends'))), owner ? 'My Profile' : 'Friend Profile') +
      '<div class="friend-archive-layout">' + friendArchiveBrowserMarkup(person, definition) + friendProfilePageMarkup(person) + '</div></section>';
  }

  function setOwnerProfileData(person) {
    ownerProfilePerson = person && typeof person === 'object' ? person : null;
  }

  function openOwnerProfile(person) {
    setOwnerProfileData(person);
    friendsPageView = { kind: 'owner-profile', personId: person && person.id, collectionId: 'games' };
    friendsArchiveFilter = ''; friendsArchiveSort = 'title';
  }

  function archiveBrowserContext(root) {
    return {
      view: { ...friendsPageView },
      filter: friendsArchiveFilter, sort: friendsArchiveSort,
      rootScroll: root.scrollTop,
      windowScroll: window.scrollY,
      browserScroll: root.querySelector('.friend-archive-browser')?.scrollTop || 0,
      resultsScroll: root.querySelector('.friend-archive-browser-results')?.scrollTop || 0,
      focusedIndex: document.activeElement?.dataset?.friendsEntryIndex || ''
    };
  }

  function restoreArchiveBrowserContext(root, context) {
    if (!context) return;
    requestAnimationFrame(() => {
      root.scrollTop = context.rootScroll;
      const browser = root.querySelector('.friend-archive-browser');
      const results = root.querySelector('.friend-archive-browser-results');
      if (browser) browser.scrollTop = context.browserScroll;
      if (results) results.scrollTop = context.resultsScroll;
      window.scrollTo(0, context.windowScroll);
      if (context.focusedIndex) root.querySelector('[data-friends-entry-index="' + CSS.escape(context.focusedIndex) + '"]')?.focus({ preventScroll: true });
    });
  }

  function returnToArchiveContext(root) {
    const context = friendsArchiveNavigationStack.pop();
    if (!context) return false;
    friendsPageView = { ...context.view };
    friendsArchiveFilter = context.filter || ''; friendsArchiveSort = context.sort || 'title';
    renderFriendPage(root, context);
    return true;
  }

  function renderFriendPage(root, restoreContext) {
    root.innerHTML = pageMarkup();
    root.scrollTop = restoreContext ? restoreContext.rootScroll : 0;
    scheduleFriendsRequestListLimit(root);
    if (restoreContext) restoreArchiveBrowserContext(root, restoreContext);
  }

  function resetForSidebarNavigation() {
    window.archivePublishFriendsSummary?.();
    ensureFriendsLoaded();
    friendsPageView = { kind: 'friends' };
    friendsRequestTab = 'friend-requests';
    friendsUserSearch = '';
    friendsArchiveFilter = ''; friendsArchiveSort = 'title';
    if (lastRoot && location.hash.slice(1).split('?')[0] === 'friends' && document.body.classList.contains('friends-page-active')) {
      renderFriendPage(lastRoot);
    }
  }

  function summaryMarkup() {
    const friends = state.friends.map(id => PERSON_BY_ID.get(id)).filter(Boolean);
    const online = friends.filter(person => person.online).length;
    const unread = totalUnreadMessages(friends);
    const friendsIcon = '<img src="assets/icons/total-friends.png" alt="" aria-hidden="true" draggable="false">';
    const mailIcon = '<img src="assets/icons/new-messages.png" alt="" aria-hidden="true" draggable="false">';
    return '<div class="friends-summary" aria-label="Friends summary">' +
      '<div class="friends-summary-items"><article><div class="friends-summary-value-row"><span class="friends-summary-icon">' + friendsIcon + '</span><strong class="friends-summary-total">' + formatFriendsNumber(friends.length) + '</strong></div><span class="friends-summary-copy">Total Friends</span></article>' +
      '<article><div class="friends-summary-value-row"><span class="friends-summary-icon friends-summary-online-icon" aria-hidden="true"><i></i></span><strong class="friends-summary-online">' + formatFriendsNumber(online) + '</strong></div><span class="friends-summary-copy">Online</span></article>' +
      '<article><div class="friends-summary-value-row"><span class="friends-summary-icon">' + mailIcon + '</span><strong class="friends-summary-unread">' + formatFriendsNumber(unread) + '</strong></div><span class="friends-summary-copy">New Messages</span></article></div></div>';
  }

  function observeFriendsRequestLayout(nodes) {
    if (typeof ResizeObserver !== 'function') return;
    const unchanged = nodes.length === friendsRequestObservedNodes.length &&
      nodes.every((node, index) => node === friendsRequestObservedNodes[index]);
    if (unchanged) return;
    if (!friendsRequestResizeObserver) {
      friendsRequestResizeObserver = new ResizeObserver(() => scheduleFriendsRequestListLimit(lastRoot));
    }
    friendsRequestResizeObserver.disconnect();
    friendsRequestObservedNodes = nodes;
    nodes.forEach(node => friendsRequestResizeObserver.observe(node));
  }

  function syncFriendsRequestListLimit(root) {
    if (!root) return;
    const friendsPanel = root.querySelector('.friends-list-panel');
    const profilePanel = root.querySelector('.friends-profile-panel');
    const requestsPanel = root.querySelector('.friends-requests-panel');
    const scrollContent = requestsPanel && requestsPanel.querySelector('.friends-subview-content');
    if (!friendsPanel || !profilePanel || !requestsPanel || !scrollContent || window.matchMedia('(max-width: 1150px)').matches) {
      if (scrollContent) scrollContent.style.removeProperty('max-height');
      observeFriendsRequestLayout([]);
      return;
    }

    const friendsBounds = friendsPanel.getBoundingClientRect();
    const scrollContentBounds = scrollContent.getBoundingClientRect();
    const requestsStyle = window.getComputedStyle(requestsPanel);
    const bottomChrome = (parseFloat(requestsStyle.paddingBottom) || 0) + (parseFloat(requestsStyle.borderBottomWidth) || 0);
    const availableHeight = Math.max(0, friendsBounds.bottom - scrollContentBounds.top - bottomChrome);
    const maxHeight = `${availableHeight}px`;
    if (scrollContent.style.maxHeight !== maxHeight) scrollContent.style.maxHeight = maxHeight;
    observeFriendsRequestLayout([friendsPanel, profilePanel, requestsPanel]);
  }

  function scheduleFriendsRequestListLimit(root) {
    if (!root || typeof window.requestAnimationFrame !== 'function') return;
    if (friendsRequestLayoutFrame) window.cancelAnimationFrame(friendsRequestLayoutFrame);
    friendsRequestLayoutFrame = window.requestAnimationFrame(() => {
      friendsRequestLayoutFrame = 0;
      syncFriendsRequestListLimit(root);
    });
  }

  function pageMarkup() {
    ensureFriendsLoaded();
    if (friendsPageView.kind !== 'friends') return friendPageMarkup();
    return '<section class="friends-page" aria-label="Friends page">' +
      '<div class="friends-overview-top-space"><header class="friends-section-heading"><div><h2 id="friends-list-heading">Friends</h2><p>Across worlds, legends stand together.</p></div></header></div>' +
      '<div class="friends-tab-content">' + friendsTabMarkup() + '</div></section>';
  }

  function updateSummary(root) {
    const container = root.querySelector('.friends-summary');
    if (!container) return;
    const friends = state.friends.map(id => PERSON_BY_ID.get(id)).filter(Boolean);
    const online = friends.filter(person => person.online).length;
    const unread = totalUnreadMessages(friends);
    const totalNode = container.querySelector('.friends-summary-total');
    const onlineNode = container.querySelector('.friends-summary-online');
    const unreadNode = container.querySelector('.friends-summary-unread');
    if (totalNode) totalNode.textContent = formatFriendsNumber(friends.length);
    if (onlineNode) onlineNode.textContent = formatFriendsNumber(online);
    if (unreadNode) unreadNode.textContent = formatFriendsNumber(unread);
  }

  function updateUnreadMessageButtons(root) {
    if (!root) return;
    root.querySelectorAll('[data-friends-message-id]').forEach(button => {
      const unread = unreadMessageCount(button.dataset.friendsMessageId);
      const label = unread ? 'Message, ' + formatFriendsNumber(unread) + ' unread ' + (unread === 1 ? 'message' : 'messages') : 'Message';
      button.setAttribute('aria-label', label);
      const existingDot = button.querySelector('.friends-message-unread-dot');
      if (unread && !existingDot) {
        const dot = document.createElement('span');
        dot.className = 'friends-message-unread-dot';
        dot.setAttribute('aria-hidden', 'true');
        button.append(dot);
      } else if (!unread && existingDot) {
        existingDot.remove();
      }
    });
  }

  function updateTabContent(root) {
    const grid = root.querySelector('.friends-grid');
    if (!grid) return;
    const search = root.querySelector('[data-friends-search]');
    const gridScrollTop = grid.scrollTop;
    grid.innerHTML = friendCardsMarkup(search ? search.value : '');
    grid.scrollTop = gridScrollTop;
    const profile = root.querySelector('.friends-profile-panel');
    if (profile) profile.outerHTML = profilePanelMarkup(PERSON_BY_ID.get(selectedFriendId));
    const requests = root.querySelector('.friends-requests-panel');
    if (requests) requests.outerHTML = requestsPanelMarkup();
    updateSummary(root);
    updateUnreadMessageButtons(root);
    scheduleFriendsRequestListLimit(root);
  }

  function updateFriendsSubview(root) {
    const content = root.querySelector('.friends-subview-content');
    if (!content) return;
    content.innerHTML = requestsPanelContentMarkup();
    root.querySelectorAll('[data-friends-subview]').forEach(button => {
      const selected = button.dataset.friendsSubview === friendsRequestTab;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      button.tabIndex = selected ? 0 : -1;
      button.classList.toggle('is-active', selected);
    });
    content.scrollTop = 0;
    scheduleFriendsRequestListLimit(root);
    if (friendsRequestTab === 'find-users' && friendsSearchedFor === null) runUserSearch(friendsUserSearch);
  }

  function updateFriendsGrid(root) {
    const grid = root.querySelector('.friends-grid');
    if (!grid) return;
    const search = root.querySelector('[data-friends-search]');
    grid.innerHTML = friendCardsMarkup(search ? search.value : '');
    grid.scrollTop = 0;
  }

  function updateUserResults(root) {
    const results = root.querySelector('.friends-user-results');
    if (!results) return;
    results.innerHTML = findUsersResultsMarkup(friendsUserSearch);
    scheduleFriendsRequestListLimit(root);
  }

  function friendsFeedback(root, message, isError) {
    root.querySelector('.friends-storage-feedback')?.remove();
    if (!message) return;
    const feedback = document.createElement('p');
    feedback.className = 'friends-storage-feedback' + (isError ? '' : ' is-success');
    feedback.setAttribute('role', 'status');
    feedback.textContent = message;
    (root.querySelector('.friends-tab-content') || root.querySelector('.friend-profile-summary') || root).prepend(feedback);
  }

  async function handleAction(root, action, id, button) {
    if (!friendsOnline()) { friendsFeedback(root, 'Sign in online to send or accept friend requests.', true); return; }
    if (!PERSON_BY_ID.has(id)) { friendsFeedback(root, 'That user could not be found. Reopen Friends and try again.', true); return; }
    if (button) { if (button.disabled) return; button.disabled = true; button.dataset.friendsBusy = '1'; }
    const person = PERSON_BY_ID.get(id);
    const calls = {
      send: () => window.archiveOnline.sendFriendRequest(id),
      accept: () => window.archiveOnline.acceptFriendRequest(id),
      decline: () => window.archiveOnline.declineFriendRequest(id),
      cancel: () => window.archiveOnline.cancelFriendRequest(id),
      remove: () => window.archiveOnline.removeFriend(id)
    };
    if (!calls[action]) return;
    if (action === 'remove' && !window.confirm('Remove ' + person.displayName + ' from your friends?')) { if (button) button.disabled = false; return; }
    const messages = {
      send: 'Friend request sent to ' + person.displayName + '.',
      accept: person.displayName + ' is now your friend.',
      decline: 'Request declined.',
      cancel: 'Outgoing request cancelled.',
      remove: person.displayName + ' removed from your friends.'
    };
    try {
      await calls[action]();
      if (action === 'accept') selectedFriendId = id;
      await loadFriends(true);
      if (friendsRequestTab === 'find-users') await runUserSearch(friendsUserSearch);
      if (friendsPageView.kind !== 'friends') renderFriendPage(root); else updateTabContent(root);
      friendsFeedback(root, messages[action], false);
    } catch (error) {
      if (friendsPageView.kind !== 'friends') renderFriendPage(root); else updateTabContent(root);
      friendsFeedback(root, friendsErrorText(error), true);
    }
  }

  function setupPage() {
    const root = document.querySelector('#view');
    if (!root) return;
    lastRoot = root;
    scheduleFriendsRequestListLimit(root);
    if (root.dataset.friendsSummaryResizeBound !== 'true') {
      window.addEventListener('resize', () => {
        scheduleFriendsRequestListLimit(root);
      }, { passive: true });
      root.dataset.friendsSummaryResizeBound = 'true';
    }
    if (root.dataset.friendsPreviewBound === 'true') return;
    root.dataset.friendsPreviewBound = 'true';
    root.addEventListener('click', event => {
      /* v503: mobile profile popup cross/backdrop. Delegated on the
         root, so it keeps working after any tab re-render. */
      if (event.target.closest('[data-friends-close-profile]')) {
        const directoryPreview = friendsPageView.directoryPreview === true;
        friendsPageView = { kind: 'friends' };
        friendsRequestTab = directoryPreview ? 'find-users' : 'friend-requests';
        if (!directoryPreview) friendsUserSearch = '';
        renderFriendPage(root);
        return;
      }
      const directoryProfile = event.target.closest('[data-friends-open-directory-profile]');
      if (directoryProfile) {
        const id = directoryProfile.dataset.friendsOpenDirectoryProfile;
        const person = PERSON_BY_ID.get(id);
        if (!person) return;
        friendsArchiveNavigationStack = [];
        friendsArchiveRelatedCollapsed.clear();
        friendsArchiveRelatedExpanded.clear();
        friendsPageView = { kind: 'profile', personId: id, directoryPreview: true };
        friendsArchiveFilter = ''; friendsArchiveSort = 'title';
        renderFriendPage(root);
        loadPersonDetails(id);
        return;
      }
      const fullProfile = event.target.closest('[data-friends-open-profile]');
      if (fullProfile) {
        const id = fullProfile.dataset.friendsOpenProfile;
        if (!state.friends.includes(id)) return;
        friendsArchiveNavigationStack = [];
        friendsArchiveRelatedCollapsed.clear();
        friendsArchiveRelatedExpanded.clear();
        selectedFriendId = id;
        friendsPageView = { kind: 'profile', personId: id };
        renderFriendPage(root);
        loadPersonDetails(id);
        return;
      }
      const back = event.target.closest('[data-friends-back]');
      if (back) {
        const backKind = back.dataset.friendsBack;
        if (backKind === 'account') {
          location.hash = '#settings?section=account';
          return;
        }
        if (backKind === 'owner-profile' && ownerProfilePerson) {
          friendsArchiveNavigationStack = [];
          friendsPageView = { kind: 'owner-profile' };
          renderFriendPage(root);
          return;
        }
        if (backKind === 'owner-collection' && ownerProfilePerson) {
          friendsPageView = { kind: 'owner-collection', collectionId: friendsPageView.collectionId };
          renderFriendPage(root);
          return;
        }
        if (['entry', 'owner-entry'].includes(friendsPageView.kind) && backKind === 'collection' && returnToArchiveContext(root)) return;
        const personId = friendsPageView.personId || selectedFriendId;
        const directoryPreview = friendsPageView.directoryPreview === true;
        if (backKind === 'friends') {
          friendsPageView = { kind: 'friends' };
          if (directoryPreview) {
            friendsRequestTab = 'find-users';
          } else {
            friendsRequestTab = 'friend-requests';
            friendsUserSearch = '';
          }
        } else if (backKind === 'profile' && currentPersonForPage()) {
          friendsPageView = { kind: 'profile', personId, ...(friendsPageView.directoryPreview ? { directoryPreview: true } : {}) };
        } else if (backKind === 'collection' && currentPersonForPage()) {
          friendsPageView = { kind: 'collection', personId, collectionId: friendsPageView.collectionId, ...(friendsPageView.directoryPreview ? { directoryPreview: true } : {}) };
        } else {
          friendsPageView = { kind: 'friends' };
          friendsRequestTab = 'friend-requests';
          friendsUserSearch = '';
        }
        renderFriendPage(root);
        return;
      }
      const collection = event.target.closest('[data-friends-open-collection]');
      if (collection) {
        const person = currentPersonForPage();
        const definition = friendCollectionDefinition(collection.dataset.friendsOpenCollection);
        if (!person || !definition) return;
        friendsArchiveNavigationStack = [];
        friendsArchiveRelatedCollapsed.clear();
        friendsArchiveRelatedExpanded.clear();
        friendsPageView = { kind: person.owner === true ? 'owner-collection' : 'collection', personId: person.id, collectionId: definition.id, ...(friendsPageView.directoryPreview ? { directoryPreview: true } : {}) };
        friendsArchiveFilter = ''; friendsArchiveSort = 'title';
        renderFriendPage(root);
        if (person.owner !== true && !person.collections) loadPersonDetails(person.id);
        return;
      }
      const viewCollection = event.target.closest('[data-friends-view-collection]');
      if (viewCollection) {
        /* v503: on mobile the profile is a popup, so View Collection
           switches to the real collection view (nav becomes
           <- Profile); PC keeps scroll-to-browser. Owner untouched. */
        const person = currentPersonForPage();
        if (person && person.owner !== true && window.matchMedia('(max-width: 650px)').matches) {
          friendsPageView = { kind: 'collection', personId: person.id, collectionId: friendsPageView.collectionId || 'games', ...(friendsPageView.directoryPreview ? { directoryPreview: true } : {}) };
          renderFriendPage(root);
          window.scrollTo(0, 0);
          return;
        }
        if (person && person.owner !== true && !person.collections) loadPersonDetails(person.id);
        const browser = root.querySelector('.friend-archive-browser');
        browser?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
        browser?.focus({ preventScroll: true });
        return;
      }
      const browserBack = event.target.closest('[data-friends-browser-back]');
      if (browserBack && ['entry', 'owner-entry'].includes(friendsPageView.kind)) {
        returnToArchiveContext(root);
        return;
      }
      const relatedToggle = event.target.closest('[data-friends-related-toggle]');
      if (relatedToggle) {
        const key = relatedToggle.dataset.friendsRelatedToggle;
        const context = archiveBrowserContext(root);
        if (friendsArchiveRelatedCollapsed.has(key)) friendsArchiveRelatedCollapsed.delete(key);
        else friendsArchiveRelatedCollapsed.add(key);
        renderFriendPage(root, context);
        return;
      }
      const relatedMore = event.target.closest('[data-friends-related-more]');
      if (relatedMore) {
        const key = relatedMore.dataset.friendsRelatedMore;
        const context = archiveBrowserContext(root);
        if (friendsArchiveRelatedExpanded.has(key)) friendsArchiveRelatedExpanded.delete(key);
        else friendsArchiveRelatedExpanded.add(key);
        renderFriendPage(root, context);
        return;
      }
      const relatedEntry = event.target.closest('[data-friends-related-collection]');
      if (relatedEntry && ['entry', 'owner-entry'].includes(friendsPageView.kind)) {
        const person = currentPersonForPage();
        const definition = friendCollectionDefinition(relatedEntry.dataset.friendsRelatedCollection);
        const index = Number(relatedEntry.dataset.friendsRelatedIndex);
        const data = person && definition ? friendCollectionData(person, definition) : null;
        if (!data?.available || !Number.isInteger(index) || index < 0 || index >= data.entries.length) return;
        friendsArchiveNavigationStack.push(archiveBrowserContext(root));
        friendsPageView = { kind: person.owner === true ? 'owner-entry' : 'entry', personId: person.id, collectionId: definition.id, entryIndex: index, ...(friendsPageView.directoryPreview ? { directoryPreview: true } : {}) };
        renderFriendPage(root);
        return;
      }
      const entry = event.target.closest('[data-friends-entry-index]');
      if (entry && ['profile', 'owner-profile', 'collection', 'owner-collection'].includes(friendsPageView.kind)) {
        const person = currentPersonForPage();
        const definition = friendCollectionDefinition(friendsPageView.collectionId);
        const entryIndex = Number(entry.dataset.friendsEntryIndex);
        const data = person && definition ? friendCollectionData(person, definition) : null;
        if (!data?.available || !Number.isInteger(entryIndex) || entryIndex < 0 || entryIndex >= data.entries.length) return;
        friendsArchiveNavigationStack.push(archiveBrowserContext(root));
        friendsPageView = { kind: person.owner === true ? 'owner-entry' : 'entry', personId: person.id, collectionId: definition.id, entryIndex, ...(friendsPageView.directoryPreview ? { directoryPreview: true } : {}) };
        renderFriendPage(root);
        return;
      }
      const editOwnerProfile = event.target.closest('[data-owner-edit-profile]');
      if (editOwnerProfile && ownerProfilePerson) {
        location.hash = '#settings?section=account';
        return;
      }
      const subview = event.target.closest('[data-friends-subview]');
      if (subview) {
        friendsRequestTab = subview.dataset.friendsSubview;
        updateFriendsSubview(root);
        return;
      }
      const friend = event.target.closest('[data-friends-select]');
      if (friend) {
        selectedFriendId = friend.dataset.friendsSelect;
        /* v601: mobile has no side profile panel (hidden in
           friends-page.css), so a card tap opens the full-profile
           popup natively instead of relying on the app.js v493
           text-tagging hack, which never tags in the zero-friends
           real-data state. PC keeps select-then-panel. */
        if (window.matchMedia('(max-width: 650px)').matches && state.friends.includes(selectedFriendId)) {
          friendsArchiveNavigationStack = [];
          friendsArchiveRelatedCollapsed.clear();
          friendsArchiveRelatedExpanded.clear();
          friendsPageView = { kind: 'profile', personId: selectedFriendId };
          renderFriendPage(root);
          loadPersonDetails(selectedFriendId);
          return;
        }
        updateTabContent(root);
        return;
      }
      const action = event.target.closest('[data-friends-action]');
      if (action) {
        handleAction(root, action.dataset.friendsAction, action.dataset.friendsId, action);
        return;
      }
    });
    root.addEventListener('change', event => {
      if (event.target.matches('[data-friends-archive-filter], [data-friends-archive-sort]')) {
        if (event.target.matches('[data-friends-archive-filter]')) friendsArchiveFilter = event.target.value;
        else friendsArchiveSort = event.target.value;
        const results = root.querySelector('.friend-archive-browser-results');
        const person = currentPersonForPage();
        const definition = friendCollectionDefinition(friendsPageView.collectionId);
        if (results && person && definition) results.innerHTML = friendCollectionResultsMarkup(person, definition);
      }
    });
    root.addEventListener('input', event => {
      if (event.target.matches('[data-friends-search]')) updateFriendsGrid(root);
      if (event.target.matches('[data-friends-user-search]')) {
        friendsUserSearch = event.target.value;
        scheduleUserSearch();
      }
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !window.matchMedia('(max-width: 650px)').matches) return;
      if (friendsPageView.kind === 'profile') root.querySelector('[data-friends-close-profile]')?.click();
      else if (friendsPageView.kind === 'collection') root.querySelector('[data-friends-back="profile"]')?.click();
    });
    root.addEventListener('keydown', event => {
      const grid = event.target.closest('.friends-grid');
      if (grid && ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const rowStep = grid.querySelector('.friends-card')?.getBoundingClientRect().height || 127;
        const pageStep = Math.max(rowStep, grid.clientHeight - rowStep);
        const top = event.key === 'Home' ? 0 : event.key === 'End' ? grid.scrollHeight :
          grid.scrollTop + (event.key === 'ArrowDown' ? rowStep : event.key === 'ArrowUp' ? -rowStep :
            event.key === 'PageDown' ? pageStep : -pageStep);
        grid.scrollTo({ top, behavior: 'smooth' });
        return;
      }
      const tab = event.target.closest('[data-friends-subview]');
      if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const buttons = [...root.querySelectorAll('[data-friends-subview]')];
      const current = buttons.indexOf(tab);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
        (current + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
      event.preventDefault();
      buttons[next]?.focus();
      buttons[next]?.click();
    });
  }

  window.addEventListener('archive:developer-profile', () => {
    const userId = window.archiveOnline?.userId || '';
    if (friendsLoadedFor && friendsLoadedFor !== userId) {
      friendsLoadedFor = '';
      friendsSearchedFor = null;
      state = { friends: [], incoming: [], outgoing: [] };
      searchResultIds = [];
      selectedFriendId = '';
    }
    ensureFriendsLoaded();
  });

  window.addEventListener('archive:unread-messages-changed', () => {
    if (!lastRoot || !document.body.classList.contains('friends-page-active')) return;
    updateSummary(lastRoot);
    updateUnreadMessageButtons(lastRoot);
  });

  window.archiveFriendsUi = Object.freeze({
    pageMarkup,
    refreshFriends: () => loadFriends(true),
    setupPage,
    resetForSidebarNavigation,
    setOwnerProfileData,
    openOwnerProfile
  });
})();
