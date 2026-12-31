#!/usr/bin/env node
// Gjenoppretting fra en sikkerhetskopi (src/backup.js). Leser en mappe med manifest.json og delene
// (<tabell>/<nnnn>.ndjson.gz), hentet fra R2 eller fra kopien utenfor Cloudflare, kontrollerer hver del mot manifestet
// (størrelse, SHA-256 og antall rader), og skriver SQL som lager tabellene og legger radene inn igjen. Skriver aldri
// innholdet til skjermen, bare antall.
//
//   node scripts/restore.mjs <mappe> restore.sql [--uten <tabell>,<tabell>]
//   npx wrangler d1 execute <database> --remote --file restore.sql
//
// SQL-en tømmer tabellene som er med i kopien først, så kjør den bare når databasen skal settes tilbake til kopien.
// Prøv alltid på en testdatabase først (docs/restore-drill.md i hofstadnet/operations).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const NAME = /^[a-z_][a-z0-9_]*$/;
const lit = (v) => (v == null ? 'NULL' : typeof v === 'number' ? (Number.isFinite(v) ? String(v) : 'NULL') : `'${String(v).replace(/'/g, "''")}'`);

/** Gir { sql, rows } eller kaster med en kort grunn. read(key) gir bytene til en del (nøkkelen fra manifestet). */
export function buildRestore(manifest, read, { skip = [] } = {}) {
  const man = typeof manifest === 'string' ? JSON.parse(manifest) : manifest;
  if (!Array.isArray(man?.parts) || !Array.isArray(man?.tables)) throw new Error('manifestet har ingen deler');
  const tables = man.tables.filter((t) => !skip.includes(t));
  for (const t of tables) {
    if (!NAME.test(t)) throw new Error(`ugyldig tabellnavn ${t}`);
    if (!man.schema?.[t]) throw new Error(`skjemaet for ${t} mangler i manifestet`);
  }
  const out = [];
  for (const t of tables) out.push(man.schema[t].replace(/^CREATE TABLE (?!IF NOT EXISTS)/i, 'CREATE TABLE IF NOT EXISTS ') + ';');
  for (const i of man.indexes || []) if (tables.some((t) => new RegExp(`\\bON "?${t}"? ?\\(`, 'i').test(i))) out.push(i.replace(/^CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/i, 'CREATE $1INDEX IF NOT EXISTS ') + ';');
  const rows = {};
  for (const t of tables) {
    out.push(`DELETE FROM ${t};`);
    rows[t] = 0;
    for (const p of man.parts.filter((x) => x.table === t)) {
      const buf = read(p.key);
      if (buf == null) throw new Error(`delen ${p.key} mangler`);
      if (Number.isInteger(p.bytes) && buf.length !== p.bytes) throw new Error(`delen ${p.key} har feil størrelse`);
      if (createHash('sha256').update(buf).digest('hex') !== p.sha256) throw new Error(`delen ${p.key} stemmer ikke med manifestet`);
      const lines = gunzipSync(buf).toString('utf8').split('\n').filter(Boolean);
      if (lines.length !== p.rows) throw new Error(`delen ${p.key} har feil antall rader`);
      for (const l of lines) {
        const r = JSON.parse(l);
        const cols = Object.keys(r);
        if (!cols.every((c) => NAME.test(c))) throw new Error(`ugyldig kolonne i ${t}`);
        out.push(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map((c) => lit(r[c])).join(', ')});`);
      }
      rows[t] += lines.length;
    }
    if (man.rows && rows[t] !== man.rows[t]) throw new Error(`${t} har ${rows[t]} rader, manifestet sier ${man.rows[t]}`);
  }
  return { sql: out.join('\n') + '\n', rows };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--uten');
  const skip = i >= 0 ? String(args.splice(i, 2)[1] || '').split(',').filter(Boolean) : [];
  const [dir, target] = args.filter((a) => !a.startsWith('--'));
  if (!dir || !target) { console.error('Bruk: node scripts/restore.mjs <mappe> restore.sql [--uten <tabell>,<tabell>]'); process.exit(1); }
  try {
    const manifest = readFileSync(join(dir, 'manifest.json'), 'utf8');
    // Nøklene i manifestet er backup/<dag>/<tabell>/<nnnn>.ndjson.gz; i mappa ligger de som <tabell>/<nnnn>.ndjson.gz
    const read = (key) => { const p = join(dir, key.split('/').slice(2).join('/')); return existsSync(p) ? readFileSync(p) : null; };
    const { sql, rows } = buildRestore(manifest, read, { skip });
    writeFileSync(target, sql);
    console.log('Klar:', Object.entries(rows).map(([t, n]) => `${t} ${n}`).join(', '));
  } catch (e) { console.error('Stopper:', e.message); process.exit(1); }
}
