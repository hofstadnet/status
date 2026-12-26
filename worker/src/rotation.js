// Rapportene fra fornyeren (hofstadnet/token-rotator), som fornyer Cloudflare-tokenene hver natt fra en egen konto.
// Fornyeren kan ikke bruke service binding på tvers av kontoer, så den sender til POST /ingest/rotation, signert med
// HMAC-SHA256 over «tidspunkt.innhold» med ROTATION_REPORT_KEY. Stien står utenfor /api/, så Access ikke står foran.
//
// - Rapporten renses: bare tokennavn, repo, datoer, dager igjen og resultat. Aldri verdier eller id-er.
// - Datoene legges i lista over det som utløper (src/expiry.js), så Avhengigheter alltid viser de nye.
// - Varsel på e-post: med en gang når en kjøring feiler (høyst én gang i døgnet), og kl. 07 UTC hvis det ikke har
//   kommet noen rapport på SILENT_HOURS, eller hvis siste kjøring feilet.
// Logger har bare antall og resultat.

import { ensureSchema, getKv, putKv } from './store.js';
import { saveExpiry } from './expiry.js';

export const PATH = '/ingest/rotation';
const DOCS = 'https://github.com/hofstadnet/token-rotator/blob/main/docs/drift.md';
export const SILENT_HOURS = 48;
export const MAX_BYTES = 32 * 1024;
export const MAX_SKEW_S = 600;
const LOG_KEEP = 60;
const NAME = /^[a-z0-9][a-z0-9-]{1,62}$/;
const RESULTS = ['ok', 'due', 'planned', 'renewed', 'failed'];
const MODES = ['on', 'plan', 'off'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Problemtekstene kommer fra fornyeren selv, men renses for adresser og lange id-er for sikkerhets skyld
const clean = (s) => String(s).replace(/https?:\/\/\S+/g, '[adresse]').replace(/[0-9a-f]{20,}/gi, '[id]').replace(/[\u0000-\u001f]/g, ' ').slice(0, 200);

/** Ren kopi av rapporten, eller null. */
export function cleanRotation(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || raw.schema !== 'hofstadnet-rotation/1') return null;
  const at = Date.parse(raw.at);
  if (!Number.isFinite(at) || at > now + 5 * 60e3 || at < now - 6 * 3600e3) return null;
  const tokens = (Array.isArray(raw.tokens) ? raw.tokens : []).slice(0, 100).filter((t) => NAME.test(t?.name || '') && RESULTS.includes(t?.result)).map((t) => ({
    name: t.name,
    repo: NAME.test(t.repo || '') ? t.repo : null,
    expires: DATE.test(t.expires || '') ? t.expires : null,
    days_left: Number.isInteger(t.days_left) && Math.abs(t.days_left) < 10000 ? t.days_left : null,
    result: t.result,
  }));
  return {
    at: new Date(at).toISOString(),
    ok: raw.ok === true,
    mode: MODES.includes(raw.mode) ? raw.mode : null,
    self: DATE.test(raw.self?.expires || '') ? { expires: raw.self.expires, renewed: raw.self.renewed === true } : null,
    tokens,
    problems: (Array.isArray(raw.problems) ? raw.problems : []).slice(0, 30).filter((p) => typeof p === 'string').map(clean),
  };
}

