# Den felles statussiden (Worker)

Den nye statussiden for hofstad.net, Flylogg og Været, som en Cloudflare Worker ved siden av Upptime. Den har to deler:

- **Oversikt** (åpen): oppe/nede, oppetid og svartid fra Workerens egen sjekk hvert 5. minutt, hendelser fra Upptime i
  dette repoet, og «i orden», «problem» eller «stille» per tjeneste. Bare de åpne adressene som også står i
  `.upptimerc.yml`, ingenting mer.
- **Avansert** (bak innlogging, bare eieren, `OWNER_EMAIL`): jobber i alle tjenestene, grafer, samlet logg (revisjon og
  feil), ferske kilder, API-kall og feil siste døgn, mål for 28 dager,
  sikkerhetskopi og størrelse, fra rapportene wx og flights sender.
- **Felles innlogging:** er man innlogget på Flylogg eller værsiden, logger «Avansert» inn selv med én tur innom
  `/api/login` (hintet `hn_innlogget` fra `public/sso.js`, beslutning 0028 i Flylogg). Hintet gir aldri tilgang, ett
  forsøk per fane, og «Logg ut» fjerner det. Samme fil og test ligger i flights og wx. Uten hintet (utløpt, eller
  ingen annen side åpnet i nettleseren) går `#/avansert` likevel én gang per fane til `/api/login`
  (`advLoginOnce` i `public/app.js`), så en levende økt hos Google gir Avansert uten et trykk. Etter forsøket står
  kortet med «Logg inn med Google».
- **Lys eller mørk:** mørk er standard. Bryteren lagrer også `hn_visning` på hele domenet, så Flylogg, Været og
  hofstad.net viser det samme, og et valg der går foran det lokale (`public/theme.js`, beslutning 0014 i hofstadnet-web).

