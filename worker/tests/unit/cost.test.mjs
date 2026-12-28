import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costs, costOf, serviceOf, amounts, PRICES } from '../../src/cost.js';

const now = Date.parse('2026-12-16T12:00:00Z'); // 16 dager brukt, 15 igjen
const day = (n) => new Date(now - n * 864e5).toISOString().slice(0, 10);
const per = (v) => Object.fromEntries(Array.from({ length: 30 }, (_, i) => [day(i), v]));

test('bare det over planen koster', () => {
  assert.equal(costOf('d1_rows_written', 40e6), 0);
  assert.equal(costOf('d1_rows_written', 53e6), 3);
  assert.equal(costOf('workers_requests', 12e6), 0.6);
  assert.equal(costOf('d1_storage', 7e9), 1.5);
});

test('tjenesten leses av navnet', () => {
  assert.deepEqual(['flights', 'flights-ext', 'wx-fc', 'hofstadnet-status', 'hofstadnet-airspace', 'hofstadnet-web', 'noe'].map(serviceOf),
    ['flights', 'flights', 'wx', 'status', 'airspace', 'web', 'other']);
});

test('anslag for måneden, fordelt på tjeneste, med planen trukket fra', () => {
  // 3 mill. skrevne rader per dag i wx og 1 mill. i flights: 4 mill. × 31 = 124 mill., 74 mill. over planen
  const usage = { at: now, d1: { wx: { bytes: 4e9, written: per(3e6), read: per(1e6) }, flights: { bytes: 2e9, written: per(1e6), read: {} } },
    workers: { wx: { requests: per(1000), cpu_ms: per(1000) } }, r2: {}, r2ops: { a: {}, b: {} }, logs: { wx: { events: {}, bytes: per(1e6) } } };
  const c = costs(usage, { now, budget: 50 });
  const w = c.items.find((x) => x.id === 'd1_rows_written');
  assert.equal(w.projected_amount, 124e6);
  assert.equal(w.cost_projected, 74);
  assert.deepEqual(w.by, { wx: 55.5, flights: 18.5 });
  assert.equal(c.items.find((x) => x.id === 'd1_storage').cost_projected, 0.75);
  assert.equal(c.projected, PRICES.base + 74 + 0.75);
  assert.equal(c.by_service.wx, 55.5 + 0.5);
  assert.equal(c.budget.over, true);
  assert.equal(c.estimate, true);
  // Hva om: dobbelt så mye gir mer enn dobbelt kostnad over planen
  const s2 = c.scenarios.find((x) => x.factor === 2 && x.what === 'all');
  assert.ok(s2.total > c.projected);
  assert.ok(s2.over.includes('d1_rows_written'));
  assert.ok(w.headroom < 1);
});

test('uten bruk er kostnaden planen alene, og budsjettet er ikke passert', () => {
  const c = costs({ at: now, d1: {}, workers: {}, r2: {}, r2ops: { a: {}, b: {} }, logs: null }, { now, budget: 10 });
  assert.equal(c.projected, PRICES.base);
  assert.equal(c.budget.over, false);
  assert.equal(c.logs_missing, true);
  assert.equal(costs(null), null);
  // Tall fra en eldre måling gjør budsjettet usikkert (F24), og en hel måling gjør det ikke
  const full = { at: now, d1: {}, workers: {}, r2: {}, r2ops: { a: {}, b: {} }, logs: {} };
  assert.equal(costs(full, { now }).budget.uncertain, false);
  const old = costs({ ...full, stale: { d1: now - 864e5 } }, { now });
  assert.deepEqual([old.budget.uncertain, old.stale], [true, { d1: now - 864e5 }]);
  assert.equal(amounts({}, now).d1_rows_read.used, 0);
});

test('R2-prisen endres 15.3.2027', async () => {
  const { priceOf } = await import('../../src/cost.js');
  assert.equal(priceOf('r2_storage', Date.parse('2027-03-14T12:00:00Z')), 0.015);
  assert.equal(priceOf('r2_storage', Date.parse('2027-03-15T00:00:00Z')), 0.0185);
  assert.equal(costOf('r2_storage', 20e9, Date.parse('2026-12-26T00:00:00Z')), 0.15);
});

