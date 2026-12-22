// Quick-capture parser (keywords, no AI). Shared by the app (in your browser)
// and the server (for "Hey Siri, add to Life"). It works in "wall-clock" time:
// `now` is the current local time; the server passes a shifted clock.

const AREA_WORDS = {
  hoa: /\b(hoa|board|pool|landscap\w*|dues|bylaws?|association|amenit\w*|clubhouse)\b/i,
  travel: /\b(flights?|hotels?|trip|airbnb|passport|travel|wayfare|vacation|rental car|book(ing)?)\b/i,
  work: /\b(work|client|office|boss|deck|slides|1:1)\b/i,
};
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const plusDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; }; // (adding 24 hours is wrong when the clocks change)

const FULL_DAY = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday';
const ANY_DAY = `${FULL_DAY}|sun|mon|tues?|wed|thu(?:rs?)?|fri|sat`;
const dayNum = (w) => WEEKDAYS.indexOf(w.slice(0, 3).toLowerCase());
const MONTH = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// The next real date with this month and day (null for 13/45, or 2/29 unless a leap year is near)
function nextDay(today, month, day, year = null) {
  for (const y of year ? [year] : [today.getFullYear(), today.getFullYear() + 1]) {
    const d = new Date(y, month - 1, day);
    if (d.getMonth() === month - 1 && d.getDate() === day && (year || d >= today)) return d;
  }
  return null;
}
// "every 2 weeks" and so on, as the task's own repeat setting
const RULES = { day: { 1: 'daily' }, week: { 1: 'weekly', 2: 'biweekly' }, month: { 1: 'monthly', 3: 'quarterly', 6: 'semiannual', 12: 'yearly' } };
function repeatRule(n, unit) {
  if (unit === 'year') { n *= 12; unit = 'month'; }
  return RULES[unit][n] ? { repeat: RULES[unit][n] } : { repeat: 'custom', custom: { freq: { day: 'daily', week: 'weekly', month: 'monthly' }[unit], interval_n: n } };
}

// Dictation keeps filler words ("um, call mom uh tomorrow"). Drop them, plus the
// stray commas and periods dictation puts around them.
export function cleanDictation(raw) {
  return String(raw)
    .replace(/(^|[\s,.;])(u+m+|u+h+m*|e+r+m+|h+m+|a+h+|o+h+|you know|i mean)(?=[\s,.;!?]|$)[,.;]?/gi, '$1')
    .replace(/\s+([,.;!?])/g, '$1')
    .replace(/([,.;])\1+/g, '$1')
    .replace(/^[\s,.;]+|[\s,;]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\.$/, '')
    .trim();
}

