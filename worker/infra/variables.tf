variable "account_id" {
  description = "Cloudflare-kontoen. Fra repovariabelen CLOUDFLARE_ACCOUNT_ID."
  type        = string
}

variable "hostname" {
  description = "Adressen den nye statussiden svarer på. Fra repovariabelen STATUS_HOSTNAME."
  type        = string
}

variable "d1_location" {
  description = "Hvor D1-databasen lagres (weur = Vest-Europa)."
  type        = string
}

variable "session_duration" {
  description = "Hvor lenge en innlogging i Access varer."
  type        = string
}

variable "google_idp_id" {
  description = "Google-innloggingen i Access, som deles med Flylogg og wx. Fra repovariabelen GOOGLE_IDP_ID."
  type        = string
}

variable "state_passphrase" {
  description = "Passfrasen som krypterer state og planer. Fra GitHub-miljøet."
  type        = string
  sensitive   = true
}
