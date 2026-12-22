// Life Dashboard: single-page UI. No framework, no build step.
import { parseCapture } from './parse.js';
import { parseVcards, birthdayEventPerson } from './vcard.js';
import { medDueOn, describeSchedule, nextDue, WEEKDAY_NAMES, slotsOn, allTimes, fmtSlot, ORDINAL } from './meds.js';
import { homeDue, daysToMonthEnd, FREQS as HOME_FREQS, TYPES as HOME_TYPES, monthsFor, minutesOf, TAKES } from './home.js';
import * as RW from './rewards.js';
import * as TK from './tasks.js';

(() => {
  'use strict';

  const AREAS = { hoa: 'HOA', travel: 'Travel', work: 'Work' }; // no Home or People: those are their own lists
  const NAGS = { none: 'No reminder', once: 'Remind once', daily: 'Daily till done', hourly: 'Hourly till done', '15m': 'Every 15 min till done' };
  const NAG_SHORT = { daily: 'daily', hourly: 'hourly', weekly: 'weekly' };
  const CHECKINS = { '': 'Not tracked', 14: 'Every 2 weeks', 30: 'Every month', 60: 'Every 2 months', 90: 'Every 3 months', 180: 'Every 6 months', 365: 'Once a year' };
  const DAY = 86400000;

  const app = document.getElementById('app');
  const dock = document.getElementById('dock');
  const nav = document.getElementById('nav');
  const capForm = document.getElementById('capture');
  const capInput = document.getElementById('cap');
  const parsedEl = document.getElementById('parsed');
  const sheet = document.getElementById('sheet');
  const toastEl = document.getElementById('toast');

  let token = '';
  try { token = localStorage.getItem('life_token') || ''; } catch (_) { /* storage blocked */ }
  let data = { items: [], people: [], events: [], trips: [], documents: [], tasks: [], task_log: [], gifts: [], person_dates: [], meds: [], med_logs: [], home_tasks: [], home_log: [], meals: [], meal_titles: [], settings: {} };
  let weather = null;
  let weatherAt = 0;
  let needLogin = false; // only used for local development (online, Cloudflare Access is the sign-in)
  let loaded = false;
  const ui = { rwTab: 'use', rwWho: 'all', rwType: 'all', peopleFilter: 'birthdays', peopleQuery: '', showDone: false, q: '', homeView: 'now', homeRoom: '', homeQ: '', mealWeek: 0 };
  const CIRCLES = { family: 'Family', close: 'Close friend', friends: 'Friend' };
  const inCircle = (p) => p && (p.circle === 'family' || p.circle === 'close');

  // ---------- sheets: one consistent way to open, save and close ----------
  // Every pop-up sheet gets: a × in the corner, tap-outside / Escape / Cancel to
  // close (asking first if you've typed something unsaved), Save/Cancel pinned to
  // the bottom, no keyboard popping up on open, and the page behind held still.
  function showSheet() {
    const form = sheet.querySelector('form');
    if (form && !form.querySelector('.sheet-x')) {
      form.insertAdjacentHTML('afterbegin', '<span class="sheet-grab" aria-hidden="true"></span><button type="button" class="sheet-x" data-sheet="close" aria-label="Close">×</button>');
    }
    // A × may be the only close control on sheets without their own Cancel button
    // Every × and Close/Cancel button closes the sheet unless the sheet set its own handler
    sheet.querySelectorAll('.sheet-x, [data-sheet="close"]').forEach((b) => { if (!b.onclick) b.onclick = () => sheet.close(); });
    sheet.dataset.dirty = '';
    sheet.redraw = null; // a sheet that can change while open sets this, so Undo refreshes it too
    const h3 = sheet.querySelector('h3'); if (h3) h3.id = 'sheet-title'; // its name, for VoiceOver
    lockPage();
    keepTabsVisible();
    if (!sheet.open) sheet.showModal();
    // Don't pop the keyboard: focus the sheet itself, not its first text box.
    if (document.activeElement && document.activeElement !== sheet) document.activeElement.blur();
    sheet.focus({ preventScroll: true });
    sheet.scrollTop = 0;
    placeToast();
  }
  // Sheets stop above the tab bar and leave it undimmed; tapping a tab closes the sheet and goes there.
  // (::backdrop can't read CSS variables everywhere, so the measured height goes into a small style tag.)
  const tabStyle = document.head.appendChild(document.createElement('style'));
  let navH = 0;
  function keepTabsVisible() {
    const nav = document.getElementById('nav');
    navH = nav && nav.offsetParent ? Math.round(window.innerHeight - nav.getBoundingClientRect().top) : 0;
    tabStyle.textContent = navH ? `.sheet { margin-bottom: ${navH}px; max-height: calc(92dvh - ${navH}px); }
      .sheet::backdrop { background: linear-gradient(to bottom, rgba(30, 20, 10, .4) calc(100% - ${navH}px), transparent 0); }` : '';
  }
  // While a sheet is open the page behind it stays put: pin the body where it is, put it back on close.
  let lockedY = null;
  function lockPage() {
    if (lockedY !== null) return;
    lockedY = window.scrollY;
    Object.assign(document.body.style, { position: 'fixed', top: `-${lockedY}px`, left: '0', right: '0', width: '100%' });
  }
  function unlockPage() {
    if (lockedY === null) return;
    const y = lockedY; lockedY = null;
    Object.assign(document.body.style, { position: '', top: '', left: '', right: '', width: '' });
    window.scrollTo(0, y);
  }
  const sheetDirty = () => sheet.dataset.dirty === '1';
  const okToClose = () => !sheetDirty() || confirm('Discard your changes?');
  sheet.tabIndex = -1;
  // Typing marks the sheet unsaved (gift ideas / dates save instantly, so they don't count)
  sheet.addEventListener('input', (e) => { if (!e.target.closest('#p-extras, .med-earlier') && e.target.type !== 'search') sheet.dataset.dirty = '1'; });
  sheet.addEventListener('change', (e) => { if (!e.target.closest('#p-extras, .med-earlier') && e.target.type !== 'search' && e.target.type !== 'file') sheet.dataset.dirty = '1'; });
  sheet.addEventListener('close', () => { placeToast(); sheet.dataset.dirty = ''; if (!sheet.open) unlockPage(); }); // (fires late: another sheet may already be open)
  // Cancel / Close / × buttons: confirm before throwing away typing
  sheet.addEventListener('click', (e) => {
    const closer = e.target.closest('[data-sheet="close"]');
    if (closer && !okToClose()) { e.stopImmediatePropagation(); e.preventDefault(); return; }
    // Tap on the dimmed area outside the sheet
    if (e.target === sheet) {
      const r = sheet.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      const tab = navH && e.clientY >= window.innerHeight - navH
        ? [...document.querySelectorAll('#nav a')].find((a) => { const t = a.getBoundingClientRect(); return e.clientX >= t.left && e.clientX <= t.right; }) : null;
      if (!inside && okToClose()) { sheet.close(); if (tab) location.hash = tab.getAttribute('href'); }
    }
  }, true);
  // Escape key
  sheet.addEventListener('cancel', (e) => { if (!okToClose()) e.preventDefault(); });

  // ---------- utils ----------

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s/, '').toLowerCase(); // (some browsers put a special narrow space there)
  // Compact time that always says a or p: 7p, 6:45p, 11:30a
  const fmtShortTime = (iso) => { const d = new Date(iso); const h = d.getHours() % 12 || 12, ap = d.getHours() < 12 ? 'a' : 'p';
    return d.getMinutes() ? `${h}:${String(d.getMinutes()).padStart(2, '0')}${ap}` : `${h}${ap}`; };
  const fmtDay = (iso) => new Date(iso).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const weekday = (d, style = 'short') => new Date(d).toLocaleDateString([], { weekday: style });
  // The short date for every list's left column: Late, Today, Tmrw, a weekday this week, then "Dec 13"
  const whenShort = (d) => {
    const day = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? parseDay(d) : new Date(d);
    const n = daysBetween(startOfDay(), day);
    return n < 0 ? 'Late' : n === 0 ? 'Today' : n === 1 ? 'Tmrw' : n < 7 ? weekday(day) : day.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };
  const daysBetween = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / DAY);
  const plusDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; }; // (adding 24 hours is wrong when the clocks change)
  const areaClass = (a) => (a && AREAS[a] ? `a-${a}` : '');
  const initials = (name) => (name || '?').split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
  const hasTime = (iso) => { const d = new Date(iso); return !(d.getHours() === 9 && d.getMinutes() === 0); };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  function relDue(iso) {
    const d = new Date(iso);
    const diff = daysBetween(new Date(), d);
    const t = hasTime(iso) ? ` ${fmtTime(iso)}` : '';
    if (diff === 0) return hasTime(iso) ? fmtTime(iso) : 'Today';
    if (diff === 1) return 'Tomorrow' + t;
    if (diff === -1) return 'Yesterday';
    if (diff < 0) return `${-diff} days ago`;
    if (diff < 7) return weekday(d, 'long') + t;
    return fmtDay(iso) + t;
  }

  // Late: past its time, or (with no time) past its day
  const isLate = (iso) => (hasTime(iso) ? Date.parse(iso) < Date.now() : new Date(iso) < startOfDay());
  const daysLate = (n) => `${plural(n, 'day')} late`;
  function lateText(iso) {
    const d = daysBetween(new Date(iso), new Date());
    if (d > 0) return daysLate(d);
    const mins = (Date.now() - Date.parse(iso)) / 60000;
    return mins < 60 ? 'due now' : `${plural(Math.round(mins / 60), 'hour')} late`;
  }

  function birthdayIn(bday) {
    const m = /(\d{2})-(\d{2})$/.exec(bday || '');
    if (!m) return null;
    const today = startOfDay();
    const inYear = (yr) => new Date(yr, +m[1] - 1, Math.min(+m[2], new Date(yr, +m[1], 0).getDate())); // Feb 29 is Feb 28 in other years, as in tasks.js
    let next = inYear(today.getFullYear());
    if (next < today) next = inYear(today.getFullYear() + 1);
    const y = /^(\d{4})-/.exec(bday);
    return { days: daysBetween(today, next), date: next, turns: y ? next.getFullYear() - +y[1] : null };
  }

  function checkinStatus(p) {
    if (!p.checkin_days) return null;
    const since = p.last_contact_at ? daysBetween(new Date(p.last_contact_at), new Date()) : null;
    return { since, overdue: since === null || since >= p.checkin_days, left: since === null ? 0 : p.checkin_days - since };
  }

  // An open sheet covers everything outside it, so the message moves inside while one is open
  const placeToast = () => (sheet.open ? sheet : document.body).appendChild(toastEl);
  function toast(msg, undo) {
    placeToast();
    toastEl.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Undo</button>' : ''}`;
    toastEl.hidden = false;
    if (undo) toastEl.querySelector('button').onclick = async () => {
      toastEl.hidden = true;
      try { await undo(); } catch (err) { toast(err.message); return; }
      if (sheet.open && sheet.redraw && !sheetDirty()) sheet.redraw();
    };
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { toastEl.hidden = true; }, 4000);
  }

  // A double tap sends the same change twice: while one is on its way (or just finished), the second gets the first one's answer.
  let lastSend = null;
  function api(path, opts = {}) {
    const method = opts.method || (opts.body ? 'POST' : 'GET');
    if (method === 'GET') return send(path, opts);
    const key = `${method} ${path} ${JSON.stringify(opts.body)}`;
    if (lastSend && lastSend.key === key && Date.now() < lastSend.until) return lastSend.out;
    const mine = lastSend = { key, until: Infinity, out: send(path, opts) };
    mine.out.then(() => { mine.until = Date.now() + 500; }, () => { mine.until = 0; });
    return mine.out;
  }
  async function send(path, opts) {
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    // Test copy only: act as another person (the server ignores this anywhere else).
    if (location.hostname === 'localhost') { try { const u = localStorage.getItem('life_dev_user'); if (u) headers['x-dev-user'] = u; } catch (_) { /* ignore */ } }
    if (opts.headers) Object.assign(headers, opts.headers);
    if (opts.body || (opts.method && opts.method !== 'GET')) headers['x-want-state'] = '1';
    let body = opts.body;
    if (body && typeof body !== 'string') { headers['content-type'] = 'application/json'; body = JSON.stringify(body); }
    const method = opts.method || (body ? 'POST' : 'GET');
    const res = await fetch(path, { method, headers, body, redirect: 'manual' })
      .catch(() => { throw new Error(`Couldn't ${method === 'GET' ? 'load' : 'save'}. Check your connection.`); });
    // Cloudflare Access session expired: reload so the gate can ask for a new email code.
    if (res.type === 'opaqueredirect' || res.status === 403) {
      let last = 0;
      try { last = +sessionStorage.getItem('life_reauth') || 0; sessionStorage.setItem('life_reauth', Date.now()); } catch (_) { /* ignore */ }
      if (Date.now() - last > 30000) location.reload(); // at most once per 30s, so it can't loop
      throw new Error('Your sign-in expired. Reload the page to sign in again.');
    }
    if (res.status === 401) { token = ''; needLogin = true; render(); throw new Error('Wrong password'); }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `Error ${res.status}`);
    if (out && out._state) { freshState = { data: out._state, at: Date.now() }; delete out._state; }
    return out;
  }

  // State that came back with the last change; refresh() uses it instead of fetching again.
  let freshState = null;
  async function refresh() {
    const fresh = freshState && Date.now() - freshState.at < 5000 ? freshState.data : null;
    freshState = null;
    data = fresh || await api('/api/state');
    medsFromTasks();
    itemsFromTasks();
    loaded = true;
    if (window.lifeTheme && data.settings && data.settings.weather_lat) window.lifeTheme.setLocation(data.settings.weather_lat, data.settings.weather_lon);
    if (window.lifeTheme && data.settings && data.settings.palette) window.lifeTheme.setPalette(data.settings.palette);
    needLogin = false;
    if (Date.now() - weatherAt > 20 * 60000) {
      weatherAt = Date.now();
      api('/api/weather').then((w) => { weather = w; if (currentView() === 'today') render(); }).catch(() => {});
    }
    if (data.auth === 'access' && token) {
      // Online the email-code gate is the sign-in: forget any saved password.
      token = '';
      try { localStorage.removeItem('life_token'); } catch (_) { /* ignore */ }
    }
    render();
  }

  function logout() {
    token = '';
    try { localStorage.removeItem('life_token'); } catch (_) { /* ignore */ }
    if (data.auth === 'access') { location.href = '/cdn-cgi/access/logout'; return; }
    needLogin = true;
    render();
  }

  // Capture parsing lives in parse.js (shared with the server for Siri capture).

  function parsedTags(p) {
    const t = [];
    if (AREAS[p.area]) t.push(`<span class="tag ${areaClass(p.area)}"><span class="adot"></span><strong>${AREAS[p.area]}</strong></span>`);
    if (p.due) t.push(`<span class="tag"><strong>${esc(relDue(p.due.toISOString()))}</strong></span>`);
    if (p.person) t.push(`<span class="tag">with <strong>${esc(p.person.name)}</strong></span>`);
    if (p.repeat) t.push(`<span class="tag">repeats <strong>${esc(p.repeatLabel)}</strong></span>`);
    if (NAG_SHORT[p.nag]) t.push(`<span class="tag"><strong>${NAGS[p.nag]}</strong></span>`);
    if (p.kind === 'note') t.push('<span class="tag"><strong>Note</strong></span>');
    return t.join('');
  }

  // ---------- pieces ----------

  const areaLabel = (a) => (a && AREAS[a] ? `<span class="${areaClass(a)}"><span class="adot"></span>${AREAS[a]}</span>` : '');

  // ---------- Life's own notifications (Web Push) ----------
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let thisEndpoint = null; // this device's push subscription, if any
  async function loadPushState() {
    if (!pushSupported()) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = reg && await reg.pushManager.getSubscription();
      const was = thisEndpoint;
      thisEndpoint = sub ? sub.endpoint : null;
      // Re-register a subscription the server lost track of (or that changed).
      if (sub && data && data.push && !data.push.devices.some((d) => d.endpoint === sub.endpoint)) await api('/api/push/subscribe', { body: { ...sub.toJSON(), device: deviceName() } });
      if (was !== thisEndpoint && currentView() === 'settings') render();
    } catch (_) { /* ignore */ }
  }
  const deviceName = () => (isIOS() ? (/iPad/.test(navigator.userAgent) ? 'iPad' : 'iPhone') : /Mac/.test(navigator.platform) ? 'Mac' : 'Browser');
  function viewPushSetting() {
    const devices = (data.push && data.push.devices) || [];
    const onHere = thisEndpoint && devices.some((d) => d.endpoint === thisEndpoint);
    const others = devices.filter((d) => d.endpoint !== thisEndpoint).length;
    const err = devices.find((d) => d.endpoint === thisEndpoint && d.last_error);
    let html;
    if (onHere) html = `<p><span class="ok-dot" aria-hidden="true"></span> On for this ${esc(deviceName())}. Reminders come straight from Life; tap one to open the app.${others ? ` Also on for ${others} other device${others > 1 ? 's' : ''}.` : ''}</p>${err ? `<p class="hint late">Last attempt failed: ${esc(err.last_error)}</p>` : ''}`;
    else if (!pushSupported() && isIOS() && !isStandalone()) html = `<p>To get Life's notifications on this iPhone, open Life from its <b>Home Screen icon</b> (not Safari), then come back here.</p>`;
    else if (!pushSupported()) html = `<p>This browser can't show Life's notifications.${devices.length ? ` They're on for ${devices.length} other device${devices.length > 1 ? 's' : ''}.` : ''}</p>`;
    else if (typeof Notification !== 'undefined' && Notification.permission === 'denied') html = `<p>Notifications are blocked for Life. On iPhone: <b>Settings › Notifications › Life</b>, turn on Allow Notifications, then reopen Life.</p>`;
    else html = `<p>Get reminders straight from Life: reliable, private, and tapping one opens the app.${devices.length ? ` Already on for ${devices.length} other device${devices.length > 1 ? 's' : ''}.` : ''}</p><div class="btns"><button type="button" class="btn dark" data-act="push-on">Turn on notifications</button></div>`;
    if (onHere) html += `<p class="hint"><button type="button" class="link" data-act="push-off">Turn off on this device</button></p>`;
    return html;
  }
  // Must start from the tap itself: iPhone only asks for permission during a user gesture.
  async function turnOnPush() {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Notifications were not allowed'); render(); return; }
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(data.push.public_key.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(data.push.public_key.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api('/api/push/subscribe', { body: { ...sub.toJSON(), device: deviceName() } });
    thisEndpoint = sub.endpoint;
    await refresh();
    await api('/api/test-push', { body: {} }).then(() => toast('Notifications are on. A test is on its way.')).catch((err) => toast(err.message));
  }
  async function turnOffPush() {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) { await api('/api/push/subscribe', { method: 'DELETE', body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); }
    thisEndpoint = null;
    await refresh();
    toast('Notifications off for this device');
  }

  // The other people who use Life (for "Shared" tasks)
  const others = () => (data.users || []).filter((u) => !data.me || u.id !== data.me.id);
  const personName = (id) => ((data.users || []).find((u) => u.id === id) || {}).name || 'someone';

  function itemMeta(it, { skipDue = false } = {}) {
    const now = Date.now();
    const parts = [];
    if (AREAS[it.area]) parts.push(areaLabel(it.area));
    if (it.due_at) {
      if (isLate(it.due_at) && it.status === 'open') parts.push(`<span class="late">${esc(lateText(it.due_at))}</span>`);
      else if (!skipDue) parts.push(esc(relDue(it.due_at)));
      else if (hasTime(it.due_at)) parts.push(esc(fmtTime(it.due_at))); // the row's left column already shows the day
    }
    if (NAG_SHORT[it.nag]) parts.push(NAG_SHORT[it.nag]);
    if (it.repeat && it.task) { parts.push(esc(TK.describeRepeat(it.task).toLowerCase())); const s = streakOf(it.task).current; if (s) parts.push(`${s} 🔥`); }
    if (it.source === 'wayfare') parts.push('Wayfare');
    const trip = it.trip_id && (data.trips || []).find((tr) => tr.id === it.trip_id);
    if (trip && it.source !== 'wayfare') parts.push(esc(trip.name));
    if (it.top3) parts.push('Top 3');
    if (it.shared) parts.push(it.user_id && data.me && it.user_id !== data.me.id ? `Shared by ${esc(personName(it.user_id))}` : 'Shared');
    if (it.snooze_until && Date.parse(it.snooze_until) > now) parts.push(`snoozed till ${fmtTime(it.snooze_until)}`);
    const person = it.person_id && data.people.find((p) => p.id === it.person_id);
    if (person) parts.push(esc(person.name));
    return parts.join(' · ');
  }

  // Open tasks can be swiped: right = done, left = later (snooze 1 hour).
  function itemRow(it, { when = null, skipDue = false } = {}) {
    const done = it.status === 'done';
    const swipe = !done && it.kind === 'task';
    return `<li class="row${swipe ? ' sw' : ''}"${swipe ? ` data-swipe="${it.id}"` : ''}><div class="row-inner">
      ${when !== null ? `<span class="when">${whenHtml(when)}</span>` : ''}
      ${it.trip_id || it.source === 'wayfare' ? kindMark('suitcase', 'k-trip') : kindMark('check', 'k-task')}
      <button type="button" class="row-main" data-act="edit" data-id="${it.id}">
        <div class="t t2${done ? ' done-t' : ''}">${esc(it.title)}</div>
        <div class="meta">${itemMeta(it, { skipDue })}</div>
      </button>
      <button type="button" class="check${done ? ' done' : ''}" data-act="${done ? 'reopen' : 'done'}" data-id="${it.id}" aria-label="${done ? 'Mark not done' : 'Mark done'}: ${esc(it.title)}"></button>
    </div></li>`;
  }

  // One icon slot per row type so This week (and the day view) scan easily.
  const KIND_ICONS = {
    pin: '<path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>',
    phone: '<path d="M5 4h4l2 5l-2.5 1.5a11 11 0 0 0 5 5l1.5 -2.5l5 2v4a2 2 0 0 1 -2 2a16 16 0 0 1 -15 -15a2 2 0 0 1 2 -2"/>',
    people: '<circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/><path d="M21 21v-2a4 4 0 0 0 -3 -3.85"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    pill: '<path d="M10.5 20.5a5 5 0 0 1-7-7l10-10a5 5 0 0 1 7 7z"/><path d="M8.5 8.5l7 7"/>',
    balloon: '<path d="M12 16c3.5 0 6-3 6-7a6 6 0 0 0-12 0c0 4 2.5 7 6 7z"/><path d="M12 16l-1 2h2l-1-2M12 18c0 1.5-1 2-2 3"/>',
    heart: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>',
    gift: '<rect x="3" y="8" width="18" height="13" rx="2"/><path d="M12 8v13M3 12h18M12 8S10 3 7.5 4.5 9 8 12 8zm0 0s2-5 4.5-3.5S15 8 12 8z"/>',
    suitcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 12h18"/>',
    home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    fork: '<path d="M4 3v8a3 3 0 0 0 6 0V3M7 3v18M17 21V3c-2 1.5-3 4-3 7s1 4 3 4"/>',
    check: '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><path d="M8 12.5l3 3 5-6"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    repeat: '<path d="M4 9a5 5 0 0 1 5-5h9l-3-3M20 15a5 5 0 0 1-5 5H6l3 3"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.5h5"/>',
    card: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19M6.5 15h4"/>',
    tv: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8 3l4 4 4-4"/>',
  };
  const kindMark = (k, cls = '') => `<span class="evmark ${cls}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${KIND_ICONS[k]}</svg></span>`;

  function eventRow(ev, { when, meta }) {
    const note = ev.pref && ev.pref.note ? `<div class="meta">${esc(ev.pref.note)}</div>` : '';
    return `<li class="row">
      <span class="when">${whenHtml(when)}</span>
      ${kindMark('calendar')}
      <button type="button" class="row-main" data-act="event" data-id="${ev.id}"><div class="t">${esc(ev.title)}</div>${meta ? `<div class="meta">${meta}</div>` : ''}${note}</button>
    </li>`;
  }

  function personRow(p, side) {
    return `<li class="row">
      <span class="avatar a-people" style="width:36px;height:36px;font-size:14px">${esc(initials(p.name))}</span>
      <button type="button" class="row-main" data-act="person" data-id="${p.id}">
        <div class="t">${esc(p.name)}</div>
        <div class="meta">${side}</div>
      </button>
    </li>`;
  }

  // Lists where no row has a time drop the empty time column (otherwise items sit oddly far in)
  // Lists drop the empty time column when nothing in them has a time; Today keeps it so every day lines up
  // The left time column: "All day" stacks as All / day so it fits like a time
  const whenHtml = (w) => (w === 'All day' ? 'All<br>day' : esc(w));
  // Today and the day view lead each row with a tile: timed and all-day items show their time
  // ("7:30 pm", "All day"), US holidays a festive emoji, everything else its icon.
  const timeTile = (when, cls = '') => {
    let body;
    if (when === 'All day') body = 'All<small>day</small>';
    else {
      const m = /^(\d{1,2})(?::(\d{2}))?([ap])$/.exec(when || '');
      body = m ? `${m[1]}:${m[2] || '00'}<small>${m[3]}m</small>` : esc(when);
    }
    return `<span class="evmark tile ${cls}" aria-hidden="true">${body}</span>`;
  };
  // Apple's US Holidays calendar: a little cheer instead of "All day" (others keep All day)
  const FESTIVE = [[/new year.?s eve/i, '🥂'], [/new year.?s day|^new year/i, '🎉'], [/lunar new year/i, '🧧'], [/valentine/i, '💝'],
    [/st\.? patrick/i, '🍀'], [/easter/i, '🐰'], [/cinco de mayo/i, '🪅'], [/mother.?s day/i, '💐'], [/father.?s day/i, '👔'],
    [/memorial day|presidents.? day|veterans day|flag day|labor day/i, '🇺🇸'], [/independence day|fourth of july|july 4/i, '🎆'], [/juneteenth/i, '🎉'],
    [/halloween/i, '🎃'], [/thanksgiving/i, '🦃'], [/christmas eve/i, '🎄'], [/christmas/i, '🎅'], [/hanukkah|chanukah/i, '🕎'], [/kwanzaa/i, '🕯️'],
    [/diwali/i, '🪔'], [/earth day/i, '🌎'], [/groundhog/i, '🦫']];
  const festiveFor = (e) => (e && e.all_day && /holiday/i.test(e.calendar || '') ? (FESTIVE.find(([re]) => re.test(e.title)) || [])[1] || null : null);
  const festTile = (emoji) => `<span class="evmark tile fest" aria-hidden="true">${emoji}</span>`;
  const listCard = (rows, { keepWhen = false } = {}) => { const timed = keepWhen || rows.some((r) => /class="when[^"]*">(?!\s*<\/span>)/.test(r));
    return `<div class="card${timed ? '' : ' no-when'}"><ul class="list">${rows.join('')}</ul></div>`; };
  // Sections can fold away (remembered on this device) and carry a quick "+" button.
  let collapsed = new Set();
  try { collapsed = new Set(JSON.parse(localStorage.getItem('life_collapsed') || '[]')); } catch (_) { /* storage blocked */ }
  const isCol = (k) => collapsed.has(k);
  const chev = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  // def: folded unless you've opened it (remembered as "+key")
  const isFolded = (k, def = false) => (def ? !collapsed.has(`+${k}`) : collapsed.has(k));
  // Drawn, not typed: a "+" character sits off-center in the circle on some fonts
  const PLUS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  function head(title, { key, add, addLabel, def = false, extra = '' } = {}) {
    const t = key ? `<button type="button" class="sec-toggle" data-act="toggle-sec" data-key="${key}"${def ? ' data-def="1"' : ''} aria-expanded="${!isFolded(key, def)}">${title}${chev}</button>` : title;
    const addIcon = add === 'go-meals' ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${KIND_ICONS.fork}</svg>` : PLUS;
    return `<div class="sec-head"><h2>${t}</h2>${extra}${add ? `<button type="button" class="sec-add" data-act="${add}" aria-label="${esc(addLabel || 'Add')}">${addIcon}</button>` : ''}</div>`;
  }
  const sectionH = (...a) => section(...a);
  const section = (title, rows, empty, opt = {}) => rows.length || empty
    ? `<section${opt.key && isCol(opt.key) ? ' class="folded"' : ''}>${head(title, opt)}${opt.key && isCol(opt.key) ? '' : rows.length ? listCard(rows) : `<div class="allclear">${empty}</div>`}</section>`
    : '';

  // ---------- views ----------

  function viewToday() {
    const now = new Date();
    const sod = startOfDay(now), eod = plusDays(sod, 1), week = plusDays(sod, 7);
    const open = data.items.filter((i) => i.status === 'open' && i.kind === 'task');
    const isNagging = (i) => i.due_at && isLate(i.due_at) && !!NAG_SHORT[i.nag]
      && !(i.snooze_until && Date.parse(i.snooze_until) > Date.now());
    const overdue = open.filter((i) => i.due_at && (new Date(i.due_at) < sod || isNagging(i)))
      .sort((a, b) => (isNagging(b) - isNagging(a)) || (Date.parse(a.due_at) - Date.parse(b.due_at)));
    const overdueIds = new Set(overdue.map((i) => i.id));
    const eventsOn = (d0, d1) => data.events.filter((e) => !(e.pref && e.pref.hidden) && !birthdayEventPerson(e.title, data.people) && new Date(e.start_at) < d1 && (e.end_at ? new Date(e.end_at) > d0 : new Date(e.start_at) >= d0));

    // header
    const todayEvents = eventsOn(sod, eod);
    const eventsLeft = todayEvents.filter((e) => e.all_day || new Date(e.end_at || e.start_at) > now).length;
    // Doses from yesterday that were never logged (taken late at night, or missed): log or skip them today
    const yday = TK.addDays(todayYmd(), -1);
    const ydayLogged = new Set((data.med_logs || []).filter((l) => l.date === yday).map((l) => `${l.med_id}|${l.slot}`));
    const missedDoses = (data.meds || []).flatMap((m) => slotsOn(m, yday).filter((slot) => !ydayLogged.has(`${m.id}|${slot}`)).map((slot) => ({ m, slot })));
    const needs = overdue.length + missedDoses.length;
    const summary = [needs ? `${plural(needs, 'thing')} need${needs === 1 ? 's' : ''} you` : 'Nothing late',
      eventsLeft ? `${plural(eventsLeft, 'event')} left today` : 'no more events today'].join(' · ');

    // week strip
    const days = Array.from({ length: 7 }, (_, i) => {
      const d0 = plusDays(sod, i), d1 = plusDays(d0, 1);
      const busy = eventsOn(d0, d1).length || open.some((it) => it.due_at && new Date(it.due_at) >= d0 && new Date(it.due_at) < d1);
      const bday = data.people.some((p) => p.bday_notify !== 0 && birthdayIn(p.birthday)?.days === i);
      // Month label over the first day, and over the 1st when a new month starts this week
      const mon = i === 0 || d0.getDate() === 1 ? d0.toLocaleDateString([], { month: 'short' }) : '';
      return `<div class="wcell"><span class="mon" aria-hidden="true">${esc(mon)}</span><button type="button" class="d${i === 0 ? ' today' : ''}" data-act="day" data-date="${ymd(d0)}" aria-label="${d0.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}${bday ? ', a birthday' : busy ? ', something scheduled' : ''}. Show this day">
        <span>${weekday(d0)}</span><strong>${d0.getDate()}</strong><i class="${bday ? 'bday' : busy ? 'on' : ''}"></i></button></div>`;
    }).join('');

    // ---------- one list: every kind of task as the same kind of row ----------
    // Today: late first, then things with no time, then by the clock. The rest of the week: by day,
    // same order inside each day. Each row: time · icon · title/detail · check (or × for all-day events).
    // Swipe right = the check button; swipe left = the row's "later" action (shown on the swipe)
    const trow = ({ when = '', icon, cls = '', title, meta = '', open, done, dismiss, late = false, later, fest = null }) => {
      const swipe = done || later;
      return `<li class="row trow${late ? ' late-row' : ''}${swipe ? ' sw' : ''}"${swipe ? ` data-swipe="row" data-kind="trow" data-later="${esc(later ? later.label : '')}"` : ''}><div class="row-inner">
      ${late ? '<span class="late-bar" aria-hidden="true"></span>' : fest ? festTile(fest) : when ? timeTile(when, cls) : kindMark(icon, cls)}
      <button type="button" class="row-main" ${open}><div class="t t2">${title}</div>${meta ? `<div class="meta">${meta}</div>` : ''}</button>
      ${done ? `<button type="button" class="check tcheck" ${done.attrs} aria-label="${esc(done.label)}"></button>` : ''}
      ${dismiss ? `<button type="button" class="tx" ${dismiss} aria-label="Hide for today">×</button>` : ''}
      ${later ? `<button type="button" class="tlater" ${later.attrs} hidden aria-label="${esc(later.label)}"></button>` : ''}</div></li>`;
    };
    const tomorrowAt = (iso) => { const d = new Date(iso); const t = plusDays(sod, 1); t.setHours(hasTime(iso) ? d.getHours() : 9, hasTime(iso) ? d.getMinutes() : 0, 0, 0); return t.toISOString(); };
    const at = (d, hhmm) => { const [hh, mm] = hhmm.split(':').map(Number); const x = parseDay(d); x.setHours(hh, mm, 0, 0); return +x; };
    const KIND_ORDER = { late: 0, holiday: 0.5, birthday: 1, pdate: 2, credit: 3, event: 4, home: 5, habit: 6, item: 7 };
    const itemIcon = (i) => (i.trip_id || i.source === 'wayfare' ? ['suitcase', 'k-trip'] : ['check', 'k-task']);
    const homeTasks = (data.home_tasks || []).map((t) => ({ t, i: homeInfo(t) })).filter((x) => !x.i.completed); // snoozed ones show on their new due day
    const myCreditsOpen = (() => { if (!data.rewards || !data.me) return []; const ctx = rwCtx(); return RW.openCredits(ctx, ctx.cards.filter((c) => c.owner === data.me.id)).filter((x) => x.dated); })();
    const peopleTasks = (data.tasks || []).filter((t) => (t.kind === 'birthday' || t.kind === 'pdate') && !t.archived);

    function entriesFor(D, isToday) {
      const d0 = parseDay(D), d1 = plusDays(d0, 1);
      const out = [];
      // Calendar events (finished ones drop off Today)
      for (const e of eventsOn(d0, d1)) {
        if (isToday && !e.all_day && new Date(e.end_at || e.start_at) <= now) continue;
        if (!isToday && new Date(e.start_at) < d0) continue; // multi-day events show on their first day
        const keep = (data.event_prefs || []).find((r) => r.key === e.one) || {};
        const fest = festiveFor(e);
        out.push({ k: fest ? 'holiday' : 'event', at: e.all_day ? null : Date.parse(e.start_at), html: trow({ when: e.all_day ? 'All day' : fmtShortTime(e.start_at), fest, icon: 'calendar', cls: 'k-event', title: esc(e.title),
          meta: [fest ? 'Holiday' : e.all_day ? '' : e.end_at ? `${esc(fmtTime(e.start_at))}–${esc(fmtTime(e.end_at))}` : '', e.location ? esc(shortLoc(e.location)) : '', e.pref && e.pref.note ? esc(e.pref.note) : ''].filter(Boolean).join('<br>'),
          open: `data-act="event" data-id="${e.id}"`, dismiss: e.all_day && isToday ? `data-act="ev-hide" data-key="${esc(e.one)}" data-keep='${esc(JSON.stringify({ note: keep.note || null, label: keep.label || e.title }))}'` : null }) });
      }
      // Tasks due this day (overdue ones are in Today's late block)
      for (const i of open.filter((x) => x.due_at && new Date(x.due_at) >= d0 && new Date(x.due_at) < d1 && !overdueIds.has(x.id))) {
        const timed = hasTime(i.due_at); const [ic, cl] = itemIcon(i);
        out.push({ k: 'item', at: timed ? Date.parse(i.due_at) : null, html: trow({ when: timed ? fmtShortTime(i.due_at) : '', icon: ic, cls: cl, title: esc(i.title), meta: itemMeta(i, { skipDue: true }),
          open: `data-act="edit" data-id="${i.id}"`, done: { attrs: `data-act="done" data-id="${i.id}"`, label: `Done: ${i.title}` },
          later: isToday ? { attrs: `data-act="snooze" data-id="${i.id}"`, label: 'Later' } : null }) });
      }
      // Medications: today they're chips in Routines; later days only the non-daily ones
      if (!isToday) for (const m of (data.meds || []).filter((m) => m.once || !((m.freq || 'daily') === 'daily' && (+m.interval_n || 1) === 1))) {
        for (const slot of slotsOn(m, D)) out.push({ k: 'med', at: at(D, slot), html: trow({ when: fmtSlot(slot), icon: 'pill', cls: 'k-med', title: esc(m.name), meta: `Medication · ${esc(describeSchedule(m).split(' · ')[0])}`, open: `data-act="med-open" data-id="${m.id}"` }) });
      }
      // Habits: today they're chips in Routines (not shown on later days)
      // Home: due this day (overdue ones are in Today's late block)
      for (const { t, i } of homeTasks.filter((x) => x.i.due === D && x.i.k >= 0)) {
        out.push({ k: 'home', at: null, html: trow({ icon: 'home', cls: 'k-home', title: esc(t.name), meta: `Home · ${esc(t.room || '')}${t.est ? ` · ${esc(t.est)}` : ''}`,
          open: `data-act="home-open" data-id="${t.id}"`, done: { attrs: `data-act="home-done" data-id="${t.id}"`, label: `Done: ${t.name}` },
          later: isToday ? { attrs: `data-act="home-week" data-id="${t.id}"`, label: 'Next week' } : null }) });
      }
      // TV: today's new episodes (not on later days)
      if (isToday) for (const t of showsAll().filter((t) => showMine(t) && !(t.details || {}).watchlist)) {
        const d = t.details || {}, e = [d.prev, d.next].find((x) => x && x.date && epDay(x) === D);
        if (!e || taskLog(t).some((l) => l.occ === D)) continue; // watched
        const timed = epTimed(e);
        out.push({ k: 'show', at: timed ? Date.parse(epWatch(e)) : null, html: trow({ when: timed ? fmtShortTime(epWatch(e)) : '', icon: 'tv', cls: 'k-show', title: esc(t.title),
          meta: esc([epCode(e), showSvc(d)].filter(Boolean).join(' · ')), open: `data-act="show-open" data-id="${t.id}"`,
          done: { attrs: `data-act="show-watched" data-id="${t.id}" data-occ="${D}"`, label: `Watched: ${t.title}` } }) });
      }
      // Birthdays and important dates (checked off = gone)
      for (const t of peopleTasks.filter((t) => TK.isDueOn(t, D))) {
        if (taskLog(t).some((l) => l.occ === D)) continue;
        // The year comes from the person's page: a task's date uses 2000 when no year is known
        const src = t.kind === 'birthday' ? (data.people.find((p) => p.id === (t.details || {}).person_id) || {}).birthday : ((data.person_dates || []).find((x) => `pdate:${x.id}` === t.legacy_ref) || {}).date;
        const yrs = /^\d{4}-/.test(src || '') ? +D.slice(0, 4) - +src.slice(0, 4) : null;
        out.push({ k: t.kind, at: null, html: trow({ icon: t.kind === 'birthday' ? 'balloon' : 'heart', cls: t.kind === 'birthday' ? 'k-bday' : 'k-people', title: esc(t.title),
          meta: t.kind === 'birthday' ? `Birthday${yrs ? ` · turns ${yrs}` : ''}` : `Important date${yrs ? ` · ${yrs} years` : ''}`,
          open: `data-act="task-open" data-id="${t.id}"`, done: { attrs: `data-act="task-done" data-id="${t.id}" data-occ="${D}"`, label: t.kind === 'birthday' ? `Wished them: ${t.title}` : `Done: ${t.title}` },
          later: isToday ? { attrs: `data-act="task-skip" data-id="${t.id}" data-occ="${D}"`, label: 'Hide' } : null }) });
      }
      // Credits: on the day they run out
      for (const x of myCreditsOpen.filter((x) => RW.ymd(x.info.end) === D)) {
        out.push({ k: 'credit', at: null, html: trow({ icon: 'card', cls: 'k-credit', title: `${esc(x.b.name)} · ${esc(RW.money(x.left))}`, meta: `Credit ends · ${esc(x.c.name)}`,
          open: `data-act="rw-ben" data-card="${esc(x.c.id)}" data-ben="${esc(x.b.id)}"`, done: isToday ? { attrs: `data-act="rw-use-all" data-card="${esc(x.c.id)}" data-ben="${esc(x.b.id)}"`, label: `Used: ${x.b.name}` } : null,
          later: isToday ? { attrs: `data-act="rw-not-now" data-card="${esc(x.c.id)}" data-ben="${esc(x.b.id)}"`, label: 'Not this time' } : null }) });
      }
      // Dinner (cooking only) at 5pm; tonight's drops off once eaten or after 7pm
      const ml = (data.meals || []).find((x) => x.date === D);
      if (ml && ml.kind === 'cook' && !(isToday && (ml.eaten || now.getHours() >= 19))) {
        out.push({ k: 'meal', at: at(D, '17:00'), html: trow({ when: '5p', icon: 'fork', cls: 'k-meal', title: `Dinner: ${esc(ml.title)}`, meta: ml.notes ? esc(ml.notes) : '',
          open: `data-act="meal-open" data-date="${D}"`, done: isToday ? { attrs: `data-act="meal-ate" data-date="${D}"`, label: 'We ate' } : null }) });
      }
      // No time first (birthdays, dates, credits, all-day events, Home, habits, tasks), then by the clock
      return out.sort((x, y) => (x.at === null) !== (y.at === null) ? (x.at === null ? -1 : 1)
        : x.at === null ? (KIND_ORDER[x.k] ?? 9) - (KIND_ORDER[y.k] ?? 9) : x.at - y.at);
    }

    // Today's late block: overdue tasks (nagging ones first), then overdue Home tasks
    const missedByMed = [...new Set(missedDoses.map((x) => x.m))].map((m) => ({ m, slots: missedDoses.filter((x) => x.m === m).map((x) => x.slot) }));
    const lateList = [
      ...missedByMed.map(({ m, slots }) => ({ days: 1, html: trow({ late: true, icon: 'pill', cls: 'k-med', title: `${esc(m.name)}${m.dose ? ` <span class="tdim">${esc(m.dose)}</span>` : ''}`,
        meta: slots.length > 1 ? `Missed ${slots.length} doses · yesterday` : `Not logged · yesterday ${esc(fmtSlot(slots[0]))}`, open: `data-act="med-open" data-id="${m.id}" data-date="${yday}" data-slot="${slots[0]}"`,
        done: { attrs: `data-act="med-take" data-id="${m.id}" data-slot="${slots.join(',')}" data-date="${yday}"`, label: `Took it yesterday: ${m.name}` },
        later: { attrs: `data-act="med-skip" data-id="${m.id}" data-slot="${slots.join(',')}" data-date="${yday}"`, label: 'Missed it' } }) })),
      ...overdue.map((i) => { const [ic, cl] = itemIcon(i); return { days: Math.max(0, (+sod - Date.parse(i.due_at)) / DAY), html: trow({ late: true, icon: ic, cls: cl, title: esc(i.title), meta: [AREAS[i.area] ? esc(AREAS[i.area]) : '', esc(lateText(i.due_at)), isNagging(i) ? { hourly: 'hourly', daily: 'daily', weekly: 'weekly' }[i.nag] : ''].filter(Boolean).join(' · '),
        open: `data-act="edit" data-id="${i.id}"`, done: { attrs: `data-act="done" data-id="${i.id}"`, label: `${i.source === 'wayfare' ? 'Booked' : 'Done'}: ${i.title}` },
        later: { attrs: `data-act="item-tomorrow" data-id="${i.id}" data-to="${tomorrowAt(i.due_at)}"`, label: 'Tomorrow' } }) }; }),
      ...homeTasks.filter((x) => x.i.k < 0).map(({ t, i }) => ({ days: -i.k, html: trow({ late: true, icon: 'home', cls: 'k-home', title: esc(t.name), meta: `Home · ${daysLate(-i.k)}`,
        open: `data-act="home-open" data-id="${t.id}"`, done: { attrs: `data-act="home-done" data-id="${t.id}"`, label: `Done: ${t.name}` },
        later: { attrs: `data-act="home-week" data-id="${t.id}"`, label: 'Next week' } }) })),
    ];
    const lateRows = lateList.sort((a, b) => b.days - a.days).map((x) => x.html);
    const lateShown = ui.lateAll ? lateRows : lateRows.slice(0, 3);

    // Routines: today's habits and medication doses as tap-to-check chips (press and hold for details)
    const check = '<span class="hcheck" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg></span>';
    const pastCutoff = (t) => { const u = t && t.details && t.details.nag_until; return !!u && `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}` >= u; };
    // Same streak badge on every chip, routine or medication: shown from 2 in a row
    const chipStreak = (t) => { const st = t ? streakOf(t).current : 0; return st > 1 ? `<span class="hstreak">${st} 🔥</span>` : ''; };
    const habitChips = myHabits().filter((t) => TK.isDueOn(t, ymd(sod))).map((t) => { const o = taskOcc(t); const on = !!(o && o.log && o.log.status !== 'skipped');
      return `<button type="button" class="habit${on ? ' on' : pastCutoff(t) ? ' past' : ''}" data-act="habit" data-id="${t.id}" aria-pressed="${on}">${check}${esc(t.title)}${chipStreak(t)}</button>`; });
    const medChips = medSlotsToday().filter((x) => !(x.log && x.log.status === 'skipped')).map((x) => { const on = !!x.log; const due = !on && x.at < now;
      return `<button type="button" class="habit${on ? ' on' : pastCutoff(taskById(x.med.id)) ? ' past' : ''}" data-act="${on ? 'med-open' : 'med-take'}" data-id="${x.med.id}" data-slot="${x.slot}" aria-label="${esc(x.med.name)} ${esc(fmtSlot(x.slot))}${on ? ', taken' : ''}">${check}<span class="htime${due ? ' due' : ''}">${esc(fmtSlot(x.slot))}</span>${esc(x.med.name)}${chipStreak(x.med.task || taskById(x.med.id))}</button>`; });
    const allChips = [...medChips, ...habitChips];
    const chips = allChips.filter((c) => !c.includes('habit past')); // past their "Until" time: only with Show done
    const pastN = allChips.length - chips.length;
    const doneChips = chips.filter((c) => c.includes('habit on')).length;
    const top3 = open.filter((i) => i.top3 && !i.due_at).slice(0, 3).map((i) => trow({ icon: 'check', cls: 'k-task', title: esc(i.title), meta: `Top 3${AREAS[i.area] ? ` · ${esc(AREAS[i.area])}` : ''}`,
      open: `data-act="edit" data-id="${i.id}"`, done: { attrs: `data-act="done" data-id="${i.id}"`, label: `Done: ${i.title}` } }));
    const todayEntries = entriesFor(ymd(sod), true);
    // Done today: hidden unless "Show done" is on (checked chips hide too)
    const T = ymd(sod);
    const doneRow = (icon, cls, title, open) => `<li class="row trow tdone"><div class="row-inner">${kindMark(icon, cls)}<button type="button" class="row-main" ${open}><div class="t t2">${esc(title)}</div></button></div></li>`;
    const doneRows = [
      ...data.items.filter((i) => i.status === 'done' && i.done_at && Date.parse(i.done_at) >= +sod).map((i) => { const [ic, cl] = itemIcon(i); return doneRow(ic, cl, i.title, `data-act="edit" data-id="${i.id}"`); }),
      ...(data.home_tasks || []).filter((t) => (data.home_log || []).some((l) => l.task_id === t.id && l.date === T && !l.skipped)).map((t) => doneRow('home', 'k-home', t.name, `data-act="home-open" data-id="${t.id}"`)),
      ...[...peopleTasks, ...showsAll()].filter((t) => taskLog(t).some((l) => l.occ === T && l.status !== 'skipped')).map((t) => doneRow(t.kind === 'show' ? 'tv' : t.kind === 'birthday' ? 'balloon' : 'heart', t.kind === 'show' ? 'k-show' : t.kind === 'birthday' ? 'k-bday' : 'k-people', t.title, `data-act="${t.kind === 'show' ? 'show-open' : 'task-open'}" data-id="${t.id}"`)),
    ];
    const doneN = doneRows.length + doneChips + pastN;
    const shownChips = ui.todayDone ? allChips : chips.filter((c) => !c.includes('habit on'));
    const todayRows = [...lateRows, ...top3, ...todayEntries.map((x) => x.html)];
    // The rest of today by part of the day; things with no time go first
    const partOf = (x) => { if (x.at === null) return 0; const hh = new Date(x.at).getHours(); return hh < 12 ? 1 : hh < 17 ? 2 : 3; };
    const PARTS = ['Anytime today', 'This morning', 'This afternoon', 'Tonight'];
    const partHtml = PARTS.map((label, n) => { const rows = [...(n === 0 ? top3 : []), ...todayEntries.filter((x) => partOf(x) === n).map((x) => x.html)];
      return rows.length ? `<h3 class="tpart">${label}</h3>${listCard(rows, { keepWhen: true })}` : ''; }).join('');
    const weekDays = Array.from({ length: 6 }, (_, i) => { const d = plusDays(sod, i + 1); return { d, D: ymd(d), rows: entriesFor(ymd(d), false).map((x) => x.html) }; }).filter((x) => x.rows.length);

    // catch up with
    const reach = data.people.map((p) => ({ p, s: checkinStatus(p) })).filter((x) => x.s && x.s.overdue)
      .sort((a, b) => (b.s.since ?? 9999) - (a.s.since ?? 9999)).slice(0, 4);

    const undated = open.filter((i) => !i.due_at && !i.top3).length;
    const synced = data.settings.events_synced_at;

    return `
      <header class="head">
        <a class="gear" href="#settings" aria-label="Settings"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></a>
        <h1>${esc(now.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }))}</h1>
        ${viewWeather() || `<span class="summary">${esc(summary)}</span>`}
      </header>
      <div class="week" role="list" aria-label="Next 7 days">${days}</div>
      ${viewSetup()}
      <section aria-label="Today">${head(`Today <span class="n">${todayRows.length + chips.length - doneChips || ''}</span>`, { key: 'rest', extra: doneN ? `<button type="button" class="link tdone-tog" data-act="today-done" aria-pressed="${!!ui.todayDone}">${ui.todayDone ? 'Hide' : 'Show'} done (${doneN})</button>` : '' })}
        ${isCol('rest') || !lateRows.length ? '' : `<div class="late-box"><h3>${lateRows.length} late</h3>${listCard(lateShown, { keepWhen: true })}${lateRows.length > 3 ? `<button type="button" class="link late-more" data-act="late-more">${ui.lateAll ? 'Show less' : `Show ${lateRows.length - 3} more`}</button>` : ''}</div>`}
        ${isCol('rest') || !shownChips.length && !chips.length ? '' : `<h3 class="tpart">Routines <span class="n">${doneChips} of ${chips.length}</span></h3>${shownChips.length ? `<div class="routines">${shownChips.join('')}</div>` : ''}`}
        ${isCol('rest') || !ui.todayDone || !doneRows.length ? '' : `<h3 class="tpart">Done today</h3>${listCard(doneRows)}`}
        ${isCol('rest') ? '' : partHtml ? partHtml : lateRows.length || chips.length ? '' : `<div class="allclear">${synced ? 'Nothing else today. Enjoy it.' : 'Nothing yet. Calendar events appear once the Shortcut runs.'}</div>`}</section>
      <section aria-label="This week">${head(`This week <span class="n">${weekDays.reduce((n, x) => n + x.rows.length, 0) || ''}</span>`, { key: 'upcoming', add: 'go-meals', addLabel: 'Plan dinners' })}
        ${isCol('upcoming') ? '' : weekDays.length ? weekDays.map((x) => `<div class="tday"><button type="button" class="tday-h" data-act="day" data-date="${x.D}">${esc(x.d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }))}</button>${listCard(x.rows, { keepWhen: true })}</div>`).join('') : '<div class="allclear">Nothing else this week.</div>'}</section>
      ${viewRadar(open, reach)}
      ${undated ? `<button type="button" class="link" data-act="go-list" data-v="tasks">${plural(undated, 'task')} without a date ›</button>` : ''}
    `;
  }

  // Next (or current) trip: countdown, what's left to book, passport check.
  const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const fmtRange = (a, b) => {
    const s = parseDay(a), e = b ? parseDay(b) : null;
    const md = (d) => d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    if (!e) return md(s);
    return s.getMonth() === e.getMonth() ? `${md(s)}–${e.getDate()}` : `${md(s)} – ${md(e)}`;
  };

  // Up to 3 upcoming trips in one card: name, dates, booking status, countdown.
  // Coming up: one line each for upcoming trips (and passport checks), close birthdays
  // beyond this week, and people to catch up with
  function viewRadar(open, reach) {
    const today = startOfDay();
    const line = (icon, cls, text, meta, attrs, extra = '') => `<li class="row rrow"><div class="row-inner">${kindMark(icon, cls)}
      <button type="button" class="row-main" ${attrs}><div class="t t2">${text}</div></button><span class="rmeta">${meta}</span>${extra}</div></li>`;
    const rows = [];
    const trips = (data.trips || []).filter((t) => parseDay(t.end_date || t.start_date) >= today)
      .sort((a, b) => (a.start_date < b.start_date ? -1 : 1)).slice(0, 4);
    const warns = new Map(); // document -> trips it may not cover
    for (const trip of trips) {
      const start = parseDay(trip.start_date), end = parseDay(trip.end_date || trip.start_date);
      const until = daysBetween(today, start);
      const tripAll = data.items.filter((i) => i.trip_id === trip.id);
      const toBook = open.filter((i) => i.trip_id === trip.id);
      // Booking status is known only for trips synced from Wayfare
      const booked = !tripAll.length ? '' : toBook.length ? ` · ${tripAll.length - toBook.length} of ${tripAll.length} booked` : ' · all booked';
      rows.push(line('suitcase', 'k-trip', `${esc(trip.name)}<span class="tdim">${booked}</span>`,
        until > 0 ? `in ${plural(until, 'day')}` : `day ${daysBetween(start, today) + 1} of ${daysBetween(start, end) + 1}`, `data-act="trip-group" data-id="${trip.id}"`));
      // Many countries require 6 months of passport validity after you leave.
      const sixAfter = new Date(end); sixAfter.setMonth(sixAfter.getMonth() + 6);
      for (const d of data.documents || []) if (parseDay(d.expires_on) < sixAfter) { if (!warns.has(d.id)) warns.set(d.id, { d, trips: [] }); warns.get(d.id).trips.push(trip.name); }
    }
    for (const { d, trips: ts } of warns.values()) rows.push(line('suitcase', 'k-trip', `<span class="late">${esc(d.name)} expires ${esc(parseDay(d.expires_on).toLocaleDateString([], { month: 'short', year: 'numeric' }))}</span>`,
      `check ${esc(ts[0])}${ts.length > 1 ? ` +${ts.length - 1}` : ''}`, `data-act="doc" data-id="${d.id}"`));
    // Family and close friends' birthdays 7–30 days out (sooner ones are already in This week)
    for (const p of data.people.filter((p) => inCircle(p) && p.bday_notify !== 0).map((p) => ({ p, b: birthdayIn(p.birthday) })).filter((x) => x.b && x.b.days >= 7 && x.b.days <= 30).sort((a, b) => a.b.days - b.b.days)) {
      rows.push(line('balloon', 'k-bday', `${esc(p.p.name)}'s birthday`, `in ${p.b.days} days`, `data-act="person" data-id="${p.p.id}"`));
    }
    for (const { p, s } of reach) rows.push(line('chat', 'k-people', `Catch up with ${esc(p.name)}`, s.since === null ? 'no talks yet' : `${s.since} days`, `data-act="person" data-id="${p.id}"`,
      `<button type="button" class="check rtalk" data-act="talked" data-id="${p.id}" aria-label="Log that you talked to ${esc(p.name)}"></button>`));
    if (!rows.length) return '';
    return `<section aria-label="Coming up">${head('Coming up', { key: 'radar' })}${isCol('radar') ? '' : `<div class="card"><ul class="list">${rows.join('')}</ul></div>`}</section>`;
  }

  // ---------- weather ----------
  function weatherIcon(text = '') {
    const t = text.toLowerCase();
    const p = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
    if (/thunder/.test(t)) return `<svg viewBox="0 0 24 24" ${p}><path d="M17.5 17a4.5 4.5 0 0 0-1-8.9A6 6 0 0 0 5 9.5 4 4 0 0 0 6 17"/><path d="M13 12l-3 5h4l-3 5"/></svg>`;
    if (/snow|flurr|sleet|ice/.test(t)) return `<svg viewBox="0 0 24 24" ${p}><path d="M17.5 15a4.5 4.5 0 0 0-1-8.9A6 6 0 0 0 5 7.5 4 4 0 0 0 6 15"/><path d="M8 19h.01M12 21h.01M16 19h.01M12 17h.01"/></svg>`;
    if (/rain|shower|drizzle/.test(t)) return `<svg viewBox="0 0 24 24" ${p}><path d="M17.5 15a4.5 4.5 0 0 0-1-8.9A6 6 0 0 0 5 7.5 4 4 0 0 0 6 15"/><path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3"/></svg>`;
    if (/fog|haze|smoke/.test(t)) return `<svg viewBox="0 0 24 24" ${p}><path d="M4 10h16M3 14h18M6 18h12"/></svg>`;
    const night = new Date().getHours() >= 18 || new Date().getHours() < 6;
    if (night && /clear/.test(t)) return `<svg viewBox="0 0 24 24" ${p}><path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/></svg>`;
    if (/cloud|overcast/.test(t) && !/partly|mostly sunny|mostly clear/.test(t)) return `<svg viewBox="0 0 24 24" ${p}><path d="M17.5 19a4.5 4.5 0 0 0-1-8.9A6 6 0 0 0 5 11.5 4 4 0 0 0 6 19z"/></svg>`;
    if (/partly|mostly/.test(t)) return `<svg viewBox="0 0 24 24" ${p}><path d="M8 3v1M3.5 5.5l.7.7M2 10h1M12.5 5.5l-.7.7"/><path d="M5.6 12A4 4 0 1 1 12 7.2"/><path d="M17.5 20a4 4 0 0 0-.8-7.9A5 5 0 0 0 7 13.5 3.5 3.5 0 0 0 7.5 20z"/></svg>`;
    if (/night|clear/.test(t) && new Date().getHours() >= 18) return `<svg viewBox="0 0 24 24" ${p}><path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/></svg>`;
    return `<svg viewBox="0 0 24 24" ${p}><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`;
  }

  function viewWeather() {
    if (!weather) return '';
    if (!weather.configured) return `<a class="link" href="#settings" style="padding:0;margin-top:-10px">+ Add your weather</a>`;
    if (weather.error || !weather.now) return '';
    const day = weather.periods.find((x) => x.day), night = weather.periods.find((x) => !x.day);
    const rain = (day && day.rain) || weather.now.rain;
    return `<a class="weather" href="weather://" aria-label="Weather. Open the Weather app">
      <span class="wicon" aria-hidden="true">${weatherIcon(weather.now.text)}</span>
      <span class="wnow">${esc(weather.now.temp)}°</span>
      <strong class="wcond">${esc(weather.now.text)}</strong>
      <span class="wrange">${[day && night ? `${esc(day.temp)}°/${esc(night.temp)}°` : day ? `High ${esc(day.temp)}°` : night ? `Low ${esc(night.temp)}°` : '', rain ? `${esc(rain)}% rain` : ''].filter(Boolean).join(' · ')}</span>
    </a>`;
  }

  // Medications are tasks (kind "med"). The medication lists still read data.meds / data.med_logs,
  // so build those from the tasks in the shape they expect.
  function medsFromTasks() {
    const mine = (data.tasks || []).filter((t) => t.kind === 'med'); // yours, and any shared with you
    data.meds = mine.map((t) => { const sch = TK.asSchedule(t) || { once: 1, start_date: t.date }; const d = t.details || {};
      return { id: t.id, task: t, name: t.title, dose: d.dose || null, notes: d.notes || null, ...sch, times: sch.times || t.time || '08:00', remind: t.nag ? 'hourly' : 'none', active: 1 }; });
    const ids = new Set(mine.map((t) => t.id));
    data.med_logs = (data.task_log || []).filter((l) => ids.has(l.task_id) && l.occ.length > 10)
      .map((l) => ({ med_id: l.task_id, date: l.occ.slice(0, 10), slot: l.occ.slice(11), status: l.status === 'skipped' ? 'skipped' : 'taken', taken_at: l.at }));
  }

  // Everyday tasks are tasks (kind "task"). Today, All, trips and search still read data.items, so
  // build those in the old item shape. due_at = the occurrence due now (9:00 means "no time").
  function itemsFromTasks() {
    const today = todayYmd(), dayAgo = Date.now() - DAY, logs = data.task_log || [];
    data.items = (data.tasks || []).filter((t) => t.kind === 'task' && !t.archived).map((t) => {
      const d = t.details || {}; const o = TK.todoOcc(t, logs, today);
      const oneOff = !t.repeat || t.repeat === 'never';
      const done = !o || (oneOff && !!o.log);
      let due = null;
      if (o && o.date) { const x = parseDay(o.date); const [h, m] = (o.time || '09:00').split(':').map(Number); x.setHours(h, m, 0, 0); due = x.toISOString(); }
      const last = logs.filter((l) => l.task_id === t.id).sort((a, z) => z.at.localeCompare(a.at))[0];
      return { id: t.id, task: t, title: t.title, notes: d.notes || null, area: d.area || null, kind: d.note ? 'note' : 'task', due_at: due,
        nag: t.nag ? t.nag_mode : d.silent ? 'none' : 'once', repeat: oneOff ? null : t.repeat, top3: d.top3 ? 1 : 0, person_id: d.person_id || null,
        status: done ? 'done' : 'open', snooze_until: t.snooze_until, source: d.source || 'manual',
        external_id: (t.legacy_ref || '').startsWith('x:') ? t.legacy_ref.replace(/^x:(u\d+:)?/, '') : null,
        created_at: t.created_at, done_at: done && last ? last.at : null, user_id: t.user_id, shared: t.shared, trip_id: d.trip_id || null };
    }).filter((i) => i.status === 'open' || (i.done_at && Date.parse(i.done_at) > dayAgo) || i.trip_id)
      .sort((a, z) => (!a.due_at - !z.due_at) || String(a.due_at).localeCompare(String(z.due_at)));
  }

  // ---------- tasks (the one task model; see docs/tasks-design.md) ----------
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const myHabits = () => (data.tasks || []).filter((t) => t.kind === 'habit'); // yours, and any shared with you
  const taskById = (id) => (data.tasks || []).find((t) => t.id === id);
  const taskLog = (t) => (data.task_log || []).filter((l) => l.task_id === t.id);
  const TASK_MAIN = { habit: 'Done', task: 'Done', med: 'Taken', birthday: 'Wished them', pdate: 'Done', catchup: 'Talked' };
  const TASK_ICON = { habit: 'repeat', task: 'check', med: 'pill', birthday: 'balloon', pdate: 'heart', catchup: 'chat' };
  const TASK_NOUN = { habit: 'routine', task: 'task', med: 'medication', birthday: 'birthday', pdate: 'date', catchup: 'catch-up' };
  const PEOPLE_KINDS = ['birthday', 'pdate', 'catchup'];
  // Catch-ups float: due N days after you last talked. Streak = talks in a row, each within
  // the check-in window (plus 3 days' grace) of the one before, and the latest one still current.
  function catchupStreak(t) {
    const every = (t.details && t.details.every) || 30;
    const days = [...new Set(taskLog(t).filter((l) => l.status !== 'skipped').map((l) => l.occ.slice(0, 10)))].sort().reverse();
    const gap = (a, b) => Math.round((parseDay(a) - parseDay(b)) / 864e5);
    let current = 0, best = 0, run = 0;
    for (let i = 0; i < days.length; i++) { run = i && gap(days[i - 1], days[i]) <= every + 3 ? run + 1 : 1; best = Math.max(best, run); }
    if (days.length && gap(todayYmd(), days[0]) <= every + 3) { current = 1; for (let i = 1; i < days.length && gap(days[i - 1], days[i]) <= every + 3; i++) current++; }
    return { current, best };
  }
  const dayLabel = (d) => { const t = todayYmd(); if (d === t) return 'Today'; if (d === TK.addDays(t, 1)) return 'Tomorrow'; if (d === TK.addDays(t, -1)) return 'Yesterday'; return parseDay(d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); };

  // The occurrence the main button acts on: today's first one not done, a missed one-off,
  // or the next one coming up.
  function taskOcc(t) {
    const today = todayYmd();
    if (t.kind === 'task') return TK.todoOcc(t, data.task_log || [], today);
    const logs = new Map(taskLog(t).map((l) => [l.occ, l]));
    const list = TK.occurrencesOn(t, today).map((tm) => ({ date: today, time: tm, key: TK.occKey(today, tm) }));
    if (list.length) { const o = list.find((x) => !logs.get(x.key)) || list[list.length - 1]; return { ...o, log: logs.get(o.key) || null }; }
    if ((!t.repeat || t.repeat === 'never') && t.date) { const key = TK.occKey(t.date, t.time || ''); return { date: t.date, time: t.time || '', key, log: logs.get(key) || null }; }
    if (t.kind === 'med') { // yesterday's dose that was never logged comes before the next one
      const y = TK.addDays(today, -1); const tm = TK.occurrencesOn(t, y).find((x) => !logs.get(TK.occKey(y, x)));
      if (tm) return { date: y, time: tm, key: TK.occKey(y, tm), log: null, late: true };
    }
    if (t.kind === 'birthday' || t.kind === 'pdate') {
      for (let i = 1; i <= 3; i++) { const d = TK.addDays(today, -i); if (TK.isDueOn(t, d)) { const key = TK.occKey(d, ''); if (!logs.get(key)) return { date: d, time: '', key, log: null, late: true }; break; } }
    }
    const next = t.date ? TK.nextDate(t, today) : null;
    if (!next) return null;
    const tm = TK.occurrencesOn(t, next)[0] || '';
    const key = TK.occKey(next, tm);
    return { date: next, time: tm, key, log: logs.get(key) || null, future: true };
  }
  const streakOf = (t) => (t.kind === 'catchup' ? catchupStreak(t) : TK.streak(t, taskLog(t), todayYmd()));
  const flame = (n) => (n ? `<span class="tk-fire" aria-label="${n}-time streak">${n} 🔥</span>` : ''); // no badge until there's a streak

  async function taskDo(t, status, occ = taskOcc(t)) {
    if (!occ) return;
    await api(`/api/tasks/${t.id}/log`, { body: { occ: occ.key, status } });
    await refresh();
    const s = streakOf(taskById(t.id) || t).current;
    toast(status === 'skipped' ? 'Skipped' : status === 'undo' ? 'Undone' : s > 1 ? `Nice: ${s} in a row 🔥` : 'Done',
      status === 'undo' ? null : async () => { await api(`/api/tasks/${t.id}/log`, { body: { occ: occ.key, status: 'undo' } }); await refresh(); });
  }

  function openTask(t0, { occ: forcedOcc = null } = {}) {
    const isNew = !t0.id;
    const t = { kind: 'task', repeat: 'never', nag: 0, nag_mode: 'hourly', date: todayYmd(), time: null, details: {}, ...t0 };
    const details = t.details || {};
    const occ = isNew ? null : forcedOcc || taskOcc(t);
    const st = isNew ? { current: 0, best: 0 } : streakOf(t);
    const isPeople = PEOPLE_KINDS.includes(t.kind);
    const person = isPeople && details.person_id ? data.people.find((x) => x.id === details.person_id) : null;
    const done = occ && occ.log && occ.log.status !== 'skipped';
    const mainLabel = details.source === 'wayfare' ? 'Booked' : t.kind === 'med' && occ && occ.future ? `Taken early (for ${dayLabel(occ.date)})` : t.kind === 'med' && occ && occ.late ? `Took it ${occ.date === TK.addDays(todayYmd(), -1) ? 'yesterday' : dayLabel(occ.date)}` : TASK_MAIN[t.kind] || 'Done';
    const status = isNew ? '' : !t.date ? (done ? 'No date · done' : 'No date') : occ ? `${occ.future ? 'Next: ' : occ.late ? `${t.kind === 'task' && occ.date < TK.addDays(todayYmd(), -1) ? daysLate(daysBetween(parseDay(occ.date), new Date())) : 'Late'} · ` : ''}${dayLabel(occ.date)}${occ.time ? ` ${fmtSlot(occ.time)}` : ''}${done ? ' · done' : occ.log ? ' · skipped' : ''}` : 'Finished';
    // Custom repeat uses the same chip picker as medications
    const cst = medState({ id: t.repeat === 'custom' ? 1 : 0, ...(t.repeat === 'custom' && t.custom ? { freq: t.custom.freq, interval_n: t.custom.interval_n, weekdays: t.custom.weekdays, month_days: t.custom.month_days, times: t.custom.times || t.time || '08:00', dose_times: t.custom.dose_times ? JSON.stringify(t.custom.dose_times) : null } : { times: t.time || '08:00' }), start_date: t.date || todayYmd() });
    const users = data.users || [];
    const opt = (list, sel) => list.map(([v, l]) => `<option value="${v}"${String(sel) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('');
    const sw = (name, on, label) => `<label class="tk-row"><span>${label}</span><input type="checkbox" class="tk-switch" name="${name}"${on ? ' checked' : ''}></label>`;
    const recent = isNew ? [] : t.kind === 'catchup'
      ? taskLog(t).filter((l) => l.status !== 'skipped').sort((a, z) => a.occ.localeCompare(z.occ)).slice(-14).map((l) => ({ key: l.occ, d: l.occ.slice(0, 10), time: '', status: 'done' }))
      : TK.recent(t, taskLog(t), todayYmd(), 14);
    const lastDone = isNew ? null : taskLog(t).filter((l) => l.status !== 'skipped').sort((a, z) => z.occ.localeCompare(a.occ))[0];
    sheet.innerHTML = `<form method="dialog" class="tk-sheet">
      <div class="tk-head"><span class="tk-icon">${kindMark(TASK_ICON[t.kind] || 'check', { habit: 'k-habit', med: 'k-med', birthday: 'k-bday', pdate: 'k-people', catchup: 'k-people' }[t.kind] || 'k-task')}</span>
        <div class="tk-title"><h3>${isNew ? `New ${TASK_NOUN[t.kind] || 'task'}` : esc(t.title)}${!isNew && details.dose ? ` <span class="tk-dose">${esc(details.dose)}</span>` : ''}</h3>${status ? `<p class="sub">${esc(status)}</p>` : ''}</div>
        ${isNew ? '' : flame(st.current)}</div>
      ${isNew || !occ ? '' : `<div class="tk-main">
        ${done ? `<button type="button" class="btn ok big" data-tk="undo">✓ ${esc(mainLabel)} · Undo</button>` : `<button type="button" class="btn dark big" data-tk="done">${esc(mainLabel)}</button>`}
        ${done ? '' : t.kind === 'catchup' ? '<div class="btns2"><button type="button" class="btn ghost" data-tk="snooze7">Not now (1 week)</button></div>' : `<div class="btns2"><button type="button" class="btn ghost" data-tk="skip">${t.kind === 'med' ? 'Skip this dose' : `Skip${occ.future || (t.repeat || 'never') === 'never' ? '' : ' this time'}`}</button>${t.nag ? '<button type="button" class="btn ghost" data-tk="snooze">Snooze 1h</button>' : ''}</div>`}
      </div>`}
      ${t.kind === 'med' && !isNew ? `<div class="btns2 tk-focus"><button type="button" class="pbtn" data-med-earlier aria-expanded="false">Took a dose on an earlier day…</button></div>
      <div class="tk-group med-earlier" hidden>
        <label class="tk-row"><span>Day</span><select name="me_day"></select></label>
        <label class="tk-row"><span>Dose</span><select name="me_slot"></select></label>
        <div class="tk-row" style="justify-content:flex-end"><button type="button" class="btn dark" data-med-log>Log as taken</button></div>
      </div>` : ''}
      ${t.kind === 'habit' && !isNew ? `<div class="btns2 tk-focus"><button type="button" class="pbtn" data-habit-earlier aria-expanded="false">Did it on an earlier day…</button></div>
      <div class="tk-group med-earlier habit-earlier" hidden>
        <label class="tk-row"><span>Day</span><select name="he_day"></select></label>
        <label class="tk-row" data-he-slotrow><span>Time</span><select name="he_slot"></select></label>
        <div class="tk-row" style="justify-content:flex-end"><button type="button" class="btn dark" data-habit-log>Log as done</button></div>
      </div>` : ''}
      ${t.kind === 'catchup' && person ? `<div class="btns2 tk-focus"><button type="button" class="pbtn" data-talk-earlier aria-expanded="false">Talked on an earlier day…</button></div>${earlierPicker()}` : ''}
      ${isPeople ? `<div class="lbl">Details</div>
      <div class="tk-group">
        <button type="button" class="tk-row tk-link" data-tk="person"><span>${kindMark('heart')} ${esc(person ? person.name : 'Person')}</span><span class="meta">Open ›</span></button>
        ${t.kind === 'pdate' && details.label ? `<div class="tk-row"><span>Occasion</span><span class="meta">${esc(details.label)}</span></div>` : ''}
        <label class="tk-row tk-in"><span>Notes</span><input name="notes" value="${esc(details.notes || '')}" maxlength="300" placeholder="Optional"></label>
        <input type="hidden" name="title" value="${esc(t.title)}">
      </div>
      <div class="lbl">Schedule</div>
      <div class="tk-group">
        <div class="tk-row"><span>${kindMark('repeat')} ${t.kind === 'catchup' ? everyText(details.every) : `Every year on ${esc(parseDay(t.date).toLocaleDateString([], { month: 'long', day: 'numeric' }))}`}</span>
          <span class="meta">${t.kind === 'catchup' ? `next ${esc(dayLabel(t.date))}` : ''}</span></div>
        <button type="button" class="tk-row tk-link" data-tk="person"><span class="meta">Change it on ${esc(person ? person.name.split(' ')[0] : 'their')}'s page</span><span class="meta">›</span></button>
        <input type="checkbox" name="has_date" checked hidden><input type="checkbox" name="has_time" hidden><select name="repeat" hidden><option value="${esc(t.repeat)}" selected></option></select><input name="date" value="${esc(t.date)}" hidden><input name="time" hidden>
        <div class="tk-custom" data-tkshow="custom" hidden><div class="mpresets"></div><div class="mpanel"></div><p class="msum"></p></div>
      </div>` : `<div class="lbl">Details</div>
      <div class="tk-group">
        <label class="tk-row tk-in"><span>Name</span><input name="title" value="${esc(t.title || '')}" required maxlength="120" placeholder="${{ habit: 'Workout', med: 'Vitamin D' }[t.kind] || 'Call the plumber'}"></label>
        ${t.kind === 'med' ? `<label class="tk-row tk-in"><span>Dose</span><input name="dose" value="${esc(details.dose || '')}" maxlength="60" placeholder="10 mg"></label>` : ''}
        <label class="tk-row tk-in"><span>Notes</span><input name="notes" value="${esc(details.notes || '')}" maxlength="${t.kind === 'task' ? 2000 : 300}" placeholder="Optional"></label>
        ${t.kind === 'task' ? `<label class="tk-row"><span>Area</span><select name="area">${opt([['', 'None'], ...Object.entries(AREAS)], details.area || '')}</select></label>
        ${data.people.length ? `<label class="tk-row"><span>Person</span><select name="person_id">${opt([['', 'None'], ...data.people.slice(0, 2000).map((p) => [p.id, p.name])], details.person_id || '')}</select></label>` : ''}
        ${(data.trips || []).length || details.trip_id ? `<label class="tk-row"><span>Trip</span><select name="trip_id">${opt([['', 'None'], ...(data.trips || []).map((tr) => [tr.id, tr.name])], details.trip_id || '')}</select></label>` : ''}
        ${sw('top3', !!details.top3, 'Top 3 today')}` : ''}
      </div>
      `}${isPeople ? '' : `<div class="lbl">Schedule</div>
      <div class="tk-group">
        ${sw('has_date', !!t.date, `${kindMark('calendar')} Date`)}
        <label class="tk-row tk-sub" data-tkshow="date"><span data-onlabel>${(t.repeat || 'never') === 'never' ? 'On' : 'Starts'}</span><input type="date" name="date" value="${esc(t.date || todayYmd())}"></label>
        ${sw('has_time', !!t.time, `${kindMark('clock')} Time`)}
        <label class="tk-row tk-sub" data-tkshow="time"><span>At</span><input type="time" name="time" value="${esc(t.time || '08:00')}"></label>
        <label class="tk-row" data-tkshow="date"><span>${kindMark('repeat')} Repeat</span><select name="repeat">${opt(TK.REPEATS, t.repeat || 'never')}</select></label>
        <div class="tk-custom" data-tkshow="custom"><div class="mpresets chips-wrap"></div><div class="mpanel"></div><p class="msum"></p></div>
      </div>`}
      <div class="lbl">Reminders</div>
      ${t.kind === 'birthday' ? `<div class="tk-group"><input type="checkbox" name="nag" hidden${t.nag ? ' checked' : ''}><a class="tk-row tk-link" href="#settings" data-sheet="close"><span class="meta">${t.nag ? 'Hourly on the day until wished' : 'No hourly reminder'} · set by circle in Settings</span><span class="meta">›</span></a></div>` : `<div class="tk-group">
        ${sw('nag', !!t.nag, 'Nag until done')}
        ${t.kind === 'task' ? `<p class="hint tk-hint" data-tkshow="nagoff">${details.silent && t.date ? 'Off: no alerts.' : 'Off: one alert when it’s due.'}</p>` : ''}
        <label class="tk-row tk-sub" data-tkshow="nag"><span>How often</span><select name="nag_mode">${opt([['hourly', 'Hourly'], ['daily', 'Daily'], ...(t.kind === 'task' || t.nag_mode === 'weekly' ? [['weekly', 'Weekly']] : [])], t.nag_mode || 'hourly')}</select></label>
        ${t.kind === 'habit' || t.kind === 'med' ? `<label class="tk-row tk-sub" data-tkshow="naguntil"><span>Until</span><input type="time" name="nag_until" value="${esc(details.nag_until || '')}" aria-label="Stop reminding at"></label>
        <p class="hint tk-hint" data-tkshow="naguntil">No reminders from this time on. Leave empty to remind all day.</p>` : ''}
        <label class="tk-row tk-sub" data-tkshow="nagday"><span>On</span><select name="nag_dow">${opt(WEEKDAY_NAMES.map((d, i) => [i, d]), t.nag_dow ?? 1)}</select></label>
        <label class="tk-row tk-sub" data-tkshow="nagtime"><span>At</span><input type="time" name="nag_time" value="${esc(t.nag_time || '09:00')}"></label>
        ${users.length > 1 ? `<label class="tk-row" data-tkshow="nag"><span>For</span><select name="remind_to">${opt([...[...users].sort((a, z) => (data.me && z.id === data.me.id) - (data.me && a.id === data.me.id)).map((u) => [u.id === (t.user_id || (data.me || {}).id) ? '' : u.id, data.me && u.id === data.me.id ? 'Me' : u.name]), [0, 'Both of us']], t.remind_to ?? '')}</select></label>` : ''}
        ${users.length > 1 && t.kind !== 'habit' ? sw('shared', !!t.shared, `Shared with ${esc(others().map((u) => u.name).join(', '))}`) : ''}
      </div>`}
      ${isNew ? '' : `<div class="lbl">History</div>
      <div class="tk-group">
        <div class="tk-strip" role="img" aria-label="Recent: ${recent.filter((r) => r.status === 'done' || r.status === 'partial').length} of ${recent.length} done">${recent.map((r) => `<i class="${r.status}" title="${esc(dayLabel(r.d))}${r.time ? ` ${fmtSlot(r.time)}` : ''}: ${r.status}"></i>`).join('')}</div>
        <div class="tk-row"><span class="meta">${lastDone ? `Last done ${esc(dayLabel(lastDone.occ.slice(0, 10)))}` : 'Not done yet'} · best ${st.best}</span><button type="button" class="link" data-tk="all">All ›</button></div>
        <div class="tk-all" hidden>${taskLog(t).sort((a, z) => z.occ.localeCompare(a.occ)).slice(0, 60).map((l) => `<div class="tk-row"><span>${esc(dayLabel(l.occ.slice(0, 10)))}${l.occ.length > 10 ? ` ${fmtSlot(l.occ.slice(11))}` : ''} · ${l.status === 'skipped' ? 'skipped' : 'done'}</span><button type="button" class="pbtn icon" data-tkdel="${esc(l.occ)}" aria-label="Remove this entry">×</button></div>`).join('') || '<div class="tk-row meta">Nothing yet</div>'}</div>
      </div>`}
      <div class="actions">${isNew ? '' : '<button type="button" class="btn danger" data-tk="remove">Delete</button>'}<span class="grow"></span>
        <button type="button" class="btn ghost" data-sheet="close">${isNew ? 'Cancel' : 'Close'}</button><button type="submit" class="btn dark">Save</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    const show = () => {
      const has = (n) => form[n] && form[n].checked;
      const mode = form.nag_mode ? form.nag_mode.value : ''; // birthdays have no "How often"
      const vis = { date: has('has_date'), time: has('has_date') && has('has_time') && form.repeat.value !== 'custom', custom: has('has_date') && form.repeat.value === 'custom',
        nag: has('nag'), nagoff: !has('nag') && has('has_date'), nagday: has('nag') && mode === 'weekly', nagtime: has('nag') && mode !== 'hourly', naguntil: has('nag') && mode === 'hourly' };
      form.querySelectorAll('[data-tkshow]').forEach((el) => { el.hidden = !vis[el.dataset.tkshow]; });
      const tr = form.querySelector('label.tk-row:has([name="has_time"])'); if (tr) tr.hidden = !vis.date || form.repeat.value === 'custom';
      const on = form.querySelector('[data-onlabel]'); if (on) on.textContent = form.repeat.value === 'never' ? 'On' : 'Starts'; // a repeating task's date is when it starts
    };
    const drawCustom = () => {
      const box = form.querySelector('.tk-custom');
      const count = { '2day': cst.dayTimes.length, '2week': cst.days.length, '2month': cst.dates.length };
      box.querySelector('.mpresets').innerHTML = MED_PRESETS.map(([k, v]) => `<button type="button" class="chip-btn" role="radio" aria-checked="${cst.p === k}" data-mp="${k}">${cst.p === k && count[k] > 2 ? v.replace('2×', `${count[k]}×`) : v}</button>`).join('');
      box.querySelector('.mpanel').innerHTML = medPanel(cst);
      box.querySelector('.msum').textContent = medSummary(cst);
    };
    const pickedAs = () => JSON.stringify(medPickerSchedule(cst, ''));
    const pickedBefore = pickedAs();
    drawCustom(); bindMedPicker(form.querySelector('.tk-custom'), cst, drawCustom);
    form.addEventListener('change', (e) => { if (['has_date', 'has_time', 'repeat', 'nag', 'nag_mode'].includes(e.target.name)) show();
      if (e.target.name === 'remind_to' && e.target.value !== '' && form.shared) form.shared.checked = true; }); // they can only be reminded of what they can see
    show();
    if (t.kind === 'catchup' && person) bindEarlier(form, person, () => sheet.close());
    // Earlier dose: the last 7 days that had a dose scheduled, then that day's dose times
    const earlyBtn = form.querySelector('[data-med-earlier]');
    if (earlyBtn) {
      const box = form.querySelector('.med-earlier'), daySel = form.me_day, slotSel = form.me_slot;
      const med = (data.meds || []).find((x) => x.id === t.id);
      const days = med ? Array.from({ length: 7 }, (_, i) => TK.addDays(todayYmd(), -(i + 1))).filter((d) => slotsOn(med, d).length) : [];
      const logged = (d, slot) => (data.med_logs || []).find((l) => l.med_id === t.id && l.date === d && l.slot === slot);
      const fillSlots = () => { const d = daySel.value; slotSel.innerHTML = (med ? slotsOn(med, d) : []).map((slot) => { const l = logged(d, slot);
        return `<option value="${slot}">${esc(fmtSlot(slot))}${l ? ` · already ${l.status === 'skipped' ? 'skipped' : 'taken'}` : ''}</option>`; }).join('');
        const open1 = (med ? slotsOn(med, d) : []).find((slot) => !logged(d, slot)); if (open1) slotSel.value = open1; }; // start on the first dose not logged yet
      daySel.innerHTML = days.map((d, i) => `<option value="${d}">${i === 0 && d === TK.addDays(todayYmd(), -1) ? 'Yesterday' : esc(parseDay(d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}</option>`).join('');
      if (!days.length) { earlyBtn.disabled = true; earlyBtn.textContent = 'No doses scheduled in the last week'; }
      else fillSlots();
      daySel.onchange = fillSlots;
      earlyBtn.onclick = () => { box.hidden = !box.hidden; earlyBtn.setAttribute('aria-expanded', String(!box.hidden)); };
      form.querySelector('[data-med-log]').onclick = async () => {
        if (!daySel.value || !slotSel.value) return;
        sheet.dataset.dirty = ''; sheet.close();
        await logMed(t.id, slotSel.value, 'taken', daySel.value).catch((err) => toast(err.message));
      };
    }
    // Earlier day for a habit: the last 7 days it was due, then that day's times (if it repeats more than once a day)
    const habBtn = form.querySelector('[data-habit-earlier]');
    if (habBtn) {
      const box = form.querySelector('.habit-earlier'), daySel = form.he_day, slotSel = form.he_slot, slotRow = form.querySelector('[data-he-slotrow]');
      const logs = new Map(taskLog(t).map((l) => [l.occ, l]));
      const days = Array.from({ length: 7 }, (_, i) => TK.addDays(todayYmd(), -(i + 1))).filter((d) => (!t.date || d >= t.date) && TK.isDueOn(t, d));
      const times = (d) => { const list = TK.occurrencesOn(t, d); return list.length ? list : ['']; };
      const fillSlots = () => { const d = daySel.value, list = times(d);
        slotSel.innerHTML = list.map((tm) => { const l = logs.get(TK.occKey(d, tm));
          return `<option value="${esc(tm)}">${tm ? esc(fmtSlot(tm)) : 'Any time'}${l ? ` · already ${l.status === 'skipped' ? 'skipped' : 'done'}` : ''}</option>`; }).join('');
        slotRow.hidden = list.length < 2;
        const open1 = list.find((tm) => !logs.get(TK.occKey(d, tm))); if (open1 !== undefined) slotSel.value = open1; };
      daySel.innerHTML = days.map((d, i) => { const missed = times(d).some((tm) => { const l = logs.get(TK.occKey(d, tm)); return !l || l.status === 'skipped'; });
        return `<option value="${d}">${i === 0 && d === TK.addDays(todayYmd(), -1) ? 'Yesterday' : esc(parseDay(d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}${missed ? '' : ' · done'}</option>`; }).join('');
      if (!days.length) { habBtn.disabled = true; habBtn.textContent = 'Not due in the last week'; }
      else fillSlots();
      daySel.onchange = fillSlots;
      habBtn.onclick = () => { box.hidden = !box.hidden; habBtn.setAttribute('aria-expanded', String(!box.hidden)); };
      form.querySelector('[data-habit-log]').onclick = async () => {
        if (!daySel.value) return;
        sheet.dataset.dirty = ''; sheet.close();
        await taskDo(t, 'done', { key: TK.occKey(daySel.value, slotSel.value || '') }).catch((err) => toast(err.message));
      };
    }
    form.querySelectorAll('[data-tk]').forEach((b) => { b.onclick = async () => {
      const a = b.dataset.tk;
      try {
        if (a === 'done' && t.kind === 'catchup') { sheet.close(); await logTalk(person || { id: details.person_id, name: details.first || 'them' }, 'talked'); }
        else if (a === 'done' || a === 'skip') { sheet.close(); await taskDo(t, a === 'done' ? 'done' : 'skipped', occ); }
        else if (a === 'undo') { await taskDo(t, 'undo', occ); openTask(taskById(t.id)); }
        else if (a === 'snooze') { await api(`/api/tasks/${t.id}/snooze`, { body: { minutes: 60 } }); sheet.close(); await refresh(); toast('Snoozed 1 hour'); }
        else if (a === 'snooze7') { await api(`/api/tasks/${t.id}/snooze`, { body: { minutes: 7 * 1440 } }); sheet.close(); await refresh(); toast('Reminders paused for a week'); }
        else if (a === 'person') { if (person) openPerson(person); }
        else if (a === 'all') { const box = form.querySelector('.tk-all'); box.hidden = !box.hidden; }
        else if (a === 'remove') { if (!confirm(`Delete "${t.title}"? Its history is kept in backups.`)) return; await api(`/api/tasks/${t.id}`, { method: 'DELETE' }); sheet.close(); await refresh(); toast('Deleted'); }
      } catch (err) { toast(err.message); }
    }; });
    form.querySelectorAll('[data-tkdel]').forEach((b) => { b.onclick = async () => {
      try { await api(`/api/tasks/${t.id}/log`, { body: { occ: b.dataset.tkdel, status: 'undo' } }); await refresh(); openTask(taskById(t.id)); } catch (err) { toast(err.message); }
    }; });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const hasDate = !!form.has_date.checked, repeat = hasDate ? f.get('repeat') : 'never';
      if (t.kind === 'med' && (!hasDate || (repeat !== 'custom' && !form.has_time.checked))) { toast('Medications need a date and a time'); return; }
      const body = { kind: t.kind, title: f.get('title').trim(), details: { ...details, notes: f.get('notes').trim() || undefined, ...(f.has('dose') ? { dose: f.get('dose').trim() || undefined } : {}), ...(f.has('nag_until') ? { nag_until: f.get('nag_until') || undefined } : {}),
        ...(t.kind === 'task' ? { area: f.get('area') || undefined, person_id: +f.get('person_id') || undefined, trip_id: f.has('trip_id') ? +f.get('trip_id') || undefined : details.trip_id, top3: form.top3.checked ? 1 : undefined } : {}) },
        date: hasDate ? f.get('date') : null, time: hasDate && form.has_time.checked && repeat !== 'custom' ? f.get('time') : null, repeat, custom: null,
        nag: form.nag.checked ? 1 : 0, nag_mode: f.get('nag_mode'), nag_time: f.get('nag_time'), nag_dow: +f.get('nag_dow') };
      if (f.has('remind_to')) body.remind_to = f.get('remind_to') === '' ? null : +f.get('remind_to');
      if (form.shared) body.shared = form.shared.checked ? 1 : 0;
      if (repeat === 'custom') {
        const sch = medPickerSchedule(cst, body.date);
        if (sch.error) { toast(sch.error); return; }
        body.custom = { freq: sch.freq, interval_n: sch.interval_n, weekdays: sch.weekdays, month_days: sch.month_days, times: sch.times, dose_times: sch.dose_times };
        // Repeat left as it was: keep it exactly (one with no time must not pick up the picker's 8am)
        if (t.repeat === 'custom' && t.custom && pickedAs() === pickedBefore) body.custom = t.custom;
        if (sch.start_date) body.date = sch.start_date;
      }
      if (!body.title) { toast('Give it a name'); return; }
      try {
        if (isNew) await api('/api/tasks', { body }); else await api(`/api/tasks/${t.id}`, { method: 'PATCH', body });
        sheet.close(); await refresh(); toast('Saved');
      } catch (err) { toast(err.message); }
    };
    showSheet();
  }

  // ---------- habits (tasks of kind "habit") ----------
  function openHabits() {
    const rows = myHabits().map((t) => { const s = streakOf(t);
      return `<li class="row"><button type="button" class="row-main" data-hopen="${t.id}"><div class="t">${esc(t.title)}</div><div class="meta">${esc(TK.describeRepeat(t))}${t.nag ? ` · ${esc(TK.describeNag(t))}` : ''} · best ${s.best}</div></button>${flame(s.current)}</li>`; }).join('');
    sheet.innerHTML = `<form method="dialog">
      <h3>Routines</h3>
      <p class="sub">Things you want to keep up. Tap one on Today to check it off; press and hold it for its streak, history and schedule.</p>
      ${rows ? `<div class="card no-when"><ul class="list">${rows}</ul></div>` : ''}
      <div class="actions"><span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Close</button><button type="button" class="btn dark" data-hnew="1">Add a routine</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    form.querySelector('[data-sheet="close"]').onclick = () => sheet.close();
    form.querySelector('[data-hnew]').onclick = () => openTask({ kind: 'habit', repeat: 'daily' });
    form.querySelectorAll('[data-hopen]').forEach((b) => { b.onclick = () => openTask(taskById(+b.dataset.hopen)); });
    showSheet();
  }

  // ---------- meals ----------
  const MEAL_KINDS = { cook: 'Cooking', out: 'Eating out', leftovers: 'Leftovers', skip: 'No dinner needed' };
  const mealFor = (date) => (data.meals || []).find((x) => x.date === date) || null;
  const mealLine = (ml) => !ml ? '' : ml.kind === 'cook' ? ml.title : ml.kind === 'out' ? `Eating out${ml.title ? ` · ${ml.title}` : ''}` : ml.kind === 'leftovers' ? `Leftovers${ml.title ? ` · ${ml.title}` : ''}` : 'No dinner needed';
  // Evening calendar plans that might replace dinner at home (3pm or later, or all-day)
  const eveningPlans = (date) => {
    const d0 = parseDay(date), d1 = plusDays(d0, 1);
    return data.events.filter((e) => !(e.pref && e.pref.hidden) && !e.all_day && new Date(e.start_at) >= d0 && new Date(e.start_at) < d1 && new Date(e.start_at).getHours() >= 15);
  };
  // Meal weeks run Sunday through Saturday; planning starts over each Sunday.
  const mealWeekDays = (offset = 0) => { const s0 = startOfDay(); s0.setDate(s0.getDate() - s0.getDay() + offset * 7);
    return Array.from({ length: 7 }, (_, i) => { const d = new Date(s0); d.setDate(d.getDate() + i); return d; }); };
  const nightsLeftThisWeek = () => mealWeekDays(0).map(ymd).filter((d) => d >= todayYmd() && !mealFor(d)).length;
  const mealIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 3v8a3 3 0 0 0 6 0V3M7 3v18M17 21V3c-2 1.5-3 4-3 7s1 4 3 4"/></svg>';

  function viewMeals() {
    const days = mealWeekDays(ui.mealWeek);
    const left = days.filter((d) => ymd(d) >= todayYmd() && !mealFor(ymd(d))).length;
    const range = `${days[0].toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${days[6].toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
    const rows = days.map((d) => {
      const date = ymd(d), ml = mealFor(date), plans = eveningPlans(date);
      const meta = [ml && ml.notes ? esc(ml.notes) : '', plans.length ? `Plans: ${esc(plans.map((p) => `${p.title} ${fmtTime(p.start_at)}`).join(', '))}` : '', ml && ml.link ? 'recipe' : ''].filter(Boolean).join(' · ');
      const isToday = date === todayYmd();
      const past = date < todayYmd();
      return `<li class="row${past ? ' past' : ''}${ui.mealSaved === date ? ' just-saved' : ''}"><span class="when">${isToday ? 'Today' : esc(weekday(d))}<br><span style="font-weight:500">${d.getDate()}</span></span>
        <button type="button" class="row-main" data-act="meal-open" data-date="${date}">
          <div class="t${ml ? '' : ' muted-t'}">${ml ? esc(mealLine(ml)) : 'Not planned'}</div>${meta ? `<div class="meta">${meta}</div>` : ''}
        </button></li>`;
    }).join('');
    return `
      <header class="head-row"><h1>Dinners</h1><a class="link" href="#today">Done</a></header>
      <div class="seg3 seg2" role="group" aria-label="Week"><button type="button" data-act="meal-week" data-v="0" aria-pressed="${ui.mealWeek === 0}">This week</button><button type="button" data-act="meal-week" data-v="1" aria-pressed="${ui.mealWeek === 1}">Next week</button></div>
      <p class="home-sum" style="margin:0">${esc(range)} · ${left ? `${plural(left, 'night')} to plan` : 'all planned ✓'}. Evening calendar plans show under each day.</p>
      <div class="card"><ul class="list">${rows}</ul></div>
    `;
  }

  // Dinner planning streak: nights in a row (ending yesterday, or tonight once planned) with a plan
  function mealStreak() {
    const planned = new Set((data.tasks || []).filter((t) => t.kind === 'meal' && !t.archived).map((t) => t.date));
    let d = todayYmd(), current = 0;
    if (!planned.has(d)) d = TK.addDays(d, -1);
    while (planned.has(d)) { current++; d = TK.addDays(d, -1); }
    return current;
  }

  async function ateDinner(d) {
    await api(`/api/meals/${d}/eaten`, { body: { eaten: 1 } });
    const undo = remember('Marked dinner as eaten', { k: 'meal-eaten', date: d });
    await refresh(); toast('Done', undo);
  }

  // Dinner pop-up, in the shared task layout
  function openMeal(date) {
    const ml = mealFor(date) || { kind: 'cook' };
    const d = parseDay(date);
    const plans = eveningPlans(date);
    const recent = (data.meal_titles || []).slice(0, 10);
    const isPast = date <= todayYmd();
    const canEat = ml.date && isPast && ml.kind !== 'skip';
    // History: the last 14 nights up to this one (planned to cook / out or leftovers / skipped / no plan)
    const nights = Array.from({ length: 14 }, (_, i) => TK.addDays(date > todayYmd() ? todayYmd() : date, i - 13));
    const strip = nights.map((n) => { const m = mealFor(n) || (data.tasks || []).filter((t) => t.kind === 'meal' && t.date === n).map((t) => ({ kind: (t.details || {}).mkind }))[0];
      return { n, status: !m ? 'missed' : m.kind === 'cook' ? 'done' : m.kind === 'skip' ? 'skipped' : 'partial' }; });
    const same = ml.title ? (data.tasks || []).filter((t) => t.kind === 'meal' && (t.details || {}).name && t.details.name.toLowerCase() === ml.title.toLowerCase() && t.date <= todayYmd()).map((t) => t.date).sort() : [];
    const kindTxt = { cook: 'Cooking', out: 'Eating out', leftovers: 'Leftovers', skip: 'No dinner needed' };
    sheet.innerHTML = `<form method="dialog" class="tk-sheet">
      <div class="tk-head"><span class="tk-icon">${kindMark('fork', 'k-meal')}</span>
        <div class="tk-title"><h3>${esc(d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }))}</h3>
        <p class="sub">${ml.date ? `${esc(kindTxt[ml.kind] || '')}${ml.title ? ` · ${esc(ml.title)}` : ''}${ml.eaten ? ' · ate' : ''}` : 'Nothing planned yet'}</p></div>${flame(mealStreak())}</div>
      ${canEat ? `<div class="tk-main">${ml.eaten ? '<button type="button" class="btn ok big" data-ml="uneat">✓ We ate · Undo</button>' : '<button type="button" class="btn dark big" data-ml="eat">We ate</button>'}</div>` : ''}
      ${plans.length ? `<p class="sub">On your calendar: ${esc(plans.map((p) => `${p.title} at ${fmtTime(p.start_at)}`).join(', '))}</p>` : ''}
      <div class="lbl">Details</div>
      <div class="tk-group">
        <div class="tk-row tk-kinds"><div class="filters" role="radiogroup" aria-label="Dinner plan">${Object.entries(MEAL_KINDS).map(([k, v]) => `<button type="button" data-kind="${k}" aria-pressed="${ml.kind === k}">${v}</button>`).join('')}</div></div>
        <label class="tk-row tk-in" data-mk="title"><span data-mk-label>Meal</span><input name="title" value="${esc(ml.title || '')}" list="meal-list" maxlength="120" placeholder="Tacos"></label>
        <label class="tk-row tk-in" data-mk="link"><span>Recipe</span><input name="link" type="url" value="${esc(ml.link || '')}" placeholder="https://"></label>
        ${/^https:\/\//i.test(ml.link || '') ? `<div class="tk-row" data-mk="link"><a class="btn ghost" href="${esc(ml.link)}" target="_blank" rel="noopener">Open recipe ↗</a></div>` : ''}
        <label class="tk-row tk-in"><span>Notes</span><input name="notes" value="${esc(ml.notes || '')}" maxlength="500"></label>
      </div>
      <datalist id="meal-list">${recent.map((r) => `<option value="${esc(r.title)}">`).join('')}</datalist>
      <div class="lbl">Schedule</div>
      <div class="tk-group"><div class="tk-row"><span>${kindMark('calendar')} ${esc(d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }))}</span><span class="meta">one night</span></div></div>
      <div class="lbl">Reminders</div>
      <div class="tk-group"><a class="tk-row tk-link" href="#settings"><span class="meta">Sunday planning nudge: set it in Settings</span><span class="meta">›</span></a></div>
      <div class="lbl">History</div>
      <div class="tk-group">
        <div class="tk-strip" role="img" aria-label="Last 14 nights">${strip.map((x) => `<i class="${x.status}" title="${esc(x.n)}"></i>`).join('')}</div>
        <div class="tk-row"><span class="meta">${ml.title && same.length ? `Made ${same.length} time${same.length === 1 ? '' : 's'} · last ${esc(fmtYmd(same[same.length - 1]))}` : 'Green: cooking · light: out or leftovers · red: no dinner'}</span></div>
      </div>
      <div class="actions">${ml.date ? '<button type="button" class="btn danger" data-sheet="clear">Clear</button>' : ''}<span class="grow"></span>
        <button type="button" class="btn ghost" data-sheet="close">Cancel</button><button type="submit" class="btn dark">Save</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    let kind = ml.kind || 'cook';
    const sync = () => {
      form.querySelectorAll('[data-kind]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === kind)));
      form.querySelector('[data-mk="title"]').hidden = kind === 'skip';
      form.querySelector('[data-mk-label]').textContent = kind === 'out' ? 'Where' : kind === 'leftovers' ? 'From' : 'Meal';
      form.querySelectorAll('[data-mk="link"]').forEach((el) => { el.hidden = kind !== 'cook'; });
    };
    sync();
    form.querySelectorAll('[data-kind]').forEach((b) => { b.onclick = () => { kind = b.dataset.kind; sync(); }; });
    form.querySelectorAll('[data-ml]').forEach((b) => { b.onclick = async () => {
      try {
        if (b.dataset.ml === 'eat') { await ateDinner(date); sheet.close(); } else { await api(`/api/meals/${date}/eaten`, { body: { eaten: 0 } }); sheet.close(); await refresh(); toast('Undone'); }
      } catch (err) { toast(err.message); }
    }; });
    const clear = form.querySelector('[data-sheet="clear"]');
    if (clear) clear.onclick = async () => {
      try {
        await api(`/api/meals/${date}`, { method: 'DELETE' }); sheet.close(); await refresh();
        toast('Dinner cleared', async () => { await api(`/api/meals/${date}`, { method: 'PUT', body: { kind: ml.kind, title: ml.title, link: ml.link, notes: ml.notes } }); await refresh(); });
      } catch (err) { toast(err.message); }
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api(`/api/meals/${date}`, { method: 'PUT', body: { kind, title: kind === 'skip' ? null : form.title.value.trim() || null, link: kind === 'cook' ? form.link.value.trim() || null : null, notes: form.notes.value.trim() || null } });
        sheet.close();
        ui.mealSaved = date; // briefly highlight the row you just saved
        await refresh();
        setTimeout(() => { ui.mealSaved = null; }, 1500);
        toast('Saved');
      } catch (err) { toast(err.message); }
    };
    showSheet();
  }

  // ---------- TV shows (kind 'show'; the server keeps their schedule current from TVmaze) ----------
  const showsAll = () => (data.tasks || []).filter((t) => t.kind === 'show' && !t.archived);
  const showMine = (t) => [0, null, undefined, data.me && data.me.id].includes(t.remind_to);
  const showSvc = (d) => d.watch_on || d.service || '';
  // Timed episodes use your local day and time (TVmaze dates are the network's, usually Eastern)
  // and are shown 15 minutes after air time, to skip the ads (matches the reminder; see SHOW_DELAY_MS in the worker)
  const epTimed = (e) => !!(e && e.time && e.stamp);
  const epWatch = (e) => new Date(Date.parse(e.stamp) + 15 * 60000).toISOString();
  const epDay = (e) => (epTimed(e) ? ymd(new Date(epWatch(e))) : e.date);
  const epCode = (e) => (e.number === 1 ? `Season ${e.season} premiere` : `S${e.season}E${e.number}`);
  const showState = (t) => { const d = t.details || {}; return d.watchlist ? 'towatch' : d.next && d.next.date ? (d.next.number === 1 ? 'back' : 'airing') : d.status === 'Ended' ? 'ended' : 'waiting'; };
  const epWhen = (e) => `${parseDay(epDay(e)).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}${epTimed(e) ? ` at ${fmtTime(epWatch(e))} (airs ${fmtTime(e.stamp)})` : ''}`;
  // "11:42pm" today, "Mon 11:42pm" otherwise
  const refreshedAt = (iso) => { const d = new Date(iso); return `${ymd(d) === todayYmd() ? '' : `${d.toLocaleDateString([], { weekday: 'short' })} `}${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s/, '').toLowerCase()}`; };
  const monthYear = (ymd) => parseDay(ymd).toLocaleDateString([], { month: 'short', year: 'numeric' });
  function showRow(t) {
    const d = t.details || {}, st = showState(t);
    const meta = st === 'towatch' ? [showSvc(d), d.status === 'Ended' ? 'complete series' : d.next && d.next.date ? `new season ${epWhen(d.next).split(' at ')[0]}` : '']
      : st === 'airing' || st === 'back' ? [epTimed(d.next) ? fmtTime(epWatch(d.next)) : '', epCode(d.next), showSvc(d)] : st === 'ended' ? ['Ended', showSvc(d)]
      : [showSvc(d), d.prev && d.prev.date ? `last aired ${monthYear(d.prev.date)}` : 'no date yet'];
    return allRow({ when: d.next && d.next.date && st !== 'towatch' ? shortDate(epDay(d.next)) : '', icon: 'tv', cls: 'k-show', title: esc(t.title), meta: esc(meta.filter(Boolean).join(' · ')), open: `data-act="show-open" data-id="${t.id}"` });
  }
  function showSections(type) {
    const ss = showsAll().sort((a, b) => (((a.details || {}).next || {}).date || '9').localeCompare(((b.details || {}).next || {}).date || '9') || a.title.localeCompare(b.title));
    if (!ss.length) return '<div class="allclear">No shows yet. Tap + to add one.</div>';
    const last = ss.map((t) => (t.details || {}).checked_at).filter(Boolean).sort().pop();
    return [['airing', 'Airing now'], ['back', 'Coming back'], ['waiting', 'Waiting on renewal'], ['towatch', 'To watch'], ['ended', 'Ended']].map(([k, label]) => [label, ss.filter((t) => showState(t) === k)])
      .filter(([, xs]) => xs.length).map(([label, xs]) => section(`${label} <span class="n">${xs.length}</span>`, xs.map(showRow), null)).join('')
      + (last ? `<p class="hint">Last refreshed from TVmaze at ${esc(refreshedAt(last))}. Each show updates every 6 hours.</p>` : '');
  }
  function openShowSearch() {
    sheet.innerHTML = `<form method="dialog" class="tk-sheet">
      <div class="tk-head"><span class="tk-icon">${kindMark('tv', 'k-show')}</span><div class="tk-title"><h3>Add a show</h3></div></div>
      <input class="search" name="q" type="search" placeholder="Search TV shows" aria-label="Search TV shows" autocomplete="off">
      <div class="card no-when"><ul class="list" data-results></ul></div>
      <div class="actions"><span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Cancel</button></div>
    </form>`;
    const form = sheet.querySelector('form'), box = form.querySelector('[data-results]');
    const note = (msg) => `<li class="row"><div class="meta" style="padding:12px 4px">${esc(msg)}</div></li>`;
    let timer, seq = 0;
    const run = async () => {
      const q = form.q.value.trim(), my = ++seq;
      if (!q) { box.innerHTML = ''; return; }
      try {
        const rs = await api(`/api/shows/search?q=${encodeURIComponent(q)}`);
        if (my !== seq) return;
        box.innerHTML = rs.map((r) => `<li class="row"><button type="button" class="row-main" data-pick="${r.id}" data-name="${esc(r.name)}"><div class="t">${esc(r.name)}${r.year ? ` <span class="tdim">${esc(r.year)}</span>` : ''}</div><div class="meta">${esc([r.service, r.status === 'Ended' ? 'Ended' : ''].filter(Boolean).join(' · '))}</div></button></li>`).join('') || note('No matches.');
      } catch (err) { box.innerHTML = note(err.message); }
    };
    form.q.oninput = () => { sheet.dataset.dirty = ''; clearTimeout(timer); timer = setTimeout(run, 300); };
    form.onsubmit = (e) => { e.preventDefault(); run(); };
    box.onclick = async (e) => {
      const b = e.target.closest('[data-pick]');
      if (!b) return;
      try { const t = await api('/api/shows', { body: { tvmaze: +b.dataset.pick, title: b.dataset.name } }); sheet.close(); await refresh(); toast(`Added ${t.title}`); } catch (err) { toast(err.message); }
    };
    showSheet();
  }
  function openShow(t) {
    if (!t) return;
    const d = t.details || {}, st = showState(t), users = data.users || [];
    const opt = (list, sel) => list.map(([v, l]) => `<option value="${esc(v)}"${String(sel) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('');
    const status = st === 'airing' ? `Next: ${epWhen(d.next)}` : st === 'back' ? `Season ${d.next.season} starts ${epWhen(d.next)}` : st === 'ended' ? 'Ended'
      : `Waiting on renewal${d.prev && d.prev.date ? ` · last aired ${monthYear(d.prev.date)}` : ''}`;
    sheet.innerHTML = `<form method="dialog" class="tk-sheet">
      <div class="tk-head"><span class="tk-icon">${kindMark('tv', 'k-show')}</span><div class="tk-title"><h3>${esc(t.title)}</h3><p class="sub">${esc(status)}</p></div></div>
      <div class="lbl">Details</div>
      <div class="tk-group">
        <label class="tk-row tk-in"><span>Watch on</span><input name="watch_on" value="${esc(d.watch_on || '')}" maxlength="40" placeholder="${esc(d.service || 'Netflix')}"></label>
        ${d.prev && d.prev.date ? `<div class="tk-row"><span>Last episode</span><span class="meta">${esc(`S${d.prev.season}E${d.prev.number} · ${parseDay(d.prev.date).toLocaleDateString([], { month: 'short', day: 'numeric' })}`)}</span></div>` : ''}
        <label class="tk-row"><span>On my To watch list</span><input type="checkbox" class="tk-switch" name="watchlist"${d.watchlist ? ' checked' : ''}></label>
      </div>
      <div class="lbl">Reminders</div>
      <div class="tk-group">
        <label class="tk-row"><span>Remind</span><select name="remind">${opt([['episode', 'Every episode'], ['premiere', 'Season premieres only'], ['off', 'Off']], d.remind || 'episode')}</select></label>
        ${users.length > 1 ? `<label class="tk-row"><span>For</span><select name="remind_to">${opt([[data.me.id, 'Me'], ...others().map((u) => [u.id, u.name]), [0, 'Both of us']], t.remind_to ?? 0)}</select></label>` : ''}
        <p class="hint tk-hint">15 minutes after air time (to skip the ads), or the morning a streaming episode comes out. You'll also hear when a new season gets a date, or the show ends. Shows on your To watch list stay silent.</p>
      </div>
      <p class="hint">${d.checked_at ? `Last refreshed from TVmaze at ${esc(refreshedAt(d.checked_at))}. Updates every 6 hours.` : 'Waiting for its first update from TVmaze.'}</p>
      <div class="actions"><button type="button" class="btn danger" data-s="del">Delete</button><span class="grow"></span>
        <button type="button" class="btn ghost" data-sheet="close">Close</button><button type="submit" class="btn dark">Save</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    form.querySelector('[data-s="del"]').onclick = async () => {
      if (!confirm(`Delete ${t.title}?`)) return;
      try { await api(`/api/tasks/${t.id}`, { method: 'DELETE' }); sheet.close(); await refresh(); toast('Deleted'); } catch (err) { toast(err.message); }
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const body = { details: { ...d, watch_on: f.get('watch_on').trim() || null, remind: f.get('remind'), watchlist: form.watchlist.checked } };
      if (f.has('remind_to')) body.remind_to = +f.get('remind_to');
      try { await api(`/api/tasks/${t.id}`, { method: 'PATCH', body }); sheet.close(); await refresh(); toast('Saved'); } catch (err) { toast(err.message); }
    };
    showSheet();
  }

  // ---------- home maintenance ----------
  const homeLast = (id) => { const l = (data.home_log || []).find((x) => x.task_id === id); return l ? l.date : null; };
  const homeInfo = (t) => homeDue(t, homeLast(t.id), todayYmd());
  const fmtYmd = (s, opts = { month: 'short', day: 'numeric' }) => parseDay(s).toLocaleDateString([], opts);

  // Who does a Home task: a user id, "either" or "pro". Yours first, then either / pro, then the other person's.
  const whoRank = (t) => (t.who === String(data.me && data.me.id) ? 0 : !t.who || t.who === 'either' || t.who === 'pro' ? 1 : 2);
  const whoTag = (t) => (t.who === 'pro' ? 'Pro' : whoRank(t) === 2 ? ((data.users || []).find((u) => String(u.id) === t.who) || {}).name || '' : '');
  const shortDue = (i) => (i.completed ? 'Done' : i.k < 0 ? `${-i.k}d late` : i.k === 0 ? 'Today' : i.k === 1 ? 'Tmrw' : i.k <= 6 ? weekday(parseDay(i.due)) : fmtYmd(i.due));
  // Home row: checkbox, room icon, title (up to 2 lines), and when it's due. Frequency etc. live in the task sheet.
  function homeRow(t, info) {
    const icon = `<span class="ricon sm" title="${esc(t.room || '')}">${roomIcon(t.room)}</span>`;
    const due = `<span class="when hdue ${info.cls}">${info.k < 0 && !info.completed ? '<span class="late">Late</span>' : esc(shortDue(info))}</span>`;
    const sub = [info.k < 0 && !info.completed ? `<span class="late">${daysLate(-info.k)}</span>` : info.snoozed ? 'Snoozed' : '', esc(whoTag(t))].filter(Boolean).join(' · ');
    const title = `<div class="t t2">${esc(t.name)}</div>${sub ? `<div class="meta">${sub}</div>` : ''}`;
    if (ui.homeSelect) {
      const on = ui.homeSelect.has(t.id);
      return `<li class="row hrow${on ? ' picked' : ''}"><div class="row-inner">
        ${due}${icon}<button type="button" class="row-main" data-act="home-pick" data-id="${t.id}">${title}</button>
        <button type="button" class="check${on ? ' done' : ''}" data-act="home-pick" data-id="${t.id}" aria-pressed="${on}" aria-label="Select ${esc(t.name)}"></button></div></li>`;
    }
    return `<li class="row sw hrow" data-swipe="${t.id}" data-kind="home"><div class="row-inner">
      ${due}${icon}<button type="button" class="row-main" data-act="home-open" data-id="${t.id}">${title}</button>
      <button type="button" class="check" data-act="home-done" data-id="${t.id}" aria-label="Done today: ${esc(t.name)}"></button>
    </div></li>`;
  }

  function viewHome() {
    const today = todayYmd(), end = daysToMonthEnd(today);
    const all = (data.home_tasks || []).map((t) => ({ t, i: homeInfo(t) }));
    const inRoom = (x) => !ui.homeRoom || x.t.room === ui.homeRoom;
    const live = all.filter((x) => !x.i.completed && inRoom(x)).sort((a, b) => whoRank(a.t) - whoRank(b.t) || a.i.k - b.i.k);
    const over = live.filter((x) => x.i.k < 0), week = live.filter((x) => x.i.k >= 0 && x.i.k <= 6), later = live.filter((x) => x.i.k > 6 && x.i.k <= end);
    const mins = [...over, ...week, ...later].reduce((n, x) => n + minutesOf(x.t.est), 0);
    const doneMonth = (data.home_log || []).filter((l) => !l.skipped && l.date.slice(0, 7) === today.slice(0, 7)).length;
    const fmtMins = (m) => (m >= 60 ? `${Math.round(m / 6) / 10} h` : `${m} min`);
    const v = ui.homeView;
    const tiles = `<div class="htiles" role="group" aria-label="Summary">${[['late', 'Late', over.length, 'g-late'], ['soon', 'This week', week.length, 'g-week'], ['ok', 'Later this month', later.length, 'g-later']]
      .map(([cls, label, n, to]) => `<button type="button" class="htile ${cls}${n ? '' : ' zero'}" data-act="home-jump" data-to="${to}"><b>${n}</b><span>${label}</span></button>`).join('')}</div>
      ${mins || doneMonth ? `<p class="home-sum">${mins ? `About ${fmtMins(mins)} of work left this month` : ''}${mins && doneMonth ? ' · ' : ''}${doneMonth ? `${doneMonth} done so far` : ''}</p>` : ''}`;
    const filterRow = `<div class="hfilter">
        <div class="seg3" role="group" aria-label="View">${[['now', 'To do'], ['room', 'By room'], ['all', 'All']].map(([k, l]) => `<button type="button" data-act="home-view" data-v="${k}" aria-pressed="${v === k}">${l}</button>`).join('')}</div>
        <button type="button" class="room-pick" data-act="home-room-pick" aria-label="Filter by room">${ui.homeRoom ? `<span class="ricon xs">${roomIcon(ui.homeRoom)}</span>${esc(ui.homeRoom)}` : 'All rooms'} ▾</button>
      </div>`;
    const group = (id, title, xs, opt = {}) => {
      if (!xs.length) return '';
      const folded = opt.key ? isFolded(opt.key, opt.def) : false;
      return `<section id="${id}">${head(`${title} <span class="n">${xs.length}</span>`, opt)}${folded ? '' : listCard(xs.map((x) => homeRow(x.t, x.i)))}</section>`;
    };
    let body = '';
    if (v === 'now') {
      body = group('g-late', 'Late', over) + group('g-week', 'This week', week) + group('g-later', 'Later this month', later, { key: 'home-later', def: true });
      if (!over.length && !week.length && !later.length) body = '<div class="allclear">Nothing due this month. Nice.</div>';
    } else if (v === 'room') {
      const due = live.filter((x) => x.i.k <= 30);
      const rooms = [...new Set(due.map((x) => x.t.room || 'Whole Home'))].sort();
      body = rooms.map((r) => { const xs = due.filter((x) => (x.t.room || 'Whole Home') === r);
        return `<section>${head(`<span class="ricon xs">${roomIcon(r)}</span>${esc(r)} <span class="n">${xs.length}</span>`, { key: `room:${r}` })}${isFolded(`room:${r}`) ? '' : listCard(xs.map((x) => homeRow(x.t, x.i)))}</section>`; }).join('')
        || '<div class="allclear">Nothing due in the next 30 days.</div>';
      body = `<p class="home-sum" style="margin:0">Due in the next 30 days, by room.</p>${body}`;
    } else {
      const q = ui.homeQ.trim().toLowerCase();
      const list = all.filter((x) => inRoom(x) && (!q || [x.t.name, x.t.room, x.t.type, x.t.notes].join(' ').toLowerCase().includes(q))).sort((a, b) => a.i.k - b.i.k);
      body = `<input class="search" id="hsearch" type="search" placeholder="Search home tasks" aria-label="Search home tasks" value="${esc(ui.homeQ)}">
        ${list.length ? listCard(list.map((x) => homeRow(x.t, x.i))) : '<div class="allclear">Nothing matches.</div>'}`;
    }
    const sel = ui.homeSelect;
    return `
      <header class="head-row"><h1>Home</h1><span class="hhead-acts">
        <button type="button" class="link" data-act="${sel ? 'home-select-cancel' : 'home-select'}" style="min-height:36px">${sel ? 'Cancel' : 'Select'}</button>
        <button type="button" class="sec-add" data-act="home-new" aria-label="Add a home task">${PLUS}</button></span></header>
      ${tiles}
      ${filterRow}
      ${body}
      ${sel ? `<div class="selbar"><span>${sel.size ? `${sel.size} selected` : 'Tap tasks to select'}</span><button type="button" class="btn accent" data-act="home-batch-done"${sel.size ? '' : ' disabled'}>Mark done</button></div>` : ''}
    `;
  }

  function openRoomPicker() {
    const end = daysToMonthEnd(todayYmd());
    const all = (data.home_tasks || []).map((t) => ({ t, i: homeInfo(t) }));
    const rooms = [...new Set(all.map((x) => x.t.room).filter(Boolean))].sort();
    const dueIn = (r) => all.filter((x) => (!r || x.t.room === r) && !x.i.completed && x.i.k <= end).length;
    sheet.innerHTML = `<form method="dialog"><h3>Show room</h3>
      <div class="card"><ul class="list">${[['', 'All rooms'], ...rooms.map((r) => [r, r])].map(([k, l]) => `<li class="row"><button type="button" class="row-main roomrow" data-room="${esc(k)}">
        <span class="ricon sm">${roomIcon(k || 'home')}</span><span class="t" style="flex:1">${esc(l)}</span><span class="meta" style="margin:0">${dueIn(k) ? `${dueIn(k)} due` : ''}</span>${ui.homeRoom === k ? '<span class="ok" aria-label="selected">✓</span>' : ''}</button></li>`).join('')}</ul></div>
    </form>`;
    sheet.querySelectorAll('[data-room]').forEach((b) => { b.onclick = () => { ui.homeRoom = b.dataset.room; sheet.close(); render(); }; });
    showSheet();
  }

  // ---------- recent actions (undo history, kept on this device) ----------
  let history = [];
  try { history = JSON.parse(localStorage.getItem('life_history2') || '[]').filter((h) => Date.now() - h.at < 3 * DAY); } catch (_) { /* ignore */ }
  const saveHistory = () => { try { localStorage.setItem('life_history2', JSON.stringify(history.slice(0, 20))); } catch (_) { /* ignore */ } };
  // Record something you did, with what's needed to reverse it. Returns an undo function for the toast.
  // Log a talk with someone, today or on an earlier day you forgot. Undo removes that exact entry.
  async function logTalk(p, how = 'talked', date = null, who = 'me') {
    const r = await api(`/api/people/${p.id}/contact`, { body: { how, who, ...(date ? { date } : {}) } });
    const first = p.name.split(' ')[0];
    const when = date && date !== todayYmd() ? ` (${dayLabel(date)})` : '';
    const label = `${{ talked: 'Talked to', called: 'Called', texted: 'Texted', saw: 'Saw' }[how] || 'Talked to'} ${first}${when}${who === 'them' ? ' · they reached out' : ''}`;
    const undo = remember(`Logged: ${label}`, { k: 'contact', id: p.id, log: r.log_id });
    await refresh();
    toast(`Logged: ${label}`, undo);
  }
  const earlierPicker = () => `<div class="talk-earlier" hidden><div class="tk-group">
      <label class="tk-row tk-in"><span>Day</span><input type="date" name="talk_date" max="${TK.addDays(todayYmd(), -1)}" min="${TK.addDays(todayYmd(), -365)}" value="${TK.addDays(todayYmd(), -1)}"></label>
      <label class="tk-row"><span>How</span><select name="talk_how"><option value="talked">Talked</option><option value="called">Called</option><option value="texted">Texted</option><option value="saw">Saw them</option></select></label>
      <label class="tk-row"><span>Who reached out</span><select name="talk_who"><option value="me">Me</option><option value="them">They did</option></select></label></div>
      <div class="btns2" style="margin-top:8px"><button type="button" class="btn dark" data-talk-log>Log it</button></div></div>`;
  function bindEarlier(root, p, after, done) {
    const box = root.querySelector('.talk-earlier'), open = root.querySelector('[data-talk-earlier]');
    if (!box || !open) return;
    open.onclick = () => { box.hidden = !box.hidden; open.setAttribute('aria-expanded', String(!box.hidden)); };
    box.querySelector('[data-talk-log]').onclick = async () => {
      const d = box.querySelector('[name="talk_date"]').value;
      if (!d || d > todayYmd()) { toast('Pick a day up to today'); return; }
      try { if (after) after(); await logTalk(p, box.querySelector('[name="talk_how"]').value, d, box.querySelector('[name="talk_who"]').value); if (done) done(); } catch (err) { toast(err.message); }
    };
  }

  // Everything logged on a person's tasks, newest first: talks (with how and who reached out),
  // birthdays wished, important dates, and everyday tasks linked to them.
  const TALK_HOW = { talked: 'Talked', called: 'Called', texted: 'Texted', saw: 'Saw them' };
  function personHistory(p) {
    const tasks = new Map((data.tasks || []).filter((t) => t.details && t.details.person_id === p.id).map((t) => [t.id, t]));
    return (data.task_log || []).filter((l) => tasks.has(l.task_id) && l.status !== 'skipped').map((l) => {
      const t = tasks.get(l.task_id);
      const label = t.kind === 'catchup' ? TALK_HOW[l.how] || 'Talked' : t.kind === 'birthday' ? 'Wished happy birthday' : t.kind === 'pdate' ? (t.details.label || t.title) : t.title;
      return { l, t, talk: t.kind === 'catchup', label, d: l.occ.slice(0, 10) };
    }).sort((a, z) => z.d.localeCompare(a.d) || String(z.l.at).localeCompare(String(a.l.at)));
  }
  const histDay = (d) => { const x = parseDay(d); return d === todayYmd() ? 'Today' : d === TK.addDays(todayYmd(), -1) ? 'Yesterday' : x.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(x.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }); };
  function historyHtml(p, all = false) {
    const h = personHistory(p);
    if (!h.length) return `<div class="lbl">History</div><p class="hint">Nothing logged yet. Tap Call, Text or Saw above after you talk.</p>`;
    const yearAgo = TK.addDays(todayYmd(), -365);
    const talks = h.filter((x) => x.talk && x.d >= yearAgo);
    const me = talks.filter((x) => x.l.who === 'me').length, them = talks.filter((x) => x.l.who === 'them').length;
    const split = me + them ? `<div class="pv-split" role="img" aria-label="Past year: you reached out ${me} times, they reached out ${them}">
        <div class="pv-bar"><i class="me" style="flex:${me}"></i><i class="them" style="flex:${them}"></i></div>
        <p class="meta">↗ You ${me} · ↙ ${esc(p.name.split(' ')[0])} ${them}${talks.length > me + them ? ` · ${talks.length - me - them} not marked` : ''}</p></div>` : '';
    const shown = all ? h : h.slice(0, 10);
    let month = '';
    const rows = shown.map((x) => {
      const m = parseDay(x.d).toLocaleDateString([], { month: 'long', ...(x.d.slice(0, 4) !== todayYmd().slice(0, 4) ? { year: 'numeric' } : {}) });
      const headRow = m !== month ? `<li class="pv-month">${esc(m)}</li>` : '';
      month = m;
      const arrow = x.talk ? (x.l.who === 'them' ? '<b class="dir them" aria-label="They reached out">↙</b>' : x.l.who === 'me' ? '<b class="dir me" aria-label="You reached out">↗</b>' : '<b class="dir" aria-label="Not marked">·</b>') : kindMark(TASK_ICON[x.t.kind] || 'check');
      return `${headRow}<li class="row hist-row">
        <${x.talk ? `button type="button" data-hist="${x.l.id}"` : 'div'} class="row-main"><div class="t">${arrow} ${esc(x.label)}</div><span class="meta">${esc(histDay(x.d))}</span></${x.talk ? 'button' : 'div'}>
        ${x.talk ? `<div class="hist-act" data-hist-act="${x.l.id}" hidden><button type="button" class="pbtn${x.l.who === 'me' ? ' take' : ''}" data-who="me">↗ I did</button><button type="button" class="pbtn${x.l.who === 'them' ? ' take' : ''}" data-who="them">↙ They did</button><button type="button" class="pbtn" data-hist-del>Remove</button></div>` : ''}</li>`;
    }).join('');
    return `<div class="lbl">History</div>${split}
      <div class="card no-when"><ul class="list">${rows}</ul></div>
      ${!all && h.length > shown.length ? `<div class="btns2 tk-focus"><button type="button" class="pbtn" data-hist-all>Show all ${h.length}</button></div>` : ''}`;
  }
  function bindHistory(root, p) {
    const box = root.querySelector('.p-history');
    if (!box) return;
    const draw = (all) => { box.innerHTML = historyHtml(p, all); wire(all); };
    const wire = (all) => {
      const more = box.querySelector('[data-hist-all]'); if (more) more.onclick = () => draw(true);
      box.querySelectorAll('[data-hist]').forEach((b) => { b.onclick = () => { const a = box.querySelector(`[data-hist-act="${b.dataset.hist}"]`); a.hidden = !a.hidden; }; });
      box.querySelectorAll('[data-hist-act]').forEach((a) => {
        const id = a.dataset.histAct;
        a.querySelectorAll('[data-who]').forEach((w) => { w.onclick = async () => { try { await api(`/api/people/${p.id}/contact/${id}`, { method: 'PATCH', body: { who: w.dataset.who } }); await refresh(); draw(all); } catch (err) { toast(err.message); } }; });
        a.querySelector('[data-hist-del]').onclick = async () => {
          if (!confirm('Remove this from the history?')) return;
          try { await api(`/api/people/${p.id}/contact/${id}`, { method: 'DELETE' }); await refresh(); toast('Removed'); if (sheet.querySelector('#person-form.pv')) openPerson(p); else draw(all); } catch (err) { toast(err.message); }
        };
      });
    };
    wire(false);
  }

  function remember(label, undo) {
    const entry = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, at: Date.now(), label, undo, undone: false };
    history.unshift(entry); history = history.slice(0, 20); saveHistory();
    return () => undoEntry(entry.id);
  }
  async function undoEntry(entryId) {
    const e = history.find((h) => h.id === entryId);
    if (!e || e.undone) return;
    const u = e.undo;
    try {
      if (u.k === 'item') await api(`/api/items/${u.id}`, { method: 'PATCH', body: u.prev });
      else if (u.k === 'items') for (const x of u.list) await api(`/api/items/${x.id}`, { method: 'PATCH', body: x.prev });
      else if (u.k === 'home-log') {
        for (const id of u.ids) await api(`/api/home/tasks/${id}/log?date=${u.date}`, { method: 'DELETE' });
        for (const [id, snz] of Object.entries(u.snooze || {})) if (snz) await api(`/api/home/tasks/${id}`, { method: 'PATCH', body: { snooze_until: snz } });
      } else if (u.k === 'home-snooze') await api(`/api/home/tasks/${u.id}`, { method: 'PATCH', body: { snooze_until: u.prev } });
      else if (u.k === 'habit') await api(`/api/tasks/${u.id}/log`, { body: { occ: u.occ, status: u.was ? 'done' : 'undo' } });
      else if (u.k === 'med') await api(`/api/tasks/${u.id}/log`, { body: { occ: `${u.date} ${u.slot}`, status: 'undo' } });
      else if (u.k === 'meal-eaten') await api(`/api/meals/${u.date}/eaten`, { body: { eaten: 0 } });
      else if (u.k === 'contact') await (u.log ? api(`/api/people/${u.id}/contact/${u.log}`, { method: 'DELETE' }) : api(`/api/people/${u.id}`, { method: 'PATCH', body: u.prev }));
      e.undone = true; saveHistory();
      await refresh();
      toast(`Undone: ${e.label}`);
    } catch (err) { toast(`Couldn't undo: ${err.message}`); }
  }
  const agoText = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : `${Math.round(m / 1440)} d ago`; };
  function openRecent() {
    sheet.innerHTML = `<form method="dialog">
      <h3>Recent actions</h3>
      <p class="sub">The last 20 things you checked off, snoozed or logged on this device. Undo any of them.</p>
      ${history.length ? `<div class="card"><ul class="list">${history.map((h) => `<li class="row"><div class="row-main"><div class="t${h.undone ? ' done-t' : ''}">${esc(h.label)}</div><div class="meta">${esc(agoText(h.at))}${h.undone ? ' · undone' : ''}</div></div>
        ${h.undone ? '' : `<button type="button" class="pbtn" data-undo="${h.id}">Undo</button>`}</li>`).join('')}</ul></div>` : '<div class="allclear">Nothing yet. Things you check off or snooze will show up here.</div>'}
      <div class="actions"><span class="grow"></span><button type="button" class="btn dark" data-sheet="close">Done</button></div>
    </form>`;
    sheet.querySelector('[data-sheet="close"]').onclick = () => sheet.close();
    sheet.querySelectorAll('[data-undo]').forEach((b) => { b.onclick = async () => { b.disabled = true; await undoEntry(b.dataset.undo); openRecent(); }; });
    showSheet();
  }

  async function homeLog(id, date, skipped = false) {
    const before = data.home_tasks.find((x) => x.id === id);
    const already = (data.home_log || []).some((l) => l.task_id === id && l.date === date);
    await api(`/api/home/tasks/${id}/log`, { body: { date, skipped } });
    const undo = already ? null : remember(`${skipped ? 'Skipped' : 'Done'}: ${before ? before.name : 'Home task'}`, { k: 'home-log', ids: [id], date, snooze: { [id]: before ? before.snooze_until : null } });
    await refresh();
    const t = data.home_tasks.find((x) => x.id === id);
    toast(`${skipped ? 'Skipped' : 'Done'}. Next: ${t ? homeInfo(t).label.replace(/^Due /, 'due ') : ''}`, undo);
  }
  async function homeSnooze(id, days = 7) {
    const t = data.home_tasks.find((x) => x.id === id);
    const i = homeInfo(t);
    const base = i.due && i.due > todayYmd() ? parseDay(i.due) : startOfDay();
    base.setDate(base.getDate() + days);
    await api(`/api/home/tasks/${id}`, { method: 'PATCH', body: { snooze_until: ymd(base) } });
    const undo = remember(`Snoozed: ${t.name}`, { k: 'home-snooze', id, prev: t.snooze_until || null });
    await refresh();
    toast(`Snoozed to ${fmtYmd(ymd(base))}`, undo);
  }

  // Simple line icons per room, so a task reads at a glance
  const ROOM_ICONS = {
    kitchen: '<path d="M4 3v8a3 3 0 0 0 6 0V3M7 3v18M17 21V3c-2 1.5-3 4-3 7s1 4 3 4"/>',
    bath: '<path d="M4 12h16v3a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4zM6 12V5a2 2 0 0 1 4 0M7 19l-1 2M17 19l1 2"/>',
    bed: '<path d="M3 18v-7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7M3 14h18M3 18v2M21 18v2M7 9V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/>',
    pets: '<circle cx="6" cy="10" r="2"/><circle cx="10" cy="6" r="2"/><circle cx="14" cy="6" r="2"/><circle cx="18" cy="10" r="2"/><path d="M8 17c0-2.5 1.8-4.5 4-4.5s4 2 4 4.5c0 1.5-1.5 2.5-4 2.5s-4-1-4-2.5z"/>',
    safety: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/>',
    hvac: '<path d="M3 8h11a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h8"/>',
    laundry: '<rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="12" cy="13" r="4"/><path d="M8 6h.01M11 6h.01"/>',
    plumbing: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
    outside: '<path d="M12 3l6 8h-3l4 6H5l4-6H6zM12 17v4"/>',
    admin: '<path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6"/>',
    living: '<path d="M4 11V9a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2M3 11a2 2 0 0 1 2 2v2h14v-2a2 2 0 1 1 2 2v3H3v-3a2 2 0 0 1 0-4zM6 18v2M18 18v2"/>',
    home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  };
  function roomIcon(room = '') {
    const r = room.toLowerCase();
    const k = /kitchen/.test(r) ? 'kitchen' : /bath/.test(r) ? 'bath' : /bed/.test(r) ? 'bed' : /pet/.test(r) ? 'pets' : /safety/.test(r) ? 'safety'
      : /hvac|heat|air/.test(r) ? 'hvac' : /laundry/.test(r) ? 'laundry' : /plumb|water/.test(r) ? 'plumbing' : /exterior|yard|garden|outside|garage/.test(r) ? 'outside'
      : /admin|paper/.test(r) ? 'admin' : /living/.test(r) ? 'living' : 'home';
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ROOM_ICONS[k]}</svg>`;
  }

  // Home streak: consecutive "Done" entries, newest first, until a skip.
  function homeStreak(id) {
    const logs = (data.home_log || []).filter((l) => l.task_id === id).sort((a, z) => z.date.localeCompare(a.date));
    let current = 0, run = 0, best = 0, still = true;
    for (const l of logs) { if (l.skipped) { still = false; best = Math.max(best, run); run = 0; } else { run++; if (still) current++; } }
    return { current, best: Math.max(best, run) };
  }

  // Home task pop-up, in the shared task layout (header + streak, main action, details,
  // schedule, reminders, history). Home keeps its own due rules (public/home.js).
  function openHomeTask(t) {
    const isNew = !t.id;
    const i = isNew ? null : homeInfo(t);
    const hist = isNew ? [] : (data.home_log || []).filter((l) => l.task_id === t.id).sort((a, z) => z.date.localeCompare(a.date));
    const last = isNew ? null : homeLast(t.id);
    const st = isNew ? { current: 0, best: 0 } : homeStreak(t.id);
    const startMonth = t.months && t.months !== '*' && !/-/.test(t.months) ? Math.min(...t.months.split(',').map(Number)) : new Date().getMonth() + 1;
    const rooms = [...new Set((data.home_tasks || []).map((x) => x.room).filter(Boolean))].sort();
    const users = data.users || [];
    const opt = (list, sel) => list.map(([v, l]) => `<option value="${esc(v)}"${String(sel) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('');
    const statusText = isNew ? '' : i.completed ? 'Completed' : i.k < 0 ? daysLate(-i.k) : i.k === 0 ? 'Due today' : i.k === 1 ? 'Due tomorrow' : `Due ${fmtYmd(i.due, { weekday: i.k <= 6 ? 'long' : undefined, month: 'short', day: 'numeric' })}`;
    const remind = t.remind || 'none';
    sheet.innerHTML = `<form method="dialog" class="tk-sheet">
      <div class="tk-head"><span class="tk-icon"><span class="evmark k-home">${roomIcon(t.room)}</span></span>
        <div class="tk-title"><h3>${isNew ? 'New home task' : esc(t.name)}</h3>${isNew ? '' : `<p class="sub">${esc(statusText)}${i.snoozed ? ' · snoozed' : ''}</p>`}</div>
        ${isNew ? '' : flame(st.current)}</div>
      ${isNew || i.completed ? '' : `<div class="tk-main">
        <button type="button" class="btn dark big" data-h="done">Done</button>
        <div class="btns2"><button type="button" class="btn ghost" data-h="skip">Skip this time</button><button type="button" class="btn ghost" data-h="snooze">Snooze a week</button></div>
      </div>`}
      <div class="lbl">Details</div>
      <div class="tk-group">
        <label class="tk-row tk-in"><span>Name</span><input name="name" value="${esc(t.name || '')}" required maxlength="120" placeholder="Change furnace filter"></label>
        <label class="tk-row tk-in"><span>Room</span><input name="room" value="${esc(t.room || '')}" list="room-list" maxlength="60" placeholder="Whole Home"></label>
        <label class="tk-row"><span>Who</span><select name="who">${opt([...(data.me ? [[data.me.id, 'Me']] : []), ...others().map((u) => [u.id, u.name]), ['either', 'Either of us'], ['pro', 'Pro']], t.who || 'either')}</select></label>
        <label class="tk-row"><span>Takes</span><select name="est">${opt([['', 'Not set'], ...[...TAKES, ...(t.est && !TAKES.includes(t.est) ? [t.est] : [])].map((x) => [x, x])], t.est || '')}</select></label>
        <label class="tk-row"><span>Type</span><select name="type">${opt(HOME_TYPES.map((x) => [x, x]), t.type || 'Maintenance')}</select></label>
        <label class="tk-row tk-in"><span>Notes</span><input name="notes" value="${esc(t.notes || '')}" maxlength="1000" placeholder="Optional"></label>
      </div>
      <datalist id="room-list">${rooms.map((r) => `<option value="${esc(r)}">`).join('')}</datalist>
      <div class="lbl">Schedule</div>
      <div class="tk-group">
        <label class="tk-row"><span>${kindMark('repeat')} Repeat</span><select name="freq">${opt(HOME_FREQS.map((x) => [x, x]), t.freq || 'Annual')}</select></label>
        <label class="tk-row tk-sub" data-hf="dow"><span>On</span><select name="dow">${opt([['', 'Any day'], ...WEEKDAY_NAMES.map((d, k) => [k, d])], t.dow ?? '')}</select></label>
        <label class="tk-row tk-sub" data-hf="start"><span>Starting</span><select name="start">${opt(Array.from({ length: 12 }, (_, k) => [k + 1, new Date(2000, k, 1).toLocaleDateString([], { month: 'long' })]), startMonth)}</select></label>
        <label class="tk-row tk-sub" data-hf="date"><span>${kindMark('calendar')} Due</span><input type="date" name="due" value="${esc(/-/.test(t.months || '') ? t.months : '')}"></label>
      </div>
      <div class="lbl">Reminders</div>
      <div class="tk-group">
        <label class="tk-row"><span>Nag until done</span><input type="checkbox" class="tk-switch" name="nag"${remind !== 'none' ? ' checked' : ''}></label>
        <label class="tk-row tk-sub" data-hr="on"><span>How often</span><select name="remind">${opt([['hourly', 'Hourly (once due)'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly']], remind === 'none' ? 'daily' : remind)}</select></label>
        <label class="tk-row tk-sub" data-hr="dow"><span>On</span><select name="remind_dow">${opt(WEEKDAY_NAMES.map((d, k) => [k, d]), t.remind_dow ?? 1)}</select></label>
        <label class="tk-row tk-sub" data-hr="dom"><span>On the</span><select name="remind_dom">${opt(Array.from({ length: 31 }, (_, k) => [k + 1, ORDINAL(k + 1)]), t.remind_dom || 1)}</select></label>
        <label class="tk-row tk-sub" data-hr="time"><span data-hr-at>At</span><input type="time" name="remind_time" value="${esc(t.remind_time || '09:00')}"></label>
        <label class="tk-row tk-sub" data-hr="end"><span>Until</span><input type="time" name="remind_end" value="${esc(t.remind_end || '')}"></label>
        ${users.length > 1 ? `<label class="tk-row" data-hr="on" data-hr-for><span>For</span><select name="remind_to">${opt([[data.me.id, 'Me'], ...others().map((u) => [u.id, u.name]), [0, 'Both of us']], remind !== 'none' ? (t.remind_to ?? 0) : data.me.id)}</select></label>` : ''}
        <p class="hint tk-hint" data-hr="on" data-hr-hint>Only while it's on the To do list (due this month or late); stops once it's done.</p>
      </div>
      ${isNew ? '' : `<div class="lbl">History</div>
      <div class="tk-group">
        <div class="tk-strip" role="img" aria-label="Last ${Math.min(12, hist.length)} times">${hist.slice(0, 12).reverse().map((l) => `<i class="${l.skipped ? 'skipped' : 'done'}" title="${esc(fmtYmd(l.date))}${l.skipped ? ' skipped' : ''}"></i>`).join('') || '<i class="open"></i>'}</div>
        <div class="tk-row"><span class="meta">${last ? `Last done ${esc(fmtYmd(last))}` : 'Not done yet'} · best ${st.best}</span><button type="button" class="link" data-h="hist">All ›</button></div>
        <div class="tk-all" data-hpanel="hist" hidden>
          ${hist.slice(0, 40).map((l) => `<div class="tk-row"><span>${esc(fmtYmd(l.date, { month: 'short', day: 'numeric', year: 'numeric' }))}${l.skipped ? ' · skipped' : ''}</span><button type="button" class="pbtn icon" data-h="unlog" data-id="${l.id}" aria-label="Remove this entry">×</button></div>`).join('')}
          <div class="tk-row"><input type="date" id="h-date" max="${todayYmd()}" aria-label="Date completed"><button type="button" class="pbtn" data-h="date">Done on this day</button></div>
        </div>
      </div>`}
      <div class="actions">${isNew ? '' : '<button type="button" class="btn danger" data-h="hide">Delete</button>'}<span class="grow"></span>
        <button type="button" class="btn ghost" data-sheet="close">${isNew ? 'Cancel' : 'Close'}</button><button type="submit" class="btn dark">Save</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    const showFor = () => {
      const f = form.freq.value;
      form.querySelector('[data-hf="start"]').hidden = ['Weekly', 'Monthly', 'One-time'].includes(f);
      form.querySelector('[data-hf="date"]').hidden = f !== 'One-time';
      form.querySelector('[data-hf="dow"]').hidden = f !== 'Weekly';
      const on = form.nag.checked, r = form.remind.value;
      form.querySelectorAll('[data-hr="on"]').forEach((el) => { el.hidden = !on; });
      const forRow = form.querySelector('[data-hr-for]'); if (forRow) forRow.hidden = !on || /^\d+$/.test(form.who.value); // assigned to one of you: they get the reminders
      form.querySelector('[data-hr="dow"]').hidden = !on || r !== 'weekly';
      form.querySelector('[data-hr="dom"]').hidden = !on || r !== 'monthly';
      form.querySelector('[data-hr="time"]').hidden = !on;
      form.querySelector('[data-hr="end"]').hidden = !on || r !== 'hourly';
      form.querySelector('[data-hr-at]').textContent = r === 'hourly' ? 'Starts at' : 'At';
      form.querySelector('[data-hr-hint]').textContent = r === 'hourly'
        ? 'Starts at that time on the due day, then every hour until it\'s done or skipped. If it\'s late, it picks up when your quiet hours end.'
        : f === 'Weekly' ? 'Starts on the due day and repeats until it\'s done or skipped.'
        : 'Only while it\'s on the To do list (due this month or late); stops once it\'s done.';
    };
    form.addEventListener('change', (e) => { if (['freq', 'nag', 'remind', 'who'].includes(e.target.name)) showFor(); });
    showFor();
    form.querySelectorAll('[data-h]').forEach((b) => { b.onclick = async () => {
      const act = b.dataset.h;
      try {
        if (act === 'done') { b.classList.add('completing'); await new Promise((r) => setTimeout(r, 200)); sheet.close(); await homeLog(t.id, todayYmd()); }
        else if (act === 'skip') { sheet.close(); await homeLog(t.id, todayYmd(), true); }
        else if (act === 'snooze') { sheet.close(); await homeSnooze(t.id, 7); }
        else if (act === 'hist') { const panel = form.querySelector('[data-hpanel="hist"]'); panel.hidden = !panel.hidden; }
        else if (act === 'date') { const d = form.querySelector('#h-date').value; if (!d) { toast('Pick a date'); return; } await homeLog(t.id, d); openHomeTask(data.home_tasks.find((x) => x.id === t.id)); }
        else if (act === 'unlog') { await api(`/api/home/log/${b.dataset.id}`, { method: 'DELETE' }); await refresh(); openHomeTask(data.home_tasks.find((x) => x.id === t.id)); form.querySelector('[data-hpanel="hist"]')?.removeAttribute('hidden'); }
        else if (act === 'hide') { if (!confirm(`Delete "${t.name}"? Its history is kept.`)) return; await api(`/api/home/tasks/${t.id}`, { method: 'PATCH', body: { hidden: 1 } }); sheet.close(); await refresh(); toast('Deleted'); }
      } catch (err) { toast(err.message); }
    }; });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const freq = f.get('freq');
      const body = { name: f.get('name').trim(), room: f.get('room').trim() || 'Whole Home', who: f.get('who').trim(), type: f.get('type'), freq,
        months: freq === 'One-time' ? (f.get('due') || todayYmd()) : monthsFor(freq, +f.get('start')), est: f.get('est').trim(), notes: f.get('notes').trim(),
        remind: form.nag.checked ? f.get('remind') : 'none', remind_time: f.get('remind_time') || '09:00', remind_dow: +f.get('remind_dow'), remind_dom: +f.get('remind_dom'),
        dow: freq === 'Weekly' && f.get('dow') !== '' ? +f.get('dow') : null, remind_end: f.get('remind_end') || null,
        remind_to: /^\d+$/.test(f.get('who')) ? +f.get('who') : f.has('remind_to') ? +f.get('remind_to') : (data.me ? data.me.id : 0) };
      if (!body.name) { toast('Give it a name'); return; }
      try {
        if (isNew) await api('/api/home/tasks', { body }); else await api(`/api/home/tasks/${t.id}`, { method: 'PATCH', body });
        sheet.close(); await refresh(); toast('Saved');
      } catch (err) { toast(err.message); }
    };
    showSheet();
  }

  // ---------- getting started (empty states with a next step) ----------
  function viewSetup() {
    let dismissed = false;
    try { dismissed = localStorage.getItem('life_setup_hidden') === '1'; } catch (_) { /* ignore */ }
    if (dismissed) return '';
    const steps = [
      !data.people.length && ['link', '#settings', 'Import contacts'],
      !myHabits().length && ['btn', 'edit-habits', 'Add routines'],
      !(data.meds || []).length && ['btn', 'med-new', 'Add a medication'],
      !(data.trips || []).length && ['btn', 'trip-new', 'Add a trip'],
      !data.settings.weather_lat && ['link', '#settings', 'Add weather'],
    ].filter(Boolean);
    if (!steps.length) return '';
    return `<section class="setup" aria-label="Getting started">
      <div class="sec-head"><h2>Finish setting up</h2><button type="button" class="sec-add" data-act="setup-hide" aria-label="Hide getting started">×</button></div>
      <div class="filters">${steps.map(([kind, v, label]) => kind === 'link' ? `<a class="chip-btn" href="${v}">${label}</a>` : `<button type="button" class="chip-btn" data-act="${v}">${label}</button>`).join('')}</div>
    </section>`;
  }

  // ---------- one day at a glance (tap a day in the week strip) ----------
  function openDay(date) {
    const d0 = parseDay(date), d1 = plusDays(d0, 1);
    const leapYear = new Date(d0.getFullYear(), 2, 0).getDate() === 29;
    const isOn = (bday) => (bday || '').endsWith(date.slice(5)) || (!leapYear && date.endsWith('02-28') && (bday || '').endsWith('02-29'));
    const rows = [];
    // Rows are sorted at the end: all-day and untimed first, then by time of day
    const row = (when, title, meta, open, at = null, fest = null) => rows.push({ at, html: `<li class="row trow">${fest ? festTile(fest) : when ? timeTile(when, { event: 'k-event', med: 'k-med', item: 'k-task' }[open.split(':')[0]] || '') : kindMark({ event: 'calendar', med: 'pill', home: 'home', trip: 'suitcase', person: /birthday/i.test(title) ? 'balloon' : 'heart', item: 'calendar' }[open.split(':')[0]] || 'calendar', { med: 'k-med', person: /birthday/i.test(title) ? 'k-bday' : 'k-people', home: 'k-home', trip: 'k-travel' }[open.split(':')[0]] || '')}<button type="button" class="row-main" data-open="${esc(open)}"><div class="t">${esc(title)}</div>${meta ? `<div class="meta">${meta}</div>` : ''}</button></li>` });
    const evs = data.events.filter((e) => !(e.pref && e.pref.hidden) && !birthdayEventPerson(e.title, data.people) && new Date(e.start_at) < d1 && (e.end_at ? new Date(e.end_at) > d0 : new Date(e.start_at) >= d0))
      .sort((a, b) => (a.all_day - b.all_day) || (Date.parse(a.start_at) - Date.parse(b.start_at)));
    for (const e of evs) { const fest = festiveFor(e); row(e.all_day ? 'All day' : fmtShortTime(e.start_at), e.title, fest ? 'Holiday' : placeLines('Calendar', e), `event:${e.id}`, e.all_day ? null : Math.max(+d0, Date.parse(e.start_at)), fest); }
    for (const t of data.items.filter((i) => i.status === 'open' && i.due_at && new Date(i.due_at) >= d0 && new Date(i.due_at) < d1)) row(hasTime(t.due_at) ? fmtShortTime(t.due_at) : '', t.title, itemMeta(t, { skipDue: true }), `item:${t.id}`, hasTime(t.due_at) ? Date.parse(t.due_at) : null);
    for (const m of (data.meds || []).filter((x) => medDueOn(x, date))) { for (const slot of slotsOn(m, date)) { const [hh, mm] = slot.split(':').map(Number); const t0 = new Date(d0); t0.setHours(hh, mm, 0, 0); row(fmtSlot(slot), m.name, `Medication${m.dose ? ` · ${esc(m.dose)}` : ''}`, `med:${m.id}`, +t0); } }
    for (const h of (data.home_tasks || []).filter((t) => homeInfo(t).due === date)) row('', h.name, `Home · ${esc(h.room || '')}`, `home:${h.id}`);
    for (const p of data.people.filter((x) => x.bday_notify !== 0 && isOn(x.birthday))) row('', `${p.name}'s birthday`, 'People', `person:${p.id}`);
    for (const pd of (data.person_dates || []).filter((x) => isOn(x.date))) { const p = data.people.find((x) => x.id === pd.person_id); if (p && inCircle(p)) row('', `${p.name}: ${pd.label}`, 'People', `person:${p.id}`); }
    for (const t of (data.trips || []).filter((x) => x.start_date <= date && (x.end_date || x.start_date) >= date)) row('', t.name, 'Trip', `trip:${t.id}`);
    const ml = mealFor(date);
    sheet.innerHTML = `<form method="dialog">
      <h3>${esc(d0.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }))}</h3>
      <button type="button" class="dinner-main day-dinner" data-open="meal:${date}"><span class="dicon">${mealIcon}</span><span style="min-width:0;flex:1"><span class="label">Dinner</span><strong>${ml ? esc(mealLine(ml)) : 'Not planned · tap to plan'}</strong></span></button>
      ${rows.length ? `<div class="card"><ul class="list">${rows.sort((x, y) => (x.at === null) !== (y.at === null) ? (x.at === null ? -1 : 1) : (x.at || 0) - (y.at || 0)).map((x) => x.html).join('')}</ul></div>` : '<div class="allclear">Nothing on this day yet.</div>'}
      <div class="actions"><button type="button" class="btn ghost" data-open="new:${date}">+ Add a task this day</button><span class="grow"></span><button type="button" class="btn dark" data-sheet="close">Done</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    form.querySelector('[data-sheet="close"]').onclick = () => sheet.close();
    form.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => {
      const [kind, id] = b.dataset.open.split(/:(.+)/);
      const n = +id;
      if (kind === 'event') openEvent(data.events.find((x) => x.id === n));
      else if (kind === 'item') { const t = taskById(n); if (t) openTask(t); }
      else if (kind === 'med') { const t = taskById(n); if (t) openTask(t); }
      else if (kind === 'home') openHomeTask(data.home_tasks.find((x) => x.id === n));
      else if (kind === 'person') openPerson(data.people.find((x) => x.id === n));
      else if (kind === 'trip') openTrip(data.trips.find((x) => x.id === n));
      else if (kind === 'meal') openMeal(id);
      else if (kind === 'new') openTask({ kind: 'task', date: id });
    }; });
    showSheet();
  }

  // ---------- medications ----------
  const todayYmd = () => ymd(startOfDay());
  const slotDate = (slot) => { const [h, mi] = slot.split(':').map(Number); const d = new Date(); d.setHours(h, mi, 0, 0); return d; };
  function medSlotsToday() {
    const date = todayYmd();
    const logs = new Map((data.med_logs || []).filter((l) => l.date === date).map((l) => [`${l.med_id}|${l.slot}`, l]));
    const out = [];
    for (const m of data.meds || []) for (const slot of slotsOn(m, date)) out.push({ med: m, slot, at: slotDate(slot), log: logs.get(`${m.id}|${slot}`) || null });
    return out.sort((a, b) => a.at - b.at);
  }

  // Log a dose: today's by default, or an earlier day's (a dose taken late at night and logged the next day)
  async function logMed(id, slot, status = 'taken', date = todayYmd()) {
    const m = (data.meds || []).find((x) => x.id === id);
    const isToday = date === todayYmd();
    const dayTxt = isToday ? 'today' : date === TK.addDays(todayYmd(), -1) ? 'yesterday' : parseDay(date).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    const prev = (data.med_logs || []).find((l) => l.med_id === id && l.date === date && l.slot === slot);
    if (status === 'taken' && prev && prev.status === 'taken') { toast(`Already logged as taken ${dayTxt}. Not logged twice.`); return; }
    await api(`/api/tasks/${id}/log`, { body: { occ: `${date} ${slot}`, status: status === 'taken' ? 'done' : status } });
    const undo = status === 'undo' ? null : remember(`${status === 'skipped' ? 'Skipped' : 'Took'} ${m ? m.name : 'dose'} (${isToday ? '' : `${dayTxt} `}${fmtSlot(slot)})`, { k: 'med', id, date, slot });
    await refresh();
    toast(status === 'undo' ? 'Undone' : status === 'skipped' ? `Skipped ${dayTxt}'s dose` : `${m ? m.name : 'Dose'} logged as taken${isToday ? '' : ` ${dayTxt}`}`, undo);
  }

  // Medication sheet: preset chips; the days or dates you tap set how many doses there are.
  const MED_PRESETS = [['daily', 'Daily'], ['2day', '2× a day'], ['weekly', 'Weekly'], ['2week', '2× a week'], ['2wk', 'Every 2 weeks'], ['monthly', 'Monthly'], ['2month', '2× a month'], ['custom', 'Custom']];
  const MED_KIND = { daily: 'day', '2day': 'day', weekly: 'week', '2week': 'week', monthly: 'month', '2month': 'month', '2wk': 'every', custom: 'every' };
  function medState(m) {
    let own = {};
    try { own = JSON.parse(m.dose_times || '{}') || {}; } catch (_) { own = {}; }
    const base = String(m.times || '08:00').split(',').filter(Boolean);
    const n = Math.max(1, +m.interval_n || 1);
    const st = { p: 'daily', dayTimes: base.length ? base : ['08:00'], days: [], dayT: {}, dates: [], dateT: {}, every: 2, unit: 'weeks',
      start: m.start_date || todayYmd(), time: base[0] || '08:00', remind: m.remind || 'hourly' };
    if (!m.id) return st;
    if ((m.freq || 'daily') === 'daily') {
      if (n === 1) st.p = st.dayTimes.length > 1 ? '2day' : 'daily';
      else Object.assign(st, { p: 'custom', every: n, unit: 'days' });
    } else if (m.freq === 'weekly') {
      const days = String(m.weekdays || '').split(',').filter((x) => x !== '').map(Number);
      if (n === 1) { st.p = days.length === 1 ? 'weekly' : '2week'; st.days = days; days.forEach((d) => { st.dayT[d] = own[d] || base[0] || '08:00'; }); }
      else Object.assign(st, { p: n === 2 ? '2wk' : 'custom', every: n, unit: 'weeks' });
    } else if (m.freq === 'monthly') {
      const ds = String(m.month_days || m.month_day || '').split(',').map(Number).filter((x) => x >= 1);
      if (n === 1) { st.p = ds.length > 1 ? '2month' : 'monthly'; st.dates = ds; ds.forEach((d) => { st.dateT[d] = own[d] || base[0] || '08:00'; }); }
      else Object.assign(st, { p: 'custom', every: n, unit: 'months' });
    }
    return st;
  }
  function medPick(st, p) {
    const wasEvery = MED_KIND[st.p] === 'every';
    st.p = p;
    const t = st.time || '08:00';
    if (p === 'daily') st.dayTimes = st.dayTimes.slice(0, 1);
    if (p === '2day') st.dayTimes = [st.dayTimes[0] || '08:00', st.dayTimes[1] || '20:00'];
    if (p === 'weekly' || p === '2week') {
      const want = p === 'weekly' ? 1 : 2;
      if (st.days.length !== want) st.days = p === 'weekly' ? [new Date().getDay()] : [1, 4];
      st.days.forEach((d) => { st.dayT[d] = st.dayT[d] || t; });
    }
    if (p === 'monthly' || p === '2month') {
      const want = p === 'monthly' ? 1 : 2;
      if (st.dates.length !== want) st.dates = p === 'monthly' ? [new Date().getDate()] : [1, 15];
      st.dates.forEach((d) => { st.dateT[d] = st.dateT[d] || t; });
    }
    if (p === '2wk') Object.assign(st, { every: 2, unit: 'weeks' });
    if (p === 'custom' && !wasEvery) Object.assign(st, { every: 3, unit: 'days' });
  }
  function medSummary(st) {
    const k = MED_KIND[st.p];
    const times = (c) => (c === 1 ? 'Once' : c === 2 ? 'Twice' : `${c} times`);
    if (k === 'day') return `${times(st.dayTimes.length)} a day · ${st.dayTimes.map(fmtSlot).join(', ')}`;
    if (k === 'week') return st.days.length ? `${times(st.days.length)} a week · ${[...st.days].sort().map((d) => `${WEEKDAY_NAMES[d]} ${fmtSlot(st.dayT[d] || '08:00')}`).join(', ')}` : 'Pick at least one day';
    if (k === 'month') return st.dates.length ? `${times(st.dates.length)} a month · ${[...st.dates].sort((a, b) => a - b).map((d) => `the ${ORDINAL(d)} ${fmtSlot(st.dateT[d] || '08:00')}`).join(', ')}` : 'Pick at least one date';
    const unit = st.every === 1 ? st.unit.slice(0, -1) : st.unit;
    return `Every ${st.every} ${unit} at ${fmtSlot(st.time)} · starting ${parseDay(st.start).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`;
  }
  function medPanel(st) {
    const k = MED_KIND[st.p];
    const timeRow = (label, key, val) => `<label class="mrow"><span>${esc(label)}</span><input type="time" data-mt="${key}" value="${esc(val)}" required></label>`;
    if (k === 'day') return `<div class="lbl">Times each day</div>${st.dayTimes.map((t, i) => `<div class="mrow-wrap">${timeRow(`Dose ${i + 1}`, `day:${i}`, t)}${st.dayTimes.length > 1 ? `<button type="button" class="mx" data-mrm="${i}" aria-label="Remove dose ${i + 1}">×</button>` : ''}</div>`).join('')}
      ${st.dayTimes.length < 6 ? '<button type="button" class="madd" data-madd="1">+ Another time</button>' : ''}`;
    if (k === 'week') return `<div class="lbl">Which days (tap to add or remove)</div>
      <div class="mdays" role="group" aria-label="Days of the week">${WEEKDAY_NAMES.map((d, i) => `<button type="button" data-mday="${i}" aria-pressed="${st.days.includes(i)}" aria-label="${d}">${d[0]}</button>`).join('')}</div>
      ${st.days.length ? `<div class="lbl">Time for each day</div>${[...st.days].sort().map((d) => timeRow(WEEKDAY_NAMES[d], `wd:${d}`, st.dayT[d] || '08:00')).join('')}` : ''}`;
    if (k === 'month') return `<div class="lbl">Which dates (tap to add or remove)</div>
      <div class="mdates" role="group" aria-label="Dates of the month">${Array.from({ length: 31 }, (_, i) => `<button type="button" data-mdate="${i + 1}" aria-pressed="${st.dates.includes(i + 1)}">${i + 1}</button>`).join('')}</div>
      ${st.dates.length ? `<div class="lbl">Time for each date</div>${[...st.dates].sort((a, b) => a - b).map((d) => timeRow(`The ${ORDINAL(d)}`, `md:${d}`, st.dateT[d] || '08:00')).join('')}` : ''}
      ${st.dates.some((d) => d > 28) ? '<p class="hint">In shorter months, a late date moves to the last day of the month.</p>' : ''}`;
    return `<div class="lbl">Repeat</div>
      <div class="mevery">Every <button type="button" data-mstep="-1" aria-label="Fewer">−</button><b>${st.every}</b><button type="button" data-mstep="1" aria-label="More">+</button>
        <select data-munit aria-label="Unit">${['days', 'weeks', 'months'].map((u) => `<option${u === st.unit ? ' selected' : ''}>${u}</option>`).join('')}</select></div>
      <label class="mrow"><span>First dose</span><input type="date" data-mstart value="${esc(st.start)}" required></label>
      ${timeRow('Time', 'every', st.time)}`;
  }

  // The preset-chip schedule picker (medications, and Custom repeats on any task)
  function bindMedPicker(root, st, draw) {
    root.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !root.contains(b)) return;
      if (b.dataset.mp) { medPick(st, b.dataset.mp); draw(); return; }
      if (b.dataset.mday !== undefined) {
        const d = +b.dataset.mday;
        st.days = st.days.includes(d) ? st.days.filter((x) => x !== d) : [...st.days, d];
        if (st.days.includes(d)) st.dayT[d] = st.dayT[d] || st.dayT[st.days[0]] || st.time || '08:00';
        st.p = st.days.length === 1 ? 'weekly' : '2week'; draw(); return;
      }
      if (b.dataset.mdate) {
        const d = +b.dataset.mdate;
        st.dates = st.dates.includes(d) ? st.dates.filter((x) => x !== d) : [...st.dates, d];
        if (st.dates.includes(d)) st.dateT[d] = st.dateT[d] || st.dateT[st.dates[0]] || st.time || '08:00';
        st.p = st.dates.length === 1 ? 'monthly' : '2month'; draw(); return;
      }
      if (b.dataset.madd) { st.dayTimes.push(st.dayTimes.length === 1 ? '20:00' : '12:00'); st.p = '2day'; draw(); return; }
      if (b.dataset.mrm !== undefined) { st.dayTimes.splice(+b.dataset.mrm, 1); st.p = st.dayTimes.length > 1 ? '2day' : 'daily'; draw(); return; }
      if (b.dataset.mstep) { st.every = Math.min(52, Math.max(1, st.every + +b.dataset.mstep)); if (st.p === '2wk' && !(st.every === 2 && st.unit === 'weeks')) st.p = 'custom'; draw(); }
    });
    root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.mt) {
        const [kind, key] = t.dataset.mt.split(':');
        if (kind === 'day') st.dayTimes[+key] = t.value;
        if (kind === 'wd') st.dayT[+key] = t.value;
        if (kind === 'md') st.dateT[+key] = t.value;
        if (kind === 'every') st.time = t.value;
      }
      if (t.matches('[data-munit]')) { st.unit = t.value; st.p = st.every === 2 && st.unit === 'weeks' ? '2wk' : 'custom'; draw(); return; }
      if (t.matches('[data-mstart]')) st.start = t.value || todayYmd();
      const sum = root.querySelector('.msum'); if (sum) sum.textContent = medSummary(st);
    });
  }
  function medPickerSchedule(st, startDefault) {
    const k = MED_KIND[st.p];
    const out = { weekdays: '', month_days: null, dose_times: null, start_date: startDefault };
    if (k === 'day') return { ...out, freq: 'daily', interval_n: 1, times: [...new Set(st.dayTimes.filter(Boolean))].sort().join(',') };
    if (k === 'week') {
      if (!st.days.length) return { error: 'Pick at least one day' };
      const dt = Object.fromEntries(st.days.map((d) => [d, st.dayT[d] || '08:00']));
      return { ...out, freq: 'weekly', interval_n: 1, weekdays: [...st.days].sort().join(','), dose_times: dt, times: Object.values(dt).sort()[0] };
    }
    if (k === 'month') {
      if (!st.dates.length) return { error: 'Pick at least one date' };
      const dt = Object.fromEntries(st.dates.map((d) => [d, st.dateT[d] || '08:00']));
      return { ...out, freq: 'monthly', interval_n: 1, month_days: [...st.dates].sort((a, b) => a - b).join(','), dose_times: dt, times: Object.values(dt).sort()[0] };
    }
    const start = parseDay(st.start);
    const r = { ...out, interval_n: st.every, times: st.time || '08:00', start_date: st.start, freq: { days: 'daily', weeks: 'weekly', months: 'monthly' }[st.unit] };
    if (st.unit === 'weeks') r.weekdays = String(start.getDay());
    if (st.unit === 'months') r.month_days = String(start.getDate());
    return r;
  }

  // ---------- contacts import with review ----------
  function openContactsReview(cards) {
    const existing = new Set(data.people.map((p) => p.external_id));
    const keyOf = (c) => c.uid || `name:${c.name.toLowerCase()}`;
    const st = { sel: new Set(), f: 'all', q: '', fields: { birthday: true, dates: true, email: false, notes: false } };
    const total = cards.length, withB = cards.filter((c) => c.birthday).length;
    const shown = () => cards.filter((c) => (st.f === 'bday' ? c.birthday : st.f === 'sel' ? st.sel.has(keyOf(c)) : st.f === 'new' ? !existing.has(keyOf(c)) : true)
      && (!st.q || c.name.toLowerCase().includes(st.q)));
    const draw = () => {
      const list = shown();
      const body = sheet.querySelector('.review-list');
      body.innerHTML = list.slice(0, 600).map((c) => {
        const k = keyOf(c);
        const bits = [c.birthday ? `Birthday ${birthdayIn(c.birthday).date.toLocaleDateString([], { month: 'short', day: 'numeric' })}` : '', c.dates.length ? c.dates.map((d) => d.label).join(', ') : '', existing.has(k) ? 'already in app' : ''].filter(Boolean).join(' · ');
        return `<li class="row"><label class="rv"><input type="checkbox" data-k="${esc(k)}"${st.sel.has(k) ? ' checked' : ''}><span><span class="t">${esc(c.name)}</span>${bits ? `<span class="meta">${esc(bits)}</span>` : ''}</span></label></li>`;
      }).join('') + (list.length > 600 ? `<li class="row"><span class="meta">Showing 600 of ${list.length}. Search to narrow.</span></li>` : '') || '<li class="row"><span class="meta">No contacts match.</span></li>';
      sheet.querySelector('.rv-count').textContent = `${st.sel.size} selected`;
      sheet.querySelector('[data-rv="go"]').disabled = !st.sel.size;
      sheet.querySelector('[data-rv="go"]').textContent = st.sel.size ? `Import ${st.sel.size}` : 'Import';
      sheet.querySelectorAll('[data-rf]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.rf === st.f)));
    };
    sheet.innerHTML = `<form method="dialog" class="review">
      <h3>Choose contacts</h3>
      <p class="sub">${total} in the file · ${withB} with birthdays. Nothing leaves your device until you tap Import, and only the people and details you pick are sent.</p>
      <div class="field"><span>Include</span><div class="filters">${[['birthday', 'Birthday'], ['dates', 'Anniversaries'], ['email', 'Email'], ['notes', 'Notes']]
        .map(([k, v]) => `<button type="button" data-fld="${k}" aria-pressed="${st.fields[k]}">${v}</button>`).join('')}</div></div>
      <input class="search" type="search" placeholder="Search names" aria-label="Search contacts" data-rv="q">
      <div class="filters">${[['all', 'All'], ['bday', 'With birthday'], ['new', 'Not in app'], ['sel', 'Selected']].map(([k, v]) => `<button type="button" data-rf="${k}">${v}</button>`).join('')}</div>
      <div class="btns"><button type="button" class="pbtn" data-rv="all">Select all shown</button><button type="button" class="pbtn" data-rv="none">Clear</button><span class="rv-count meta" style="align-self:center"></span></div>
      <div class="card review-card"><ul class="list review-list"></ul></div>
      <div class="actions"><span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Cancel</button><button type="submit" class="btn dark" data-rv="go">Import</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    form.addEventListener('change', (e) => { const k = e.target.dataset.k; if (!k) return; if (e.target.checked) st.sel.add(k); else st.sel.delete(k); draw(); });
    form.querySelector('[data-rv="q"]').oninput = (e) => { st.q = e.target.value.trim().toLowerCase(); draw(); };
    form.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.rf) { st.f = b.dataset.rf; draw(); }
      else if (b.dataset.fld) { st.fields[b.dataset.fld] = !st.fields[b.dataset.fld]; b.setAttribute('aria-pressed', String(st.fields[b.dataset.fld])); }
      else if (b.dataset.rv === 'all') { shown().forEach((c) => st.sel.add(keyOf(c))); draw(); }
      else if (b.dataset.rv === 'none') { st.sel.clear(); draw(); }
      else if (b.dataset.sheet === 'close') sheet.close();
    });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const F = st.fields;
      const contacts = cards.filter((c) => st.sel.has(keyOf(c))).map((c) => ({
        uid: c.uid || null, name: c.name, birthday: F.birthday ? c.birthday || null : null, phone: null, // phone numbers are never imported
        email: F.email ? c.email || null : null, notes: F.notes ? c.notes || null : null, dates: F.dates ? c.dates : [],
      }));
      try {
        sheet.close(); toast('Importing…');
        const res = await api('/api/import/contacts', { body: { contacts } });
        await refresh();
        toast(`Imported ${res.imported} people (${res.withBirthday} with birthdays)`);
      } catch (err) { toast(err.message); }
    };
    draw();
    showSheet();
  }

  // ---------- search ----------
  function viewSearch(q) {
    const t = q.toLowerCase();
    const has = (...xs) => xs.some((x) => x && String(x).toLowerCase().includes(t));
    const items = data.items.filter((i) => has(i.title, i.notes)).slice(0, 30);
    const people = data.people.filter((p) => has(p.name, p.notes) || (data.gifts || []).some((g) => g.person_id === p.id && has(g.idea))).slice(0, 20);
    const events = data.events.filter((e) => has(e.title, e.location, e.pref && e.pref.note)).slice(0, 20);
    const trips = (data.trips || []).filter((x) => has(x.name));
    const meds = (data.meds || []).filter((m) => has(m.name, m.notes, m.dose));
    const habits = myHabits().filter((h) => has(h.title, (h.details || {}).notes));
    const homes = (data.home_tasks || []).filter((h) => has(h.name, h.room, h.notes)).slice(0, 30);
    const shows = showsAll().filter((t) => has(t.title, (t.details || {}).watch_on, (t.details || {}).service));
    const credits = data.rewards ? (() => { const out2 = []; for (const c of data.rewards.cards) for (const b of RW.visibleBenefits(c)) if (b.kind === 'credit' && has(b.name, c.name, b.note)) out2.push({ c, b }); return out2.slice(0, 30); })() : [];
    const dinners = (data.tasks || []).filter((t) => t.kind === 'meal' && !t.archived && has(t.title, (t.details || {}).notes)).sort((x, y) => y.date.localeCompare(x.date)).slice(0, 20);
    const rows = [
      section('Tasks & notes', items.map((i) => itemRow(i))),
      section('People', people.map((p) => personRow(p, [p.circle ? CIRCLES[p.circle] : '', (data.gifts || []).filter((g) => g.person_id === p.id && has(g.idea)).map((g) => `gift: ${esc(g.idea)}`).join(', ')].filter(Boolean).join(' · ')))),
      section('Calendar', events.map((e) => eventRow(e, { when: weekday(e.start_at), meta: placeLines(`${esc(new Date(e.start_at).toLocaleDateString([], { month: 'short', day: 'numeric' }))}${e.all_day ? '' : ` · ${esc(fmtTime(e.start_at))}`}`, e) }))),
      section('Trips', trips.map((x) => `<li class="row"><a class="row-main" style="text-decoration:none;color:inherit" href="${esc(x.link || '#')}" target="_blank" rel="noopener"><div class="t">${esc(x.name)}</div><div class="meta">${esc(fmtRange(x.start_date, x.end_date))}</div></a></li>`)),
      section('Medications', meds.map((m) => allRow({ icon: 'pill', cls: 'k-med', title: esc(m.name), meta: esc(describeSchedule(m)), open: `data-act="med-open" data-id="${m.id}"` }))),
      section('Routines', habits.map((h) => allRow({ icon: 'repeat', cls: 'k-habit', title: esc(h.title), meta: streakOf(h).current ? `${streakOf(h).current} 🔥` : 'Routine', open: `data-act="task-open" data-id="${h.id}"` }))),
      section('Home', homes.map((h) => homeRow(h, homeInfo(h)))),
      section('Shows', shows.map(showRow)),
      section('Credits', credits.map(({ c, b }) => allRow({ icon: 'card', cls: 'k-credit', title: esc(b.name), meta: `${esc(rwOwner(c))}'s ${esc(c.name)}`, open: `data-act="rw-ben" data-card="${esc(c.id)}" data-ben="${esc(b.id)}"` }))),
      section('Dinners', dinners.map((t) => allRow({ when: shortDate(t.date), icon: 'fork', cls: 'k-meal', title: esc(t.title), open: `data-act="meal-open" data-date="${t.date}"` }))),
    ].join('');
    return rows || `<div class="allclear">Nothing matches “${esc(q)}”.</div>`;
  }

  function untilText(iso) {
    const mins = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000));
    if (mins < 60) return `${mins} min`;
    const h = Math.floor(mins / 60), m = mins % 60;
    return m ? `${h} hr ${m} min` : `${h} hr`;
  }

  // All: every kind of task in one place, filtered by type (and by area for everyday tasks)
  // Lists opens to an index of these (like Reminders); each opens full screen. [key, name, icon, colour, what + adds]
  const ALL_TYPES = [['tasks', 'Tasks', 'check', 'k-task', 'task'], ['habits', 'Routines', 'repeat', 'k-habit', 'habit'], ['meds', 'Medications', 'pill', 'k-med', 'med'],
    ['home', 'Home', 'home', 'k-home', 'home'], ['people', 'People', 'people', 'k-people', 'person'], ['credits', 'Credits', 'card', 'k-credit', 'credit'],
    ['dinners', 'Dinners', 'fork', 'k-meal', 'meal'], ['shows', 'Shows', 'tv', 'k-show', 'show']];
  const everyText = (n) => esc(CHECKINS[n || 30] || `Every ${n} days`);
  function allRow({ when = '', icon, cls = '', title, meta = '', open, done = null }) {
    return `<li class="row"><span class="when">${whenHtml(when)}</span>${kindMark(icon, cls)}<button type="button" class="row-main" ${open}><div class="t t2">${title}</div>${meta ? `<div class="meta">${meta}</div>` : ''}</button>${done ? `<button type="button" class="check" ${done.attrs} aria-label="${esc(done.label)}"></button>` : ''}</li>`;
  }
  const shortDate = whenShort;
  function allSections(type) {
    const out = [];
    const want = (k) => type === k;
    const section = (title, rows, empty) => (rows.length ? listCard(rows) : `<div class="allclear">${empty}</div>`); // headings come from the page title
    if (want('tasks')) {
      const open = data.items.filter((i) => i.status === 'open');
      const tasks = open.filter((i) => i.kind === 'task');
      const whenFor = (i) => (isLate(i.due_at) ? 'Late' : whenShort(i.due_at));
      const dated = tasks.filter((i) => i.due_at).sort((x, y) => Date.parse(x.due_at) - Date.parse(y.due_at));
      out.push(section(`Tasks <span class="n">${tasks.length}</span>`, [...dated.map((i) => itemRow(i, { when: whenFor(i), skipDue: true })), ...tasks.filter((i) => !i.due_at).map((i) => itemRow(i))], type === 'tasks' ? 'No open tasks.' : null, { key: 'all-tasks' }));
      const notes = open.filter((i) => i.kind === 'note');
      if (notes.length) out.push(sectionH(`Notes <span class="n">${notes.length}</span>`, notes.map((i) => itemRow(i)), null, { key: 'all-notes' }));
    }
    if (want('habits')) {
      const hs = myHabits();
      out.push(section(`Routines <span class="n">${hs.length}</span>`, hs.map((t) => { const s2 = streakOf(t); return allRow({ icon: 'repeat', cls: 'k-habit', title: esc(t.title), meta: [esc(TK.describeRepeat(t)), s2.current ? `${s2.current} 🔥` : '', s2.best > s2.current ? `best ${s2.best}` : ''].filter(Boolean).join(' · '), open: `data-act="task-open" data-id="${t.id}"` }); }), type === 'habits' ? 'No routines yet. Tap + to add one.' : null, { key: 'all-habits' }));
    }
    if (want('meds')) {
      const ms = data.meds || [];
      out.push(section(`Medications <span class="n">${ms.length}</span>`, ms.map((m) => allRow({ icon: 'pill', cls: 'k-med', title: `${esc(m.name)}${m.dose ? ` <span class="tdim">${esc(m.dose)}</span>` : ''}`, meta: esc(describeSchedule(m)), open: `data-act="med-open" data-id="${m.id}"` })), type === 'meds' ? 'No medications yet.' : null, { key: 'all-meds' }));
    }
    if (want('home')) {
      const hs = (data.home_tasks || []).map((t) => ({ t, i: homeInfo(t) })).filter((x) => !x.i.completed).sort((x, y) => x.i.k - y.i.k);
      const list = type === 'home' ? hs : hs.filter((x) => x.i.k <= daysToMonthEnd(todayYmd()));
      out.push(section(`Home <span class="n">${list.length}</span>`, list.map(({ t, i }) => homeRow(t, i)), type === 'home' ? 'No Home tasks.' : null, { key: 'all-home' }));
    }
    if (want('people')) {
      const today = todayYmd();
      const ps = (data.tasks || []).filter((t) => ['birthday', 'pdate', 'catchup'].includes(t.kind) && !t.archived)
        .map((t) => ({ t, next: t.kind === 'catchup' ? t.date : TK.nextDate(t, today) })).filter((x) => x.next).sort((x, y) => x.next.localeCompare(y.next));
      const list = type === 'people' ? ps : ps.filter((x) => x.next <= TK.addDays(today, 30));
      out.push(section(`People <span class="n">${list.length}</span>`, list.map(({ t, next }) => allRow({ when: shortDate(next < today ? today : next), icon: t.kind === 'birthday' ? 'balloon' : t.kind === 'catchup' ? 'chat' : 'heart', cls: 'k-people', title: esc(t.title),
        meta: t.kind === 'catchup' ? everyText((t.details || {}).every) : next < TK.addDays(today, 7) ? esc(parseDay(next).toLocaleDateString([], { month: 'long', day: 'numeric' })) : '', // later ones show the date on the left
        done: next === today && t.kind !== 'catchup' && !taskLog(t).some((l) => l.occ === today) ? { attrs: `data-act="task-done" data-id="${t.id}" data-occ="${today}"`, label: t.kind === 'birthday' ? `Wished them: ${t.title}` : `Done: ${t.title}` } : null, open: `data-act="task-open" data-id="${t.id}"` })), type === 'people' ? 'No birthdays, dates or catch-ups yet.' : null, { key: 'all-people' }));
    }
    if (want('credits') && data.rewards) {
      const ctx = rwCtx();
      const cr = RW.openCredits(ctx).sort((x, y) => x.days - y.days || y.left - x.left);
      out.push(section(`Credits <span class="n">${cr.length}</span>`, cr.map((x) => allRow({ when: shortDate(RW.ymd(x.info.end)), icon: 'card', cls: 'k-credit', title: `${esc(x.b.name)} · ${esc(RW.money(x.left))}`, meta: `${esc(rwOwner(x.c))}'s ${esc(x.c.name)}${x.days <= 7 ? ` · ends ${esc(rwDate(x.info.end))}` : ''}`, open: `data-act="rw-ben" data-card="${esc(x.c.id)}" data-ben="${esc(x.b.id)}"` })), anyCredits() ? 'Every credit is used.' : 'No credits yet. Tap + to add one.', { key: 'all-credits' }));
    }
    if (want('dinners')) {
      const ds = (data.meals || []).filter((m) => m.date >= todayYmd()).sort((x, y) => x.date.localeCompare(y.date));
      out.push(section(`Dinners <span class="n">${ds.length}</span>`, ds.map((m) => allRow({ when: shortDate(m.date), icon: 'fork', cls: 'k-meal', title: esc(mealLine(m)), meta: m.notes ? esc(m.notes) : '', open: `data-act="meal-open" data-date="${m.date}"` })), type === 'dinners' ? '<button type="button" class="link" data-act="go-meals">No dinners planned. Plan this week ›</button>' : null, { key: 'all-dinners' }));
    }
    if (want('shows')) out.push(showSections(type));
    return out.join('');
  }

  // How many are waiting in each list (shown on the Lists index)
  function listCount(k) {
    const today = todayYmd();
    if (k === 'tasks') return data.items.filter((i) => i.status === 'open' && i.kind === 'task').length;
    if (k === 'habits') return myHabits().length;
    if (k === 'meds') return (data.meds || []).length;
    if (k === 'home') return (data.home_tasks || []).map(homeInfo).filter((i) => !i.completed && i.k <= daysToMonthEnd(today)).length;
    if (k === 'people') return (data.tasks || []).filter((t) => ['birthday', 'pdate', 'catchup'].includes(t.kind) && !t.archived)
      .map((t) => (t.kind === 'catchup' ? t.date : TK.nextDate(t, today))).filter(Boolean).length;
    if (k === 'credits') return data.rewards ? RW.openCredits(rwCtx()).length : 0;
    if (k === 'dinners') return (data.meals || []).filter((m) => m.date >= today).length;
    if (k === 'shows') return showsAll().length;
    return 0;
  }
  const openList = () => location.hash.split('/')[1] || null; // which list is open, from the address (so the back gesture works)
  function viewAll() {
    const type = ALL_TYPES.find((x) => x[0] === openList());
    if (!type) {
      const rows = ALL_TYPES.map(([k, name, icon, cls]) => `<li class="row"><button type="button" class="row-main lix" data-act="all-type" data-v="${k}">${kindMark(icon, cls)}<span class="t">${name}</span><span class="lix-n">${listCount(k) || ''}</span><span class="lix-go" aria-hidden="true">›</span></button></li>`);
      return `
      <header class="head-row"><h1>Lists</h1><span class="hhead-acts"><button type="button" class="link" data-act="recent" style="min-height:36px">Recent</button></span></header>
      <input class="search" id="allsearch" type="search" placeholder="Search everything" aria-label="Search everything" value="${esc(ui.q)}">
      ${ui.q.trim() ? viewSearch(ui.q.trim()) : `<div class="card no-when lix-card"><ul class="list">${rows.join('')}</ul></div>`}`;
    }
    const [k, name, , , adds] = type;
    const back = '<button type="button" class="link lix-back" data-act="all-type" data-v="">‹ Lists</button>';
    if (k === 'home') return back + viewHome(); // Home has its own header (Select, +)
    const done = k === 'tasks' ? data.items.filter((i) => i.status === 'done' && i.done_at && Date.now() - Date.parse(i.done_at) < DAY) : [];
    return `${back}
      <header class="head-row"><h1>${name} <span class="count">${listCount(k) || ''}</span></h1><button type="button" class="sec-add" data-act="add-kind" data-v="${adds}" aria-label="Add to ${name}">${PLUS}</button></header>
      ${allSections(k)}
      ${done.length ? `<button type="button" class="link" data-act="toggle-done">${ui.showDone ? 'Hide' : 'Show'} done today (${done.length})</button>
        ${ui.showDone ? listCard(done.map((i) => itemRow(i))) : ''}` : ''}`;
  }

  function viewPeople() {
    const q = ui.peopleQuery.toLowerCase();
    const list = data.people.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.notes || '').toLowerCase().includes(q));
    let rows, missing = [];
    if (ui.peopleFilter === 'reach' && !q) {
      rows = list.map((p) => ({ p, s: checkinStatus(p) })).filter((x) => x.s).sort((a, b) => a.s.left - b.s.left)
        .map((x) => personRow(x.p, x.s.overdue
          ? `<span class="late">${x.s.since === null ? 'No contact logged' : `${x.s.since} days`}</span> · ${esc((CHECKINS[x.p.checkin_days] || `every ${x.p.checkin_days} days`).toLowerCase())}`
          : `${x.s.since} days · due in ${x.s.left}`));
    } else if ((ui.peopleFilter === 'family' || ui.peopleFilter === 'close') && !q) {
      rows = list.filter((p) => p.circle === ui.peopleFilter).map((p) => {
        const g = (data.gifts || []).filter((x) => x.person_id === p.id && x.status === 'idea').length;
        const b = birthdayIn(p.birthday);
        return personRow(p, [CIRCLES[p.circle], b ? `birthday ${b.days === 0 ? 'today' : `in ${b.days} day${b.days === 1 ? '' : 's'}`}` : '', g ? plural(g, 'gift idea') : ''].filter(Boolean).join(' · '));
      });
    } else if (ui.peopleFilter === 'birthdays' && !q) {
      rows = list.map((p) => ({ p, b: birthdayIn(p.birthday) })).filter((x) => x.b).sort((a, b) => a.b.days - b.b.days)
        .map((x) => personRow(x.p, (x.b.days === 0 ? 'Today' : `${x.b.date.toLocaleDateString([], { month: 'short', day: 'numeric' })} · in ${x.b.days} day${x.b.days === 1 ? '' : 's'}${x.b.turns ? ` · turns ${x.b.turns}` : ''}`) + (x.p.bday_notify === 0 ? ' · hidden from Today' : '')));
      // Everyone without a birthday, at the end, so gaps are easy to fill in
      missing = list.filter((p) => !birthdayIn(p.birthday)).map((p) => personRow(p, [p.circle ? CIRCLES[p.circle] : '', 'tap to add a birthday'].filter(Boolean).join(' · ')));
    } else {
      rows = list.slice(0, 200).map((p) => personRow(p, [p.birthday ? `Birthday ${birthdayIn(p.birthday).date.toLocaleDateString([], { month: 'short', day: 'numeric' })}` : '', p.checkin_days ? 'keeping in touch' : ''].filter(Boolean).join(' · ')));
    }
    const chips = [['birthdays', 'Birthdays'], ['family', 'Family'], ['close', 'Close friends'], ['reach', 'Keep in touch'], ['all', 'Everyone']]
      .map(([k, v]) => `<button type="button" data-act="pfilter" data-v="${k}" aria-pressed="${ui.peopleFilter === k}">${v}</button>`).join('');
    const empty = ui.peopleFilter === 'reach' ? 'No one yet. Open a person and choose how often to check in.'
      : ui.peopleFilter === 'family' ? 'No family yet. Open a person and set Circle to Family.'
      : ui.peopleFilter === 'close' ? 'No close friends yet. Open a person and set Circle to Close friend.'
      : data.people.length ? 'No matches.' : 'No people yet. Import your contacts in Settings.';
    return `
      <header class="head-row"><h1>People <span class="count">${data.people.length}</span></h1><button type="button" class="sec-add" data-act="new-person" aria-label="Add a person">${PLUS}</button></header>
      <input class="search" id="psearch" type="search" placeholder="Search names and notes" aria-label="Search people" value="${esc(ui.peopleQuery)}">
      <div class="chips-scroll filters" role="group" aria-label="People filter">${chips}</div>
      ${rows.length ? listCard(rows) : `<div class="allclear">${ui.peopleFilter === 'birthdays' && data.people.length ? 'No birthdays saved yet.' : empty}</div>`}
      ${missing.length ? `<section>${head(`Missing a birthday <span class="n">${missing.length}</span>`, { key: 'nobday' })}${isFolded('nobday') ? '' : listCard(missing)}</section>` : ''}
      <button type="button" class="link" data-act="new-person">+ Add a person</button>
    `;
  }

  function viewSettings() {
    const s = data.settings;
    const hours = (sel) => Array.from({ length: 24 }, (_, h) => `<option value="${h}"${+sel === h ? ' selected' : ''}>${new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' })}</option>`).join('');
    return `
      <header class="head-row"><h1>Settings</h1><a class="link" href="#today">Done</a></header>
      <div class="jump" role="navigation" aria-label="Settings sections"><button type="button" data-act="jump" data-to="set-you">You</button><button type="button" data-act="jump" data-to="set-today">Today</button><button type="button" data-act="jump" data-to="set-calendar">Calendar & people</button><button type="button" data-act="jump" data-to="set-travel">Travel</button><button type="button" data-act="jump" data-to="set-account">Account</button></div>
      <h2 class="set-group" id="set-you">You</h2>
      <form class="setting" id="settings-form">
        <strong>You</strong>
        <div class="two">
          <label class="field"><span>Quiet from</span><select name="quiet_start">${hours(s.quiet_start)}</select></label>
          <label class="field"><span>Until</span><select name="quiet_end">${hours(s.quiet_end)}</select></label>
        </div>
        <label class="field"><span>Morning briefing at</span><select name="briefing_hour">${hours(s.briefing_hour)}</select></label>
      </form>
      <div class="setting">
        <strong>Notifications</strong>
        ${viewPushSetting()}
        <label class="field"><span>Hourly birthday reminders: on the day, every hour until you mark them wished</span><select id="bday-hourly">${Object.entries({ off: 'Off', all: 'All circles', family: 'Family only', close: 'Close friends only', close_family: 'Close friends and family' }).map(([k, v]) => `<option value="${k}"${(s.bday_hourly || 'close_family') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
        <p class="hint">Other birthdays still show on Today and in your briefing. “All circles” includes people with no circle set.</p>
        <div class="btns"><button type="button" class="btn ghost" data-act="test-push">Send a test</button>
        <button type="button" class="btn ghost" data-act="briefing">Send briefing now</button></div>
      </div>
      <div class="setting">
        <strong>Backup</strong>
        <p>Downloads everything that's yours plus the shared Home, dinners and trips as one file. Save it to Files or iCloud Drive. ${s.last_backup_at ? `Last backup: ${esc(fmtDay(s.last_backup_at))}.` : 'No backup yet.'} Life adds a reminder once a month.</p>
        <div class="btns"><button type="button" class="btn ghost" data-act="backup">Download a backup</button></div>
      </div>
      <h2 class="set-group" id="set-today">Today</h2>
      <div class="setting">
        <strong>Weather</strong>
        <p>${s.weather_lat ? `Using a location near ${esc(weather && weather.place ? weather.place : `${s.weather_lat}, ${s.weather_lon}`)} (rounded to about 1 km). Forecasts come from the US National Weather Service.` : 'Show the forecast on Today and in your morning briefing. Your location is rounded to about 1 km and used only to ask the US National Weather Service for a forecast.'}</p>
        <div class="btns"><button type="button" class="btn ghost" data-act="locate">${s.weather_lat ? 'Update to my current location' : 'Use my current location'}</button>
        ${s.weather_lat ? '<button type="button" class="btn ghost" data-act="unlocate">Remove</button>' : ''}</div>
      </div>
      <div class="setting">
        <strong>Colors</strong>
        <div class="palettes" role="radiogroup" aria-label="Color palette">${(window.lifeTheme ? window.lifeTheme.palettes : []).map((p) => `<button type="button" class="pal" role="radio" aria-checked="${window.lifeTheme.palette() === p.key}" data-act="palette" data-v="${p.key}"><span class="pal-sw" aria-hidden="true">${p.swatches.map((c) => `<i style="background:${c}"></i>`).join('')}</span><span>${esc(p.name)}</span></button>`).join('')}</div>
        <p>${(() => { const t = window.lifeTheme && window.lifeTheme.today; if (!t) return 'Colors switch at sunrise and sunset.'; const f = (d) => fmtTime(d.toISOString()); return `Night colors start at sunset (${f(t.set)} today) and day colors return at sunrise (${f(t.rise)}).${window.lifeTheme.hasLocation() ? '' : ' Add your weather location for exact times; until then it uses 7a and 7p.'}`; })()}</p>
      </div>
      <div class="setting">
        <strong>Routines</strong>
        <p>${myHabits().length ? esc(myHabits().map((h) => h.title).join(', ')) : 'None yet. Add a few small daily things to check off on Today.'}</p>
        <div class="btns"><button type="button" class="btn ghost" data-act="edit-habits">${myHabits().length ? 'Edit routines' : 'Add routines'}</button></div>
      </div>
      <div class="setting">
        <strong>Medications</strong>
        <p>${(data.meds || []).length ? esc(data.meds.map((m) => `${m.name} (${allTimes(m).map(fmtSlot).join(', ')})`).join(' · ')) : 'Track daily medicine: a reminder at each dose time, hourly until taken, and a guard against taking it twice.'}</p>
        ${(data.meds || []).length ? `<ul class="list">${data.meds.map((m) => `<li class="row"><button type="button" class="row-main" data-act="med-open" data-id="${m.id}"><div class="t">${esc(m.name)}${m.dose ? ` · ${esc(m.dose)}` : ''}</div><div class="meta">${esc(describeSchedule(m))}${medDueOn(m, todayYmd()) ? ' · today' : (() => { const nd = nextDue(m, todayYmd()); return nd ? ` · next ${esc(parseDay(nd).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}` : ''; })()}</div></button></li>`).join('')}</ul>` : ''}
        <button type="button" class="link" data-act="med-new">+ Add a medication</button>
      </div>
      <form class="setting" id="meal-form">
        <strong>Dinner planning</strong>
        <p>A Sunday nudge if any night that week (Sun–Sat) doesn't have a dinner plan yet. Your plan for tonight also appears in the morning briefing.</p>
        <label class="field"><span>Sunday reminder at</span><select name="meal_plan_hour"><option value="-1"${s.meal_plan_hour === '-1' ? ' selected' : ''}>Off</option>${[9, 10, 12, 14, 16, 17, 18, 19].map((h) => `<option value="${h}"${(s.meal_plan_hour === undefined || s.meal_plan_hour === '' ? 16 : +s.meal_plan_hour) === h ? ' selected' : ''}>${new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' })}</option>`).join('')}</select></label>
      </form>
      <form class="setting" id="wrap-form">
        <strong>Evening wrap-up</strong>
        <p>A nudge at night with what you finished and what's left.</p>
        <label class="field"><span>Send at</span><select name="wrap_hour"><option value="-1"${s.wrap_hour === '-1' ? ' selected' : ''}>Off</option>${[18, 19, 20, 21, 22].map((h) => `<option value="${h}"${(s.wrap_hour === undefined || s.wrap_hour === '' ? 21 : +s.wrap_hour) === h ? ' selected' : ''}>${new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' })}</option>`).join('')}</select></label>
      </form>
      <h2 class="set-group" id="set-calendar">Calendar & people</h2>
      <div class="setting">
        <strong>Calendar</strong>
        <p>${s.events_synced_at ? `Last synced ${esc(fmtDay(s.events_synced_at))} at ${esc(fmtTime(s.events_synced_at))}.` : 'Not synced yet.'} Your Shortcut sends upcoming events each morning. Tap any event on Today to hide it or add a note.</p>
        ${(data.users || []).length > 1 ? `<form class="inline-form" id="shared-cal-form"><label class="field"><span>Shared calendars: both of you see their events (separate names with commas, exactly as in Apple Calendar)</span><input name="shared_calendar" value="${esc(s.shared_calendar || '')}" placeholder="Logan & Aidan, US Holidays" enterkeyhint="done"></label></form>` : ''}
        <label class="inline"><span>Hide birthday events from the calendar (People already tracks birthdays)</span><input type="checkbox" class="tk-switch" id="hide-bdays"${s.hide_cal_birthdays === '1' ? ' checked' : ''}></label>
        ${(() => {
          const hidden = (data.event_prefs || []).filter((r) => r.hidden === 1);
          return hidden.length ? `<p style="margin-top:4px">Hidden events:</p><ul class="list">${hidden.map((r) => `<li class="row"><div class="row-main"><div class="t">${esc(r.label || r.key.replace(/^(one|all):/, ''))}</div><div class="meta">${r.key.startsWith('all:') ? 'every time' : 'one time'}</div></div><button type="button" class="pbtn" data-act="unhide" data-key="${esc(r.key)}" data-keep='${esc(JSON.stringify({ leave: r.leave, travel_min: r.travel_min, note: r.note, label: r.label }))}'>Show</button></li>`).join('')}</ul>` : '';
        })()}
      </div>
      <div class="setting">
        <strong>Import contacts</strong>
        <p>In Contacts on your Mac (or iPhone: share a contact or list), export a vCard (.vcf), then choose it here. You'll review and pick exactly who and what to import first. Re-importing only fills in blanks; your edits are kept.</p>
        <label class="field"><span>vCard file (.vcf)</span><input type="file" id="vcf" accept=".vcf,text/vcard,text/x-vcard"></label>
      </div>
      <h2 class="set-group" id="set-travel">Travel</h2>
      <div class="setting">
        <strong>Trips</strong>
        <p>Your next trip shows as a countdown on Today. Add a link (Wayfare or any trip page) to open it from the card, or leave it blank.</p>
        ${(data.trips || []).length ? `<ul class="list">${data.trips.map((t) => `<li class="row"><button type="button" class="row-main" data-act="trip-open" data-id="${t.id}"><div class="t">${esc(t.name)}</div><div class="meta">${esc(fmtRange(t.start_date, t.end_date))}${t.link ? ` · ${/claude\.ai\/artifact/.test(t.link) ? 'Wayfare link' : 'has link'}` : ' · no link'}</div></button></li>`).join('')}</ul>` : ''}
        <button type="button" class="link" data-act="trip-new">+ Add a trip</button>
      </div>
      <div class="setting">
        <strong>Travel documents</strong>
        <p>You'll get a renewal reminder ahead of each expiry, and the trip card warns if one runs out within 6 months of a trip.</p>
        ${(data.documents || []).length ? `<ul class="list">${data.documents.map((d) => `<li class="row"><button type="button" class="row-main" data-act="doc" data-id="${d.id}"><div class="t">${esc(d.name)}</div><div class="meta">Expires ${esc(parseDay(d.expires_on).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' }))} · remind ${d.remind_months} months ahead</div></button></li>`).join('')}</ul>` : ''}
        <button type="button" class="link" data-act="new-doc">+ Add a document</button>
      </div>
      <h2 class="set-group" id="set-account">Account</h2>
      <div class="setting">
        <button type="button" class="link" data-act="logout">Sign out on this device</button>
      </div>
    `;
  }

  function viewLogin() {
    return `<form class="login" id="login">
      <h1 style="margin:0">Life</h1>
      <p>Enter the local development password (APP_TOKEN in .dev.vars).</p>
      <label class="field"><span>Password</span><input type="password" name="token" autocomplete="current-password" required></label>
      <button class="btn dark" type="submit">Open</button>
    </form>`;
  }

  // ---------- Rewards (credit cards, credits, certificates, points) ----------
  // Logic lives in rewards.js (shared with the server). Cards are shared by the household;
  // each belongs to one person.
  const rwCtx = () => ({ ...(data.rewards || { cards: [], logs: [], points: {}, config: {} }), today: todayYmd() });
  const rwCard = (id) => ((data.rewards || {}).cards || []).find((c) => c.id === id);
  const rwBen = (c, id) => (c.benefits || []).find((b) => b.id === id);
  const anyCredits = () => ((data.rewards || {}).cards || []).some((c) => RW.visibleBenefits(c).some((b) => b.kind === 'credit'));
  const rwOwner = (c) => personName(c.owner);
  const rwPeople = () => (data.users || []).map((u) => u.id);
  const RW_ARTS = ['platinum', 'gold', 'graphite', 'palladium', 'brilliant', 'sapphire', 'freedom', 'ihg', 'discover', 'atmos', 'deltagold', 'venturex', 'prime', 'slate'];
  const rwChip = (c, cls = '') => `<span class="rw-chip art-${RW_ARTS.includes(c.art) ? c.art : 'slate'} ${cls}" aria-hidden="true"><b>${esc(c.mark || '')}</b></span>`;
  const rwDate = (d) => `${RW.MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() > new Date().getFullYear() + 1 ? `, ${d.getFullYear()}` : ''}`;
  // RW.daysLeft counts today (the last day = 1); show it the way People and Today count ("in 6 days")
  const rwDays = (n) => { const d = n - 1; return d <= 0 ? 'last day' : d === 1 ? 'ends tomorrow' : `${d} days left`; };
  const rwPill = (v) => `<span class="rw-pill ${v.k}">${esc(v.label)}</span>`;
  const RW_TABS = [['use', 'Credits'], ['cards', 'Cards'], ['points', 'Points']];

  function viewRewards() {
    const tab = ui.rwTab || 'use';
    const body = tab === 'use' ? rwToUse() : tab === 'points' ? rwPoints() : rwCards();
    return `<header class="head-row"><h1>Rewards</h1><button type="button" class="sec-add" ${{ use: 'data-act="add-kind" data-v="credit" aria-label="Add a credit"', cards: 'data-act="rw-add-card" aria-label="Add a card"', points: `data-act="rw-add-prog" data-owner="${data.me ? data.me.id : 1}" aria-label="Add points"` }[tab]}>${PLUS}</button></header>
      <div class="seg3" role="group" aria-label="Rewards view">${RW_TABS.map(([k, l]) => `<button type="button" data-act="rw-tab" data-v="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>
      ${body}`;
  }

  // Cards: the year at a glance, then each person's cards
  function rwCards() {
    const ctx = rwCtx(), y = startOfDay().getFullYear();
    const ms = ctx.cards.map((c) => ({ c, m: RW.metrics(ctx, c, y) }));
    if (!ms.length) return '<div class="allclear">No cards yet. Tap + to add one.</div>';
    const sumOf = (list, f) => list.reduce((a, x) => a + f(x), 0);
    const used = sumOf(ms, (x) => x.m.used), fees = sumOf(ms, (x) => x.m.fee), still = sumOf(ms, (x) => x.m.still);
    const monthEnd = new Date(y, startOfDay().getMonth() + 1, 0);
    const leftMonth = RW.openCredits(ctx).filter((x) => +x.info.end === +monthEnd).reduce((a, x) => a + x.left, 0);
    const people = rwPeople();
    const by = people.map((id) => { const g = ms.filter((x) => x.c.owner === id); return { id, used: sumOf(g, (x) => x.m.used), fee: sumOf(g, (x) => x.m.fee), g }; }).filter((p) => p.g.length);
    const net = used - fees;
    let h = `<section class="rw-hero">
      <div class="rw-big"><span class="rw-num">${RW.money(Math.round(used))}</span><span>back in ${y}</span></div>
      ${by.length > 1 ? `<div class="rw-split" role="img" aria-label="${by.map((p) => `${esc(personName(p.id))} ${RW.money(p.used)}`).join(', ')}">${by.map((p, i) => `<span class="p${i + 1}" style="width:${used > 0 ? (p.used / used) * 100 : 100 / by.length}%"></span>`).join('')}</div>
        <div class="rw-legend">${by.map((p, i) => `<span><i class="p${i + 1}"></i>${esc(personName(p.id))} <b>${RW.money(Math.round(p.used))}</b></span>`).join('')}</div>` : ''}
      <div class="rw-stats">
        <div><small>Annual fees</small><b>${RW.money(fees)}</b></div>
        <div><small>${net >= 0 ? 'Ahead by' : 'Behind by'}</small><b class="${net >= 0 ? 'ok' : 'late'}">${RW.money(Math.round(Math.abs(net)))}</b></div>
        <button type="button" data-act="rw-tab" data-v="use"><small>Left this month</small><b class="${leftMonth > 0.004 ? 'late' : ''}">${RW.money(leftMonth)}</b></button>
        <button type="button" data-act="rw-tab" data-v="use"><small>Left this year</small><b>${RW.money(Math.round(still))}</b></button>
      </div>
    </section>`;
    for (const p of by) {
      const g = p.g.sort((a, b) => (+b.c.fee || 0) - (+a.c.fee || 0) || String(a.c.name).localeCompare(b.c.name));
      h += `<section><div class="sec-head"><h2>${esc(personName(p.id))}</h2><span class="rw-meta">${RW.money(Math.round(p.used))} back / ${RW.money(p.fee)} fees</span></div>
        <div class="card"><ul class="list">${g.map(({ c, m }) => `<li class="row rw-card-row"><button type="button" class="row-main" data-act="rw-card" data-id="${esc(c.id)}">
          ${rwChip(c)}<span class="rw-cmain"><span class="t">${esc(c.name)}</span><span class="meta">${esc(c.issuer || '')}${c.issuer ? ' · ' : ''}${m.fee ? `${RW.money(m.fee)} fee` : 'No fee'}</span></span>
          <span class="rw-cside">${rwPill(m.verdict)}<span class="meta">${RW.money(m.used)}${m.fee ? ` / ${RW.money(m.fee)}` : ' back'}</span></span>
          ${m.fee ? `<span class="rw-bar"><span class="${m.used >= m.fee ? 'good' : ''}" style="width:${Math.min(100, (m.used / m.fee) * 100)}%"></span></span>` : ''}
        </button></li>`).join('')}</ul></div></section>`;
    }
    const fees4 = ctx.cards.map((c) => ({ c, d: RW.nextFee(ctx, c) })).filter((x) => x.d).sort((a, b) => a.d - b.d).slice(0, 4);
    if (fees4.length) h += section('Upcoming fees', fees4.map(({ c, d }) => `<li class="row"><span class="when">${esc(rwDate(d))}</span>
      <button type="button" class="row-main" data-act="rw-card" data-id="${esc(c.id)}"><div class="t">${esc(c.name)}</div><div class="meta">${esc(rwOwner(c))} · ${RW.money(c.fee)}${d.getFullYear() !== startOfDay().getFullYear() ? ' · next year' : ''}</div></button></li>`));
    return h;
  }

  function rwCredRow(x, { when = true } = {}) {
    const { c, b, left, cap } = x;
    return `<li class="row">${when ? `<span class="when">${esc(rwDate(x.info.end))}</span>` : ''}
      <button type="button" class="row-main" data-act="rw-ben" data-card="${esc(c.id)}" data-ben="${esc(b.id)}">
        <div class="t">${esc(b.name)} · ${esc(RW.money(left))}${left < cap - 0.004 ? ` <span class="rw-of">of ${esc(RW.money(cap))}</span>` : ''}</div>
        <div class="meta">${esc(rwOwner(c))}'s ${esc(c.name)}${when ? ` · ${esc(rwDays(x.days))}` : ''}</div></button>
      <button type="button" class="check" data-act="rw-use-all" data-card="${esc(c.id)}" data-ben="${esc(b.id)}" aria-label="Mark ${esc(RW.money(left))} of ${esc(b.name)} used"></button></li>`; // grouped rows: the heading already says when
  }

  // Credits: every credit with money left, grouped by when it runs out; then certificates
  function rwToUse() {
    const ctx = rwCtx();
    const open = RW.openCredits(ctx);
    const dated = open.filter((x) => x.dated);
    const byEnd = new Map();
    for (const x of dated) { const k = RW.ymd(x.info.end); if (!byEnd.has(k)) byEnd.set(k, []); byEnd.get(k).push(x); }
    const keys = [...byEnd.keys()].sort();
    const byLeftThenName = (a, z) => (z.left || 0) - (a.left || 0) || String(a.b.name).localeCompare(String(z.b.name)); // biggest first, ties A–Z
    let h = '';
    if (keys.length) {
      const first = byEnd.get(keys[0]).reduce((a, x) => a + x.left, 0);
      h += `<section class="rw-hero"><div class="rw-big"><span class="rw-num">${RW.money(first)}</span><span>left to use by ${esc(rwDate(RW.parseDate(keys[0])))}</span></div></section>`;
    } else h += `<div class="allclear">${anyCredits() ? 'Every credit is used. Nice.' : 'No credits yet. Tap + to add one.'}</div>`;
    for (const k of keys) {
      const items = byEnd.get(k).sort(byLeftThenName);
      const d = RW.daysLeft(ctx, RW.parseDate(k));
      h += section(`Ends ${esc(rwDate(RW.parseDate(k)))} <span class="n">${esc(rwDays(d))} · ${esc(RW.money(items.reduce((a, x) => a + x.left, 0)))}</span>`, items.map((x) => rwCredRow(x, { when: false })));
    }
    const yearly = open.filter((x) => !x.dated && x.b.period === 'anniversary').sort(byLeftThenName);
    if (yearly.length) h += section('Each card year', yearly.map((x) => rwCredRow(x, { when: false })));
    const certs = RW.certList(ctx);
    if (certs.length) h += section('Certificates', certs.map(({ c, b, x, days }) => { const pot = RW.certPot(x, b); return `<li class="row">
      <button type="button" class="row-main" data-act="rw-ben" data-card="${esc(c.id)}" data-ben="${esc(b.id)}"><div class="t">${esc(b.name)}</div>
      <div class="meta">${esc(rwOwner(c))}'s ${esc(c.name)}${pot ? ` · worth ~${esc(RW.money(pot))}` : ''} · ${x.expires ? `<span class="${days <= 30 ? 'late' : ''}">expires ${esc(rwDate(RW.parseDate(x.expires)))}</span>` : 'no expiry set'}</div></button></li>`; }));
    const fours = open.filter((x) => x.b.period === '4yr').sort(byLeftThenName);
    if (fours.length) h += section('Every 4 years', fours.map((x) => rwCredRow(x, { when: false })));
    return h;
  }

  // Points: balances by person, then where they can go
  function rwPoints() {
    const ctx = rwCtx(); const people = rwPeople();
    const val = (o) => RW.progsFor(ctx, o).reduce((a, k) => { const c = RW.progCpp(ctx, k); return a + (c == null ? 0 : RW.bal(ctx, o, k) * c / 100); }, 0);
    const cnt = (o) => RW.progsFor(ctx, o).reduce((a, k) => a + RW.bal(ctx, o, k), 0);
    const total = people.reduce((a, o) => a + cnt(o), 0), tval = people.reduce((a, o) => a + val(o), 0);
    let h = `<section class="rw-hero"><div class="rw-big"><span class="rw-num">${RW.fmtPts(total)}</span><span>points and miles</span></div>
      <div class="rw-stats three">${people.map((o) => `<div><small>${esc(personName(o))}</small><b>${RW.fmtPts(cnt(o))}</b><small>≈ ${RW.money(Math.round(val(o)))}</small></div>`).join('')}<div><small>Worth about</small><b>${RW.money(Math.round(tval))}</b></div></div></section>`;
    for (const o of people) {
      const progs = RW.progsFor(ctx, o).sort((a, z) => RW.bal(ctx, o, z) - RW.bal(ctx, o, a));
      const upd = (ctx.points[o] || {}).updated || {};
      h += `<section>${head(esc(personName(o)), { add: 'rw-add-prog', addLabel: `Add a program for ${personName(o)}` }).replace('data-act="rw-add-prog"', `data-act="rw-add-prog" data-owner="${o}"`)}
        <div class="card no-when"><ul class="list">${progs.map((k) => { const b = RW.bal(ctx, o, k), c = RW.progCpp(ctx, k);
          return `<li class="row"><button type="button" class="row-main rw-pt" data-act="rw-bal" data-owner="${o}" data-prog="${esc(k)}">
            <span><span class="t">${esc(RW.progName(ctx, k))}</span><span class="meta">${b ? (upd[k] ? `Updated ${esc(rwDate(RW.parseDate(upd[k])))}` : '') : 'Tap to add a balance'}</span></span>
            <span class="rw-ptv"><b>${b ? RW.fmtPts(b) : '—'}</b>${b && c != null ? `<small>≈ ${RW.money(Math.round(b * c / 100))}</small>` : ''}</span></button></li>`; }).join('') || '<li class="row"><div class="row-main"><div class="meta">No programs yet</div></div></li>'}</ul></div></section>`;
    }
    // Transfer partners
    const mode = ui.rwWho || 'all', type = ui.rwType || 'all';
    const partners = ((ctx.config.transfers || {}).partners) || {};
    const rows = [];
    for (const [pid, pt] of Object.entries(partners)) {
      if (type !== 'all' && pt.type !== type) continue;
      let best;
      if (mode === 'all') best = people.map((o) => RW.reachFor(ctx, o, pid, true, people)).sort((a, z) => z.total - a.total)[0];
      else best = RW.reachFor(ctx, +mode, pid, false, people);
      if (best && best.total > 0) rows.push({ pid, pt, ...best });
    }
    rows.sort((a, z) => z.total - a.total || a.pt.name.localeCompare(z.pt.name));
    h += `<section><div class="sec-head"><h2>Transfer partners <span class="n">${rows.length}</span></h2></div>
      <div class="seg3" role="group" aria-label="Whose points">${[['all', 'Together'], ...people.map((o) => [String(o), personName(o)])].map(([k, l]) => `<button type="button" data-act="rw-who" data-v="${k}" aria-pressed="${mode === k}">${esc(l)}</button>`).join('')}</div>
      <div class="filters" style="margin-top:8px">${[['all', 'All'], ['air', 'Airlines'], ['hotel', 'Hotels']].map(([k, l]) => `<button type="button" data-act="rw-type" data-v="${k}" aria-pressed="${type === k}">${l}</button>`).join('')}</div>
      ${rows.length ? `<div class="card no-when" style="margin-top:8px"><ul class="list">${rows.map((r) => {
        const bon = r.parts.find((p) => p.bonus);
        const line = r.parts.map((p) => (p.own ? `${RW.fmtK(p.amt)} already there` : `${mode === 'all' && p.q !== r.o ? `${esc(personName(p.q))}'s ` : ''}${RW.SRC_SHORT[p.src]} ${RW.fmtK(p.b)}${p.got !== p.b ? ` → ${RW.fmtK(p.got)}` : ''}`)).join(' + ');
        const pc = RW.progCpp(ctx, r.pid);
        return `<li class="row"><div class="row-main rw-xf"><div class="rw-xfh"><span class="t">${esc(r.pt.name)}</span><span class="rw-ptv"><b>${RW.fmtPts(r.total)}</b>${pc != null ? `<small>≈ ${RW.money(Math.round(r.total * pc / 100))}</small>` : ''}</span></div>
          <div class="meta">${mode === 'all' ? `${esc(personName(r.o))}'s account · ` : ''}${line}</div>
          ${bon ? `<span class="rw-bonus">+${bon.bonus.pct}% from ${RW.SRC_SHORT[bon.src]} until ${esc(rwDate(RW.parseDate(bon.bonus.end)))}</span>` : ''}</div></li>`; }).join('')}</ul></div>`
        : '<div class="allclear">Add a Chase, Amex, Capital One or Bilt balance to see where it can go.</div>'}
      <p class="hint">${mode === 'all' ? 'Together combines Chase and Capital One points into one account first; Amex and Bilt stay with whoever earned them. ' : ''}Values are conservative, about what a typical redemption gets. Partners as of ${esc((ctx.config.transfers || {}).asOf || '')}.</p></section>`;
    return h;
  }

  // ----- Rewards sheets -----
  async function rwLog(cardId, benId, amount, date, note) {
    const r = await api('/api/rewards/logs', { body: { card_id: cardId, benefit_id: benId, amount, date, note } });
    await refresh();
    toast(`Logged ${RW.money(amount)}`, async () => { await api(`/api/rewards/logs/${r.id}`, { method: 'DELETE' }); await refresh(); });
  }
  // Remove one logged use of a credit, with Undo (a "year total" entry can't be added back, so it asks first)
  async function rwUnlog(l) {
    if (l.kind === 'ytd' && !confirm('Remove this year total? This can’t be undone.')) return false;
    await api(`/api/rewards/logs/${l.id}`, { method: 'DELETE' }); await refresh();
    toast(`Removed ${RW.money(l.amount)}`, l.kind === 'ytd' ? null : async () => { await api('/api/rewards/logs', { body: { card_id: l.card_id, benefit_id: l.benefit_id, amount: l.amount, date: l.date, note: l.note } }); await refresh(); });
    return true;
  }
  async function rwPatch(c, patch) { await api(`/api/rewards/cards/${encodeURIComponent(c.id)}`, { method: 'PATCH', body: patch }); await refresh(); }

  function openRwCard(id, { edit = false } = {}) {
    const c = rwCard(id); if (!c) return;
    const ctx = rwCtx(), y = startOfDay().getFullYear(), m = RW.metrics(ctx, c, y);
    const fee = RW.nextFee(ctx, c);
    const benRow = (b) => {
      let line = '';
      if (b.kind === 'credit') { const u = RW.benUse(ctx, c, b, y); const p = u.cur;
        const lf = p ? Math.max(0, p.cap - p.used) : 0;
        line = `${RW.money(b.amount)} ${(RW.PERIOD_LABEL[b.period] || '').toLowerCase()}${p ? ` · ${lf > 0.004 ? `<span class="late">${RW.money(lf)} left</span>` : 'used'} ${p.info.label ? `(${esc(p.info.label)})` : ''}` : ''}`; }
      else if (b.kind === 'cert') { const { cur } = RW.certState(ctx, c, b); line = !cur ? 'Used' : cur.next ? 'Next one at renewal' : cur.expires ? `Expires ${rwDate(RW.parseDate(cur.expires))}` : 'Not used yet'; }
      else line = b.note || 'Perk';
      return `<li class="row"><button type="button" class="row-main" data-rw="ben" data-ben="${esc(b.id)}"><div class="t">${esc(b.name)}</div><div class="meta">${line}</div></button></li>`;
    };
    const vis = RW.visibleBenefits(c);
    sheet.innerHTML = `<form method="dialog" class="rw-sheet${edit ? ' editing' : ''}">
      <div class="hview">
        <div class="rw-shead">${rwChip(c, 'big')}<div><h3>${esc(c.name)}</h3><p class="sub">${esc(rwOwner(c))}'s card${c.issuer ? ` · ${esc(c.issuer)}` : ''}</p></div><button type="button" class="pbtn" data-rw="edit">Edit</button></div>
        <div class="rw-stats">
          <div><small>Back in ${y}</small><b>${RW.money(m.used)}</b></div>
          <div><small>Annual fee</small><b>${m.fee ? RW.money(m.fee) : 'None'}</b></div>
          <div><small>Status</small>${rwPill(m.verdict)}</div>
        </div>
        ${fee ? `<p class="rw-renew${RW.daysLeft(ctx, fee) <= 45 ? ' soon' : ''}">Fee of ${RW.money(c.fee)} renews ${esc(rwDate(fee))}${fee.getFullYear() !== y ? `, ${fee.getFullYear()}` : ''}${RW.daysLeft(ctx, fee) <= 45 ? ' · decide whether to keep it' : ''}</p>` : ''}
        ${c.notes ? `<p class="hnotes">${esc(c.notes)}</p>` : ''}
        <div class="lbl">Benefits</div>
        <div class="card no-when"><ul class="list">${vis.map(benRow).join('') || '<li class="row"><div class="row-main"><div class="meta">No benefits tracked</div></div></li>'}</ul></div>
      </div>
      <div class="hedit">
        <h3>Edit ${esc(c.name)}</h3>
        <div class="two"><label class="field"><span>Name</span><input name="name" value="${esc(c.name)}" maxlength="80" required></label>
          <label class="field"><span>Issuer</span><input name="issuer" value="${esc(c.issuer || '')}" maxlength="40"></label></div>
        <div class="two"><label class="field"><span>Annual fee ($)</span><input name="fee" type="number" min="0" value="${esc(c.fee || 0)}"></label>
          <label class="field"><span>Fee renews</span><input name="renews" type="date" value="${esc(c.renews || '')}"></label></div>
        ${(data.users || []).length > 1 ? `<label class="field"><span>Whose card</span><select name="owner">${(data.users || []).map((u) => `<option value="${u.id}"${u.id === c.owner ? ' selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>` : ''}
        <label class="field"><span>Notes</span><textarea name="notes">${esc(c.notes || '')}</textarea></label>
        <div class="field"><span>Benefits you track (turn off ones you don't use)</span>
          <div class="card no-when"><ul class="list">${(c.benefits || []).map((b) => `<li class="row"><label class="row-main rw-toggle"><span><span class="t">${esc(b.name)}</span><span class="meta">${b.kind === 'credit' ? `${RW.money(b.amount)} ${(RW.PERIOD_LABEL[b.period] || '').toLowerCase()}` : b.kind === 'cert' ? 'Certificate' : 'Perk'}</span></span><input type="checkbox" data-ben-on="${esc(b.id)}"${(c.hidden || []).includes(b.id) ? '' : ' checked'}></label></li>`).join('')}</ul></div></div>
        <details class="rw-addben"><summary>+ Add a credit</summary>
          <div class="two"><label class="field"><span>Name</span><input data-nb="name" placeholder="Uber Cash" maxlength="80"></label>
            <label class="field"><span>Amount ($)</span><input data-nb="amount" type="number" min="0" step="0.01"></label></div>
          <label class="field"><span>Resets</span><select data-nb="period">${['monthly', 'quarterly', 'semiannual', 'annual', 'anniversary'].map((p) => `<option value="${p}">${RW.PERIOD_LABEL[p]}</option>`).join('')}</select></label>
        </details>
        <div class="actions"><button type="button" class="btn danger" data-rw="remove">Delete</button><span class="grow"></span>
          <button type="button" class="btn ghost" data-rw="back">Back</button><button type="submit" class="btn dark">Save</button></div>
      </div>
    </form>`;
    const form = sheet.querySelector('form');
    form.querySelectorAll('[data-rw]').forEach((el) => { el.onclick = async () => {
      const a = el.dataset.rw;
      try {
        if (a === 'ben') openCreditTask(c.id, el.dataset.ben);
        else if (a === 'edit') { form.classList.add('editing'); sheet.scrollTop = 0; }
        else if (a === 'back') form.classList.remove('editing');
        else if (a === 'remove') { if (!confirm(`Delete ${c.name} and its history? This can’t be undone.`)) return; await api(`/api/rewards/cards/${encodeURIComponent(c.id)}`, { method: 'DELETE' }); sheet.close(); await refresh(); toast('Deleted'); }
      } catch (err) { toast(err.message); }
    }; });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const hidden = [...form.querySelectorAll('[data-ben-on]')].filter((x) => !x.checked).map((x) => x.dataset.benOn);
      const patch = { name: f.get('name'), issuer: f.get('issuer'), fee: +f.get('fee') || 0, renews: f.get('renews') || null, notes: f.get('notes'), hidden };
      if (f.has('owner')) patch.owner = +f.get('owner');
      const nb = (k) => form.querySelector(`[data-nb="${k}"]`).value.trim();
      if (nb('name') && +nb('amount') > 0) {
        const bid = `${nb('name').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30)}-${Math.random().toString(36).slice(2, 5)}`;
        patch.benefits = [...(c.benefits || []), { id: bid, kind: 'credit', name: nb('name'), amount: +nb('amount'), period: nb('period') }];
      }
      try { await rwPatch(c, patch); toast('Saved'); openRwCard(c.id); } catch (err) { toast(err.message); }
    };
    showSheet();
  }

  function openRwBenefit(cardId, benId) {
    const c = rwCard(cardId); const b = c && rwBen(c, benId); if (!b) return;
    const ctx = rwCtx(), y = startOfDay().getFullYear();
    const u = RW.benUse(ctx, c, b, y); const p = u.cur;
    const left = p ? Math.max(0, p.cap - p.used) : 0;
    const snoozed = p && RW.isSnoozed(c, b, p.info);
    const back = p ? new Date(p.info.end.getFullYear(), p.info.end.getMonth(), p.info.end.getDate() + 1) : null;
    let body = '';
    if (b.kind === 'credit') {
      body = `${p ? `<div class="rw-meter"><div class="rw-mbig"><b>${RW.money(left)}</b> left of ${RW.money(p.cap)}</div>
          <span class="rw-bar"><span class="good" style="width:${p.cap ? Math.min(100, (p.used / p.cap) * 100) : 0}%"></span></span>
          <div class="meta">${esc(p.info.label || '')}${p.info.end ? ` · ${esc(rwDays(RW.daysLeft(ctx, p.info.end)))}` : ''}</div></div>` : ''}
        <div class="two"><label class="field"><span>Amount used ($)</span><input name="amount" type="number" min="0.01" step="0.01" value="${left ? Math.round(left * 100) / 100 : ''}" required></label>
          <label class="field"><span>Date</span><input name="date" type="date" value="${todayYmd()}" max="${todayYmd()}" required></label></div>
        <label class="field"><span>Note (optional)</span><input name="note" maxlength="200" placeholder="Disney+ bill"></label>
        <div class="btns"><button type="submit" class="btn dark">Log it</button></div>
        ${p && left > 0.004 ? `<button type="button" class="link" data-rwb="snooze">${snoozed ? 'Show it in Credits again' : `Hide until ${esc(rwDate(back))} (not using it this time)`}</button>` : ''}
        ${u.mine.length ? `<div class="lbl">This year</div><div class="card no-when"><ul class="list">${u.mine.slice().sort((a, z) => String(z.date || '').localeCompare(String(a.date || ''))).map((l) => `<li class="row"><div class="row-main"><div class="t">${RW.money(l.amount)}${l.kind === 'ytd' ? ' (year total)' : ''}</div><div class="meta">${l.date ? esc(rwDate(RW.parseDate(l.date))) : ''}${l.note ? ` · ${esc(l.note)}` : ''}</div></div><button type="button" class="pbtn icon" data-rwdel="${esc(l.id)}" aria-label="Delete this entry">×</button></li>`).join('')}</ul></div>` : ''}`;
    } else if (b.kind === 'cert') {
      const { cur, past } = RW.certState(ctx, c, b);
      body = cur && !cur.next ? `<div class="two"><label class="field"><span>Expires</span><input name="expires" type="date" value="${esc(cur.expires || '')}"></label>
          <label class="field"><span>Worth about ($)</span><input name="potential" type="number" min="0" value="${esc(RW.certPot(cur, b) || '')}"></label></div>
          <div class="btns"><button type="button" class="btn ghost" data-rwb="cert-save">Save</button><button type="button" class="btn dark" data-rwb="cert-used">Mark used</button></div>`
        : `<p class="sub">${cur && cur.next ? 'Used. The next one arrives at renewal.' : 'Used.'}</p>`;
      if (past.length) body += `<div class="lbl">Earlier</div><p class="meta">${past.map((x) => `${x.used ? 'Used' : 'Expired'}${x.expires ? ` (${esc(rwDate(RW.parseDate(x.expires)))})` : ''}`).join(' · ')}</p>`;
    } else body = `<p class="sub">${esc(b.note || 'A perk with nothing to track.')}</p>`;
    sheet.innerHTML = `<form method="dialog" class="rw-sheet">
      <div class="rw-shead">${rwChip(c)}<div><h3>${esc(b.name)}</h3><p class="sub">${esc(rwOwner(c))}'s ${esc(c.name)}${b.kind === 'credit' ? ` · ${RW.money(b.amount)} ${(RW.PERIOD_LABEL[b.period] || '').toLowerCase()}` : ''}</p></div></div>
      ${b.note ? `<p class="hnotes">${esc(b.note)}</p>` : ''}
      ${body}
      <div class="actions"><button type="button" class="btn ghost" data-rwb="card">${esc(c.name)} ›</button><span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Close</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    form.querySelector('[data-sheet="close"]').onclick = () => sheet.close();
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (b.kind !== 'credit') return;
      const f = new FormData(form);
      try { await rwLog(c.id, b.id, +f.get('amount'), f.get('date'), f.get('note').trim()); openRwBenefit(c.id, b.id); } catch (err) { toast(err.message); }
    };
    form.querySelectorAll('[data-rwb]').forEach((el) => { el.onclick = async () => {
      const a = el.dataset.rwb;
      try {
        if (a === 'card') openRwCard(c.id);
        else if (a === 'snooze') { const sn = { ...(c.snoozed || {}) }; if (snoozed) delete sn[b.id]; else sn[b.id] = p.info.key; await rwPatch(c, { snoozed: sn }); sheet.close(); toast(snoozed ? 'Back in Credits' : `Hidden until ${rwDate(back)}`); }
        else if (a === 'cert-save' || a === 'cert-used') {
          const { cur } = RW.certState(ctx, c, b);
          const entry = { ...(cur && !cur.virtual ? cur : { id: Math.random().toString(36).slice(2, 10), benId: b.id, at: Date.now() }),
            expires: form.expires.value || '', potential: +form.potential.value || 0, used: a === 'cert-used' };
          const certs = (c.certs || []).filter((x) => x.id !== entry.id).concat(entry);
          await rwPatch(c, { certs }); openRwBenefit(c.id, b.id); toast(a === 'cert-used' ? 'Marked used' : 'Saved');
        }
      } catch (err) { toast(err.message); }
    }; });
    form.querySelectorAll('[data-rwdel]').forEach((el) => { el.onclick = async () => {
      try { if (await rwUnlog(u.mine.find((l) => l.id === el.dataset.rwdel))) openRwBenefit(c.id, b.id); } catch (err) { toast(err.message); }
    }; });
    showSheet();
    sheet.redraw = () => openRwBenefit(c.id, b.id);
  }

  // ----- Credits as tasks: the shared pop-up layout for one credit -----
  // Periods for history and streaks: last year's and this year's, up to today.
  function creditPeriods(c, b) {
    const ctx = rwCtx(), today = startOfDay(), y = today.getFullYear();
    const out = [];
    for (const yy of b.period === '4yr' ? [y] : [y - 1, y]) for (const p of RW.benUse(ctx, c, b, yy).per) {
      if (p.info.start > today) continue;
      const cur = p.info.start <= today && today <= p.info.end;
      const status = p.used >= p.cap - 0.004 && p.cap > 0 ? 'done' : p.used > 0.004 ? 'partial' : RW.isSnoozed(c, b, p.info) ? 'skipped' : cur ? 'open' : 'missed';
      if (!out.some((o) => o.key === p.info.key)) out.push({ key: p.info.key, label: p.info.label, end: p.info.end, status });
    }
    return out.sort((a, z) => a.end - z.end);
  }
  // Streak: periods in a row with any use (partial counts); this period only counts once used.
  function creditStreak(c, b) {
    const ps = creditPeriods(c, b);
    let current = 0, best = 0, run = 0, still = true;
    for (let i = ps.length - 1; i >= 0; i--) {
      const st = ps[i].status;
      if (st === 'open') continue;
      if (st === 'done' || st === 'partial') { run++; if (still) current++; } else { still = false; best = Math.max(best, run); run = 0; }
    }
    return { current, best: Math.max(best, run), periods: ps };
  }
  const creditTask = (c, b) => (data.tasks || []).find((t) => t.kind === 'credit' && t.legacy_ref === `credit:${c.id}:${b.id}`);
  const PERIOD_NOUN = { monthly: 'month', quarterly: 'quarter', semiannual: 'half', annual: 'year', anniversary: 'card year', '4yr': 'cycle' };

  function openCreditTask(cardId, benId) {
    const c = rwCard(cardId); const b = c && rwBen(c, benId);
    if (!b) return;
    if (b.kind !== 'credit') { openRwBenefit(cardId, benId); return; }
    const ctx = rwCtx(), y = startOfDay().getFullYear();
    const u = RW.benUse(ctx, c, b, y); const p = u.cur;
    const left = p ? Math.max(0, p.cap - p.used) : 0;
    const snoozed = p && RW.isSnoozed(c, b, p.info);
    const back = p ? new Date(p.info.end.getFullYear(), p.info.end.getMonth(), p.info.end.getDate() + 1) : null;
    const t = creditTask(c, b) || { details: {} };
    const lead = (t.details && t.details.lead) || 3;
    const st = creditStreak(c, b);
    const strip = st.periods.slice(-12);
    const yearUsed = u.total, yearCap = u.cap;
    const noun = PERIOD_NOUN[b.period] || 'period';
    const status = !p ? 'No current period' : left > 0.004 ? `${RW.money(left)} left${b.period === '4yr' && !(p.used > 0) ? '' : ` · ends ${rwDate(p.info.end)}`}${snoozed ? ' · hidden this time' : ''}` : `Used · resets ${rwDate(back)}`;
    const amountTxt = `${RW.money(b.amount)} ${(RW.PERIOD_LABEL[b.period] || '').toLowerCase()}${b.amounts ? ` (${Object.entries(b.amounts).map(([m, a]) => `${RW.money(a)} in ${RW.MONTHS[+m - 1]}`).join(', ')})` : ''}`;
    sheet.innerHTML = `<form method="dialog" class="tk-sheet">
      <div class="tk-head"><span class="tk-icon">${kindMark('card', 'k-credit')}</span>
        <div class="tk-title"><h3>${esc(b.name)}</h3><p class="sub">${esc(status)}</p></div>${flame(st.current)}</div>
      ${p ? `<div class="tk-main">
        ${left > 0.004 ? `<button type="button" class="btn dark big" data-cr="all">Used ${esc(RW.money(left))}</button>
        <div class="btns2"><button type="button" class="btn ghost" data-cr="part">Used part…</button><button type="button" class="btn ghost" data-cr="snooze">${snoozed ? 'Show it again' : `Not this ${esc(noun)}`}</button></div>`
        : `<button type="button" class="btn ok big" data-cr="undo">✓ Used · Undo last</button>`}
        <div class="tk-group tk-part" hidden>
          <label class="tk-row tk-in"><span>Amount ($)</span><input name="amount" type="number" min="0.01" step="0.01" value="${left ? Math.round(left * 100) / 100 : ''}"></label>
          <label class="tk-row"><span>Date</span><input name="date" type="date" value="${todayYmd()}" max="${todayYmd()}"></label>
          <label class="tk-row tk-in"><span>Note</span><input name="note" maxlength="200" placeholder="Optional"></label>
          <div class="tk-row"><span></span><button type="button" class="btn dark" data-cr="log">Log it</button></div>
        </div>
      </div>` : ''}
      <div class="lbl">Details</div>
      <div class="tk-group">
        <button type="button" class="tk-row tk-link" data-cr="card"><span>${rwChip(c)} ${esc(rwOwner(c))}'s ${esc(c.name)}</span><span class="meta">Open ›</span></button>
        <div class="tk-row"><span>Amount</span><span class="meta">${esc(amountTxt)}</span></div>
        ${b.note ? `<div class="tk-row"><span class="meta">${esc(b.note)}</span></div>` : ''}
      </div>
      <div class="lbl">Schedule</div>
      <div class="tk-group">
        <div class="tk-row"><span>${kindMark('repeat')} Resets ${esc((RW.PERIOD_LABEL[b.period] || '').toLowerCase())}</span><span class="meta">${p ? `this one ends ${esc(rwDate(p.info.end))}` : ''}</span></div>
        <button type="button" class="tk-row tk-link" data-cr="card"><span class="meta">Change amounts or turn it off on the card</span><span class="meta">›</span></button>
      </div>
      <div class="lbl">Reminders</div>
      <div class="tk-group">
        <label class="tk-row"><span>Remind me before it ends</span><input type="checkbox" class="tk-switch" name="nag"${t.nag !== 0 ? ' checked' : ''}></label>
        <label class="tk-row tk-sub" data-crshow="nag"><span>Starting</span><select name="lead">${[[1, '1 day before'], [3, '3 days before'], [7, '7 days before'], [14, '14 days before']].map(([v, l]) => `<option value="${v}"${+lead === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <div class="tk-row" data-crshow="nag"><span>For</span><span class="meta">${esc(rwOwner(c))} (whose card it is)</span></div>
      </div>
      <div class="lbl">History</div>
      <div class="tk-group">
        <div class="tk-strip" role="img" aria-label="Recent periods">${strip.map((x) => `<i class="${x.status}" title="${esc(x.label || x.key)}: ${x.status}"></i>`).join('') || '<i class="open"></i>'}</div>
        <div class="tk-row"><span class="meta">${RW.money(yearUsed)} of ${RW.money(yearCap)} this year · best ${st.best}</span><button type="button" class="link" data-cr="hist">All ›</button></div>
        <div class="tk-all" hidden>${u.mine.slice().sort((a, z) => String(z.date || '').localeCompare(String(a.date || ''))).map((l) => `<div class="tk-row"><span>${RW.money(l.amount)}${l.kind === 'ytd' ? ' (year total)' : ''} · ${l.date ? esc(rwDate(RW.parseDate(l.date))) : ''}${l.note ? ` · ${esc(l.note)}` : ''}</span><button type="button" class="pbtn icon" data-crdel="${esc(l.id)}" aria-label="Delete this entry">×</button></div>`).join('') || '<div class="tk-row meta">Nothing logged this year</div>'}</div>
      </div>
      <div class="actions"><span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Close</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    const show = () => form.querySelectorAll('[data-crshow="nag"]').forEach((el) => { el.hidden = !form.nag.checked; });
    show();
    // Reminder changes save right away
    form.addEventListener('change', async (e) => {
      if (!['nag', 'lead'].includes(e.target.name) || !t.id) return;
      show();
      try { await api(`/api/tasks/${t.id}`, { method: 'PATCH', body: { nag: form.nag.checked ? 1 : 0, details: { ...(t.details || {}), lead: +form.lead.value } } }); if (!form.note.value && form.querySelector('.tk-part')?.hidden !== false) sheet.dataset.dirty = ''; await refresh(); toast('Saved'); } catch (err) { toast(err.message); }
    });
    form.querySelectorAll('[data-cr]').forEach((el) => { el.onclick = async () => {
      const a = el.dataset.cr;
      try {
        if (a === 'all') { sheet.close(); await rwLog(c.id, b.id, Math.round(left * 100) / 100, todayYmd(), ''); }
        else if (a === 'part') { const box = form.querySelector('.tk-part'); box.hidden = !box.hidden; if (!box.hidden) form.amount.focus(); }
        else if (a === 'log') { const amt = +form.amount.value; if (!(amt > 0)) { toast('Enter an amount'); return; } await rwLog(c.id, b.id, amt, form.date.value || todayYmd(), form.note.value.trim()); openCreditTask(c.id, b.id); }
        else if (a === 'snooze') { const sn = { ...(c.snoozed || {}) }; if (snoozed) delete sn[b.id]; else sn[b.id] = p.info.key; await rwPatch(c, { snoozed: sn }); sheet.close(); toast(snoozed ? 'Back in Credits' : `Hidden until ${rwDate(back)}`); }
        else if (a === 'undo') { const lastLog = u.mine.filter((l) => l.period === p.info.key || b.period === '4yr' || (p.info.anniv && l.date && RW.parseDate(l.date) >= p.info.start)).sort((x, z) => String(z.date).localeCompare(String(x.date)) || String(z.id).localeCompare(String(x.id)))[0]; // newest first; same day: the later entry
          if (lastLog) { await api(`/api/rewards/logs/${lastLog.id}`, { method: 'DELETE' }); await refresh(); openCreditTask(c.id, b.id); toast('Undone'); } }
        else if (a === 'card') openRwCard(c.id);
        else if (a === 'hist') { const box = form.querySelector('.tk-all'); box.hidden = !box.hidden; }
      } catch (err) { toast(err.message); }
    }; });
    form.querySelectorAll('[data-crdel]').forEach((el) => { el.onclick = async () => {
      try { if (await rwUnlog(u.mine.find((l) => l.id === el.dataset.crdel))) openCreditTask(c.id, b.id); } catch (err) { toast(err.message); }
    }; });
    showSheet();
    sheet.redraw = () => openCreditTask(c.id, b.id);
  }

  function openRwBalance(owner, prog) {
    const ctx = rwCtx(); const b = prog ? RW.bal(ctx, owner, prog) : 0;
    const known = Object.entries(((ctx.config.transfers || {}).partners) || {}).map(([k, v]) => [k, v.name]);
    const srcs = RW.SRC.map((k) => [k, RW.progName(ctx, k)]);
    sheet.innerHTML = `<form method="dialog">
      <h3>${prog ? esc(RW.progName(ctx, prog)) : 'Add a program'}</h3>
      <p class="sub">${esc(personName(owner))}'s balance${prog && ((ctx.points[owner] || {}).updated || {})[prog] ? ` · updated ${esc(rwDate(RW.parseDate(ctx.points[owner].updated[prog])))}` : ''}</p>
      ${prog ? '' : `<label class="field"><span>Program</span><select name="prog">${[...srcs, ...known].map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join('')}</select></label>`}
      <label class="field"><span>Points (you can type 66.8k or 1.2m)</span><input name="bal" inputmode="decimal" value="${b || ''}" placeholder="0"></label>
      <div class="actions">${prog ? '<button type="button" class="btn danger" data-rwp="remove">Remove</button>' : ''}<span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Cancel</button><button type="submit" class="btn dark">Save</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    form.querySelector('[data-sheet="close"]').onclick = () => sheet.close();
    const save = async (n) => { await api('/api/rewards/points', { body: { user: owner, program: prog || form.prog.value, balance: n } }); sheet.close(); await refresh(); toast('Saved'); };
    form.onsubmit = async (e) => { e.preventDefault(); const n = RW.parsePts(form.bal.value); if (Number.isNaN(n)) { toast('Enter a number like 66819 or 66.8k'); return; } try { await save(n); } catch (err) { toast(err.message); } };
    const rm = form.querySelector('[data-rwp="remove"]'); if (rm) rm.onclick = async () => {
      const set = (n) => api('/api/rewards/points', { body: { user: owner, program: prog, balance: n } }).then(refresh);
      try { await set(0); sheet.close(); toast('Removed', () => set(b)); } catch (err) { toast(err.message); }
    };
    showSheet();
  }

  function openRwAddCard() {
    sheet.innerHTML = `<form method="dialog">
      <h3>Add a card</h3>
      ${(data.users || []).length > 1 ? `<label class="field"><span>Whose card</span><select name="owner">${(data.users || []).map((u) => `<option value="${u.id}"${data.me && u.id === data.me.id ? ' selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>` : ''}
      <div class="two"><label class="field"><span>Card name</span><input name="name" required maxlength="80" placeholder="Sapphire Reserve"></label>
        <label class="field"><span>Issuer</span><input name="issuer" maxlength="40" placeholder="Chase"></label></div>
      <div class="two"><label class="field"><span>Annual fee ($)</span><input name="fee" type="number" min="0" value="0"></label>
        <label class="field"><span>Fee renews</span><input name="renews" type="date"></label></div>
      <label class="field"><span>Earns</span><select name="currency">${Object.entries(RW.CURRENCY).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
      <p class="sub">After saving, open the card and tap Edit to add its credits.</p>
      <div class="actions"><span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Cancel</button><button type="submit" class="btn dark">Add card</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    form.querySelector('[data-sheet="close"]').onclick = () => sheet.close();
    form.onsubmit = async (e) => {
      e.preventDefault(); const f = new FormData(form);
      try { const r = await api('/api/rewards/cards', { body: Object.fromEntries(f) }); await refresh(); openRwCard(r.id, { edit: true }); toast('Card added'); } catch (err) { toast(err.message); }
    };
    showSheet();
  }

  // ---------- render ----------

  function currentView() {
    const h = location.hash.replace('#', '').split('/')[0]; // one list is "#all/meds"
    return ['today', 'all', 'home', 'people', 'rewards', 'settings', 'meals', 'display'].includes(h) ? h : 'today';
  }


  // ---------- kitchen display (#display): shared items only, for the HomeView hub ----------
  function viewDisplay() {
    const now = new Date(), today = startOfDay(now);
    const up = data.events.filter((e) => e.shared && !(e.pref && e.pref.hidden) && !e.all_day && new Date(e.start_at) > now && new Date(e.start_at) < plusDays(today, 7))[0];
    // Today: "2:00pm · in 1h 5m". Later: "Tomorrow 12:00pm", "Friday 6:00pm"
    const upWhen = (iso) => { const d = new Date(iso), n = daysBetween(now, d), m = Math.round((d - now) / 60000);
      return n ? `${n === 1 ? 'Tomorrow' : weekday(d, 'long')} ${fmtTime(iso)}` : `${fmtTime(iso)} · in ${m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`}`; };
    const trips = (data.trips || []).filter((t) => parseDay(t.end_date || t.start_date) >= today).sort((a, b) => (a.start_date < b.start_date ? -1 : 1)).slice(0, 3);
    const span = (t) => `${esc(parseDay(t.start_date).toLocaleDateString([], { month: 'short', day: 'numeric' }))}${t.end_date ? ` – ${esc(parseDay(t.end_date).toLocaleDateString([], { month: 'short', day: 'numeric' }))}` : ''}`;
    const count = (t) => { const until = daysBetween(today, parseDay(t.start_date)); return until > 0 ? [until, until === 1 ? 'day' : 'days'] : [`Day ${daysBetween(parseDay(t.start_date), today) + 1}`, 'of the trip']; };
    const [t0, ...tRest] = trips;
    const nights = Array.from({ length: 7 }, (_, i) => { const d = new Date(today); d.setDate(d.getDate() + i); return d; });
    const home = (data.home_tasks || []).map((t) => ({ t, i: homeInfo(t) })).filter((x) => !x.i.completed && x.i.k < 7).sort((a, b) => a.i.k - b.i.k).slice(0, 3);
    const hWhen = (k) => (k < 0 ? daysLate(-k) : k === 0 ? 'Today' : weekday(plusDays(today, k)));
    return `<div class="dsp">
      <div class="dsp-l">
        <div class="dsp-top"><span>${esc(now.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }))}</span>${weather && weather.now ? `<span class="dsp-w">${weatherIcon(weather.now.text)}${esc(weather.now.temp)}° · ${esc(weather.now.text)}</span>` : ''}</div>
        <div class="dsp-lb">Up next</div>
        ${up ? `<button type="button" class="dsp-next" data-act="event" data-id="${up.id}"><span class="dsp-big">${esc(up.title)}</span><span class="dsp-sub">${esc(upWhen(up.start_at))}</span></button>` : '<div class="dsp-sub">Nothing on the shared calendar this week</div>'}
        ${t0 ? `<div class="dsp-trips"><div class="dsp-lb">Trips</div>
          <button type="button" class="dsp-trip" data-act="trip-group" data-id="${t0.id}">${kindMark('suitcase', 'k-trip')}<span class="dsp-tn"><b>${esc(t0.name)}</b><span>${span(t0)}</span></span><span class="dsp-tc"><b>${count(t0)[0]}</b><span>${count(t0)[1]}</span></span></button>
          ${tRest.map((t) => `<button type="button" class="dsp-row" data-act="trip-group" data-id="${t.id}"><span class="t">${esc(t.name)}</span><span class="m">${count(t).join(' ')}</span></button>`).join('')}</div>` : ''}
      </div>
      <div class="dsp-r">
        <div class="dsp-lb">Dinners this week</div>
        ${nights.map((d, i) => { const D = ymd(d), ml = mealFor(D); return `<button type="button" class="dsp-row${i === 0 ? ' tonight' : ''}" data-act="meal-open" data-date="${D}"><span class="d">${i === 0 ? 'Tonight' : esc(weekday(d))}</span><span class="t${ml ? '' : ' none'}">${ml ? esc(mealLine(ml)) : 'Not planned'}</span></button>`; }).join('')}
        ${home.length ? `<div class="dsp-lb" style="margin-top:18px">Home this week</div>${home.map(({ t, i }) => `<div class="dsp-row${i.k < 0 ? ' late' : ''}"><button type="button" class="row-main" data-act="home-open" data-id="${t.id}"><span class="t">${esc(t.name)}</span></button><span class="m">${hWhen(i.k)}</span><button type="button" class="check" data-act="home-done" data-id="${t.id}" aria-label="Done: ${esc(t.name)}"></button></div>`).join('')}` : ''}
      </div></div>`;
  }

  function render() {
    if (needLogin) { dock.hidden = true; app.innerHTML = viewLogin(); return; }
    if (!loaded) { dock.hidden = true; app.innerHTML = '<p class="empty">Loading…</p>'; return; }
    const v = currentView();
    dock.hidden = v === 'display';
    document.body.classList.toggle('display-mode', v === 'display');
    capForm.hidden = v === 'settings';
    parsedEl.hidden = v === 'settings';
    nav.querySelectorAll('a').forEach((a) => a.setAttribute('aria-current', a.getAttribute('href') === `#${v === 'meals' || v === 'settings' ? 'today' : v === 'home' ? 'all' : v}` ? 'page' : 'false'));
    const focusId = document.activeElement && document.activeElement.id;
    const caret = document.activeElement && document.activeElement.selectionStart;
    const was = app.contains(document.activeElement) && document.activeElement.dataset.act ? document.activeElement : null; // the button you just used
    const like = was && `[data-act="${was.dataset.act}"]`, spot = was ? [...app.querySelectorAll(like)].indexOf(was) : -1;
    app.innerHTML = { today: viewToday, all: viewAll, home: viewHome, people: viewPeople, rewards: viewRewards, settings: viewSettings, meals: viewMeals, display: viewDisplay }[v]();
    if (focusId === 'psearch' || focusId === 'allsearch' || focusId === 'hsearch') { const el = document.getElementById(focusId); if (el) { el.focus(); el.setSelectionRange(caret, caret); } }
    // Drawing the screen again loses your place for the keyboard and VoiceOver: go back to that button, or the one now in its spot
    else if (was) { const same = [...app.querySelectorAll(like)]; (same.find((b) => b.dataset.id && b.dataset.id === was.dataset.id) || same[Math.min(spot, same.length - 1)])?.focus({ preventScroll: true }); }
  }

  // ---------- sheets ----------

  // Settings for a synced calendar event. Saved by title (all of them) or for
  // just this one, so they survive every calendar sync.
  // Apple Maps: the maps: link opens the Maps app on iPhone/iPad; elsewhere the web page.
  // In lists, just the place: "Marcus Theaters" or "2750 Rushmore Rd" (the full address is in the event, with Maps)
  // Event second lines: the time (or other details) on one line, the place on its own line under it
  const placeLines = (first, e) => [first, e.location ? esc(shortLoc(e.location)) : ''].filter(Boolean).join('<br>');
  const shortLoc = (loc) => String(loc || '').split(/\s*[\n,]\s*/).filter(Boolean)[0] || '';
  const mapsUrl = (q) => `${/iPhone|iPad|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document ? 'maps://' : 'https://maps.apple.com/'}?q=${encodeURIComponent(q.replace(/\s*\n\s*/g, ', '))}`;
  const mapLink = (loc) => `<a class="map-link" href="${esc(mapsUrl(loc))}"${mapsUrl(loc).startsWith('https') ? ' target="_blank" rel="noopener"' : ''}>${kindMark('pin')}<span>${esc(loc).replace(/\n/g, '<br>')}</span><b aria-hidden="true">›</b></a>`;

  function openEvent(e) {
    if (!e) return;
    const prefs = Object.fromEntries((data.event_prefs || []).map((r) => [r.key, r]));
    const start = new Date(e.start_at);
    const when = e.all_day ? start.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
      : `${start.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })} · ${fmtTime(e.start_at)}${e.end_at ? `–${fmtTime(e.end_at)}` : ''}`;
    const isBday = /\bbirthday\b/i.test(e.title) && data.settings.hide_cal_birthdays === '1';
    const fieldsFor = (key) => {
      const r = prefs[key] || {};
      return { hide: r.hidden === 1, leave: r.leave === null || r.leave === undefined ? '' : String(r.leave), travel: r.travel_min ?? '', note: r.note || '' };
    };
    const startScope = prefs[e.one] ? 'one' : 'all';
    sheet.innerHTML = `<form method="dialog">
      <h3>${esc(e.title)}</h3>
      <p class="sub">${esc(when)}</p>
      ${e.location ? mapLink(e.location) : ''}
      <p class="sub">From your calendar. Change the event itself in Apple Calendar; these settings are just for this app and survive every sync.</p>
      <div class="filters" role="radiogroup" aria-label="Apply to">
        <button type="button" data-scope="all" aria-pressed="${startScope === 'all'}">All “${esc(e.title.length > 24 ? e.title.slice(0, 22) + '…' : e.title)}” events</button>
        <button type="button" data-scope="one" aria-pressed="${startScope === 'one'}">Just this one</button>
      </div>
      <label class="inline"><span>Hide from Today and my briefing</span><input type="checkbox" class="tk-switch" name="hide"></label>
      <label class="field"><span>Note (shows under the event)</span><input name="note" maxlength="500" placeholder="e.g. bring paperwork"></label>
      <div class="actions"><button type="button" class="btn danger" data-sheet="reset">Reset</button><span class="grow"></span>
        <button type="button" class="btn ghost" data-sheet="close">Cancel</button><button type="submit" class="btn dark">Save</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    let scope = startScope;
    const fill = () => {
      const key = scope === 'one' ? e.one : e.all;
      const f = fieldsFor(key);
      const r = prefs[key] || {};
      form.hide.checked = f.hide || (isBday && r.hidden !== 0); // birthday events are hidden by your setting unless you un-hid this one
      form.note.value = f.note;
      form.querySelectorAll('[data-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === scope)));
    };
    fill();
    form.querySelectorAll('[data-scope]').forEach((b) => { b.onclick = () => { scope = b.dataset.scope; fill(); }; });
    const save = async (body) => {
      await api('/api/event-prefs', { body: { key: scope === 'one' ? e.one : e.all, label: scope === 'one' ? `${e.title} (${when})` : e.title, ...body } });
      sheet.close();
      await refresh();
    };
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        await save({
          hidden: form.hide.checked ? 1 : (isBday ? 0 : null),
          note: form.note.value.trim() || null,
        });
        toast(form.hide.checked ? 'Hidden. Find it in Settings › Calendar to show it again.' : 'Saved');
      } catch (err) { toast(err.message); }
    };
    form.querySelector('[data-sheet="reset"]').onclick = async () => { try { await save({}); toast('Back to normal'); } catch (err) { toast(err.message); } };
    form.querySelector('[data-sheet="close"]').onclick = () => sheet.close();
    showSheet();
  }

  // A trip is a group of tasks: bookings before you go, activities while you're there.
  function openTripGroup(trip) {
    if (!trip) return;
    const today = startOfDay();
    const start = parseDay(trip.start_date), end = parseDay(trip.end_date || trip.start_date);
    const endOfTrip = new Date(+end + 864e5);
    const until = daysBetween(today, start);
    const items = data.items.filter((i) => i.trip_id === trip.id);
    const open = items.filter((i) => i.status === 'open');
    const doneItems = items.filter((i) => i.status === 'done');
    const during = (i) => i.due_at && new Date(i.due_at) >= start && new Date(i.due_at) < endOfTrip;
    const before = open.filter((i) => !during(i)), activities = open.filter(during);
    const events = data.events.filter((e) => !(e.pref && e.pref.hidden) && new Date(e.start_at) >= start && new Date(e.start_at) < endOfTrip)
      .sort((a, z) => a.start_at.localeCompare(z.start_at));
    const when = until > 0 ? `in ${plural(until, 'day')}` : today <= end ? `day ${daysBetween(start, today) + 1} of ${daysBetween(start, end) + 1}` : 'finished';
    const isWayfare = trip.link && /claude\.ai\/artifact/.test(trip.link);
    sheet.innerHTML = `<form method="dialog" class="tk-sheet">
      <div class="tk-head"><span class="tk-icon">${kindMark('suitcase', 'k-trip')}</span>
        <div class="tk-title"><h3>${esc(trip.name)}</h3><p class="sub">${esc(fmtRange(trip.start_date, trip.end_date))} · ${esc(when)}</p></div>
        <button type="button" class="pbtn" data-tg="edit">Edit</button>
        ${items.length ? `<span class="tk-fire${open.length ? ' zero' : ''}" aria-label="${doneItems.length} of ${items.length} booked">${doneItems.length}/${items.length} ✓</span>` : ''}</div>
      <div class="tk-main">
        ${trip.link ? `<a class="btn dark big" href="${esc(trip.link)}" target="_blank" rel="noopener">${isWayfare ? 'Open in Wayfare' : 'Open trip page'}</a>` : ''}
        <div class="btns2"><button type="button" class="btn ghost" data-tg="add">Add a booking</button></div>
      </div>
      ${items.length ? `<div class="tk-progress"><span style="width:${Math.round((doneItems.length / items.length) * 100)}%"></span></div>` : ''}
      <div class="lbl">Before you go${before.length ? ` · ${before.length} to book` : ''}</div>
      ${before.length ? listCard(before.map((i) => itemRow(i, { when: i.due_at ? fmtShortDate(i.due_at) : '' }))) : '<div class="tk-group"><div class="tk-row meta">Nothing left to book</div></div>'}
      <div class="lbl">During the trip</div>
      ${activities.length || events.length ? listCard([
        ...events.map((e) => eventRow(e, { when: parseDay(RW.ymd(new Date(e.start_at))).toLocaleDateString([], { weekday: 'short', day: 'numeric' }), meta: placeLines(e.all_day ? 'All day' : esc(fmtTime(e.start_at)), e) })),
        ...activities.map((i) => itemRow(i, { when: fmtShortDate(i.due_at) })),
      ]) : '<div class="tk-group"><div class="tk-row meta">Nothing yet. Calendar events during these dates show up here.</div></div>'}
      ${doneItems.length ? `<details class="tk-done"><summary>Booked · ${doneItems.length}</summary>${listCard(doneItems.map((i) => itemRow(i, { when: '' })))}</details>` : ''}
      <div class="actions"><span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Close</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    form.querySelector('[data-tg="add"]').onclick = () => openTask({ kind: 'task', nag: 1, nag_mode: 'daily', details: { area: 'travel', trip_id: trip.id } });
    form.querySelector('[data-tg="edit"]').onclick = () => openTrip(trip);
    // Rows inside the trip: check off, reopen, or open a task or event
    form.addEventListener('click', async (e) => {
      const el = e.target.closest('[data-act]'); if (!el || !form.contains(el)) return;
      const id = +el.dataset.id, act = el.dataset.act;
      try {
        if (act === 'done') { (el.closest('.row') || el).classList.add('completing'); await new Promise((r) => setTimeout(r, 260)); await markDone(id); openTripGroup(data.trips.find((x) => x.id === trip.id)); }
        else if (act === 'reopen') { await api(`/api/items/${id}`, { method: 'PATCH', body: { status: 'open' } }); await refresh(); openTripGroup(data.trips.find((x) => x.id === trip.id)); }
        else if (act === 'edit') { const t = taskById(id); if (t) openTask(t); }
        else if (act === 'event') openEvent(data.events.find((x) => x.id === id));
      } catch (err) { oops(err); }
    });
    showSheet();
    sheet.redraw = () => openTripGroup(data.trips.find((x) => x.id === trip.id));
  }
  const fmtShortDate = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });

  function openTrip(t) {
    const bookings = t.id && t.external_id ? data.items.filter((i) => (i.external_id || '').startsWith(`${t.external_id}:`) && i.status === 'open').length : 0;
    sheet.innerHTML = `<form method="dialog">
      <h3>${t.id ? esc(t.name) : 'New trip'}</h3>
      ${t.source === 'wayfare' ? `<p class="sub">Synced from Wayfare${bookings ? ` · ${plural(bookings, 'booking')} to make` : ''}. Your edits here are kept.</p>` : ''}
      <label class="field"><span>Name</span><input name="name" value="${esc(t.name || '')}" required maxlength="120"></label>
      <div class="two"><label class="field"><span>Start</span><input type="date" name="start_date" value="${esc(t.start_date || '')}" required></label>
        <label class="field"><span>End</span><input type="date" name="end_date" value="${esc(t.end_date || '')}"></label></div>
      <label class="field"><span>Link (optional)</span><input type="url" name="link" value="${esc(t.link || '')}" placeholder="https://claude.ai/artifact/…"></label>
      <p class="sub" style="margin:-6px 0 0">Paste your Wayfare trip's address, any other trip page, or leave it empty for no link.</p>
      <div class="actions">${t.id ? '<button type="button" class="btn danger" data-sheet="delete">Delete</button>' : ''}<span class="grow"></span>
        <button type="button" class="btn ghost" data-sheet="close">Cancel</button><button type="submit" class="btn dark">Save</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    form.querySelector('[data-sheet="close"]').onclick = () => sheet.close();
    // End date follows the start date, so its picker opens on the right month.
    const syncEnd = () => {
      const st = form.start_date.value;
      form.end_date.min = st || '';
      if (st && (!form.end_date.value || form.end_date.value < st)) form.end_date.value = st;
    };
    form.start_date.addEventListener('change', syncEnd);
    form.start_date.addEventListener('input', syncEnd);
    syncEnd();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const link = form.link.value.trim();
      if (link && !/^https:\/\//.test(link)) { toast('Links need to start with https://'); return; }
      const body = { name: form.name.value.trim(), start_date: form.start_date.value, end_date: form.end_date.value || null, link: link || null };
      try { if (t.id) await api(`/api/trips/${t.id}`, { method: 'PATCH', body }); else await api('/api/trips', { body });
        sheet.close(); await refresh(); toast('Saved'); } catch (err) { toast(err.message); }
    };
    const del = form.querySelector('[data-sheet="delete"]');
    if (del) del.onclick = async () => {
      if (!confirm(`Delete ${t.name}? Its booking reminders stay in your task list.`)) return;
      try { await api(`/api/trips/${t.id}`, { method: 'DELETE' }); sheet.close(); await refresh(); toast('Deleted'); } catch (err) { toast(err.message); }
    };
    showSheet();
  }

  function openDocument(d) {
    const months = [3, 6, 9, 12].map((n) => `<option value="${n}"${(d.remind_months || 9) === n ? ' selected' : ''}>${n} months before</option>`).join('');
    sheet.innerHTML = `<form method="dialog">
      <h3>${d.id ? esc(d.name) : 'New document'}</h3>
      <label class="field"><span>Document</span><input name="name" list="doc-names" value="${esc(d.name)}" required placeholder="Passport"></label>
      <datalist id="doc-names"><option value="Passport"><option value="Global Entry"><option value="TSA PreCheck"><option value="Driver's license"><option value="REAL ID"></datalist>
      <div class="two">
        <label class="field"><span>Expires</span><input type="date" name="expires_on" value="${esc(d.expires_on)}" required></label>
        <label class="field"><span>Remind me</span><select name="remind_months">${months}</select></label>
      </div>
      <label class="field"><span>Notes (avoid document numbers)</span><textarea name="notes">${esc(d.notes)}</textarea></label>
      <div class="actions">
        ${d.id ? '<button type="button" class="btn danger" data-sheet="delete">Delete</button>' : ''}
        <span class="grow"></span>
        <button type="button" class="btn ghost" data-sheet="close">Cancel</button>
        <button type="submit" class="btn dark">Save</button>
      </div>
    </form>`;
    const form = sheet.querySelector('form');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      try {
        if (d.id) await api(`/api/documents/${d.id}`, { method: 'PATCH', body: f });
        else await api('/api/documents', { body: f });
        sheet.close();
        await refresh();
        toast('Saved. Renewal reminder set.');
      } catch (err) { toast(err.message); }
    };
    form.querySelector('[data-sheet="close"]').onclick = () => sheet.close();
    const del = form.querySelector('[data-sheet="delete"]');
    if (del) del.onclick = async () => {
      if (!confirm(`Delete ${d.name}?`)) return;
      try { await api(`/api/documents/${d.id}`, { method: 'DELETE' }); sheet.close(); await refresh(); toast('Deleted'); } catch (err) { toast(err.message); }
    };
    showSheet();
  }

  function giftsHtml(p) {
    const gifts = (data.gifts || []).filter((g) => g.person_id === p.id);
    const giftRows = gifts.map((g) => `<li class="row"><div class="row-main"><div class="t${g.status === 'given' ? ' done-t' : ''}">${esc(g.idea)}</div>
      <div class="meta">${g.status === 'idea' ? 'Idea' : g.status === 'bought' ? 'Bought' : 'Given'}${g.link ? ` · <a href="${esc(g.link)}" target="_blank" rel="noopener">link</a>` : ''}</div></div>
      ${g.status === 'idea' ? `<button type="button" class="pbtn" data-gift="bought" data-id="${g.id}">Bought</button>` : g.status === 'bought' ? `<button type="button" class="pbtn" data-gift="given" data-id="${g.id}">Given</button>` : ''}
      <button type="button" class="pbtn icon" data-gift="del" data-id="${g.id}" aria-label="Remove ${esc(g.idea)}">×</button></li>`).join('');
    return `<div class="field"><span>You'll get a nudge 2 weeks before their birthday</span>
        ${giftRows ? `<div class="card"><ul class="list">${giftRows}</ul></div>` : ''}
        <div class="addrow"><input id="gift-new" aria-label="New gift idea" placeholder="Idea (paste a link too)" maxlength="300"><button type="button" class="pbtn" data-gift="add">Add</button></div></div>`;
  }
  function datesHtml(p) {
    const dates = (data.person_dates || []).filter((d) => d.person_id === p.id);
    const dateRows = dates.map((d) => { const b = birthdayIn(d.date);
      return `<li class="row"><div class="row-main"><div class="t">${esc(d.label)}</div><div class="meta">${b ? esc(b.date.toLocaleDateString([], { month: 'long', day: 'numeric' })) : esc(d.date)}${d.remind ? ' · reminding you' : ''}</div></div>
      <button type="button" class="pbtn" data-pdate="remind" data-id="${d.id}" data-v="${d.remind ? 0 : 1}">${d.remind ? 'Mute' : 'Remind'}</button>
      <button type="button" class="pbtn icon" data-pdate="del" data-id="${d.id}" aria-label="Remove ${esc(d.label)}">×</button></li>`; }).join('');
    return `<div class="lbl">Important dates</div>
        ${dateRows ? `<div class="card"><ul class="list">${dateRows}</ul></div>` : ''}
        <div class="addrow"><input id="pd-label" aria-label="What the date is" placeholder="Anniversary" maxlength="60" style="flex:1.2"><input id="pd-date" type="date" aria-label="Date" style="flex:1"></div>
        <div class="addrow"><label class="inline" style="flex:1"><span>Remind me on the day</span><input type="checkbox" class="tk-switch" id="pd-remind" checked></label><button type="button" class="pbtn" data-pdate="add">Add date</button></div>`;
  }

  // Gift ideas and important dates save immediately and redraw just their own
  // section, so the sheet stays put and anything you've typed above is kept.
  function bindPersonExtras(form, p, render) {
    const box = form.querySelector('#p-extras');
    if (!box) return;
    const redraw = async () => {
      await refresh();
      const fresh = data.people.find((x) => x.id === p.id) || p;
      box.innerHTML = render(fresh);
      bindPersonExtras(form, fresh, render);
    };
    const addGift = async () => {
      const inp = box.querySelector('#gift-new'); if (!inp) return; const v = inp.value.trim(); if (!v) return;
      const link = (v.match(/https?:\/\/\S+/) || [])[0] || null;
      await api('/api/gifts', { body: { person_id: p.id, idea: v.replace(link || '', '').trim() || v, link } });
      await redraw(); toast('Gift idea added');
    };
    const addDate = async () => {
      const label = box.querySelector('#pd-label').value.trim() || 'Anniversary', d = box.querySelector('#pd-date').value;
      if (!d) { toast('Pick a date'); return; }
      await api('/api/person-dates', { body: { person_id: p.id, label, date: d, remind: box.querySelector('#pd-remind').checked } });
      await redraw(); toast('Date added');
    };
    // Enter in these boxes adds the item instead of submitting the whole form.
    box.querySelectorAll('#gift-new, #pd-label, #pd-date').forEach((inp) => {
      inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); (inp.id === 'gift-new' ? addGift() : addDate()).catch((err) => toast(err.message)); } };
    });
    box.querySelectorAll('[data-gift]').forEach((b) => { b.onclick = async () => {
      const id = +b.dataset.id, act = b.dataset.gift;
      try {
        if (act === 'add') return await addGift();
        if (act === 'del') {
          const g = data.gifts.find((x) => x.id === id);
          await api(`/api/gifts/${id}`, { method: 'DELETE' }); await redraw();
          toast('Gift idea removed', async () => {
            const n = await api('/api/gifts', { body: { person_id: p.id, idea: g.idea, link: g.link } });
            if (g.status !== 'idea') await api(`/api/gifts/${n.id}`, { method: 'PATCH', body: { status: g.status } });
            await (box.isConnected ? redraw() : refresh());
          });
          return;
        }
        else await api(`/api/gifts/${id}`, { method: 'PATCH', body: { status: act } });
        await redraw();
      } catch (err) { toast(err.message); }
    }; });
    box.querySelectorAll('[data-pdate]').forEach((b) => { b.onclick = async () => {
      const id = +b.dataset.id, act = b.dataset.pdate;
      try {
        if (act === 'add') return await addDate();
        if (act === 'del') {
          const d = data.person_dates.find((x) => x.id === id);
          await api(`/api/person-dates/${id}`, { method: 'DELETE' }); await redraw();
          toast('Date removed', async () => { await api('/api/person-dates', { body: { person_id: p.id, label: d.label, date: d.date, remind: d.remind } }); await (box.isConnected ? redraw() : refresh()); });
          return;
        }
        else if (act === 'remind') await api(`/api/person-dates/${id}`, { method: 'PATCH', body: { remind: +b.dataset.v } });
        await redraw();
      } catch (err) { toast(err.message); }
    }; });
  }

  // ---------- person page ----------
  // The page is for keeping in touch: quick facts, logging a talk, what's coming up and the
  // history. Details (name, birthday, check-in, circle, dates, notes) live behind Edit.
  const TALK_VERB = { called: ['I called', 'called me'], texted: ['I texted', 'texted me'], saw: ['I set up seeing', 'set up seeing me'] };
  function relDays(n) { return n <= 0 ? 'Today' : n === 1 ? 'Yesterday' : n < 14 ? `${n} days ago` : n < 60 ? `${Math.round(n / 7)} weeks ago` : `${Math.round(n / 30)} months ago`; }

  function openPerson(p) {
    if (!p.id) return openPersonEdit(p);
    p = data.people.find((x) => x.id === p.id) || p;
    const first = p.name.split(' ')[0];
    const b = birthdayIn(p.birthday);
    const cu = (data.tasks || []).find((t) => t.kind === 'catchup' && !t.archived && t.details && t.details.person_id === p.id);
    const since = p.last_contact_at ? daysBetween(new Date(p.last_contact_at), new Date()) : null;
    const yearTalks = personHistory(p).filter((x) => x.talk && x.d >= TK.addDays(todayYmd(), -365)).length;
    const facts = [
      ['Last talk', since === null ? 'Not yet' : relDays(since)],
      p.checkin_days && cu && cu.date ? ['Next catch-up', cu.date <= todayYmd() ? 'Now' : parseDay(cu.date).toLocaleDateString([], { month: 'short', day: 'numeric' })] : ['Check in', 'Not tracked'],
      p.checkin_days && cu ? ['Streak', `${streakOf(cu).current} in a row`] : ['Past year', `${yearTalks} talk${yearTalks === 1 ? '' : 's'}`],
    ];
    // Coming up: birthday, important dates (each opens its task), gift ideas for close people
    const ptasks = (data.tasks || []).filter((t) => (t.kind === 'birthday' || t.kind === 'pdate') && !t.archived && t.details && t.details.person_id === p.id)
      .map((t) => ({ t, next: TK.nextDate(t, todayYmd()) })).filter((x) => x.next).sort((x, y) => x.next.localeCompare(y.next));
    const upRows = ptasks.map(({ t, next }) => {
      const n = daysBetween(parseDay(todayYmd()), parseDay(next));
      const label = t.kind === 'birthday' ? `Birthday${b && b.turns ? ` · turns ${b.turns}` : ''}` : (t.details.label || t.title);
      return `<button type="button" class="pv-row" data-ptask="${t.id}"><span>${kindMark(t.kind === 'birthday' ? 'balloon' : 'heart')} ${esc(label)}</span><span class="meta">${n === 0 ? 'Today' : `${esc(parseDay(next).toLocaleDateString([], { month: 'short', day: 'numeric' }))} · ${n} day${n === 1 ? '' : 's'}`}</span></button>`;
    }).join('');
    const bdayRow = b && !ptasks.some((x) => x.t.kind === 'birthday') ? `<div class="pv-row"><span>${kindMark('balloon')} Birthday${b.turns ? ` · turns ${b.turns}` : ''}</span><span class="meta">${b.days === 0 ? 'Today' : `${esc(b.date.toLocaleDateString([], { month: 'short', day: 'numeric' }))} · ${b.days} day${b.days === 1 ? '' : 's'}`}</span></div>` : '';
    const gifts = inCircle(p) ? (data.gifts || []).filter((g) => g.person_id === p.id && g.status !== 'given') : null;
    sheet.innerHTML = `<form method="dialog" id="person-form" class="pv">
      <div class="pv-head"><span class="avatar lg a-people">${esc(initials(p.name))}</span>
        <div class="pv-name"><h3>${esc(p.name)}</h3><p class="sub">${esc([CIRCLES[p.circle], p.checkin_days ? CHECKINS[p.checkin_days] || `Every ${p.checkin_days} days` : ''].filter(Boolean).join(' · ') || 'No circle set')}</p></div>
        <button type="button" class="pbtn" data-pedit>Edit</button></div>
      <div class="pv-facts">${facts.map(([k, v]) => `<div><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join('')}</div>
      <div class="lbl">Log a talk</div>
      <div class="pv-log">
        <button type="button" class="pv-act" data-talk="called">${kindMark('phone')}<span>Call</span></button>
        <button type="button" class="pv-act" data-talk="texted">${kindMark('chat')}<span>Text</span></button>
        <button type="button" class="pv-act" data-talk="saw">${kindMark('people')}<span>Saw</span></button>
        <button type="button" class="pv-act" data-talk-earlier aria-expanded="false">${kindMark('calendar')}<span>Earlier</span></button>
      </div>
      <div class="pv-menu" hidden></div>
      <p class="hint pv-hint">Tap logs it as you reaching out. Press and hold if ${esc(first)} reached out.</p>
      ${earlierPicker()}
      ${upRows || bdayRow || gifts ? `<div class="lbl">Coming up</div><div class="pv-list">${bdayRow}${upRows}
        ${gifts ? `<button type="button" class="pv-row" data-gifts aria-expanded="false"><span>${kindMark('gift')} Gift ideas${gifts.length ? ` · ${gifts.length}` : ''}</span><span class="meta">›</span></button>` : ''}</div>
        ${gifts ? `<div id="p-extras" hidden>${giftsHtml(p)}</div>` : ''}` : ''}
      <div class="p-history">${historyHtml(p)}</div>
      ${p.notes ? `<div class="lbl">Notes</div><p class="pv-notes">${esc(p.notes)}</p>` : ''}
      <div class="actions"><span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Close</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    form.onsubmit = (e) => e.preventDefault();
    form.querySelector('[data-pedit]').onclick = () => openPersonEdit(p);
    form.querySelectorAll('[data-ptask]').forEach((x) => { x.onclick = () => { const t = taskById(+x.dataset.ptask); if (t) openTask(t); }; });
    const gb = form.querySelector('[data-gifts]');
    if (gb) gb.onclick = () => { const box = form.querySelector('#p-extras'); box.hidden = !box.hidden; gb.setAttribute('aria-expanded', String(!box.hidden)); };
    if (gifts) bindPersonExtras(form, p, giftsHtml);
    const reopen = () => { if (sheet.open && sheet.querySelector('#person-form.pv')) openPerson(p); };
    const log = async (how, who, date = null) => { try { await logTalk(p, how, date, who); reopen(); } catch (err) { toast(err.message); } };
    // Tap = you reached out. Press and hold = a small menu: they reached out, or an earlier day.
    const menu = form.querySelector('.pv-menu');
    form.querySelectorAll('[data-talk]').forEach((btn) => {
      const how = btn.dataset.talk;
      let timer = null, held = false;
      const showMenu = () => {
        held = true;
        if (navigator.vibrate) navigator.vibrate(10);
        const [mine, theirs] = TALK_VERB[how];
        menu.innerHTML = `<button type="button" data-m="me">↗ ${esc(mine)} ${esc(first)}</button><button type="button" data-m="them">↙ ${esc(first)} ${esc(theirs)}</button><button type="button" data-m="earlier">${kindMark('calendar')} On an earlier day…</button>`;
        menu.hidden = false;
        menu.querySelectorAll('[data-m]').forEach((m) => { m.onclick = () => {
          menu.hidden = true;
          if (m.dataset.m === 'earlier') { const box = form.querySelector('.talk-earlier'); box.hidden = false; box.querySelector('[name="talk_how"]').value = how; box.scrollIntoView({ block: 'nearest' }); return; }
          log(how, m.dataset.m);
        }; });
      };
      btn.addEventListener('pointerdown', () => { held = false; clearTimeout(timer); timer = setTimeout(showMenu, 450); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, () => clearTimeout(timer)));
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
      btn.addEventListener('click', () => { if (held) { held = false; return; } menu.hidden = true; log(how, 'me'); });
    });
    bindEarlier(form, p, null, reopen);
    bindHistory(form, p);
    showSheet();
    sheet.redraw = () => { const open = gb && gb.getAttribute('aria-expanded') === 'true'; reopen(); if (open) sheet.querySelector('[data-gifts]')?.click(); }; // keep the gift list open
  }

  // Birthday: Apple-style wheels (Month, Day, Year) that open under the row, like Contacts.
  // The Year wheel starts with "No year"; that saves --MM-DD.
  const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString([], { month: 'long' }));
  const WHEEL_ROW = 36;
  function bdayParts(v) {
    let m;
    if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''))) return { y: +m[1], mo: +m[2], d: +m[3] };
    if ((m = /^--(\d{2})-(\d{2})$/.exec(v || ''))) return { y: 0, mo: +m[1], d: +m[2] };
    return null;
  }
  const bdayText = (v) => { const b = bdayParts(v); return b ? `${MONTHS[b.mo - 1]} ${b.d}${b.y ? `, ${b.y}` : ''}` : 'Add'; };
  function bdayPicker(v) {
    return `<button type="button" class="tk-row bday-row" data-bday aria-expanded="false"><span>Birthday</span><span class="meta bday-txt">${esc(bdayText(v))}</span></button>
        <input type="hidden" name="birthday" value="${esc(v || '')}">
        <div class="wheels" hidden>
          <div class="wheel" data-w="mo" aria-label="Month"></div><div class="wheel" data-w="d" aria-label="Day"></div><div class="wheel" data-w="y" aria-label="Year"></div>
          <i class="wheel-band" aria-hidden="true"></i>
          <button type="button" class="link wheel-clear" data-bday-clear>Remove birthday</button>
        </div>`;
  }
  function bindBdayPicker(form) {
    const row = form.querySelector('[data-bday]'); if (!row) return;
    const box = form.querySelector('.wheels'), out = form.querySelector('[name="birthday"]'), txt = row.querySelector('.bday-txt');
    const thisYear = new Date().getFullYear();
    const lists = { mo: MONTHS, d: Array.from({ length: 31 }, (_, i) => String(i + 1)), y: ['No year', ...Array.from({ length: thisYear - 1899 }, (_, i) => String(thisYear - i))] };
    const cur = bdayParts(out.value) || { y: 0, mo: new Date().getMonth() + 1, d: new Date().getDate() };
    const idx = { mo: cur.mo - 1, d: cur.d - 1, y: cur.y ? thisYear - cur.y + 1 : 0 };
    const wheels = {};
    const daysIn = () => (idx.y ? new Date(thisYear - idx.y + 1, idx.mo + 1, 0).getDate() : [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][idx.mo]);
    const write = () => {
      const md = `${String(idx.mo + 1).padStart(2, '0')}-${String(idx.d + 1).padStart(2, '0')}`;
      out.value = idx.y ? `${thisYear - idx.y + 1}-${md}` : `--${md}`;
      txt.textContent = bdayText(out.value);
    };
    const mark = (k) => wheels[k].querySelectorAll('.wi').forEach((el, i) => { el.classList.toggle('on', i === idx[k]); el.classList.toggle('off', k === 'd' && i >= daysIn()); });
    for (const k of ['mo', 'd', 'y']) {
      const w = box.querySelector(`[data-w="${k}"]`); wheels[k] = w;
      w.innerHTML = `<div class="wpad"></div>${lists[k].map((t) => `<div class="wi">${esc(t)}</div>`).join('')}<div class="wpad"></div>`;
      let timer;
      w.addEventListener('scroll', () => {
        const i = Math.max(0, Math.min(lists[k].length - 1, Math.round(w.scrollTop / WHEEL_ROW)));
        if (i !== idx[k]) { idx[k] = i; mark(k); }
        clearTimeout(timer);
        timer = setTimeout(() => {
          // Days follow the month and year (Feb 29 only in leap years, or with no year)
          if (idx.d >= daysIn()) { idx.d = daysIn() - 1; wheels.d.scrollTo({ top: idx.d * WHEEL_ROW, behavior: 'smooth' }); }
          mark('d'); write();
        }, 120);
      }, { passive: true });
      w.querySelectorAll('.wi').forEach((el, i) => { el.onclick = () => w.scrollTo({ top: i * WHEEL_ROW, behavior: 'smooth' }); });
    }
    row.onclick = () => {
      box.hidden = !box.hidden; row.setAttribute('aria-expanded', String(!box.hidden));
      if (!box.hidden) {
        for (const k of ['mo', 'd', 'y']) { wheels[k].scrollTop = idx[k] * WHEEL_ROW; mark(k); }
        if (!out.value) write();
      }
    };
    box.querySelector('[data-bday-clear]').onclick = () => { out.value = ''; txt.textContent = 'Add'; box.hidden = true; row.setAttribute('aria-expanded', 'false'); };
  }
  function bdayValue(form) { return form.querySelector('[name="birthday"]').value || null; }

  function openPersonEdit(p) {
    const isNew = !p.id;
    const opt = Object.entries(CHECKINS).map(([k, v]) => `<option value="${k}"${String(p.checkin_days ?? '') === k ? ' selected' : ''}>${v}</option>`).join('');
    sheet.innerHTML = `<form method="dialog" id="person-edit" class="tk-sheet">
      <h3>${isNew ? 'New person' : `Edit ${esc(p.name.split(' ')[0])}`}</h3>
      <div class="tk-group">
        <label class="tk-row tk-in"><span>Name</span><input name="name" value="${esc(p.name || '')}" required maxlength="120"></label>
        ${bdayPicker(p.birthday)}
        <label class="tk-row"><span>Check in</span><select name="checkin_days">${opt}</select></label>
        <label class="tk-row"><span>Circle</span><select name="circle"><option value="">None</option>${Object.entries(CIRCLES).map(([k, v]) => `<option value="${k}"${p.circle === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      </div>
      <div class="lbl">Birthday</div>
      <div class="tk-group">
        <label class="tk-row"><span>Show on Today and in my briefing</span><input type="checkbox" class="tk-switch" name="bday_notify"${p.bday_notify !== 0 ? ' checked' : ''}></label>
      </div>
      ${isNew ? '' : `<div id="p-extras">${datesHtml(p)}</div>`}
      <div class="lbl">Notes</div>
      <div class="tk-group"><textarea name="notes" class="tk-notes" rows="3" maxlength="2000" placeholder="Kids' names, what they're up to">${esc(p.notes || '')}</textarea></div>
      <div class="actions">${isNew ? '' : '<button type="button" class="btn danger" data-pdel>Delete</button>'}<span class="grow"></span><button type="button" class="btn ghost" data-pcancel>Cancel</button><button type="submit" class="btn dark">Save</button></div>
    </form>`;
    const form = sheet.querySelector('form');
    const back = () => (isNew ? sheet.close() : openPerson(data.people.find((x) => x.id === p.id) || p));
    form.querySelector('[data-pcancel]').onclick = back;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const body = { name: f.get('name').trim(), birthday: bdayValue(form), checkin_days: f.get('checkin_days') ? +f.get('checkin_days') : null, notes: f.get('notes').trim() || null, bday_notify: f.get('bday_notify') ? 1 : 0, circle: f.get('circle') || null };
      try {
        const r = isNew ? await api('/api/people', { body }) : await api(`/api/people/${p.id}`, { method: 'PATCH', body });
        await refresh();
        toast('Saved');
        openPerson(data.people.find((x) => x.id === (isNew ? r.id : p.id)) || r);
      } catch (err) { toast(err.message); }
    };
    const del = form.querySelector('[data-pdel]');
    if (del) del.onclick = async () => {
      if (!confirm(`Delete ${p.name}? This can’t be undone.`)) return;
      try { await api(`/api/people/${p.id}`, { method: 'DELETE' }); sheet.close(); await refresh(); toast('Deleted'); } catch (err) { toast(err.message); }
    };
    if (!isNew) bindPersonExtras(form, p, datesHtml);
    bindBdayPicker(form);
    showSheet();
  }

  // ---------- events ----------

  capInput.addEventListener('input', () => {
    const v = capInput.value.trim();
    parsedEl.innerHTML = v ? parsedTags(parseCapture(v, data.people)) : '';
  });

  // The + button opens an Add menu (the tab bar stays put): pick what to add, or type a quick task.
  const capClose = () => { capForm.classList.add('collapsed'); capInput.value = ''; parsedEl.innerHTML = ''; capInput.blur(); };
  const ADD_KINDS = [['task', 'Task', 'check', 'k-task'], ['home', 'Home', 'home', 'k-home'], ['habit', 'Routine', 'repeat', 'k-habit'],
    ['med', 'Medication', 'pill', 'k-med'], ['person', 'Person', 'people', 'k-people'], ['credit', 'Credit', 'card', 'k-credit'],
    ['meal', 'Dinner', 'fork', 'k-meal'], ['trip', 'Trip', 'suitcase', 'k-trip'], ['show', 'TV show', 'tv', 'k-show']];
  function addKind(k) {
    if (k === 'task') openTask({ kind: 'task', date: null });
    else if (k === 'home') openHomeTask({});
    else if (k === 'habit') openTask({ kind: 'habit', repeat: 'daily' });
    else if (k === 'med') openTask({ kind: 'med', repeat: 'daily', time: '08:00', nag: 1, nag_mode: 'hourly' });
    else if (k === 'person') openPerson({ name: '' });
    else if (k === 'credit') openAddCredit();
    else if (k === 'trip') openTrip({});
    else if (k === 'show') openShowSearch();
    else if (k === 'meal') { // the next night without a plan, starting tonight
      const t0 = todayYmd(); let d = t0;
      for (let i = 0; i < 60 && (data.meals || []).some((m) => m.date === d); i++) d = TK.addDays(d, 1);
      openMeal(d);
    }
  }
  function openAddMenu() {
    sheet.innerHTML = `<form method="dialog" class="add-menu">
      <h3>Add</h3>
      <div class="add-quick">
        <input name="quick" placeholder="Quick task, e.g. Dentist Fri 2pm" aria-label="Quick task" autocomplete="off" enterkeyhint="done">
        <button type="submit" class="add-go" aria-label="Add this task" disabled><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
      </div>
      <div class="parsed add-parsed"></div>
      <div class="add-grid">${ADD_KINDS.map(([k, label, icon, cls]) => `<button type="button" class="add-kind" data-add="${k}">${kindMark(icon, cls)}<span>${label}</span></button>`).join('')}</div>
    </form>`;
    const form = sheet.querySelector('form');
    form.addEventListener('click', (e) => { const b = e.target.closest('[data-add]'); if (b) addKind(b.dataset.add); });
    const quick = form.quick, tags = form.querySelector('.add-parsed');
    const go = form.querySelector('.add-go');
    quick.addEventListener('input', () => { const v = quick.value.trim(); tags.innerHTML = v ? parsedTags(parseCapture(v, data.people)) : ''; go.disabled = !v; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const raw = quick.value.trim(); if (!raw) return;
      const p = parseCapture(raw, data.people);
      try {
        const created = await api('/api/items', { body: { title: p.title, area: p.area, kind: p.kind, due_at: p.due ? p.due.toISOString() : null, nag: p.nag, repeat_rule: p.rule, person_id: p.person ? p.person.id : null } });
        sheet.dataset.dirty = ''; sheet.close();
        await refresh();
        toast('Added', async () => { await api(`/api/items/${created.id}`, { method: 'DELETE' }); refresh(); });
      } catch (err) { toast(err.message); }
    });
    showSheet();
  }
  // Credits belong to a card: pick the card, then its editor opens on "Add a credit"
  function openAddCredit() {
    const cards = (data.rewards || {}).cards || [];
    if (!cards.length) { openRwAddCard(); return; }
    const mine = (c) => data.me && c.owner === data.me.id;
    const sorted = [...cards].sort((a, z) => (mine(z) - mine(a)) || a.name.localeCompare(z.name));
    sheet.innerHTML = `<form method="dialog">
      <h3>Add a credit</h3><p class="sub">Which card is it on?</p>
      <div class="card"><ul class="list">${sorted.map((c) => `<li class="row">${kindMark('card', 'k-credit')}<button type="button" class="row-main" data-cardpick="${esc(c.id)}"><div class="t">${esc(c.name)}</div><div class="meta">${esc(rwOwner(c))}</div></button></li>`).join('')}</ul></div>
      <div class="actions"><span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Cancel</button></div>
    </form>`;
    sheet.querySelector('form').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cardpick]'); if (!b) return;
      openRwCard(b.dataset.cardpick, { edit: true });
      const add = sheet.querySelector('.rw-addben');
      if (add) { add.open = true; add.scrollIntoView({ block: 'center' }); }
    });
    showSheet();
  }
  capForm.querySelector('button').addEventListener('click', (e) => { e.preventDefault(); openAddMenu(); });
  capInput.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement !== capInput && !capInput.value.trim()) capClose();
  }, 150));
  capInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') capClose(); });

  capForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = capInput.value.trim();
    if (!raw) { capClose(); return; }
    const p = parseCapture(raw, data.people);
    try {
      const created = await api('/api/items', { body: { title: p.title, area: p.area, kind: p.kind, due_at: p.due ? p.due.toISOString() : null, nag: p.nag, repeat_rule: p.rule, person_id: p.person ? p.person.id : null } });
      capClose();
      await refresh();
      toast('Added', async () => { await api(`/api/items/${created.id}`, { method: 'DELETE' }); refresh(); });
    } catch (err) { toast(err.message); }
  });

  app.addEventListener('input', (e) => {
    if (e.target.id === 'psearch') { ui.peopleQuery = e.target.value; render(); }
    if (e.target.id === 'allsearch') { ui.q = e.target.value; render(); }
    if (e.target.id === 'hsearch') { ui.homeQ = e.target.value; render(); }
  });

  app.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    if (form.id === 'login') {
      token = new FormData(form).get('token');
      try {
        await refresh();
        try { localStorage.setItem('life_token', token); } catch (_) { /* ignore */ }
      } catch (err) { toast(err.message); }
      return;
    }
    if (form.id === 'wrap-form' || form.id === 'meal-form' || form.id === 'shared-cal-form' || form.id === 'settings-form') {
      if (document.activeElement && form.contains(document.activeElement)) document.activeElement.blur(); // blur fires change, which saves
      return;
    }
    if (form.id === 'travel-form') {
      await api('/api/settings', { method: 'PATCH', body: Object.fromEntries(new FormData(form)) });
      toast('Saved');
      await refresh();
    }
  });

  app.addEventListener('change', async (e) => {
    // Settings save as soon as you change them (text fields when you leave them), like iPhone Settings
    const autoForm = e.target.closest && e.target.closest('#settings-form, #meal-form, #wrap-form, #shared-cal-form');
    if (autoForm && e.target.name) {
      try {
        await api('/api/settings', { method: 'PATCH', body: { [e.target.name]: e.target.value } });
        data.settings[e.target.name] = e.target.value;
        toast('Saved');
      } catch (err) { toast(err.message); }
      return;
    }
    if (e.target.id === 'bday-hourly') {
      try { await api('/api/settings', { method: 'PATCH', body: { bday_hourly: e.target.value } }); await refresh(); toast('Birthday reminders updated'); } catch (err) { toast(err.message); }
      return;
    }
    if (e.target.id === 'hide-bdays') {
      await api('/api/settings', { method: 'PATCH', body: { hide_cal_birthdays: e.target.checked ? '1' : '0' } });
      await refresh();
      toast(e.target.checked ? 'Birthday events hidden' : 'Birthday events shown');
      return;
    }
    if (e.target.id !== 'vcf' || !e.target.files[0]) return;
    try {
      const cards = parseVcards(await e.target.files[0].text());
      e.target.value = '';
      if (!cards.length) { toast('No contacts found in that file'); return; }
      openContactsReview(cards);
    } catch (err) { toast(`Couldn't read that file: ${err.message}`); }
  });

  async function markDone(id) {
    const it = data.items.find((i) => i.id === id);
    const o = it && taskOcc(it.task);
    const r = await api(`/api/items/${id}/done`, { body: { occ: o && !o.undated ? o.key : null } }); // exactly the one on the screen
    if (r.already) { await refresh(); toast('Already done'); return; }
    const undo = remember(`Done: ${it ? it.title : 'Task'}`, { k: 'item', id, prev: { status: 'open', occ: r.occ, snooze_until: it ? it.snooze_until : null } }); // finishing never changes the date, so Undo doesn't either
    await refresh();
    toast('Done', undo);
  }

  // "Later": pick how long to snooze.
  function snoozeChoices() {
    const now = new Date();
    const at = (daysAhead, h) => { const d = startOfDay(now); d.setDate(d.getDate() + daysAhead); d.setHours(h, 0, 0, 0); return d; };
    const out = [{ label: 'In 1 hour', sub: fmtTime(new Date(Date.now() + 3600000).toISOString()), until: new Date(Date.now() + 3600000) }];
    if (now.getHours() < 17) out.push({ label: 'This evening', sub: '6pm', until: at(0, 18) });
    out.push({ label: 'Tomorrow morning', sub: `${weekday(at(1, 9))} 9am`, until: at(1, 9) });
    const dow = now.getDay();
    if (dow >= 1 && dow <= 4) out.push({ label: 'This weekend', sub: 'Sat 9am', until: at(6 - dow, 9) });
    const toMon = ((8 - dow) % 7) || 7; // next Monday; if that's tomorrow, the one after
    const nextMon = at(toMon === 1 ? 8 : toMon, 9);
    out.push({ label: 'Next week', sub: nextMon.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' 9am', until: nextMon });
    return out;
  }

  function openSnooze(id) {
    const it = data.items.find((i) => i.id === id);
    const choices = snoozeChoices();
    sheet.innerHTML = `<form method="dialog">
      <h3>Remind me later</h3>
      ${it ? `<p class="sub">${esc(it.title)}</p>` : ''}
      <div class="card"><ul class="list">${choices.map((c, i) => `<li class="row"><button type="button" class="row-main" data-pick="${i}" style="display:flex;justify-content:space-between;align-items:center"><span class="t">${esc(c.label)}</span><span class="meta" style="margin:0">${esc(c.sub)}</span></button></li>`).join('')}</ul></div>
      <div class="actions"><span class="grow"></span><button type="button" class="btn ghost" data-sheet="close">Cancel</button></div>
    </form>`;
    sheet.querySelector('[data-sheet="close"]').onclick = () => sheet.close();
    sheet.querySelectorAll('[data-pick]').forEach((b) => {
      b.onclick = async () => {
        const c = choices[+b.dataset.pick];
        sheet.close();
        try {
          await api(`/api/items/${id}/snooze`, { body: { until: c.until.toISOString() } });
          const undo = remember(`Snoozed: ${it ? it.title : 'Task'} (${c.label.toLowerCase()})`, { k: 'item', id, prev: { snooze_until: it ? it.snooze_until : null } });
          await refresh();
          toast(`Snoozed: ${c.label.toLowerCase()}`, undo);
        } catch (err) { toast(err.message); }
      };
    });
    showSheet();
  }

  async function snoozeHour(id) { openSnooze(id); }

  // ---------- swipe gestures ----------
  const SWIPE_AT = 80;
  let sw = null;
  let suppressClick = false;
  app.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('li[data-swipe]');
    if (!row || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const today = row.dataset.kind === 'trow'; // these rows only swipe the ways they have an action for
    sw = { row, id: +row.dataset.swipe, kind: row.dataset.kind || 'item', x: e.clientX, y: e.clientY, dx: 0, active: false,
      min: today && !row.querySelector('.tlater') ? 0 : -150, max: today && !row.querySelector('.tcheck') ? 0 : 150 };
  });
  app.addEventListener('pointermove', (e) => {
    if (!sw) return;
    const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
    if (!sw.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { sw = null; return; }
      if (Math.abs(dx) < 12 || (dx < 0 ? !sw.min : !sw.max)) return;
      sw.active = true;
      sw.row.classList.add('swiping');
    }
    sw.dx = Math.max(sw.min, Math.min(sw.max, dx));
    sw.row.style.setProperty('--dx', `${sw.dx}px`);
    sw.row.dataset.dir = sw.dx > 0 ? 'done' : 'later';
    sw.row.classList.toggle('armed', Math.abs(sw.dx) >= SWIPE_AT);
  });
  const endSwipe = async () => {
    if (!sw) return;
    const s = sw;
    sw = null;
    if (!s.active) return;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 80);
    s.row.classList.remove('swiping', 'armed');
    s.row.style.setProperty('--dx', '0px');
    if (Math.abs(s.dx) < SWIPE_AT) return;
    try {
      // Let this one click through the post-swipe click blocker
      if (s.kind === 'trow') { const b = s.row.querySelector(s.dx > 0 ? '.tcheck' : '.tlater'); if (b) { suppressClick = false; b.click(); suppressClick = true; } }
      else if (s.kind === 'home') await (s.dx > 0 ? homeLog(s.id, todayYmd()) : homeSnooze(s.id, 7));
      else await (s.dx > 0 ? markDone(s.id) : snoozeHour(s.id));
    } catch (err) { toast(err.message); }
  };
  app.addEventListener('pointerup', endSwipe);
  app.addEventListener('pointercancel', endSwipe);
  app.addEventListener('click', (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, true);
  // Press and hold a habit to open its streak, history and schedule
  let holdTimer = null;
  app.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.habit'); if (!h) return;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => { suppressClick = true; setTimeout(() => { suppressClick = false; }, 400); const t = taskById(+h.dataset.id); if (t) openTask(t); }, 500);
  });
  ['pointerup', 'pointercancel', 'pointerleave', 'pointermove'].forEach((ev) => app.addEventListener(ev, (e) => { if (ev !== 'pointermove' || Math.abs(e.movementX) + Math.abs(e.movementY) > 6) clearTimeout(holdTimer); }));
  app.addEventListener('contextmenu', (e) => { if (e.target.closest('.habit')) e.preventDefault(); });

  // Check-off: false for a double tap: this row is already on its way, or the list just redrew and another
  // row slid under your finger. `oops` puts the row back if it fails.
  let tapAt = { x: 0, y: 0 }, lastCheck = { x: 0, y: 0, t: 0 };
  app.addEventListener('pointerdown', (e) => { tapAt = { x: e.clientX, y: e.clientY }; }, true);
  const checkOff = (el) => {
    const r = el.closest('.row') || el, now = Date.now();
    if (r.classList.contains('completing') || (now - lastCheck.t < 700 && Math.hypot(tapAt.x - lastCheck.x, tapAt.y - lastCheck.y) < 24)) return false;
    lastCheck = { ...tapAt, t: now }; r.classList.add('completing'); return true;
  };
  const oops = (err) => { document.querySelectorAll('.completing').forEach((r) => r.classList.remove('completing')); toast(err.message); };
  app.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const id = +el.dataset.id;
    const act = el.dataset.act;
    if (act === 'all-type') { // into a list, or back to the index (the same step back as the back gesture)
      if (el.dataset.v) { listFrom = lastHash; location.hash = `#all/${el.dataset.v}`; }
      else if (listFrom === '#all') window.history.back();
      else location.hash = '#all';
      return;
    }
    if (act === 'add-kind') { addKind(el.dataset.v); return; }
    if (act === 'go-list') { listFrom = null; location.hash = `#all/${el.dataset.v}`; return; }
    if (act === 'late-more') { ui.lateAll = !ui.lateAll; render(); return; }
    if (act === 'task-open') { const t = taskById(id); if (t) openTask(t); return; }
    if (act === 'task-skip') { const t = taskById(id); if (t) taskDo(t, 'skipped', { key: el.dataset.occ }).catch((err) => toast(err.message)); return; }
    if (act === 'med-skip') { (async () => { for (const sl of el.dataset.slot.split(',')) await logMed(id, sl, 'skipped', el.dataset.date || todayYmd()); })().catch((err) => toast(err.message)); return; }
    if (act === 'home-week') { homeSnooze(id, 7).catch((err) => toast(err.message)); return; }
    if (act === 'rw-not-now') {
      const c = rwCard(el.dataset.card), b = c && rwBen(c, el.dataset.ben); const p = b && RW.benUse(rwCtx(), c, b, startOfDay().getFullYear()).cur;
      if (p) rwPatch(c, { snoozed: { ...(c.snoozed || {}), [b.id]: p.info.key } }).then(() => toast(`${b.name}: hidden until it resets`)).catch((err) => toast(err.message));
      return;
    }
    if (act === 'item-tomorrow' || act === 'late-tomorrow') {
      const ids = act === 'item-tomorrow' ? [id] : el.dataset.ids.split(',').map(Number);
      const items = ids.map((x) => data.items.find((i) => i.id === x)).filter(Boolean);
      (async () => {
        // Each keeps its time of day (or 9am if it had none)
        for (const it of items) { const t = new Date(it.due_at); const to = plusDays(startOfDay(), 1); to.setHours(hasTime(it.due_at) ? t.getHours() : 9, hasTime(it.due_at) ? t.getMinutes() : 0, 0, 0); await api('/api/wrap/move', { body: { ids: [it.id], to: to.toISOString() } }); }
        const undo = remember(`Moved ${plural(items.length, 'task')} to tomorrow`, { k: 'items', list: items.map((i) => ({ id: i.id, prev: i.repeat ? { moved: (i.task.details || {}).moved || null, snooze_until: i.snooze_until } : { due_at: i.due_at, snooze_until: i.snooze_until } })) });
        await refresh(); toast(`Moved ${plural(items.length, 'task')} to tomorrow`, undo);
      })().catch((err) => toast(err.message));
      return;
    }
    if (act === 'show-watched') { // logged on the episode's day; hides it from Today for both of you
      if (!checkOff(el)) return; await new Promise((r) => setTimeout(r, 260));
      const log = (status) => api(`/api/tasks/${id}/log`, { body: { occ: el.dataset.occ, status } }).then(refresh);
      log('done').then(() => toast('Watched', () => log('undo'))).catch(oops); return;
    }
    if (act === 'task-done') {
      const t = taskById(id); if (!t) return;
      if (!checkOff(el)) return; await new Promise((r) => setTimeout(r, 260));
      taskDo(t, 'done', { key: el.dataset.occ }).catch(oops); return;
    }
    if (act === 'ev-hide') {
      (el.closest('.row') || el).classList.add('completing');
      const keep = JSON.parse(el.dataset.keep || '{}');
      api('/api/event-prefs', { body: { key: el.dataset.key, hidden: 1, note: keep.note, label: keep.label } })
        .then(async () => { await refresh(); toast('Hidden', async () => { await api('/api/event-prefs', { body: { key: el.dataset.key, hidden: null, note: keep.note, label: keep.label } }); await refresh(); }); })
        .catch(oops);
      return;
    }
    if (act === 'rw-tab') { ui.rwTab = el.dataset.v; render(); window.scrollTo(0, 0); return; }
    if (act === 'rw-who') { ui.rwWho = el.dataset.v; render(); return; }
    if (act === 'rw-type') { ui.rwType = el.dataset.v; render(); return; }
    if (act === 'rw-card') { openRwCard(el.dataset.id); return; }
    if (act === 'rw-ben') { openCreditTask(el.dataset.card, el.dataset.ben); return; }
    if (act === 'rw-bal') { openRwBalance(+el.dataset.owner, el.dataset.prog); return; }
    if (act === 'rw-add-prog') { openRwBalance(+el.dataset.owner, null); return; }
    if (act === 'rw-add-card') { openRwAddCard(); return; }
    if (act === 'rw-use-all') {
      const c = rwCard(el.dataset.card), b = c && rwBen(c, el.dataset.ben);
      const p = b && RW.benUse(rwCtx(), c, b, startOfDay().getFullYear()).cur;
      if (p && checkOff(el)) rwLog(c.id, b.id, Math.round((p.cap - p.used) * 100) / 100, todayYmd(), '').catch(oops);
      return;
    }
    if (act === 'backup') {
      (async () => {
        const res = await fetch('/api/backup', { headers: token ? { authorization: `Bearer ${token}` } : {} });
        if (!res.ok) throw new Error("Couldn't make the backup");
        const blob = await res.blob();
        const name = (/filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '') || [])[1] || 'life-backup.json';
        const file = new File([blob], name, { type: 'application/json' });
        // iPhone: the share sheet offers "Save to Files"; elsewhere a normal download
        const download = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
        let shared = false;
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file] }); shared = true; }
          catch (err) { shared = err && err.name === 'AbortError'; } // closed the sheet: fine; not allowed: download instead
        }
        if (!shared) download();
        await refresh(); toast('Backup ready');
      })().catch((err) => toast(err.message));
      return;
    }
    if (act === 'push-on') { turnOnPush().catch((err) => toast(`Couldn't turn on notifications: ${err.message}`)); return; }
    if (act === 'push-off') { turnOffPush().catch((err) => toast(err.message)); return; }
    // A quick check-off animation before the list updates
    if (['done', 'home-done', 'med-take'].includes(act) || (act === 'habit' && !el.classList.contains('on'))) {
      if (!checkOff(el)) return;
      await new Promise((r) => setTimeout(r, 260));
    }
    try {
      if (act === 'done') await markDone(id);
      else if (act === 'snooze') await snoozeHour(id);
      else if (act === 'reopen') {
        await api(`/api/items/${id}`, { method: 'PATCH', body: { status: 'open' } });
        await refresh();
      } else if (act === 'talked') {
        const p = data.people.find((x) => x.id === id);
        await logTalk(p, 'talked');
      } else if (act === 'edit') { const t = taskById(id); if (t) openTask(t); }
      else if (act === 'person') openPerson(data.people.find((p) => p.id === id));
      else if (act === 'new-person') openPerson({ name: '' });
      else if (act === 'doc') openDocument(data.documents.find((d) => d.id === id));
      else if (act === 'new-doc') openDocument({ name: '', remind_months: 9 });
      else if (act === 'habit') {
        const t = taskById(id); const o = t && taskOcc(t);
        if (!o) return;
        const was = !!(o.log && o.log.status !== 'skipped');
        await api(`/api/tasks/${id}/log`, { body: { occ: o.key, status: was ? 'undo' : 'done' } });
        const undo = remember(`${was ? 'Unchecked' : 'Checked'} ${t.title}`, { k: 'habit', id, occ: o.key, was });
        await refresh();
        if (!was) { const s = streakOf(taskById(id)).current; toast(s > 1 ? `Nice: ${s} in a row 🔥` : 'Done', undo); }
      } else if (act === 'edit-habits') openHabits();
      else if (act === 'event') openEvent(data.events.find((x) => x.id === id));
      else if (act === 'trip-open') openTrip(data.trips.find((x) => x.id === id));
      else if (act === 'trip-group') openTripGroup(data.trips.find((x) => x.id === id));
      else if (act === 'trip-new') openTrip({});
      else if (act === 'day') openDay(el.dataset.date);
      else if (act === 'toggle-sec') {
        const k = el.dataset.def === '1' ? `+${el.dataset.key}` : el.dataset.key; if (collapsed.has(k)) collapsed.delete(k); else collapsed.add(k);
        try { localStorage.setItem('life_collapsed', JSON.stringify([...collapsed])); } catch (_) { /* ignore */ }
        render();
      } else if (act === 'setup-hide') { try { localStorage.setItem('life_setup_hidden', '1'); } catch (_) { /* ignore */ } render(); }
      else if (act === 'new-item') openTask({ kind: 'task', date: null });
      else if (act === 'jump') document.getElementById(el.dataset.to)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else if (act === 'meal-open') openMeal(el.dataset.date);
      else if (act === 'show-open') openShow((data.tasks || []).find((x) => x.id === id));
      else if (act === 'show-new') openShowSearch();
      else if (act === 'go-meals') location.hash = '#meals';
      else if (act === 'recent') openRecent();
      else if (act === 'meal-ate') await ateDinner(el.dataset.date);
      else if (act === 'meal-week') { ui.mealWeek = +el.dataset.v; render(); }
      else if (act === 'home-done') await homeLog(id, todayYmd());
      else if (act === 'home-open') openHomeTask(data.home_tasks.find((x) => x.id === id));
      else if (act === 'home-new') openHomeTask({});
      else if (act === 'home-view') { ui.homeView = el.dataset.v; render(); }
      else if (act === 'home-room') { ui.homeRoom = el.dataset.v; render(); }
      else if (act === 'home-room-pick') openRoomPicker();
      else if (act === 'home-jump') {
        if (el.dataset.to === 'g-later' && isFolded('home-later', true)) { collapsed.add('+home-later'); try { localStorage.setItem('life_collapsed', JSON.stringify([...collapsed])); } catch (_) { /* ignore */ } }
        if (ui.homeView !== 'now') ui.homeView = 'now';
        render(); document.getElementById(el.dataset.to)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (act === 'home-select') { ui.homeSelect = new Set(); render(); }
      else if (act === 'home-select-cancel') { ui.homeSelect = null; render(); }
      else if (act === 'home-pick') { const sel = ui.homeSelect; if (sel.has(id)) sel.delete(id); else sel.add(id); render(); }
      else if (act === 'home-batch-done') {
        const ids = [...ui.homeSelect]; ui.homeSelect = null;
        const snooze = Object.fromEntries(ids.map((x) => [x, (data.home_tasks.find((t) => t.id === x) || {}).snooze_until || null]));
        for (const x of ids) await api(`/api/home/tasks/${x}/log`, { body: { date: todayYmd() } });
        const undo = remember(`Done: ${plural(ids.length, 'Home task')}`, { k: 'home-log', ids, date: todayYmd(), snooze });
        await refresh(); toast(`Marked ${plural(ids.length, 'task')} done`, undo);
      }
      else if (act === 'med-take') { for (const sl of el.dataset.slot.split(',')) await logMed(id, sl, 'taken', el.dataset.date || todayYmd()); }
      else if (act === 'med-undo') { if (confirm('Undo this dose?')) await logMed(id, el.dataset.slot, 'undo'); }
      else if (act === 'med-open') { const t = taskById(id); if (!t) return;
        if (el.dataset.date && el.dataset.slot) { const key = TK.occKey(el.dataset.date, el.dataset.slot); openTask(t, { occ: { date: el.dataset.date, time: el.dataset.slot, key, log: taskLog(t).find((l) => l.occ === key) || null, late: true } }); }
        else openTask(t); }
      else if (act === 'med-new') openTask({ kind: 'med', repeat: 'daily', time: '08:00', nag: 1, nag_mode: 'hourly' });
      else if (act === 'unhide') { await api('/api/event-prefs', { body: { key: el.dataset.key, ...JSON.parse(el.dataset.keep || '{}'), hidden: null } }); await refresh(); toast('Showing it again'); }
      else if (act === 'locate') {
        if (!navigator.geolocation) { toast('Location is not available in this browser'); return; }
        toast('Finding your location…');
        navigator.geolocation.getCurrentPosition(async (pos) => {
          await api('/api/settings', { method: 'PATCH', body: { weather_lat: pos.coords.latitude, weather_lon: pos.coords.longitude } });
          weatherAt = 0; await refresh(); toast('Weather location saved');
        }, () => toast('Location permission was declined'), { maximumAge: 600000, timeout: 15000 });
      } else if (act === 'unlocate') {
        await api('/api/settings', { method: 'PATCH', body: { weather_lat: '', weather_lon: '' } });
        weather = null; weatherAt = 0; await refresh(); toast('Weather location removed');
      }
      else if (act === 'pfilter') { ui.peopleFilter = el.dataset.v; render(); }
      else if (act === 'toggle-done') { ui.showDone = !ui.showDone; render(); }
      else if (act === 'today-done') { ui.todayDone = !ui.todayDone; render(); }
      else if (act === 'palette') { window.lifeTheme.setPalette(el.dataset.v); data.settings.palette = el.dataset.v; render(); await api('/api/settings', { method: 'PATCH', body: { palette: el.dataset.v } }); }
      else if (act === 'test-push') { await api('/api/test-push', { body: {} }); toast('Sent. Check your phone.'); }
      else if (act === 'briefing') { if (el.disabled) return; el.disabled = true; setTimeout(() => { el.disabled = false; }, 10000); const r = await api('/api/run-cron', { body: { briefing: true } }); toast(r.briefing === 'sent' ? 'Briefing sent. Check your phone.' : `Briefing didn't send: ${r.briefing || 'unknown error'}`); }
      else if (act === 'logout') logout();
    } catch (err) { oops(err); }
  });

  let lastHash = location.hash, listFrom = null; // listFrom: the screen an open list was opened from
  // Tapping the Lists tab always opens the index, with no old search
  nav.addEventListener('click', (e) => { if (e.target.closest('a[href="#all"]') && ui.q) { ui.q = ''; if (location.hash === '#all') render(); } });
  window.addEventListener('hashchange', () => {
    // Changing tabs closes any open sheet (asking first if it has unsaved typing)
    if (sheet.open) {
      if (!okToClose()) { window.history.replaceState(null, '', lastHash || '#today'); return; } // (`history` here is the undo list)
      sheet.close();
    }
    lastHash = location.hash; ui.showDone = false;
    if (currentView() === 'people') { ui.peopleFilter = 'birthdays'; ui.peopleQuery = ''; } // People always opens on Birthdays
    if (currentView() === 'rewards') ui.rwTab = 'use'; // Rewards always opens on Credits
    render(); window.scrollTo(0, 0);
  });

  // Pull down at the top of the page to refresh
  const ptr = document.createElement('div');
  ptr.className = 'ptr'; ptr.setAttribute('aria-hidden', 'true');
  document.body.appendChild(ptr);
  let pull = null;
  document.addEventListener('touchstart', (e) => {
    // Not from sideways-scrolling rows (room chips, settings jump bar) or swipeable rows
    if (e.target.closest && e.target.closest('.chips-scroll, .jump, .habits, li[data-swipe]')) { pull = null; return; }
    if (window.scrollY <= 0 && !sheet.open && e.touches.length === 1) pull = { y: e.touches[0].clientY, d: 0 };
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!pull) return;
    pull.d = Math.max(0, e.touches[0].clientY - pull.y);
    if (window.scrollY > 0) { pull = null; ptr.style.transform = ''; return; }
    ptr.style.transform = `translate(-50%, ${Math.min(pull.d, 110) * 0.6}px)`;
    ptr.textContent = pull.d > 80 ? 'Release to refresh' : 'Pull to refresh';
    ptr.classList.toggle('show', pull.d > 15);
  }, { passive: true });
  document.addEventListener('touchend', async () => {
    if (!pull) return;
    const go = pull.d > 80; pull = null;
    if (!go) { ptr.classList.remove('show'); ptr.style.transform = ''; return; }
    ptr.textContent = 'Refreshing…';
    try { weatherAt = 0; await refresh(); } catch (_) { /* toast shown elsewhere */ }
    ptr.classList.remove('show'); ptr.style.transform = '';
  });
  // iPhone keeps Life running in the background, so reopening it doesn't reload the page.
  // When it comes back, check whether the app's files changed (by their ETag) and reload if so.
  const APP_FILES = ['/app.js', '/style.css', '/tasks.js', '/home.js', '/meds.js', '/rewards.js', '/parse.js', '/theme.js', '/vcard.js'];
  const appVersion = () => Promise.all(APP_FILES.map((u) => fetch(u, { method: 'HEAD', cache: 'no-store', redirect: 'manual' })
    .then((r) => r.headers.get('etag') || '').catch(() => ''))).then((xs) => (xs.every(Boolean) ? xs.join('|') : ''));
  let bootVersion = '', versionAt = 0;
  appVersion().then((v) => { bootVersion = v; versionAt = Date.now(); });
  async function newVersionReady() {
    if (!bootVersion || Date.now() - versionAt < 60000) return false; // at most once a minute
    versionAt = Date.now();
    const v = await appVersion();
    return !!v && v !== bootVersion;
  }
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden || !loaded) return;
    if (!sheet.open && await newVersionReady()) { location.reload(); return; }
    refresh().catch(() => {});
  });

  // The hub never goes to the background: tick the clock each minute and reload data every 5.
  let displayTicks = 0;
  setInterval(() => {
    if (currentView() !== 'display' || sheet.open || !loaded) return;
    if (++displayTicks % 5 === 0) refresh().catch(() => {}); else render();
  }, 60000);

  render();
  refresh().then(loadPushState).catch((err) => { if (!needLogin) toast(err.message); });
  if (pushSupported()) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.open) location.href = e.data.open; });
  }
})();
