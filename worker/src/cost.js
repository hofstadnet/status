// Kostnad (FinOps): beregnet kostnad hittil i måneden og anslag for hele måneden, fordelt på type og tjeneste, med det
// planen har med trukket fra. Regnes av bruken som alt hentes én gang i timen (src/usage.js), så det koster ingen nye kall
// eller skrivinger. Dette er et anslag ut fra listeprisene, ikke fakturaen: Cloudflare fakturerer etter
// abonnementsdatoen, og avrunder selv.
//
// Prisene står bare her, med datoen de ble hentet. Andre tråder (kald lagring) bruker samme tall.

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

/** Dager i kalendermåneden fram til i dag, og hvor mange som er igjen. */
function month(now) {
  const d = new Date(now), y = d.getUTCFullYear(), m = d.getUTCMonth();
  const len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(), today = d.getUTCDate();
  return { days: Array.from({ length: today }, (_, i) => dayOf(Date.UTC(y, m, i + 1))), left: len - today, length: len };
}

/**
 * Bruken per type og tjeneste: hittil i måneden og anslag for hele måneden (snittet av de siste 7 dagene for resten).
 * Lagring er det som ligger nå. Gir { [type]: { used, projected, by: { [tjeneste]: { used, projected } } } }.
 */
export function amounts(usage, now = Date.now()) {
  const { days, left } = month(now);
  const last7 = Array.from({ length: 7 }, (_, i) => dayOf(now - (7 - i) * DAY));
  const sum = (series, list) => list.reduce((t, d) => t + num(series?.[d]), 0);
  const out = {};
  const add = (id, svc, series) => {
    const used = sum(series, days), projected = used + (sum(series, last7) / 7) * left;
    const o = (out[id] ??= { used: 0, projected: 0, by: {} });
    const b = (o.by[svc] ??= { used: 0, projected: 0 });
    o.used += used; o.projected += projected; b.used += used; b.projected += projected;
  };
  const stock = (id, svc, bytes) => {
    const o = (out[id] ??= { used: 0, projected: 0, by: {} });
    const b = (o.by[svc] ??= { used: 0, projected: 0 });
    o.used += num(bytes); o.projected += num(bytes); b.used += num(bytes); b.projected += num(bytes);
  };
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
    stock('r2_storage', serviceOf(name), latest ? b.bytes[latest] : 0);
  }
  // R2-kallene er ikke per bøtte i tallene vi henter, så de føres samlet
  if (usage?.r2ops) { add('r2_class_a', 'other', usage.r2ops.a); add('r2_class_b', 'other', usage.r2ops.b); }
  for (const [name, l] of Object.entries(usage?.logs || {})) add('logs_ingest', serviceOf(name), l.bytes);
  for (const id of Object.keys(PRICES.items)) out[id] ??= { used: 0, projected: 0, by: {} };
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
    const used = costOf(id, x.used, now), projected = costOf(id, x.projected, now);
    // Hvor mange ganger dagens anslag før grensen i planen nås
    const headroom = x.projected > 0 ? p.included / x.projected : null;
    return {
      id, label: p.label, kind: p.kind, included: p.included, used_amount: x.used, projected_amount: x.projected,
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
  const len = month(now).length;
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
    logs_missing: !usage.logs,
    // Deler med tall fra en eldre måling (src/usage.js): når de er fra, eller null når de aldri er hentet
    stale: usage.stale || null,
    budget: { amount: b, suggested: SUGGESTED_BUDGET, over: b != null && total > b, share: b ? total / b : null, uncertain: !usage.logs || !!usage.stale },
  };
}
