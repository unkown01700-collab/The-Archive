// Your Progression page is a frontend extension of the Archive v1 payload.
// It deliberately consumes the app's existing Archive state and time helpers.
let progressionTab = 'titles';
let progressionClaimsEnableAt = 0;
let progressionRewardFilter = 'all';
let progressionRewardSort = 'unclaimed';
let progressionRewardSearch = '';
let progressionTrophyFilter = 'all';
let progressionSelectedTrophyId = '';
let progressionPendingTrophyRevealId = '';
let progressionTitleFilter = 'all';
let progressionSelectedTitleId = '';

// v586 (Klaus's decision): Two Worlds at Once is the ONLY trophy that
// latches -- met once (3 Currently Playing + 3 Currently Watching), it
// stays unlocked until claimed even if the counts later drop. Every
// other trophy is live: drop below its requirement before claiming and
// it re-locks. Claimed/Earned trophies stay Earned permanently.
const TWO_WORLDS_LATCH_TROPHY_ID = 'trophy-common-53';


// ---- v608 Everyday Adventures (Klaus 2026-12-27) ----
// Daily: Play 3 Hours / Watch 3 Hours / Watch 7 Episodes, 750 XP each.
// Weekly: Play 30 Hours / Watch 30 Hours / Watch 40 Episodes, 3000 XP each.
// Anime counts toward BOTH Watch Hours and Episodes (Klaus approved);
// Anime Movies/OVA/Specials count Watch Hours only.
// v611: Play counts entered real Gaming/DLC duration increases in ANY
// status (Currently playing progress included); total time XP/AGE stays
// gated Completed-only (v607). Watch/Episodes unchanged.
// Divine Potential multiplies claim XP 2.5x, stored multiplied like
// trophy/completion claims. Progress is dated (local day resetting
// 3 AM / local Monday 3 AM week), starts at 0, unclaimed rewards
// expire at reset. Before 3 AM counts toward the previous day.
const ADVENTURE_TASKS = Object.freeze([
  { id: 'daily-play', period: 'daily', kind: 'play', label: 'Play 3 Hours', target: 180, xp: 750 },
  { id: 'daily-watch', period: 'daily', kind: 'watch', label: 'Watch 3 Hours', target: 180, xp: 750 },
  { id: 'daily-episodes', period: 'daily', kind: 'episodes', label: 'Watch 7 Episodes', target: 7, xp: 750 },
  { id: 'weekly-play', period: 'weekly', kind: 'play', label: 'Play 30 Hours', target: 1800, xp: 3000 },
  { id: 'weekly-watch', period: 'weekly', kind: 'watch', label: 'Watch 30 Hours', target: 1800, xp: 3000 },
  { id: 'weekly-episodes', period: 'weekly', kind: 'episodes', label: 'Watch 40 Episodes', target: 40, xp: 3000 },
]);
function adventureDateKey(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
function adventurePeriodKeys(now = new Date()) {
  // Daily AND weekly reset at 3 AM local (Klaus): 00:00-02:59 still
  // belongs to the previous adventure day, so Monday 00:00-02:59 is
  // still the previous week. Shift first, then take the Monday.
  const adventureDay = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const day = new Date(adventureDay.getFullYear(), adventureDay.getMonth(), adventureDay.getDate());
  const monday = new Date(day);
  monday.setDate(day.getDate() - ((day.getDay() + 6) % 7)); // Monday of the shifted day
  return { daily: adventureDateKey(adventureDay), weekly: adventureDateKey(monday) };
}
function emptyAdventurePeriod(period) {
  return { period, playMinutes: 0, watchMinutes: 0, episodes: 0, playVersion: 2, claimed: { play: false, watch: false, episodes: false }, entries: {} };
}
// Tolerant sanitize: a malformed adventure record resets that period
// instead of bricking archive load (unlike claim records, which throw).
function normalizeAdventurePeriod(value) {
  const out = emptyAdventurePeriod('');
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  if (typeof value.period === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.period)) out.period = value.period;
  const num = (v, cap) => Number.isFinite(v) && v > 0 ? Math.min(v, cap) : 0;
  out.playVersion = value.playVersion === 2 ? 2 : 1;
  out.playMinutes = num(value.playMinutes, 1e6);
  out.watchMinutes = num(value.watchMinutes, 1e6);
  out.episodes = Math.floor(num(value.episodes, 1e6));
  if (value.claimed && typeof value.claimed === 'object') {
    out.claimed.play = value.claimed.play === true;
    out.claimed.watch = value.claimed.watch === true;
    out.claimed.episodes = value.claimed.episodes === true;
  }
  if (value.entries && typeof value.entries === 'object' && !Array.isArray(value.entries)) {
    for (const [id, item] of Object.entries(value.entries).slice(0, 5000)) {
      if (!id || id.length > 120 || !item || typeof item !== 'object') continue;
      const p = num(item.p, 1e6), w = num(item.w, 1e6), e = Math.floor(num(item.e, 1e6));
      if (p > 0 || w > 0 || e > 0) out.entries[id] = { p, w, e };
    }
  }
  return out;
}
function normalizeAdventures(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return { daily: normalizeAdventurePeriod(source.daily), weekly: normalizeAdventurePeriod(source.weekly) };
}
function normalizeAdventureClaims(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50000) throw new Error('Invalid adventure claim records.');
  const seen = new Set();
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        typeof item.id !== 'string' || !/^adventure:(daily|weekly):\d{4}-\d{2}-\d{2}:(play|watch|episodes)$/.test(item.id) ||
        seen.has(item.id) || !Number.isFinite(item.xp) || item.xp < 0 || item.xp > 1e9 ||
        typeof item.claimedAt !== 'string' || !Number.isFinite(Date.parse(item.claimedAt)) ||
        typeof item.title !== 'string' || item.title.length > 250) {
      throw new Error('Invalid adventure claim record.');
    }
    seen.add(item.id);
    return { id: item.id, title: item.title, xp: item.xp, claimedAt: item.claimedAt };
  });
}
// Saved state for the current day/week; stale periods read as fresh 0
// (that is the reset + unclaimed-expiry rule, no save needed).
function currentAdventures(ledger = progressionLedger(), now = new Date()) {
  const keys = adventurePeriodKeys(now);
  const saved = normalizeAdventures(ledger.adventures);
  return {
    daily: saved.daily.period === keys.daily ? saved.daily : emptyAdventurePeriod(keys.daily),
    weekly: saved.weekly.period === keys.weekly ? saved.weekly : emptyAdventurePeriod(keys.weekly),
  };
}
function adventureTaskProgress(task, adventures) {
  const period = adventures[task.period];
  const value = task.kind === 'play' ? period.playMinutes : task.kind === 'watch' ? period.watchMinutes : period.episodes;
  return { value, target: task.target, complete: value >= task.target, claimed: !!period.claimed[task.kind] };
}
function adventureClaimXP(task, ledger = progressionLedger()) {
  return ledger.divinePotential ? task.xp * 2.5 : task.xp;
}
// Per-entry adventure values. Play (v611): raw entered Gaming/DLC
// duration in a played status (v612 same gate as total time:
// Currently playing/Paused/Previously played/Completed/In progress);
// Planned/Upcoming preset times never count. Chapter/progress notes are not durations (parse returns null).
// Anime episodes watched (completed = full total) plus gated watched
// minutes; Anime Movies/OVA/Specials completed runtime counts Watch
// Hours, never episodes.
function adventureEntryValues(entry, categories) {
  const values = { playMinutes: 0, watchMinutes: 0, episodes: 0 };
  if (!entry) return values;
  const type = collectionType(entry.category, categories);
  if ((type === COLLECTION_TYPES.GAMES || type === COLLECTION_TYPES.GAME_DLC) &&
      (typeof entryTimeCountsTowardTotals !== 'function' || entryTimeCountsTowardTotals(entry, type))) {
    const raw = type === COLLECTION_TYPES.GAME_DLC ? entry.completionTime : entry.completionTime || entry.progress;
    const seconds = parseCompletionDuration(raw);
    if (Number.isFinite(seconds) && seconds > 0) values.playMinutes = seconds / 60;
  } else if (type === COLLECTION_TYPES.ANIME) {
    const stats = animeEpisodeStats(entry);
    const watched = Number.isFinite(stats.watched) && stats.watched > 0 ? Math.floor(stats.watched) : 0;
    const completed = String(entry.status || '').trim().toLowerCase() === 'completed' || stats.completion === 100;
    values.episodes = completed && Number.isFinite(stats.total) && stats.total > 0
      ? Math.max(watched, Math.floor(stats.total)) : watched;
    const minutes = typeof gatedAnimeWatchMinutes === 'function' ? gatedAnimeWatchMinutes(entry) : null;
    if (Number.isFinite(minutes) && minutes > 0) values.watchMinutes = minutes;
  } else if (type === COLLECTION_TYPES.ANIME_MOVIES) {
    const mediaType = typeof inferredMediaType === 'function' ? inferredMediaType(entry) : 'Movie';
    if (['Movie', 'OVA', 'Special'].includes(mediaType || 'Movie') && entryTimeCountsTowardTotals(entry, type)) {
      const minutes = typeof entryWatchTimeMinutes === 'function' ? entryWatchTimeMinutes(entry) : null;
      if (Number.isFinite(minutes) && minutes > 0) values.watchMinutes = minutes;
    }
  }
  return values;
}
// Called from app.js commit() before every save. Counts only the
// increase over both the pre-save value and the highest value already
// counted for that entry this period, so lowering then re-raising a
// time/episode count cannot farm the same amount twice. Bulk adds,
// imports and restores (>1 entry added/removed) never count.
function recordAdventureProgress(before, after, now = new Date()) {
  // Entry-form save marker (app.js): which entry Klaus just saved.
  // Only used for the one-time v611 play migration below.
  const savedEntryId = globalThis.__adventureSavedEntryId || '';
  delete globalThis.__adventureSavedEntryId;
  if (!before || !after || !Array.isArray(before.entries) || !Array.isArray(after.entries)) return false;
  const beforeById = new Map(before.entries.map(entry => [entry.id, entry]));
  const afterIds = new Set(after.entries.map(entry => entry.id));
  const added = after.entries.filter(entry => !beforeById.has(entry.id)).length;
  const removed = before.entries.filter(entry => !afterIds.has(entry.id)).length;
  if (added > 1 || removed > 1) return false;
  const ledger = normalizeProgressionLedger(after.progression, after.activity);
  const adventures = currentAdventures(ledger, now);
  // v611 migration: periods saved before v611 counted Play gated
  // Completed-only, so a Currently playing entry Klaus already added
  // (Jak Lost Frontier 3H14M) counted 0 and has no counted-max.
  // Re-saving that entry unchanged must count it once today: on the
  // first Gaming/DLC entry-form save with a real duration, clear the
  // old gated play counted-max for every other entry (progress and
  // claims kept), count the saved entry over its own old counted-max,
  // and mark the period migrated. Old entries never auto-count: their
  // delta is still measured over their pre-save value, and while the
  // migration is pending their counted-max is not raised either, so an
  // unrelated save first cannot swallow the re-save.
  const savedEntry = savedEntryId ? after.entries.find(entry => entry.id === savedEntryId) : null;
  const savedValues = savedEntry ? adventureEntryValues(savedEntry, after.categories) : null;
  const migratePlay = !!(savedEntry && savedValues.playMinutes > 0 &&
    (adventures.daily.playVersion < 2 || adventures.weekly.playVersion < 2));
  let changed = false;
  if (migratePlay) {
    for (const periodName of ['daily', 'weekly']) {
      const period = adventures[periodName];
      if (period.playVersion >= 2) continue;
      for (const [id, item] of Object.entries(period.entries)) {
        if (id !== savedEntryId && item.p) period.entries[id] = { ...item, p: 0 };
      }
      period.playVersion = 2;
      changed = true;
    }
  }
  for (const entry of after.entries) {
    const values = adventureEntryValues(entry, after.categories);
    if (!values.playMinutes && !values.watchMinutes && !values.episodes) continue;
    const previous = adventureEntryValues(beforeById.get(entry.id), before.categories);
    for (const periodName of ['daily', 'weekly']) {
      const period = adventures[periodName];
      const counted = period.entries[entry.id] || { p: 0, w: 0, e: 0 };
      const isMigrationSave = migratePlay && entry.id === savedEntryId;
      const playDelta = isMigrationSave
        ? values.playMinutes - counted.p
        : values.playMinutes - Math.max(previous.playMinutes, counted.p);
      const watchDelta = values.watchMinutes - Math.max(previous.watchMinutes, counted.w || 0);
      const episodeDelta = values.episodes - Math.max(previous.episodes, counted.e);
      if (playDelta > 0) { period.playMinutes += playDelta; changed = true; }
      if (watchDelta > 0) { period.watchMinutes += watchDelta; changed = true; }
      if (episodeDelta > 0) { period.episodes += episodeDelta; changed = true; }
      // While migration is pending, do not raise other entries' play
      // counted-max on an unrelated save (see above).
      const nextP = (period.playVersion < 2 && playDelta <= 0)
        ? counted.p : Math.max(counted.p, values.playMinutes);
      const nextCounted = { p: nextP, w: Math.max(counted.w || 0, values.watchMinutes), e: Math.max(counted.e, values.episodes) };
      if (nextCounted.p !== counted.p || nextCounted.w !== (counted.w || 0) || nextCounted.e !== counted.e) period.entries[entry.id] = nextCounted;
    }
  }
  if (!changed) return false;
  after.progression = { ...ledger, adventures };
  return true;
}
async function claimAdventure(taskId) {
  const task = ADVENTURE_TASKS.find(item => item.id === taskId);
  if (!task) return;
  const ledger = progressionLedger();
  const adventures = currentAdventures(ledger);
  const progress = adventureTaskProgress(task, adventures);
  if (progress.claimed) { toast('This adventure reward has already been claimed.'); return; }
  if (!progress.complete) { toast('This adventure is not complete yet.'); return; }
  const xp = adventureClaimXP(task, ledger);
  const period = adventures[task.period];
  period.claimed[task.kind] = true;
  const claimId = `adventure:${task.period}:${period.period}:${task.kind}`;
  const next = structuredClone(state);
  next.progression = {
    ...ledger,
    adventures,
    adventureClaims: [...(ledger.adventureClaims || []).filter(claim => claim.id !== claimId),
      { id: claimId, title: `${task.period === 'daily' ? 'Daily' : 'Weekly'} · ${task.label}`, xp, claimedAt: new Date().toISOString() }],
  };
  const totalBeforeClaim = progressionSummary().totalXP;
  await commit(next, `Everyday Adventures claimed (+${formatProgressionXP(xp)} XP).`);
  showXPEarnedPopup(xp, `Everyday Adventures · ${task.label}`, totalBeforeClaim, totalBeforeClaim + xp);
  await syncAgeMilestoneTitleUnlocks();
}
function formatAdventurePlay(minutes) {
  const total = Math.floor(minutes);
  const h = Math.floor(total / 60), m = total % 60;
  return h ? `${h}H${m ? ` ${String(m).padStart(2, '0')}M` : ''}` : `${m}M`;
}
function everydayAdventuresMarkup(ledger = progressionLedger()) {
  const adventures = currentAdventures(ledger);
  const group = (periodName, title, resetNote) => {
    const cards = ADVENTURE_TASKS.filter(task => task.period === periodName).map(task => {
      const progress = adventureTaskProgress(task, adventures);
      const percent = Math.min(100, progress.value / task.target * 100);
      const progressText = task.kind === 'play' || task.kind === 'watch'
        ? `${formatAdventurePlay(Math.min(progress.value, task.target))} / ${formatAdventurePlay(task.target)}`
        : `${Math.min(progress.value, task.target)} / ${task.target}`;
      const xp = adventureClaimXP(task, ledger);
      const button = progress.claimed
        ? '<button type="button" class="adventure-claim-v608 is-claimed" disabled>Claimed</button>'
        : `<button type="button" class="adventure-claim-v608" data-adventure-claim="${task.id}" ${progress.complete ? '' : 'disabled'}>Claim ${formatProgressionXP(xp)} XP</button>`;
      return `<article class="adventure-card-v608${progress.complete ? ' is-complete' : ''}${progress.claimed ? ' is-claimed' : ''}">
        <div class="adventure-card-copy-v608"><strong>${esc(task.label)}</strong><span>${progressText}</span></div>
        <div class="adventure-track-v608" role="progressbar" aria-label="${esc(task.label)}" aria-valuemin="0" aria-valuemax="${task.target}" aria-valuenow="${Math.min(progress.value, task.target)}"><span style="width:${percent}%"></span></div>
        ${button}</article>`;
    }).join('');
    return `<section class="adventure-group-v608"><h3>${title}<small>${resetNote}</small></h3><div class="adventure-cards-v608">${cards}</div></section>`;
  };
  return `<div class="everyday-adventures-v608">${group('daily', 'Daily Adventures', 'Resets 3 AM')}${group('weekly', 'Weekly Adventures', 'Resets Monday 3 AM')}</div>`;
}

