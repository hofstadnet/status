// Alarmene (src/alarms.js): hva som gir alarm, når det sendes e-post, påminnelsen og kvotene. Oppdiktede tjenester,
// jobber og adresser på example.invalid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect, quotaAlarms, advance, runAlarms, alarmsView, stopAfter, failGrace, levelOf, mailText, GRACE_MS, MAIL_EVERY_MS, SOURCES_GRACE_MS, DEGRADED_GRACE_MS } from '../../src/alarms.js';
import { ensureSchema, putKv, getKv, saveReport } from '../../src/store.js';
import { alerts } from '../../src/produkt.js';

async function memoryD1() {
  const { DatabaseSync } = await import('node:sqlite');
  const sql = new DatabaseSync(':memory:');
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    run: async () => { const r = sql.prepare(q).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
    all: async () => ({ results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }),
    first: async () => { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
  });
  return { prepare: (q) => stmt(q), batch: async (l) => Promise.all(l.map((x) => x.run())), exec: async (q) => sql.exec(q), sql };
}

const H = 3600e3, MIN = 60e3;
const NOW = Date.parse('2027-01-10T05:02:00Z');
const iso = (t) => new Date(t).toISOString();
const snap = (service, at, { state = 'ok', jobs = [] } = {}) => ({
  schema: 'hofstadnet-status/1', service, version: null, at: iso(at), ok: state === 'ok', state,
  jobs: Object.fromEntries(jobs.map((j) => [j.id, j.state])), detail: { jobs },
});
const row = (service, received, s) => ({ service, received, state: s.state, observed: Date.parse(s.at), report: s });

test('takten gir når en jobb har stoppet, og hvor lenge en feil får stå', () => {
  assert.equal(stopAfter(1), 2 * H + 15 * MIN);
  assert.equal(stopAfter(24), 48 * H + 15 * MIN);
  assert.equal(stopAfter(0.08), H + 0.08 * H + 15 * MIN);
  assert.equal(failGrace(0.25), GRACE_MS);
  assert.equal(failGrace(1), H + 10 * MIN);
  assert.equal(failGrace(26), 6 * H);
  assert.equal(failGrace(null), H);
});

test('en jobb som døde for tre døgn siden, er stoppet selv om rapportene kommer (Luftrom 28.12.–1.1.)', () => {
  const s = snap('luft', NOW - 5 * MIN, { state: 'degraded', jobs: [
    { id: 'soner', state: 'failed', last_at: iso(NOW - 72 * H), every_h: 1, error: '1 land feilet' },
    { id: 'meldinger', state: 'ok', last_at: iso(NOW - 5 * MIN), every_h: 0.08 },
  ] });
  const out = collect({ rows: [row('luft', NOW - 5 * MIN, s)], services: ['luft'], now: NOW });
  assert.deepEqual(out.map((a) => a.key), ['job:luft:soner:stopped']);
  assert.equal(out[0].grace, 0);
  assert.match(out[0].note, /1 land feilet/);
});

test('stille og nede tjenester, og jobber som feiler eller er sene', () => {
  const rows = [
    row('a', NOW - 40 * MIN, snap('a', NOW - 40 * MIN, { jobs: [{ id: 'x', state: 'failed', last_at: iso(NOW - 41 * MIN) }] })),
    row('b', NOW - MIN, snap('b', NOW - MIN, { state: 'down', jobs: [{ id: 'y', state: 'late', ok_at: iso(NOW - 9 * H) }, { id: 'z', state: 'never' }] })),
  ];
  const out = collect({ rows, services: ['a', 'b', 'c'], now: NOW });
  // a er stille, og jobbene i en gammel rapport teller ikke. c har aldri meldt seg og gir ikke alarm.
  assert.deepEqual(out.map((a) => a.key), ['svc:a:silent', 'svc:b:down', 'job:b:y:late']);
  // Bare tilstandene i jobs (uten detail) teller også
  const bare = { ...snap('b', NOW - MIN), jobs: { q: 'failed' }, detail: null };
  assert.deepEqual(collect({ rows: [row('b', NOW - MIN, bare)], services: ['b'], now: NOW }).map((a) => a.key), ['job:b:q:failed']);
});

