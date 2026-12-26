// Lista over det som utløper (src/expiry.js): kontroll av punktene, første henting fra operations, lagring og varsel
// på e-post. Oppdiktede navn og adresser på example.invalid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanItem, listExpiry, saveExpiry, deleteExpiry, seedExpiry, dueItems, expiryText, notifyExpiry, importExpiry, REPEAT_MS } from '../../src/expiry.js';

/** D1 i minnet med node:sqlite. Én database for hele fila, fordi skjemaet lages én gang per modul. */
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
const DAY = 864e5;
const NOW = Date.parse('2027-01-10T07:00:00Z');
const reset = async () => { await listExpiry(db); db.sql.exec('DELETE FROM expiry; DELETE FROM app_kv;'); };

test('cleanItem stopper feil dato, grense og tomt navn, og lager id av navnet', () => {
  assert.equal(cleanItem({ name: '' }).error, 'Mangler navn');
  assert.match(cleanItem({ name: 'A', expires: '10.01.2027' }).error, /ÅÅÅÅ-MM-DD/);
  assert.match(cleanItem({ name: 'A', notify_days: 0 }).error, /fra 1 til 365/);
  assert.match(cleanItem({ name: 'A', notify_days: 2.5 }).error, /hele dager/);
  const { item } = cleanItem({ name: 'Testtoken «ø-lager» (bare lesing)', expires: '2027-02-01', used_by: 'x\ny' });
  assert.equal(item.id, 'testtoken-o-lager-bare-lesing');
  assert.equal(item.notify_days, 45);
  assert.equal(item.used_by, 'x y');
  assert.equal(cleanItem({ name: 'A', expires: '' }).item.expires, null);
});

test('første henting legger inn lista fra fila én gang, og bare når tabellen er tom', async () => {
  await reset();
  let calls = 0;
  const file = { items: [{ name: 'Token A', expires: '2027-01-20', notify_days: 30, renew: 'se rutinen' }, { name: 'Token A', expires: '2027-06-01' }, { name: '', expires: '2027-01-01' }] };
  const fetcher = async () => { calls++; return new Response(JSON.stringify(file)); };
  assert.deepEqual(await seedExpiry(db, { fetcher, now: NOW }), { seeded: 2 });
  assert.deepEqual(await seedExpiry(db, { fetcher, now: NOW }), { skipped: 'hentet før' });
  assert.equal(calls, 1);
  const list = await listExpiry(db, NOW);
  assert.deepEqual(list.map((i) => [i.id, i.days_left]), [['token-a', 9], ['token-a-2', 141]]);
});

test('finnes ikke fila, er det ingenting å hente, og det prøves ikke igjen', async () => {
  await reset();
  assert.deepEqual(await seedExpiry(db, { fetcher: async () => new Response('', { status: 404 }), now: NOW }), { seeded: 0 });
  assert.deepEqual(await seedExpiry(db, { fetcher: async () => { throw new Error('skal ikke kalles'); }, now: NOW }), { skipped: 'hentet før' });
});

test('feil fra GitHub kaster, så neste time prøver igjen', async () => {
  await reset();
  await assert.rejects(seedExpiry(db, { fetcher: async () => new Response('', { status: 503 }), now: NOW }), /expiry 503/);
  assert.equal((await listExpiry(db, NOW)).length, 0);
});

test('ny dato nullstiller varslet, annen endring gjør det ikke', async () => {
  await reset();
  await saveExpiry(db, { name: 'Token B', expires: '2027-01-15', notify_days: 10 }, NOW);
  await db.prepare('UPDATE expiry SET notified = ?1').bind(NOW).run();
  await saveExpiry(db, { id: 'token-b', name: 'Token B', expires: '2027-01-15', notify_days: 10, note: 'endret' }, NOW);
  assert.equal((await listExpiry(db, NOW))[0].notified, NOW);
  await saveExpiry(db, { id: 'token-b', name: 'Token B', expires: '2028-01-15', notify_days: 10 }, NOW);
  assert.equal((await listExpiry(db, NOW))[0].notified, null);
  assert.deepEqual(await deleteExpiry(db, 'token-b'), { deleted: 1 });
});

