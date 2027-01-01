// Forklaringen og forslagene når en jobb åpnes i Avansert › Jobber (public/jobwhy.js), og at feilteksten er renset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobWhy, jobHints, stoppedSilently } from '../../public/jobwhy.js';
import { cleanText } from '../../src/contract.js';

const now = Date.parse('2026-12-29T12:00:00Z');

test('forsinket uten feil og uten resultat: forklarer at kjøringen stoppet, ikke en tom rad', () => {
  const j = { id: 'size', state: 'late', last_at: '2026-12-29T02:00:00Z', ok_at: '2026-12-28T02:00:00Z', every_h: 24, error: null };
  assert.ok(stoppedSilently(j));
  const why = jobWhy(j, now).join(' ');
  assert.match(why, /forsinket/);
  assert.match(why, /verken resultat eller feil/);
  const h = jobHints(j);
  assert.equal(h.length, 1);
  assert.match(h[0].cause, /stoppet underveis/);
});

test('forsinket uten noen ny kjøring: har trolig ikke startet', () => {
  const j = { id: 'x', state: 'late', last_at: '2026-12-28T02:00:00Z', ok_at: '2026-12-28T02:00:00Z', every_h: 1 };
  assert.match(jobWhy(j, now).join(' '), /ikke meldt om noen kjøring/);
  assert.match(jobHints(j)[0].cause, /ikke startet/);
});

test('kjente feiltyper gir faste forslag', () => {
  const hint = (error, types) => jobHints({ id: 'x', state: 'failed', error }, types).map((x) => x.cause).join(' ');
  assert.match(hint('The operation was aborted due to timeout'), /Tidsavbrudd/);
  assert.match(hint('HTTP 429 Too Many Requests'), /Grense nådd/);
  assert.match(hint('HTTP 401 Unauthorized'), /Nøkkel eller token/);
  assert.match(hint('HTTP 503 Service Unavailable'), /svarte ikke/);
  assert.match(hint('D1_ERROR: no such table: x'), /databasen/);
  assert.match(hint('Unexpected token < in JSON at position 0'), /Uventet svar/);
  assert.match(hint(null, [{ what: 'TimeoutError', n: 3 }]), /Tidsavbrudd/);
});

test('ukjent feil gjetter ikke', () => {
  const h = jobHints({ id: 'x', state: 'failed', error: 'Noe rart skjedde' });
  assert.equal(h.length, 1);
  assert.match(h[0].cause, /ukjent/);
});

test('jobb i orden uten feil gir ingen forslag', () => {
  assert.deepEqual(jobHints({ id: 'x', state: 'ok' }), []);
  assert.match(jobWhy({ id: 'x', state: 'ok', last_at: '2026-12-29T11:00:00Z', n: 5 }, now)[0], /i orden/);
});

test('aldri kjørt og feilet uten melding', () => {
  assert.match(jobWhy({ id: 'x', state: 'never', every_h: 1 }, now)[0], /venter på første kjøring/);
  assert.match(jobWhy({ id: 'x', state: 'stuck', every_h: 1 }, now)[0], /aldri meldt/);
  assert.match(jobWhy({ id: 'x', state: 'failed', last_at: '2026-12-29T11:00:00Z' }, now)[0], /uten å gi en feilmelding/);
});

test('neste kjøring som er passert, nevnes', () => {
  assert.match(jobWhy({ id: 'x', state: 'late', next_at: '2026-12-29T10:00:00Z' }, now).join(' '), /skulle vært/);
});

test('feilteksten har aldri adresser, IP-er, nøkler eller tokens', () => {
  const t = cleanText('fetch https://kilde.example.invalid/api?key=abc failed from 10.0.0.12:8080 token=s3cr3t Bearer eyJhbGciOiJIUzI1NiJ9xyz api_key: 9f8e7d6c5b4a39281706f5e4d3c2b1a0');
  assert.doesNotMatch(t, /example|abc|10\.0\.0|s3cr3t|eyJ|9f8e7d/);
  assert.match(t, /\[adresse\]/);
  assert.match(t, /\[skjult\]/);
  assert.equal(cleanText('HTTP 503 fra kilden'), 'HTTP 503 fra kilden');
});
