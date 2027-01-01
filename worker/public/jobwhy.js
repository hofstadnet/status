// Forklaringen av en jobb i Avansert › Jobber: hvorfor den står som den gjør, og faste forslag til hva som kan være
// feil ut fra kjente feiltyper. Ingen gjetting: en feil vi ikke kjenner, sier at årsaken er ukjent.
// Feilteksten kommer renset fra rapporten (cleanText i src/contract.js: ingen adresser, høyst 120 tegn), og feiltypene
// fra loggene (bare feltene i src/lookup.js KEEP). Brukes av app.js og testes i tests/unit/jobwhy.test.mjs.

const nf = (d) => new Intl.NumberFormat('nb-NO', { minimumFractionDigits: d, maximumFractionDigits: d });
const when = (iso) => (iso ? new Date(iso).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' }) : '–');

export const everyText = (h) => (h == null ? null : h < 1 ? `hvert ${nf(0).format(h * 60)}. minutt` : h === 1 ? 'hver time' : `hver ${nf(h % 1 ? 1 : 0).format(h)}. time`);
const after = (a, b) => Boolean(a) && (!b || Date.parse(a) > Date.parse(b));
/** Jobben startet etter siste gang den var i orden, men meldte verken resultat eller feil. */
export const stoppedSilently = (j) => !j.error && j.state !== 'ok' && after(j.last_at, j.ok_at);

/** Hvorfor jobben står som den gjør, i hele setninger. */
export function jobWhy(j, now = Date.now()) {
  const every = everyText(j.every_h);
  const at = j.last_at ? ` ${when(j.last_at)}` : '';
  const lines = [];
  if (j.state === 'never') {
    lines.push(`Jobben venter på første kjøring: den er ny i rapporten og har ikke kommet til ennå${every ? `. Den skal kjøre ${every}` : ''}. Står den slik i to runder, blir det alarm.`);
  } else if (j.state === 'stuck') {
    lines.push(`Jobben har aldri meldt at den har kjørt, selv om den skal kjøre ${every || 'jevnlig'} og har stått slik i mer enn to runder. Den stopper trolig før den rekker å melde fra, eller er ikke satt opp.`);
  } else if (j.state === 'failed') {
    lines.push(j.error ? `Siste kjøring${at} feilet: ${j.error}` : `Siste kjøring${at} feilet uten å gi en feilmelding. Se feilene fra loggene under.`);
  } else if (j.state === 'late') {
    lines.push(`Jobben er forsinket: den har ikke kjørt i orden siden ${j.ok_at ? when(j.ok_at) : 'den startet'}${every ? `, men skal kjøre ${every}` : ''}.`);
    if (j.error) lines.push(`Siste feil: ${j.error}`);
    else if (stoppedSilently(j)) lines.push(`Den startet ${when(j.last_at)}, men lagret verken resultat eller feil.`);
    else lines.push('Den har ikke meldt om noen kjøring siden da.');
  } else {
    lines.push(`Siste kjøring${at} gikk i orden${j.n != null ? `, antall ${nf(0).format(j.n)}` : ''}.`);
    if (j.error) lines.push(`Siste feil som er meldt: ${j.error}`);
  }
  if (j.next_at && Date.parse(j.next_at) < now - 10 * 60e3) lines.push(`Neste kjøring skulle vært ${when(j.next_at)}.`);
  return lines;
}

// Kjente feiltyper: mønster i feilteksten eller feiltypen fra loggene, mulig årsak og hva som kan sjekkes
const KNOWN = [
  { id: 'timeout', re: /(timeout|timed? ?out|abort|tidsavbrudd|exceeded.*(time|cpu)|cpu time|deadline)/i,
    cause: 'Tidsavbrudd: jobben eller kallet den gjorde, brukte for lang tid.',
    check: 'Se om «Tid» har økt de siste kjøringene, og om kilden svarer tregt. Del jobben i mindre biter eller hent mindre per kjøring.' },
  { id: 'limit', re: /\b(429|rate ?limit|too many requests|quota|kvote|limit exceeded|subrequests?)\b/i,
    cause: 'Grense nådd: kilden eller Cloudflare sa nei fordi det ble for mange kall.',
    check: 'Se Kostnad › Bruk mot grensene, og om takten mot kilden bør settes ned. Vanligvis går det over av seg selv ved neste kjøring.' },
  { id: 'auth', re: /\b(401|403|unauthori[sz]ed|forbidden|invalid (api )?key|token|nøkkel|credentials?|signature)\b/i,
    cause: 'Nøkkel eller token avvist: kilden eller tjenesten godtok ikke innloggingen.',
    check: 'Se Avhengigheter › Det som utløper og Fornyeren av tokenene. Har nøkkelen utløpt eller blitt byttet, må hemmeligheten oppdateres.' },
  { id: 'notfound', re: /\b(404|not found|ikke funnet)\b/i,
    cause: 'Fant ikke det jobben spurte etter hos kilden.',
    check: 'Kilden kan ha endret adresse eller fjernet stasjonen. Sjekk oppsettet for kilden i databasen.' },
  { id: 'upstream', re: /\b(5\d\d|bad gateway|service unavailable|gateway|econnre(set|fused)|enotfound|network|fetch failed|connection|dns|socket)\b/i,
    cause: 'Kilden svarte ikke, eller svarte med en feil på sin side.',
    check: 'Som regel midlertidig. Går det igjen over flere timer, er kilden trolig nede eller har endret seg.' },
  { id: 'd1', re: /\b(d1_?error|sqlite|database|no such (table|column)|constraint|too many sql|d1)\b/i,
    cause: 'Feil i databasen (D1).',
    check: 'Se etter en ny versjon som kom like før feilen startet (Versjon som kjørte under), og om databasen er nær grensen i Bruk mot grensene.' },
  { id: 'parse', re: /\b(json|syntaxerror|unexpected token|parse|invalid (format|data)|typeerror|cannot read|undefined|null)\b/i,
    cause: 'Uventet svar eller data: koden fikk noe den ikke forventet, ofte fordi kilden har endret formatet.',
    check: 'Se Sted i koden og Versjon som kjørte under. Startet det med en ny versjon, er det trolig en feil i koden; ellers har kilden endret seg.' },
];

/** Faste forslag til hva som kan være feil: [{ cause, check }]. Tom liste når jobben er i orden. */
export function jobHints(j, logTypes = []) {
  if (j.state === 'ok' && !j.error) return [];
  const text = [j.error, ...logTypes.map((t) => t.what)].filter(Boolean).join(' ');
  const hits = KNOWN.filter((k) => k.re.test(text)).slice(0, 3).map(({ cause, check }) => ({ cause, check }));
  if (hits.length) return hits;
  if (stoppedSilently(j)) return [{
    cause: 'Kjøringen ble trolig stoppet underveis, for eksempel av tidsgrensen for Workeren, før den rakk å lagre resultat eller feil.',
    check: 'Se om «Tid» var nær grensen de siste gangene den gikk i orden, og om jobben gjør mer arbeid enn før. Slike stopp gir ofte ingen feil i loggene.',
  }];
  if (j.state === 'late') return [{
    cause: 'Jobben har trolig ikke startet: den faste kjøringen kan være slått av, hoppet over eller stå fast bak en annen jobb.',
    check: 'Se om tjenesten melder som vanlig på Oversikt, og om det kom en ny versjon rundt «Sist i orden».',
  }];
  if (j.state === 'stuck') return [{
    cause: 'Jobben starter ikke, eller dør før den lagrer resultatet (som tom for minne eller tid).',
    check: 'Se feilene fra loggene under, og at den faste kjøringen er satt opp i tjenesten.',
  }];
  if (j.state === 'never') return [{
    cause: 'Jobben er ny eller har aldri fått startet.',
    check: 'Vent til første faste kjøring. Står den fortsatt slik etter det, sjekk at den faste kjøringen er satt opp i tjenesten.',
  }];
  return [{ cause: 'Årsaken er ukjent ut fra feilteksten.', check: 'Se feiltype, sted i koden og feilkodene fra loggene under, og slå opp en feilkode for mer.' }];
}
