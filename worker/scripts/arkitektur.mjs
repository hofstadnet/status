// Lager src/arkitektur-data.js fra koden i alle repoene: Workers, bindinger, databaser, bøtter, cron og tabeller.
// Tegningene under Avansert › Arkitektur bygger på dette, så de følger koden. Teksten om hver tjeneste og plasseringen
// i tegningene står i src/arkitektur.js.
//
//   node scripts/arkitektur.mjs [--root <mappe>] [--check]
//
// --root er mappen der repoene ligger ved siden av hverandre (standard: mappen over status-repoet). --check skriver
// ingenting, men feiler hvis fila er utdatert. Bare navn fra koden tas med: aldri verdier, adresser til kilder,
// hemmeligheter eller data. Variabler tas bare med når de peker til en adresse under hofstad.net.
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const root = opt('--root') || join(here, '..', '..', '..');
const out = join(here, '..', 'src', 'arkitektur-data.js');

// Workerne og hvor koden deres ligger. Nye Workers føres opp her (testen sjekker at hver har tekst i src/arkitektur.js).
export const WORKERS = [
  { repo: 'app', dir: '.', src: ['src'] },
  { repo: 'hofstadnet-web', dir: '.', src: ['worker'] },
  { repo: 'flights', dir: '.', src: ['src'] },
  { repo: 'wx', dir: '.', src: ['src'] },
  { repo: 'wx', dir: 'fc', src: ['fc/src'] },
  { repo: 'status', dir: 'worker', src: ['worker/src'] },
  { repo: 'account', dir: '.', src: ['src'] },
  { repo: 'airspace', dir: '.', src: ['src'] },
  { repo: 'token-rotator', dir: '.', src: ['src'] },
];
// Arbeidsflyter med fast tid som er en del av driften
const WORKFLOW_REPOS = ['operations'];

// JSONC: fjern kommentarer (ikke inne i strenger) og komma foran } og ]
export function parseJsonc(text) {
  let s = '', i = 0, str = false;
  while (i < text.length) {
    const c = text[i], n = text[i + 1];
    if (str) { s += c; if (c === '\\') { s += n; i += 2; continue; } if (c === '"') str = false; i++; continue; }
    if (c === '"') { str = true; s += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i = text.indexOf('*/', i + 2) + 2; continue; }
    s += c; i++;
  }
  return JSON.parse(s.replace(/,(\s*[}\]])/g, '$1'));
}

function files(dir) {
  if (!existsSync(dir)) return [];
  const r = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) r.push(...files(p)); else if (/\.(m?js)$/.test(e)) r.push(p);
  }
  return r.sort();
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

function worker(w) {
  const base = join(root, w.repo, w.dir);
  const cfg = parseJsonc(readFileSync(join(base, 'wrangler.jsonc'), 'utf8'));
  const src = w.src.flatMap((s) => files(join(root, w.repo, s)));
  const text = src.map((f) => readFileSync(f, 'utf8'));
  const entrypoints = [...new Set(text.flatMap((t) => [...t.matchAll(/export class (\w+) extends WorkerEntrypoint/g)].map((m) => m[1])))].sort();
  // Tabeller per database. Flylogg har to: klubbtabellene (EXT_TABLES) ligger i EXT_DB.
  const ext = text.map((t) => /export const EXT_TABLES = \{([\s\S]*?)\};/.exec(t)).find(Boolean);
  const extNames = ext ? [...ext[1].matchAll(/([a-z_][a-z0-9_]*):/g)].map((m) => m[1]) : [];
  const tables = {};
  for (const t of text.flatMap(tablesIn)) {
    const prev = tables[t.name];
    tables[t.name] = { cols: [...new Set([...(prev?.cols || []), ...t.cols])] };
  }
  const d1 = (cfg.d1_databases || []).map((d) => ({ binding: d.binding, name: d.database_name }));
  for (const [name, t] of Object.entries(tables)) t.db = d1.length > 1 && extNames.includes(name) ? d1.find((d) => d.binding === 'EXT_DB')?.name : d1[0]?.name ?? null;
  const vars = Object.entries(cfg.vars || {}).filter(([k]) => /_URL$/.test(k)).map(([k, v]) => [k, typeof v === 'string' ? host(v) : null]).filter(([, h]) => h);
  return {
    name: cfg.name, repo: w.repo, dir: w.dir,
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

function workflows(repo) {
  const dir = join(root, repo, '.github', 'workflows');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort().map((f) => {
    const t = readFileSync(join(dir, f), 'utf8');
    return { repo, file: f, name: /^name:\s*(.+)$/m.exec(t)?.[1].replace(/^["']|["']$/g, '').trim() || f, crons: [...t.matchAll(/cron:\s*["']([^"']+)["']/g)].map((m) => m[1]) };
  }).filter((w) => w.crons.length);
}

export function build() {
  const commits = {};
  for (const r of new Set([...WORKERS.map((w) => w.repo), ...WORKFLOW_REPOS])) {
    try {
      const head = readFileSync(join(root, r, '.git', 'HEAD'), 'utf8').trim();
      const ref = head.startsWith('ref: ') ? head.slice(5) : null;
      commits[r] = (ref && existsSync(join(root, r, '.git', ref)) ? readFileSync(join(root, r, '.git', ref), 'utf8') : head).trim().slice(0, 7);
    } catch { commits[r] = null; }
  }
  // Kopien utenfor Cloudflare (operations/offsite.json): bare navn og bøtter, ikke adresser eller nøkler
  let offsite = [];
  try { offsite = parseJsonc(readFileSync(join(root, 'operations', 'offsite.json'), 'utf8')).sources.map((s) => ({ name: s.name, bucket: s.bucket })); } catch { /* finnes ikke */ }
  return { version: 1, commits, workers: WORKERS.map(worker), workflows: WORKFLOW_REPOS.flatMap(workflows), offsite };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const data = build();
  // Commit-ene står ikke i fila, så den bare endres når koden endres
  const { commits, ...stable } = data;
  const body = `// Laget av scripts/arkitektur.mjs fra koden i repoene. Ikke endre for hånd: kjør skriptet på nytt.\nexport default ${JSON.stringify(stable, null, 1)};\n`;
  if (args.includes('--check')) {
    const now = existsSync(out) ? readFileSync(out, 'utf8') : '';
    if (now !== body) { console.error('src/arkitektur-data.js er utdatert: kjør node scripts/arkitektur.mjs'); process.exit(1); }
    console.log('src/arkitektur-data.js er oppdatert'); 
  } else { writeFileSync(out, body); console.log(`Skrev ${relative(process.cwd(), out)} (${data.workers.length} Workers, ${data.workers.reduce((n, w) => n + Object.keys(w.tables).length, 0)} tabeller)`); }
}