function normalizeProgressionLedger(value, activity = []) {
  if (value === undefined || value === null) value = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid progression records.');

  const normalizeClaims = (items, kind) => {
    if (items === undefined) return [];
    if (!Array.isArray(items) || items.length > 50000) throw new Error(`Invalid ${kind} claim records.`);
    const seen = new Set();
    return items.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Invalid ${kind} claim record.`);
      const identity = kind === 'completion' ? item.entryId : item.trophyId;
      const id = `${kind}:${String(identity || '')}`;
      if (typeof identity !== 'string' || !identity || identity.length > 120 || item.id !== id || seen.has(id) ||
          !Number.isFinite(item.xp) || item.xp < 0 || item.xp > 1e9 || typeof item.claimedAt !== 'string' ||
          !Number.isFinite(Date.parse(item.claimedAt)) || typeof item.title !== 'string' || item.title.length > 250) {
        throw new Error(`Invalid ${kind} claim record.`);
      }
      seen.add(id);
      return kind === 'completion'
        ? { id, entryId: identity, category: String(item.category || ''), title: item.title, xp: item.xp, claimedAt: item.claimedAt }
        : { id, trophyId: identity, title: item.title, xp: item.xp, claimedAt: item.claimedAt };
    });
  };

  const reversals = new Map();
  const addReversal = (item, strict = true) => {
    const entryId = item?.entryId;
    const id = `completion:${String(entryId || '')}`;
    if (typeof entryId !== 'string' || !entryId || entryId.length > 120 || item.id !== id ||
        typeof item.reversedAt !== 'string' || !Number.isFinite(Date.parse(item.reversedAt))) {
      if (strict) throw new Error('Invalid completion reversal record.');
      return;
    }
    const previous = reversals.get(id);
    if (!previous || Date.parse(item.reversedAt) > Date.parse(previous.reversedAt)) {
      reversals.set(id, { id, entryId, reversedAt: item.reversedAt });
    }
  };
  const savedReversals = value.completionReversals ?? [];
  if (!Array.isArray(savedReversals) || savedReversals.length > 50000) throw new Error('Invalid completion reversal records.');
  savedReversals.forEach(item => addReversal(item));
  // Existing reversal activity is a durable seed for archives created before this ledger field existed.
  if (Array.isArray(activity)) for (const item of activity) {
    if (item?.reversalOf && item?.entryId && item?.at) {
      addReversal({ id: item.reversalOf, entryId: item.entryId, reversedAt: item.at }, false);
    }
  }
  if (reversals.size > 50000) throw new Error('Too many completion reversal records.');
  const completionClaims = normalizeClaims(value.completionClaims, 'completion').filter(claim => {
    const reversal = reversals.get(claim.id);
    return !reversal || Date.parse(claim.claimedAt) > Date.parse(reversal.reversedAt);
  });
  const trophyClaims = normalizeClaims(value.trophyClaims, 'trophy');
  const unlockedTitleIds = value.unlockedTitleIds === undefined ? [] : value.unlockedTitleIds;
  if (!Array.isArray(unlockedTitleIds) || unlockedTitleIds.length > 100 ||
      !unlockedTitleIds.every(id => typeof id === 'string' && /^[a-z0-9-]{1,100}$/.test(id)) ||
      new Set(unlockedTitleIds).size !== unlockedTitleIds.length) throw new Error('Invalid unlocked Title records.');
  // v586: unlockedTrophyIds now holds only the Two Worlds latch. Any
  // other ids saved by the old general latch are dropped here, so they
  // no longer keep trophies unlocked below their requirement.
  const unlockedTrophyIds = value.unlockedTrophyIds === undefined ? [] : value.unlockedTrophyIds;
  if (!Array.isArray(unlockedTrophyIds) || unlockedTrophyIds.length > 1000 ||
      !unlockedTrophyIds.every(id => typeof id === 'string' && /^[a-z0-9-]{1,100}$/.test(id)) ||
      new Set(unlockedTrophyIds).size !== unlockedTrophyIds.length) throw new Error('Invalid unlocked Trophy records.');
  const dpRaw = value.divinePotential === undefined || value.divinePotential === null ? null : value.divinePotential;
  let divinePotential = null;
  if (dpRaw !== null) {
    if (!dpRaw || typeof dpRaw !== 'object' || Array.isArray(dpRaw) || typeof dpRaw.activatedAt !== 'string' ||
        !Number.isFinite(Date.parse(dpRaw.activatedAt)) || !Number.isFinite(dpRaw.baselineAutomaticXP) || dpRaw.baselineAutomaticXP < 0) {
      throw new Error('Invalid Divine Potential record.');
    }
    divinePotential = { activatedAt: dpRaw.activatedAt, baselineAutomaticXP: dpRaw.baselineAutomaticXP };
  }
  const equippedTitleId = value.equippedTitleId === undefined ? '' : value.equippedTitleId;
  if (typeof equippedTitleId !== 'string' || equippedTitleId.length > 100 ||
      (equippedTitleId && !/^[a-z0-9-]+$/.test(equippedTitleId))) throw new Error('Invalid equipped Title.');
  return { completionClaims, completionReversals: [...reversals.values()], trophyClaims, adventureClaims: normalizeAdventureClaims(value.adventureClaims), adventures: normalizeAdventures(value.adventures), unlockedTitleIds: [...unlockedTitleIds], unlockedTrophyIds: unlockedTrophyIds.filter(id => id === TWO_WORLDS_LATCH_TROPHY_ID), equippedTitleId, divinePotential };
}

function mergeProgressionLedgers(currentValue, restoredValue, currentActivity = [], restoredActivity = []) {
  const current = normalizeProgressionLedger(currentValue, currentActivity);
  const restored = normalizeProgressionLedger(restoredValue, restoredActivity);
  const merge = (older, newer) => {
    const byId = new Map(older.map(item => [item.id, item]));
    for (const item of newer) byId.set(item.id, item);
    return [...byId.values()];
  };
  const mergeLatest = (older, newer, timestamp) => {
    const byId = new Map(older.map(item => [item.id, item]));
    for (const item of newer) {
      const previous = byId.get(item.id);
      if (!previous || Date.parse(item[timestamp]) >= Date.parse(previous[timestamp])) byId.set(item.id, item);
    }
    return [...byId.values()];
  };
  return normalizeProgressionLedger({
    completionClaims: mergeLatest(restored.completionClaims, current.completionClaims, 'claimedAt'),
    completionReversals: mergeLatest(restored.completionReversals, current.completionReversals, 'reversedAt'),
    trophyClaims: merge(restored.trophyClaims, current.trophyClaims),
    unlockedTitleIds: [...new Set([...restored.unlockedTitleIds, ...current.unlockedTitleIds])],
    unlockedTrophyIds: [...new Set([...restored.unlockedTrophyIds, ...current.unlockedTrophyIds])],
    equippedTitleId: restored.equippedTitleId || current.equippedTitleId,
    divinePotential: current.divinePotential || restored.divinePotential || null,
    adventureClaims: merge(restored.adventureClaims, current.adventureClaims),
    adventures: (() => {
      const mergePeriod = (a, b) => {
        if (a.period !== b.period) return a.period > b.period ? a : b;
        const entries = { ...a.entries };
        for (const [id, item] of Object.entries(b.entries)) {
          const prev = entries[id] || { p: 0, w: 0, e: 0 };
          entries[id] = { p: Math.max(prev.p, item.p), w: Math.max(prev.w || 0, item.w || 0), e: Math.max(prev.e, item.e) };
        }
        return { period: a.period, playVersion: Math.max(a.playVersion || 1, b.playVersion || 1),
          playMinutes: Math.max(a.playMinutes, b.playMinutes),
          watchMinutes: Math.max(a.watchMinutes || 0, b.watchMinutes || 0),
          episodes: Math.max(a.episodes, b.episodes),
          claimed: { play: a.claimed.play || b.claimed.play, watch: !!(a.claimed.watch || b.claimed.watch), episodes: a.claimed.episodes || b.claimed.episodes },
          entries };
      };
      return { daily: mergePeriod(restored.adventures.daily, current.adventures.daily),
        weekly: mergePeriod(restored.adventures.weekly, current.adventures.weekly) };
    })(),
  });
}

function mergeProgressionRestoreActivity(current, restored) {
  const combined = [...current];
  const seen = new Set(current.map(item => item.id));
  for (const item of restored) if (!seen.has(item.id)) { combined.push(item); seen.add(item.id); }
  if (combined.length > 50000) throw new Error('The combined Activity History exceeds the supported size.');
  return combined;
}

// Prepare a reversal for the existing archive commit path; no claim is changed until the caller saves it.
function reverseProgressionCompletionClaim(archive, entryId, when = new Date().toISOString()) {
  const ledger = normalizeProgressionLedger(archive.progression, archive.activity);
  const claim = ledger.completionClaims.find(item => item.entryId === entryId);
  if (!claim) return null;
  const requested = Date.parse(when);
  if (!Number.isFinite(requested)) throw new Error('Invalid completion reversal time.');
  const at = new Date(Math.max(requested, Date.parse(claim.claimedAt))).toISOString();
  const next = structuredClone(archive);
  next.activity.unshift({ id: crypto.randomUUID(), text: `Reversed completion reward claim for ${claim.title}.`, at,
    category: claim.category, entryId: claim.entryId, title: claim.title, reversalOf: claim.id });
  next.progression = normalizeProgressionLedger(ledger, next.activity);
  return next;
}

function progressionLedger() { return normalizeProgressionLedger(state.progression, state.activity); }

function progressionXPValue(entries = state.entries, ledger = progressionLedger()) {
  // Reuse the same combined time aggregate shown on Home as the time-XP source.
  const recorded = journeyRecordedTime(entries);
  const automaticTimeXP = recorded.minutes * 250 / 60;
  let watchedEpisodes = 0;
  for (const entry of entries) {
    const type = collectionType(entry.category);
    if (type === COLLECTION_TYPES.ANIME) {
      watchedEpisodes += Math.max(0, Number(animeEpisodeStats(entry).watched) || 0);
    } else if (type === COLLECTION_TYPES.ANIME_MOVIES && ['OVA', 'Special', 'TV Series'].includes(inferredMediaType(entry))) {
      watchedEpisodes += Math.max(0, Number(animeEpisodeStats(entry).watched) || 0);
    }
  }
  const automaticEpisodeXP = watchedEpisodes * 25;
  const claimedXP = [...ledger.completionClaims, ...ledger.trophyClaims, ...(ledger.adventureClaims || [])].reduce((total, claim) => total + claim.xp, 0);
  // Divine Potential: automatic XP accrued after activation (above the stored baseline) earns 2.5x.
  // Claim XP is multiplied at claim time and stored multiplied, so claimedXP needs no adjustment.
  const rawAutomaticXP = automaticTimeXP + automaticEpisodeXP;
  const dp = ledger.divinePotential;
  const automaticXP = dp ? dp.baselineAutomaticXP + Math.max(0, rawAutomaticXP - dp.baselineAutomaticXP) * 2.5 : rawAutomaticXP;
  const totalXP = automaticXP + claimedXP;
  return {
    recordedMinutes: recorded.minutes,
    automaticTimeXP,
    watchedEpisodes,
    automaticEpisodeXP,
    automaticXP,
    rawAutomaticXP,
    divinePotentialActive: !!dp,
    claimedXP,
    totalXP: Number.isFinite(totalXP) ? totalXP : 0,
  };
}

function progressionAgeThreshold(age) {
  // AGE advancement costs scaled x1.25 (locked 2026-12-23) so AGE aligns with the scaled trophy ladder.
  const value = Math.max(1, Math.floor(Number(age) || 1));
  if (value <= 71) { const n = value - 1; return Math.round((500 * n + 50 * n * (n - 1) / 2) * 1.25); }
  if (value <= 501) return 194688 + (value - 71) * 5000;
  if (value <= 601) return 2344688 + (value - 501) * 7500;
  if (value <= 701) return 3094688 + (value - 601) * 10000;
  if (value <= 800) return 4094688 + (value - 701) * 12500;
  if (value <= 900) return 5334688 + (value - 800) * 18750;
  if (value <= 1000) return 7209688 + (value - 900) * 25000;
  return 9709688 + (value - 1000) * 12500;
}

function progressionAgeCost(age) {
  const value = Math.max(1, Math.floor(Number(age) || 1));
  if (value <= 70) return Math.round((500 + 50 * (value - 1)) * 1.25);
  if (value <= 500) return 5000;
  if (value <= 600) return 7500;
  if (value <= 700) return 10000;
  if (value <= 799) return 12500;
  if (value <= 899) return 18750;
  if (value <= 999) return 25000;
  return 12500;
}

function progressionRarity(age) {
  if (age >= 801) return 'Reality Breaker';
  if (age >= 701) return 'Divine';
  if (age >= 601) return 'Mythic';
  if (age >= 501) return 'Exotic';
  if (age >= 401) return 'Legendary';
  if (age >= 301) return 'Epic';
  if (age >= 201) return 'Rare';
  if (age >= 101) return 'Uncommon';
  return 'Common';
}

function progressionAgeState(totalXP) {
  const total = Math.max(0, Number(totalXP) || 0);
  let low = 1;
  let high = Math.max(2, Math.floor(total / 500) + 2);
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (progressionAgeThreshold(middle) <= total) low = middle;
    else high = middle;
  }
  const age = low;
  const xpIntoAge = Math.max(0, total - progressionAgeThreshold(age));
  const xpRequired = progressionAgeCost(age);
  return { age, xpIntoAge, xpRequired, percent: Math.min(100, xpIntoAge / xpRequired * 100), nextAge: age + 1 };
}

function progressionSummary() {
  const xp = progressionXPValue();
  const ageState = progressionAgeState(xp.totalXP);
  return { ...xp, ...ageState, rarity: progressionRarity(ageState.age) };
}

function formatProgressionXP(value) {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Number.isFinite(value) ? value : 0);
}

// v633 (Klaus): final Title ladder from titles-final-draft.txt.
// 34 regular Titles; Divine Titles have no subtitle. Street Level is
// the first supplied full-panel artwork (title + divider + subtitle
// baked in); the rest use rarity-emblem placeholder panels until
// Klaus supplies their art, one file per Title in assets/titles/.
// v644 (Klaus): A Century Old, a 35th regular Title (Common, AGE 100
// bracket beside National Level), granted only when its AGE 100
// trophy is claimed -- the first trophy that rewards XP + a Title.
// Its antique clock-face art is still to be supplied, so it uses the
// placeholder panel for now. The optional 6th tuple field names the
// trophy whose claim grants the Title.
const PROGRESSION_TITLE_DEFINITIONS = Object.freeze([
  [1, 'Street Level', 'Common', 'Ordinary. Nothing more — yet.', './assets/titles/street-level.png'],
  [25, 'Town Level', 'Common', 'A name whispered in one small town.', './assets/titles/town-level.png'],
  [50, 'City Level', 'Common', 'Cities have begun to notice you.', './assets/titles/city-level.png'],
  [75, 'State Level', 'Common', 'Your shadow crosses borders.', './assets/titles/state-level.png'],
  [100, 'National Level', 'Common', 'A whole nation knows your name.', './assets/titles/national-level.png'],
  [100, 'A Century Old', 'Common', "So, how does it feel to hit the century mark? I heard it's quite rare in your world.", './assets/titles/a-century-old.png', 'trophy-common-61'],
  [125, 'Continental Level', 'Uncommon', 'A continent speaks your name.', './assets/titles/continental-level.png'],
  [150, 'Lunar Level', 'Uncommon', 'The moon is no longer beyond you.', './assets/titles/lunar-level.png'],
  [175, 'Planetary Level', 'Uncommon', 'A world could fall by your hand.', './assets/titles/planetary-level.png'],
  [200, 'Multi-Planetary Level', 'Uncommon', 'Worlds are only stepping stones.', './assets/titles/multi-planetary-level.png'],
  [200, 'Two Centuries Old', 'Uncommon', 'Wait. Humans in your world do not live this long.', './assets/titles/two-centuries-old.png', 'trophy-uncommon-62'],
  [225, 'Stellar Level', 'Rare', 'Stars fall in your shadow.', './assets/titles/stellar-level.png'],
  [250, 'Solar System Level', 'Rare', 'This should be enough to destroy the whole solar system.', './assets/titles/solar-system-level.png'],
  [275, 'Multi-Solar System Level', 'Rare', 'Systems cannot escape your reach.', './assets/titles/multi-solar-system-level.png'],
  [300, 'Star Cluster Level', 'Rare', 'A cluster of stars bows to you.'],
  [325, 'Galactic Level', 'Epic', 'Galaxies fall beneath your shadow.'],
  [350, 'Galaxy Cluster Level', 'Epic', 'Clusters of galaxies tremble.'],
  [375, 'Supercluster Level', 'Epic', 'The largest structures fear you.'],
  [400, 'Universal Level', 'Epic', 'The universe is yours to destroy.'],
  [425, 'Low Multiversal Level', 'Legendary', 'Your shadow is starting to reach the multiverse.'],
  [450, 'Multiversal Level', 'Legendary', 'The multiverse trembles before you.'],
  [475, 'High Multiversal Level', 'Legendary', 'Countless realities bow to you.'],
  [500, 'Complex Multiversal Level', 'Legendary', 'Even tangled realities cannot escape you.'],
  [525, 'Hyperversal Level', 'Exotic', 'Dimensions fold beneath your will.'],
  [550, 'High Hyperversal Level', 'Exotic', 'Higher dimensions cannot hold you.'],
  [575, 'Outerversal Level', 'Exotic', 'You stand beyond every verse.'],
  [600, 'High Outerversal Level', 'Exotic', 'Nothing known exists above you.'],
  [625, 'Beyond Space and Time', 'Mythic', 'Space cannot contain you. Time cannot age you.'],
  [650, 'Beyond Dimensions', 'Mythic', 'Dimensions cannot bind you.'],
  [675, 'Beyond Causality', 'Mythic', 'Cause and effect bow to you.'],
  [700, 'Beyond Reality', 'Mythic', 'Reality is beneath you.'],
  [725, 'Beyond Creation', 'Divine', ''],
  [750, 'Witness of Eternity', 'Divine', ''],
  [775, 'Sovereign of Realities', 'Divine', ''],
  [800, 'The Absolute', 'Divine', ''],
  [850, 'Destroyer of Realities', 'Divine', ''],
].map(([unlockAge, name, rarity, description, artwork, requiredTrophyClaimId]) => Object.freeze({
  id: `title-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  name, rarity, unlockAge, description, artwork: artwork || '',
  requiredTrophyClaimId: requiredTrophyClaimId || '',
})));
// Hidden Titles never render a ??? slot; they appear only once earned.
// Absolute Destruction (Klaus): AGE 1000 + every trophy up to Divine
// unlocked. Fall of the Destroyer: every trophy unlocked, no subtitle.
const PROGRESSION_HIDDEN_TITLES = Object.freeze([
  Object.freeze({ id: 'secret-absolute-destruction', name: 'Absolute Destruction', rarity: 'King of Destruction', unlockAge: 1000, description: 'Nothing remains beyond destruction.', artwork: '', hidden: true }),
  Object.freeze({ id: 'secret-fall-of-the-destroyer', name: 'Fall of the Destroyer', rarity: 'Reality Breaker', unlockAge: null, description: '', artwork: '', hidden: true }),
]);
function progressionTitles() { return [...PROGRESSION_TITLE_DEFINITIONS]; }
function progressionHiddenTitles() { return [...PROGRESSION_HIDDEN_TITLES]; }
function progressionAllTitles() { return [...PROGRESSION_TITLE_DEFINITIONS, ...PROGRESSION_HIDDEN_TITLES]; }
// Placeholder panel for Titles whose full artwork Klaus has not
// supplied yet: rarity emblem + name + divider + subtitle, matching
// the baked-in layout of the finished panels. Divine/hidden Titles
// with no subtitle stand alone (no divider).
function progressionTitlePlaceholderMarkup(title, className = '') {
  return `<span class="title-placeholder-panel ${className}">${progressionRarityImageMarkup(title.rarity, 'title-placeholder-emblem', false)}<strong class="title-placeholder-name">${esc(title.name)}</strong>${title.description ? `<span class="title-placeholder-divider" aria-hidden="true"></span><span class="title-placeholder-subtitle">${esc(title.description)}</span>` : ''}</span>`;
}
function progressionTitlePanelMarkup(title, className = '') {
  return title.artwork
    ? `<img class="title-panel-art ${className}" src="${esc(title.artwork)}" alt="${esc(title.name)}${title.description ? ` — ${esc(title.description)}` : ''}" decoding="async" draggable="false">`
    : progressionTitlePlaceholderMarkup(title, className);
}

