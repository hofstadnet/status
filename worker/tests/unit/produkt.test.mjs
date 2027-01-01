// Meny, kort og søk til den samlede siden, sjekket mot kontrakten i hofstadnet/app (docs/produkt.md).
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { produkt, menu, cards, search, driftCard, expiryCard } from '../../src/produkt.js';

const TONES = ['ok', 'warn', 'bad', 'calm'];
const relative = (h) => typeof h === 'string' && h.length > 0 && !h.startsWith('/') && !/^[a-z][a-z0-9+.-]*:/i.test(h);
const text = (s) => typeof s === 'string' && s.length > 0 && s.length <= 120;

/** Reglene i kontrakten, så et svar som ikke passer, stopper testen. */
function checkMenu(b) {
  assert.equal(b.v, 1);
  assert.ok(Array.isArray(b.items) && b.items.length <= 12);
  assert.ok(b.items.filter((i) => i.primary).length <= 1);
  for (const i of b.items) { assert.match(i.id, /^[a-z0-9-]{1,40}$/); assert.ok(text(i.label)); assert.ok(relative(i.href), i.href); if (i.group != null) assert.ok(text(i.group)); if (i.icon != null) assert.match(i.icon, /^[a-z]{2,20}$/); }
  assert.equal(new Set(b.items.map((i) => i.id)).size, b.items.length);
}
function checkCards(b) {
  assert.equal(b.v, 1);
  assert.ok(Array.isArray(b.cards) && b.cards.length <= 3);
  assert.ok(b.cards.filter((c) => c.hero).length <= 1);
  for (const c of b.cards) {
    assert.match(c.id, /^[a-z0-9-]{1,40}$/); assert.ok(text(c.title)); assert.ok(relative(c.href));
    assert.ok(Number.isInteger(c.priority) && c.priority >= 0 && c.priority <= 100);
    assert.ok(['list', 'stat', 'status'].includes(c.kind));
    if (c.kind === 'list') { assert.ok(c.rows.length >= 1 && c.rows.length <= 5); for (const r of c.rows) { assert.ok(text(r.label)); assert.ok(text(r.value)); if (r.tone) assert.ok(TONES.includes(r.tone)); } }
    if (c.kind === 'status') { assert.ok(TONES.includes(c.tone)); assert.ok(text(c.note)); }
    if (c.action) { assert.ok(c.hero); assert.ok(text(c.action.label)); assert.ok(relative(c.action.href)); }
  }
}
function checkHits(b) {
  assert.equal(b.v, 1);
  assert.ok(Array.isArray(b.hits) && b.hits.length <= 8);
  for (const h of b.hits) { assert.ok(text(h.kind)); assert.ok(text(h.label)); assert.ok(text(h.sub)); assert.ok(relative(h.href)); }
}

const open = (overall, levels = {}) => ({
  overall, last_known: null,
  groups: [
    { id: 'hofstad', name: 'hofstad.net', level: levels.hofstad || 'up' },
    { id: 'flights', name: 'Flylogg', level: levels.flights || 'up' },
    { id: 'wx', name: 'Været', level: levels.wx || 'up' },
  ],
});
const expiry = [
  { id: 'token-a', name: 'Token A', days_left: -2, notify_days: 45 },
  { id: 'token-b', name: 'Token B', days_left: 5, notify_days: 45 },
  { id: 'token-c', name: 'Token C', days_left: 200, notify_days: 45 },
  { id: 'domenet', name: 'Domenet', days_left: null, notify_days: 45 },
];
const owner = { email: 'eier@example.invalid', owner: true };
const user = { email: 'bruker@example.invalid', owner: false };
const env = { SERVICES: 'flights,wx,airspace,account' };
const load = { open: async () => open('degraded', { wx: 'degraded' }), expiry: async () => expiry };
const get = (path) => new Request(`https://status.example.invalid/api/produkt/v1/${path}`);

test('uten innlogging: 401, og ingenting fra dataene', async () => {
  let asked = false;
  const r = await produkt(get('kort'), env, null, { open: async () => { asked = true; }, expiry: async () => { asked = true; } });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  assert.equal(asked, false);
});

