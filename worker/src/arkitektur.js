// Arkitekturen og datamodellen for hele HofstadNET, til Avansert › Arkitektur (/api/v1/architecture, bare eieren).
//
// Det som kan leses av koden, hentes fra GitHub hver natt (src/arkitektur-fetch.js, lest av src/arkitektur-scan.js):
// Workers, bindinger, databaser, bøtter, cron, tabeller og kopien utenfor Cloudflare. Reserven er src/arkitektur-data.js. Her står bare det koden ikke sier selv: et kort navn
// og en forklaring per tjeneste, hvor boksene står i tegningene, og hvilke tabeller som er de viktigste tingene i
// datamodellen. Testen (tests/unit/arkitektur.test.mjs) stopper tabeller og kolonner herfra som ikke finnes i koden,
// og Workers i koden som mangler her.
//
// Ingen kilder ved navn: «Kildene» er alt vi henter fra utenfra. Ingen data, bare navn fra koden.
import generated from './arkitektur-data.js';

// Boksene. pos er [kolonne, rad] i den brede tegningen (4 kolonner) og den smale (3 kolonner, mobil).
export const NODES = {
  browser: { title: 'Nettleseren', sub: 'PC og mobil', kind: 'person', wide: [1, 0], narrow: [0, 0] },
  access: { title: 'Cloudflare Access', sub: 'Google-innlogging', kind: 'ext', wide: [2.5, 0], narrow: [2, 0] },
  'hofstadnet-web': { title: 'hofstad.net', sub: 'bloggen, åpen', wide: [0, 1], narrow: [0, 1] },
  'hofstadnet-app': { title: 'Samlet side', sub: 'app.hofstad.net', wide: [1.5, 1], narrow: [1, 1] },
  'hofstadnet-status': { title: 'Status', sub: 'status.hofstad.net', wide: [3, 1], narrow: [2, 1] },
  flights: { title: 'Flylogg', sub: 'flights.hofstad.net', wide: [0.5, 2], narrow: [0, 2] },
  wx: { title: 'Været', sub: 'wx.hofstad.net', wide: [2.5, 2], narrow: [2, 2] },
  'hofstadnet-account': { title: 'Konto', sub: 'tilgang og token', wide: [1.5, 3], narrow: [1, 3] },
  'hofstadnet-airspace': { title: 'Luftrom', sub: 'soner og NOTAM', wide: [0, 3], narrow: [0, 3] },
  'wx-fc': { title: 'Varsel', sub: 'værmodeller', wide: [3, 3], narrow: [2, 3] },
  sources: { title: 'Kildene', sub: 'åpne API og stasjoner', kind: 'ext', wide: [0, 4], narrow: [0, 4] },
  'hofstadnet-token-rotator': { title: 'Tokenfornyer', sub: 'egen konto', wide: [1, 4], narrow: [1, 4] },
  github: { title: 'Operations', sub: 'GitHub Actions', kind: 'ext', wide: [2, 4], narrow: [2, 4] },
  offsite: { title: 'Ekstern kopi', sub: 'Backblaze B2', kind: 'ext', wide: [3, 4.6], narrow: [2, 5] },
};

