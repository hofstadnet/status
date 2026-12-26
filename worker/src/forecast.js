// Vekstprognose for kostnaden (FinOps): hvor bruken og kostnaden havner om 3, 6, 12 og 36 måneder hvis den målte
// veksten fortsetter, og når hver grense i planen nås. Regnes av tallene som alt finnes (bruken som hentes én gang i
// timen, størrelsen på databasene i rapportene fra tjenestene og en egen historikk over størrelsen på hver database),
// så det koster ingen nye kall.
//
// Modellen er bevisst enkel og robust:
// - Strømmer (kall, CPU, leste og skrevne rader, logger, R2-kall): dagens nivå er medianen per dag de siste 14 dagene,
//   så engangsjobber som henting bakover ikke regnes som drift. Veksten er Theil–Sen-stigningen (medianen av
//   stigningene mellom alle par av dager) over de siste 30 dagene, med toppene kappet ved to ganger medianen.
// - Lagring (D1 og R2): siste størrelse og Theil–Sen-stigningen over historikken som finnes.
// - Usikkerheten er kvartilene av de parvise stigningene (lav og høy). Med under 14 dager å regne på er anslaget merket
//   som usikkert.
// - Egen vekst (extra, prosent per år) legges oppå: strømmene ganges med (1 + extra) per år, og lagringen vokser
//   tilsvarende fortere. Det er for «hva om vi får flere stasjoner eller brukere».

import { PRICES, costOf, serviceOf } from './cost.js';

const DAY = 864e5;
const MONTH_DAYS = 30.4;
export const HORIZONS = [3, 6, 12, 36];
// Grensene letes etter i høyst ti år fram
const MAX_MONTHS = 120;
export const MIN_DAYS = 14;
/** Grensen per D1-database, som ikke kan økes. */
export const D1_DB_LIMIT = 10e9;

const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const round2 = (v) => Math.round(v * 100) / 100;
const median = (l) => { const x = [...l].sort((a, b) => a - b), m = x.length >> 1; return x.length ? (x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2) : 0; };
const quantile = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))] : 0);

/** Theil–Sen for punktene [dag, verdi]: stigning per dag (median) og kvartilene, som lav og høy. */
export function theilSen(points) {
  const p = points.filter(([, v]) => Number.isFinite(v));
  const s = [];
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[j][0] !== p[i][0]) s.push((p[j][1] - p[i][1]) / (p[j][0] - p[i][0]));
  s.sort((a, b) => a - b);
  return { slope: s.length ? median(s) : 0, lo: quantile(s, 0.25), hi: quantile(s, 0.75), n: p.length };
}

/** En strøm: dagens nivå per dag (median siste 14) og vekst per dag i nivået, uten engangstopper. */
export function flowModel(series, now) {
  const last30 = Array.from({ length: 30 }, (_, i) => dayOf(now - (30 - i) * DAY));
  const vals = last30.map((d) => (series && d in series ? num(series[d]) : null));
  const known = vals.filter((v) => v != null);
  const cap = 2 * median(known) || Infinity;
  const ts = theilSen(vals.map((v, i) => [i, v == null ? NaN : Math.min(v, cap)]));
  const level = median(vals.slice(-14).filter((v) => v != null));
  return { level, ...ts };
}

/** Lagring: siste kjente størrelse og vekst per dag. series er { dag: byte }. */
export function stockModel(series, current = null) {
  const days = Object.keys(series || {}).filter((d) => Number.isFinite(series[d])).sort();
  const t0 = days.length ? Date.parse(days[0]) : 0;
  const ts = theilSen(days.map((d) => [(Date.parse(d) - t0) / DAY, series[d]]));
  const last = days.length ? series[days.at(-1)] : 0;
  return { level: current != null ? num(current) : num(last), ...ts };
}

/** Mengden for en del om m måneder: per måned for strømmer, nå-størrelsen for lagring. which: slope, lo eller hi. */
export function amountAt(c, m, extra = 0, which = 'slope') {
  const d = m * MONTH_DAYS, g = (1 + extra) ** (m / 12);
  if (c.kind === 'flow') return Math.max(0, (c.level + c[which] * d) * MONTH_DAYS * g);
  return Math.max(0, c.level + c[which] * d * (1 + extra));
}

