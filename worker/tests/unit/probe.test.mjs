import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TARGETS, FAILS_DOWN, MIN_LONG_N, probeOne, nextState, statusOf, rollup } from '../../src/probe.js';
import { openSummary } from '../../src/open.js';

test('adressene er de samme som i .upptimerc.yml, uten statussiden selv', () => {
  const yml = readFileSync(new URL('../../../.upptimerc.yml', import.meta.url), 'utf8');
  const urls = [...yml.matchAll(/^\s+url: (\S+)/gm)].map((m) => m[1]).filter((u) => !u.startsWith('https://status.hofstad.net'));
  assert.deepEqual(TARGETS.map((t) => t.url).sort(), urls.sort());
  assert.equal(new Set(TARGETS.map((t) => t.slug)).size, TARGETS.length);
});

test('lenkene i menyen på reservesiden virker under baseUrl', () => {
  const yml = readFileSync(new URL('../../../.upptimerc.yml', import.meta.url), 'utf8');
  const base = yml.match(/^\s+baseUrl: (\S+)/m)[1];
  const hrefs = [...yml.matchAll(/^\s+href: (\S+)/gm)].map((m) => m[1]);
  assert.ok(hrefs.length > 0);
  // En lenke som starter med / går til roten av GitHub Pages (404), ikke til reservesiden
  for (const h of hrefs) assert.ok(!h.startsWith('/') || h.startsWith(`${base}/`), h);
  assert.ok(hrefs.includes(`https://hofstadnet.github.io${base}/`));
});

const res = (status, body = '') => new Response(body, { status });

test('probeOne: 2xx er i orden, 5xx og nettverksfeil er feil', async () => {
  const t = { slug: 'x', url: 'https://example.invalid/' };
  assert.equal((await probeOne(t, { fetcher: async () => res(200) })).ok, true);
  const bad = await probeOne(t, { fetcher: async () => res(500) });
  assert.deepEqual([bad.ok, bad.code], [false, 500]);
  const net = await probeOne(t, { fetcher: async () => { throw new TypeError('nett'); } });
  assert.deepEqual([net.ok, net.code], [false, 0]);
});

test('probeOne: krever teksten når expect er satt', async () => {
  const t = { slug: 'x', url: 'https://example.invalid/h', expect: '"ok":true' };
  const good = await probeOne(t, { fetcher: async () => res(200, '{"ok":true}') });
  assert.deepEqual([good.ok, good.warn], [true, false]);
  const job = await probeOne(t, { fetcher: async () => res(200, '{"ok":false}') });
  assert.deepEqual([job.ok, job.warn], [true, true]);
});

test('nede først etter to feil på rad, og since følger tilstanden', () => {
  const slug = TARGETS[0].slug;
  const ok = { ok: true, code: 200, ms: 50 };
  const bad = { ok: false, code: 500, ms: 10 };
  let s = nextState(null, { [slug]: ok }, 1000);
  assert.equal(statusOf(s[slug]), 'up');
  assert.equal(s[slug].since, 1000);
  s = nextState(s, { [slug]: bad }, 2000);
  assert.equal(statusOf(s[slug]), 'up');
  assert.equal(s[slug].since, 1000);
  s = nextState(s, { [slug]: bad }, 3000);
  assert.equal(s[slug].fails, FAILS_DOWN);
  assert.equal(statusOf(s[slug]), 'down');
  assert.equal(s[slug].since, 3000);
  assert.equal(s[slug].last_ok, 1000);
  s = nextState(s, { [slug]: ok }, 4000);
  assert.equal(statusOf(s[slug]), 'up');
  assert.equal(s[slug].since, 4000);
});

test('svarer, men melder feil: problem, ikke nede', () => {
  const slug = TARGETS[0].slug;
  const warn = { ok: true, warn: true, code: 200, ms: 50 };
  let s = nextState(null, { [slug]: warn }, 1000);
  s = nextState(s, { [slug]: warn }, 2000);
  assert.equal(statusOf(s[slug]), 'degraded');
  assert.equal(s[slug].since, 1000);
  s = nextState(s, { [slug]: { ok: true, warn: false, code: 200, ms: 50 } }, 3000);
  assert.equal(statusOf(s[slug]), 'up');
  assert.equal(s[slug].since, 3000);
});

