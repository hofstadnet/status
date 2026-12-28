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
// - Hentinger som tjenestene melder (detail.backfill: henting bakover, import) blir ferdige: fram til da skriver de
//   rader og legger til data i tillegg til fast drift, etterpå ikke. Linja knekker derfor når en henting er ferdig.
//   Det hentingen står for, trekkes fra det målte nivået og den målte veksten, så det ikke telles to ganger.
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

/** Dager med tall som trengs før en vekst trekkes fram: færre dager gir bare dagens nivå, uten vekst. */
export const GROWTH_DAYS = { flow: 21, stock: 14 };
/** Høyeste vekst som godtas, som andel av nivået per år: en strøm kan høyst dobles og lagringen tredobles på et år. */
export const MAX_GROWTH = { flow: 1, stock: 2 };
const clampSlope = (v, level, kind) => Math.max(-level / 365, Math.min(v, (MAX_GROWTH[kind] * Math.max(level, 0)) / 365));

/**
 * En strøm: dagens nivå per dag (medianen av de siste 3 dagene med tall, så et varig fall eller en ferdig henting slår raskt inn), spredningen (kvartilene av de siste 14) og
 * vekst per dag i nivået. Veksten regnes bare med minst GROWTH_DAYS.flow dager, uten engangstopper, og er kappet til
 * MAX_GROWTH: et kort hopp (en henting, en gjenopprettingstest) blir ellers forlenget i årevis.
 */
export function flowModel(series, now) {
  const last30 = Array.from({ length: 30 }, (_, i) => dayOf(now - (30 - i) * DAY));
  const vals = last30.map((d) => (series && d in series ? num(series[d]) : null));
  const known = vals.filter((v) => v != null);
  const cap = 2 * median(known) || Infinity;
  const recent = known.slice(-3), spread = known.slice(-14).map((v) => Math.min(v, cap)).sort((a, b) => a - b);
  const level = median(recent);
  const levelLo = Math.min(level, quantile(spread, 0.25)), levelHi = Math.max(level, Math.min(2 * level, quantile(spread, 0.75)));
  if (known.length < GROWTH_DAYS.flow) return { level, levelLo, levelHi, slope: 0, lo: 0, hi: 0, n: known.length, grows: false };
  const ts = theilSen(vals.map((v, i) => [i, v == null ? NaN : Math.min(v, cap)]));
  return { level, levelLo, levelHi, slope: clampSlope(ts.slope, level, 'flow'), lo: clampSlope(ts.lo, level, 'flow'), hi: clampSlope(ts.hi, level, 'flow'), n: known.length, grows: true };
}

/**
 * Lagring: siste kjente størrelse og vekst per dag. series er { dag: byte }. Veksten regnes bare med minst
 * GROWTH_DAYS.stock dager og er kappet til MAX_GROWTH. raw er stigningen uten kapp, som brukes til å anslå farten på en
 * henting som ikke melder den selv.
 */
export function stockModel(series, current = null) {
  const days = Object.keys(series || {}).filter((d) => Number.isFinite(series[d])).sort();
  const t0 = days.length ? Date.parse(days[0]) : 0;
  const ts = theilSen(days.map((d) => [(Date.parse(d) - t0) / DAY, series[d]]));
  const level = current != null ? num(current) : num(days.length ? series[days.at(-1)] : 0);
  if (days.length < GROWTH_DAYS.stock) return { level, slope: 0, lo: 0, hi: 0, raw: ts.slope, n: days.length, grows: false };
  const c = (v) => Math.max(0, clampSlope(v, level, 'stock'));
  return { level, slope: c(ts.slope), lo: c(ts.lo), hi: c(ts.hi), raw: ts.slope, n: days.length, grows: true };
}

/**
 * Mengden for en del om m måneder: per måned for strømmer, nå-størrelsen for lagring. which: slope, lo eller hi.
 * steps er hentingene som er med i delen: { days (til ferdig), rate (per dag så lenge den går) }. For en strøm går
 * nivået ned med rate når hentingen er ferdig. For lagring vokser den med rate i tillegg til fast vekst til da.
 */