test('for få ferske kilder gir alarm etter en time, og «redusert» uten annen grunn etter tre (Været 1.1.2027)', () => {
  const src = (fresh, total, state = 'degraded') => ({ ...snap('w', NOW - MIN, { state }), sources: { total, fresh } });
  const one = (s) => collect({ rows: [row('w', NOW - MIN, s)], services: ['w'], now: NOW });
  const low = one(src(17, 47));
  assert.deepEqual(low.map((a) => [a.key, a.tone, a.grace]), [['svc:w:sources', 'bad', SOURCES_GRACE_MS]]);
  assert.match(low[0].note, /17 av 47/);
  // 80 % eller mer er i orden, og uten påslåtte kilder er det ingenting å si
  assert.deepEqual(one(src(40, 50, 'ok')), []);
  assert.deepEqual(one(src(0, 0, 'ok')), []);
  // «Redusert» med alle kildene ferske og ingen jobber som feiler: egen, svakere alarm med årsaken fra rapporten
  const deg = one(src(50, 50));
  assert.deepEqual(deg.map((a) => [a.key, a.tone, a.grace]), [['svc:w:degraded', 'warn', DEGRADED_GRACE_MS]]);
  // En jobb som feiler, forklarer «redusert», så den generelle kommer ikke i tillegg
  const job = { ...src(50, 50), jobs: { q: 'failed' }, detail: null };
  assert.deepEqual(one(job).map((a) => a.key), ['job:w:q:failed']);
});

test('kvotene gir ett nivå om gangen ved 70, 85 og 95 %, av det som er brukt', () => {
  assert.equal(levelOf(0.69), null); assert.equal(levelOf(0.7), 0.7); assert.equal(levelOf(0.9), 0.85); assert.equal(levelOf(1.2), 0.95);
  const sat = { items: [
    { id: 'rows', label: 'Skrevne rader', per: 'month', limit: 100, used: 72, projected: 110 },
    { id: 'disk', label: 'Lagring', per: 'now', limit: 10, used: 9.6, projected: null },
    { id: 'reads', label: 'Leste rader', per: 'month', limit: 100, used: 10, projected: 20 },
  ], manual: [{ service: 'B2', label: 'Kopien', state: 'estimate', share: 0.9 }, { state: 'free' }] };
  const out = quotaAlarms(sat, NOW);
  assert.deepEqual(out.map((a) => a.key), ['quota:rows:2027-01:70', 'quota:disk:now:95', 'quota:offsite:now:85']);
  assert.match(out[0].note, /110 % ved periodeslutt/);
  assert.equal(out[1].tone, 'bad');
});

