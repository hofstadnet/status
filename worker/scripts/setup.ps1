<#
  Oppsett av GitHub for den felles statussiden (worker/ i hofstadnet/status). Kjøres én gang på PC-en (PowerShell 7 eller Windows PowerShell 5.1), og kan
  kjøres på nytt: det som alt finnes, hoppes over.

    gh auth login        # første gang, logg inn som eieren av repoet
    pwsh -File worker/scripts/setup.ps1        # eller: powershell -ExecutionPolicy Bypass -File worker\scripts\setup.ps1

  Det skriptet gjør:
    1. Lager miljøene tofu-plan, cloudflare og production, som bare main kan bruke. cloudflare krever din godkjenning,
       så ingen endring i Cloudflare skjer før du har sett planen.
    2. Kopierer konto, Access-team, Google-innloggingen og bøtta for state fra repovariablene i hofstadnet/wx, og spør
       setter STATUS_HOSTNAME til status.hofstad.net. Spør bare om det som ikke fantes i wx. DNS endres ikke: siden
       publiseres på workers.dev til byttet (STATUS_LIVE, se worker/README.md).
    3. Lager passfrasen til state (TOFU_STATE_PASSPHRASE) hvis den mangler, legger den i begge infra-miljøene og
       viser den én gang, så du kan lagre den i passordbehandleren. Konsollen tømmes etterpå.
    4. Lager ikke tokenene i Cloudflare: fornyeren (hofstadnet/token-rotator) lager dem fra tokens.json der, som er
       den eneste lista over rettighetene. Skriptet sier hvordan de lages for hånd.
    5. Spør om de andre hemmelighetene som mangler, én gang. Det du skriver, vises ikke og lagres ikke på PC-en.
    6. Setter TOFU_ENABLED til true og tilbyr å starte infra.
  Ingen verdier står i repoet. Med -Replace spør skriptet også om hemmeligheter som alt finnes.
#>
param(
  [string]$Repo = '',
  # Repoet de felles repovariablene kopieres fra
  [string]$SharedFrom = 'hofstadnet/wx',
  [switch]$Replace
)
# Continue, ikke Stop: i Windows PowerShell 5.1 blir feilmeldinger fra gh på stderr ellers en stoppende feil før
# skriptet rekker å lese svaret. Hvert kall sjekker $LASTEXITCODE, og throw stopper alltid.
$ErrorActionPreference = 'Continue'
# Det som sendes til gh, skal være UTF-8 uten BOM, uansett tegnsett i konsollen. Windows PowerShell 5.1 legger ellers
# en BOM foran det som går gjennom et rør når konsollen står i UTF-8, og GitHub avviser JSON-en.
$utf8 = New-Object System.Text.UTF8Encoding $false
$OutputEncoding = $utf8
[Console]::OutputEncoding = $utf8

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'Fant ikke gh. Installer GitHub CLI: winget install GitHub.cli' }
gh auth status *> $null
if ($LASTEXITCODE -ne 0) { throw 'Ikke logget inn i gh. Kjør: gh auth login' }

function Invoke-Gh([string]$Method, [string]$Path, $Body) {
  $ghArgs = @('api', '-X', $Method, $Path, '-H', 'Accept: application/vnd.github+json')
  if ($null -ne $Body) {
    # Via en midlertidig fil uten BOM, ikke gjennom røret
    $tmp = [IO.Path]::GetTempFileName()
    try {
      [IO.File]::WriteAllText($tmp, ($Body | ConvertTo-Json -Depth 5 -Compress), $utf8)
      $out = gh @ghArgs --input $tmp 2>&1
    } finally { Remove-Item -Force $tmp -ErrorAction SilentlyContinue }
  } else {
    $out = gh @ghArgs 2>&1
  }
  return @{ ok = ($LASTEXITCODE -eq 0); out = ($out -join "`n") }
}

# Repoet: det du står i, med mindre -Repo er gitt
if (-not $Repo) { $Repo = gh repo view --json nameWithOwner --jq '.nameWithOwner' 2>$null }
if (-not $Repo) { throw 'Fant ikke repoet. Kjør skriptet i mappen til repoet, eller gi -Repo eier/navn.' }
Write-Host "Repo: $Repo"

# Hvem du er, så du kan stå som godkjenner av cloudflare
$me = gh api user --jq '.id' 2>$null
if (-not $me) { throw 'Fikk ikke lest brukeren din fra GitHub.' }

