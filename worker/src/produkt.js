// Status som del av den samlede siden (app.hofstad.net): meny, kort og søk etter kontrakten i hofstadnet/app
// (docs/produkt.md, beslutning 0003). Skallet henter /status/api/produkt/v1/… over bindingen og bygger menyen, «I dag»
// og søket av svarene.
//
// - Svarene ligger under /api/, så Access står foran, og Workeren sjekker innloggingen selv (src/access.js).
// - Alle som er logget inn, får det samme som den åpne oversikten viser: oppe, problem eller nede per side.
// - Bare eieren får det Avansert viser: fanene, tjenestene som ikke er åpne, og det som snart utløper.
// - Varsler (kontrakten varsler, kategorien «drift» i Konto): bare eieren, alarmene fra src/alarms.js.
// - Bare tekst og tall. Søketeksten logges aldri.

import { openStatus, services } from './read.js';
import { listExpiry } from './expiry.js';
import { alarmsView } from './alarms.js';

export const PREFIX = '/api/produkt/v1/';
export const isProduktPath = (p) => p.startsWith(PREFIX);

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': status === 200 ? 'private, max-age=60' : 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Cf-Access-Jwt-Assertion' },
});

// Fanene i Avansert (public/app.js), i samme rekkefølge som der, alle sammen (sidemenyen erstatter faneraden). Adressene er relative til delen. icon er navnet på
// ikonet i fellespakken (konto/shell/v1/icons.js), og group overskriften i sidemenyen (app docs/produkt.md).
const ADVANCED = [
  { id: 'tjenester', label: 'Tjenester', href: '#/avansert', icon: 'liste', group: 'Avansert' },
  { id: 'jobber', label: 'Jobber', href: '#/avansert/jobber', icon: 'tid', group: 'Avansert' },
  { id: 'malinger', label: 'Målinger', href: '#/avansert/malinger', icon: 'graf', group: 'Avansert' },
  { id: 'kostnad', label: 'Bruk og kostnad', href: '#/avansert/kostnad', icon: 'graf', group: 'Avansert' },
  { id: 'avhengigheter', label: 'Avhengigheter', href: '#/avansert/avhengigheter', icon: 'stjerne', group: 'Avansert' },
  { id: 'logg', label: 'Logg', href: '#/avansert/logg', icon: 'logg', group: 'Avansert' },
  { id: 'api', label: 'API', href: '#/avansert/api', icon: 'innstillinger', group: 'Avansert' },
  { id: 'arkitektur', label: 'Arkitektur', href: '#/avansert/arkitektur', icon: 'kart', group: 'Avansert' },
];
const OVERVIEW = { id: 'oversikt', label: 'Oversikt', href: '#/', icon: 'status', group: 'Drift' };

// Navnene på tjenestene som bare vises i Avansert
const HIDDEN_NAMES = { airspace: 'Luftrom', account: 'Konto' };

const TONE = { up: 'ok', degraded: 'warn', down: 'bad', unknown: 'calm' };
const LEVEL_TEXT = { up: 'I orden', degraded: 'Problem', down: 'Nede', unknown: 'Ukjent' };

/** Menyen. Høyst 12 punkter (fellespakken tar 14), ingen pluss-knapp. */
export function menu(viewer) {
  return { v: 1, items: viewer?.owner ? [OVERVIEW, ...ADVANCED] : [OVERVIEW] };
}

/** Driftskortet av den åpne oversikten (src/open.js). */
export function driftCard(open) {
  const level = open?.overall && TONE[open.overall] ? open.overall : 'unknown';
  const groups = Array.isArray(open?.groups) ? open.groups : [];
  const bad = groups.filter((g) => g.level === 'down' || g.level === 'degraded');
  let note;
  if (level === 'up') note = 'Alle sidene virker';
  else if (level === 'unknown') note = open?.last_known ? `Ingen ferske sjekker. Sist: ${LEVEL_TEXT[open.last_known] || 'ukjent'}` : 'Ingen ferske sjekker';
  else note = bad.length ? `${LEVEL_TEXT[level]}: ${bad.map((g) => String(g.name)).join(', ')}` : LEVEL_TEXT[level];
  const card = { id: 'drift', title: 'Drift', kind: 'status', tone: TONE[level], note: note.slice(0, 120), href: '#/',
    priority: level === 'down' ? 90 : level === 'degraded' ? 70 : level === 'unknown' ? 30 : 10 };
  if (level === 'down') Object.assign(card, { hero: true, action: { label: 'Se status', href: '#/' } });
  return card;
}

