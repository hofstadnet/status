// Det som utløper (tokens, domenet, security.txt, sertifikater), fra expiry.json og certificates.json i det offentlige
// repoet hofstadnet/operations. Hentes én gang i timen og lagres i app_kv («expiry»). Bare navn og datoer, som alt er
// åpne der. Vises i Avansert med dager igjen, så noe som snart går ut, synes sammen med resten av driften.

const RAW = 'https://raw.githubusercontent.com/hofstadnet/operations/HEAD/';
const DAY = 864e5;
const text = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').slice(0, n) : null);

/** Gjør expiry.json om til en liste med navn, dato, dager igjen og varslingsgrense. */
export function expiryItems(json, now = Date.now()) {
  const items = Array.isArray(json?.items) ? json.items : [];
  return items.slice(0, 100).map((x) => {
    const t = typeof x.expires === 'string' ? Date.parse(x.expires) : NaN;
    return {
      name: text(x.name, 120) || '–',
      expires: Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null,
      days_left: Number.isFinite(t) ? Math.floor((t - now) / DAY) : null,
      notify_days: Number.isInteger(x.notify_days) ? x.notify_days : 45,
      renew: text(x.renew, 200),
    };
  }).sort((a, b) => (a.days_left ?? 1e9) - (b.days_left ?? 1e9));
}

export async function fetchExpiry({ fetcher = fetch, now = Date.now() } = {}) {
  const r = await fetcher(RAW + 'expiry.json', { headers: { 'User-Agent': 'hofstadnet-status', Accept: 'application/json' } });
  if (!r.ok) throw new Error(`expiry ${r.status}`);
  return { at: now, items: expiryItems(await r.json(), now) };
}
