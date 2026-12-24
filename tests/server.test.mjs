// Run: npm test
// The server itself, against a throwaway database: things that once changed or lost data.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers.mjs';
import worker from '../src/worker.js';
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

// ---------- reminders and check-offs (found by the December 2026 review) ----------
const logged = (app, id) => app.db.prepare('SELECT occ FROM task_log WHERE task_id = ? ORDER BY occ').all(id).map((r) => r.occ);
const archived = (app, ref) => app.db.prepare('SELECT archived FROM tasks WHERE legacy_ref = ?').get(ref)?.archived;
// Run the 15-minute job from one time to another; returns the reminder keys it sent
async function run(app, from, to) {
  const sent = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 15 * 60000) { mock.timers.setTime(t); sent.push(...((await app.cron()).body.sent || [])); }
  return sent;
}

test('a double tap on Done finishes one occurrence, and Undo removes exactly the one it was for', async () => {
  const app = makeApp();
  const id = await newTask(app, { title: 'Dishes', date: '2026-12-20', repeat: 'daily' });
  const tap = (occ) => app.call('POST', `/api/items/${id}/done`, { occ });
  assert.equal((await tap('2026-12-22')).body.occ, '2026-12-22');
  assert.equal((await tap('2026-12-22')).body.already, true);
  assert.deepEqual(logged(app, id), ['2026-12-22']);
  at('2026-12-23T16:00:00Z');
  await tap('2026-12-23');
  await app.call('PATCH', `/api/items/${id}`, { status: 'open', occ: '2026-12-22' });
  assert.deepEqual(logged(app, id), ['2026-12-23']);
});

test('"Remind me later" alerts again at the time you picked, once', async () => {
  const app = await appWithPhone();
  const id = await newTask(app, { title: 'Call plumber', date: '2026-12-22', time: '10:00' });
  const mine = (list) => list.filter((k) => k.startsWith(`todo:${id}:`)).length;
  assert.equal(mine((await app.cron()).body.sent), 1);
  await app.call('POST', `/api/items/${id}/snooze`, { minutes: 60 });
  assert.equal(mine(await run(app, '2026-12-22T16:15:00Z', '2026-12-22T16:45:00Z')), 0);
  assert.equal(mine(await run(app, '2026-12-22T17:00:00Z', '2026-12-22T20:00:00Z')), 1);
});

test('a quick-added task that gets a date later reminds you', async () => {
  const app = await appWithPhone();
  const id = (await app.call('POST', '/api/items', { title: 'Call plumber', nag: 'none' })).body.id;
  await app.call('PATCH', `/api/tasks/${id}`, { details: app.task(id).details, date: '2026-12-22', time: '09:30' });
  assert.ok((await app.cron()).body.sent.some((k) => k.startsWith(`todo:${id}:`)));
});

test('a reminder for the other person makes the task visible to them', async () => {
  const app = makeApp();
  app.db.exec("INSERT OR IGNORE INTO users (id, name) VALUES (2, 'Sam')");
  const id = await newTask(app, { title: 'Walk dog', remind_to: 2, shared: 0 });
  assert.ok((await app.call('GET', '/api/state', undefined, 2)).body.tasks.some((t) => t.id === id));
});

test('an evening dose is announced in quiet hours even if the morning one was never logged', async () => {
  const app = await appWithPhone();
  const id = await newTask(app, { kind: 'med', title: 'Pill', date: '2026-12-22', repeat: 'custom', custom: { freq: 'daily', times: '08:00,22:30' }, nag: 1, nag_mode: 'hourly' });
  await run(app, '2026-12-22T16:00:00Z', '2026-12-23T04:15:00Z'); // up to 10:15pm
  assert.ok((await run(app, '2026-12-23T04:30:00Z', '2026-12-23T04:30:00Z')).includes(`task:${id}:1:hourly`));
});

