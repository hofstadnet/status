# Sikkerhet

## Rapportere et sikkerhetsproblem

Ikke opprett en offentlig issue. Bruk **Report a vulnerability** under fanen **Security** i dette repoet, så bare
vedlikeholderne ser rapporten. Beskriv hva du fant, hvordan det kan gjenskapes, og hva det påvirker. Vi svarer så
fort vi kan.

Rapporten kan skrives på norsk eller engelsk.

## Dette er på plass

- Alle endringer på `main` går via pull request (regelsettet «Main protection»). Force push og sletting av `main` er
  blokkert.
- Påkrevde sjekker: `dependency-review` (ingen avhengigheter med kjente sårbarheter) og `workflow-security` (zizmor),
  pluss kodeskanning med CodeQL (high eller høyere stopper merge).
- Actions er låst til commit-SHA og oppdateres månedlig av Dependabot, med en ventetid på 7 dager (30 for
  hovedversjoner). Patch- og minor-oppdateringer av Actions merges automatisk når alle påkrevde sjekker er grønne
  (`dependabot-automerge.yml`). Andre oppdateringer merges for hånd.
- `npm install` velger bare versjoner som har vært ute i minst 7 dager, også for underavhengigheter
  (`min-release-age` i `worker/.npmrc`, fra npm 11.10). Sikkerhetsoppdateringer fra Dependabot venter ikke. Haster en
  rettelse som legges inn for hånd, unntas bare den pakken, med `--min-release-age-exclude=<pakke>` (fra npm 11.17).
- `overrides` i `worker/package.json` løfter `ws` i `miniflare` (via `wrangler`), som selv krever en eldre versjon. Den
  står som minsteversjon (`^`), så låsefilen kan løftes videre uten at den endres. Overstyringen fjernes når
  `miniflare` selv krever minst den versjonen.
- Arbeidsflyter har ingen tilgang som standard (`permissions: {}`), og hver jobb ber bare om det den trenger.
- Ingen arbeidsflyt bruker `pull_request_target`, som GitHub blokkerer i offentlige repoer. Automatisk merge av
  Dependabot kjører på `pull_request`.
- Hemmeligheter ligger i GitHub-miljøer som bare tillater `main`, aldri i koden. `.gitignore` blokkerer `.env` og
  nøkkelfiler.
- Secret scanning med push protection, Dependabot-varsler og sikkerhetsoppdateringer er slått på.

## Spesielt for dette repoet

- Upptime committer resultatene til `main` med et token fra GitHub-appen «HofstadNET Status». Tokenet varer én time,
  gjelder bare dette repoet og har bare Contents og Issues. App-nøkkelen ligger i miljøet `status` (bare `main`).
- Jobbene som committer, beholder tokenet i checkouten. De andre jobbene bruker `persist-credentials: false`.
- Appen er det eneste unntaket i regelsettet for `main`.
- Statussiden leveres av GitHub Pages, som ikke kan sette sikkerhetshoder. Siden er statisk, uten skjemaer,
  informasjonskapsler eller skript fra tredjeparter.
