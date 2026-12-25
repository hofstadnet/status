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
(bare `main`), passfrasen, repovariablene og tokenene fra [tokens.json](tokens.json), og spør om hemmelighetene. Det kan
kjøres på nytt. Miljøet `status` til Upptime røres ikke.

```
gh auth login
pwsh -File worker/scripts/setup.ps1
```

Oppstartstokenet `status-bootstrap` lager du selv (Manage Account → Account API Tokens → Create Token → Custom token,
utløp 1 dag): *Account API Tokens: Edit* for kontoen og *Zone: Read*. Det lagres ikke.

| Token | Hemmelighet | Miljø |
| --- | --- | --- |
| `status-tofu-read` | `CLOUDFLARE_API_TOKEN_READ` | tofu-plan, production |
| `status-tofu` | `CLOUDFLARE_API_TOKEN` | cloudflare |
| `status-tofu-state-read` | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | tofu-plan |
| `status-tofu-state` | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | cloudflare |
| `status-deploy` | `CLOUDFLARE_DEPLOY_TOKEN` | production |

Andre hemmeligheter: `TOFU_STATE_PASSPHRASE` (lages av skriptet, lagre den i passordbehandleren), `OWNER_EMAIL` og
valgfritt `ALLOWED_USERS` i `production`. Repovariabler: `CLOUDFLARE_ACCOUNT_ID`, `STATUS_HOSTNAME`,
`ACCESS_TEAM_DOMAIN`, `GOOGLE_IDP_ID`, `TOFU_STATE_BUCKET` og `TOFU_ENABLED`. Står miljøer og variabler i
`github.json` i hofstadnet/operations, legges de inn der også.