const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function signRotation(key, body, ts) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${ts}.${body}`))));
}
function same(a, b) {
  if (typeof a !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const reply = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

/** POST /ingest/rotation. deps.log(event, fields). */
export async function handleRotation(req, env, { now = Date.now(), log = () => {} } = {}) {
  if (req.method !== 'POST') return reply({ error: 'Ikke tillatt' }, 405);
  if (!env.ROTATION_REPORT_KEY) return reply({ error: 'Ikke funnet' }, 404);
  const ts = req.headers.get('X-Rotation-Timestamp') || '';
  const sig = req.headers.get('X-Rotation-Signature') || '';
  if (!/^\d{9,11}$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > MAX_SKEW_S) return reply({ error: 'Ugyldig' }, 401);
  const body = await req.text();
  if (body.length > MAX_BYTES) return reply({ error: 'For stor' }, 413);
  if (!same(sig, await signRotation(env.ROTATION_REPORT_KEY, body, ts))) return reply({ error: 'Ugyldig' }, 401);
  const db = env.STATUS_DB;
  await ensureSchema(db);
  // Samme rapport kan ikke sendes på nytt
  const last = await getKv(db, 'rotation_ts');
  if (last?.value != null && Number(ts) <= Number(last.value)) return reply({ error: 'Ugyldig' }, 401);
  let raw;
  try { raw = JSON.parse(body); } catch { return reply({ error: 'Ugyldig JSON' }, 400); }
  const r = cleanRotation(raw, now);
  if (!r) return reply({ error: 'Ugyldig rapport' }, 400);
  await putKv(db, 'rotation_ts', Number(ts));
  await putKv(db, 'rotation', { received: now, report: r });
  const prev = await getKv(db, 'rotation_log');
  const entry = { at: r.at, ok: r.ok, mode: r.mode, renewed: r.tokens.filter((t) => t.result === 'renewed').map((t) => t.name), failed: r.tokens.filter((t) => t.result === 'failed').map((t) => t.name), problems: r.problems.length };
  await putKv(db, 'rotation_log', [entry, ...(Array.isArray(prev?.value) ? prev.value : [])].slice(0, LOG_KEEP));
  // Datoene i Avhengigheter. Bare når fornyeren faktisk er på, så planen ikke flytter datoer.
  if (r.mode === 'on') {
    for (const t of r.tokens) {
      if (!t.expires) continue;
      await saveExpiry(db, { id: `rot-${t.name}`.slice(0, 60), name: `Cloudflare-token «${t.name}»`, used_by: t.repo ? `${t.repo} (GitHub Actions)` : null,
        renew: 'Fornyes automatisk hver natt av fornyeren (token-rotator). Du får e-post hvis den feiler.', expires: t.expires, notify_days: 21,
        renew_url: DOCS, verify: 'Avansert › Avhengigheter › Fornyeren viser siste kjøring. Datoen her flyttes av seg selv.' }, now);
    }
    if (r.self) {
      await saveExpiry(db, { id: 'rot-token-rotator', name: 'Fornyerens eget Cloudflare-token', used_by: 'token-rotator (egen konto)',
        renew: 'Byttes av fornyeren selv. Går det ut, lag et nytt oppstartstoken (token-rotator docs/oppsett.md).', expires: r.self.expires, notify_days: 21,
        renew_url: DOCS }, now);
    }
  }
  log('hofstadnet.rotation.received', { 'hofstadnet.rotation.ok': r.ok, 'hofstadnet.rotation.renewed': entry.renewed.length, 'hofstadnet.rotation.failed': r.problems.length });
  if (!r.ok) {
    try { await alertRotation(env, `Fornyingen av tokenene feilet`, failureText(r, env), now); } catch { /* prøves igjen kl. 07 */ }
  }
  return reply({ ok: true }, 200);
}

function site(env) { return env.STATUS_HOSTNAME ? `https://${env.STATUS_HOSTNAME}/#/avansert` : ''; }

function failureText(r, env) {
  return ['Fornyeren meldte feil i kjøringen ' + r.at.slice(0, 16).replace('T', ' ') + ' UTC:', '',
    ...r.problems.map((p) => `- ${p}`), '',
    'Tokenene som ikke ble fornyet, virker fortsatt til de går ut. Fornyeren prøver igjen neste natt.',
    'Feilsøking og stopp: docs/drift.md i hofstadnet/token-rotator.', site(env)].join('\n').trim() + '\n';
}

/** Én e-post per døgn og grunn. */
async function alertRotation(env, subject, text, now) {
  const to = String(env.ALERT_TO || env.OWNER_EMAIL || '').split(',')[0].trim();
  if (!env.EMAIL || !to || !env.ALERT_FROM) return { skipped: 'ikke satt opp' };
  const day = new Date(now).toISOString().slice(0, 10);
  const key = `rotation_alert:${subject}`;
  const prev = await getKv(env.STATUS_DB, 'rotation_alerted');
  const sent = prev?.value && typeof prev.value === 'object' ? prev.value : {};
  if (sent[key] === day) return { skipped: 'sendt i dag' };
  await env.EMAIL.send({ from: env.ALERT_FROM, to, subject: `Status: ${subject}`.slice(0, 120), text });
  await putKv(env.STATUS_DB, 'rotation_alerted', { ...sent, [key]: day });
  return { sent: 1 };
}

/** Kl. 07 UTC: varsel hvis fornyeren har vært stille i SILENT_HOURS, eller siste kjøring feilet. */
export async function checkRotation(env, now = Date.now()) {
  if (!env.ROTATION_REPORT_KEY) return { skipped: 'ikke satt opp' };
  await ensureSchema(env.STATUS_DB);
  const cur = await getKv(env.STATUS_DB, 'rotation');
  const since = cur?.value?.received ?? (await getKv(env.STATUS_DB, 'rotation_armed'))?.value;
  if (since == null) { await putKv(env.STATUS_DB, 'rotation_armed', now); return { armed: true }; }
  const hours = Math.floor((now - since) / 3600e3);
  if (hours >= SILENT_HOURS) {
    return alertRotation(env, 'Fornyeren av tokenene har ikke kjørt',
      [`Det har ikke kommet noen rapport fra fornyeren på ${hours} timer. Den skal melde seg hver natt.`, '',
        'Tokenene virker fortsatt, men fornyes ikke. Se loggen for Workeren hofstadnet-token-rotator i fornyerens konto,',
        'og docs/drift.md i hofstadnet/token-rotator.', site(env)].join('\n').trim() + '\n', now);
  }
  if (cur?.value?.report && !cur.value.report.ok) return alertRotation(env, 'Fornyingen av tokenene feilet', failureText(cur.value.report, env), now);
  return { ok: true };
}

/** Til Avansert: siste rapport og loggen over kjøringene. */
export async function rotationData(db) {
  await ensureSchema(db);
  const [cur, logv] = await Promise.all([getKv(db, 'rotation'), getKv(db, 'rotation_log')]);
  return { last: cur?.value || null, log: Array.isArray(logv?.value) ? logv.value : [], silent_hours: SILENT_HOURS };
}
