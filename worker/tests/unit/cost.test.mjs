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
  const s2 = c.scenarios.find((x) => x.factor === 2);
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
