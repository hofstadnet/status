// De planlagte jobbene i GitHub Actions som ingen andre passer på: kopien utenfor Cloudflare, kontrollen av
// sertifikatene, samspillet og ukekontrollen av innstillingene. GitHub dropper planlagte kjøringer uten å si fra
// (28.–29.12.2026 gikk ingen av kopijobbene), og en jobb som ikke går, kan heller ikke varsle selv.
//
// - Én gang i timen hentes de siste kjøringene av hver jobb fra GitHubs åpne API (offentlige repoer, uten token).
//   Bare planlagte og manuelle kjøringer teller, ikke kjøringer på pull requests.
// - Avansert viser siste vellykkede kjøring og siste resultat per jobb.
// - Kl. 07 UTC går det én e-post når en jobb ikke har lykkes på max_hours, eller siste kjøring feilet, og også når
//   kontrollen selv ikke har fått hentet jobben på BLIND_HOURS (blind), eller hentingen ikke har gått i det hele tatt.
//   Det gjelder også en jobb som aldri har vært kjent.
// Bare navn, tider og resultat lagres. Logger har bare antall.

import { getKv, putKv } from './store.js';

/** Jobbene, med hvor lenge det kan gå mellom to vellykkede kjøringer før det varsles. */
export const JOBS = [
  { id: 'offsite', repo: 'hofstadnet/operations', file: 'offsite.yml', name: 'Kopi utenfor Cloudflare', max_hours: 30 },
  { id: 'certificates', repo: 'hofstadnet/operations', file: 'certificate-check.yml', name: 'Kontroll av sertifikatene', max_hours: 50 },
  { id: 'crosscheck', repo: 'hofstadnet/operations', file: 'crosscheck.yml', name: 'Samspill mellom sidene', max_hours: 12 },
  { id: 'audit', repo: 'hofstadnet/operations', file: 'audit.yml', name: 'Ukekontroll av innstillingene', max_hours: 8 * 24 + 12 },
];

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
export async function fetchSchedules(prev, { fetcher = fetch, now = Date.now(), jobs = JOBS } = {}) {
  const headers = { 'User-Agent': 'hofstadnet-status', Accept: 'application/vnd.github+json' };
  const old = prev?.jobs || {};
  const out = {};
  await Promise.all(jobs.map(async (j) => {
    const keep = old[j.id] || { last_ok: null, last: null, checked: null };
    // Når kontrollen først prøvde å hente jobben, så en jobb som aldri har vært kjent, også kan varsles
    const first = keep.first || new Date(now).toISOString();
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
  const older = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) && now - t >= BLIND_HOURS * 3600e3; };
  // Hentingen selv har ikke gått (cron eller lagring feiler): alt er blindt
  const stuck = state?.at ? older(state.at) : false;
  return jobs.map((j) => {
    const s = state?.jobs?.[j.id] || {};
    const okAt = Date.parse(s.last_ok || '');
    const hours = Number.isFinite(okAt) ? Math.floor((now - okAt) / 3600e3) : null;
    let level = 'ok';
    if (stuck || older(s.failing_since)) level = 'blind';
    else if (!s.checked && !s.last_ok) level = older(s.first) ? 'blind' : 'unknown';
    else if (hours == null || hours >= j.max_hours) level = 'stale';
    else if (s.last && s.last.result !== 'success') level = 'failed';
    return { id: j.id, name: j.name, repo: j.repo, file: j.file, max_hours: j.max_hours, url: `https://github.com/${j.repo}/actions/workflows/${j.file}`,
      last_ok: s.last_ok || null, last: s.last || null, hours, level, checked: (stuck ? state.at : s.checked) || null };
  });
}

function site(env) { return env.STATUS_HOSTNAME ? `https://${env.STATUS_HOSTNAME}/#/avansert` : ''; }

/** Kl. 07 UTC: én e-post om dagen med jobbene som er stille eller feilet. */
export async function checkSchedules(env, now = Date.now()) {
  const to = env.ALERT_TO || env.OWNER_EMAIL;
  const state = (await getKv(env.STATUS_DB, 'schedules'))?.value;
  if (!state) return { skipped: 'ikke hentet' };
  const bad = judge(state, { now }).filter((j) => j.level === 'stale' || j.level === 'failed' || j.level === 'blind');
  if (!bad.length) return { ok: true };
  if (!env.EMAIL || !to || !env.ALERT_FROM) return { skipped: 'ikke satt opp', bad: bad.length };
  const day = new Date(now).toISOString().slice(0, 10);
  const prev = (await getKv(env.STATUS_DB, 'schedules_alerted'))?.value;
  if (prev === day) return { skipped: 'sendt i dag' };
  const lines = bad.map((j) => j.level === 'blind'
    ? `- ${j.name}: Status har ikke fått hentet jobben fra GitHub ${j.checked ? `siden ${j.checked.slice(0, 16).replace('T', ' ')} UTC` : 'noen gang'}, så den kan ikke passes på. ${j.url}`
    : j.level === 'stale'
      ? `- ${j.name}: ingen vellykket kjøring på ${j.hours == null ? 'lang tid' : `${j.hours} timer`} (grense ${j.max_hours} t). ${j.url}`
      : `- ${j.name}: siste kjøring ${j.last.at.slice(0, 16).replace('T', ' ')} UTC endte med ${j.last.result}. ${j.url}`);
  const text = ['Disse planlagte jobbene i GitHub har ikke gått som de skal:', '', ...lines, '',
    'GitHub hopper av og til over planlagte kjøringer. Start jobben for hånd med «Run workflow» på siden over, eller',
    'gh workflow run <fil> --repo <repo>, og se loggen hvis den feiler.', site(env)].join('\n').trim() + '\n';
  const subject = bad.length === 1 ? `Status: ${bad[0].name} har ikke gått` : `Status: ${bad.length} planlagte jobber har ikke gått`;
  await env.EMAIL.send({ from: env.ALERT_FROM, to, subject: subject.slice(0, 120), text });
  await putKv(env.STATUS_DB, 'schedules_alerted', day);
  return { sent: 1, bad: bad.length };
}

/** Til Avansert. */
export async function schedulesData(db, now = Date.now()) {
  const state = (await getKv(db, 'schedules'))?.value;
  return { at: state?.at || null, jobs: judge(state, { now }) };
}
