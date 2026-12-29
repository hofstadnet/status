// Avansert › Arkitektur: tegningene av hele HofstadNET fra /api/v1/architecture (src/arkitektur.js).
// Alt bygges med createElementNS og textContent (Trusted Types). Tegningene har en bred og en smal utgave, så de er
// lesbare på mobil, og fargene kommer fra variablene i stilarket, så lys og mørk visning følger med.

const NS = 'http://www.w3.org/2000/svg';
import { addFigShare } from './snapshare.js';

function s(tag, attrs = {}, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
}
function el(tag, cls, text, ...children) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  e.append(...children.filter(Boolean));
  return e;
}

const narrow = () => window.matchMedia('(max-width: 640px)').matches;

// Mål for de to utgavene av tegningen av tjenestene
const ARCH = {
  wide: { pad: 20, colW: 232, rowH: 104, w: 192, h: 60, title: 14, sub: 11 },
  narrow: { pad: 6, colW: 120, rowH: 92, w: 108, h: 54, title: 12.5, sub: 9.5 },
};

function marker(svg, id, cls) {
  const defs = svg.querySelector('defs') || svg.appendChild(s('defs'));
  const m = s('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 8, markerHeight: 8, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' });
  m.append(s('path', { d: 'M0 0 L10 5 L0 10 z', class: cls }));
  defs.append(m);
}

// Punktet der linja fra midten av boksen mot (tx, ty) krysser kanten
function edgePoint(b, tx, ty) {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2, dx = tx - cx, dy = ty - cy;
  const k = Math.min(Math.abs((b.w / 2 + 3) / (dx || 1e-9)), Math.abs((b.h / 2 + 3) / (dy || 1e-9)));
  return [cx + dx * k, cy + dy * k];
}

function curve(a, b, bend = 0.14) {
  const ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
  const mx = (ax + bx) / 2, my = (ay + by) / 2, dx = bx - ax, dy = by - ay;
  const cx = mx - dy * bend, cy = my + dx * bend;
  const [x1, y1] = edgePoint(a, cx, cy), [x2, y2] = edgePoint(b, cx, cy);
  return { d: `M${x1.toFixed(1)} ${y1.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`, lx: (x1 + 2 * cx + x2) / 4, ly: (y1 + 2 * cy + y2) / 4 };
}

