// Workerens egen sjekk av de åpne adressene, hvert 5. minutt (scheduled i src/index.js). Upptime i GitHub Actions
// går bare med timers mellomrom, så denne gir oppe/nede og svartid til siden. Upptime beholdes som sjekk utenfra,
// fordi denne Workeren ligger hos Cloudflare sammen med sidene.
//
// «Nede» bare når adressen ikke svarer eller gir feilkode, to ganger på rad. Svarer den, men melder feil (Flylogg sin
// helsesjekk med "ok":false), er den «problem».
//
// Adressene er de samme som i .upptimerc.yml (testen i tests/unit/probe.test.mjs passer på det), med samme slug, så
// tallene kan legges på samme rad. Statussiden selv sjekkes ikke herfra. Sidene i samme sone er Workers på egne
// domener (custom domain) eller Pages, og de kan hentes med fetch fra en Worker i samme sone.
//
// Lagring: probe_hour og probe_day i D1 (antall, antall i orden, sum svartid). Tilstanden (feil på rad) og
// sammendraget til siden ligger i app_kv. Bare tall, slug og HTTP-status, aldri innholdet i svarene.

/** Nede først etter så mange feil på rad. Én feil kan være et blaff i nettet. */
export const FAILS_DOWN = 2;
/** Grensen for hvor lenge et svar kan ta før det regnes som feil. */
export const TIMEOUT_MS = 10 * 1000;
/** Sjekkene er gamle når siste runde er eldre enn dette (cron hvert 5. minutt). */
export const PROBE_STALE_MS = 15 * 60 * 1000;
export const HOUR_DAYS = 8;
export const DAY_DAYS = 400;

export const TARGETS = [
  { slug: 'hofstad-net', name: 'hofstad.net', url: 'https://hofstad.net/' },
  { slug: 'flystatus-api', name: 'Flystatus (API)', url: 'https://hofstad.net/api/status' },
  { slug: 'sok', name: 'Søk', url: 'https://hofstad.net/pagefind/pagefind.js' },
  { slug: 'rss', name: 'RSS', url: 'https://hofstad.net/rss.xml' },
  { slug: 'hofstad-net-engelsk', name: 'hofstad.net (engelsk)', url: 'https://hofstad.net/en/' },
  { slug: 'rss-engelsk', name: 'RSS (engelsk)', url: 'https://hofstad.net/en/rss.xml' },
  // Forsidene til Flylogg og Været sender videre til den samlede siden (APP_REDIRECT i flights og wx). Det er i orden
  // (moved), mens en omdirigering til en annen vert, som innloggingen, fortsatt er «problem»
  { slug: 'flylogg', name: 'Flylogg', url: 'https://flights.hofstad.net/', moved: ['app.hofstad.net'] },
  // «ok» i svaret er false når en fast jobb eller feilraten ikke er i orden. Det gir «problem», ikke «nede»
  { slug: 'flylogg-api', name: 'Flylogg (API)', url: 'https://flights.hofstad.net/api/v1/health', expect: '"ok":true' },
  { slug: 'vaeret', name: 'Været', url: 'https://wx.hofstad.net/', moved: ['app.hofstad.net'] },
  { slug: 'samlet-side', name: 'Samlet side', url: 'https://app.hofstad.net/' },
];

const hostOf = (u, base) => { try { return new URL(u, base).hostname; } catch { return null; } };

/** Én sjekk. Gir { ok, warn, code, ms }. ok: siden svarer (2xx/3xx). warn: den svarer, men innholdet sier at noe
 * er feil (expect mangler, som en jobb som har feilet). code er HTTP-status, 0 ved tidsavbrudd eller nettverksfeil. */
