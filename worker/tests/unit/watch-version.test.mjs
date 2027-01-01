import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEvents, judge } from '../../scripts/watch-version.mjs';

const ev = (o) => JSON.stringify(o, null, 2);

test('plukker ut kjøringene fra utskriften, også over flere linjer og med klammer i tekst', () => {
  const text = 'Connected to tail\n' + ev({ outcome: 'ok', event: { cron: '*/5 * * * *' }, logs: [{ message: ['{"msg":"notam"}'] }], exceptions: [] })
    + '\n' + ev({ outcome: 'ok', event: { rpcMethod: 'zones' }, exceptions: [] }) + '\n{"outcome": "ok", "ev';
  const e = parseEvents(text);
  assert.equal(e.length, 2);
  assert.deepEqual(judge(e), { events: 2, scheduled: 1, bad: 0 });
});

test('unntak og brutte grenser i den nye versjonen teller som feil, avbrutt gjør ikke', () => {
  const e = [
    { outcome: 'exception', event: { cron: '40 * * * *' }, exceptions: [{ name: 'Error' }] },
    { outcome: 'exceededCpu', event: {} },
    { outcome: 'ok', exceptions: [{ name: 'TypeError' }] },
    { outcome: 'canceled', event: {} },
    { outcome: 'ok', event: { scheduledTime: 1 } },
  ];
  assert.deepEqual(judge(e), { events: 5, scheduled: 2, bad: 3 });
});

test('tom utskrift gir ingen kjøringer', () => {
  assert.deepEqual(judge(parseEvents('')), { events: 0, scheduled: 0, bad: 0 });
});
