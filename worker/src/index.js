// Den felles statussiden for hofstad.net.
//
// - fetch: den åpne oversikten (/status.json og public/) og den innloggede delen under /api/ bak Access.
// - scheduled: hvert 5. minutt sjekker Workeren de åpne adressene selv (src/probe.js), henter resultatene fra
//   Upptime hvert 10. minutt (src/upptime.js) og rydder loggene en gang i døgnet.
// - StatusIngest: RPC for wx og flights over service binding. De sender en rapport (src/contract.js) med noen
//   minutters mellomrom. Ingen offentlig adresse og ingen token for innsending.
// Logger har bare tjeneste og status, aldri adresser, IP, nettleserinfo eller innholdet i forespørselen.

import { collect, catalog, series, parseQuery, loadInputs } from './series.js';
import { log, logError } from './log.js';
import { traceFrom, traceFields, shortId } from './trace.js';
import { lookupTrace, validId } from './lookup.js';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { userFor } from './access.js';
import { cleanSnapshot, ContractError } from './contract.js';
import { fetchUpptime } from './upptime.js';
import { openSummary } from './open.js';
import { runProbes, trimProbes, probeSeries } from './probe.js';
import { fetchUsage, saturation } from './usage.js';
import { costs } from './cost.js';
import { forecast, appendHist } from './forecast.js';
import { listExpiry, saveExpiry, deleteExpiry, seedExpiry, notifyExpiry } from './expiry.js';
import { saveReport, reports, states, trimLog, getKv, putKv, ensureSchema, transitions } from './store.js';
import { parseErrorQuery, errorDetail } from './errors.js';

const services = (env) => String(env.SERVICES || 'flights,wx').split(',').map((s) => s.trim()).filter(Boolean);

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

