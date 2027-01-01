// Metning: bruken av kontoen hos Cloudflare mot det planen har med (Workers Paid), med anslag for resten av måneden og
// for når en grense nås. Hentes én gang i timen fra Cloudflare (GraphQL Analytics og D1-listen) med et token som bare kan
// lese tall (CF_ANALYTICS_TOKEN, «status-analytics» i tokens.json i hofstadnet/token-rotator). Uten token vises bare at det mangler.
//
// Bare tall og navn på egne ressurser (databaser, Workere, bøtter). Lagres som én rad i app_kv («usage»), så det koster
// én skriving i timen. Bare eieren ser det (Avansert).

const API = 'https://api.cloudflare.com/client/v4';
const DAY = 864e5;

/**
 * Grensene per tjeneste, slik leverandørene oppga dem 27.12.2026. Hos Cloudflare er det det Workers Paid har med per
 * måned uten tillegg (D1 har også 10 GB per database), og 50 plasser i Access (gratis Zero Trust). Endres planen eller
 * prisene, rettes tallene her og i src/cost.js. service grupperer radene i Bruk og kostnad.
 * Kilder: developers.cloudflare.com/workers/platform/pricing/, /d1/platform/pricing/, /r2/pricing/,
 * /observability/pricing/, cloudflare.com/plans/zero-trust-services/.
 */
export const PLAN = {
  workers_requests: { service: 'Workers', label: 'Kall til Workere', per: 'month', limit: 10e6 },
  workers_cpu: { service: 'Workers', label: 'CPU-tid i Workere', per: 'month', limit: 30e6, unit: 'ms' },
  d1_rows_written: { service: 'D1', label: 'Skrevne rader i D1', per: 'month', limit: 50e6 },
  d1_rows_read: { service: 'D1', label: 'Leste rader i D1', per: 'month', limit: 25e9 },
  d1_storage: { service: 'D1', label: 'Lagring i D1', per: 'now', limit: 5e9, unit: 'bytes' },
  d1_db_max: { service: 'D1', label: 'Største D1-database (grense 10 GB)', per: 'now', limit: 10e9, unit: 'bytes' },
  // R2 faktureres i GB-måneder: snittet over perioden (used: påløpt hittil, projected: hele perioden, now: det som ligger nå)
  r2_storage: { service: 'R2', label: 'Lagring i R2 (snitt for perioden)', per: 'month', limit: 10e9, unit: 'bytes' },
  r2_class_a: { service: 'R2', label: 'R2-skrivinger og lister (klasse A)', per: 'month', limit: 1e6 },
  r2_class_b: { service: 'R2', label: 'R2-lesinger (klasse B)', per: 'month', limit: 10e6 },
  logs_ingest: { service: 'Logger', label: 'Logger inn (Observability)', per: 'month', limit: 50e9, unit: 'bytes' },
  // Lagringen regnes i GB-måneder. Med 7 dagers lagring er snittet omtrent det som kom inn de siste 7 dagene.
  logs_storage: { service: 'Logger', label: 'Logger lagret (anslag, 7 dager)', per: 'now', limit: 10e9, unit: 'bytes' },
  access_seats: { service: 'Access', label: 'Plasser i Access', per: 'now', limit: 50 },
};

/** Rekkefølgen på tjenestene i tabellen. */
/** Summen av siste kjente verdi per serie på eller før dagen, høyst maxAge dager gammel. null når ingen har tall. */
export function sumAt(series, day, maxAge = 7) {
  let sum = 0, any = false;
  for (const ser of series) {
    const k = Object.keys(ser || {}).filter((x) => x <= day && Number.isFinite(ser[x])).sort().pop();
    if (!k || (Date.parse(day) - Date.parse(k)) / 864e5 > maxAge) continue;
    sum += ser[k]; any = true;
  }
  return any ? sum : null;
}

export const SERVICES = ['Workers', 'D1', 'R2', 'Logger', 'Access', 'Backblaze B2', 'GitHub Actions', 'E-post', 'Fornyeren'];

