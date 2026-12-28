import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupSites, lastUpdatedFrom, incidentsFrom, lastRunFrom } from '../../src/upptime.js';
import { openSummary } from '../../src/open.js';
import { okShare } from '../../src/store.js';

const summary = [
  { name: 'hofstad.net', url: 'https://hofstad.net/', slug: 'hofstad-net', status: 'up', uptimeDay: '100.00%', uptimeWeek: '99.50%', uptimeMonth: '99.90%', uptimeYear: '99.9%', timeDay: 120, timeWeek: 130, timeMonth: 140 },
  { name: 'Flylogg', url: 'https://flights.hofstad.net/', slug: 'flylogg', status: 'up', uptimeDay: '100.00%', uptimeWeek: '100.00%', uptimeMonth: '100.00%', timeWeek: 200 },
  { name: 'Samlet side', url: 'https://app.hofstad.net/', slug: 'samlet-side', status: 'up' },
  { name: 'Ukjent', url: 'https://example.invalid/', slug: 'ukjent', status: 'down' },
  { name: 'Ødelagt', url: 'ikke en adresse', slug: 'x', status: 'up' },
];

test('grupperer adressene etter vertsnavn og dropper ukjente', () => {
  const g = groupSites(summary, { flylogg: '2026-12-25T10:00:00.000Z' });
  assert.deepEqual(g.map((x) => x.id), ['hofstad', 'flights', 'wx', 'app']);
  assert.equal(g[0].checks.length, 1);
  assert.equal(g[0].checks[0].uptime.week, 99.5);
  assert.equal(g[1].checks[0].changed, '2026-12-25T10:00:00.000Z');
  assert.equal(g[2].checks.length, 0);
});

test('leser lastUpdated fra historikken', () => {
  assert.equal(lastUpdatedFrom('url: x\nstatus: up\nlastUpdated: 2026-12-25T02:48:44.690Z\n'), '2026-12-25T02:48:44.690Z');
  assert.equal(lastUpdatedFrom('status: up'), null);
});

test('hendelser bare fra issues merket status, uten pull requests', () => {
  const i = incidentsFrom([
    { number: 1, title: '🛑 Flylogg is down', state: 'closed', labels: [{ name: 'status' }], created_at: 'a', closed_at: 'b', html_url: 'https://github.com/hofstadnet/status/issues/1' },
    { number: 2, title: 'PR', state: 'open', labels: [{ name: 'status' }], pull_request: {} },
    { number: 3, title: 'Annet', state: 'open', labels: [] },
    { number: 4, title: 'Lenke', state: 'open', labels: [{ name: 'status' }], html_url: 'javascript:alert(1)' },
  ]);
  assert.deepEqual(i.map((x) => x.number), [1, 4]);
  assert.equal(i[1].url, null);
});

test('den åpne oversikten viser bare nivåer, og stille tjenester som problem', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  const upptime = { at: now - 60000, value: { groups: groupSites(summary), incidents: [], last_run: '2026-12-25T09:00:00Z' } };
  const s = openSummary(upptime, { flights: 'ok', wx: 'silent' }, { now, reserveUrl: 'https://example.invalid/' });
  const byId = Object.fromEntries(s.groups.map((g) => [g.id, g]));
  assert.equal(byId.hofstad.level, 'up');
  assert.equal(byId.flights.level, 'up');
  assert.equal(byId.wx.level, 'degraded');
  assert.equal(byId.wx.health, 'silent');
  assert.equal(s.overall, 'degraded');
  assert.equal(s.upptime.stale, false);
  assert.ok(!JSON.stringify(s).includes('jobs'));
});

test('uten resultater fra Upptime er statusen ukjent og gammel', () => {
  const s = openSummary(null, { flights: 'ok', wx: 'ok' }, { now: 0 });
  assert.equal(s.upptime.stale, true);
  assert.equal(s.groups.find((g) => g.id === 'hofstad').level, 'unknown');
});

