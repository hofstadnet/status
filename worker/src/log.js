// Logger som strukturert JSON med feltnavn fra OpenTelemetry (hofstadnet/guidelines, observability.md):
// event.name, severity_text, service.name og error.type. Det som ikke har et OTel-navn, har prefikset hofstadnet.
// Aldri IP, nettleserinfo, adresser med spørrestreng eller innhold fra forespørselen.
const SERVICE = 'status';

export function log(event, fields = {}, severity = 'INFO') {
  const line = { 'event.name': event, severity_text: severity, 'service.name': SERVICE, ...fields };
  if (severity === 'ERROR') console.error(line);
  else if (severity === 'WARN') console.warn(line);
  else console.log(line);
}

/** Feil: error.type er klassen (eller en kort kode), error.message bare tekst vi selv har laget eller fått fra Cloudflare. */
export function logError(event, e, fields = {}) {
  const type = typeof e === 'string' ? e : e?.name || 'Error';
  const extra = typeof e === 'object' && e?.message && fields.withMessage ? { 'error.message': String(e.message).slice(0, 160) } : {};
  delete fields.withMessage;
  log(event, { 'error.type': type, ...extra, ...fields }, 'ERROR');
}