/** Bøttene som kopieres utenfor Cloudflare (offsite.json i operations). Størrelsen deres er et anslag for kopien. */
export const OFFSITE_BUCKETS = ['flights-backup', 'wx-backup', 'account-backup', 'knowledge-backup', 'airspace-backup', 'status-backup'];
export const OFFSITE_FREE = 10e9;

const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
/** Navnet skrivingen i databaser som er slettet, føres under. Cloudflare fakturerer den, men lista har dem ikke. */
export const DELETED_DB = 'slettede-databaser';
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

// Summen for kontoen per dag hentes for seg, bare fra periodestart: over 31 dager gir Analytics et utvalg som kan avvike
// 10–15 % fra det som faktureres (målt 1.1.2027: 44,7 mot 39,9 mill. skrevne rader), over en periode de eksakte tallene
const QUERY_TOTAL = `query($a:String!,$s:Date!,$e:Date!){viewer{accounts(filter:{accountTag:$a}){
  d1t: d1AnalyticsAdaptiveGroups(limit:100,filter:{date_geq:$s,date_leq:$e}){sum{rowsRead rowsWritten}dimensions{date}}
}}}`;

/** Om databasene aldri er målt: lista over dem har ikke svart i noen måling (stale.d1 er null). */
export const d1NeverMeasured = (usage) => !!usage?.stale && 'd1' in usage.stale && usage.stale.d1 == null;

/** Henter bruken de siste 30 dagene, gruppert per dag (Analytics gir høyst 32 dager per spørring). Kaster når Cloudflare
 * ikke svarer. Svarer ikke lista over databasene eller loggene, beholdes tallene fra forrige måling (`prev`) for den
 * delen, og `stale` sier fra når de er fra (null: aldri hentet), så en tom del aldri ser ut som null i forbruk. */
