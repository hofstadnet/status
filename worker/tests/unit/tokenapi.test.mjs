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

// Konto sier ja til HN for eieren
const HN = 'hn_' + 's'.repeat(43);
async function kontoEnv(extra = {}) {
  const { sha256 } = await import('../../src/tokenapi.js');
  const calls = [];
  const ok = { allowed: true, token: 'konto-tok-1', email_hash: await sha256(OWNER), rights: ['api', 'mcp'], deny: [] };
  return { calls, env: { STATUS_DB: await memoryD1(), OWNER_EMAIL: OWNER, SERVICES: 'flights,wx', ...extra,
    ACCOUNT: { checkToken: async (t, s, kind) => { calls.push([t, s, kind]); return t === HN ? ok : { allowed: false }; } } } };
}

test('tokenet fra Konto virker mot API-et og MCP, og bare for lesing', async () => {
  const { tokenRoutes, TOOLS } = await import('../../src/tokenapi.js');
  const { env } = await kontoEnv();
  assert.equal((await tokenRoutes(req('/token/v1/services'), env)).status, 401);
  const s = await tokenRoutes(req('/token/v1/services', { token: HN }), env);
  assert.equal(s.status, 200);
  assert.deepEqual((await s.json()).services.map((x) => x.service), ['flights', 'wx']);
  assert.equal((await tokenRoutes(req('/token/v1/services', { method: 'POST', token: HN, body: {} }), env)).status, 405);

  const rpc = async (msg) => (await tokenRoutes(req('/mcp', { method: 'POST', token: HN, body: msg }), env)).json();
  const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.name, 'hofstadnet-status');
  const tools = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(tools.result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  const ls = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_services', arguments: {} } });
  assert.equal(ls.result.isError, false);
  assert.equal(ls.result.structuredContent.services.length, 2);
  const bad = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_service', arguments: { service: 'annen' } } });
  assert.equal(bad.result.isError, true);
  // Tokenet slutter å virke når den det tilhører, ikke lenger er eieren
  assert.equal((await tokenRoutes(req('/token/v1/services', { token: HN }), { ...env, OWNER_EMAIL: 'ny@example.invalid' })).status, 401);
});

test('Status lager ikke egne tokener: stt_ godtas ikke, og /api/v1/tokens finnes ikke', async () => {
  const { tokenRoutes } = await import('../../src/tokenapi.js');
  const { default: worker } = await import('../../src/index.js');
  const { env, calls } = await kontoEnv();
  const old = await tokenRoutes(req('/token/v1/services', { token: 'stt_' + 'x'.repeat(43) }), env);
  assert.equal(old.status, 401);
  assert.match((await old.json()).error, /hn_/);
  assert.equal(calls.length, 0, 'sendes ikke til Konto');
  const dev = { ...env, DEV_USER: OWNER };
  const local = (path, init) => new Request(`http://localhost${path}`, init);
  assert.equal((await worker.fetch(local('/api/v1/tokens'), dev)).status, 404);
  const post = local('/api/v1/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' }, body: '{"name":"x"}' });
  assert.equal((await worker.fetch(post, dev)).status, 405);
  // Ingen ny tabell for egne tokener
  const { ensureSchema } = await import('../../src/store.js');
  await ensureSchema(env.STATUS_DB);
  assert.ok(await env.STATUS_DB.prepare("SELECT name FROM sqlite_master WHERE name = 'konto_token_calls'").first());
  assert.equal(await env.STATUS_DB.prepare("SELECT name FROM sqlite_master WHERE name = 'api_tokens'").first(), null);
});

test('dagskvoten stopper et token', async () => {
  const { checkToken, DAILY } = await import('../../src/tokenapi.js');
  const { env } = await kontoEnv();
  const r = req('/token/v1/services', { token: HN });
  assert.deepEqual(await checkToken(r, env, DAILY), { ok: true });
  assert.equal((await checkToken(r, env, 1)).status, 429);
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
