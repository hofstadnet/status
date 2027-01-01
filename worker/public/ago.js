// Hvor lenge siden, likt på alle sidene (regelen «Siden» i docs/like-funksjoner.md i account, samme som Format.ago i
// public/js/format.js i Flylogg): «nå nettopp», «for 12 min siden», «for 5 t siden», og datoen (norsk tid) etter to
// døgn. t: ISO-tid eller ms.
const day = new Intl.DateTimeFormat('nb-NO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Oslo' });

export function ago(t, now = Date.now()) {
  const ms = typeof t === 'number' ? t : Date.parse(t || '');
  if (!t || !Number.isFinite(ms)) return 'aldri';
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 90) return 'nå nettopp';
  if (s < 3600) return `for ${Math.round(s / 60)} min siden`;
  if (s < 48 * 3600) return `for ${Math.round(s / 3600)} t siden`;
  return day.format(ms);
}
