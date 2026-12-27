// Innlogging med Cloudflare Access, som i wx og flights (samme team og samme Google-innlogging).
//
// Access står bare foran /api/ (infra/main.tf). Den åpne oversikten og de statiske filene er åpne og har ingen
// interne tall. Workeren stoler ikke bare på at Access står foran: hver forespørsel til API-et må ha en gyldig JWT i
// hodet Cf-Access-Jwt-Assertion, med riktig utsteder, mottaker (aud) og utløp.
// Bare eieren (OWNER_EMAIL, en hemmelighet) slipper inn. Skal andre inn senere, styres det fra den samme tilgangslisten
// som Flylogg og wx, ikke fra en egen liste her.

const CERT_TTL_MS = 60 * 60 * 1000;
let certCache = { at: 0, team: '', keys: new Map() };

const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const decodeJson = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));

async function keysFor(team, kid, fetcher) {
  const now = Date.now();
  if (certCache.team !== team || now - certCache.at > CERT_TTL_MS || (kid && !certCache.keys.has(kid))) {
    const r = await fetcher(`https://${team}/cdn-cgi/access/certs`);
    if (!r.ok) throw new Error('Fikk ikke hentet nøklene til Access');
    const { keys } = await r.json();
    const map = new Map();
    for (const jwk of keys || []) {
      if (jwk.kty !== 'RSA') continue;
      map.set(jwk.kid, await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    }
    certCache = { at: now, team, keys: map };
  }
  return certCache.keys;
}

/** Sjekker JWT-en fra Access. Gir e-postadressen, eller null. */
export async function accessEmail(req, env, fetcher = fetch) {
  const team = env.ACCESS_TEAM_DOMAIN, aud = env.ACCESS_AUD;
  if (!team || !aud) return null;
  const jwt = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!jwt || jwt.length > 8192) return null;
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = decodeJson(parts[0]); payload = decodeJson(parts[1]); } catch { return null; }
  if (header.alg !== 'RS256' || !header.kid) return null;
  let key;
  try { key = (await keysFor(team, header.kid, fetcher)).get(header.kid); } catch { return null; }
  if (!key) return null;
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  // ACCESS_AUD kan være flere mottakere skilt med komma, så samme tjeneste godtar innlogging fra flere Access-apper.
  const allowed = String(aud).split(',').map((x) => x.trim()).filter(Boolean);
  if (payload.iss !== `https://${team}` || !auds.some((x) => allowed.includes(x))) return null;
  if (typeof payload.exp !== 'number' || payload.exp < now) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > now + 60) return null;
  return typeof payload.email === 'string' ? payload.email.toLowerCase() : null;
}

export const list = (s) => String(s || '').split(/[;,\n]/).map((x) => x.trim().toLowerCase()).filter(Boolean);

/** Gir { email, owner } for alle som er logget inn, ellers null. Bare til svarene som viser det samme som den åpne
 * oversikten (src/produkt.js). Alt annet bruker userFor. */
export async function viewerFor(req, env, fetcher = fetch) {
  let email = await accessEmail(req, env, fetcher);
  // Bare lokalt (wrangler dev): testbruker fra .dev.vars
  if (!email && env.DEV_USER && new URL(req.url).hostname === 'localhost') email = String(env.DEV_USER).toLowerCase();
  if (!email) return null;
  return { email, owner: list(env.OWNER_EMAIL).includes(email) };
}

/** Gir { email, owner: true } for eieren, ellers null. */
export async function userFor(req, env, fetcher = fetch) {
  const v = await viewerFor(req, env, fetcher);
  return v?.owner ? v : null;
}
