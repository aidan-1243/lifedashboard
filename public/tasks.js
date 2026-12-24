// One task model (see docs/tasks-design.md), shared by the app and the server.
//
// task: { id, kind, title, details, date 'YYYY-MM-DD', time 'HH:MM'|null,
//         repeat: never|daily|weekly|biweekly|monthly|quarterly|semiannual|yearly|custom,
//         custom: { freq: daily|weekly|monthly, interval_n, weekdays '1,4', month_days '1,15',
//                   times 'HH:MM,HH:MM', dose_times {key: 'HH:MM'} },
//         nag, nag_mode: hourly|daily|weekly, nag_time 'HH:MM', nag_dow 0-6, remind_to, snooze_until }
// log:  { task_id, occ, status: done|partial|skipped, amount, at }
//   occ = "YYYY-MM-DD" (date-only) or "YYYY-MM-DD HH:MM" (timed occurrence)
//
// Repeats are turned into the medication schedule model (public/meds.js) so there is one engine.

import { slotsOn, fmtSlot, WEEKDAY_NAMES } from './meds.js';

export const REPEATS = [['never', 'Never'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['biweekly', 'Biweekly'], ['monthly', 'Monthly'],
  ['quarterly', 'Quarterly'], ['semiannual', 'Semi-annually'], ['yearly', 'Yearly'], ['custom', 'Custom']];
const DAY = 86400000;
const toUTC = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const ymdUTC = (t) => new Date(t).toISOString().slice(0, 10);
export const addDays = (s, n) => ymdUTC(toUTC(s) + n * DAY);

// The task's schedule in the medication model
export function asSchedule(t) {
  const start = t.date || (t.created_at || '').slice(0, 10);
  const d = start ? new Date(toUTC(start)) : null;
  const base = { start_date: start, times: t.time || '', interval_n: 1, freq: 'daily' };
  switch (t.repeat) {
    case 'daily': return base;
    case 'weekly': return { ...base, freq: 'weekly', weekdays: String(d.getUTCDay()) };
    case 'biweekly': return { ...base, freq: 'weekly', interval_n: 2, weekdays: String(d.getUTCDay()) };
    case 'monthly': return { ...base, freq: 'monthly', month_days: String(d.getUTCDate()) };
    case 'quarterly': return { ...base, freq: 'monthly', interval_n: 3, month_days: String(d.getUTCDate()) };
    case 'semiannual': return { ...base, freq: 'monthly', interval_n: 6, month_days: String(d.getUTCDate()) };
    case 'yearly': return { ...base, freq: 'monthly', interval_n: 12, month_days: String(d.getUTCDate()) };
    case 'custom': {
      const c = t.custom || {};
      return { ...base, freq: c.freq || 'daily', interval_n: c.interval_n || 1, weekdays: c.weekdays || null, month_days: c.month_days || null,
        times: c.times || t.time || '', dose_times: c.dose_times ? JSON.stringify(c.dose_times) : null };
    }
    default: return null; // never: a single date
  }
}

// Occurrences on a date: [] (none), [''] (date-only) or ['08:00', ...] (timed)
export function occurrencesOn(t, date) {
  if (!t.date) return [];
  if (!t.repeat || t.repeat === 'never') return t.date === date ? [t.time || ''] : [];
  const sch = asSchedule(t);
  const timed = !!(sch.times || sch.dose_times);
  if (!timed) return slotsOn({ ...sch, times: '00:00' }, date).length ? [''] : [];
  return slotsOn(sch, date);
}
export const occKey = (date, time) => (time ? `${date} ${time}` : date);
export const isDueOn = (t, date) => occurrencesOn(t, date).length > 0;

// Next occurrence date on or after `from`
const FAR = 366 * 12; // how many days to search: "every 24 months" can be years away
export function nextDate(t, from) {
  if (!t.date) return null;
  if (t.date > from) from = t.date;
  for (let i = 0; i < FAR; i++) { const d = addDays(from, i); if (isDueOn(t, d)) return d; }
  return null;
}

// Streak: consecutive past occurrences completed with the main button (done / partial).
// Today's occurrences only count once done; an undone one today doesn't break the streak yet.
export function streak(t, logs, today) {
  const byOcc = new Map(logs.filter((l) => l.task_id === t.id).map((l) => [l.occ, l.status]));
  const counts = (s) => s === 'done' || s === 'partial';
  let n = 0, best = 0, run = 0;
  // Walk back up to ~2 years of occurrences
  const occs = [];
  for (let i = 0; i < 740; i++) {
    const d = addDays(today, -i);
    if (t.date && d < t.date) break;
    const list = occurrencesOn(t, d);
    for (let k = list.length - 1; k >= 0; k--) occs.push({ d, key: occKey(d, list[k]) });
  }
  let current = true;
  for (const o of occs) {
    const st = byOcc.get(o.key);
    if (counts(st)) { run++; if (current) n++; }
    else {
      if (o.d === today && !st) continue; // still open today
      current = false; best = Math.max(best, run); run = 0;
    }
  }
  best = Math.max(best, run, n);
  return { current: n, best };
}

// Recent history for the strip: the last `count` occurrences (oldest first)
export function recent(t, logs, today, count = 14) {
  const byOcc = new Map(logs.filter((l) => l.task_id === t.id).map((l) => [l.occ, l]));
  const out = [];
  for (let i = 0; i < 740 && out.length < count; i++) {
    const d = addDays(today, -i);
    if (t.date && d < t.date) break;
    const list = occurrencesOn(t, d);
    for (let k = list.length - 1; k >= 0 && out.length < count; k--) {
      const key = occKey(d, list[k]); const l = byOcc.get(key);
      out.push({ key, d, time: list[k], status: l ? l.status : d === today ? 'open' : 'missed' });
    }
  }
  return out.reverse();
}

export function describeRepeat(t) {
  const label = (REPEATS.find(([k]) => k === (t.repeat || 'never')) || [])[1] || 'Never';
  if (t.repeat === 'custom') {
    const c = t.custom || {};
    const times = String(c.times || '').split(',').filter(Boolean);
    if (c.freq === 'weekly') return `Custom · ${String(c.weekdays || '').split(',').filter((x) => x !== '').map((d) => WEEKDAY_NAMES[+d]).join(', ')}`;
    if (c.freq === 'monthly') return `Custom · the ${String(c.month_days || '').split(',').join(', ')}`;
    return `Custom · ${c.interval_n > 1 ? `every ${c.interval_n} days` : `${times.length || 1}× a day`}`;
  }
  return label;
}
export const describeNag = (t) => {
  if (!t.nag) return 'Off';
  if (t.nag_mode === 'daily') return `Daily at ${fmtSlot(t.nag_time || '09:00')}`;
  if (t.nag_mode === 'weekly') return `${WEEKDAY_NAMES[t.nag_dow ?? 1]}s at ${fmtSlot(t.nag_time || '09:00')}`;
  return 'Hourly';
};

// Everyday tasks (kind "task"): the occurrence that's due now.
//   One-off with a date: that date (late once it has passed, until done).
//   One-off without a date: open until done; it's logged on the day you finish it.
//   Repeating: the latest occurrence up to today that's after the last one you logged
//   (older missed ones just count as missed), else the next one coming up.
// Moving a repeating task to another day only moves the occurrence that's due: it's kept in
// details.moved = { occ, date, time } and ignored once that occurrence is no longer the open one.
// Returns { date, time, key, log, late, future, undated } or null (nothing left).
export function todoOcc(t, logs, today) {
  const o = scheduledOcc(t, logs, today), mv = t.details && t.details.moved;
  if (!o || o.log || !mv || mv.occ !== o.key) return o;
  return { ...o, date: mv.date, time: mv.time || '', late: mv.date < today, future: mv.date > today };
}
function scheduledOcc(t, logs, today) {
  const mine = logs.filter((l) => l.task_id === t.id).sort((a, z) => a.occ.localeCompare(z.occ));
  const byOcc = new Map(mine.map((l) => [l.occ, l]));
  if (!t.repeat || t.repeat === 'never') {
    if (!t.date) { const l = mine[mine.length - 1] || null; return { date: null, time: '', key: l ? l.occ : today, log: l, late: false, future: false, undated: true }; }
    const key = occKey(t.date, t.time || ''); const log = byOcc.get(key) || null;
    return { date: t.date, time: t.time || '', key, log, late: !log && t.date < today, future: t.date > today };
  }
  if (!t.date) return null;
  const last = mine.length ? mine[mine.length - 1].occ : '';
  // The times on a day that come after the last one you logged. (Once-a-day: anything logged that
  // day counts, so adding or changing the time afterwards doesn't bring it back.)
  const openOn = (d) => { const list = occurrencesOn(t, d); return list.length === 1 && d === last.slice(0, 10) ? [] : list.filter((tm) => occKey(d, tm) > last); };
  // Walk back from today to the last logged occurrence (or the start)
  for (let i = 0; i < FAR; i++) {
    const d = addDays(today, -i);
    if (d < t.date || (last && d < last.slice(0, 10))) break;
    const open = openOn(d);
    if (!open.length) continue;
    if (d === today) {
      // Today's later times aren't due yet: prefer the earliest open one today
      // (past one you've moved to another day)
      const mv = (t.details && t.details.moved) || {};
      const first = open.find((tm) => !(mv.occ === occKey(d, tm) && mv.date > today)) ?? open[0];
      return { date: d, time: first, key: occKey(d, first), log: null, late: false, future: false };
    }
    const time = open[open.length - 1];
    return { date: d, time, key: occKey(d, time), log: null, late: true, future: false };
  }
  // Nothing open up to today: the next one after today that isn't already done (you may have finished it early)
  let from = addDays(today, 1);
  for (const d of [t.date, last.slice(0, 10)]) if (d > from) from = d;
  for (let i = 0; i < FAR; i++) {
    const d = addDays(from, i), open = openOn(d);
    if (open.length) return { date: d, time: open[0], key: occKey(d, open[0]), log: null, late: false, future: true };
  }
  return null;
}

// ---------- checklists on everyday tasks ----------
// details.checklist = [{ id: 'c1', text, group?, done? }]. Typed as text, one item per line; a line ending in a colon
// ("Safe:") starts a group. An item whose words didn't change keeps its id and its tick.
export const CHECKLIST_MAX = 200;
export function parseChecklist(text, old = []) {
  const prev = Array.isArray(old) ? old : [];
  let next = prev.reduce((n, c) => Math.max(n, +String(c.id || '').slice(1) || 0), 0);
  const used = new Set(), out = [];
  let group = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim().replace(/^([-•*]|\[[ xX]?\])\s+/, '').trim().slice(0, 200);
    if (!line) continue;
    if (line.endsWith(':')) { group = line.slice(0, -1).trim().slice(0, 80) || null; continue; }
    const was = prev.find((c) => c.text === line && !used.has(c.id));
    if (was) used.add(was.id);
    out.push({ id: was ? was.id : `c${++next}`, text: line, ...(group ? { group } : {}), ...(was && was.done ? { done: 1 } : {}) });
  }
  return out.slice(0, CHECKLIST_MAX);
}
export function checklistText(list = []) {
  const lines = [];
  let group = null;
  for (const c of list || []) {
    if ((c.group || null) !== group) { group = c.group || null; if (lines.length) lines.push(''); if (group) lines.push(`${group}:`); }
    lines.push(c.text);
  }
  return lines.join('\n');
}
export const checklistCount = (list) => ({ done: (list || []).filter((c) => c.done).length, total: (list || []).length });
