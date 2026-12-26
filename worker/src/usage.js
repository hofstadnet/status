// Metning: bruken av kontoen hos Cloudflare mot det planen har med (Workers Paid), med anslag for resten av måneden og
// for når en grense nås. Hentes én gang i timen fra Cloudflare (GraphQL Analytics og D1-listen) med et token som bare kan
// lese tall (CF_ANALYTICS_TOKEN, infra/tokens.json «status-analytics»). Uten token vises bare at det mangler.
//
// Bare tall og navn på egne ressurser (databaser, Workere, bøtter). Lagres som én rad i app_kv («usage»), så det koster
// én skriving i timen. Bare eieren ser det (Avansert).

const API = 'https://api.cloudflare.com/client/v4';
const DAY = 864e5;

/**
 * Det planen har med per måned (Workers Paid), slik Cloudflare oppga det 26.12.2026. Endres planen eller prisene, rettes
 * tallene her. D1 og R2 lagring er det som er med uten tillegg. D1 har også en grense på 10 GB per database.
 */
export const PLAN = {
  workers_requests: { label: 'Kall til Workere', per: 'month', limit: 10e6 },
  d1_rows_written: { label: 'Skrevne rader i D1', per: 'month', limit: 50e6 },
  d1_rows_read: { label: 'Leste rader i D1', per: 'month', limit: 25e9 },
  d1_storage: { label: 'Lagring i D1', per: 'now', limit: 5e9, unit: 'bytes' },
  d1_db_max: { label: 'Største D1-database (grense 10 GB)', per: 'now', limit: 10e9, unit: 'bytes' },
  r2_storage: { label: 'Lagring i R2', per: 'now', limit: 10e9, unit: 'bytes' },
  r2_class_a: { label: 'R2-skrivinger og lister (klasse A)', per: 'month', limit: 1e6 },
  r2_class_b: { label: 'R2-lesinger (klasse B)', per: 'month', limit: 10e6 },
};

const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const NAME = /^[a-zA-Z0-9_.-]{1,63}$/;
const clean = (s) => (typeof s === 'string' && NAME.test(s) ? s : null);
const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
const CLASS_A = /^(Put|Copy|List|Create|Upload|Complete)/;
const CLASS_B = /^(Get|Head)/;

async function graphql(token, query, variables, fetcher) {
  const r = await fetcher(`${API}/graphql`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }),
  });
  if (!r.ok) throw new Error(`graphql ${r.status}`);
  const j = await r.json();
  if (j.errors?.length) throw new Error(`graphql: ${String(j.errors[0]?.message || '').slice(0, 120)}`);
  return j.data?.viewer?.accounts?.[0] || {};
}

const QUERY = `query($a:String!,$s:Date!,$e:Date!){viewer{accounts(filter:{accountTag:$a}){
  d1: d1AnalyticsAdaptiveGroups(limit:2000,filter:{date_geq:$s,date_leq:$e}){sum{rowsRead rowsWritten}dimensions{date databaseId}}
  w: workersInvocationsAdaptive(limit:2000,filter:{date_geq:$s,date_leq:$e}){sum{requests errors cpuTimeUs}dimensions{date scriptName}}
  r2: r2StorageAdaptiveGroups(limit:2000,filter:{date_geq:$s,date_leq:$e}){max{payloadSize objectCount}dimensions{date bucketName}}
  ops: r2OperationsAdaptiveGroups(limit:2000,filter:{date_geq:$s,date_leq:$e}){sum{requests}dimensions{date actionType}}
}}}`;

/** Henter bruken de siste 30 dagene, gruppert per dag (Analytics gir høyst 32 dager per spørring). Kaster når Cloudflare
 * ikke svarer. */
