// Det felles toppfeltet og menyen fra fellespakken i Konto (hofstadnet/account, public/shell/v1/), lastet fra siden selv
// som konto/shell/v1/shell.js over bindingen (src/konto.js). Svarer ikke Konto, får siden en tom fil, og det gamle
// toppfeltet i index.html står igjen som før. Siden virker altså også når Konto eller den samlede siden er nede.
//
// - Menypunktene er de samme som api/produkt/v1/meny (src/produkt.js) gir den innloggede. Uten innlogging svarer
//   Access med en omdirigering, og menyen er Oversikt og Avansert (der innloggingen er).
// - Driftsprikken i toppfeltet er det samme som den åpne oversikten (status.json).

const FALLBACK = [{ id: 'oversikt', label: 'Oversikt', href: '#/' }, { id: 'avansert', label: 'Avansert', href: '#/avansert' }];
const HEALTH = { up: 'ok', degraded: 'degraded', down: 'down' };

async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 1500);
  try {
    const r = await fetch(url, { credentials: 'same-origin', redirect: 'manual', signal: ctl.signal, headers: { Accept: 'application/json' } });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally { clearTimeout(t); }
}

async function items() {
  const b = await getJson('api/produkt/v1/meny');
  return Array.isArray(b?.items) && b.items.length ? b.items : FALLBACK;
}

async function health() {
  const s = await getJson('status.json');
  return HEALTH[s?.overall];
}

// Menyen merker punktet for siden man står på bare når den lages. Siden bytter visning med #/…, så merket flyttes her.
function markCurrent() {
  const here = location.hash.split('?')[0] || '#/';
  document.querySelectorAll('[data-hn-nav] a[href]').forEach((a) => {
    const u = new URL(a.href, location.href);
    if (u.origin !== location.origin || u.pathname !== location.pathname || !u.hash) return;
    if (u.hash === here) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

async function start() {
  let mod;
  try { mod = await import('./konto/shell/v1/shell.js'); } catch { return; }
  if (typeof mod.mountShell !== 'function') return;
  const top = document.querySelector('[data-hn-top]');
  const list = await items();
  top?.classList.remove('top');
  try { await mod.mountShell({ part: 'status', items: list, health }); } catch {
    // Står det gamle toppfeltet igjen, får det stilen tilbake
    if (top?.querySelector('.brand')) top.classList.add('top');
    return;
  }
  markCurrent();
  window.addEventListener('hashchange', markCurrent);
}

start();
