// Detaljene om en feil i Avansert: når «Revisjon og feil» viser at en del av API-et eller en jobb feilet, kan linjen
// åpnes. Svaret samler det som trengs for å bekrefte feilen, fra loggene (Workers Logs) og rapporten fra tjenesten:
// - antall og andel feil mot alle kall per døgn og siste 7 dager (fra rapporten),
// - feil per time siste døgn, når de startet og sist skjedde (fra loggene),
// - feiltype, sted i koden og hvilken versjon av tjenesten som kjørte, med første og siste gang hver versjon feilet,
// - de siste feilkodene, som kan slås opp.
// Aldri hvem: loggene har ingen brukere, adresser eller innhold fra forespørselen, og bare feltene i lookup.js KEEP tas med.

import { queryEvents } from './lookup.js';

const ROUTE = /^[a-z0-9][a-z0-9/_-]{0,40}$/;
const JOB = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const SERVICE = /^[a-z][a-z0-9-]{0,30}$/;
const HOUR = 3600e3;

/** Leser ?service=&action= (api.<rute> eller job.<id>). Gir { service, kind, name } eller { error }. */
export function parseErrorQuery(params) {
  const service = params.get('service') || '', action = params.get('action') || '';
  if (!SERVICE.test(service)) return { error: 'Ukjent tjeneste' };
  if (action.startsWith('api.') && ROUTE.test(action.slice(4))) return { service, kind: 'api', name: action.slice(4) };
  if (action.startsWith('job.') && JOB.test(action.slice(4))) return { service, kind: 'job', name: action.slice(4) };
  return { error: 'Ukjent hendelse' };
}

/** Sammendraget av hendelsene fra loggene: per time siste døgn, feiltyper, steder i koden, versjoner og siste koder. */
export function summarize(events, now = Date.now()) {
  const errs = [...events].sort((a, b) => String(a.at).localeCompare(String(b.at))).filter((e) => e.severity_text === 'ERROR' || e.severity_text === 'FATAL' || /failed$/.test(e['event.name'] || ''));
  const hours = Array.from({ length: 24 }, (_, i) => ({ at: new Date(Math.floor((now - (23 - i) * HOUR) / HOUR) * HOUR).toISOString(), errors: 0 }));
  for (const e of errs) {
    const i = 23 - Math.floor((Math.floor(now / HOUR) * HOUR - Math.floor(Date.parse(e.at) / HOUR) * HOUR) / HOUR);
    if (i >= 0 && i < 24) hours[i].errors++;
  }
  const count = (key) => {
    const m = new Map();
    for (const e of errs) { const k = [key].flat().map((x) => e[x]).filter((v) => v != null && v !== '').join(' / '); if (k) m.set(k, (m.get(k) || 0) + 1); }
    return [...m].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([what, n]) => ({ what, n }));
  };
  const versions = new Map();
  for (const e of errs) {
    if (!e.version) continue;
    const v = versions.get(e.version) || { version: e.version, n: 0, first: e.at, last: e.at };
    v.n++; if (e.at < v.first) v.first = e.at; if (e.at > v.last) v.last = e.at;
    versions.set(e.version, v);
  }
  return {
    count: errs.length, first: errs[0]?.at || null, last: errs.at(-1)?.at || null, hours,
    types: count(['error.type', 'error.kind']), places: count('code.function'), statuses: count('http.response.status_code'),
    versions: [...versions.values()].sort((a, b) => (a.last < b.last ? 1 : -1)),
    recent: errs.slice(-10).reverse().map((e) => ({ at: e.at, code: e.trace_id ? e.trace_id.slice(0, 8) : null, type: e['error.type'] || null, place: e['code.function'] || null, status: e['http.response.status_code'] ?? null, version: e.version })),
  };
}

/** Det rapporten fra tjenesten sier om ruten eller jobben. */
export function fromReport(report, q) {
  const d = report?.detail || {};
  if (q.kind === 'api') {
    const a = (d.areas_7d || []).find((x) => x.area === q.name) || null;
    return { area: a, days: d.api_days || [], api_24h: report?.api_24h || null };
  }
  return { job: (d.jobs || []).find((x) => x.id === q.name) || null };
}

export async function errorDetail(env, q, report, { now = Date.now(), fetcher = fetch } = {}) {
  const filters = [{ key: 'service.name', operation: 'eq', type: 'string', value: q.service }];
  filters.push(q.kind === 'api'
    ? { key: 'http.route', operation: 'eq', type: 'string', value: q.name }
    : { key: 'hofstadnet.job.id', operation: 'eq', type: 'string', value: q.name });
  const r = await queryEvents(env, filters, { now, fetcher, limit: 500, id: 'error-detail' });
  return { service: q.service, kind: q.kind, name: q.name, generated: new Date(now).toISOString(), report: fromReport(report, q), logs: r.error ? { error: r.error } : summarize(r.events, now), log_limit: 500 };
}
