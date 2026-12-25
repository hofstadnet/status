// Det åpne sammendraget på /status.json. Bare oppe/nede, oppetid, svartid, hendelser og «i orden», «problem» eller
// «stille» per tjeneste. Ingen jobber, kilder, tall fra API-et eller sikkerhetskopier: de er bare i /api/ bak innloggingen.

import { GROUPS } from './upptime.js';

/** Hvor lenge siden sjekkene i Upptime kan ha gått før siden sier at de er gamle. GitHub kjører dem med 3–8 timers
 * mellomrom, så grensen er 12 timer. */
export const UPPTIME_STALE_MS = 12 * 3600 * 1000;
/** Hvor gammel Workerens egen henting fra GitHub kan være (den går hvert 10. minutt). */
export const FETCH_STALE_MS = 60 * 60 * 1000;

const worst = (list) => (list.includes('down') ? 'down' : list.includes('degraded') ? 'degraded' : list.length ? 'up' : 'unknown');

/** Setter sammen det åpne svaret av Upptime-sammendraget (kan mangle) og tilstandene fra rapportene. */
export function openSummary(upptime, states, { now = Date.now(), reserveUrl } = {}) {
  const groups = (upptime?.value?.groups || GROUPS.map((g) => ({ ...g, checks: [] }))).map((g) => {
    const health = g.service ? (states[g.service] || 'silent') : null;
    const reach = worst(g.checks.map((c) => c.status));
    // Gruppen er nede når en adresse er nede, og har problem når tjenesten selv melder feil eller er stille
    let level = reach === 'down' ? 'down' : reach === 'degraded' ? 'degraded' : 'up';
    if (level === 'up' && health && health !== 'ok') level = health === 'down' ? 'down' : 'degraded';
    if (reach === 'unknown' && !health) level = 'unknown';
    return { id: g.id, name: g.name, url: g.url, level, reach, health, checks: g.checks };
  });
  const levels = groups.map((g) => g.level);
  const lastCheck = upptime?.value?.last_run || null;
  return {
    generated: new Date(now).toISOString(),
    overall: levels.includes('down') ? 'down' : levels.includes('degraded') ? 'degraded' : levels.includes('unknown') ? 'unknown' : 'up',
    upptime: {
      fetched: upptime ? new Date(upptime.at).toISOString() : null,
      last_check: lastCheck,
      stale: !upptime || now - upptime.at > FETCH_STALE_MS || !lastCheck || now - Date.parse(lastCheck) > UPPTIME_STALE_MS,
      reserve_url: reserveUrl || null,
    },
    groups,
    incidents: upptime?.value?.incidents || [],
  };
}
