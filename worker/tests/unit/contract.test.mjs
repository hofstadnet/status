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
