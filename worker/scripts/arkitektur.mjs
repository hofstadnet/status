// Lager reserven src/arkitektur-data.js fra repoene på disk. I drift leser Workeren koden fra GitHub selv hver natt
// (src/arkitektur-fetch.js), så dette trengs bare når reserven skal oppdateres, eller for å se resultatet lokalt.
//
//   node scripts/arkitektur.mjs [--root <mappe>] [--check]
//
// --root er mappen der repoene ligger ved siden av hverandre (standard: mappen over status-repoet). --check skriver
// ingenting, men feiler hvis fila er utdatert. Lesingen står i src/arkitektur-scan.js.
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPOS, wanted, scan } from '../src/arkitektur-scan.js';

export { parseJsonc, tablesIn } from '../src/arkitektur-scan.js';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const root = opt('--root') || join(here, '..', '..', '..');
const out = join(here, '..', 'src', 'arkitektur-data.js');

function walk(base, dir, repo, acc) {
  for (const e of readdirSync(join(base, dir))) {
    if (e === '.git' || e === 'node_modules') continue;
    const rel = dir ? `${dir}/${e}` : e;
    if (statSync(join(base, rel)).isDirectory()) walk(base, rel, repo, acc);
    else if (wanted(repo, rel)) acc[rel] = readFileSync(join(base, rel), 'utf8');
  }
  return acc;
}

export function filesFromDisk(dir = root) {
  return Object.fromEntries(REPOS.filter((r) => existsSync(join(dir, r))).map((r) => [r, walk(join(dir, r), '', r, {})]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const data = scan(filesFromDisk());
  const body = `// Reserve laget av scripts/arkitektur.mjs fra koden i repoene. Ikke endre for hånd: kjør skriptet på nytt.\nexport default ${JSON.stringify(data, null, 1)};\n`;
  if (args.includes('--check')) {
    const now = existsSync(out) ? readFileSync(out, 'utf8') : '';
    if (now !== body) { console.error('src/arkitektur-data.js er utdatert: kjør node scripts/arkitektur.mjs'); process.exit(1); }
    console.log('src/arkitektur-data.js er oppdatert');
  } else {
    writeFileSync(out, body);
    console.log(`Skrev ${relative(process.cwd(), out)} (${data.workers.length} Workers, ${data.workers.reduce((n, w) => n + Object.keys(w.tables).length, 0)} tabeller)`);
  }
}