/** Det som utløper innenfor varslingsgrensen, eller er utløpt (bare eieren). Null når ingenting haster. */
export function expiryCard(items) {
  const due = (items || []).filter((i) => i.days_left != null && i.days_left <= (i.notify_days ?? 45));
  if (!due.length) return null;
  const soonest = due[0].days_left;
  return {
    id: 'utloper', title: 'Utløper snart', kind: 'list', href: '#/avansert/avhengigheter',
    priority: soonest < 0 ? 85 : soonest <= 7 ? 75 : 40,
    rows: due.slice(0, 5).map((i) => ({
      label: String(i.name).slice(0, 80),
      value: i.days_left < 0 ? 'utløpt' : i.days_left === 0 ? 'i dag' : `${i.days_left} d`,
      tone: i.days_left <= 7 ? 'bad' : 'warn',
    })),
  };
}

/** Kortene til «I dag». Høyst 3, og høyst ett med hero. */
export function cards(viewer, open, expiry) {
  const list = [driftCard(open)];
  if (viewer?.owner) { const e = expiryCard(expiry); if (e) list.push(e); }
  return { v: 1, cards: list.slice(0, 3) };
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/æ/g, 'ae').replace(/ø/g, 'o').replace(/å/g, 'a');

/** Søket: sidene i oversikten for alle, og fanene, de skjulte tjenestene og det som utløper for eieren. Høyst 8 treff. */
export function search(viewer, q, open, expiry, hidden = []) {
  const n = norm(q).trim();
  const hits = [];
  const add = (label, hit) => { if (hits.length < 8 && norm(label).includes(n)) hits.push({ label: String(label).slice(0, 80), ...hit }); };
  for (const g of open?.groups || []) add(g.name, { kind: 'tjeneste', sub: `Status · ${LEVEL_TEXT[g.level] || 'Ukjent'}`, href: '#/' });
  if (viewer?.owner) {
    for (const s of hidden) add(HIDDEN_NAMES[s] || s, { kind: 'tjeneste', sub: 'Status · Avansert', href: '#/avansert/jobber' });
    for (const t of ADVANCED) add(t.label, { kind: 'side', sub: 'Status · Avansert', href: t.href });
    for (const i of expiry || []) add(i.name, { kind: 'utløp', sub: i.days_left == null ? 'Utløper ikke' : i.days_left < 0 ? 'Utløpt' : `Utløper om ${i.days_left} d`, href: `#/avansert/avhengigheter?punkt=${encodeURIComponent(i.id)}` });
  }
  return { v: 1, hits };
}

/** Varsler på Konto (kategorien «drift»): alarmene som står åpne, det som er sendt først. Bare eieren, høyst 20. */
export function alerts(viewer, alarms) {
  if (!viewer?.owner) return { v: 1, part: 'status', items: [] };
  const rank = { bad: 0, warn: 1, calm: 2 };
  // En jobb som venter på første kjøring, er ikke en alarm før ventetiden er ute (due i alarmsView)
  const items = (alarms || []).filter((a) => !(a.wait_first && !a.due)).slice().sort((a, b) => (rank[a.tone] ?? 2) - (rank[b.tone] ?? 2) || (a.since < b.since ? -1 : 1)).slice(0, 20)
    .map((a) => ({ id: String(a.key).replace(/[^a-z0-9-]+/gi, '-').slice(0, 80), category: 'drift', title: String(a.title).slice(0, 120),
      due: String(a.since || '').slice(0, 10) || null, tone: a.tone === 'bad' ? 'bad' : a.tone === 'calm' ? 'calm' : 'warn', note: String(a.note || '').slice(0, 200), href: a.href || '#/avansert' }));
  return { v: 1, part: 'status', items };
}

const loaders = {
  open: (env) => openStatus(env),
  expiry: (env) => listExpiry(env.STATUS_DB),
  alarms: (env) => alarmsView(env, services(env)),
};

/**
 * GET /api/produkt/v1/meny, kort og sok?q=. viewer er { email, owner } fra src/access.js, eller null.
 * load kan byttes ut i testene.
 */
export async function produkt(req, env, viewer, load = loaders) {
  if (!viewer) return json({ error: 'Ikke innlogget' }, 401);
  if (req.method !== 'GET') return json({ error: 'Ikke tillatt' }, 405);
  const url = new URL(req.url);
  const what = url.pathname.slice(PREFIX.length);
  if (what === 'meny') return json(menu(viewer));
  if (what === 'kort') {
    const [open, expiry] = await Promise.all([load.open(env), viewer.owner ? load.expiry(env) : null]);
    return json(cards(viewer, open, expiry));
  }
  if (what === 'varsler') return json(alerts(viewer, viewer.owner ? await load.alarms(env) : []));
  if (what === 'sok') {
    const q = (url.searchParams.get('q') || '').slice(0, 100);
    if (q.trim().length < 2) return json({ error: 'Søket må ha minst 2 tegn' }, 400);
    const [open, expiry] = await Promise.all([load.open(env), viewer.owner ? load.expiry(env) : null]);
    const shown = new Set((open?.groups || []).map((g) => g.id));
    return json(search(viewer, q, open, expiry, services(env).filter((s) => !shown.has(s))));
  }
  return json({ error: 'Ikke funnet' }, 404);
}
