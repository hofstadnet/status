# Infrastruktur (OpenTofu)

Cloudflare-ressursene til den felles statussiden som kode: D1-databasen `hofstadnet-status` og Access-appen foran
`/api/` (oversikten er åpen). Workeren og domenet publiseres av [worker.yml](../../.github/workflows/worker.yml).

Samme oppsett som wx og flights: OpenTofu, provideren låst i `versions.tf`, state kryptert i R2-bøtta fra
`TOFU_STATE_BUCKET` under nøkkelen `status/terraform.tfstate`, og Google-innloggingen fra infra/ i flights (bare id-en).

## Flyt

[worker-infra.yml](../../.github/workflows/worker-infra.yml): `check` på alle endringer, `plan` på `main`, `apply`
etter godkjenning i miljøet `cloudflare`, og `drift` hver mandag. `plan` og `apply` kjører bare når repovariabelen
`TOFU_ENABLED` er `true`. Etter apply starter publiseringen.

## Utenfor koden (gjøres én gang)

Kjør oppsettskriptet på PC-en, i mappen til repoet. Det lager miljøene `tofu-plan`, `cloudflare` og `production`
(bare `main`), passfrasen (vises én gang i konsollen) og repovariablene, og spør om hemmelighetene. Det kan
kjøres på nytt. Tokenene lager det ikke (se under). Miljøet `status` til Upptime røres ikke.

```
gh auth login
powershell -ExecutionPolicy Bypass -File worker\scripts\setup.ps1
```

Tokenene og rettighetene står bare i tokens.json i [hofstadnet/token-rotator](https://github.com/hofstadnet/token-rotator/blob/main/tokens.json), som er den eneste lista. Fornyeren lager dem som mangler, neste natt.
Skal de lages med en gang (første oppsett, eller når fornyeren står), kjøres `scripts/tokens.mjs` der med et
oppstartstoken (*Account API Tokens: Edit* og *Zone: Read*, utløp 1 dag), se `docs/drift.md` i token-rotator.

| Token | Hemmelighet | Miljø |
| --- | --- | --- |
| `status-tofu-read` | `CLOUDFLARE_API_TOKEN_READ` | tofu-plan, production |
| `status-tofu` | `CLOUDFLARE_API_TOKEN` | cloudflare |
| `status-tofu-state-read` | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | tofu-plan |
| `status-tofu-state` | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | cloudflare |
| `status-deploy` | `CLOUDFLARE_DEPLOY_TOKEN` | production |

`status-deploy` har
*Individual Workers Editor* bare for Workeren `hofstadnet-status`, og `status-tofu` har bare D1 Read. Publiseringen oppdaterer ikke adressen (custom domain), som er
satt opp fra før: ny eller endret adresse gjøres med `npx wrangler deploy` fra PC-en med et token som har Workers
Scripts Write for kontoen og Workers Routes Write for sonen, og som slettes etterpå.

Tokenene for OpenTofu har Access-appene og -policyene og D1, men ikke innloggingen (IdP). Den deles med de andre
sidene, og dette repoet peker bare på den med `GOOGLE_IDP_ID`.

Andre hemmeligheter: `TOFU_STATE_PASSPHRASE` (lages av skriptet, lagre den i passordbehandleren) og `OWNER_EMAIL` i
`production`. Bare eieren slipper inn i Avansert; skal andre inn senere, styres det fra tilgangslisten i Flylogg, som i
wx. Repovariabler: `CLOUDFLARE_ACCOUNT_ID`, `ACCESS_TEAM_DOMAIN`, `GOOGLE_IDP_ID` og `TOFU_STATE_BUCKET` kopieres fra
hofstadnet/wx (`-SharedFrom`), og skriptet setter `STATUS_HOSTNAME=status.hofstad.net` og `TOFU_ENABLED`.
`STATUS_LIVE=false` gir bare workers.dev, uten domene (../README.md). Står miljøer og variabler i
`github.json` i hofstadnet/operations, legges de inn der også.
