// Avansert på status.hofstad.net sendes til den samlede siden (app.hofstad.net/status/), med samme fane og valg i
// adressen. Den åpne oversikten blir her, så den virker når app.hofstad.net er nede. Reserven når app er nede:
// status.hofstad.net/?her#/avansert. Valget huskes i fanen, så man blir her til fanen lukkes.
// Bare i nettleseren på status.hofstad.net: under app er verten app.hofstad.net, så det blir aldri en ring.
export const APP_STATUS = 'https://app.hofstad.net/status/';
export const OWN_HOST = 'status.hofstad.net';
const STAY_KEY = 'hn_status_her';

/** Adressen på app for Avansert, eller null når siden skal bli. loc er location, store er sessionStorage. */
export function appTarget(loc, store) {
  if (loc.hostname !== OWN_HOST) return null;
  if (!String(loc.hash || '').startsWith('#/avansert')) return null;
  const q = new URLSearchParams(loc.search || '');
  if (q.has('her')) {
    try { store?.setItem(STAY_KEY, '1'); } catch { /* privat modus */ }
    return null;
  }
  // Uten tilgang (fra /api/login) blir svaret vist her, ikke sendt videre
  if (q.has('ingen-tilgang')) return null;
  try { if (store?.getItem(STAY_KEY)) return null; } catch { /* privat modus */ }
  return APP_STATUS + loc.hash;
}
