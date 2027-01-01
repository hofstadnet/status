import test from 'node:test';
import assert from 'node:assert/strict';
import { fetching, writesByService, writesPerDay } from '../../src/fetching.js';
import { cleanDetail } from '../../src/contract.js';
import { etaText, paceText, leadText } from '../../public/fetching.js';

const now = Date.parse('2027-01-01T12:00:00Z');
const rep = (service, detail) => ({ service, report: { detail } });

test('kontrakten tar med job på hentinger og fetch/label på jobber, og ignorerer ugyldige', () => {
  const d = cleanDetail({
    backfill: [{ id: 'sporanalyse', label: 'Sporanalyse', done: 5, total: 10, job: 'trackstats' }, { id: 'b', done: 1, total: 2, job: 'Ugyldig id' }],
    jobs: [{ id: 'harvest', state: 'ok', fetch: true, label: 'Målinger' }, { id: 'backup', state: 'ok', fetch: 'ja' }],
  });
  assert.equal(d.backfill[0].job, 'trackstats');
  assert.equal(d.backfill[1].job, null);
  assert.deepEqual([d.jobs[0].fetch, d.jobs[0].label], [true, 'Målinger']);
  assert.deepEqual([d.jobs[1].fetch, d.jobs[1].label], [false, null]);
});

test('ferdigtid bare med målt fart, og stillstand sies', () => {
  const reports = [
    rep('flights', { backfill: [{ id: 'sporanalyse', label: 'Sporanalyse', done: 100, total: 1100, per_day: 500, job: 'trackstats', rows_per_unit: 20 },
      { id: 'klubbspor', label: 'Klubbspor', done: 10, total: 20, per_day: null }, { id: 'stille', label: 'Stille', done: 5, total: 9, per_day: 0 }],
    jobs: [{ id: 'trackstats', state: 'ok', last_at: '2027-01-01T11:59:00Z', every_h: 3, fetch: true, label: 'Sporanalyse' }, { id: 'backup', state: 'ok' }] }),
    rep('wx', { jobs: [{ id: 'harvest', state: 'late', last_at: '2027-01-01T10:00:00Z', every_h: 0.25, fetch: true, label: 'Målinger' }] }),
  ];
  const f = fetching(reports, null, {}, now);
  const a = f.once.find((b) => b.id === 'sporanalyse');
  assert.equal(a.left, 1000);
  assert.equal(a.eta, '2027-01-03');
  assert.equal(a.days, 2);
  assert.equal(a.job.id, 'trackstats');
  assert.equal(a.rows_per_day, 10000);
  const k = f.once.find((b) => b.id === 'klubbspor');
  assert.equal(k.eta, null);
  assert.equal(etaText(k), 'Når farten er målt');
  assert.equal(paceText(k), 'Ikke målt ennå');
  const s = f.once.find((b) => b.id === 'stille');
  assert.equal(s.stalled, true);
  assert.equal(s.eta, null);
  // Jobben som gjør en engangshenting, står ikke i tillegg blant de faste; jobber uten fetch er ikke med
  assert.deepEqual(f.fixed.map((j) => `${j.service}:${j.id}`), ['wx:harvest']);
  assert.equal(f.writes, null);
  assert.match(leadText(f), /^3 engangshentinger pågår, og én fast henting\. Mest igjen: sporanalyse i flights, 1\s000 igjen, ferdig ca\. 3\.1\.2027\.$/);
});

test('fart målt av Status gir ferdigtid, og farten fra tjenesten går foran', () => {
  const f = fetching([rep('flights', { backfill: [{ id: 'klubbspor', label: 'Klubbspor', done: 10, total: 110 }] })], null, { 'flights:klubbspor': { at: now, done: 10, per_day: 50 } }, now);
  assert.equal(f.once[0].pace, 'measured');
  assert.equal(f.once[0].eta, '2027-01-03');
});

test('skriving siste hele døgn per tjeneste, samlet over databasene', () => {
  const usage = { d1: {
    'hofstadnet-flights': { written: { '2026-12-31': 30000, '2027-01-01': 5 } }, 'flights-ext': { written: { '2026-12-31': 317000 } },
    wx: { written: { '2026-12-31': 364000 } }, 'wx-fc': { written: {} },
  } };
  const w = writesByService(usage, now);
  assert.equal(w.flights.rows, 347000);
  assert.equal(w.wx.rows, 364000);
  assert.equal(w.flights.day, '2026-12-31');
  assert.equal(Math.round(writesPerDay(now)), Math.round(50e6 / 31));
  assert.equal(w.flights.share, Math.round((347000 / (50e6 / 31)) * 1000) / 1000);
});
