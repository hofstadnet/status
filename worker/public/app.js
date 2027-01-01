import { traceparent, errorCode } from './trace.js';
import { showArchitecture } from './arkitektur.js';
import { addFigShare } from './snapshare.js';
import { jobWhy, jobHints, everyText } from './jobwhy.js';
import { appTarget } from './toapp.js';
import { ago } from './ago.js';
import { fetchingPanel } from './fetching.js';
// Statussiden. Oversikten kommer fra /status.json (åpen), Avansert fra /api/v1/services bak innloggingen.
// Ingen HTML fra tekst: alt bygges med textContent (Trusted Types er påslått).

const $ = (s) => document.querySelector(s);
function el(tag, cls, text, ...children) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  e.append(...children.filter(Boolean));
  return e;
}
function link(href, text) {
  const a = el('a', null, text);
  a.href = href;
  return a;
}

const nf = (d) => new Intl.NumberFormat('nb-NO', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (v, d = 2) => (v == null ? '–' : `${nf(d).format(v)} %`);
const msText = (v) => (v == null ? '–' : `${nf(0).format(v)} ms`);
const when = (iso) => (iso ? new Date(iso).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' }) : '–');

// Ord og symbol til hvert nivå, så fargen aldri er eneste signal
const LEVEL = {
  up: ['✓', 'Oppe'], ok: ['✓', 'I orden'], degraded: ['!', 'Problem'], down: ['✕', 'Nede'],
  silent: ['…', 'Stille'], unknown: ['?', 'Ukjent'],
  failed: ['✕', 'Feilet'], late: ['!', 'Forsinket'], never: ['…', 'Venter på første kjøring'], stuck: ['✕', 'Har aldri kjørt'], calm: ['i', 'Til orientering'], running: ['…', 'Kjører'], burning: ['!', 'For mange feil'],
};
// En adresse som svarer, men der tjenesten selv melder feil (en jobb eller feilraten), er ikke nede. «Problem» alene ble
// lest som at siden var nede.
const REACH = { up: 'Oppe', degraded: 'Svarer, melder feil', down: 'Nede' };
function badge(level, small = false, text) {
  const [sym, word] = LEVEL[level] || LEVEL.unknown;
  return el('span', `lvl lvl-${LEVEL[level] ? level : 'unknown'}${small ? ' small' : ''}`, `${sym} ${text || word}`);
}

function fig(label, value) {
  const d = el('div', 'hn-glow');
  d.append(el('dt', null, label), el('dd', null, value));
  return d;
}

async function getJson(url, opts = {}) {
  // Hvert kall til API-et får en ny sporings-ID, så en feil kan slås opp i loggene (trace.js)
  const tp = url.startsWith('api/') ? traceparent() : null;
  const r = await fetch(url, { headers: { Accept: 'application/json', ...(tp ? { traceparent: tp } : {}) }, cache: 'no-store', ...opts });
  // Med redirect: 'manual' blir omdirigeringen fra Access (ikke innlogget) status 0
  if (r.type === 'opaqueredirect') { const e = new Error('Ikke innlogget'); e.status = 0; throw e; }
  if (!r.ok) {
    const e = new Error(`HTTP ${r.status}`); e.status = r.status;
    if (r.status >= 500) e.code = errorCode(await r.json().catch(() => null), tp);
    throw e;
  }
  return r.json();
}
const codeText = (e) => (e?.code ? ` Feilkode: ${e.code}.` : '');
/**
 * Feil som et nytt forsøk kan rette: teksten og knappen «Prøv igjen», som i Flylogg, Været og på I dag (regelen «Feil» i
 * docs/like-funksjoner.md i account). retry kalles ved trykk. 401 og 403 får bare teksten: et nytt forsøk hjelper ikke.
 */
function retryNote(text, retry, e, into = null) {
  // into: et avsnitt som alt står på siden (toppen av Status, «Oppdatert» i Avansert), ellers et nytt
  const p = into || el('p', 'quiet');
  p.replaceChildren(`${text}${codeText(e)} `);
  if (e?.status === 401 || e?.status === 403) return p;
  const b = el('button', 'btn retry', 'Prøv igjen');
  b.type = 'button';
  b.addEventListener('click', () => { p.replaceChildren('Henter …'); retry(); });
  p.append(b);
  return p;
}
/** Tom liste: én setning om hva som mangler (.hn-empty fra fellespakken, som i de andre delene). */
const emptyNote = (text) => el('p', 'hn-empty', text);

// ---- Oversikten ----

const HERO = {
  up: 'Alt virker som det skal',
  degraded: 'Noe virker ikke helt som det skal',
  down: 'Noe er nede',
  unknown: 'Statusen er ukjent',
};

// Under den samlede siden (/status/ på app.hofstad.net) går lenkene til Flylogg og Været til delene der, ikke til egne verter
const UNDER_APP = !/^\/(index\.html)?$/.test(location.pathname);
const PART_PATH = { 'flights.hofstad.net': 'flylogg', 'wx.hofstad.net': 'vaeret' };
function partUrl(u) {
  if (!UNDER_APP) return u;
  try { const p = PART_PATH[new URL(u).hostname]; return p ? new URL(`../${p}/`, location.href).href : u; } catch { return u; }
}
document.querySelectorAll('a[data-part-link]').forEach((a) => { a.href = partUrl(a.href); });

function groupCard(g) {
  const card = el('article', `card hn-card lvl-${g.level}`);
  const head = el('div', 'card-head');
  const title = el('div', 'card-title');
  const name = el('h2', 'name');
  name.append(link(partUrl(g.url), g.name));
  title.append(name, el('span', 'meta', new URL(g.url).hostname));
  head.append(title, badge(g.level === 'up' ? 'up' : g.level));
  card.append(head);

  // Tre ting hver for seg: om adressene svarer, om tjenesten selv melder at den virker, og (bak innloggingen) om
  // dataene er ferske
  const reach = el('p', 'health', 'Svarer: ');
  reach.append(badge(g.reach === 'up' ? 'up' : g.reach, true, g.last_known ? `ukjent, sist ${(LEVEL[g.last_known] || LEVEL.unknown)[1].toLowerCase()}` : undefined));
  card.append(reach);
  if (g.disagree) card.append(el('p', 'quiet', 'Sjekken herfra og sjekken utenfra er uenige. Se adressene under.'));
  if (g.health) {
    const p = el('p', 'health', 'Drift: ');
    p.append(badge(g.health === 'ok' ? 'ok' : g.health, true, g.health === 'ok' ? 'i orden' : g.health === 'silent' ? 'stille' : 'problem'));
    card.append(p);
  }
  // Oppetiden for hele gruppen er den laveste blant adressene
  const min = (k) => { const v = g.checks.map((c) => c.uptime[k]).filter((x) => x != null); return v.length ? Math.min(...v) : null; };
  const time = g.checks.map((c) => c.time_ms.week).filter((x) => x != null);
  const dl = el('dl', 'figs');
  dl.append(fig('Oppe 7 d', pct(min('week'))), fig('Oppe 30 d', pct(min('month'))), fig('Svartid', msText(time.length ? Math.max(...time) : null)));
  card.append(dl);

  if (g.checks.length) {
    const ul = el('ul', 'checks');
    for (const c of g.checks) {
      const li = el('li');
      const dot = el('span', `dot ${c.status}`);
      dot.setAttribute('aria-hidden', 'true');
      li.append(dot, el('span', 'c-name', `${c.name}: ${REACH[c.status] || 'Ukjent'}`), el('span', 'num', pct(c.uptime.month)), el('span', 'num', msText(c.time_ms.week)));
      const tip = [c.changed ? `${REACH[c.status] || 'Ukjent'} siden ${when(c.changed)}` : '', c.source === 'cloudflare' ? 'Oppetid 30 d og svartid 7 d fra sjekken hvert 5. minutt' : 'Tall fra sjekken på GitHub'];
      if (c.outside) tip.push(`Utenfra (GitHub): ${REACH[c.outside.status] || 'Ukjent'}, ${pct(c.outside.uptime?.month)}`);
      li.title = tip.filter(Boolean).join('. ');
      ul.append(li);
    }
    card.append(ul);
  } else {
    card.append(emptyNote('Ingen sjekker ennå.'));
  }
  return card;
}

function incidentRow(i) {
  const li = el('li');
  const t = el('span', 'i-title');
  if (i.url) t.append(link(i.url, i.title)); else t.textContent = i.title;
  li.append(badge(i.open ? 'down' : 'ok', true, i.open ? 'Pågår' : 'Løst'), t,
    el('span', 'i-when', i.open ? `Startet ${when(i.opened)}` : `${when(i.opened)} – ${when(i.closed)}`));
  return li;
}

async function showOverview() {
  const s = await getJson('status.json');
  const hero = $('#hero');
  hero.className = `hero hn-hero lvl-${s.overall}`;
  hero.querySelector('.sym').textContent = (LEVEL[s.overall] || LEVEL.unknown)[0];
  $('#hero-text').textContent = HERO[s.overall] || HERO.unknown;
  const bad = s.groups.filter((g) => g.level !== 'up').map((g) => g.name);
  $('#hero-sub').textContent = s.last_known
    ? `Ingen ferske sjekker. Siste kjente status: ${(LEVEL[s.last_known] || LEVEL.unknown)[1].toLowerCase()}.`
    : bad.length ? `Gjelder ${bad.join(', ')}.` : `${s.groups.length} tjenester sjekket.`;
  $('#groups').replaceChildren(...s.groups.map(groupCard));
  const items = s.incidents.length ? s.incidents.map(incidentRow) : [el('li', 'quiet', 'Ingen hendelser.')];
  $('#incidents').replaceChildren(...items);
  if (s.upptime.reserve_url) { $('#reserve').href = s.upptime.reserve_url; document.querySelectorAll('.reserve-link').forEach((a) => { a.href = s.upptime.reserve_url; }); }
  const own = s.probes?.last && !s.probes.stale ? `Sjekket ${ago(s.probes.last)}, hvert 5. minutt.` : '';
  const outside = s.upptime.last_check ? `Sjekk utenfra (GitHub) ${ago(s.upptime.last_check)}.` : '';
  $('#updated').textContent = `${own} ${outside} «Drift» kommer fra sidene selv hvert 5. minutt, og siden oppdateres hvert minutt mens den er åpen.`.trim();
  // Varsel bare når de egne sjekkene har stoppet. Da vises tallene fra GitHub, som kan være flere timer gamle.
  const stale = s.probes ? s.probes.stale : s.upptime.stale;
  const off = $('#offline');
  off.hidden = !stale;
  off.textContent = stale ? 'De faste sjekkene har ikke gått de siste 15 minuttene. Oppe/nede kan være gammelt.' : '';
}

// ---- Avansert ----

const SERVICE_NAME = { flights: 'Flylogg', wx: 'Været', airspace: 'Luftrom', account: 'Konto' };
const svcName = (id) => SERVICE_NAME[id] || id;
// Det bare delen selv har, og som ikke sendes hit: hver kilde i Været, revisjonsloggen og klubbdataene i Flylogg.
// Sidene finnes bare for eieren på delens egen adresse (beslutning 0002 i app), så Avansert er den ene inngangen.
const PART_DETAIL = {
  flights: ['https://flights.hofstad.net/?egen#/status', 'Mer i Flylogg: klubbdataene, revisjonsloggen og «Mål nå»'],
  wx: ['https://wx.hofstad.net/status', 'Mer i Været: hver kilde og innsamlingen'],
};

// ---- Grafer (SVG bygd med createElementNS, ingen HTML fra tekst) ----

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}, text) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
}
const shortDay = (d) => { const [, m, dd] = d.split('-'); return `${+dd}.${+m}.`; };
const shortHour = (iso) => { const d = new Date(iso); return `${d.getDate()}.${d.getMonth() + 1}. kl. ${String(d.getHours()).padStart(2, '0')}`; };

/**
 * Ett diagram med én serie: søyler (bar) eller linje (line). points: [{ label, value }]. fmt: tekst til verdien.
 * Hver søyle og hvert punkt har en tittel (hover og skjermleser), og høyeste og siste verdi står som tekst.
 */
function chart(title, points, { kind = 'bar', fmt = (v) => nf(0).format(v), cls = 's-main', empty = 'Ingen data ennå.' } = {}) {
  const box = el('figure', 'chart');
  box.append(el('figcaption', null, title));
  const vals = points.filter((p) => p.value != null);
  if (!vals.length) { box.append(el('p', 'quiet', empty)); return box; }
  const W = 320, H = 120, L = 4, R = 4, T = 14, B = 18;
  const max = Math.max(...vals.map((p) => p.value)) || 1;
  // Søyler starter på null. En linje bruker spennet mellom laveste og høyeste, så endringer synes; da står laveste verdi som tekst.
  const lo = kind === 'line' ? Math.min(...vals.map((p) => p.value)) : 0;
  const span = max - lo || max || 1;
  const x = (i) => L + ((W - L - R) * (points.length === 1 ? 0.5 : i / (points.length - 1)));
  const y = (v) => T + (H - T - B) * (1 - (v - lo) / span);
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${title}. Høyeste ${fmt(max)}, siste ${fmt(vals.at(-1).value)}.` });
  g.append(svg('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'axis' }));
  if (kind === 'bar') {
    const slot = (W - L - R) / points.length, bw = Math.max(2, Math.min(18, slot - 2));
    points.forEach((p, i) => {
      if (p.value == null) return;
      const h = Math.max(p.value > 0 ? 1.5 : 0, H - B - y(p.value));
      const rect = svg('rect', { x: L + slot * i + (slot - bw) / 2, y: H - B - h, width: bw, height: h, rx: Math.min(3, bw / 2), class: p.cls || cls });
      rect.append(svg('title', {}, `${p.label}: ${fmt(p.value)}`));
      g.append(rect);
    });
  } else {
    let d = '', pen = false;
    points.forEach((p, i) => { if (p.value == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`; pen = true; });
    g.append(svg('path', { d, class: `line ${cls}` }));
    points.forEach((p, i) => {
      if (p.value == null) return;
      const c = svg('circle', { cx: x(i), cy: y(p.value), r: 6, class: 'hit' });
      c.append(svg('title', {}, `${p.label}: ${fmt(p.value)}`));
      g.append(c);
    });
  }
  g.append(svg('text', { x: L, y: 10, class: 'tick' }, kind === 'line' ? `${fmt(lo)} – ${fmt(max)}` : `høyest ${fmt(max)}`));
  g.append(svg('text', { x: L, y: H - 4, class: 'tick' }, points[0].label));
  g.append(svg('text', { x: W - R, y: H - 4, class: 'tick end' }, points.at(-1).label));
  box.append(g);
  addFigShare(box, title);
  return box;
}

function serviceCharts(s) {
  const d = s.report?.detail;
  const wrap = el('section', 'chart-group');
  wrap.append(el('h3', null, svcName(s.service)));
  if (!d) { wrap.append(el('p', 'quiet', 'Sender ikke detaljer ennå.')); return wrap; }
  const days = d.api_days || [];
  const grid = el('div', 'charts');
  grid.append(
    chart('Kall per dag', days.map((x) => ({ label: shortDay(x.day), value: x.requests }))),
    chart('Feil (5xx) per dag', days.map((x) => ({ label: shortDay(x.day), value: x.errors })), { cls: 's-bad' }),
    chart('Snittid per dag', days.map((x) => ({ label: shortDay(x.day), value: x.avg_ms })), { kind: 'line', fmt: msText }),
    chart('Databasen per dag', (d.size_days || []).map((x) => ({ label: shortDay(x.day), value: x.db_bytes == null ? null : x.db_bytes / 1e6 })), { kind: 'line', fmt: (v) => `${nf(1).format(v)} MB` }),
  );
  if (d.harvest_days?.length) grid.append(chart('Nye målinger per dag', d.harvest_days.map((x) => ({ label: shortDay(x.day), value: x.new }))));
  wrap.append(grid);
  if (d.areas_7d?.length) {
    const det = el('details', 'areas');
    det.append(el('summary', null, 'API-et per del, siste 7 dager'));
    det.append(table([['Del'], ['Kall', 'num'], ['Feil', 'num'], ['Trege', 'num'], ['Snitt', 'num'], ['Lengste', 'num'], ['Siste feil']],
      d.areas_7d.map((a) => [{ text: a.area }, { text: nf(0).format(a.requests ?? 0), cls: 'num' }, { text: nf(0).format(a.errors ?? 0), cls: 'num' },
        { text: nf(0).format(a.slow ?? 0), cls: 'num' }, { text: msText(a.avg_ms), cls: 'num' }, { text: msText(a.max_ms), cls: 'num' }, { text: a.last_error_at ? ago(a.last_error_at) : '–' }])));
    wrap.append(det);
  }
  return wrap;
}

