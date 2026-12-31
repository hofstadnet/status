// Kontrakten for RPC-en statussiden gir wx og Flylogg (contracts/rpc/StatusIngest.json). Kopiene i de repoene holdes
// like av den daglige kontrollen i hofstadnet/operations (contracts.json), og testene der stopper kall som ikke står her.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

// Workeren importerer cloudflare:workers, som ikke finnes i Node. En tom WorkerEntrypoint holder for testene.
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
  return next(s, c);
}`));

const contract = JSON.parse(readFileSync(new URL('../../contracts/rpc/StatusIngest.json', import.meta.url)));

test('StatusIngest har nøyaktig metodene i kontrakten', async () => {
  const { StatusIngest } = await import('../../src/index.js');
  assert.equal(contract.owner, 'hofstadnet/status');
  assert.equal(contract.entrypoint, 'StatusIngest');
  assert.match(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'), new RegExp(`"name":\\s*"${contract.service}"`));
  const methods = Object.getOwnPropertyNames(StatusIngest.prototype).filter((m) => m !== 'constructor').sort();
  assert.deepEqual(methods, Object.keys(contract.methods).sort());
});

test('report svarer som kontrakten sier, også på en rapport som ikke følger skjemaet', async () => {
  const { StatusIngest } = await import('../../src/index.js');
  const schema = JSON.parse(readFileSync(new URL('../../contracts/status/v1.json', import.meta.url)));
  const db = await memoryD1();
  const ingest = Object.assign(Object.create(StatusIngest.prototype), { env: { STATUS_DB: db, SERVICES: 'flights,wx' } });
  const ex = { ...schema.examples[0], at: new Date().toISOString() };
  assert.deepEqual(await ingest.report(ex), { ok: true });
  const bad = await ingest.report({ ...ex, schema: 'annet/1' });
  assert.equal(bad.ok, false);
  assert.equal(typeof bad.error, 'string');
  assert.deepEqual((await db.prepare('SELECT service, state FROM reports').all()).results, [{ service: 'wx', state: 'ok' }]);
});

test('en forsinket eller dobbel rapport overskriver ikke en nyere feil, og gjør ikke tjenesten ferskere (F16)', async () => {
  const { saveReport, reports } = await import('../../src/store.js');
  const db = await memoryD1();
  const t10 = Date.parse('2026-12-28T10:00:00Z');
  const snap = (at, state) => ({ schema: 'hofstadnet-status/1', service: 'wx', at: new Date(at).toISOString(), ok: state === 'ok', state, version: 'x' });
  assert.deepEqual(await saveReport(db, snap(t10, 'down'), t10), { stored: true });
  // Observert 09:00, mottatt 10:02
  assert.deepEqual(await saveReport(db, snap(t10 - 3600e3, 'ok'), t10 + 120e3), { stored: false });
  // Samme rapport på nytt kl. 10:10
  assert.deepEqual(await saveReport(db, snap(t10, 'down'), t10 + 600e3), { stored: false });
  const row = (await db.prepare('SELECT state, received FROM reports').all()).results[0];
  assert.deepEqual(row, { state: 'down', received: t10 });
  assert.deepEqual((await db.prepare('SELECT state FROM report_log').all()).results, [{ state: 'down' }], 'loggen får bare den lagrede');
  const [wx] = await reports(db, ['wx'], t10 + 120e3);
  assert.equal(wx.report.state, 'down');
  // En nyere rapport lagres som før
  assert.deepEqual(await saveReport(db, snap(t10 + 300e3, 'ok'), t10 + 300e3), { stored: true });
  assert.equal((await db.prepare('SELECT state FROM reports').all()).results[0].state, 'ok');
});

test('en gammel rapport som nettopp kom, gir ikke fersk tilstand eller oppetid (F13)', async () => {
  const { saveReport, reports, states, okShare } = await import('../../src/store.js');
  const db = await memoryD1();
  const t9 = Date.parse('2026-12-28T09:00:00Z');
  const snap = (at, state) => ({ schema: 'hofstadnet-status/1', service: 'wx', at: new Date(at).toISOString(), ok: state === 'ok', state, version: 'x' });
  // Sett kl. 09:00, mottatt kl. 10:02
  assert.deepEqual(await saveReport(db, snap(t9, 'ok'), t9 + 62 * 60e3), { stored: true });
  const now = t9 + 63 * 60e3;
  const [wx] = await reports(db, ['wx'], now);
  assert.equal(wx.shown, 'silent', 'for gammel til å gjelde, selv om den nettopp kom');
  assert.equal(wx.delay_s, 62 * 60);
  assert.deepEqual(await states(db, ['wx'], now), { wx: 'silent' });
  assert.equal(wx.ok_share.day, 0, 'ingen fersk tid i oppetiden');
  // Uten observed (eldre rader) gjelder mottakstiden som før
  assert.ok(okShare([{ received: t9, state: 'ok' }], t9, t9 + 30 * 60e3) > 0.49);
  // En rapport sett kl. 09:00 og mottatt 09:01 gjelder fra 09:01 til 09:15
  assert.equal(okShare([{ received: t9 + 60e3, observed: t9, state: 'ok' }], t9, t9 + 15 * 60e3), 0.9333);
});

/** D1 i minnet, nok til mottaket, med node:sqlite. */
async function memoryD1() {
  const { DatabaseSync } = await import('node:sqlite');
  const sql = new DatabaseSync(':memory:');
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    run: async () => { const r = sql.prepare(q).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
    all: async () => ({ results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }),
    first: async () => { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
  });
  return { prepare: (q) => stmt(q), batch: async (l) => Promise.all(l.map((x) => x.run())), exec: async (q) => sql.exec(q) };
}