export function amountAt(c, m, extra = 0, which = 'slope') {
  const d = m * MONTH_DAYS, g = (1 + extra) ** (m / 12);
  const steps = c.steps || [];
  if (c.kind === 'flow') {
    const level = which === 'lo' ? c.levelLo ?? c.level : which === 'hi' ? c.levelHi ?? c.level : c.level;
    const running = steps.reduce((t, s) => t + (s.days == null || d < s.days ? s.rate : 0), 0);
    const base = Math.max(0, level - steps.reduce((t, s) => t + s.rate, 0));
    return Math.max(0, (base + running + c[which] * d) * MONTH_DAYS * g);
  }
  const added = steps.reduce((t, s) => t + s.rate * (s.days == null ? d : Math.min(d, s.days)), 0);
  return Math.max(0, c.level + c[which] * d * (1 + extra) + added);
}

/**
 * Hentingene tjenestene melder: hvor mye som er igjen, og farten. Farten er tjenestens egen, ellers målt her av hvor
 * mye som ble ferdig siden forrige telling (measured, fra updatePace).
 */
export function backfills(reports = [], now = Date.now(), measured = {}) {
  const out = [];
  for (const r of reports) {
    for (const b of r.report?.detail?.backfill || []) {
      const left = Math.max(0, num(b.total) - num(b.done));
      const own = num(b.per_day) || null, ours = num(measured?.[`${r.service}:${b.id}`]?.per_day) || null;
      out.push(pace({ service: r.service, id: b.id, label: b.label || b.id, done: num(b.done), total: num(b.total), left, store: b.store || 'd1',
        rows_per_unit: b.rows_per_unit ?? null, bytes_per_unit: b.bytes_per_unit ?? null, per_day: own || ours, pace: own ? 'reported' : ours ? 'measured' : null }, now));
    }
  }
  return out;
}

/**
 * Farten på hentingene, målt av Status: en telling per henting som byttes ut når den er minst et døgn gammel, og fart
 * per døgn regnet mot den når den er minst 6 timer gammel. Gir { "tjeneste:id": { at, done, per_day } }.
 */
export function updatePace(prev = {}, reports = [], now = Date.now()) {
  const out = {};
  for (const r of reports) {
    for (const b of r.report?.detail?.backfill || []) {
      const key = `${r.service}:${b.id}`, p = prev?.[key], done = num(b.done);
      if (!p || !Number.isFinite(p.at) || done < num(p.done)) { out[key] = { at: now, done, per_day: null }; continue; }
      const age = (now - p.at) / DAY;
      const per = age >= 0.25 ? Math.round(((done - num(p.done)) / age) * 10) / 10 : p.per_day ?? null;
      out[key] = age >= 1 ? { at: now, done, per_day: per } : { ...p, per_day: per };
    }
  }
  return out;
}

/** Dager til ferdig, datoen, og hvor mye hentingen skriver per dag så lenge den går og legger til i alt. */
function pace(b, now) {
  const days = b.left === 0 ? 0 : b.per_day > 0 ? b.left / b.per_day : null;
  return { ...b, days, eta: days == null ? null : dayOf(now + days * DAY),
    rows_per_day: b.left && b.per_day && b.rows_per_unit != null ? b.per_day * b.rows_per_unit : 0,
    bytes_left: b.bytes_per_unit != null ? b.left * b.bytes_per_unit : null };
}
/** Uten fart fra tjenesten og uten vekst å anslå den av: antatt ferdig innen så mange dager. */
export const ASSUMED_DAYS = 7;

/**
 * Legger hentingene inn i delene: skrivingen og lagringen i hoveddatabasen (d1) eller den største bøtta (r2). Det som
 * er igjen av hentingen legges til lagringen fram til den er ferdig, og trekkes fra den målte veksten, så det ikke
 * telles som fast. Skrivingen fra hentingen trekkes fra nivået når den er ferdig.
 */