function probeCharts(probes) {
  const wrap = el('section', 'chart-group');
  wrap.append(el('h3', null, 'Sidene, sjekket hvert 5. minutt'));
  const grid = el('div', 'charts');
  for (const p of probes || []) {
    if (!p.hours.length) continue;
    const c = chart(`${p.name}: svartid per time`, p.hours.map((h) => ({ label: shortHour(h.t), value: h.ms })), { kind: 'line', fmt: msText });
    const down = p.hours.filter((h) => h.uptime != null && h.uptime < 100).length;
    c.append(el('p', 'quiet', down ? `${down} timer med feil siste 7 dager.` : 'Ingen feil siste 7 dager.'));
    grid.append(c);
  }
  wrap.append(grid);
  return wrap;
}

// ---- Dashbordet (fanen Målinger) ----
// Bygd av katalogen fra /api/v1/metrics: nye måletall og tjenester dukker opp av seg selv, uten kode per graf. Valget
// står i adressen (#/avansert/malinger?m=…&e=…&r=7d), så en graf kan lenkes til.

const METRIC_LABEL = {
  'http.server.request.count': 'Kall til API-et', 'http.server.request.errors': 'Feil (5xx) i API-et', 'http.server.request.slow': 'Trege kall',
  'http.server.request.duration': 'Snittid i API-et', 'db.client.size': 'Databasens størrelse', 'db.client.rows': 'Rader i databasen',
  'hofstadnet.probe.uptime': 'Oppe (egen sjekk)', 'hofstadnet.probe.duration': 'Svartid (egen sjekk)',
  'hofstadnet.d1.rows_written': 'Skrevne rader i D1', 'hofstadnet.d1.rows_read': 'Leste rader i D1',
  'hofstadnet.worker.requests': 'Kall til Workers', 'hofstadnet.worker.errors': 'Feil i Workers', 'hofstadnet.r2.bytes': 'Lagret i R2',
  'hofstadnet.harvest.runs': 'Hentinger', 'hofstadnet.harvest.new': 'Nye målinger', 'hofstadnet.harvest.errors': 'Feil ved henting',
};
// Ukjente navn vises som de er, uten hofstadnet. foran, så et nytt måletall får et lesbart navn uten ny kode
const metricLabel = (m) => METRIC_LABEL[m] || m.replace(/^hofstadnet\./, '').replace(/[._]/g, ' ');
const KIND_LABEL = { service: 'Tjenestene', site: 'Adressene', db: 'Databasene', worker: 'Workers', bucket: 'Lagringen' };
// Samme korte ord som tidsrommet i Været og perioden i Flylogg (docs/like-funksjoner.md i account)
const RANGES = [['24t', '24 t', 1], ['7d', '7 d', 7], ['30d', '30 d', 30], ['90d', '90 d', 90]];
const unitFmt = (u) => ({ ms: msText, bytes: bytesText, percent: (v) => pct(v, 2), count: countText })[u] || countText;
const SLOTS = 8;

function dashState() {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  return { m: q.get('m') || '', e: q.get('e') || '', r: RANGES.some((x) => x[0] === q.get('r')) ? q.get('r') : '7d' };
}
function setDashState(st) {
  const q = new URLSearchParams();
  if (st.m) q.set('m', st.m);
  if (st.e) q.set('e', st.e);
  q.set('r', st.r);
  // replaceState gir ikke hashchange, så fanen hentes ikke på nytt
  history.replaceState(null, '', `#/avansert/malinger?${q}`);
}

let dashNames = (x) => x;
async function dashboard(nameOf) {
  dashNames = nameOf;
  const box = $('#dash');
  let cat;
  try { cat = await getJson('api/v1/metrics'); } catch (e) { box.replaceChildren(retryNote('Fikk ikke hentet måletallene.', () => dashboard(nameOf), e)); return; }
  const metrics = cat.metrics;
  if (!metrics.length) { box.replaceChildren(emptyNote('Ingen måletall ennå.')); return; }
  const st = dashState();
  if (!metrics.some((x) => x.metric === st.m)) st.m = (metrics.find((x) => x.metric === 'http.server.request.count') || metrics[0]).metric;

  const form = el('div', 'dash-controls');
  const mSel = el('select'); mSel.id = 'dash-metric';
  for (const kind of Object.keys(KIND_LABEL)) {
    const list = metrics.filter((x) => x.kind === kind);
    if (!list.length) continue;
    const g = el('optgroup'); g.label = KIND_LABEL[kind];
    for (const x of list) { const o = el('option', null, metricLabel(x.metric)); o.value = x.metric; g.append(o); }
    mSel.append(g);
  }
  mSel.value = st.m;
  const eSel = el('select'); eSel.id = 'dash-entity';
  const fillEntities = () => {
    const c = metrics.find((x) => x.metric === mSel.value);
    const all = el('option', null, 'Alle'); all.value = '';
    eSel.replaceChildren(all, ...c.entities.map((x) => { const o = el('option', null, dashNames(x)); o.value = x; return o; }));
    eSel.value = c.entities.includes(st.e) ? st.e : '';
  };
  fillEntities();
  const seg = el('div', 'seg dash-range');
  seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Tidsrom');
  for (const [id, text] of RANGES) {
    const b = el('button', null, text); b.type = 'button'; b.dataset.range = id;
    b.setAttribute('aria-pressed', String(id === st.r));
    seg.append(b);
  }
  const lab = (text, ctl) => { const l = el('label', 'dash-field'); l.append(el('span', null, text), ctl); return l; };
  form.append(lab('Måletall', mSel), lab('Serie', eSel), seg);
  const out = el('div', 'dash-out');
  box.replaceChildren(form, out);

  const load = async () => {
    st.m = mSel.value; st.e = eSel.value;
    // Bare når Målinger er åpen: ellers ville adressen til en annen fane (et bokmerke til Logg) blitt byttet ut
    if (tab() === 'malinger') setDashState(st);
    const days = RANGES.find((x) => x[0] === st.r)[2];
    const to = Date.now(), from = to - days * 86400 * 1000;
    const q = new URLSearchParams({ metric: st.m, from: String(from), to: String(to) });
    if (st.e) q.set('entity', st.e);
    out.replaceChildren(el('p', 'quiet', 'Henter …'));
    try { out.replaceChildren(multiChart(await getJson(`api/v1/series?${q}`), days)); } catch (e) { out.replaceChildren(retryNote('Fikk ikke hentet serien.', load, e)); }
  };
  mSel.addEventListener('change', () => { st.e = ''; fillEntities(); load(); });
  eSel.addEventListener('change', load);
  seg.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-range]'); if (!b) return;
    st.r = b.dataset.range;
    seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    load();
  });
  await load();
}