export async function fetchUsage(env, { now = Date.now(), fetcher = fetch, prev = null } = {}) {
  const token = env.CF_ANALYTICS_TOKEN, account = env.CF_ACCOUNT_ID;
  if (!token || !account) return null;
  // 31 dager: en faktureringsperiode kan begynne 31 dager før i dag (Analytics gir høyst 32 per spørring)
  const from = dayOf(now - 31 * DAY), to = dayOf(now);
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  const [a, list, obs, seats] = await Promise.all([
    graphql(token, QUERY, { a: account, s: from, e: to }, fetcher),
    fetcher(`${API}/accounts/${account}/d1/database?per_page=100`, auth).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    // Loggene i Workers Observability: antall hendelser og størrelse per Worker og dag (Observability Read)
    fetcher(`${API}/accounts/${account}/workers/observability/usage?from=${now - 30 * DAY}&to=${now}`, auth).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    accessSeats(account, auth, fetcher),
  ]);
  // Faktureringsperioden: startdagen fra Cloudflare når Status har en nøkkel som kan lese den (CF_BILLING_TOKEN, bare
  // Billing Read), ellers BILLING_DAY i oppsettet. Bare dagen i måneden lagres, ikke beløp, kort eller fakturaer.
  const billing = await billingDay(env, account, fetcher);
  const periodStart = billingPeriod(now, billing?.start_day || 1).start;
  const total = await graphql(token, QUERY_TOTAL, { a: account, s: periodStart, e: to }, fetcher).catch(() => ({}));
  a.d1t = total.d1t;
  const dbName = new Map((list?.result || []).map((d) => [d.uuid, clean(d.name)]));
  const out = { at: now, billing, d1_total: null, d1: {}, workers: {}, r2: {}, r2ops: { a: {}, b: {} }, logs: obs ? {} : null, access: seats };
  const listOk = Array.isArray(list?.result);
  const stale = {};
  // Tidspunktet i stale er siste vellykkede måling av den delen. Var den alt gammel (eller aldri hentet: null) i
  // forrige måling, arves det tidspunktet, ikke tiden for forrige forsøk
  const since = (part) => (prev?.stale && part in prev.stale ? prev.stale[part] : prev?.at ?? null);
  if (!listOk) { out.d1 = prev?.d1 ? structuredClone(prev.d1) : {}; stale.d1 = since('d1'); }
  if (!obs && prev?.logs) { out.logs = structuredClone(prev.logs); stale.logs = since('logs'); }
  if (Object.keys(stale).length) out.stale = stale;
  for (const d of list?.result || []) {
    const name = clean(d.name);
    if (name) out.d1[name] = { bytes: num(d.file_size), written: {}, read: {} };
  }
  for (const x of listOk ? a.d1 || [] : []) {
    // Slettede databaser (prøvegjenoppretting, midlertidige kopier) faktureres også: de samles under DELETED_DB
    const name = dbName.get(x.dimensions.databaseId) || DELETED_DB;
    const db = (out.d1[name] ??= { bytes: null, written: {}, read: {} });
    db.written[x.dimensions.date] = num(db.written[x.dimensions.date]) + num(x.sum.rowsWritten);
    db.read[x.dimensions.date] = num(db.read[x.dimensions.date]) + num(x.sum.rowsRead);
  }
  // Summen for kontoen per dag (uten databaseId) er det Cloudflare fakturerer: delt per database er tallene utvalg og kan
  // avvike mye enkelte dager (23.12.2026: 2,2 mill. mot 0,2 mill. skrevne rader). Brukt hittil tas derfor herfra.
  if (listOk && (a.d1t || []).length) {
    out.d1_total = { written: {}, read: {} };
    for (const x of a.d1t) { out.d1_total.written[x.dimensions.date] = num(x.sum.rowsWritten); out.d1_total.read[x.dimensions.date] = num(x.sum.rowsRead); }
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

/**
 * Startdagen for faktureringsperioden. Med CF_BILLING_TOKEN spørres Cloudflare (billable-usage/info, ankeret for
 * abonnementet), ellers brukes BILLING_DAY. Gir { start_day, from_billing }. Svarer ikke Cloudflare, brukes oppsettet.
 */
export async function billingDay(env, account, fetcher = fetch) {
  const fallback = { start_day: Math.min(Math.max(Math.trunc(Number(env.BILLING_DAY)) || 1, 1), 28), from_billing: false };
  if (!env.CF_BILLING_TOKEN || !account) return fallback;
  try {
    const r = await fetcher(`${API}/accounts/${account}/billable-usage/info`, { headers: { Authorization: `Bearer ${env.CF_BILLING_TOKEN}` } });
    if (!r.ok) return fallback;
    const subs = (await r.json())?.result?.subscriptions;
    const anchors = (Array.isArray(subs) ? subs : []).filter((x) => !x?.end_timestamp).map((x) => Date.parse(x?.billing_cycle_anchor_timestamp)).filter(Number.isFinite);
    if (!anchors.length) return fallback;
    const day = new Date(Math.min(...anchors)).getUTCDate();
    return day >= 1 && day <= 28 ? { start_day: day, from_billing: true } : fallback;
  } catch { return fallback; }
}

/**
 * Plassene i Access: hvor mange brukere som har en plass (access_seat). Krever «Access: Users Read». Svaret har
 * adressene til brukerne, men bare antallet beholdes. Gir { seats } eller { seats: null, missing: 'right' } når tokenet
 * mangler rettigheten, og null når Cloudflare ikke svarer.
 */
export async function accessSeats(account, auth, fetcher = fetch) {
  let seats = 0;
  try {
    for (let page = 1; page <= 10; page++) {
      const r = await fetcher(`${API}/accounts/${account}/access/users?per_page=100&page=${page}`, auth);
      if (r.status === 401 || r.status === 403) return { seats: null, missing: 'right' };
      if (!r.ok) return null;
      const list = (await r.json())?.result;
      if (!Array.isArray(list)) return null;
      seats += list.filter((u) => u?.access_seat === true).length;
      if (list.length < 100) break;
    }
  } catch { return null; }
  return { seats };
}

// ---- Utregningene (rene funksjoner, testet uten nettverk) ----

const sumDays = (series, days) => days.reduce((t, d) => t + num(series?.[d]), 0);
const median = (l) => { if (!l.length) return 0; const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * Faktureringsperioden hos Cloudflare: fra dag `start` (1–28) i en måned til dagen før samme dag måneden etter. Med
 * start 1 er det kalendermåneden. Gir dagene hittil (med i dag), hele dager igjen etter i dag, lengden og første og
 * siste dag. Kontoen i hofstadnet har perioden 22. til 21. (BILLING_DAY i wrangler.jsonc).
 */
export function billingPeriod(now, start = 1) {
  const s = Math.min(Math.max(Math.trunc(Number(start)) || 1, 1), 28);
  const d = new Date(now);
  let y = d.getUTCFullYear(), m = d.getUTCMonth();
  if (d.getUTCDate() < s) { m -= 1; if (m < 0) { m = 11; y -= 1; } }
  const from = Date.UTC(y, m, s), to = Date.UTC(y, m + 1, s);
  const length = Math.round((to - from) / DAY);
  const today = Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - from) / DAY) + 1;
  const days = Array.from({ length: today }, (_, i) => dayOf(from + i * DAY));
  // Det som er igjen av i dag, regnes med i anslaget (dagens tall er bare fram til nå)
  const restToday = 1 - (now - Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())) / DAY;
  return { days, left: length - today, rest: length - today + restToday, length, start: dayOf(from), end: dayOf(to - DAY), start_day: s };
}
/** Perioden for en måling: startdagen fra Cloudflare når vi har den, ellers fra oppsettet. */
export const periodOf = (usage, now) => billingPeriod(now, usage?.billing?.start_day || 1);
/** Bakoverkompatibelt navn: dagene i perioden hittil og dem som er igjen. */
export const monthDays = (now, start = 1) => billingPeriod(now, start);

