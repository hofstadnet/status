// Kostnad (FinOps): beregnet kostnad hittil i faktureringsperioden og anslag for hele perioden, fordelt på type og tjeneste, med det
// planen har med trukket fra. Regnes av bruken som alt hentes én gang i timen (src/usage.js), så det koster ingen nye kall
// eller skrivinger. Dette er et anslag ut fra listeprisene, ikke fakturaen: perioden følger abonnementsdatoen
// (BILLING_DAY eller Cloudflare, src/usage.js billingPeriod), og Cloudflare avrunder selv.
//
// Prisene står bare her, med datoen de ble hentet. Andre tråder (kald lagring) bruker samme tall.

import { periodOf, flow, storageAverage, rateOf, quietOf } from './usage.js';

export const PRICES = {
  fetched: '2026-12-26',
  currency: 'USD',
  plan: 'Workers Paid',
  sources: [
    'https://developers.cloudflare.com/workers/platform/pricing/',
    'https://developers.cloudflare.com/d1/platform/pricing/',
    'https://developers.cloudflare.com/r2/pricing/',
    'https://developers.cloudflare.com/observability/pricing/',
  ],
  /** Kursen til kronebeløpene: Norges Banks midtkurs for USD, med datoen den gjelder for. */
  nok: { rate: 9.9504, date: '2026-12-23', source: 'Norges Bank' },
  /** Fast pris per måned for planen. */
  base: 5,
  /** Per type: det planen har med per måned, og prisen per enhet over det. unit er enheten prisen gjelder. */
  items: {
    workers_requests: { label: 'Kall til Workers', included: 10e6, price: 0.30, unit: 1e6, kind: 'count' },
    workers_cpu: { label: 'CPU-tid i Workers', included: 30e6, price: 0.02, unit: 1e6, kind: 'ms' },
    d1_rows_read: { label: 'Leste rader i D1', included: 25e9, price: 0.001, unit: 1e6, kind: 'count' },
    d1_rows_written: { label: 'Skrevne rader i D1', included: 50e6, price: 1.00, unit: 1e6, kind: 'count' },
    d1_storage: { label: 'Lagring i D1', included: 5e9, price: 0.75, unit: 1e9, kind: 'bytes', stock: true },
    // 0,015 USD for eksisterende abonnement til 15.3.2027, så 0,0185 (priceFrom)
    r2_storage: { label: 'Lagring i R2 (standard)', included: 10e9, price: 0.015, unit: 1e9, kind: 'bytes', stock: true, priceFrom: { date: '2027-03-15', price: 0.0185 } },
    r2_class_a: { label: 'R2 klasse A (skriving, lister)', included: 1e6, price: 4.50, unit: 1e6, kind: 'count' },
    r2_class_b: { label: 'R2 klasse B (lesing)', included: 10e6, price: 0.36, unit: 1e6, kind: 'count' },
    logs_ingest: { label: 'Logger (Workers Observability)', included: 50e9, price: 0.25, unit: 1e9, kind: 'bytes' },
  },
};

/**
 * Andre løsninger for databasen, til sammenligningen i Kostnad. Formlene og prisene kommer fra vurderingen av kald
 * lagring (26.12.2026). Alle beholder Workers Paid (base). W = skrevne mill. per måned, R = leste mill. per måned,
 * Sd = GB i databasen, Sr = GB i R2, f = ganger dagens bruk. Egen server er ikke med: driftsarbeid kan ikke regnes som
 * en formel.
 */