/** Linjediagram med én linje per serie, felles tidsakse, forklaring, lesing ved peker og tabell. */
function multiChart(res, days) {
  const fmt = unitFmt(res.unit);
  const fig = el('figure', 'chart dash-chart');
  const title = metricLabel(res.metric);
  fig.append(el('figcaption', null, `${title} · per ${res.step === 'hour' ? 'time' : 'døgn'}`));
  // Flere enn åtte serier kan ikke skilles på farge: de øverste åtte etter siste verdi vises, resten står i tabellen
  const sorted = [...res.series].sort((a, b) => (b.points.at(-1)?.[1] ?? 0) - (a.points.at(-1)?.[1] ?? 0));
  const shown = sorted.slice(0, SLOTS);
  if (!shown.length) { fig.append(emptyNote('Ingen målinger i tidsrommet.')); return fig; }
  const from = Date.parse(res.from), to = Date.parse(res.to);
  const vals = shown.flatMap((s) => s.points.map((p) => p[1]));
  const lo = res.unit === 'percent' ? Math.min(...vals, 100) : 0;
  const hi = res.unit === 'percent' ? 100 : Math.max(...vals) || 1;
  // Bredden følger plassen, så teksten i grafen har samme størrelse på mobil og PC
  const W = Math.round(Math.max(300, Math.min(1100, $('#dash')?.clientWidth || 640))), H = Math.round(Math.min(260, Math.max(180, W * 0.4))), L = 6, R = 6, T = 16, B = 20;
  const x = (t) => L + (W - L - R) * Math.min(1, Math.max(0, (t - from) / (to - from)));
  const y = (v) => T + (H - T - B) * (1 - (v - lo) / ((hi - lo) || 1));
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${title}. ${shown.map((s) => `${dashNames(s.entity)}: siste ${fmt(s.points.at(-1)[1])}`).join('. ')}.` });
  for (const f of [0, 0.5, 1]) g.append(svg('line', { x1: L, x2: W - R, y1: y(lo + (hi - lo) * f), y2: y(lo + (hi - lo) * f), class: f ? 'grid' : 'axis' }));
  shown.forEach((s, i) => {
    let d = '';
    let prev = null;
    const gap = (res.step === 'hour' ? 3600 : 86400) * 1000 * 1.5;
    for (const [t0, v] of s.points) {
      const t = Date.parse(t0);
      d += `${prev != null && t - prev <= gap ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`;
      prev = t;
    }
    g.append(svg('path', { d, class: `mline c${i + 1}` }));
    if (s.points.length === 1) { const [t0, v] = s.points[0]; g.append(svg('circle', { cx: x(Date.parse(t0)), cy: y(v), r: 4, class: `mdot c${i + 1}` })); }
  });
  g.append(svg('text', { x: L, y: 11, class: 'tick' }, `${fmt(lo)} – ${fmt(hi)}`));
  const dfmt = (t) => (days <= 1 ? shortHour(new Date(t).toISOString()) : shortDay(new Date(t).toISOString().slice(0, 10)));
  g.append(svg('text', { x: L, y: H - 5, class: 'tick' }, dfmt(from)));
  g.append(svg('text', { x: W - R, y: H - 5, class: 'tick end' }, dfmt(to)));
  const cross = svg('line', { x1: -10, x2: -10, y1: T, y2: H - B, class: 'cross' });
  g.append(cross);
  const hit = svg('rect', { x: L, y: T, width: W - L - R, height: H - T - B, class: 'hitarea' });
  g.append(hit);
  fig.append(g);

  // Forklaringen: navn, farge og siste verdi, så fargen aldri er eneste kjennetegn
  const legend = el('ul', 'legend');
  shown.forEach((s, i) => {
    const li = el('li');
    const sw = el('span', `sw c${i + 1}`); sw.setAttribute('aria-hidden', 'true');
    li.append(sw, el('span', null, dashNames(s.entity)), el('span', 'num', fmt(s.points.at(-1)[1])));
    legend.append(li);
  });
  const read = el('p', 'readout quiet', shown.length > 1 ? 'Pek på grafen for å lese av verdiene.' : '');
  read.setAttribute('aria-live', 'polite');
  fig.append(legend, read);
  if (sorted.length > SLOTS) fig.append(el('p', 'quiet', `${sorted.length - SLOTS} serier til står bare i tabellen.`));

  // Lesing ved peker: nærmeste tidspunkt med en verdi, og verdien for hver serie der
  const times = [...new Set(shown.flatMap((s) => s.points.map((p) => Date.parse(p[0]))))].sort((a, b) => a - b);
  const at = (s, t) => s.points.find((p) => Date.parse(p[0]) === t)?.[1];
  const onMove = (ev) => {
    const box = g.getBoundingClientRect();
    const t = from + ((ev.clientX - box.left) / box.width * W - L) / (W - L - R) * (to - from);
    const near = times.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a), times[0]);
    cross.setAttribute('x1', x(near)); cross.setAttribute('x2', x(near));
    read.textContent = `${res.step === 'hour' ? shortHour(new Date(near).toISOString()) : shortDay(new Date(near).toISOString().slice(0, 10))}: ` +
      shown.map((s) => `${dashNames(s.entity)} ${at(s, near) == null ? '–' : fmt(at(s, near))}`).join(', ');
  };
  hit.addEventListener('pointermove', onMove);
  hit.addEventListener('pointerdown', onMove);
  hit.addEventListener('pointerleave', () => { cross.setAttribute('x1', -10); cross.setAttribute('x2', -10); });

  const det = el('details', 'areas');
  det.append(el('summary', null, 'Vis som tabell'));
  det.append(table([['Tid'], ...sorted.map((s) => [dashNames(s.entity), 'num'])],
    [...times].reverse().map((t) => [{ text: res.step === 'hour' ? shortHour(new Date(t).toISOString()) : shortDay(new Date(t).toISOString().slice(0, 10)) },
      ...sorted.map((s) => { const v = at(s, t); return { text: v == null ? '–' : fmt(v), cls: 'num' }; })])));
  fig.append(det);
  addFigShare(fig, fig.querySelector('figcaption')?.textContent || 'Graf');
  return fig;
}

// ---- Jobbene i alle tjenestene ----

const JOB_ORDER = { stuck: 0, failed: 0, late: 1, never: 2, ok: 3 };
function jobRows(services) {
  const rows = [];
  for (const s of services) {
    const r = s.report;
    if (!r) continue;
    const det = r.detail?.jobs;
    const list = det?.length ? det : Object.entries(r.jobs || {}).map(([id, state]) => ({ id, state }));
    for (const j of list) rows.push({ service: s.service, ...j });
  }
  return rows.sort((a, b) => (JOB_ORDER[a.state] ?? 9) - (JOB_ORDER[b.state] ?? 9) || svcName(a.service).localeCompare(svcName(b.service)) || a.id.localeCompare(b.id));
}
// Hver jobb kan foldes ut på stedet: hvorfor den står som den gjør, alle tidene og feilene i loggene for jobben.
// Hvilke som er åpne, og det som er hentet fra loggene, huskes, fordi fanen tegnes på nytt hvert minutt.
const openJobs = new Set();
const jobLogs = new Map();
const JOB_LOG_TTL = 5 * 60e3;
function jobFacts(j) {
  const rows = [['Sist kjørt', when(j.last_at)], ['Sist i orden', when(j.ok_at)], ['Neste', j.next_at ? when(j.next_at) : everyText(j.every_h) || '–'],
    ['Tid', j.ms == null ? '–' : j.ms >= 1000 ? `${nf(1).format(j.ms / 1000)} s` : msText(j.ms)], ['Antall', j.n == null ? '–' : nf(0).format(j.n)]];
  const dl = el('dl', 'job-facts');
  for (const [k, v] of rows) dl.append(el('dt', null, k), el('dd', null, v));
  return dl;
}
async function loadJobLogs(j, box, onTypes) {
  const key = `${j.service}/${j.id}`, hit = jobLogs.get(key);
  if (hit && Date.now() - hit.at < JOB_LOG_TTL) { try { box.replaceChildren(...hit.nodes()); } catch { box.replaceChildren(el('p', 'quiet', 'Fikk ikke vist loggene.')); } onTypes(hit.types); return; }
  box.replaceChildren(el('p', 'quiet', 'Søker i loggene …'));
  try {
    const d = await getJson(`api/v1/errors?service=${encodeURIComponent(j.service)}&action=${encodeURIComponent(`job.${j.id}`)}`);
    jobLogs.set(key, { at: Date.now(), types: d.logs?.types || [], nodes: () => errorDetailView(d, j.service, `job.${j.id}`, { inline: true }) });
  } catch (e) {
    // Feilen huskes i 30 s, men «Prøv igjen» spør på nytt med en gang
    jobLogs.set(key, { at: Date.now() - JOB_LOG_TTL + 30e3, types: [], nodes: () => [retryNote('Fikk ikke hentet loggene.', () => { jobLogs.delete(key); loadJobLogs(j, box, onTypes); }, e)] });
  }
  if (!box.isConnected) return;
  try { box.replaceChildren(...jobLogs.get(key).nodes()); } catch { box.replaceChildren(el('p', 'quiet', 'Fikk ikke vist loggene.')); }
  onTypes(jobLogs.get(key).types);
}
function jobMore(j) {
  const div = el('div', 'job-more');
  const why = jobWhy(j);
  div.append(el('h3', 'sub', 'Hvorfor'), ...why.map((t) => el('p', null, t)), jobFacts(j));
  const copy = [`Tjeneste: ${svcName(j.service)}`, `Jobb: ${j.id}`, `Tilstand: ${LEVEL[j.state]?.[1] || j.state}`, ...why,
    `Sist kjørt: ${when(j.last_at)}`, `Sist i orden: ${when(j.ok_at)}`, ...jobHints(j).map((x) => `Mulig årsak: ${x.cause} Sjekk: ${x.check}`)].join('\n');
  const act = el('div', 'row-actions'); act.append(copyButton(copy, `Kopier forklaringen for ${j.id}`)); div.append(act);
  const hints = el('div', 'job-hints');
  const showHints = (types) => {
    const h = jobHints(j, types);
    hints.replaceChildren(...(h.length ? [el('h3', 'sub', 'Hva kan være feil'), ...h.map((x) => { const p = el('div', 'job-hint'); p.append(el('p', null, x.cause), el('p', 'quiet', `Sjekk: ${x.check}`)); return p; })] : []));
  };
  showHints([]);
  div.insertBefore(hints, act);
  const logs = el('div', 'job-logs');
  div.append(el('h3', 'sub', 'Feil i loggene siste 7 dager'), logs);
  loadJobLogs(j, logs, showHints);
  return div;
}
function jobsTable(services, alarms = []) {
  // «Aldri kjørt» er to ting: ny og venter på første kjøring, eller har stått for lenge uten (alarmen job:…:never)
  const stuck = new Set((alarms || []).filter((a) => a.wait_first && a.due).map((a) => a.key));
  const rows = jobRows(services).map((j) => (j.state === 'never' && stuck.has(`job:${j.service}:${j.id}:never`) ? { ...j, state: 'stuck' } : j));
  if (!rows.length) return emptyNote('Ingen jobber meldt ennå.');
  const next = (j) => (j.next_at ? when(j.next_at) : everyText(j.every_h) || '–');
  const head = [['Tjeneste'], ['Jobb'], ['Tilstand'], ['Sist kjørt'], ['Sist i orden'], ['Tid', 'num'], ['Antall', 'num'], ['Neste'], ['Feil']];
  const w = table(head, []);
  const tbody = w.querySelector('tbody');
  for (const j of rows) {
    const key = `${j.service}/${j.id}`;
    const tr = el('tr', `job-row lvl-row-${j.state}`);
    const btn = el('button', 'job-toggle', j.id);
    btn.type = 'button';
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-label', `Vis hvorfor ${j.id} i ${svcName(j.service)} står som ${(LEVEL[j.state]?.[1] || j.state).toLowerCase()}`);
    const cells = [{ text: svcName(j.service) }, { node: btn }, { node: badge(JOB_STATE[j.state] || 'unknown', true) }, { text: j.last_at ? ago(j.last_at) : '–' },
      { text: j.ok_at ? ago(j.ok_at) : '–' }, { text: j.ms == null ? '–' : j.ms >= 1000 ? `${nf(1).format(j.ms / 1000)} s` : msText(j.ms), cls: 'num' },
      { text: j.n == null ? '–' : nf(0).format(j.n), cls: 'num' }, { text: next(j) },
      { text: j.error || (j.state === 'late' || j.state === 'failed' || j.state === 'never' || j.state === 'stuck' ? 'Trykk for forklaring' : ''), cls: j.error ? 'job-err' : 'job-err quiet' }];
    for (const c of cells) { const td = el('td', c.cls); if (c.node) td.append(c.node); else td.textContent = c.text; tr.append(td); }
    const more = el('tr', 'job-more-row');
    const td = el('td'); td.colSpan = head.length; more.append(td);
    const set = (open) => {
      btn.setAttribute('aria-expanded', String(open));
      tr.classList.toggle('open', open);
      more.hidden = !open;
      if (open) { openJobs.add(key); if (!td.firstChild) td.append(jobMore(j)); } else openJobs.delete(key);
    };
    tr.addEventListener('click', (ev) => { if (ev.target.closest('a, button:not(.job-toggle)')) return; set(btn.getAttribute('aria-expanded') !== 'true'); });
    set(openJobs.has(key));
    tbody.append(tr, more);
  }
  const box = el('div');
  box.append(w, el('p', 'quiet', 'Trykk på en jobb for å se hvorfor den står som den gjør, og feilene fra loggene. Feiltekstene viser aldri adresser, nøkler eller hvem.'));
  return box;
}

// ---- Metning: bruken av kontoen mot det planen har med ----

const bytesText = (v) => {
  if (v == null) return '–';
  const u = ['B', 'kB', 'MB', 'GB', 'TB']; let i = 0, x = v;
  while (x >= 1000 && i < u.length - 1) { x /= 1000; i++; }
  return `${nf(x < 10 && i ? 1 : 0).format(x)} ${u[i]}`;
};
const countText = (v) => {
  if (v == null) return '–';
  if (v >= 1e9) return `${nf(1).format(v / 1e9)} mrd.`;
  if (v >= 1e6) return `${nf(1).format(v / 1e6)} mill.`;
  return nf(0).format(Math.round(v));
};
// Andel av grensen: under 70 % i orden, til 100 % advarsel, over er rødt
const shareLevel = (x) => (x == null ? 'unknown' : x >= 1 ? 'down' : x >= 0.7 ? 'degraded' : 'up');

function meter(share, projShare) {
  const W = 200, H = 10, w = (v) => Math.max(0, Math.min(1, v)) * W;
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'meter', 'aria-hidden': 'true' });
  g.append(svg('rect', { x: 0, y: 0, width: W, height: H, rx: 4, class: 'meter-bg' }));
  if (projShare != null && projShare > share) g.append(svg('rect', { x: 0, y: 0, width: w(projShare), height: H, rx: 4, class: `meter-proj s-${shareLevel(projShare)}` }));
  g.append(svg('rect', { x: 0, y: 0, width: Math.max(w(share), share > 0 ? 2 : 0), height: H, rx: 4, class: `meter-used s-${shareLevel(share)}` }));
  return g;
}

function forecastText(f) {
  if (!f) return '';
  if (f.n < 7) return 'For kort historikk til anslag.';
  if (f.days == null) return 'Vokser ikke.';
  const sure = f.r2 >= 0.8 ? 'jevn vekst' : f.r2 >= 0.4 ? 'ujevn vekst, usikkert' : 'svært ujevn, bare et grovt anslag';
  const wk = f.days / 7;
  return `Med dagens vekst nås grensen om ${wk >= 104 ? 'mer enn to år' : wk >= 8 ? `ca. ${nf(0).format(wk)} uker` : `ca. ${nf(0).format(f.days)} dager`} (${sure}).`;
}

/** Kostnaden for én grense: «Med i planen» når den er innenfor, ellers det som kommer i tillegg. */
function costCell(c) {
  if (!c) return el('span', 'bar-cost none');
  const v = c.cost_projected || 0, lo = c.cost_low ?? v;
  if (!(v > 0)) return el('span', 'bar-cost', 'Med i planen');
  if (NOK && v * NOK.rate < 1) return el('span', 'bar-cost over', 'ca. under 1 kr');
  return el('span', 'bar-cost over', lo > 0 ? `+${span(lo, v)}` : `0 til +${usd(v)}`);
}

function usagePanel(u, missing, cost) {
  if (cost?.nok) NOK = cost.nok;
  // Kostnaden per grense ved månedsslutt: 0 kr når det er innenfor planen, ellers det som kommer i tillegg
  const costFor = (id) => cost?.items?.find((x) => x.id === id) || null;
  const box = el('div', 'usage');
  if (missing) { box.append(el('p', 'quiet', 'Lesetokenet for bruken av kontoen er ikke lagt inn ennå (scripts/setup.ps1).')); return box; }
  if (!u) { box.append(emptyNote('Ingen tall ennå. Bruken hentes én gang i timen.')); return box; }
  const fmt = (it, v) => (it.unit === 'bytes' ? bytesText(v) : it.unit === 'ms' ? `${countText(v)} ms` : countText(v));
  const shareOf = (it) => (it.projected ?? it.used) / it.limit;
  const top = [...u.items].sort((a, b) => shareOf(b) - shareOf(a))[0];
  // Svaret og søylene står i et kort, som kostnaden over; tabellene under er foldet sammen
  const card = el('article', 'card hn-card usage-card');
  box.append(card);
  // «CPU-tid» beholder store bokstaver: bare et ord med liten andre bokstav får liten forbokstav
  const lower = (t) => (/^.[a-zæøå]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t);
  const per = u.period ? `perioden ${dm(u.period.start)}–${dm(u.period.end)}` : 'perioden';
  if (top) card.append(el('p', 'lead-line', `Nærmest grensen: ${lower(top.label)} med ${pct(shareOf(top) * 100, 0)} ${top.per === 'month' ? `ventet ved slutten av ${per}` : 'nå'}.`));
  card.append(el('p', 'quiet', `Prosent og kroner er anslag for slutten av ${per} (${u.month_days_left} dager igjen), ikke det som er brukt. Brukt hittil står foran anslaget. Påløpt tillegg så langt: ${cost?.outlook ? usd(cost.outlook.extra_used) : '–'}.`));
  // Søylene: én linje per grense, med anslaget ved månedsslutt (eller det som ligger lagret nå) mot det planen har med
  const bars = el('ul', 'bars');
  for (const it of [...u.items].sort((a, b) => shareOf(b) - shareOf(a))) {
    const li = el('li', `bar s-${shareLevel(shareOf(it))}`);
    const track = el('span', 'bar-track');
    track.append(meter(it.used / it.limit, it.projected == null ? null : it.projected / it.limit));
    li.append(el('span', 'bar-label', it.label), track, el('span', 'bar-pct', pct(shareOf(it) * 100, 0)),
      el('span', 'bar-num', it.projected == null ? `${fmt(it, it.used)} av ${fmt(it, it.limit)}` : `brukt ${fmt(it, it.used)}, anslag ${span(it.low, it.projected, (v) => fmt(it, v))} av ${fmt(it, it.limit)}`), costCell(costFor(it.id)));
    bars.append(li);
  }
  card.append(bars);
  card.append(el('p', 'quiet', `Søylen: mørk del er brukt hittil, lys del anslaget ved periodeslutt. Lagring i R2 er snittet over perioden (GB-måneder), D1 det som ligger nå. Kronene er det anslaget koster i tillegg til planen. Hentet ${when(u.at)}.`));
  let last = null;
  const all = [];
  const rows = u.items.map((it) => {
    const shareUsed = it.used / it.limit, shareProj = it.projected == null ? null : it.projected / it.limit;
    const lvl = shareLevel(shareProj ?? shareUsed);
    const cell = el('div', 'meter-cell');
    cell.append(meter(shareUsed, shareProj));
    const note = [it.what ? `(${it.what})` : '', it.forecast ? forecastText(it.forecast) : ''].filter(Boolean).join(' ');
    const svc = it.service !== last ? it.service : '';
    last = it.service;
    return [{ text: svc, cls: 'svc-name m-hide' }, { text: it.label }, { node: cell, cls: 'm-hide' },
      { text: fmt(it, it.used), cls: 'num m-hide' }, { text: it.projected == null ? '–' : fmt(it, it.projected), cls: 'num m-hide' },
      { text: fmt(it, it.limit), cls: 'num' }, { node: badge(lvl, true, pct((shareProj ?? shareUsed) * 100, 0)) }, { text: note, cls: 'm-hide' }];
  });
  // På mobil vises bare grensen, det planen har med og andelen (av anslaget), så andelen ikke havner utenfor skjermen
  all.push(table([['Tjeneste', 'm-hide'], ['Grense'], ['Brukt og anslått', 'm-hide'], ['Brukt hittil', 'num m-hide'], ['Anslag ved periodeslutt', 'num m-hide'], ['Med i planen', 'num'], ['Andel'], ['Merknad', 'm-hide']], rows));
  all.push(el('p', 'quiet', `Anslaget legger farten nå til resten av perioden (${u.month_days_left} dager igjen): for hver database og Worker siste hele døgn, eller medianen av de tre siste når den er lavere, så engangsjobber som er ferdige, ikke ganges opp. Perioden ${u.period?.from_billing ? 'er hentet fra Cloudflare' : 'følger BILLING_DAY i oppsettet'}.`));
  box.append(fold('grenser', 'Alle grensene med tall', ...all));

  // Det som ikke hentes automatisk: grensen, et anslag der vi har et, og hva som trengs
  if (u.manual?.length) {
    const STATE = { estimate: ['unknown', 'Anslag'], free: ['up', 'Gratis'], info: ['up', 'Teller ikke'], missing: ['unknown', 'Mangler tilgang'] };
    const t = table([['Tjeneste'], ['Hva'], ['Grense'], ['Bruk', 'num'], ['Andel'], ['Hva som trengs']], u.manual.map((m) => {
      const [lvl, text] = STATE[m.state] || STATE.missing;
      const share = m.share == null ? null : badge(shareLevel(m.share), true, `ca. ${pct(m.share * 100, 0)}`);
      return [{ text: m.service, cls: 'svc-name' }, { text: m.label }, { text: m.limit }, { text: m.used == null ? '–' : (m.unit === 'bytes' ? bytesText(m.used) : countText(m.used)), cls: 'num' },
        { node: share || badge(lvl, true, text) }, { text: m.need }];
    }));
    t.classList.add('manual');
    box.append(fold('manuelt', 'Ikke hentet automatisk', t));
  }

  // D1-skrivingene: fast drift (medianen per dag) og engangsjobber (det som er over), per database
  const wr = [];
  wr.push(table([['Database'], ['Denne måneden', 'num'], ['Fast drift per dag', 'num'], ['Engangsjobber', 'num'], ['Størrelse', 'num']],
    u.writers.filter((w) => w.month || w.bytes).map((w) => [{ text: w.name }, { text: countText(w.month), cls: 'num' }, { text: countText(w.steady_per_day), cls: 'num' },
      { text: countText(w.one_off), cls: 'num' }, { text: bytesText(w.bytes), cls: 'num' }])));
  wr.push(el('p', 'quiet', 'Fast drift er medianen per dag de siste 14 dagene. Engangsjobber er det som kom over den, som innhenting av historikk.'));
  const charts = el('div', 'charts');
  const total = u.days.map((d, i) => ({ label: shortDay(d), value: u.writers.reduce((t, w) => t + (w.per_day[i] || 0), 0) }));
  charts.append(chart('Skrevne rader i D1 per dag, alle databaser', total, { fmt: countText }));
  const req = u.days.map((d, i) => ({ label: shortDay(d), value: u.scripts.reduce((t, w) => t + (w.per_day[i] || 0), 0) }));
  charts.append(chart('Kall til Workere per dag, alle', req, { fmt: countText }));
  const r2 = u.days.map((d, i) => { const v = u.buckets.map((b) => b.per_day[i]).filter((x) => x != null); return { label: shortDay(d), value: v.length ? v.reduce((t, x) => t + x, 0) : null }; });
  charts.append(chart('Lagring i R2', r2, { kind: 'line', fmt: bytesText }));
  wr.push(charts);
  box.append(fold('d1', 'Skrevne rader og kall per dag', ...wr));
  return box;
}

// ---- Kostnad (FinOps) ----
// Beregnet av listeprisene og bruken (src/cost.js), ikke fakturaen. Bare det som er over planen koster ekstra.

// Kronebeløpene bruker kursen fra kostnadstallene (Norges Bank, med dato), satt av costPanel
let NOK = null;
const usd = (v) => (v == null ? '–' : NOK ? `${nf(0).format(v * NOK.rate)} kr` : `${nf(2).format(v)} USD`);
// Detaljer som kan foldes ut. Hvilke som er åpne, huskes, fordi fanen tegnes på nytt hvert minutt.
const openFolds = new Set();
function fold(id, title, ...nodes) {
  const d = el('details', 'fold');
  d.dataset.fold = id;
  d.open = openFolds.has(id);
  d.append(el('summary', null, title), ...nodes.filter(Boolean));
  d.addEventListener('toggle', () => { if (d.open) openFolds.add(id); else openFolds.delete(id); });
  return d;
}
const COST_SVC = { flights: 'Flylogg', wx: 'Været', airspace: 'Luftrom', account: 'Konto', status: 'Status', web: 'hofstad.net', other: 'Felles og annet' };
const amountText = (kind, v) => (kind === 'bytes' ? bytesText(v) : kind === 'ms' ? `${countText(v)} ms` : countText(v));

function tabLink(tab, text) {
  const p = el('p', 'quiet tab-link');
  const a = el('a', null, `${text} →`);
  a.href = `#/avansert/${tab}`;
  p.append(a);
  return p;
}

// Prognosen fram i tid (/api/v1/forecast): kostnaden per måned i tre år med lav og høy, kostnaden om 3, 6, 12 og 36
// måneder per tjeneste, og når grensene nås. Egen vekst i prosent per år kan legges oppå målt vekst.
let forecastExtra = 0;
const monthText = (m) => (m == null ? 'ikke innen 10 år' : m < 1 ? 'nå' : m < 24 ? `om ${nf(0).format(m)} mnd.` : `om ${nf(1).format(m / 12)} år`);
const yearMonth = (d) => { if (!d) return '–'; const [y, m] = d.split('-'); return `${['jan.', 'feb.', 'mars', 'apr.', 'mai', 'juni', 'juli', 'aug.', 'sep.', 'okt.', 'nov.', 'des.'][+m - 1]} ${y}`; };
function forecastPanel(ahead, more) {
  const box = el('div', 'forecast');
  const form = el('form', 'filters');
  const label = el('label', null, 'Egen vekst i tillegg (% per år)');
  const input = el('input');
  Object.assign(input, { type: 'number', min: -90, max: 1000, step: 10, value: String(forecastExtra), inputMode: 'numeric', name: 'extra' });
  label.append(input);
  const presets = el('div', 'presets');
  for (const v of [0, 25, 50, 100]) {
    const b = el('button', 'btn small', v ? `+${v} %` : 'Bare målt');
    b.type = 'button';
    b.addEventListener('click', () => { input.value = String(v); load(); });
    presets.append(b);
  }
  form.append(label, presets);
  const out = el('div', 'forecast-out');
  form.addEventListener('submit', (ev) => { ev.preventDefault(); load(); });
  input.addEventListener('change', load);
  async function load() {
    const v = Math.max(-90, Math.min(1000, Number(input.value) || 0));
    forecastExtra = v;
    out.replaceChildren(el('p', 'quiet', 'Regner …'));
    try {
      const f = await getJson(`api/v1/forecast?extra=${v}`);
      const [top, details] = forecastView(f);
      out.replaceChildren(...top);
      form.hidden = !!(f?.check && !f.check.ok);
      more.querySelector('.fold-forecast')?.remove();
      const d = el('div', 'fold-forecast');
      d.append(...details);
      more.prepend(d);
      if (ahead && f?.horizons) {
        const y = f.horizons.find((h) => h.months === 12);
        ahead.textContent = f.check && !f.check.ok
          ? (f.check.reason === 'backfill' ? `Prognosen fram i tid kommer når hentingene er ferdige${f.check.until ? `, ca. ${dayText(f.check.until)}` : ''}.` : `Prognosen er usikker. Fast drift som i dag gir ca. ${usd(f.check.steady_month)} i måneden.`)
          : `Om ett år ca. ${usd(y?.total)} i måneden${v ? ` med ${v} % ekstra vekst` : ''}.`;
      }
    } catch (e) { out.replaceChildren(retryNote('Fikk ikke hentet prognosen.', load, e)); }
  }
  box.append(out, form);
  load();
  return box;
}
function unsureText(f) {
  const c = f.check;
  if (c.reason === 'backfill') return `Prognosen fram i tid er usikker til hentingene er ferdige${c.until ? ` (ca. ${dayText(c.until)})` : ''}. Nå står hentingen i ${c.services.map((x) => COST_SVC[x] || x).join(' og ')} for det meste av skrivingen, så det faste nivået kan først måles etterpå. Grafen kommer tilbake når tallene holder.`;
  return `Prognosen fram i tid er usikker: for få dager med tall, eller et hopp som ikke er fast drift. Fast drift som i dag gir ca. ${usd(c.steady_month)} i måneden.`;
}
function forecastView(f) {
  if (!f || f.error) return [[el('p', 'quiet', f?.error || 'Ingen prognose ennå.')], []];
  const top = [], details = [];
  const pending = (f.backfills || []).filter((b) => b.left > 0);
  const unsure = f.check && !f.check.ok;
  // Usikker fordi en henting pågår: setningen øverst sier det, og forklaringen står i «Hva prognosen bygger på»
  if (unsure && f.check.reason !== 'backfill') top.push(el('p', 'health', unsureText(f)));
  else if (!unsure && pending.length) top.push(el('p', 'quiet', `Foreløpig til hentingene er ferdige (${pending.map((b) => `${b.label.toLowerCase()} ca. ${b.eta ? dayText(b.eta) : 'ukjent'}`).join(', ')}). Det faste nivået ses først etterpå.`));
  // Et anslag som bygger på for lite, tegnes ikke: tallene står foldet sammen under
  if (!unsure) top.push(forecastChart(f));
  details.push(fold('grunnlag', 'Hva prognosen bygger på: engangs og fast', unsure ? el('p', 'health', unsureText(f)) : null, ...basisView(f)));
  if (f.data?.curve?.length) details.push(fold('data', 'Data lagret: målt og anslag', dataChart(f)));
  details.push(fold('tall', 'Prognosen i tall', table([['Om'], ['Måned'], ['Per måned', 'num'], ['Lav – høy', 'num']],
    f.horizons.map((h) => [{ text: h.months < 12 ? `${h.months} mnd.` : `${h.months / 12} år` }, { text: yearMonth(h.date) }, { text: usd(h.total), cls: 'num' },
      { text: `${usd(Math.min(h.lo, h.hi))} – ${usd(Math.max(h.lo, h.hi))}`, cls: 'num' }])),
    el('p', 'quiet', `Prognosen bygger på fast drift: nivået er medianen av de siste 3 dagene, og vekst regnes bare når det finnes minst 3 uker med tall (lagring 2 uker), høyst en dobling i året. Hentinger som tjenestene melder, regnes med det som er igjen, til de er ferdige. Engangshopp som en ny kopi eller en gjenopprettingstest forlenges ikke. Lav og høy er spredningen. D1 har en grense på 10 GB per database. Prisene er fra ${PRICE_NOTE}.`)));
  const amt = (l, v) => (l.kind === 'bytes' ? bytesText(v) : countText(v));
  const rows = f.limits.filter((l) => l.months != null || l.now / l.limit >= 0.1);
  details.push(fold('grensene', 'Når grensene nås', rows.length ? table([['Grense'], ['Per måned nå', 'num'], ['Nås'], ['Per måned da', 'num']],
    rows.map((l) => [{ text: `${l.label}${l.what ? ` (${l.what})` : ''}` }, { text: `${amt(l, l.now)} av ${amt(l, l.limit)}`, cls: 'num' },
      { text: l.months == null ? 'ikke innen 10 år' : `${yearMonth(l.date)} (${monthText(l.months)})` }, { text: usd(l.cost_then), cls: 'num' }]))
    : el('p', 'quiet', 'Ingen grenser nås innen 10 år med denne veksten.')));
  return [top, details];
}
// Data som ligger lagret: målt de siste 30 dagene (heltrukket) og anslaget tre år fram (dempet og stiplet), med et
// merke der en henting blir ferdig, så knekken i linja kan leses.
function dataChart(f) {
  const fig = el('figure', 'chart');
  fig.append(el('figcaption', null, 'Data lagret i D1 og R2: målt siste 30 dager og anslag tre år fram'));
  const hist = f.data.history, pts = f.data.curve;
  const W = 640, H = 200, L = 6, R = 6, T = 16, B = 20, split = 0.2;
  const hi = Math.max(...pts.map((p) => p.hi), ...hist.map((p) => p.bytes), 1) * 1.05;
  // Venstre femdel er de målte 30 dagene, resten de neste 36 månedene
  const xh = (i) => L + (W - L - R) * split * (hist.length > 1 ? i / (hist.length - 1) : 1);
  const xf = (m) => L + (W - L - R) * (split + (1 - split) * (m / 36));
  const y = (v) => T + (H - T - B) * (1 - v / hi);
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Data lagret: nå ${bytesText(pts[0].bytes)}, om ett år ${bytesText(pts[12].bytes)}, om tre år ${bytesText(pts[36].bytes)} (anslag).` });
  for (const fr of [0, 0.5, 1]) g.append(svg('line', { x1: L, x2: W - R, y1: y(hi * fr), y2: y(hi * fr), class: fr ? 'grid' : 'axis' }));
  g.append(svg('line', { x1: xf(0), x2: xf(0), y1: T, y2: H - B, class: 'grid' }));
  const band = pts.map((p) => `${xf(p.months).toFixed(1)} ${y(p.hi).toFixed(1)}`).join('L') + 'L' + [...pts].reverse().map((p) => `${xf(p.months).toFixed(1)} ${y(p.lo).toFixed(1)}`).join('L');
  g.append(svg('path', { d: `M${band}Z`, class: 'band proj' }));
  g.append(svg('path', { d: 'M' + pts.map((p) => `${xf(p.months).toFixed(1)} ${y(p.bytes).toFixed(1)}`).join('L'), class: 'mline proj' }));
  if (hist.length) g.append(svg('path', { d: 'M' + hist.map((p, i) => `${xh(i).toFixed(1)} ${y(p.bytes).toFixed(1)}`).join('L'), class: 'mline c1' }));
  g.append(svg('circle', { cx: xf(0), cy: y(pts[0].bytes), r: 4, class: 'mdot c1' }));
  for (const b of (f.backfills || []).filter((b) => b.days > 0 && b.days < 36 * 30.4)) {
    const m = b.days / 30.4;
    g.append(svg('circle', { cx: xf(m), cy: y(pts[Math.min(36, Math.round(m))].bytes), r: 3, class: 'mdot proj' }));
  }
  g.append(svg('text', { x: L, y: 11, class: 'tick' }, `0 – ${bytesText(hi)}`));
  g.append(svg('text', { x: L, y: H - 5, class: 'tick' }, '30 d. siden'));
  g.append(svg('text', { x: xf(0), y: H - 5, class: 'tick mid' }, 'Nå'));
  g.append(svg('text', { x: xf(12), y: H - 5, class: 'tick mid' }, '1 år'));
  g.append(svg('text', { x: W - R, y: H - 5, class: 'tick end' }, '3 år'));
  g.append(svg('text', { x: W - R, y: Math.max(T + 10, y(pts[36].bytes) - 8), class: 'tick end' }, bytesText(pts[36].bytes)));
  fig.append(g);
  const key = el('p', 'quiet chart-key');
  key.append(el('span', 'key-measured', 'Heltrukket: målt'), ' · ', el('span', 'key-proj', 'Stiplet og grå: anslag'), ' · Prikkene viser når en henting blir ferdig.');
  fig.append(key);
  addFigShare(fig, fig.querySelector('figcaption')?.textContent || 'Graf');
  return fig;
}

// Hva prognosen bygger på: fast tilvekst per tjeneste, og hentingene som pågår og når de blir ferdige
function basisView(f) {
  const out = [el('h4', 'sub', 'Fast drift per døgn')];
  const svcs = Object.entries(f.steady || {}).filter(([, v]) => v.bytes_per_day || v.rows_per_day).sort((a, b) => b[1].rows_per_day - a[1].rows_per_day);
  if (svcs.length) out.push(table([['Tjeneste'], ['Lagret per døgn', 'num'], ['Skrevne rader per døgn', 'num']],
    svcs.map(([k, v]) => [{ text: COST_SVC[k] || k }, { text: bytesText(v.bytes_per_day), cls: 'num' },
      { text: `${countText(v.rows_per_day)}${f.check?.services?.includes(k) ? ' (mest henting, ikke fast)' : ''}`, cls: 'num' }])));
  const bf = f.backfills || [];
  out.push(el('h4', 'sub', 'Engangs: hentinger som pågår'));
  if (bf.length) {
    const PACE = { reported: '', measured: ' (målt)', estimated: ' (anslått)', assumed: ' (antatt)' };
    out.push(table([['Henting'], ['Tjeneste'], ['Ferdig', 'num'], ['Igjen', 'num'], ['Ferdig ca.'], ['Skriver per døgn til da', 'num']],
      bf.map((b) => [{ text: b.label }, { text: COST_SVC[b.service] || b.service }, { text: pct(b.total ? (b.done / b.total) * 100 : 100, 0), cls: 'num' },
        { text: b.bytes_left != null ? `${countText(b.left)} (${bytesText(b.bytes_left)})` : countText(b.left), cls: 'num' },
        { text: b.left === 0 ? 'ferdig' : b.eta ? `${dayText(b.eta)}${PACE[b.pace] || ''}` : 'ukjent' }, { text: b.rows_per_day ? countText(b.rows_per_day) : '–', cls: 'num' }])));
    out.push(el('p', 'quiet', 'Det som er igjen av en henting, legges til lagringen til den er ferdig, og skrivingen den står for faller bort etterpå. Målt betyr at Status har regnet farten selv, anslått at den er regnet av veksten, og antatt at hentingen er satt til å bli ferdig innen en uke.'));
  } else {
    out.push(emptyNote('Ingen tjeneste melder hentinger som pågår.'));
  }
  return out;
}
const dayText = (d) => { const [y, m, dd] = d.split('-'); return `${+dd}.${+m}.${y}`; };
const PRICE_NOTE = 'prislistene hentet 26.12.2026, med R2-prisen som øker 15.3.2027';
function forecastChart(f) {
  const fig = el('figure', 'chart');
  fig.append(el('figcaption', null, 'Kostnad per måned: denne måneden (blå) og anslag tre år fram, med lav og høy'));
  const pts = f.curve;
  const W = 640, H = 200, L = 6, R = 6, T = 16, B = 20;
  const hi = Math.max(...pts.map((p) => p.hi), 10) * 1.05;
  const x = (m) => L + (W - L - R) * (m / 36);
  const y = (v) => T + (H - T - B) * (1 - v / hi);
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Kostnad per måned: nå ${usd(pts[0].total)}, om ett år ${usd(pts[12].total)}, om tre år ${usd(pts[36].total)}.` });
  for (const fr of [0, 0.5, 1]) g.append(svg('line', { x1: L, x2: W - R, y1: y(hi * fr), y2: y(hi * fr), class: fr ? 'grid' : 'axis' }));
  const band = pts.map((p) => `${x(p.months).toFixed(1)} ${y(p.hi).toFixed(1)}`).join('L') + 'L' + [...pts].reverse().map((p) => `${x(p.months).toFixed(1)} ${y(p.lo).toFixed(1)}`).join('L');
  // Alt etter nå er anslag: dempet og stiplet. Punktet for denne måneden bygger på målt bruk.
  g.append(svg('path', { d: `M${band}Z`, class: 'band proj' }));
  g.append(svg('path', { d: 'M' + pts.map((p) => `${x(p.months).toFixed(1)} ${y(p.total).toFixed(1)}`).join('L'), class: 'mline proj' }));
  g.append(svg('circle', { cx: x(0), cy: y(pts[0].total), r: 5, class: 'mdot c1' }));
  for (const h of f.horizons) {
    g.append(svg('circle', { cx: x(h.months), cy: y(h.total), r: 4, class: 'mdot proj' }));
    // Tallene står ved 1 og 3 år, der det er plass; alle står i tabellen under
    if (h.months >= 12) g.append(svg('text', { x: Math.min(W - R - 2, x(h.months)), y: Math.max(T + 10, y(h.total) - 8), class: `tick${h.months === 36 ? ' end' : ' mid'}` }, usd(h.total)));
  }
  g.append(svg('text', { x: L, y: 11, class: 'tick' }, `0 – ${usd(hi)}`));
  g.append(svg('text', { x: L, y: H - 5, class: 'tick' }, 'Nå'));
  g.append(svg('text', { x: x(12), y: H - 5, class: 'tick mid' }, '1 år'));
  g.append(svg('text', { x: x(24), y: H - 5, class: 'tick mid' }, '2 år'));
  g.append(svg('text', { x: W - R, y: H - 5, class: 'tick end' }, '3 år'));
  fig.append(g);
  addFigShare(fig, fig.querySelector('figcaption')?.textContent || 'Graf');
  return fig;
}

