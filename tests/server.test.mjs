// Run: npm test
// The server itself, against a throwaway database: things that once changed or lost data.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers.mjs';
import { todoOcc } from '../public/tasks.js';

const TUESDAY_10AM = Date.parse('2026-12-22T16:00:00Z'); // 10am in Chicago
const at = (iso) => mock.timers.setTime(Date.parse(iso));
let pushes, pushOk, shows;
beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: TUESDAY_10AM });
  mock.method(console, 'error', (...a) => { if (process.env.DEBUG) console.log(...a); });
  pushes = 0; pushOk = true; shows = () => ({ ok: false, status: 500 });
  mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('tvmaze')) return shows(String(url));
    if (String(url).includes('push.example')) { pushes++; return new Response('', { status: pushOk ? 201 : 500 }); }
    throw new Error('no internet in tests');
  });
});
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

// An app with one phone that has notifications on
async function appWithPhone() {
  const b64u = (buf) => Buffer.from(buf).toString('base64url');
  const vapid = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const phone = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const app = makeApp({ VAPID_PRIVATE_JWK: JSON.stringify(await crypto.subtle.exportKey('jwk', vapid.privateKey)), VAPID_PUBLIC: b64u(await crypto.subtle.exportKey('raw', vapid.publicKey)) });
  app.db.prepare("INSERT INTO push_subs (user_id, endpoint, p256dh, auth, device, created_at) VALUES (1, 'https://push.example/1', ?, ?, 'test', '2026-01-01')")
    .run(b64u(await crypto.subtle.exportKey('raw', phone.publicKey)), b64u(crypto.getRandomValues(new Uint8Array(16))));
  return app;
}
const occ = (app, id, today) => todoOcc(app.task(id), app.db.prepare('SELECT * FROM task_log WHERE task_id = ?').all(id), today);
const newTask = async (app, body) => (await app.call('POST', '/api/tasks', { kind: 'task', ...body })).body.id;

test('Done then Undo leaves a repeating task\'s schedule alone', async () => {
  const app = makeApp();
  const id = await newTask(app, { title: 'Trash', date: '2026-11-24', repeat: 'weekly' });
  await app.call('POST', `/api/items/${id}/done`, {});
  assert.equal(occ(app, id, '2026-12-22').date, '2026-12-29');
  // An Undo saved on a phone by the older version still sends due_at
  await app.call('PATCH', `/api/items/${id}`, { status: 'open', due_at: '2026-12-22T15:00:00.000Z', snooze_until: null });
  assert.equal(app.task(id).date, '2026-11-24');
  assert.equal(occ(app, id, '2026-12-22').date, '2026-12-22');
});

test('Tomorrow moves only the late occurrence of a repeating task, and Undo puts it back', async () => {
  const app = makeApp();
  const id = await newTask(app, { title: 'Monday job', date: '2026-11-30', repeat: 'weekly' });
  assert.equal(occ(app, id, '2026-12-22').late, true);
  await app.call('POST', '/api/wrap/move', { ids: [id], to: '2026-12-23T15:00:00.000Z' });
  assert.equal(app.task(id).date, '2026-11-30');
  const moved = occ(app, id, '2026-12-22');
  assert.deepEqual([moved.date, moved.late, moved.future, moved.key], ['2026-12-23', false, true, '2026-12-21']);
  assert.equal(occ(app, id, '2026-12-24').late, true, 'late again if the new day passes');
  // Finishing it counts for the Monday it belonged to, and Mondays carry on
  await app.call('POST', `/api/items/${id}/done`, {});
  assert.equal(app.db.prepare('SELECT occ FROM task_log WHERE task_id = ?').get(id).occ, '2026-12-21');
  assert.equal(occ(app, id, '2026-12-22').date, '2026-12-28');
  await app.call('PATCH', `/api/items/${id}`, { status: 'open', snooze_until: null });
  assert.equal(occ(app, id, '2026-12-22').date, '2026-12-23');
  await app.call('PATCH', `/api/items/${id}`, { moved: null, snooze_until: null });
  assert.equal(occ(app, id, '2026-12-22').date, '2026-12-21');
});

test('moving one of today\'s times keeps the later ones today', () => {
  const t = { id: 1, date: '2026-12-01', repeat: 'custom', custom: { freq: 'daily', times: '08:00,20:00' }, details: { moved: { occ: '2026-12-22 08:00', date: '2026-12-23', time: '08:00' } } };
  assert.equal(todoOcc(t, [], '2026-12-22').key, '2026-12-22 20:00');
});

test('a moved task reminds you on its new day, not before', async () => {
  const app = await appWithPhone();
  const id = await newTask(app, { title: 'Monday job', date: '2026-11-30', time: '09:30', repeat: 'weekly' });
  await app.call('POST', '/api/wrap/move', { ids: [id], to: '2026-12-23T15:30:00.000Z' });
  const sent = async () => { app.db.exec('DELETE FROM task_nags'); return (await app.cron()).body.sent.some((k) => k.startsWith(`todo:${id}:`)); };
  assert.equal(await sent(), false);
  at('2026-12-23T15:45:00Z');
  assert.equal(await sent(), true);
});

