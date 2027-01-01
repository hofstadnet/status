import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saturation, trend, daysToLimit, monthDays, billingPeriod, fetchUsage, accessSeats, manual, PLAN, SERVICES, sumAt } from '../../src/usage.js';

const DAY = 864e5;
const now = Date.UTC(2026, 11, 26, 12);
const day = (n) => new Date(now - n * DAY).toISOString().slice(0, 10);

function usage() {
  const written = {}, read = {}, req = {}, bytes = {};
  for (let i = 0; i <= 30; i++) { written[day(i)] = 1000; read[day(i)] = 5000; req[day(i)] = 200; bytes[day(i)] = 1e9 + (30 - i) * 1e7; }
  written[day(2)] = 2_000_000; // engangsjobb
  return { at: now, d1: { 'db-a': { bytes: 3e8, written, read }, 'db-b': { bytes: 1e6, written: {}, read: {} } }, workers: { 'w-a': { requests: req, errors: {} } },
    r2: { 'bucket-a': { bytes, objects: {} } }, r2ops: { a: { [day(1)]: 10 }, b: { [day(1)]: 100 } } };
}

test('monthDays teller dagene hittil og dem som er igjen', () => {
  const m = monthDays(now);
  assert.equal(m.days.length, 26);
  assert.equal(m.left, 5);
  assert.equal(m.days[0], '2026-12-01');
});

test('trend og daysToLimit gir vekst og usikkerhet, og ingen anslag med kort historikk', () => {
  const t = trend([[0, 1], [1, 2], [2, 3]]);
  assert.equal(t.slope, 1);
  assert.equal(t.r2, 1);
  assert.equal(daysToLimit([1, 2, 3], 10).days, null);
  const f = daysToLimit([1, 2, 3, 4, 5, 6, 7, 8], 18);
  assert.equal(f.days, 10);
  assert.equal(daysToLimit([5, 5, 5, 5, 5, 5, 5], 10).days, null);
});

test('saturation regner brukt, anslag og andel, og skiller fast drift fra engangsjobber', () => {
  const s = saturation(usage(), now);
  const w = s.items.find((x) => x.id === 'd1_rows_written');
  assert.equal(w.used, 25 * 1000 + 2_000_000);
  assert.ok(w.projected > w.used);
  assert.equal(w.limit, 50e6);
  const a = s.writers.find((x) => x.name === 'db-a');
  assert.equal(a.steady_per_day, 1000);
  assert.equal(a.one_off, 2_000_000 - 1000);
  const big = s.items.find((x) => x.id === 'd1_db_max');
  assert.equal(big.what, 'db-a');
  const r2 = s.items.find((x) => x.id === 'r2_storage');
  assert.ok(r2.forecast.days > 0 && r2.forecast.r2 > 0.99);
  assert.equal(s.days.length, 30);
  assert.equal(saturation(null), null);
});

