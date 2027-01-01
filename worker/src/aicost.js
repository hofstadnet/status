// KI-kostnad: hva bruken av språkmodeller har kostet i måneden, regnet ut av det tjenestene selv teller (detail.ai i
// rapportene: kall og tokens per funksjon og måned). Dette er en utregning med listeprisene, ikke fakturaen: den faktiske
// kostnaden og saldoen står bare i Console hos leverandøren, og der kan annen bruk på samme konto komme med.
//
// Prisene står bare her, med datoen de ble hentet. Tokens som ikke er delt i inn og ut (eldre rader), regnes som inn,
// og summen merkes som omtrentlig, fordi ut koster mer.

import { PRICES as CF } from './cost.js';

export const AI_PRICES = {
  fetched: '2027-01-01',
  currency: 'USD',
  source: 'https://platform.claude.com/docs/en/about-claude/pricing',
  /** USD per million tokens [inn, ut], standardpris uten hurtigbuffer og uten batch. */
  models: {
    'claude-haiku-5-5': [0.1, 0.5],
    'claude-sonnet-5-6': [2, 10],
    'claude-sonnet-5-5': [2, 10],
    'claude-opus-5-6': [4, 20],
    'claude-opus-5-5': [4, 20],
  },
};
/** Prisene regnes som gamle etter så mange dager, og fanen sier fra. */
export const AI_PRICE_MAX_AGE_DAYS = 90;

/** Navnet på funksjonen i Avansert. Ukjente id-er vises med id-en. */
export const AI_LABELS = {
  'flights:ask': 'Spør om turene (Flylogg)',
  'wx:daytext': 'Dagen forklart (Været)',
  'wx:vision': 'Kamerabilder vurdert (Været)',
};

const round4 = (v) => Math.round(v * 1e4) / 1e4;
const monthOf = (now) => new Date(now).toISOString().slice(0, 7);
const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`; };

/** Kostnaden for én rad: { usd, approx, priced }. priced er false når modellen ikke har pris her. */
export function rowCost(r) {
  const p = AI_PRICES.models[r.model];
  if (!p) return { usd: 0, approx: true, priced: false };
  const usd = ((r.in_tok + r.tokens) * p[0] + r.out_tok * p[1]) / 1e6;
  return { usd: round4(usd), approx: r.tokens > 0, priced: true };
}

/**
 * Hele bildet for Avansert: denne og forrige måned per funksjon, summen i USD og kroner, og et anslag for hele måneden
 * (farten hittil i måneden). reports er lista fra store.reports(). Gir null når ingen tjeneste melder KI-bruk.
 */
/**
 * Kreditten som er med hver måned (app_kv 'ai_credit', JSON { usd, note }), for eksempel API-kreditten i et abonnement.
 * Gir { usd } eller null når den ikke er satt eller er ugyldig. Beløpet står bare i databasen, ikke i koden.
 */
export function creditOf(v) {
  const usd = Number(v?.usd);
  return Number.isFinite(usd) && usd > 0 && usd <= 100000 ? { usd } : null;
}

export function aiCosts(reports, now = Date.now(), credit = null) {
  const month = monthOf(now), prev = prevMonth(month);
  const rows = [];
  for (const r of reports || []) {
    for (const x of r.report?.detail?.ai || []) {
      if (x.month !== month && x.month !== prev) continue;
      const key = `${r.service}:${x.id}`;
      rows.push({ key, service: r.service, id: x.id, label: AI_LABELS[key] || key, month: x.month, model: x.model,
        calls: x.calls, failed: x.failed, in_tok: x.in_tok, out_tok: x.out_tok, tokens: x.tokens, cap: x.cap, ...rowCost(x) });
    }
  }
  if (!rows.length) return null;
  const sum = (m) => round4(rows.filter((x) => x.month === m).reduce((t, x) => t + x.usd, 0));
  const d = new Date(now), len = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  // Andelen av måneden som er gått, minst én time, så et anslag tidlig den 1. ikke blir enormt
  const gone = Math.max(1 / 24, (d.getUTCDate() - 1) + (d.getUTCHours() + d.getUTCMinutes() / 60) / 24) / len;
  const used = sum(month);
  // Anslaget bruker farten hittil, men aldri over det taket tillater: høyst cap kall til snittprisen per kall
  const projected = round4(rows.filter((x) => x.month === month).reduce((t, x) => {
    const full = x.usd / gone;
    const perCall = x.calls ? x.usd / x.calls : 0;
    return t + (x.cap != null && perCall ? Math.min(full, perCall * x.cap) : full);
  }, 0));
  const age = Math.floor((now - Date.parse(AI_PRICES.fetched)) / 864e5);
  const c = creditOf(credit);
  // Med kreditt: brukt og anslag mot det som er med, og hva som kommer i tillegg over det (som Cloudflare mot planen).
  // Anslaget regnes sikkert først etter tre dager; før det bare brukt.
  const sure = gone * len >= 3;
  const inc = c ? { usd: c.usd, share_used: round4(used / c.usd), share_projected: sure ? round4(projected / c.usd) : null,
    extra_used: round4(Math.max(0, used - c.usd)), extra_projected: sure ? round4(Math.max(0, projected - c.usd)) : null, sure } : null;
  return {
    included: inc,
    estimate: true, month, prev_month: prev, currency: AI_PRICES.currency, nok: CF.nok,
    used, projected, prev_used: sum(prev),
    // Taket i tjenestene: hva det koster når alle kall i måneden er brukt, regnet med snittprisen per kall
    cap_usd: round4(rows.filter((x) => x.month === month && x.cap != null && x.calls).reduce((t, x) => t + (x.usd / x.calls) * x.cap, 0)),
    approx: rows.some((x) => x.approx), unpriced: [...new Set(rows.filter((x) => !x.priced).map((x) => x.model || '?'))],
    items: rows.sort((a, b) => (a.month === b.month ? b.usd - a.usd : a.month < b.month ? 1 : -1)),
    prices_fetched: AI_PRICES.fetched, prices_source: AI_PRICES.source, prices_age_days: age, prices_stale: age > AI_PRICE_MAX_AGE_DAYS,
  };
}
