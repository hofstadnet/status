import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect, catalog, series, parseQuery, unitOf, DAY, HOUR, MAX_RANGE_MS } from '../../src/series.js';

const now = Date.parse('2026-12-26T12:00:00Z');
const day = (n) => new Date(now - n * DAY).toISOString().slice(0, 10);
const reports = [
  { service: 'wx', report: { detail: { api_days: [{ day: day(1), requests: 10, errors: 1, slow: 0, avg_ms: 40 }, { day: day(0), requests: 20, errors: 0, slow: 2, avg_ms: null }] } } },
  // Et nytt felt og en ny tjeneste dukker opp av seg selv
  { service: 'airspace', report: { detail: { zones_days: [{ day: day(0), fetched: 5, pages: 2, note: 'tekst' }] } } },
  { service: 'flights', report: null },
];
const probeHours = [{ slug: 'hofstad-net', t: now - 2 * HOUR, n: 12, ok: 11, ms_sum: 1200, ms_n: 12 }, { slug: 'hofstad-net', t: now - HOUR, n: 12, ok: 12, ms_sum: 600, ms_n: 12 }];
const probeDays = [{ slug: 'hofstad-net', t: now - 20 * DAY, n: 288, ok: 288, ms_sum: 28800, ms_n: 288 }];
const usage = { d1: { 'DB A': { written: { [day(1)]: 100, [day(0)]: 300 }, read: {} } }, workers: {}, r2: {} };
const all = collect({ reports, probeHours, probeDays, usage });

test('alle tallfelt i *_days blir måletall, med OpenTelemetry-navn der de finnes', () => {
  const names = catalog(all).map((c) => c.metric);
  assert.ok(names.includes('http.server.request.count'));
  assert.ok(names.includes('http.server.request.duration'));
  assert.ok(names.includes('hofstadnet.zones.fetched'));
  assert.ok(names.includes('hofstadnet.probe.uptime'));
  assert.ok(names.includes('hofstadnet.d1.rows_written'));
  assert.ok(!names.some((n) => n.includes('note')));
  const dur = catalog(all).find((c) => c.metric === 'http.server.request.duration');
  assert.equal(dur.unit, 'ms');
  assert.deepEqual(dur.entities, ['wx']);
  assert.equal(catalog(all).find((c) => c.metric === 'hofstadnet.d1.rows_written').entities[0], 'db-a');
});

test('enheten følger feltnavnet', () => {
  assert.deepEqual(['avg_ms', 'ms', 'db_bytes', 'uptime', 'requests'].map(unitOf), ['ms', 'ms', 'bytes', 'percent', 'count']);
});

test('timer for korte tidsrom, døgn for lange', () => {
  const short = series(all, { metric: 'hofstadnet.probe.duration', from: now - 3 * HOUR, to: now });
  assert.equal(short.step, 'hour');
  assert.deepEqual(short.series[0].points.map((p) => p[1]), [100, 50]);
  const long = series(all, { metric: 'hofstadnet.probe.uptime', from: now - 30 * DAY, to: now });
  assert.equal(long.step, 'day');
  assert.equal(long.series[0].points[0][1], 100);
});

test('filtrerer på tjeneste og tidsrom', () => {
  const s = series(all, { metric: 'http.server.request.count', entities: ['wx'], from: now - 12 * HOUR, to: now });
  assert.equal(s.series.length, 1);
  assert.deepEqual(s.series[0].points.map((p) => p[1]), [20]);
  assert.equal(series(all, { metric: 'http.server.request.count', entities: ['flights'], from: now - DAY, to: now }).series.length, 0);
});

test('spørringen sjekkes', () => {
  const q = (s) => parseQuery(new URLSearchParams(s), now);
  assert.equal(q('metric=x;drop').error, 'Ugyldig måletall');
  assert.equal(q('metric=a.b&entity=../x').error, 'Ugyldig serie');
  assert.equal(q('metric=a.b&from=10&to=5').error, 'Ugyldig tidsrom');
  const ok = q('metric=a.b&from=0');
  assert.equal(ok.to, now);
  assert.equal(ok.from, now - MAX_RANGE_MS);
  assert.equal(q('metric=a.b').from, now - 7 * DAY);
});