/**
 * Farten videre per døgn for én serie: siste hele døgn, eller medianen av de tre siste hele døgnene når den er lavere.
 * Da teller ikke en engangsjobb som er ferdig (henting bakover, en prøvegjenoppretting), og heller ikke én dag med en
 * topp. Snittet av 7 dager ga 96 mill. skrevne rader for januar 2027, da farten var 1,2 mill. i døgnet.
 */
export function rateOf(series, now) {
  const l = lastDays(now, 3).map((d) => num(series?.[d]));
  return Math.min(l[2], median(l));
}

/**
 * Rolig drift for én serie: det laveste hele døgnet de siste 14 dagene som har tall. Det er det nivået serien har hatt
 * uten hentinger, ny analyse og testing, og gir den nedre kanten på anslaget når arbeidet som pågår, blir ferdig.
 */
export function quietOf(series, now) {
  const l = lastDays(now, 14).filter((d) => series && d in series).map((d) => num(series[d]));
  return l.length ? Math.min(...l, rateOf(series, now)) : rateOf(series, now);
}

/**
 * Brukt i perioden og anslag ved periodeslutt for en liste serier: summen hittil, og to anslag for resten. projected
 * (øvre): farten nå fortsetter hele perioden. low (nedre): arbeidet som pågår, er ferdig, og bare rolig drift gjenstår.
 * Vi vet ikke når hentingene blir ferdige, så det riktige tallet ligger mellom dem.
 */
export function flow(list, period, now) {
  let used = 0, rate = 0, quiet = 0;
  for (const ser of list) { used += sumDays(ser, period.days); rate += rateOf(ser, now); quiet += quietOf(ser, now); }
  return { used, projected: used + rate * period.rest, low: used + quiet * period.rest, rate, quiet };
}

/**
 * Lagring regnes i GB-måneder: snittet over perioden. Dagene hittil med tallet for dagen (eller siste kjente før den),
 * resten med det som ligger nå. Gir brukt hittil (andelen av perioden som er gått) og anslaget for hele perioden.
 */
