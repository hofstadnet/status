// Det åpne sammendraget på /status.json. Bare oppe/nede, oppetid, svartid, hendelser og «i orden», «problem» eller
// «stille» per tjeneste. Ingen jobber, kilder, tall fra API-et eller sikkerhetskopier: de er bare i /api/ bak innloggingen.

import { GROUPS } from './upptime.js';
import { TARGETS, PROBE_STALE_MS } from './probe.js';

/** Hvor lenge siden sjekkene i Upptime kan ha gått før siden sier at de er gamle. GitHub kjører dem med 3–8 timers
 * mellomrom, så grensen er 12 timer. */
export const UPPTIME_STALE_MS = 12 * 3600 * 1000;
/** Hvor gammel Workerens egen henting fra GitHub kan være (den går hvert 10. minutt). */
export const FETCH_STALE_MS = 60 * 60 * 1000;

const REACH_KNOWN = new Set(['up', 'degraded', 'down']);
const worst = (list) => (list.includes('down') ? 'down' : list.includes('degraded') ? 'degraded' : list.includes('up') ? 'up' : 'unknown');

const hostOf = (u) => { try { return new URL(u).hostname; } catch { return null; } };

/** Adressene i gruppen: fra Upptime, med tallene fra Workerens egne sjekker når de er ferske. Tallene fra Upptime
 * ligger da under «outside». Mangler Upptime, brukes listen i src/probe.js. */
function mergeChecks(g, upChecks, probes, fresh) {
  const host = GROUPS.find((x) => x.id === g.id)?.host;
  const base = upChecks || TARGETS.filter((t) => hostOf(t.url) === host).map((t) => ({ name: t.name, slug: t.slug, url: t.url, status: 'unknown', uptime: {}, time_ms: {}, changed: null }));
  return base.map((c) => {
    const own = fresh ? probes?.checks?.[c.slug] : null;
    if (!own) return { ...c, source: 'github' };
    const outside = upChecks ? { status: c.status, uptime: c.uptime, time_ms: c.time_ms, changed: c.changed } : null;
    return { name: c.name, slug: c.slug, url: c.url, status: own.status, uptime: own.uptime, time_ms: own.time_ms, changed: own.since, checked: own.checked, source: 'cloudflare', outside };
  });
}

/** Setter sammen det åpne svaret av Upptime-sammendraget (kan mangle), Workerens egne sjekker (kan mangle) og
 * tilstandene fra rapportene. */
export function openSummary(upptime, states, { now = Date.now(), reserveUrl, probes = null } = {}) {
  const fresh = !!probes && now - probes.at <= PROBE_STALE_MS;
  const lastCheck = upptime?.value?.last_run || null;
  const upStale = !upptime || now - upptime.at > FETCH_STALE_MS || !lastCheck || now - Date.parse(lastCheck) > UPPTIME_STALE_MS;
  // Uten ferske sjekker fra noen av de to kildene vet vi ikke om sidene svarer nå. Da er nivået «ukjent», og det
  // siste vi visste står i last_known.
  const evidence = fresh || !upStale;
  const groups = (upptime?.value?.groups || GROUPS.map((g) => ({ ...g, checks: null }))).map((g0) => {
    const g = { ...g0, checks: mergeChecks(g0, g0.checks, probes?.value, fresh) };
    const health = g.service ? (states[g.service] || 'silent') : null;
    const reach = worst(g.checks.map((c) => c.status));
    // Gruppen er nede når en adresse er nede, og har problem når tjenesten selv melder feil eller er stille
    let level = reach === 'down' ? 'down' : reach === 'degraded' ? 'degraded' : 'up';
    if (level === 'up' && health && health !== 'ok') level = health === 'down' ? 'down' : 'degraded';
    if (reach === 'unknown' && !health) level = 'unknown';
    // Avvik: Workerens sjekk og sjekken utenfra (når den er fersk) sier noe forskjellig om samme adresse
    const disagree = !upStale && g.checks.some((c) => c.outside && REACH_KNOWN.has(c.status) && REACH_KNOWN.has(c.outside.status) && c.status !== c.outside.status);
    return { id: g.id, name: g.name, url: g.url, level: evidence ? level : 'unknown', last_known: evidence ? null : level, reach: evidence ? reach : 'unknown', health, disagree, checks: g.checks };
  });
  const overallOf = (levels) => (levels.includes('down') ? 'down' : levels.includes('degraded') ? 'degraded' : levels.includes('unknown') ? 'unknown' : 'up');
  const known = overallOf(groups.map((g) => g.last_known || g.level));
  return {
    generated: new Date(now).toISOString(),
    overall: evidence ? overallOf(groups.map((g) => g.level)) : 'unknown',
    last_known: evidence ? null : known,
    probes: {
      last: probes ? new Date(probes.at).toISOString() : null,
      stale: !fresh,
    },
    upptime: {
      fetched: upptime ? new Date(upptime.at).toISOString() : null,
      last_check: lastCheck,
      stale: upStale,
      reserve_url: reserveUrl || null,
    },
    groups,
    incidents: upptime?.value?.incidents || [],
  };
}