function withBackfills(comps, list, now) {
  return list.map((b0) => {
    let b = b0;
    const mine = comps.filter((c) => c.service === b.service);
    const pick = (item) => mine.filter((c) => c.item === item).sort((a, x) => x.level - a.level)[0];
    const stock = pick(b.store === 'r2' ? 'r2_storage' : 'd1_storage');
    if (b.left && !b.per_day) {
      const est = stock && b.bytes_per_unit > 0 && stock.raw > 0 ? stock.raw / b.bytes_per_unit : null;
      b = pace({ ...b, per_day: est || b.left / ASSUMED_DAYS, pace: est ? 'estimated' : 'assumed' }, now);
      if (b.days < 1) b = { ...b, days: 1, eta: dayOf(now + DAY) };
    }
    if (!(b.days > 0)) return b;
    const flow = pick('d1_rows_written');
    if (flow && b.rows_per_day) flow.steps = [...(flow.steps || []), { days: b.days, rate: b.rows_per_day }];
    if (stock && b.bytes_left) {
      const rate = b.bytes_left / b.days;
      for (const k of ['slope', 'lo', 'hi']) stock[k] = Math.max(0, stock[k] - rate);
      stock.steps = [...(stock.steps || []), { days: b.days, rate }];
    }
    return b;
  });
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
export function forecast(usage, { reports = [], hist = {}, now = Date.now(), extra = 0, pace: measured = {} } = {}) {
  if (!usage) return null;
  const x = Number.isFinite(extra) ? Math.max(-0.9, Math.min(10, extra)) : 0;
  const comps = components(usage, reports, hist, now);
  const bf = withBackfills(comps, backfills(reports, now, measured), now);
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
    at: new Date(usage.at || now).toISOString(), extra: x, horizons: HORIZONS.map(at), curve, data: dataCurve(usage, comps, hist, x, now),
    backfills: bf.map((b) => ({ ...b, per_day: b.per_day == null ? null : Math.round(b.per_day * 10) / 10, rows_per_day: Math.round(b.rows_per_day || 0), days: b.days == null ? null : Math.round(b.days * 10) / 10 })),
    steady: steadyGrowth(comps), check: sanity(HORIZONS.map(at), comps, now, bf),
    limits: limits.sort((a, b) => (a.months ?? 1e9) - (b.months ?? 1e9)),
    basis: { flow_days: Math.max(0, ...comps.filter((c) => c.kind === 'flow').map((c) => c.n)), stock_days: stockDays.length ? Math.max(...stockDays) : 0, uncertain: minDays < MIN_DAYS || (stockDays.length ? Math.max(...stockDays) : 0) < MIN_DAYS, max_months: MAX_MONTHS },
  };
}

/**
 * Data som ligger lagret (D1 og R2): målt per dag de siste 30 dagene, og prognosen per måned i tre år med lav og høy.
 * Målt D1 kommer fra den egne historikken; dager før den finnes, bruker første kjente størrelse.
 */
export function dataCurve(usage, comps, hist = {}, extra = 0, now = Date.now()) {
  const days = Array.from({ length: 30 }, (_, i) => dayOf(now - (29 - i) * DAY));
  const histDays = Object.keys(hist || {}).sort();
  const d1Now = Object.values(usage?.d1 || {}).reduce((t, d) => t + num(d.bytes), 0);
  const d1At = (day) => {
    const known = histDays.filter((d) => d <= day).at(-1) ?? histDays[0];
    return known ? Object.values(hist[known]).reduce((t, v) => t + num(v), 0) : d1Now;
  };
  const history = days.map((day) => {
    const r2 = Object.values(usage?.r2 || {}).map((b) => b.bytes?.[day]).filter((v) => Number.isFinite(v));
    return r2.length ? { day, bytes: Math.round(r2.reduce((t, v) => t + v, 0) + (day === dayOf(now) ? d1Now : d1At(day))) } : null;
  }).filter(Boolean);
  const stock = comps.filter((c) => c.kind === 'stock');
  const sum = (m, which) => stock.reduce((t, c) => t + amountAt(c, m, extra, which), 0);
  const curve = Array.from({ length: 37 }, (_, m) => { const a = sum(m, 'lo'), b = sum(m, 'hi'); return { months: m, date: dayOf(now + m * MONTH_DAYS * DAY), bytes: Math.round(sum(m, 'slope')), lo: Math.round(Math.min(a, b)), hi: Math.round(Math.max(a, b)) }; });
  return { history, curve };
}