export function storageAverage(series, period, current) {
  let sum = 0;
  for (const d of period.days) sum += sumAt(series, d) ?? current;
  const projected = (sum + current * period.left) / period.length;
  return { used: sum / period.length, projected, low: projected };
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
  const period = periodOf(usage, now), last14 = lastDays(now, 14), last30 = lastDays(now, 30);
  const { days, left } = period;
  const month = (list) => { const f = flow(list, period, now); return { used: f.used, projected: f.projected, low: f.low }; };
  const series = (list, key) => list.map((x) => x[key] || {});
  // Er databasene aldri målt (lista har ikke svart siden målingene startet), står de under «Ikke hentet» i stedet for som 0
  const d1Unknown = d1NeverMeasured(usage);
  const d1 = d1Unknown ? [] : Object.values(usage.d1), workers = Object.values(usage.workers), r2 = Object.values(usage.r2);
  const items = [];
  const add = (id, val, extra = {}) => { const p = PLAN[id]; items.push({ id, service: p.service, label: p.label, per: p.per, unit: p.unit || 'count', limit: p.limit, ...val, share: (val.projected ?? val.used) / p.limit, ...extra }); };

  add('workers_requests', month(series(workers, 'requests')));
  add('workers_cpu', month(series(workers, 'cpu_ms')));
  // Brukt hittil fra summen for kontoen (d1_total) når den finnes, farten per database
  const d1month = (key) => { const m = month(series(d1, key)), t = usage.d1_total?.[key]; if (!t) return m; const used = sumDays(t, days), d = used - m.used; return { used, projected: m.projected + d, low: m.low + d }; };
  if (!d1Unknown) add('d1_rows_written', d1month('written'));
  if (!d1Unknown) add('d1_rows_read', d1month('read'));
  add('r2_class_a', month([usage.r2ops.a]));
  add('r2_class_b', month([usage.r2ops.b]));
  const d1bytes = d1.reduce((t, x) => t + num(x.bytes), 0);
  if (!d1Unknown) add('d1_storage', { used: d1bytes, projected: null });
  const biggest = d1Unknown ? null : Object.entries(usage.d1).sort((a, b) => num(b[1].bytes) - num(a[1].bytes))[0];
  if (biggest) add('d1_db_max', { used: num(biggest[1].bytes), projected: null }, { what: biggest[0] });
  // Cloudflare melder ikke hver bøtte hver dag: en bøtte uten tall den dagen telles med sitt siste tall (høyst 7 dager gammelt)
  const r2series = last30.map((d) => sumAt(r2.map((b) => b.bytes), d));
  const r2now = sumAt(r2.map((b) => b.bytes), new Date(now).toISOString().slice(0, 10)) ?? 0;
  // R2 regnes i GB-måneder: snittet over perioden, ikke det som ligger nå (now). used er det som er påløpt hittil.
  const r2days = [...new Set([...last30, ...days])].sort();
  const r2total = Object.fromEntries(r2days.map((d) => [d, sumAt(r2.map((b) => b.bytes), d)]).filter(([, v]) => v != null));
  add('r2_storage', storageAverage([r2total], period, r2now), { now: r2now, forecast: daysToLimit(r2series, PLAN.r2_storage.limit) });
  if (usage.logs) {
    const logs = Object.values(usage.logs).map((l) => l.bytes || {});
    add('logs_ingest', month(logs));
    add('logs_storage', { used: logs.reduce((t, l) => t + sumDays(l, lastDays(now, 7)), 0), projected: null });
  }
  if (usage.access?.seats != null) add('access_seats', { used: usage.access.seats, projected: null });

  // Skrevne rader per database: fast drift og engangsjobber hittil i måneden
  const writers = Object.entries(d1Unknown ? {} : usage.d1).map(([name, x]) => {
    const base = median(last14.map((d) => num(x.written?.[d])));
    const used = sumDays(x.written, days);
    const spikes = days.reduce((t, d) => t + Math.max(0, num(x.written?.[d]) - base), 0);
    return { name, month: used, steady_per_day: Math.round(base), one_off: Math.round(spikes), bytes: x.bytes, per_day: last30.map((d) => num(x.written?.[d])) };
  }).sort((a, b) => b.month - a.month);
  const scripts = Object.entries(usage.workers).map(([name, x]) => ({ name, month: sumDays(x.requests, days), errors: sumDays(x.errors, days), per_day: last30.map((d) => num(x.requests?.[d])) }))
    .sort((a, b) => b.month - a.month);
  const buckets = Object.entries(usage.r2).map(([name, x]) => ({ name, bytes: [...last30].reverse().map((d) => x.bytes?.[d]).find((v) => v != null) ?? null, per_day: last30.map((d) => x.bytes?.[d] ?? null) }))
    .sort((a, b) => num(b.bytes) - num(a.bytes));
  items.sort((a, b) => SERVICES.indexOf(a.service) - SERVICES.indexOf(b.service));
  return { at: new Date(usage.at).toISOString(), days: last30, month_days_left: left,
    period: { start: period.start, end: period.end, days_left: left, from_billing: !!usage.billing?.from_billing }, items, manual: manual(usage, buckets), writers, scripts, buckets };
}

