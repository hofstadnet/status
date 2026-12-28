// Leser arkitekturen av koden i repoene: Workers, bindinger, databaser, bøtter, cron, tabeller, faste jobber og kopien
// utenfor Cloudflare. Brukes både av Workeren hver natt (src/arkitektur-fetch.js, fra GitHub) og av
// scripts/arkitektur.mjs (fra repoene på disk, til reserven i src/arkitektur-data.js).
//
// Bare navn fra koden tas med: aldri verdier, adresser til kilder, id-er, hemmeligheter eller data. Variabler tas bare
// med når de heter *_URL og peker til en adresse under hofstad.net.

// Workerne og hvor koden deres ligger. Nye Workers føres opp her (testen sjekker at hver har tekst i src/arkitektur.js).
export const WORKERS = [
  { repo: 'app', dir: '', src: ['src/'] },
  { repo: 'hofstadnet-web', dir: '', src: [] },
  { repo: 'flights', dir: '', src: ['src/'] },
  { repo: 'wx', dir: '', src: ['src/'] },
  { repo: 'wx', dir: 'fc/', src: ['fc/src/'] },
  { repo: 'status', dir: 'worker/', src: ['worker/src/'] },
  { repo: 'account', dir: '', src: ['src/'] },
  { repo: 'airspace', dir: '', src: ['src/'] },
  { repo: 'token-rotator', dir: '', src: ['src/'] },
];
// Arbeidsflyter med fast tid som er en del av driften, og hvor kopien utenfor Cloudflare er satt opp
export const WORKFLOW_REPOS = ['operations'];
export const OFFSITE = { repo: 'operations', path: 'offsite.json' };
export const REPOS = [...new Set([...WORKERS.map((w) => w.repo), ...WORKFLOW_REPOS, OFFSITE.repo])];

/** Filene som trengs fra et repo (resten av repoet leses ikke) */
export function wanted(repo, path) {
  if (repo === OFFSITE.repo && path === OFFSITE.path) return true;
  if (WORKFLOW_REPOS.includes(repo) && /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) return true;
  return WORKERS.some((w) => w.repo === repo && (path === `${w.dir}wrangler.jsonc` || w.src.some((s) => path.startsWith(s) && /\.m?js$/.test(path))));
}

// JSONC: fjern kommentarer (ikke inne i strenger) og komma foran } og ]
export function parseJsonc(text) {
  let s = '', i = 0, str = false;
  while (i < text.length) {
    const c = text[i], n = text[i + 1];
    if (str) { s += c; if (c === '\\') { s += n; i += 2; continue; } if (c === '"') str = false; i++; continue; }
    if (c === '"') { str = true; s += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; continue; }
    s += c; i++;
  }
  return JSON.parse(s.replace(/,(\s*[}\]])/g, '$1'));
}

