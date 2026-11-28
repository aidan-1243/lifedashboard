// Run: npm test
// Checks the day/time keys check-offs are saved under: the source of this month's "logged on the wrong day" bugs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occurrencesOn, occKey, isDueOn, streak, todoOcc } from '../public/tasks.js';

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
