// Skriptene i public/ lastes som moduler i nettleseren. En syntaksfeil i én av dem (for eksempel to funksjoner med samme
// navn) stopper hele siden, også den åpne oversikten, så testen sjekker at hver fil kan leses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../../public/', import.meta.url));

test('alle skriptene i public/ har gyldig syntaks', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('app.js'));
  for (const f of files) {
    try { execFileSync(process.execPath, ['--check', dir + f], { stdio: 'pipe' }); }
    catch (e) { assert.fail(`${f}: ${String(e.stderr).split('\n').slice(0, 5).join(' ')}`); }
  }
});

test('Målinger bytter ikke ut adressen til en annen fane (bokmerket #/avansert/logg står seg)', async () => {
  const { readFileSync } = await import('node:fs');
  const js = readFileSync(dir + 'app.js', 'utf8');
  const calls = js.split('\n').filter((l) => /setDashState\(/.test(l) && !/function setDashState/.test(l));
  assert.ok(calls.length >= 1);
  for (const l of calls) assert.match(l, /tab\(\) === 'malinger'/, l.trim());
});