test('andel i orden fra loggen, med stille perioder som feil', () => {
  const m = 60000;
  const rows = [{ received: 0, state: 'ok' }, { received: 5 * m, state: 'ok' }, { received: 10 * m, state: 'down' }];
  // 0–10 min ok, 10–15 nede, 15–60 stille
  assert.equal(okShare(rows, 0, 60 * m), Math.round((10 / 60) * 1e4) / 1e4);
  assert.equal(okShare([], 0, 60 * m), 0);
});

test('sjekkene er gamle når siste kjøring i GitHub er over 12 timer gammel, selv om hentingen er fersk', () => {
  const now = Date.parse('2026-12-25T20:00:00Z');
  const fresh = { at: now - 60000, value: { groups: groupSites(summary), incidents: [], last_run: '2026-12-25T02:48:00Z' } };
  assert.equal(openSummary(fresh, {}, { now }).upptime.stale, true);
  assert.equal(openSummary({ ...fresh, value: { ...fresh.value, last_run: '2026-12-25T15:00:00Z' } }, {}, { now }).upptime.stale, false);
  assert.equal(openSummary({ ...fresh, value: { ...fresh.value, last_run: null } }, {}, { now }).upptime.stale, true);
});

test('leser siste kjøring fra svaret til GitHub', () => {
  assert.equal(lastRunFrom({ workflow_runs: [{ run_started_at: '2026-12-25T18:00:00Z' }] }), '2026-12-25T18:00:00.000Z');
  assert.equal(lastRunFrom({ workflow_runs: [] }), null);
  assert.equal(lastRunFrom(null), null);
});

test('luftrom som melder én gang i timen, er i orden hele døgnet, og stille først når en rapport uteblir', async () => {
  const { shownState, silentAfter } = await import('../../src/contract.js');
  const h = 3600 * 1000;
  const rows = Array.from({ length: 25 }, (_, i) => ({ received: i * h, state: 'ok' }));
  assert.equal(okShare(rows, 0, 24 * h, silentAfter('airspace')), 1);
  // Uten rapporten kl. 12 er tjenesten stille fra 12:15 til 13:00
  const gap = rows.filter((r) => r.received !== 12 * h);
  assert.equal(okShare(gap, 0, 24 * h, silentAfter('airspace')), Math.round(((24 * 60 - 45) / (24 * 60)) * 1e4) / 1e4);
  assert.equal(shownState(1, 'ok', 50 * 60 * 1000, 'airspace'), 'ok');
  assert.equal(shownState(1, 'ok', 76 * 60 * 1000, 'airspace'), 'silent');
  // De som melder hvert 5. minutt, beholder den strenge grensen
  assert.equal(shownState(1, 'ok', 16 * 60 * 1000, 'wx'), 'silent');
});

test('uten ferske sjekker fra noen kilde er statusen ukjent, med siste kjente status ved siden av', () => {
  const now = Date.parse('2026-12-25T20:00:00Z');
  const old = { at: now - 60000, value: { groups: groupSites(summary), incidents: [], last_run: '2026-12-25T02:48:00Z' } };
  const s = openSummary(old, { flights: 'ok', wx: 'ok' }, { now, probes: { at: now - 3600 * 1000, value: { checks: {} } } });
  assert.equal(s.overall, 'unknown');
  assert.equal(s.last_known, 'up');
  assert.ok(s.groups.every((g) => g.level === 'unknown' && g.reach === 'unknown'));
  assert.equal(s.groups.find((g) => g.id === 'hofstad').last_known, 'up');
});

test('avvik mellom sjekken herfra og sjekken utenfra synes', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  const upptime = { at: now - 60000, value: { groups: groupSites(summary), incidents: [], last_run: '2026-12-25T11:00:00Z' } };
  const probes = { at: now - 60000, value: { checks: { 'hofstad-net': { status: 'down', uptime: {}, time_ms: {}, since: null, checked: null } } } };
  const s = openSummary(upptime, { flights: 'ok', wx: 'ok' }, { now, probes });
  assert.equal(s.groups.find((g) => g.id === 'hofstad').disagree, true);
  assert.equal(s.groups.find((g) => g.id === 'flights').disagree, false);
  assert.equal(s.last_known, null);
});
