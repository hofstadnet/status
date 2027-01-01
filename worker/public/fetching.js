// Henter nå i Avansert › Jobber: alt som henter data i tjenestene, fra fetching i /api/v1/services (src/fetching.js).
// Engangshentinger med framdrift, fart og ferdigtid (bare når farten er målt), faste hentinger med siste kjøring, og
// skrivingen i databasen siste hele døgn per tjeneste. Hjelperne (el, table, badge …) kommer fra app.js.
import { ago } from './ago.js';
import { everyText } from './jobwhy.js';

const nf = (d) => new Intl.NumberFormat('nb-NO', { minimumFractionDigits: d, maximumFractionDigits: d });
const count = (v) => (v == null ? '–' : v >= 1e6 ? `${nf(1).format(v / 1e6)} mill.` : nf(0).format(Math.round(v)));
const share = (v) => (v == null ? '–' : `${nf(v < 0.1 ? 1 : 0).format(v * 100)} %`);
const dayText = (d) => { const [y, m, dd] = d.split('-'); return `${+dd}.${+m}.${y}`; };
const daysText = (d) => (d < 1 ? `om ca. ${nf(0).format(Math.max(1, d * 24))} t` : `om ca. ${nf(d < 10 ? 1 : 0).format(d)} døgn`);

/** Når hentingen ventes ferdig, i ord. Uten målt fart sies det, i stedet for et tall uten grunnlag. */
export function etaText(b) {
  if (b.left === 0) return 'Ferdig';
  if (b.stalled) return 'Står stille siste døgn';
  if (b.eta) return `${dayText(b.eta)} (${daysText(b.days)})`;
  return 'Når farten er målt';
}
export function paceText(b) {
  if (b.per_day == null) return 'Ikke målt ennå';
  return `${count(b.per_day)}${b.pace === 'measured' ? ' (målt)' : ''}`;
}

/** Setningen øverst: hvor mange som pågår, og den som har mest igjen. */
export function leadText(f, svcName = (s) => s) {
  const going = (f.once || []).filter((b) => b.left > 0), fixed = f.fixed || [];
  const parts = [];
  parts.push(going.length ? `${going.length === 1 ? 'Én engangshenting pågår' : `${going.length} engangshentinger pågår`}` : 'Ingen engangshentinger pågår');
  if (fixed.length) parts.push(`${fixed.length === 1 ? 'én fast henting' : `${fixed.length} faste hentinger`}`);
  let s = `${parts.join(', og ')}.`;
  const top = going[0];
  if (top) s += ` Mest igjen: ${top.label.charAt(0).toLowerCase() + top.label.slice(1)} i ${svcName(top.service)}, ${count(top.left)} igjen${top.eta ? `, ferdig ca. ${dayText(top.eta)}` : top.stalled ? ', står stille' : ''}.`;
  return s;
}

export function fetchingPanel(f, { el, table, badge, svcName, emptyNote }) {
  const box = el('div', 'fetching');
  if (!f) { box.append(emptyNote('Ingen tall om hentingene ennå.')); return box; }
  box.append(el('p', 'lead-line', leadText(f, svcName)));
  const once = f.once || [];
  box.append(el('h3', 'sub', 'Engangshentinger'));
  if (once.length) {
    box.append(table([['Henting'], ['Tjeneste'], ['Framdrift'], ['Igjen', 'num'], ['Fart per døgn', 'num'], ['Ferdig ca.'], ['Sist kjørt'], ['Skriver per døgn', 'num']],
      once.map((b) => {
        const bar = el('span', 'fetch-progress');
        const p = el('progress');
        p.max = Math.max(1, b.total); p.value = b.done;
        p.setAttribute('aria-label', `${b.label}: ${share(b.share)} ferdig`);
        bar.append(p, el('span', null, share(b.share)));
        return [{ text: b.label }, { text: svcName(b.service) }, { node: bar, cls: 'fetch-bar' }, { text: count(b.left), cls: 'num' },
          { text: paceText(b), cls: 'num' }, { text: etaText(b) },
          { text: b.job ? `${ago(b.job.last_at)} (${b.job.id})` : 'Utenfor tjenesten' },
          { text: b.rows_per_day == null ? '–' : `${count(b.rows_per_day)} (${share(b.rows_share)})`, cls: 'num' }];
      })));
    box.append(el('p', 'quiet', 'Farten er det som ble ferdig siste døgn, meldt av tjenesten eller målt av Status. Ferdigtiden vises bare når farten er målt. Skriver per døgn står bare når tjenesten har målt hvor mange rader hver enhet gir, med andelen av det planen har med per døgn i parentes. «Utenfor tjenesten» betyr at noe annet enn en fast jobb henter, for eksempel nettleseren.'));
  } else {
    box.append(emptyNote('Ingen tjeneste melder engangshentinger.'));
  }
  const fixed = f.fixed || [];
  box.append(el('h3', 'sub', 'Faste hentinger'));
  if (fixed.length) {
    const order = { failed: 0, late: 1, never: 2, ok: 3 };
    box.append(table([['Henting'], ['Tjeneste'], ['Tilstand'], ['Sist kjørt'], ['Hvor ofte'], ['Antall sist', 'num']],
      [...fixed].sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || svcName(a.service).localeCompare(svcName(b.service)) || a.label.localeCompare(b.label))
        .map((j) => [{ text: j.label }, { text: svcName(j.service) }, { node: badge(j.state === 'ok' ? 'ok' : j.state, true) },
          { text: ago(j.last_at) }, { text: everyText(j.every_h) || '–' }, { text: j.n == null ? '–' : count(j.n), cls: 'num' }])));
  } else {
    box.append(emptyNote('Ingen tjeneste har merket faste hentinger ennå.'));
  }
  const w = Object.entries(f.writes || {}).filter(([, v]) => v.rows > 0).sort((a, b) => b[1].rows - a[1].rows);
  box.append(el('h3', 'sub', 'Skriving i databasene siste hele døgn'));
  if (w.length) {
    box.append(table([['Tjeneste'], ['Skrevne rader', 'num'], ['Av det planen har med per døgn', 'num']],
      w.map(([s, v]) => [{ text: svcName(s) }, { text: count(v.rows), cls: 'num' }, { text: share(v.share), cls: 'num' }])));
    box.append(el('p', 'quiet', `Planen har med ${count(f.writes_per_day)} skrevne rader per døgn (50 mill. i måneden). Hentingene står for det meste av skrivingen mens de pågår. Kostnaden står under Bruk og kostnad.`));
  } else {
    box.append(emptyNote(f.writes ? 'Ingen tall for skrivingen siste døgn ennå.' : 'Lesetokenet for bruken av kontoen er ikke lagt inn, så skrivingen vises ikke.'));
  }
  return box;
}