test('fetchUsage henter bare tall og egne navn, og gjør ingenting uten token', async () => {
  assert.equal(await fetchUsage({}), null);
  const calls = [], bodies = [];
  const fetcher = async (url, opt) => {
    calls.push(url);
    if (url.endsWith('/graphql')) {
      bodies.push(JSON.parse(opt.body));
      return new Response(JSON.stringify({ data: { viewer: { accounts: [{
        d1: [{ sum: { rowsRead: 10, rowsWritten: 5 }, dimensions: { date: '2026-12-25', databaseId: 'u1' } }, { sum: { rowsRead: 1, rowsWritten: 1 }, dimensions: { date: '2026-12-25', databaseId: 'gone' } }],
        w: [{ sum: { requests: 7, errors: 0, cpuTimeUs: 12000 }, dimensions: { date: '2026-12-25', scriptName: 'w-a' } }, { sum: { requests: 1, errors: 0 }, dimensions: { date: '2026-12-25', scriptName: '__unknown__' } }],
        r2: [{ max: { payloadSize: 99, objectCount: 2 }, dimensions: { date: '2026-12-25', bucketName: 'b' } }],
        ops: [{ sum: { requests: 3 }, dimensions: { date: '2026-12-25', actionType: 'PutObject' } }, { sum: { requests: 4 }, dimensions: { date: '2026-12-25', actionType: 'GetObject' } }],
      }] } } }));
    }
    if (url.includes('/access/users')) {
      return new Response(JSON.stringify({ result: [{ email: 'a@example.invalid', access_seat: true }, { email: 'b@example.invalid', access_seat: false }] }));
    }
    if (url.includes('/workers/observability/usage')) {
      return new Response(JSON.stringify({ result: { breakdown: [{ bin: '2026-12-25 00:00:00', service: 'w-a', count: 3, eventSize: 900 }, { bin: '2026-12-25 00:00:00', service: 'w-a', count: 1, eventSize: 100 }, { bin: 'x', service: 'w-a', count: 1, eventSize: 5 }] } }));
    }
    return new Response(JSON.stringify({ result: [{ uuid: 'u1', name: 'db-a', file_size: 1234 }, { uuid: 'u2', name: 'bad name<>', file_size: 1 }] }));
  };
  const u = await fetchUsage({ CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'acc' }, { now, fetcher });
  assert.equal(calls.length, 5);
  // Summen for kontoen spørres for seg fra periodestart: over 31 dager gir Analytics bare et utvalg
  const tot = bodies.find((b) => b.query.includes('d1t:') && !b.query.includes('databaseId'));
  assert.equal(tot.variables.s, billingPeriod(now, u.billing.start_day).start);
  assert.deepEqual(u.access, { seats: 1 });
  assert.ok(!JSON.stringify(u).includes('example.invalid'));
  assert.equal(u.workers['w-a'].cpu_ms['2026-12-25'], 12);
  assert.deepEqual(u.logs['w-a'], { events: { '2026-12-25': 4 }, bytes: { '2026-12-25': 1000 } });
  // Skrivingen i en slettet database faktureres også, og føres samlet uten id
  assert.deepEqual(Object.keys(u.d1), ['db-a', 'slettede-databaser']);
  assert.equal(u.d1['slettede-databaser'].written['2026-12-25'], 1);
  assert.ok(!JSON.stringify(u).includes('gone'));
  assert.deepEqual(u.billing, { start_day: 1, from_billing: false });
  assert.equal(u.d1['db-a'].written['2026-12-25'], 5);
  assert.deepEqual(Object.keys(u.workers), ['w-a']);
  assert.equal(u.r2ops.a['2026-12-25'], 3);
  assert.equal(u.r2ops.b['2026-12-25'], 4);
  assert.equal(u.stale, undefined, 'alt svarte');

  // Lista over databasene svarer 503 (T27): tallene for D1 fra forrige måling beholdes og merkes, ikke en tom del
  const down = async (url, opt) => (url.includes('/d1/database') || url.includes('/observability/') ? new Response('nede', { status: 503 }) : fetcher(url, opt));
  const v = await fetchUsage({ CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'acc' }, { now: now + 36e5, fetcher: down, prev: u });
  assert.deepEqual(v.d1, u.d1);
  assert.deepEqual(v.logs, u.logs);
  assert.deepEqual(v.stale, { d1: now, logs: now });
  // Neste gang den også feiler, er tallene fortsatt fra første måling
  const w = await fetchUsage({ CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'acc' }, { now: now + 72e5, fetcher: down, prev: v });
  assert.deepEqual(w.stale, { d1: now, logs: now });
  // Uten forrige måling er D1 ukjent, ikke null
  const x = await fetchUsage({ CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'acc' }, { now, fetcher: down });
  assert.deepEqual(x.stale, { d1: null });
  assert.equal(x.logs, null);
  // Feiler den igjen etter en kald start, er D1 fortsatt aldri målt: tiden for forrige forsøk er ikke en måling (F23)
  const x2 = await fetchUsage({ CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'acc' }, { now: now + 36e5, fetcher: down, prev: x });
  assert.deepEqual(x2.stale, { d1: null });
  const sat = saturation(x2, now + 36e5);
  assert.ok(!sat.items.some((i) => i.id.startsWith('d1_')), 'ingen null i forbruk for D1');
  assert.ok(sat.manual.some((m) => m.service === 'D1' && m.state === 'missing'));
  // Så svarer den: tallene er ferske igjen
  const x3 = await fetchUsage({ CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'acc' }, { now: now + 72e5, fetcher, prev: x2 });
  assert.equal(x3.stale, undefined);
  assert.ok(saturation(x3, now + 72e5).items.some((i) => i.id === 'd1_storage'));
  // En vellykket, tom liste er ikke usikker: skrivingen som finnes, føres som slettede databaser
  const empty = async (url, opt) => (url.includes('/d1/database') ? new Response(JSON.stringify({ result: [] })) : fetcher(url, opt));
  const y = await fetchUsage({ CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'acc' }, { now, fetcher: empty });
  assert.deepEqual([Object.keys(y.d1), y.stale], [['slettede-databaser'], undefined]);
});

