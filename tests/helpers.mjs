// Runs the real server code against a throwaway in-memory database (never your data, never the internet).
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import worker from '../src/worker.js';

const root = new URL('../', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');

export function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  db.exec('ALTER TABLE people ADD COLUMN circle TEXT'); // live has it; schema.sql only mentions it in a comment
  const files = readdirSync(new URL('migrations/', root)).filter((f) => f.endsWith('.sql')).map((f) => f.slice(0, -4)).sort(); // without ".sql", so tasks runs before tasks-home
  for (const f of files) db.exec(read(`migrations/${f}.sql`));
  db.exec('DELETE FROM tasks');
  return db;
}

// The small part of Cloudflare's D1 the server uses, including its limit of 100 bound values
function d1(db) {
  const st = (sql, args = []) => ({
    sql, args,
    bind(...a) { if (a.length > 100) throw new Error('too many SQL variables'); return st(sql, a.map((x) => (x === undefined ? null : x))); },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async first() { return db.prepare(sql).get(...args) || null; },
    async run() { db.prepare(sql).run(...args); return {}; },
  });
  return {
    prepare: (sql) => st(sql),
    async batch(list) {
      db.exec('BEGIN');
      try { const out = list.map((x) => ({ results: db.prepare(x.sql).all(...x.args) })); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

export function makeApp(extraEnv = {}) {
  const db = makeDb();
  const env = { DB: d1(db), LOCAL_DEV: '1', ACCESS_AUD: '', TZ: 'America/Chicago', PUBLIC_URL: 'http://localhost', ...extraEnv };
  const send = (method, path, body, uid = 1) => {
    const text = typeof body === 'string';
    return worker.fetch(new Request(`http://localhost${path}`, { method, headers: { 'content-type': text ? 'text/plain' : 'application/json', 'x-dev-user': String(uid) },
      body: body === undefined ? undefined : text ? body : JSON.stringify(body) }), env, { waitUntil() {} });
  };
  const call = async (...a) => { const r = await send(...a); return { status: r.status, body: await r.json() }; };
  const raw = async (...a) => (await send(...a)).text();
  const task = (id) => { const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id); return { ...t, details: JSON.parse(t.details || '{}') }; };
  return { db, env, call, raw, task, cron: () => call('POST', '/api/run-cron', {}) };
}