async function handleApi(req, env, trace) {
  const url = new URL(req.url);
  const path = url.pathname;
  const user = await userFor(req, env);
  // «Logg inn» går hit. Access logger inn, og Workeren sender tilbake til den avanserte delen. Bare faste adresser.
  if (req.method === 'GET' && path === '/api/login') {
    return new Response(null, { status: 302, headers: { Location: user ? '/#/avansert' : '/?ingen-tilgang#/avansert', 'Cache-Control': 'no-store' } });
  }
  // Bare eieren. userFor gir bare eieren i dag, men sjekken står her også, så en ny tilgangsliste ikke åpner Avansert.
  if (!user?.owner) return json({ error: 'Ingen tilgang' }, 403);
  // Det som utløper: eieren endrer lista i Avansert. Bare fra siden selv (Origin), så en annen side ikke kan sende
  // skjemaet med innloggingen til eieren.
  const ex = /^\/api\/v1\/expiry(?:\/([a-z0-9-]{1,60}|test))?$/.exec(path);
  if (ex && req.method !== 'GET') {
    if (req.headers.get('Origin') !== url.origin) return json({ error: 'Ikke tillatt' }, 403);
    if (req.method === 'POST' && ex[1] === 'test') return json(await notifyExpiry(env, { test: true }));
    if (req.method === 'POST' && !ex[1]) {
      let body = null;
      try { body = JSON.parse((await req.text()).slice(0, 4000)); } catch { return json({ error: 'Ugyldig JSON' }, 400); }
      const out = await saveExpiry(env.STATUS_DB, body);
      if (out.error) return json(out, 400);
      log('hofstadnet.expiry.saved', {});
      return json(out);
    }
    if (req.method === 'DELETE' && ex[1] && ex[1] !== 'test') return json(await deleteExpiry(env.STATUS_DB, ex[1]));
    return json({ error: 'Ikke tillatt' }, 405);
  }
  if (req.method !== 'GET') return json({ error: 'Ikke tillatt' }, 405);
  if (path === '/api/me') return json({ owner: user.owner });
  // Slå opp en feilkode fra en av sidene i loggene til alle tjenestene
  const m = /^\/api\/v1\/trace\/([0-9a-f]{8,32})$/.exec(path);
  if (m && validId(m[1])) {
    try { return json(await lookupTrace(env, m[1])); } catch (e) { logError('hofstadnet.trace.lookup', e, traceFields(trace)); return json({ error: 'Fikk ikke søkt i loggene', trace_id: trace.trace_id, code: shortId(trace.trace_id) }, 502); }
  }
  if (path === '/api/v1/services') {
    const [list, probes, usage, expiry, changes] = await Promise.all([reports(env.STATUS_DB, services(env)), probeSeries(env.STATUS_DB),
      getKv(env.STATUS_DB, 'usage'), listExpiry(env.STATUS_DB), transitions(env.STATUS_DB, services(env))]);
    return json({
      generated: new Date().toISOString(), services: list, probes, transitions: changes,
      usage: env.CF_ANALYTICS_TOKEN ? saturation(usage?.value) : null, usage_missing: !env.CF_ANALYTICS_TOKEN,
      cost: env.CF_ANALYTICS_TOKEN ? costs(usage?.value, { budget: Number(env.BUDGET_USD) }) : null,
      expiry: { items: expiry, mail: !!(env.EMAIL && env.ALERT_FROM && (env.ALERT_TO || env.OWNER_EMAIL)) },
    });
  }
  // Detaljene om en feil i Logg (src/errors.js): ?service=wx&action=api.v1/stations eller job.<id>
  if (path === '/api/v1/errors') {
    const q = parseErrorQuery(url.searchParams);
    if (q.error || !services(env).includes(q.service)) return json({ error: q.error || 'Ukjent tjeneste' }, 400);
    const [list] = await Promise.all([reports(env.STATUS_DB, [q.service])]);
    try { return json(await errorDetail(env, q, list[0]?.report)); } catch (e) { logError('hofstadnet.errors.lookup', e, traceFields(trace)); return json({ error: 'Fikk ikke søkt i loggene', code: shortId(trace.trace_id) }, 502); }
  }
  // Vekstprognosen for kostnaden. extra: egen vekst i prosent per år (for eksempel flere stasjoner eller brukere).
  if (path === '/api/v1/forecast') {
    const extra = Number(url.searchParams.get('extra') || 0);
    if (!Number.isFinite(extra) || extra < -90 || extra > 1000) return json({ error: 'extra er prosent per år, fra -90 til 1000' }, 400);
    const [list, usage, hist] = await Promise.all([reports(env.STATUS_DB, services(env)), getKv(env.STATUS_DB, 'usage'), getKv(env.STATUS_DB, 'd1_hist')]);
    return json(forecast(usage?.value, { reports: list, hist: hist?.value || {}, extra: extra / 100 }) || { error: 'Mangler tall for bruken' }, usage?.value ? 200 : 503);
  }
  if (path === '/api/v1/metrics' || path === '/api/v1/series') {
    const now = Date.now();
    const [list, usage] = await Promise.all([reports(env.STATUS_DB, services(env), now), getKv(env.STATUS_DB, 'usage')]);
    const all = collect(await loadInputs(env.STATUS_DB, list, usage?.value || null, now));
    if (path === '/api/v1/metrics') return json({ generated: new Date(now).toISOString(), metrics: catalog(all) });
    const q = parseQuery(url.searchParams, now);
    if (q.error) return json({ error: q.error }, 400);
    return json(series(all, q));
  }
  return json({ error: 'Ikke funnet' }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const trace = traceFrom(req.headers.get('traceparent'));
    try {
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
          const u = await fetchUsage(env);
          if (u) {
            await putKv(env.STATUS_DB, 'usage', u);
            // Størrelsen på hver database, én gang i døgnet, til vekstprognosen (src/forecast.js)
            const hist = await getKv(env.STATUS_DB, 'd1_hist');
            if (!hist?.value?.[new Date().toISOString().slice(0, 10)]) await putKv(env.STATUS_DB, 'd1_hist', appendHist(hist?.value, u));
            // Varsel i loggen når anslaget for måneden passerer budsjettet (BUDGET_USD). Avansert viser det også.
            const c = costs(u, { budget: Number(env.BUDGET_USD) });
            if (c?.budget.over) log('hofstadnet.cost.budget', { 'hofstadnet.cost.projected': c.projected, 'hofstadnet.cost.budget': c.budget.amount }, 'WARN');
          }
        } catch (e) { logError('hofstadnet.usage.fetch', e, { withMessage: true }); }
        // Lista over det som utløper hentes fra operations bare første gang (src/expiry.js)
        try { await seedExpiry(env.STATUS_DB); } catch (e) { logError('hofstadnet.expiry.seed', e); }
      }
      if (hour === 3 && minute < 5) { await trimLog(env.STATUS_DB); await trimProbes(env.STATUS_DB); }
      // Varsel på e-post om det som snart utløper, kl. 07 UTC
      if (hour === 7 && minute < 5) {
        try { const out = await notifyExpiry(env); log('hofstadnet.expiry.notify', { 'hofstadnet.expiry.sent': out.sent ?? 0, 'hofstadnet.expiry.skipped': out.skipped || null }); }
        catch (e) { logError('hofstadnet.expiry.notify', e); }
      }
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
