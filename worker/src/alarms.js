// Alarmene: én plass som sier fra når noe i driften har stoppet eller nærmer seg en grense, på e-post til eieren og i
// Varsler på Konto (kategorien «drift», src/produkt.js). Før dette ble det bare vist i Avansert, og ingen så at
// timesjobben i Luftrom døde hver time fra 28.12.2026 til 1.1.2027, selv om Status viste «redusert» hele tiden.
//
// Det som gir alarm (collect):
// - En tjeneste som har sluttet å melde seg (stille), eller som melder «nede».
// - En tjeneste der for få av kildene er ferske (sources i rapporten, samme grense som reason.js), når det har vart
//   SOURCES_GRACE_MS. 1.1.2027 stoppet målingene fra den største kilden i Været i mange timer uten e-post, fordi Været
//   bare meldte «redusert».
// - En tjeneste som har vært «redusert» i DEGRADED_GRACE_MS uten at noe av det over forklarer det.
// - En fast jobb som har stoppet: Status regner selv ut fra siste kjøring (last_at) og takten (every_h) i rapporten,
//   så en jobb som dør før den rekker å si fra, også fanges. Og en jobb tjenesten selv sier har feilet eller er sen,
//   når det har vart en stund (failGrace), så én feilet kjøring ikke gir e-post.
// - De planlagte jobbene i GitHub (src/schedules.js): stille, feilet eller ikke hentet.
// - Bruken mot grensene (src/usage.js): ved 70, 85 og 95 % av det planen har med. Månedskvotene én gang per nivå og
//   måned, det som gjelder nå (lagring) én gang per nivå til bruken har gått under nivået igjen.
// - Målingen av bruken selv, når den ikke har gått på BLIND_MS.
//
// Utsendingen (runAlarms, hvert 5. minutt): én e-post når noe nytt har vart lenger enn ventetiden, samlet, høyst én per
// MAIL_EVERY_MS. Den sier også hva som er i orden igjen. Kl. 07 UTC går én påminnelse om det som fortsatt står åpent.
// Tilstanden står i app_kv «alarms» og skrives bare når noe endrer seg. Bare navn på egne tjenester og jobber, tider og
// tall, aldri adresser, kilder eller brukere.

import { getKv, putKv, ensureSchema } from './store.js';
import { shownState } from './contract.js';
import { reasons } from './reason.js';
import { saturation } from './usage.js';
import { PRICES, costs } from './cost.js';
import { judge } from './schedules.js';

const H = 3600e3, MIN = 60e3;
/** Hvor lenge noe må ha vart før det gir e-post, når ikke annet er sagt. */
export const GRACE_MS = 30 * MIN;
/** Nivåene for bruken mot grensene, høyest først. */
export const QUOTA_LEVELS = [0.95, 0.85, 0.7];
/** Bruken under nivået med så mye før et nivå for lagring kan varsles igjen, så en verdi rundt grensen ikke gir mange e-poster. */
export const QUOTA_HYSTERESIS = 0.05;
/** Korteste tid mellom to e-poster. */
export const MAIL_EVERY_MS = 30 * MIN;
/** Målingen av bruken går hver time. Har den ikke gått på så lenge, er kvotevarselet blindt. */
export const BLIND_MS = 6 * H;
/** Under denne andelen ferske kilder er kildene for få (samme grense som reason.js og tjenestene selv). */
export const SOURCES_LOW = 0.8;
/** Hvor lenge for få ferske kilder må ha vart før det gir e-post. Kildene tar seg ofte inn igjen etter noen minutter. */
export const SOURCES_GRACE_MS = H;
/** Hvor lenge «redusert» uten annen alarm for tjenesten må ha vart før det gir e-post. */
export const DEGRADED_GRACE_MS = 3 * H;

