// Rapportene fra fornyeren av tokenene (src/rotation.js): signatur, rensing, datoene i Avhengigheter og varslene.
// Oppdiktede tokennavn og adresser på example.invalid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleRotation, checkRotation, cleanRotation, rotationData, signRotation, PATH } from '../../src/rotation.js';
import { listExpiry } from '../../src/expiry.js';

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
const db = await memoryD1();
const KEY = 'oppdiktet-delt-nokkel';
const NOW = Date.parse('2027-02-01T03:20:00Z');
const H = 3600e3;
const mails = [];
const env = { STATUS_DB: db, ROTATION_REPORT_KEY: KEY, EMAIL: { send: async (m) => { mails.push(m); } }, ALERT_FROM: 'status@example.invalid', ALERT_TO: 'eier@example.invalid', STATUS_HOSTNAME: 'status.example.invalid' };
const reset = async () => { await listExpiry(db); db.sql.exec('DELETE FROM expiry; DELETE FROM app_kv;'); mails.length = 0; };

const report = (over = {}) => ({ schema: 'hofstadnet-rotation/1', at: new Date(NOW).toISOString(), mode: 'on', ok: true, self: { expires: '2027-04-01' },
  tokens: [{ name: 'demo-deploy', repo: 'demo', expires: '2027-04-02', days_left: 60, result: 'renewed' }, { name: 'demo-read', repo: 'demo', expires: '2027-03-20', days_left: 47, result: 'ok' }], problems: [], ...over });

async function post(body, { ts = Math.floor(NOW / 1000), key = KEY, now = NOW } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const req = new Request(`https://status.example.invalid${PATH}`, { method: 'POST', body: text,
    headers: { 'X-Rotation-Timestamp': String(ts), 'X-Rotation-Signature': await signRotation(key, text, String(ts)) } });
  return handleRotation(req, env, { now });
}

test('en signert rapport lagres, og datoene havner i Avhengigheter', async () => {
  await reset();
  const r = await post(report());
  assert.equal(r.status, 200);
  const items = await listExpiry(db, NOW);
  assert.deepEqual(items.map((i) => i.id).sort(), ['rot-demo-deploy', 'rot-demo-read', 'rot-token-rotator']);
  assert.equal(items.find((i) => i.id === 'rot-demo-deploy').expires, '2027-04-02');
  assert.equal(items.find((i) => i.id === 'rot-demo-deploy').notify_days, 21);
  const d = await rotationData(db);
  assert.equal(d.log[0].renewed[0], 'demo-deploy');
  assert.equal(mails.length, 0);
});

test('feil nøkkel, gammel tid og samme rapport to ganger avvises', async () => {
  await reset();
  assert.equal((await post(report(), { key: 'feil' })).status, 401);
  assert.equal((await post(report(), { ts: Math.floor(NOW / 1000) - 3600 })).status, 401);
  assert.equal((await post(report())).status, 200);
  assert.equal((await post(report())).status, 401, 'samme tidspunkt igjen');
  const get = await handleRotation(new Request(`https://status.example.invalid${PATH}`), env, { now: NOW });
  assert.equal(get.status, 405);
  const off = await handleRotation(new Request(`https://status.example.invalid${PATH}`, { method: 'POST', body: '{}' }), { ...env, ROTATION_REPORT_KEY: '' }, { now: NOW });
  assert.equal(off.status, 404);
});

test('rensingen dropper ukjente felt, adresser og lange id-er', () => {
  const r = cleanRotation(report({ secret: 'x', tokens: [{ name: 'demo-deploy', result: 'renewed', value: 'hemmelig', id: 'a'.repeat(32) }, { name: 'Ugyldig Navn', result: 'ok' }],
    problems: ['feil mot https://api.example.invalid/x med id ' + 'f'.repeat(32)] }), NOW);
  assert.deepEqual(Object.keys(r.tokens[0]).sort(), ['days_left', 'expires', 'name', 'repo', 'result']);
  assert.equal(r.tokens.length, 1);
  assert.ok(!JSON.stringify(r).includes('hemmelig'));
  assert.match(r.problems[0], /\[adresse\].*\[id\]/);
  assert.equal(cleanRotation({ ...report(), schema: 'annet' }, NOW), null);
});

test('en feilet kjøring gir e-post med en gang, høyst én om dagen', async () => {
  await reset();
  await post(report({ ok: false, problems: ['demo-deploy: får ikke svar på check'] }));
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /feilet/);
  assert.match(mails[0].text, /får ikke svar/);
  await post(report({ ok: false, problems: ['igjen'] }), { ts: Math.floor(NOW / 1000) + 60, now: NOW + 60e3 });
  assert.equal(mails.length, 1);
});

test('planen flytter ingen datoer', async () => {
  await reset();
  await post(report({ mode: 'plan' }));
  assert.equal((await listExpiry(db, NOW)).length, 0);
});

test('stille i to døgn gir e-post, også når det aldri har kommet en rapport', async () => {
  await reset();
  assert.deepEqual(await checkRotation(env, NOW), { armed: true });
  assert.deepEqual(await checkRotation(env, NOW + 24 * H), { ok: true });
  await checkRotation(env, NOW + 49 * H);
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /ikke kjørt/);
  await reset();
  await post(report());
  await checkRotation(env, NOW + 30 * H);
  assert.equal(mails.length, 0);
  await checkRotation(env, NOW + 50 * H);
  assert.equal(mails.length, 1);
  assert.equal((await checkRotation({ ...env, ROTATION_REPORT_KEY: '' }, NOW)).skipped, 'ikke satt opp');
});
