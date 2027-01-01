// De planlagte jobbene i GitHub Actions som ingen andre passer på: kopien utenfor Cloudflare, kontrollen av
// sertifikatene, samspillet, ukekontrollen av innstillingene, helsesjekkene, reservesjekken og kontrollene av oppsettet
// hos Cloudflare og av tokenene (JOBS). GitHub dropper planlagte kjøringer uten å si fra
// (28.–29.12.2026 gikk ingen av kopijobbene), og en jobb som ikke går, kan heller ikke varsle selv.
//
// - Én gang i timen hentes de siste kjøringene av hver jobb fra GitHubs åpne API (offentlige repoer, uten token).
//   Bare planlagte og manuelle kjøringer teller, ikke kjøringer på pull requests.
// - Avansert viser siste vellykkede kjøring og siste resultat per jobb.
// - Alarmene (src/alarms.js) sier fra på e-post når en jobb ikke har lykkes på max_hours, eller siste kjøring feilet, og
//   også når kontrollen selv ikke har fått hentet jobben på blindHours (blind), eller hentingen ikke har gått i det hele
//   tatt. Det gjelder også en jobb som aldri har vært kjent.
// Bare navn, tider og resultat lagres. Logger har bare antall.

import { getKv } from './store.js';

/** Jobbene, med hvor lenge det kan gå mellom to vellykkede kjøringer før det varsles (max_hours), og hvor ofte de hentes
 *  (check_h, standard hver time). GitHub struper de planlagte kjøringene kraftig: en jobb satt til hver time går i
 *  praksis hver 6.–8. time (målt 31.12.2026), så grensene er satt etter det. Jobbene som går sjelden, hentes sjelden, så
 *  hentingen holder seg godt under grensen for kall uten token hos GitHub. */
export const JOBS = [
  { id: 'offsite', repo: 'hofstadnet/operations', file: 'offsite.yml', name: 'Kopi utenfor Cloudflare', max_hours: 30 },
  { id: 'certificates', repo: 'hofstadnet/operations', file: 'certificate-check.yml', name: 'Kontroll av sertifikatene', max_hours: 50 },
  { id: 'crosscheck', repo: 'hofstadnet/operations', file: 'crosscheck.yml', name: 'Samspill mellom sidene', max_hours: 12 },
  { id: 'audit', repo: 'hofstadnet/operations', file: 'audit.yml', name: 'Ukekontroll av innstillingene', max_hours: 8 * 24 + 12, check_h: 6 },
  { id: 'flights-alert', repo: 'hofstadnet/flights', file: 'driftsvarsel.yml', name: 'Driftsvarsel i Flylogg', max_hours: 16 },
  { id: 'web-health', repo: 'hofstadnet/hofstadnet-web', file: 'health.yml', name: 'Helsesjekk av hofstad.net', max_hours: 16 },
  { id: 'upptime', repo: 'hofstadnet/status', file: 'uptime.yml', name: 'Reservesjekken (Upptime)', max_hours: 14, check_h: 2 },
  { id: 'flights-infra', repo: 'hofstadnet/flights', file: 'infra.yml', name: 'Avvik i oppsettet hos Cloudflare (Flylogg)', max_hours: 8 * 24 + 12, check_h: 6 },
  { id: 'wx-infra', repo: 'hofstadnet/wx', file: 'infra.yml', name: 'Avvik i oppsettet hos Cloudflare (Været)', max_hours: 8 * 24 + 12, check_h: 6 },
  { id: 'app-infra', repo: 'hofstadnet/app', file: 'infra.yml', name: 'Avvik i oppsettet hos Cloudflare (appen)', max_hours: 8 * 24 + 12, check_h: 6 },
  { id: 'web-infra', repo: 'hofstadnet/hofstadnet-web', file: 'infra.yml', name: 'Avvik i oppsettet hos Cloudflare (sonen)', max_hours: 8 * 24 + 12, check_h: 6 },
  { id: 'status-infra', repo: 'hofstadnet/status', file: 'worker-infra.yml', name: 'Avvik i oppsettet hos Cloudflare (Status)', max_hours: 8 * 24 + 12, check_h: 6 },
  { id: 'flights-tokens', repo: 'hofstadnet/flights', file: 'token-expiry.yml', name: 'Utløp av tokenene i Flylogg', max_hours: 8 * 24 + 12, check_h: 6 },
  { id: 'web-tokens', repo: 'hofstadnet/hofstadnet-web', file: 'token-expiry.yml', name: 'Utløp av tokenene i hofstad.net', max_hours: 8 * 24 + 12, check_h: 6 },
];
/** Høyst så mange jobber hentes per runde (hver time). */
export const PER_RUN = 4;
/** Hvor lenge kontrollen kan mangle svar på en jobb før det varsles: BLIND_HOURS, eller to hentinger og en time, der en
 *  henting er check_h eller så mange timer det tar å komme rundt alle jobbene med PER_RUN per time. */
export const blindHours = (j, n = JOBS.length) => Math.max(BLIND_HOURS, 2 * Math.max(j.check_h || 1, Math.ceil(n / PER_RUN)) + 1);