// Forklaringen per tjeneste. Avhengigheter, data og tider legges til fra koden.
export const SERVICES = {
  'hofstadnet-app': { does: 'Ett skall som viser Flylogg, Været og Status under /flylogg/, /vaeret/ og /status/, med felles meny, «I dag», søk og personvernsiden for hele appen.', owns: 'Ingen data og ingen database. Alt kommer fra tjenestene.' },
  'hofstadnet-web': { does: 'Den åpne bloggen, med sin egen personvernside. Sjekker seg selv hvert 5. minutt.', owns: 'Innleggene ligger i repoet. Ingen data om brukerne.' },
  flights: { does: 'Flylogg: turer, spor, startsteder, vinger, klubber og statistikk. Henter klubbturer og legger vær og luftrom på turene.', owns: 'Turer og brukere (D1 flights), klubbtabellene (D1 flights-ext), spor og bilder (R2).' },
  wx: { does: 'Været: henter målinger fra stasjonene hvert minutt, sjekker kvaliteten og viser kart, lister, kamera og flyvær.', owns: 'Stasjoner, kilder og målinger (D1 wx), rådata og kartfliser (R2).' },
  'wx-fc': { does: 'Varselmodulen: henter værmodeller, regner termikk og sounding, og måler treffsikkerheten mot målingene.', owns: 'Varsler, termikk og treffsikkerhet (D1 wx-fc). Ingen egen adresse: brukes av Været.' },
  'hofstadnet-status': { does: 'Status: åpen oversikt over oppe og nede, og Avansert for eieren med jobber, målinger, kostnad og logg.', owns: 'Rapportene fra tjenestene, egne sjekker og det som utløper (D1 hofstadnet-status).' },
  'hofstadnet-account': { does: 'Konto: hvem som får se hva. Personer, nivåer, tilgang per side, token og innstillinger som følger personen.', owns: 'Personer (bare hash av e-post), nivåer, tilganger, token (bare hash) og innstillinger (D1 hofstadnet-account).' },
  'hofstadnet-airspace': { does: 'Luftrom: henter soner og NOTAM, kontrollerer dem og gir dem til Flylogg og Været.', owns: 'Soner og NOTAM (D1 hofstadnet-airspace).' },
  'hofstadnet-token-rotator': { does: 'Fornyer Cloudflare-tokenene hver natt, skriver dem i GitHub-miljøene og melder til Status.', owns: 'Bare tilstanden for fornyingen (KV). Står i en egen Cloudflare-konto.' },
};

// Flytene. «Kall», «Til Status» og «Kopi» regnes av bindingene og offsite.json. «Innlogging» og «Innhenting» står her,
// fordi de går gjennom Access og ut til kildene, som ikke er bindinger.
const LOGIN = [
  ['browser', 'hofstadnet-app', '1 åpner siden'],
  ['browser', 'access', '2 logger inn med Google'],
  ['access', 'hofstadnet-app', '3 JWT'],
  ['hofstadnet-app', 'flights', '4'], ['hofstadnet-app', 'wx', '4'], ['hofstadnet-app', 'hofstadnet-status', '4'],
  ['flights', 'hofstadnet-account', '5 access()'], ['wx', 'hofstadnet-account', '5 access()'], ['hofstadnet-status', 'hofstadnet-account', '5 access()'],
];
const LOGIN_STEPS = [
  'Personen åpner app.hofstad.net eller en av sidene direkte.',
  'Access sender til Google, og personen logger inn der. Ingen passord hos oss.',
  'Access gir en signert JWT med e-postadressen. Hver tjeneste sjekker JWT-en selv.',
  'Den samlede siden sender forespørselen videre til tjenesten over bindingen.',
  'Tjenesten spør Konto om personen har tilgang og hvilke rettigheter. Svarer ikke Konto, slipper bare eieren inn.',
];
const HARVEST = [
  ['sources', 'wx', 'målinger'], ['sources', 'wx-fc', 'modeller'], ['sources', 'hofstadnet-airspace', 'soner, NOTAM'],
  ['sources', 'flights', 'klubbturer'], ['wx', 'wx-fc', 'stasjoner'], ['wx-fc', 'wx', 'varsel'],
  ['wx', 'flights', 'flydager'], ['flights', 'wx', 'vær til turen'], ['hofstadnet-airspace', 'flights', 'luftrom'], ['hofstadnet-airspace', 'wx', 'luftrom'],
];
const HARVEST_STEPS = [
  'Været henter målinger fra kildene med takten hver kilde tåler, og lagrer timeverdier.',
  'Varselmodulen henter værmodellene, regner termikk og sammenligner varselet med målingene etterpå.',
  'Luftrom henter soner og NOTAM, Norden daglig og resten ukentlig, og kontrollerer dem.',
  'Flylogg henter klubbturene og spør Været og Luftrom om vær og soner for turene.',
  'Været får antall piloter, lengste tur og høyeste termikktopp per startsted og dag fra Flylogg, uten navn.',
];