export const ALTERNATIVES = {
  fetched: '2026-12-26',
  list: [
    { id: 'cloudflare', label: 'Cloudflare (i dag)', source: 'https://developers.cloudflare.com/d1/platform/pricing/',
      cost: ({ W, R, Sd, Sr }, at) => 1.00 * Math.max(0, W - 50) + 0.001 * Math.max(0, R - 25000) + 0.75 * Math.max(0, Sd - 5) + priceOf('r2_storage', at) * Math.max(0, Sr - 10) },
    { id: 'neon', label: 'Neon (Postgres)', source: 'https://neon.com/pricing',
      // Alltid på (innsamleren skriver hvert minutt). Større maskin når bruken vokser. Ingen pris per rad.
      cost: ({ Sd }, at, f) => 0.106 * 730 * (f <= 2 ? 0.25 : f <= 5 ? 0.5 : 1) + 0.35 * Sd },
    { id: 'turso', label: 'Turso', source: 'https://turso.tech/pricing',
      cost: ({ W, R, Sd }) => Math.min(
        5.99 + 1.00 * Math.max(0, W - 25) + 1.00 * Math.max(0, R - 2500) / 1000 + 0.75 * Math.max(0, Sd - 9),
        29 + 0.80 * Math.max(0, W - 100) + 0.80 * Math.max(0, R - 100000) / 1000 + 0.50 * Math.max(0, Sd - 24)) },
  ],
};
/** Prisene regnes som gamle etter så mange dager, og fanen sier fra. */
export const PRICE_MAX_AGE_DAYS = 90;
export const COMPARE_FACTORS = [1, 2, 5, 10];

/** Sammenligningen: kostnad per måned med planen for hver løsning ved 1, 2, 5 og 10 ganger fast drift, og hvor et bytte lønner seg. */
export function compare(steady, now = Date.now()) {
  const base = { W: num(steady?.d1_rows_written) / 1e6, R: num(steady?.d1_rows_read) / 1e6, Sd: num(steady?.d1_storage) / 1e9, Sr: num(steady?.r2_storage) / 1e9 };
  const at = (f) => Object.fromEntries(ALTERNATIVES.list.map((a) => [a.id, round2(PRICES.base + a.cost({ W: base.W * f, R: base.R * f, Sd: base.Sd * f, Sr: base.Sr * f }, now, f))]));
  const rows = COMPARE_FACTORS.map((f) => ({ factor: f, costs: at(f) }));
  // Første f (med en tidels presisjon, opp til 50) der en annen løsning er billigere enn Cloudflare
  let breakeven = null;
  for (let f = 1; f <= 50 && !breakeven; f = Math.round((f + 0.1) * 10) / 10) {
    const c = at(f), best = Object.entries(c).filter(([id]) => id !== 'cloudflare').sort((a, b) => a[1] - b[1])[0];
    if (best && best[1] < c.cloudflare) breakeven = { factor: f, alternative: best[0], cloudflare: c.cloudflare, cost: best[1] };
  }
  const age = Math.floor((now - Date.parse(ALTERNATIVES.fetched)) / 864e5);
  return { basis: { written_m: round2(base.W), read_m: round2(base.R), d1_gb: round2(base.Sd), r2_gb: round2(base.Sr) }, rows, breakeven,
    alternatives: ALTERNATIVES.list.map(({ id, label, source }) => ({ id, label, source })), fetched: ALTERNATIVES.fetched, age_days: age, stale: age > PRICE_MAX_AGE_DAYS };
}

/** Forslag til månedsbudsjett: planen og litt rom. Eieren velger beløpet (BUDGET_USD i wrangler.jsonc). */
export const SUGGESTED_BUDGET = 10;
/** «Hva om»-gangene: hvor mye mer som kommer inn eller ligger lagret. */
export const SCENARIOS = [2, 5, 10];
const MONTH_DAYS = 30.4;

const DAY = 864e5;
const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const round2 = (v) => Math.round(v * 100) / 100;

/** Hvilken tjeneste en Worker, database eller bøtte hører til, ut fra navnet. */
export function serviceOf(name) {
  const n = String(name || '').toLowerCase();
  if (n === 'hofstadnet-status' || n.startsWith('hofstadnet-status-')) return 'status';
  if (n.startsWith('hofstadnet-airspace') || n === 'airspace') return 'airspace';
  if (n.startsWith('hofstadnet-account') || n.startsWith('account-')) return 'account';
  if (n === 'hofstadnet-web' || n.startsWith('hofstadnet-web-')) return 'web';
  if (n === 'wx' || n.startsWith('wx-') || n.startsWith('hofstadnet-wx')) return 'wx';
  if (n === 'flights' || n.startsWith('flights-') || n.startsWith('hofstadnet-flights')) return 'flights';
  return 'other';
}

