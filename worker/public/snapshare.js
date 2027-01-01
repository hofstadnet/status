// Status: del en graf eller tegning som bilde. Kopier bilde (PNG til utklippstavlen, uten å lagre det), Del …
// (telefonens delemeny) og Last ned, med tiden bildet ble laget i en smal linje under (ingen adresse). Tegningen og knappene kommer fra fellespakken
// i Konto (konto/shell/v1/share.js, hofstadnet/account), som Flylogg, Været og Kunnskap også bruker. Svarer ikke Konto,
// er modulen tom, og knappen vises ikke. Bildet lages i nettleseren, og ingenting sendes til serveren.
// SVG-en blir bilde gjennom en blob-adresse, derfor img-src blob: i public/_headers.

let mod = null;
function shareModule() {
  mod ??= import(new URL('konto/shell/v1/share.js', document.baseURI).href)
    .then((m) => (typeof m.sharePanel === 'function' && typeof m.paintNode === 'function' ? m : null))
    .catch(() => null);
  return mod;
}

const fixedTime = (d = new Date()) => d.toLocaleString('nb-NO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(',', ' kl.');
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

/**
 * «Del» øverst til høyre i figuren: hele figuren (graf, forklaring og tekst) som bilde, uten knapper og valg.
 * Figurer med egen figcaption har tittelen i bildet fra før. De andre får title i linjen under. Knappen legges først
 * inn når fellespakken har svart.
 */
export async function addFigShare(fig, title) {
  const m = await shareModule();
  if (!m || !fig.isConnected || fig.querySelector(':scope > .snapbtn')) return;
  const b = make('button', 'snapbtn', 'Del');
  b.type = 'button';
  b.setAttribute('aria-expanded', 'false');
  b.setAttribute('aria-label', `Del ${title} som bilde`);
  const panel = make('div', 'snap-inline');
  panel.hidden = true;
  panel.append(make('p', 'snap-status'), make('div', 'snap-acts'), make('p', 'quiet', 'Kopier legger bildet på utklippstavlen uten å lagre det, så du kan lime det inn i en chat.'));
  panel.querySelector('.snap-status').setAttribute('role', 'status');
  fig.prepend(b);
  fig.append(panel);
  b.addEventListener('click', () => {
    const show = panel.hidden;
    panel.hidden = !show;
    b.setAttribute('aria-expanded', String(show));
    if (!show) return;
    m.sharePanel(panel, { prefix: 'status', what: title, title: 'Status', make: async () => {
      panel.hidden = true;
      document.body.classList.add('snapping');
      try {
        const r = fig.getBoundingClientRect(), scale = 2;
        const cv = document.createElement('canvas');
        cv.width = Math.round(r.width * scale); cv.height = Math.round(r.height * scale);
        const g = cv.getContext('2d');
        g.scale(scale, scale);
        await m.paintNode(g, fig, { x: r.left, y: r.top }, { fonts: await m.fontFaces() });
        const own = fig.querySelector(':scope > figcaption');
        return m.pngBlob(m.framed(cv, { title: own ? '' : title, sub: `Laget ${fixedTime()}`, scale, over: false }));
      } finally { document.body.classList.remove('snapping'); panel.hidden = false; }
    } }).run('png');
  });
}
