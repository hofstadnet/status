# Status for hofstad.net

Oppetid og svartider for [hofstad.net](https://hofstad.net) og [Flylogg](https://flights.hofstad.net) og
[Været](https://wx.hofstad.net), med statusside på
**[status.hofstad.net](https://status.hofstad.net)**. Laget med [Upptime](https://upptime.js.org)
og kjører bare på GitHub Actions, Issues og Pages.

## Den nye felles statussiden

[`worker/`](worker/README.md) er en ny statusside på Cloudflare som bygges ved siden av denne: en åpen oversikt fra
resultatene til Upptime, og en innlogget del med rapportene wx og flights sender. Den publiseres først på workers.dev og
tar over `status.hofstad.net` ved byttet i [worker/README.md](worker/README.md#publisering-og-bytte-av-adresse). Upptime fortsetter som uavhengig sjekk og reserveside.

## Hva som sjekkes

Adressene står i `.upptimerc.yml`. Tidsplanen sier hvert 5. minutt, men GitHub kjører planlagte arbeidsflyter når det er
ledig kapasitet, og hopper over resten. I praksis går sjekken med flere timers mellomrom, oftest tre til åtte. Oppetiden
bygger derfor på få målinger, og et kort avbrudd blir ikke alltid oppdaget. Kjør Uptime CI med «Run workflow» for svar
med en gang.

| Navn                  | Adresse                                   |
| --------------------- | ----------------------------------------- |
| hofstad.net           | https://hofstad.net/                      |
| Flystatus (API)       | https://hofstad.net/api/status            |
| Søk                   | https://hofstad.net/pagefind/pagefind.js  |
| RSS                   | https://hofstad.net/rss.xml               |
| hofstad.net (engelsk) | https://hofstad.net/en/                   |
| RSS (engelsk)         | https://hofstad.net/en/rss.xml            |
| Flylogg               | https://flights.hofstad.net/              |
| Flylogg (API)         | https://flights.hofstad.net/api/v1/health |
| Været                 | https://wx.hofstad.net/                   |

Flylogg (API) regnes som nede også når svaret ikke har `"ok":true`, altså når en fast jobb eller feilraten ikke er
i orden (`__dangerous__body_down_if_text_missing`).

Når en adresse ikke svarer, åpnes en issue i dette repoet, og GitHub varsler eier. Issuen lukkes når adressen
svarer igjen. Historikken ligger i `history/`, svartidene i `api/` og grafene i `graphs/`.

## Workflowene

Upptimes mal er **ikke** brukt direkte. Workflowene i `.github/workflows/` er skrevet om:

- **Låste versjoner** av alle actions (commit-SHA med versjonen som kommentar). Dependabot (`.github/dependabot.yml`)
  foreslår nye versjoner hver måned som PR-er, også av `upptime/uptime-monitor`.
- **Upptimes «Setup CI», «Update Template» og «Updates CI» er tatt ut.** De henter workflows fra Upptime og overskriver
  alt under `.github/`, også låsingen og sikkerhetssjekkene. Nye Upptime-versjoner tas inn med en pull request.
- **Ingen personlig token.** GitHub-appen «HofstadNET Status» (bare installert på dette repoet, bare Contents og Issues)
  gir et token som varer én time, og hver jobb ber bare om `contents: write` og `issues: write`. Jobbene har ellers
  ingen rettigheter (`permissions: {}` og `contents: read`). App-ID og nøkkel ligger i miljøet `status` (bare `main`):
  variabelen `STATUS_APP_ID` og secreten `STATUS_APP_PRIVATE_KEY`.

| Workflow                   | Når                             | Hva                                                                  |
| -------------------------- | ------------------------------- | -------------------------------------------------------------------- |
| `uptime.yml`               | satt til hvert 5. minutt        | Sjekker adressene, lager og lukker saker                             |
| `response-time.yml`        | daglig                          | Svartidene                                                           |
| `graphs.yml`               | daglig                          | Grafene                                                              |
| `summary.yml`              | daglig                          | `README.md` (bare formatering: README-en har ikke Upptimes oversikt) |
| `site.yml`                 | daglig, og når `assets/` endres | Bygger statussiden og publiserer den til branchen `gh-pages`         |
| `security.yml`             | PR-er                           | `dependency-review` og `workflow-security` (zizmor)                  |
| `code-scanning.yml`        | PR-er, `main` og ukentlig       | CodeQL for workflowene                                               |
| `scorecard.yml`            | ukentlig                        | OpenSSF Scorecard                                                    |
| `dependabot-automerge.yml` | PR-er fra Dependabot            | Slår på automatisk merge for patch og minor av Actions               |
| `worker.yml`               | PR-er og `main` i `worker/`     | Tester og publiserer den nye statussiden (`worker/`)                 |
| `worker-infra.yml`         | `worker/infra/` og ukentlig     | D1 og Access for den nye statussiden (OpenTofu)                      |

Upptime committer rett til `main` med appens token, så appen står i unntakslisten (bypass) i regelsettet for `main`.

## Oppsett utenfor repoet

- GitHub Pages: Settings → Pages → _Deploy from a branch_ → `gh-pages` / `(root)`, egendefinert domene
  `status.hofstad.net`, _Enforce HTTPS_.
- Cloudflare DNS: `status.hofstad.net` er en CNAME til `hofstadnet.github.io` (bare DNS, uten proxy).

## Tilpasninger av statussiden

- Siden merkes som norsk (`lang="nb"`) i `site.yml` før den publiseres. Upptime har ikke noe valg for språket.
- Feltet der Upptime ber besøkende om et GitHub-token når GitHub avviser for mange forespørsler, er skjult med `css` i
  `.upptimerc.yml`.
- Logoen og ikonene er en kopi av ikonet til hofstad.net i `assets/favicon.svg`. Da henter siden ikke ikoner fra
  DuckDuckGo, som er standarden i Upptime.
- Grafen bak teksten i kortene er tonet ned med `css`, så teksten kan leses i lys og mørk visning.
- Content-Security-Policy legges inn i HTML-filene av `scripts/add-csp.mjs` før publisering. Bare skriptene i bygget får
  kjøre. Henter en ny Upptime-versjon noe fra et nytt sted, må adressen legges til der.

## Avvik fra retningslinjene

| Regel                                              | Avvik                                                                                                | Grunn                                                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `persist-credentials: false` på `actions/checkout` | Jobbene som committer resultater, beholder appens token i checkouten (`zizmor: ignore[artipacked]`). | Upptime pusher selv. Tokenet varer én time og gjelder bare dette repoet.                        |
| Pull request for alle endringer i `main`           | Appen «HofstadNET Status» står i unntakslisten i regelsettet.                                        | Upptime committer resultatene hvert 5. minutt. Appen har bare Contents og Issues.               |
| Sikkerhetshoder                                    | status.hofstad.net har CSP i HTML-en, men ikke `frame-ancestors`, HSTS og de andre hodene.           | GitHub Pages kan ikke sette hoder. Siden er statisk, uten innlogging eller informasjonskapsler. |

## Sikkerhet

Se [SECURITY.md](SECURITY.md).
