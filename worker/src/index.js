// Den felles statussiden for hofstad.net.
//
// - fetch: den åpne oversikten (/status.json og public/) og den innloggede delen under /api/ bak Access.
// - scheduled: hvert 5. minutt sjekker Workeren de åpne adressene selv (src/probe.js), henter resultatene fra
//   Upptime hvert 10. minutt (src/upptime.js), rydder loggene og tar sikkerhetskopien (src/backup.js) en gang i døgnet.
// - StatusIngest: RPC for wx og flights over service binding. De sender en rapport (src/contract.js) med noen
//   minutters mellomrom. Ingen offentlig adresse og ingen token for innsending.
// - Alarmene (src/alarms.js) går sist i hver runde og sier fra på e-post og i Varsler.
// Logger har bare tjeneste og status, aldri adresser, IP, nettleserinfo eller innholdet i forespørselen.

import { servicesData, errorsData, traceData, forecastData, metricsData, services } from './read.js';
import { tokenRoutes, isTokenPath } from './tokenapi.js';
import { log, logError } from './log.js';
import { traceFrom, traceFields, shortId } from './trace.js';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { userFor, viewerFor } from './access.js';
import { isProduktPath, produkt } from './produkt.js';
import { isKontoPath, konto } from './konto.js';
import { cleanSnapshot, ContractError } from './contract.js';
import { fetchUpptime } from './upptime.js';
import { fetchSchedules } from './schedules.js';
import { runAlarms } from './alarms.js';
import { openSummary } from './open.js';
import { runProbes, trimProbes } from './probe.js';
import { fetchUsage } from './usage.js';
import { costs } from './cost.js';
import { appendHist, histDue, updatePace } from './forecast.js';
import { saveExpiry, deleteExpiry, seedExpiry, notifyExpiry, importExpiry } from './expiry.js';
import { architecture } from './arkitektur.js';
import { fetchArchitecture } from './arkitektur-fetch.js';
import { saveReport, states, trimLog, getKv, putKv, ensureSchema, reports } from './store.js';
import { runBackup } from './backup.js';
import { PATH as ROTATION_PATH, handleRotation, checkRotation, rotationData } from './rotation.js';

const json = (data, status = 200, cache = 'no-store') => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' },
});

// Det åpne svaret mellomlagres i minnet i 30 s, så mange besøkende ikke gir mange spørringer mot databasen
let openCache = { at: 0, body: null };

async function openStatus(env) {
  const now = Date.now();
  if (openCache.body && now - openCache.at < 30 * 1000) return openCache.body;
  const [upptime, probes, st] = await Promise.all([getKv(env.STATUS_DB, 'upptime'), getKv(env.STATUS_DB, 'probes'), states(env.STATUS_DB, services(env), now)]);
  const body = JSON.stringify(openSummary(upptime, st, { now, reserveUrl: env.RESERVE_URL, probes }));
  openCache = { at: now, body };
  return body;
}

// Svar fra src/read.js, med feilkode når loggsøket feiler
async function answer(fn, trace, event) {
  try { const r = await fn(); return json(r.body, r.status); } catch (e) {
    logError(event, e, traceFields(trace));
    return json({ error: 'Fikk ikke søkt i loggene', trace_id: trace.trace_id, code: shortId(trace.trace_id) }, 502);
  }
}

