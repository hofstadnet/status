// Tidsseriene til dashbordet i Avansert (fanen Målinger). Lagring og spørring er skilt fra visningen: collect() gjør om
// det som alt er lagret (rapportene, de egne sjekkene og bruken hos Cloudflare) til én form, catalog() lister
// måletallene og series() gir punktene. Visningen kjenner bare denne formen, så et annet visningslag kan kobles på.
//
// Nye måletall dukker opp av seg selv: hvert tallfelt i en liste i detail som heter *_days (kontrakten
// hofstadnet-status/1), blir et måletall per tjeneste, og en ny tjeneste blir en ny serie. Navnene følger
// OpenTelemetry der det finnes et (guidelines/observability.md), ellers hofstadnet.*.

export const HOUR = 3600 * 1000;
export const DAY = 24 * HOUR;
/** Lengste tidsrom som kan spørres om. */
export const MAX_RANGE_MS = 90 * DAY;
/** Flest serier i ett svar. Flere enn åtte farger kan ikke skilles sikkert, så resten slås sammen i visningen. */
export const MAX_SERIES = 12;

const METRIC = /^[a-z0-9_.]{1,64}$/;
const ENTITY = /^[a-z0-9_.-]{1,64}$/;

/** Kjente navn. Felt som ikke står her, får navnet hofstadnet.<liste>.<felt>. */
const NAMES = {
  'api.requests': 'http.server.request.count',
  'api.errors': 'http.server.request.errors',
  'api.slow': 'http.server.request.slow',
  'api.avg_ms': 'http.server.request.duration',
  'size.db_bytes': 'db.client.size',
  'size.rows': 'db.client.rows',
};

/** Enheten av feltnavnet: _ms er millisekunder, bytes er byte, resten er antall. */
export function unitOf(field) {
  if (/(^|_)ms$/.test(field)) return 'ms';
  if (/bytes$/.test(field)) return 'bytes';
  if (field === 'uptime') return 'percent';
  return 'count';
}

const dayStart = (d) => Date.parse(`${d}T00:00:00Z`);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Alle seriene som finnes, i én form: { metric, kind, entity, step, unit, points: [[t, v], ...] }.
 * kind sier hva entity er: service (flights, wx, …), site (en sjekket adresse), db, worker eller bucket.
 */
export function collect({ reports = [], probeHours = [], probeDays = [], usage = null } = {}) {
  const out = [];
  for (const r of reports) {
    const d = r?.report?.detail;
    if (!d || !ENTITY.test(r.service)) continue;
    for (const [key, rows] of Object.entries(d)) {
      if (!key.endsWith('_days') || !Array.isArray(rows)) continue;
      const list = key.slice(0, -5);
      const fields = new Set();
      for (const x of rows) for (const [k, v] of Object.entries(x || {})) if (k !== 'day' && isNum(v)) fields.add(k);
      for (const f of fields) {
        const short = `${list}.${f}`;
        if (!METRIC.test(short)) continue;
        out.push({
          metric: NAMES[short] || `hofstadnet.${short}`, kind: 'service', entity: r.service, step: 'day', unit: unitOf(f),
          points: rows.filter((x) => typeof x?.day === 'string' && isNum(x[f])).map((x) => [dayStart(x.day), x[f]]).sort((a, b) => a[0] - b[0]),
        });
      }
    }
  }
  // De egne sjekkene: per time de siste 8 dagene, per døgn ellers. Andelen oppe i prosent og snittid.
  for (const [rows, step] of [[probeHours, 'hour'], [probeDays, 'day']]) {
    const by = new Map();
    for (const x of rows) {
      if (!ENTITY.test(x.slug)) continue;
      if (!by.has(x.slug)) by.set(x.slug, { up: [], ms: [] });
      const s = by.get(x.slug);
      if (x.n > 0) s.up.push([x.t, Math.round((x.ok / x.n) * 1e4) / 100]);
      if (x.ms_n > 0) s.ms.push([x.t, Math.round(x.ms_sum / x.ms_n)]);
    }
    for (const [slug, s] of by) {
      out.push({ metric: 'hofstadnet.probe.uptime', kind: 'site', entity: slug, step, unit: 'percent', points: s.up.sort((a, b) => a[0] - b[0]) });
      out.push({ metric: 'hofstadnet.probe.duration', kind: 'site', entity: slug, step, unit: 'ms', points: s.ms.sort((a, b) => a[0] - b[0]) });
    }
  }
  // Bruken hos Cloudflare per database, Worker og bøtte (src/usage.js), per døgn
  const daily = (obj) => Object.entries(obj || {}).filter(([d, v]) => /^\d{4}-\d{2}-\d{2}$/.test(d) && isNum(v)).map(([d, v]) => [dayStart(d), v]).sort((a, b) => a[0] - b[0]);
  const add = (metric, kind, name, unit, obj) => {
    const entity = String(name).toLowerCase().replace(/[^a-z0-9_.-]/g, '-').slice(0, 64);
    const points = daily(obj);
    if (ENTITY.test(entity) && points.length) out.push({ metric, kind, entity, step: 'day', unit, points });
  };
  if (usage) {
    for (const [name, x] of Object.entries(usage.d1 || {})) {
      add('hofstadnet.d1.rows_written', 'db', name, 'count', x.written);
      add('hofstadnet.d1.rows_read', 'db', name, 'count', x.read);
    }
    for (const [name, x] of Object.entries(usage.workers || {})) {
      add('hofstadnet.worker.requests', 'worker', name, 'count', x.requests);
      add('hofstadnet.worker.errors', 'worker', name, 'count', x.errors);
    }
    for (const [name, x] of Object.entries(usage.r2 || {})) add('hofstadnet.r2.bytes', 'bucket', name, 'bytes', x.bytes);
  }
  return out.filter((s) => s.points.length);
}

