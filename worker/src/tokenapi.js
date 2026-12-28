// API og MCP med token for statussiden: REST under /token/v1/ og MCP på /mcp. Bygd som i Været (wx, beslutning 0010).
//
// - Tokenene lages i den felles kontoen (hofstadnet/account, Konto › Tokener) og begynner med hn_. Status lager ingen
//   tokener selv lenger. Konto sjekker hvert token for siden «status», med «api» for REST og «mcp» for MCP
//   (ACCOUNT.checkToken), og gir SHA-256 av adressen. Siden «status» i Konto styrer bare disse tokenene: tokenet
//   gjelder i tillegg bare for eieren (OWNER_EMAIL), som Avansert (unntaket for eieren i src/access.js). Svarer ikke
//   Konto, gis 503, aldri ja.
// - Tokenene kan bare lese: det samme som Avansert viser, aldri hvem. Skriving finnes ikke.
// - Adressene står utenfor /api/, så Access ikke står foran dem, og de godtar bare «Authorization: Bearer hn_…»,
//   aldri innloggingen fra Access. Da kan ikke andre nettsider bruke innloggingen i nettleseren, og CORS kan være åpen.
// - Grenser per token og per adressen kallet kommer fra (bindingene API_LIMIT og IP_LIMIT, per Cloudflare-sted), og
//   DAILY i døgnet (UTC, telt i konto_token_calls med tokenets id hos Konto). Et kall er én enhet, og hvert kall i en
//   MCP-batch er én.
// - Loggene får aldri tokenet, e-postadressen, spørrestrengen eller innhold fra forespørselen.

import { ensureSchema } from './store.js';
import { list } from './access.js';
import { logError } from './log.js';
import { traceFields, shortId } from './trace.js';
import { openStatus, servicesData, errorsData, traceData, forecastData, metricsData, services } from './read.js';

// Tokenene fra den felles kontoen
export const KONTO_PREFIX = 'hn_';
// Samme tall som «simple.limit» for API_LIMIT og IP_LIMIT i wrangler.jsonc
export const PER_MINUTE = 60;
export const PER_MINUTE_IP = 300;
export const DAILY = 2000;
const MAX_BATCH = 20;
const MCP_VERSION = '2025-06-18';

const cors = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Protocol-Version',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '600',
};
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra },
});
const utcDay = (t) => new Date(t).toISOString().slice(0, 10);
const toMidnight = (t) => Math.max(1, Math.ceil((864e5 - (t % 864e5)) / 1000));
export async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- Sjekken på hvert kall ----------

export function bearer(req) {
  const a = req.headers.get('Authorization') || '';
  const t = a.startsWith('Bearer ') ? a.slice(7).trim() : '';
  return t.startsWith(KONTO_PREFIX) && t.length >= 40 && t.length <= 80 && /^[A-Za-z0-9_-]+$/.test(t) ? t : null;
}

/** Gir { ok: true } eller { status, error, retry } (401, 429 eller 503). cost: enheter for kallet. kind: «api» eller «mcp». */
export async function checkToken(req, env, cost = 1, now = Date.now(), kind = 'api') {
  const t = bearer(req);
  if (!t) return { status: 401 };
  const hash = await sha256(t);
  // Fartsgrensen før databasen. Nøkkelen er SHA-256 av tokenet, og av adressen kallet kommer fra, så mange påfunne
  // tokener fra samme sted heller ikke slipper gjennom. Adressen brukes bare som nøkkel her, og lagres eller logges aldri.
  const ip = req.headers.get('CF-Connecting-IP');
  const checks = [
    [env.API_LIMIT, hash, `høyst ${PER_MINUTE} i minuttet per token`],
    [env.IP_LIMIT, ip ? 'ip:' + (await sha256(ip)) : null, `høyst ${PER_MINUTE_IP} i minuttet fra samme adresse`],
  ];
  for (const [binding, key, what] of checks) {
    if (binding && key && !(await binding.limit({ key, delta: cost })).success) return { status: 429, retry: 60, error: `For mange kall: ${what}. Vent litt og prøv igjen.` };
  }
  await ensureSchema(env.STATUS_DB);
  return kontoToken(t, env, cost, now, kind);
}

