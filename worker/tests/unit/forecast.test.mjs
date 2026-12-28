import { test } from 'node:test';
import assert from 'node:assert/strict';
import { histDue, theilSen, flowModel, stockModel, amountAt, forecast, appendHist, backfills, D1_DB_LIMIT } from '../../src/forecast.js';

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
  const s = days(30, (i) => 1e9 + i * 1e6);
  const m = { kind: 'stock', ...stockModel(s) };
  assert.ok(Math.abs(m.slope - 1e6) < 1);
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

test('hentinger som blir ferdige: skrivingen faller og lagringen flater ut etter at de er ferdige', () => {
  // 3 mill. skrevne rader per dag, der 2 mill. er henting bakover som er ferdig om 10 dager (1000 enheter igjen, 100 per dag)
  const usage = { at: now, workers: {}, r2: {}, r2ops: null,
    d1: { wx: { read: {}, written: days(30, () => 3e6), bytes: 2e9 } } };
  const hist = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [dayOf(now - (20 - i) * DAY), { wx: 1.8e9 + i * 1e7 }]));
  const reports = [{ service: 'wx', report: { detail: { backfill: [{ id: 'history', label: 'Historikk', done: 3000, total: 4000, per_day: 100, rows_per_unit: 20000, bytes_per_unit: 50000, store: 'd1' }] } } }];
  const b = backfills(reports, now);
  assert.equal(b[0].days, 10);
  assert.equal(b[0].eta, dayOf(now + 10 * DAY));
  assert.equal(b[0].rows_per_day, 2e6);
  const f = forecast(usage, { reports, hist, now });
  const plain = forecast(usage, { hist, now });
  // Etter hentingen er skrivingen 1 mill. per dag i stedet for 3 mill.
  assert.ok(f.horizons[0].amounts.d1_rows_written < plain.horizons[0].amounts.d1_rows_written / 2);
  assert.ok(f.horizons[0].total < plain.horizons[0].total);
  // Lagringen: fast vekst 1e7 − 5e6 per dag fra hentingen, pluss det hentingen legger til (50 MB) til den er ferdig
  const d0 = f.data.curve[0].bytes, d1 = f.data.curve[1].bytes, d2 = f.data.curve[2].bytes;
  assert.ok(d1 - d0 > d2 - d1, 'veksten blir mindre når hentingen er ferdig');
  assert.equal(f.backfills[0].label, 'Historikk');
  assert.equal(f.steady.wx.rows_per_day, 1e6);
  assert.ok(f.data.history.length === 0);
});

test('en henting uten fart: anslått fra veksten, eller antatt ferdig innen en uke, og målt fart går foran', () => {
  const usage = { at: now, workers: {}, r2: {}, d1: { wx: { read: {}, written: days(30, () => 1e6), bytes: 1e9 } } };
  const reports = [{ service: 'wx', report: { detail: { backfill: [{ id: 'x', done: 3, total: 10, per_day: null, rows_per_unit: 5 }] } } }];
  const b = forecast(usage, { reports, now }).backfills[0];
  assert.equal(b.pace, 'assumed');
  assert.equal(b.eta, dayOf(now + 7 * DAY));
  const m = forecast(usage, { reports, now, pace: { 'wx:x': { at: now, done: 3, per_day: 1 } } }).backfills[0];
  assert.equal(m.pace, 'measured');
  assert.equal(m.days, 7);
});

test('få dager med tall gir ingen vekst: et hopp i lesing eller lagring forlenges ikke', () => {
  // Fire dager der lesingen og lagringen stiger bratt (henting, ny kopi), som i drift 28.12.2026
  const four = Object.fromEntries([3, 2, 1, 0].map((n, i) => [dayOf(now - (n + 1) * DAY), 4e7 + i * 7e7]));
  const usage = { at: now, workers: {}, d1: { db: { read: four, written: {}, bytes: 9e8 } }, r2: { b: { bytes: Object.fromEntries([1, 0].map((n, i) => [dayOf(now - (n + 1) * DAY), 1e9 + i * 8e8])) } } };
  const f = forecast(usage, { now });
  assert.equal(f.horizons.at(-1).total, f.horizons[0].total);
  assert.ok(f.data.curve[36].bytes < 3e9);
  assert.ok(f.check.ok);
});

test('veksten er kappet: høyst en dobling i året for strømmer', () => {
  const s = days(30, (i) => 1e6 + i * 1e6);
  const m = flowModel(s, now);
  assert.ok(m.grows);
  assert.ok(m.slope <= m.level / 365 + 1e-9);
});

test('rimelighetssjekken slår ut når anslaget om ett år er mange ganger fast drift', async () => {
  const { sanity } = await import('../../src/forecast.js');
  const comps = [{ item: 'd1_rows_written', kind: 'flow', level: 1e6, slope: 0, lo: 0, hi: 0, service: 'wx', grows: false }];
  assert.equal(sanity([{ months: 12, total: 200 }], comps, now).ok, false);
  assert.equal(sanity([{ months: 12, total: 5 }], comps, now).ok, true);
});

test('rimelighetssjekken: en henting som ikke forklarer skrivingen gjør prognosen usikker til den er ferdig', () => {
  const usage = { at: now, workers: {}, r2: {}, d1: { wx: { read: {}, written: days(30, () => 3.6e6), bytes: 9e8 } } };
  const reports = [{ service: 'wx', report: { detail: { backfill: [{ id: 'series', done: 3500, total: 3900, per_day: 400, rows_per_unit: 4000, store: 'd1' }] } } }];
  const f = forecast(usage, { reports, now });
  assert.equal(f.check.ok, false);
  assert.equal(f.check.reason, 'backfill');
  assert.deepEqual(f.check.services, ['wx']);
  assert.equal(f.check.until, dayOf(now + DAY));
  // Forklarer hentingen det meste av skrivingen, holder anslaget
  const ok = forecast(usage, { reports: [{ service: 'wx', report: { detail: { backfill: [{ id: 'series', done: 3500, total: 3900, per_day: 400, rows_per_unit: 8000, store: 'd1' }] } } }], now });
  assert.equal(ok.check.ok, true);
});

test('historikken over databasene får bare dagens tall fra en måling der lista svarte, også over midnatt (F23)', () => {
  const t = Date.parse('2026-12-29T00:03:00Z');
  const bad = { at: t, d1: {}, stale: { d1: null } }, good = { at: t + 36e5, d1: { a: { bytes: 5 } } };
  assert.equal(histDue({}, bad, t), false, 'feil rett etter midnatt skrives ikke');
  assert.equal(histDue({}, { ...bad, stale: { d1: t - 36e5 } }, t), false, 'gamle tall fra i går heller ikke');
  assert.equal(histDue({}, good, t + 36e5), true, 'riktig måling senere samme dag');
  assert.equal(histDue({ '2026-12-29': { a: 5 } }, good, t + 72e5), false, 'én gang i døgnet');
});
