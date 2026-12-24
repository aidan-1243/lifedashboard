// Run: npm test
// Checks the day/time keys check-offs are saved under: the source of this month's "logged on the wrong day" bugs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occurrencesOn, occKey, isDueOn, streak, todoOcc, parseChecklist, checklistText } from '../public/tasks.js';
import { slotsOn } from '../public/meds.js';
import { openCredits } from '../public/rewards.js';

const timedHabit = { id: 1, kind: 'habit', date: '2026-11-01', time: '20:00', repeat: 'daily' };
const untimedHabit = { id: 2, kind: 'habit', date: '2026-11-01', time: null, repeat: 'daily' };
const done = (task_id, occ, status = 'done') => ({ task_id, occ, status });

test('a timed habit is keyed by date and time; an untimed one by date only', () => {
  assert.deepEqual(occurrencesOn(timedHabit, '2026-11-25'), ['20:00']);
  assert.equal(occKey('2026-11-25', '20:00'), '2026-11-25 20:00');
  assert.deepEqual(occurrencesOn(untimedHabit, '2026-11-25'), ['']);
  assert.equal(occKey('2026-11-25', ''), '2026-11-25');
});

test('a skip saved under the bare date does not count for a timed habit', () => {
  const logs = [done(1, '2026-11-25', 'skipped')];
  const key = occKey('2026-11-25', occurrencesOn(timedHabit, '2026-11-25')[0]);
  assert.equal(logs.some((l) => l.occ === key), false);
});

test('nothing is due before the start date', () => {
  assert.equal(isDueOn(timedHabit, '2026-10-31'), false);
  assert.equal(isDueOn(timedHabit, '2026-11-01'), true);
});

test('weekly repeats only on the start weekday', () => {
  const weekly = { id: 3, date: '2026-11-02', repeat: 'weekly' }; // a Monday
  assert.equal(isDueOn(weekly, '2026-11-09'), true);
  assert.equal(isDueOn(weekly, '2026-11-10'), false);
});

test('streak: yesterday logged late still counts, today open does not break it', () => {
  const logs = [done(1, '2026-11-23 20:00'), done(1, '2026-11-24 20:00'), done(1, '2026-11-25 20:00')];
  assert.equal(streak(timedHabit, logs, '2026-11-26').current, 3);
});

test('streak: a skip or a missed day ends it', () => {
  const logs = [done(1, '2026-11-23 20:00'), done(1, '2026-11-24 20:00', 'skipped'), done(1, '2026-11-25 20:00')];
  assert.equal(streak(timedHabit, logs, '2026-11-26').current, 1);
  assert.equal(streak(timedHabit, [done(1, '2026-11-23 20:00')], '2026-11-26').current, 0);
});

test('one-off task: late after its date until done', () => {
  const t = { id: 4, kind: 'task', date: '2026-11-20', time: null, repeat: 'never' };
  assert.equal(todoOcc(t, [], '2026-11-26').late, true);
  assert.equal(todoOcc(t, [done(4, '2026-11-20')], '2026-11-26').late, false);
});

test('repeating task: the open occurrence is the latest one after the last log', () => {
  const t = { id: 5, kind: 'task', date: '2026-11-01', time: null, repeat: 'daily' };
  const o = todoOcc(t, [done(5, '2026-11-24')], '2026-11-26');
  assert.equal(o.key, '2026-11-26');
  assert.equal(o.late, false);
});

test('a repeating task finished early stays finished, and one years apart still has a next time', () => {
  const weekly = { id: 6, kind: 'task', date: '2026-11-30', time: null, repeat: 'weekly' }; // Mondays
  assert.equal(todoOcc(weekly, [done(6, '2026-12-28')], '2026-12-22').key, '2027-01-04');
  const rare = { id: 7, kind: 'task', date: '2026-12-22', time: null, repeat: 'custom', custom: { freq: 'monthly', interval_n: 24, month_days: '22' } };
  assert.equal(todoOcc(rare, [done(7, '2026-12-22')], '2026-12-22').key, '2028-12-22');
});

test('adding a time after finishing today does not bring today back', () => {
  const t = { id: 8, kind: 'task', date: '2026-12-22', time: '20:00', repeat: 'weekly' };
  assert.equal(todoOcc(t, [done(8, '2026-12-22')], '2026-12-22').key, '2026-12-29 20:00');
});

test('a one-time medication is due on its day only', () => {
  const med = { once: 1, start_date: '2026-12-22', times: '08:00' };
  assert.deepEqual(['2026-12-21', '2026-12-22', '2026-12-23'].map((d) => slotsOn(med, d).length), [0, 1, 0]);
});

test('a 4-year credit comes back 4 years after it was used, not in January', () => {
  const card = { id: 'c', owner: 1, name: 'Card', benefits: [{ id: 'b', kind: 'credit', name: 'Global Entry', amount: 120, period: '4yr' }] };
  const left = (today) => openCredits({ cards: [card], logs: [{ id: 'l', card_id: 'c', benefit_id: 'b', year: 2026, period: '2026', kind: 'use', amount: 120, date: '2026-03-10' }], points: {}, config: {}, today }).length;
  assert.deepEqual(['2026-12-31', '2027-01-01', '2030-03-09', '2030-03-10'].map(left), [0, 0, 0, 1]);
});

test('editing a checklist\'s words keeps the ticks of items that stayed the same', () => {
  const list = parseChecklist('Safe:\nPassports\n- Will\n\nShred:\nOld statements');
  assert.deepEqual(list, [{ id: 'c1', text: 'Passports', group: 'Safe' }, { id: 'c2', text: 'Will', group: 'Safe' }, { id: 'c3', text: 'Old statements', group: 'Shred' }]);
  list[0].done = 1; list[2].done = 1;
  assert.equal(checklistText(list), 'Safe:\nPassports\nWill\n\nShred:\nOld statements');
  const edited = parseChecklist('Safe:\nPassports\nWill and power of attorney\n\nShred:\nOld statements\nPaid bills', list);
  assert.deepEqual(edited.map((c) => [c.id, c.text, !!c.done]), [['c1', 'Passports', true], ['c4', 'Will and power of attorney', false], ['c3', 'Old statements', true], ['c5', 'Paid bills', false]]);
});