# 1. Miljøene
$envs = [ordered]@{
  'tofu-plan'  = @{ reviewers = $false }
  'cloudflare' = @{ reviewers = $true }
  'production' = @{ reviewers = $false }
}
foreach ($name in $envs.Keys) {
  $body = @{ deployment_branch_policy = @{ protected_branches = $false; custom_branch_policies = $true } }
  if ($envs[$name].reviewers) { $body.reviewers = @(@{ type = 'User'; id = [int64]$me }) }
  $r = Invoke-Gh 'PUT' "repos/$Repo/environments/$name" $body
  if (-not $r.ok) {
    $private = (gh api "repos/$Repo" --jq '.private') -eq 'true'
    if ($private) {
      Write-Host ''
      Write-Host "Fikk ikke laget miljøet $name. Private repoer har ikke miljøer på GitHub Free."
      Write-Host 'Repoet er offentlig fra før.'
      $svar = Read-Host 'Gjøre repoet offentlig nå? (j/n)'
      if ($svar -match '^[jJyY]') {
        gh repo edit $Repo --visibility public --accept-visibility-change-consequences
        if ($LASTEXITCODE -ne 0) { throw 'Fikk ikke gjort repoet offentlig.' }
        $r = Invoke-Gh 'PUT' "repos/$Repo/environments/$name" $body
      }
    }
    if (-not $r.ok) { throw "Fikk ikke laget miljøet $name`: $($r.out)" }
  }
  # Bare main. Finnes regelen fra før, svarer GitHub med en feil som kan overses.
  $null = Invoke-Gh 'POST' "repos/$Repo/environments/$name/deployment-branch-policies" @{ name = 'main'; type = 'branch' }
  Write-Host "Miljøet $name er klart (bare main$(if ($envs[$name].reviewers) { ', krever din godkjenning' }))."
}

function Get-SecretNames([string]$EnvName) {
  # Feiler oppslaget, stopper skriptet: ellers ville det tro at hemmelighetene mangler og lage dem på nytt (for
  # eksempel en ny passfrase, som gjør state uleselig). Et miljø som er nytt og tomt, gir en tom liste uten feil.
  $names = gh secret list --repo $Repo --env $EnvName --json name --jq '.[].name' 2>$null
  if ($LASTEXITCODE -ne 0) { throw "Fikk ikke lest hemmelighetene i miljøet $EnvName. Sjekk at gh er innlogget med tilgang til repoet." }
  return @($names)
}
$existing = @{}
foreach ($name in $envs.Keys) { $existing[$name] = Get-SecretNames $name }

function Set-Secret([string]$Name, [string]$Value, [string[]]$EnvNames) {
  foreach ($e in $EnvNames) {
    # --body, ikke røret: et rør kan legge til BOM eller linjeskift, og da blir hemmeligheten feil uten feilmelding
    gh secret set $Name --repo $Repo --env $e --body $Value 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Fikk ikke lagret $Name i $e." }
  }
  Write-Host "  $Name lagret i $($EnvNames -join ', ')."
}

function Read-Secret([string]$Prompt) {
  $s = Read-Host -AsSecureString $Prompt
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

# 2. Repovariablene: oppsettet for nettstedet, som ikke står i repoet. Ikke hemmelige. Står de i github.json i
#    hofstadnet/operations, settes de også derfra.
# De fire felles verdiene er de samme som i wx og kopieres derfra når de finnes (shared = $true). Bare adressen er ny.
$vars = @(
  @{ name = 'CLOUDFLARE_ACCOUNT_ID'; shared = $true; help = 'Id-en til Cloudflare-kontoen (32 tegn, står i adressen i dashbordet)' },
  @{ name = 'STATUS_HOSTNAME'; value = 'status.hofstad.net'; help = 'Adressen siden skal ta over' },
  @{ name = 'ACCESS_TEAM_DOMAIN'; shared = $true; help = 'Access-teamet, <navn>.cloudflareaccess.com (samme som Flylogg)' },
  @{ name = 'GOOGLE_IDP_ID'; shared = $true; help = 'Id-en til Google-innloggingen i Access (Zero Trust → Settings → Authentication)' },
  @{ name = 'TOFU_STATE_BUCKET'; shared = $true; help = 'R2-bøtta der state ligger (samme som flights)' }
)
$have = @(gh variable list --repo $Repo --json name --jq '.[].name' 2>$null)
Write-Host ''
Write-Host 'Repovariablene:'
foreach ($v in $vars) {
  if (-not $Replace -and $have -contains $v.name) { Write-Host "  $($v.name) finnes, hopper over."; continue }
  $value = ''
  if ($v.shared) {
    # Repovariabler er ikke hemmelige, så de kan leses fra wx med den samme innloggingen i gh
    $fromWx = gh variable get $v.name --repo $SharedFrom 2>$null
    if ($LASTEXITCODE -eq 0 -and "$fromWx".Trim()) { $value = "$fromWx".Trim(); Write-Host "  $($v.name) kopiert fra $SharedFrom." }
  }
  if (-not $value -and $v.value) { $value = $v.value; Write-Host "  $($v.name) = $value." }
  if (-not $value) { $value = (Read-Host "  $($v.name): $($v.help)").Trim() }
  if (-not $value) { throw "$($v.name) kan ikke være tom." }
  gh variable set $v.name --repo $Repo --body $value | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Fikk ikke satt $($v.name)." }
}
function Get-Var([string]$Name) {
  $v = gh variable get $Name --repo $Repo 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $v) { throw "Fikk ikke lest repovariabelen $Name." }
  return "$v".Trim()
}
$accountId = Get-Var 'CLOUDFLARE_ACCOUNT_ID'
$hostname = Get-Var 'STATUS_HOSTNAME'
$bucket = Get-Var 'TOFU_STATE_BUCKET'

