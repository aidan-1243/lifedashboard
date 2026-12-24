// One command before every push: npm run check   (about 15 seconds; needs Google Chrome)
//  1. every .js file really parses   2. npm test   3. every screen and main pop-up opens in headless Chrome
//     against the real server code, an in-memory database and made-up data. Nothing here touches the live app.
import { spawnSync, spawn } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http'; import { tmpdir } from 'node:os'; import { join, extname } from 'node:path';
const root = new URL('../', import.meta.url);
const fail = (msg) => { console.error(`\n✗ ${msg}`); process.exitCode = 1; };
const listJs = (dir) => readdirSync(new URL(dir, root), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => dir + f);

// 1. Syntax
for (const f of [...listJs('src/'), ...listJs('public/')]) {
  const r = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: readFileSync(new URL(f, root)) });
  if (r.status) fail(`${f}\n${r.stderr}`);
}
// 2. Tests
const t = spawnSync(process.execPath, ['--test'], { cwd: root, encoding: 'utf8' });
if (t.status) fail(`npm test\n${t.stdout.split('\n').filter((l) => /^not ok|error:/.test(l.trim())).join('\n')}`);
if (process.exitCode) process.exit();
console.log('✓ syntax and tests');

// 3. Screens
const chrome = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
if (!chrome) { fail('Google Chrome not found, so the screens were not checked'); process.exit(); }
globalThis.fetch = async () => { throw new Error('no internet in checks'); };
const { makeApp } = await import(new URL('tests/helpers.mjs', root));
const worker = (await import(new URL('src/worker.js', root))).default;
const app = makeApp(); const err0 = console.error; console.error = () => {};
const day = (n) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() + n * 864e5));
const add = async (m, p, b) => { const r = await app.call(m, p, b); if (r.status >= 400) fail(`seed ${p}: ${JSON.stringify(r.body)}`); return r.body; };
app.db.exec("INSERT OR IGNORE INTO users (id, name) VALUES (2, 'Sam')");
await add('POST', '/api/tasks', { kind: 'task', title: 'Late task', date: day(-2), nag: 1 });
await add('POST', '/api/tasks', { kind: 'task', title: 'Today task', date: day(0), time: '23:30' });
await add('POST', '/api/tasks', { kind: 'habit', title: 'Stretch', date: day(-9), repeat: 'daily' });
await add('POST', '/api/tasks', { kind: 'med', title: 'Vitamin D', date: day(-9), time: '08:00', repeat: 'daily', nag: 1 });
await add('POST', '/api/people', { name: 'Test Person', birthday: day(0), checkin_days: 7, circle: 'close' });
await add('POST', '/api/home/tasks', { name: 'Furnace filter', room: 'Basement', freq: 'Weekly', first_due: day(0) });
await add('PUT', `/api/meals/${day(1)}`, { kind: 'cook', title: 'Tacos' });
await add('POST', '/api/trips', { name: 'Test trip', start_date: day(20), end_date: day(24) });
await add('POST', '/api/documents', { name: 'Passport', expires_on: day(60) });
const ckTask = await add('POST', '/api/tasks', { kind: 'task', title: 'Checklist task', details: { checklist: [{ id: 'c1', text: 'Passports', group: 'Safe' }, { id: 'c2', text: 'Will' }] } });
await add('POST', '/api/events/sync', { events: [{ title: 'Dentist', start: `${day(1)}T18:00:00Z`, end: `${day(1)}T19:00:00Z` }] });
app.db.prepare("INSERT INTO rw_cards (id, owner, data) VALUES ('c1', 1, ?)").run(JSON.stringify({ name: 'Gold', fee: 95, currency: 'MR', benefits: [{ id: 'b1', kind: 'credit', name: 'Dining', amount: 10, period: 'monthly' }], hidden: [], certs: [] }));
app.db.prepare("INSERT INTO tasks (user_id, shared, kind, title, details, remind_to, created_at) VALUES (1, 1, 'show', 'Test Show', ?, 0, ?)").run(JSON.stringify({ tvmaze: 1, checked_at: new Date().toISOString(), next: { date: day(0), season: 1, number: 2 } }), new Date().toISOString());
console.error = err0;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
app.env.ASSETS = { fetch: async (req) => { const p = new URL(req.url).pathname, f = new URL(`public${p === '/' ? '/index.html' : p}`, root);
  return existsSync(f) ? new Response(readFileSync(f), { headers: { 'content-type': TYPES[extname(f.pathname)] || 'application/octet-stream' } }) : new Response('', { status: 404 }); } };