// Sammenligning med andre løsninger for databasen, regnet av fast drift (src/cost.js compare)
function comparePanel(cmp) {
  const out = [el('h3', 'sub', 'Andre løsninger for databasen')];
  if (cmp.stale) out.push(el('p', 'health', `Prisene for alternativene er ${cmp.age_days} dager gamle (hentet ${cmp.fetched}). Sjekk dem før du bruker tallene.`));
  const ids = cmp.alternatives.map((a) => a.id);
  out.push(table([['Bruk'], ...cmp.alternatives.map((a) => [a.label, 'num'])],
    cmp.rows.map((r) => {
      const best = ids.reduce((b, id) => (r.costs[id] < r.costs[b] ? id : b), ids[0]);
      return [{ text: r.factor === 1 ? 'Som i dag' : `${r.factor} ganger` }, ...ids.map((id) => ({ text: `${usd(r.costs[id])}${id === best ? ' ✓' : ''}`, cls: 'num' }))];
    })));
  const b = cmp.breakeven, label = (id) => cmp.alternatives.find((a) => a.id === id)?.label || id;
  out.push(el('p', b && b.factor <= 1 ? 'health' : 'quiet', b
    ? `Et bytte lønner seg først ved omtrent ${nf(1).format(b.factor)} ganger dagens bruk. Da koster Cloudflare ${usd(b.cloudflare)} i måneden og ${label(b.alternative)} ${usd(b.cost)}. Under det er Cloudflare billigst.`
    : 'Cloudflare er billigst opp til minst 50 ganger dagens bruk.'));
  const src = el('p', 'quiet');
  src.append(`Regnet av fast drift i en hel måned: ${nf(1).format(cmp.basis.written_m)} mill. skrevne og ${nf(0).format(cmp.basis.read_m)} mill. leste rader, ${nf(1).format(cmp.basis.d1_gb)} GB i D1 og ${nf(1).format(cmp.basis.r2_gb)} GB i R2. Bare databasen og R2 er med her, og alle har Workers Paid (5 USD) i tillegg. Neon er Launch via Hyperdrive, og Turso er den billigste av Developer og Scaler. ✓ er billigst. Egen server er ikke med, fordi driftsarbeidet ikke kan regnes som en formel. Priser hentet ${cmp.fetched}: `);
  cmp.alternatives.forEach((a, i) => { const l = el('a', null, a.label.replace(' (i dag)', '')); l.href = a.source; l.rel = 'noopener'; src.append(l, i < cmp.alternatives.length - 1 ? ', ' : '.'); });
  out.push(src);
  return out;
}

