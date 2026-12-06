// Supabase layer for Our Daily Bread: real login (Supabase Auth), roles (profiles table),
// per-key data sync with realtime updates. If supabase-config.js is blank the app runs
// exactly as before on localStorage only.
(function () {
  'use strict';
  var URL_ = window.SUPABASE_URL, KEY = window.SUPABASE_ANON_KEY;
  if (!URL_ || !KEY || !window.supabase) { console.info('[sync] Supabase not configured; local-only mode.'); return; }
  var sb = window.supabase.createClient(URL_, KEY, { auth: { flowType: 'pkce', detectSessionInUrl: true } });
  // Coming back from Google: the URL carries ?code=... (or an error)
  var qs = new URLSearchParams(location.search + '&' + location.hash.replace(/^#/, ''));
  var returning = qs.has('code'), oauthErr = qs.get('error_description');
  function cleanUrl() { try { history.replaceState(null, '', location.pathname); } catch (e) {} }
  var hasSaved = false;
  try { for (var i = 0; i < localStorage.length; i++) { if (/^sb-.*-auth-token$/.test(localStorage.key(i))) hasSaved = true; } } catch (e) {}
  if (hasSaved || returning) {
    var st = document.createElement('style'); st.id = 'chk-style';
    st.textContent = 'html.chk #wel{display:none!important}';
    document.head.appendChild(st); document.documentElement.classList.add('chk');
    setTimeout(function () { document.documentElement.classList.remove('chk'); }, 8000);
  }
  function doneChecking() { document.documentElement.classList.remove('chk'); }

  // Personal data: one private row per signed-in user. Shared data: one row for everybody.
  // Move a key between the two lists if you want different behaviour.
  var PERSONAL = { stu: {}, notes: [], pr: [], seenN: [], sampleD: [], mcRead: {}, users: [] };
  var SHARED = { att: [], community: [], announcements: [], ev: [], give: '', med: [], sc: [], kid: {}, kat: {},
                 plan: null, planImg: null, planSeed: null, upSongs: null, sgLinks: null };

  // Attendance and meditation are stored one row per month ("att:2026-12", "med:2026-12") so the app
  // only downloads recent months. Older months are fetched when someone opens them.
  var MONTHLY = { att: 4, med: 3 };                 // how many recent months load at start
  var loadedM = { att: {}, med: {} }, knownM = { att: null, med: null }, loadingM = {}, failedM = {};
  var z2 = function (n) { return (n < 10 ? '0' : '') + n; };
  function monthOf(e) { return (e && typeof e.date === 'string' && /^\d{4}-\d{2}/.test(e.date)) ? e.date.slice(0, 7) : null; }
  function ymNow() { try { return ph().date.slice(0, 7); } catch (e) { return new Date().toISOString().slice(0, 7); } }
  function addM(ym, k) { var d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + k, 1)); return d.getUTCFullYear() + '-' + z2(d.getUTCMonth() + 1); }
  function recentMonths(t) { var c = ymNow(), a = []; for (var i = 0; i < MONTHLY[t]; i++) a.push(addM(c, -i)); return a; }
  function monthEntries(t, ym) { return (DB[t] || []).filter(function (e) { return monthOf(e) === ym; }); }
  function setMonth(t, ym, arr) { DB[t] = (DB[t] || []).filter(function (e) { return monthOf(e) !== ym; }).concat(arr); }
  function entryKey(t, e) { return t === 'att' ? [e.name, e.sid, e.date].join('|') : JSON.stringify(e); }
  function mergeMonth(t, ym, remote) {   // new month opened on this phone before others' entries arrived: keep both
    var local = monthEntries(t, ym), have = {};
    local.forEach(function (e) { have[entryKey(t, e)] = 1; });
    setMonth(t, ym, (Array.isArray(remote) ? remote : []).filter(function (e) { return e && !have[entryKey(t, e)]; }).concat(local));
  }

  var me = null, ready = false, snap = {}, psnap = '', timer = null, chan = null, hb = null;
  var origSave = window.save, origSignout = window.signout;
  var clone = function (x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); };
  var allKeys = function () { return Object.keys(PERSONAL).concat(Object.keys(SHARED)); };

  function resetLocal() {
    loadedM = { att: {}, med: {} }; knownM = { att: null, med: null }; loadingM = {}; failedM = {};
    allKeys().forEach(function (k) {
      var d = k in PERSONAL ? PERSONAL[k] : SHARED[k];
      if (d === null) delete DB[k]; else DB[k] = clone(d);
    });
    DB.accounts = [];
    try { origSave(); } catch (e) {}
  }

  function toAccount(p) {
    return { id: p.id, name: p.name || '', email: p.email || '', role: p.role, requested: p.requested || undefined,
             bio: p.bio || '', avatarData: p.avatar || '', onboarded: p.onboarded !== false, created: p.created_at, lastSeen: Number(p.last_seen) || 0 };
  }

  async function loadProfiles() {
    var r = await sb.from('profiles').select('*');
    if (r.error) { console.error('[sync] profiles', r.error.message); return false; }
    DB.accounts = r.data.map(toAccount);
    var mine = me && DB.accounts.find(function (a) { return a.id === me.id; });
    if (mine) { activeAccount = mine; who = mine.name; role = mine.role; }
    return true;
  }

  function applyRow(row) {
    var k = row.key, mm = /^(att|med):(\d{4}-\d{2})$/.exec(k || '');
    if (mm) {
      if (row.owner_id !== null) return;
      var t = mm[1], ym = mm[2];
      if (!loadedM[t][ym]) {
        if (ym !== ymNow()) return;                  // an old month nobody opened here: ignore, fetched fresh when needed
        loadedM[t][ym] = true; mergeMonth(t, ym, row.value);
      } else setMonth(t, ym, Array.isArray(row.value) ? row.value : []);
      snap[k] = JSON.stringify(monthEntries(t, ym));
      if (window.odbFix) window.odbFix();
      return;
    }
    if (MONTHLY[k]) return;                          // the old single big list is no longer used
    if ((row.owner_id === null && k in SHARED) || (me && row.owner_id === me.id && k in PERSONAL)) {
      DB[k] = clone(row.value);
      snap[k] = JSON.stringify(DB[k]);
      if (window.odbFix) window.odbFix();   // drop damaged records so one bad row can't break a screen
    }
  }

  async function loadRecent(t) {
    var months = recentMonths(t), keys = months.map(function (m) { return t + ':' + m; });
    var r = await sb.from('app_data').select('key,value,owner_id').in('key', keys).is('owner_id', null);
    if (r.error) { console.error('[sync] ' + t, r.error.message); return; }
    months.forEach(function (m) { loadedM[t][m] = true; setMonth(t, m, []); });
    r.data.forEach(applyRow);
    months.forEach(function (m) { var k = t + ':' + m; if (snap[k] === undefined) { var a = monthEntries(t, m); if (a.length === 0) delete snap[k]; } });
    // First run after this update: the old single list is split into months automatically (once).
    var migrated = false;
    var any = await sb.from('app_data').select('key', { count: 'exact', head: true }).like('key', t + ':%');
    if (!any.error && !any.count) {
      var lg = await sb.from('app_data').select('value').eq('key', t).is('owner_id', null).maybeSingle();
      if (lg && lg.data && Array.isArray(lg.data.value) && lg.data.value.length) {
        DB[t] = lg.data.value.filter(function (e) { return monthOf(e); });
        DB[t].forEach(function (e) { loadedM[t][monthOf(e)] = true; });
        DB[t].forEach(function (e) { delete snap[t + ':' + monthOf(e)]; });
        window.__odbMigrate = true; migrated = true;
      }
    }
    // keep the phone's saved copy small: drop months that were only cached from an earlier visit
    if (!migrated) DB[t] = (DB[t] || []).filter(function (e) { var m = monthOf(e); return m && loadedM[t][m]; });
  }

  async function loadData() {
    snap = {};
    var r = await sb.from('app_data').select('key,value,owner_id').not('key', 'like', 'att:%').not('key', 'like', 'med:%').not('key', 'in', '(att,med)');
    if (r.error) { console.error('[sync] data', r.error.message); }
    else r.data.forEach(applyRow);
    await loadRecent('att'); await loadRecent('med');
    allKeys().forEach(function (k) { if (!MONTHLY[k] && DB[k] !== undefined) snap[k] = JSON.stringify(DB[k]); });
    ['att', 'med'].forEach(function (t) { Object.keys(loadedM[t]).forEach(function (m) { var k = t + ':' + m, a = monthEntries(t, m); if (!window.__odbMigrate && (a.length || snap[k] !== undefined)) snap[k] = JSON.stringify(a); }); });
    var a = activeAccount;
    psnap = a ? JSON.stringify([a.name, a.bio || '', a.avatarData || '']) : '';
    try { origSave(); } catch (e) {}
  }

  function flush() {
    if (!ready || !me) return;
    var now = new Date().toISOString(), rows = [];
    var cm = ymNow();
    ['att', 'med'].forEach(function (t) {
      if (!loadedM[t][cm]) loadedM[t][cm] = true;      // a new month began while the app was open
      Object.keys(loadedM[t]).forEach(function (m) {
        var key = t + ':' + m, arr = monthEntries(t, m), j = JSON.stringify(arr);
        if (j === snap[key]) return;
        if (snap[key] === undefined && !arr.length) return;
        snap[key] = j;
        rows.push({ id: key, key: key, owner_id: null, value: arr, updated_by: me.id, updated_at: now });
      });
    });
    window.__odbMigrate = false;
    allKeys().forEach(function (k) {
      if (MONTHLY[k] || DB[k] === undefined) return;
      var j = JSON.stringify(DB[k]);
      if (j === snap[k]) return;
      snap[k] = j;
      var personal = k in PERSONAL;
      rows.push({ id: personal ? k + ':' + me.id : k, key: k, owner_id: personal ? me.id : null,
                  value: JSON.parse(j), updated_by: me.id, updated_at: now });
    });
    if (rows.length) sb.from('app_data').upsert(rows).then(function (r) {
      if (r.error) { console.error('[sync] save failed', r.error.message); rows.forEach(function (x) { delete snap[x.key]; }); }
    });
    var a = activeAccount;
    if (a) {
      var p = JSON.stringify([a.name, a.bio || '', a.avatarData || '']);
      if (p !== psnap) {
        psnap = p;
        sb.from('profiles').update({ name: a.name, bio: a.bio || '', avatar: a.avatarData || '' }).eq('id', me.id)
          .then(function (r) { if (r.error) { console.error('[sync] profile', r.error.message); psnap = ''; } });
      }
    }
  }
  window.odbEnsureMonths = async function (t, months) {
    if (!sb || !me || !MONTHLY[t]) return false;
    var need = (months || []).filter(function (m, i, a) { return m && /^\d{4}-\d{2}$/.test(m) && a.indexOf(m) === i && !loadedM[t][m] && !loadingM[t + m] && !(failedM[t + m] && Date.now() - failedM[t + m] < 15000); });
    if (!need.length) return false;
    need.forEach(function (m) { loadingM[t + m] = 1; });
    try {
      var r = await sb.from('app_data').select('key,value,owner_id').in('key', need.map(function (m) { return t + ':' + m; })).is('owner_id', null);
      if (r.error) { need.forEach(function (m) { failedM[t + m] = Date.now(); }); return false; }
      need.forEach(function (m) { loadedM[t][m] = true; setMonth(t, m, []); });
      r.data.forEach(applyRow);
      try { origSave(); } catch (e) {}
      return true;
    } catch (e) { need.forEach(function (m) { failedM[t + m] = Date.now(); }); return false; }
    finally { need.forEach(function (m) { delete loadingM[t + m]; }); }
  };
  window.odbKnownMonths = async function (t) {      // every month that exists on the server, newest first
    if (knownM[t]) return knownM[t];
    var r = await sb.from('app_data').select('key').like('key', t + ':%').is('owner_id', null);
    if (r.error) return Object.keys(loadedM[t]).sort().reverse();
    knownM[t] = r.data.map(function (x) { return x.key.slice(t.length + 1); }).sort().reverse();
    return knownM[t];
  };
  window.odbLoadOlder = async function (t, n) {
    var all = await window.odbKnownMonths(t), older = all.filter(function (m) { return !loadedM[t][m]; }).slice(0, n || 3);
    if (older.length) await window.odbEnsureMonths(t, older);
    return all.filter(function (m) { return !loadedM[t][m]; }).length;
  };
  function needMonths() {
    try {
      var p = ph(), ms = [], g;
      if (tab === 'att') { g = monthGrid(p, ao); ms.push(g.yr + '-' + z2(g.mo + 1)); if (typeof ad === 'string' && ad) ms.push(ad.slice(0, 7)); }
      if (document.getElementById('hv')) [hm, hm - 1].forEach(function (o) { var q = monthGrid(p, o); ms.push(q.yr + '-' + z2(q.mo + 1)); });
      if (ms.length) window.odbEnsureMonths('att', ms).then(function (ch) { if (ch) softRender(); });
    } catch (e) {}
  }
  var olderShown = false;
  function olderButton() {
    try {
      if (tab !== 'med' || !me || !knownM.med && olderShown) return;
      var go = function (all) {
        var left = all.filter(function (m) { return !loadedM.med[m]; }).length, host = document.querySelector('#v .mx');
        if (!host || tab !== 'med') return;
        var old = host.querySelector('.odb-older'); if (old) old.remove();
        if (left > 0) host.insertAdjacentHTML('beforeend', '<button class="mt-link odb-older" onclick="odbMoreMed(this)">Load older entries (' + left + ' month' + (left > 1 ? 's' : '') + ' more)</button>');
      };
      if (knownM.med) go(knownM.med); else { olderShown = true; window.odbKnownMonths('med').then(go).then(function () { olderShown = false; }); }
    } catch (e) {}
  }
  window.odbMoreMed = function (btn) { if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; } window.odbLoadOlder('med', 3).then(function () { softRender(); }); };
  function push() { if (!ready) return; clearTimeout(timer); timer = setTimeout(flush, 700); }
  window.save = function () { origSave.apply(this, arguments); push(); };

  function softRender() {
    var el = document.activeElement;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return; // don't wipe what someone is typing
    try { render(); } catch (e) {}
  }

  function subscribe() {
    chan = sb.channel('cm-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_data' }, function (p) {
        var row = p.new;
        if (!row || !row.key || row.updated_by === me.id) return;
        applyRow(row); softRender();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, function (p) {
        var n = p.new, o = p.old, changed = false;
        if (p.eventType === 'DELETE') {
          var before = DB.accounts.length;
          DB.accounts = DB.accounts.filter(function (a) { return a.id !== (o && o.id); });
          changed = DB.accounts.length !== before;
        } else if (n && n.id) {
          var ex = DB.accounts.find(function (a) { return a.id === n.id; }), m = toAccount(n);
          if (!ex) { DB.accounts.push(m); changed = true; }
          else {
            changed = ex.role !== m.role || ex.requested !== m.requested || ex.name !== m.name;
            if (n.id === me.id) { m.name = ex.name; m.bio = ex.bio; m.avatarData = ex.avatarData; } // keep my unsaved edits
            Object.assign(ex, m);
            if (n.id === me.id) role = ex.role;
          }
        }
        if (changed) softRender();
      }).subscribe();
    hb = setInterval(function () {
      if (me) sb.from('profiles').update({ last_seen: Date.now() }).eq('id', me.id).then(function () {});
    }, 30000);
    sb.from('profiles').update({ last_seen: Date.now() }).eq('id', me.id).then(function () {});
  }

  async function enterApp(session) {
    me = session.user;
    resetLocal();
    if (!(await loadProfiles())) { showErr('No internet connection. Please check your connection and try again.'); return true; }
    var mine = DB.accounts.find(function (a) { return a.id === me.id; });
    if (!mine) { await sb.auth.signOut(); me = null; resetLocal(); return false; }
    if (!mine.onboarded) { showSetup(mine); return true; }
    await finishEnter();
    return true;
  }

  // First sign-in: ask for name and role before entering the app
  function showSetup(mine) {
    var md = me.user_metadata || {};
    var n = document.getElementById('setupName'); if (n) n.value = mine.name || md.full_name || md.name || '';
    var e = document.getElementById('setupEmail'); if (e) e.textContent = 'Signed in as ' + (me.email || '');
    var w = document.getElementById('wel'); if (w) w.classList.remove('hide');
    welStep('setup');
  }
  window.finishSetup = async function () {
    if (!me) return;
    var name = (document.getElementById('setupName').value || '').trim();
    var pick = document.querySelector('input[name="setupRole"]:checked');
    var choice = pick ? pick.value : 'Youth';
    var err = document.getElementById('setupErr'), btn = document.getElementById('setupBtn');
    var fail = function (m) { err.textContent = m; err.classList.remove('hide'); btn.disabled = false; };
    err.classList.add('hide');
    if (!name) return fail('Enter your name.');
    btn.disabled = true;
    var upd = { name: name, onboarded: true,
                role: ['Youth', 'Missionary', 'Evangelist'].indexOf(choice) >= 0 ? choice : 'Youth',
                requested: null };
    var r = await sb.from('profiles').update(upd).eq('id', me.id);
    if (r.error) return fail(r.error.message);
    var mine = DB.accounts.find(function (a) { return a.id === me.id; });
    if (mine) { mine.name = name; mine.role = upd.role; mine.requested = upd.requested || undefined; mine.onboarded = true;
                activeAccount = mine; who = name; role = mine.role; }
    btn.disabled = false;
    await finishEnter();
    if (window.maybeStartTour) maybeStartTour();   // new member: show the guided tour
  };

  async function finishEnter() {
    await loadData();
    ready = true;
    if (window.__odbMigrate) push();              // first run after the update: store the old list as months
    try { localStorage.setItem('odb_uid', me.id); } catch (e) {}
    var w = document.getElementById('wel'); if (w) w.classList.add('hide');
    render(); refreshHeaderProfile(); subscribe(); armBack();
  }

  // ---- Phone back button: stay inside the app ----
  // Back closes an open panel, then returns to the previous section, then to Home.
  // On Home it never goes back to the Google sign-in pages.
  var backArmed = false, tabStack = [], lastTab = null, goingBack = false, exitAt = 0;
  try { if (returning) sessionStorage.setItem('odb_oauth', '1'); } catch (e) {}
  var origRender = window.render;
  window.render = function () {
    try {
      if (!goingBack && lastTab !== null && tab !== lastTab) { tabStack.push(lastTab); if (tabStack.length > 30) tabStack.shift(); }
      lastTab = tab;
      if (me) localStorage.setItem('odb_tab', tab);
    } catch (e) {}
    var out = origRender.apply(this, arguments);
    if (ready) { needMonths(); olderButton(); }
    return out;
  };
  var scrollT = 0;
  window.addEventListener('scroll', function () {
    clearTimeout(scrollT);
    scrollT = setTimeout(function () { try { if (me) localStorage.setItem('odb_scroll', JSON.stringify({ t: tab, y: Math.round(window.scrollY) })); } catch (e) {} }, 250);
  }, { passive: true });
  function restoreSpot() {
    try {
      var st = localStorage.getItem('odb_tab');
      if (st && ['home', 'sched', 'att', 'med', 'songs'].indexOf(st) >= 0 && st !== tab) { tab = st; nav(); }
    } catch (e) {}
  }
  function restoreScroll() {
    try {
      var sc = JSON.parse(localStorage.getItem('odb_scroll') || 'null');
      if (sc && sc.t === tab && sc.y > 0) { setTimeout(function () { window.scrollTo(0, sc.y); }, 120); }
    } catch (e) {}
  }
  function toast(msg) {
    var t = document.getElementById('odbToast');
    if (!t) { t = document.createElement('div'); t.id = 'odbToast'; t.setAttribute('role', 'status');
      t.style.cssText = 'position:fixed;left:50%;bottom:calc(96px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);background:#1d1d1b;color:#fff;padding:10px 16px;border-radius:999px;font-size:14px;z-index:99999;transition:opacity .3s';
      document.body.appendChild(t); }
    t.textContent = msg; t.style.opacity = '1';
    clearTimeout(t._h); t._h = setTimeout(function () { t.style.opacity = '0'; }, 1800);
  }
  function armBack() {
    if (backArmed) return; backArmed = true;
    try { lastTab = tab; history.pushState({ odb: 1 }, ''); } catch (e) {}
  }
  window.addEventListener('popstate', function () {
    if (!backArmed || !me) return;
    var stay = function () { try { history.pushState({ odb: 1 }, ''); } catch (e) {} };
    if (document.getElementById('tour')) { if (window.endTour) endTour(); return stay(); }
    var sh = document.getElementById('sh');
    if (sh) { sh.remove(); return stay(); }
    // full-screen panels (meditation writing, Harvest Table, plans, templates...): close the top one
    var ovs = document.querySelectorAll('body > .paper, body > .ov, #pp, #hv, #pl');
    if (ovs.length) { ovs[ovs.length - 1].remove(); try { render(); } catch (e) {} return stay(); }
    var po = document.getElementById('profileOverlay');
    if (po && po.classList.contains('show')) { po.classList.remove('show'); return stay(); }
    var nb = document.querySelector('.np-back');   // notifications pop-over: its backdrop closes it
    if (nb) { nb.click(); return stay(); }
    if (tab !== 'home') {
      goingBack = true;
      try { tab = tabStack.pop() || 'home'; lastTab = tab; nav(); render(); scrollTo(0, 0); } finally { goingBack = false; }
      return stay();
    }
    var fromLogin = false; try { fromLogin = sessionStorage.getItem('odb_oauth') === '1'; } catch (e) {}
    if (fromLogin) return stay();                       // never fall back into Google sign-in
    if (Date.now() - exitAt < 2000) { backArmed = false; history.back(); return; }
    exitAt = Date.now(); toast('Press back again to exit'); stay();
  });

  // Already signed in on this phone: open Home at once from the saved copy, then refresh in the background
  function savedUser() {
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (/^sb-.*-auth-token$/.test(k)) { var t = JSON.parse(localStorage.getItem(k)); return t && (t.user || (t.currentSession && t.currentSession.user)); }
      }
    } catch (e) {}
    return null;
  }
  function tryFastOpen() {
    try {
      var u = savedUser();
      if (!u || localStorage.getItem('odb_uid') !== u.id) return false;
      var mine = (DB.accounts || []).find(function (a) { return a.id === u.id; });
      if (!mine || !mine.onboarded) return false;
      me = u; activeAccount = mine; who = mine.name; role = mine.role;
      restoreSpot();                                   // come back to the same section after a reload
      var w = document.getElementById('wel'); if (w) w.classList.add('hide');
      doneChecking(); render(); refreshHeaderProfile(); armBack(); restoreScroll();
      if (!navigator.onLine) toast('You are offline. Showing your saved data.');
      return true;
    } catch (e) { return false; }
  }
  async function refreshInBackground(session) {
    me = session.user;
    if (!(await loadProfiles())) return;           // offline: keep showing the saved copy
    var mine = DB.accounts.find(function (a) { return a.id === me.id; });
    if (!mine) { window.signout(); showErr('This account was removed by the Host. Please contact the Host.'); return; }
    await finishEnter();
  }

  window.signin = async function () {
    var email = ($('#lu').value || '').trim().toLowerCase(), pw = $('#lp').value || '';
    if (email === 'host' && window.HOST_LOGIN_EMAIL) email = window.HOST_LOGIN_EMAIL.toLowerCase();
    loginClear();
    if (!email || !pw) { loginErr(!email ? 'lu' : 'lp', !email ? 'Enter your email or Host username.' : 'Enter your password.'); return; }
    var r = await sb.auth.signInWithPassword({ email: email, password: pw });
    if (r.error) { loginErr('lp', /invalid login/i.test(r.error.message) ? 'Incorrect email or password.' : r.error.message); return; }
    if (!(await enterApp(r.data.session))) loginErr('lu', 'This account no longer has access. Please contact the Host.');
  };

  window.signInGoogle = async function () {
    loginClear();
    var b = document.getElementById('gbtn'); if (b) b.disabled = true;
    var r = await sb.auth.signInWithOAuth({ provider: 'google',
      options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' }, skipBrowserRedirect: true } });
    if (!r.error && r.data && r.data.url) { location.replace(r.data.url); return; }  // replace: keeps the app page out of history
    if (r.error) { if (b) b.disabled = false; loginErr('lu', 'Google sign-in failed: ' + r.error.message); }
  };

  window.signup = async function () {
    var n = ($('#sn').value || '').trim(), email = ($('#se').value || '').trim().toLowerCase(),
        pw = $('#sp').value || '', pw2 = $('#sp2').value || '', r = $('#sr').value;
    if (!n || !email || !pw) { alert('Please complete your name, email and password.'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { alert('Enter a valid email address.'); return; }
    if (pw.length < 8) { alert('Use a password with at least 8 characters.'); return; }
    if (pw !== pw2) { alert('The passwords do not match.'); return; }
    var res = await sb.auth.signUp({ email: email, password: pw,
      options: { data: { name: n, requested: r === 'Evangelist' ? 'Evangelist' : '' } } });
    if (res.error) { alert(res.error.message); return; }
    if (res.data.session) { await enterApp(res.data.session); }
    else { alert('Account created. Check your email to confirm it, then sign in.'); welStep('sg'); }
  };

  window.signout = function () {
    ready = false; clearInterval(hb); clearTimeout(timer);
    if (chan) { sb.removeChannel(chan); chan = null; }
    me = null; sb.auth.signOut(); resetLocal();
    try { localStorage.removeItem('odb_uid'); } catch (e) {}
    origSignout.apply(this, arguments);
  };

  window.changeLocalPassword = function () {
    var p = $('#newpw').value;
    if (p.length < 8) return alert('Use at least 8 characters.');
    sb.auth.updateUser({ password: p }).then(function (r) {
      if (r.error) return alert(r.error.message);
      alert('Password updated.'); profileSection('security');
    });
  };

  window.hostRole = async function (id, r) {
    var t = DB.accounts.find(function (y) { return y.id === id; });
    if (r === 'Host') return alert('There is only one Host account.');
    if (t && t.role === 'Host' && r !== 'Host') {
      if (me && id === me.id) return alert('You cannot remove your own Host access.');
      if (!confirm('Remove Host access from ' + t.name + '? They become a Youth member.')) return;
    }
    var x = await sb.from('profiles').update({ role: r, requested: null }).eq('id', id);
    if (x.error) return alert(x.error.message);
    var a = DB.accounts.find(function (y) { return y.id === id; });
    if (a) { a.role = r; a.requested = undefined; }
    communityView();
  };
  window.hostRemove = async function (id) {
    var a = DB.accounts.find(function (y) { return y.id === id; });
    if (!a || !confirm('Remove ' + a.name + '? They will lose access and can\'t sign in again unless you allow them under "Removed accounts".')) return;
    var x = await sb.rpc('admin_delete_user', { uid: id });
    if (x.error) return alert(x.error.message);
    DB.accounts = DB.accounts.filter(function (y) { return y.id !== id; });
    communityView();
    try { save(); } catch (e) {}
  };

  function showErr(msg) {
    try { welStep('sg'); loginErr('lu', msg); } catch (e) { alert(msg); }
  }
  // Host: accounts removed from the app (they can't sign in again until restored)
  window.loadBlocked = async function () {
    var el = document.getElementById('blockedSec'); if (!el || role !== 'Host') return;
    var r = await sb.from('blocked_emails').select('email,name,blocked_at').order('blocked_at', { ascending: false });
    if (r.error) { el.innerHTML = ''; return; }
    var esc = function (x) { return String(x || '').replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
    el.innerHTML = '<div class="community-block-head"><h3>Host: removed accounts</h3><span class="tag">' + r.data.length + '</span></div>' +
      (r.data.map(function (b) {
        return '<div style="display:flex;align-items:center;gap:8px;padding:8px 0"><div style="flex:1"><b>' + esc(b.name || b.email) + '</b><div class="mu">' + esc(b.email) + '</div></div>' +
          '<button onclick="hostRestore(\'' + esc(b.email).replace(/'/g, '') + '\')">Allow again</button></div>';
      }).join('') || '<div class="mu">No removed accounts.</div>');
  };
  window.hostRestore = async function (email) {
    if (!confirm('Allow ' + email + ' to sign in again?')) return;
    var x = await sb.rpc('admin_unblock', { e: email });
    if (x.error) return alert(x.error.message);
    loadBlocked();
  };

  function waitForNetwork() {
    var again = function () {
      window.removeEventListener('online', again);
      sb.auth.getSession().then(function (r) { if (r.data && r.data.session) refreshInBackground(r.data.session); });
    };
    window.addEventListener('online', again);
  }
  window.addEventListener('offline', function () { if (me) toast('You are offline. Showing your saved data.'); });
  window.addEventListener('online', function () { if (me) toast('Back online.'); });
  var fast = (hasSaved && !returning) ? tryFastOpen() : false;
  sb.auth.getSession().then(function (r) {
    if (returning || oauthErr) cleanUrl();
    if (oauthErr && /database error/i.test(oauthErr)) oauthErr = 'This Google account was removed by the Host. Please contact the Host.';
    else if (oauthErr) oauthErr = 'Google sign-in failed: ' + oauthErr;
    if (r.data && r.data.session && fast) { refreshInBackground(r.data.session); return; }
    if (fast) {
      var netProblem = !navigator.onLine || (r.error && /fetch|network|failed|timeout|offline/i.test(String(r.error.message || r.error)));
      if (netProblem) { waitForNetwork(); return; }   // stay on the saved copy; refresh when the internet returns
      window.signout(); return;
    }
    if (r.data && r.data.session) {
      enterApp(r.data.session).then(function (ok) {
        doneChecking();
        if (ok === false) showErr('This account no longer has access. Please contact the Host.');
      }, doneChecking);
    } else {
      doneChecking();
      if (oauthErr) showErr(oauthErr);
      else if (returning) showErr('Google sign-in did not finish. Please try again.');
    }
  }, doneChecking);
})();