function archSvg(data, flow) {
  const L = narrow() ? ARCH.narrow : ARCH.wide;
  const key = narrow() ? 'narrow' : 'wide';
  const box = {};
  let maxX = 0, maxY = 0;
  for (const n of data.nodes) {
    const [c, r] = n[key];
    box[n.id] = { x: L.pad + c * L.colW, y: L.pad + r * L.rowH, w: L.w, h: L.h };
    maxX = Math.max(maxX, box[n.id].x + L.w); maxY = Math.max(maxY, box[n.id].y + L.h);
  }
  const W = maxX + L.pad, H = maxY + L.pad;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ark-svg', role: 'img', 'aria-labelledby': 'ark-svg-t' });
  svg.append(s('title', { id: 'ark-svg-t' }, `Tjenestene i HofstadNET: ${flow.title}`));
  marker(svg, 'ark-arrow', 'ark-arrowhead');
  const used = new Set(flow.edges.flatMap((e) => [e.from, e.to]));
  const lines = s('g', { class: 'ark-edges' }), labels = s('g', { class: 'ark-labels' });
  for (const e of flow.edges) {
    if (!box[e.from] || !box[e.to]) continue;
    const c = curve(box[e.from], box[e.to]);
    lines.append(s('path', { d: c.d, class: 'ark-edge', 'marker-end': 'url(#ark-arrow)' }));
    // Smalt: bare nummeret på steget, resten står i lista under
    const text = narrow() ? (/^\d/.test(e.label) ? e.label.split(' ')[0] : '') : e.label;
    if (text) labels.append(s('text', { x: c.lx.toFixed(1), y: (c.ly + 3).toFixed(1), class: 'ark-label', 'text-anchor': 'middle' }, text));
  }
  const nodes = s('g');
  for (const n of data.nodes) {
    const b = box[n.id];
    const g = s('a', { href: n.worker ? `#/avansert/arkitektur?tjeneste=${encodeURIComponent(n.id)}` : null, class: `ark-node ${n.kind || 'svc'}${used.has(n.id) ? '' : ' dim'}` });
    g.append(s('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 10 }));
    g.append(s('text', { x: b.x + b.w / 2, y: b.y + b.h / 2 - 3, class: 'ark-t', 'text-anchor': 'middle', 'font-size': L.title }, n.title));
    g.append(s('text', { x: b.x + b.w / 2, y: b.y + b.h / 2 + L.sub + 3, class: 'ark-s', 'text-anchor': 'middle', 'font-size': L.sub }, n.sub));
    if (!narrow() && n.badges.length) {
      const counts = {}; for (const x of n.badges) counts[x] = (counts[x] || 0) + 1;
      const txt = Object.entries(counts).map(([k, v]) => (v > 1 ? `${k}×${v}` : k)).join(' · ');
      g.append(s('text', { x: b.x + b.w - 8, y: b.y + 13, class: 'ark-b', 'text-anchor': 'end' }, txt));
    }
    nodes.append(g);
  }
  svg.append(lines, nodes, labels);
  return svg;
}

// Datamodellen: en gruppe per tjeneste, tingene under hverandre, koblingene som linjer
const DM = {
  wide: { pad: 14, colW: 228, w: 206, head: 30, eh: 40, gap: 8, ggap: 18 },
  narrow: { pad: 4, colW: 178, w: 170, head: 28, eh: 38, gap: 6, ggap: 14 },
};

function modelSvg(data, picked) {
  const L = narrow() ? DM.narrow : DM.wide;
  const cols = narrow() ? data.groups.narrow : data.groups.wide;
  const box = {}, groups = [];
  let H = 0;
  cols.forEach((col, ci) => {
    let y = L.pad;
    for (const svc of col) {
      const list = data.entities.filter((e) => e.svc === svc);
      const x = L.pad + ci * L.colW;
      const gh = L.head + list.length * (L.eh + L.gap) + 4;
      groups.push({ svc, x, y, w: L.w, h: gh });
      list.forEach((e, i) => { box[e.id] = { x: x + 8, y: y + L.head + i * (L.eh + L.gap), w: L.w - 30, h: L.eh, e }; });
      y += gh + L.ggap;
    }
    H = Math.max(H, y);
  });
  const W = L.pad * 2 + (cols.length - 1) * L.colW + L.w;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ark-svg', role: 'img', 'aria-labelledby': 'dm-svg-t' });
  svg.append(s('title', { id: 'dm-svg-t' }, 'Datamodellen: de viktigste tingene i hver tjeneste og koblingene mellom dem'));
  marker(svg, 'dm-arrow', 'ark-arrowhead');
  for (const g of groups) {
    svg.append(s('rect', { x: g.x, y: g.y, width: g.w, height: g.h, rx: 12, class: 'dm-group' }));
    svg.append(s('text', { x: g.x + 10, y: g.y + 19, class: 'dm-gt' }, data.titles[g.svc] || g.svc));
  }
  const lines = s('g');
  const side = {};
  for (const l of data.links) {
    const a = box[l.from], b = box[l.to];
    if (!a || !b) continue;
    const on = picked && (l.from === picked || l.to === picked);
    const cls = `dm-link${l.cross ? ' cross' : ''}${picked ? (on ? ' on' : ' dim') : ''}`;
    let d;
    if (Math.abs(a.x - b.x) < 1) {
      // Samme gruppe: en bue ut på høyre side, litt lenger ut for hver kobling fra samme ting
      const n = (side[a.x] = (side[a.x] || 0) + 1);
      const x0 = a.x + a.w, off = 4 + (n % 3) * 3;
      const y1 = a.y + a.h / 2, y2 = b.y + b.h / 2;
      d = `M${x0} ${y1} C${x0 + off * 2} ${y1} ${x0 + off * 2} ${y2} ${x0 + 2} ${y2}`;
    } else d = curve(a, b, 0.08).d;
    lines.append(s('path', { d, class: cls, 'marker-end': 'url(#dm-arrow)' }));
  }
  svg.append(lines);
  for (const [id, b] of Object.entries(box)) {
    const g = s('a', { href: `#/avansert/arkitektur?ting=${id}`, class: `dm-ent${picked === id ? ' on' : ''}` });
    g.append(s('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 8 }));
    g.append(s('text', { x: b.x + 10, y: b.y + 16, class: 'dm-t' }, b.e.title));
    g.append(s('text', { x: b.x + 10, y: b.y + 31, class: 'dm-n' }, narrow() ? (b.e.table || b.e.store) : b.e.note));
    if (!narrow()) g.append(s('text', { x: b.x + b.w - 8, y: b.y + 16, class: 'dm-n', 'text-anchor': 'end' }, b.e.table || b.e.store));
    svg.append(g);
  }
  return svg;
}

function params() { return new URLSearchParams(location.hash.split('?')[1] || ''); }
function setParam(k, v) {
  const p = params(); if (v) p.set(k, v); else p.delete(k);
  const q = p.toString();
  history.replaceState(null, '', `#/avansert/arkitektur${q ? `?${q}` : ''}`);
}

function serviceCard(sv) {
  const c = el('article', 'card hn-card ark-card');
  c.id = `ark-${sv.id}`;
  c.append(el('h3', 'ark-h', sv.title, el('span', 'quiet', ` ${sv.id}`)));
  if (sv.does) c.append(el('p', null, sv.does));
  const dl = el('dl', 'ark-dl');
  const row = (k, v) => { if (v) dl.append(el('dt', null, k), el('dd', null, v)); };
  row('Eier', sv.owns);
  row('Lagring', sv.stores.join(', '));
  row('Bruker', sv.uses.map((u) => `${u.title} (${u.via})`).join(', '));
  row('Brukes av', sv.usedBy.map((u) => u.title).join(', '));
  row('Tilbyr', sv.rpc.join(', '));
  row('Kjører', sv.when.join(', '));
  row('Kode', `hofstadnet/${sv.repo}${sv.dir !== '.' ? `/${sv.dir}` : ''}`);
  c.append(dl);
  if (sv.tables.length) {
    const d = el('details', 'ark-tables');
    d.append(el('summary', null, `${sv.tables.length} tabeller`));
    const ul = el('ul');
    for (const t of sv.tables) ul.append(el('li', null, el('code', null, t.name), el('span', 'quiet', ` ${t.cols.join(', ')}`)));
    d.append(ul);
    c.append(d);
  }
  return c;
}

let cache = null;
export async function showArchitecture(root, get) {
  if (!cache) cache = await get('api/v1/architecture');
  const data = cache;
  const p = params();
  const flow = data.flows.find((f) => f.id === p.get('flyt')) || data.flows[0];
  const picked = data.entities.some((e) => e.id === p.get('ting')) ? p.get('ting') : null;
  const name = Object.fromEntries(data.nodes.map((n) => [n.id, n.title]));

  const chips = el('div', 'ark-chips');
  chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Velg flyt');
  for (const f of data.flows) {
    const b = el('button', 'chip', f.title); b.type = 'button';
    b.setAttribute('aria-pressed', String(f.id === flow.id));
    b.addEventListener('click', () => { setParam('flyt', f.id === data.flows[0].id ? null : f.id); showArchitecture(root, get); });
    chips.append(b);
  }
  const fig = el('figure', 'card hn-card ark-fig', null, archSvg(data, flow));
  const explain = el('div', 'ark-explain');
  if (flow.note) explain.append(el('p', null, flow.note));
  if (flow.steps) { const ol = el('ol'); for (const t of flow.steps) ol.append(el('li', null, t)); explain.append(ol); }
  else {
    const ul = el('ul', 'ark-edges-list');
    for (const e of flow.edges) ul.append(el('li', null, `${name[e.from] || e.from} → ${name[e.to] || e.to}`, el('span', 'quiet', `  ${e.label}`)));
    explain.append(ul);
  }
  fig.append(explain);

  const dm = el('figure', 'card hn-card ark-fig', null, modelSvg(data, picked));
  const legend = el('p', 'quiet ark-legend', 'Hel linje: kolonne i samme database. Stiplet: på tvers av tjenestene, over RPC eller med samme nøkkel. Trykk på en ting for koblingene.');
  dm.append(legend);
  if (picked) {
    const e = data.entities.find((x) => x.id === picked);
    const ul = el('ul', 'ark-edges-list');
    const t = Object.fromEntries(data.entities.map((x) => [x.id, x.title]));
    for (const l of data.links.filter((x) => x.from === picked || x.to === picked)) {
      ul.append(el('li', null, `${t[l.from]} → ${t[l.to]}`, el('span', 'quiet', `  ${[l.col && `kolonnen ${l.col}`, l.via, l.n].filter(Boolean).join(', ')}`)));
    }
    dm.append(el('h3', 'sub', `${e.title} i ${e.svcTitle}`), el('p', 'quiet', e.table ? `Tabellen ${e.table}: ${e.note}` : `${e.store}: ${e.note}`), ul);
  }

  const cards = el('div', 'ark-cards');
  for (const sv of data.services) cards.append(serviceCard(sv));
  const jobs = el('ul', 'ark-edges-list');
  for (const j of data.jobs) jobs.append(el('li', null, j.name, el('span', 'quiet', `  ${j.when.join(', ')} · ${j.repo}`)));

  root.replaceChildren(
    el('p', 'quiet ark-lead', `Tegningene lages av koden i repoene (wrangler.jsonc og tabellene i koden), som Status leser fra GitHub hver natt. ${data.meta?.from === 'github' ? `Sist lest ${new Date(data.meta.at).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' })}.` : 'Ikke lest ennå: viser versjonen fra repoet.'} Ingen data og ingen kilder ved navn.`),
    ...(data.missing?.length ? [el('p', 'alert', `Tegningen må oppdateres: ${data.missing.join('. ')}.`)] : []),
    chips, fig,
    el('h2', null, 'Datamodellen'), dm,
    el('h2', null, 'Tjenestene'), cards,
    el('h2', null, 'Faste jobber i GitHub Actions'), el('div', 'card hn-card', null, jobs),
  );
  // Del tegningene som bilde (public/snapshare.js): figuren med forklaringen under
  addFigShare(fig, `Arkitektur · ${flow.title}`);
  addFigShare(dm, 'Datamodellen');
  const svc = p.get('tjeneste');
  if (svc) document.getElementById(`ark-${svc}`)?.scrollIntoView({ block: 'start' });
  else if (p.has('ting')) dm.scrollIntoView({ block: 'start' });
}

// Tegningene har to utgaver: tegn på nytt når bredden krysser grensen
let wasNarrow = null;
window.matchMedia('(max-width: 640px)').addEventListener('change', () => {
  const r = document.getElementById('arch');
  if (r && !r.closest('[hidden]') && cache && wasNarrow !== narrow()) { wasNarrow = narrow(); r.dispatchEvent(new Event('ark-redraw')); }
});
