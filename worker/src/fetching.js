// Henter nå (Avansert › Jobber): alt som henter data i tjenestene, samlet. To slag:
// - Engangshentinger som pågår (detail.backfill): hvor langt de er kommet, farten og når de ventes ferdige. Farten er
//   tjenestens egen eller målt av Status (bf_pace, se backfills i src/forecast.js). Uten målt fart vises ingen ferdigtid.
// - Faste hentinger (detail.jobs med fetch: true): når de sist gikk, tilstanden og hvor ofte.
// Skrivingen i D1 per tjeneste er siste hele døgn fra bruken (usage.d1, databasene fordelt med serviceOf), delt på det
// planen har med per døgn. Bare tall som finnes: mangler de, er feltet null.
import { backfills } from './forecast.js';
import { serviceOf } from './cost.js';
import { PLAN } from './usage.js';

const DAY = 864e5;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const round = (v, d = 1) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

/** Det planen har med av skrevne rader per døgn (grensen per måned delt på dagene i måneden nå). */
export function writesPerDay(now = Date.now()) {
  const d = new Date(now), days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return PLAN.d1_rows_written.limit / days;
}

/** Skrevne rader i D1 siste hele døgn (UTC) per tjeneste, og andelen av det planen har med per døgn. */
export function writesByService(usage, now = Date.now()) {
  const day = dayOf(now - DAY), per = writesPerDay(now), out = {};
  for (const [name, d] of Object.entries(usage?.d1 || {})) {
    const n = d?.written?.[day];
    if (!Number.isFinite(n)) continue;
    const s = serviceOf(name);
    out[s] = { day, rows: (out[s]?.rows || 0) + n };
  }
  for (const v of Object.values(out)) v.share = round(v.rows / per, 3);
  return out;
}

/**
 * Alt som henter nå. reports: [{ service, report }] som i reports(), usage: bruken fra Cloudflare (eller null), pace:
 * farten målt av Status (bf_pace).
 */
export function fetching(reports = [], usage = null, pace = {}, now = Date.now()) {
  const jobsOf = (service) => reports.find((r) => r.service === service)?.report?.detail?.jobs || [];
  const rawOf = (service, id) => (reports.find((r) => r.service === service)?.report?.detail?.backfill || []).find((b) => b.id === id);
  const per = writesPerDay(now), linked = new Set();
  const once = backfills(reports, now, pace).map((b) => {
    const raw = rawOf(b.service, b.id), jobId = raw?.job ?? null, j = jobId ? jobsOf(b.service).find((x) => x.id === jobId) : null;
    if (jobId) linked.add(`${b.service}:${jobId}`);
    const measured = b.pace === 'reported' || b.pace === 'measured';
    const rows = b.rows_per_day > 0 ? Math.round(b.rows_per_day) : null;
    return {
      service: b.service, id: b.id, label: b.label, done: b.done, total: b.total, left: b.left,
      share: b.total ? round(b.done / b.total, 3) : 1,
      per_day: b.per_day == null ? null : round(b.per_day), pace: b.pace,
      // Ferdigtid bare når farten er målt og større enn null
      eta: b.left > 0 && measured && b.per_day > 0 ? b.eta : null, days: b.left > 0 && measured && b.per_day > 0 ? round(b.days) : null,
      // Farten 0 (meldt eller målt) blir null i backfills, så den leses her: ingenting ble ferdig siste døgn
      stalled: b.left > 0 && !(b.per_day > 0) && (raw?.per_day === 0 || pace?.[`${b.service}:${b.id}`]?.per_day === 0),
      rows_per_day: rows, rows_share: rows == null ? null : round(rows / per, 3),
      job: j ? { id: j.id, state: j.state, last_at: j.last_at ?? null, every_h: j.every_h ?? null } : null,
    };
  }).sort((a, b) => (a.left === 0) - (b.left === 0) || b.left - a.left);
  const fixed = [];
  for (const r of reports) {
    for (const j of r.report?.detail?.jobs || []) {
      if (j.fetch !== true || linked.has(`${r.service}:${j.id}`)) continue;
      fixed.push({ service: r.service, id: j.id, label: j.label || j.id, state: j.state, last_at: j.last_at ?? null, ok_at: j.ok_at ?? null,
        every_h: j.every_h ?? null, n: j.n ?? null, error: j.error ?? null });
    }
  }
  return { generated: new Date(now).toISOString(), once, fixed, writes: usage ? writesByService(usage, now) : null, writes_per_day: Math.round(per) };
}