/**
 * Det som ikke hentes automatisk: grensen, det vi vet, og hva som trengs for å hente det. state er 'estimate' (anslag
 * ut fra noe vi har), 'free' (ingen grense å nå), 'info' (teller ikke) eller 'missing' (trenger en ny tilgang).
 */
export function manual(usage, buckets = []) {
  const out = [];
  if (d1NeverMeasured(usage)) out.push({ service: 'D1', label: 'Databasene (D1)', limit: 'Lagring og rader per måned (planen)', state: 'missing',
    need: 'Lista over databasene har ikke svart siden målingene startet, så forbruket er ukjent. Tallene kommer når den svarer.' });
  if (!usage?.logs) out.push({ service: 'Logger', label: 'Logger (Observability)', limit: '50 GB inn og 10 GB lagret per måned', state: 'missing',
    need: 'Tokenet «status-analytics» får ikke svar fra Observability. Det trenger «Observability Read».' });
  if (usage?.access?.seats == null) out.push({ service: 'Access', label: 'Plasser i Access', limit: '50 gratis', state: 'missing',
    need: usage?.access?.missing === 'right' ? 'Tokenet «status-analytics» trenger også «Access: Users Read» (bare antallet lagres).' : 'Cloudflare svarte ikke sist.' });
  const copied = buckets.filter((b) => OFFSITE_BUCKETS.includes(b.name) && b.bytes != null);
  const est = copied.length ? copied.reduce((t, b) => t + b.bytes, 0) : null;
  out.push({ service: 'Backblaze B2', label: 'Kopien utenfor Cloudflare', limit: '10 GB gratis, lesing og skriving gratis', state: 'estimate',
    used: est, unit: 'bytes', share: est == null ? null : est / OFFSITE_FREE,
    need: 'Anslag: størrelsen på bøttene som kopieres. Kopien har flere dager og kryptering i tillegg. Det virkelige tallet krever at kopieringsjobben (operations) melder størrelsen til Status.' });
  out.push({ service: 'GitHub Actions', label: 'Minutter og lagring', limit: 'Gratis og uten grense i offentlige repoer', state: 'free',
    need: 'Alle repoene er offentlige. Grensene som gjelder, er 20 jobber samtidig og 6 timer per jobb.' });
  out.push({ service: 'GitHub Actions', label: 'Mellomlager (cache)', limit: '10 GB per repo', state: 'missing',
    need: 'Krever et GitHub-token med «Actions: Read» på repoene.' });
  out.push({ service: 'E-post', label: 'Varsler fra Status', limit: 'Dagskvote (ikke oppgitt)', state: 'info',
    need: 'Varslene går bare til eierens bekreftede adresse, og de teller ikke mot dagskvoten.' });
  out.push({ service: 'Fornyeren', label: 'Fornyeren av tokenene', limit: 'Egen Cloudflare-konto', state: 'info',
    need: 'Ligger i en egen konto og er ikke med i tallene over. Den bruker noen få kall og skrivinger per natt.' });
  return out;
}