/**
 * Rimelighetssjekk. Anslaget er usikkert når
 * - kostnaden om ett år er mer enn tre ganger fast drift i dag og over 20 USD mer (for få dager eller et hopp), eller
 * - en henting pågår i en database der skrivingen er mye høyere enn hentingen forklarer (under halvparten), og den
 *   skrivingen betyr noe for kostnaden. Da er det faste nivået ukjent til hentingen er ferdig.
 * Gir { ok, reason, services, until, steady_month }.
 */
export function sanity(horizons, comps, now, list = []) {
  const flat = comps.map((c) => ({ ...c, slope: 0, lo: 0, hi: 0, steps: (c.steps || []).map((s) => ({ ...s, days: 0 })) }));
  const steady = costAt(flat, 0, 0, 'slope', now).total;
  const year = horizons.find((h) => h.months === 12)?.total ?? steady;
  const unclear = list.filter((b) => b.left > 0 && b.days > 0 && b.store !== 'r2').filter((b) => {
    const flow = comps.filter((c) => c.service === b.service && c.item === 'd1_rows_written').sort((a, x) => x.level - a.level)[0];
    return flow && flow.level * MONTH_DAYS > 0.2 * PRICES.items.d1_rows_written.included && num(b.rows_per_day) < 0.5 * flow.level;
  });
  const jump = year > 3 * steady && year - steady > 20;
  const until = unclear.map((b) => b.eta).filter(Boolean).sort().at(-1) || null;
  return { steady_month: steady, ok: !jump && !unclear.length, reason: unclear.length ? 'backfill' : jump ? 'jump' : null,
    services: [...new Set(unclear.map((b) => b.service))], until,
    growing: comps.filter((c) => c.grows).length, short: comps.filter((c) => !c.grows).length };
}

/** Fast tilvekst per tjeneste og type: byte per dag lagret og skrevne rader per dag, uten hentingene. */
export function steadyGrowth(comps) {
  const out = {};
  for (const c of comps) {
    const o = (out[c.service] ??= { bytes_per_day: 0, rows_per_day: 0 });
    if (c.kind === 'stock') o.bytes_per_day += Math.max(0, c.slope);
    if (c.item === 'd1_rows_written') o.rows_per_day += Math.max(0, c.level - (c.steps || []).reduce((t, s) => t + s.rate, 0));
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { bytes_per_day: Math.round(v.bytes_per_day), rows_per_day: Math.round(v.rows_per_day) }]));
}

/** Om dagens rad i historikken skal skrives: bare én gang i døgnet, og bare fra en måling der lista over databasene
 *  svarte. En feil rett etter midnatt blir da ikke dagens tall, og en riktig måling senere samme dag kommer med. */
export const histDue = (hist, usage, now = Date.now()) => !!usage && !(usage.stale && 'd1' in usage.stale) && !hist?.[dayOf(now)];

/** Én rad i den egne historikken over størrelsen på databasene: { dag: { database: byte } }, høyst 400 dager. */
export function appendHist(hist, usage, now = Date.now(), keep = 400) {
  const h = { ...(hist || {}) };
  const day = dayOf(now);
  h[day] = Object.fromEntries(Object.entries(usage?.d1 || {}).filter(([, d]) => Number.isFinite(d.bytes)).map(([n, d]) => [n, d.bytes]));
  const days = Object.keys(h).sort();
  for (const d of days.slice(0, Math.max(0, days.length - keep))) delete h[d];
  return h;
}
