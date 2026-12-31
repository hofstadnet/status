// Sikkerhetskopien av D1 i Status (bøtta status-backup, binding BACKUP): hver natt skrives tabellene til R2, én del per
// bolk rader, som NDJSON i gzip (én rad per linje), under backup/<dag>/<tabell>/<nnnn>.ndjson.gz, og til slutt
// backup/<dag>/manifest.json med skjemaet, antall rader og SHA-256 for hver del. Manifestet skrives sist, så en kopi
// uten manifest er ikke hel. Kopier eldre enn KEEP_DAYS slettes. Jobben i hofstadnet/operations (offsite.json, kind
// «complete») kopierer de hele kopiene kryptert ut av Cloudflare. Gjenoppretting: scripts/restore.mjs.
//
// Tabellene står i TABLES med hvor ofte de tas: «daily» hver natt, «weekly» bare når forrige kopi av tabellen er
// WEEK_DAYS gammel eller mer (store tabeller som kan hentes på nytt). Tilstanden står i app_kv under STATE_KEY.

import { getKv, putKv } from './store.js';

export const KEEP_DAYS = 35;
export const WEEK_DAYS = 7;
const DAY = 864e5;
const PAGE = 500; // rader per spørring
const PART_BYTES = 8 * 1024 * 1024; // en del avsluttes når den har så mye tekst (før gzip)

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256 = async (buf) => hex(await crypto.subtle.digest('SHA-256', buf));
export const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

async function gzip(text) {
  const cs = new CompressionStream('gzip');
  const w = cs.writable.getWriter();
  const out = new Response(cs.readable).arrayBuffer();
  await w.write(new TextEncoder().encode(text));
  await w.close();
  return out;
}

/** Skriver én tabell i deler, side for side etter rowid, så hele tabellen aldri ligger i minnet. */
async function dumpTable(db, bucket, base, table) {
  const parts = [];
  let after = 0, lines = [], size = 0, rows = 0;
  const flush = async () => {
    if (!lines.length) return;
    const key = `${base}${table}/${String(parts.length).padStart(4, '0')}.ndjson.gz`;
    const body = await gzip(lines.join('\n') + '\n');
    await bucket.put(key, body, { httpMetadata: { contentType: 'application/gzip' } });
    parts.push({ key, table, rows: lines.length, bytes: body.byteLength, sha256: await sha256(body) });
    lines = []; size = 0;
  };
  for (;;) {
    const { results } = await db.prepare(`SELECT rowid AS _rowid, * FROM ${table} WHERE rowid > ?1 ORDER BY rowid LIMIT ?2`).bind(after, PAGE).all();
    for (const r of results) {
      after = r._rowid;
      delete r._rowid;
      const line = JSON.stringify(r);
      lines.push(line); size += line.length; rows++;
      if (size >= PART_BYTES) await flush();
    }
    if (results.length < PAGE) break;
  }
  await flush();
  return { parts, rows };
}

/**
 * Lager dagens kopi hvis den ikke finnes. tables: [{ name, every: 'daily'|'weekly' }]. state: { get(), set(v) } for
 * tilstanden (når hver tabell sist ble tatt). Gir { ok, date, tables } eller { skipped }.
 */
export async function backup({ db, bucket, tables, state, now = Date.now(), keepDays = KEEP_DAYS }) {
  if (!bucket) return { skipped: 'ingen bøtte' };
  const date = dayOf(now);
  const st = (await state.get()) || {};
  if (st.date === date && st.ok) return { skipped: 'tatt i dag', date };
  const base = `backup/${date}/`;
  try {
    if (!(await bucket.head(base + 'manifest.json'))) {
      const last = st.last || {};
      const pick = tables.filter((t) => t.every !== 'weekly' || !last[t.name] || now - Date.parse(last[t.name]) >= WEEK_DAYS * DAY - DAY / 2);
      const names = pick.map((t) => t.name);
      const { results: schemaRows } = await db.prepare(`SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index') AND tbl_name IN (${names.map(() => '?').join(', ')}) AND sql IS NOT NULL ORDER BY type DESC, name`).bind(...names).all();
      const schema = Object.fromEntries(schemaRows.filter((r) => names.includes(r.name)).map((r) => [r.name, r.sql]));
      const indexes = schemaRows.filter((r) => !names.includes(r.name)).map((r) => r.sql);
      const parts = [], rows = {};
      for (const t of names) {
        if (!schema[t]) continue; // tabellen finnes ikke ennå
        const d = await dumpTable(db, bucket, base, t);
        parts.push(...d.parts);
        rows[t] = d.rows;
      }
      const taken = Object.keys(rows);
      await bucket.put(base + 'manifest.json', JSON.stringify({ date, at: new Date(now).toISOString(), tables: taken, rows, schema, indexes, parts }),
        { httpMetadata: { contentType: 'application/json' } });
      for (const t of taken) last[t] = date;
      st.last = last;
    }
    await prune(bucket, now, keepDays, st.last);
    Object.assign(st, { date, at: now, ok: true });
    delete st.error;
    await state.set(st);
    return { ok: true, date, tables: st.last };
  } catch (e) {
    Object.assign(st, { date, at: now, ok: false, error: String(e?.name || 'Error') });
    await state.set(st).catch(() => {});
    throw e;
  }
}

/** Sletter kopier eldre enn keepDays, men aldri den nyeste kopien av en ukentlig tabell (last[tabell]). */
export async function prune(bucket, now, keepDays = KEEP_DAYS, last = {}) {
  const oldest = dayOf(now - keepDays * DAY);
  const keepDaysOf = new Set(Object.values(last || {}));
  let cursor;
  do {
    const page = await bucket.list({ prefix: 'backup/', cursor });
    const old = page.objects.map((o) => o.key).filter((k) => { const d = k.split('/')[1] || ''; return d < oldest && !keepDaysOf.has(d); });
    if (old.length) await bucket.delete(old);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

// Lista over det som utløper (expiry), oppsettet og tilstanden i app_kv (fornyeren, jobbene, bruken), rapportene og
// sjekkene. Alt er lite, så alt tas hver natt. Tabeller som ikke finnes, hoppes over.
export const TABLES = ['expiry', 'app_kv', 'reports', 'report_log', 'probe_hour', 'probe_day', 'konto_token_calls'].map((name) => ({ name, every: 'daily' }));
const STATE_KEY = 'backup';

/** Kjøres hvert 5. minutt; tar kopien én gang i døgnet, fra kl. 02 UTC (før kopien utenfor Cloudflare kl. 04:17). */
export async function runBackup(env, now = Date.now()) {
  if (!env.BACKUP) return { skipped: 'ingen bøtte' };
  if (new Date(now).getUTCHours() < 2) return { skipped: 'for tidlig' };
  const db = env.STATUS_DB;
  return backup({ db, bucket: env.BACKUP, tables: TABLES, now,
    state: { get: async () => (await getKv(db, STATE_KEY))?.value || null, set: (v) => putKv(db, STATE_KEY, v, now) } });
}