/** Måletallene som finnes: navn, enhet, hva seriene er, hvilke serier og tidsrommet de dekker. */
export function catalog(all) {
  const by = new Map();
  for (const s of all) {
    const c = by.get(s.metric) || { metric: s.metric, unit: s.unit, kind: s.kind, steps: [], entities: [], from: Infinity, to: -Infinity };
    if (!c.entities.includes(s.entity)) c.entities.push(s.entity);
    if (!c.steps.includes(s.step)) c.steps.push(s.step);
    c.from = Math.min(c.from, s.points[0][0]);
    c.to = Math.max(c.to, s.points.at(-1)[0]);
    by.set(s.metric, c);
  }
  return [...by.values()].map((c) => ({ ...c, entities: c.entities.sort(), from: new Date(c.from).toISOString(), to: new Date(c.to).toISOString() }))
    .sort((a, b) => a.metric.localeCompare(b.metric));
}

/** Leser og sjekker spørringen. Ugyldige verdier gir en feil med tekst, ikke et tomt svar. */
export function parseQuery(params, now = Date.now()) {
  const metric = params.get('metric') || '';
  if (!METRIC.test(metric)) return { error: 'Ugyldig måletall' };
  const entities = (params.get('entity') || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (entities.length > MAX_SERIES || entities.some((x) => !ENTITY.test(x))) return { error: 'Ugyldig serie' };
  const to = params.has('to') ? Number(params.get('to')) : now;
  const from = params.has('from') ? Number(params.get('from')) : to - 7 * DAY;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return { error: 'Ugyldig tidsrom' };
  return { metric, entities, from: Math.max(from, to - MAX_RANGE_MS), to };
}

/**
 * Punktene for ett måletall i tidsrommet, én serie per tjeneste, adresse eller ressurs. Finnes både timer og døgn,
 * brukes timer når tidsrommet er høyst 8 dager og dekkes av dem, ellers døgn.
 */
export function series(all, { metric, entities = [], from, to }) {
  const mine = all.filter((s) => s.metric === metric && (!entities.length || entities.includes(s.entity)));
  const hourly = mine.filter((s) => s.step === 'hour');
  const useHours = hourly.length && to - from <= 8 * DAY && hourly.some((s) => s.points[0][0] <= from + HOUR);
  const step = useHours ? 'hour' : mine.some((s) => s.step === 'day') ? 'day' : 'hour';
  const picked = mine.filter((s) => s.step === step)
    .map((s) => ({ entity: s.entity, kind: s.kind, points: s.points.filter(([t]) => t + (step === 'day' ? DAY : HOUR) > from && t <= to) }))
    .filter((s) => s.points.length)
    .sort((a, b) => a.entity.localeCompare(b.entity))
    .slice(0, MAX_SERIES);
  return {
    metric, unit: mine[0]?.unit || null, step, from: new Date(from).toISOString(), to: new Date(to).toISOString(),
    series: picked.map((s) => ({ entity: s.entity, kind: s.kind, points: s.points.map(([t, v]) => [new Date(t).toISOString(), v]) })),
  };
}

/** Leser det som trengs fra D1. reportList er svaret fra reports() i src/store.js. */
export async function loadInputs(db, reportList, usage, now = Date.now()) {
  const [h, d] = await Promise.all([
    db.prepare('SELECT slug, t, n, ok, ms_sum, ms_n FROM probe_hour WHERE t >= ?1').bind(now - 8 * DAY).all(),
    db.prepare('SELECT slug, t, n, ok, ms_sum, ms_n FROM probe_day WHERE t >= ?1').bind(now - MAX_RANGE_MS).all(),
  ]);
  return { reports: reportList, probeHours: h.results || [], probeDays: d.results || [], usage };
}
