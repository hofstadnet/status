// Mottakeren (aud) i JWT-en fra Access: én eller flere skilt med komma. Oppdiktede adresser og nøkler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessEmail } from '../../src/access.js';

const team = 'team.example.invalid', aud = 'aud-test';
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' };
const fetcher = async () => Response.json({ keys: [jwk] });
const b64 = (b) => Buffer.from(b).toString('base64url');
async function jwt(payload) {
  const h = b64(JSON.stringify({ alg: 'RS256', kid: 'k1' })), p = b64(JSON.stringify(payload));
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