test('skrevne rader deles i fast drift og engangsjobber', () => {
  const written = per(1e6);
  written[day(1)] = 5e6; written[day(2)] = 5e6; // engangsjobb
  const c = costs({ at: now, d1: { wx: { bytes: 0, written, read: {} } }, workers: {}, r2: {}, r2ops: { a: {}, b: {} }, logs: {} }, { now });
  assert.equal(c.steady_writes.rows, 31e6);
  assert.equal(c.steady_writes.cost, 0);
  assert.ok(c.steady_writes.one_off_rows > 0);
});

test('hva om skiller lagret og innkommende data, og regnes av fast drift i en hel måned', () => {
  // 1 mill. rader per døgn i fast drift, en engangsjobb på 40 mill. i går, og 20 GB lagret i R2
  const written = per(1e6); written[day(1)] = 40e6;
  const usage = { at: now, d1: { wx: { bytes: 1e9, written, read: per(0) } }, workers: {}, r2: { b: { bytes: { [day(0)]: 20e9 } } }, r2ops: null, logs: {} };
  const c = costs(usage, { now });
  assert.equal(Math.round(c.steady_month.amounts.d1_rows_written), Math.round(1e6 * 30.4));
  const now1 = c.scenarios.find((x) => x.what === 'now');
  assert.equal(now1.increase, 0);
  const stored2 = c.scenarios.find((x) => x.what === 'stored' && x.factor === 2);
  const incoming2 = c.scenarios.find((x) => x.what === 'incoming' && x.factor === 2);
  // Dobbelt så mye lagret: 20 GB mer i R2 = 0,30 USD. Dobbelt så mye inn: 60,8 mill. rader = 10,8 USD over planen.
  assert.equal(stored2.increase, 0.3);
  assert.equal(incoming2.increase, 10.8);
  assert.deepEqual(c.nok.source, 'Norges Bank');
});

test('dager uten tall teller ikke som null i fast drift', () => {
  const usage = { at: now, d1: { wx: { bytes: 0, written: { [day(1)]: 2e6, [day(2)]: 2e6 }, read: {} } }, workers: {}, r2: {}, r2ops: null, logs: {} };
  assert.equal(costs(usage, { now }).steady_writes.rows, 2e6 * 31);
});

test('sammenligningen med andre løsninger følger formlene og finner hvor et bytte lønner seg', async () => {
  const { compare } = await import('../../src/cost.js');
  // Grunnlaget fra vurderingen: W 30 mill., R 8000 mill., 2 GB i D1, 10 GB i R2
  const c = compare({ d1_rows_written: 30e6, d1_rows_read: 8000e6, d1_storage: 2e9, r2_storage: 10e9 }, Date.parse('2026-12-26T12:00:00Z'));
  const row = (f) => c.rows.find((x) => x.factor === f).costs;
  assert.equal(row(1).cloudflare, 5);
  assert.equal(row(2).cloudflare, 15.15);
  assert.equal(Math.round(row(1).neon), 25);
  assert.equal(Math.round(row(1).turso), 21); // 5 + 5,99 + 5 (skrevne over 25 mill.) + 5,5 (leste over 2,5 mrd.)
  assert.ok(row(10).neon < row(10).cloudflare);
  assert.ok(c.breakeven && c.breakeven.factor > 1 && c.breakeven.factor < 5, JSON.stringify(c.breakeven));
  assert.equal(c.stale, false);
  assert.equal(compare({}, Date.parse('2027-06-01')).stale, true);
});

test('databaser med få dager med tall merkes, så fast drift ikke leses som sikker', () => {
  const usage = { at: now, d1: { ny: { bytes: 0, written: { [day(1)]: 3e6, [day(2)]: 3e6 }, read: {} }, gammel: { bytes: 0, written: per(1e6), read: {} } }, workers: {}, r2: {}, r2ops: null, logs: {} };
  assert.deepEqual(costs(usage, { now }).steady_month.short, [{ name: 'ny', days: 2 }]);
});
