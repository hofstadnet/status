import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
  return next(s, c);
}`));

async function memoryD1() {
  const { DatabaseSync } = await import('node:sqlite');
  const sql = new DatabaseSync(':memory:');
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    run: async () => { const r = sql.prepare(q).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
    all: async () => ({ results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }),
    first: async () => { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
  });
  return { prepare: (q) => stmt(q), batch: async (l) => Promise.all(l.map((x) => x.run())), exec: async (q) => sql.exec(q) };
}

const OWNER = 'eier@example.invalid';
const site = 'https://status.example.invalid';
const req = (path, { method = 'GET', token, body, origin } = {}) => new Request(site + path, {
  method, body: body == null ? undefined : JSON.stringify(body),
  headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body != null ? { 'Content-Type': 'application/json' } : {}), ...(origin ? { Origin: origin } : {}) },
});

test('eieren lager et token, det virker mot API-et og MCP, og kan trekkes tilbake', async () => {
  const { tokenAdmin, tokenRoutes, PREFIX, TOOLS } = await import('../../src/tokenapi.js');
  const env = { STATUS_DB: await memoryD1(), OWNER_EMAIL: OWNER, SERVICES: 'flights,wx' };
  const user = { email: OWNER, owner: true };
  // Uten samme opprinnelse kan ikke et token lages
  assert.equal((await tokenAdmin(req('/api/v1/tokens', { method: 'POST', body: { name: 'x' } }), env, user, '/api/v1/tokens')).status, 403);
  const made = await (await tokenAdmin(req('/api/v1/tokens', { method: 'POST', body: { name: 'Claude', days: 30 }, origin: site }), env, user, '/api/v1/tokens')).json();
  assert.ok(made.token.startsWith(PREFIX));
  const list = await (await tokenAdmin(req('/api/v1/tokens'), env, user, '/api/v1/tokens')).json();
  assert.equal(list.tokens.length, 1);
  assert.ok(!JSON.stringify(list).includes(made.token), 'tokenet vises bare én gang');

  assert.equal((await tokenRoutes(req('/token/v1/services'), env)).status, 401);
  assert.equal((await tokenRoutes(req('/token/v1/services', { token: PREFIX + 'x'.repeat(43) }), env)).status, 401);
  const s = await tokenRoutes(req('/token/v1/services', { token: made.token }), env);
  assert.equal(s.status, 200);
  assert.deepEqual((await s.json()).services.map((x) => x.service), ['flights', 'wx']);
  assert.equal((await tokenRoutes(req('/token/v1/services', { method: 'POST', token: made.token, body: {} }), env)).status, 405);

  const rpc = async (msg) => (await tokenRoutes(req('/mcp', { method: 'POST', token: made.token, body: msg }), env)).json();
  const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.name, 'hofstadnet-status');
  const tools = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(tools.result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  const ls = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_services', arguments: {} } });
  assert.equal(ls.result.isError, false);
  assert.equal(ls.result.structuredContent.services.length, 2);
  const bad = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_service', arguments: { service: 'annen' } } });
  assert.equal(bad.result.isError, true);

  // Tokenet slutter å virke når den som lagde det, ikke lenger er eieren
  assert.equal((await tokenRoutes(req('/token/v1/services', { token: made.token }), { ...env, OWNER_EMAIL: 'ny@example.invalid' })).status, 401);
  // Trekkes tilbake
  const del = await tokenAdmin(req(`/api/v1/tokens/${made.id}`, { method: 'DELETE', origin: site }), env, user, `/api/v1/tokens/${made.id}`);
  assert.equal(del.status, 200);
  assert.equal((await tokenRoutes(req('/token/v1/services', { token: made.token }), env)).status, 401);
});

test('dagskvoten stopper et token', async () => {
  const { createToken, checkToken, DAILY } = await import('../../src/tokenapi.js');
  const env = { STATUS_DB: await memoryD1(), OWNER_EMAIL: OWNER };
  const t = await createToken(env.STATUS_DB, OWNER, { days: 7 });
  const r = req('/token/v1/services', { token: t.token });
  assert.deepEqual(await checkToken(r, env, DAILY), { ok: true });
  assert.equal((await checkToken(r, env, 1)).status, 429);
});

test('ryddingen tar utløpte tokener og tokener til andre enn eieren, men ingenting uten OWNER_EMAIL', async () => {
  const { createToken, cleanTokens } = await import('../../src/tokenapi.js');
  const db = await memoryD1();
  const now = Date.now();
  await createToken(db, OWNER, { days: 7 }, now - 60 * 864e5);
  await createToken(db, 'annen@example.invalid', { days: 365 }, now);
  await createToken(db, OWNER, { days: 365 }, now);
  assert.deepEqual(await cleanTokens({ STATUS_DB: db }, now), { expired: 1, no_access: 0 });
  assert.deepEqual(await cleanTokens({ STATUS_DB: db, OWNER_EMAIL: OWNER }, now), { expired: 0, no_access: 1 });
});

test('tokener fra Konto: Konto avgjør, bare for eieren, og nede gir 503', async () => {
  const { tokenRoutes, sha256 } = await import('../../src/tokenapi.js');
  const env = { STATUS_DB: await memoryD1(), OWNER_EMAIL: OWNER, SERVICES: 'flights,wx' };
  const HN = 'hn_' + 's'.repeat(43), calls = [];
  let answer = { allowed: true, token: 'konto-tok-1', email_hash: await sha256(OWNER), rights: ['api', 'mcp'], deny: [] };
  env.ACCOUNT = { checkToken: async (t, s, kind) => { calls.push([s, kind]); if (answer instanceof Error) throw answer; return answer; } };
  assert.equal((await tokenRoutes(req('/token/v1/services', { token: HN }), env)).status, 200);
  const m = await tokenRoutes(req('/mcp', { method: 'POST', token: HN, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }), env);
  assert.equal(m.status, 200);
  assert.deepEqual(calls, [['status', 'api'], ['status', 'mcp']]);
  answer = { ...answer, email_hash: await sha256('annen@example.invalid') };
  assert.equal((await tokenRoutes(req('/token/v1/services', { token: HN }), env)).status, 401, 'bare eieren');
  answer = { allowed: false };
  assert.equal((await tokenRoutes(req('/token/v1/services', { token: HN }), env)).status, 401);
  answer = new Error('nede');
  assert.equal((await tokenRoutes(req('/token/v1/services', { token: HN }), env)).status, 503);
  delete env.ACCOUNT;
  assert.equal((await tokenRoutes(req('/token/v1/services', { token: HN }), env)).status, 401);
});
