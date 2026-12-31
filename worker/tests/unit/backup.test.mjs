import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureSchema, putKv } from '../../src/store.js';
import { runBackup } from '../../src/backup.js';
import { buildRestore } from '../../scripts/restore.mjs';

function memoryD1() {
  const sql = new DatabaseSync(':memory:');
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    run: async () => { sql.prepare(q).run(...args); return { success: true }; },
    all: async () => ({ results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }),
    first: async () => { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
  });
  return { prepare: (q) => stmt(q), batch: async (l) => Promise.all(l.map((x) => x.run())), sql };
}
function fakeR2() {
  const m = new Map();
  return {
    m,
    put: async (k, v) => { m.set(k, Buffer.from(typeof v === 'string' ? v : new Uint8Array(v))); },
    head: async (k) => (m.has(k) ? { key: k } : null),
    list: async ({ prefix = '' } = {}) => ({ objects: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key })), truncated: false }),
    delete: async (keys) => { for (const k of [].concat(keys)) m.delete(k); },
  };
}
const T0 = Date.UTC(2027, 0, 4, 2, 0), DAY = 864e5;
const rows = (db, t) => db.sql.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all().map((r) => JSON.stringify({ ...r }));

test('kopien av Status: lista over det som utløper og tilstanden leses inn i en tom database og er like', async () => {
  const db = memoryD1(), BACKUP = fakeR2();
  await ensureSchema(db);
  db.sql.prepare("INSERT INTO expiry (id, name, used_by, expires, notify_days, updated) VALUES ('rot-a', 'Token A', 'wx', '2027-03-01', 30, 1)").run();
  db.sql.prepare("INSERT INTO expiry (id, name, expires, notify_days, note, updated) VALUES ('sert', 'Sertifikat «b»', '2027-02-01', 21, 'med ''fnutt''', 2)").run();
  await putKv(db, 'rotation', { at: 1, ok: true });
  db.sql.prepare("INSERT INTO report_log (service, received, state) VALUES ('wx', 1, 'ok')").run();
  const r = await runBackup({ STATUS_DB: db, BACKUP }, T0);
  assert.equal(r.ok, true);
  const man = JSON.parse(BACKUP.m.get('backup/2027-01-04/manifest.json').toString());
  assert.ok(man.tables.includes('expiry') && man.tables.includes('app_kv'));
  const { sql, rows: n } = buildRestore(man, (k) => BACKUP.m.get(k) ?? null);
  assert.equal(n.expiry, 2);
  const copy = memoryD1();
  copy.sql.exec(sql);
  for (const t of ['expiry', 'report_log']) assert.deepEqual(rows(copy, t), rows(db, t), t);
  assert.deepEqual(rows(copy, 'app_kv'), rows(db, 'app_kv').filter((x) => !x.includes('"key":"backup"')));
  // Én gang i døgnet, ikke før kl. 02 UTC, og uten bøtte skjer ingenting
  assert.equal((await runBackup({ STATUS_DB: db, BACKUP }, T0 + 3600e3)).skipped, 'tatt i dag');
  assert.equal((await runBackup({ STATUS_DB: db, BACKUP }, T0 + DAY - 3600e3)).skipped, 'for tidlig');
  assert.equal((await runBackup({ STATUS_DB: db }, T0)).skipped, 'ingen bøtte');
  await runBackup({ STATUS_DB: db, BACKUP }, T0 + DAY);
  assert.ok(BACKUP.m.has('backup/2027-01-05/manifest.json'));
});