const TROPHY_DEFINITIONS = Object.freeze([{"id":"trophy-common-01","name":"Welcome to the Archive","rarity":"Common","xp":1000,"category":"Archivist","requirement":"Add your first archive entry.","checks":[["totalEntries",1]]},{"id":"trophy-common-02","name":"A Gamer's Chronicle","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Add one Gaming entry.","checks":[["entriesGames",1]]},{"id":"trophy-common-03","name":"The Anime Library","rarity":"Common","xp":1000,"category":"Anime","requirement":"Add one Anime entry.","checks":[["entriesAnime",1]]},{"id":"trophy-common-04","name":"Beyond the Main Story","rarity":"Common","xp":1000,"category":"DLC","requirement":"Add one DLC/Expansion entry.","checks":[["entriesDlc",1]]},{"id":"trophy-common-05","name":"Cinema Collection","rarity":"Common","xp":1000,"category":"Movies","requirement":"Add one Anime Movies entry.","checks":[["entriesMovies",1]]},{"id":"trophy-common-06","name":"The Growing Archive","rarity":"Common","xp":1000,"category":"Archivist","requirement":"Reach 150 total archive entries.","checks":[["totalEntries",150.0]]},{"id":"trophy-common-07","name":"A Shelf of Stories","rarity":"Common","xp":1000,"category":"Archivist","requirement":"Reach 300 total archive entries.","checks":[["totalEntries",300.0]]},{"id":"trophy-common-08","name":"Cover Curator","rarity":"Common","xp":1000,"category":"Archivist","requirement":"Have cover artwork saved for an entry.","checks":[["coverCount",1]]},{"id":"trophy-common-09","name":"Storykeeper","rarity":"Common","xp":1000,"category":"Archivist","requirement":"Save a Story Overview for an entry.","checks":[["storyCount",1]]},{"id":"trophy-common-10","name":"Personal Verdict","rarity":"Common","xp":1000,"category":"Anime","requirement":"Assign a rank to at least 3 Anime entries.","checks":[["rankAssignedAnime",3.0]]},{"id":"trophy-common-11","name":"First Blood, First Victory","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Complete 3 games.","checks":[["completedGames",3.0]]},{"id":"trophy-common-12","name":"Victory, Again","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Complete 6 games.","checks":[["completedGames",6.0]]},{"id":"trophy-common-13","name":"Worlds Begin to Fall","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Complete 9 games.","checks":[["completedGames",9.0]]},{"id":"trophy-common-14","name":"Endings Earned","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Complete 15 games.","checks":[["completedGames",15.0]]},{"id":"trophy-common-15","name":"The Chronicle Thickens","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Complete 30 games.","checks":[["completedGames",30.0]]},{"id":"trophy-common-16","name":"The Adventure Begins","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Record 10 total gaming hours.","checks":[["hoursGames",10]]},{"id":"trophy-common-17","name":"Settling Into the Archive","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Reach 50 total gaming hours.","checks":[["hoursGames",50]]},{"id":"trophy-common-18","name":"A Long Adventure","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Record at least 5 hours in one game.","checks":[["singleGameHoursMax",5.0]]},{"id":"trophy-common-19","name":"Genre Explorer","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Complete games spanning 2 different genres.","checks":[["genresGamesCompleted",2]]},{"id":"trophy-common-20","name":"Versatile Player","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Complete games spanning 3 different genres.","checks":[["genresGamesCompleted",3]]},{"id":"trophy-common-21","name":"The Opening Episode","rarity":"Common","xp":1000,"category":"Anime","requirement":"Watch 3 anime episodes.","checks":[["episodesTotal",3.0]]},{"id":"trophy-common-22","name":"Just One More","rarity":"Common","xp":1000,"category":"Anime","requirement":"Watch 30 episodes.","checks":[["episodesTotal",30.0]]},{"id":"trophy-common-23","name":"The Story Continues","rarity":"Common","xp":1000,"category":"Anime","requirement":"Watch 75 episodes.","checks":[["episodesTotal",75.0]]},{"id":"trophy-common-24","name":"Deep Into the Story","rarity":"Common","xp":1000,"category":"Anime","requirement":"Watch 150 episodes.","checks":[["episodesTotal",150.0]]},{"id":"trophy-common-25","name":"The Long Watch Begins","rarity":"Common","xp":1000,"category":"Anime","requirement":"Watch 300 episodes.","checks":[["episodesTotal",300.0]]},{"id":"trophy-common-26","name":"A Story Completed","rarity":"Common","xp":1000,"category":"Anime","requirement":"Fully watch 3 anime.","checks":[["completedAnime",3.0]]},{"id":"trophy-common-27","name":"Another Farewell","rarity":"Common","xp":1000,"category":"Anime","requirement":"Fully watch 6 anime.","checks":[["completedAnime",6.0]]},{"id":"trophy-common-28","name":"Stories Brought to Rest","rarity":"Common","xp":1000,"category":"Anime","requirement":"Fully watch 9 anime.","checks":[["completedAnime",9.0]]},{"id":"trophy-common-29","name":"Hours in Another World","rarity":"Common","xp":1000,"category":"Anime","requirement":"Reach 25 total anime watch hours.","checks":[["hoursAnime",25]]},{"id":"trophy-common-30","name":"Anime Enthusiast","rarity":"Common","xp":1000,"category":"Anime","requirement":"Reach 50 anime watch hours.","checks":[["hoursAnime",50]]},{"id":"trophy-common-31","name":"The Story Isn't Over","rarity":"Common","xp":1000,"category":"DLC","requirement":"Complete 2 DLCs.","checks":[["completedDlc",2.0]]},{"id":"trophy-common-32","name":"The Tale Expands","rarity":"Common","xp":1000,"category":"DLC","requirement":"Complete 4 DLCs.","checks":[["completedDlc",4.0]]},{"id":"trophy-common-33","name":"Chapters Beyond the Ending","rarity":"Common","xp":1000,"category":"DLC","requirement":"Complete 6 DLCs.","checks":[["completedDlc",6.0]]},{"id":"trophy-common-34","name":"Expansion Explorer","rarity":"Common","xp":1000,"category":"DLC","requirement":"Complete 10 DLCs.","checks":[["completedDlc",10.0]]},{"id":"trophy-common-35","name":"Seasoned in Extra Chapters","rarity":"Common","xp":1000,"category":"DLC","requirement":"Complete 20 DLCs.","checks":[["completedDlc",20.0]]},{"id":"trophy-common-36","name":"Beyond the Credits","rarity":"Common","xp":1000,"category":"DLC","requirement":"Record 10 total DLC hours.","checks":[["hoursDlc",10]]},{"id":"trophy-common-37","name":"Extended Adventure","rarity":"Common","xp":1000,"category":"DLC","requirement":"Record 30 total DLC hours.","checks":[["hoursDlc",30]]},{"id":"trophy-common-38","name":"Back for More","rarity":"Common","xp":1000,"category":"DLC","requirement":"Complete 4 DLCs belonging to one parent game.","checks":[["dlcSameParentMax",4.0]]},{"id":"trophy-common-39","name":"Beyond a Single World","rarity":"Common","xp":1000,"category":"DLC","requirement":"Complete DLCs belonging to 10 different parent games.","checks":[["dlcParentGamesDistinct",10]]},{"id":"trophy-common-40","name":"Platinum Dawn","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Earn 1 PlayStation Platinum Trophy.","checks":[["platinumCount",1.0]]},{"id":"trophy-common-41","name":"Movie Night","rarity":"Common","xp":1000,"category":"Anime","requirement":"Fully watch 4 Anime Movies entries.","checks":[["completedAnime",4.0]]},{"id":"trophy-common-42","name":"An Evening of Cinema","rarity":"Common","xp":1000,"category":"Movies","requirement":"Fully watch 6 entries.","checks":[["completedMovies",6.0]]},{"id":"trophy-common-43","name":"The Silver Screen Beckons","rarity":"Common","xp":1000,"category":"Movies","requirement":"Fully watch 9 entries.","checks":[["completedMovies",9.0]]},{"id":"trophy-common-44","name":"Cinema Explorer","rarity":"Common","xp":1000,"category":"Movies","requirement":"Fully watch 15 entries.","checks":[["completedMovies",15.0]]},{"id":"trophy-common-45","name":"Stories Upon the Screen","rarity":"Common","xp":1000,"category":"Movies","requirement":"Fully watch 30 entries.","checks":[["completedMovies",30.0]]},{"id":"trophy-common-46","name":"The Big Screen","rarity":"Common","xp":1000,"category":"Movies","requirement":"Complete 4 Movie-classified entries.","checks":[["completedMovieClassified",4.0]]},{"id":"trophy-common-47","name":"Original Adventure","rarity":"Common","xp":1000,"category":"Movies","requirement":"Complete 3 OVAs.","checks":[["completedOva",3.0]]},{"id":"trophy-common-48","name":"Special Occasion","rarity":"Common","xp":1000,"category":"Movies","requirement":"Complete 3 Specials.","checks":[["completedSpecial",3.0]]},{"id":"trophy-common-49","name":"A Short Story","rarity":"Common","xp":1000,"category":"Movies","requirement":"Fully watch 50 Anime Movies entries shorter than 60 minutes each.","checks":[["shortMovies",50]]},{"id":"trophy-common-50","name":"Feature Presentation","rarity":"Common","xp":1000,"category":"Movies","requirement":"Fully watch 10 Anime Movies entries lasting at least 60 minutes each.","checks":[["featureMovies",10]]},{"id":"trophy-common-51","name":"Captured for Eternity","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Have 10 games recorded to YouTube.","checks":[["youtubeRecordedGames",10]]},{"id":"trophy-common-52","name":"A-Rank Admirer","rarity":"Common","xp":1000,"category":"Anime","requirement":"Fully watch 8 Anime entries assigned A rank.","checks":[["rankedA",8.0]]},{"id":"trophy-common-53","name":"Two Worlds at Once","rarity":"Common","xp":1000,"category":"Archivist","requirement":"Play games and watch anime at the same time.","checks":[["currentlyPlaying",3],["currentlyWatching",3]]},{"id":"trophy-common-54","name":"Across Generations","rarity":"Common","xp":1000,"category":"Gaming","requirement":"Complete games originally released in 2 different decades.","checks":[["decadesGamesCompleted",2]]},{"id":"trophy-common-55","name":"A Complete Chronicle","rarity":"Common","xp":1000,"category":"Archivist","requirement":"Complete entries with cover, story, and time recorded.","checks":[["completeRecords",30.0]]},{"id":"trophy-common-56","name":"The Four Pillars","rarity":"Common","xp":1000,"category":"Four Collections","requirement":"Hit the Hours Milestone in all 4 Collections.","checks":[["hoursGames",312.5],["hoursDlc",25.0],["hoursAnime",312.5],["hoursMovies",50.0]]},{"id":"trophy-common-57","name":"Hours Well Lived","rarity":"Common","xp":1000,"category":"Archivist","requirement":"Reach 100 combined play/watch hours.","checks":[["hoursCombined",100.0]]},{"id":"trophy-common-58","name":"Time Devoted","rarity":"Common","xp":1000,"category":"Archivist","requirement":"Reach 250 combined play/watch hours.","checks":[["hoursCombined",250.0]]},{"id":"trophy-common-59","name":"A Life in Other Worlds","rarity":"Common","xp":1000,"category":"Archivist","requirement":"Reach 500 combined play/watch hours.","checks":[["hoursCombined",500.0]]},{"id":"trophy-common-60","name":"The Young Adventurer","rarity":"Common","xp":1000,"category":"Progression","requirement":"Reach AGE 50.","checks":[["age",50]]},{"id":"trophy-common-61","name":"A Century Old","rarity":"Common","xp":1000,"category":"Progression","requirement":"Reach AGE 100.","checks":[["age",100]],"grantsTitleId":"title-a-century-old"},{"id":"trophy-uncommon-01","name":"Established Archivist","rarity":"Uncommon","xp":2000,"category":"Archivist","requirement":"Reach 450 total archive entries.","checks":[["totalEntries",450.0]]},{"id":"trophy-uncommon-02","name":"A Diverse Library","rarity":"Uncommon","xp":2000,"category":"Archivist","requirement":"Have at least 30 entries in each of the four collections.","checks":[["minCollectionEntries",30]]},{"id":"trophy-uncommon-03","name":"Across the Decades","rarity":"Uncommon","xp":2000,"category":"Archivist","requirement":"Archive works originally released across 3 different decades.","checks":[["decadesArchive",3]]},{"id":"trophy-uncommon-04","name":"Franchise Collector","rarity":"Uncommon","xp":2000,"category":"Franchise","requirement":"Have 15 entries belonging to one franchise.","checks":[["franchiseMaxEntries",15]]},{"id":"trophy-uncommon-05","name":"Gallery Apprentice","rarity":"Uncommon","xp":2000,"category":"Archivist","requirement":"Save cover artwork for 50 entries.","checks":[["coverCount",50]]},{"id":"trophy-uncommon-06","name":"Gallery Curator","rarity":"Uncommon","xp":2000,"category":"Archivist","requirement":"Save cover artwork for 100 entries.","checks":[["coverCount",100]]},{"id":"trophy-uncommon-07","name":"A-Rank Collector","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Fully watch 13 Anime entries assigned A rank.","checks":[["rankedA",13.0]]},{"id":"trophy-uncommon-08","name":"Tales Worth Remembering","rarity":"Uncommon","xp":2000,"category":"Archivist","requirement":"Save Story Overviews for 50 entries.","checks":[["storyCount",50]]},{"id":"trophy-uncommon-09","name":"Recorded Memories","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Have 50 game entries marked as recorded to YouTube.","checks":[["youtubeRecordedGames",50]]},{"id":"trophy-uncommon-10","name":"Connected Stories","rarity":"Uncommon","xp":2000,"category":"Archivist","requirement":"Create 15 Related Works links between archive entries.","checks":[["relatedLinks",15.0]]},{"id":"trophy-uncommon-11","name":"Adventures in Earnest","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Complete 60 games.","checks":[["completedGames",60.0]]},{"id":"trophy-uncommon-12","name":"A Trail of Victories","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Complete 120 games.","checks":[["completedGames",120.0]]},{"id":"trophy-uncommon-13","name":"Conqueror in the Making","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Complete 180 games.","checks":[["completedGames",180.0]]},{"id":"trophy-uncommon-14","name":"Across the Years","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Complete games originally released in 15 different calendar years.","checks":[["yearsGamesCompleted",15]]},{"id":"trophy-uncommon-15","name":"Through the Generations","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Complete games originally released in 3 different decades.","checks":[["decadesGamesCompleted",3]]},{"id":"trophy-uncommon-16","name":"Genre Wanderer","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Complete games covering 5 different genres.","checks":[["genresGamesCompleted",5]]},{"id":"trophy-uncommon-17","name":"Diverse Adventurer","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Complete games covering 8 different genres.","checks":[["genresGamesCompleted",8]]},{"id":"trophy-uncommon-18","name":"Hours Upon the Battlefield","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Reach 250 total recorded gaming hours.","checks":[["hoursGames",250.0]]},{"id":"trophy-uncommon-19","name":"A Memorable Adventure","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Record 10 hours in one game.","checks":[["singleGameHoursMax",10.0]]},{"id":"trophy-uncommon-20","name":"A World Worth Staying In","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Record 15 hours in one game.","checks":[["singleGameHoursMax",15.0]]},{"id":"trophy-uncommon-21","name":"Farewells Upon Farewells","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Fully watch 30 Anime entries.","checks":[["completedAnime",30.0]]},{"id":"trophy-uncommon-22","name":"Tales Told in Full","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Fully watch 45 Anime entries.","checks":[["completedAnime",45.0]]},{"id":"trophy-uncommon-23","name":"Worlds of Animation","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Fully watch 60 Anime entries.","checks":[["completedAnime",60.0]]},{"id":"trophy-uncommon-24","name":"Episode Traveller","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Watch 450 anime episodes.","checks":[["episodesTotal",450.0]]},{"id":"trophy-uncommon-25","name":"The Watch Deepens","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Watch 600 anime episodes.","checks":[["episodesTotal",600.0]]},{"id":"trophy-uncommon-26","name":"No Turning Back","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Watch 750 anime episodes.","checks":[["episodesTotal",750.0]]},{"id":"trophy-uncommon-27","name":"Beyond a Single Season","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Watch at least 72 episodes of one anime.","checks":[["episodesMaxOne",72.0]]},{"id":"trophy-uncommon-28","name":"The Long Journey","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Watch at least 150 episodes of one anime.","checks":[["episodesMaxOne",150.0]]},{"id":"trophy-uncommon-29","name":"Animated Memories","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Accumulate 100 anime watch hours.","checks":[["hoursAnime",100]]},{"id":"trophy-uncommon-30","name":"Devoted to the Screen","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Accumulate 250 anime watch hours.","checks":[["hoursAnime",250.0]]},{"id":"trophy-uncommon-31","name":"Journeys Beyond the Ending","rarity":"Uncommon","xp":2000,"category":"DLC","requirement":"Complete 30 DLCs.","checks":[["completedDlc",30.0]]},{"id":"trophy-uncommon-32","name":"Chapters Upon Chapters","rarity":"Uncommon","xp":2000,"category":"DLC","requirement":"Complete 40 DLCs.","checks":[["completedDlc",40.0]]},{"id":"trophy-uncommon-33","name":"Expansion Veteran","rarity":"Uncommon","xp":2000,"category":"DLC","requirement":"Complete 50 DLCs.","checks":[["completedDlc",50.0]]},{"id":"trophy-uncommon-34","name":"Time Beyond the Main Tale","rarity":"Uncommon","xp":2000,"category":"DLC","requirement":"Record 50 total DLC hours.","checks":[["hoursDlc",50]]},{"id":"trophy-uncommon-35","name":"Beyond the Base Game","rarity":"Uncommon","xp":2000,"category":"DLC","requirement":"Record 75 total DLC hours.","checks":[["hoursDlc",75]]},{"id":"trophy-uncommon-36","name":"An Extended Legacy","rarity":"Uncommon","xp":2000,"category":"DLC","requirement":"Record 100 total DLC hours.","checks":[["hoursDlc",100]]},{"id":"trophy-uncommon-37","name":"One Game, Many Stories","rarity":"Uncommon","xp":2000,"category":"DLC","requirement":"Complete 6 DLCs belonging to the same parent game.","checks":[["dlcSameParentMax",6.0]]},{"id":"trophy-uncommon-38","name":"Across Many Worlds","rarity":"Uncommon","xp":2000,"category":"DLC","requirement":"Complete DLCs belonging to 25 different parent games.","checks":[["dlcParentGamesDistinct",25]]},{"id":"trophy-uncommon-39","name":"Expansion Curator","rarity":"Uncommon","xp":2000,"category":"DLC","requirement":"Have 20 completed DLC entries with saved Story Overviews.","checks":[["dlcStoryCompleted",20.0]]},{"id":"trophy-uncommon-40","name":"Platinum Collector","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Earn 3 PlayStation Platinum trophies.","checks":[["platinumCount",3.0]]},{"id":"trophy-uncommon-41","name":"Evenings at the Cinema","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Fully watch 60 Anime Movies entries.","checks":[["completedAnime",60.0]]},{"id":"trophy-uncommon-42","name":"Patron of the Silver Screen","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Fully watch 80 Anime Movies entries.","checks":[["completedAnime",80.0]]},{"id":"trophy-uncommon-43","name":"Adventures Upon the Screen","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Fully watch 120 Anime Movies entries.","checks":[["completedAnime",120.0]]},{"id":"trophy-uncommon-44","name":"The Screening Room","rarity":"Uncommon","xp":2000,"category":"Movies","requirement":"Record 30 total Anime Movies watch hours.","checks":[["hoursMovies",30]]},{"id":"trophy-uncommon-45","name":"Cinema Nights","rarity":"Uncommon","xp":2000,"category":"Movies","requirement":"Record 50 total Anime Movies watch hours.","checks":[["hoursMovies",50]]},{"id":"trophy-uncommon-46","name":"A Collection of Films","rarity":"Uncommon","xp":2000,"category":"Movies","requirement":"Record 75 total Anime Movies watch hours.","checks":[["hoursMovies",75]]},{"id":"trophy-uncommon-47","name":"Beyond Television","rarity":"Uncommon","xp":2000,"category":"Movies","requirement":"Complete 30 OVA entries.","checks":[["completedOva",30.0]]},{"id":"trophy-uncommon-48","name":"Special Presentation","rarity":"Uncommon","xp":2000,"category":"Movies","requirement":"Complete 30 Special entries.","checks":[["completedSpecial",30.0]]},{"id":"trophy-uncommon-49","name":"The Film Enthusiast","rarity":"Uncommon","xp":2000,"category":"Movies","requirement":"Complete 80 entries classified as Movies.","checks":[["completedMovieClassified",80.0]]},{"id":"trophy-uncommon-50","name":"Franchise Film Festival","rarity":"Uncommon","xp":2000,"category":"Franchise","requirement":"Complete 12 Anime Movies entries belonging to one franchise.","checks":[["franchiseMaxCompletedMovies",12]]},{"id":"trophy-uncommon-51","name":"The Four Collections","rarity":"Uncommon","xp":2000,"category":"Four Collections","requirement":"Hit the Completion Milestone in all 4 Collections.","checks":[["completedGames",90.0],["completedAnime",30.0],["completedDlc",20.0],["completedMovies",40.0]]},{"id":"trophy-uncommon-52","name":"One World, Two Mediums","rarity":"Uncommon","xp":2000,"category":"Franchise","requirement":"Complete games and anime from the same franchise.","checks":[["franchiseGameAnime3",1]]},{"id":"trophy-uncommon-53","name":"The Taste of Excellence","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Fully watch 3 Anime entries assigned S rank.","checks":[["rankedS",3.0]]},{"id":"trophy-uncommon-54","name":"Keeper of Complete Records","rarity":"Uncommon","xp":2000,"category":"Archivist","requirement":"Have 50 completed entries with cover artwork and Story Overviews.","checks":[["completeCoverStory",50.0]]},{"id":"trophy-uncommon-55","name":"Chronicler of Victories","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Have 100 completed games marked as recorded to YouTube.","checks":[["youtubeCompletedGames",100]]},{"id":"trophy-uncommon-56","name":"Four Paths of Experience","rarity":"Uncommon","xp":2000,"category":"Four Collections","requirement":"Hit the Hours Milestone in all 4 Collections.","checks":[["hoursGames",625.0],["hoursDlc",75.0],["hoursAnime",625.0],["hoursMovies",100.0]]},{"id":"trophy-uncommon-57","name":"Different Editions","rarity":"Uncommon","xp":2000,"category":"Gaming","requirement":"Complete 6 games with different edition/version types.","checks":[["editionsDistinct",6]]},{"id":"trophy-uncommon-58","name":"Connected Universes","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Fully watch an anime and a related Anime Movies entry linked to it.","checks":[["relatedAnimeWith1Movie",1]]},{"id":"trophy-uncommon-59","name":"A Life Measured in Stories","rarity":"Uncommon","xp":2000,"category":"Archivist","requirement":"Accumulate 1,000 combined play/watch hours.","checks":[["hoursCombined",1000.0]]},{"id":"trophy-uncommon-60","name":"The Seasoned Adventurer","rarity":"Uncommon","xp":2000,"category":"Progression","requirement":"Reach AGE 150.","checks":[["age",150]]},{"id":"trophy-rare-01","name":"Veteran Archivist","rarity":"Rare","xp":3000,"category":"Archivist","requirement":"Reach 750 total archive entries.","checks":[["totalEntries",750.0]]},{"id":"trophy-rare-02","name":"The Four Shelves","rarity":"Rare","xp":3000,"category":"Archivist","requirement":"Have at least 60 entries in each of the four collections.","checks":[["minCollectionEntries",60]]},{"id":"trophy-rare-03","name":"Collector's Gallery","rarity":"Rare","xp":3000,"category":"Archivist","requirement":"Save cover artwork for 200 entries.","checks":[["coverCount",200]]},{"id":"trophy-rare-04","name":"The Written Legacy","rarity":"Rare","xp":3000,"category":"Archivist","requirement":"Save Story Overviews for 200 entries.","checks":[["storyCount",200]]},{"id":"trophy-rare-05","name":"A-Rank Veteran","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Fully watch 20 Anime entries assigned A rank.","checks":[["rankedA",20.0]]},{"id":"trophy-rare-06","name":"Franchise Historian","rarity":"Rare","xp":3000,"category":"Franchise","requirement":"Have 30 distinct entries belonging to one franchise.","checks":[["franchiseMaxEntries",30]]},{"id":"trophy-rare-07","name":"Stories Across the Ages","rarity":"Rare","xp":3000,"category":"Archivist","requirement":"Archive works originally released across 4 different decades.","checks":[["decadesArchive",4]]},{"id":"trophy-rare-08","name":"Threads Between Worlds","rarity":"Rare","xp":3000,"category":"Archivist","requirement":"Have 30 distinct Related Works connections between archive entries.","checks":[["relatedLinks",30.0]]},{"id":"trophy-rare-09","name":"Victories of Renown","rarity":"Rare","xp":3000,"category":"Gaming","requirement":"Complete 225 games.","checks":[["completedGames",225.0]]},{"id":"trophy-rare-10","name":"Worlds Bow Before You","rarity":"Rare","xp":3000,"category":"Gaming","requirement":"Complete 270 games.","checks":[["completedGames",270.0]]},{"id":"trophy-rare-11","name":"Master of Many Genres","rarity":"Rare","xp":3000,"category":"Gaming","requirement":"Complete games spanning 10 different genres.","checks":[["genresGamesCompleted",10]]},{"id":"trophy-rare-12","name":"Saga Conqueror","rarity":"Rare","xp":3000,"category":"Franchise","requirement":"Complete 9 distinct base-game titles belonging to the same franchise.","checks":[["franchiseMaxCompletedGames",9]]},{"id":"trophy-rare-13","name":"The Recorded Legacy","rarity":"Rare","xp":3000,"category":"Gaming","requirement":"Have 200 completed games marked as recorded to YouTube.","checks":[["youtubeCompletedGames",200]]},{"id":"trophy-rare-14","name":"Hours of the Veteran","rarity":"Rare","xp":3000,"category":"Gaming","requirement":"Accumulate 500 total gaming hours.","checks":[["hoursGames",500]]},{"id":"trophy-rare-15","name":"Veteran of Virtual Worlds","rarity":"Rare","xp":3000,"category":"Gaming","requirement":"Accumulate 750 total gaming hours.","checks":[["hoursGames",750]]},{"id":"trophy-rare-16","name":"The Long Expedition","rarity":"Rare","xp":3000,"category":"Gaming","requirement":"Record 20 hours in a single game.","checks":[["singleGameHoursMax",20.0]]},{"id":"trophy-rare-17","name":"A World Beyond Time","rarity":"Rare","xp":3000,"category":"Gaming","requirement":"Record 30 hours in a single game.","checks":[["singleGameHoursMax",30.0]]},{"id":"trophy-rare-18","name":"Through Years Uncounted","rarity":"Rare","xp":3000,"category":"Gaming","requirement":"Complete games originally released in 15 different calendar years.","checks":[["yearsGamesCompleted",15]]},{"id":"trophy-rare-19","name":"Farewells of the Traveller","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Fully watch 75 Anime entries.","checks":[["completedAnime",75.0]]},{"id":"trophy-rare-20","name":"Tales Without Number","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Fully watch 90 Anime entries.","checks":[["completedAnime",90.0]]},{"id":"trophy-rare-21","name":"The Endless Broadcast","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Watch 900 cumulative Anime episodes.","checks":[["episodesTotal",900.0]]},{"id":"trophy-rare-22","name":"Deeper Into the Tale","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Watch 1,200 cumulative Anime episodes.","checks":[["episodesTotal",1200.0]]},{"id":"trophy-rare-23","name":"Stories Without End","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Watch 1,500 cumulative Anime episodes.","checks":[["episodesTotal",1500.0]]},{"id":"trophy-rare-24","name":"The Endless Story","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Watch at least 225 episodes of one Anime entry.","checks":[["entriesAnime",1]]},{"id":"trophy-rare-25","name":"Animated Odyssey","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Accumulate 500 Anime watch hours.","checks":[["hoursAnime",500]]},{"id":"trophy-rare-26","name":"Wonder Without Measure","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Accumulate 750 Anime watch hours.","checks":[["hoursAnime",750]]},{"id":"trophy-rare-27","name":"Seasoned Anime Explorer","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Watch at least 72 episodes in each of 9 different Anime entries.","checks":[["episodesEntriesAtLeast:72",9]]},{"id":"trophy-rare-28","name":"Across Animated Worlds","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Fully watch anime spanning 5 different genres.","checks":[["genresAnimeCompleted",5]]},{"id":"trophy-rare-29","name":"Adventures Beyond Counting","rarity":"Rare","xp":3000,"category":"DLC","requirement":"Complete 60 DLCs.","checks":[["completedDlc",60.0]]},{"id":"trophy-rare-30","name":"Chapters Without End","rarity":"Rare","xp":3000,"category":"DLC","requirement":"Complete 70 DLCs.","checks":[["completedDlc",70.0]]},{"id":"trophy-rare-31","name":"Extended Campaign","rarity":"Rare","xp":3000,"category":"DLC","requirement":"Record 125 total DLC hours.","checks":[["hoursDlc",125]]},{"id":"trophy-rare-32","name":"Endless Expansions","rarity":"Rare","xp":3000,"category":"DLC","requirement":"Record 150 total DLC hours.","checks":[["hoursDlc",150]]},{"id":"trophy-rare-33","name":"One World, Many Adventures","rarity":"Rare","xp":3000,"category":"DLC","requirement":"Complete 8 DLC entries belonging to the same parent game.","checks":[["dlcSameParentMax",8.0]]},{"id":"trophy-rare-34","name":"Expansion Traveller","rarity":"Rare","xp":3000,"category":"DLC","requirement":"Complete DLCs belonging to 45 different parent games.","checks":[["dlcParentGamesDistinct",45]]},{"id":"trophy-rare-35","name":"Expansions Across Genres","rarity":"Rare","xp":3000,"category":"DLC","requirement":"Complete DLCs across genres and parent games.","checks":[["dlcGenresDistinct",3],["dlcParentGamesDistinct",9]]},{"id":"trophy-rare-36","name":"Platinum Hunter","rarity":"Rare","xp":3000,"category":"Gaming","requirement":"Earn 7 PlayStation Platinum trophies.","checks":[["platinumCount",7.0]]},{"id":"trophy-rare-37","name":"The Cinema Chronicle","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Fully watch 140 Anime Movies entries.","checks":[["completedAnime",140.0]]},{"id":"trophy-rare-38","name":"Adventures in Silver Light","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Fully watch 160 Anime Movies entries.","checks":[["completedAnime",160.0]]},{"id":"trophy-rare-39","name":"Cinema Marathon","rarity":"Rare","xp":3000,"category":"Movies","requirement":"Accumulate 125 Anime Movies watch hours.","checks":[["hoursMovies",125]]},{"id":"trophy-rare-40","name":"The Dedicated Cinephile","rarity":"Rare","xp":3000,"category":"Movies","requirement":"Accumulate 175 Anime Movies watch hours.","checks":[["hoursMovies",175]]},{"id":"trophy-rare-41","name":"Film Collection Veteran","rarity":"Rare","xp":3000,"category":"Movies","requirement":"Complete 100 entries classified as Movies.","checks":[["completedMovieClassified",100.0]]},{"id":"trophy-rare-42","name":"Master of Short Stories","rarity":"Rare","xp":3000,"category":"Movies","requirement":"Fully watch 100 Anime Movies entries shorter than 60 minutes each.","checks":[["shortMovies",100]]},{"id":"trophy-rare-43","name":"Feature Film Enthusiast","rarity":"Rare","xp":3000,"category":"Movies","requirement":"Fully watch 50 Anime Movies entries lasting at least 60 minutes each.","checks":[["featureMovies",50]]},{"id":"trophy-rare-44","name":"Cinema Across Universes","rarity":"Rare","xp":3000,"category":"Franchise","requirement":"Complete Anime Movies entries belonging to 15 different franchises.","checks":[["franchiseDistinctCompletedMovies",15]]},{"id":"trophy-rare-45","name":"Hours Upon Hours","rarity":"Rare","xp":3000,"category":"Archivist","requirement":"Reach 1,500 combined play/watch hours.","checks":[["hoursCombined",1500.0]]},{"id":"trophy-rare-46","name":"The Legacy of Hours","rarity":"Rare","xp":3000,"category":"Archivist","requirement":"Reach 2,000 combined play/watch hours.","checks":[["hoursCombined",2000.0]]},{"id":"trophy-rare-47","name":"Four Complete Libraries","rarity":"Rare","xp":3000,"category":"Four Collections","requirement":"Hit the Completion Milestone in all 4 Collections.","checks":[["completedGames",150.0],["completedAnime",45.0],["completedDlc",30.0],["completedMovies",60.0]]},{"id":"trophy-rare-48","name":"Chronicle of Accomplishments","rarity":"Rare","xp":3000,"category":"Archivist","requirement":"Complete entries with cover, story, and time recorded.","checks":[["completeRecords",150.0]]},{"id":"trophy-rare-49","name":"S-Rank Hunter","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Fully watch 8 Anime entries assigned S rank.","checks":[["rankedS",8.0]]},{"id":"trophy-rare-50","name":"Balance of Four Worlds","rarity":"Rare","xp":3000,"category":"Four Collections","requirement":"Hit the Hours Milestone in all 4 Collections.","checks":[["hoursGames",1250.0],["hoursDlc",150.0],["hoursAnime",1250.0],["hoursMovies",200.0]]},{"id":"trophy-rare-51","name":"Stories Beyond the Screen","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Fully watch anime with related movies in Related Works.","checks":[["relatedAnimeWith3Movies",9]]},{"id":"trophy-rare-52","name":"The Proven Adventurer","rarity":"Rare","xp":3000,"category":"Progression","requirement":"Reach AGE 250.","checks":[["age",250]]},{"id":"trophy-epic-01","name":"Grand Archivist","rarity":"Epic","xp":4000,"category":"Archivist","requirement":"Reach 1,050 total archive entries.","checks":[["totalEntries",1050.0]]},{"id":"trophy-epic-02","name":"The Four Great Libraries","rarity":"Epic","xp":4000,"category":"Archivist","requirement":"Build all 4 Collections to the entry milestone.","checks":[["minCollectionEntries",90]]},{"id":"trophy-epic-03","name":"Gallery of Countless Worlds","rarity":"Epic","xp":4000,"category":"Archivist","requirement":"Have saved cover artwork for at least 400 archive entries.","checks":[["coverCount",400]]},{"id":"trophy-epic-04","name":"Keeper of Countless Tales","rarity":"Epic","xp":4000,"category":"Archivist","requirement":"Have saved Story Overviews for at least 400 archive entries.","checks":[["storyCount",400]]},{"id":"trophy-epic-05","name":"The Complete Record","rarity":"Epic","xp":4000,"category":"Archivist","requirement":"Complete entries with cover, story, and time recorded.","checks":[["completeRecords",400.0]]},{"id":"trophy-epic-06","name":"Chronicles of Many Worlds","rarity":"Epic","xp":4000,"category":"Franchise","requirement":"Have at least 6 archive entries in each of 15 different franchises.","checks":[["franchisesWith6Entries",15]]},{"id":"trophy-epic-07","name":"Victories Beyond Counting","rarity":"Epic","xp":4000,"category":"Gaming","requirement":"Complete 300 games.","checks":[["completedGames",300.0]]},{"id":"trophy-epic-08","name":"Empires of Conquered Worlds","rarity":"Epic","xp":4000,"category":"Gaming","requirement":"Complete 360 games.","checks":[["completedGames",360.0]]},{"id":"trophy-epic-09","name":"An Age of Adventure","rarity":"Epic","xp":4000,"category":"Gaming","requirement":"Record 1,000 total Gaming hours.","checks":[["hoursGames",1000.0]]},{"id":"trophy-epic-10","name":"Veteran of Endless Wars","rarity":"Epic","xp":4000,"category":"Gaming","requirement":"Record 1,500 total Gaming hours.","checks":[["hoursGames",1500.0]]},{"id":"trophy-epic-11","name":"The Epic Expedition","rarity":"Epic","xp":4000,"category":"Gaming","requirement":"Record at least 35 hours in one game.","checks":[["singleGameHoursMax",35.0]]},{"id":"trophy-epic-12","name":"Master of Twelve Genres","rarity":"Epic","xp":4000,"category":"Gaming","requirement":"Complete games spanning 12 distinct genres.","checks":[["genresGamesCompleted",12]]},{"id":"trophy-epic-13","name":"A Franchise Conquered","rarity":"Epic","xp":4000,"category":"Franchise","requirement":"Complete 12 distinct base-game titles belonging to the same franchise.","checks":[["franchiseMaxCompletedGames",12]]},{"id":"trophy-epic-14","name":"The Legendary Recording","rarity":"Epic","xp":4000,"category":"Gaming","requirement":"Have 400 completed games marked as recorded to YouTube.","checks":[["youtubeCompletedGames",400]]},{"id":"trophy-epic-15","name":"Worlds Watched in Full","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Fully watch 105 Anime entries.","checks":[["completedAnime",105.0]]},{"id":"trophy-epic-16","name":"Farewells of the Epic Traveller","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Fully watch 120 Anime entries.","checks":[["completedAnime",120.0]]},{"id":"trophy-epic-17","name":"The Chronicle of Episodes","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Reach 2,250 cumulative watched Anime episodes.","checks":[["episodesTotal",2250.0]]},{"id":"trophy-epic-18","name":"The Endless Episode Chronicle","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Reach 3,000 cumulative watched Anime episodes.","checks":[["episodesTotal",3000.0]]},{"id":"trophy-epic-19","name":"An Age of Animation","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Record 1,000 total Anime watch hours.","checks":[["hoursAnime",1000]]},{"id":"trophy-epic-20","name":"Wonder of the Epic Age","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Record 1,500 total Anime watch hours.","checks":[["hoursAnime",1500]]},{"id":"trophy-epic-21","name":"The Elite Critic","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Fully watch ranked anime across every rank.","checks":[["rankedSSS",10],["rankedS",15],["rankedA",20],["rankedB",10],["rankedC",5]]},{"id":"trophy-epic-22","name":"Across Countless Stories","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Watch at least 36 episodes in each of 30 different Anime entries.","checks":[["episodesEntriesAtLeast:36",30]]},{"id":"trophy-epic-23","name":"Master of Animated Genres","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Fully watch Anime entries spanning 8 different genres.","checks":[["genresAnimeCompleted",8]]},{"id":"trophy-epic-24","name":"Chapters of the Epic Age","rarity":"Epic","xp":4000,"category":"DLC","requirement":"Complete 80 DLCs.","checks":[["completedDlc",80.0]]},{"id":"trophy-epic-25","name":"The Expansion Master","rarity":"Epic","xp":4000,"category":"DLC","requirement":"Complete 90 DLCs.","checks":[["completedDlc",90.0]]},{"id":"trophy-epic-26","name":"Beyond the Epic Ending","rarity":"Epic","xp":4000,"category":"DLC","requirement":"Record 175 total DLCs & Expansions hours.","checks":[["hoursDlc",175]]},{"id":"trophy-epic-27","name":"Extra Adventures of Legend","rarity":"Epic","xp":4000,"category":"DLC","requirement":"Record 200 total DLCs & Expansions hours.","checks":[["hoursDlc",200]]},{"id":"trophy-epic-28","name":"Beyond Countless Worlds","rarity":"Epic","xp":4000,"category":"DLC","requirement":"Complete DLC entries belonging to 75 different parent games.","checks":[["dlcParentGamesDistinct",75]]},{"id":"trophy-epic-29","name":"Platinum Conqueror","rarity":"Epic","xp":4000,"category":"Gaming","requirement":"Earn 15 PlayStation Platinum trophies.","checks":[["platinumCount",15.0]]},{"id":"trophy-epic-30","name":"Screen Adventures of the Epic Age","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Fully watch 180 Anime Movies collection entries.","checks":[["completedAnime",180.0]]},{"id":"trophy-epic-31","name":"The Grand Film Chronicle","rarity":"Epic","xp":4000,"category":"Movies","requirement":"Fully watch 200 Anime Movies collection entries.","checks":[["completedMovieClassified",200.0]]},{"id":"trophy-epic-32","name":"An Age Upon the Screen","rarity":"Epic","xp":4000,"category":"Movies","requirement":"Record 250 total Anime Movies collection watch hours.","checks":[["hoursMovies",250]]},{"id":"trophy-epic-33","name":"The Cinema Master","rarity":"Epic","xp":4000,"category":"Movies","requirement":"Complete 120 Anime Movies collection entries classified as Movies.","checks":[["completedMovieClassified",120.0]]},{"id":"trophy-epic-34","name":"The Feature Film Collection","rarity":"Epic","xp":4000,"category":"Movies","requirement":"Watch feature-length Anime Movies lasting 1H or above.","checks":[["featureMovies",100]]},{"id":"trophy-epic-35","name":"Hours of the Epic Life","rarity":"Epic","xp":4000,"category":"Archivist","requirement":"Hit the combined Hours Milestone across all 4 Collections.","checks":[["hoursCombined",2500.0]]},{"id":"trophy-epic-36","name":"Experience Beyond Measure","rarity":"Epic","xp":4000,"category":"Archivist","requirement":"Hit the combined Hours Milestone across all 4 Collections.","checks":[["hoursCombined",3000.0]]},{"id":"trophy-epic-37","name":"The Four Great Conquests","rarity":"Epic","xp":4000,"category":"Four Collections","requirement":"Hit the Completion Milestone in all 4 Collections.","checks":[["completedGames",225.0],["completedAnime",75.0],["completedDlc",40.0],["completedMovies",80.0]]},{"id":"trophy-epic-38","name":"Master of Four Paths","rarity":"Epic","xp":4000,"category":"Four Collections","requirement":"Hit the Hours Milestone in all 4 Collections.","checks":[["hoursGames",1875.0],["hoursDlc",225.0],["hoursAnime",1875.0],["hoursMovies",300.0]]},{"id":"trophy-epic-39","name":"Connected Universes Eternal","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Fully watch anime with related movies in Related Works.","checks":[["relatedAnimeWith3Movies",15]]},{"id":"trophy-epic-40","name":"The Master Adventurer","rarity":"Epic","xp":4000,"category":"Progression","requirement":"Reach AGE 350.","checks":[["age",350]]},{"id":"trophy-epic-41","name":"Years Beyond Counting","rarity":"Epic","xp":4000,"category":"Gaming","requirement":"Complete games originally released in 20 different calendar years.","checks":[["yearsGamesCompleted",20]]},{"id":"trophy-legendary-01","name":"Legendary Archivist","rarity":"Legendary","xp":5000,"category":"Archivist","requirement":"Reach 1,500 total archive entries.","checks":[["totalEntries",1500.0]]},{"id":"trophy-legendary-02","name":"The Four Grand Libraries","rarity":"Legendary","xp":5000,"category":"Archivist","requirement":"Have at least 140 entries in each of the four collections.","checks":[["minCollectionEntries",140]]},{"id":"trophy-legendary-03","name":"Gallery of Legends","rarity":"Legendary","xp":5000,"category":"Archivist","requirement":"Save cover artwork for at least 600 archive entries.","checks":[["coverCount",600]]},{"id":"trophy-legendary-04","name":"Keeper of Legendary Tales","rarity":"Legendary","xp":5000,"category":"Archivist","requirement":"Save Story Overviews for at least 750 archive entries.","checks":[["storyCount",750]]},{"id":"trophy-legendary-05","name":"The Perfect Chronicle","rarity":"Legendary","xp":5000,"category":"Archivist","requirement":"Complete entries with cover, story, and time recorded.","checks":[["completeRecords",750.0]]},{"id":"trophy-legendary-06","name":"Legacy of Franchises","rarity":"Legendary","xp":5000,"category":"Franchise","requirement":"Have at least 9 archive entries in each of 18 different franchises.","checks":[["franchisesWith9Entries",18]]},{"id":"trophy-legendary-07","name":"Victories of Legend","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Complete 375 games.","checks":[["completedGames",375.0]]},{"id":"trophy-legendary-08","name":"Worlds Fallen to Legend","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Complete 450 games.","checks":[["completedGames",450.0]]},{"id":"trophy-legendary-09","name":"An Era of Adventure","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Record 2,000 total Gaming hours.","checks":[["hoursGames",2000.0]]},{"id":"trophy-legendary-10","name":"The Gamer of Legend","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Record 2,500 total Gaming hours.","checks":[["hoursGames",2500.0]]},{"id":"trophy-legendary-11","name":"The Legendary Expedition","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Record at least 40 hours in one game.","checks":[["singleGameHoursMax",40.0]]},{"id":"trophy-legendary-12","name":"Master of Fifteen Genres","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Complete games spanning 15 distinct genres.","checks":[["genresGamesCompleted",15]]},{"id":"trophy-legendary-13","name":"Franchise Dominator","rarity":"Legendary","xp":5000,"category":"Franchise","requirement":"Complete 15 distinct base-game titles belonging to the same franchise.","checks":[["franchiseMaxCompletedGames",15]]},{"id":"trophy-legendary-14","name":"The Recorded Legend","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Have 700 completed games marked as recorded to YouTube.","checks":[["youtubeCompletedGames",700]]},{"id":"trophy-legendary-15","name":"Worlds of Legendary Animation","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Fully watch 135 Anime entries.","checks":[["completedAnime",135.0]]},{"id":"trophy-legendary-16","name":"Farewells of the Legend","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Fully watch 150 Anime entries.","checks":[["completedAnime",150.0]]},{"id":"trophy-legendary-17","name":"Episodes Beyond Legend","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Watch 4,500 cumulative Anime episodes.","checks":[["episodesTotal",4500.0]]},{"id":"trophy-legendary-18","name":"The Legacy of Endless Episodes","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Watch 6,000 cumulative Anime episodes.","checks":[["episodesTotal",6000.0]]},{"id":"trophy-legendary-19","name":"An Era of Animation","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Record 2,000 total Anime watch hours.","checks":[["hoursAnime",2000]]},{"id":"trophy-legendary-20","name":"The Legendary Viewer","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Record 3,000 total Anime watch hours.","checks":[["hoursAnime",3000]]},{"id":"trophy-legendary-21","name":"The Legendary Critic","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Fully watch ranked anime across every rank.","checks":[["rankedSSS",15],["rankedS",25],["rankedA",45],["rankedB",15],["rankedC",10]]},{"id":"trophy-legendary-22","name":"Sagas Without End","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Fully watch 5 Anime entries with at least 150 episodes each.","checks":[["completedAnime150Plus",5]]},{"id":"trophy-legendary-23","name":"Master of Ten Animated Genres","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Fully watch Anime entries spanning 10 distinct genres.","checks":[["genresAnimeCompleted",10]]},{"id":"trophy-legendary-24","name":"Chapters of Legend","rarity":"Legendary","xp":5000,"category":"DLC","requirement":"Complete 100 DLC entries.","checks":[["completedDlc",100.0]]},{"id":"trophy-legendary-25","name":"The Legendary Expansion Master","rarity":"Legendary","xp":5000,"category":"DLC","requirement":"Complete 120 DLC entries.","checks":[["completedDlc",120.0]]},{"id":"trophy-legendary-26","name":"Beyond the Legendary Ending","rarity":"Legendary","xp":5000,"category":"DLC","requirement":"Record 250 total DLCs & Expansions hours.","checks":[["hoursDlc",250]]},{"id":"trophy-legendary-27","name":"Extra Adventures of Myth","rarity":"Legendary","xp":5000,"category":"DLC","requirement":"Record 300 total DLCs & Expansions hours.","checks":[["hoursDlc",300]]},{"id":"trophy-legendary-28","name":"Beyond Legendary Worlds","rarity":"Legendary","xp":5000,"category":"DLC","requirement":"Complete DLCs across many parent games.","checks":[["dlcParentGamesDistinct",100]]},{"id":"trophy-legendary-29","name":"Platinum Legend","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Earn 30 PlayStation Platinum Trophies.","checks":[["platinumCount",30.0]]},{"id":"trophy-legendary-30","name":"Screen Adventures of Legend","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Fully watch 220 Anime Movies collection entries.","checks":[["completedAnime",220.0]]},{"id":"trophy-legendary-31","name":"The Legendary Film Chronicle","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Fully watch 240 Anime Movies collection entries.","checks":[["completedAnime",240.0]]},{"id":"trophy-legendary-32","name":"An Era Upon the Screen","rarity":"Legendary","xp":5000,"category":"Movies","requirement":"Record 325 total Anime Movies collection watch hours.","checks":[["hoursMovies",325]]},{"id":"trophy-legendary-33","name":"The Legendary Cinephile","rarity":"Legendary","xp":5000,"category":"Movies","requirement":"Fully watch 160 entries classified as Movies.","checks":[["completedMovieClassified",160.0]]},{"id":"trophy-legendary-34","name":"The Feature Film Legacy","rarity":"Legendary","xp":5000,"category":"Movies","requirement":"Watch feature-length Anime Movies lasting 1H or above.","checks":[["featureMovies",200]]},{"id":"trophy-legendary-35","name":"Hours of the Legendary Life","rarity":"Legendary","xp":5000,"category":"Archivist","requirement":"Hit the combined Hours Milestone across all 4 Collections.","checks":[["hoursCombined",4000.0]]},{"id":"trophy-legendary-36","name":"A Life Beyond Mortal Measure","rarity":"Legendary","xp":5000,"category":"Archivist","requirement":"Hit the combined Hours Milestone across all 4 Collections.","checks":[["hoursCombined",5000.0]]},{"id":"trophy-legendary-37","name":"The Four Legendary Conquests","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Hit the Completion Milestone in all 4 Collections.","checks":[["completedGames",375.0],["completedAnime",120.0],["completedDlc",50.0],["completedMovies",100.0]]},{"id":"trophy-legendary-38","name":"Legend of Four Paths","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Hit the Hours Milestone in all 4 Collections.","checks":[["hoursGames",2500.0],["hoursDlc",300.0],["hoursAnime",2500.0],["hoursMovies",400.0]]},{"id":"trophy-legendary-39","name":"Universes Bound by Legend","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Fully watch anime with related movies in Related Works.","checks":[["relatedAnimeWith3Movies",21]]},{"id":"trophy-legendary-40","name":"The Legendary Adventurer","rarity":"Legendary","xp":5000,"category":"Progression","requirement":"Reach AGE 450.","checks":[["age",450]]},{"id":"trophy-legendary-41","name":"A Universe of Its Own","rarity":"Legendary","xp":5000,"category":"Franchise","requirement":"Have 60 entries belonging to one franchise.","checks":[["franchiseMaxEntries",60]]},{"id":"trophy-legendary-42","name":"The Calendar Wanderer","rarity":"Legendary","xp":5000,"category":"Gaming","requirement":"Complete games originally released in 25 different calendar years.","checks":[["yearsGamesCompleted",25]]},{"id":"trophy-exotic-01","name":"The Exotic Archivist","rarity":"Exotic","xp":7500,"category":"Archivist","requirement":"Reach 1,950 total archive entries.","checks":[["totalEntries",1950.0]]},{"id":"trophy-exotic-02","name":"The Four Eternal Libraries","rarity":"Exotic","xp":7500,"category":"Archivist","requirement":"Build all 4 Collections to the entry milestone.","checks":[["minCollectionEntries",200]]},{"id":"trophy-exotic-03","name":"Gallery Without Limits","rarity":"Exotic","xp":7500,"category":"Archivist","requirement":"Save cover artwork for at least 800 archive entries.","checks":[["coverCount",800]]},{"id":"trophy-exotic-04","name":"Keeper of Impossible Tales","rarity":"Exotic","xp":7500,"category":"Archivist","requirement":"Save Story Overviews for at least 1,000 archive entries.","checks":[["storyCount",1000]]},{"id":"trophy-exotic-05","name":"The Eternal Chronicle","rarity":"Exotic","xp":7500,"category":"Archivist","requirement":"Complete entries with cover, story, and time recorded.","checks":[["completeRecords",1000.0]]},{"id":"trophy-exotic-06","name":"Victories From Beyond","rarity":"Exotic","xp":7500,"category":"Gaming","requirement":"Complete 570 Gaming entries.","checks":[["completedGames",570.0]]},{"id":"trophy-exotic-07","name":"Conquests of the Outer Worlds","rarity":"Exotic","xp":7500,"category":"Gaming","requirement":"Complete 675 Gaming entries.","checks":[["completedGames",675.0]]},{"id":"trophy-exotic-08","name":"Hours Beyond the Veil","rarity":"Exotic","xp":7500,"category":"Gaming","requirement":"Record 3,000 cumulative Gaming hours in the Gaming collection.","checks":[["hoursGames",3000.0]]},{"id":"trophy-exotic-09","name":"The Gamer Beyond Reality's Edge","rarity":"Exotic","xp":7500,"category":"Gaming","requirement":"Record 4,000 cumulative Gaming hours in the Gaming collection.","checks":[["hoursGames",4000]]},{"id":"trophy-exotic-10","name":"Conqueror of Franchises","rarity":"Exotic","xp":7500,"category":"Franchise","requirement":"Hit the completed-games milestone in many franchises.","checks":[["franchisesWith9CompletedGames",15]]},{"id":"trophy-exotic-11","name":"The Eternal Recording","rarity":"Exotic","xp":7500,"category":"Gaming","requirement":"Have 1,200 completed games marked as recorded to YouTube.","checks":[["youtubeCompletedGames",1200]]},{"id":"trophy-exotic-12","name":"Platinum Transcendent","rarity":"Exotic","xp":7500,"category":"Gaming","requirement":"Earn 50 PlayStation Platinum Trophies.","checks":[["platinumCount",50]]},{"id":"trophy-exotic-13","name":"Worlds Beyond the Veil","rarity":"Exotic","xp":7500,"category":"Anime","requirement":"Fully watch 210 Anime entries.","checks":[["completedAnime",210.0]]},{"id":"trophy-exotic-14","name":"Farewells to Impossible Worlds","rarity":"Exotic","xp":7500,"category":"Anime","requirement":"Fully watch 270 Anime entries.","checks":[["completedAnime",270.0]]},{"id":"trophy-exotic-15","name":"Episodes From the Outer Dark","rarity":"Exotic","xp":7500,"category":"Anime","requirement":"Reach 9,000 cumulative watched Anime episodes.","checks":[["episodesTotal",9000.0]]},{"id":"trophy-exotic-16","name":"The Broadcast Beyond Reality","rarity":"Exotic","xp":7500,"category":"Anime","requirement":"Reach 12,000 cumulative watched Anime episodes.","checks":[["episodesTotal",12000.0]]},{"id":"trophy-exotic-17","name":"The Viewer Beyond Time","rarity":"Exotic","xp":7500,"category":"Anime","requirement":"Record 4,000 cumulative Anime watch hours.","checks":[["hoursAnime",4000]]},{"id":"trophy-exotic-18","name":"The Ascendant Critic","rarity":"Exotic","xp":7500,"category":"Anime","requirement":"Fully watch ranked anime across every rank.","checks":[["rankedSSS",25],["rankedS",30],["rankedA",65],["rankedB",20],["rankedC",15]]},{"id":"trophy-exotic-19","name":"Keeper of Endless Sagas","rarity":"Exotic","xp":7500,"category":"Anime","requirement":"Fully watch 10 Anime entries with at least 150 episodes each.","checks":[["completedAnime150Plus",10]]},{"id":"trophy-exotic-20","name":"Journeys Into the Unknown","rarity":"Exotic","xp":7500,"category":"DLC","requirement":"Complete 130 DLCs & Expansions entries.","checks":[["completedDlc",130.0]]},{"id":"trophy-exotic-21","name":"Expansions of the Outer Worlds","rarity":"Exotic","xp":7500,"category":"DLC","requirement":"Complete 140 DLCs & Expansions entries.","checks":[["completedDlc",140.0]]},{"id":"trophy-exotic-22","name":"Hours Beyond the Ending of Reality","rarity":"Exotic","xp":7500,"category":"DLC","requirement":"Record 350 cumulative DLCs & Expansions hours.","checks":[["hoursDlc",350]]},{"id":"trophy-exotic-23","name":"Expansion Sovereign","rarity":"Exotic","xp":7500,"category":"DLC","requirement":"Complete DLC entries belonging to at least 150 distinct parent games.","checks":[["dlcParentGamesDistinct",150]]},{"id":"trophy-exotic-24","name":"Stories From Beyond the Screen","rarity":"Exotic","xp":7500,"category":"Anime","requirement":"Fully watch 320 Anime Movies collection entries.","checks":[["completedAnime",320.0]]},{"id":"trophy-exotic-25","name":"Screen Adventures of the Void","rarity":"Exotic","xp":7500,"category":"Anime","requirement":"Fully watch 400 Anime Movies collection entries.","checks":[["completedAnime",400.0]]},{"id":"trophy-exotic-26","name":"Cinema of the Outer Dark","rarity":"Exotic","xp":7500,"category":"Movies","requirement":"Record 400 cumulative Anime Movies watch hours.","checks":[["hoursMovies",400]]},{"id":"trophy-exotic-27","name":"The Exotic Cinephile","rarity":"Exotic","xp":7500,"category":"Movies","requirement":"Fully watch 240 Anime Movies entries classified as Movies.","checks":[["completedMovieClassified",240.0]]},{"id":"trophy-exotic-28","name":"A Life Beyond Mortal Time","rarity":"Exotic","xp":7500,"category":"Archivist","requirement":"Hit the combined Hours Milestone across all 4 Collections.","checks":[["hoursCombined",7500.0]]},{"id":"trophy-exotic-29","name":"The Four Exotic Conquests","rarity":"Exotic","xp":7500,"category":"Four Collections","requirement":"Hit the Completion Milestone in all 4 Collections.","checks":[["completedGames",525.0],["completedAnime",165.0],["completedDlc",60.0],["completedMovies",200.0]]},{"id":"trophy-exotic-30","name":"Exotic Master of Four Paths","rarity":"Exotic","xp":7500,"category":"Four Collections","requirement":"Hit the Hours Milestone in all 4 Collections.","checks":[["hoursGames",3125.0],["hoursDlc",400.0],["hoursAnime",3125.0],["hoursMovies",500.0]]},{"id":"trophy-exotic-31","name":"Worlds Bound Across Mediums","rarity":"Exotic","xp":7500,"category":"Franchise","requirement":"Complete a game and anime in many franchises.","checks":[["franchisesGameAndAnime",21]]},{"id":"trophy-exotic-32","name":"The Exotic Adventurer","rarity":"Exotic","xp":7500,"category":"Progression","requirement":"Reach AGE 550.","checks":[["age",550]]},{"id":"trophy-exotic-33","name":"Through Ages Uncounted","rarity":"Exotic","xp":7500,"category":"Gaming","requirement":"Complete games originally released in 30 different calendar years.","checks":[["yearsGamesCompleted",30]]},{"id":"trophy-mythic-01","name":"The Mythic Archivist","rarity":"Mythic","xp":15000,"category":"Archivist","requirement":"Reach 2,400 total archive entries.","checks":[["totalEntries",2400.0]]},{"id":"trophy-mythic-02","name":"The Living Encyclopedia","rarity":"Mythic","xp":15000,"category":"Archivist","requirement":"Complete entries with cover, story, and time recorded.","checks":[["completeRecords",1250.0]]},{"id":"trophy-mythic-03","name":"Worlds Conquered Among the Stars","rarity":"Mythic","xp":15000,"category":"Gaming","requirement":"Complete 900 Gaming entries.","checks":[["completedGames",900.0]]},{"id":"trophy-mythic-04","name":"Master of Countless Legacies","rarity":"Mythic","xp":15000,"category":"Franchise","requirement":"Hit the completed-games milestone in many franchises.","checks":[["franchisesWith9CompletedGames",30]]},{"id":"trophy-mythic-05","name":"Platinum Ascendant","rarity":"Mythic","xp":15000,"category":"Gaming","requirement":"Earn 75 PlayStation Platinum Trophies.","checks":[["platinumCount",75.0]]},{"id":"trophy-mythic-06","name":"Farewells Written in Starlight","rarity":"Mythic","xp":15000,"category":"Anime","requirement":"Fully watch 375 Anime collection entries.","checks":[["completedAnime",375.0]]},{"id":"trophy-mythic-07","name":"Episodes Among the Stars","rarity":"Mythic","xp":15000,"category":"Anime","requirement":"Watch 15,000 cumulative Anime episodes.","checks":[["episodesTotal",15000.0]]},{"id":"trophy-mythic-08","name":"The Cosmic Broadcast","rarity":"Mythic","xp":15000,"category":"Anime","requirement":"Watch 18,000 cumulative Anime episodes.","checks":[["episodesTotal",18000.0]]},{"id":"trophy-mythic-09","name":"The Mythic Critic","rarity":"Mythic","xp":15000,"category":"Anime","requirement":"Fully watch ranked anime across every rank.","checks":[["rankedSSS",45],["rankedS",55],["rankedA",85],["rankedB",25],["rankedC",20]]},{"id":"trophy-mythic-10","name":"Eternities Completed","rarity":"Mythic","xp":15000,"category":"Anime","requirement":"Fully watch 20 Anime entries with at least 150 episodes each.","checks":[["completedAnime150Plus",20]]},{"id":"trophy-mythic-11","name":"Conquests Beyond the Mythic Veil","rarity":"Mythic","xp":15000,"category":"DLC","requirement":"Complete 160 DLCs & Expansions entries.","checks":[["completedDlc",160.0]]},{"id":"trophy-mythic-12","name":"Beyond All Expansions","rarity":"Mythic","xp":15000,"category":"DLC","requirement":"Record 400 cumulative DLCs & Expansions hours.","checks":[["hoursDlc",400]]},{"id":"trophy-mythic-13","name":"Screen Stories of the Cosmos","rarity":"Mythic","xp":15000,"category":"Anime","requirement":"Fully watch 600 Anime Movies collection entries.","checks":[["completedAnime",600.0]]},{"id":"trophy-mythic-14","name":"The Endless Cinema","rarity":"Mythic","xp":15000,"category":"Movies","requirement":"Record 500 cumulative Anime Movies collection watch hours.","checks":[["hoursMovies",500]]},{"id":"trophy-mythic-15","name":"Hours Beyond the Stars","rarity":"Mythic","xp":15000,"category":"Archivist","requirement":"Hit the combined Hours Milestone across all 4 Collections.","checks":[["hoursCombined",10000.0]]},{"id":"trophy-mythic-16","name":"The Four Mythic Conquests","rarity":"Mythic","xp":15000,"category":"Four Collections","requirement":"Hit the Completion Milestone in all 4 Collections.","checks":[["completedGames",660.0],["completedAnime",210.0],["completedDlc",70.0],["completedMovies",320.0]]},{"id":"trophy-mythic-17","name":"Mythic Master of Four Paths","rarity":"Mythic","xp":15000,"category":"Four Collections","requirement":"Hit the Hours Milestone in all 4 Collections.","checks":[["hoursGames",3750.0],["hoursDlc",525.0],["hoursAnime",3750.0],["hoursMovies",600.0]]},{"id":"trophy-mythic-18","name":"Worlds Bound in Myth","rarity":"Mythic","xp":15000,"category":"Franchise","requirement":"Complete a game and anime in many franchises.","checks":[["franchisesGameAndAnime",30]]},{"id":"trophy-mythic-19","name":"The Mythic Adventurer","rarity":"Mythic","xp":15000,"category":"Progression","requirement":"Reach AGE 650.","checks":[["age",650]]},{"id":"trophy-mythic-20","name":"Divine Potential","rarity":"Mythic","xp":15000,"category":"Special","requirement":"Reach the AGE milestone and earn all Common to Legendary trophies.","checks":[["divinePotential",1]]},{"id":"trophy-mythic-21","name":"Keeper of Lost Years","rarity":"Mythic","xp":15000,"category":"Gaming","requirement":"Complete games originally released in 35 different calendar years.","checks":[["yearsGamesCompleted",35]]},{"id":"trophy-divine-01","name":"The Divine Archivist","rarity":"Divine","xp":20000,"category":"Archivist","requirement":"Reach 2,700 total archive entries.","checks":[["totalEntries",2700.0]]},{"id":"trophy-divine-02","name":"The Eternal Gallery","rarity":"Divine","xp":20000,"category":"Archivist","requirement":"Have saved cover artwork for at least 1,000 archive entries.","checks":[["coverCount",1000]]},{"id":"trophy-divine-03","name":"Chronicles Beyond Mortality","rarity":"Divine","xp":20000,"category":"Archivist","requirement":"Complete entries with cover, story, and time recorded.","checks":[["completeRecords",1500.0]]},{"id":"trophy-divine-04","name":"Worlds Conquered by a God","rarity":"Divine","xp":20000,"category":"Gaming","requirement":"Complete 1,200 Gaming entries.","checks":[["completedGames",1200.0]]},{"id":"trophy-divine-05","name":"Sovereign of Countless Sagas","rarity":"Divine","xp":20000,"category":"Franchise","requirement":"Hit the completed-games milestone in many franchises.","checks":[["franchisesWith9CompletedGames",45]]},{"id":"trophy-divine-06","name":"Platinums of the Divine","rarity":"Divine","xp":20000,"category":"Gaming","requirement":"Earn 100 PlayStation Platinum Trophies.","checks":[["platinumCount",100.0]]},{"id":"trophy-divine-07","name":"Farewells of the Divine Traveller","rarity":"Divine","xp":20000,"category":"Anime","requirement":"Fully watch 480 Anime collection entries.","checks":[["completedAnime",480.0]]},{"id":"trophy-divine-08","name":"Episodes of the Heavens","rarity":"Divine","xp":20000,"category":"Anime","requirement":"Watch 22,500 cumulative Anime episodes.","checks":[["episodesTotal",22500.0]]},{"id":"trophy-divine-09","name":"The Divine Broadcast Eternal","rarity":"Divine","xp":20000,"category":"Anime","requirement":"Watch 27,000 cumulative Anime episodes.","checks":[["episodesTotal",27000.0]]},{"id":"trophy-divine-10","name":"The Divine Critic","rarity":"Divine","xp":20000,"category":"Anime","requirement":"Fully watch ranked anime across every rank.","checks":[["rankedSSS",65],["rankedS",75],["rankedA",90],["rankedB",30],["rankedC",25]]},{"id":"trophy-divine-11","name":"Sagas Beyond Time","rarity":"Divine","xp":20000,"category":"Anime","requirement":"Fully watch 3 Anime entries with at least 300 episodes each.","checks":[["completedAnime300Plus",3]]},{"id":"trophy-divine-12","name":"Expansions Conquered by Divinity","rarity":"Divine","xp":20000,"category":"DLC","requirement":"Complete 180 DLCs & Expansions entries.","checks":[["completedDlc",180.0]]},{"id":"trophy-divine-13","name":"Endless Chapters","rarity":"Divine","xp":20000,"category":"DLC","requirement":"Record 500 cumulative DLCs & Expansions hours.","checks":[["hoursDlc",500]]},{"id":"trophy-divine-14","name":"Screen Worlds of the Divine","rarity":"Divine","xp":20000,"category":"Anime","requirement":"Fully watch 800 Anime Movies collection entries.","checks":[["completedAnime",800.0]]},{"id":"trophy-divine-15","name":"The Eternal Screening","rarity":"Divine","xp":20000,"category":"Movies","requirement":"Record 600 cumulative Anime Movies collection watch hours.","checks":[["hoursMovies",600]]},{"id":"trophy-divine-16","name":"Hours of the Eternal Life","rarity":"Divine","xp":20000,"category":"Archivist","requirement":"Hit the combined Hours Milestone across all 4 Collections.","checks":[["hoursCombined",15000.0]]},{"id":"trophy-divine-17","name":"The Four Divine Conquests","rarity":"Divine","xp":20000,"category":"Four Collections","requirement":"Hit the Completion Milestone in all 4 Collections.","checks":[["completedGames",780.0],["completedAnime",255.0],["completedDlc",80.0],["completedMovies",460.0]]},{"id":"trophy-divine-18","name":"Divine Master of Four Paths","rarity":"Divine","xp":20000,"category":"Four Collections","requirement":"Hit the Hours Milestone in all 4 Collections.","checks":[["hoursGames",4375.0],["hoursDlc",650.0],["hoursAnime",4375.0],["hoursMovies",700.0]]},{"id":"trophy-divine-19","name":"Worlds Bound by Divinity","rarity":"Divine","xp":20000,"category":"Franchise","requirement":"Complete a game and anime in many franchises.","checks":[["franchisesGameAndAnime",45]]},{"id":"trophy-divine-20","name":"The Divine Adventurer","rarity":"Divine","xp":20000,"category":"Progression","requirement":"Reach AGE 750.","checks":[["age",750]]},{"id":"trophy-divine-21","name":"The Eternal Calendar","rarity":"Divine","xp":20000,"category":"Gaming","requirement":"Complete games originally released in 40 different calendar years.","checks":[["yearsGamesCompleted",40]]},{"id":"trophy-reality-breaker-01","name":"Adventurer of Countless Realities","rarity":"Reality Breaker","xp":50000,"category":"Archivist","requirement":"Reach 3,000 total archive entries.","checks":[["totalEntries",3000.0]]},{"id":"trophy-reality-breaker-02","name":"A Legacy Written in Platinum","rarity":"Reality Breaker","xp":50000,"category":"Gaming","requirement":"Earn 150 PlayStation Platinum Trophies.","checks":[["platinumCount",150.0]]},{"id":"trophy-reality-breaker-03","name":"Episodes Across Broken Realities","rarity":"Reality Breaker","xp":50000,"category":"Anime","requirement":"Watch 30,000 cumulative Anime episodes.","checks":[["episodesTotal",30000.0]]},{"id":"trophy-reality-breaker-04","name":"Power Beyond Measure","rarity":"Reality Breaker","xp":50000,"category":"Archivist","requirement":"Hit the combined Hours Milestone across all 4 Collections.","checks":[["hoursCombined",20000.0]]},{"id":"trophy-reality-breaker-05","name":"Worlds Twice Witnessed","rarity":"Reality Breaker","xp":50000,"category":"Franchise","requirement":"Complete a game and anime in many franchises.","checks":[["franchisesGameAndAnime",60]]},{"id":"trophy-reality-breaker-06","name":"Legacies of the Destroyer","rarity":"Reality Breaker","xp":50000,"category":"Franchise","requirement":"Hit the franchise and completed-games milestones.","checks":[["franchisesWith9CompletedGames",60],["completedGames",180]]},{"id":"trophy-reality-breaker-07","name":"Endings Beyond Counting","rarity":"Reality Breaker","xp":50000,"category":"Four Collections","requirement":"Hit the Completion Milestone in all 4 Collections.","checks":[["completedGames",1500.0],["completedAnime",600.0],["completedDlc",200.0],["completedMovies",1000.0]]},{"id":"trophy-reality-breaker-08","name":"Beyond Every Verdict","rarity":"Reality Breaker","xp":50000,"category":"Anime","requirement":"Fully watch ranked anime across every rank.","checks":[["rankedSSS",80],["rankedS",90],["rankedA",120],["rankedB",35],["rankedC",30]]},{"id":"trophy-reality-breaker-09","name":"Four Paths, Countless Memories","rarity":"Reality Breaker","xp":50000,"category":"Four Collections","requirement":"Hit the Hours Milestone in all 4 Collections.","checks":[["hoursGames",5000.0],["hoursDlc",800.0],["hoursAnime",5000.0],["hoursMovies",800.0]]},{"id":"trophy-reality-breaker-10","name":"The Journey Has No End","rarity":"Reality Breaker","xp":50000,"category":"Progression","requirement":"Reach AGE 850.","checks":[["age",850]]},{"id":"trophy-reality-breaker-11","name":"Years Beyond Reality","rarity":"Reality Breaker","xp":50000,"category":"Gaming","requirement":"Complete games originally released in 45 different calendar years.","checks":[["yearsGamesCompleted",45]]},{"id":"trophy-uncommon-61","name":"Seasons Across Time","rarity":"Uncommon","xp":2000,"category":"Anime","requirement":"Complete Anime originally aired in 10 different years.","checks":[["yearsAnimeCompleted",10]]},{"id":"trophy-uncommon-62","name":"Two Centuries Old","rarity":"Uncommon","xp":2000,"category":"Progression","requirement":"Reach AGE 200.","checks":[["age",200]],"grantsTitleId":"title-two-centuries-old"},{"id":"trophy-rare-53","name":"Through Seasons Uncounted","rarity":"Rare","xp":3000,"category":"Anime","requirement":"Complete Anime originally aired in 15 different years.","checks":[["yearsAnimeCompleted",15]]},{"id":"trophy-epic-42","name":"Eras Beyond Counting","rarity":"Epic","xp":4000,"category":"Anime","requirement":"Complete Anime originally aired in 20 different years.","checks":[["yearsAnimeCompleted",20]]},{"id":"trophy-legendary-43","name":"The Season Wanderer","rarity":"Legendary","xp":5000,"category":"Anime","requirement":"Complete Anime originally aired in 25 different years.","checks":[["yearsAnimeCompleted",25]]},{"id":"trophy-exotic-34","name":"Through Eras Uncounted","rarity":"Exotic","xp":7500,"category":"Anime","requirement":"Complete Anime originally aired in 30 different years.","checks":[["yearsAnimeCompleted",30]]},{"id":"trophy-mythic-22","name":"Keeper of Lost Seasons","rarity":"Mythic","xp":15000,"category":"Anime","requirement":"Complete Anime originally aired in 35 different years.","checks":[["yearsAnimeCompleted",35]]},{"id":"trophy-divine-22","name":"The Eternal Season","rarity":"Divine","xp":20000,"category":"Anime","requirement":"Complete Anime originally aired in 40 different years.","checks":[["yearsAnimeCompleted",40]]},{"id":"trophy-reality-breaker-12","name":"Seasons Beyond Reality","rarity":"Reality Breaker","xp":50000,"category":"Anime","requirement":"Complete Anime originally aired in 45 different years.","checks":[["yearsAnimeCompleted",45]]}]);

