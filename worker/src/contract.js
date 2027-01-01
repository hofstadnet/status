// Kontrakten for det wx og flights sender (hofstadnet-status/1), over service binding til StatusIngest.report().
//
// Bare tilstander og tall: aldri navn på kilder eller stasjoner, brukere eller adresser. Feltet detail har korte
// feiltekster fra jobbene, og de renses for adresser her også. Mottaket bygger et nytt objekt av de kjente feltene og
// dropper resten, så noe som sendes ved en feil, aldri lagres eller vises.
// Nye felt legges inn her og i README-en (worker/README.md) i samme pull request.

export const SCHEMA = 'hofstadnet-status/1';
/** Største snapshot som tas imot, målt som JSON. */
export const MAX_BYTES = 48 * 1024;
/** Uten ny rapport på så lang tid vises en tjeneste som melder hvert 5. minutt som stille, altså feil. */
export const SILENT_AFTER_MS = 15 * 60 * 1000;
/** Hvor ofte hver tjeneste melder, når det ikke er hvert 5. minutt. Luftrom melder etter jobben hver time, Konto hver time. */
export const REPORT_EVERY_MS = { airspace: 60 * 60 * 1000, account: 60 * 60 * 1000 };
/** Hvor lenge en rapport gjelder før tjenesten er stille: tre runder for de hyppige, ellers én runde og 15 minutter.
 * Samme verdi brukes i visningen, i oppetiden og i varslene. */
export function silentAfter(service) {
  const every = REPORT_EVERY_MS[service];
  return every ? every + SILENT_AFTER_MS : SILENT_AFTER_MS;
}

const STATES = ['ok', 'degraded', 'down'];
const JOB_STATES = ['ok', 'failed', 'late', 'never'];
const ERROR_STATES = ['ok', 'burning', 'unknown'];
const BACKUP_STATES = ['ok', 'running', 'late', 'never'];
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

export class ContractError extends Error {}

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const count = (v) => (Number.isInteger(v) && v >= 0 && v <= 1e12 ? v : null);
const amount = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e12 ? Math.round(v * 1000) / 1000 : null);
const share = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? Math.round(v * 1e6) / 1e6 : null);
const oneOf = (list, v) => (list.includes(v) ? v : null);

/** Versjonen som tekst: et heltall eller en kort tekst (commit, dato). */
function version(v) {
  if (Number.isSafeInteger(v) && v >= 0) return String(v);
  return typeof v === 'string' && /^[\w.+-]{1,40}$/.test(v) ? v : null;
}

/** Et kart med korte faste id-er og tilstander fra en fast liste. Ukjente id-er eller tilstander tas ikke med. */
function states(v, allowed, max) {
  if (!isObj(v)) return {};
  const out = {};
  for (const [k, s] of Object.entries(v).slice(0, max)) {
    if (ID.test(k) && allowed.includes(s)) out[k] = s;
  }
  return out;
}

/**
 * Sjekker en rapport og gir en ren kopi med bare de kjente feltene. Kaster ContractError når noe obligatorisk mangler
 * eller er feil. services er listen over tjenester som får sende (wx, flights).
 */
