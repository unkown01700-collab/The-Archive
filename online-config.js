/* Destroyer's Domain online (Supabase) configuration.
   The publishable/anon key is public by design; row-level security protects data.
   Online mode is opt-in so the PC shared server keeps working unchanged:
   enable via Settings > Data & Backups > Online mode, or open the app with ?online=1
   (disable with ?online=0). On GitHub Pages it enables automatically. */
(() => {
  'use strict';
  const flagKey = 'destroyers-archive-online-mode';
  let flag = null;
  try {
    const param = new URLSearchParams(location.search).get('online');
    if (param === '1') localStorage.setItem(flagKey, '1');
    if (param === '0') localStorage.setItem(flagKey, '0');
    flag = localStorage.getItem(flagKey);
  } catch {}
  const onGitHubPages = /(^|\.)github\.io$/i.test(location.hostname);
  const enabled = flag === '1' || (flag === null && onGitHubPages);
  window.ARCHIVE_ONLINE_CONFIG = Object.freeze({
    enabled,
    onlineEdition: enabled,
    supabaseUrl: 'https://ovnzxsfktefdlwufeayc.supabase.co',
    anonKey: 'sb_publishable_oRjaSQyr5cWbjxTPRGZ4zg_wL80bpUg',
    vapidPublicKey: 'BEwr_I_GudBsG4BUtVlawUKxODNsfW7-ICaPooSMiyZlweGuikxNBOwpduQ1R8gEiDFXOqI5DCwwS7rjZUcXW8I'
  });
})();