/** Et beløp som spenn når nedre og øvre anslag skiller seg, ellers ett tall */
const span = (lo, hi, f = usd) => (lo != null && Math.abs(hi - lo) >= 0.5 && f(lo) !== f(hi) ? `${f(lo)}–${f(hi)}` : f(hi));
/** Dato som «22.12.» */
const dm = (d) => { const [, m, day] = String(d).split('-'); return `${Number(day)}.${Number(m)}.`; };
/** Første linje i Kostnad: ventet tillegg for perioden og påløpt så langt, eller at grunnlaget er for tynt. */
function outlookLead(o) {
  const when = `${dm(o.period.start)}–${dm(o.period.end)}`;
  if (o.thin) return `Perioden ${when}: for få dager med tall til et anslag ennå. Påløpt tillegg så langt: ${usd(o.extra_used)}.`;
  if (!(o.extra_projected > 0)) return `Ingen tillegg ventet for perioden ${when}: alt holder seg innenfor planen. Påløpt tillegg så langt: ${usd(o.extra_used)}.`;
  if (!(o.extra_projected > 0) && !(o.extra_low > 0)) return `Ingen tillegg ventet for perioden ${when}. Påløpt tillegg så langt: ${usd(o.extra_used)}.`;
  const hi = Math.abs(o.extra_projected - o.extra_low) >= 0.5 && usd(o.extra_projected) !== usd(o.extra_low) ? ` Holder farten fra i dag seg hele perioden, med hentingene og analysen som pågår, blir det inntil ${usd(o.extra_projected)}.` : '';
  return `Ventet tillegg for perioden ${when}: minst ${usd(o.extra_low)}. Påløpt så langt: ${usd(o.extra_used)}.${hi}`;
}
/** Hvorfor, og neste periode: for hver type over planen hvor mye som var engangsjobber og farten nå. */
function outlookLines(o) {
  if (o.thin) return [];
  const lines = [];
  for (const d of o.drivers.slice(0, 2)) {
    let t = `${d.label} ventes å bli ${span(d.low, d.projected, (v) => amountText(d.kind, v))} av ${amountText(d.kind, d.included)} i planen (${span(d.cost_low, d.cost)}).`;
    if (d.one_off > 0.1 * d.used) t += ` Ca. ${amountText(d.kind, d.one_off)} av det som er brukt, var over dagens nivå: engangshentinger, bygging og testing (anslått, tjenestene melder ikke hva som er hva). Det regnes ikke videre.`;
    if (d.per_day != null) t += ` Farten nå er ca. ${amountText(d.kind, d.per_day)} i døgnet, i rolig drift ca. ${amountText(d.kind, d.quiet_per_day)}.`;
    lines.push(t);
  }
  const w = o.next.d1_rows_written;
  lines.push(o.next.extra > 0
    ? `En vanlig måned i drift: ca. ${usd(o.next.extra)} i tillegg (${o.next.over.map((x) => /^.[a-zæøå]/.test(x.label) ? x.label.charAt(0).toLowerCase() + x.label.slice(1) : x.label).join(', ')}).`
    : `En vanlig måned i drift holder seg innenfor planen${w ? ` (ca. ${amountText(w.kind, w.amount)} skrevne rader av ${amountText(w.kind, w.included)})` : ''}.`);
  lines.push('Rolig drift er det laveste døgnet de siste 14 dagene for hver database og Worker: målt, men uten at tjenestene melder hva som er henting og testing.');
  return lines;
}

function costPanel(c, missing) {
  const w = el('div', 'cost');
  if (missing) { w.append(el('p', 'quiet', 'Tallene mangler: lesetokenet for bruken er ikke satt.')); return w; }
  if (!c) { w.append(emptyNote('Ingen tall ennå. Bruken hentes én gang i timen.')); return w; }
  NOK = c.nok || null;
  const b = c.budget;
  const card = el('article', `card hn-card lvl-${b.over ? 'degraded' : 'up'}`);
  const o = c.outlook;
  // Konklusjonen først, regnet av målingene (src/cost.js outlook): tillegget i perioden, hva som driver det, og neste periode
  const answer = el('p', 'answer', o ? outlookLead(o) : `Ca. ${usd(c.projected)} for perioden.`);
  card.append(answer);
  if (o) for (const line of outlookLines(o)) card.append(el('p', 'answer-sub', line));
  const ahead = el('p', 'answer-sub', 'Regner prognosen …');
  card.append(ahead);
  const dl = el('dl', 'figs');
  // To tall side om side: denne perioden, med bygging, testing og henting, og en vanlig måned i drift med farten nå
  if (o && !o.thin) dl.append(fig('Denne perioden (med bygging, testing og henting)', span(o.this_period_low, o.this_period)), fig('Vanlig måned i drift', `ca. ${usd(o.normal_month)}`),
    fig('Av tillegget nå fra arbeidet vårt (anslått)', span(o.from_work, o.from_work_high)));
  else dl.append(fig('Anslag for perioden', usd(c.projected)));
  dl.append(fig('Påløpt hittil i perioden', usd(c.used)),
    fig('Budsjett', b.amount != null ? `${usd(b.amount)} (${pct(b.share * 100, 0)})` : `ikke satt, forslag ${usd(b.suggested)}`));
  card.append(dl);
  if (b.over) card.append(el('p', 'health', `Anslaget for perioden er over budsjettet på ${usd(b.amount)}.`));
  // En del av tallene er fra en eldre måling eller mangler: anslaget kan være for lavt
  const old = Object.entries(c.stale || {}).map(([k, at]) => `${k === 'd1' ? 'databasene' : 'loggene'} ${at ? `er fra ${new Date(at).toLocaleString('nb-NO', { timeZone: 'Europe/Oslo' })}` : 'mangler'}`);
  if (old.length) card.append(el('p', 'health', `Usikkert: tallene for ${old.join(', og ')}, fordi Cloudflare ikke svarte. Anslaget kan være for lavt.`));
  card.append(el('p', 'quiet', `Beregnet av listeprisene for ${c.plan} (hentet ${c.prices_fetched}) og bruken hittil, ikke fakturaen. Planen koster ${usd(c.base)} i måneden og har mye med. Bare det over koster ekstra.${NOK ? ` Kronene bruker ${NOK.source}s kurs ${nf(2).format(NOK.rate)} kr per USD fra ${NOK.date.split('-').reverse().join('.')}.` : ''}`));
  w.append(card);

  // Prognosen: grafen her, tallene og hva den bygger på foldet sammen under bruken mot grensene
  const more = el('div', 'cost-more');
  w.append(forecastPanel(ahead, more));
  const rest = el('div');

  rest.append(el('h3', 'sub', 'Per type'));
  rest.append(table([['Type'], ['Anslag for perioden', 'num'], ['Med i planen', 'num wide'], ['Andel', 'num'], ['Kostnad', 'num']],
    c.items.map((x) => [{ text: x.label }, { text: amountText(x.kind, x.projected_amount), cls: 'num' }, { text: amountText(x.kind, x.included), cls: 'num wide' },
      { node: badge(shareLevel(x.share), true, pct(x.share == null ? null : x.share * 100, 0)) }, { text: usd(x.cost_projected), cls: 'num' }])));
  if (c.logs_missing) rest.append(el('p', 'quiet', 'Loggene mangler i tallene (Workers Observability svarte ikke).'));
  const sw = c.steady_writes;
  if (sw) {
    rest.append(el('h3', 'sub', 'Skrevne rader: fast drift og engangsjobber'));
    rest.append(table([['Del'], ['Per måned', 'num'], ['Kostnad alene', 'num']], [
      [{ text: 'Fast drift (medianen per døgn siste 14 dager)' }, { text: `${countText(sw.rows)} (${pct(sw.share == null ? null : sw.share * 100, 0)} av planen)`, cls: 'num' }, { text: usd(sw.cost), cls: 'num' }],
      [{ text: 'Engangsjobber denne måneden (resten)' }, { text: countText(sw.one_off_rows), cls: 'num' }, { text: '–', cls: 'num' }],
    ]));
    rest.append(el('p', 'quiet', 'Engangsjobber som henting bakover går over av seg selv. Den faste delen avgjør hva det koster på sikt.'));
  }

  rest.append(el('h3', 'sub', 'Per tjeneste'));
  const svc = Object.entries(c.by_service).sort((a, x) => x[1] - a[1]);
  const share = (id) => { const t = c.items.find((x) => x.id === id); const all = Object.values(t?.usage_by || {}).reduce((s, v) => s + v, 0); return (k) => (all ? pct((t.usage_by[k] || 0) / all * 100, 0) : '–'); };
  const wr = share('d1_rows_written'), rq = share('workers_requests');
  rest.append(table([['Tjeneste'], ['Over planen', 'num'], ['Skrevne rader', 'num'], ['Kall', 'num']],
    (svc.length ? svc : [['other', 0]]).map(([k, v]) => [{ text: COST_SVC[k] || k }, { text: usd(v), cls: 'num' }, { text: wr(k), cls: 'num' }, { text: rq(k), cls: 'num' }])));
  rest.append(el('p', 'quiet', 'Kostnaden over planen fordeles etter hvor mye hver tjeneste brukte. Andelene viser hvem som driver bruken også når den er gratis.'));

  if (c.prices_stale) rest.append(el('p', 'health', `Prisene er ${c.prices_age_days} dager gamle (hentet ${c.prices_fetched}). Sjekk prislistene og oppdater PRICES i src/cost.js.`));
  const short = c.steady_month?.short || [];
  if (short.length) rest.append(el('p', 'health', `Fast drift er usikker: ${short.map((x) => `${x.name} har bare ${x.days} ${x.days === 1 ? 'dag' : 'dager'} med tall`).join(', ')}. Medianen kan derfor ha med engangsjobber som henting bakover, og sammenligningen og «Hva om» blir for høye. Tallene blir sikre etter en uke.`));
  if (c.compare) rest.append(...comparePanel(c.compare));

  rest.append(el('h3', 'sub', 'Hva om bruken øker'));
  const label = (id) => c.items.find((x) => x.id === id)?.label || id;
  const WHAT = { now: 'I dag, fast drift', stored: 'ganger så mye lagret', incoming: 'ganger så mye som kommer inn', all: 'ganger alt' };
  const inc = (v) => (v > 0 ? `+${usd(v)}` : v < 0 ? usd(v) : '0');
  rest.append(table([['Hva om'], ['Hele måneden, med planen', 'num'], ['Økning fra i dag', 'num'], ['Grenser i planen som passeres', 'wide']],
    c.scenarios.map((x) => [{ text: x.what === 'now' ? WHAT.now : `${x.factor} ${WHAT[x.what]}` }, { text: usd(x.total), cls: 'num' }, { text: x.what === 'now' ? '–' : inc(x.increase), cls: 'num' },
      { text: x.over.length ? x.over.map(label).join(', ') : 'Ingen', cls: 'wide' }])));
  rest.append(el('p', 'quiet', `Regnet av en hel måned i fast drift: medianen per døgn de siste 14 dagene for det som kommer inn (kall og skrevne rader), og det som ligger lagret nå. Engangsjobber som henting bakover er ikke med. «Lagret» er data som ligger i D1 og R2, og det er billig. «Kommer inn» er nye målinger, turer og kall, som gir skrevne rader, og over planen koster de 1 USD per million.${NOK ? ` Kronebeløpene bruker ${NOK.source}s kurs ${nf(2).format(NOK.rate)} kr per USD fra ${NOK.date.split('-').reverse().join('.')}.` : ''}`));
  more.append(fold('detaljer', 'Kostnaden per type og tjeneste, andre løsninger og «hva om»', ...rest.childNodes));
  return [w, more];
}

// Det som utløper. Lista ligger i databasen til Status (src/expiry.js), og bare eieren ser og endrer den her.
async function sendJson(url, method, body) {
  const tp = traceparent();
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', Accept: 'application/json', traceparent: tp }, cache: 'no-store', body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error(j?.error || `HTTP ${r.status}`); e.status = r.status; if (r.status >= 500) e.code = errorCode(j, tp); throw e; }
  return j;
}

function expiryForm(item, done) {
  const form = el('form', 'filters trace-form expiry-form');
  const field = (label, name, attrs = {}) => {
    const l = el('label', null, label); const i = el('input');
    Object.assign(i, { name, autocomplete: 'off', value: item?.[name] ?? '' }, attrs);
    l.append(i); form.append(l); return i;
  };
  field('Hva', 'name', { required: true, maxLength: 120 });
  field('Utløper', 'expires', { type: 'date' });
  field('Varsle dager før', 'notify_days', { type: 'number', min: 1, max: 365, step: 1, value: item?.notify_days ?? 45 });
  field('Brukes av', 'used_by', { maxLength: 300 });
  field('Slik fornyes det', 'renew', { maxLength: 600 });
  field('Lenke dit det lages (https)', 'renew_url', { type: 'url', maxLength: 500, placeholder: 'https://' });
  const cl = el('label', 'wide', 'Kommando (PowerShell, ber om verdien skjult)'); const ct = el('textarea');
  Object.assign(ct, { name: 'command', rows: 5, maxLength: 3000, spellcheck: false, value: item?.command ?? '' }); cl.append(ct); form.append(cl);
  field('Jobben som kjøres etterpå (https)', 'job_url', { type: 'url', maxLength: 500, placeholder: 'https://' });
  field('Slik ser du at det virker', 'verify', { maxLength: 600 });
  field('Merknad', 'note', { maxLength: 300 });
  const save = el('button', 'btn', 'Lagre'); save.type = 'submit';
  const cancel = el('button', 'btn', 'Avbryt'); cancel.type = 'button';
  form.append(save, cancel);
  if (item) { const del = el('button', 'btn', 'Slett'); del.type = 'button'; form.append(del);
    del.addEventListener('click', async () => { if (!window.confirm(`Slette «${item.name}» fra lista?`)) return; try { await sendJson(`api/v1/expiry/${item.id}`, 'DELETE'); done(true); } catch (e) { msg.textContent = `Fikk ikke slettet. ${e.message}${codeText(e)}`; } }); }
  const msg = el('p', 'quiet');
  form.append(msg);
  cancel.addEventListener('click', () => done(false));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    d.notify_days = d.notify_days === '' ? null : Number(d.notify_days);
    if (item) d.id = item.id;
    save.disabled = true;
    try { await sendJson('api/v1/expiry', 'POST', d); done(true); } catch (e) { msg.textContent = `Fikk ikke lagret. ${e.message}${codeText(e)}`; save.disabled = false; }
  });
  return form;
}

// Ett punkt åpnet: alt som trengs for å fornye det, med kopiknapp på kommandoen. Adressen har ?punkt=<id>, så
// e-postvarselet lenker rett hit, og punktet står åpent også når siden oppdaterer seg.
let lastExpiry = null;
function punktId() { return new URLSearchParams(location.hash.split('?')[1] || '').get('punkt'); }
function setPunkt(id) { history.replaceState(null, '', `#/avansert/avhengigheter${id ? `?punkt=${encodeURIComponent(id)}` : ''}`); }
const safeHttps = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);

