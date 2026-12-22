// Run: npm test
// Quick add: what typing (or telling Siri) a line turns into. Times are Chicago's, where the clocks change.
process.env.TZ = 'America/Chicago';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { parseCapture } = await import('../public/parse.js');

const TUE = new Date(2026, 11, 22, 10, 0); // Tuesday, Dec 22 2026, 10am
const pad = (n) => String(n).padStart(2, '0');
const read = (text, now = TUE) => {
  const p = parseCapture(text, [], now), d = p.due;
  return [p.title, d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}` : null, p.rule ? p.rule.repeat : null];
};

// text, title, when (9:00 = no time given), repeat
const CASES = [
  ['Trash every friday', 'Trash', '2026-12-25 09:00', 'weekly'],
  ['Water plants every other friday', 'Water plants', '2026-12-25 09:00', 'biweekly'],
  ['gym every monday and wednesday', 'Gym', '2026-12-23 09:00', 'custom'],
  ['Pay rent every month on the 1st', 'Pay rent', '2027-01-01 09:00', 'monthly'],
  ['furnace filter every 3 months', 'Furnace filter', '2026-12-23 09:00', 'quarterly'],
  ['Take vitamins every day at 9pm', 'Take vitamins', '2026-12-22 21:00', 'daily'],
  ['Dentist Dec 28 2pm', 'Dentist', '2026-12-28 14:00', null],
  ['Dentist 12/28 at 2:30pm', 'Dentist', '2026-12-28 14:30', null],
  ['Call mom tomorrow at 5', 'Call mom', '2026-12-23 17:00', null],
  ['in 2 hours call bob', 'Call bob', '2026-12-22 12:00', null],
  ['at noon call bob', 'Call bob', '2026-12-22 12:00', null],
  ['Pay rent next month', 'Pay rent', '2027-01-01 09:00', null],
  ['Dentist fri 2pm', 'Dentist', '2026-12-25 14:00', null],
  // Words that only look like dates and times stay in the title
  ['buy 1/2 gallon milk', 'Buy 1/2 gallon milk', null, null],
  ['Buy sun screen', 'Buy sun screen', null, null],
  ['Watch Friday Night Lights', 'Watch Friday Night Lights', null, null],
  ['the cat sat on it', 'The cat sat on it', null, null],
  ['Dinner at 5 Guys', 'Dinner at 5 Guys', null, null],
  ['Book 2/29 flight', 'Book 2/29 flight', null, null],
  ['report due 13/45', 'Report due 13/45', null, null],
];
for (const [text, ...want] of CASES) test(`quick add: ${text}`, () => assert.deepEqual(read(text), want));

test('several weekdays are all kept', () => {
  assert.equal(parseCapture('gym every mon, wed and fri at 6am', [], TUE).rule.custom.weekdays, '1,3,5');
});

test('days are counted right across the weekend the clocks change', () => {
  assert.equal(read('Trash tomorrow', new Date(2027, 10, 7, 8, 0))[1], '2027-11-08 09:00');
  assert.equal(read('Trash monday 5pm', new Date(2027, 10, 6, 8, 0))[1], '2027-11-08 17:00');
  assert.equal(read('Trash in 1 week', new Date(2027, 2, 10, 8, 0))[1], '2027-03-17 09:00');
});
