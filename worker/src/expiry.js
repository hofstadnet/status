// Det som utløper (tokens, domenet, security.txt): lista ligger i tabellen expiry i databasen, ikke i et åpent repo,
// fordi den viser hvilke tokens som finnes, hvor de brukes og når de går ut. Bare eieren ser og endrer den (Avansert ›
// Avhengigheter). Ingen verdier, bare navn, bruk, fremgangsmåte og datoer.
//
// - seedExpiry: første gang, før lista finnes her, hentes den én gang fra expiry.json i hofstadnet/operations. Etter
//   det er tabellen fasit, og fila kan fjernes fra repoet.
// - notifyExpiry: én gang i døgnet sendes én e-post til eieren med det som utløper innen varslingsgrensen. Samme punkt
//   tas med igjen høyst én gang i uka (expiry.notified), til datoen er endret.
// Logger har bare antall, aldri navn eller adresser.

import { ensureSchema, getKv, putKv } from './store.js';

const RAW = 'https://raw.githubusercontent.com/hofstadnet/operations/HEAD/expiry.json';
const DAY = 864e5;
export const REPEAT_MS = 7 * DAY;
export const MAX_ITEMS = 200;
// Bare https-lenker, så en lenke i lista ikke kan kjøre kode i siden
const url = (v) => { const t = text(v, 500); if (!t) return null; try { const u = new URL(t); return u.protocol === 'https:' ? u.href : undefined; } catch { return undefined; } };
// Kommandoen beholder linjeskift og innrykk, men ikke andre kontrolltegn
const multi = (v, n) => (typeof v === 'string' && v.trim() ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, n) : null);
const text = (v, n) => (typeof v === 'string' && v.trim() ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n) : null);

const ensureExpiry = (db) => ensureSchema(db);

/** id av navnet: små bokstaver, tall og bindestrek. */
export const slug = (s) => String(s).toLowerCase().replace(/æ/g, 'ae').replace(/ø/g, 'o').replace(/å/g, 'a').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'punkt';

/** Kontrollerer et punkt fra skjemaet eller fra fila. Gir { item } eller { error }. */
export function cleanItem(x) {
  if (!x || typeof x !== 'object') return { error: 'Mangler punktet' };
  const name = text(x.name, 120);
  if (!name) return { error: 'Mangler navn' };
  let expires = null;
  if (x.expires != null && x.expires !== '') {
    if (typeof x.expires !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x.expires) || !Number.isFinite(Date.parse(x.expires))) return { error: 'Datoen skal være ÅÅÅÅ-MM-DD' };
    expires = x.expires;
  }
  const nd = x.notify_days == null || x.notify_days === '' ? 45 : Number(x.notify_days);
  if (!Number.isInteger(nd) || nd < 1 || nd > 365) return { error: 'Varslingsgrensen er hele dager, fra 1 til 365' };
  const id = typeof x.id === 'string' && /^[a-z0-9-]{1,60}$/.test(x.id) ? x.id : slug(name);
  const renew_url = url(x.renew_url), job_url = url(x.job_url);
  if (renew_url === undefined || job_url === undefined) return { error: 'Lenkene må begynne med https://' };
  return { item: { id, name, used_by: text(x.used_by, 300), renew: text(x.renew, 600), expires, notify_days: nd, note: text(x.note, 300),
    renew_url, command: multi(x.command, 3000), job_url, verify: text(x.verify, 600) } };
}

/** Lista med dager igjen, sortert med det som går ut først. */
export async function listExpiry(db, now = Date.now()) {
  await ensureExpiry(db);
  const { results } = await db.prepare('SELECT id, name, used_by, renew, expires, notify_days, note, renew_url, command, job_url, verify, updated, notified FROM expiry').all();
  return results.map((r) => {
    const t = r.expires ? Date.parse(r.expires) : NaN;
    return { ...r, days_left: Number.isFinite(t) ? Math.floor((t - now) / DAY) : null };
  }).sort((a, b) => (a.days_left ?? 1e9) - (b.days_left ?? 1e9) || a.name.localeCompare(b.name, 'nb'));
}

/** Lagrer et punkt. En ny dato nullstiller varslet, så neste grense varsles på nytt. */
export async function saveExpiry(db, x, now = Date.now()) {
  const c = cleanItem(x);
  if (c.error) return c;
  await ensureExpiry(db);
  const n = await db.prepare('SELECT COUNT(*) AS n FROM expiry WHERE id <> ?1').bind(c.item.id).first();
  if ((n?.n || 0) >= MAX_ITEMS) return { error: `Høyst ${MAX_ITEMS} punkter` };
  const i = c.item;
  await upsert(db, i, now).run();
  return { item: i };
}

function upsert(db, i, now) {
  return db.prepare(`INSERT INTO expiry (id, name, used_by, renew, expires, notify_days, note, renew_url, command, job_url, verify, updated, notified)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?9, ?10, ?11, ?12, ?8, NULL)
      ON CONFLICT (id) DO UPDATE SET name = ?2, used_by = ?3, renew = ?4, notify_days = ?6, note = ?7, updated = ?8,
        renew_url = ?9, command = ?10, job_url = ?11, verify = ?12,
        notified = CASE WHEN expiry.expires IS ?5 THEN expiry.notified ELSE NULL END, expires = ?5`)
    .bind(i.id, i.name, i.used_by, i.renew, i.expires, i.notify_days, i.note, now, i.renew_url, i.command, i.job_url, i.verify);
}

/**
 * Leser inn en fil fra «Last ned lista» (eller en med fremgangsmåten): punkter med samme id oppdateres, nye legges til,
 * og ingen slettes. Gir { saved, errors } der errors er punktene som ikke ble godtatt.
 */
