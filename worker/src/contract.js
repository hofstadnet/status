// Kontrakten for det wx og flights sender (hofstadnet-status/1), over service binding til StatusIngest.report().
//
// Bare tilstander og tall: aldri navn på kilder eller stasjoner, adresser eller feiltekst. Mottaket bygger et nytt
// objekt av de kjente feltene og dropper resten, så noe som sendes ved en feil, aldri lagres eller vises.
// Nye felt legges inn her og i README-en (worker/README.md) i samme pull request.

export const SCHEMA = 'hofstadnet-status/1';
/** Største snapshot som tas imot, målt som JSON. */
export const MAX_BYTES = 16 * 1024;
/** Uten ny rapport på så lang tid vises tjenesten som stille, altså feil. */
export const SILENT_AFTER_MS = 15 * 60 * 1000;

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

/** Tilstanden som vises: tjenestens egen, eller «silent» når rapporten er for gammel eller mangler. */
export function shownState(received, state, now = Date.now()) {
  if (!received || now - received > SILENT_AFTER_MS) return 'silent';
  return STATES.includes(state) ? state : 'down';
}
