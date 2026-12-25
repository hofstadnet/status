# AGENTS.md

Instruksjoner for kodeagenter og andre som jobber i repoet. Beskrivelsen av prosjektet står i [README.md](README.md).

## Prosjektet

Statussiden status.hofstad.net, laget med Upptime. GitHub Actions sjekker adressene, lagrer resultatene i repoet og
publiserer siden til GitHub Pages fra branchen `gh-pages`.

## Kommandoer

Upptime har ikke noe lokalt bygg. Adressene som sjekkes, står i `.upptimerc.yml`, og samme liste i `worker/src/probe.js`
(testen i `worker/tests/unit/probe.test.mjs` stopper avvik).

Den nye statussiden i `worker/` (Cloudflare Worker, se [worker/README.md](worker/README.md)):

| Kommando | Når |
|---|---|
| `cd worker && npm ci` | Etter kloning og etter endringer i `worker/package-lock.json` |
| `cd worker && npm run test:unit` | Etter endringer i `worker/src/` |
| `cd worker && npm run dev` | Lokalt på http://localhost:4343/ |

## Regler

- Følg de felles retningslinjene i https://github.com/hofstadnet/guidelines.
- Alle endringer går via pull request med grønne sjekker. Ikke push til `main`.
- Oppdater dokumentasjonen i samme pull request som endringen.
- `worker/`: personvernet står i avsnittet Status på den felles personvernsiden (https://hofstad.net/personvern/#status,
  `src/i18n/nb.ts` og `src/i18n/en.ts` i hofstadnet-web). Endres det som lagres, eller tjenestene siden bruker, lages en
  pull request der samtidig.
- Ingen hemmeligheter, tokens eller private opplysninger i repoet. Repoet er offentlig.
- Mappene `history/`, `api/` og `graphs/` skrives av Upptime og endres ikke for hånd. Upptime formaterer også
  `README.md` med Prettier, så tabellene der skrives i Prettier-format.
- Arbeidsflytene er skrevet om fra Upptimes mal. De hentes ikke på nytt fra Upptime, og nye versjoner tas inn med en
  pull request.
- Actions er låst til full commit-SHA med versjonen som kommentar.
- `worker/`: den avanserte delen (jobber, kilder, feil, kopier) kommer bare fra API-et bak innloggingen og står aldri
  i repoet eller i `/status.json`. Rapportene fra sidene følger kontrakten i `worker/src/contract.js`.
- `worker/`: endringer i Cloudflare gjøres i `worker/infra/` eller `worker/wrangler.jsonc`, aldri i dashbordet.
  Toppfeltet og stilene er kopiert fra wx og holdes like. Ingen innebygd kode eller style-attributter
  (`worker/public/_headers`), og ingen HTML fra tekst.
