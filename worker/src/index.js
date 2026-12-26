// Den felles statussiden for hofstad.net.
//
// - fetch: den åpne oversikten (/status.json og public/) og den innloggede delen under /api/ bak Access.
// - scheduled: hvert 5. minutt sjekker Workeren de åpne adressene selv (src/probe.js), henter resultatene fra
//   Upptime hvert 10. minutt (src/upptime.js) og rydder loggene en gang i døgnet.
// - StatusIngest: RPC for wx og flights over service binding. De sender en rapport (src/contract.js) med noen
//   minutters mellomrom. Ingen offentlig adresse og ingen token for innsending.
// Logger har bare tjeneste og status, aldri adresser, IP, nettleserinfo eller innholdet i forespørselen.

import { WorkerEntrypoint } from 'cloudflare:workers';
import { userFor } from './access.js';
import { cleanSnapshot, ContractError } from './contract.js';
import { fetchUpptime } from './upptime.js';
import { openSummary } from './open.js';
import { runProbes, trimProbes, probeSeries } from './probe.js';
import { fetchUsage, saturation } from './usage.js';
import { fetchExpiry } from './expiry.js';
import { saveReport, reports, states, trimLog, getKv, putKv, ensureSchema } from './store.js';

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

async function handleApi(req, env) {
  const path = new URL(req.url).pathname;
  const user = await userFor(req, env);
  // «Logg inn» går hit. Access logger inn, og Workeren sender tilbake til den avanserte delen. Bare faste adresser.
  if (req.method === 'GET' && path === '/api/login') {
    return new Response(null, { status: 302, headers: { Location: user ? '/#/avansert' : '/?ingen-tilgang#/avansert', 'Cache-Control': 'no-store' } });
  }
  // Bare eieren. userFor gir bare eieren i dag, men sjekken står her også, så en ny tilgangsliste ikke åpner Avansert.
  if (!user?.owner) return json({ error: 'Ingen tilgang' }, 403);
  if (req.method !== 'GET') return json({ error: 'Ikke tillatt' }, 405);
  if (path === '/api/me') return json({ owner: user.owner });
  if (path === '/api/v1/services') {
    const [list, probes, usage, expiry] = await Promise.all([reports(env.STATUS_DB, services(env)), probeSeries(env.STATUS_DB),
      getKv(env.STATUS_DB, 'usage'), getKv(env.STATUS_DB, 'expiry')]);
    return json({
      generated: new Date().toISOString(), services: list, probes,
      usage: env.CF_ANALYTICS_TOKEN ? saturation(usage?.value) : null, usage_missing: !env.CF_ANALYTICS_TOKEN,
      expiry: expiry?.value ? { at: new Date(expiry.value.at).toISOString(), items: expiry.value.items } : null,
    });
  }
  return json({ error: 'Ikke funnet' }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(req, env);
      if (url.pathname === '/status.json' && (req.method === 'GET' || req.method === 'HEAD')) {
        return new Response(req.method === 'HEAD' ? null : await openStatus(env), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=30', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' },
        });
      }
      return env.ASSETS.fetch(req);
    } catch (e) {
      console.log(JSON.stringify({ msg: 'feil', path: url.pathname.startsWith('/api/') ? 'api' : 'side', error: e?.name || 'Error' }));
      return json({ error: 'Noe gikk galt' }, 500);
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
        console.log(JSON.stringify({ msg: 'sjekk', ok: down.length === 0, feil: down }));
        openCache = { at: 0, body: null };
      } catch (e) {
        console.log(JSON.stringify({ msg: 'sjekk', ok: false, error: e?.name || 'Error' }));
      }
      // Upptime endrer seg sjelden, så det hentes hvert 10. minutt
      if (minute % 10 < 5) { try {
        const old = await getKv(env.STATUS_DB, 'upptime');
        const fresh = await fetchUpptime(env.UPPTIME_REPO || 'hofstadnet/status');
        // Feilet oppslaget av hendelsene, beholdes de fra forrige gang
        if (fresh.incidents == null) fresh.incidents = old?.value?.incidents || [];
        if (fresh.last_run == null) fresh.last_run = old?.value?.last_run || null;
        await putKv(env.STATUS_DB, 'upptime', fresh);
        console.log(JSON.stringify({ msg: 'upptime', ok: true }));
      } catch (e) {
        console.log(JSON.stringify({ msg: 'upptime', ok: false, error: e?.name || 'Error' }));
      } }
      // Bruken hos Cloudflare og det som utløper endrer seg sakte: én gang i timen, én skriving hver
      if (minute < 5) {
        try {
          const u = await fetchUsage(env);
          if (u) await putKv(env.STATUS_DB, 'usage', u);
        } catch (e) { console.log(JSON.stringify({ msg: 'bruk', ok: false, error: String(e?.message || e?.name).slice(0, 160) })); }
        try { await putKv(env.STATUS_DB, 'expiry', await fetchExpiry()); } catch (e) { console.log(JSON.stringify({ msg: 'utløp', ok: false, error: e?.name || 'Error' })); }
      }
      if (hour === 3 && minute < 5) { await trimLog(env.STATUS_DB); await trimProbes(env.STATUS_DB); }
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
      console.log(JSON.stringify({ msg: 'rapport', ok: false, service: typeof snapshot?.service === 'string' ? snapshot.service.slice(0, 16) : null, error }));
      return { ok: false, error };
    }
  }
}