const DISPLAY = (name) => NODES[name]?.title || name;

function edgesFromCode(workers, offsite) {
  const call = [], status = [], copy = [];
  for (const w of workers) {
    for (const s of w.services) {
      const e = { from: w.name, to: s.service, label: s.entrypoint ? `${s.entrypoint}` : 'fetch' };
      if (s.service === 'hofstadnet-status' && s.entrypoint === 'StatusIngest') status.push({ ...e, label: 'rapport' });
      else call.push(e);
    }
    for (const h of w.http) if (h.to.split('/')[0] === 'status.hofstad.net') status.push({ from: w.name, to: 'hofstadnet-status', label: 'rapport (HTTPS)' });
  }
  for (const o of offsite) {
    const w = workers.find((x) => x.repo === o.name && x.r2.some((b) => b.name === o.bucket));
    if (w) copy.push({ from: w.name, to: 'github', label: o.bucket });
  }
  if (copy.length) copy.push({ from: 'github', to: 'offsite', label: 'kryptert, hver natt' });
  return { call, status, copy };
}

// Datamodellen: de viktigste tingene per tjeneste, med tabellene de står i. Koblinger med kolonne sjekkes av testen.
export const ENTITIES = [
  { id: 'person', svc: 'hofstadnet-account', title: 'Person', table: 'people', note: 'hash av e-post, nivå' },
  { id: 'level', svc: 'hofstadnet-account', title: 'Nivå', table: 'levels', note: 'Basic, Premium, VIP, Admin' },
  { id: 'grant', svc: 'hofstadnet-account', title: 'Tilgang', table: 'grants', note: 'unntak per person' },
  { id: 'token', svc: 'hofstadnet-account', title: 'Token', table: 'tokens', note: 'bare hash' },
  { id: 'pref', svc: 'hofstadnet-account', title: 'Innstilling', table: 'prefs', note: 'favoritter, område' },

  { id: 'user', svc: 'flights', title: 'Pilot', table: 'users', note: 'bruker i Flylogg' },
  { id: 'flight', svc: 'flights', title: 'Tur', table: 'flights', note: 'dato, synlighet, data' },
  { id: 'track', svc: 'flights', title: 'Spor', store: 'R2 flights-tracks', note: 'IGC per tur' },
  { id: 'place', svc: 'flights', title: 'Startsted', table: 'places', note: 'navn, sted, kommune' },
  { id: 'wing', svc: 'flights', title: 'Vinge', table: 'kv', note: 'pilotens utstyr' },
  { id: 'club', svc: 'flights', title: 'Klubb', table: 'clubs', note: 'navn, logo' },
  { id: 'extpilot', svc: 'flights', title: 'Klubbpilot', table: 'ext_pilots', note: 'bare for eieren' },
  { id: 'extflight', svc: 'flights', title: 'Klubbtur', table: 'ext_flights', note: 'bare for eieren' },

  { id: 'source', svc: 'wx', title: 'Kilde', table: 'sources', note: 'navn kommer fra D1' },
  { id: 'station', svc: 'wx', title: 'Stasjon', table: 'stations', note: 'posisjon, høyde' },
  { id: 'feed', svc: 'wx', title: 'Henting', table: 'feeds', note: 'format, takt' },
  { id: 'obs', svc: 'wx', title: 'Måling', table: 'obs_hour', note: 'vind, kast, temp' },
  { id: 'camera', svc: 'wx', title: 'Kamera', table: 'cameras', note: 'bilder siste døgn' },

  { id: 'point', svc: 'wx-fc', title: 'Varselpunkt', table: 'fc_points', note: 'stasjon eller sted' },
  { id: 'fcday', svc: 'wx-fc', title: 'Varsel', table: 'fc_day', note: 'per modell og dag' },
  { id: 'thermal', svc: 'wx-fc', title: 'Termikk', table: 'fc_thermal', note: 'topp, base, w*' },
  { id: 'verify', svc: 'wx-fc', title: 'Treffsikkerhet', table: 'fc_verify', note: 'varsel mot måling' },
  { id: 'klaff', svc: 'wx-fc', title: 'Flydag', table: 'fc_klaff_days', note: 'piloter, km, topp' },

  { id: 'zone', svc: 'hofstadnet-airspace', title: 'Sone', table: 'zones', note: 'land, høyder' },
  { id: 'notam', svc: 'hofstadnet-airspace', title: 'NOTAM', table: 'notams', note: 'tid, område' },

  { id: 'report', svc: 'hofstadnet-status', title: 'Rapport', table: 'reports', note: 'fra hver tjeneste' },
  { id: 'probe', svc: 'hofstadnet-status', title: 'Sjekk', table: 'probe_hour', note: 'oppe, svartid' },
  { id: 'expiry', svc: 'hofstadnet-status', title: 'Utløp', table: 'expiry', note: 'nøkler, domener' },
];