export async function probeOne(t, { fetcher = fetch, now = () => Date.now() } = {}) {
  const start = now();
  try {
    const r = await fetcher(t.url, {
      headers: { 'User-Agent': 'hofstadnet-status', Accept: '*/*' },
      // Omdirigeringer følges ikke: en åpen side som plutselig sender til en innlogging, skal ikke regnes som i orden
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const ok = r.status >= 200 && r.status < 400;
    let warn = false;
    if (r.status >= 300 && r.status < 400) {
      // Videre til en annen vert (for eksempel innloggingen) er «problem»; innen samme vert, eller til en vert i
      // `moved` (den samlede siden), er i orden
      const to = hostOf(r.headers.get('Location') || '', t.url);
      warn = to !== hostOf(t.url) && !(t.moved || []).includes(to);
      await r.body?.cancel?.();
    } else if (ok && t.expect) warn = !(await r.text()).includes(t.expect);
    else await r.body?.cancel?.();
    return { ok, warn, code: r.status, ms: Math.max(0, Math.round(now() - start)) };
  } catch {
    return { ok: false, warn: false, code: 0, ms: Math.max(0, Math.round(now() - start)) };
  }
}

/** Ny tilstand per slug etter en runde: feil på rad, siste svartid og når den sist var i orden. */
export function nextState(prev, results, at) {
  const out = {};
  for (const t of TARGETS) {
    const r = results[t.slug];
    const p = prev?.[t.slug] || {};
    if (!r) { out[t.slug] = p; continue; }
    const fails = r.ok ? 0 : (p.fails || 0) + 1;
    out[t.slug] = {
      fails,
      warn: !!(r.ok && r.warn),
      code: r.code,
      ms: r.ok ? r.ms : null,
      at,
      last_ok: r.ok ? at : (p.last_ok ?? null),
      // Når nåværende tilstand (oppe eller nede) begynte
      since: p.since && p.at && statusOf(p) === statusOf({ fails, warn: !!(r.ok && r.warn) }) ? p.since : at,
    };
  }
  return out;
}

/** Nede når den ikke svarer to ganger på rad. Problem når den svarer, men melder feil i innholdet. */
export const statusOf = (s) => ((s?.fails || 0) >= FAILS_DOWN ? 'down' : s?.warn ? 'degraded' : 'up');

const share = (n, ok) => (n > 0 ? Math.round((ok / n) * 1e4) / 100 : null);
const avg = (n, sum) => (n > 0 ? Math.round(sum / n) : null);

/** Så mange runder (ett døgn) trengs før oppetid for måned og år vises. Med færre ville én feil tidlig gi et
 * misvisende lavt tall. */
export const MIN_LONG_N = 288;

/** Oppetid i prosent og snittsvartid per slug fra radene { slug, n, ok, ms_sum, ms_n }. minN: færre runder gir null. */
export function rollup(rows, minN = 1) {
  const out = {};
  for (const r of rows) out[r.slug] = r.n >= minN ? { uptime: share(r.n, r.ok), ms: avg(r.ms_n, r.ms_sum) } : { uptime: null, ms: null };
  return out;
}

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/** Lagrer en runde: én rad per time og én per døgn per slug, lagt sammen. */
export async function saveRound(db, results, at) {
  const hour = Math.floor(at / HOUR) * HOUR;
  const day = Math.floor(at / DAY) * DAY;
  const stmts = [];
  for (const [slug, r] of Object.entries(results)) {
    const okN = r.ok ? 1 : 0;
    const ms = r.ok ? r.ms : 0;
    for (const [table, bucket] of [['probe_hour', hour], ['probe_day', day]]) {
      stmts.push(db.prepare(`INSERT INTO ${table} (slug, t, n, ok, ms_sum, ms_n) VALUES (?1, ?2, 1, ?3, ?4, ?3)
        ON CONFLICT (slug, t) DO UPDATE SET n = n + 1, ok = ok + ?3, ms_sum = ms_sum + ?4, ms_n = ms_n + ?3`).bind(slug, bucket, okN, ms));
    }
  }
  if (stmts.length) await db.batch(stmts);
}

async function window(db, table, from, minN = 1) {
  const { results } = await db.prepare(`SELECT slug, SUM(n) AS n, SUM(ok) AS ok, SUM(ms_sum) AS ms_sum, SUM(ms_n) AS ms_n FROM ${table} WHERE t >= ?1 GROUP BY slug`).bind(from).all();
  return rollup(results, minN);
}

/** Sammendraget til siden. Døgn og uke fra timetabellen og måned fra døgntabellen hver runde; år bare én gang i
 * timen (old.long), så runden leser få rader. Måned og år vises først når det finnes et døgn med målinger. */
export async function buildSummary(db, state, at, old) {
  const day = await window(db, 'probe_hour', at - DAY);
  const week = await window(db, 'probe_hour', at - 7 * DAY);
  const month = await window(db, 'probe_day', at - 30 * DAY, MIN_LONG_N);
  let long = old?.long;
  if (!long?.year || at - (long.at || 0) >= HOUR) long = { at, year: await window(db, 'probe_day', at - 365 * DAY, MIN_LONG_N) };
  long = { ...long, month };
  const checks = {};
  for (const t of TARGETS) {
    const s = state[t.slug];
    if (!s?.at) continue;
    checks[t.slug] = {
      status: statusOf(s),
      since: s.since ? new Date(s.since).toISOString() : null,
      checked: new Date(s.at).toISOString(),
      uptime: { day: day[t.slug]?.uptime ?? null, week: week[t.slug]?.uptime ?? null, month: long.month[t.slug]?.uptime ?? null, year: long.year[t.slug]?.uptime ?? null },
      time_ms: { now: s.ms ?? null, day: day[t.slug]?.ms ?? null, week: week[t.slug]?.ms ?? null, month: long.month[t.slug]?.ms ?? null },
    };
  }
  return { at, checks, long };
}

/** Hele runden: sjekk alle, lagre, oppdater tilstanden og sammendraget. */
export async function runProbes(db, { fetcher = fetch, now = Date.now, getKv, putKv } = {}) {
  const at = now();
  const list = await Promise.all(TARGETS.map(async (t) => [t.slug, await probeOne(t, { fetcher, now })]));
  const results = Object.fromEntries(list);
  await saveRound(db, results, at);
  const prev = await getKv(db, 'probe_state');
  const state = nextState(prev?.value, results, at);
  await putKv(db, 'probe_state', state, at);
  const old = await getKv(db, 'probes');
  const summary = await buildSummary(db, state, at, old?.value);
  await putKv(db, 'probes', summary, at);
  return { results, state };
}

/** Svartid og andel i orden per time siste 7 dager, til grafene i Avansert. Bare eieren ser dette. */
export async function probeSeries(db, now = Date.now()) {
  const { results } = await db.prepare('SELECT slug, t, n, ok, ms_sum, ms_n FROM probe_hour WHERE t >= ?1 ORDER BY t').bind(now - 7 * DAY).all();
  const out = {};
  for (const t of TARGETS) out[t.slug] = { slug: t.slug, name: t.name, url: t.url, hours: [] };
  for (const r of results) {
    if (!out[r.slug]) continue;
    out[r.slug].hours.push({ t: new Date(r.t).toISOString(), uptime: share(r.n, r.ok), ms: avg(r.ms_n, r.ms_sum) });
  }
  return Object.values(out);
}

export async function trimProbes(db, now = Date.now()) {
  await db.batch([
    db.prepare('DELETE FROM probe_hour WHERE t < ?1').bind(now - HOUR_DAYS * DAY),
    db.prepare('DELETE FROM probe_day WHERE t < ?1').bind(now - DAY_DAYS * DAY),
  ]);
}
