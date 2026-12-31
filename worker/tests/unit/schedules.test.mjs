// De planlagte jobbene i GitHub (src/schedules.js): lesingen av kjøringene, vurderingen og varselet.
// Oppdiktede repoer og adresser på example.invalid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runsFrom, fetchSchedules, judge, checkSchedules, schedulesData } from '../../src/schedules.js';
import { ensureSchema, putKv } from '../../src/store.js';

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

const H = 3600e3;
const NOW = Date.parse('2027-01-10T07:02:00Z');
const at = (h) => new Date(NOW - h * H).toISOString();
const run = (h, conclusion = 'success', event = 'schedule', status = 'completed') => ({ event, status, conclusion, run_started_at: at(h) });
const JOBS = [{ id: 'kopi', repo: 'demo/ops', file: 'kopi.yml', name: 'Kopi', max_hours: 30 }, { id: 'uke', repo: 'demo/ops', file: 'uke.yml', name: 'Uke', max_hours: 200 }];

test('bare planlagte og manuelle kjøringer som er ferdige, teller', () => {
  const r = runsFrom({ workflow_runs: [run(0, null, 'schedule', 'in_progress'), run(1, 'success', 'pull_request'), run(2, 'failure'), run(5, 'success', 'workflow_dispatch'), run(9)] });
  assert.equal(r.last_ok, at(5));
  assert.deepEqual(r.last, { at: at(2), result: 'failure' });
  assert.deepEqual(runsFrom({}), { last_ok: null, last: null });
});

test('en jobb som ikke har lykkes innenfor grensen, er stille; en feilet siste kjøring er feilet', () => {
  const state = { jobs: { kopi: { last_ok: at(31), last: { at: at(31), result: 'success' }, checked: at(0) }, uke: { last_ok: at(30), last: { at: at(2), result: 'failure' }, checked: at(0) } } };
  const [kopi, uke] = judge(state, { now: NOW, jobs: JOBS });
  assert.equal(kopi.level, 'stale'); assert.equal(kopi.hours, 31);
  assert.equal(uke.level, 'failed');
  assert.equal(judge({ jobs: { kopi: { last_ok: at(3), last: { at: at(3), result: 'success' }, checked: at(0) } } }, { now: NOW, jobs: JOBS })[0].level, 'ok');
  assert.equal(judge(null, { now: NOW, jobs: JOBS })[0].level, 'unknown');
  // Hentet, men ingen vellykket kjøring blant de siste: stille
  assert.equal(judge({ jobs: { kopi: { last_ok: null, last: { at: at(1), result: 'failure' }, checked: at(0) } } }, { now: NOW, jobs: JOBS })[0].level, 'stale');
});

test('hentingen beholder forrige tall når GitHub ikke svarer, og den nyeste vellykkede', async () => {
  const urls = [];
  const fetcher = async (u) => {
    urls.push(u);
    if (u.includes('uke.yml')) return new Response('nei', { status: 503 });
    return Response.json({ workflow_runs: [run(1, 'failure')] });
  };
  const prev = { jobs: { kopi: { last_ok: at(20), last: null, checked: at(1) }, uke: { last_ok: at(50), last: { at: at(50), result: 'success' }, checked: at(1) } } };
  const s = await fetchSchedules(prev, { fetcher, now: NOW, jobs: JOBS });
  assert.equal(s.jobs.kopi.last_ok, at(20));
  assert.deepEqual(s.jobs.kopi.last, { at: at(1), result: 'failure' });
  assert.equal(s.jobs.uke.last_ok, at(50)); assert.equal(s.jobs.uke.failed, new Date(NOW).toISOString());
  assert.ok(urls.every((u) => u.startsWith('https://api.github.com/repos/demo/ops/actions/workflows/')));
});