// Koblingene. col er kolonnen i tabellen til from som peker til to. Uten col går koblingen gjennom JSON i data eller
// over RPC mellom tjenestene (cross).
export const LINKS = [
  { from: 'person', to: 'level', col: 'level', n: 'mange–1' },
  { from: 'grant', to: 'person', col: 'person_id', n: 'mange–1' },
  { from: 'token', to: 'person', col: 'person_id', n: 'mange–1' },
  { from: 'pref', to: 'person', col: 'person_id', n: 'mange–1' },
  { from: 'flight', to: 'user', col: 'owner', n: 'mange–1' },
  { from: 'track', to: 'flight', n: '1–1', via: 'nøkkel t/<tur>' },
  { from: 'flight', to: 'place', n: 'mange–1', via: 'startsted i data' },
  { from: 'flight', to: 'wing', n: 'mange–1', via: 'vinge i data' },
  { from: 'wing', to: 'user', col: 'user_id', n: 'mange–1' },
  { from: 'user', to: 'club', col: 'club', n: 'mange–1' },
  { from: 'extflight', to: 'extpilot', col: 'pilot_id', n: 'mange–1' },
  { from: 'extpilot', to: 'user', col: 'linked_user', n: '1–1', via: 'koblet pilot' },
  { from: 'feed', to: 'station', col: 'station', n: 'mange–1' },
  { from: 'obs', to: 'station', col: 'station', n: 'mange–1' },
  { from: 'camera', to: 'station', col: 'station', n: 'mange–1' },
  { from: 'station', to: 'source', n: 'mange–1', via: 'kilde i oppsettet' },
  { from: 'fcday', to: 'point', col: 'point', n: 'mange–1' },
  { from: 'thermal', to: 'point', col: 'point', n: 'mange–1' },
  { from: 'verify', to: 'point', col: 'point', n: 'mange–1' },
  // På tvers av tjenestene: ingen felles database, bare RPC eller samme nøkkel
  { from: 'user', to: 'person', cross: true, via: 'samme hash av e-post' },
  { from: 'point', to: 'station', cross: true, via: 'stasjonens id' },
  { from: 'verify', to: 'obs', cross: true, via: 'måling over RPC' },
  { from: 'klaff', to: 'flight', cross: true, via: 'sammendrag uten navn' },
  { from: 'flight', to: 'zone', cross: true, via: 'soner langs sporet' },
];

// Plassene i datamodellen: hver tjeneste er en gruppe med tingene under hverandre, stablet i kolonner.
export const GROUPS = {
  wide: [['hofstadnet-account', 'hofstadnet-airspace'], ['flights'], ['wx'], ['wx-fc', 'hofstadnet-status']],
  narrow: [['hofstadnet-account', 'flights', 'hofstadnet-airspace'], ['wx', 'wx-fc', 'hofstadnet-status']],
};