test('Tomorrow still changes the date of a one-off task', async () => {
  const app = makeApp();
  const id = await newTask(app, { title: 'Call plumber', date: '2026-12-21' });
  await app.call('POST', '/api/wrap/move', { ids: [id], to: '2026-12-23T15:00:00.000Z' });
  assert.equal(app.task(id).date, '2026-12-23');
  await app.call('PATCH', `/api/items/${id}`, { due_at: '2026-12-21T15:00:00.000Z', snooze_until: null });
  assert.equal(app.task(id).date, '2026-12-21');
});

test('notes on birthday and catch-up tasks survive a logged talk and an edit', async () => {
  const app = makeApp();
  const p = (await app.call('POST', '/api/people', { name: 'Jane Doe', birthday: '1990-01-05', checkin_days: 30 })).body;
  const rows = app.db.prepare("SELECT id, kind FROM tasks WHERE kind IN ('birthday', 'catchup')").all();
  assert.equal(rows.length, 2);
  for (const r of rows) await app.call('PATCH', `/api/tasks/${r.id}`, { details: { ...app.task(r.id).details, notes: 'likes tulips' } });
  await app.call('POST', `/api/people/${p.id}/contact`, { how: 'called' });
  await app.call('PATCH', `/api/people/${p.id}`, { name: 'Janet Doe', checkin_days: null });
  for (const r of rows) { const d = app.task(r.id).details; assert.equal(d.notes, 'likes tulips', r.kind); assert.equal(d.first, 'Janet'); assert.ok(!d.every); }
});

test('an empty calendar sync keeps the events; a real one replaces them', async () => {
  const app = makeApp();
  const count = () => app.db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
  const ev = (title) => ({ title, start: '2026-12-24T16:00:00Z' });
  assert.equal((await app.call('POST', '/api/events/sync', { events: [ev('Dentist'), ev('Lunch')] })).body.ok, true);
  for (const bad of ['', 'garbage', { events: [] }]) { assert.equal((await app.call('POST', '/api/events/sync', bad)).body.ok, false); assert.equal(count(), 2); }
  await app.call('POST', '/api/events/sync', { events: [ev('Dentist')] });
  assert.equal(count(), 1);
});

test('one show failing to update does not stop the others', async () => {
  const app = makeApp();
  const add = (id) => app.db.prepare("INSERT INTO tasks (user_id, shared, kind, title, details, created_at) VALUES (1, 1, 'show', ?, ?, '2026-01-01') RETURNING id").get(`show ${id}`, JSON.stringify({ tvmaze: id })).id;
  const [bad, good] = [add(1), add(2)];
  shows = (url) => (url.includes('/shows/1?') ? { ok: false, status: 404 } : { ok: true, json: async () => ({ status: 'Running' }) });
  await app.cron();
  assert.ok(!app.task(bad).details.checked_at);
  assert.ok(app.task(good).details.checked_at);
});

test('credit, wrap-up and meal alerts that fail are retried, and sent only once', async () => {
  const app = await appWithPhone();
  app.db.prepare("INSERT INTO rw_cards (id, owner, data, updated_at) VALUES ('c1', 1, ?, 'x')")
    .run(JSON.stringify({ name: 'Gold', benefits: [{ id: 'b', kind: 'credit', name: 'Uber', amount: 10, period: 'monthly' }] }));
  const run = async (iso) => { at(iso); return (await app.cron()).body.sent; };
  const cases = [['2026-12-30T16:00:00Z', '2026-12-30T16:15:00Z', 'rw:1:2026-12-30'], // credit ends in 2 days
    ['2026-12-31T03:00:00Z', '2026-12-31T03:15:00Z', 'wrap-up'], // 9pm
    ['2027-01-03T22:00:00Z', '2027-01-03T22:15:00Z', 'meal-nudge']]; // Sunday 4pm
  for (const [first, second, key] of cases) {
    pushOk = false; const before = pushes;
    assert.ok(!(await run(first)).includes(key), `${key} failed`);
    assert.ok(pushes > before, `${key} was tried`);
    pushOk = true;
    assert.ok((await run(second)).includes(key), `${key} retried`);
    assert.ok(!(await run(second)).includes(key), `${key} not repeated`);
  }
});

test('long notes full of quotes are saved whole, and a damaged row cannot stop the app', async () => {
  const app = makeApp();
  const notes = '\n"'.repeat(1000);
  const id = await newTask(app, { title: 'Quotes', details: { notes } });
  assert.equal(app.task(id).details.notes, notes);
  assert.equal((await app.call('POST', '/api/tasks', { title: 'Huge', details: { notes: 'x'.repeat(30000) } })).status, 400);
  for (const kind of ['task', 'home', 'meal', 'show', 'habit', 'credit']) app.db.prepare("INSERT INTO tasks (user_id, shared, kind, title, details, date, nag, created_at) VALUES (1, 1, ?, 'damaged', '{\"notes\":\"cut o', '2026-12-22', 1, '2026-01-01')").run(kind);
  assert.equal((await app.call('GET', '/api/state')).status, 200);
  assert.ok(!(await app.cron()).body.error);
});