const PROGRESSION_RARITY_ASSETS = Object.freeze({
  Common: '1. Common.png',
  Uncommon: '2. Uncommon.png',
  Rare: '3. RARE.png',
  Epic: '4. Epic.png',
  Legendary: '5. Legendary.png',
  Exotic: '6. Exotic.png',
  Mythic: '7. Mythic.png',
  Divine: '8. Divine.png',
  'Reality Breaker': '9. Reality Breaker.png',
  'King of Destruction': '10. King of Destruction.png',
});

function progressionRarityAssetURL(rarity) {
  const filename = PROGRESSION_RARITY_ASSETS[rarity];
  return filename ? `./assets/rarities/${encodeURIComponent(filename)}` : '';
}

function progressionRarityImageMarkup(rarity, className = 'progression-rarity-image', accessible = true) {
  const src = progressionRarityAssetURL(rarity);
  if (!src) return '';
  const alt = accessible ? `alt="${esc(rarity)} rarity emblem"` : 'alt="" aria-hidden="true"';
  const priority = ['progression-rarity-emblem', 'progression-summary-rarity', 'progression-equipped-rarity'].includes(className);
  const loading = priority ? 'eager' : 'lazy';
  const fetchPriority = priority ? 'high' : 'low';
  return `<img class="${className}" src="${esc(src)}" ${alt} decoding="async" loading="${loading}" fetchpriority="${fetchPriority}" draggable="false">`;
}