const cronText = (c) => {
  const [m, h, dom, , dow] = c.split(' ');
  if (c === '* * * * *') return 'hvert minutt';
  if (/^\*\/\d+$/.test(m) && h === '*') return `hvert ${m.slice(2)}. minutt`;
  if (/^\d+$/.test(m) && h === '*') return 'hver time';
  if (/^\d+$/.test(m) && /^\*\/\d+$/.test(h)) return `hver ${h.slice(2)}. time`;
  if (/^\d+$/.test(m) && /^\d+$/.test(h) && dom === '*' && dow === '*') return `hver natt ${h.padStart(2, '0')}:${m.padStart(2, '0')} UTC`;
  if (/^\d+$/.test(m) && /^\d+$/.test(h) && dow !== '*') return `ukentlig ${h.padStart(2, '0')}:${m.padStart(2, '0')} UTC`;
  return c;
};

// meta: { at, commits, from } fra hentingen hver natt (src/arkitektur-fetch.js), eller reserven i repoet
export function architecture(data = generated, meta = { from: 'reserve' }) {
  const workers = data.workers;
  const edges = edgesFromCode(workers, data.offsite || []);
  const nodes = Object.entries(NODES).map(([id, n]) => {
    const w = workers.find((x) => x.name === id);
    const badges = w ? [
      ...w.d1.map(() => 'D1'), ...w.r2.map(() => 'R2'), ...w.kv.map(() => 'KV'),
    ] : [];
    return { id, ...n, worker: Boolean(w), badges };
  });
  const services = workers.map((w) => ({
    id: w.name, title: DISPLAY(w.name), repo: w.repo, dir: w.dir, domains: w.domains,
    does: SERVICES[w.name]?.does || '', owns: SERVICES[w.name]?.owns || '',
    uses: w.services.map((s) => ({ id: s.service, title: DISPLAY(s.service), via: s.entrypoint || 'fetch' })),
    usedBy: workers.filter((x) => x.services.some((s) => s.service === w.name)).map((x) => ({ id: x.name, title: DISPLAY(x.name) })),
    stores: [...w.d1.map((d) => `D1 ${d.name}`), ...w.r2.map((b) => `R2 ${b.name}`), ...w.kv.map(() => 'KV')],
    when: [...new Set(w.crons.map(cronText))],
    rpc: w.entrypoints,
    tables: Object.entries(w.tables).map(([name, t]) => ({ name, db: t.db, cols: t.cols })),
  }));
  const jobs = data.workflows.map((j) => ({ name: j.name, repo: j.repo, when: j.crons.map(cronText) }));
  const flows = [
    { id: 'kall', title: 'Kall mellom tjenestene', note: 'Fra service bindings i wrangler.jsonc. Ingen tjeneste leser en annens database.', edges: edges.call },
    { id: 'innlogging', title: 'Innlogging', steps: LOGIN_STEPS, edges: LOGIN.map(([from, to, label]) => ({ from, to, label })) },
    { id: 'innhenting', title: 'Innhenting av data', steps: HARVEST_STEPS, edges: HARVEST.map(([from, to, label]) => ({ from, to, label })) },
    { id: 'status', title: 'Til Status', note: 'Hver tjeneste sender en rapport med noen minutters mellomrom. Stille i 15 minutter gir «stille».', edges: edges.status },
    { id: 'kopi', title: 'Sikkerhetskopi', note: 'Tjenestene tar kopi av D1 til egen bøtte i R2. Operations henter den hver natt, krypterer og legger den hos en annen leverandør.', edges: edges.copy },
  ];
  const entities = ENTITIES.map((e) => ({ ...e, svcTitle: DISPLAY(e.svc) }));
  // Det koden har fått som tegningen ikke kjenner, eller som er borte fra koden: vises øverst, så teksten her rettes
  const missing = [
    ...workers.filter((w) => !NODES[w.name] || !SERVICES[w.name]).map((w) => `Ny Worker uten tekst: ${w.name}`),
    ...ENTITIES.filter((e) => e.table && !workers.find((w) => w.name === e.svc)?.tables[e.table]).map((e) => `Tabellen ${e.table} (${e.title}) finnes ikke lenger`),
  ];
  return { meta, missing, nodes, flows, services, jobs, entities, links: LINKS, groups: GROUPS, titles: Object.fromEntries(GROUPS.wide.flat().map((k) => [k, DISPLAY(k)])) };
}