/** Prisen for en type på en dato (noen priser endres fra en kjent dato). */
export function priceOf(id, now = Date.now()) {
  const p = PRICES.items[id];
  return p.priceFrom && dayOf(now) >= p.priceFrom.date ? p.priceFrom.price : p.price;
}

/** Kostnaden for én mengde i en måned: bare det som er over det planen har med. */
export function costOf(id, amount, now = Date.now()) {
  const p = PRICES.items[id];
  return round2((Math.max(0, num(amount) - p.included) / p.unit) * priceOf(id, now));
}

/**
 * Bruken per type og tjeneste i faktureringsperioden (src/usage.js periodOf): hittil og anslag for hele perioden (farten
 * per serie, rateOf). Lagring i R2 er snittet over perioden (GB-måneder), D1 det som ligger nå.
 * Gir { [type]: { used, projected, by: { [tjeneste]: { used, projected } } } }.
 */
export function amounts(usage, now = Date.now()) {
  const period = periodOf(usage, now);
  const out = {};
  const put = (id, svc, used, projected, low = projected) => {
    const o = (out[id] ??= { used: 0, projected: 0, low: 0, by: {} });
    const b = (o.by[svc] ??= { used: 0, projected: 0 });
    o.used += used; o.projected += projected; o.low += low; b.used += used; b.projected += projected;
  };
  const add = (id, svc, series) => { const f = flow([series], period, now); put(id, svc, f.used, f.projected, f.low); };
  const stock = (id, svc, bytes) => put(id, svc, num(bytes), num(bytes));
  for (const [name, w] of Object.entries(usage?.workers || {})) {
    add('workers_requests', serviceOf(name), w.requests);
    add('workers_cpu', serviceOf(name), w.cpu_ms);
  }
  for (const [name, d] of Object.entries(usage?.d1 || {})) {
    add('d1_rows_read', serviceOf(name), d.read);
    add('d1_rows_written', serviceOf(name), d.written);
    stock('d1_storage', serviceOf(name), d.bytes);
  }
  for (const [name, b] of Object.entries(usage?.r2 || {})) {
    const latest = Object.keys(b.bytes || {}).sort().at(-1);
    const avg = storageAverage([b.bytes || {}], period, latest ? num(b.bytes[latest]) : 0);
    put('r2_storage', serviceOf(name), avg.used, avg.projected, avg.low);
  }
  // R2-kallene er ikke per bøtte i tallene vi henter, så de føres samlet
  if (usage?.r2ops) { add('r2_class_a', 'other', usage.r2ops.a); add('r2_class_b', 'other', usage.r2ops.b); }
  for (const [name, l] of Object.entries(usage?.logs || {})) add('logs_ingest', serviceOf(name), l.bytes);
  // Brukt hittil for D1 fra summen for kontoen (src/usage.js d1_total); forskjellen føres på «other»
  const period2 = period;
  for (const [id, key] of [['d1_rows_written', 'written'], ['d1_rows_read', 'read']]) {
    const t = usage?.d1_total?.[key];
    if (!t || !out[id]) continue;
    const d = period2.days.reduce((u, k) => u + num(t[k]), 0) - out[id].used;
    put(id, 'other', d, d, d);
  }
  for (const id of Object.keys(PRICES.items)) out[id] ??= { used: 0, projected: 0, low: 0, by: {} };
  return out;
}

/**
 * En hel måned i fast drift: for strømmene medianen per døgn de siste 14 dagene (bare dager med tall) ganger en måned,
 * og for lagringen det som ligger nå. Gir { [type]: mengde }.
 */