test('e-post når noe nytt har vart ventetiden, ikke igjen før det er rettet, og «i orden igjen» etterpå', async () => {
  const db = await memoryD1(); await ensureSchema(db);
  const mails = [];
  const env = { STATUS_DB: db, EMAIL: { send: async (m) => { mails.push(m); } }, ALERT_FROM: 'status@example.invalid', ALERT_TO: 'eier@example.invalid', STATUS_HOSTNAME: 'status.example.invalid' };
  const failing = (t) => snap('svc', t, { state: 'degraded', jobs: [{ id: 'hent', state: 'failed', last_at: iso(t - MIN), every_h: 0.25, error: 'tidsfrist' }] });
  let t = NOW;
  await saveReport(db, failing(t), t);
  let out = await runAlarms(env, ['svc'], t);
  assert.equal(out.sent, 0, 'ventetiden er ikke gått');
  t += GRACE_MS; await saveReport(db, failing(t), t);
  out = await runAlarms(env, ['svc'], t);
  assert.equal(out.sent, 1);
  assert.match(mails[0].subject, /Jobben «hent» i svc feiler/);
  assert.match(mails[0].text, /tidsfrist/);
  assert.match(mails[0].text, /https:\/\/status\.example\.invalid\/#\/avansert\/jobber/);
  assert.doesNotMatch(mails[0].text, /eier@/);
  // Samme feil neste runde: ingen ny e-post
  t += 5 * MIN; await saveReport(db, failing(t), t);
  assert.equal((await runAlarms(env, ['svc'], t)).sent, 0);
  // Varsler på Konto: bare eieren
  const view = await alarmsView(env, ['svc'], t);
  assert.equal(view.length, 1); assert.ok(view[0].sent);
  const owner = alerts({ owner: true }, view);
  assert.equal(owner.items[0].category, 'drift'); assert.equal(owner.items[0].tone, 'bad'); assert.equal(owner.part, 'status');
  assert.deepEqual(alerts({ owner: false }, view).items, []);
  // Rettet: én e-post om at det er i orden igjen, når det har gått nok tid siden forrige
  t += MAIL_EVERY_MS; await saveReport(db, snap('svc', t, { jobs: [{ id: 'hent', state: 'ok', last_at: iso(t), every_h: 0.25 }] }), t);
  out = await runAlarms(env, ['svc'], t);
  assert.equal(out.sent, 1);
  assert.match(mails[1].subject, /i orden igjen/);
  t += 5 * MIN;
  assert.equal((await runAlarms(env, ['svc'], t)).sent, 0);
  assert.equal(mails.length, 2);
});

test('påminnelse kl. 07 UTC om det som fortsatt står åpent, én gang om dagen', async () => {
  const db = await memoryD1(); await ensureSchema(db);
  const mails = [];
  const env = { STATUS_DB: db, EMAIL: { send: async (m) => { mails.push(m); } }, ALERT_FROM: 'status@example.invalid', ALERT_TO: 'eier@example.invalid' };
  const stopped = (t) => snap('svc', t, { jobs: [{ id: 'natt', state: 'ok', last_at: iso(NOW - 80 * H), every_h: 24 }] });
  let t = NOW; // 05:02 UTC
  await saveReport(db, stopped(t), t);
  assert.equal((await runAlarms(env, ['svc'], t)).sent, 1, 'stoppet gir e-post med en gang');
  t = Date.parse('2027-01-10T07:01:00Z'); await saveReport(db, stopped(t), t);
  assert.equal((await runAlarms(env, ['svc'], t)).sent, 1);
  assert.match(mails[1].subject, /fortsatt åpent/);
  t += 5 * MIN; await saveReport(db, stopped(t), t);
  assert.equal((await runAlarms(env, ['svc'], t)).sent, 0);
});

test('kvotene: én e-post per nivå og måned, ikke igjen når bruken går litt ned og opp', () => {
  const sat = (used, per = 'month') => ({ items: [{ id: 'rows', label: 'Rader', per, limit: 100, used, projected: null }], manual: [] });
  const mark = (r, t) => { for (const a of r.due) { r.state.open[a.key].sent = t; if (a.quota) r.state.quota_sent[a.key] = t; } return r.state; };
  let s = null, r;
  r = advance(s, quotaAlarms(sat(72), NOW), NOW); assert.deepEqual(r.due.map((a) => a.key), ['quota:rows:2027-01:70']); s = mark(r, NOW);
  r = advance(s, quotaAlarms(sat(80), NOW), NOW + H); assert.equal(r.due.length, 0); s = r.state;
  r = advance(s, quotaAlarms(sat(86), NOW), NOW + 2 * H); assert.deepEqual(r.due.map((a) => a.key), ['quota:rows:2027-01:85']); s = mark(r, NOW + 2 * H);
  assert.equal(r.fixed.length, 0, 'kvotene sier ikke «i orden igjen»');
  // Ny måned: starter på nytt, og gamle måneder ryddes bort
  const feb = Date.parse('2027-02-01T01:00:00Z');
  r = advance(s, quotaAlarms(sat(71), feb), feb); assert.deepEqual(r.due.map((a) => a.key), ['quota:rows:2027-02:70']);
  assert.ok(!Object.keys(r.state.quota_sent).some((k) => k.includes('2027-01')));
  // Lagring (nå): ikke igjen ved 93 % etter 96 %, men igjen når den har vært godt under
  s = null;
  r = advance(s, quotaAlarms(sat(96, 'now'), NOW), NOW); s = mark(r, NOW);
  r = advance(s, quotaAlarms(sat(93, 'now'), NOW), NOW + H); s = r.state;
  r = advance(s, quotaAlarms(sat(96, 'now'), NOW), NOW + 2 * H); assert.equal(r.due.length, 0); s = r.state;
  r = advance(s, quotaAlarms(sat(80, 'now'), NOW), NOW + 3 * H); s = r.state;
  r = advance(s, quotaAlarms(sat(96, 'now'), NOW), NOW + 4 * H); assert.equal(r.due.length, 1);
  // Faktureringsperioden (22. til 21.): startdagen i nøkkelen, og nøkkelen lever hele perioden
  const per = (used, start) => ({ ...sat(used), period: { start } });
  const jan20 = Date.parse('2027-01-20T12:00:00Z'), jan23 = Date.parse('2027-01-23T12:00:00Z');
  r = advance(null, quotaAlarms(per(72, '2026-12-22'), jan20), jan20); assert.deepEqual(r.due.map((a) => a.key), ['quota:rows:2026-12-22:70']); s = mark(r, jan20);
  r = advance(s, quotaAlarms(per(73, '2026-12-22'), jan20 + H), jan20 + H); assert.equal(r.due.length, 0, 'ikke igjen i samme periode');
  r = advance(r.state, quotaAlarms(per(71, '2027-01-22'), jan23), jan23); assert.deepEqual(r.due.map((a) => a.key), ['quota:rows:2027-01-22:70']);
  assert.ok(!Object.keys(r.state.quota_sent).some((k) => k.includes('2026-12-22')));
});

test('bruken som ikke hentes, og uten e-post satt opp lagres ingenting som sendt', async () => {
  const blind = collect({ rows: [], services: [], usage: { at: NOW - 7 * H }, analytics: true, now: NOW });
  assert.ok(blind.some((a) => a.key === 'usage:blind'));
  assert.equal(collect({ rows: [], services: [], usage: null, analytics: false, now: NOW }).length, 0, 'uten token er det ingen kvoter å passe på');
  const db = await memoryD1(); await ensureSchema(db);
  await saveReport(db, snap('svc', NOW, { jobs: [{ id: 'natt', state: 'ok', last_at: iso(NOW - 80 * H), every_h: 24 }] }), NOW);
  const out = await runAlarms({ STATUS_DB: db }, ['svc'], NOW);
  assert.deepEqual([out.sent, out.mail, out.due], [0, false, 1]);
  const st = (await getKv(db, 'alarms')).value;
  assert.equal(st.open['job:svc:natt:stopped'].sent, null);
});

test('e-posten har ingen adresser utenom siden selv, og sier hvordan det varsles', () => {
  const t = mailText({ STATUS_HOSTNAME: 'status.example.invalid' }, { due: [{ title: 'Jobben «x» i y har stoppet', note: 'Sist kjørt 1.1.', href: '#/avansert/jobber' }] });
  assert.match(t, /70, 85 og 95 %/);
  assert.match(t, /kl\. 08/);
});

test('planlagte jobber i GitHub gir alarm, og putKv-tilstanden blir brukt', async () => {
  const jobs = { offsite: { last_ok: iso(NOW - 40 * H), last: { at: iso(NOW - 40 * H), result: 'success' }, checked: iso(NOW) } };
  const out = collect({ rows: [], services: [], schedules: { at: iso(NOW), jobs }, now: NOW });
  const off = out.find((a) => a.key === 'gh:offsite:stale');
  assert.ok(off); assert.match(off.note, /40 timer/); assert.match(off.url, /^https:\/\/github\.com\/hofstadnet\/operations\/actions\/workflows\/offsite\.yml$/);
  const db = await memoryD1(); await ensureSchema(db);
  await putKv(db, 'schedules', { at: iso(NOW), jobs });
  assert.ok((await alarmsView({ STATUS_DB: db }, [], NOW)).some((a) => a.key === 'gh:offsite:stale'));
});

test('det som bare koster, gir én beskjed til orientering med ventet kostnad, ikke en alarm (R2 1.1.2027)', () => {
  const sat = { items: [
    { id: 'r2_storage', label: 'Lagring i R2', per: 'now', limit: 10e9, used: 12.5e9, projected: null },
    { id: 'workers_cpu', label: 'CPU-tid i Workere', per: 'month', limit: 30e6, used: 9e6, projected: 60e6 },
    { id: 'workers_requests', label: 'Kall til Workere', per: 'month', limit: 10e6, used: 8e6, projected: 9e6 },
    { id: 'd1_db_max', label: 'Største D1-database', per: 'now', limit: 10e9, used: 8.6e9, projected: null },
  ] };
  const out = quotaAlarms(sat, NOW);
  assert.deepEqual(out.map((a) => a.key), ['quota:r2_storage:now:cost', 'quota:workers_cpu:2027-01:cost', 'quota:d1_db_max:now:85']);
  assert.equal(out[0].tone, 'calm'); assert.match(out[0].note, /Ingenting stopper/); assert.match(out[0].note, /0,015 USD per GB/);
  assert.match(out[1].note, /200 % ved periodeslutt/);
  assert.equal(out[2].tone, 'warn'); assert.match(out[2].note, /stopper noe/);
  const mail = mailText({}, { due: out });
  assert.match(mail, /Til orientering \(koster litt, men ingenting stopper\):\n\n- Lagring i R2/);
  assert.match(mail, /trenger at du ser på det:\n\n- Største D1-database/);
});

test('et kvotenivå som ble sendt før det fikk egen kostnadsbeskjed, ryddes bort', () => {
  const sat = { items: [{ id: 'r2_storage', label: 'Lagring i R2', per: 'now', limit: 10e9, used: 12.5e9, projected: null }] };
  const prev = { open: { 'quota:r2_storage:now:95': { first: NOW - H, sent: NOW - H, tone: 'bad', title: 'x' } }, quota_sent: { 'quota:r2_storage:now:95': NOW - H } };
  const r = advance(prev, quotaAlarms(sat, NOW), NOW);
  assert.deepEqual(r.due.map((a) => a.key), ['quota:r2_storage:now:cost']);
  assert.deepEqual(Object.keys(r.state.quota_sent), []);
  assert.deepEqual(r.fixed, []);
});

test('en ny jobb venter på første kjøring, og gir alarm først når den har stått i to runder uten (wx-fc 1.1.2027)', async () => {
  const s = snap('wx', NOW - MIN, { jobs: [{ id: 'fc-a', state: 'never', every_h: 1 }, { id: 'fc-b', state: 'never' }] });
  const rows = [row('wx', NOW - MIN, s)];
  const cur = collect({ rows, services: ['wx'], now: NOW });
  assert.deepEqual(cur.map((a) => a.key), ['job:wx:fc-a:never']);
  assert.equal(cur[0].grace, stopAfter(1));
  let r = advance(null, cur, NOW); assert.equal(r.due.length, 0);
  const at = (t) => [row('wx', t - MIN, snap('wx', t - MIN, { jobs: [{ id: 'fc-a', state: 'never', every_h: 1 }] }))];
  r = advance(r.state, collect({ rows: at(NOW + 2 * H), services: ['wx'], now: NOW + 2 * H }), NOW + 2 * H); assert.equal(r.due.length, 0);
  r = advance(r.state, collect({ rows: at(NOW + 3 * H), services: ['wx'], now: NOW + 3 * H }), NOW + 3 * H); assert.deepEqual(r.due.map((a) => a.key), ['job:wx:fc-a:never']);
  // En jobb som venter, holder ikke «redusert» borte
  const deg = snap('wx', NOW - MIN, { state: 'degraded', jobs: [{ id: 'fc-a', state: 'never', every_h: 1 }] });
  assert.ok(collect({ rows: [row('wx', NOW - MIN, deg)], services: ['wx'], now: NOW }).some((a) => a.key === 'svc:wx:degraded'));
  // Avansert og Varsler: vises ikke som alarm før ventetiden er ute
  const db = await memoryD1(); await ensureSchema(db); await saveReport(db, s, NOW - MIN);
  const view = await alarmsView({ STATUS_DB: db }, ['wx'], NOW);
  assert.equal(view[0].due, false); assert.equal(view[0].wait_first, true);
  assert.deepEqual(alerts({ owner: true }, view).items, []);
  assert.equal(alerts({ owner: true }, [{ ...view[0], due: true }]).items.length, 1);
  assert.equal(alerts({ owner: true }, [{ key: 'quota:r2:now:cost', tone: 'calm', title: 't', since: iso(NOW) }]).items[0].tone, 'calm');
});

test('kostnadsbeskjedene sendes ikke på e-post, andre alarmer gjør', async () => {
  const db = await memoryD1(); await ensureSchema(db);
  const sent = [];
  const env = { STATUS_DB: db, EMAIL: { send: async (m) => sent.push(m) }, ALERT_FROM: 'a@example.invalid', ALERT_TO: 'b@example.invalid' };
  await putKv(db, 'alarms', { open: {}, quota_sent: {} });
  const { advance: adv } = await import('../../src/alarms.js');
  const cur = [{ key: 'quota:r2_storage:now:cost', quota: { id: 'r2_storage', cost: true, share: 1.2 }, tone: 'calm', title: 'R2', note: 'n', grace: 0 }];
  const r = adv(null, cur, NOW);
  assert.equal(r.due.length, 1);
  assert.equal(r.due.filter((a) => !a.quota?.cost).length, 0);
  assert.equal(sent.length, 0); assert.ok(env);
});