test('the backup reminder stays away for a month once checked off or deleted', async () => {
  for (const how of ['done', 'delete']) {
    at('2026-12-22T16:00:00Z');
    const app = makeApp(); await app.cron();
    const id = app.db.prepare("SELECT id FROM tasks WHERE legacy_ref = 'x:backup:1'").get().id;
    await (how === 'done' ? app.call('POST', `/api/items/${id}/done`, {}) : app.call('DELETE', `/api/tasks/${id}`));
    const open = () => !app.task(id).archived && !logged(app, id).length;
    for (const [day, want] of [['2026-12-22T16:15:00Z', false], ['2027-01-15T16:00:00Z', false], ['2027-01-25T16:00:00Z', true]]) { at(day); await app.cron(); assert.equal(open(), want, `${how} ${day}`); }
  }
});

test('rewards tasks go away when their reason does, and come back only if it does', async () => {
  const app = makeApp();
  const cert = (used) => [{ id: 'k1', benId: 'n', expires: '2027-01-10', used }];
  app.db.prepare("INSERT INTO rw_cards (id, owner, data, updated_at) VALUES ('c1', 1, ?, 'x')").run(JSON.stringify({ name: 'Gold', fee: 250, renews: '2027-01-15', benefits: [{ id: 'n', kind: 'cert', name: 'Free night', period: 'annual' }], certs: cert(false) }));
  const now = async () => { await app.cron(); return [archived(app, 'x:rwcert:c1:k1'), archived(app, 'x:rwfee:c1:2027-01-15')]; };
  assert.deepEqual(await now(), [0, 0]);
  await app.call('PATCH', '/api/rewards/cards/c1', { certs: cert(true), renews: '2027-06-15' });
  assert.deepEqual(await now(), [1, 1]);
  await app.call('PATCH', '/api/rewards/cards/c1', { certs: cert(false) });
  assert.deepEqual(await now(), [0, 1]);
  await app.call('DELETE', '/api/rewards/cards/c1');
  assert.deepEqual(await now(), [1, 1]);
});

test('a Wayfare sync changes only what changed there', async () => {
  const app = makeApp();
  const sync = (x) => app.call('POST', '/api/sync/items', { source: 'wayfare', items: [{ external_id: 't:1', title: 'Book hotel', due_at: '2026-12-22T15:00:00.000Z', ...x }] });
  await sync();
  const id = app.db.prepare("SELECT id FROM tasks WHERE legacy_ref = 'x:wayfare:t:1'").get().id;
  await app.call('PATCH', `/api/items/${id}`, { title: 'Book hotel in Kyoto' });
  await app.call('POST', `/api/items/${id}/done`, {});
  await sync();
  assert.deepEqual([app.task(id).title, logged(app, id)], ['Book hotel in Kyoto', ['2026-12-22']]);
  await sync({ due_at: '2026-12-28T15:00:00.000Z' });
  assert.deepEqual([app.task(id).title, app.task(id).date], ['Book hotel in Kyoto', '2026-12-28']);
  await app.call('DELETE', `/api/tasks/${id}`);
  await sync({ title: 'Book a hotel' });
  assert.equal(app.task(id).archived, 1);
});

test('TV news waits for quiet hours to end and is retried', async () => {
  const app = await appWithPhone();
  const id = app.db.prepare("INSERT INTO tasks (user_id, shared, kind, title, details, remind_to, created_at) VALUES (1, 1, 'show', 'Severance', ?, 0, '2026-01-01') RETURNING id").get(JSON.stringify({ tvmaze: 1, remind: 'episode', status: 'Running', checked_at: '2026-12-01T00:00:00Z' })).id;
  shows = () => ({ ok: true, json: async () => ({ status: 'Running', _embedded: { nextepisode: { airdate: '2027-02-01', season: 3, number: 1 } } }) });
  const news = (list) => list.filter((k) => k.startsWith(`shownews:${id}:`)).length;
  assert.equal(news(await run(app, '2026-12-23T05:00:00Z', '2026-12-23T12:45:00Z')), 0); // 11pm to 6:45am
  pushOk = false; assert.equal(news(await run(app, '2026-12-23T13:00:00Z', '2026-12-23T13:00:00Z')), 0);
  pushOk = true; assert.equal(news(await run(app, '2026-12-23T13:15:00Z', '2026-12-23T15:00:00Z')), 1);
});