export function parseCapture(raw, people = [], now = new Date()) {
  raw = cleanDictation(raw);
  let text = ' ' + raw.trim() + ' ';
  // repeat: about how many days apart; rule: the exact repeat setting; repeatLabel: how to say it
  const out = { area: null, due: null, nag: null, person: null, kind: 'task', repeat: null, rule: null, repeatLabel: null };
  const strip = (re) => { text = text.replace(re, ' '); };
  let m;
  // Look for a pattern; if it's there, take it out of the title
  const take = (re, ok = () => true) => {
    m = re.exec(text);
    if (!m || !ok(m)) return false;
    text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
    return true;
  };

  // How to remind
  if (/\b(keep (bugging|reminding|nagging) me|nag me|until (it'?s )?done|hourly)\b/i.test(text)) { out.nag = 'hourly'; strip(/,?\s*\b(keep (bugging|reminding|nagging) me|nag me|until (it'?s )?done|hourly)\b/gi); }
  const every15 = /\bevery 15( min(ute)?s?)?\b(?!\s*(day|week|month|year))/i;
  if (every15.test(text)) { out.nag = '15m'; strip(every15); }
  const dailyNag = /,?\s*\b(remind me (daily|every day)|nag me daily|daily reminders?)\b/i;
  if (dailyNag.test(text)) { out.nag = 'daily'; strip(dailyNag); }

  // Repeats: "every friday", "every mon and wed", "every other week", "every 3 days", "monthly", "every morning"
  let days = null; // the weekdays it repeats on
  const setRepeat = (n, unit, label) => { out.repeat = n * { day: 1, week: 7, month: 30, year: 365 }[unit]; out.rule = repeatRule(n, unit); out.repeatLabel = label || (n === 1 ? `every ${unit}` : `every ${n} ${unit}s`); };
  if (take(new RegExp(`\\bevery (other )?((?:${ANY_DAY})(?:(?:\\s*,\\s*and\\s+|\\s*,\\s*|\\s+and\\s+|\\s*&\\s*|\\s+)(?:${ANY_DAY}))*)\\b`, 'i'))) {
    days = [...new Set(m[2].match(new RegExp(`\\b(?:${ANY_DAY})\\b`, 'gi')).map(dayNum))].sort();
    const n = m[1] ? 2 : 1;
    setRepeat(n, 'week', `every ${n === 2 ? 'other ' : ''}${days.map((d) => WEEKDAYS[d][0].toUpperCase() + WEEKDAYS[d].slice(1)).join(' & ')}`);
  } else if (take(/\bevery weekday\b/i)) { days = [1, 2, 3, 4, 5]; setRepeat(1, 'week', 'every weekday'); }
  else if (take(/\bevery (other|\d{1,3}) (day|week|month|year)s?\b/i, (x) => x[1] !== '0')) { const n = /other/i.test(m[1]) ? 2 : +m[1]; setRepeat(n, m[2].toLowerCase()); }
  else if (take(/\b(every ?day|daily|every morning|every night|every evening)\b/i)) setRepeat(1, 'day');
  else if (take(/\b(every week|weekly)\b/i)) setRepeat(1, 'week');
  else if (take(/\b(every month|monthly)\b/i)) setRepeat(1, 'month');
  else if (take(/\b(every year|yearly|annually)\b/i)) setRepeat(1, 'year');
  if (days && days.length > 1) out.rule = { repeat: 'custom', custom: { freq: 'weekly', interval_n: out.repeat / 7, weekdays: days.join(',') } };

  // When
  const today = startOfDay(now);
  let date = null, exact = false; // exact: "in 2 hours" gives the time as well
  const onWeekday = (d) => plusDays(today, (d - today.getDay() + 7) % 7 || 7);
  // A weekday in the middle of a title is often not a date: "sun screen", "Friday Night Lights", "the cat sat on it"
  const isDate = (x) => {
    const before = text.slice(0, x.index).trim(), after = text.slice(x.index + x[0].length).trim();
    if (x[1]) return true;
    if (/\b(the|a|an|my|black|good|cyber|ash|fat)$/i.test(before)) return false;
    const goesOn = !(!after || /^([\d,.;:!?&-]|(at|about|for|with|to|by|before|after|and|or|from|until|till|noon|morning|afternoon|evening|night)\b)/i.test(after));
    if (new RegExp(`^(${FULL_DAY})$`, 'i').test(x[2])) return !/^(morning|afternoon|evening|night)\s+(?!at\b|for\b|with\b)[a-z]/i.test(after);
    return !goesOn;
  };
  const tonight = /\b(tonight|evening|night)\b/i.test(raw), morning = /\bmorning\b/i.test(raw);
  if (take(/\b(today|tonight)\b/i)) date = new Date(today);
  else if (take(/\b(tomorrow|tmrw|tmr)\b/i)) date = plusDays(today, 1);
  else if (take(/\bin (an?|\d{1,3}) (minute|min|hour|hr)s?\b/i)) { date = new Date(+now + (/^a/i.test(m[1]) ? 1 : +m[1]) * (/^h/i.test(m[2]) ? 60 : 1) * 60000); date.setSeconds(0, 0); exact = true; }
  else if (take(/\bin (an?|\d{1,3}) (day|week|month|year)s?\b/i)) {
    const n = /^a/i.test(m[1]) ? 1 : +m[1], unit = m[2].toLowerCase();
    if (unit === 'day' || unit === 'week') date = plusDays(today, n * (unit === 'week' ? 7 : 1));
    else { const first = new Date(today.getFullYear(), today.getMonth() + n * (unit === 'year' ? 12 : 1), 1); // Jan 31 + 1 month = Feb 28
      date = new Date(first.getFullYear(), first.getMonth(), Math.min(today.getDate(), new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate())); }
  } else if (take(new RegExp(`\\b(?:on |by )?(${MONTH})\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (20\\d\\d))?\\b(?!:)`, 'i'), (x) => nextDay(today, MONTHS.indexOf(x[1].slice(0, 3).toLowerCase()) + 1, +x[2], +x[3] || null))) {
    date = nextDay(today, MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2], +m[3] || null);
  } else if (take(/\b(on |by )?(\d{1,2})\/(\d{1,2})(?:\/(?:20)?(\d\d))?\b/i, (x) => nextDay(today, +x[2], +x[3], x[4] ? 2000 + +x[4] : null)
    // "1/2 gallon", "3/4 inch" are amounts, not dates
    && (x[1] || x[4] || ![2, 3, 4, 8].includes(+x[3]) || +x[2] >= +x[3] || !/^\s+(?!at\b|with\b|for\b|by\b|from\b|and\b|to\b|noon\b)[a-z]/i.test(text.slice(x.index + x[0].length))))) {
    date = nextDay(today, +m[2], +m[3], m[4] ? 2000 + +m[4] : null);
  } else if (take(new RegExp(`\\b(on |by |next |this )?(${ANY_DAY})\\b`, 'i'), isDate)) date = onWeekday(dayNum(m[2]));
  else if (take(/\b(?:on|by) the (\d{1,2})(?:st|nd|rd|th)\b/i, (x) => +x[1] >= 1 && +x[1] <= 31)) {
    for (let i = 0; !date; i++) { const d = new Date(today.getFullYear(), today.getMonth() + i, +m[1]); if (d.getDate() === +m[1] && d >= today) date = d; }
  } else if (take(/\bnext week\b/i)) date = onWeekday(1);
  else if (take(/\bnext month\b/i)) date = new Date(today.getFullYear(), today.getMonth() + 1, 1);

  // Time: "2pm", "2:30 pm", "7p", "at 17:00", "at noon", "at 5" (1 to 7 means afternoon, 8 to 11 morning)
  let time = null;
  const okHour = (x) => +x[1] >= 1 && +x[1] <= 12;
  const guess = (h) => (h > 12 || h === 0 ? h : h === 12 ? 12 : tonight ? h + 12 : morning ? h : h <= 7 ? h + 12 : h);
  if (exact) { /* already has its time */ }
  else if (take(/\b(?:at )?(\d{1,2})(?::([0-5]\d))?(?:\s*([ap])\.?m\b\.?|([ap])\b)/i, okHour)) time = [+m[1] % 12 + (/p/i.test(m[3] || m[4]) ? 12 : 0), +(m[2] || 0)];
  else if (take(/\bat ([01]?\d|2[0-3]):([0-5]\d)\b/i) || take(/\b([01]?\d|2[0-3]):([0-5]\d)(?=\s*$)/i)) time = [guess(+m[1]), +m[2]];
  else if (take(/\bat noon\b/i) || (date && take(/\bnoon\b/i))) time = [12, 0];
  else if (take(/\bat (\d{1,2})(?: o'?clock)?(?=\s*($|[,.;!?]|(for|with|to|and|then|about|this|until|till)\b))/i, okHour)) time = [guess(+m[1]), 0];
  if (days && !date) { // the first of its days that's still ahead
    for (let i = 0; !date; i++) { const d = plusDays(today, i); d.setHours(...(time || [9, 0]), 0, 0); if (days.includes(d.getDay()) && d >= now) date = d; }
  } else if (time) {
    date = date || new Date(today);
    date.setHours(...time, 0, 0);
    if (date < now && +startOfDay(date) === +today && !/\b(today|tonight)\b/i.test(raw)) date = plusDays(date, 1);
  } else if (date && !exact) date.setHours(9, 0, 0, 0);
  if (!date && out.repeat) { date = new Date(today); date.setHours(9, 0, 0, 0); if (date < now) date = plusDays(date, 1); }
  out.due = date;

  // Who
  const lower = raw.toLowerCase();
  out.person = people.find((p) => p.name && lower.includes(p.name.toLowerCase()))
    || people.find((p) => { const f = (p.name || '').split(' ')[0]; return f.length > 2 && new RegExp(`\\b${f.replace(/[^\w]/g, '')}\\b`, 'i').test(raw); })
    || null;

  // What kind
  for (const [area, re] of Object.entries(AREA_WORDS)) if (re.test(raw)) { out.area = area; break; }
  if (/^\s*(note|idea)s?:/i.test(raw)) { out.kind = 'note'; strip(/^\s*(note|idea)s?:/i); }

  strip(/^\s*(remind me to|remind me|todo:?|to do:?)\s+/i);
  let title = text.replace(/\s+/g, ' ').replace(/\s+([,.!?])/g, '$1').replace(/[,\s]+$/, '').trim();
  title = title.charAt(0).toUpperCase() + title.slice(1);
  out.title = title || raw.trim();
  // Repeating things (like medicine) nag hourly until done unless told otherwise.
  if (!out.nag) out.nag = out.repeat ? 'hourly' : out.due ? 'once' : 'none';
  return out;
}