const problems = [];
const server = http.createServer(async (q, s) => {
  const chunks = []; for await (const c of q) chunks.push(c);
  const r = await worker.fetch(new Request(`http://localhost${q.url}`, { method: q.method, headers: q.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), app.env, { waitUntil() {} });
  if (r.status >= 400 && !q.url.startsWith('/favicon')) problems.push(`${q.method} ${q.url} -> ${r.status}`);
  s.writeHead(r.status, Object.fromEntries(r.headers)); s.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://localhost:${server.address().port}`;
const profile = mkdtempSync(join(tmpdir(), 'life-check-'));
const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=390,844', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((ok, no) => { let b = ''; proc.stderr.on('data', (d) => { b += d; const m = /ws:\/\/[^\s]+/.exec(b); if (m) ok(m[0]); }); setTimeout(() => no(new Error('Chrome did not start')), 20000).unref(); });
const ws = new WebSocket(wsUrl); await new Promise((ok) => { ws.onopen = ok; });
let n = 0, session; const wait = new Map();
const cdp = (method, params = {}) => new Promise((ok) => { wait.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params, ...(session ? { sessionId: session } : {}) })); });
ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { wait.get(m.id)?.(m.result || m); return; }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description?.split('\n').slice(0, 2).join(' ') || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value || a.description).join(' ')); };
const js = async (expression) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) problems.push(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
let screens = 0;
async function check(name, minText, sel = '#app') {
  const len = await js(`(document.querySelector(${JSON.stringify(sel)})?.innerText || '').trim().length`); screens++;
  if (!(len >= minText)) problems.push(`${name}: looks empty (${len} characters)`);
  if (problems.length) { fail(`${name}\n  ${problems.join('\n  ')}`); problems.length = 0; }
}
try {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  session = (await cdp('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Page.navigate', { url: `${base}/#today` });
  for (let i = 0; i < 50 && !(await js("!!document.querySelector('#app header')")); i++) await pause(100);
  for (const v of ['today', 'all', 'people', 'rewards', 'meals', 'home', 'settings', 'display']) { await js(`location.hash = '#${v}'`); await pause(120); await check(`#${v}`, 40); }
  await js("location.hash = '#all'"); await pause(100);
  for (const k of await js("[...document.querySelectorAll('[data-act=all-type]')].map((b) => b.dataset.v)")) {
    await js(`document.querySelector('[data-act=all-type][data-v="${k}"]').click()`); await pause(80); await check(`Lists › ${k}`, 10);
    await js("document.querySelector('.lix-back').click()"); await pause(60);
  }
  await js("location.hash = '#rewards'"); await pause(100);
  for (const tab of ['cards', 'points', 'use']) { await js(`document.querySelector('[data-act=rw-tab][data-v=${tab}]').click()`); await pause(80); await check(`Rewards › ${tab}`, 20); }
  // Pop-ups: one of every kind of thing that opens a sheet
  const sheets = [['today', 'edit'], ['today', 'task-open'], ['today', 'med-open'], ['today', 'home-open'], ['today', 'show-open'], ['today', 'event'], ['today', 'trip-group'], ['today', 'doc'], ['today', 'day'], ['today', 'person'],
    ['people', 'person'], ['people', 'new-person'], ['rewards', 'rw-ben'], ['rewards', 'rw-add-card', '[data-act=rw-tab][data-v=cards]'], ['all', 'recent'], ['settings', 'edit-habits'], ['settings', 'trip-open'], ['settings', 'new-doc'], ['meals', 'meal-open'], ['home', 'home-room-pick'], ['home', 'home-new']];
  for (const [v, act, first] of sheets) { // first: something to tap before it shows
    await js(`location.hash = '#${v}'`); await pause(100);
    if (first) { await js(`document.querySelector('${first}').click()`); await pause(80); }
    if (!(await js(`!!document.querySelector('#app [data-act="${act}"]')`))) { problems.push('nothing on the screen opens it'); await check(`${v} › ${act}`, 0); continue; }
    await js(`document.querySelector('#app [data-act="${act}"]').click()`); await pause(120);
    await check(`${v} › ${act}`, 10, '#sheet[open]'); await js("document.getElementById('sheet').close()"); await pause(40);
  }
  // A checklist inside a task: one tick is saved at once
  await js("location.hash = '#all/tasks'"); await pause(120);
  await js("[...document.querySelectorAll('#app [data-act=edit]')].find((b) => b.textContent.includes('Checklist task'))?.click()"); await pause(120);
  await js("document.querySelector('#sheet [data-ck=c1]')?.click()"); await pause(300);
  if (!app.task(ckTask.id).details.checklist[0].done) problems.push('the tick was not saved');
  await check('Task › checklist', 10, '#sheet[open]'); await js("document.getElementById('sheet').close()"); await pause(40);
  for (const k of ['task', 'home', 'habit', 'med', 'person', 'credit', 'meal', 'trip', 'show']) {
    await js("location.hash = '#today'"); await js("document.querySelector('#capture button').click()"); await pause(80);
    await js(`document.querySelector('[data-add=${k}]').click()`); await pause(100); await check(`Add › ${k}`, 10, '#sheet[open]'); await js("document.getElementById('sheet').close()"); await pause(40);
  }
} catch (e) { fail(e.stack); }
if (!process.exitCode) console.log(`✓ ${screens} screens and pop-ups opened with no errors`);
ws.close(); proc.kill(); server.close(); await pause(300); try { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* temp folder */ }
process.exit();