test('varslet tar med det som er innenfor grensen eller utløpt, høyst én gang i uka', () => {
  const items = [
    { id: 'a', name: 'A', expires: '2027-01-12', days_left: 2, notify_days: 45, notified: null },
    { id: 'b', name: 'B', expires: '2027-01-01', days_left: -9, notify_days: 45, notified: NOW - REPEAT_MS },
    { id: 'c', name: 'C', expires: '2027-06-01', days_left: 142, notify_days: 45, notified: null },
    { id: 'd', name: 'D', expires: null, days_left: null, notify_days: 45, notified: null },
    { id: 'e', name: 'E', expires: '2027-01-12', days_left: 2, notify_days: 45, notified: NOW - DAY },
  ];
  assert.deepEqual(dueItems(items, NOW).map((i) => i.id), ['a', 'b']);
  const t = expiryText(dueItems(items, NOW), 'https://status.example.invalid/');
  assert.match(t, /A: utløper 2027-01-12 \(2 dager\)/);
  assert.match(t, /B: utløpt 2027-01-01/);
  assert.match(t, /status\.example\.invalid\/#\/avansert\/avhengigheter\?punkt=a/);
});

test('notifyExpiry sender én e-post, merker punktene og sender ikke igjen samme uke', async () => {
  await reset();
  await saveExpiry(db, { name: 'Token C', expires: '2027-01-20' }, NOW);
  await saveExpiry(db, { name: 'Token D', expires: '2027-12-20' }, NOW);
  const sent = [];
  const env = { STATUS_DB: db, EMAIL: { send: async (m) => sent.push(m) }, OWNER_EMAIL: 'eier@example.invalid, annen@example.invalid', ALERT_FROM: 'varsel@example.invalid', STATUS_HOSTNAME: 'status.example.invalid' };
  assert.deepEqual(await notifyExpiry(env, { now: NOW }), { sent: 1 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'eier@example.invalid');
  assert.equal(sent[0].subject, 'Status: Token C utløper snart');
  assert.deepEqual(await notifyExpiry(env, { now: NOW + DAY }), { sent: 0 });
  assert.deepEqual(await notifyExpiry(env, { now: NOW + REPEAT_MS }), { sent: 1 });
  assert.deepEqual(await notifyExpiry(env, { test: true }), { test: true });
  assert.equal(sent.at(-1).subject, 'Status: TESTVARSEL');
  assert.deepEqual(await notifyExpiry({ STATUS_DB: db }, { now: NOW }), { skipped: 'ikke satt opp' });
});

test('lenkene må være https, og kommandoen beholder linjeskift', () => {
  assert.match(cleanItem({ name: 'A', renew_url: 'javascript:alert(1)' }).error, /https/);
  assert.match(cleanItem({ name: 'A', job_url: 'http://example.invalid/' }).error, /https/);
  const { item } = cleanItem({ name: 'A', renew_url: 'https://example.invalid/tokens', command: 'cd D:\\git\\x\r\n  gh secret set A\u0007', verify: 'Planen viser «No changes»' });
  assert.equal(item.renew_url, 'https://example.invalid/tokens');
  assert.equal(item.command, 'cd D:\\git\\x\n  gh secret set A');
  assert.equal(item.job_url, null);
});

test('importExpiry oppdaterer og legger til, sletter ingenting, og holder varslet når datoen er lik', async () => {
  await reset();
  await saveExpiry(db, { name: 'Token E', expires: '2027-01-15' }, NOW);
  await saveExpiry(db, { name: 'Token F', expires: '2027-02-15' }, NOW);
  await db.prepare("UPDATE expiry SET notified = ?1 WHERE id = 'token-e'").bind(NOW).run();
  const out = await importExpiry(db, { items: [
    { id: 'token-e', name: 'Token E', expires: '2027-01-15', command: 'gh secret set X --env y', renew_url: 'https://example.invalid/' },
    { name: 'Token G', expires: '2027-03-01' },
    { name: 'Dårlig', renew_url: 'ftp://example.invalid/' },
  ] }, NOW);
  assert.equal(out.saved, 2);
  assert.deepEqual(out.errors.map((e) => e.name), ['Dårlig']);
  const list = await listExpiry(db, NOW);
  assert.deepEqual(list.map((i) => i.id), ['token-e', 'token-f', 'token-g']);
  assert.equal(list[0].command, 'gh secret set X --env y');
  assert.equal(list[0].notified, NOW);
  assert.match((await importExpiry(db, {})).error, /items/);
});