test('Siri gets the hour right across a clock change', async () => {
  const app = makeApp();
  at('2027-03-10T16:00:00Z');
  await app.call('POST', '/api/items', { title: 'x' });
  const r = await app.raw('POST', '/api/capture', 'Dentist monday at 2pm');
  assert.match(r, /Monday 2:00 PM/);
  assert.deepEqual({ ...app.db.prepare("SELECT date, time FROM tasks WHERE title = 'Dentist'").get() }, { date: '2027-03-15', time: '14:00' });
});

test('an old finished task stays finished, and editing a document leaves its finished renewal alone', async () => {
  const app = makeApp();
  const id = await newTask(app, { title: 'Old', date: '2024-01-05' });
  app.db.prepare("INSERT INTO task_log (task_id, occ, status, at) VALUES (?, '2024-01-05', 'done', '2024-01-05T16:00:00Z')").run(id);
  assert.ok((await app.call('GET', '/api/state')).body.task_log.some((l) => l.task_id === id));
  const doc = { name: 'Passport', expires_on: '2027-06-30', remind_months: 9 };
  const d = (await app.call('POST', '/api/documents', doc)).body;
  const renewal = app.db.prepare('SELECT id FROM tasks WHERE legacy_ref = ?').get(`x:doc:${d.id}`).id;
  await app.call('POST', `/api/items/${renewal}/done`, {});
  await app.call('PATCH', `/api/documents/${d.id}`, { ...doc, notes: 'in the safe' });
  assert.equal(logged(app, renewal).length, 1);
  await app.call('PATCH', `/api/documents/${d.id}`, { ...doc, expires_on: '2037-06-30' });
  assert.equal(logged(app, renewal).length, 0);
});

test('unreadable or blank input is refused, not saved', async () => {
  const app = makeApp();
  const id = await newTask(app, { title: 'Keep me' });
  await app.call('PATCH', `/api/tasks/${id}`, { title: '  ' });
  assert.equal(app.task(id).title, 'Keep me');
  for (const bad of [null, 5]) assert.equal((await app.call('PATCH', '/api/settings', bad)).status, 400);
  await app.call('POST', '/api/people', { name: 'Q', checkin_days: 'abc' });
  assert.equal(app.db.prepare("SELECT checkin_days FROM people WHERE name = 'Q'").get().checkin_days, null);
});

test('deleting a person takes their gift ideas and dates with them', async () => {
  const app = makeApp();
  const p = (await app.call('POST', '/api/people', { name: 'Jo' })).body.id;
  await app.call('POST', '/api/gifts', { person_id: p, idea: 'Scarf' });
  await app.call('POST', '/api/person-dates', { person_id: p, label: 'Anniversary', date: '2020-05-01' });
  await app.call('DELETE', `/api/people/${p}`);
  assert.equal(app.db.prepare('SELECT (SELECT COUNT(*) FROM gifts) + (SELECT COUNT(*) FROM person_dates) AS n').get().n, 0);
});

test('reminders say how late something is the same way the app does', async () => {
  const app = await appWithPhone();
  await newTask(app, { title: 'No time', date: '2026-12-22', nag: 1, nag_mode: 'hourly' });
  await newTask(app, { title: 'At eight', date: '2026-12-22', time: '08:00', nag: 1, nag_mode: 'hourly' });
  await newTask(app, { title: 'Sunday', date: '2026-12-20', nag: 1, nag_mode: 'hourly' });
  await app.call('POST', '/api/home/tasks', { name: 'Filter', freq: 'One-time', months: '2026-12-21', remind: 'daily', remind_to: 1 });
  const said = {}, real = JSON.stringify;
  mock.method(JSON, 'stringify', (v, ...a) => { if (v && v.title && (v.body || v.message)) said[v.title] = v.body || v.message; return real(v, ...a); });
  await app.cron();
  assert.match(said['No time'], /due today/);
  assert.match(said['At eight'], /2 hours late/);
  assert.match(said.Sunday, /2 days late/);
  assert.match(said.Filter, /1 day late/);
});

