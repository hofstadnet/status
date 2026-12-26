// «Slå opp feilkode» i Avansert: søker i Workers Logs for alle tjenestene etter trace_id (hele eller de 8 første
// tegnene), de siste 7 dagene. Svaret har bare faste felt: tid, tjeneste, hendelse, alvorsgrad, feiltype og rute.
// Krever lesetokenet CF_ANALYTICS_TOKEN med «Observability Read».

const API = 'https://api.cloudflare.com/client/v4';
const ID = /^[0-9a-f]{8,32}$/;
const KEEP = ['event.name', 'severity_text', 'service.name', 'error.type', 'error.kind', 'code.function', 'http.route', 'http.response.status_code', 'hofstadnet.job.id'];
const text = (v) => (typeof v === 'string' ? v.slice(0, 120) : typeof v === 'number' ? v : null);

export const validId = (id) => typeof id === 'string' && ID.test(id);

export function pickEvent(e) {
  const s = e?.source && typeof e.source === 'object' ? e.source : {};
  const ver = e?.$workers?.scriptVersion?.id;
  const out = { at: null, script: text(e?.$workers?.scriptName) ?? text(e?.$metadata?.service), trace_id: text(s.trace_id), version: typeof ver === 'string' && /^[0-9a-f-]{8,40}$/.test(ver) ? ver.slice(0, 8) : null };
  const ns = Number(e?.$metadata?.timestampNs);
  if (Number.isFinite(ns)) out.at = new Date(Math.floor(ns / 1e6)).toISOString();
  // Cloudflare gjør punktum i feltnavn om til nestede objekter («event.name» blir event: { name }), så begge leses
  const get = (k) => (s[k] != null ? s[k] : k.split('.').reduce((o, p) => (o && typeof o === 'object' ? o[p] : undefined), s));
  for (const k of KEEP) { const v = get(k); if (v != null && typeof v !== 'object') out[k] = text(v); }
  if (!out['severity_text'] && e?.$metadata?.level) out.severity_text = text(String(e.$metadata.level).toUpperCase());
  return out;
}

/** Søk i loggene til alle tjenestene. Gir { events } med bare feltene i KEEP, eller { error } når tokenet mangler tilgang. */
export async function queryEvents(env, filters, { now = Date.now(), days = 7, limit = 50, fetcher = fetch, id = 'status-query' } = {}) {
  if (!env.CF_ANALYTICS_TOKEN || !env.CF_ACCOUNT_ID) return { error: 'Lesetokenet mangler' };
  const r = await fetcher(`${API}/accounts/${env.CF_ACCOUNT_ID}/workers/observability/telemetry/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ queryId: id, view: 'events', limit, timeframe: { from: now - days * 864e5, to: now }, parameters: { filters } }),
  });
  if (r.status === 401 || r.status === 403) return { error: 'Lesetokenet har ikke tilgang til loggene (Observability Read)' };
  if (!r.ok) throw new Error(`telemetry ${r.status}`);
  const j = await r.json();
  return { events: (j?.result?.events?.events || []).map(pickEvent).sort((a, b) => String(a.at).localeCompare(String(b.at))) };
}

export async function lookupTrace(env, id, { now = Date.now(), fetcher = fetch } = {}) {
  if (!validId(id)) return { error: 'Ugyldig feilkode' };
  const r = await queryEvents(env, [{ key: 'trace_id', operation: id.length === 32 ? 'eq' : 'starts_with', type: 'string', value: id }], { now, fetcher, id: 'trace-lookup' });
  return r.error ? r : { id, events: r.events };
}