export async function importExpiry(db, json, now = Date.now()) {
  const list = Array.isArray(json?.items) ? json.items : null;
  if (!list) return { error: 'Fila mangler items' };
  if (list.length > MAX_ITEMS) return { error: `Høyst ${MAX_ITEMS} punkter` };
  await ensureExpiry(db);
  const ok = [], errors = [];
  for (const x of list) { const c = cleanItem(x); if (c.error) errors.push({ name: text(x?.name, 120), error: c.error }); else ok.push(c.item); }
  const ids = new Set(ok.map((i) => i.id));
  const { results } = await db.prepare('SELECT id FROM expiry').all();
  if (new Set([...results.map((r) => r.id), ...ids]).size > MAX_ITEMS) return { error: `Høyst ${MAX_ITEMS} punkter` };
  if (ok.length) await db.batch(ok.map((i) => upsert(db, i, now)));
  return { saved: ok.length, errors };
}

export async function deleteExpiry(db, id) {
  await ensureExpiry(db);
  const r = await db.prepare('DELETE FROM expiry WHERE id = ?1').bind(String(id)).run();
  return { deleted: r.meta?.changes || 0 };
}

/**
 * Første gang: henter lista fra expiry.json i operations og legger den inn. Gjøres bare når tabellen er tom og den
 * ikke er hentet før (app_kv «expiry_seeded»). Finnes ikke fila (404), er det ingenting å hente.
 */
export async function seedExpiry(db, { fetcher = fetch, now = Date.now() } = {}) {
  await ensureExpiry(db);
  if (await getKv(db, 'expiry_seeded')) return { skipped: 'hentet før' };
  const n = await db.prepare('SELECT COUNT(*) AS n FROM expiry').first();
  if (n?.n) { await putKv(db, 'expiry_seeded', { at: now, items: 0 }); return { skipped: 'har punkter' }; }
  const r = await fetcher(RAW, { headers: { 'User-Agent': 'hofstadnet-status', Accept: 'application/json' } });
  if (r.status === 404) { await putKv(db, 'expiry_seeded', { at: now, items: 0 }); return { seeded: 0 }; }
  if (!r.ok) throw new Error(`expiry ${r.status}`);
  const json = await r.json();
  const items = (Array.isArray(json?.items) ? json.items : []).slice(0, MAX_ITEMS).map(cleanItem).filter((c) => c.item).map((c) => c.item);
  const seen = new Set();
  const rows = items.filter((i) => { while (seen.has(i.id)) i.id = (i.id + '-2').slice(-60); seen.add(i.id); return true; });
  if (rows.length) {
    await db.batch(rows.map((i) => db.prepare(`INSERT OR IGNORE INTO expiry (id, name, used_by, renew, expires, notify_days, note, updated)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`).bind(i.id, i.name, i.used_by, i.renew, i.expires, i.notify_days, i.note, now)));
  }
  await putKv(db, 'expiry_seeded', { at: now, items: rows.length });
  return { seeded: rows.length };
}

/** Punktene som skal med i varslet nå: innenfor grensen (eller utløpt) og ikke varslet den siste uka. */
export function dueItems(items, now = Date.now()) {
  return items.filter((i) => i.days_left != null && i.days_left <= i.notify_days && (!i.notified || now - i.notified >= REPEAT_MS));
}

/** Teksten i e-posten. */
export function expiryText(due, site) {
  const lines = due.map((i) => `- ${i.name}: ${i.days_left < 0 ? `utløpt ${i.expires}` : `utløper ${i.expires} (${i.days_left} dager)`}`
    + (site ? `\n  Slik fornyer du: ${site}#/avansert/avhengigheter?punkt=${i.id}` : i.renew ? `\n  Fornyes: ${i.renew}` : ''));
  return ['Dette utløper snart:', '', ...lines, '', 'Lenken åpner punktet med lenken dit det lages, kommandoen og jobben som kjøres etterpå.',
    'Når det er fornyet, setter du ny dato der. Da stopper varslet.'].join('\n').trim() + '\n';
}

/** Mottakeren: ALERT_TO, ellers den første eieradressen. */
const recipient = (env) => String(env.ALERT_TO || env.OWNER_EMAIL || '').split(',')[0].trim();

/** Sender varslet som venter, eller et testvarsel. Gir { sent }, { test } eller { skipped } med grunnen. */
export async function notifyExpiry(env, { now = Date.now(), test = false } = {}) {
  const to = recipient(env);
  if (!env.EMAIL || !to || !env.ALERT_FROM) return { skipped: 'ikke satt opp' };
  const site = env.STATUS_HOSTNAME ? `https://${env.STATUS_HOSTNAME}/` : null;
  if (test) {
    await env.EMAIL.send({ from: env.ALERT_FROM, to, subject: 'Status: TESTVARSEL',
      text: 'Dette er et testvarsel fra statussiden. Varsler om det som utløper, kommer fram. Du trenger ikke gjøre noe.\n' });
    return { test: true };
  }
  const due = dueItems(await listExpiry(env.STATUS_DB, now), now);
  if (!due.length) return { sent: 0 };
  const subject = due.length === 1 ? `Status: ${due[0].name} utløper snart` : `Status: ${due.length} ting utløper snart`;
  await env.EMAIL.send({ from: env.ALERT_FROM, to, subject: subject.slice(0, 120), text: expiryText(due, site) });
  await env.STATUS_DB.batch(due.map((i) => env.STATUS_DB.prepare('UPDATE expiry SET notified = ?1 WHERE id = ?2').bind(now, i.id)));
  return { sent: due.length };
}
