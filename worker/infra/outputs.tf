# Ingen av verdiene er hemmelige. Publiseringen (worker.yml) henter dem selv.
output "d1_database_id" {
  value = cloudflare_d1_database.status.id
}

output "access_aud" {
  value = cloudflare_zero_trust_access_application.site.aud
}