function expiryDetail(i, onEdit) {
  const w = el('section', 'expiry-detail');
  w.setAttribute('aria-label', i.name);
  w.append(el('h3', null, i.name));
  const row = (label, node) => { const p = el('p'); p.append(el('strong', null, `${label}: `), node); w.append(p); };
  const link = (u, text) => { const a = el('a', null, text); a.href = u; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; };
  row('Utløper', document.createTextNode(i.expires ? `${i.expires}${i.days_left == null ? '' : i.days_left < 0 ? ' (utløpt)' : ` (${i.days_left} dager igjen)`}` : 'Ingen dato'));
  if (i.used_by) row('Brukes av', document.createTextNode(i.used_by));
  if (safeHttps(i.renew_url)) row('Lages her', link(i.renew_url, new URL(i.renew_url).host + new URL(i.renew_url).pathname.replace(/\/$/, '')));
  if (i.renew) row('Slik fornyes det', document.createTextNode(i.renew));
  if (i.command) {
    const head = el('p'); head.append(el('strong', null, 'Kommando '), copyButton(i.command, `Kopier kommandoen for ${i.name}`));
    const pre = el('pre', 'expiry-cmd'); pre.append(el('code', null, i.command));
    w.append(head, pre);
  }
  if (safeHttps(i.job_url)) row('Kjør etterpå', link(i.job_url, i.job_url.replace(/^https:\/\/github\.com\//, '')));
  if (i.verify) row('Slik ser du at det virker', document.createTextNode(i.verify));
  if (i.note) row('Merknad', document.createTextNode(i.note));
  w.append(el('p', 'quiet', 'Når det er fornyet: trykk Endre og sett ny dato. Da stopper varslet.'));
  const bar = el('p', 'expiry-bar');
  const e = el('button', 'btn small', 'Endre'); e.type = 'button'; e.addEventListener('click', onEdit);
  const c = el('button', 'btn small', 'Lukk'); c.type = 'button'; c.addEventListener('click', () => { setPunkt(null); w.remove(); });
  bar.append(e, ' ', c); w.append(bar);
  return w;
}

function expiryPanel(x) {
  const items = x?.items || [];
  const lvl = (i) => (i.days_left == null ? 'unknown' : i.days_left < 0 ? 'down' : i.days_left <= i.notify_days ? 'degraded' : 'up');
  const w = el('div');
  const edit = el('div');
  const reload = async (changed) => { edit.replaceChildren(); if (changed) { try { const s = await getJson('api/v1/services'); $('#expiry').replaceChildren(expiryPanel(s.expiry)); } catch { /* vises ved neste oppdatering */ } } };
  const open = (item) => { edit.replaceChildren(expiryForm(item, reload)); edit.querySelector('input')?.focus(); };
  const show = (item) => { setPunkt(item.id); edit.replaceChildren(expiryDetail(item, () => open(item))); edit.querySelector('h3')?.scrollIntoView({ block: 'nearest' }); };
  if (items.length) {
    w.append(table([['Hva'], ['Utløper'], ['Dager igjen', 'num'], ['Tilstand'], ['Brukes av'], ['', 'num']],
      items.map((i) => { const b = el('button', 'btn small', 'Endre'); b.type = 'button'; b.addEventListener('click', () => open(i));
        const a = el('a', null, i.name); a.href = `#/avansert/avhengigheter?punkt=${encodeURIComponent(i.id)}`;
        a.addEventListener('click', (ev) => { ev.preventDefault(); show(i); });
        return [{ node: a }, { text: i.expires || '–' }, { text: i.days_left == null ? '–' : nf(0).format(i.days_left), cls: 'num' },
          { node: badge(lvl(i), true, i.days_left == null ? 'Ukjent' : i.days_left < 0 ? 'Utløpt' : i.days_left <= i.notify_days ? 'Snart' : 'I orden') },
          { text: i.used_by || '' }, { node: b, cls: 'num' }]; })));
  } else w.append(el('p', 'quiet', 'Lista er tom ennå. Første gang hentes den fra operations i løpet av en time.'));
  const add = el('button', 'btn small', 'Legg til'); add.type = 'button'; add.addEventListener('click', () => open(null));
  const test = el('button', 'btn small', 'Send testvarsel'); test.type = 'button';
  const out = el('span', 'quiet');
  test.addEventListener('click', async () => { test.disabled = true; try { const r = await sendJson('api/v1/expiry/test', 'POST'); out.textContent = r.test ? ' Sendt. Se e-posten.' : ` Ikke sendt: ${r.skipped}.`; } catch (e) { out.textContent = ` Fikk ikke sendt. ${e.message}${codeText(e)}`; } test.disabled = false; });
  // Lasten ned lista som fil, som egen kopi (sikkerhetskopien til R2 kommer ved neste fornyelse av tokenene)
  const dl = el('button', 'btn small', 'Last ned lista'); dl.type = 'button';
  dl.addEventListener('click', () => {
    const keep = items.map(({ id, name, used_by, renew, expires, notify_days, note, renew_url, command, job_url, verify }) => ({ id, name, used_by, renew, expires, notify_days, note, renew_url, command, job_url, verify }));
    const url = URL.createObjectURL(new Blob([JSON.stringify({ exported: new Date().toISOString(), items: keep }, null, 2) + '\n'], { type: 'application/json' }));
    const a = el('a'); a.href = url; a.download = `utlop-${new Date().toISOString().slice(0, 10)}.json`; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  // Les inn en fil på samme form: punkter med samme id oppdateres, nye legges til, ingenting slettes
  const file = el('input'); file.type = 'file'; file.accept = 'application/json,.json'; file.hidden = true;
  const up = el('button', 'btn small', 'Les inn fil'); up.type = 'button'; up.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files?.[0]; file.value = '';
    if (!f) return;
    let body;
    try { body = JSON.parse(await f.text()); } catch { out.textContent = ' Fila er ikke gyldig JSON.'; return; }
    try {
      const r = await sendJson('api/v1/expiry/import', 'POST', body);
      const bad = r.errors?.length ? ` Ikke lest inn: ${r.errors.map((e) => `${e.name || 'uten navn'} (${e.error})`).join(', ')}.` : '';
      await reload(true);
      $('#expiry .expiry-bar span.quiet')?.replaceChildren(document.createTextNode(` Lest inn ${r.saved} punkter.${bad}`));
    } catch (e) { out.textContent = ` Fikk ikke lest inn. ${e.message}${codeText(e)}`; }
  });
  const bar = el('p', 'expiry-bar'); bar.append(add, ' ', test, ' ', dl, ' ', up, file, out);
  w.append(bar, edit);
  const want = punktId() && items.find((i) => i.id === punktId());
  if (want) show(want);
  w.append(el('p', 'quiet', `Lista ligger bare her, bak innloggingen. ${x?.mail ? 'Du får én e-post om dagen når noe er innenfor grensen, og samme punkt høyst én gang i uka til datoen er endret.' : 'E-postvarsel er ikke satt opp i denne publiseringen.'} Når noe er fornyet, setter du ny dato.`));
  return w;
}

// Fornyeren av Cloudflare-tokenene (token-rotator): siste kjøring og loggen, bare navn og datoer (src/rotation.js)
const ROT_RESULT = { ok: ['up', 'I orden'], due: ['degraded', 'Skal fornyes'], planned: ['degraded', 'Bare plan'], renewed: ['up', 'Fornyet'], failed: ['down', 'Feilet'] };
function rotationPanel(x) {
  const w = el('div');
  if (!x) { w.append(el('p', 'quiet', 'Fornyeren er ikke satt opp i denne publiseringen (ROTATION_REPORT_KEY mangler).')); return w; }
  const last = x.last?.report;
  if (!last) { w.append(emptyNote('Ingen rapport ennå. Fornyeren melder seg hver natt etter at den er satt opp.')); return w; }
  const hours = Math.floor((Date.now() - x.last.received) / 36e5);
  const silent = hours >= x.silent_hours;
  const head = el('p');
  head.append(badge(silent || !last.ok ? 'down' : 'up', true, silent ? 'Stille' : last.ok ? 'I orden' : 'Feilet'),
    ` Siste kjøring ${when(last.at)}${last.mode && last.mode !== 'on' ? ` (${last.mode === 'plan' ? 'bare plan' : 'slått av'})` : ''}.`,
    last.self?.expires ? ` Fornyerens eget token går ut ${last.self.expires}.` : '');
  w.append(head);
  if (last.problems?.length) { const ul = el('ul'); for (const p of last.problems) ul.append(el('li', null, p)); w.append(ul); }
  if (last.tokens?.length) {
    w.append(table([['Token'], ['Repo'], ['Går ut'], ['Dager igjen', 'num'], ['Resultat']], last.tokens.map((t) => {
      const [lvl, txt] = ROT_RESULT[t.result] || ['unknown', t.result];
      return [{ text: t.name }, { text: t.repo || '' }, { text: t.expires || '–' }, { text: t.days_left == null ? '–' : nf(0).format(t.days_left), cls: 'num' }, { node: badge(lvl, true, txt) }];
    })));
  }
  if (x.log?.length) {
    w.append(el('h3', null, 'Kjøringene'));
    w.append(table([['Når'], ['Resultat'], ['Fornyet'], ['Feilet']], x.log.slice(0, 30).map((r) => [
      { text: when(r.at) }, { node: badge(r.ok ? 'up' : 'down', true, r.ok ? 'I orden' : 'Feil') },
      { text: r.renewed?.length ? r.renewed.join(', ') : '–' }, { text: r.failed?.length ? r.failed.join(', ') : (r.problems ? `${r.problems} problem` : '–') },
    ])));
  }
  w.append(el('p', 'quiet', `Du får e-post når en kjøring feiler, og hvis fornyeren ikke har meldt seg på ${x.silent_hours} timer. Verdiene til tokenene kommer aldri hit.`));
  return w;
}

// Alarmene (src/alarms.js): det som er galt nå, og om det er sagt fra på e-post
function alarmsPanel(x) {
  const w = el('div');
  // En jobb som venter på første kjøring, vises i Jobber, ikke her, før ventetiden er ute
  const items = (x?.items || []).filter((a) => !(a.wait_first && !a.due));
  if (!items.length) w.append(emptyNote('Ingen åpne alarmer.'));
  else {
    const ul = el('ul', 'alarms');
    for (const a of items) {
      const tone = a.tone === 'bad' ? 'bad' : a.tone === 'calm' ? 'calm' : 'warn';
      const li = el('li', `alarm tone-${tone}`);
      li.append(badge(tone === 'bad' ? 'down' : tone === 'calm' ? 'calm' : 'degraded', true, tone === 'bad' ? 'Alarm' : tone === 'calm' ? 'Kostnad' : 'Obs'), ' ', el('strong', null, a.title));
      const meta = [a.note, `Siden ${when(a.since)}`, a.sent ? `e-post ${when(a.sent)}` : 'ikke sendt ennå'].filter(Boolean).join(' · ');
      li.append(el('div', 'quiet', meta));
      ul.append(li);
    }
    w.append(ul);
  }
  w.append(el('p', 'quiet', x?.mail
    ? 'Du får e-post når en tjeneste slutter å melde seg eller er nede, når en fast jobb stopper eller feiler en stund, når en planlagt jobb i GitHub ikke går, ved 70, 85 og 95 % av grensene der noe stopper, og én gang med ventet kostnad når noe går over det planen har med. Én påminnelse kl. 08 hver dag mens noe står åpent. Det samme står under Varsler i Konto.'
    : 'E-posten er ikke satt opp (ALERT_FROM og mottaker), så alarmene vises bare her og i Konto.'));
  return w;
}

// De planlagte jobbene i GitHub Actions (src/schedules.js): siste vellykkede kjøring og siste resultat
const JOB_LEVEL = { ok: ['up', 'I orden'], stale: ['down', 'Stille'], failed: ['down', 'Feilet'], blind: ['down', 'Får ikke hentet'], unknown: ['unknown', 'Ikke hentet'] };
function schedulesPanel(x) {
  const w = el('div');
  if (!x?.jobs?.length) { w.append(emptyNote('Ingen jobber å vise.')); return w; }
  w.append(table([['Jobb'], ['Siste vellykkede'], ['Siste kjøring'], ['Grense', 'num'], ['Status']], x.jobs.map((j) => {
    const [lvl, txt] = JOB_LEVEL[j.level] || JOB_LEVEL.unknown;
    const a = el('a', null, j.name); a.href = j.url; a.rel = 'noopener';
    return [{ node: a }, { text: j.last_ok ? when(j.last_ok) : '–' }, { text: j.last ? `${when(j.last.at)}${j.last.result === 'success' ? '' : ` (${j.last.result})`}` : '–' },
      { text: `${nf(0).format(j.max_hours)} t`, cls: 'num' }, { node: badge(lvl, true, txt) }];
  })));
  w.append(el('p', 'quiet', `GitHub hopper av og til over planlagte kjøringer. Hentes hver time (de ukentlige hver 6. time)${x.at ? `, sist ${when(x.at)}` : ''}. Du får e-post når en jobb ikke har lykkes innenfor grensen, eller siste kjøring feilet (se Alarmer under Jobber).`));
  return w;
}

// ---- Slå opp en feilkode fra en av sidene ----

// Forklaring på vanlig norsk av det første treffet: hva som skjedde, i hvilken tjeneste og del, og hva som kan gjøres
const TRACE_EVENT_TEXT = {
  'hofstadnet.api.failed': 'Et kall til API-et feilet inne i tjenesten, og siden fikk en intern feil (500)',
  'hofstadnet.request.failed': 'En forespørsel feilet inne i tjenesten',
  'hofstadnet.upstream.failed': 'Tjenesten fikk ikke svar fra en annen tjeneste den er avhengig av',
  'hofstadnet.job.failed': 'En fast jobb feilet',
};
const TRACE_ERROR_TEXT = { Error: 'en feil i koden eller i dataene', TypeError: 'en feil i koden (feil type verdi)', D1_ERROR: 'en feil i databasen', AbortError: 'tidsavbrudd', TimeoutError: 'tidsavbrudd' };
function traceExplain(x) {
  const svc = svcName(x['service.name'] || x.script || '') || 'en tjeneste';
  const what = TRACE_EVENT_TEXT[x['event.name']] || (x.severity_text === 'ERROR' ? 'En feil ble logget' : 'En hendelse ble logget');
  const parts = [`${what} i ${svc}`];
  if (x['http.route']) parts.push(`under ${x['http.route']}`);
  let t = `${parts.join(' ')}${x.at ? `, ${when(x.at)}` : ''}.`;
  const et = x['error.type'];
  if (et) t += ` Feiltypen er ${et}${TRACE_ERROR_TEXT[et] ? `, som betyr ${TRACE_ERROR_TEXT[et]}` : ''}.`;
  t += ' Prøv igjen om litt. Gjentar det seg, ligger detaljene i loggene til tjenesten hos Cloudflare under samme kode.';
  return t;
}

// Kopiknapp på hver linje: hele linjen som lesbar tekst med feilkoden, så den kan limes inn i en sak eller melding
function copyButton(text, label) {
  const b = el('button', 'btn small copy', 'Kopier');
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text); b.textContent = 'Kopiert'; } catch { b.textContent = 'Fikk ikke kopiert'; }
    setTimeout(() => { b.textContent = 'Kopier'; }, 2000);
  });
  return b;
}
function traceCopy(x, id) {
  const lines = [['Feilkode', id], ['Tid', x.at ? when(x.at) : ''], ['Tjeneste', svcName(x['service.name'] || x.script || '')], ['Hendelse', x['event.name']],
    ['Alvor', x.severity_text], ['Feiltype', x['error.type']], ['Del', x['http.route']], ['Status', x['http.response.status_code']], ['Forklaring', traceExplain(x)]]
    .filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${v}`).join('\n');
  return copyButton(lines, 'Kopier linjen med feilkoden');
}

function tracePanel() {
  const form = el('form', 'filters trace-form');
  // Egen melding om ugyldig kode, ikke nettleserens (den vises ikke overalt, blant annet ikke på iPad)
  form.noValidate = true;
  const label = el('label', null, 'Feilkode');
  const input = el('input');
  Object.assign(input, { name: 'code', autocomplete: 'off', spellcheck: false, required: true, pattern: '[0-9a-fA-F]{8,32}', placeholder: 'f.eks. 3fa9c1d2', inputMode: 'text' });
  label.append(input);
  const btn = el('button', 'btn', 'Slå opp'); btn.type = 'submit';
  form.append(label, btn);
  const out = el('div', 'trace-out');
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const id = input.value.trim().toLowerCase();
    if (!/^[0-9a-f]{8,32}$/.test(id)) { out.replaceChildren(el('p', 'quiet', 'Feilkoden er 8 til 32 tegn med 0–9 og a–f.')); return; }
    out.replaceChildren(el('p', 'quiet', 'Søker …'));
    try {
      const r = await getJson(`api/v1/trace/${id}`);
      if (r.error) { out.replaceChildren(el('p', 'quiet', r.error)); return; }
      if (!r.events.length) { out.replaceChildren(emptyNote('Fant ingenting de siste 7 dagene. Koden kan være eldre, eller fra et kall som ikke ble logget.')); return; }
      const first = r.events.find((x) => x.severity_text === 'ERROR') || r.events[0];
      out.replaceChildren(el('p', 'health', traceExplain(first)), table([['Tid'], ['Tjeneste'], ['Hendelse'], ['Alvor'], ['Feiltype'], ['Del'], ['Status', 'num'], ['', 'num']],
        r.events.map((x) => [{ text: x.at ? when(x.at) : '–' }, { text: x['service.name'] || x.script || '–' }, { text: x['event.name'] || '–' },
          { text: x.severity_text || '–' }, { text: x['error.type'] || '' }, { text: x['http.route'] || '' }, { text: x['http.response.status_code'] ?? '', cls: 'num' }, { node: traceCopy(x, id), cls: 'num' }])));
    } catch (e) { out.replaceChildren(retryNote('Fikk ikke søkt i loggene.', () => form.requestSubmit(), e)); }
  });
  const w = el('div'); w.append(form, out);
  w.append(el('p', 'quiet', 'Sidene viser en feilkode når et kall feiler. Søket går i loggene til alle tjenestene de siste 7 dagene og viser bare tid, tjeneste, hendelse og feiltype.'));
  return w;
}

// ---- API og MCP med token (src/tokenapi.js) ----

// Tokenene lages i Konto (Konto › Tokener), ikke her. Panelet forklarer bare hvordan de brukes.
function tokenPanel() {
  const w = el('div', 'tokens');
  // Under den samlede siden stopper skallet token-adressene, og Konto › Tokener brukes på Status sin egen adresse
  const own = UNDER_APP ? 'https://status.hofstad.net/' : `${location.origin}/`;
  const p = el('p');
  p.append('Tokenene til API-et og MCP lages, vises og trekkes tilbake i kontoen, felles for sidene: ',
    link(`${own}konto/tokener`, UNDER_APP ? 'Konto › Tokener på status.hofstad.net ↗' : 'Konto › Tokener'));
  const config = JSON.stringify({ mcpServers: { 'hofstadnet-status': { type: 'http', url: `${own}mcp`, headers: { Authorization: 'Bearer hn_…' } } } }, null, 2);
  const help = el('div', 'quiet');
  help.append(
    el('p', null, 'Tokenet gir bare lesing av det samme som Avansert viser: tilstand og årsak, jobber, logg, feil og feilkoder, målinger, bruk, kostnad og prognose. Aldri hvem.'),
    el('p', null, `REST: GET ${own}token/v1/status, /services, /errors?service=&action=, /trace/{feilkode}, /forecast, /metrics og /series?metric=. MCP: POST ${own}mcp.`),
    el('p', null, 'Send «Authorization: Bearer hn_…». Høyst 60 kall i minuttet og 2000 i døgnet per token. Tokenet virker bare for eieren, og bare med API eller MCP for Status i Konto.'),
    el('p', null, 'Oppsett for en MCP-klient (sett inn tokenet):'));
  w.append(p, help, el('pre', 'token-config', config), copyButton(config, 'Kopier oppsettet for MCP'));
  return w;
}

// ---- Samlet logg: revisjon og feil fra alle tjenestene ----

const EVENT_TEXT = {
  'token.create': 'Token laget', 'token.delete': 'Token slettet', 'access.grant': 'Tilgang gitt', 'access.revoke': 'Tilgang fjernet',
  'access.import': 'Tilganger importert', 'user.club': 'Klubb endret for bruker', 'user.delete': 'Bruker slettet', 'user.reject': 'Forespørsel avvist',
  'flight.delete': 'Tur slettet', 'link.delete': 'Appkobling fjernet', 'pilot.delete': 'Pilot slettet', 'pilot.share': 'Pilot delt',
  'club.edit': 'Klubb endret', 'club.logo': 'Klubblogo endret', 'club.create': 'Klubb laget', 'club.leave': 'Klubb forlatt',
};
const BY = { owner: 'eieren', user: 'en bruker', system: 'systemet' };
function eventText(e) {
  if (EVENT_TEXT[e.action]) return EVENT_TEXT[e.action];
  if (e.action.startsWith('job.')) return `Jobben ${e.action.slice(4)} feilet`;
  if (e.action.startsWith('api.')) return `Feil i API-et (${e.action.slice(4)})`;
  return e.action;
}
// ---- Detaljer om en feil (/api/v1/errors): fra loggene og rapporten, aldri hvem ----
function detailButton(service, action) {
  const b = el('button', 'btn small copy', 'Detaljer');
  b.type = 'button';
  b.setAttribute('aria-label', `Vis detaljer om ${action}`);
  b.addEventListener('click', () => showErrorDetail(service, action));
  return b;
}
async function showErrorDetail(service, action) {
  location.hash = '#/avansert/logg';
  const box = $('#err-detail');
  box.hidden = false;
  box.replaceChildren(el('h2', null, `${svcName(service)}: ${eventText({ action })}`), el('p', 'quiet', 'Søker i loggene …'));
  box.scrollIntoView({ block: 'start' });
  try {
    const d = await getJson(`api/v1/errors?service=${encodeURIComponent(service)}&action=${encodeURIComponent(action)}`);
    box.replaceChildren(...errorDetailView(d, service, action));
  } catch (e) { box.replaceChildren(el('h2', null, eventText({ action })), retryNote('Fikk ikke hentet detaljene.', () => showErrorDetail(service, action), e)); }
}
function errorDetailView(d, service, action, { inline = false } = {}) {
  const parts = [];
  const head = el('div', 'card-head');
  head.append(el('h2', null, `${svcName(service)}: ${eventText({ action })}`));
  const close = el('button', 'btn small copy', 'Lukk'); close.type = 'button';
  close.addEventListener('click', () => { $('#err-detail').hidden = true; });
  head.append(close);
  if (!inline) parts.push(head);
  const L = d.logs || {};
  const rep = d.report || {};
  const summary = [];
  if (rep.area) {
    const a = rep.area;
    summary.push(`Siste 7 dager: ${nf(0).format(a.errors)} av ${nf(0).format(a.requests)} kall feilet (${pct(a.requests ? a.errors / a.requests * 100 : null, 1)}). ${nf(0).format(a.slow)} var trege, snitt ${nf(0).format(a.avg_ms ?? 0)} ms, lengste ${nf(0).format(a.max_ms ?? 0)} ms.`);
  }
  if (rep.job && !inline) summary.push(`Jobben: ${rep.job.state}, sist kjørt ${when(rep.job.last_at)}, sist i orden ${when(rep.job.ok_at)}${rep.job.error ? `. Feil: ${rep.job.error}` : ''}.`);
  if (!L.error) summary.push(L.count ? `I loggene siste 7 dager: ${nf(0).format(L.count)} feil${L.count >= d.log_limit ? ' eller flere' : ''}, første ${when(L.first)}, siste ${when(L.last)}.` : 'Ingen feil i loggene siste 7 dager.');
  else summary.push(L.error);
  const p = el('p', null, summary.join(' '));
  parts.push(p);
  const copyText = [`Tjeneste: ${svcName(service)}`, `Hendelse: ${action}`, ...summary,
    ...(L.types?.length ? [`Feiltyper: ${L.types.map((t) => `${t.what} (${t.n})`).join(', ')}`] : []),
    ...(L.places?.length ? [`Sted i koden: ${L.places.map((t) => `${t.what} (${t.n})`).join(', ')}`] : []),
    ...(L.versions?.length ? [`Versjoner: ${L.versions.map((v) => `${v.version} (${v.n}, ${when(v.first)}–${when(v.last)})`).join(', ')}`] : []),
    ...(L.recent?.length ? [`Siste feilkoder: ${L.recent.map((x) => x.code).filter(Boolean).join(', ')}`] : [])].join('\n');
  const cp = el('div', 'row-actions'); cp.append(copyButton(copyText, 'Kopier detaljene')); parts.push(cp);
  if (!L.error && L.hours?.length) parts.push(hourBars(L.hours));
  if (rep.days?.length) {
    parts.push(el('h3', 'sub', 'Kall og feil per døgn i hele API-et'));
    parts.push(table([['Døgn'], ['Kall', 'num'], ['Feil', 'num'], ['Andel feil', 'num']], rep.days.slice(-10).reverse().map((x) => [{ text: shortDay(x.day) }, { text: nf(0).format(x.requests), cls: 'num' }, { text: nf(0).format(x.errors), cls: 'num' }, { text: pct(x.requests ? x.errors / x.requests * 100 : null, 1), cls: 'num' }])));
  }
  const list = (title, l) => { if (l?.length) { parts.push(el('h3', 'sub', title)); parts.push(table([[''], ['Antall', 'num']], l.map((x) => [{ text: x.what }, { text: nf(0).format(x.n), cls: 'num' }]))); } };
  list('Feiltype', L.types);
  list('Sted i koden', L.places);
  list('Svarkode', L.statuses);
  if (L.versions?.length) {
    parts.push(el('h3', 'sub', 'Versjon som kjørte'));
    parts.push(table([['Versjon'], ['Feil', 'num'], ['Første'], ['Siste']], L.versions.map((v) => [{ text: v.version }, { text: nf(0).format(v.n), cls: 'num' }, { text: when(v.first) }, { text: when(v.last) }])));
  }
  if (L.recent?.length) {
    parts.push(el('h3', 'sub', 'Siste feilkoder'));
    parts.push(table([['Tid'], ['Feilkode'], ['Feiltype'], ['Sted i koden'], ['Versjon'], ['', 'num']], L.recent.map((x) => {
      const a = el('a', null, x.code || '–');
      if (x.code) { a.href = '#/avansert/logg'; a.addEventListener('click', (ev) => { ev.preventDefault(); const f = $('#trace .trace-form'); const i = f.querySelector('input'); i.value = x.code; f.requestSubmit(); i.scrollIntoView({ block: 'center' }); }); }
      return [{ text: when(x.at) }, { node: a }, { text: x.type || '' }, { text: x.place || '' }, { text: x.version || '' },
        { node: copyButton([`Feilkode: ${x.code}`, `Tid: ${when(x.at)}`, `Tjeneste: ${svcName(service)}`, `Hendelse: ${action}`, `Feiltype: ${x.type || ''}`, `Sted i koden: ${x.place || ''}`, `Versjon: ${x.version || ''}`].join('\n'), 'Kopier linjen'), cls: 'num' }];
    })));
  }
  parts.push(el('p', 'quiet', 'Fra loggene til tjenesten og rapporten den sender. Bare tid, feiltype, sted i koden, versjon og feilkode, aldri hvem eller hva som ble sendt. Trykk på en feilkode for å slå den opp.'));
  return parts;
}
function hourBars(hours) {
  const fig = el('figure', 'chart');
  fig.append(el('figcaption', null, 'Feil per time siste døgn'));
  const W = 640, H = 120, T = 14, B = 18, max = Math.max(1, ...hours.map((h) => h.errors)), bw = W / hours.length;
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Feil per time siste døgn, høyst ${max} i en time.` });
  hours.forEach((h, i) => {
    const hh = (H - T - B) * (h.errors / max);
    if (h.errors) g.append(svg('rect', { x: i * bw + 1, y: H - B - hh, width: bw - 2, height: Math.max(1, hh), rx: 2, class: 'bar-err' }));
  });
  g.append(svg('line', { x1: 0, x2: W, y1: H - B, y2: H - B, class: 'axis' }));
  g.append(svg('text', { x: 0, y: 10, class: 'tick' }, `0 – ${max}`));
  g.append(svg('text', { x: 0, y: H - 4, class: 'tick' }, shortHour(hours[0].at)));
  g.append(svg('text', { x: W, y: H - 4, class: 'tick end' }, shortHour(hours.at(-1).at)));
  fig.append(g);
  addFigShare(fig, fig.querySelector('figcaption')?.textContent || 'Graf');
  return fig;
}