/** Et token fra den felles kontoen: Konto avgjør, og det gjelder bare for eieren. */
async function kontoToken(t, env, cost, now, kind) {
  if (!env.ACCOUNT?.checkToken) return { status: 401 };
  let r;
  try { r = await env.ACCOUNT.checkToken(t, 'status', kind); } catch { return { status: 503, error: 'Kontoen svarer ikke nå. Prøv igjen litt senere.' }; }
  if (!r?.allowed || typeof r.token !== 'string' || typeof r.email_hash !== 'string') return { status: 401 };
  const owners = await Promise.all(list(env.OWNER_EMAIL).map((e) => sha256(e)));
  if (!owners.includes(r.email_hash)) return { status: 401 };
  const day = utcDay(now);
  const q = await env.STATUS_DB.prepare(`INSERT INTO konto_token_calls (id, day, calls) VALUES (?1, ?2, ?3)
      ON CONFLICT (id) DO UPDATE SET calls = CASE WHEN day = ?2 THEN calls + ?3 ELSE ?3 END, day = ?2
      WHERE (CASE WHEN konto_token_calls.day = ?2 THEN konto_token_calls.calls ELSE 0 END) + ?3 <= ?4`).bind(r.token, day, cost, DAILY).run();
  if (!(q.meta?.changes > 0)) return { status: 429, retry: toMidnight(now), error: `Dagskvoten er brukt opp: høyst ${DAILY} kall i døgnet per token (UTC).` };
  return { ok: true };
}

// ---------- REST, samme svar som Avansert ----------

async function rest(path, url, env) {
  const p = url.searchParams;
  let m;
  if (path === '/status') return { status: 200, body: await openStatus(env) };
  if (path === '/services') return servicesData(env);
  if (path === '/errors') return errorsData(env, p);
  if ((m = path.match(/^\/trace\/([0-9a-fA-F]{8,32})$/))) return traceData(env, m[1].toLowerCase());
  if (path === '/forecast') return forecastData(env, p.get('extra'));
  if (path === '/metrics') return metricsData(env, p, 'metrics');
  if (path === '/series') return metricsData(env, p, 'series');
  return { status: 404, body: { error: 'Ikke funnet' } };
}

// ---------- MCP (JSON-RPC over HTTP, uten økter) ----------

const svc = { type: 'string', description: 'Tjenesten: flights (Flylogg), wx (Været) eller airspace (Luftrom)' };
export const TOOLS = [
  { name: 'get_status', description: 'Den åpne oversikten over hofstad.net: om hver side er oppe, oppetid, svartid og hendelser.', inputSchema: { type: 'object', properties: {} } },
  { name: 'list_services', description: 'Tilstanden til hver tjeneste (ok, degraded, down, silent), hvorfor den ikke er i orden og siden når, kall og feil siste døgn, mål (SLO) og jobber som feiler.', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_service', description: 'Hele siste rapport fra én tjeneste: jobber, kall og feil per del av API-et, størrelse, sikkerhetskopi og hendelser.', inputSchema: { type: 'object', properties: { service: svc }, required: ['service'] } },
  { name: 'get_events', description: 'Samlet logg: revisjon, feil og overganger mellom tilstander siste 30 dager, nyeste først. Aldri hvem, bare eier, bruker eller system.',
    inputSchema: { type: 'object', properties: { service: svc, kind: { type: 'string', enum: ['audit', 'error', 'state'] }, limit: { type: 'number', description: 'Høyst så mange (standard 50, maks 200)' } } } },
  { name: 'get_error_detail', description: 'Detaljer om en feil: antall og andel feil, feil per time siste døgn, feiltype, sted i koden, versjon og de siste feilkodene. action er api.<del av API-et> eller job.<jobb>, som i get_events.',
    inputSchema: { type: 'object', properties: { service: svc, action: { type: 'string' } }, required: ['service', 'action'] } },
  { name: 'lookup_error_code', description: 'Slå opp en feilkode som en av sidene viste (8 til 32 tegn 0–9 og a–f) i loggene til alle tjenestene de siste 7 dagene.',
    inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } },
  { name: 'get_usage', description: 'Bruken av kontoen hos Cloudflare mot grensene i planen (metning), med anslag for måneden.', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_cost', description: 'Beregnet kostnad hittil og anslag for måneden per type og tjeneste, budsjettet, «hva om» og sammenligning med andre løsninger. Anslag, ikke faktura.', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_forecast', description: 'Prognose for kostnaden om 3, 6, 12 og 36 måneder ut fra målt vekst, og når hver grense nås. extra er egen vekst i prosent per år.',
    inputSchema: { type: 'object', properties: { extra: { type: 'number' } } } },
  { name: 'list_metrics', description: 'Måletallene som finnes, med tjenestene de gjelder for. Brukes med get_series.', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_series', description: 'En tidsserie for et måletall fra list_metrics, for én eller alle tjenester. range: 1d, 7d, 30d eller 90d.',
    inputSchema: { type: 'object', properties: { metric: { type: 'string' }, entity: { type: 'string' }, range: { type: 'string', enum: ['1d', '7d', '30d', '90d'] } }, required: ['metric'] } },
];