const PROGRESSION_RARITY_ORDER = Object.freeze(['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Exotic', 'Mythic', 'Divine', 'Reality Breaker', 'King of Destruction']);
const PROGRESSION_RARITY_MIN_AGE = Object.freeze({ Common: 1, Uncommon: 101, Rare: 201, Epic: 301, Legendary: 401, Exotic: 501, Mythic: 601, Divine: 701, 'Reality Breaker': 801, 'King of Destruction': null });
const PROGRESSION_EQUIPPED_RARITY_KEY = 'equippedRarityEmblem';
let progressionEquippedRarityEmblem = null;
let progressionEmblemRevision = 0;
let progressionRarityPickerOpener = null;

function progressionRarityAvailability(rarity, age) {
  const minimumAge = PROGRESSION_RARITY_MIN_AGE[rarity];
  return { minimumAge, known: Number.isInteger(minimumAge), unlocked: Number.isInteger(minimumAge) && age >= minimumAge };
}

function progressionDisplayedRarity(age, actualRarity = progressionRarity(age)) {
  const preference = progressionEquippedRarityEmblem;
  return PROGRESSION_RARITY_ORDER.includes(preference) && progressionRarityAvailability(preference, age).unlocked ? preference : actualRarity;
}

async function loadProgressionEquippedRarityEmblem() {
  const shared = window.progressionRaritySyncApi;
  try {
    const localSaved = await request(db.transaction('data').objectStore('data').get(PROGRESSION_EQUIPPED_RARITY_KEY));
    if (shared?.isShared()) {
      let saved = await shared.load();
      if (saved?.rarity == null && saved?.revision === 0 && PROGRESSION_RARITY_ORDER.includes(localSaved) && shared.canImportLegacy()) {
        try { saved = await shared.save({ rarity: localSaved, expectedRevision: saved.revision }); }
        catch (error) { if (error.status !== 409) throw error; saved = await shared.load(); }
      }
      progressionEmblemRevision = Number.isSafeInteger(saved?.revision) ? saved.revision : 0;
      progressionEquippedRarityEmblem = PROGRESSION_RARITY_ORDER.includes(saved?.rarity) ? saved.rarity : null;
    } else {
      progressionEmblemRevision = 0;
      progressionEquippedRarityEmblem = PROGRESSION_RARITY_ORDER.includes(localSaved) ? localSaved : null;
    }
  } catch (error) {
    progressionEquippedRarityEmblem = null;
    console.warn('Could not load the displayed rarity emblem preference:', error);
  }
}

function syncProgressionRarityPicker() {
  const dialog = document.getElementById('progression-rarity-picker');
  if (!dialog?.open) return;
  const summary = progressionSummary();
  const currentRarity = progressionRarity(summary.age);
  const displayedRarity = progressionDisplayedRarity(summary.age, currentRarity);
  dialog.dataset.currentAge = String(summary.age);
  dialog.dataset.currentRarity = currentRarity;
  dialog.querySelectorAll('[data-progression-rarity-select]').forEach(button => {
    const rarity = button.dataset.progressionRaritySelect;
    const availability = progressionRarityAvailability(rarity, summary.age);
    const selected = rarity === displayedRarity;
    const current = rarity === currentRarity;
    const state = !availability.unlocked ? 'locked' : selected ? 'selected' : current ? 'current' : 'unlocked';
    button.className = `progression-rarity-choice is-${state}`;
    button.disabled = !availability.unlocked;
    button.setAttribute('aria-pressed', String(selected));
    button.setAttribute('aria-label', `${rarity} emblem, ${!availability.unlocked ? availability.known ? `locked, unlocks at AGE ${availability.minimumAge}` : 'locked, unlock requirement not defined' : selected ? 'equipped as the Home display emblem' : current ? 'current AGE rarity' : 'unlocked'}`);
  });
}

async function refreshProgressionEquippedRarityEmblem() {
  const shared = window.progressionRaritySyncApi;
  if (!shared?.isShared()) return false;
  const saved = await shared.load();
  if (!Number.isSafeInteger(saved?.revision) || saved.revision < progressionEmblemRevision) return false;
  const next = PROGRESSION_RARITY_ORDER.includes(saved.rarity) ? saved.rarity : null;
  const changed = saved.revision !== progressionEmblemRevision || next !== progressionEquippedRarityEmblem;
  progressionEmblemRevision = saved.revision;
  progressionEquippedRarityEmblem = next;
  if (changed) {
    updateHomepageRarityEmblem();
    syncProgressionRarityPicker();
  }
  return changed;
}

async function saveProgressionEquippedRarityEmblem(rarity) {
  const age = progressionSummary().age;
  if (!PROGRESSION_RARITY_ORDER.includes(rarity) || !progressionRarityAvailability(rarity, age).unlocked) throw new Error('That rarity emblem is still locked.');
  const shared = window.progressionRaritySyncApi;
  if (shared?.isShared()) {
    try {
      const saved = await shared.save({ rarity, expectedRevision: progressionEmblemRevision });
      progressionEmblemRevision = saved.revision;
      progressionEquippedRarityEmblem = saved.rarity;
      return;
    } catch (error) {
      if (error.status === 409) {
        await refreshProgressionEquippedRarityEmblem();
        throw new Error('A newer emblem choice was saved on another device. Your selection was not applied; the latest choice is now shown. Select again if you still want to replace it.');
      }
      throw error;
    }
  }
  const tx = db.transaction('data', 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore('data').put(rarity, PROGRESSION_EQUIPPED_RARITY_KEY);
  await done;
  progressionEquippedRarityEmblem = rarity;
}

function updateHomepageRarityEmblem() {
  const summary = progressionSummary();
  const actualRarity = progressionRarity(summary.age);
  const displayedRarity = progressionDisplayedRarity(summary.age, actualRarity);
  document.querySelectorAll('.home-dashboard-page-one [data-rarity-picker-trigger]').forEach(button => {
    const image = button.querySelector('.progression-rarity-emblem');
    const src = progressionRarityAssetURL(displayedRarity);
    if (image && src) {
      const currentSrc = image.getAttribute('src');
      const currentURL = currentSrc ? new URL(currentSrc, document.baseURI).href : '';
      if (currentURL !== new URL(src, document.baseURI).href) image.src = src;
    }
    button.dataset.actualRarity = actualRarity;
    button.dataset.displayedRarity = displayedRarity;
    button.setAttribute('aria-label', `Choose rarity emblem. Current rarity ${actualRarity}. Displaying ${displayedRarity}.`);
  });
}

function ensureProgressionRarityPicker() {
  let dialog = document.getElementById('progression-rarity-picker');
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.id = 'progression-rarity-picker';
  dialog.className = 'progression-rarity-picker';
  dialog.setAttribute('aria-labelledby', 'progression-rarity-picker-title');
  dialog.innerHTML = `<div class="progression-rarity-picker-inner"><header class="progression-rarity-picker-header"><h2 id="progression-rarity-picker-title">Rarity emblems</h2><button type="button" data-rarity-picker-close aria-label="Close rarity emblem panel">×</button></header><div class="progression-rarity-picker-grid" role="group" aria-label="Rarity emblems"></div></div>`;
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => {
    const opener = progressionRarityPickerOpener;
    progressionRarityPickerOpener = null;
    if (opener?.isConnected) requestAnimationFrame(() => opener.focus({ preventScroll: true }));
  });
  document.body.append(dialog);
  return dialog;
}

function progressionRarityPickerTile(rarity, age, currentRarity, displayedRarity) {
  const availability = progressionRarityAvailability(rarity, age);
  const selected = rarity === displayedRarity;
  const current = rarity === currentRarity;
  const state = !availability.unlocked ? 'locked' : selected ? 'selected' : current ? 'current' : 'unlocked';
  const accessibleState = !availability.unlocked ? availability.known ? `locked, unlocks at AGE ${availability.minimumAge}` : 'locked, unlock requirement not defined' : selected ? 'equipped as the Home display emblem' : current ? 'current AGE rarity' : 'unlocked';
  const caption = availability.unlocked
    ? `<strong>${esc(rarity)}</strong><small>AGE ${availability.minimumAge}</small>`
    : `<strong>???</strong><small>${availability.known ? `Reach AGE ${availability.minimumAge}` : 'Reach AGE ???'}</small>`;
  return `<button type="button" class="progression-rarity-choice is-${state}" data-progression-rarity-select="${esc(rarity)}" aria-pressed="${selected}" aria-label="${esc(rarity)} emblem, ${accessibleState}" ${availability.unlocked ? '' : 'disabled'}><span class="progression-rarity-choice-art">${progressionRarityImageMarkup(rarity, 'progression-rarity-choice-image', false)}${availability.unlocked ? '' : '<span class="progression-rarity-choice-question" aria-hidden="true">?</span>'}</span><span class="progression-rarity-choice-caption">${caption}</span></button>`;
}

