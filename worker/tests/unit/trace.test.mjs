import { test } from 'node:test';
import assert from 'node:assert/strict';
import { traceFrom, shortId } from '../../src/trace.js';
import { lookupTrace, pickEvent, validId } from '../../src/lookup.js';
import { traceparent, errorCode } from '../../public/trace.js';

test('traceFrom bruker gyldig traceparent og lager ny ellers', () => {
  const tp = traceparent();
  assert.match(tp, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  const t = traceFrom(tp);
  assert.equal(t.trace_id, tp.slice(3, 35));
  assert.equal(t.parent_span_id, tp.slice(36, 52));
  for (const bad of [null, '', 'x', `00-${'0'.repeat(32)}-${'1'.repeat(16)}-01`, `ff-${'a'.repeat(32)}-${'b'.repeat(16)}`]) {
    const n = traceFrom(bad);
    assert.match(n.trace_id, /^[0-9a-f]{32}$/);
    assert.notEqual(n.trace_id, '0'.repeat(32));
  }
  assert.equal(shortId('0123456789abcdef'), '01234567');
});

test('errorCode tar koden fra svaret, ellers fra traceparent', () => {
  assert.equal(errorCode({ code: 'abcdef12' }, null), 'abcdef12');
  assert.equal(errorCode({ code: '<script>' }, '00-1234abcd' + 'f'.repeat(24) + '-' + 'a'.repeat(16) + '-01'), '1234abcd');
  assert.equal(errorCode(null, null), null);
});

test('lookupTrace søker på trace_id og gir bare faste felt', async () => {
  assert.equal(validId('abc'), false);
  assert.equal((await lookupTrace({}, 'zz')).error, 'Ugyldig feilkode');
  assert.equal((await lookupTrace({}, 'abcdef12')).error, 'Lesetokenet mangler');
  let body;
  const fetcher = async (url, opt) => {
    body = JSON.parse(opt.body);
    return new Response(JSON.stringify({ result: { events: { events: [
      { $workers: { scriptName: 'wx' }, $metadata: { timestampNs: '1798302624819000000' }, source: { 'event.name': 'api', severity_text: 'ERROR', 'error.type': 'TypeError', 'http.route': '/api/v1/x', trace_id: 'abcdef12' + '0'.repeat(24), ip: '10.0.0.1', email: 'a@example.invalid' } },
    ] } } }));
  };
  const r = await lookupTrace({ CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'a' }, 'abcdef12', { fetcher });
  assert.equal(body.parameters.filters[0].operation, 'starts_with');
  assert.equal(r.events.length, 1);
  const e = r.events[0];
  assert.equal(e.script, 'wx');
  assert.equal(e['error.type'], 'TypeError');
  assert.ok(!JSON.stringify(e).includes('10.0.0.1') && !JSON.stringify(e).includes('example.invalid'));
  assert.equal(pickEvent(null).script, null);
  const denied = await lookupTrace({ CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'a' }, 'abcdef12', { fetcher: async () => new Response('', { status: 403 }) });
  assert.match(denied.error, /Observability Read/);
});

test('pickEvent leser feltene også når Cloudflare har gjort punktum om til nestede objekter', () => {
  const e = { $workers: { scriptName: 'wx' }, $metadata: { timestampNs: '1798313600000000000', level: 'error' },
    source: { event: { name: 'hofstadnet.api.failed' }, severity_text: 'ERROR', service: { name: 'wx' }, error: { type: 'Error' }, http: { route: 'v1/stations', response: { status_code: 500 } }, trace_id: 'a'.repeat(32), url: 'skal ikke med' } };
  const x = pickEvent(e);
  assert.equal(x['event.name'], 'hofstadnet.api.failed');
  assert.equal(x['error.type'], 'Error');
  assert.equal(x['http.route'], 'v1/stations');
  assert.equal(String(x['http.response.status_code']), '500');
  assert.equal(x['service.name'], 'wx');
  assert.ok(!JSON.stringify(x).includes('skal ikke med'));
});