Designet og toppfeltet er kopiert fra wx (som igjen følger Flylogg og hofstad.net): eget ikon og navnet «Status» øverst,
Hofstad.NET i menyen og bunnteksten. Bunnteksten lenker også til avsnittet Status på personvernsiden til appen
(https://app.hofstad.net/personvern/#status). Mørk visning er standard.

## Slik henger det sammen

```
Upptime (GitHub Actions) ── history/summary.json, issues ──► Workeren henter hvert 10. min ─┐
Workeren ── fetch mot de åpne adressene (src/probe.js), hvert 5. min ───────────────────────┤
wx, flights ── StatusIngest.report() over service binding, hvert 5. min ───────────────────┤
                                                                                             ▼
                                         D1 «hofstadnet-status»  ──►  /status.json (åpen) og /api/v1/services (Access)
```

- **Få kall:** nettleserne spør bare Workeren. Workeren spør GitHub hvert 10. minutt og de åpne adressene (10 stk.)
  hvert 5. minutt. Sidene sender driftsrapporten selv. `/status.json` mellomlagres i 30 sekunder.
- **Egen sjekk:** GitHub kjører Upptime bare med timers mellomrom, så Workeren sjekker de samme adressene selv. En
  adresse er nede først etter to feil på rad (svar over 399 eller ingen svar på 10 sekunder). Svarer den, men
  melder feil i innholdet (helsesjekken til Flylogg med `"ok":false`) eller sender videre til en annen vert (for
  eksempel en innlogging), vises den som «Svarer, melder feil», ikke som nede. Forsidene til Flylogg og Været sender videre til den samlede siden, og det
  er i orden (`moved` i `src/probe.js`). Den samlede siden (app.hofstad.net) har egen gruppe, «Samlet side». Oppetid for 30 dager og år vises først etter et døgn med målinger. Tallene
  lagres per time (8 dager) og per døgn (400 dager) i D1. Upptime-tallene vises i tipset på hver adresse. Har den
  egne sjekken stoppet i 15 minutter, brukes tallene fra Upptime og siden sier fra. Sidene er Workers på egne domener
  eller Pages i samme sone, og kan hentes med `fetch` herfra (det kan ikke Workers på ruter).
- **Stillhet er feil:** hver tjeneste har en fast takt hos mottakeren (`REPORT_EVERY_MS` i `src/contract.js`). De som
  melder hvert 5. minutt, er «stille» etter 15 minutter uten rapport. Luftrom melder én gang i timen og er stille etter
  75 minutter. Samme grense brukes i visningen og i andelen «i orden». Alderen regnes fra når tjenesten så tilstanden
  (`at` i rapporten, `observed` i `reports` og `report_log`), ikke fra når rapporten kom: en rapport fra kl. 09:00 som
  kommer 10:02, er stille med en gang og gir ingen tid «i orden». Mottakstiden brukes til forsinkelsen (`delay_s` i
  Avansert-svaret). Rader fra før `observed` fantes, bruker mottakstiden.
- **Ukjent når ingen sjekk er fersk:** har både Workerens egen sjekk og Upptime stoppet, er nivået «ukjent», med siste
  kjente status ved siden av. Oversikten viser hver for seg om adressene svarer og om tjenesten selv melder at den
  virker, og sier fra når sjekken herfra og sjekken utenfra er uenige.
- **API-tallene** i `api_24h` er i dag og i går etter UTC-døgn (24–48 timer), og står slik i Avansert. Mangler et tall,
  står det «ikke målt».
- **Uavhengig sjekk:** Upptime fortsetter på GitHub Pages som reserveside og sjekk utenfra, fordi en side på
  Cloudflare ikke kan melde at Cloudflare er nede. Den nye siden lenker dit.

## Kontrakten (`hofstadnet-status/1`)

wx og flights har en service binding `STATUS` til Workeren `hofstadnet-status`, entrypoint `StatusIngest`, og kaller
`report(snapshot)`. Svaret er `{ ok: true }` eller `{ ok: false, error }`. Skjemaet eies av wx (`schema/status/v1.json`), og kopien ligger i
`contracts/status/v1.json`. Metodene står i `contracts/rpc/StatusIngest.json`, som wx og Flylogg har kopier av. Testene
sjekker at eksemplene i skjemaet tas imot uten at noe går tapt, og at `StatusIngest` har nøyaktig metodene i
kontrakten. Den daglige kontrollen i hofstadnet/operations (`contracts.json`) melder fra når kopiene ikke er like.
`src/contract.js` bygger et nytt objekt av de kjente feltene og dropper resten:

| Felt                                              | Innhold                                                                                                                                                                                                                                              |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema`, `service`, `at`, `ok`, `state`          | Obligatoriske. `service` må stå i `SERVICES` (wrangler.jsonc), `at` være under 6 timer gammel                                                                                                                                                        |
| `version`                                         | Heltall eller kort tekst                                                                                                                                                                                                                             |
| `jobs`, `errors`                                  | Korte faste id-er (a–z, 0–9, bindestrek) med tilstand fra en fast liste                                                                                                                                                                              |
| `sources`, `api_24h`, `slo_28d`, `backup`, `size` | Bare tall og tilstander                                                                                                                                                                                                                              |
| `detail` (valgfritt)                              | Grafdata (`api_days`, `areas_7d`, `size_days`, `harvest_days`), jobbene (`jobs`: tilstand, sist kjørt, sist i orden, neste, tid, antall, takt, kort feiltekst) og hendelsene (`events`: tid, revisjon eller feil, handling, `owner`/`user`/`system`) |

Aldri navn på kilder eller stasjoner, brukere eller adresser. Feiltekstene i `detail.jobs` renses for adresser igjen her
(`cleanText`). Rapporter over 48 KB avvises. En rapport lagres bare når `at` er senere enn i den som er lagret
(`reports.observed`): en forsinket eller dobbel rapport overskriver ikke en nyere feil, og gjør ikke tjenesten ferskere.
Den kvitteres med `{ ok: true }`, men står ikke i loggen.

### Koblingen til OpenTelemetry

Rapporten er et sammendrag per dag og ikke OTLP, fordi Cloudflare ikke sender målinger med OTLP (desember 2026). Feltene
kobles slik til navnene i OpenTelemetry (hofstadnet/guidelines, `observability.md`):

| Felt i rapporten                                       | OpenTelemetry                                                                       |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `service`                                              | `service.name`                                                                      |
| `version`                                              | `service.version`                                                                   |
| `api_24h.requests`, `detail.api_days[].requests`       | antall i `http.server.request.duration`                                             |
| `api_24h.errors`, `detail.api_days[].errors`           | samme, med `http.response.status_code` 5xx og `error.type`                          |
| `detail.api_days[].avg_ms`, `detail.areas_7d[].max_ms` | `http.server.request.duration` (OTel bruker sekunder, her ms)                       |
| `detail.areas_7d[].area`                               | `http.route` (bare den første delen av ruten)                                       |
| `size.db_bytes`, `detail.size_days[].db_bytes`         | `db.client.*` har ikke størrelse: `hofstadnet.db.size` (byte)                       |
| `detail.jobs[]`                                        | `hofstadnet.job.*`: `id`, `state`, `last_at`, `ms` (varighet)                       |
| `detail.events[]`                                      | logghendelser: `action` er `event.name`, `kind` `error` gir `severity_text` `ERROR` |
| `detail.ai[]`                                          | bruk av språkmodeller: `id`, `month`, `model`, `calls`, `failed`, `in_tok`, `out_tok`, `tokens`, `cap` |

Loggene fra Workeren har feltene `event.name`, `severity_text`, `service.name` og `error.type` (`src/log.js`).
Sporing er av, fordi Cloudflare tar med IP, nettleserinfo og hele adressen i sporene.

**Sporings-ID og feilkode.** Nettleseren lager en ny W3C `traceparent` for hvert kall til API-et (`public/trace.js`, som
de andre sidene kan bruke). Workeren tar `trace_id` og `span_id` med i loggene for kallet (`src/trace.js`) og svarer med
`code` (de 8 første tegnene) ved feil, som siden viser som «Feilkode». ID-en er tilfeldig per kall, lagres ikke i
nettleseren og kobles aldri til bruker, IP eller nettleserinfo. **Slå opp feilkode** i Avansert søker i Workers Logs for
alle tjenestene de siste 7 dagene (`src/lookup.js`, `/api/v1/trace/{id}`) og viser bare tid, tjeneste, hendelse,
alvorsgrad, feiltype, rute og status. Det krever at `CF_ANALYTICS_TOKEN` har «Observability Read» (tokenet
`status-analytics`).

`service` i rapporten er ikke bevist: alle Workere med binding til `StatusIngest` kan sende. Bare wx, flights,
airspace (luftromstjenesten) og account (Konto, melder hver time) skal ha binding-en. Konto og Luftrom vises i Avansert,
ikke i den åpne oversikten. En ny tjeneste kobler seg på slik: legg navnet i `SERVICES`
(wrangler.jsonc), gi den en binding `STATUS` til `hofstadnet-status` med entrypoint `StatusIngest`, og send
`hofstadnet-status/1`, gjerne med `detail.jobs`. Sett `every_h` (høyst så mange timer mellom to kjøringer) og
`last_at` på hver jobb, så kan Alarmer si fra når en jobb har stoppet, også når tjenesten selv ikke rekker å melde det.
Før første rapport står den bare som «venter på første rapport».

### Avansert

Avansert har underfaner med egne adresser, som alltid står under toppfeltet: Oversikt (`#/avansert`), Jobber
(`#/avansert/jobber`), Målinger (`#/avansert/malinger`), Bruk og kostnad, Avhengigheter og Logg. Bytte av fane henter ikke
tallene på nytt.

Avansert brukes på den samlede siden: åpnes `#/avansert…` på status.hofstad.net, sender nettleseren videre til
`https://app.hofstad.net/status/` med samme fane og valg (`public/toapp.js`). Den åpne oversikten, `status.json`,
mottaket, token-API-et, MCP og Konto › Admin blir på status.hofstad.net, så den åpne statussiden virker også når
app.hofstad.net er nede. Reserven da er `https://status.hofstad.net/?her#/avansert`: `?her` holder Avansert her resten
av fanen. Under app er verten app.hofstad.net, så det blir ingen ring.

- **Tjenestene:** tilstand, kall, mål for 28 dager, sikkerhetskopi og størrelse per tjeneste. Avansert er den ene
  inngangen til driften (også fra Admin i Konto). Kortene for Flylogg og Været lenker til det bare delen har og ikke
  sender hit (`PART_DETAIL` i `public/app.js`): hver kilde i Været, klubbdataene og revisjonsloggen i Flylogg.
- **Henter nå** (øverst under Jobber, `src/fetching.js`, `public/fetching.js`, `fetching` i `/api/v1/services`): alt som
  henter data, samlet. Engangshentinger (`detail.backfill`) med framdrift, det som er igjen, farten siste døgn (meldt av
  tjenesten eller målt av Status i `bf_pace`), ferdigtid bare når farten er målt, når den faste jobben som gjør hentingen
  (`job`) sist kjørte, og skriving per døgn når tjenesten melder rader per enhet. Faste hentinger er jobbene som
  tjenesten merker med `fetch: true` og et kort navn (`label`), med tilstand, siste kjøring og hvor ofte. Under står
  skrevne rader i D1 siste hele døgn per tjeneste mot det planen har med per døgn. Navnene kommer fra tjenestene og
  nevner aldri kilder.
- **Jobber:** alle jobbene i alle tjenestene i én tabell, de som feiler eller er forsinket først. Trykk på en jobb, så
  foldes den ut på stedet (ingen ny side): hvorfor den står som den gjør, alle tidene, faste forslag til hva som kan være
  feil ut fra kjente feiltyper (tidsavbrudd, grense nådd, nøkkel avvist, kilden nede, database, uventet format, stoppet
  uten å melde) og feilene fra loggene for jobben (`/api/v1/errors?action=job.<id>`). Forslagene står i
  `public/jobwhy.js`, uten språkmodell: en ukjent feil sier at årsaken er ukjent. Feilteksten fra rapporten renses i
  `cleanText` (`src/contract.js`) for adresser, IP-er, nøkler og tokens.
- **Dashbordet (Målinger):** velg måletall, serie og tidsrom (døgn, uke, måned, 90 dager). Valget står i adressen
  (`#/avansert/malinger?m=…&e=…&r=7d`). Katalogen kommer fra `/api/v1/metrics` og punktene fra `/api/v1/series`
  (`src/series.js`), adskilt fra visningen. Hvert tallfelt i en `*_days`-liste i `detail` blir et måletall av seg selv,
  og en ny tjeneste blir en ny serie. Navnene følger OpenTelemetry der det finnes et. Timer brukes for høyst 8 dager,
  ellers døgn. Høyst åtte serier i grafen (fast fargerekkefølge), resten og alle tallene i tabellen.
- **Grafer:** svartid per time for hver adresse siste 7 dager (den egne sjekken, `probe_hour`), og per tjeneste kall,
  feil, snittid og databasestørrelse per dag siste 30 dager, med tabell per del av API-et.
- **Logg:** revisjon og feil fra alle tjenestene siste 30 dager, med filter på tjeneste og type. Bare handlingen og om
  det var eieren, en bruker eller systemet, aldri hvem. Statussiden lagrer bare siste rapport per tjeneste, så loggen
  lever ikke lenger her enn i tjenesten selv.
- **Hvorfor og feildetaljer:** et kort for en tjeneste som ikke er i orden, sier hvorfor og siden når (`src/reason.js`). Årsaken lagres med tilstanden i `report_log.reason`, og overgangene står i Logg som «Tilstand». En feil i Logg kan åpnes med «Detaljer» (`/api/v1/errors?service=&action=`, `src/errors.js`). Detaljene viser antall og andel feil fra rapporten, og fra loggene feil per time, feiltype, sted i koden, versjon og de siste feilkodene. Aldri hvem.
- **Andre løsninger (under Kostnad):** Cloudflare, Neon og Turso regnet av fast drift ved 1, 2, 5 og 10 ganger, og hvor et bytte lønner seg (`compare` og `ALTERNATIVES` i `src/cost.js`). Fanen sier fra når prisene er over 90 dager gamle. «Hva om» skiller lagret og innkommende data, og beløpene vises også i kroner (`PRICES.nok`).
- **Prognose (under Kostnad):** kostnaden per måned de neste tre årene ut fra fast drift, med lav og høy, og når hver grense i planen og 10 GB per D1-database nås (`src/forecast.js`, `/api/v1/forecast?extra=`). Nivået er medianen av de siste 3 dagene. Vekst regnes bare med minst 21 dager med tall for strømmer og 14 for lagring, og er kappet (høyst en dobling i året for strømmer og en tredobling for lagring), så korte hopp som en ny kopi eller en gjenopprettingstest ikke forlenges. Hentinger som tjenestene melder i `detail.backfill`, regnes med det som er igjen til de er ferdige. Farten er tjenestens egen, ellers målt av Status (`app_kv` `bf_pace`, én skriving i timen), anslått av veksten eller antatt ferdig innen en uke. En rimelighetssjekk (`check`) gjør prognosen usikker når kostnaden om ett år er mange ganger fast drift, eller når en henting ikke forklarer skrivingen i databasen sin. Da tegnes ikke grafen, og siden sier når prognosen kommer. Fanen viser svaret øverst i kroner, bruken mot grensene som søyler, og detaljene foldet sammen. Egen vekst i prosent per år kan legges oppå. Størrelsen på hver database lagres én gang i døgnet (`app_kv` `d1_hist`, 400 dager).
- **Kostnad for KI (under Kostnad):** hva språkmodellene har kostet denne og forrige måned per funksjon («Spør om turene» i Flylogg, «Dagen forklart» og kamerabildene i Været), regnet ut av `detail.ai` i rapportene med listeprisene i `AI_PRICES` (`src/aicost.js`, med dato og kilde), og et anslag for måneden av farten hittil, kappet av taket i tjenestene. Tokens som ikke er delt i inn og ut (eldre rader), regnes som inn, og summen merkes omtrentlig. Det er ikke fakturaen og ikke saldoen, og annen bruk på samme konto er ikke med. Status bruker ingen nøkkel hos leverandøren: varsel om forbruk og utgiftsgrense settes i Console. Kreditten som er med hver måned (for eksempel i et abonnement), står i `app_kv` `ai_credit` (`{"usd": 100}`), ikke i koden. Med den viser fanen brukt og anslag mot kreditten og hva som kommer i tillegg over den, som Cloudflare mot planen. Anslaget vises først etter tre dager. Annen bruk av samme kreditt er ikke med.
- **Faktureringsperioden:** bruk, kostnad og anslag regnes for perioden hos Cloudflare, ikke kalendermåneden (22. til
  21. for kontoen, `BILLING_DAY` i `wrangler.jsonc`). Med hemmeligheten `CF_BILLING_TOKEN` (en nøkkel med bare
  «Billing Read», GitHub-hemmelighet i miljøet `production`, lagt inn av publiseringen) hentes startdagen fra Cloudflare
  (`billable-usage/info`). Bare dagen lagres, ikke beløp eller fakturaer. Nøkkelen lages for hånd av eieren: fornyeren
  gir aldri rettigheter til fakturering (`src/spec.js` i token-rotator).
  Anslaget legger farten nå til resten av perioden: per database, Worker og serie siste hele døgn, eller medianen av de
  tre siste når den er lavere (`rateOf`), så engangsjobber som er ferdige, ikke ganges opp. Skriving i databaser som er
  slettet (prøvegjenoppretting), faktureres og føres under `slettede-databaser`. Lagring i R2 er snittet over perioden
  (GB-måneder). Brukt hittil i D1 er summen for kontoen per dag (`d1_total`), hentet for seg fra periodestart: over 31
  dager gir Analytics bare et utvalg som kan avvike 10–15 % fra fakturaen.
- **Kostnad:** øverst står konklusjonen, regnet av målingene (`outlook` i `src/cost.js`): ventet tillegg for perioden og
  påløpt så langt, hva som driver det (hvor mye som var over farten nå, altså engangshentinger, bygging og testing, og
  farten nå per døgn), en vanlig måned i drift med farten nå ved siden av denne perioden, og om neste periode holder seg
  innenfor planen. Med under tre dager med tall står det at grunnlaget er for tynt. Skillet mellom vanlig drift og
  arbeidet vårt er anslått: tjenestene melder ikke hva som er hva. Skrevne rader vises også delt i fast drift (medianen
  siste 14 dager) og engangsjobber. Beregnet kostnad hittil i perioden og anslag for hele perioden (`src/cost.js`), per type (Workers kall
  og CPU-tid, D1 lest, skrevet og lagret, R2, logger) og per tjeneste, med det planen har med trukket fra. Prisene står
  bare i `PRICES` med datoen de ble hentet, og må rettes der når Cloudflare endrer dem. Det er et anslag av
  listeprisene, ikke fakturaen. «Hva om» viser kostnaden med 2, 5 og 10 ganger så mye bruk og hvilke grenser som da
  passeres. Budsjettet står i `BUDGET_USD` i `wrangler.jsonc`, og når anslaget passerer det, varsler fanen og loggen
  (`hofstadnet.cost.budget`). Tallene kommer fra samme henting som Metning, pluss CPU-tid og loggmengde
  (Workers Observability), uten nye skrivinger.
- **Bruk mot grensene** (fanen Bruk og kostnad): bruken per tjeneste mot grensen, med brukt hittil, anslag, prosent og kostnaden i kroner ved periodeslutt («Med i planen» eller det som kommer i tillegg). Prosent og kroner er anslag, og teksten sier det. Lagring i R2 summerer siste kjente tall per bøtte (høyst 7 dager gammelt), fordi Cloudflare ikke melder hver bøtte hver dag. Hos Cloudflare er
  det det Workers Paid har med (kall og CPU-tid i Workere, skrevne og leste rader i D1, lagring i D1 og R2,
  R2-operasjoner, logger inn og lagret) og plassene i Access (50 gratis), brukt hittil i perioden og anslag ved
  periodeslutt (farten nå, se over). Linja øverst sier hva som er nærmest grensen. Plassene i Access telles bare når
  tokenet har «Access: Users Read», og bare antallet lagres. Under «Ikke hentet automatisk» står grensen og hva som
  trengs for det som ikke hentes: Backblaze B2 (anslag ut fra bøttene som kopieres, `OFFSITE_BUCKETS`), GitHub Actions
  (gratis i offentlige repoer, mellomlageret krever et GitHub-token), e-post og fornyeren i den andre kontoen.
  Skrevne rader vises per database som fast drift (medianen per dag siste 14 dager) og engangsjobber (det som er over).
  For R2 står når grensen nås med dagens vekst, og hvor sikkert det er (r²); under 7 dager historikk gis ikke noe
  anslag. Hentes én gang i timen fra GraphQL Analytics og D1-listen med lesetokenet `CF_ANALYTICS_TOKEN` (tokenet
  `status-analytics` i tokens.json i hofstadnet/token-rotator, lages og fornyes av fornyeren) og lagres som én rad i `app_kv` (`usage`).
  Grensene står i `src/usage.js` (`PLAN`, `manual`) med datoen de ble hentet. Bare tall og navn på egne databaser, Workere og bøtter.
  Svarer ikke D1-listen eller loggene, beholdes tallene fra forrige måling for den delen, med tidspunktet i `stale`, og
  Kostnad viser at anslaget er usikkert (`budget.uncertain`). En tom del regnes aldri som null i forbruk: er databasene
  aldri målt (`stale.d1` er null), står de under «Ikke hentet automatisk» i stedet for som 0. Tidspunktet i `stale` er
  siste vellykkede måling, også etter flere feil på rad. Vekstprognosen (`d1_hist`) får dagens tall bare fra en måling
  der lista svarte (`histDue`), så en feil rett etter midnatt ikke stenger for en riktig måling senere samme dag.
- **Det som utløper** (fanen Avhengigheter): tokens, domenet og `security.txt`, med dager igjen, hvor de brukes og
  hvordan de fornyes. Lista ligger i tabellen `expiry` i databasen (`src/expiry.js`), ikke i et åpent repo, og bare
  eieren ser og endrer den. Første gang hentes den én gang fra `expiry.json` i hofstadnet/operations
  (`app_kv` `expiry_seeded`). Etter det er tabellen fasit. Når noe er fornyet, settes ny dato her.
  - Hvert punkt kan åpnes (`#/avansert/avhengigheter?punkt=<id>`) og viser hvordan det fornyes: lenken dit det lages
    (`renew_url`), hvor det brukes, fremgangsmåten (`renew`), en PowerShell-kommando med kopiknapp (`command`), jobben
    som kjøres etterpå (`job_url`) og hvordan man ser at det virker (`verify`). Lenkene må være https. Kommandoen ber
    om verdien skjult (`gh secret set` eller `scripts/tokens.mjs` i token-rotator) og har den aldri i seg.
  - «Les inn fil» tar en fil på samme form som «Last ned lista» (`POST /api/v1/expiry/import`, høyst 200 punkter):
    punkter med samme id oppdateres, nye legges til, og ingenting slettes. Fremgangsmåtene står i denne fila og i
    databasen, ikke i repoet.
  - Varsel på e-post kl. 07 UTC til eieren (`ALERT_TO`, ellers den første adressen i `OWNER_EMAIL`) fra `ALERT_FROM`
    (varsel@ på domenet over `STATUS_HOSTNAME`, satt av publiseringen) med bindingen `EMAIL` (`send_email`, e-postruting
    i sonen). Ett brev med alt som er innenfor varslingsgrensen, og samme punkt høyst én gang i uka til datoen er
    endret. Hvert punkt i brevet lenker rett til punktet. «Send testvarsel» i fanen sjekker at e-posten kommer fram.
  - Kopi: D1 Time Travel (30 dager), og «Last ned lista» i fanen gir en JSON-fil. Lista er ikke med i noen kopi til
    R2 ennå, fordi det krever nye rettigheter på tokenene til status. Det legges inn ved neste fornyelse av dem.
  - Endringer tas bare imot fra siden selv (`Origin` må være statussiden), så en annen side ikke kan sende skjemaet
    med innloggingen til eieren.
- **Fornyeren av tokenene** (under Avhengigheter, `src/rotation.js`): fornyeren
  ([hofstadnet/token-rotator](https://github.com/hofstadnet/token-rotator)) fornyer Cloudflare-tokenene hver natt fra
  en egen Cloudflare-konto og sender en rapport til `POST /ingest/rotation`. Service binding går ikke på tvers av
  kontoer, så rapporten er signert med HMAC-SHA256 over `tidspunkt.innhold` med hemmeligheten `ROTATION_REPORT_KEY`
  (miljøet `production`, valgfri: uten den svarer stien 404 og panelet sier at fornyeren ikke er satt opp). Tidspunktet
  må være innenfor 10 minutter og nyere enn forrige rapport. Stien står utenfor `/api/`, så Access ikke står foran.
  - Rapporten (`hofstadnet-rotation/1`) har bare tokennavn, repo, utløpsdato, dager igjen og resultat, og problemer
    som korte tekster renset for adresser og id-er. Aldri verdier eller id-er.
  - Når fornyeren er på (`mode` `on`), legges datoene i lista over det som utløper (id `rot-<navn>`, varsel 21 dager
    før), så Avhengigheter alltid viser de nye. Planen (`plan`) flytter ingen datoer.
  - Panelet viser siste kjøring per token og loggen over de siste 60 kjøringene (`app_kv` `rotation_log`).
  - E-post: med en gang når en kjøring feiler (høyst én om dagen), og kl. 07 UTC hvis det ikke har kommet noen rapport
    på 48 timer, eller siste kjøring feilet. Uten rapport noen gang regnes de 48 timene fra første sjekk etter at
    nøkkelen er satt.
- **Planlagte jobber i GitHub** (under Avhengigheter, `src/schedules.js`): kopien utenfor Cloudflare (`offsite.yml`),
  kontrollen av sertifikatene, samspillet og ukekontrollen av innstillingene i hofstadnet/operations, driftsvarselet i
  Flylogg, helsesjekken av hofstad.net, reservesjekken (Upptime), kontrollene av oppsettet hos Cloudflare (`infra.yml`
  i Flylogg, Været, appen og hofstad.net, `worker-infra.yml` her) og av utløpet av tokenene. GitHub hopper over
  planlagte kjøringer uten å si fra (28.–29.12.2026 gikk ingen kopi, og en jobb satt til hver time går i praksis hver
  6.–8. time), og en jobb som ikke går, kan ikke varsle selv. Grensene (`max_hours`) er satt etter det.
  - Hver time hentes de 30 siste kjøringene for høyst 4 jobber (`PER_RUN`), de som er prøvd lengst siden først, fra
    GitHubs åpne API (uten token, og grensen på 60 kall i timen deles med andre hos Cloudflare). De ukentlige hentes
    hver 6. time (`check_h`). Bare planlagte og manuelle kjøringer teller. Lagres i `app_kv` `schedules`: bare tider og
    resultat.
  - Panelet viser siste vellykkede kjøring, siste resultat og grensen per jobb (`JOBS` i `src/schedules.js`).
  - Alarm (se under) når en jobb ikke har lykkes innenfor grensen eller siste kjøring feilet, og når kontrollen selv er
    blind: GitHub har ikke svart for jobben på `blindHours` (minst 6 timer, og to runder rundt alle jobbene), jobben har
    aldri vært kjent så lenge (`first`), eller selve hentingen har ikke gått på 6 timer. Panelet viser det som «Får ikke
    hentet».
- **Alarmer** (øverst under Jobber, `src/alarms.js`): ett sted som sier fra når noe har stoppet eller nærmer seg en
  grense. Før dette ble det bare vist, og timesjobben i Luftrom døde hver time fra 28.12.2026 til 1.1.2027 uten at noen
  fikk beskjed, selv om Status viste «redusert» hele tiden.
  - Gir alarm: en tjeneste som er stille (ingen rapport innen `silentAfter`) eller melder «nede» i 15 min. En fast jobb
    der færre enn 80 % av kildene er ferske (`sources` i rapporten) i en time (`SOURCES_GRACE_MS`): 1.1.2027 kom det
    ingen målinger fra den største kilden i Været på over sju timer uten e-post, fordi Været bare meldte «redusert». En
    tjeneste som har meldt «redusert» i 3 timer uten at en annen alarm forklarer det (`DEGRADED_GRACE_MS`). En fast jobb
    som har stoppet: Status regner selv ut fra `last_at` og `every_h` i `detail.jobs` (to runder, minst en runde og en
    time, pluss et kvarter: `stopAfter`), så en jobb som dør før den sier fra, fanges selv om andre jobber fortsatt
    sender rapporter. En jobb tjenesten sier er `failed` eller `late`, når det har vart omtrent en runde til (`failGrace`:
    minst 30 min, høyst 6 t, en time uten takt). En jobb med takt som står som `never` (aldri kjørt): den vises som
    «Venter på første kjøring» og gir alarm («Har aldri kjørt») først når den har stått slik i `stopAfter` siden Status
    først så den. 1.1.2027 sto de nye jobbene i varselmodulen som «Aldri kjørt» til første timesrunde, og det så ut som
    de hadde stoppet. De planlagte jobbene i GitHub (over).
  - Kvotene, i to slag. Grenser der noe stopper (største D1-database 10 GB, plassene i Access, kopien utenfor
    Cloudflare mot 10 GB gratis): alarm ved 70, 85 og 95 % av det som er brukt (ikke anslaget), månedskvotene én gang per
    nivå og måned, lagring én gang per nivå til bruken har vært 5 prosentpoeng under. Det planen har med, der det over
    bare koster (alt med pris i `src/cost.js`: R2, CPU-tid, kall, rader, logger): én beskjed til orientering (`calm`,
    «Kostnad», foreløpig bare i Avansert og Varsler, ikke på e-post, til anslaget er kontrollert mot faktureringen) når bruken eller anslaget for måneden går over, med ventet ekstra kostnad i måneden i USD og kroner.
    1.1.2027 kom R2-lagringen på 125 % som en alarm, selv om det over kostet noen øre. Og én beskjed når anslaget for
    måneden passerer budsjettet (`BUDGET_USD`). Og at bruken ikke er hentet på 6 timer, så kvotene ikke kan passes på.
  - E-post til eieren (samme mottaker og avsender som under Det som utløper): med en gang noe nytt har vart ventetiden,
    samlet i én e-post og høyst én per 30 minutter, med det som er i orden igjen. Ikke igjen om det samme før det er
    rettet, bortsett fra én påminnelse kl. 07 UTC hver dag om det som står åpent. Uten e-post satt opp vises alarmene
    bare i Avansert og i Konto.
  - Varsler i Konto: `GET /api/produkt/v1/varsler` gir alarmene i kategorien `drift`, bare for eieren (kontrakten
    `varsler` i hofstadnet/app, docs/produkt.md).
  - Går hvert 5. minutt, sist i runden. Leser `reports`, `usage` og `schedules`, og skriver `app_kv` `alarms` bare når
    noe nytt kommer til, blir sendt eller er borte. Bare navn på egne tjenester og jobber, tider og tall.

### API og MCP med token

Det samme som Avansert viser, kan leses med et token, for skript og for KI-assistenter (`src/tokenapi.js`). Bygd som i
Været.

- Tokenene lages, vises og trekkes tilbake i den felles kontoen, under **Konto › Tokener** (`konto/tokener` på Status sin
  egen adresse), og begynner med `hn_`. Fanen **API** i Avansert forklarer bare bruken og lenker dit. Status lager ingen
  tokener selv lenger: de egne tokenene (`stt_…`), `/api/v1/tokens` og ryddingen kl. 03 UTC er tatt bort, og tabellen
  `api_tokens` lages ikke lenger. En gammel tabell (tom i drift i desember 2026) får stå urørt i D1, fordi Status ikke
  har noe mønster for å ta bort tabeller. Den kan slettes for hånd (`DROP TABLE api_tokens`) av eieren.
- Konto sjekker hvert token for Status med `api` eller `mcp` (`ACCOUNT.checkToken`). Siden `status` i Konto styrer
  bare disse tokenene, ikke Avansert. Tokenet gjelder i tillegg bare når hashen av adressen er eierens (unntaket for
  eieren, se under). Svarer ikke Konto, gis 503. Dagskvoten telles i `konto_token_calls` med tokenets id hos Konto.
- REST under `/token/v1/`: `status`, `services`, `errors?service=&action=`, `trace/{feilkode}`, `forecast?extra=`,
  `metrics` og `series?metric=&entity=&from=&to=`. MCP (JSON-RPC over HTTP) på `/mcp`, med verktøyene i `TOOLS`.
- Adressene står utenfor `/api/`, så Access ikke står foran dem. De godtar bare `Authorization: Bearer hn_…`, aldri
  innloggingen, og kan bare lese.
- Grenser: 60 kall i minuttet per token og 300 fra samme adresse (bindingene `API_LIMIT` og `IP_LIMIT`), og 2000 i
  døgnet per token. Loggene får aldri tokenet, e-postadressen eller innhold fra forespørselen.

### Unntaket for eieren

Tilgang avgjøres ellers bare i Konto, men Avansert er bare for eieren (`OWNER_EMAIL`, `userFor` i `src/access.js`) og
spør ikke Konto. Avansert viser driften av alle sidene (jobber, feil, kostnad, det som utløper), så ingen nivåer eller
rettigheter i Konto åpner den, og en feil i Konto kan ikke åpne den for andre. Innloggede som ikke er eieren, får bare
det den åpne oversikten viser (`viewerFor`, `src/produkt.js`). Nøklene til Access hentes med 5 s tidsavbrudd og huskes
i en time, og en JWT med ukjent nøkkel gir høyst én ny henting i minuttet.

### Konto

`/konto/` og `/api/konto/` sendes til den felles kontoen ([hofstadnet/account](https://github.com/hofstadnet/account),
Worker `hofstadnet-account`) over service binding `ACCOUNT` (`src/konto.js`). Konto-siden er bare filer og åpen som
resten av siden. `/api/konto/` står bak Access (`ACCESS_AUD` kan ha flere mottakere skilt med komma), og Workeren sjekker JWT-en selv før kallet går videre med e-postadressen
og siden `status`. Konto avgjør hva personen ser og kan gjøre der. Mangler bindingen eller svarer ikke Konto, blir svaret
en feil, aldri tilgang. Avansert er fortsatt bare for eieren (`src/access.js`), uansett hva Konto svarer. Lenken
«Konto» står i menyen når du er logget inn. Nivåmerket i toppfeltet kommer fra Konto (`konto/shell/chip.js` og `badges.css`, delt med
Flylogg og Været) og vises bare for innloggede.

### Under en sti

Siden kan også stå under en sti på en annen adresse, for eksempel `/status/` på en samlet side, i tillegg til på
status.hofstad.net. Den er i bruk på app.hofstad.net (Avansert sendes dit, se over). Den samlede siden sender da `/status/…` videre hit uten
stien, så Workeren ser de samme adressene som før. Derfor:

- Egne filer og API-et nås relativt i `public/`: `style.css` og `api/v1/services`, ikke `/style.css`. Alle sidene
  ligger øverst, så relative adresser gir samme resultat som før på egen adresse.
  `tests/unit/basepath.test.mjs` stopper adresser fra roten.
- Svar som sender videre, har relativ `Location` (`../#/avansert` fra `/api/login`).
- Unntak: `/cdn-cgi/access/…` hører til innloggingen på verten og står fra roten.
- Den samlede siden app.hofstad.net ([hofstadnet/app](https://github.com/hofstadnet/app)) har en egen Access-app foran
  `/status/api`. Publiseringen (`worker.yml`) finner den (navnet `app` og en adresse som slutter på `/status/api`) og
  legger aud-en til i `ACCESS_AUD`. Finnes den ikke, er alt som før.

### Felles toppfelt og meny

Siden bruker fellespakken fra Konto (`konto/shell/v1/`, kontrakten i hofstadnet/account): `tokens.css` (farger,
skrifter, bakgrunn), `shell.css` og `shell.js`. `public/shell.js` henter menypunktene fra `api/produkt/v1/meny` (uten
innlogging: ingen punkter, bare toppfeltet, og Avansert nås fra bunnteksten), og driftsprikken fra `status.json`, og kaller `mountShell`. Toppfeltet får bytteren
mellom delene personen har, nivåmerket, tema og Konto; menyen er sidemeny på PC og bunnmeny på mobil.

Svarer ikke Konto, gir `src/konto.js` tomme filer. Da står det gamle toppfeltet i `index.html` igjen, og fargene i
`style.css` gjelder (de står i `:where()`, så `tokens.css` alltid vinner når den er lastet). status.hofstad.net virker
altså som før når Konto eller den samlede siden er nede. Konto og Logg ut står i bunnteksten for innloggede.

### Like funksjoner

Som i de andre delene (reglene i `docs/like-funksjoner.md` i account): feil som et nytt forsøk kan rette, har teksten og
knappen «Prøv igjen» (`retryNote` i `public/app.js`, ikke ved 401/403), tomme lister er én setning i `.hn-empty` fra
fellespakken, og «hvor lenge siden» er «nå nettopp», «for 12 min siden», «for 5 t siden» og så datoen
(`public/ago.js`, samme tilfeller som `Format.ago` i Flylogg).

### Meny, kort og søk til den samlede siden

`/api/produkt/v1/meny`, `kort` og `sok?q=` (`src/produkt.js`) følger kontrakten i
[hofstadnet/app](https://github.com/hofstadnet/app) (`docs/produkt.md`, beslutning 0003). Skallet henter dem som
`/status/api/produkt/v1/…` og bygger menyen, «I dag» og søket av svarene. `tests/unit/produkt.test.mjs` sjekker reglene
i kontrakten.

- De står under `/api/`, bak Access, og Workeren sjekker JWT-en selv. Uten innlogging: 401.
- Alle som er logget inn, får det den åpne oversikten viser: menypunktet Oversikt, kortet Drift (i orden, problem eller
  nede, og hvilke sider) og sidene i søket. Kortet blir toppfeltet i «I dag» bare når noe er nede.
- Bare eieren får alle fanene i Avansert i menyen (Tjenester, Jobber, Målinger, Bruk og kostnad, Avhengigheter, Logg,
  API, Arkitektur). Testen stopper en fane som mangler i menyen. Da skjules faneraden på siden, så det ikke blir to menyer (`hn-menu-tabs`). Uten det felles toppfeltet står
  faneraden som før. Videre får bare eieren kortet Utløper snart (det som er innenfor varslingsgrensen) og treff på
  Luftrom, Konto, fanene og det som utløper i søket. Resten av Avansert er som før: bare `/api/v1/…`.
- Adressene i svarene er relative til delen (`#/avansert/logg`). Søketeksten logges ikke.

## Del som bilde

Grafene og arkitekturtegningene har «Del» øverst til høyre: figuren (graf, forklaring og tekst, uten knapper) som PNG,
med tiden bildet ble laget i en smal linje under (tittelen bare når figuren ikke har sin egen, og ingen adresse). Valgene er Kopier bilde (utklippstavlen, uten å lagre det), Del … (delemenyen på
telefonen) og Last ned. Tegningen og knappene kommer fra fellespakken i Konto (`konto/shell/v1/share.js`, samme kode som
Flylogg og Været) gjennom `public/snapshare.js`; svarer ikke Konto, vises ingen knapp. SVG-en blir bilde gjennom en
blob-adresse, derfor `img-src 'self' blob:` i `public/_headers`. Bildet lages i nettleseren, og ingenting sendes til
serveren, så personvernet er det samme.

## Arkitektur (Avansert › Arkitektur)

Fanen tegner hele HofstadNET: tjenestene med flytene (kall, innlogging, innhenting, til Status og sikkerhetskopi),
datamodellen med de viktigste tingene i hver tjeneste og koblingene mellom dem, og et kort per tjeneste med hva den gjør,
hva den eier, hva den bruker og når den kjører. Svaret kommer fra `/api/v1/architecture` (bare eieren).

- Workeren henter koden til de offentlige repoene fra GitHub hver natt kl. 02 UTC (hver time til første gang lykkes) og
  lagrer det den leser i `app_kv` (`arkitektur`). Tegningene følger altså koden uten pull requests. Hentingen står i
  `src/arkitektur-fetch.js` (tar.gz fra GitHub, uten token, bare filene som trengs), lesingen i `src/arkitektur-scan.js`:
  wrangler.jsonc, `CREATE TABLE` i koden, `EXT_TABLES` i Flylogg, arbeidsflytene og `offsite.json` i operations. Bare
  navn: ingen adresser, id-er, verdier eller data. Feiler hentingen, står forrige versjon.
- `src/arkitektur-data.js` er reserven til første henting, laget av `node scripts/arkitektur.mjs` med repoene ved siden
  av hverandre (`--root <mappe>`, `--check` ser om den er utdatert).
- Får koden en ny Worker uten tekst, eller forsvinner en tabell tegningen bruker, står det øverst på siden.
- `src/arkitektur.js` har det koden ikke sier selv: navn og forklaring per tjeneste, plassene i tegningene (bred og smal
  utgave) og tingene i datamodellen. `tests/unit/arkitektur.test.mjs` stopper tabeller, kolonner og Workers som ikke
  stemmer med koden.
- `public/arkitektur.js` tegner med SVG fra variablene i stilarket, så lys og mørk visning følger med.

## Sikkerhetskopi

Hver natt fra kl. 02 UTC skrives tabellene i D1 til R2 (bøtta `status-backup`, `src/backup.js`): lista over det som
utløper (`expiry`), `app_kv` (tilstanden til fornyeren, jobbene og bruken), rapportene og sjekkene. Delene er NDJSON i
gzip med SHA-256 i `manifest.json`, og kopiene beholdes i 35 dager. Jobben i hofstadnet/operations kopierer dem
kryptert ut av Cloudflare (`offsite.json`). Bøtta lages av `scripts/backup-buckets.mjs` i operations og må finnes før
publiseringen.

Gjenoppretting: hent mappa for en dag, lag SQL-en (skriptet kontrollerer hver del mot manifestet), og prøv den på en
testdatabase før driften (`docs/restore-drill.md` i operations):

```powershell
cd D:\git\hofstadnet\status\worker
node scripts\restore.mjs D:\gjenoppretting\status\backup\2027-01-04 D:\gjenoppretting\status.sql
npx.cmd wrangler d1 execute hofstadnet-status --remote --file D:\gjenoppretting\status.sql
```

## Kommandoer

| Kommando            | Når                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------- |
| `npm ci`            | Etter kloning og etter endringer i `package-lock.json`                                 |
| `npm run test:unit` | Etter endringer i `src/`                                                               |
| `npm run dev`       | Lokalt på http://localhost:4343/ (testbruker i `.dev.vars`: `DEV_USER`, `OWNER_EMAIL`) |

## Publisering og bytte av adresse

Workeren publiseres og planen i `infra/` kjøres bare når siste endring i `worker/` og `.github/` kom fra en sammenslått
pull request (jobben `origin`). Upptime-appen kan skrive rett til `main`, men det den skriver, publiseres aldri.
`build` kjører på alle pull requests og er en påkrevd sjekk.

Etter hver publisering kontrolleres det at den nye versjonen kjører (`wrangler deployments status`), at røyktesten går
(`/status.json` gir et sammendrag, forsiden svarer, `/api/` er stengt uten innlogging), og at den første faste
kjøringen i den nye versjonen går uten unntak og innenfor grensene for CPU og minne (`scripts/watch-version.mjs`, som
følger versjonen med `wrangler tail` i høyst 6½ minutt og bare skriver antall til loggen). Feiler noe av dette, settes
Workeren tilbake til versjonen fra før, og jobben blir rød. Databasen endres ikke: skjemaet utvides bare (`addColumn`),
så den forrige versjonen virker mot det. Kan ikke `wrangler tail` startes, gir kontrollen en advarsel og setter ikke
noe tilbake. Første publisering har ingen versjon å gå tilbake til.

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
