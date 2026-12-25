import { test } from 'node:test';
import assert from 'node:assert/strict';
import { userFor } from '../../src/access.js';

const req = (host, jwt) => new Request(`http://${host}/api/v1/services`, { headers: jwt ? { 'Cf-Access-Jwt-Assertion': jwt } : {} });
const env = { OWNER_EMAIL: 'eier@example.invalid', ALLOWED_USERS: 'annen@example.invalid' };

test('bare eieren slipper inn, også om ALLOWED_USERS er satt', async () => {
  assert.deepEqual(await userFor(req('localhost'), { ...env, DEV_USER: 'Eier@example.invalid' }), { email: 'eier@example.invalid', owner: true });
  assert.equal(await userFor(req('localhost'), { ...env, DEV_USER: 'annen@example.invalid' }), null);
});

test('testbrukeren gjelder bare på localhost, og uten JWT slipper ingen inn', async () => {
  assert.equal(await userFor(req('status.example.invalid'), { ...env, DEV_USER: 'eier@example.invalid' }), null);
  assert.equal(await userFor(req('status.example.invalid', 'a.b.c'), { ...env, ACCESS_TEAM_DOMAIN: 't.example.invalid', ACCESS_AUD: 'x' }, async () => { throw new Error('nett'); }), null);
});
