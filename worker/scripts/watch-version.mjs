#!/usr/bin/env node
// Kontrollen etter publiseringen: følger den nye versjonen av Workeren med `wrangler tail` til den første faste
// kjøringen (cron) er ferdig, eller til tiden er ute. Feiler en kjøring i den nye versjonen (unntak, for mye CPU eller
// minne), avslutter skriptet med 1, så publiseringen kan gå tilbake til versjonen fra før.
//
//   node scripts/watch-version.mjs --worker <navn> --version <versjons-id> [--wait <sekunder>]
//
// Skriver bare antall til loggen, aldri innholdet i kjøringene (adresser, logglinjer, feilmeldinger). Kan ikke tail
// startes (rettigheter, nett), eller kommer ingen fast kjøring før tiden er ute, er det en advarsel og ikke en feil:
// kontrollen skal aldri gjøre publiseringen rød av seg selv.
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Utfall som betyr at kjøringen feilet i Workeren. «canceled» (klienten gikk) og «ok» er i orden.
const BAD = new Set(['exception', 'exceededCpu', 'exceededMemory', 'exceededWallTime', 'scriptNotFound']);

// Plukker ut hele JSON-objekter på øverste nivå fra utskriften til wrangler (ett per kjøring, gjerne over flere
// linjer). Tekst utenfor objektene og et objekt som ikke er ferdig skrevet ennå, hoppes over.
export function parseEvents(text) {
  const out = [];
  let depth = 0, start = -1, str = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (str) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') str = false;
      continue;
    }
    if (c === '"' && depth > 0) str = true;
    else if (c === '{') { if (depth === 0) start = i; depth++; }
    else if (c === '}' && depth > 0) {
      depth--;
      if (depth === 0) {
        try { const o = JSON.parse(text.slice(start, i + 1)); if (o && typeof o === 'object') out.push(o); } catch { /* ikke en kjøring */ }
        start = -1;
      }
    }
  }
  return out;
}

export function judge(events) {
  let scheduled = 0, bad = 0;
  for (const e of events) {
    if (e?.event && (e.event.cron != null || e.event.scheduledTime != null)) scheduled++;
    if (BAD.has(e?.outcome) || (Array.isArray(e?.exceptions) && e.exceptions.length > 0)) bad++;
  }
  return { events: events.length, scheduled, bad };
}

function args(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[i + 1], i++;
  return a;
}

async function main() {
  const a = args(process.argv.slice(2));
  const worker = a.worker, version = a.version, wait = Number(a.wait || 390);
  if (!/^[a-z0-9-]{1,63}$/.test(worker || '') || !/^[0-9a-f-]{36}$/.test(version || '')) {
    console.log('::error::Bruk: --worker <navn> --version <versjons-id>');
    process.exit(2);
  }
  const t0 = Date.now();
  const child = spawn('npx', ['wrangler', 'tail', worker, '--version-id', version, '--format', 'json'], {
    stdio: ['ignore', 'pipe', 'ignore'], detached: true,
  });
  let text = '', exited = null;
  child.stdout.on('data', (d) => { text += d; });
  child.on('exit', (code) => { exited = code ?? 1; });
  child.on('error', () => { exited = 1; });
  const stop = () => { try { process.kill(-child.pid, 'SIGINT'); } catch { /* ferdig */ } };

  let r = judge([]);
  while ((Date.now() - t0) / 1000 < wait && exited == null) {
    await new Promise((res) => setTimeout(res, 2000));
    r = judge(parseEvents(text));
    if (r.bad > 0 || r.scheduled > 0) break;
  }
  stop();
  await new Promise((res) => setTimeout(res, 1500));
  r = judge(parseEvents(text));
  const s = Math.round((Date.now() - t0) / 1000);
  console.log(`Fulgte den nye versjonen i ${s} s: ${r.events} kjøringer, ${r.scheduled} faste, ${r.bad} feilet.`);
  if (r.bad > 0) {
    console.log(`::error::${r.bad} kjøring(er) i den nye versjonen feilet (unntak eller over grensene).`);
    process.exit(1);
  }
  if (exited != null && exited !== 0 && r.events === 0) {
    console.log('::warning::Fikk ikke fulgt den nye versjonen (wrangler tail startet ikke). Kontrollen av kjøringene er hoppet over.');
  } else if (r.scheduled === 0) {
    console.log('::warning::Ingen fast kjøring i den nye versjonen før tiden var ute. Bare kjøringene over er kontrollert.');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