test('opening the app takes one trip to the database, and says which release is online', async () => {
  const app = makeApp({ CF_VERSION_METADATA: { id: 'release-1' } });
  await newTask(app, { title: 'Trash', date: '2026-12-22' });
  const { batch, prepare } = app.env.DB;
  let trips = 0;
  app.env.DB.batch = (list) => { trips++; return batch(list); };
  app.env.DB.prepare = (sql) => { const wrap = (st) => ({ ...st, bind: (...a) => wrap(st.bind(...a)), all: () => { trips++; return st.all(); }, first: () => { trips++; return st.first(); } }); return wrap(prepare(sql)); };
  const { body } = await app.call('GET', '/api/state');
  assert.equal(trips, 2, 'one to see who is asking, one for everything else');
  assert.equal(body.version, 'release-1');
  assert.equal(body.tasks[0].title, 'Trash');
  assert.equal(body.me.name, 'Aidan');
});

test('without the Cloudflare sign-in, only the test copy on this computer opens', async () => {
  const get = async (env, url, headers = {}) => (await worker.fetch(new Request(url, { headers }), { ...makeApp().env, ...env, ASSETS: { fetch: () => new Response('page') } }, { waitUntil() {} })).status;
  assert.equal(await get({}, 'http://localhost/api/state'), 200);
  assert.equal(await get({}, 'https://life.example/api/state'), 403, 'LOCAL_DEV only counts on this computer');
  assert.equal(await get({ LOCAL_DEV: '' }, 'http://localhost/api/state'), 403);
  assert.equal(await get({ LOCAL_DEV: '', APP_TOKEN: 'x' }, 'http://localhost/api/state', { authorization: 'Bearer x' }), 403, 'the old password opens nothing');
  assert.equal(await get({ ACCESS_AUD: 'aud', ACCESS_TEAM_DOMAIN: 'team.example' }, 'http://localhost/api/state'), 403, 'online settings always need the gate');
  assert.equal(await get({ ACCESS_AUD: 'aud', ACCESS_TEAM_DOMAIN: 'team.example' }, 'https://life.example/'), 403, 'pages too');
});

test('a checklist tick saves only that item, so two people ticking at once keep both ticks', async () => {
  const app = makeApp();
  app.db.exec("INSERT OR IGNORE INTO users (id, name) VALUES (2, 'Sam')");
  const id = await newTask(app, { title: 'Documents', shared: 1, details: { notes: 'in the safe', checklist: [{ id: 'c1', text: 'Passports' }, { id: 'c2', text: 'Will' }, { id: 'c3', text: 'Cash' }] } });
  assert.equal((await app.call('POST', `/api/tasks/${id}/check`, { item: 'c1', done: 1 })).status, 200);
  assert.equal((await app.call('POST', `/api/tasks/${id}/check`, { item: 'c3', done: 1 }, 2)).status, 200);
  assert.deepEqual(app.task(id).details, { notes: 'in the safe', checklist: [{ id: 'c1', text: 'Passports', done: 1 }, { id: 'c2', text: 'Will' }, { id: 'c3', text: 'Cash', done: 1 }] });
  await app.call('POST', `/api/tasks/${id}/check`, { item: 'c1', done: 0 });
  assert.equal(app.task(id).details.checklist[0].done, undefined);
  assert.equal((await app.call('POST', `/api/tasks/${id}/check`, { item: 'c9', done: 1 })).status, 404);
  const other = await newTask(app, { title: 'Not shared', details: { checklist: [{ id: 'c1', text: 'x' }] } });
  assert.equal((await app.call('POST', `/api/tasks/${other}/check`, { item: 'c1', done: 1 }, 2)).status, 404);
});
