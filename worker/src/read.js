// Det Avansert og API-et med token leser: samme funksjoner for begge, så svarene er like. Bare lesing. Hver funksjon
// gir { status, body }. Brukes av handleApi i src/index.js (innlogget eier) og av src/tokenapi.js (token).

import { alarmsView } from './alarms.js';
import { collect, catalog, series, parseQuery, loadInputs } from './series.js';
import { lookupTrace, validId } from './lookup.js';
import { probeSeries } from './probe.js';
import { saturation } from './usage.js';
import { costs } from './cost.js';
import { aiCosts } from './aicost.js';
import { forecast } from './forecast.js';
import { fetching } from './fetching.js';
import { reports, getKv, transitions, states } from './store.js';
import { parseErrorQuery, errorDetail } from './errors.js';
import { openSummary } from './open.js';
import { listExpiry } from './expiry.js';
import { rotationData } from './rotation.js';
import { schedulesData } from './schedules.js';

export const services = (env) => String(env.SERVICES || 'flights,wx').split(',').map((s) => s.trim()).filter(Boolean);
const ok = (body) => ({ status: 200, body });
const bad = (error, status = 400) => ({ status, body: { error } });

/** Den åpne oversikten, som /status.json. */
export async function openStatus(env, now = Date.now()) {
  const [upptime, probes, st] = await Promise.all([getKv(env.STATUS_DB, 'upptime'), getKv(env.STATUS_DB, 'probes'), states(env.STATUS_DB, services(env), now)]);
  return openSummary(upptime, st, { now, reserveUrl: env.RESERVE_URL, probes });
}

/** Alt i Avansert: tjenestene med rapport og årsak, egne sjekker, overganger, metning, kostnad og utløp. */
export async function servicesData(env) {
  const [list, probes, usage, expiry, changes, rotation, schedules, alarms, pace, aiCredit] = await Promise.all([reports(env.STATUS_DB, services(env)), probeSeries(env.STATUS_DB),
    getKv(env.STATUS_DB, 'usage'), listExpiry(env.STATUS_DB), transitions(env.STATUS_DB, services(env)), rotationData(env.STATUS_DB), schedulesData(env.STATUS_DB),
    alarmsView(env, services(env)), getKv(env.STATUS_DB, 'bf_pace'), getKv(env.STATUS_DB, 'ai_credit')]);
  return ok({
    generated: new Date().toISOString(), services: list, probes, transitions: changes,
    usage: env.CF_ANALYTICS_TOKEN ? saturation(usage?.value) : null, usage_missing: !env.CF_ANALYTICS_TOKEN,
    cost: env.CF_ANALYTICS_TOKEN ? costs(usage?.value, { budget: Number(env.BUDGET_USD) }) : null,
    // KI-kostnaden, regnet ut av det tjenestene teller (src/aicost.js). Trenger ingen nøkkel hos leverandøren.
    ai_cost: aiCosts(list, Date.now(), aiCredit?.value),
    expiry: { items: expiry, mail: !!(env.EMAIL && env.ALERT_FROM && (env.ALERT_TO || env.OWNER_EMAIL)) },
    rotation: env.ROTATION_REPORT_KEY ? rotation : null,
    schedules,
    // Det som er galt nå (src/alarms.js), og om e-posten er satt opp
    // Henter nå: engangshentinger og faste hentinger samlet (src/fetching.js)
    fetching: fetching(list, env.CF_ANALYTICS_TOKEN ? usage?.value : null, pace?.value || {}),
    alarms: { items: alarms, mail: !!(env.EMAIL && env.ALERT_FROM && (env.ALERT_TO || env.OWNER_EMAIL)) },
  });
}

/** Detaljene om en feil: service og action (api.<rute> eller job.<id>). */
export async function errorsData(env, params) {
  const q = parseErrorQuery(params);
  if (q.error || !services(env).includes(q.service)) return bad(q.error || 'Ukjent tjeneste');
  const [list] = await Promise.all([reports(env.STATUS_DB, [q.service])]);
  return ok(await errorDetail(env, q, list[0]?.report));
}

/** Slå opp en feilkode (8 til 32 tegn 0–9 og a–f). */
export async function traceData(env, id) {
  if (!validId(id)) return bad('Feilkoden er 8 til 32 tegn med 0–9 og a–f');
  return ok(await lookupTrace(env, id));
}

/** Vekstprognosen. extra: egen vekst i prosent per år. */
export async function forecastData(env, extraPct) {
  const extra = Number(extraPct || 0);
  if (!Number.isFinite(extra) || extra < -90 || extra > 1000) return bad('extra er prosent per år, fra -90 til 1000');
  const [list, usage, hist, pace] = await Promise.all([reports(env.STATUS_DB, services(env)), getKv(env.STATUS_DB, 'usage'), getKv(env.STATUS_DB, 'd1_hist'), getKv(env.STATUS_DB, 'bf_pace')]);
  const f = forecast(usage?.value, { reports: list, hist: hist?.value || {}, extra: extra / 100, pace: pace?.value || {} });
  return f ? ok(f) : bad('Mangler tall for bruken', 503);
}

/** Måletallene (catalog), eller én serie når params har metric. */
export async function metricsData(env, params, which = 'metrics') {
  const now = Date.now();
  const [list, usage] = await Promise.all([reports(env.STATUS_DB, services(env), now), getKv(env.STATUS_DB, 'usage')]);
  const all = collect(await loadInputs(env.STATUS_DB, list, usage?.value || null, now));
  if (which === 'metrics') return ok({ generated: new Date(now).toISOString(), metrics: catalog(all) });
  const q = parseQuery(params, now);
  return q.error ? bad(q.error) : ok(series(all, q));
}