const COUNTS = ['schedule', 'workflow_dispatch'];
/** Hvor lenge kontrollen kan mangle svar fra GitHub før det varsles (hentingen går hver time). */
export const BLIND_HOURS = 6;
const RESULTS = ['success', 'failure', 'cancelled', 'timed_out', 'skipped', 'neutral', 'action_required', 'startup_failure', 'stale'];
const iso = (s) => { const t = Date.parse(s || ''); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

/** Siste vellykkede og siste avsluttede kjøring i svaret fra GitHub (workflow runs, nyeste først). */
export function runsFrom(body) {
  const runs = (Array.isArray(body?.workflow_runs) ? body.workflow_runs : []).filter((r) => r && COUNTS.includes(r.event) && r.status === 'completed');
  const at = (r) => iso(r.run_started_at || r.created_at);
  const ok = runs.find((r) => r.conclusion === 'success');
  const last = runs[0];
  return {
    last_ok: ok ? at(ok) : null,
    last: last ? { at: at(last), result: RESULTS.includes(last.conclusion) ? last.conclusion : 'failure' } : null,
  };
}

/** Henter alle jobbene. Det som ikke svarer, beholder tallene fra forrige gang (prev). */
export async function fetchSchedules(prev, { fetcher = fetch, now = Date.now(), jobs = JOBS, perRun = PER_RUN } = {}) {
  const headers = { 'User-Agent': 'hofstadnet-status', Accept: 'application/vnd.github+json' };
  const old = prev?.jobs || {};
  const out = {};
  const keepOf = (j) => old[j.id] || { last_ok: null, last: null, checked: null };
  // Når kontrollen først prøvde å hente jobben, så en jobb som aldri har vært kjent, også kan varsles
  const firstOf = (keep) => keep.first || new Date(now).toISOString();
  const tried = (keep) => Math.max(Date.parse(keep.checked || '') || 0, Date.parse(keep.failed || '') || 0);
  // Jobbene som går sjelden, hentes bare hver check_h time (litt slakk, så en time ikke hoppes over av minuttene).
  // Av resten hentes høyst perRun per runde, de som er prøvd lengst siden først. Uten token deler Status grensen på 60
  // kall i timen hos GitHub med andre på samme adresse hos Cloudflare, og fra 1.1.2027 fikk noen av kallene avslag.
  const wanted = jobs.filter((j) => {
    const keep = keepOf(j), since = Date.parse(keep.checked || '');
    return !(j.check_h > 1 && Number.isFinite(since) && now - since < (j.check_h - 0.2) * 3600e3 && !keep.failing_since);
  }).sort((a, b) => tried(keepOf(a)) - tried(keepOf(b))).slice(0, perRun);
  for (const j of jobs) if (!wanted.includes(j)) { const keep = keepOf(j); out[j.id] = { ...keep, first: firstOf(keep) }; }
  await Promise.all(wanted.map(async (j) => {
    const keep = keepOf(j), first = firstOf(keep);
    try {
      const r = await fetcher(`https://api.github.com/repos/${j.repo}/actions/workflows/${j.file}/runs?per_page=30&exclude_pull_requests=true`, { headers });
      if (!r.ok) throw new Error(String(r.status));
      const got = runsFrom(await r.json());
      // En vellykket kjøring kan ha falt ut av de 30 siste, så den forrige beholdes hvis den er nyere
      const lastOk = [got.last_ok, keep.last_ok].filter(Boolean).sort().pop() || null;
      out[j.id] = { last_ok: lastOk, last: got.last || keep.last, checked: new Date(now).toISOString(), first };
    } catch {
      // failing_since: første feil på rad. Nullstilles ved neste svar
      out[j.id] = { ...keep, first, failed: new Date(now).toISOString(), failing_since: keep.failing_since || new Date(now).toISOString() };
    }
  }));
  return { jobs: out, at: new Date(now).toISOString() };
}

/** Jobbene med vurdering: ok, stale (ikke lykkes på max_hours), failed (siste kjøring feilet), blind (kontrollen har
 *  ikke fått hentet jobben på BLIND_HOURS, eller den har aldri vært kjent så lenge, eller hentingen har ikke gått) eller
 *  unknown (de første timene). */
export function judge(state, { now = Date.now(), jobs = JOBS } = {}) {
  const older = (iso, h = BLIND_HOURS) => { const t = Date.parse(iso || ''); return Number.isFinite(t) && now - t >= h * 3600e3; };
  // Hentingen selv har ikke gått (cron eller lagring feiler): alt er blindt
  const stuck = state?.at ? older(state.at) : false;
  return jobs.map((j) => {
    const blind = blindHours(j, jobs.length);
    const s = state?.jobs?.[j.id] || {};
    const okAt = Date.parse(s.last_ok || '');
    const hours = Number.isFinite(okAt) ? Math.floor((now - okAt) / 3600e3) : null;
    let level = 'ok';
    if (stuck || older(s.failing_since, blind)) level = 'blind';
    else if (!s.checked && !s.last_ok) level = older(s.first, blind) ? 'blind' : 'unknown';
    else if (hours == null || hours >= j.max_hours) level = 'stale';
    else if (s.last && s.last.result !== 'success') level = 'failed';
    return { id: j.id, name: j.name, repo: j.repo, file: j.file, max_hours: j.max_hours, url: `https://github.com/${j.repo}/actions/workflows/${j.file}`,
      last_ok: s.last_ok || null, last: s.last || null, hours, level, checked: (stuck ? state.at : s.checked) || null };
  });
}

/** Til Avansert. */
export async function schedulesData(db, now = Date.now()) {
  const state = (await getKv(db, 'schedules'))?.value;
  return { at: state?.at || null, jobs: judge(state, { now }) };
}