let logFilter = { service: '', kind: '' };
const STATE_TEXT = { ok: 'I orden', degraded: 'Problem', down: 'Nede', silent: 'Stille' };
function eventLog(services, changes = []) {
  const areaOf = (s, name) => (s.report?.detail?.areas_7d || []).find((a) => a.area === name);
  const jobOf = (s, id) => (s.report?.detail?.jobs || []).find((j) => j.id === id);
  const all = [...services.flatMap((s) => (s.report?.detail?.events || []).map((e) => {
    let more = '';
    if (e.action.startsWith('api.')) { const a = areaOf(s, e.action.slice(4)); if (a) more = `: ${nf(0).format(a.errors)} av ${nf(0).format(a.requests)} kall feilet siste 7 dager`; }
    if (e.action.startsWith('job.')) { const j = jobOf(s, e.action.slice(4)); if (j?.error) more = `: ${j.error}`; }
    return { ...e, service: s.service, more };
  })), ...changes.map((c) => ({ at: c.at, kind: 'state', action: `state.${c.to}`, by: 'system', service: c.service,
    text: c.to === 'ok' ? `I orden igjen etter ${(STATE_TEXT[c.from] || c.from).toLowerCase()}${c.reason ? ` (${c.reason})` : ''}` : `${STATE_TEXT[c.to] || c.to}${c.reason ? `: ${c.reason}` : ''}`, to: c.to }))]
    .sort((a, b) => (a.at < b.at ? 1 : -1));
  const box = el('div', 'log');
  const bar = el('div', 'filters');
  const pick = (label, key, options) => {
    const l = el('label', null, label);
    const sel = el('select');
    for (const [v, t] of options) { const o = el('option', null, t); o.value = v; if (logFilter[key] === v) o.selected = true; sel.append(o); }
    sel.addEventListener('change', () => { logFilter = { ...logFilter, [key]: sel.value }; box.replaceWith(eventLog(services, changes)); });
    l.append(sel);
    return l;
  };
  bar.append(
    pick('Tjeneste', 'service', [['', 'Alle'], ...[...new Set(all.map((e) => e.service))].map((s) => [s, svcName(s)])]),
    pick('Type', 'kind', [['', 'Alle'], ['audit', 'Revisjon'], ['error', 'Feil'], ['state', 'Tilstand']]),
  );
  box.append(bar);
  const shown = all.filter((e) => (!logFilter.service || e.service === logFilter.service) && (!logFilter.kind || e.kind === logFilter.kind));
  if (!shown.length) { box.append(emptyNote('Ingen hendelser siste 30 dager.')); return box; }
  const kindText = (e) => (e.kind === 'error' ? 'Feil' : e.kind === 'state' ? 'Tilstand' : 'Revisjon');
  const what = (e) => e.text || `${eventText(e)}${e.more || ''}`;
  const lineText = (e) => [['Når', when(e.at)], ['Tjeneste', svcName(e.service)], ['Type', kindText(e)], ['Hva', what(e)], ['Hendelse', e.action], ['Hvem', BY[e.by] || '–']]
    .map(([k, v]) => `${k}: ${v}`).join('\n');
  box.append(table([['Når'], ['Tjeneste'], ['Type'], ['Hva'], ['Hvem'], ['', 'num']],
    shown.slice(0, 200).map((e) => {
      const kind = e.kind === 'error' ? badge('failed', true, 'Feil') : e.kind === 'state' ? badge(e.to === 'ok' ? 'ok' : e.to, true, 'Tilstand') : el('span', 'lvl lvl-unknown small', 'Revisjon');
      const actions = el('span', 'row-actions');
      if (e.kind === 'error' && /^(api|job)\./.test(e.action)) actions.append(detailButton(e.service, e.action));
      actions.append(copyButton(lineText(e), 'Kopier linjen'));
      return [{ text: when(e.at) }, { text: svcName(e.service) }, { node: kind }, { text: what(e) }, { text: BY[e.by] || '–' }, { node: actions, cls: 'num' }];
    })));
  return box;
}
const JOB_STATE = { ok: 'ok', failed: 'failed', late: 'late', never: 'never', stuck: 'stuck' };

function table(head, rows) {
  const t = el('table');
  const tr = el('tr');
  for (const [h, cls] of head) tr.append(el('th', cls, h));
  const thead = el('thead'); thead.append(tr);
  const tbody = el('tbody');
  for (const r of rows) {
    const row = el('tr');
    for (const c of r) { const td = el('td', c.cls); if (c.node) td.append(c.node); else td.textContent = c.text; row.append(td); }
    tbody.append(row);
  }
  t.append(thead, tbody);
  const w = el('div', 'table-wrap'); w.append(t);
  return w;
}

