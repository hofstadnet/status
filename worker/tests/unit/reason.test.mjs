import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reasons, reasonText } from '../../src/reason.js';
import { stateSince } from '../../src/store.js';
import { parseErrorQuery, summarize } from '../../src/errors.js';

const snap = {
  state: 'degraded', errors: { api: 'burning' }, sources: { total: 10, fresh: 10 }, api_24h: { requests: 2693, errors: 54 },
  jobs: { harvest: 'ok', backup: 'failed' },
  detail: { areas_7d: [{ area: 'v1/stations', requests: 174, errors: 41, last_error_at: '2026-12-26T18:48:58Z' }, { area: 'v1/hours', requests: 11, errors: 0 }],
    jobs: [{ id: 'backup', state: 'failed', last_at: '2026-12-26T03:00:00Z', error: 'tidsavbrudd' }] },
};

test('årsaken sier hva som feiler, med del av API-et og jobb som kan åpnes', () => {
  const r = reasons(snap);
  assert.match(r[0].text, /54 av 2\D?693 kall feilet siste døgn/);
  assert.ok(r.some((x) => x.action === 'api.v1/stations' && /41 av 174/.test(x.text)));
  assert.ok(!r.some((x) => x.action === 'api.v1/hours'));
  assert.ok(r.some((x) => x.action === 'job.backup' && /tidsavbrudd/.test(x.text)));
  assert.ok(reasonText(snap).length <= 300);
  assert.deepEqual(reasons({ state: 'degraded' }).map((x) => x.what), ['other']);
  assert.deepEqual(reasons({ state: 'ok', errors: { api: 'ok' } }), []);
});

test('tilstanden gjelder fra første rapport etter siste skifte', () => {
  const log = [{ received: 1, state: 'ok' }, { received: 2, state: 'degraded' }, { received: 3, state: 'ok' }, { received: 4, state: 'degraded' }, { received: 5, state: 'degraded' }];
  assert.equal(stateSince(log, 'degraded'), new Date(4).toISOString());
});

test('feildetaljene godtar bare egne ruter og jobber, og oppsummerer loggene uten hvem', () => {
  assert.deepEqual(parseErrorQuery(new URLSearchParams('service=wx&action=api.v1/stations')), { service: 'wx', kind: 'api', name: 'v1/stations' });
  assert.ok(parseErrorQuery(new URLSearchParams('service=wx&action=api.<script>')).error);
  assert.ok(parseErrorQuery(new URLSearchParams('service=WX&action=job.x')).error);
  const now = Date.parse('2026-12-26T19:00:00Z');
  const ev = (min, ver = 'aaaaaaaa') => ({ at: new Date(now - min * 60e3).toISOString(), severity_text: 'ERROR', 'event.name': 'hofstadnet.api.failed', 'error.type': 'Error', 'code.function': 'stations@index.js', trace_id: `${min}`.padStart(32, '0'), version: ver });
  const s = summarize([ev(300, 'bbbbbbbb'), ev(30), ev(10)], now);
  assert.equal(s.count, 3);
  assert.equal(s.hours.reduce((t, h) => t + h.errors, 0), 3);
  assert.equal(s.types[0].n, 3);
  assert.equal(s.places[0].what, 'stations@index.js');
  assert.deepEqual(s.versions.map((v) => v.version), ['aaaaaaaa', 'bbbbbbbb']);
  assert.equal(s.recent[0].code, '00000000');
});