test('varselet går én gang om dagen, og bare når noe er galt', async () => {
  const db = await memoryD1(); await ensureSchema(db);
  const mails = [];
  const env = { STATUS_DB: db, EMAIL: { send: async (m) => { mails.push(m); } }, ALERT_FROM: 'status@example.invalid', ALERT_TO: 'eier@example.invalid', STATUS_HOSTNAME: 'status.example.invalid' };
  assert.deepEqual(await checkSchedules(env, NOW), { skipped: 'ikke hentet' });
  await putKv(db, 'schedules', { at: at(0), jobs: {} });
  // Ingen av de ekte jobbene er hentet ennå: ukjent, ikke stille
  assert.deepEqual(await checkSchedules(env, NOW), { ok: true });
  const ok = { last_ok: at(1), last: { at: at(1), result: 'success' }, checked: at(0) };
  await putKv(db, 'schedules', { at: at(0), jobs: { offsite: { ...ok, last_ok: at(40), last: { at: at(40), result: 'success' } }, certificates: ok, crosscheck: ok, audit: ok } });
  const out = await checkSchedules(env, NOW);
  assert.equal(out.sent, 1); assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /Kopi utenfor Cloudflare/);
  assert.match(mails[0].text, /40 timer/);
  assert.deepEqual(await checkSchedules(env, NOW + H), { skipped: 'sendt i dag' });
  const data = await schedulesData(db, NOW);
  assert.equal(data.jobs.find((j) => j.id === 'offsite').level, 'stale');
  assert.equal(data.jobs.find((j) => j.id === 'audit').level, 'ok');
});

test('kontrollen varsler når den selv ikke får hentet, også for en jobb som aldri har vært kjent (F14)', async () => {
  // Fire timer med 503 fra GitHub for en jobb som aldri er hentet: først ukjent, etter BLIND_HOURS blind
  let s = null;
  const fail = async () => new Response('nei', { status: 503 });
  for (let h = 24; h >= 0; h--) s = await fetchSchedules(s, { fetcher: fail, now: NOW - h * H, jobs: JOBS });
  assert.equal(s.jobs.kopi.failing_since, at(24));
  assert.equal(judge(s, { now: NOW - 21 * H, jobs: JOBS })[0].level, 'unknown', 'de første timene');
  assert.equal(judge(s, { now: NOW, jobs: JOBS })[0].level, 'blind');
  // Et svar nullstiller feilrekken
  const ok = await fetchSchedules(s, { fetcher: async () => Response.json({ workflow_runs: [run(1)] }), now: NOW, jobs: JOBS });
  assert.equal(ok.jobs.kopi.failing_since, undefined);
  assert.equal(judge(ok, { now: NOW, jobs: JOBS })[0].level, 'ok');
  // En jobb som var kjent, men der hentingen har feilet i et døgn: blind, ikke ok
  const known = { at: at(0), jobs: { kopi: { last_ok: at(2), last: { at: at(2), result: 'success' }, checked: at(25), failing_since: at(24) } } };
  assert.equal(judge(known, { now: NOW, jobs: JOBS })[0].level, 'blind');
  // Hentingen har ikke gått på et døgn: alt er blindt
  assert.equal(judge({ at: at(24), jobs: { kopi: { last_ok: at(25), last: { at: at(25), result: 'success' }, checked: at(24) } } }, { now: NOW, jobs: JOBS })[0].level, 'blind');

  const db = await memoryD1(); await ensureSchema(db);
  const mails = [];
  const env = { STATUS_DB: db, EMAIL: { send: async (m) => { mails.push(m); } }, ALERT_FROM: 'status@example.invalid', ALERT_TO: 'eier@example.invalid' };
  const jobs = Object.fromEntries(['offsite', 'certificates', 'crosscheck', 'audit'].map((id) => [id, { last_ok: null, last: null, checked: null, first: at(24), failed: at(0), failing_since: at(24) }]));
  await putKv(db, 'schedules', { at: at(0), jobs });
  const out = await checkSchedules(env, NOW);
  assert.equal(out.sent, 1); assert.equal(out.bad, 4);
  assert.match(mails[0].text, /ikke fått hentet jobben fra GitHub noen gang/);
});
