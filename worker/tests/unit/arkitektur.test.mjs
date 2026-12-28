// Tegningene under Avansert › Arkitektur (src/arkitektur.js) bygger på src/arkitektur-data.js, laget av koden i
// repoene (scripts/arkitektur.mjs). Testen stopper tekst og koblinger som ikke lenger stemmer med koden.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import data from '../../src/arkitektur-data.js';
import { architecture, NODES, SERVICES, ENTITIES, LINKS, GROUPS } from '../../src/arkitektur.js';
import { parseJsonc, tablesIn } from '../../scripts/arkitektur.mjs';

test('hver Worker i koden har boks og forklaring', () => {
  for (const w of data.workers) {
    assert.ok(NODES[w.name], `${w.name} mangler i NODES`);
    assert.ok(SERVICES[w.name]?.does, `${w.name} mangler forklaring i SERVICES`);
  }
});

test('bindingene peker til Workers som finnes', () => {
  const names = new Set(data.workers.map((w) => w.name));
  for (const w of data.workers) for (const s of w.services) assert.ok(names.has(s.service), `${w.name} → ${s.service}`);
});

test('tingene i datamodellen står i tabeller som finnes i tjenesten', () => {
  for (const e of ENTITIES) {
    if (e.store) continue;
    const w = data.workers.find((x) => x.name === e.svc);
    assert.ok(w?.tables[e.table], `${e.id}: ${e.svc} har ikke tabellen ${e.table}`);
  }
});

test('koblingene med kolonne har kolonnen i tabellen', () => {
  const ent = Object.fromEntries(ENTITIES.map((e) => [e.id, e]));
  for (const l of LINKS) {
    assert.ok(ent[l.from] && ent[l.to], `${l.from} → ${l.to}`);
    if (!l.col) { assert.ok(l.via, `${l.from} → ${l.to} trenger col eller via`); continue; }
    const e = ent[l.from];
    const w = data.workers.find((x) => x.name === e.svc);
    assert.ok(w.tables[e.table].cols.includes(l.col), `${e.table} mangler kolonnen ${l.col}`);
  }
});

test('alle gruppene i datamodellen er med i begge utgavene', () => {
  const svcs = [...new Set(ENTITIES.map((e) => e.svc))].sort();
  assert.deepEqual(GROUPS.wide.flat().sort(), svcs);
  assert.deepEqual(GROUPS.narrow.flat().sort(), svcs);
});

test('flytene har bare bokser som finnes, og kopien følger offsite.json', () => {
  const a = architecture();
  for (const f of a.flows) for (const e of f.edges) assert.ok(NODES[e.from] && NODES[e.to], `${f.id}: ${e.from} → ${e.to}`);
  const kopi = a.flows.find((f) => f.id === 'kopi');
  assert.equal(kopi.edges.filter((e) => e.to === 'github').length, data.offsite.length);
});

test('ingen adresser eller verdier i det genererte, bare navn', () => {
  const text = JSON.stringify(data);
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/, 'ingen database-id');
});

test('lesingen av koden: JSONC og CREATE TABLE', () => {
  assert.deepEqual(parseJsonc('{ // a\n "u": "https://x//y", /* b */ "l": [1,], }'), { u: 'https://x//y', l: [1] });
  assert.deepEqual(tablesIn('CREATE TABLE IF NOT EXISTS t (id TEXT PRIMARY KEY, n INTEGER DEFAULT (0), PRIMARY KEY (id, n))'), [{ name: 't', cols: ['id', 'n'] }]);
});

test('tar fra GitHub: filene under første mappe, commit fra pax-hodet, bare de valgte', async () => {
  const { readTar } = await import('../../src/arkitektur-fetch.js');
  const enc = new TextEncoder();
  const block = (name, body, type = '0') => {
    const h = new Uint8Array(512);
    h.set(enc.encode(name).subarray(0, 100), 0);
    h.set(enc.encode(body.length.toString(8).padStart(11, '0') + '\0'), 124);
    h[156] = type.charCodeAt(0);
    const b = new Uint8Array(Math.ceil(body.length / 512) * 512); b.set(body);
    return [h, b];
  };
  const sha = 'a'.repeat(40);
  const rec = `comment=${sha}\n`; const paxBody = enc.encode(`${rec.length + 3} ${rec}`);
  const parts = [...block('pax_global_header', paxBody, 'g'), ...block('repo-x/src/a.js', enc.encode('CREATE TABLE t (id)')), ...block('repo-x/README.md', enc.encode('nei')), new Uint8Array(1024)];
  const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
  const out = readTar(buf, (p) => p.endsWith('.js'));
  assert.equal(out.commit, sha);
  assert.deepEqual(out.files, { 'src/a.js': 'CREATE TABLE t (id)' });
});

test('ny Worker eller borte tabell vises som melding på siden', () => {
  const copy = structuredClone(data);
  copy.workers.push({ ...copy.workers[0], name: 'ny-tjeneste', services: [], http: [] });
  const fl = copy.workers.find((w) => w.name === 'flights'); delete fl.tables.clubs;
  const a = architecture(copy);
  assert.ok(a.missing.some((m) => m.includes('ny-tjeneste')));
  assert.ok(a.missing.some((m) => m.includes('clubs')));
  assert.deepEqual(architecture().missing, []);
});
