// Lagringen i D1 (STATUS_DB). Tabellene lages første gang Workeren trenger dem, og nye kolonner legges til med
// addColumn, som i wx og flights.
//
// - reports: siste rapport per tjeneste (renset av src/contract.js) og når den kom.
// - report_log: tilstanden ved hver rapport i 30 dager, til oppetiden i den innloggede delen.
// - probe_hour, probe_day: Workerens egne sjekker per time (8 dager) og per døgn (400 dager), src/probe.js.
// - api_tokens: tokenene til API-et og MCP, bare SHA-256 av tokenet (src/tokenapi.js).
// - app_kv: det åpne sammendraget fra Upptime (src/upptime.js) og fra de egne sjekkene (probe_state, probes).

import { shownState, silentAfter, REPORT_EVERY_MS } from './contract.js';
import { reasons, reasonText } from './reason.js';

export const LOG_DAYS = 30;
// Bare at sjekken er ferdig, holdes i isolatet. Et delt løfte kan henge eller feile og stoppe alle kall til neste
// publisering; nå prøver neste kall på nytt. To kall kan da sjekke samtidig, så addColumn tåler at kolonnen alt finnes.
const done = new WeakSet();

async function addColumn(db, table, column, type) {
  const { results } = await db.prepare(`PRAGMA table_info(${table})`).all();
  if (results.some((c) => c.name === column)) return;
  try { await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run(); } catch (e) { if (!/duplicate column/i.test(String(e?.message))) throw e; }
}

export async function ensureSchema(db) {
  if (done.has(db)) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS reports (service TEXT PRIMARY KEY, received INTEGER NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS report_log (service TEXT NOT NULL, received INTEGER NOT NULL, state TEXT NOT NULL, PRIMARY KEY (service, received))'),
    db.prepare('CREATE TABLE IF NOT EXISTS probe_hour (slug TEXT NOT NULL, t INTEGER NOT NULL, n INTEGER NOT NULL, ok INTEGER NOT NULL, ms_sum INTEGER NOT NULL, ms_n INTEGER NOT NULL, PRIMARY KEY (slug, t))'),
    db.prepare('CREATE TABLE IF NOT EXISTS probe_day (slug TEXT NOT NULL, t INTEGER NOT NULL, n INTEGER NOT NULL, ok INTEGER NOT NULL, ms_sum INTEGER NOT NULL, ms_n INTEGER NOT NULL, PRIMARY KEY (slug, t))'),
    db.prepare('CREATE TABLE IF NOT EXISTS app_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL)'),
    // Tokenene til API-et og MCP (src/tokenapi.js). Samme kolonner som i Været og Flylogg, så de kan samles senere.
    db.prepare('CREATE TABLE IF NOT EXISTS api_tokens (id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT, hash TEXT NOT NULL UNIQUE, hint TEXT, scope TEXT NOT NULL DEFAULT \'read\', created_at INTEGER, expires_at INTEGER, last_used INTEGER, calls INTEGER, calls_day TEXT)'),
    // Dagskvoten for tokenene fra den felles kontoen (hn_…, src/tokenapi.js). id er tokenets id hos Konto, ikke tokenet.
    db.prepare('CREATE TABLE IF NOT EXISTS konto_token_calls (id TEXT PRIMARY KEY, day TEXT NOT NULL, calls INTEGER NOT NULL)'),
    // Det som utløper (src/expiry.js). Fasit for lista.
    db.prepare('CREATE TABLE IF NOT EXISTS expiry (id TEXT PRIMARY KEY, name TEXT NOT NULL, used_by TEXT, renew TEXT, expires TEXT, notify_days INTEGER NOT NULL DEFAULT 45, note TEXT, updated INTEGER NOT NULL, notified INTEGER)'),
  ]);
  await addColumn(db, 'reports', 'version', 'TEXT');
  // Hvorfor tilstanden ikke var i orden (src/reason.js), til overgangene i Logg
  await addColumn(db, 'report_log', 'reason', 'TEXT');
  // Hvordan hvert punkt i expiry fornyes: lenken dit det lages, kommandoen, jobben etterpå og sjekken (src/expiry.js)
  for (const c of ['renew_url', 'command', 'job_url', 'verify']) await addColumn(db, 'expiry', c, 'TEXT');
  done.add(db);
}

export async function saveReport(db, snap, now = Date.now()) {
  await ensureSchema(db);
  await db.batch([
    db.prepare('INSERT INTO reports (service, received, state, body, version) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (service) DO UPDATE SET received = ?2, state = ?3, body = ?4, version = ?5')
      .bind(snap.service, now, snap.state, JSON.stringify(snap), snap.version),
    db.prepare('INSERT OR REPLACE INTO report_log (service, received, state, reason) VALUES (?1, ?2, ?3, ?4)').bind(snap.service, now, snap.state, snap.state === 'ok' ? null : reasonText(snap) || null),
  ]);
}

