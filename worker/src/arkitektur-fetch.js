// Henter koden til de offentlige repoene fra GitHub én gang i døgnet og leser arkitekturen av den
// (src/arkitektur-scan.js), så Avansert › Arkitektur følger koden uten pull requests. Resultatet lagres i app_kv
// («arkitektur»). Feiler hentingen, står forrige versjon, og uten noen brukes reserven i src/arkitektur-data.js.
//
// Bare offentlige repoer med faste navn, uten token. Hele repoet hentes som tar.gz, men bare filene scan() trenger
// leses som tekst. hofstadnet-web hentes som én fil, fordi repoet har bildene til bloggen.
import { REPOS, wanted, scan } from './arkitektur-scan.js';

const ORG = 'hofstadnet';
const MAX_BYTES = 40 * 1024 * 1024; // utpakket, per repo
const TIMEOUT_MS = 20_000;
const SINGLE = { 'hofstadnet-web': ['wrangler.jsonc'] };

const oct = (b) => parseInt(new TextDecoder().decode(b).replace(/\0.*$/s, '').trim() || '0', 8);
const str = (b) => new TextDecoder().decode(b).replace(/\0.*$/s, '');

function pax(bytes) {
  const out = {};
  const t = new TextDecoder().decode(bytes);
  let i = 0;
  while (i < t.length) {
    const sp = t.indexOf(' ', i);
    if (sp < 0) break;
    const len = Number(t.slice(i, sp));
    if (!len) break;
    const rec = t.slice(sp + 1, i + len - 1);
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

/**
 * Leser en tar (utpakket) og gir { files: { sti: tekst }, commit }. Første mappe i stien (repo-sha/) tas bort.
 * keep(sti) velger filene som leses som tekst.
 */
export function readTar(buf, keep) {
  const files = {};
  let commit = null, next = null, i = 0;
  while (i + 512 <= buf.length) {
    const h = buf.subarray(i, i + 512);
    if (h.every((x) => x === 0)) break;
    const size = oct(h.subarray(124, 136));
    const type = String.fromCharCode(h[156] || 48);
    const body = buf.subarray(i + 512, i + 512 + size);
    i += 512 + Math.ceil(size / 512) * 512;
    if (type === 'g') { const p = pax(body); if (/^[0-9a-f]{40}$/.test(p.comment || '')) commit = p.comment; continue; }
    if (type === 'x') { next = pax(body).path || null; continue; }
    const prefix = str(h.subarray(345, 500));
    const name = next || (prefix ? `${prefix}/${str(h.subarray(0, 100))}` : str(h.subarray(0, 100)));
    next = null;
    if (type !== '0' && type !== '\0') continue;
    const rel = name.split('/').slice(1).join('/');
    if (rel && keep(rel)) files[rel] = new TextDecoder().decode(body);
  }
  return { files, commit };
}

async function gunzip(res) {
  const stream = res.body.pipeThrough(new DecompressionStream('gzip'));
  const parts = []; let n = 0;
  for await (const c of stream) { n += c.length; if (n > MAX_BYTES) throw new Error('for stort'); parts.push(c); }
  const out = new Uint8Array(n); let o = 0;
  for (const c of parts) { out.set(c, o); o += c.length; }
  return out;
}

async function repoFiles(repo, fetcher) {
  const get = (url) => fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'hofstadnet-status' } });
  if (SINGLE[repo]) {
    const files = {};
    for (const p of SINGLE[repo]) {
      const r = await get(`https://raw.githubusercontent.com/${ORG}/${repo}/main/${p}`);
      if (!r.ok) throw new Error(`${repo}: ${r.status}`);
      files[p] = await r.text();
    }
    return { files, commit: null };
  }
  const r = await get(`https://codeload.github.com/${ORG}/${repo}/tar.gz/refs/heads/main`);
  if (!r.ok) throw new Error(`${repo}: ${r.status}`);
  return readTar(await gunzip(r), (p) => wanted(repo, p));
}

/** Henter alle repoene og gir { data, commits }. Kaster hvis ett mangler, så en halv tegning aldri lagres. */
export async function fetchArchitecture(fetcher = fetch) {
  const files = {}, commits = {};
  for (const repo of REPOS) {
    const got = await repoFiles(repo, fetcher);
    files[repo] = got.files;
    commits[repo] = got.commit ? got.commit.slice(0, 7) : null;
  }
  return { data: scan(files), commits };
}