const STATE_KEYS = ['service', 'shown', 'received', 'state_since', 'reasons', 'ok_share'];
async function servicesBody(env) {
  const r = await servicesData(env);
  return r.body;
}

export async function callTool(name, a, env) {
  a = a && typeof a === 'object' ? a : {};
  const need = (k) => { if (a[k] == null || a[k] === '') throw new RangeError(`mangler ${k}`); return String(a[k]); };
  const svcOk = (s) => { if (!services(env).includes(s)) throw new RangeError('ukjent tjeneste'); return s; };
  const body = (r) => (r.status === 200 ? r.body : { error: r.body?.error || 'Noe gikk galt' });
  if (name === 'get_status') return openStatus(env);
  if (name === 'list_services') {
    const b = await servicesBody(env);
    return { generated: b.generated, services: b.services.map((s) => ({ ...Object.fromEntries(STATE_KEYS.map((k) => [k, s[k]])),
      api_24h: s.report?.api_24h ?? null, slo_28d: s.report?.slo_28d ?? null, jobs_not_ok: Object.entries(s.report?.jobs || {}).filter(([, v]) => v !== 'ok').map(([k, v]) => ({ id: k, state: v })) })) };
  }
  if (name === 'get_service') {
    const s = svcOk(need('service'));
    const b = await servicesBody(env);
    const x = b.services.find((y) => y.service === s);
    return x ? { ...x } : { error: 'Ingen rapport ennå' };
  }
  if (name === 'get_events') {
    const b = await servicesBody(env);
    const lim = Math.min(200, Math.max(1, Math.floor(Number(a.limit)) || 50));
    const all = [...b.services.flatMap((s) => (s.report?.detail?.events || []).map((e) => ({ ...e, service: s.service }))),
      ...b.transitions.map((t) => ({ at: t.at, kind: 'state', action: `state.${t.to}`, by: 'system', service: t.service, from: t.from, to: t.to, reason: t.reason }))]
      .filter((e) => (!a.service || e.service === a.service) && (!a.kind || e.kind === a.kind)).sort((x, y) => (x.at < y.at ? 1 : -1));
    return { total: all.length, events: all.slice(0, lim) };
  }
  if (name === 'get_error_detail') return body(await errorsData(env, new URLSearchParams({ service: svcOk(need('service')), action: need('action') })));
  if (name === 'lookup_error_code') return body(await traceData(env, need('code').trim().toLowerCase()));
  if (name === 'get_usage') { const b = await servicesBody(env); return b.usage ?? { error: 'Mangler tall for bruken' }; }
  if (name === 'get_cost') { const b = await servicesBody(env); return b.cost ?? { error: 'Mangler tall for bruken' }; }
  if (name === 'get_forecast') return body(await forecastData(env, a.extra ?? 0));
  if (name === 'list_metrics') return body(await metricsData(env, new URLSearchParams(), 'metrics'));
  if (name === 'get_series') {
    const days = { '1d': 1, '7d': 7, '30d': 30, '90d': 90 }[String(a.range || '7d')];
    if (!days) throw new RangeError('range er 1d, 7d, 30d eller 90d');
    const now = Date.now();
    const p = new URLSearchParams({ metric: need('metric'), from: String(now - days * 864e5), to: String(now) });
    if (a.entity) p.set('entity', String(a.entity));
    return body(await metricsData(env, p, 'series'));
  }
  throw Object.assign(new Error('Ukjent verktøy'), { rpc: -32602 });
}

