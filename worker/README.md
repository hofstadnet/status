# Den felles statussiden (Worker)

Den nye statussiden for hofstad.net, Flylogg og Været, som en Cloudflare Worker ved siden av Upptime. Den har to deler:

- **Oversikt** (åpen): oppe/nede, oppetid, svartid og hendelser fra Upptime i dette repoet, og «i orden», «problem»
  eller «stille» per tjeneste. Samme tall som alt er åpne i repoet, ingenting mer.
- **Avansert** (bak innlogging, bare eieren, `OWNER_EMAIL`): jobber, ferske kilder, API-kall og feil siste døgn, mål for 28 dager,
  sikkerhetskopi og størrelse, fra rapportene wx og flights sender.
- **Felles innlogging:** er man innlogget på Flylogg eller værsiden, logger «Avansert» inn selv med én tur innom
  `/api/login` (hintet `hn_innlogget` fra `public/sso.js`, beslutning 0028 i Flylogg). Hintet gir aldri tilgang, ett
  forsøk per fane, og «Logg ut» fjerner det. Samme fil og test ligger i flights og wx.

Designet og toppfeltet er kopiert fra wx (som igjen følger Flylogg og hofstad.net): eget ikon og navnet «Status» øverst,
Hofstad.NET i menyen og bunnteksten. Mørk visning er standard.

## Slik henger det sammen

```
Upptime (GitHub Actions) ── history/summary.json, issues ──► Workeren henter hvert 10. min ─┐
wx, flights ── StatusIngest.report() over service binding, hvert 5. min ───────────────────┤
                                                                                             ▼
                                         D1 «hofstadnet-status»  ──►  /status.json (åpen) og /api/v1/services (Access)
```

- **Få kall:** nettleserne spør bare Workeren. Workeren spør GitHub hvert 10. minutt og aldri sidene. Sidene sender
  selv. `/status.json` mellomlagres i 30 sekunder.
- **Stillhet er feil:** uten rapport på 15 minutter vises tjenesten som «stille».
- **Uavhengig sjekk:** Upptime fortsetter på GitHub Pages som reserveside, fordi en side på Cloudflare ikke kan melde
  at Cloudflare er nede. Den nye siden lenker dit.

## Kontrakten (`hofstadnet-status/1`)

wx og flights har en service binding `STATUS` til Workeren `hofstadnet-status`, entrypoint `StatusIngest`, og kaller
`report(snapshot)`. Svaret er `{ ok: true }` eller `{ ok: false, error }`. Skjemaet eies av wx (`schema/status/v1.json`), og kopien ligger i
`contracts/status/v1.json`. Metodene står i `contracts/rpc/StatusIngest.json`, som wx og Flylogg har kopier av. Testene
sjekker at eksemplene i skjemaet tas imot uten at noe går tapt, og at `StatusIngest` har nøyaktig metodene i
kontrakten. Den daglige kontrollen i hofstadnet/operations (`contracts.json`) melder fra når kopiene ikke er like.
`src/contract.js` bygger et nytt objekt av de kjente feltene og dropper resten:

| Felt | Innhold |
| --- | --- |
| `schema`, `service`, `at`, `ok`, `state` | Obligatoriske. `service` må stå i `SERVICES` (wrangler.jsonc), `at` være under 6 timer gammel |
| `version` | Heltall eller kort tekst |
| `jobs`, `errors` | Korte faste id-er (a–z, 0–9, bindestrek) med tilstand fra en fast liste |
| `sources`, `api_24h`, `slo_28d`, `backup`, `size` | Bare tall og tilstander |

Aldri navn på kilder eller stasjoner, adresser eller feiltekst. Rapporter over 16 KB avvises.

`service` i rapporten er ikke bevist: alle Workere med binding til `StatusIngest` kan sende. Bare wx og flights skal
ha binding-en.

## Kommandoer

| Kommando | Når |
| --- | --- |
| `npm ci` | Etter kloning og etter endringer i `package-lock.json` |
| `npm run test:unit` | Etter endringer i `src/` |
| `npm run dev` | Lokalt på http://localhost:4343/ (testbruker i `.dev.vars`: `DEV_USER`, `OWNER_EMAIL`) |

## Publisering og bytte av adresse

1. Oppsett én gang: `powershell -ExecutionPolicy Bypass -File worker\scripts\setup.ps1` (se
   [infra/README.md](infra/README.md)). `STATUS_HOSTNAME` settes til `status.hofstad.net`. Godkjenn apply i Actions →
   Worker infrastructure; da publiseres siden.
2. **Før byttet** (repovariabelen `STATUS_LIVE=false`) publiseres siden bare på `*.workers.dev`, uten eget
   domene. Adressen står i oppsummeringen av publiseringen. Dagens Upptime-side på status.hofstad.net er urørt.
   Avansert er lukket også der, fordi Workeren selv krever JWT fra Access, og Access står bare foran domenet.
3. Binding-en `STATUS` legges inn i wx og flights.
4. **Byttet** (bare oppføringen for `status` endres, ikke annet DNS):
   1. Slå sammen pull requesten som tar `cname` ut av `.upptimerc.yml` og flytter ikonet til
      `https://hofstadnet.github.io/status/`. Upptime-siden finnes da på https://hofstadnet.github.io/status/.
   2. Slett CNAME-oppføringen `status` → `hofstadnet.github.io` i Cloudflare. Den er lagt inn for hånd, ikke i kode.
      Så lenge den finnes, kan ikke Workeren ta adressen som eget domene, og publiseringen feiler.
   3. Publiser med domenet (`STATUS_LIVE` tom eller `true`). Workeren lager selv oppføringen og sertifikatet.
      Nedetiden er tiden mellom punkt 2 og 3, vanligvis et par minutter.
   4. Upptime sjekker fortsatt alle adressene fra GitHub, også den nye siden (`Statussiden` i `.upptimerc.yml`).
5. **Tilbake:** fjern domenet fra Workeren (Workers → hofstadnet-status → Settings → Domains), legg inn CNAME
   `status` → `hofstadnet.github.io` igjen (bare DNS, uten proxy, kommentar «Statussiden (Upptime, GitHub Pages fra
   hofstadnet/status)»), sett `STATUS_LIVE=false` og rull tilbake
   pull requesten fra punkt 4.1.