/** Delene prognosen regnes av: én per type og ressurs (Worker, database, bøtte), med tjenesten den hører til. */
export function components(usage, reports = [], hist = {}, now = Date.now()) {
  const out = [];
  if (!usage) return out;
  const add = (item, name, kind, model) => out.push({ item, name, service: serviceOf(name), kind, ...model });
  for (const [name, w] of Object.entries(usage.workers || {})) {
    add('workers_requests', name, 'flow', flowModel(w.requests, now));
    add('workers_cpu', name, 'flow', flowModel(w.cpu_ms, now));
  }
  // Størrelsen per database: egen historikk (d1_hist), og for hoveddatabasen til en tjeneste også size_days fra rapporten
  const main = {};
  for (const [name, d] of Object.entries(usage.d1 || {})) { const s = serviceOf(name); if (!main[s] || num(d.bytes) > num(usage.d1[main[s]].bytes)) main[s] = name; }
  for (const [name, d] of Object.entries(usage.d1 || {})) {
    add('d1_rows_read', name, 'flow', flowModel(d.read, now));
    add('d1_rows_written', name, 'flow', flowModel(d.written, now));
    const series = {};
    const rep = reports.find((r) => r.service === serviceOf(name));
    if (rep && main[rep.service] === name) for (const x of rep.report?.detail?.size_days || []) if (Number.isFinite(x.db_bytes)) series[x.day] = x.db_bytes;
    for (const [day, dbs] of Object.entries(hist || {})) if (Number.isFinite(dbs?.[name])) series[day] = dbs[name];
    add('d1_storage', name, 'stock', stockModel(series, d.bytes));
  }
  for (const [name, b] of Object.entries(usage.r2 || {})) add('r2_storage', name, 'stock', stockModel(b.bytes));
  if (usage.r2ops) { add('r2_class_a', 'r2', 'flow', flowModel(usage.r2ops.a, now)); add('r2_class_b', 'r2', 'flow', flowModel(usage.r2ops.b, now)); }
  for (const [name, l] of Object.entries(usage.logs || {})) add('logs_ingest', name, 'flow', flowModel(l.bytes, now));
  return out;
}

/** Kostnaden per måned om m måneder: planen pluss det over grensene, og fordelt på tjenestene etter andel av bruken. */
function costAt(comps, m, extra, which, now) {
  const date = now + m * MONTH_DAYS * DAY;
  const byItem = {}, byService = {};
  for (const c of comps) {
    const a = amountAt(c, m, extra, which);
    const it = (byItem[c.item] ??= { amount: 0, by: {} });
    it.amount += a; it.by[c.service] = (it.by[c.service] || 0) + a;
  }
  let total = PRICES.base;
  for (const [id, it] of Object.entries(byItem)) {
    const cost = costOf(id, it.amount, date);
    total += cost;
    for (const [svc, a] of Object.entries(it.by)) byService[svc] = (byService[svc] || 0) + (it.amount ? cost * (a / it.amount) : 0);
  }
  return { total: round2(total), by_service: Object.fromEntries(Object.entries(byService).map(([k, v]) => [k, round2(v)])), amounts: Object.fromEntries(Object.entries(byItem).map(([k, v]) => [k, v.amount])) };
}

/** Første måned (med en tidels presisjon) der f(m) > grensen, eller null innen MAX_MONTHS. */
function crossing(f, limit) {
  if (f(0) > limit) return 0;
  for (let m = 0.1; m <= MAX_MONTHS; m += 0.1) if (f(m) > limit) return Math.round(m * 10) / 10;
  return null;
}

/**
 * Hele prognosen: kostnaden om HORIZONS måneder (med lav og høy), en kurve per måned i tre år, og når hver grense i
 * planen (og 10 GB per D1-database) nås, med kostnaden da.
 */