export async function fetchUsage(env, { now = Date.now(), fetcher = fetch } = {}) {
  const token = env.CF_ANALYTICS_TOKEN, account = env.CF_ACCOUNT_ID;
  if (!token || !account) return null;
  const from = dayOf(now - 30 * DAY), to = dayOf(now);
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  const [a, list, obs] = await Promise.all([
    graphql(token, QUERY, { a: account, s: from, e: to }, fetcher),
    fetcher(`${API}/accounts/${account}/d1/database?per_page=100`, auth).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    // Loggene i Workers Observability: antall hendelser og størrelse per Worker og dag (Observability Read)
    fetcher(`${API}/accounts/${account}/workers/observability/usage?from=${now - 30 * DAY}&to=${now}`, auth).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  const dbName = new Map((list?.result || []).map((d) => [d.uuid, clean(d.name)]));
  const out = { at: now, d1: {}, workers: {}, r2: {}, r2ops: { a: {}, b: {} }, logs: obs ? {} : null };
  for (const d of list?.result || []) {
    const name = clean(d.name);
    if (name) out.d1[name] = { bytes: num(d.file_size), written: {}, read: {} };
  }
  for (const x of a.d1 || []) {
    const name = dbName.get(x.dimensions.databaseId);
    if (!name) continue; // slettede databaser
    const db = (out.d1[name] ??= { bytes: null, written: {}, read: {} });
    db.written[x.dimensions.date] = num(x.sum.rowsWritten);
    db.read[x.dimensions.date] = num(x.sum.rowsRead);
  }
  for (const x of a.w || []) {
    const name = clean(x.dimensions.scriptName);
    if (!name || name.startsWith('__')) continue;
    const w = (out.workers[name] ??= { requests: {}, errors: {}, cpu_ms: {} });
    w.requests[x.dimensions.date] = num(x.sum.requests);
    w.errors[x.dimensions.date] = num(x.sum.errors);
    w.cpu_ms[x.dimensions.date] = Math.round(num(x.sum.cpuTimeUs) / 1000);
  }
  for (const x of a.r2 || []) {
    const name = clean(x.dimensions.bucketName);
    if (!name) continue;
    const b = (out.r2[name] ??= { bytes: {}, objects: {} });
    b.bytes[x.dimensions.date] = num(x.max.payloadSize);
    b.objects[x.dimensions.date] = num(x.max.objectCount);
  }
  for (const x of a.ops || []) {
    const k = CLASS_A.test(x.dimensions.actionType) ? 'a' : CLASS_B.test(x.dimensions.actionType) ? 'b' : null;
    if (k) out.r2ops[k][x.dimensions.date] = num(out.r2ops[k][x.dimensions.date]) + num(x.sum.requests);
  }
  for (const x of obs?.result?.breakdown || []) {
    const name = clean(x.service), date = String(x.bin || '').slice(0, 10);
    if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const l = (out.logs[name] ??= { events: {}, bytes: {} });
    l.events[date] = num(l.events[date]) + num(x.count);
    l.bytes[date] = num(l.bytes[date]) + num(x.eventSize);
  }
  return out;
}

// ---- Utregningene (rene funksjoner, testet uten nettverk) ----

const sumDays = (series, days) => days.reduce((t, d) => t + num(series?.[d]), 0);
const median = (l) => { if (!l.length) return 0; const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Dagene i kalendermåneden fram til i dag, og hvor mange som er igjen. Faktureringen følger abonnementsdatoen, så det
 * er et anslag. */
export function monthDays(now) {
  const d = new Date(now), y = d.getUTCFullYear(), m = d.getUTCMonth();
  const len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(), today = d.getUTCDate();
  const days = Array.from({ length: today }, (_, i) => dayOf(Date.UTC(y, m, i + 1)));
  return { days, left: len - today, length: len };
}
const lastDays = (now, n) => Array.from({ length: n }, (_, i) => dayOf(now - (n - i) * DAY));

/**
 * Lineær trend (minste kvadrater) for punktene [dagindeks, verdi]. Gir stigning per dag og hvor sikker den er (r²).
 * Med færre enn 7 punkter er den for usikker til et anslag.
 */
export function trend(points) {
  const p = points.filter(([, v]) => Number.isFinite(v));
  if (p.length < 2) return { slope: null, r2: null, n: p.length };
  const n = p.length, mx = p.reduce((t, [x]) => t + x, 0) / n, my = p.reduce((t, [, y]) => t + y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const [x, y] of p) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  const slope = sxx ? sxy / sxx : 0;
  return { slope, r2: syy ? (sxy * sxy) / (sxx * syy) : 1, n };
}

/** Dager til grensen med dagens vekst, eller null når den ikke vokser eller historikken er for kort (under 7 dager). */
export function daysToLimit(series, limit) {
  const t = trend(series.map((v, i) => [i, v]));
  const last = [...series].reverse().find((v) => Number.isFinite(v));
  if (t.n < 7 || !(t.slope > 0) || last == null) return { days: null, slope: t.slope, r2: t.r2, n: t.n };
  return { days: Math.max(0, (limit - last) / t.slope), slope: t.slope, r2: t.r2, n: t.n };
}

/**
 * Metningen per grense: brukt hittil i måneden (eller nå), anslag ved månedsslutt (snittet av de siste 7 dagene for
 * resten), andel av grensen, og for lagring dager til grensen med dagens vekst. D1-skrivingene deles i fast drift
 * (medianen per database siste 14 dager) og engangsjobber (det som er over medianen).
 */
export function saturation(usage, now = Date.now()) {
  if (!usage) return null;
  const { days, left } = monthDays(now), last7 = lastDays(now, 7), last14 = lastDays(now, 14), last30 = lastDays(now, 30);
  const month = (series) => { const used = sumDays(series, days), rate = sumDays(series, last7) / 7; return { used, projected: used + rate * left }; };
  const merge = (list, key) => { const o = {}; for (const x of list) for (const [d, v] of Object.entries(x[key] || {})) o[d] = num(o[d]) + num(v); return o; };
  const d1 = Object.values(usage.d1), workers = Object.values(usage.workers), r2 = Object.values(usage.r2);
  const items = [];
  const add = (id, val, extra = {}) => { const p = PLAN[id]; items.push({ id, label: p.label, per: p.per, unit: p.unit || 'count', limit: p.limit, ...val, share: (val.projected ?? val.used) / p.limit, ...extra }); };

  add('workers_requests', month(merge(workers, 'requests')));
  add('d1_rows_written', month(merge(d1, 'written')));
  add('d1_rows_read', month(merge(d1, 'read')));
  add('r2_class_a', month(usage.r2ops.a));
  add('r2_class_b', month(usage.r2ops.b));
  const d1bytes = d1.reduce((t, x) => t + num(x.bytes), 0);
  add('d1_storage', { used: d1bytes, projected: null });
  const biggest = Object.entries(usage.d1).sort((a, b) => num(b[1].bytes) - num(a[1].bytes))[0];
  if (biggest) add('d1_db_max', { used: num(biggest[1].bytes), projected: null }, { what: biggest[0] });
  const r2series = last30.map((d) => { const v = r2.map((b) => b.bytes?.[d]).filter((x) => x != null); return v.length ? v.reduce((t, x) => t + x, 0) : null; });
  const r2now = [...r2series].reverse().find((v) => v != null) ?? 0;
  add('r2_storage', { used: r2now, projected: null }, { forecast: daysToLimit(r2series, PLAN.r2_storage.limit) });

  // Skrevne rader per database: fast drift og engangsjobber hittil i måneden
  const writers = Object.entries(usage.d1).map(([name, x]) => {
    const base = median(last14.map((d) => num(x.written?.[d])));
    const used = sumDays(x.written, days);
    const spikes = days.reduce((t, d) => t + Math.max(0, num(x.written?.[d]) - base), 0);
    return { name, month: used, steady_per_day: Math.round(base), one_off: Math.round(spikes), bytes: x.bytes, per_day: last30.map((d) => num(x.written?.[d])) };
  }).sort((a, b) => b.month - a.month);
  const scripts = Object.entries(usage.workers).map(([name, x]) => ({ name, month: sumDays(x.requests, days), errors: sumDays(x.errors, days), per_day: last30.map((d) => num(x.requests?.[d])) }))
    .sort((a, b) => b.month - a.month);
  const buckets = Object.entries(usage.r2).map(([name, x]) => ({ name, bytes: [...last30].reverse().map((d) => x.bytes?.[d]).find((v) => v != null) ?? null, per_day: last30.map((d) => x.bytes?.[d] ?? null) }))
    .sort((a, b) => num(b.bytes) - num(a.bytes));
  return { at: new Date(usage.at).toISOString(), days: last30, month_days_left: left, items, writers, scripts, buckets };
}