export function steadyMonth(usage, now = Date.now()) {
  const last14 = Array.from({ length: 14 }, (_, i) => dayOf(now - (14 - i) * DAY));
  const med = (l) => { const x = [...l].sort((p, q) => p - q), m = x.length >> 1; return x.length ? (x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2) : 0; };
  const level = (series) => med(last14.filter((k) => series && k in series).map((k) => num(series[k]))) * MONTH_DAYS;
  const out = Object.fromEntries(Object.keys(PRICES.items).map((id) => [id, 0]));
  for (const w of Object.values(usage?.workers || {})) { out.workers_requests += level(w.requests); out.workers_cpu += level(w.cpu_ms); }
  for (const d of Object.values(usage?.d1 || {})) { out.d1_rows_read += level(d.read); out.d1_rows_written += level(d.written); out.d1_storage += num(d.bytes); }
  for (const b of Object.values(usage?.r2 || {})) { const latest = Object.keys(b.bytes || {}).sort().at(-1); out.r2_storage += latest ? num(b.bytes[latest]) : 0; }
  if (usage?.r2ops) { out.r2_class_a += level(usage.r2ops.a); out.r2_class_b += level(usage.r2ops.b); }
  for (const l of Object.values(usage?.logs || {})) out.logs_ingest += level(l.bytes);
  return out;
}

/**
 * Databasene med færre enn 7 dager med skrevne rader de siste 14: fast drift for dem bygger på få dager, og kan ha med
 * henting bakover. Avansert sier fra, så tallene ikke leses som sikre.
 */
export function shortHistory(usage, now = Date.now()) {
  const last14 = Array.from({ length: 14 }, (_, i) => dayOf(now - (14 - i) * DAY));
  return Object.entries(usage?.d1 || {}).map(([name, d]) => ({ name, days: last14.filter((k) => d.written && k in d.written).length, rows: med14(d.written, last14) }))
    .filter((x) => x.days < 7 && x.rows > 1e5).map(({ name, days }) => ({ name, days }));
}
const med14 = (series, days) => { const x = days.filter((k) => series && k in series).map((k) => num(series[k])).sort((a, b) => a - b), m = x.length >> 1; return x.length ? (x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2) : 0; };

/** Strømmene per type (det som telles per periode): én serie per database, Worker eller bøtte. */
function streams(usage) {
  const w = Object.values(usage?.workers || {}), d = Object.values(usage?.d1 || {});
  return {
    workers_requests: w.map((x) => x.requests || {}), workers_cpu: w.map((x) => x.cpu_ms || {}),
    d1_rows_written: d.map((x) => x.written || {}), d1_rows_read: d.map((x) => x.read || {}),
    r2_class_a: [usage?.r2ops?.a || {}], r2_class_b: [usage?.r2ops?.b || {}],
    logs_ingest: Object.values(usage?.logs || {}).map((x) => x.bytes || {}),
  };
}

/**
 * Konklusjonen øverst i Kostnad, regnet av målingene: ventet tillegg i perioden og påløpt hittil, hva som driver det
 * (for hver type over planen: hvor mye som var engangsjobber, altså over farten nå, og farten nå per døgn), og neste
 * periode med farten nå. Engangsjobbene ganges ikke opp. thin: for få dager med tall til et anslag.
 */