function updateProgressionRarityPickerSelection(dialog, choice) {
  const rarity = choice.dataset.progressionRaritySelect;
  const age = Number(dialog.dataset.currentAge) || 1;
  const availability = progressionRarityAvailability(rarity, age);
  if (!choice || !availability.unlocked || choice.disabled) return false;
  dialog.querySelectorAll('[data-progression-rarity-select]').forEach(button => {
    const selected = button === choice;
    button.classList.toggle('is-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  return true;
}

function openProgressionRarityPicker(opener) {
  const summary = progressionSummary();
  const currentRarity = progressionRarity(summary.age);
  const displayedRarity = progressionDisplayedRarity(summary.age, currentRarity);
  const dialog = ensureProgressionRarityPicker();
  progressionRarityPickerOpener = opener;
  dialog.dataset.currentAge = String(summary.age);
  dialog.dataset.currentRarity = currentRarity;
  dialog.querySelector('.progression-rarity-picker-grid').innerHTML = PROGRESSION_RARITY_ORDER.map(rarity => progressionRarityPickerTile(rarity, summary.age, currentRarity, displayedRarity)).join('');
  const selected = dialog.querySelector('[data-progression-rarity-select][aria-pressed="true"]');
  updateProgressionRarityPickerSelection(dialog, selected);
  if (!dialog.open) dialog.showModal();
  requestAnimationFrame(() => dialog.querySelector('[data-progression-rarity-select][aria-pressed="true"]')?.focus({ preventScroll: true }));
}

async function progressionRarityPickerClickHandler(event) {
  const close = event.target.closest('[data-rarity-picker-close]');
  if (close) { close.closest('dialog')?.close(); return; }
  const choice = event.target.closest('[data-progression-rarity-select]');
  if (choice) {
    const dialog = choice.closest('dialog');
    if (choice.disabled) return;
    try {
      await saveProgressionEquippedRarityEmblem(choice.dataset.progressionRaritySelect);
      updateProgressionRarityPickerSelection(dialog, choice);
      updateHomepageRarityEmblem();
    } catch (error) {
      console.warn('Could not save the selected rarity emblem:', error);
    }
    return;
  }
  const opener = event.target.closest('[data-rarity-picker-trigger]');
  if (opener) { event.preventDefault(); openProgressionRarityPicker(opener); }
}

window.loadProgressionEquippedRarityEmblem = loadProgressionEquippedRarityEmblem;
window.refreshProgressionEquippedRarityEmblem = refreshProgressionEquippedRarityEmblem;

function progressionTrophiesUnlockedThrough(rarity, ledger = progressionLedger()) {
  const order = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Exotic', 'Mythic', 'Divine', 'Reality Breaker'];
  const limit = order.indexOf(rarity);
  return trophyWithStatus(ledger).every(trophy =>
    order.indexOf(trophy.rarity) > limit || trophy.status !== 'locked');
}
function progressionTitleUnlocked(title, summary = progressionSummary(), ledger = progressionLedger()) {
  if (!title) return false;
  if (ledger.unlockedTitleIds.includes(title.id)) return true;
  // v644 (Klaus): a trophy-granted Title unlocks only when that trophy
  // is claimed, not when it becomes eligible and not at the AGE alone.
  if (title.requiredTrophyClaimId) {
    return ledger.trophyClaims.some(claim => claim.trophyId === title.requiredTrophyClaimId);
  }
  if (title.id === 'secret-absolute-destruction') {
    return summary.age >= 1000 && progressionTrophiesUnlockedThrough('Divine', ledger);
  }
  if (title.id === 'secret-fall-of-the-destroyer') {
    return progressionTrophiesUnlockedThrough('Reality Breaker', ledger);
  }
  return title.unlockAge !== null && title.unlockAge !== undefined && summary.age >= title.unlockAge;
}
function progressionSecretUnlocked(summary = progressionSummary(), ledger = progressionLedger()) {
  return progressionHiddenTitles().some(title => progressionTitleUnlocked(title, summary, ledger));
}
function progressionEquippedTitle(summary = progressionSummary(), ledger = progressionLedger()) {
  return progressionAllTitles().find(title =>
    title.id === ledger.equippedTitleId && progressionTitleUnlocked(title, summary, ledger)) || null;
}

async function syncAgeMilestoneTitleUnlocks() {
  const summary = progressionSummary();
  const ledger = progressionLedger();
  const ids = new Set(ledger.unlockedTitleIds);
  const initialSize = ids.size;
  const newlyHidden = [];
  for (const title of progressionAllTitles()) {
    if (ids.has(title.id) || !progressionTitleUnlocked(title, summary, ledger)) continue;
    ids.add(title.id);
    // Regular Titles already earned when v633 lands persist silently;
    // their unlock animation fires only on the AGE crossing itself.
    // A hidden Title completed by a trophy claim has no crossing, so
    // it announces here.
    if (title.hidden) newlyHidden.push(title);
  }
  if (ids.size !== initialSize) {
    const next = structuredClone(state);
    next.progression = { ...ledger, unlockedTitleIds: [...ids] };
    await commit(next, 'Title unlocked.');
  }
  if (newlyHidden.length) queueTitleUnlockAnimation(newlyHidden);
}

function progressionIcon(name) {
  const paths = {
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22z"/><path d="M4 5.5v14A2.5 2.5 0 0 1 6.5 17H20M8 7h8M8 10h8"/>',
    trophy: '<path d="M8 4h8v3h4v2a5 5 0 0 1-4 4.9A6 6 0 0 1 13 17v2h4v2H7v-2h4v-2a6 6 0 0 1-3-3.1A5 5 0 0 1 4 9V7h4z"/><path d="M8 7H6v2a3 3 0 0 0 2.3 2.9M16 7h2v2a3 3 0 0 1-2.3 2.9"/>',
    gift: '<rect x="3" y="9" width="18" height="12" rx="2"/><path d="M12 9v12M2 6h20v3H2zM12 6c-4 0-5-4-2-4 2 0 2 4 2 4zm0 0c4 0 5-4 2-4-2 0-2 4-2 4z"/>',
    crown: '<path d="m3 7 5 4 4-7 4 7 5-4-2 13H5L3 7z"/><path d="M5 17h14"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3"/>',
    xp: '<path d="M5 4h14l-4 6 4 6H5l4-6zM7 18v2m10-2v2"/>',
    activity: '<circle cx="12" cy="12" r="9"/><path d="M3 12h4l2-5 4 10 2-5h6"/>',
  };
  return `<svg class="progression-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths[name] || paths.xp}</svg>`;
}

function progressionHeader() {
  const summary = progressionSummary();
  const heading = { title: 'Your Progression', subtitle: 'Claim rewards, collect trophies, and view your Titles.' };
  return `<header class="progression-page-header"><div class="progression-page-heading"><div><h1>${heading.title}</h1><p>${heading.subtitle}</p></div></div><div class="progression-page-summary"><article class="progression-summary-chip progression-age-chip"><strong><span class="progression-age-label">AGE</span><i class="progression-age-separator" aria-hidden="true"></i><span class="progression-numeral progression-age-value">${summary.age.toLocaleString('en-US')}</span></strong></article><article class="progression-summary-chip progression-xp-chip"><strong class="progression-numeral">${formatProgressionXP(summary.xpIntoAge)} / ${formatProgressionXP(summary.xpRequired)} XP</strong><span class="progression-summary-track" aria-label="Progress to next AGE"><i style="width:${summary.percent}%"></i></span><small>Progress to next AGE</small></article></div></header>`;
}

function progressionTabs() {
  const tabs = [['titles', 'Title Collection', 'crown'], ['trophies', 'Trophy Cabinet', 'trophy'], ['rewards', 'Completion Rewards', 'gift']];
  return `<nav class="progression-tabs" role="tablist" aria-label="Progression sections">${tabs.map(([id, label, icon]) => `<a id="progression-tab-${id}" role="tab" aria-selected="${progressionTab === id}" aria-current="${progressionTab === id ? 'page' : 'false'}" href="#progression?tab=${id}" class="progression-main-tab ${progressionTab === id ? 'is-active' : ''}">${progressionIcon(icon)}<span><strong>${label}</strong><small>${id === 'rewards' ? 'Claim XP from completed entries' : id === 'trophies' ? 'View and collect trophies' : 'Unlocked and undiscovered Titles'}</small></span></a>`).join('')}</nav>`;
}

function progressionRoute(params) {
  progressionTab = ['rewards', 'trophies', 'titles'].includes(params.get('tab')) ? params.get('tab') : 'titles';
  progressionClaimsEnableAt = Date.now() + 800;
}

function progressionRewardBucket(entry) {
  const type = collectionType(entry.category);
  return type === COLLECTION_TYPES.GAMES ? 'games' : type === COLLECTION_TYPES.ANIME ? 'anime' :
    type === COLLECTION_TYPES.GAME_DLC ? 'dlc' : type === COLLECTION_TYPES.ANIME_MOVIES ? 'movies' : '';
}
function progressionRewardAmount(entry) {
  switch (progressionRewardBucket(entry)) {
    case 'games': case 'anime': return 1000;
    case 'dlc': return 500;
    case 'movies': return 300;
    default: return 0;
  }
}
function progressionRewardTypeLabel(entry) {
  return ({ games: 'Game', anime: 'Anime', dlc: 'DLC', movies: 'Anime Movie' })[progressionRewardBucket(entry)] || cat(entry.category);
}
function progressionEligibleRewards() {
  return state.entries.filter(entry => entry.status === 'Completed' && progressionRewardBucket(entry))
    .map(entry => ({ entry, xp: progressionRewardAmount(entry), claimId: `completion:${entry.id}` }));
}
function progressionRewardClaimed(claimId, ledger = progressionLedger()) {
  return ledger.completionClaims.some(claim => claim.id === claimId);
}
function progressionCollectionName(bucket) {
  return ({ games: 'Games', anime: 'Anime', dlc: 'Game DLCs', movies: 'Anime Movies' })[bucket] || 'Other';
}

function progressionRewardControls() {
  const rewards = progressionEligibleRewards();
  const filters = [['all', 'All', rewards.length], ...[['games', 'Games'], ['anime', 'Anime'], ['dlc', 'DLCs'], ['movies', 'Movies']].map(([bucket, label]) => [bucket, label, rewards.filter(item => progressionRewardBucket(item.entry) === bucket).length])];
  return `<div class="progression-reward-controls"><div class="progression-filter-list" role="group" aria-label="Filter completion rewards">${filters.map(([id, label, count]) => `<button type="button" class="progression-filter-chip ${progressionRewardFilter === id ? 'is-active' : ''}" data-progression-reward-filter="${id}" aria-pressed="${progressionRewardFilter === id}">${label} <span class="progression-numeral">(${count})</span></button>`).join('')}</div><label class="progression-reward-search"><span class="sr-only">Search completion rewards</span><input id="progression-reward-search" type="search" placeholder="Search entries…" value="${esc(progressionRewardSearch)}"></label><label class="progression-reward-sort"><span class="sr-only">Sort completion rewards</span><select id="progression-reward-sort"><option value="unclaimed" ${progressionRewardSort === 'unclaimed' ? 'selected' : ''}>Unclaimed first</option><option value="claimed" ${progressionRewardSort === 'claimed' ? 'selected' : ''}>Claimed first</option><option value="title" ${progressionRewardSort === 'title' ? 'selected' : ''}>Title A–Z</option></select></label></div>`;
}

function progressionRewardItems() {
  const ledger = progressionLedger();
  const needle = progressionRewardSearch.trim().toLowerCase();
  const rows = progressionEligibleRewards().filter(item =>
    (progressionRewardFilter === 'all' || progressionRewardBucket(item.entry) === progressionRewardFilter) &&
    (!needle || [item.entry.title, cat(item.entry.category), progressionRewardTypeLabel(item.entry)].join(' ').toLowerCase().includes(needle)));
  rows.sort((a, b) => {
    const ac = progressionRewardClaimed(a.claimId, ledger), bc = progressionRewardClaimed(b.claimId, ledger);
    if (progressionRewardSort === 'unclaimed' && ac !== bc) return ac ? 1 : -1;
    if (progressionRewardSort === 'claimed' && ac !== bc) return ac ? -1 : 1;
    return String(a.entry.title).localeCompare(String(b.entry.title), 'en', { sensitivity: 'base' });
  });
  return rows;
}

function progressionRewardListMarkup() {
  const rows = progressionRewardItems();
  const ledger = progressionLedger();
  if (!rows.length) return `<div class="progression-empty-state"><span>${progressionIcon('gift')}</span><h3>No matching completion rewards</h3><p>${progressionEligibleRewards().length ? 'Adjust the filters or search to see other completed entries.' : 'Completed archive entries become claimable here. Existing completion records are never claimed automatically.'}</p></div>`;
  return rows.map(({ entry, xp, claimId }) => {
    const claimed = progressionRewardClaimed(claimId, ledger);
    const bucket = progressionRewardBucket(entry);
    return `<article class="progression-reward-row"><span class="progression-reward-art">${art(entry)}</span><span class="progression-reward-copy"><strong>${esc(entry.title)}</strong><small>${esc(cat(entry.category))}</small></span><span class="progression-reward-type progression-reward-type-${bucket}">${esc(progressionRewardTypeLabel(entry))}</span><strong class="progression-reward-xp progression-numeral">+${formatProgressionXP(xp)} XP</strong>${claimed ? '<span class="progression-claimed-state">Claimed</span>' : `<button type="button" class="progression-claim-button" data-progression-claim="${esc(entry.id)}" ${Date.now() < progressionClaimsEnableAt ? 'disabled data-progression-navigation-guard="true" aria-disabled="true"' : ''}>Claim</button>`}</article>`;
  }).join('');
}

function progressionRewardSummaryMarkup() {
  const rewards = progressionEligibleRewards(), ledger = progressionLedger();
  const buckets = ['games', 'anime', 'dlc', 'movies'];
  return `<section class="progression-summary-panel"><header>${progressionIcon('xp')}<h3>Completion Reward Summary</h3></header><div class="progression-summary-grid">${buckets.map(bucket => {
    const items = rewards.filter(item => progressionRewardBucket(item.entry) === bucket);
    const claimed = items.filter(item => progressionRewardClaimed(item.claimId, ledger)).length;
    const xp = items.reduce((total, item) => total + item.xp, 0);
    return `<article class="progression-summary-item"><strong>${esc(progressionCollectionName(bucket))}</strong><span class="progression-numeric-copy">${items.length} eligible · ${claimed} claimed</span><b class="progression-numeral">${formatProgressionXP(xp)} XP</b></article>`;
  }).join('')}</div></section>`;
}

function progressionClaimHistoryMarkup() {
  const claims = progressionLedger().completionClaims.slice().sort((a, b) => Date.parse(b.claimedAt) - Date.parse(a.claimedAt));
  return `<section class="progression-history-panel"><header>${progressionIcon('activity')}<h3>Claim History</h3></header>${claims.length ? `<div class="progression-history-table"><div class="progression-history-head"><span>Entry</span><span>Collection</span><span>Claimed on</span><span>XP gained</span></div>${claims.map(claim => `<div class="progression-history-row"><strong>${esc(claim.title)}</strong><span>${esc(cat(claim.category))}</span><time class="progression-numeral" datetime="${esc(claim.claimedAt)}">${esc(new Date(claim.claimedAt).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }))}</time><b class="progression-numeral">+${formatProgressionXP(claim.xp)}</b></div>`).join('')}</div>` : '<p class="progression-empty-copy">Rewards you claim will be recorded here with their actual claim date.</p>'}</section>`;
}

function progressionRewardsPanel() {
  return `<section id="progression-tab-panel" class="progression-tab-panel" role="tabpanel" aria-labelledby="progression-tab-rewards"><section class="progression-surface progression-rewards-surface"><header class="progression-section-heading"><div><span><h2>Completion Rewards</h2><p>Claim XP from your completed games, anime, DLCs, and movies.</p></span></div>${progressionRewardControls()}</header><div id="progression-reward-results" class="progression-reward-list">${progressionRewardListMarkup()}</div></section><div class="progression-bottom-panels">${progressionClaimHistoryMarkup()}${progressionRewardSummaryMarkup()}</div></section>`;
}


// ---- Trophy Cabinet engine (350 trophies, locked scaling 2026-12-23 + Legendary franchise 2026-12-24 + gaming years ladder and anime years ladder 2026-12-26 + A Century Old AGE 100 trophy 2026-12-30) ----
const TROPHY_CUP_ASSETS = Object.freeze({
  Common: 'common.jpg', Uncommon: 'uncommon.jpg', Rare: 'rare.jpg', Epic: 'epic.jpg',
  Legendary: 'legendary.jpg', Exotic: 'exotic.jpg', Mythic: 'mythic.jpg', Divine: 'divine.jpg',
  'Reality Breaker': 'reality-breaker.jpg', 'King of Destruction': 'king-of-destruction.jpg',
});
const DIVINE_POTENTIAL_ID = 'trophy-mythic-20';
function trophyCupURL(rarity) { const f = TROPHY_CUP_ASSETS[rarity]; return f ? `./assets/trophies/${f}` : ''; }
function trophyRarityClass(rarity) { return 'rarity-' + String(rarity).toLowerCase().replace(/[^a-z]+/g, '-'); }

function trophyEntryMinutes(entry) {
  const type = collectionType(entry.category);
  if (type === COLLECTION_TYPES.GAMES || type === COLLECTION_TYPES.GAME_DLC) {
    const raw = type === COLLECTION_TYPES.GAME_DLC ? entry.completionTime : entry.completionTime || entry.progress;
    const seconds = typeof parseCompletionDuration === 'function' ? parseCompletionDuration(raw) : null;
    return seconds === null || !Number.isFinite(seconds) || seconds < 0 ? null : seconds / 60;
  }
  const minutes = typeof entryWatchTimeMinutes === 'function' ? entryWatchTimeMinutes(entry) : null;
  return minutes === null || !Number.isFinite(minutes) || minutes < 0 ? null : minutes;
}
function trophyHasStory(entry) {
  const notes = String(entry.notes || entry.info || '');
  if (!notes.trim()) return false;
  try {
    const type = collectionType(entry.category);
    const parsed = (type === COLLECTION_TYPES.GAMES || type === COLLECTION_TYPES.GAME_DLC)
      ? (typeof parseGameInfo === 'function' ? parseGameInfo(notes) : null)
      : (typeof parseAnimeInfo === 'function' ? parseAnimeInfo(notes) : null);
    if (parsed && typeof parsed.story === 'string' && parsed.story.trim()) return true;
    if (parsed && Array.isArray(parsed.story) && parsed.story.join('').trim()) return true;
  } catch (e) { /* fall through */ }
  return /story\s+overview/i.test(notes);
}
function trophyIsCompleted(entry) {
  const type = collectionType(entry.category);
  if (String(entry.status || '').trim().toLowerCase() === 'completed') return true;
  if (type === COLLECTION_TYPES.ANIME) return animeEpisodeStats(entry).completion === 100;
  if (type === COLLECTION_TYPES.ANIME_MOVIES) return entry.progressPercent === 100;
  return false;
}

let trophyMetricsCache = null;
function trophyMetrics() {
  if (trophyMetricsCache && trophyMetricsCache.stateRef === state) return trophyMetricsCache.metrics;
  const entries = state.entries || [];
  const byType = t => entries.filter(e => collectionType(e.category) === t);
  const games = byType(COLLECTION_TYPES.GAMES), dlc = byType(COLLECTION_TYPES.GAME_DLC);
  const anime = byType(COLLECTION_TYPES.ANIME), movies = byType(COLLECTION_TYPES.ANIME_MOVIES);
  const done = list => list.filter(trophyIsCompleted);
  const doneGames = done(games), doneAnime = done(anime), doneDlc = done(dlc), doneMovies = done(movies);
  const time = typeof recordedTimeByCollection === 'function' ? recordedTimeByCollection(entries) : null;
  const hours = key => time ? time[key].minutes / 60 : 0;
  const episodesOf = e => Math.max(0, Number(animeEpisodeStats(e).watched) || 0);
  const animeEpisodes = anime.map(episodesOf);
  const genresOf = list => new Set(list.flatMap(e => Array.isArray(e.genres) ? e.genres : []));
  const yearsOf = list => list.map(e => typeof releaseYear === 'function' ? releaseYear(e) : '').filter(Boolean);
  const parentGroups = new Map();
  for (const e of doneDlc) if (e.parentGameId) parentGroups.set(e.parentGameId, (parentGroups.get(e.parentGameId) || 0) + 1);
  const entryById = new Map(entries.map(e => [e.id, e]));
  const dlcGenres = new Set();
  for (const e of doneDlc) { const parent = entryById.get(e.parentGameId); if (parent && Array.isArray(parent.genres)) parent.genres.forEach(g => dlcGenres.add(g)); }
  const relatedMovieCount = e => ['relatedMovies', 'relatedOvas', 'relatedSpecials']
    .flatMap(k => Array.isArray(e[k]) ? e[k] : [])
    .filter(id => { const m = entryById.get(id); return m && collectionType(m.category) === COLLECTION_TYPES.ANIME_MOVIES && trophyIsCompleted(m); }).length;
  const ranked = rank => doneAnime.filter(e => String(e.rank || '').trim() === rank).length;
  const franchiseGroups = new Map();
  for (const e of entries) {
    const fid = typeof e.franchiseId === 'string' ? e.franchiseId.trim() : '';
    if (!fid) continue;
    if (!franchiseGroups.has(fid)) franchiseGroups.set(fid, { entries: 0, completedGames: 0, completedAnime: 0, completedMovies: 0 });
    const group = franchiseGroups.get(fid), type = collectionType(e.category);
    group.entries += 1;
    if (trophyIsCompleted(e)) {
      if (type === COLLECTION_TYPES.GAMES) group.completedGames += 1;
      else if (type === COLLECTION_TYPES.ANIME) group.completedAnime += 1;
      else if (type === COLLECTION_TYPES.ANIME_MOVIES) group.completedMovies += 1;
    }
  }
  const franchiseList = [...franchiseGroups.values()];
  const franchiseMax = key => franchiseList.length ? Math.max(...franchiseList.map(g => g[key])) : 0;
  const movieMinutes = e => trophyEntryMinutes(e);
  const metrics = {
    totalEntries: entries.length,
    entriesGames: games.length, entriesDlc: dlc.length, entriesAnime: anime.length, entriesMovies: movies.length,
    minCollectionEntries: Math.min(games.length, dlc.length, anime.length, movies.length),
    completedGames: doneGames.length, completedAnime: doneAnime.length,
    completedDlc: doneDlc.length, completedMovies: doneMovies.length,
    completedMovieClassified: doneMovies.filter(e => inferredMediaType(e) === 'Movie').length,
    completedOva: doneMovies.filter(e => inferredMediaType(e) === 'OVA').length,
    completedSpecial: doneMovies.filter(e => inferredMediaType(e) === 'Special').length,
    shortMovies: doneMovies.filter(e => { const m = movieMinutes(e); return m !== null && m > 0 && m < 60; }).length,
    featureMovies: doneMovies.filter(e => { const m = movieMinutes(e); return m !== null && m >= 60; }).length,
    coverCount: entries.filter(e => e.coverImage).length,
    storyCount: entries.filter(trophyHasStory).length,
    completeRecords: entries.filter(e => trophyIsCompleted(e) && e.coverImage && trophyHasStory(e) && trophyEntryMinutes(e) !== null).length,
    completeCoverStory: entries.filter(e => trophyIsCompleted(e) && e.coverImage && trophyHasStory(e)).length,
    rankAssignedAnime: anime.filter(e => String(e.rank || '').trim()).length,
    rankedA: ranked('A'), rankedS: ranked('S'), rankedSSS: ranked('SSS'), rankedB: ranked('B'), rankedC: ranked('C'),
    episodesTotal: animeEpisodes.reduce((a, b) => a + b, 0),
    episodesMaxOne: animeEpisodes.length ? Math.max(...animeEpisodes) : 0,
    completedAnime150Plus: doneAnime.filter(e => episodesOf(e) >= 150).length,
    completedAnime300Plus: doneAnime.filter(e => episodesOf(e) >= 300).length,
    hoursGames: hours('games'), hoursDlc: hours('dlc'), hoursAnime: hours('anime'), hoursMovies: hours('animeMovies'),
    singleGameHoursMax: doneGames.reduce((max, e) => Math.max(max, (trophyEntryMinutes(e) || 0) / 60), 0),
    genresGamesCompleted: genresOf(doneGames).size,
    genresAnimeCompleted: genresOf(doneAnime).size,
    decadesGamesCompleted: new Set(yearsOf(doneGames).map(y => Math.floor(Number(y) / 10))).size,
    decadesArchive: new Set(yearsOf(entries).map(y => Math.floor(Number(y) / 10))).size,
    yearsGamesCompleted: new Set(yearsOf(doneGames)).size,
    yearsAnimeCompleted: new Set(yearsOf(doneAnime)).size,
    platinumCount: games.reduce((sum, e) => sum + (Array.isArray(e.platinumPlatforms) ? new Set(e.platinumPlatforms).size : 0), 0),
    youtubeRecordedGames: games.filter(e => e.recorded).length,
    youtubeCompletedGames: doneGames.filter(e => e.recorded).length,
    relatedLinks: entries.reduce((sum, e) => sum + ['relatedMovies', 'relatedOvas', 'relatedSpecials'].reduce((c, k) => c + (Array.isArray(e[k]) ? e[k].length : 0), 0), 0),
    dlcSameParentMax: parentGroups.size ? Math.max(...parentGroups.values()) : 0,
    dlcParentGamesDistinct: parentGroups.size,
    dlcGenresDistinct: dlcGenres.size,
    dlcStoryCompleted: doneDlc.filter(trophyHasStory).length,
    editionsDistinct: new Set(doneGames.map(e => String(e.edition || '').trim().toLowerCase()).filter(Boolean)).size,
    currentlyPlaying: games.filter(e => /currently playing/i.test(String(e.status || ''))).length,
    currentlyWatching: anime.filter(e => /^watching$/i.test(String(e.status || '').trim())).length + movies.filter(e => /^watching$/i.test(String(e.status || '').trim())).length,
    relatedAnimeWith1Movie: doneAnime.filter(e => relatedMovieCount(e) >= 1).length,
    relatedAnimeWith3Movies: doneAnime.filter(e => relatedMovieCount(e) >= 3).length,
    franchiseMaxEntries: franchiseMax('entries'),
    franchiseMaxCompletedMovies: franchiseMax('completedMovies'),
    franchiseMaxCompletedGames: franchiseMax('completedGames'),
    franchiseGameAnime3: franchiseList.filter(g => g.completedGames >= 3 && g.completedAnime >= 3).length,
    franchiseDistinctCompletedMovies: franchiseList.filter(g => g.completedMovies >= 1).length,
    franchisesWith6Entries: franchiseList.filter(g => g.entries >= 6).length,
    franchisesWith9Entries: franchiseList.filter(g => g.entries >= 9).length,
    franchisesWith9CompletedGames: franchiseList.filter(g => g.completedGames >= 9).length,
    franchisesGameAndAnime: franchiseList.filter(g => g.completedGames >= 1 && g.completedAnime >= 1).length,
    age: progressionSummary().age,
    _animeEpisodes: animeEpisodes,
  };
  metrics.hoursCombined = metrics.hoursGames + metrics.hoursDlc + metrics.hoursAnime + metrics.hoursMovies;
  trophyMetricsCache = { stateRef: state, metrics };
  return metrics;
}
function trophyMetricValue(metric, metrics) {
  if (metric.startsWith('episodesEntriesAtLeast:')) {
    const threshold = Number(metric.split(':')[1]);
    return metrics._animeEpisodes.filter(n => n >= threshold).length;
  }
  return metrics[metric];
}
const TROPHY_METRIC_LABELS = {
  totalEntries: 'Archive entries', entriesGames: 'Gaming entries', entriesDlc: 'DLC entries',
  entriesAnime: 'Anime entries', entriesMovies: 'Anime Movies entries',
  minCollectionEntries: 'Entries in smallest collection',
  completedGames: 'Games completed', completedAnime: 'Anime completed',
  completedDlc: 'DLCs completed', completedMovies: 'Anime Movies completed',
  completedMovieClassified: 'Movies completed', completedOva: 'OVAs completed',
  completedSpecial: 'Specials completed', shortMovies: 'Short movies watched',
  featureMovies: 'Feature movies watched', coverCount: 'Entries with artwork',
  storyCount: 'Story Overviews saved', completeRecords: 'Complete records',
  completeCoverStory: 'Completed with artwork + overview',
  rankAssignedAnime: 'Anime ranked', rankedA: 'A-ranked anime', rankedS: 'S-ranked anime',
  rankedSSS: 'SSS-ranked anime', rankedB: 'B-ranked anime', rankedC: 'C-ranked anime',
  episodesTotal: 'Episodes watched', episodesMaxOne: 'Most episodes in one anime',
  completedAnime150Plus: 'Anime with 150+ episodes fully watched',
  completedAnime300Plus: 'Anime with 300+ episodes fully watched',
  hoursGames: 'Gaming hours', hoursDlc: 'DLC hours', hoursAnime: 'Anime hours',
  hoursMovies: 'Anime Movies hours', hoursCombined: 'Combined hours',
  singleGameHoursMax: 'Most hours in one game',
  genresGamesCompleted: 'Game genres completed', genresAnimeCompleted: 'Anime genres completed',
  decadesGamesCompleted: 'Game decades completed', decadesArchive: 'Decades in Archive',
  yearsGamesCompleted: 'Game years completed', yearsAnimeCompleted: 'Anime years completed', platinumCount: 'Platinum trophies',
  youtubeRecordedGames: 'Games recorded', youtubeCompletedGames: 'Recorded games completed',
  relatedLinks: 'Related-works links', dlcSameParentMax: 'Most DLCs for one game',
  dlcParentGamesDistinct: 'Parent games with DLCs', dlcGenresDistinct: 'DLC parent genres',
  dlcStoryCompleted: 'DLCs with Story Overview', editionsDistinct: 'Game editions',
  currentlyPlaying: 'Currently Playing', currentlyWatching: 'Currently Watching',
  relatedAnimeWith1Movie: 'Anime with related movie', relatedAnimeWith3Movies: 'Anime with 3+ related movies',
  franchiseMaxEntries: 'Most entries in one franchise',
  franchiseMaxCompletedMovies: 'Most completed movies in one franchise',
  franchiseMaxCompletedGames: 'Most completed games in one franchise',
  franchiseGameAnime3: 'Franchises with 3+ games and 3+ anime completed',
  franchiseDistinctCompletedMovies: 'Franchises with completed movies',
  franchisesWith6Entries: 'Franchises with 6+ entries',
  franchisesWith9Entries: 'Franchises with 9+ entries',
  franchisesWith9CompletedGames: 'Franchises with 9+ completed games',
  franchisesGameAndAnime: 'Franchises with game + anime completed',
  age: 'AGE',
};
function trophyMetricLabel(metric) {
  if (metric.startsWith('episodesEntriesAtLeast:')) return `Anime with ${metric.split(':')[1]}+ episodes`;
  return TROPHY_METRIC_LABELS[metric] || metric;
}
function trophyProgress(trophy, metrics = trophyMetrics(), ledger = progressionLedger()) {
  if (!trophy.checks) return { evaluable: false, eligible: false, parts: [] };
  if (trophy.id === DIVINE_POTENTIAL_ID) {
    const prereqs = TROPHY_DEFINITIONS.filter(t => ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary'].includes(t.rarity));
    const earned = prereqs.filter(t => ledger.trophyClaims.some(c => c.trophyId === t.id) || (t.id === TWO_WORLDS_LATCH_TROPHY_ID && (ledger.unlockedTrophyIds || []).includes(t.id)) || trophyProgress(t, metrics, ledger).eligible).length;
    const parts = [
      { label: 'AGE', current: metrics.age, target: 501 },
      { label: 'Prerequisite trophies earned', current: earned, target: prereqs.length },
    ];
    return { evaluable: true, eligible: metrics.age >= 501 && earned >= prereqs.length, parts };
  }
  const rankOrder = { rankedSSS: 0, rankedS: 1, rankedA: 2, rankedB: 3, rankedC: 4 };
  const parts = trophy.checks.map(([metric, target]) => ({ metric, label: trophyMetricLabel(metric), current: trophyMetricValue(metric, metrics) ?? 0, target }))
    .sort((a, b) => (rankOrder[a.metric] ?? 99) - (rankOrder[b.metric] ?? 99));
  return { evaluable: true, eligible: parts.every(p => p.current >= p.target), parts };
}
// v527: high rarities stay hidden until the AGE gate -- Exotic and Mythic
// appear at AGE 400, Divine at 500, Reality Breaker at 600. A trophy
// already earned stays visible (it is already the player's), but hidden
// trophies do not render, do not count, cannot be claimed (Claim All
// included), and do not fire the Trophy Earned popup. Like every trophy
// except Two Worlds they do not latch (v586): if the requirement drops
// while hidden they re-lock, and on reveal they show their live state.
// v580: hiding is for OTHER accounts only. The developer account (and
// offline/local use, which is Klaus's own copy) bypasses it entirely --
// all 350 trophies visible, counted, claimable, and popup-eligible.
// Same online/developer test as app.js hideDeveloperControls(), kept
// self-contained here because this file loads before app.js.
const TROPHY_REVEAL_AGE = Object.freeze({ Exotic: 400, Mythic: 400, Divine: 500, 'Reality Breaker': 600 });
function trophyHidingApplies() {
  const online = window.archiveOnline?.enabled?.() === true
    || window.ARCHIVE_ONLINE_CONFIG?.onlineEdition === true
    || window.ARCHIVE_ONLINE_CONFIG?.enabled === true;
  return online && window.archiveOnline?.isDeveloper !== true;
}
function trophyRevealed(trophy, age, status) {
  if (!trophyHidingApplies()) return true;
  const revealAge = TROPHY_REVEAL_AGE[trophy.rarity];
  return revealAge === undefined || age >= revealAge || status === 'earned';
}
function trophyWithStatus(ledger = progressionLedger(), metrics = trophyMetrics()) {
  // v586: only Two Worlds latches; ignore any other saved latch ids.
  const twoWorldsLatched = (ledger.unlockedTrophyIds || []).includes(TWO_WORLDS_LATCH_TROPHY_ID);
  return TROPHY_DEFINITIONS.map(trophy => {
    const progress = trophyProgress(trophy, metrics, ledger);
    const claimed = ledger.trophyClaims.some(c => c.trophyId === trophy.id);
    const latched = trophy.id === TWO_WORLDS_LATCH_TROPHY_ID && twoWorldsLatched;
    // Unclaimed only while the requirement is currently met -- except
    // Two Worlds, whose latch keeps it claimable after a drop.
    const unlocked = progress.eligible || latched;
    const status = claimed ? 'earned' : unlocked ? 'unclaimed' : 'locked';
    return { ...trophy, progress, latched, status, revealed: trophyRevealed(trophy, metrics.age, status) };
  });
}


// ---- v526 reward popups: Trophy Earned + XP Earned corner toasts ----
let rewardPopupXPState = null;
function rewardPopupHost() {
  let host = document.getElementById('reward-popups');
  if (!host) {
    host = document.createElement('div');
    host.id = 'reward-popups';
    host.setAttribute('aria-live', 'polite');
    document.body.append(host);
  }
  return host;
}
function dismissRewardPopup(node) {
  if (!node || node.classList.contains('is-leaving')) return;
  if (node._xpRaf) cancelAnimationFrame(node._xpRaf);
  clearTimeout(node._xpDelayTimer);
  node.classList.add('is-leaving');
  setTimeout(() => node.remove(), 350);
}
function armRewardPopup(node, ms = 10000) {
  clearTimeout(node._rewardTimer);
  const bar = node.querySelector('.reward-popup-timer span');
  if (bar) { bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = ''; }
  node._rewardTimer = setTimeout(() => dismissRewardPopup(node), ms);
}
// v585: clicking a Trophy Earned popup opens the Cabinet on that exact
// trophy -- filter forced to All so the row exists whatever filter was
// active, detail selects it, the list scrolls it into view (PC two-column
// and mobile list alike) and the row pulses briefly so it is findable
// among 350. Each popup carries its own trophy id.
function revealSelectedTrophyRow(attempt = 0) {
  const id = progressionPendingTrophyRevealId;
  if (!id) return;
  const row = document.querySelector(`[data-progression-trophy="${CSS.escape(id)}"]`);
  if (!row) {
    if (attempt < 20) requestAnimationFrame(() => revealSelectedTrophyRow(attempt + 1));
    else progressionPendingTrophyRevealId = '';
    return;
  }
  progressionPendingTrophyRevealId = '';
  const grid = row.closest('.progression-trophy-grid');
  if (grid && grid.scrollHeight > grid.clientHeight + 4) {
    const gridRect = grid.getBoundingClientRect(), rowRect = row.getBoundingClientRect();
    const top = grid.scrollTop + (rowRect.top - gridRect.top) - Math.max(0, (grid.clientHeight - rowRect.height) / 2);
    grid.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  } else {
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  row.classList.remove('is-popup-highlight');
  void row.offsetWidth;
  row.classList.add('is-popup-highlight');
  setTimeout(() => row.classList.remove('is-popup-highlight'), 2600);
}
function openTrophyFromPopup(trophyId) {
  if (!trophyId) return;
  progressionTrophyFilter = 'all';
  progressionSelectedTrophyId = trophyId;
  progressionPendingTrophyRevealId = trophyId;
  if (location.hash === '#progression?tab=trophies') {
    progressionTab = 'trophies';
    renderProgressionTabContent();
    requestAnimationFrame(() => revealSelectedTrophyRow());
  } else {
    location.hash = '#progression?tab=trophies';
  }
}
function showTrophyEarnedPopup(trophy) {
  const host = rewardPopupHost();
  const node = document.createElement('div');
  node.className = 'reward-popup reward-popup-trophy';
  node.setAttribute('role', 'button');
  node.tabIndex = 0;
  node.dataset.trophyId = trophy.id;
  node.title = '';
  node.innerHTML = `<span class="reward-popup-cup"><img src="${esc(trophyCupURL(trophy.rarity))}" alt="" draggable="false"></span>
    <span class="reward-popup-copy"><small>Trophy Earned</small><strong>${esc(trophy.name)}</strong><span>${esc(trophy.rarity)} &middot; Ready to claim${trophy.grantsTitleId ? ' &middot; Grants a Title' : ''}</span>
    <span class="reward-popup-timer"><span></span></span></span>`;
  const open = () => { dismissRewardPopup(node); openTrophyFromPopup(trophy.id); };
  node.addEventListener('click', open);
  node.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
  // Trophy sits above the XP toast, as in the approved mockup.
  const xpNode = host.querySelector('.reward-popup-xp');
  if (xpNode) host.insertBefore(node, xpNode); else host.append(node);
  while (host.querySelectorAll('.reward-popup-trophy').length > 3) host.querySelector('.reward-popup-trophy').remove();
  armRewardPopup(node, 10000);
}
function renderRewardPopupAge(node, totalXP) {
  const ageState = progressionAgeState(totalXP);
  node.querySelector('.reward-popup-age-label').textContent = `AGE ${ageState.age}`;
  node.querySelector('.reward-popup-age-count').textContent =
    `${formatProgressionXP(ageState.xpIntoAge)} / ${formatProgressionXP(ageState.xpRequired)} XP`;
  node.querySelector('.reward-popup-age-track span').style.width = `${ageState.percent}%`;
  return ageState;
}
// v613: XP toast keeps the prominent +amount and reason, but the old
// 10s timer bar is now the AGE progress bar: it animates from the
// pre-gain total to the new total with the xpIntoAge / xpRequired
// number counting up beside the AGE label. Crossing into a new AGE
// wraps the bar and shows the new AGE. Rapid gains combine: the
// animation retargets from wherever the displayed total currently
// is, never jumping backwards.
// v615 (Klaus): popup appears holding the old number/bar for 1s,
// then the count-up plays slowly over 2.8s (ease-out). A rapid
// combined gain re-holds 1s from the latest gain, then animates to
// the new target from the currently displayed total.

// v618 (Klaus): level-up overlay -- big center AGE art numbers, the
// exact digit art he selected for Home (assets/age-digits/N.png +
// assets/age-label.png), deep boom sound, tap to dismiss. Multiple
// levels in one gain show the final AGE with +N (no queue of
// overlays); a further level while it is up updates it in place.
// v627 (Klaus): ONE centered number, not old -> new side by side
// (that pushed 327 left / 328 right, off-middle). The old AGE sits
// centered for 1s, then only the digits that actually change flip
// (327: just the 7 flips to 8; 329->330 flips 2->3 and 9->0;
// 399->400 flips all three; 99->100 grows a new leading slot).
// Unchanged digits never move. The boom lands with the flip, and
// the overlay stays until Klaus taps/clicks it -- no auto-dismiss.
function levelUpDigitSlotsMarkup(oldAge, newAge) {
  const oldText = String(Math.max(0, Math.trunc(Number(oldAge) || 0)));
  const newText = String(Math.max(0, Math.trunc(Number(newAge) || 0)));
  const count = Math.max(oldText.length, newText.length);
  const oldPadded = oldText.padStart(count, ' ');
  const newPadded = newText.padStart(count, ' ');
  let slots = '';
  for (let i = 0; i < count; i++) {
    const from = oldPadded[i], to = newPadded[i];
    const img = (digit, cls) => `<img class="level-up-digit ${cls}" src="assets/age-digits/${digit}.png" alt="" draggable="false" decoding="async">`;
    if (from === to) {
      slots += `<span class="level-up-slot">${img(to, 'level-up-digit-still')}</span>`;
    } else if (from === ' ') {
      slots += `<span class="level-up-slot is-changing is-new-slot">${img(to, 'level-up-digit-newface')}</span>`;
    } else {
      slots += `<span class="level-up-slot is-changing">${img(from, 'level-up-digit-oldface')}${img(to, 'level-up-digit-newface')}</span>`;
    }
  }
  return { slots, count };
}
function dismissLevelUpOverlay(node) {
  if (!node || node.classList.contains('is-leaving')) return;
  clearTimeout(node._levelUpBoomTimer);
  node.classList.add('is-leaving');
  setTimeout(() => { node.remove(); showNextTitleUnlockAnimation(650); }, 350);
}
// v633 (Klaus): Title unlock -- smooth center appearance, the system
// telling you your worth. Queued behind the Potential Rising overlay
// when both fire on the same AGE crossing; tap to dismiss, one Title
// at a time when a big claim crosses several.
const titleUnlockQueue = [];
const titleUnlockQueuedIds = new Set();
let titleUnlockTimer = 0;
function queueTitleUnlockAnimation(titles) {
  for (const title of titles || []) {
    if (!title || titleUnlockQueuedIds.has(title.id)) continue;
    titleUnlockQueuedIds.add(title.id);
    titleUnlockQueue.push(title);
  }
  showNextTitleUnlockAnimation(350);
}
function dismissTitleUnlockOverlay(node) {
  if (!node || node.classList.contains('is-leaving')) return;
  node.classList.add('is-leaving');
  setTimeout(() => { node.remove(); showNextTitleUnlockAnimation(550); }, 350);
}
function showNextTitleUnlockAnimation(delay = 0) {
  if (delay > 0) { clearTimeout(titleUnlockTimer); titleUnlockTimer = setTimeout(() => showNextTitleUnlockAnimation(), delay); return; }
  if (!titleUnlockQueue.length) return;
  if (document.getElementById('level-up-overlay') || document.getElementById('title-unlock-overlay')) return;
  const title = titleUnlockQueue.shift();
  const node = document.createElement('div');
  node.id = 'title-unlock-overlay';
  node.setAttribute('role', 'status');
  node.setAttribute('aria-live', 'polite');
  node.setAttribute('aria-label', `Title unlocked. ${title.name}.${title.description ? ` ${title.description}` : ''} Tap to dismiss.`);
  node.innerHTML = `<div class="title-unlock-card">
      <small class="title-unlock-eyebrow">Title Unlocked</small>
      <div class="title-unlock-panel">${progressionTitlePanelMarkup(title)}</div>
      <small class="title-unlock-rarity">${esc(title.rarity)}</small>
      <small class="title-unlock-tap">Tap to dismiss</small>
    </div>`;
  node.addEventListener('click', () => dismissTitleUnlockOverlay(node));
  document.body.append(node);
  const card = node.querySelector('.title-unlock-card');
  requestAnimationFrame(() => card.classList.add('is-entering'));
  setTimeout(() => window.archiveNotifications?.playXpChime?.(), 450);
}
function showLevelUpOverlay(oldAge, newAge) {
  if (!(newAge > oldAge)) return;
  let node = document.getElementById('level-up-overlay');
  if (!node) {
    node = document.createElement('div');
    node.id = 'level-up-overlay';
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    node.addEventListener('click', () => dismissLevelUpOverlay(node));
    document.body.append(node);
  }
  node.classList.remove('is-leaving');
  clearTimeout(node._levelUpBoomTimer);
  const gained = newAge - oldAge;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const { slots, count } = levelUpDigitSlotsMarkup(oldAge, newAge);
  node.setAttribute('aria-label', `Potential rising. AGE ${oldAge} to AGE ${newAge}. Tap to dismiss.`);
  node.innerHTML = `<div class="level-up-card">
      <small class="level-up-eyebrow">Potential Rising</small>
      <img class="level-up-age-label" src="assets/age-label.png" alt="" draggable="false" decoding="async">
      <div class="level-up-ages" style="--lu-count:${count}" aria-hidden="true">${slots}</div>
      <div class="level-up-rarity">${esc(progressionRarity(newAge))}${gained > 1 ? ` &middot; +${gained} AGE` : ''}</div>
      <small class="level-up-tap">Tap to dismiss</small>
    </div>`;
  // Restart the entrance animation when updated in place.
  const card = node.querySelector('.level-up-card');
  card.classList.remove('is-entering'); void card.offsetWidth; card.classList.add('is-entering');
  // Boom lands exactly when the changing digit(s) flip at 1s
  // (immediately under reduced motion, where there is no flip).
  if (reduced) window.archiveNotifications?.playLevelUpBoom?.();
  else node._levelUpBoomTimer = setTimeout(() => window.archiveNotifications?.playLevelUpBoom?.(), 1000);
  // No auto-dismiss (v627): stays until tapped/clicked.
}
// Fire once per newly crossed AGE, at the moment the count-up crosses
// it (or immediately for reduced motion / instant gains).
function maybeCelebrateLevelUp(popupState, displayedAge) {
  if (!popupState) return;
  const targetAge = progressionAgeState(popupState.targetTotal).age;
  const celebrated = popupState.celebratedAge ?? popupState.baseAge ?? displayedAge;
  if (displayedAge > celebrated && targetAge > celebrated) {
    popupState.celebratedAge = targetAge;
    showLevelUpOverlay(celebrated, targetAge);
    // Titles whose AGE was crossed in this gain announce after the
    // Potential Rising overlay is tapped away.
    queueTitleUnlockAnimation(progressionTitles().filter(title =>
      !title.requiredTrophyClaimId
      && title.unlockAge > celebrated && title.unlockAge <= targetAge));
  }
}
function animateRewardPopupAge(node) {
  const popupState = rewardPopupXPState;
  if (!popupState) return;
  if (node._xpRaf) cancelAnimationFrame(node._xpRaf);
  clearTimeout(node._xpDelayTimer);
  const from = popupState.displayedTotal;
  const to = popupState.targetTotal;
  const startAge = progressionAgeState(from).age;
  renderRewardPopupAge(node, from);
  if (!(to > from) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    popupState.displayedTotal = to;
    const ageState = renderRewardPopupAge(node, to);
    node.classList.toggle('is-age-up', ageState.age > startAge);
    maybeCelebrateLevelUp(popupState, ageState.age);
    return;
  }
  const delay = 1000;
  const duration = 2800;
  node._xpDelayTimer = setTimeout(() => {
    const startedAt = performance.now();
    const step = now => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      popupState.displayedTotal = from + (to - from) * eased;
      const ageState = renderRewardPopupAge(node, popupState.displayedTotal);
      node.classList.toggle('is-age-up', ageState.age > startAge);
      maybeCelebrateLevelUp(popupState, ageState.age);
      if (progress < 1) node._xpRaf = requestAnimationFrame(step);
      else { popupState.displayedTotal = to; renderRewardPopupAge(node, to); node._xpRaf = null; }
    };
    node._xpRaf = requestAnimationFrame(step);
  }, delay);
}
function showXPEarnedPopup(xp, reason, fromTotalXP, toTotalXP) {
  const host = rewardPopupHost();
  let node = host.querySelector('.reward-popup-xp');
  const gain = Math.max(0, Number(xp) || 0);
  const toTotal = Number.isFinite(toTotalXP) ? toTotalXP : progressionSummary().totalXP;
  const fromTotal = Number.isFinite(fromTotalXP) ? fromTotalXP : toTotal - gain;
  if (!node || node.classList.contains('is-leaving')) {
    node = document.createElement('div');
    node.className = 'reward-popup reward-popup-xp';
    node.innerHTML = `<span class="reward-popup-xp-badge">XP</span>
      <span class="reward-popup-copy"><small>XP Earned</small><strong class="reward-popup-xp-amount"></strong><span class="reward-popup-reason" hidden></span>
      <span class="reward-popup-age"><span class="reward-popup-age-label"></span><span class="reward-popup-age-count"></span></span>
      <span class="reward-popup-age-track"><span></span></span></span>`;
    host.append(node);
    const baseAge = progressionAgeState(fromTotal).age;
    rewardPopupXPState = { xp: 0, reason: '', displayedTotal: fromTotal, targetTotal: fromTotal, baseAge, celebratedAge: baseAge };
    renderRewardPopupAge(node, fromTotal);
  }
  // Rapid gains combine into the one toast instead of spamming.
  rewardPopupXPState.xp += gain;
  if (reason) rewardPopupXPState.reason = reason;
  rewardPopupXPState.targetTotal = Math.max(rewardPopupXPState.targetTotal, toTotal,
    rewardPopupXPState.displayedTotal);
  node.querySelector('.reward-popup-xp-amount').textContent =
    `+${formatProgressionXP(rewardPopupXPState.xp)} XP`;
  const reasonNode = node.querySelector('.reward-popup-reason');
  reasonNode.textContent = rewardPopupXPState.reason || '';
  reasonNode.hidden = !rewardPopupXPState.reason;
  window.archiveNotifications?.playXpChime?.();
  animateRewardPopupAge(node);
  // 1s hold + 2.8s animation, then finished state stays visible:
  // 12s total (was 10s before the v615 slow-down).
  armRewardPopup(node, 12000);
  clearTimeout(node._rewardResetTimer);
  node._rewardResetTimer = setTimeout(() => { rewardPopupXPState = null; }, 12400);
}
function rewardXPSnapshot(archive) {
  try {
    const ledger = normalizeProgressionLedger(archive.progression, archive.activity);
    const xp = progressionXPValue(archive.entries || [], ledger);
    return { automaticXP: xp.automaticXP, totalXP: xp.totalXP, watchedEpisodes: xp.watchedEpisodes, recordedMinutes: xp.recordedMinutes, entries: (archive.entries || []).length };
  } catch { return null; }
}
// Called from app.js commit() after a successful save: automatic XP
// (episodes + recorded time) used to rise silently -- now it pops.
function maybeShowXPEarnedPopup(before, archive) {
  if (!before) return;
  const after = rewardXPSnapshot(archive);
  if (!after) return;
  const deltaXP = after.automaticXP - before.automaticXP;
  if (!(deltaXP >= 1)) return;
  if (after.entries - before.entries > 1) return; // bulk add / import, not a moment
  const episodes = after.watchedEpisodes - before.watchedEpisodes;
  const minutes = Math.round(after.recordedMinutes - before.recordedMinutes);
  let reason = '';
  if (episodes > 0) reason = `${episodes} Episode${episodes === 1 ? '' : 's'} Watched`;
  else if (minutes >= 1) {
    const h = Math.floor(minutes / 60), m = minutes % 60;
    reason = `+${h ? h + 'H' : ''}${h && m ? ' ' : ''}${m ? m + 'M' : ''} Playtime`;
  }
  showXPEarnedPopup(deltaXP, reason, before.totalXP, after.totalXP);
}

let trophyLatchSyncRunning = false;
let trophyLatchSyncQueued = false;
let trophyLatchRetryAfter = 0;
// v586: eligible-unclaimed ids at the last sync, so the Trophy Earned
// popup fires on each unmet -> met transition (including re-meeting
// after a re-lock). Null until the first sync establishes the baseline,
// so opening the app never spams popups for old unlocks.
let trophyWasEligibleIds = null;
// Persist the Two Worlds latch (and clear any old general-latch ids from
// saved data). Runs on navigation and after every save (see app.js).
// Other trophies need no persistence: their status is computed live.
async function syncTrophyUnlockLatches(afterSave = false) {
  if (!afterSave && Date.now() < trophyLatchRetryAfter) return;
  if (trophyLatchSyncRunning) { trophyLatchSyncQueued = true; return; }
  trophyLatchSyncRunning = true;
  try {
    do {
      trophyLatchSyncQueued = false;
      const ledger = progressionLedger();
      const all = trophyWithStatus(ledger);
      const eligible = all.filter(t => t.status === 'unclaimed' && t.progress.eligible);
      const eligibleIds = new Set(eligible.map(t => t.id));
      const twoWorlds = all.find(t => t.id === TWO_WORLDS_LATCH_TROPHY_ID);
      const twoWorldsNewlyLatched = !!twoWorlds && twoWorlds.progress.eligible
        && twoWorlds.status !== 'earned' && !twoWorlds.latched;
      if (afterSave) {
        const newly = eligible.filter(t => t.id === TWO_WORLDS_LATCH_TROPHY_ID
          ? twoWorldsNewlyLatched
          : trophyWasEligibleIds !== null && !trophyWasEligibleIds.has(t.id));
        newly.filter(t => t.revealed).slice(0, 3).forEach(t => showTrophyEarnedPopup(t));
      }
      trophyWasEligibleIds = eligibleIds;
      // Saved latch list must end up as [] or [Two Worlds] only.
      const savedIds = Array.isArray(state.progression?.unlockedTrophyIds) ? state.progression.unlockedTrophyIds : [];
      const wantIds = (twoWorlds && (twoWorlds.latched || twoWorldsNewlyLatched)) ? [TWO_WORLDS_LATCH_TROPHY_ID] : [];
      const alreadyClean = savedIds.length === wantIds.length && savedIds.every((id, i) => id === wantIds[i]);
      if (alreadyClean) break;
      const next = structuredClone(state);
      next.progression = { ...ledger, unlockedTrophyIds: wantIds };
      try {
        await commit(next, '');
      } catch (error) {
        // Never retry-loop on a broken save; next navigation after the
        // cooldown (or any later successful save) tries again.
        trophyLatchRetryAfter = Date.now() + 60000;
        throw error;
      }
    } while (trophyLatchSyncQueued);
  } finally {
    trophyLatchSyncRunning = false;
  }
}
function trophyClaimXP(trophy, ledger = progressionLedger()) {
  if (trophy.id === DIVINE_POTENTIAL_ID) return trophy.xp;
  return ledger.divinePotential ? trophy.xp * 2.5 : trophy.xp;
}
async function claimTrophies(trophyIds) {
  const ledger = progressionLedger(), metrics = trophyMetrics();
  const all = trophyWithStatus(ledger, metrics);
  const targets = all.filter(t => trophyIds.includes(t.id) && t.status === 'unclaimed' && t.revealed);
  if (!targets.length) { toast('No unclaimed trophies to claim.'); return 0; }
  const claimedAt = new Date().toISOString();
  const next = structuredClone(state);
  const claims = [...ledger.trophyClaims];
  let divinePotential = ledger.divinePotential;
  let total = 0;
  // Claim Divine Potential last so its own claim stays at base XP and same-batch claims are not multiplied.
  targets.sort((a, b) => (a.id === DIVINE_POTENTIAL_ID) - (b.id === DIVINE_POTENTIAL_ID));
  for (const trophy of targets) {
    const xp = trophy.id === DIVINE_POTENTIAL_ID ? trophy.xp : (divinePotential ? trophy.xp * 2.5 : trophy.xp);
    claims.push({ id: `trophy:${trophy.id}`, trophyId: trophy.id, title: trophy.name, xp, claimedAt });
    total += xp;
    if (trophy.id === DIVINE_POTENTIAL_ID && !divinePotential) {
      divinePotential = { activatedAt: claimedAt, baselineAutomaticXP: progressionXPValue(state.entries, ledger).rawAutomaticXP };
    }
  }
  next.progression = { ...ledger, trophyClaims: claims, divinePotential };
  trophyMetricsCache = null;
  // v644 (Klaus): claiming a trophy that grants a Title announces the
  // Title unlock after the claim lands (single claim and Claim All).
  const grantedTitles = targets
    .map(trophy => progressionAllTitles().find(title => title.id === trophy.grantsTitleId))
    .filter(Boolean);
  await commit(next, targets.length === 1 ? `Trophy claimed: ${targets[0].name} (+${formatProgressionXP(total)} XP).` : `${targets.length} trophies claimed (+${formatProgressionXP(total)} XP).`);
  await syncAgeMilestoneTitleUnlocks();
  if (grantedTitles.length) queueTitleUnlockAnimation(grantedTitles);
  return targets.length;
}

function progressionTrophiesPanel() {
  const ledger = progressionLedger(), metrics = trophyMetrics();
  const trophies = trophyWithStatus(ledger, metrics).filter(t => t.revealed);
  const counts = {
    all: trophies.length,
    earned: trophies.filter(t => t.status === 'earned').length,
    unclaimed: trophies.filter(t => t.status === 'unclaimed').length,
    locked: trophies.filter(t => t.status === 'locked').length,
  };
  const filtered = progressionTrophyFilter === 'all' ? trophies : trophies.filter(t => t.status === progressionTrophyFilter);
  const selected = trophies.find(t => t.id === progressionSelectedTrophyId) || filtered[0] || trophies[0];
  const unclaimed = trophies.filter(t => t.status === 'unclaimed');
  const claimAllXP = unclaimed.reduce((sum, t) => sum + trophyClaimXP(t, ledger), 0);
  const stateLabel = { earned: 'Earned', unclaimed: 'Unclaimed', locked: 'Locked' };
  // v579: names list grouped by rarity (like years in a doc) instead of
  // a grid of identical cup art. Rows keep the card class + data hook so
  // selection/claim logic and the mobile name-list styling are unchanged;
  // cup art lives only in the detail panel now.
  const trophyRow = trophy => `
    <article class="progression-trophy-card progression-trophy-row is-${trophy.status} ${trophyRarityClass(trophy.rarity)} ${selected && trophy.id === selected.id ? 'is-selected' : ''}" data-progression-trophy="${esc(trophy.id)}" role="button" tabindex="0" aria-label="${esc(trophy.name)}, ${esc(trophy.rarity)}, ${stateLabel[trophy.status]}">
      <strong class="${trophy.name.length > 30 || Math.max(...trophy.name.split(' ').map(w => w.length)) > 13 ? 'name-xlong' : trophy.name.length > 24 ? 'name-long' : trophy.name.length > 20 ? 'name-medium' : ''}">${esc(trophy.name)}</strong>
      <span class="progression-trophy-row-state is-${trophy.status}">${stateLabel[trophy.status]}</span>
      <span class="progression-trophy-row-xp progression-numeral">+${formatProgressionXP(trophyClaimXP(trophy, ledger))} XP</span>
    </article>`;
  const raritySections = [...PROGRESSION_RARITY_ORDER, ...new Set(filtered.map(t => t.rarity).filter(r => !PROGRESSION_RARITY_ORDER.includes(r)))]
    .map(rarity => [rarity, filtered.filter(t => t.rarity === rarity)])
    .filter(([, rows]) => rows.length);
  const cards = raritySections.map(([rarity, rows]) => `
    <section class="progression-trophy-rarity-section ${trophyRarityClass(rarity)}" aria-label="${esc(rarity)} trophies">
      <h3 class="progression-trophy-rarity-heading">${esc(rarity)} <span class="progression-numeral">(${rows.length})</span></h3>
      <div class="progression-trophy-rarity-rows">${rows.map(trophyRow).join('')}</div>
    </section>`).join('');
  const progressText = selected && selected.progress.parts.length
    ? selected.progress.parts.map(p => `${esc(p.label || trophyMetricLabel(p.metric || ''))} · ${formatProgressionXP(Math.floor(p.current * 10) / 10)} / ${formatProgressionXP(p.target)}`).join('<br>')
    : (selected && !selected.progress.evaluable ? 'Tag entries with a franchise in Developer Administration > Franchises to track this trophy.' : '');
  const grantedTitle = selected && selected.grantsTitleId
    ? progressionAllTitles().find(title => title.id === selected.grantsTitleId) : null;
  const details = selected ? `
    <div class="progression-trophy-detail-main">
    <span class="progression-detail-art is-${selected.status} ${trophyRarityClass(selected.rarity)}"><img class="progression-detail-cup" src="${esc(trophyCupURL(selected.rarity))}" alt="${esc(selected.rarity)} trophy cup" loading="eager" fetchpriority="high" decoding="async" draggable="false">${selected.status === 'locked' ? '<img class="progression-detail-lock" src="./assets/trophies/lock.png" alt="Locked" draggable="false" decoding="async">' : `<span class="progression-trophy-state progression-detail-state-overlay is-${selected.status}">${stateLabel[selected.status]}</span>`}<span class="progression-detail-xp-overlay progression-numeral">+${formatProgressionXP(trophyClaimXP(selected, ledger))} XP</span></span>
    <div class="progression-trophy-detail-info">
    <span class="progression-trophy-detail-pills"><span class="progression-trophy-row-state is-${selected.status}">${stateLabel[selected.status]}</span><span class="progression-trophy-detail-xp progression-numeral">+${formatProgressionXP(trophyClaimXP(selected, ledger))} XP</span></span>
    <h3>${esc(selected.name)}</h3>
    <p class="progression-numeric-copy">${esc(selected.requirement || '')}</p>
    ${progressText ? `<p class="progression-trophy-progress progression-numeric-copy">${progressText}</p>` : ''}
    ${selected.latched && !selected.progress.eligible && selected.status === 'unclaimed' ? '<p class="progression-numeric-copy">Requirement met earlier — this trophy stays unlocked until you claim it.</p>' : ''}
    ${grantedTitle ? `<p class="progression-numeric-copy">${selected.status === 'earned' ? `Title granted: ${esc(grantedTitle.name)}.` : `Claiming this trophy also grants the Title: ${esc(grantedTitle.name)}.`}</p>` : ''}
    ${selected.status === 'unclaimed' ? `<button type="button" class="progression-claim-button progression-trophy-claim" data-progression-trophy-claim="${esc(selected.id)}">Claim Reward</button>` : ''}
    ${selected.id === DIVINE_POTENTIAL_ID ? '<p class="progression-numeric-copy">Claiming activates a permanent 2.5× XP multiplier on future automatic XP and on rewards claimed after activation. Prerequisite trophy XP need not be claimed first.</p>' : ''}
    </div>
    </div>`
    : '<h3>Trophy Details</h3><p>Select a trophy.</p>';
  return `<section id="progression-tab-panel" class="progression-tab-panel" role="tabpanel" aria-labelledby="progression-tab-trophies"><section class="progression-surface progression-trophy-surface"><header class="progression-trophy-heading"><div class="progression-section-title"><span><h2>Trophy Cabinet</h2><p>Milestones, accomplishments, and special rewards.${ledger.divinePotential ? ' Divine Potential active: 2.5× XP.' : ''}</p></span></div><div class="progression-title-filters" role="group" aria-label="Filter trophies">${[['all', 'All', counts.all], ['earned', 'Earned', counts.earned], ['unclaimed', 'Unclaimed', counts.unclaimed], ['locked', 'Locked', counts.locked]].map(([key, label, count]) => `<button type="button" class="progression-title-filter ${progressionTrophyFilter === key ? 'is-active' : ''}" data-progression-trophy-filter="${key}" aria-pressed="${progressionTrophyFilter === key}">${label} <span class="progression-numeral">${count}</span></button>`).join('')}${unclaimed.length ? `<button type="button" class="progression-claim-button progression-claim-all" data-progression-trophy-claim-all aria-label="Claim all ${unclaimed.length} unclaimed trophies for ${formatProgressionXP(claimAllXP)} XP">Claim All</button>` : ''}</div></header><div class="progression-trophy-layout"><div class="progression-trophy-grid">${cards || '<div class="progression-empty-state"><h3>No trophies in this filter</h3></div>'}</div><aside class="progression-trophy-details">${details}</aside></div></section></section>`;
}

function progressionTitleRow(title, summary, ledger, selected) {
  const unlocked = progressionTitleUnlocked(title, summary, ledger);
  const equipped = unlocked && ledger.equippedTitleId === title.id;
  const meta = equipped ? 'Equipped' : unlocked ? (title.unlockAge ? `AGE ${title.unlockAge}` : 'Unlocked')
    : title.requiredTrophyClaimId && summary.age >= title.unlockAge ? 'Claim trophy' : `Reach AGE ${title.unlockAge}`;
  return `<article class="progression-title-row ${unlocked ? 'is-unlocked' : 'is-locked'}${equipped ? ' is-equipped' : ''}${selected && selected.id === title.id ? ' is-selected' : ''}" data-progression-title="${esc(title.id)}" role="button" tabindex="0" aria-pressed="${!!(selected && selected.id === title.id)}" aria-label="${unlocked ? esc(`${title.name}, ${title.rarity} Title`) : title.requiredTrophyClaimId ? `Undiscovered Title, reach AGE ${title.unlockAge} and claim its trophy to unlock` : `Undiscovered Title, reach AGE ${title.unlockAge} to unlock`}"><strong>${unlocked ? esc(title.name) : '???'}</strong><span class="progression-title-row-meta progression-numeral">${meta}</span>${unlocked ? '' : `<span class="progression-title-row-lock">${progressionIcon('lock')}</span>`}</article>`;
}

function progressionTitlePanel() {
  const summary = progressionSummary(), ledger = progressionLedger(), regular = progressionTitles();
  const unlocked = regular.filter(title => progressionTitleUnlocked(title, summary, ledger));
  const locked = regular.filter(title => !progressionTitleUnlocked(title, summary, ledger));
  const list = progressionTitleFilter === 'unlocked' ? unlocked : progressionTitleFilter === 'locked' ? locked : regular;
  // Hidden Titles appear only once earned -- no ??? slot, no count.
  const hidden = progressionTitleFilter === 'locked' ? [] :
    progressionHiddenTitles().filter(title => progressionTitleUnlocked(title, summary, ledger));
  const visible = [...list, ...hidden];
  const selected = visible.find(title => title.id === progressionSelectedTitleId)
    || [...visible].reverse().find(title => progressionTitleUnlocked(title, summary, ledger))
    || visible[0];
  const nextTitle = locked.find(title => title.unlockAge > summary.age);
  // v634 (Klaus): names list grouped by AGE bracket (1-100, 101-200,
  // ...) like Trophy Cabinet rarity sections; wide panel art only in
  // the selected detail (subtitle lives in the art, never on rows).
  const bracketOf = age => Math.ceil(age / 100) * 100;
  const sections = [];
  for (const title of list) {
    const end = bracketOf(title.unlockAge), label = `AGE ${end - 99}–${end}`;
    const section = sections.find(item => item.label === label);
    if (section) section.rows.push(title); else sections.push({ label, rows: [title] });
  }
  if (hidden.length) sections.push({ label: 'Hidden', rows: hidden });
  const rowsMarkup = sections.map(section => `
    <section class="progression-title-age-section" aria-label="${esc(section.label)} Titles">
      <h3 class="progression-title-age-heading progression-numeral">${esc(section.label)} <span>(${section.rows.length})</span></h3>
      <div class="progression-title-age-rows">${section.rows.map(title => progressionTitleRow(title, summary, ledger, selected)).join('')}</div>
    </section>`).join('');
  let details = '<h3>Title Details</h3><p>Select a Title.</p>';
  if (selected) {
    const selUnlocked = progressionTitleUnlocked(selected, summary, ledger);
    const selEquipped = selUnlocked && ledger.equippedTitleId === selected.id;
    details = selUnlocked ? `
      <div class="progression-title-detail-art">${progressionTitlePanelMarkup(selected)}</div>
      <h3>${esc(selected.name)}</h3>
      <p class="progression-title-detail-meta progression-numeral">${esc(selected.rarity)}${selected.unlockAge ? ` &middot; AGE ${selected.unlockAge}` : ''}</p>
      ${selEquipped ? '<span class="progression-equipped-badge progression-title-detail-equipped">Equipped</span>' : `<button type="button" class="progression-equip-button progression-title-detail-equip" data-progression-equip="${esc(selected.id)}">Equip Title</button>`}`
    : `
      <div class="progression-title-detail-art"><span class="title-placeholder-panel is-locked-panel"><span class="title-locked-question" aria-hidden="true">???</span></span></div>
      <h3>???</h3>
      <p class="progression-title-detail-meta progression-numeral">${selected.requiredTrophyClaimId ? `Reach AGE ${selected.unlockAge} and claim its trophy to unlock` : `Reach AGE ${selected.unlockAge} to unlock`}</p>`;
  }
  return `<section id="progression-tab-panel" class="progression-tab-panel" role="tabpanel" aria-labelledby="progression-tab-titles"><section class="progression-surface progression-title-surface"><header class="progression-title-heading"><div class="progression-section-title"><span><h2>Title Collection</h2><p>Discover and equip Titles earned through your AGE journey.</p><span class="progression-title-counter progression-numeral">${unlocked.length} / ${regular.length} discovered${nextTitle ? ` &middot; next Title at AGE ${nextTitle.unlockAge}` : ''}</span></span></div><div class="progression-title-filters" role="group" aria-label="Filter Titles">${[['all', 'All', regular.length], ['unlocked', 'Unlocked', unlocked.length], ['locked', 'Locked', locked.length]].map(([key, label, count]) => `<button type="button" class="progression-title-filter ${progressionTitleFilter === key ? 'is-active' : ''}" data-progression-title-filter="${key}" aria-pressed="${progressionTitleFilter === key}">${label} <span class="progression-numeral">${count}</span></button>`).join('')}</div></header><div class="progression-title-layout"><div class="progression-title-list">${rowsMarkup || '<div class="progression-empty-state"><h3>No Titles in this filter</h3></div>'}</div><aside class="progression-title-details">${details}</aside></div></section></section>`;
}

function progressionTabContent() {
  return progressionTab === 'trophies' ? progressionTrophiesPanel() : progressionTab === 'titles' ? progressionTitlePanel() : progressionRewardsPanel();
}
function progressionPage() {
  const markup = `<div class="progression-page" data-progression-tab="${progressionTab}">${progressionHeader()}${progressionTabs()}${progressionTabContent()}</div>`;
  if (progressionTab === 'trophies' && progressionPendingTrophyRevealId) requestAnimationFrame(() => revealSelectedTrophyRow());
  const delay = progressionClaimsEnableAt - Date.now();
  if (progressionTab === 'rewards' && delay > 0) setTimeout(() => {
    if (Date.now() < progressionClaimsEnableAt) return;
    document.querySelectorAll('[data-progression-navigation-guard="true"]').forEach(button => {
      button.disabled = false;
      button.removeAttribute('aria-disabled');
      button.removeAttribute('data-progression-navigation-guard');
    });
  }, delay);
  return markup;
}
function renderProgressionTabContent() {
  const host = $('#progression-tab-panel');
  if (!host) return;
  const grid = host.querySelector('.progression-trophy-grid, .progression-title-list');
  const gridScroll = grid ? grid.scrollTop : 0;
  host.outerHTML = progressionTabContent();
  if (gridScroll) { const next = document.querySelector('.progression-trophy-grid, .progression-title-list'); if (next) next.scrollTop = gridScroll; }
}
function renderProgressionRewardResults() {
  const results = $('#progression-reward-results'), summary = $('.progression-summary-panel');
  if (results) results.innerHTML = progressionRewardListMarkup();
  if (summary) summary.outerHTML = progressionRewardSummaryMarkup();
}

async function claimProgressionReward(entryId) {
  const entry = state.entries.find(item => item.id === entryId);
  const bucket = entry && progressionRewardBucket(entry), baseXp = entry && progressionRewardAmount(entry);
  if (!entry || entry.status !== 'Completed' || !bucket) return;
  const ledger = progressionLedger(), id = `completion:${entry.id}`;
  if (ledger.completionClaims.some(claim => claim.id === id)) { toast('This completion reward has already been claimed.'); return; }
  const reversal = ledger.completionReversals.find(item => item.id === id);
  const claimedAt = new Date(Math.max(Date.now(), reversal ? Date.parse(reversal.reversedAt) + 1 : 0)).toISOString();
  const next = structuredClone(state);
  const xp = ledger.divinePotential ? baseXp * 2.5 : baseXp;
  next.progression = { ...ledger, completionClaims: [...ledger.completionClaims, { id, entryId: entry.id, category: entry.category, title: entry.title, xp, claimedAt }] };
  await commit(next, 'Completion reward claimed.');
  await syncAgeMilestoneTitleUnlocks();
}

async function equipProgressionTitle(titleId) {
  const summary = progressionSummary(), ledger = progressionLedger();
  const title = progressionAllTitles().find(item => item.id === titleId);
  if (!title || !progressionTitleUnlocked(title, summary, ledger)) { toast('That Title is not unlocked yet.'); return; }
  const next = structuredClone(state);
  next.progression = { ...ledger, equippedTitleId: titleId };
  await commit(next, 'Title equipped.');
}

function progressionTabClickHandler(event) {
  const adventureClaim = event.target.closest('[data-adventure-claim]');
  if (adventureClaim) { adventureClaim.disabled = true; claimAdventure(adventureClaim.dataset.adventureClaim).catch(error => { adventureClaim.disabled = false; toast('The adventure reward could not be claimed: ' + error.message); }); return; }
  const rewardFilter = event.target.closest('[data-progression-reward-filter]');
  if (rewardFilter) { progressionRewardFilter = rewardFilter.dataset.progressionRewardFilter; renderProgressionTabContent(); return; }
  const trophyFilter = event.target.closest('[data-progression-trophy-filter]');
  if (trophyFilter) { progressionTrophyFilter = trophyFilter.dataset.progressionTrophyFilter; renderProgressionTabContent(); return; }
  const titleFilter = event.target.closest('[data-progression-title-filter]');
  if (titleFilter) { progressionTitleFilter = titleFilter.dataset.progressionTitleFilter; renderProgressionTabContent(); return; }
  const trophyClaimAll = event.target.closest('[data-progression-trophy-claim-all]');
  if (trophyClaimAll) {
    const ledger = progressionLedger();
    const unclaimed = trophyWithStatus(ledger).filter(t => t.status === 'unclaimed' && t.revealed);
    const total = unclaimed.reduce((sum, t) => sum + trophyClaimXP(t, ledger), 0);
    const dpWarning = unclaimed.some(t => t.id === DIVINE_POTENTIAL_ID)
      ? '\n\nWarning: Divine Potential is in this batch. Claiming it now activates the 2.5x multiplier, but trophies claimed in the same batch will NOT be multiplied. Claim Divine Potential alone first if you want the backlog multiplied.'
      : (!ledger.divinePotential ? '\n\nNote: Divine Potential is not active, so these claims earn base XP. Unclaimed rewards claimed after Divine Potential activation earn 2.5x.' : '');
    if (!window.confirm(`Claim ${unclaimed.length} trophies for +${formatProgressionXP(total)} XP?${dpWarning}`)) return;
    trophyClaimAll.disabled = true;
    claimTrophies(unclaimed.map(t => t.id)).catch(error => { trophyClaimAll.disabled = false; toast('Trophies could not be claimed: ' + error.message); });
    return;
  }
  const trophyClaim = event.target.closest('[data-progression-trophy-claim]');
  if (trophyClaim) { trophyClaim.disabled = true; claimTrophies([trophyClaim.dataset.progressionTrophyClaim]).catch(error => { trophyClaim.disabled = false; toast('The trophy could not be claimed: ' + error.message); }); return; }
  const trophy = event.target.closest('[data-progression-trophy]');
  if (trophy) { progressionSelectedTrophyId = trophy.dataset.progressionTrophy; renderProgressionTabContent(); return; }
  const claim = event.target.closest('[data-progression-claim]');
  if (claim) { if (Date.now() < progressionClaimsEnableAt) { event.preventDefault(); event.stopImmediatePropagation(); return; } claim.disabled = true; claimProgressionReward(claim.dataset.progressionClaim).catch(error => { claim.disabled = false; toast('The reward could not be claimed: ' + error.message); }); return; }
  const titleRow = event.target.closest('[data-progression-title]');
  if (titleRow) { progressionSelectedTitleId = titleRow.dataset.progressionTitle; renderProgressionTabContent(); return; }
  const equip = event.target.closest('[data-progression-equip]');
  if (equip) { equip.disabled = true; equipProgressionTitle(equip.dataset.progressionEquip).catch(error => { equip.disabled = false; toast('The Title could not be equipped: ' + error.message); }); }
}
function progressionInputHandler(event) {
  if (event.target.id === 'progression-reward-search') { progressionRewardSearch = event.target.value; renderProgressionRewardResults(); }
}
function progressionChangeHandler(event) {
  if (event.target.id === 'progression-reward-sort') { progressionRewardSort = event.target.value; renderProgressionRewardResults(); }
}
document.addEventListener('click', progressionTabClickHandler);
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const titleRow = event.target.closest && event.target.closest('[data-progression-title]');
  if (!titleRow) return;
  event.preventDefault();
  progressionSelectedTitleId = titleRow.dataset.progressionTitle;
  renderProgressionTabContent();
});
document.addEventListener('click', progressionRarityPickerClickHandler);
document.addEventListener('input', progressionInputHandler);
document.addEventListener('change', progressionChangeHandler);