async function handleApi(req, env, trace) {
  const url = new URL(req.url);
  const path = url.pathname;
  const user = await userFor(req, env);
  // «Logg inn» går hit. Access logger inn, og Workeren sender tilbake til den avanserte delen. Bare faste adresser, og
  // relative («../» fra /api/login er forsiden), så det virker også når siden står under en sti (README.md, «Under en sti»).
  if (req.method === 'GET' && path === '/api/login') {
    return new Response(null, { status: 302, headers: { Location: user ? '../#/avansert' : '../?ingen-tilgang#/avansert', 'Cache-Control': 'no-store' } });
  }
  // Bare eieren (unntaket for eieren, src/access.js). Konto avgjør ikke Avansert. Sjekken står her også, så en endring i
  // userFor ikke åpner Avansert.
  if (!user?.owner) return json({ error: 'Ingen tilgang' }, 403);
  // Det som utløper: eieren endrer lista i Avansert. Bare fra siden selv (Origin), så en annen side ikke kan sende
  // skjemaet med innloggingen til eieren.
  const ex = /^\/api\/v1\/expiry(?:\/([a-z0-9-]{1,60}))?$/.exec(path);
  if (ex && req.method !== 'GET') {
    if (req.headers.get('Origin') !== url.origin) return json({ error: 'Ikke tillatt' }, 403);
    if (req.method === 'POST' && ex[1] === 'test') return json(await notifyExpiry(env, { test: true }));
    if (req.method === 'POST' && ex[1] === 'import') {
      const raw = await req.text();
      if (raw.length > 500_000) return json({ error: 'Fila er for stor' }, 413);
      let body = null;
      try { body = JSON.parse(raw); } catch { return json({ error: 'Ugyldig JSON' }, 400); }
      const out = await importExpiry(env.STATUS_DB, body);
      if (out.error) return json(out, 400);
      log('hofstadnet.expiry.imported', { 'hofstadnet.expiry.saved': out.saved, 'hofstadnet.expiry.rejected': out.errors.length });
      return json(out);
    }
    if (req.method === 'POST' && !ex[1]) {
      let body = null;
      try { body = JSON.parse((await req.text()).slice(0, 8000)); } catch { return json({ error: 'Ugyldig JSON' }, 400); }
      const out = await saveExpiry(env.STATUS_DB, body);
      if (out.error) return json(out, 400);
      log('hofstadnet.expiry.saved', {});
      return json(out);
    }
    if (req.method === 'DELETE' && ex[1] && ex[1] !== 'test' && ex[1] !== 'import') return json(await deleteExpiry(env.STATUS_DB, ex[1]));
    return json({ error: 'Ikke tillatt' }, 405);
  }
  if (req.method !== 'GET') return json({ error: 'Ikke tillatt' }, 405);
  if (path === '/api/me') return json({ owner: user.owner });
  // Slå opp en feilkode fra en av sidene i loggene til alle tjenestene
  const m = /^\/api\/v1\/trace\/([0-9a-f]{8,32})$/.exec(path);
  if (m) return answer(() => traceData(env, m[1]), trace, 'hofstadnet.trace.lookup');
  if (path === '/api/v1/rotation') return json(await rotationData(env.STATUS_DB));
  // Arkitekturen og datamodellen, laget av koden i repoene (src/arkitektur.js)
  if (path === '/api/v1/architecture') {
    const kv = await getKv(env.STATUS_DB, 'arkitektur');
    if (kv?.value?.data) return json(architecture(kv.value.data, { from: 'github', at: new Date(kv.at).toISOString(), commits: kv.value.commits }));
    return json(architecture());
  }
  if (path === '/api/v1/services') return answer(() => servicesData(env), trace, 'hofstadnet.services.read');
  // Detaljene om en feil i Logg (src/errors.js): ?service=wx&action=api.v1/stations eller job.<id>
  if (path === '/api/v1/errors') return answer(() => errorsData(env, url.searchParams), trace, 'hofstadnet.errors.lookup');
  // Vekstprognosen for kostnaden. extra: egen vekst i prosent per år (for eksempel flere stasjoner eller brukere).
  if (path === '/api/v1/forecast') return answer(() => forecastData(env, url.searchParams.get('extra')), trace, 'hofstadnet.forecast.read');
  if (path === '/api/v1/metrics' || path === '/api/v1/series') return answer(() => metricsData(env, url.searchParams, path.slice(8)), trace, 'hofstadnet.metrics.read');
  return json({ error: 'Ikke funnet' }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const trace = traceFrom(req.headers.get('traceparent'));
    try {
      // API-et og MCP med token står utenfor /api/, så Access ikke står foran dem (src/tokenapi.js)
      if (isTokenPath(url.pathname)) return await tokenRoutes(req, env, trace);
      // Rapportene fra fornyeren av tokenene, signert med HMAC (src/rotation.js). Utenfor /api/, så Access ikke står foran.
      if (url.pathname === ROTATION_PATH) return await handleRotation(req, env, { log });
      // Den felles kontoen (src/konto.js), før resten av API-et
      if (isKontoPath(url.pathname)) return await konto(req, env);
      // Meny, kort og søk til den samlede siden (src/produkt.js). Alle innloggede får det den åpne oversikten viser.
      if (isProduktPath(url.pathname)) return await produkt(req, env, await viewerFor(req, env));
      if (url.pathname.startsWith('/api/')) return await handleApi(req, env, trace);
      if (url.pathname === '/status.json' && (req.method === 'GET' || req.method === 'HEAD')) {
        return new Response(req.method === 'HEAD' ? null : await openStatus(env), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=30', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' },
        });
      }
      return env.ASSETS.fetch(req);
    } catch (e) {
      logError('hofstadnet.request.failed', e, { 'http.route': url.pathname.startsWith('/api/') ? '/api/*' : '/*', ...traceFields(trace) });
      return json({ error: 'Noe gikk galt', trace_id: trace.trace_id, code: shortId(trace.trace_id) }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    const minute = new Date(event.scheduledTime).getUTCMinutes();
    const hour = new Date(event.scheduledTime).getUTCHours();
    ctx.waitUntil((async () => {
      try {
        await ensureSchema(env.STATUS_DB);
        const { state } = await runProbes(env.STATUS_DB, { getKv, putKv });
        const down = Object.entries(state).filter(([, s]) => s.fails > 0).map(([slug, s]) => `${slug}:${s.code}`);
        log('hofstadnet.probe.run', { 'hofstadnet.probe.down': down }, down.length ? 'WARN' : 'INFO');
        openCache = { at: 0, body: null };
      } catch (e) {
        logError('hofstadnet.probe.run', e);
      }
      // Upptime endrer seg sjelden, så det hentes hvert 10. minutt
      if (minute % 10 < 5) { try {
        const old = await getKv(env.STATUS_DB, 'upptime');
        const fresh = await fetchUpptime(env.UPPTIME_REPO || 'hofstadnet/status');
        // Feilet oppslaget av hendelsene, beholdes de fra forrige gang
        if (fresh.incidents == null) fresh.incidents = old?.value?.incidents || [];
        if (fresh.last_run == null) fresh.last_run = old?.value?.last_run || null;
        await putKv(env.STATUS_DB, 'upptime', fresh);
        log('hofstadnet.upptime.fetch');
      } catch (e) {
        logError('hofstadnet.upptime.fetch', e);
      } }
      // Bruken hos Cloudflare og det som utløper endrer seg sakte: én gang i timen, én skriving hver
      if (minute < 5) {
        try {
          const u = await fetchUsage(env, { prev: (await getKv(env.STATUS_DB, 'usage'))?.value });
          if (u) {
            await putKv(env.STATUS_DB, 'usage', u);
            // Størrelsen på hver database, én gang i døgnet, til vekstprognosen (src/forecast.js). Bare fra en måling der
            // lista over databasene svarte, så en feil rett etter midnatt ikke blir dagens tall og stenger for en riktig senere
            const hist = await getKv(env.STATUS_DB, 'd1_hist');
            if (histDue(hist?.value, u)) await putKv(env.STATUS_DB, 'd1_hist', appendHist(hist?.value, u));
            // Farten på hentingene tjenestene melder, når de ikke oppgir den selv (én skriving i timen)
            const list = await reports(env.STATUS_DB, services(env));
            if (list.some((r) => r.report?.detail?.backfill?.length)) await putKv(env.STATUS_DB, 'bf_pace', updatePace((await getKv(env.STATUS_DB, 'bf_pace'))?.value, list));
            // Varsel i loggen når anslaget for måneden passerer budsjettet (BUDGET_USD). Avansert viser det også.
            const c = costs(u, { budget: Number(env.BUDGET_USD) });
            if (c?.budget.over) log('hofstadnet.cost.budget', { 'hofstadnet.cost.projected': c.projected, 'hofstadnet.cost.budget': c.budget.amount }, 'WARN');
          }
        } catch (e) { logError('hofstadnet.usage.fetch', e, { withMessage: true }); }
        // Lista over det som utløper hentes fra operations bare første gang (src/expiry.js)
        try { await seedExpiry(env.STATUS_DB); } catch (e) { logError('hofstadnet.expiry.seed', e); }
      }
      // De planlagte jobbene i GitHub (src/schedules.js): én gang i timen, én skriving
      if (minute < 5) {
        try {
          const s = await fetchSchedules((await getKv(env.STATUS_DB, 'schedules'))?.value);
          await putKv(env.STATUS_DB, 'schedules', s);
          log('hofstadnet.schedules.fetch', { 'hofstadnet.schedules.failed': Object.values(s.jobs).filter((j) => j.failed === s.at).length });
        } catch (e) { logError('hofstadnet.schedules.fetch', e); }
      }
      // Arkitekturen fra koden i repoene: hver natt kl. 02 UTC, og hver time til den finnes første gang
      if (minute < 5) {
        try {
          const old = await getKv(env.STATUS_DB, 'arkitektur');
          if (!old || hour === 2) {
            const a = await fetchArchitecture();
            await putKv(env.STATUS_DB, 'arkitektur', a);
            log('hofstadnet.architecture.fetch', { 'hofstadnet.architecture.workers': a.data.workers.length });
          }
        } catch (e) { logError('hofstadnet.architecture.fetch', e); }
      }
      if (hour === 3 && minute < 5) {
        await trimLog(env.STATUS_DB); await trimProbes(env.STATUS_DB);
      }
      // Sikkerhetskopien (src/backup.js): én gang i døgnet fra kl. 02 UTC, nytt forsøk hver time til den er tatt
      if (minute < 5) {
        try {
          const b = await runBackup(env, event.scheduledTime);
          if (!b.skipped) log('hofstadnet.backup.run');
        } catch (e) { logError('hofstadnet.backup.run', e); }
      }
      // Varsel på e-post om det som snart utløper, kl. 07 UTC
      if (hour === 7 && minute < 5) {
        try { const out = await notifyExpiry(env); log('hofstadnet.expiry.notify', { 'hofstadnet.expiry.sent': out.sent ?? 0, 'hofstadnet.expiry.skipped': out.skipped || null }); }
        catch (e) { logError('hofstadnet.expiry.notify', e); }
        // Fornyeren av tokenene: varsel hvis den har vært stille i to døgn, eller siste kjøring feilet
        try { const out = await checkRotation(env); log('hofstadnet.rotation.check', { 'hofstadnet.rotation.sent': out.sent ?? 0, 'hofstadnet.rotation.skipped': out.skipped || null }); }
        catch (e) { logError('hofstadnet.rotation.check', e); }
      }
      // Alarmene (src/alarms.js): tjenester som er stille eller nede, faste jobber som har stoppet eller feiler, de
      // planlagte jobbene i GitHub og bruken mot grensene. Sist, så de bruker det som nettopp er hentet.
      try {
        const out = await runAlarms(env, services(env), event.scheduledTime);
        if (out.sent || out.due) log('hofstadnet.alarms.run', { 'hofstadnet.alarms.open': out.open, 'hofstadnet.alarms.due': out.due, 'hofstadnet.alarms.fixed': out.fixed, 'hofstadnet.alarms.sent': out.sent }, out.due ? 'WARN' : 'INFO');
      } catch (e) { logError('hofstadnet.alarms.run', e); }
    })());
  },
};

/**
 * RPC for wx og flights: report(snapshot). Avsenderen er den som har en service binding til denne Workeren, og
 * «service» i rapporten er ikke bevist. Bare wx og flights skal ha binding-en (README.md).
 * Gir { ok: true } eller { ok: false, error } uten å kaste.
 */
export class StatusIngest extends WorkerEntrypoint {
  async report(snapshot) {
    try {
      const snap = cleanSnapshot(snapshot, { services: services(this.env) });
      await saveReport(this.env.STATUS_DB, snap);
      openCache = { at: 0, body: null };
      return { ok: true };
    } catch (e) {
      const error = e instanceof ContractError ? e.message : 'lagring';
      log('hofstadnet.report.rejected', { 'hofstadnet.report.service': typeof snapshot?.service === 'string' ? snapshot.service.slice(0, 16) : null, 'error.type': String(error).slice(0, 80) }, 'WARN');
      return { ok: false, error };
    }
  }
}