// CREATE TABLE i koden: navnet og kolonnene (ikke typer, standardverdier eller data)
export function tablesIn(text) {
  const found = [];
  const re = /CREATE TABLE (?:IF NOT EXISTS )?([a-z_][a-z0-9_]*)\s*\(/g;
  let m;
  while ((m = re.exec(text))) {
    let j = re.lastIndex, depth = 1;
    while (j < text.length && depth) { if (text[j] === '(') depth++; else if (text[j] === ')') depth--; j++; }
    const body = text.slice(re.lastIndex, j - 1);
    const parts = []; let d = 0, cur = '';
    for (const ch of body) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && d === 0) { parts.push(cur); cur = ''; } else cur += ch; }
    parts.push(cur);
    const cols = parts.map((p) => p.trim()).filter((p) => p && !/^(PRIMARY|UNIQUE|FOREIGN|CHECK|CONSTRAINT)\b/i.test(p))
      .map((p) => p.split(/\s+/)[0].replace(/[`"]/g, '')).filter((c) => /^[a-z_][a-z0-9_]*$/.test(c));
    found.push({ name: m[1], cols });
  }
  return found;
}

const host = (v) => { try { const u = new URL(v); return /(^|\.)hofstad\.net$/.test(u.hostname) ? u.hostname + u.pathname : null; } catch { return null; } };

function worker(w, files) {
  const own = files[w.repo] || {};
  const cfgText = own[`${w.dir}wrangler.jsonc`];
  if (cfgText == null) throw new Error(`mangler ${w.repo}/${w.dir}wrangler.jsonc`);
  const cfg = parseJsonc(cfgText);
  const text = Object.keys(own).sort().filter((p) => w.src.some((s) => p.startsWith(s)) && /\.m?js$/.test(p)).map((p) => own[p]);
  const entrypoints = [...new Set(text.flatMap((t) => [...t.matchAll(/export class (\w+) extends WorkerEntrypoint/g)].map((m) => m[1])))].sort();
  // Tabeller per database. Flylogg har to: klubbtabellene (EXT_TABLES) ligger i EXT_DB.
  const ext = text.map((t) => /export const EXT_TABLES = \{([\s\S]*?)\};/.exec(t)).find(Boolean);
  const extNames = ext ? [...ext[1].matchAll(/([a-z_][a-z0-9_]*):/g)].map((m) => m[1]) : [];
  const tables = {};
  for (const t of text.flatMap(tablesIn)) tables[t.name] = { cols: [...new Set([...(tables[t.name]?.cols || []), ...t.cols])] };
  const d1 = (cfg.d1_databases || []).map((d) => ({ binding: d.binding, name: d.database_name }));
  for (const [name, t] of Object.entries(tables)) t.db = d1.length > 1 && extNames.includes(name) ? d1.find((d) => d.binding === 'EXT_DB')?.name ?? null : d1[0]?.name ?? null;
  const vars = Object.entries(cfg.vars || {}).filter(([k]) => /_URL$/.test(k)).map(([k, v]) => [k, typeof v === 'string' ? host(v) : null]).filter(([, h]) => h);
  return {
    name: cfg.name, repo: w.repo, dir: w.dir.replace(/\/$/, '') || '.',
    domains: (cfg.routes || []).filter((r) => r.custom_domain && !/example\.invalid$/.test(r.pattern)).map((r) => r.pattern),
    assets: Boolean(cfg.assets),
    crons: cfg.triggers?.crons || [],
    d1, r2: (cfg.r2_buckets || []).map((b) => ({ binding: b.binding, name: b.bucket_name })),
    kv: (cfg.kv_namespaces || []).map((k) => ({ binding: k.binding })),
    services: (cfg.services || []).map((s) => ({ binding: s.binding, service: s.service, entrypoint: s.entrypoint || null })),
    email: (cfg.send_email || []).length > 0,
    ratelimits: (cfg.ratelimits || []).map((r) => r.name),
    http: vars.map(([k, h]) => ({ var: k, to: h })),
    entrypoints,
    tables: Object.fromEntries(Object.entries(tables).sort(([a], [b]) => a.localeCompare(b))),
  };
}

function workflows(repo, files) {
  const own = files[repo] || {};
  return Object.keys(own).filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)).sort().map((p) => {
    const t = own[p];
    const file = p.split('/').pop();
    return { repo, file, name: /^name:\s*(.+)$/m.exec(t)?.[1].replace(/^["']|["']$/g, '').trim() || file, crons: [...t.matchAll(/cron:\s*["']([^"']+)["']/g)].map((m) => m[1]) };
  }).filter((w) => w.crons.length);
}

/**
 * Arkitekturen av filene, gitt som { repo: { sti: tekst } } med bare filene wanted() vil ha.
 * Gir det som lagres: { version, workers, workflows, offsite }.
 */
export function scan(files) {
  let offsite = [];
  const o = files[OFFSITE.repo]?.[OFFSITE.path];
  if (o) { try { offsite = parseJsonc(o).sources.map((s) => ({ name: s.name, bucket: s.bucket })); } catch { /* ugyldig */ } }
  return { version: 1, workers: WORKERS.map((w) => worker(w, files)), workflows: WORKFLOW_REPOS.flatMap((r) => workflows(r, files)), offsite };
}