test('fetchUsage spør om høyst 31 dager, som Analytics tillater', async () => {
  let vars;
  const fetcher = async (url, opt) => {
    if (url.endsWith('/graphql')) { vars = JSON.parse(opt.body).variables; return new Response(JSON.stringify({ data: { viewer: { accounts: [{}] } } })); }
    return new Response(JSON.stringify({ result: [] }));
  };
  await fetchUsage({ CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'a' }, { now, fetcher });
  assert.ok((Date.parse(vars.e) - Date.parse(vars.s)) / DAY <= 31);
});

test('accessSeats teller plassene over flere sider og sier fra når rettigheten mangler', async () => {
  const page = (n, seat) => Array.from({ length: n }, () => ({ access_seat: seat }));
  let i = 0;
  const two = async () => new Response(JSON.stringify({ result: i++ === 0 ? page(100, true) : page(3, true) }));
  assert.deepEqual(await accessSeats('acc', {}, two), { seats: 103 });
  assert.deepEqual(await accessSeats('acc', {}, async () => new Response('{}', { status: 403 })), { seats: null, missing: 'right' });
  assert.equal(await accessSeats('acc', {}, async () => new Response('{}', { status: 500 })), null);
  assert.equal(await accessSeats('acc', {}, async () => { throw new Error('nett'); }), null);
});

test('saturation har CPU, logger og Access, gruppert per tjeneste i fast rekkefølge', () => {
  const u = usage();
  u.workers['w-a'].cpu_ms = { [day(1)]: 1_000_000 };
  u.logs = { 'w-a': { events: {}, bytes: { [day(1)]: 2e9 } } };
  u.access = { seats: 4 };
  const s = saturation(u, now);
  const ids = s.items.map((x) => x.id);
  for (const id of ['workers_cpu', 'logs_ingest', 'logs_storage', 'access_seats']) assert.ok(ids.includes(id), id);
  assert.equal(s.items.find((x) => x.id === 'access_seats').share, 4 / 50);
  assert.equal(s.items.find((x) => x.id === 'logs_storage').used, 2e9);
  const order = s.items.map((x) => SERVICES.indexOf(x.service));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(s.items.every((x) => PLAN[x.id].service === x.service));
  assert.ok(!s.manual.some((m) => m.service === 'Access'));
});

test('manual sier hva som ikke hentes, og hvilken tilgang som trengs', () => {
  const m = manual({ logs: null, access: { seats: null, missing: 'right' } }, [{ name: 'wx-backup', bytes: 2e9 }, { name: 'annen', bytes: 9e9 }]);
  assert.match(m.find((x) => x.service === 'Access').need, /Access: Users Read/);
  assert.ok(m.find((x) => x.service === 'Logger'));
  const b2 = m.find((x) => x.service === 'Backblaze B2');
  assert.equal(b2.used, 2e9);
  assert.equal(b2.share, 0.2);
  assert.ok(m.every((x) => ['estimate', 'free', 'info', 'missing'].includes(x.state) && x.need && x.limit));
  assert.ok(m.every((x) => SERVICES.includes(x.service)));
});

test('lagringen i R2 tar med bøtter uten tall den siste dagen', () => {
  const a = { '2026-12-27': 9e9, '2026-12-28': 9.2e9 };
  const b = { '2026-12-26': 1e9, '2026-12-27': 2e9 };
  const gammel = { '2026-12-01': 5e9 };
  assert.equal(sumAt([a, b, gammel], '2026-12-28'), 11.2e9);
  assert.equal(sumAt([a, b], '2026-12-26'), 1e9);
  assert.equal(sumAt([gammel], '2026-12-28'), null);
});

test('billingDay: startdagen fra Cloudflare med nøkkelen, ellers fra oppsettet', async () => {
  const { billingDay } = await import('../../src/usage.js');
  assert.deepEqual(await billingDay({ BILLING_DAY: '22' }, 'acc'), { start_day: 22, from_billing: false });
  const ok = async () => new Response(JSON.stringify({ result: { subscriptions: [{ billing_cycle_anchor_timestamp: '2026-12-22T09:14:00Z' }, { billing_cycle_anchor_timestamp: '2020-01-01T00:00:00Z', end_timestamp: '2021-01-01T00:00:00Z' }] } }));
  assert.deepEqual(await billingDay({ BILLING_DAY: '1', CF_BILLING_TOKEN: 't' }, 'acc', ok), { start_day: 22, from_billing: true });
  const no = async () => new Response('nei', { status: 403 });
  assert.deepEqual(await billingDay({ BILLING_DAY: '22', CF_BILLING_TOKEN: 't' }, 'acc', no), { start_day: 22, from_billing: false });
});
