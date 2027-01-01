import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanDetail } from '../../src/contract.js';
import { aiCosts, rowCost, AI_PRICES } from '../../src/aicost.js';

test('kontrakten tar bare med kjente felt i detail.ai', () => {
  const d = cleanDetail({ ai: [
    { id: 'ask', month: '2027-01', model: 'claude-haiku-5-5', calls: 3, failed: 1, in_tok: 100, out_tok: 10, tokens: 0, cap: 300, question: 'hemmelig' },
    { id: 'Bad Id', month: '2027-01', calls: 1 },
    { id: 'vision', month: '2027-13', calls: 1 },
    { id: 'daytext', month: '2027-01', model: 'Ikke <gyldig>', calls: -1, in_tok: 1.5 },
  ] });
  assert.deepEqual(d.ai, [
    { id: 'ask', month: '2027-01', model: 'claude-haiku-5-5', calls: 3, failed: 1, in_tok: 100, out_tok: 10, tokens: 0, cap: 300 },
    { id: 'daytext', month: '2027-01', model: null, calls: 0, failed: 0, in_tok: 0, out_tok: 0, tokens: 0, cap: null },
  ]);
  assert.deepEqual(cleanDetail({}).ai, []);
});

test('prisen per rad: inn og ut hver for seg, tokens uten deling regnes som inn', () => {
  assert.deepEqual(rowCost({ model: 'claude-sonnet-5-6', in_tok: 1e6, out_tok: 1e5, tokens: 0 }), { usd: 3, approx: false, priced: true });
  assert.deepEqual(rowCost({ model: 'claude-sonnet-5-6', in_tok: 0, out_tok: 0, tokens: 5e5 }), { usd: 1, approx: true, priced: true });
  assert.equal(rowCost({ model: 'ukjent-modell', in_tok: 1, out_tok: 1, tokens: 0 }).priced, false);
  assert.ok(AI_PRICES.models['claude-haiku-5-5']);
});

const rep = (service, ai) => ({ service, report: { detail: { ai } } });

test('summen per måned, anslaget kappes av taket, og forrige måned for seg', () => {
  const now = Date.parse('2027-01-11T00:00:00Z'); // 10 av 31 dager gått
  const a = aiCosts([
    rep('flights', [{ id: 'ask', month: '2027-01', model: 'claude-haiku-5-5', calls: 10, failed: 0, in_tok: 1e6, out_tok: 0, tokens: 0, cap: 300 }]),
    rep('wx', [
      { id: 'vision', month: '2027-01', model: 'claude-sonnet-5-6', calls: 100, failed: 0, in_tok: 1e6, out_tok: 0, tokens: 0, cap: 120 },
      { id: 'vision', month: '2026-12', model: 'claude-sonnet-5-6', calls: 84, failed: 0, in_tok: 0, out_tok: 0, tokens: 5e5, cap: 600 },
      { id: 'daytext', month: '2026-10', model: 'claude-sonnet-5-6', calls: 1, failed: 0, in_tok: 1e6, out_tok: 0, tokens: 0, cap: 50 },
    ]),
  ], now);
  assert.equal(a.month, '2027-01');
  assert.equal(a.used, 2.1);
  assert.equal(a.prev_used, 1);
  // ask: 0,1 / (10/31) = 0,31, under taket. vision: 2 / (10/31) = 6,2, men taket gir høyst 120 × 0,02 = 2,4
  assert.equal(a.projected, 2.71);
  assert.equal(a.cap_usd, 5.4);
  assert.equal(a.approx, true);
  assert.equal(a.items.length, 3);
  assert.equal(a.items[0].label, 'Kamerabilder vurdert (Været)');
  assert.equal(a.items.at(-1).month, '2026-12');
});

test('null når ingen melder KI-bruk', () => {
  assert.equal(aiCosts([rep('wx', []), { service: 'flights', report: null }]), null);
});

test('kreditten i måneden: brukt og anslag mot den, og anslaget først etter tre dager', () => {
  const rows = [rep('wx', [{ id: 'vision', month: '2027-01', model: 'claude-sonnet-5-6', calls: 10, failed: 0, in_tok: 1e6, out_tok: 0, tokens: 0, cap: null }])];
  const early = aiCosts(rows, Date.parse('2027-01-02T00:00:00Z'), { usd: 100 });
  assert.equal(early.included.usd, 100);
  assert.equal(early.included.share_used, 0.02);
  assert.equal(early.included.sure, false);
  assert.equal(early.included.share_projected, null);
  const later = aiCosts(rows, Date.parse('2027-01-11T00:00:00Z'), { usd: 1 });
  assert.equal(later.included.extra_used, 1);
  assert.equal(later.included.extra_projected, 5.2);
  assert.equal(aiCosts(rows, Date.parse('2027-01-11T00:00:00Z'), { usd: 'x' }).included, null);
  assert.equal(aiCosts(rows, Date.parse('2027-01-11T00:00:00Z')).included, null);
});
