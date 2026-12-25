# Cloudflare-ressursene til den felles statussiden. Workeren og domenet publiseres av jobben deploy i worker.yml.

# Rapportene fra wx og flights og sammendraget fra Upptime (src/store.js). Kan lages på nytt uten tap av betydning:
# rapportene kommer igjen innen 5 minutter, og oppetiden fra Upptime ligger i repoet.
resource "cloudflare_d1_database" "status" {
  account_id            = var.account_id
  name                  = "hofstadnet-status"
  primary_location_hint = var.d1_location
  read_replication = {
    mode = "disabled"
  }
}

# Samme Google-innlogging som Flylogg og wx. Identitetsleverandøren eies av infra/ i flights; her brukes bare id-en.
resource "cloudflare_zero_trust_access_policy" "login" {
  account_id       = var.account_id
  name             = "status: innlogging med Google"
  decision         = "allow"
  session_duration = var.session_duration
  include = [{
    login_method = { id = var.google_idp_id }
  }]
}

# Access står bare foran /api/, der den avanserte delen kommer fra. Oversikten, /status.json og de statiske filene er
# åpne og har bare det som alt er åpent i Upptime. Workeren sjekker JWT-en fra Access på hver forespørsel og slipper
# bare inn eieren (src/access.js).
resource "cloudflare_zero_trust_access_application" "site" {
  account_id                 = var.account_id
  name                       = "status"
  type                       = "self_hosted"
  domain                     = "${var.hostname}/api"
  destinations               = [{ type = "public", uri = "${var.hostname}/api" }]
  allowed_idps               = [var.google_idp_id]
  auto_redirect_to_identity  = true
  app_launcher_visible       = false
  session_duration           = var.session_duration
  http_only_cookie_attribute = true
  same_site_cookie_attribute = "lax"
  enable_binding_cookie      = false
  policies = [{
    id         = cloudflare_zero_trust_access_policy.login.id
    precedence = 1
  }]
}