export const SERVICE_NAME = { flights: 'Flylogg', wx: 'Været', 'wx-fc': 'Varselmodulen i Været', airspace: 'Luftrom', account: 'Konto' };
const name = (s) => SERVICE_NAME[s] || s;
const when = (t) => {
  const d = new Date(t);
  return Number.isFinite(d.getTime()) ? d.toLocaleString('nb-NO', { timeZone: 'Europe/Oslo', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'ukjent';
};
const pct = (x) => `${Math.round(x * 100)} %`;
const hours = (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${Math.round(h * 10) / 10} t`).replace('.', ',');

/** Når en jobb med takt every_h timer regnes som stoppet: to runder, minst én runde og en time, og et kvarter ekstra. */
export const stopAfter = (everyH) => Math.max(2 * everyH * H, everyH * H + H) + 15 * MIN;
/** Hvor lenge en jobb kan stå som feilet eller sen før det varsles: omtrent én runde til, minst 30 min, høyst 6 t. Uten
 *  takt en time. */
export const failGrace = (everyH) => (everyH > 0 ? Math.min(6 * H, Math.max(GRACE_MS, everyH * H + 10 * MIN)) : H);

/** Jobbene i en rapport: detail.jobs når den finnes, ellers bare tilstandene i jobs. */
function jobsOf(report) {
  const d = Array.isArray(report?.detail?.jobs) ? report.detail.jobs : [];
  const ids = new Set(d.map((j) => j.id));
  return [...d, ...Object.entries(report?.jobs || {}).filter(([id]) => !ids.has(id)).map(([id, state]) => ({ id, state }))];
}

/**
 * Det som er galt nå, som [{ key, tone, title, note, href, grace }]. rows er radene i reports ({ service, received,
 * state, observed, report }), usage verdien i app_kv «usage», schedules verdien i «schedules». Rene utregninger.
 */
export function collect({ rows = [], services = [], usage = null, schedules = null, analytics = false, now = Date.now(), budget = null }) {
  const out = [];
  for (const s of services) {
    const r = rows.find((x) => x.service === s);
    // En tjeneste som aldri har meldt seg, venter på første rapport (vises i Avansert), og gir ikke alarm
    if (!r) continue;
    const shown = shownState(r.received, r.state, now, s, r.observed);
    if (shown === 'silent') {
      out.push({ key: `svc:${s}:silent`, tone: 'bad', title: `${name(s)} har sluttet å melde seg`, note: `Siste rapport kom ${when(r.received)}. En jobb eller hele Workeren kan ha stoppet.`, href: '#/avansert', grace: 0 });
      continue; // jobbene i en gammel rapport sier ikke noe om nå
    }
    if (shown === 'down') {
      const why = reasons(r.report).map((x) => x.text).slice(0, 3).join('. ');
      out.push({ key: `svc:${s}:down`, tone: 'bad', title: `${name(s)} melder at den er nede`, note: why || 'Uten oppgitt grunn.', href: '#/avansert', grace: 15 * MIN });
    }
    const first = out.length;
    const src = r.report?.sources;
    if (src?.total > 0 && Number.isFinite(src.fresh) && src.fresh / src.total < SOURCES_LOW) {
      out.push({ key: `svc:${s}:sources`, tone: 'bad', title: `${name(s)} får ikke inn målinger fra alle kildene`,
        note: `Bare ${src.fresh} av ${src.total} påslåtte kilder har levert nylig. En kilde kan være nede, eller nøkkelen eller henting kan ha stoppet.`,
        href: '#/avansert', grace: SOURCES_GRACE_MS });
    }
    for (const j of jobsOf(r.report)) {
      const everyH = Number(j.every_h) > 0 ? Number(j.every_h) : null;
      const last = Date.parse(j.last_at || '');
      const base = { href: '#/avansert/jobber' };
      if (everyH && Number.isFinite(last) && now - last > stopAfter(everyH)) {
        out.push({ ...base, key: `job:${s}:${j.id}:stopped`, tone: 'bad', title: `Jobben «${j.id}» i ${name(s)} har stoppet`,
          note: `Sist kjørt ${when(last)}, skal gå minst hver ${hours(everyH)}.${j.error ? ` Siste feil: ${j.error}.` : ''}`, grace: 0 });
      } else if (j.state === 'failed') {
        out.push({ ...base, key: `job:${s}:${j.id}:failed`, tone: 'bad', title: `Jobben «${j.id}» i ${name(s)} feiler`,
          note: `${j.error ? `${j.error}. ` : ''}${Number.isFinite(last) ? `Sist kjørt ${when(last)}.` : ''}`.trim() || 'Siste kjøring feilet.', grace: failGrace(everyH) });
      } else if (j.state === 'never' && everyH) {
        // Ny i rapporten eller aldri kommet i gang. Det samme som «stoppet»: har den ikke kjørt på to runder siden Status
        // først så den (first i tilstanden), gis alarm. Til da står den som «Venter på første kjøring».
        out.push({ ...base, key: `job:${s}:${j.id}:never`, tone: 'bad', title: `Jobben «${j.id}» i ${name(s)} har aldri kjørt`,
          note: `Den skal gå hver ${hours(everyH)}, men har ikke meldt noen kjøring siden den dukket opp i rapporten.`, grace: stopAfter(everyH), waitFirst: true });
      } else if (j.state === 'late') {
        out.push({ ...base, key: `job:${s}:${j.id}:late`, tone: 'warn', title: `Jobben «${j.id}» i ${name(s)} er forsinket`,
          note: Number.isFinite(Date.parse(j.ok_at || '')) ? `Siste vellykkede kjøring ${when(j.ok_at)}.` : 'Har ikke lyktes på lenge.', grace: failGrace(everyH) });
      }
    }
    if (shown === 'degraded' && out.slice(first).every((a) => a.waitFirst)) {
      const why = reasons(r.report).map((x) => x.text).slice(0, 3).join('. ');
      out.push({ key: `svc:${s}:degraded`, tone: 'warn', title: `${name(s)} melder «redusert»`, note: why || 'Uten oppgitt grunn.', href: '#/avansert', grace: DEGRADED_GRACE_MS });
    }
  }
  // De planlagte jobbene i GitHub. Grensene i src/schedules.js har alt med at GitHub hopper over kjøringer.
  if (schedules) {
    for (const j of judge(schedules, { now })) {
      if (!['stale', 'failed', 'blind'].includes(j.level)) continue;
      const note = j.level === 'blind' ? `Status har ikke fått hentet jobben fra GitHub${j.checked ? ` siden ${when(j.checked)}` : ''}.`
        : j.level === 'stale' ? `Ingen vellykket kjøring på ${j.hours == null ? 'lang tid' : `${j.hours} timer`} (grense ${j.max_hours} t).`
          : `Siste kjøring ${when(j.last?.at)} endte med ${j.last?.result}.`;
      out.push({ key: `gh:${j.id}:${j.level}`, tone: j.level === 'blind' ? 'warn' : 'bad', title: `${j.name} (GitHub) ${j.level === 'failed' ? 'feilet' : j.level === 'stale' ? 'har ikke gått' : 'kan ikke passes på'}`,
        note, href: '#/avansert/avhengigheter', url: j.url, grace: j.level === 'failed' ? GRACE_MS : 0 });
    }
  }
  // Bruken mot grensene
  if (analytics) {
    if (!usage?.at || now - usage.at > BLIND_MS) {
      out.push({ key: 'usage:blind', tone: 'warn', title: 'Bruken mot grensene hentes ikke', note: usage?.at ? `Sist hentet ${when(usage.at)}. Da kommer det ikke varsel før kvotene nås.` : 'Den er aldri hentet.', href: '#/avansert/kostnad', grace: 0 });
    }
    // En måling med uventet form skal ikke stoppe alarmene for jobbene
    let sat = null;
    try { sat = usage ? saturation(usage, now) : null; } catch { sat = null; }
    out.push(...quotaAlarms(sat, now, { usage, budget }));
  }
  return out;
}

/** Nivået (0,7, 0,85 eller 0,95) bruken har nådd, eller null. */
export const levelOf = (share) => (Number.isFinite(share) ? QUOTA_LEVELS.find((l) => share >= l) ?? null : null);

/** Typene der det bare begynner å koste når planen er brukt opp (Workers Paid), med pris i src/cost.js. Resten stopper. */
export const isCost = (id) => id === 'budget' || Object.hasOwn(PRICES.items, id);
const usd = (x) => `${(Math.round(x * 100) / 100).toFixed(2).replace('.', ',')} USD`;
const nok = (x) => `${Math.max(1, Math.round(x * PRICES.nok.rate))} kr`;
const unitText = (p) => (p.kind === 'bytes' ? 'GB' : p.kind === 'ms' ? 'million ms' : 'million');

/**
 * Kvotene. To slag:
 * - Grenser der noe stopper (største D1-database, plassene i Access, kopien utenfor Cloudflare): alarm ved 70, 85 og
 *   95 % av bruken hittil (ikke anslaget). Månedskvotene får måneden i nøkkelen, så de starter på nytt hver måned.
 * - Det planen har med, der det over bare koster (R2-lagring, CPU-tid, kall, rader): én beskjed til orientering
 *   (tone calm) når bruken eller anslaget for perioden går over, med hva det ventes å koste i perioden. 1.1.2027 kom
 *   R2-lagringen på 125 % som en alarm, selv om det bare kostet noen øre. Og én når anslaget passerer budsjettet.
 */
export function quotaAlarms(sat, now = Date.now(), { usage = null, budget = null } = {}) {
  if (!sat) return [];
  // Kvotene telles i faktureringsperioden (src/usage.js billingPeriod): startdagen er med i nøkkelen
  const month = sat.period?.start || new Date(now).toISOString().slice(0, 7);
  let c = null;
  try { c = usage ? costs(usage, { now, budget }) : null; } catch { c = null; }
  const costItem = (id) => c?.items?.find((x) => x.id === id);
  const items = [...(sat.items || []).filter((i) => i.limit > 0 && Number.isFinite(i.used)).map((i) => ({ ...i, share: i.used / i.limit })),
    ...(sat.manual || []).filter((m) => m.state === 'estimate' && Number.isFinite(m.share)).map((m) => ({ id: 'offsite', label: m.label, service: m.service, per: 'now', share: m.share, projected: null, limit: null }))];
  const out = [];
  for (const i of items) {
    const what = i.what ? ` (${i.what})` : '';
    // Nedre kant på anslaget (src/usage.js flow: arbeidet som pågår, er ferdig): en beskjed skal bygge på det som er sikkert
    const proj = i.per === 'month' && Number.isFinite(i.low ?? i.projected) && i.limit ? (i.low ?? i.projected) / i.limit : null;
    const period = i.per === 'month' ? month : 'now';
    if (isCost(i.id)) {
      if (Math.max(i.share, proj ?? 0) < 1) continue;
      const p = PRICES.items[i.id], ci = costItem(i.id), extra = ci ? (ci.cost_low ?? ci.cost_projected) : null;
      const price = `${String(p.price).replace('.', ',')} USD per ${unitText(p)}`;
      out.push({
        key: `quota:${i.id}:${period}:cost`, quota: { id: i.id, level: 1, per: i.per, share: Math.max(i.share, proj ?? 0), cost: true },
        tone: 'calm', title: `${i.label}${what} er over det planen har med${extra != null ? `: minst ca. ${usd(extra)} ekstra i perioden` : ''}`,
        note: `${i.share >= 1 ? `${i.per === 'month' ? 'Brukt hittil i perioden' : 'Brukt nå'}: ${pct(i.share)}` : `Også når hentingene som pågår, er ferdige, blir det minst ${pct(proj)} ved periodeslutt (anslag)`} av det planen har med. Ingenting stopper: det over koster ${price}${extra != null ? `, minst ca. ${usd(extra)} (${nok(extra)}) i perioden (anslag)` : ''}. Til orientering, ikke en feil.`,
        href: '#/avansert/kostnad', grace: 0,
      });
      continue;
    }
    const level = levelOf(i.share);
    if (!level) continue;
    out.push({
      key: `quota:${i.id}:${period}:${Math.round(level * 100)}`, quota: { id: i.id, level, per: i.per, share: i.share },
      tone: level >= 0.95 ? 'bad' : 'warn', title: `${i.label}${what}: ${pct(i.share)} av grensen`,
      note: `${i.per === 'month' ? 'Brukt hittil i perioden' : 'Brukt nå'}: ${pct(i.share)} av grensen. Her stopper noe når grensen nås.${proj != null ? ` Også når hentingene som pågår, er ferdige, blir det minst ${pct(proj)} ved periodeslutt (anslag).` : ''}`,
      href: '#/avansert/kostnad', grace: 0,
    });
  }
  // Budsjettet: bare når også den nedre kanten på anslaget er over
  if (c?.budget?.over && !(c.outlook && c.budget.amount != null && c.outlook.this_period_low <= c.budget.amount)) {
    out.push({
      key: `quota:budget:${month}:cost`, quota: { id: 'budget', level: 1, per: 'month', share: c.budget.share, cost: true },
      tone: 'warn', title: `Kostnaden for perioden ventes over budsjettet: ca. ${usd(c.projected)}`,
      note: `Budsjettet er ${usd(c.budget.amount)} i måneden (BUDGET_USD). Anslaget er ${usd(c.projected)} (${nok(c.projected)}) med planen. Se hva som koster i Kostnad.`,
      href: '#/avansert/kostnad', grace: 0,
    });
  }
  return out;
}

/** Slår sammen det som er galt nå med tilstanden fra forrige runde. Gir { state, due (skal sendes), fixed (i orden igjen), changed }. */
export function advance(prev, current, now = Date.now()) {
  const before = prev?.open || {};
  const sentQuota = { ...(prev?.quota_sent || {}) };
  const open = {}, due = [];
  for (const a of current) {
    // Noe som var i orden igjen (closed), men som ikke er sagt fra om ennå, og som nå er galt på nytt, regnes som nytt
    const p = before[a.key]?.closed ? null : before[a.key];
    const entry = { first: p?.first ?? now, sent: p?.sent ?? null, tone: a.tone, title: a.title };
    // Et kvotenivå som alt er sendt i perioden, sendes ikke igjen (bare det høyeste nivået som er nådd, er med i current)
    if (a.quota && !entry.sent && sentQuota[a.key]) entry.sent = sentQuota[a.key];
    open[a.key] = entry;
    if (!entry.sent && now - entry.first >= (a.grace ?? GRACE_MS)) due.push({ ...a, first: entry.first });
  }
  // Det som var sendt og nå er i orden igjen. Kvotene sier ikke fra når de går ned.
  const fixed = Object.entries(before).filter(([k, v]) => v.sent && !open[k] && !k.startsWith('quota:')).map(([k, v]) => ({ key: k, title: v.title }));
  // Lagringskvoter som har gått godt under nivået, kan varsles igjen. Kvoter fra tidligere perioder ryddes bort: perioden
  // i nøkkelen er startdagen (YYYY-MM-DD, eller YYYY-MM for kalendermåneden), og en periode er høyst 31 dager, så en nøkkel
  // som startet for mer enn 31 dager siden, er fra en tidligere periode
  const month = new Date(now - 31 * 864e5).toISOString().slice(0, 10);
  for (const k of Object.keys(sentQuota)) {
    const [, id, period, lvl] = k.split(':');
    // Nivåene som ble sendt før det som bare koster, fikk sin egen beskjed (cost), ryddes bort
    if (lvl !== 'cost' && isCost(id)) { delete sentQuota[k]; continue; }
    if (period !== 'now' && period < month) delete sentQuota[k];
    if (period === 'now' && !open[k]) {
      const cur = current.find((a) => a.quota?.id === id);
      const at = lvl === 'cost' ? 1 : Number(lvl) / 100;
      if (!cur || cur.quota.share < at - QUOTA_HYSTERESIS) delete sentQuota[k];
    }
  }
  const state = { open, quota_sent: sentQuota, last_mail: prev?.last_mail ?? null, reminded: prev?.reminded ?? null };
  const sig = (s) => JSON.stringify([Object.entries(s.open).map(([k, v]) => [k, v.first, v.sent]).sort(), Object.keys(s.quota_sent).sort()]);
  return { state, due, fixed, changed: !prev || sig(prev) !== sig(state) };
}

const recipient = (env) => String(env.ALERT_TO || env.OWNER_EMAIL || '').split(',')[0].trim();
const site = (env) => (env.STATUS_HOSTNAME ? `https://${env.STATUS_HOSTNAME}/` : '');
const line = (env, a) => `- ${a.title}. ${a.note}${a.url ? ` ${a.url}` : site(env) && a.href ? ` ${site(env)}${a.href}` : ''}`;

/** Teksten i e-posten. */
export function mailText(env, { due = [], fixed = [], open = [], reminder = false }) {
  const parts = [];
  if (reminder) parts.push('Dette står fortsatt åpent i driften:', '', ...open.map((a) => line(env, a)), '');
  else {
    const act = due.filter((a) => a.tone !== 'calm'), info = due.filter((a) => a.tone === 'calm');
    if (act.length) parts.push(act.length === 1 ? 'Noe i driften trenger at du ser på det:' : 'Dette i driften trenger at du ser på det:', '', ...act.map((a) => line(env, a)), '');
    if (info.length) parts.push('Til orientering (koster litt, men ingenting stopper):', '', ...info.map((a) => line(env, a)), '');
    if (fixed.length) parts.push('I orden igjen:', '', ...fixed.map((a) => `- ${a.title}`), '');
  }
  parts.push('Du får ikke ny e-post om det samme før det er rettet, bortsett fra én påminnelse kl. 08 hver dag mens noe står åpent.',
    'Grenser der noe stopper, varsles ved 70, 85 og 95 %. Der det bare begynner å koste, får du én beskjed med hva det ventes å koste. Alt står også under Varsler i Konto og i Avansert.');
  if (site(env)) parts.push(`${site(env)}#/avansert/jobber`);
  return parts.join('\n').trim() + '\n';
}

export function mailSubject({ due = [], fixed = [], open = [], reminder = false }) {
  if (reminder) return open.length === 1 ? `Status: fortsatt åpent: ${open[0].title}` : `Status: ${open.length} alarmer står fortsatt åpne`;
  if (due.length === 1) return `Status: ${due[0].title}`;
  if (due.length) return `Status: ${due.length} nye alarmer`;
  return fixed.length === 1 ? `Status: i orden igjen: ${fixed[0].title}` : `Status: ${fixed.length} ting er i orden igjen`;
}

/** Radene i reports uten loggen (den lette lesingen hvert 5. minutt). */
async function latest(db) {
  const { results } = await db.prepare('SELECT service, received, state, body, observed FROM reports').all();
  return results.map((r) => { let report = null; try { report = JSON.parse(r.body); } catch { report = null; } return { service: r.service, received: r.received, state: r.state, observed: r.observed, report }; });
}

/** Det som er galt nå, med når det startet. Til Avansert og Varsler. */
export async function alarmsView(env, services, now = Date.now()) {
  await ensureSchema(env.STATUS_DB);
  const [rows, usage, schedules, st] = await Promise.all([latest(env.STATUS_DB), getKv(env.STATUS_DB, 'usage'), getKv(env.STATUS_DB, 'schedules'), getKv(env.STATUS_DB, 'alarms')]);
  const open = st?.value?.open || {};
  return collect({ rows, services, usage: usage?.value, schedules: schedules?.value, analytics: !!env.CF_ANALYTICS_TOKEN, now, budget: Number(env.BUDGET_USD) || null })
    .map((a) => {
      const first = open[a.key]?.first ?? now, sent = open[a.key]?.sent ?? null;
      // due: ventetiden er ute (eller e-posten er sendt). En jobb som venter på første kjøring, vises ikke som alarm før da.
      const due = Boolean(sent) || now - first >= (a.grace ?? GRACE_MS);
      return { key: a.key, tone: a.tone, title: a.title, note: a.note, href: a.href, url: a.url || null, since: new Date(first).toISOString(), sent: sent ? new Date(sent).toISOString() : null, due, wait_first: !!a.waitFirst };
    });
}

/** Hvert 5. minutt: regner ut, sender e-post om det nye og påminnelsen kl. 07 UTC, og lagrer tilstanden når den endret seg. */
export async function runAlarms(env, services, now = Date.now()) {
  await ensureSchema(env.STATUS_DB);
  const [rows, usage, schedules, prevKv] = await Promise.all([latest(env.STATUS_DB), getKv(env.STATUS_DB, 'usage'), getKv(env.STATUS_DB, 'schedules'), getKv(env.STATUS_DB, 'alarms')]);
  const current = collect({ rows, services, usage: usage?.value, schedules: schedules?.value, analytics: !!env.CF_ANALYTICS_TOKEN, now, budget: Number(env.BUDGET_USD) || null });
  const prev = prevKv?.value || null;
  const { state, due: all, fixed, changed } = advance(prev, current, now);
  // Kostnadsbeskjedene går ikke på e-post foreløpig, bare i Avansert og Varsler: anslaget skal kontrolleres mot
  // faktureringen først (1.1.2027 viste det 27 USD, mens utregningen for hånd ga 6–10). Alarmer om noe som stopper, sendes.
  const due = all.filter((a) => !a.quota?.cost);
  let dirty = changed, sent = 0;
  const to = recipient(env);
  const canMail = !!(env.EMAIL && to && env.ALERT_FROM);
  const spaced = !state.last_mail || now - state.last_mail >= MAIL_EVERY_MS;
  if (canMail && spaced && (due.length || fixed.length)) {
    const msg = { due, fixed };
    await env.EMAIL.send({ from: env.ALERT_FROM, to, subject: mailSubject(msg).slice(0, 120), text: mailText(env, msg) });
    for (const a of due) { state.open[a.key].sent = now; if (a.quota) state.quota_sent[a.key] = now; }
    state.last_mail = now; sent = 1; dirty = true;
  } else if (!canMail || !spaced) {
    // Det som er i orden igjen, sies fra om i neste e-post. Det beholdes til da som sendt og lukket.
    for (const f of fixed) state.open[f.key] = { ...(prev.open[f.key]), closed: true };
  }
  // Påminnelsen kl. 07 UTC (08 norsk vintertid) om det som er sendt og fortsatt står åpent
  const day = new Date(now).toISOString().slice(0, 10);
  const hour = new Date(now).getUTCHours();
  const still = current.filter((a) => state.open[a.key]?.sent && !a.quota);
  if (canMail && hour === 7 && state.reminded !== day && sent === 0 && still.length) {
    const msg = { open: still, reminder: true };
    await env.EMAIL.send({ from: env.ALERT_FROM, to, subject: mailSubject(msg).slice(0, 120), text: mailText(env, msg) });
    state.reminded = day; state.last_mail = now; sent = 1; dirty = true;
  }
  if (dirty) await putKv(env.STATUS_DB, 'alarms', state, now);
  return { open: current.length, due: due.length, fixed: fixed.length, sent, mail: canMail };
}