function Get-Sha256Hex([string]$Text) {
  $h = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))
  return -join ($h | ForEach-Object { $_.ToString('x2') })
}

# 3. Passfrasen til state, lages her og vises aldri
$pass = 'TOFU_STATE_PASSPHRASE'
$passEnvs = @('tofu-plan', 'cloudflare')
$passphrase = $null
if ($Replace -or ($passEnvs | Where-Object { $existing[$_] -notcontains $pass })) {
  if ($existing['tofu-plan'] -contains $pass -or $existing['cloudflare'] -contains $pass) {
    Write-Host "  $pass finnes i ett av miljøene. Skriv den samme, så begge har lik verdi."
    $passphrase = Read-Secret $pass
  } else {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $passphrase = [Convert]::ToBase64String($bytes)
    # Vises én gang i konsollen, ikke på utklippstavlen: utklippsloggen i Windows (Win+V) og synkroniseringen ville
    # ellers beholdt den. Konsollen tømmes etterpå.
    Write-Host "  Ny $pass er laget. Lagre den i passordbehandleren nå:"
    Write-Host ''
    Write-Host "    $passphrase"
    Write-Host ''
    Read-Host '  Trykk Enter når den er lagret (konsollen tømmes)' | Out-Null
    Clear-Host
  }
  if (-not $passphrase) { throw "$pass kan ikke være tom." }
  Set-Secret $pass $passphrase $passEnvs
}

# 4. Tokenene i Cloudflare lages ikke her. Fornyeren (hofstadnet/token-rotator) lager og fornyer dem fra tokens.json
#    der, som er den eneste lista over rettighetene. Mangler noen, lager fornyeren dem neste natt, eller de lages nå
#    for hånd fra samme liste med scripts/tokens.mjs der.
$repoName = $Repo.Split('/')[-1]
Write-Host ''
Write-Host 'Tokenene i Cloudflare lages av fornyeren fra tokens.json i hofstadnet/token-rotator, ikke her.'
Write-Host '  Mangler noen, lager fornyeren dem neste natt. Vil du ha dem nå, lag et oppstartstoken i Cloudflare'
Write-Host '  (Account API Tokens Edit og Zone Read, utløp 1 dag) og kjør:'
Write-Host "    cd D:\git\hofstadnet\token-rotator; git pull; npm.cmd ci; node scripts\tokens.mjs --repo $repoName --account $accountId"
$passphrase = $null

# 5. De andre hemmelighetene
$secrets = @(
  @{ name = 'OWNER_EMAIL'; envs = @('production'); help = 'E-postadressen din, samme som i flights og wx'; required = $true }
  @{ name = 'ROTATION_REPORT_KEY'; envs = @('production'); help = 'Nøkkelen fornyeren av tokenene signerer rapportene med (samme som REPORT_KEY i token-rotator). Tom: hopp over'; required = $false }
)
$existing['production'] = Get-SecretNames 'production'
Write-Host ''
Write-Host 'Hemmelighetene (det du skriver, vises ikke):'
foreach ($s in $secrets) {
  $missing = @($s.envs | Where-Object { $existing[$_] -notcontains $s.name })
  if (-not $Replace -and $missing.Count -eq 0) { Write-Host "  $($s.name) i $($s.envs -join ', ') finnes, hopper over."; continue }
  $targets = if ($Replace) { $s.envs } else { $missing }
  $value = Read-Secret "  $($s.name): $($s.help)"
  if (-not $value) {
    if ($s.required) { throw "$($s.name) kan ikke være tom." }
    Write-Host "  $($s.name) hoppet over."
    continue
  }
  Set-Secret $s.name $value $targets
  $value = $null
}

gh variable set TOFU_ENABLED --repo $Repo --body true | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Fikk ikke satt TOFU_ENABLED.' }
Write-Host ''
Write-Host 'TOFU_ENABLED er satt.'
$svar = Read-Host 'Starte infra nå? (j/n)'
if ($svar -match '^[jJyY]') {
  gh workflow run worker-infra.yml --repo $Repo --ref main
  if ($LASTEXITCODE -ne 0) { throw 'Fikk ikke startet infra.yml.' }
  Write-Host 'Infra er startet.'
} else {
  Write-Host "Start den senere med: gh workflow run worker-infra.yml --repo $Repo --ref main"
}
Write-Host "Godkjenn apply på https://github.com/$Repo/actions/workflows/worker-infra.yml bare hvis planen viser"
Write-Host 'at den bare legger til (0 to change, 0 to destroy). Første gang: 3 to add. Etter apply publiseres siden av seg selv.'