export function cleanSnapshot(raw, { services, now = Date.now() }) {
  let size;
  try { size = JSON.stringify(raw)?.length ?? 0; } catch { throw new ContractError('ikke JSON'); }
  if (size > MAX_BYTES) throw new ContractError('for stor');
  if (!isObj(raw)) throw new ContractError('ikke et objekt');
  if (raw.schema !== SCHEMA) throw new ContractError('ukjent schema');
  if (!services.includes(raw.service)) throw new ContractError('ukjent tjeneste');
  const at = typeof raw.at === 'string' ? Date.parse(raw.at) : NaN;
  // Klokkene kan gå litt ulikt, men en rapport fra framtiden eller fra i går er feil
  if (!Number.isFinite(at) || at > now + 5 * 60 * 1000 || at < now - 6 * 3600 * 1000) throw new ContractError('ugyldig tid');
  if (typeof raw.ok !== 'boolean') throw new ContractError('ok mangler');
  const state = oneOf(STATES, raw.state);
  if (!state) throw new ContractError('ugyldig state');

  const out = {
    schema: SCHEMA,
    service: raw.service,
    version: version(raw.version),
    at: new Date(at).toISOString(),
    ok: raw.ok && state === 'ok',
    state,
    jobs: states(raw.jobs, JOB_STATES, 64),
    errors: states(raw.errors, ERROR_STATES, 16),
    sources: null,
    api_24h: null,
    slo_28d: null,
    backup: null,
    size: null,
    detail: cleanDetail(raw.detail),
  };
  if (isObj(raw.sources)) out.sources = { total: count(raw.sources.total), fresh: count(raw.sources.fresh) };
  if (isObj(raw.api_24h)) {
    const a = raw.api_24h;
    out.api_24h = { requests: count(a.requests), errors: count(a.errors), slow: count(a.slow), avg_ms: amount(a.avg_ms) };
  }
  if (isObj(raw.slo_28d)) {
    const s = raw.slo_28d;
    out.slo_28d = { availability: share(s.availability), latency: share(s.latency), freshness: share(s.freshness) };
  }
  if (isObj(raw.backup)) out.backup = { state: oneOf(BACKUP_STATES, raw.backup.state), age_h: amount(raw.backup.age_h) };
  if (isObj(raw.size)) out.size = { db_bytes: count(raw.size.db_bytes), rows: count(raw.size.rows) };
  return out;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const AREA = /^[a-z0-9][a-z0-9/_-]{0,40}$/;
const ACTION = /^[a-z][a-z0-9._/-]{0,40}$/;
const JOB_ID = /^[a-z][a-z0-9-]{0,30}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MODEL = /^[a-z0-9][a-z0-9.-]{1,59}$/;
const time = (v) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const list = (v, max, fn) => (Array.isArray(v) ? v.slice(0, max).filter(isObj).map(fn).filter(Boolean) : []);
/** Feiltekst uten adresser, IP-er, nøkler eller tokens, høyst 120 tegn. Vises i Avansert › Jobber. */
export function cleanText(v) {
  if (typeof v !== 'string' || !v) return null;
  return v.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[adresse]').replace(/\b[\w.-]+\.(?:no|com|net|org|se|fi|invalid|io|dev|app)\b\S*/gi, '[adresse]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[adresse]')
    // Nøkler og tokens: verdien etter key=/token= o.l., Bearer-verdier og lange tilfeldige strenger (hex, base64)
    .replace(/\b(api[_-]?key|key|token|secret|password|passord|auth|signature|sig)\s*[=:]\s*\S+/gi, '$1=[skjult]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [skjult]').replace(/[A-Za-z0-9+/_-]{24,}={0,2}/g, (m) => (/\d/.test(m) ? '[skjult]' : m))
    .replace(/[\u0000-\u001f]/g, ' ').slice(0, 120);
}

/** detail (valgfritt): grafdata, jobbene og hendelsene til Avansert. Bare kjente felt med faste former. */
export function cleanDetail(d) {
  if (!isObj(d)) return null;
  return {
    api_days: list(d.api_days, 31, (x) => (DAY.test(x.day) ? { day: x.day, requests: count(x.requests), errors: count(x.errors), slow: count(x.slow), avg_ms: amount(x.avg_ms) } : null)),
    areas_7d: list(d.areas_7d, 40, (x) => (AREA.test(x.area) ? { area: x.area, requests: count(x.requests), errors: count(x.errors), slow: count(x.slow), avg_ms: amount(x.avg_ms), max_ms: amount(x.max_ms), last_error_at: time(x.last_error_at) } : null)),
    size_days: list(d.size_days, 31, (x) => (DAY.test(x.day) ? { day: x.day, db_bytes: count(x.db_bytes), rows: count(x.rows) } : null)),
    harvest_days: list(d.harvest_days, 31, (x) => (DAY.test(x.day) ? { day: x.day, runs: count(x.runs), new: count(x.new), errors: count(x.errors) } : null)),
    backfill: list(d.backfill, 10, (x) => (JOB_ID.test(x.id) && count(x.total) != null ? {
      id: x.id, label: cleanText(x.label)?.slice(0, 60) ?? null, done: Math.min(count(x.done) ?? 0, count(x.total)), total: count(x.total),
      per_day: amount(x.per_day), rows_per_unit: amount(x.rows_per_unit), bytes_per_unit: amount(x.bytes_per_unit), store: ['d1', 'r2'].includes(x.store) ? x.store : null,
      // Den faste jobben som gjør hentingen (id i jobs), eller null når noe utenfor tjenesten gjør den
      job: JOB_ID.test(x.job) ? x.job : null,
    } : null)),
    jobs: list(d.jobs, 40, (x) => (JOB_ID.test(x.id) && JOB_STATES.includes(x.state) ? {
      id: x.id, state: x.state, last_at: time(x.last_at), ok_at: time(x.ok_at), next_at: time(x.next_at),
      ms: amount(x.ms), n: count(x.n), every_h: amount(x.every_h), error: cleanText(x.error),
      // Jobben henter data (målinger, varsler, kameraer, luftrom …), og et kort navn på den. Vises under Henter nå.
      fetch: x.fetch === true, label: cleanText(x.label)?.slice(0, 40) ?? null,
    } : null)),
    // Bruken av språkmodeller per funksjon og måned (src/aicost.js): antall kall og tokens, aldri innhold. tokens er det
    // som ikke er delt i inn og ut (eldre rader), og regnes som inn
    ai: list(d.ai, 12, (x) => (JOB_ID.test(x.id) && MONTH.test(x.month) ? {
      id: x.id, month: x.month, model: typeof x.model === 'string' && MODEL.test(x.model) ? x.model : null,
      calls: count(x.calls) ?? 0, failed: count(x.failed) ?? 0, in_tok: count(x.in_tok) ?? 0, out_tok: count(x.out_tok) ?? 0,
      tokens: count(x.tokens) ?? 0, cap: count(x.cap),
    } : null)),
    events: list(d.events, 100, (x) => (ACTION.test(x.action) && ['audit', 'error'].includes(x.kind) && time(x.at) ? {
      at: time(x.at), kind: x.kind, action: x.action, by: ['owner', 'user', 'system'].includes(x.by) ? x.by : null,
    } : null)),
  };
}

/** Tilstanden som vises: tjenestens egen, eller «silent» når rapporten er for gammel eller mangler. Alderen regnes fra
 *  når tjenesten så tilstanden (observed, `at` i rapporten), ikke fra når rapporten kom, så en rapport som kommer sent,
 *  ikke gjør tjenesten fersk. Uten observed (eldre rader) brukes mottakstiden. */
export function shownState(received, state, now = Date.now(), service = null, observed = null) {
  const seen = Number.isFinite(observed) && observed > 0 ? Math.min(observed, received ?? observed) : received;
  if (!received || !seen || now - seen > silentAfter(service)) return 'silent';
  return STATES.includes(state) ? state : 'down';
}