async function mcp(msgs, env) {
  const one = async (msg) => {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Ugyldig forespørsel' } };
    if (msg.id === undefined) return null; // varsler (notifications/initialized) får ikke svar
    const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    try {
      if (msg.method === 'initialize') {
        return ok({ protocolVersion: MCP_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'hofstadnet-status', version: '1.0.0' },
          instructions: 'Driftsstatus for hofstad.net, Flylogg (flights), Været (wx) og Luftrom (airspace): tilstand og årsak, jobber, feil med feilkoder, målinger, bruk mot grensene hos Cloudflare, kostnad og prognose. Bare lesing. Tid i UTC. Ingen opplysninger om brukere.' });
      }
      if (msg.method === 'ping') return ok({});
      if (msg.method === 'tools/list') return ok({ tools: TOOLS });
      if (msg.method === 'tools/call') {
        let res;
        try { res = await callTool(msg.params?.name, msg.params?.arguments, env); } catch (e) {
          if (e instanceof RangeError) res = { error: e.message }; else throw e;
        }
        return ok({ content: [{ type: 'text', text: JSON.stringify(res) }], structuredContent: res, isError: !!res?.error });
      }
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Ukjent metode' } };
    } catch (e) {
      return { jsonrpc: '2.0', id: msg.id, error: { code: e.rpc || -32603, message: e.rpc ? e.message : 'Noe gikk galt' } };
    }
  };
  let out;
  if (Array.isArray(msgs)) { out = []; for (const msg of msgs.slice(0, MAX_BATCH)) { const x = await one(msg); if (x) out.push(x); } } else out = await one(msgs);
  if (!out || (Array.isArray(out) && !out.length)) return new Response(null, { status: 202, headers: cors });
  return json(out, 200, cors);
}

/** true for adressene som bare godtar token. */
export const isTokenPath = (path) => path === '/mcp' || path.startsWith('/token/');

/** /token/v1/* og /mcp. */
export async function tokenRoutes(req, env, trace = {}, now = Date.now()) {
  const url = new URL(req.url), path = url.pathname;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const denied = () => json({ error: `Mangler eller ugyldig token. Send «Authorization: Bearer ${KONTO_PREFIX}…». Tokenet lages under Konto › Tokener.` }, 401, { 'WWW-Authenticate': 'Bearer', ...cors });
  if (!bearer(req)) return denied();
  let body;
  if (path === '/mcp') {
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST', ...cors } });
    if (Number(req.headers.get('Content-Length') || 0) > 64 * 1024) return json({ error: 'For stor forespørsel' }, 413, cors);
    const text = await req.text();
    if (text.length > 64 * 1024) return json({ error: 'For stor forespørsel' }, 413, cors);
    try { body = JSON.parse(text); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Ugyldig JSON' } }, 400, cors); }
  } else if (req.method !== 'GET') return json({ error: 'API-et kan bare lese' }, 405, { Allow: 'GET', ...cors });
  const cost = Array.isArray(body) ? Math.max(1, Math.min(MAX_BATCH, body.length)) : 1;
  const u = await checkToken(req, env, cost, now, path === '/mcp' ? 'mcp' : 'api');
  if (u.status === 401) return denied();
  if (u.status === 429) return json({ error: u.error }, 429, { 'Retry-After': String(u.retry), ...cors });
  if (u.status === 503) return json({ error: u.error }, 503, { 'Retry-After': '60', ...cors });
  try {
    if (path === '/mcp') return await mcp(body, env);
    const m = path.match(/^\/token\/v1(\/.*)$/);
    const r = m ? await rest(m[1], url, env) : { status: 404, body: { error: 'Ikke funnet' } };
    return json(r.body, r.status, cors);
  } catch (e) {
    logError('hofstadnet.tokenapi.failed', e, traceFields(trace));
    return json({ error: 'Intern feil', code: trace.trace_id ? shortId(trace.trace_id) : undefined }, 500, cors);
  }
}