export function outlook(usage, items, now = Date.now()) {
  const period = periodOf(usage, now), st = streams(usage);
  const last3 = Array.from({ length: 3 }, (_, i) => dayOf(now - (3 - i) * DAY));
  const measured = Object.values(usage?.d1 || {}).some((x) => last3.every((k) => x.written && k in x.written));
  const drivers = items.filter((x) => x.cost_projected > 0 || x.used_amount > x.included).map((x) => {
    const list = st[x.id] || [];
    const rate = list.reduce((t, ser) => t + rateOf(ser, now), 0);
    const oneOff = list.reduce((t, ser) => { const r = rateOf(ser, now); return t + period.days.reduce((u, k) => u + Math.max(0, num(ser[k]) - r), 0); }, 0);
    const quiet = list.reduce((t, ser) => t + quietOf(ser, now), 0);
    return { id: x.id, label: x.label, kind: x.kind, included: x.included, used: x.used_amount, projected: x.projected_amount, low: x.low_amount, one_off: Math.round(oneOff),
      per_day: list.length ? Math.round(rate) : null, quiet_per_day: list.length ? Math.round(quiet) : null, cost: x.cost_projected, cost_low: x.cost_low };
  }).sort((a, b) => b.cost - a.cost);
  // Neste periode: farten nå for en hel periode, lagring som det ligger nå
  const next = {};
  // Vanlig drift: det rolige nivået per serie (quietOf), uten hentinger, ny analyse og testing
  for (const [id, list] of Object.entries(st)) next[id] = list.reduce((t, ser) => t + quietOf(ser, now), 0) * MONTH_DAYS;
  next.d1_storage = Object.values(usage?.d1 || {}).reduce((t, x) => t + num(x.bytes), 0);
  next.r2_storage = Object.values(usage?.r2 || {}).reduce((t, b) => { const k = Object.keys(b.bytes || {}).sort().at(-1); return t + (k ? num(b.bytes[k]) : 0); }, 0);
  const nextItems = Object.keys(PRICES.items).map((id) => ({ id, label: PRICES.items[id].label, kind: PRICES.items[id].kind, amount: Math.round(num(next[id])), included: PRICES.items[id].included, cost: costOf(id, next[id], now) }));
  // Tillegget i perioden ligger mellom nedre kant (arbeidet som pågår, er ferdig nå) og øvre (farten nå hele perioden).
  // Arbeidet vårt: det over en vanlig måned i drift.
  const extraProjected = round2(items.reduce((t, x) => t + x.cost_projected, 0)), extraLow = round2(items.reduce((t, x) => t + x.cost_low, 0));
  const nextExtra = round2(nextItems.reduce((t, x) => t + x.cost, 0));
  return {
    this_period: round2(PRICES.base + extraProjected), this_period_low: round2(PRICES.base + extraLow), extra_low: extraLow,
    normal_month: round2(PRICES.base + nextExtra), from_work: round2(Math.max(0, extraLow - nextExtra)), from_work_high: round2(Math.max(0, extraProjected - nextExtra)),
    period: { start: period.start, end: period.end, days_left: period.left, from_billing: !!usage?.billing?.from_billing },
    extra_used: round2(items.reduce((t, x) => t + x.cost_used, 0)), extra_projected: round2(items.reduce((t, x) => t + x.cost_projected, 0)),
    drivers, next: { extra: round2(nextItems.reduce((t, x) => t + x.cost, 0)), over: nextItems.filter((x) => x.cost > 0), d1_rows_written: nextItems.find((x) => x.id === 'd1_rows_written') },
    thin: !measured,
  };
}

/** Kostnaden fordelt på tjenestene etter andelen av bruken (det over planen deles i samme forhold). */
function split(total, a, key) {
  const by = {};
  const all = Object.values(a.by).reduce((t, x) => t + x[key], 0);
  for (const [svc, x] of Object.entries(a.by)) by[svc] = all ? round2(total * (x[key] / all)) : 0;
  return by;
}

/**
 * Hele kostnadsbildet: per type (bruk, med i planen, kostnad hittil og anslag), per tjeneste, totalt med planen,
 * «hva om» med 2, 5 og 10 ganger så mye bruk, og budsjettet.
 */
