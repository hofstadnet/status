import { test } from 'node:test';
import assert from 'node:assert/strict';
import { theilSen, flowModel, stockModel, amountAt, forecast, appendHist, D1_DB_LIMIT } from '../../src/forecast.js';

const DAY = 864e5;
const now = Date.parse('2026-12-26T12:00:00Z');
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const days = (n, f) => Object.fromEntries(Array.from({ length: n }, (_, i) => [dayOf(now - (n - i) * DAY), f(i)]));

test('Theil–Sen finner stigningen og tåler en enkelt topp', () => {
  const p = Array.from({ length: 20 }, (_, i) => [i, 100 + 5 * i]);
  p[10][1] = 1e6;
  const t = theilSen(p);
  assert.equal(t.slope, 5);
  assert.ok(t.lo <= 5 && t.hi >= 5);
});

test('engangsjobber regnes ikke som fast drift eller vekst', () => {
  // 1000 rader per dag, og en uke med henting bakover på 100 000 per dag midt i
  const s = days(30, (i) => (i >= 10 && i < 17 ? 100000 : 1000));
  const m = flowModel(s, now);
  assert.equal(m.level, 1000);
  assert.ok(Math.abs(m.slope) < 1);
});

test('lagring vokser lineært, og egen vekst gjør den raskere', () => {
  const s = days(30, (i) => 1e9 + i * 1e7);
  const m = { kind: 'stock', ...stockModel(s) };
  assert.ok(Math.abs(m.slope - 1e7) < 1);
  const a12 = amountAt(m, 12), b12 = amountAt(m, 12, 0.5);
  assert.ok(a12 > m.level && b12 > a12);
});

test('prognosen gir kostnad per horisont, når grensene nås og 10 GB per database', () => {
  const usage = {
    at: now,
    workers: { wx: { requests: days(30, () => 100000), cpu_ms: days(30, () => 1e5) } },
    // 1,2 mill. skrevne rader per dag og vokser 10 000 per dag: over 50 mill. i måneden etter noen måneder
    d1: { 'wx-db': { read: days(30, () => 1e6), written: days(30, (i) => 1.2e6 + 1e4 * i), bytes: 8e9 } },
    r2: { 'wx-backup': { bytes: days(30, (i) => 9e9 + i * 3e7) } },
  };
  const hist = days(30, (i) => ({ 'wx-db': 7e9 + i * 3e7 }));
  const f = forecast(usage, { hist, now });
  assert.deepEqual(f.horizons.map((h) => h.months), [3, 6, 12, 36]);
  assert.ok(f.horizons[3].total > f.horizons[0].total, 'kostnaden vokser');
  assert.ok(f.horizons[0].lo <= f.horizons[0].total + 1e-9 || f.horizons[0].hi >= f.horizons[0].total);
  assert.equal(f.curve.length, 37);
  const writes = f.limits.find((l) => l.id === 'd1_rows_written');
  assert.ok(writes.months > 0 && writes.months < 12, `skrevne rader: ${writes.months}`);
  assert.ok(writes.cost_then >= 5);
  const db = f.limits.find((l) => l.id === 'd1_db_max');
  assert.equal(db.what, 'wx-db');
  assert.equal(db.service, 'wx');
  assert.ok(db.months > 0 && db.months < 36);
  assert.equal(db.limit, D1_DB_LIMIT);
  // Med egen vekst nås grensene tidligere
  const g = forecast(usage, { hist, now, extra: 1 });
  assert.ok(g.limits.find((l) => l.id === 'd1_rows_written').months < writes.months);
  assert.equal(f.basis.uncertain, false);
});

test('kort historikk merkes som usikker', () => {
  const usage = { at: now, workers: { wx: { requests: days(5, () => 10), cpu_ms: days(5, () => 1) } }, d1: {}, r2: {} };
  assert.equal(forecast(usage, { now }).basis.uncertain, true);
});

test('historikken over databasene får én rad per dag og holdes kort', () => {
  let h = {};
  for (let i = 0; i < 5; i++) h = appendHist(h, { d1: { a: { bytes: i } } }, now + i * DAY, 3);
  assert.deepEqual(Object.keys(h).length, 3);
  assert.equal(h[dayOf(now + 4 * DAY)].a, 4);
});