test('menyen: Oversikt for alle, fanene i Avansert bare for eieren', () => {
  checkMenu(menu(user)); checkMenu(menu(owner));
  assert.deepEqual(menu(user).items.map((i) => i.id), ['oversikt']);
  assert.ok(menu(owner).items.some((i) => i.id === 'logg'));
  // Hver fane i Avansert (public/index.html) står i menyen til eieren, så ingen bare nås fra faneraden
  const tabs = [...readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8').matchAll(/<a href="(#\/avansert[^"]*)" data-tab=/g)].map((m) => m[1]);
  assert.ok(tabs.length >= 8);
  assert.deepEqual(menu(owner).items.filter((i) => i.group === 'Avansert').map((i) => i.href), tabs);
});

test('svarene følger kontrakten og mellomlagres privat i 60 s', async () => {
  for (const viewer of [user, owner]) {
    const m = await produkt(get('meny'), env, viewer, load);
    assert.equal(m.status, 200);
    assert.equal(m.headers.get('Cache-Control'), 'private, max-age=60');
    checkMenu(await m.json());
    checkCards(await (await produkt(get('kort'), env, viewer, load)).json());
    checkHits(await (await produkt(get('sok?q=to'), env, viewer, load)).json());
  }
});

test('kortene: drift for alle, det som utløper bare for eieren', () => {
  const u = cards(user, open('up'), expiry);
  assert.deepEqual(u.cards.map((c) => c.id), ['drift']);
  const o = cards(owner, open('up'), expiry);
  checkCards(o);
  assert.deepEqual(o.cards.map((c) => c.id), ['drift', 'utloper']);
  assert.deepEqual(o.cards[1].rows.map((r) => [r.label, r.value]), [['Token A', 'utløpt'], ['Token B', '5 d']]);
  assert.equal(expiryCard([expiry[2], expiry[3]]), null);
});

test('driftkortet: tonen og teksten følger oversikten, hero bare når noe er nede', () => {
  assert.equal(driftCard(open('up')).tone, 'ok');
  assert.equal(driftCard(open('up')).hero, undefined);
  const d = driftCard(open('degraded', { wx: 'degraded' }));
  assert.equal(d.tone, 'warn'); assert.equal(d.note, 'Problem: Været'); assert.equal(d.hero, undefined);
  const n = driftCard(open('down', { flights: 'down' }));
  assert.equal(n.tone, 'bad'); assert.equal(n.hero, true); assert.ok(n.priority > d.priority);
  assert.equal(driftCard(null).tone, 'calm');
  checkCards({ v: 1, cards: [n] });
});

test('søket: sidene for alle, tjenestene bak Avansert og utløp bare for eieren', async () => {
  assert.deepEqual(search(user, 'vaer', open('up'), null).hits.map((h) => h.label), ['Været']);
  assert.deepEqual(search(user, 'token', open('up'), null).hits, []);
  assert.deepEqual(search(user, 'luft', open('up'), null, ['airspace']).hits, []);
  assert.deepEqual(search(owner, 'luft', open('up'), expiry, ['airspace']).hits.map((h) => h.label), ['Luftrom']);
  const t = search(owner, 'token', open('up'), expiry);
  assert.equal(t.hits.length, 3);
  assert.equal(t.hits[0].href, '#/avansert/avhengigheter?punkt=token-a');
  const r = await produkt(get('sok?q=luft'), env, owner, load);
  assert.deepEqual((await r.json()).hits.map((h) => h.label), ['Luftrom']);
});

test('søket: minst 2 tegn, bare GET, ukjente stier gir 404', async () => {
  assert.equal((await produkt(get('sok?q=a'), env, owner, load)).status, 400);
  assert.equal((await produkt(get('sok'), env, owner, load)).status, 400);
  assert.equal((await produkt(new Request('https://status.example.invalid/api/produkt/v1/meny', { method: 'POST' }), env, owner, load)).status, 405);
  assert.equal((await produkt(get('annet'), env, owner, load)).status, 404);
});

test('viewerFor gir alle innloggede, userFor fortsatt bare eieren', async () => {
  const { viewerFor, userFor } = await import('../../src/access.js');
  const req = new Request('http://localhost/api/produkt/v1/meny');
  const e = { DEV_USER: 'bruker@example.invalid', OWNER_EMAIL: 'eier@example.invalid' };
  assert.deepEqual(await viewerFor(req, e), { email: 'bruker@example.invalid', owner: false });
  assert.equal(await userFor(req, e), null);
  assert.equal(await viewerFor(new Request('https://status.example.invalid/api/produkt/v1/meny'), e), null);
  assert.deepEqual(await userFor(req, { ...e, DEV_USER: 'eier@example.invalid' }), { email: 'eier@example.invalid', owner: true });
});

test('varsler: alarmene i kategorien drift bare for eieren, og de spør ikke databasen for andre', async () => {
  let asked = 0;
  const alarms = async () => { asked++; return [{ key: 'job:luft:soner:stopped', tone: 'bad', title: 'Jobben «soner» i Luftrom har stoppet', note: 'Sist kjørt 28.12.', href: '#/avansert/jobber', since: '2026-12-29T00:00:00.000Z' }]; };
  const u = await (await produkt(get('varsler'), env, user, { ...load, alarms })).json();
  assert.deepEqual(u, { v: 1, part: 'status', items: [] });
  assert.equal(asked, 0);
  const o = await (await produkt(get('varsler'), env, owner, { ...load, alarms })).json();
  assert.equal(o.items.length, 1);
  assert.deepEqual(Object.keys(o.items[0]).sort(), ['category', 'due', 'href', 'id', 'note', 'title', 'tone']);
  assert.equal(o.items[0].category, 'drift'); assert.equal(o.items[0].due, '2026-12-29'); assert.match(o.items[0].id, /^[a-z0-9-]+$/i);
});
