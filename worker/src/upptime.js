// Den åpne delen bygger på Upptime i samme repo, som sjekker adressene fra GitHub Actions uavhengig av Cloudflare.
// Workeren henter resultatene derfra hvert 10. minutt (scheduled i src/index.js) og lagrer et lite sammendrag, så
// nettleserne aldri spør GitHub eller sidene selv.
//
// Bare det som alt er åpent i repoet tas med: navn, adresse, oppe/nede, oppetid, svartid og hendelsene (issues).

/** Gruppene på siden, i denne rekkefølgen. service er navnet tjenesten bruker i rapporten (src/contract.js). */
export const GROUPS = [
  { id: 'hofstad', name: 'hofstad.net', host: 'hofstad.net', url: 'https://hofstad.net/', service: null },
  { id: 'flights', name: 'Flylogg', host: 'flights.hofstad.net', url: 'https://flights.hofstad.net/', service: 'flights' },
  { id: 'wx', name: 'Været', host: 'wx.hofstad.net', url: 'https://wx.hofstad.net/', service: 'wx' },
  // Den samlede siden, der brukerne bruker Flylogg, Været og Status. Skallet har ingen jobber og sender ingen rapport
  { id: 'app', name: 'Samlet side', host: 'app.hofstad.net', url: 'https://app.hofstad.net/', service: null },
];

const UP = ['up', 'degraded', 'down'];
const pct = (s) => {
  const n = Number.parseFloat(String(s ?? '').replace('%', ''));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
};
const ms = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
const slugOk = (s) => typeof s === 'string' && /^[a-z0-9-]{1,64}$/.test(s);

/** Sammendraget fra Upptime (history/summary.json) til adressene på siden, gruppert etter vertsnavn. */
export function groupSites(summary, lastUpdated = {}) {
  const groups = GROUPS.map((g) => ({ id: g.id, name: g.name, url: g.url, service: g.service, checks: [] }));
  for (const s of Array.isArray(summary) ? summary : []) {
    let host;
    try { host = new URL(s.url).hostname; } catch { continue; }
    const g = groups.find((x) => GROUPS.find((y) => y.id === x.id).host === host);
    if (!g || !slugOk(s.slug)) continue;
    g.checks.push({
      name: String(s.name || s.slug).slice(0, 60),
      slug: s.slug,
      url: String(s.url).slice(0, 200),
      status: UP.includes(s.status) ? s.status : 'down',
      uptime: { day: pct(s.uptimeDay), week: pct(s.uptimeWeek), month: pct(s.uptimeMonth), year: pct(s.uptimeYear) },
      time_ms: { day: ms(s.timeDay), week: ms(s.timeWeek), month: ms(s.timeMonth) },
      // Når statusen sist endret seg (lastUpdated i historikken), ikke når den sist ble sjekket
      changed: lastUpdated[s.slug] || null,
    });
  }
  return groups;
}

/** Linjen «lastUpdated: …» i history/<slug>.yml. */
export function lastUpdatedFrom(yml) {
  const m = /^lastUpdated:\s*(\S+)\s*$/m.exec(String(yml || ''));
  const t = m ? Date.parse(m[1]) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Hendelsene: issuene Upptime åpner med merket «status». Bare tittel, tider og lenke. */
export function incidentsFrom(issues) {
  return (Array.isArray(issues) ? issues : [])
    .filter((i) => i && !i.pull_request && Array.isArray(i.labels) && i.labels.some((l) => l?.name === 'status'))
    .slice(0, 20)
    .map((i) => ({
      number: Number(i.number),
      title: String(i.title || '').slice(0, 120),
      open: i.state === 'open',
      opened: i.created_at || null,
      closed: i.closed_at || null,
      url: /^https:\/\/github\.com\//.test(i.html_url) ? i.html_url : null,
    }));
}

/** Tidspunktet for siste kjøring i svaret fra GitHub (workflow runs), eller null. */
export function lastRunFrom(runs) {
  const r = Array.isArray(runs?.workflow_runs) ? runs.workflow_runs[0] : null;
  const t = Date.parse(r?.run_started_at || r?.created_at || '');
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Henter fra GitHub. repo er eier/navn. Kaster når sammendraget ikke kan hentes; resten er valgfritt. */
export async function fetchUpptime(repo, { fetcher = fetch, userAgent = 'hofstadnet-status' } = {}) {
  const headers = { 'User-Agent': userAgent, Accept: 'application/json' };
  const raw = (p) => `https://raw.githubusercontent.com/${repo}/HEAD/${p}`;
  const r = await fetcher(raw('history/summary.json'), { headers });
  if (!r.ok) throw new Error(`summary ${r.status}`);
  const summary = await r.json();
  const slugs = (Array.isArray(summary) ? summary : []).map((s) => s?.slug).filter(slugOk).slice(0, 40);
  const lastUpdated = {};
  await Promise.all(slugs.map(async (slug) => {
    try {
      const y = await fetcher(raw(`history/${slug}.yml`), { headers });
      if (y.ok) lastUpdated[slug] = lastUpdatedFrom(await y.text());
    } catch { /* uten tidspunkt */ }
  }));
  let incidents = null;
  try {
    const i = await fetcher(`https://api.github.com/repos/${repo}/issues?state=all&labels=status&per_page=20`, {
      headers: { ...headers, Accept: 'application/vnd.github+json' },
    });
    if (i.ok) incidents = incidentsFrom(await i.json());
  } catch { /* hendelsene beholdes fra forrige gang */ }
  // Når sjekkene sist gikk: siste vellykkede kjøring av uptime.yml. GitHub kjører den med timers mellomrom.
  let lastRun = null;
  try {
    const w = await fetcher(`https://api.github.com/repos/${repo}/actions/workflows/uptime.yml/runs?status=success&per_page=1`, {
      headers: { ...headers, Accept: 'application/vnd.github+json' },
    });
    if (w.ok) lastRun = lastRunFrom(await w.json());
  } catch { /* beholdes fra forrige gang */ }
  return { groups: groupSites(summary, lastUpdated), incidents, last_run: lastRun };
}
