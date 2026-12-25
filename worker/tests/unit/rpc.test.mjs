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

/** D1 i minnet, nok til mottaket, med node:sqlite. */
async function memoryD1() {
  const { DatabaseSync } = await import('node:sqlite');
  const sql = new DatabaseSync(':memory:');
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    run: async () => { sql.prepare(q).run(...args); return { success: true, meta: {} }; },
    all: async () => ({ results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }),
    first: async () => { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
  });
  return { prepare: (q) => stmt(q), batch: async (l) => Promise.all(l.map((x) => x.run())), exec: async (q) => sql.exec(q) };
}