// KI-kostnaden (src/aicost.js): regnet ut av kallene og tokenene tjenestene selv teller, med listeprisene. Ikke
// fakturaen, og ikke saldoen: de står bare i Console hos leverandøren, som også sender varselet når bruken nærmer seg.
const kr2 = (v, nok) => (v == null ? '–' : nok ? `${nf(2).format(v * nok.rate)} kr` : `${nf(4).format(v)} USD`);
function aiCostPanel(a) {
  const w = el('div', 'cost');
  if (!a) { w.append(emptyNote('Ingen KI-bruk meldt ennå. Flylogg og Været melder den med rapporten hvert 5. minutt.')); return w; }
  const nok = a.nok || null;
  const inc = a.included;
  const over = inc && (inc.extra_used > 0 || inc.extra_projected > 0);
  const card = el('article', `card hn-card lvl-${over ? 'degraded' : 'up'}`);
  const pctOf = (v) => `${nf(v < 0.1 ? 1 : 0).format(v * 100)} %`;
  card.append(el('p', 'answer', inc
    ? (over ? `Over kreditten: ca. ${kr2(inc.extra_projected ?? inc.extra_used, nok)} ekstra denne måneden.`
      : `Innenfor kreditten på ${nf(0).format(inc.usd)} USD i måneden. Ingen ekstra kostnad.`)
    : `Ca. ${kr2(a.projected, nok)} denne måneden`));
  const dl = el('dl', 'figs');
  dl.append(fig('Brukt hittil i måneden', `${kr2(a.used, nok)}${inc ? ` (${pctOf(inc.share_used)} av kreditten)` : ''}`),
    fig('Anslag for måneden', inc && !inc.sure ? 'for tidlig, under tre dager med tall' : `${kr2(a.projected, nok)}${inc ? ` (${pctOf(inc.share_projected)})` : ''}`),
    ...(inc ? [fig('Med i abonnementet', `${nf(0).format(inc.usd)} USD i måneden`)] : []),
    fig('Forrige måned', kr2(a.prev_used, nok)), fig('Høyst, med taket i tjenestene', a.cap_usd ? kr2(a.cap_usd, nok) : '–'));
  card.append(dl);
  if (inc) card.append(el('p', 'quiet', 'Annen bruk av samme kreditt (for eksempel i Console eller andre verktøy) er ikke med her. Saldoen står i Console.'));
  if (a.approx) card.append(el('p', 'quiet', 'Omtrentlig: noen eldre kall er ikke delt i inn og ut, og er regnet som inn. Det faktiske kan være litt høyere.'));
  if (a.unpriced?.length) card.append(el('p', 'health', `Mangler pris for ${a.unpriced.join(', ')}. Legg den inn i AI_PRICES i src/aicost.js.`));
  if (a.prices_stale) card.append(el('p', 'health', `Prisene er ${a.prices_age_days} dager gamle (hentet ${a.prices_fetched}). Sjekk prislisten og oppdater AI_PRICES i src/aicost.js.`));
  const month = (m) => { const [y, mo] = m.split('-'); return `${['jan.', 'feb.', 'mars', 'april', 'mai', 'juni', 'juli', 'aug.', 'sep.', 'okt.', 'nov.', 'des.'][Number(mo) - 1]} ${y}`; };
  card.append(table([['Funksjon'], ['Måned'], ['Kall', 'num'], ['Tokens inn / ut', 'num wide'], ['Kostnad', 'num']],
    a.items.map((x) => [{ text: x.label }, { text: month(x.month) },
      { text: `${nf(0).format(x.calls)}${x.cap != null && x.month === a.month ? ` av ${nf(0).format(x.cap)}` : ''}${x.failed ? ` (${x.failed} feilet)` : ''}`, cls: 'num' },
      { text: `${countText(x.in_tok + x.tokens)} / ${countText(x.out_tok)}`, cls: 'num wide' }, { text: kr2(x.usd, nok), cls: 'num' }])));
  const link = el('a', null, 'Cost i Console');
  link.href = 'https://platform.claude.com/spending/cost';
  link.rel = 'noopener';
  const p = el('p', 'quiet', `Regnet ut av det Flylogg og Været teller, med listeprisene hentet ${a.prices_fetched.split('-').reverse().join('.')}, ikke fakturaen. Annen bruk på samme konto er ikke med. Den faktiske kostnaden står under `);
  p.append(link, document.createTextNode(`, og varselet når bruken nærmer seg grensen kommer derfra.${nok ? ` Kronene bruker ${nok.source}s kurs ${nf(2).format(nok.rate)} kr per USD.` : ''}`));
  card.append(p);
  w.append(card);
  return w;
}

function serviceCard(s) {
  const r = s.report;
  const card = el('article', `card hn-card lvl-${s.shown === 'ok' ? 'up' : s.shown}`);
  const head = el('div', 'card-head');
  const title = el('div', 'card-title');
  title.append(el('h2', 'name', svcName(s.service)),
    el('span', 'meta', s.received ? `Meldt ${ago(s.received)}, melder ${s.every_ms >= 3600 * 1000 ? 'hver time' : 'hvert 5. minutt'}${r?.version ? ` · versjon ${r.version}` : ''}` : 'Har aldri meldt'));
  head.append(title, badge(s.shown));
  card.append(head);
  if (!r) return card;
  // Hvorfor tjenesten ikke er i orden, og siden når. Linjene med en del av API-et eller en jobb kan åpnes.
  if (s.reasons?.length) {
    const why = el('div', 'why');
    why.append(el('p', 'health', `Hvorfor${s.state_since ? `, siden ${when(s.state_since)}` : ''}:`));
    const ul = el('ul');
    for (const x of s.reasons) {
      const li = el('li', null, x.text);
      if (x.action) li.append(' ', detailButton(s.service, x.action));
      ul.append(li);
    }
    why.append(ul);
    card.append(why);
  }

  const dl = el('dl', 'figs');
  dl.append(
    fig('I orden 1 d', pct(s.ok_share.day == null ? null : s.ok_share.day * 100, 1)),
    fig('I orden 7 d', pct(s.ok_share.week == null ? null : s.ok_share.week * 100, 1)),
    fig('Ferske kilder', r.sources ? `${r.sources.fresh ?? '–'} av ${r.sources.total ?? '–'}` : '–'),
  );
  card.append(dl);

  const a = r.api_24h || {};
  const slo = r.slo_28d || {};
  const share = (v) => (v == null ? '–' : pct(v * 100, 2));
  // api_24h er i dag og i går etter UTC-døgn (fra 24 til 48 timer), så overskriften sier det. Uten tall: ikke målt.
  const num = (v) => (v == null ? 'ikke målt' : nf(0).format(v));
  card.append(table([['API i dag og i går (UTC)'], ['', 'num']], [
    [{ text: 'Kall' }, { text: num(a.requests), cls: 'num' }],
    [{ text: 'Feil' }, { text: num(a.errors), cls: 'num' }],
    [{ text: 'Trege' }, { text: num(a.slow), cls: 'num' }],
    [{ text: 'Snittid' }, { text: msText(a.avg_ms), cls: 'num' }],
    [{ text: 'Mål 28 d: tilgjengelig' }, { text: share(slo.availability), cls: 'num' }],
    [{ text: 'Mål 28 d: raske svar' }, { text: share(slo.latency), cls: 'num' }],
    [{ text: 'Mål 28 d: ferske data' }, { text: share(slo.freshness), cls: 'num' }],
  ]));

  const jobs = Object.values(r.jobs || {});
  const badJobs = jobs.filter((x) => x !== 'ok').length;
  card.append(el('p', 'quiet', `${jobs.length} jobber${badJobs ? `, ${badJobs} trenger tilsyn` : ', alle i orden'}. Se Jobber under.`));
  const errs = Object.entries(r.errors || {});
  const rows = errs.map(([id, st]) => [{ text: `Feilrate: ${id}` }, { node: badge(st === 'ok' ? 'ok' : st, true) }]);
  if (r.backup) rows.push([{ text: 'Sikkerhetskopi' }, { node: badge(r.backup.state || 'unknown', true, `${(LEVEL[r.backup.state] || LEVEL.unknown)[1]}${r.backup.age_h != null ? `, ${nf(0).format(r.backup.age_h)} t gammel` : ''}`) }]);
  if (r.size) rows.push([{ text: 'Database' }, { text: `${r.size.db_bytes == null ? '–' : nf(1).format(r.size.db_bytes / 1e6)} MB, ${r.size.rows == null ? '–' : nf(0).format(r.size.rows)} rader` }]);
  if (rows.length) card.append(table([['Annet'], ['']], rows));
  const more = PART_DETAIL[s.service];
  if (more) { const p = el('p', 'quiet'); const a = link(more[0], `${more[1]} ↗`); a.target = '_blank'; a.rel = 'noopener'; p.append(a); card.append(p); }
  return card;
}

// Arkitekturen hentes først når fanen åpnes, og endres ikke mens siden står oppe
function arch() {
  showArchitecture($('#arch'), (u) => getJson(u)).catch((e) => { $('#arch').replaceChildren(retryNote('Fikk ikke hentet arkitekturen.', arch, e)); });
}
$('#arch')?.addEventListener('ark-redraw', arch);

// Avansert er bare for innloggede. Uten hintet fra de andre sidene (utløpt, eller ingen annen side åpnet i nettleseren)
// går siden likevel én gang per fane til /api/login: har man en økt hos Google, er man inne uten et trykk, og ellers
// kommer innloggingen fra Access, som knappen ville gitt. Etter ett forsøk vises kortet med knappen, så det blir aldri
// en løkke. Ikke etter et nei (ingen tilgang) eller uten nett.
const ADV_TRIED = 'hn_avansert_forsokt';
function advLoginOnce() {
  try {
    if (navigator.onLine === false || localStorage.getItem('hn_ingen_tilgang') || sessionStorage.getItem(ADV_TRIED)) return false;
    sessionStorage.setItem(ADV_TRIED, '1');
  } catch { return false; }
  location.assign('api/login');
  return true;
}

async function showAdvanced() {
  try {
    const s = await getJson('api/v1/services', { redirect: 'manual' });
    // Felles innlogging (sso.js): de andre sidene på domenet kan nå logge inn uten et trykk
    window.HnSso?.signedIn();
    try { sessionStorage.removeItem(ADV_TRIED); } catch { /* privat modus */ }
    $('#login').hidden = true;
    $('#account-links').hidden = false;
    // Tjenester som aldri har meldt (som en ny tjeneste før første rapport), vises bare som en linje
    const live = s.services.filter((x) => x.report);
    const waiting = s.services.filter((x) => !x.report).map((x) => svcName(x.service));
    $('#services').replaceChildren(...live.map(serviceCard));
    $('#waiting').textContent = waiting.length ? `Venter på første rapport fra ${waiting.join(', ')}.` : '';
    $('#alarms').replaceChildren(alarmsPanel(s.alarms));
    $('#fetching').replaceChildren(fetchingPanel(s.fetching, { el, table, badge, svcName, emptyNote }));
    $('#jobs').replaceChildren(jobsTable(live, s.alarms?.items));
    $('#graphs').replaceChildren(probeCharts(s.probes), ...live.map(serviceCharts));
    const siteName = Object.fromEntries((s.probes || []).map((p) => [p.slug, p.name]));
    dashboard((id) => SERVICE_NAME[id] || siteName[id] || id);
    $('#events').replaceChildren(eventLog(live, s.transitions || []));
    $('#usage').replaceChildren(usagePanel(s.usage, s.usage_missing, s.cost));
    const [costBox, costMore] = [].concat(costPanel(s.cost, s.usage_missing));
    $('#cost').replaceChildren(costBox);
    $('#cost-more').replaceChildren(...(costMore ? [costMore] : []));
    $('#ai-cost').replaceChildren(aiCostPanel(s.ai_cost));
    // Et skjema som er åpent, skal ikke viskes ut når siden oppdaterer seg hvert minutt
    lastExpiry = s.expiry;
    if (!$('#expiry .expiry-form')) $('#expiry').replaceChildren(expiryPanel(s.expiry));
    $('#rotation').replaceChildren(rotationPanel(s.rotation));
    $('#schedules').replaceChildren(schedulesPanel(s.schedules));
    if (!$('#trace').childElementCount) $('#trace').replaceChildren(tracePanel());
    if (!$('#tokens').childElementCount) $('#tokens').replaceChildren(tokenPanel());
    $('#adv-parts').hidden = false;
    $('#adv-tabs').hidden = false;
    showTab();
    if (tab() === 'arkitektur') arch();
    $('#adv-updated').textContent = `Hentet ${when(s.generated)}. Bare for eieren.`;
  } catch (e) {
    // Uten innlogging svarer Access med en omdirigering (status 0 her) eller 403. Er man innlogget på en annen side på
    // domenet, går siden én gang til /api/login i stedet (sso.js). Uten tilgang prøver den ikke igjen.
    const denied = new URLSearchParams(location.search).has('ingen-tilgang');
    if (denied) window.HnSso?.denied();
    else if (e.status === 0 || e.status === 401) {
      const hinted = window.HnSso?.has();
      if (window.HnSso?.tryAuto()) return;
      if (!hinted && advLoginOnce()) return;
    }
    $('#services').replaceChildren();
    $('#adv-parts').hidden = true;
    $('#adv-tabs').hidden = true;
    $('#adv-updated').textContent = '';
    $('#login').hidden = false;
    $('#adv-title').textContent = 'Avansert';
    // Innlogget uten tilgang (403): si det, og ikke vis innloggingsknappen
    const noAccess = new URLSearchParams(location.search).has('ingen-tilgang') || e.status === 403;
    $('#login-denied').hidden = !noAccess;
    $('#login .sso').hidden = noAccess;
    $('#login-h').textContent = noAccess ? 'Ingen tilgang til Avansert' : 'Logg inn for Avansert';
    if (e.status && e.status !== 403 && e.status !== 401) retryNote('Fikk ikke hentet rapportene.', () => render(), e, $('#adv-updated'));
  }
}

// ---- Visning ----

function view() { return location.hash.startsWith('#/avansert') ? 'advanced' : 'overview'; }

// Underfanene i Avansert har egne adresser (#/avansert/jobber og så videre), så de kan lenkes til og bokmerkes
// Metning og Kostnad er én fane (Bruk og kostnad). Gamle lenker til #/avansert/metning går dit.
const TABS = ['oversikt', 'jobber', 'malinger', 'kostnad', 'avhengigheter', 'logg', 'api', 'arkitektur'];
function tab() { let t = (location.hash.split('?')[0].split('/')[2]) || 'oversikt'; if (t === 'metning') t = 'kostnad'; return TABS.includes(t) ? t : 'oversikt'; }
function showTab() {
  const t = tab();
  document.querySelectorAll('#advanced .tab').forEach((s) => { s.hidden = s.dataset.tab !== t; });
  document.querySelectorAll('#adv-tabs a').forEach((a) => { if (a.dataset.tab === t) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  $('#adv-tabs a[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const name = $('#adv-tabs a[aria-current]')?.textContent || 'Tjenester';
  document.title = `${name} · Status · hofstad.net`;
  // Overskriften på visningen, som «Turer» i Flylogg. Uten innlogging står «Avansert» (showAdvanced).
  if (!$('#adv-parts').hidden) $('#adv-title').textContent = name;
}

async function render() {
  const v = view();
  // Avansert ligger på den samlede siden. Reserven når den er nede: ?her (toapp.js).
  if (v === 'advanced') {
    let to = null;
    try { to = appTarget(location, sessionStorage); } catch { to = appTarget(location, null); }
    if (to) { location.replace(to); return; }
  }
  $('#overview').hidden = v !== 'overview';
  $('#advanced').hidden = v !== 'advanced';
  document.querySelectorAll('.nav a[data-view]').forEach((a) => { if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  document.title = 'Status · hofstad.net';
  if (v === 'advanced') showTab();
  // Knappen finnes bare i det gamle toppfeltet: det felles toppfeltet fra Konto (shell.js) har den ikke
  const btn = $('#refresh');
  btn?.classList.add('spin');
  try {
    if (v === 'advanced') await showAdvanced();
    else await showOverview();
  } catch (e) {
    $('#hero-text').textContent = 'Fikk ikke hentet statusen';
    retryNote('Se reservesiden på GitHub hvis det varer.', () => render(), e, $('#hero-sub'));
  } finally { btn?.classList.remove('spin'); }
}

// Bytte av underfane i Avansert henter ikke på nytt: tallene er alt der
let lastView = view();
window.addEventListener('hashchange', () => {
  document.querySelector('.menu')?.removeAttribute('open');
  const v = view();
  if (v === 'advanced' && lastView === 'advanced' && !$('#adv-parts').hidden) {
    showTab();
    // En lenke til et punkt (?punkt=<id>) åpner det uten å hente alt på nytt
    if (tab() === 'avhengigheter' && punktId() && lastExpiry && !$('#expiry .expiry-form')) $('#expiry').replaceChildren(expiryPanel(lastExpiry));
    if (tab() === 'arkitektur') arch();
    return;
  }
  lastView = v;
  render();
});
$('#refresh')?.addEventListener('click', render);
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
setInterval(() => { if (!document.hidden) render(); }, 60 * 1000);
render();