export function forecast(usage, { reports = [], hist = {}, now = Date.now(), extra = 0 } = {}) {
  if (!usage) return null;
  const x = Number.isFinite(extra) ? Math.max(-0.9, Math.min(10, extra)) : 0;
  const comps = components(usage, reports, hist, now);
  const at = (m) => ({ months: m, date: dayOf(now + m * MONTH_DAYS * DAY), ...costAt(comps, m, x, 'slope', now), lo: costAt(comps, m, x, 'lo', now).total, hi: costAt(comps, m, x, 'hi', now).total });
  const curve = Array.from({ length: 37 }, (_, m) => { const c = at(m); return { months: m, date: c.date, total: c.total, lo: Math.min(c.lo, c.hi), hi: Math.max(c.lo, c.hi) }; });
  const limits = [];
  const toDate = (m) => (m == null ? null : dayOf(now + m * MONTH_DAYS * DAY));
  for (const [id, p] of Object.entries(PRICES.items)) {
    const mine = comps.filter((c) => c.item === id);
    if (!mine.length) continue;
    const sum = (which) => (m) => mine.reduce((t, c) => t + amountAt(c, m, x, which), 0);
    const m = crossing(sum('slope'), p.included);
    const early = crossing(sum('hi'), p.included), late = crossing(sum('lo'), p.included);
    // Tjenesten som bidrar mest til veksten
    const top = [...mine].sort((a, b) => (amountAt(b, 12, x) - amountAt(b, 0, x)) - (amountAt(a, 12, x) - amountAt(a, 0, x)))[0];
    limits.push({ id, label: p.label, kind: p.kind, limit: p.included, now: sum('slope')(0), months: m, date: toDate(m),
      earliest: toDate(early), latest: toDate(late), cost_then: m == null ? null : costAt(comps, m, x, 'slope', now).total, service: top?.service || null });
  }
  // 10 GB per D1-database: én linje per database som vokser
  for (const c of comps.filter((c) => c.item === 'd1_storage')) {
    const m = crossing((mm) => amountAt(c, mm, x), D1_DB_LIMIT);
    if (m == null && !(c.slope > 0)) continue;
    limits.push({ id: 'd1_db_max', label: 'D1-databasen (grense 10 GB)', kind: 'bytes', limit: D1_DB_LIMIT, now: c.level, months: m, date: toDate(m),
      earliest: toDate(crossing((mm) => amountAt(c, mm, x, 'hi'), D1_DB_LIMIT)), latest: toDate(crossing((mm) => amountAt(c, mm, x, 'lo'), D1_DB_LIMIT)),
      cost_then: m == null ? null : costAt(comps, m, x, 'slope', now).total, service: c.service, what: c.name });
  }
  const minDays = comps.length ? Math.min(...comps.map((c) => c.n)) : 0;
  const stockDays = comps.filter((c) => c.kind === 'stock').map((c) => c.n);
  return {
    at: new Date(usage.at || now).toISOString(), extra: x, horizons: HORIZONS.map(at), curve,
    limits: limits.sort((a, b) => (a.months ?? 1e9) - (b.months ?? 1e9)),
    basis: { flow_days: Math.max(0, ...comps.filter((c) => c.kind === 'flow').map((c) => c.n)), stock_days: stockDays.length ? Math.max(...stockDays) : 0, uncertain: minDays < MIN_DAYS || (stockDays.length ? Math.max(...stockDays) : 0) < MIN_DAYS, max_months: MAX_MONTHS },
  };
}

/** Én rad i den egne historikken over størrelsen på databasene: { dag: { database: byte } }, høyst 400 dager. */
export function appendHist(hist, usage, now = Date.now(), keep = 400) {
  const h = { ...(hist || {}) };
  const day = dayOf(now);
  h[day] = Object.fromEntries(Object.entries(usage?.d1 || {}).filter(([, d]) => Number.isFinite(d.bytes)).map(([n, d]) => [n, d.bytes]));
  const days = Object.keys(h).sort();
  for (const d of days.slice(0, Math.max(0, days.length - keep))) delete h[d];
  return h;
}