test('omdirigering til en annen vert er problem, innen samme vert i orden', async () => {
  const t = { slug: 'x', url: 'https://example.invalid/' };
  const away = await probeOne(t, { fetcher: async () => new Response(null, { status: 302, headers: { Location: 'https://login.example.test/' } }) });
  assert.deepEqual([away.ok, away.warn], [true, true]);
  const same = await probeOne(t, { fetcher: async () => new Response(null, { status: 301, headers: { Location: '/en/' } }) });
  assert.deepEqual([same.ok, same.warn], [true, false]);
  // Forsiden til Flylogg sender videre til den samlede siden: i orden, men ikke videre til innloggingen
  const fl = { slug: 'flylogg', url: 'https://flights.hofstad.net/', moved: ['app.hofstad.net'] };
  const moved = await probeOne(fl, { fetcher: async () => new Response(null, { status: 302, headers: { Location: 'https://app.hofstad.net/flylogg/' } }) });
  assert.deepEqual([moved.ok, moved.warn], [true, false]);
  const login = await probeOne(fl, { fetcher: async () => new Response(null, { status: 302, headers: { Location: 'https://login.example.test/' } }) });
  assert.deepEqual([login.ok, login.warn], [true, true]);
});

test('måned og år vises ikke før det finnes et døgn med målinger', () => {
  // Én feilet runde og tre i orden skal ikke gi 0 % for 30 d
  assert.deepEqual(rollup([{ slug: 'a', n: 4, ok: 3, ms_sum: 300, ms_n: 3 }], MIN_LONG_N).a, { uptime: null, ms: null });
  assert.equal(rollup([{ slug: 'a', n: MIN_LONG_N, ok: MIN_LONG_N - 1, ms_sum: 0, ms_n: 0 }], MIN_LONG_N).a.uptime, 99.65);
});

test('rollup gir prosent og snittsvartid', () => {
  const r = rollup([{ slug: 'a', n: 4, ok: 3, ms_sum: 300, ms_n: 3 }, { slug: 'b', n: 0, ok: 0, ms_sum: 0, ms_n: 0 }]);
  assert.deepEqual(r.a, { uptime: 75, ms: 100 });
  assert.deepEqual(r.b, { uptime: null, ms: null });
});

const upptime = (status) => ({ at: Date.now(), value: { last_run: new Date().toISOString(), incidents: [], groups: [
  { id: 'hofstad', name: 'hofstad.net', url: 'https://hofstad.net/', service: null, checks: [
    { name: 'hofstad.net', slug: 'hofstad-net', url: 'https://hofstad.net/', status, uptime: { month: 99 }, time_ms: { week: 100 }, changed: null },
  ] },
] } });
const probes = (status, at = Date.now()) => ({ at, value: { at, checks: { 'hofstad-net': {
  status, since: null, checked: new Date(at).toISOString(), uptime: { day: 100, week: 100, month: 100, year: 100 }, time_ms: { now: 40, day: 40, week: 40, month: 40 },
} } } });

test('ferske egne sjekker går foran Upptime, og Upptime står under outside', () => {
  const s = openSummary(upptime('up'), {}, { probes: probes('down') });
  const c = s.groups[0].checks[0];
  assert.equal(c.status, 'down');
  assert.equal(c.source, 'cloudflare');
  assert.equal(c.outside.status, 'up');
  assert.equal(s.groups[0].level, 'down');
  assert.equal(s.probes.stale, false);
});

test('gamle egne sjekker brukes ikke', () => {
  const s = openSummary(upptime('up'), {}, { probes: probes('down', Date.now() - 60 * 60 * 1000) });
  assert.equal(s.groups[0].checks[0].status, 'up');
  assert.equal(s.groups[0].checks[0].source, 'github');
  assert.equal(s.probes.stale, true);
});

test('uten Upptime bygges adressene fra listen i probe.js', () => {
  const s = openSummary(null, {}, { probes: probes('up') });
  const g = s.groups.find((x) => x.id === 'hofstad');
  assert.ok(g.checks.length >= 1);
  assert.equal(g.checks.find((c) => c.slug === 'hofstad-net').status, 'up');
});