/** Andel av tiden de siste timene der tjenesten meldte «ok», regnet fra loggen. Stille perioder teller som feil.
 * holdMs er hvor lenge en rapport gjelder (silentAfter i contract.js). */
export function okShare(rows, from, to, holdMs = 15 * 60 * 1000) {
  if (to <= from) return null;
  let okMs = 0;
  const sorted = rows.filter((r) => r.received < to).sort((a, b) => a.received - b.received);
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    const start = Math.max(r.received, from);
    // Hver rapport gjelder til neste, men høyst til den blir stille
    const end = Math.min(sorted[i + 1]?.received ?? to, r.received + holdMs, to);
    if (end > start && r.state === 'ok') okMs += end - start;
  }
  return Math.round((okMs / (to - from)) * 1e4) / 1e4;
}

/** Alle rapportene, med tilstanden som vises (stille når den er for gammel). */
/** Når den nåværende tilstanden begynte: første rapport etter siste rapport med en annen tilstand (innen loggen). */
export function stateSince(log, state) {
  if (!state) return null;
  const l = [...log].sort((a, b) => a.received - b.received);
  let since = null;
  for (const x of l) { if (x.state !== state) since = null; else if (since == null) since = x.received; }
  return since == null ? null : new Date(since).toISOString();
}

/** Overgangene mellom tilstander de siste dagene, med årsaken lagret ved rapporten. Til Logg i Avansert. */
export async function transitions(db, services, now = Date.now(), days = 30) {
  await ensureSchema(db);
  const { results } = await db.prepare('SELECT service, received, state, reason FROM report_log WHERE received >= ?1 ORDER BY service, received').bind(now - days * 864e5).all();
  const out = [];
  const prev = {};
  for (const x of results) {
    if (!services.includes(x.service)) continue;
    const p = prev[x.service];
    if (p && p.state !== x.state) out.push({ service: x.service, at: new Date(x.received).toISOString(), from: p.state, to: x.state, reason: x.state === 'ok' ? p.reason || null : x.reason || null });
    prev[x.service] = x;
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 200);
}

export async function reports(db, services, now = Date.now()) {
  await ensureSchema(db);
  const { results } = await db.prepare('SELECT service, received, state, body FROM reports').all();
  const since = now - 7 * 86400 * 1000;
  const { results: log } = await db.prepare('SELECT service, received, state FROM report_log WHERE received >= ?1').bind(since - 2 * 3600 * 1000).all();
  return services.map((service) => {
    const r = results.find((x) => x.service === service);
    const mine = log.filter((x) => x.service === service);
    let body = null;
    try { body = r ? JSON.parse(r.body) : null; } catch { body = null; }
    const hold = silentAfter(service);
    return {
      service,
      shown: shownState(r?.received, r?.state, now, service),
      every_ms: REPORT_EVERY_MS[service] || 5 * 60 * 1000,
      received: r ? new Date(r.received).toISOString() : null,
      report: body,
      ok_share: { day: okShare(mine, now - 86400 * 1000, now, hold), week: okShare(mine, since, now, hold) },
      reasons: body && body.state !== 'ok' ? reasons(body) : [],
      state_since: stateSince(mine, r?.state),
    };
  });
}

/** Bare tilstanden per tjeneste, til den åpne delen. */
export async function states(db, services, now = Date.now()) {
  await ensureSchema(db);
  const { results } = await db.prepare('SELECT service, received, state FROM reports').all();
  return Object.fromEntries(services.map((s) => {
    const r = results.find((x) => x.service === s);
    return [s, shownState(r?.received, r?.state, now, s)];
  }));
}

export async function trimLog(db, now = Date.now()) {
  await ensureSchema(db);
  await db.prepare('DELETE FROM report_log WHERE received < ?1').bind(now - LOG_DAYS * 86400 * 1000).run();
}

export async function getKv(db, key) {
  await ensureSchema(db);
  const r = await db.prepare('SELECT value, at FROM app_kv WHERE key = ?1').bind(key).first();
  if (!r) return null;
  try { return { value: JSON.parse(r.value), at: r.at }; } catch { return null; }
}

export async function putKv(db, key, value, now = Date.now()) {
  await ensureSchema(db);
  await db.prepare('INSERT INTO app_kv (key, value, at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO UPDATE SET value = ?2, at = ?3')
    .bind(key, JSON.stringify(value), now).run();
}