export function costs(usage, { now = Date.now(), budget = null } = {}) {
  if (!usage) return null;
  const a = amounts(usage, now);
  const items = Object.entries(PRICES.items).map(([id, p]) => {
    const x = a[id];
    const used = costOf(id, x.used, now), projected = costOf(id, x.projected, now), low = costOf(id, x.low ?? x.projected, now);
    // Hvor mange ganger dagens anslag før grensen i planen nås
    const headroom = x.projected > 0 ? p.included / x.projected : null;
    return {
      id, label: p.label, kind: p.kind, included: p.included, used_amount: x.used, projected_amount: x.projected, low_amount: x.low ?? x.projected, cost_low: low,
      share: p.included ? x.projected / p.included : null, headroom,
      cost_used: used, cost_projected: projected, by: split(projected, x, 'projected'), usage_by: Object.fromEntries(Object.entries(x.by).map(([k, v]) => [k, v.projected])),
    };
  });
  const sumBy = {};
  for (const it of items) for (const [svc, v] of Object.entries(it.by)) sumBy[svc] = round2((sumBy[svc] || 0) + v);
  const usageCost = round2(items.reduce((t, x) => t + x.cost_projected, 0));
  const usedCost = round2(items.reduce((t, x) => t + x.cost_used, 0));
  // «Hva om» regnes av en hel måned i fast drift (steadyMonth), ikke av anslaget for denne måneden, som kan ha med
  // engangsjobber og dager før innhentingen startet. Lagret og innkommende data skilles: lagring er billig, men alt som
  // kommer inn, gir skrevne rader og kall.
  const base = steadyMonth(usage, now);
  const monthCost = (amounts) => round2(PRICES.base + Object.entries(amounts).reduce((t, [id, v]) => t + costOf(id, v, now), 0));
  const baseTotal = monthCost(base);
  const scale = (k, which) => Object.fromEntries(Object.entries(base).map(([id, v]) => [id, (which === 'all' || (which === 'stored') === !!PRICES.items[id].stock) ? v * k : v]));
  const scenarios = [{ factor: 1, what: 'now', total: baseTotal, increase: 0, over: Object.entries(base).filter(([id, v]) => v > PRICES.items[id].included).map(([id]) => id) }];
  for (const what of ['stored', 'incoming', 'all']) {
    for (const k of SCENARIOS) {
      const a = scale(k, what), total = monthCost(a);
      scenarios.push({ factor: k, what, total, increase: round2(total - baseTotal), over: Object.entries(a).filter(([id, v]) => v > PRICES.items[id].included).map(([id]) => id) });
    }
  }
  const total = round2(PRICES.base + usageCost);
  // Skrevne rader i fast drift (medianen per database de siste 14 dagene, for en hel måned) og engangsjobber (resten,
  // som henting bakover). Det er den faste delen som avgjør kostnaden på sikt.
  const len = periodOf(usage, now).length;
  const last14 = Array.from({ length: 14 }, (_, i) => dayOf(now - (14 - i) * DAY));
  const med = (l) => { const x = [...l].sort((p, q) => p - q), m = x.length >> 1; return x.length ? (x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2) : 0; };
  const steadyRows = Object.values(usage.d1 || {}).reduce((t, d) => t + med(last14.filter((k) => d.written && k in d.written).map((k) => num(d.written[k]))) * len, 0);
  const wrote = a.d1_rows_written.projected;
  const steady = { rows: Math.round(steadyRows), cost: costOf('d1_rows_written', steadyRows, now), one_off_rows: Math.round(Math.max(0, wrote - steadyRows)), share: PRICES.items.d1_rows_written.included ? steadyRows / PRICES.items.d1_rows_written.included : null };
  const b = Number.isFinite(budget) && budget > 0 ? budget : null;
  return {
    at: new Date(usage.at || now).toISOString(), estimate: true, currency: PRICES.currency, prices_fetched: PRICES.fetched, plan: PRICES.plan,
    nok: PRICES.nok, steady_month: { amounts: base, total: baseTotal, short: shortHistory(usage, now) }, compare: compare(base, now),
    prices_age_days: Math.floor((now - Date.parse(PRICES.fetched)) / 864e5), prices_stale: (now - Date.parse(PRICES.fetched)) / 864e5 > PRICE_MAX_AGE_DAYS,
    base: PRICES.base, used: round2(PRICES.base + usedCost), projected: total, by_service: sumBy, items, scenarios, steady_writes: steady,
    logs_missing: !usage.logs, outlook: outlook(usage, items, now),
    // Deler med tall fra en eldre måling (src/usage.js): når de er fra, eller null når de aldri er hentet
    stale: usage.stale || null,
    budget: { amount: b, suggested: SUGGESTED_BUDGET, over: b != null && total > b, share: b ? total / b : null, uncertain: !usage.logs || !!usage.stale },
  };
}
