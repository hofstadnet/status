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
function ago(iso) {
  if (!iso) return 'aldri';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return 'nå nettopp';
  if (s < 3600) return `${Math.round(s / 60)} min siden`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} t siden`;
  return when(iso);
}

// Ord og symbol til hvert nivå, så fargen aldri er eneste signal
const LEVEL = {
  up: ['✓', 'Oppe'], ok: ['✓', 'I orden'], degraded: ['!', 'Problem'], down: ['✕', 'Nede'],
  silent: ['…', 'Stille'], unknown: ['?', 'Ukjent'],
  failed: ['✕', 'Feilet'], late: ['!', 'Forsinket'], never: ['–', 'Aldri kjørt'], running: ['…', 'Kjører'], burning: ['!', 'For mange feil'],
};
const REACH = { up: 'Oppe', degraded: 'Problem', down: 'Nede' };
function badge(level, small = false, text) {
  const [sym, word] = LEVEL[level] || LEVEL.unknown;
  return el('span', `lvl lvl-${LEVEL[level] ? level : 'unknown'}${small ? ' small' : ''}`, `${sym} ${text || word}`);
}

function fig(label, value) {
  const d = el('div');
  d.append(el('dt', null, label), el('dd', null, value));
  return d;
}

async function getJson(url, opts = {}) {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store', ...opts });
  // Med redirect: 'manual' blir omdirigeringen fra Access (ikke innlogget) status 0
  if (r.type === 'opaqueredirect') { const e = new Error('Ikke innlogget'); e.status = 0; throw e; }
  if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; }
  return r.json();
}

// ---- Oversikten ----

const HERO = {
  up: 'Alt virker som det skal',
  degraded: 'Noe virker ikke helt som det skal',
  down: 'Noe er nede',
  unknown: 'Statusen er ukjent',
};

function groupCard(g) {
  const card = el('article', `card lvl-${g.level}`);
  const head = el('div', 'card-head');
  const title = el('div', 'card-title');
  const name = el('h2', 'name');
  name.append(link(g.url, g.name));
  title.append(name, el('span', 'meta', new URL(g.url).hostname));
  head.append(title, badge(g.level === 'up' ? 'up' : g.level));
  card.append(head);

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
    card.append(el('p', 'quiet', 'Ingen sjekker ennå.'));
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
  const s = await getJson('/status.json');
  const hero = $('#hero');
  hero.className = `hero lvl-${s.overall}`;
  hero.querySelector('.sym').textContent = (LEVEL[s.overall] || LEVEL.unknown)[0];
  $('#hero-text').textContent = HERO[s.overall] || HERO.unknown;
  const bad = s.groups.filter((g) => g.level !== 'up').map((g) => g.name);
  $('#hero-sub').textContent = bad.length ? `Gjelder ${bad.join(', ')}.` : `${s.groups.length} tjenester sjekket.`;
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

const SERVICE_NAME = { flights: 'Flylogg', wx: 'Været' };
const JOB_STATE = { ok: 'ok', failed: 'failed', late: 'late', never: 'never' };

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

function serviceCard(s) {
  const r = s.report;
  const card = el('article', `card lvl-${s.shown === 'ok' ? 'up' : s.shown}`);
  const head = el('div', 'card-head');
  const title = el('div', 'card-title');
  title.append(el('h2', 'name', SERVICE_NAME[s.service] || s.service),
    el('span', 'meta', s.received ? `Meldt ${ago(s.received)}${r?.version ? ` · versjon ${r.version}` : ''}` : 'Har aldri meldt'));
  head.append(title, badge(s.shown));
  card.append(head);
  if (!r) return card;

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
  card.append(table([['API siste 24 t'], ['', 'num']], [
    [{ text: 'Kall' }, { text: a.requests == null ? '–' : nf(0).format(a.requests), cls: 'num' }],
    [{ text: 'Feil' }, { text: a.errors == null ? '–' : nf(0).format(a.errors), cls: 'num' }],
    [{ text: 'Trege' }, { text: a.slow == null ? '–' : nf(0).format(a.slow), cls: 'num' }],
    [{ text: 'Snittid' }, { text: msText(a.avg_ms), cls: 'num' }],
    [{ text: 'Mål 28 d: tilgjengelig' }, { text: share(slo.availability), cls: 'num' }],
    [{ text: 'Mål 28 d: raske svar' }, { text: share(slo.latency), cls: 'num' }],
    [{ text: 'Mål 28 d: ferske data' }, { text: share(slo.freshness), cls: 'num' }],
  ]));

  const jobs = Object.entries(r.jobs || {}).sort(([x, xs], [y, ys]) => (xs === 'ok') - (ys === 'ok') || x.localeCompare(y));
  if (jobs.length) {
    card.append(table([['Jobb'], ['Tilstand']], jobs.map(([id, st]) => [{ text: id }, { node: badge(JOB_STATE[st] || 'unknown', true) }])));
  }
  const errs = Object.entries(r.errors || {});
  const rows = errs.map(([id, st]) => [{ text: `Feilrate: ${id}` }, { node: badge(st === 'ok' ? 'ok' : st, true) }]);
  if (r.backup) rows.push([{ text: 'Sikkerhetskopi' }, { node: badge(r.backup.state || 'unknown', true, `${(LEVEL[r.backup.state] || LEVEL.unknown)[1]}${r.backup.age_h != null ? `, ${nf(0).format(r.backup.age_h)} t gammel` : ''}`) }]);
  if (r.size) rows.push([{ text: 'Database' }, { text: `${r.size.db_bytes == null ? '–' : nf(1).format(r.size.db_bytes / 1e6)} MB, ${r.size.rows == null ? '–' : nf(0).format(r.size.rows)} rader` }]);
  if (rows.length) card.append(table([['Annet'], ['']], rows));
  return card;
}

async function showAdvanced() {
  try {
    const s = await getJson('/api/v1/services', { redirect: 'manual' });
    // Felles innlogging (sso.js): de andre sidene på domenet kan nå logge inn uten et trykk
    window.HnSso?.signedIn();
    $('#login').hidden = true;
    $('#logout').hidden = false;
    $('#services').replaceChildren(...s.services.map(serviceCard));
    $('#adv-updated').textContent = `Hentet ${when(s.generated)}. Bare for eieren.`;
  } catch (e) {
    // Uten innlogging svarer Access med en omdirigering (status 0 her) eller 403. Er man innlogget på en annen side på
    // domenet, går siden én gang til /api/login i stedet (sso.js). Uten tilgang prøver den ikke igjen.
    const denied = new URLSearchParams(location.search).has('ingen-tilgang');
    if (denied) window.HnSso?.denied();
    else if ((e.status === 0 || e.status === 401) && window.HnSso?.tryAuto()) return;
    $('#services').replaceChildren();
    $('#adv-updated').textContent = '';
    $('#login').hidden = false;
    $('#login-denied').hidden = !new URLSearchParams(location.search).has('ingen-tilgang');
    if (e.status && e.status !== 403 && e.status !== 401) $('#adv-updated').textContent = 'Fikk ikke hentet rapportene. Prøv igjen om litt.';
  }
}

// ---- Visning ----

function view() { return location.hash.startsWith('#/avansert') ? 'advanced' : 'overview'; }

async function render() {
  const v = view();
  $('#overview').hidden = v !== 'overview';
  $('#advanced').hidden = v !== 'advanced';
  document.querySelectorAll('.nav a[data-view]').forEach((a) => { if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  document.title = v === 'advanced' ? 'Avansert · Status · hofstad.net' : 'Status · hofstad.net';
  const btn = $('#refresh');
  btn.classList.add('spin');
  try {
    if (v === 'advanced') await showAdvanced();
    else await showOverview();
  } catch {
    $('#hero-text').textContent = 'Fikk ikke hentet statusen';
    $('#hero-sub').textContent = 'Prøv igjen om litt, eller se reservesiden på GitHub.';
  } finally { btn.classList.remove('spin'); }
}

window.addEventListener('hashchange', () => { document.querySelector('.menu')?.removeAttribute('open'); render(); });
$('#refresh').addEventListener('click', render);
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
setInterval(() => { if (!document.hidden) render(); }, 60 * 1000);
render();
