// Mottakeren (aud) i JWT-en fra Access, og hentingen av nøklene. Oppdiktede adresser og nøkler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessEmail, clearCertCache, CERT_TIMEOUT_MS, CERT_RETRY_MS } from '../../src/access.js';

const team = 'team.example.invalid', aud = 'aud-test';
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' };
const fetcher = async () => Response.json({ keys: [jwk] });
const b64 = (b) => Buffer.from(b).toString('base64url');
async function jwt(payload, kid = 'k1') {
  const h = b64(JSON.stringify({ alg: 'RS256', kid })), p = b64(JSON.stringify(payload));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64(new Uint8Array(sig))}`;
}
const now = Math.floor(Date.now() / 1000);
const good = (a = [aud]) => ({ iss: `https://${team}`, aud: a, exp: now + 600, email: 'Eier@example.invalid' });
const req = (token) => new Request('https://status.example.invalid/api/v1/services', { headers: { 'Cf-Access-Jwt-Assertion': token } });
const env = (a) => ({ ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: a });

test('én mottaker: riktig slipper inn, feil gjør ikke', async () => {
  assert.equal(await accessEmail(req(await jwt(good())), env(aud), fetcher), 'eier@example.invalid');
  assert.equal(await accessEmail(req(await jwt(good(['annen']))), env(aud), fetcher), null);
});

test('flere mottakere skilt med komma', async () => {
  assert.equal(await accessEmail(req(await jwt(good())), env(`annen, ${aud}`), fetcher), 'eier@example.invalid');
  assert.equal(await accessEmail(req(await jwt(good(['tredje']))), env(`annen, ${aud}`), fetcher), null);
  assert.equal(await accessEmail(req(await jwt(good(['']))), env(`${aud},`), fetcher), null);
});

test('nøklene hentes med tidsavbrudd, og en ukjent nøkkel gir høyst én ny henting i minuttet', async () => {
  clearCertCache();
  let calls = 0, init = null;
  const counted = async (u, i) => { calls++; init = i; return Response.json({ keys: [jwk] }); };
  assert.equal(await accessEmail(req(await jwt(good())), env(aud), counted), 'eier@example.invalid');
  assert.equal(calls, 1);
  assert.ok(init?.signal instanceof AbortSignal, 'med signal');
  assert.equal(CERT_TIMEOUT_MS, 5000);
  assert.equal(await accessEmail(req(await jwt(good())), env(aud), counted), 'eier@example.invalid');
  assert.equal(calls, 1, 'kjent nøkkel: fra hurtiglageret');
  for (let i = 0; i < 5; i++) assert.equal(await accessEmail(req(await jwt(good(), `ukjent-${i}`)), env(aud), counted), null);
  assert.equal(calls, 1, 'ingen ny henting innen et minutt');
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + CERT_RETRY_MS + 1000;
    for (let i = 0; i < 5; i++) assert.equal(await accessEmail(req(await jwt(good(), `ukjent-x${i}`)), env(aud), counted), null);
    assert.equal(calls, 2, 'høyst én ny henting i minuttet');
    // Feiler hentingen (tidsavbrudd) med ferske nøkler, gjelder de gamle fortsatt, og forsøket teller
    Date.now = () => realNow() + 2 * CERT_RETRY_MS + 2000;
    const failing = async () => { calls++; throw new DOMException('tidsavbrudd', 'TimeoutError'); };
    assert.equal(await accessEmail(req(await jwt(good(), 'ukjent-y')), env(aud), failing), null);
    assert.equal(await accessEmail(req(await jwt(good(), 'ukjent-z')), env(aud), failing), null);
    assert.equal(calls, 3);
    assert.equal(await accessEmail(req(await jwt(good())), env(aud), failing), 'eier@example.invalid', 'kjent nøkkel virker fortsatt');
  } finally { Date.now = realNow; }
  // Uten nøkler og uten svar: ingen slipper inn
  clearCertCache();
  assert.equal(await accessEmail(req(await jwt(good())), env(aud), async () => { throw new DOMException('tidsavbrudd', 'TimeoutError'); }), null);
});
