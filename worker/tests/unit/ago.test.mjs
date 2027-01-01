import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ago } from '../../public/ago.js';

// Samme tilfeller som Format.ago i Flylogg (tests/unit/format.test.mjs i flights)
test('hvor lenge siden: samme tekst som på de andre sidene', () => {
  const now = Date.parse('2027-01-01T12:00:00Z');
  assert.equal(ago(null, now), 'aldri');
  assert.equal(ago(now - 30e3, now), 'nå nettopp');
  assert.equal(ago(now + 60e3, now), 'nå nettopp');
  assert.equal(ago(now - 12 * 60e3, now), 'for 12 min siden');
  assert.equal(ago(new Date(now - 5 * 3600e3).toISOString(), now), 'for 5 t siden');
  assert.equal(ago(now - 47 * 3600e3, now), 'for 47 t siden');
  assert.equal(ago(Date.parse('2026-12-24T22:30:00Z'), now), '24. des. 2026');
  // Datoen er i norsk tid: 29.12. kl. 23:30 UTC er 30. desember
  assert.equal(ago(Date.parse('2026-12-29T23:30:00Z'), now), '30. des. 2026');
});
