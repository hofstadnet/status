import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanSnapshot, shownState, ContractError, SILENT_AFTER_MS } from '../../src/contract.js';

const now = Date.parse('2026-12-25T12:00:00Z');
const base = () => ({
  schema: 'hofstadnet-status/1', service: 'wx', version: 3, at: '2026-12-25T11:58:00Z', ok: true, state: 'ok',
  jobs: { harvest: 'ok', 'backup-a': 'late' }, sources: { total: 10, fresh: 9 },
  api_24h: { requests: 1200, errors: 2, slow: 5, avg_ms: 41 }, slo_28d: { availability: 0.999, latency: 0.98, freshness: null },
  errors: { api: 'ok' }, backup: { state: 'ok', age_h: 3 }, size: { db_bytes: 1234567, rows: 9999 },
});
const opts = { services: ['wx', 'flights'], now };

test('godtar en gyldig rapport og tar bare med kjente felt', () => {
  const s = cleanSnapshot({ ...base(), secret: 'x', note: 'adresse' }, opts);
  assert.equal(s.service, 'wx');
  assert.equal(s.version, '3');
  assert.equal(s.secret, undefined);
  assert.equal(s.note, undefined);
  assert.deepEqual(s.jobs, { harvest: 'ok', 'backup-a': 'late' });
  assert.deepEqual(s.sources, { total: 10, fresh: 9 });
  assert.equal(s.slo_28d.freshness, null);
});

test('dropper ukjente jobb-id-er, tilstander og tekst i tallfeltene', () => {
  const r = base();
  r.jobs = { 'Station Oslo': 'ok', good: 'weird', fine: 'failed' };
  r.errors = { api: 'burning', 'https://example.invalid': 'ok' };
  r.sources = { total: 'ti', fresh: -1 };
  r.version = 'https://example.invalid/x';
  const s = cleanSnapshot(r, opts);
  assert.deepEqual(s.jobs, { fine: 'failed' });
  assert.deepEqual(s.errors, { api: 'burning' });
  assert.deepEqual(s.sources, { total: null, fresh: null });
  assert.equal(s.version, null);
});

test('avviser feil schema, tjeneste, tid, tilstand og for store rapporter', () => {
  for (const change of [
    { schema: 'x' }, { service: 'annen' }, { at: 'i går' }, { at: '2026-12-25T13:00:00Z' }, { at: '2026-12-24T12:00:00Z' },
    { ok: 'ja' }, { state: 'bra' },
  ]) assert.throws(() => cleanSnapshot({ ...base(), ...change }, opts), ContractError, JSON.stringify(change));
  assert.throws(() => cleanSnapshot({ ...base(), jobs: { a: 'x'.repeat(20000) } }, opts), ContractError);
  assert.throws(() => cleanSnapshot(null, opts), ContractError);
  assert.throws(() => cleanSnapshot([], opts), ContractError);
});

test('ok er bare sann når tilstanden er ok', () => {
  assert.equal(cleanSnapshot({ ...base(), state: 'degraded' }, opts).ok, false);
});

test('stille når rapporten er for gammel eller mangler', () => {
  assert.equal(shownState(null, 'ok', now), 'silent');
  assert.equal(shownState(now - SILENT_AFTER_MS - 1, 'ok', now), 'silent');
  assert.equal(shownState(now - 60000, 'degraded', now), 'degraded');
  assert.equal(shownState(now - 60000, 'rart', now), 'down');
});

// Skjemaet hofstadnet-status/1 eies av wx (schema/status/v1.json). Kopien her holdes lik av den daglige kontrollen i
// hofstadnet/operations. Alt som følger skjemaet, skal tas imot uten at noe går tapt.
test('eksemplene i skjemaet tas imot som de er', async () => {
  const { readFileSync } = await import('node:fs');
  const schema = JSON.parse(readFileSync(new URL('../../contracts/status/v1.json', import.meta.url)));
  assert.ok(schema.examples.length >= 3);
  for (const ex of schema.examples) {
    const s = cleanSnapshot(ex, { services: [ex.service], now: Date.parse(ex.at) + 60e3 });
    const want = { ...ex, version: ex.version == null ? null : String(ex.version), ok: ex.ok && ex.state === 'ok' };
    // Felt som er tomme objekter i skjemaet, har null-verdier etter mottaket
    if (Object.keys(ex.slo_28d).length === 0) want.slo_28d = { availability: null, latency: null, freshness: null };
    assert.deepEqual(s, want, ex.service + ' ' + ex.state);
  }
});

test('mottaket kjenner alle feltene og tilstandene i skjemaet', async () => {
  const { readFileSync } = await import('node:fs');
  const schema = JSON.parse(readFileSync(new URL('../../contracts/status/v1.json', import.meta.url)));
  const out = cleanSnapshot(schema.examples[0], { services: ['wx'], now: Date.parse(schema.examples[0].at) });
  assert.deepEqual(Object.keys(out).sort(), Object.keys(schema.properties).sort());
  const one = (patch) => cleanSnapshot({ ...schema.examples[0], ...patch }, { services: ['wx'], now: Date.parse(schema.examples[0].at) });
  for (const state of schema.properties.state.enum) assert.equal(one({ state }).state, state);
  for (const s of schema.properties.jobs.additionalProperties.enum) assert.deepEqual(one({ jobs: { harvest: s } }).jobs, { harvest: s });
  for (const s of schema.properties.errors.properties.api.enum) assert.deepEqual(one({ errors: { api: s } }).errors, { api: s });
  const backup = schema.properties.backup.oneOf.find((x) => x.type === 'object').properties.state.enum;
  for (const s of backup) assert.equal(one({ backup: { state: s, age_h: 1 } }).backup.state, s);
});
