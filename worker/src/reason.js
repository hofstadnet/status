// Hvorfor en tjeneste ikke er i orden, kort og på vanlig norsk, ut fra rapporten den sendte (src/contract.js). Brukes
// i Avansert og lagres med tilstanden i report_log, så overgangene i Logg viser årsaken også senere. Bare egne navn
// på deler av API-et og jobber, aldri kilder eller brukere.

const n0 = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString('nb-NO') : '–');
const hm = (iso) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleString('nb-NO', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'numeric' }) : ''; };
const ERR = { burning: 'feiler mye nå', high: 'feiler mer enn vanlig', down: 'svarer ikke', low: 'for lite', stale: 'for gammelt' };

/** Gir [{ what, action, text }]: action peker på en linje i Logg (api.<rute> eller job.<id>) når det finnes. */
export function reasons(snap) {
  if (!snap) return [];
  const out = [];
  const d = snap.detail || {};
  for (const [k, v] of Object.entries(snap.errors || {})) {
    if (v === 'ok' || v == null) continue;
    if (k === 'api') {
      const a = snap.api_24h || {};
      out.push({ what: 'api', action: null, text: `API-et ${ERR[v] || v}: ${n0(a.errors)} av ${n0(a.requests)} kall feilet siste døgn` });
      const worst = (d.areas_7d || []).filter((x) => x.errors > 0 && x.last_error_at).sort((x, y) => (x.last_error_at < y.last_error_at ? 1 : -1)).slice(0, 3);
      for (const x of worst) out.push({ what: 'api', action: `api.${x.area}`, text: `${x.area}: ${n0(x.errors)} av ${n0(x.requests)} kall feilet siste 7 dager, sist ${hm(x.last_error_at)}` });
    } else out.push({ what: k, action: null, text: `${k}: ${ERR[v] || v}` });
  }
  const s = snap.sources;
  if (s?.total && s.fresh / s.total < 0.8) out.push({ what: 'sources', action: null, text: `Ferske kilder: ${n0(s.fresh)} av ${n0(s.total)}` });
  for (const [id, st] of Object.entries(snap.jobs || {})) {
    if (st === 'ok' || st === 'never') continue;
    const j = (d.jobs || []).find((x) => x.id === id);
    out.push({ what: 'job', action: `job.${id}`, text: `Jobben ${id} ${st === 'late' ? 'er forsinket' : 'feilet'}${j?.last_at ? `, sist kjørt ${hm(j.last_at)}` : ''}${j?.error ? ` (${j.error})` : ''}` });
  }
  if (snap.backup && snap.backup.state && snap.backup.state !== 'ok') out.push({ what: 'backup', action: null, text: `Sikkerhetskopien er ${snap.backup.state === 'late' ? 'gammel' : snap.backup.state}${snap.backup.age_h != null ? ` (${n0(snap.backup.age_h)} t)` : ''}` });
  if (!out.length && snap.state && snap.state !== 'ok') out.push({ what: 'other', action: null, text: 'Tjenesten melder problem uten å si hvorfor' });
  return out;
}

/** Kort tekst til lagring med tilstanden (høyst 300 tegn). */
export const reasonText = (snap) => reasons(snap).map((r) => r.text).join('. ').slice(0, 300);
