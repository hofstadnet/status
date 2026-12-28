// Reserve laget av scripts/arkitektur.mjs fra koden i repoene. Ikke endre for hånd: kjør skriptet på nytt.
export default {
 "version": 1,
 "workers": [
  {
   "name": "hofstadnet-app",
   "repo": "app",
   "dir": ".",
   "domains": [],
   "assets": true,
   "crons": [],
   "d1": [],
   "r2": [],
   "kv": [],
   "services": [
    {
     "binding": "FLIGHTS",
     "service": "flights",
     "entrypoint": null
    },
    {
     "binding": "WX",
     "service": "wx",
     "entrypoint": null
    },
    {
     "binding": "STATUS",
     "service": "hofstadnet-status",
     "entrypoint": null
    }
   ],
   "email": false,
   "ratelimits": [],
   "http": [],
   "entrypoints": [],
   "tables": {}
  },
  {
   "name": "hofstadnet-web",
   "repo": "hofstadnet-web",
   "dir": ".",
   "domains": [
    "hofstad.net",
    "www.hofstad.net"
   ],
   "assets": true,
   "crons": [
    "*/5 * * * *"
   ],
   "d1": [],
   "r2": [],
   "kv": [],
   "services": [],
   "email": false,
   "ratelimits": [],
   "http": [],
   "entrypoints": [],
   "tables": {}
  },
  {
   "name": "flights",
   "repo": "flights",
   "dir": ".",
   "domains": [
    "flights.hofstad.net"
   ],
   "assets": true,
   "crons": [
    "17 */6 * * *",
    "47 * * * *",
    "* * * * *"
   ],
   "d1": [
    {
     "binding": "DB",
     "name": "flights"
    },
    {
     "binding": "EXT_DB",
     "name": "flights-ext"
    }
   ],
   "r2": [
    {
     "binding": "TRACKS",
     "name": "flights-tracks"
    },
    {
     "binding": "BACKUP",
     "name": "flights-backup"
    }
   ],
   "kv": [],
   "services": [
    {
     "binding": "ACCOUNT",
     "service": "hofstadnet-account",
     "entrypoint": "AccountApi"
    },
    {
     "binding": "WX",
     "service": "wx",
     "entrypoint": "WxApi"
    },
    {
     "binding": "STATUS",
     "service": "hofstadnet-status",
     "entrypoint": "StatusIngest"
    },
    {
     "binding": "AIRSPACE",
     "service": "hofstadnet-airspace",
     "entrypoint": "AirspaceApi"
    }
   ],
   "email": false,
   "ratelimits": [
    "API_LIMIT"
   ],
   "http": [],
   "entrypoints": [
    "FlightsAccess"
   ],
   "tables": {
    "access_invites": {
     "cols": [
      "email_hash",
      "name",
      "club",
      "hint",
      "created_at"
     ],
     "db": "flights"
    },
    "api_tokens": {
     "cols": [
      "id",
      "user_id",
      "name",
      "hash",
      "hint",
      "scope",
      "created_at",
      "expires_at",
      "last_used"
     ],
     "db": "flights"
    },
    "app_kv": {
     "cols": [
      "key",
      "value"
     ],
     "db": "flights"
    },
    "audit": {
     "cols": [
      "id",
      "at",
      "user_id",
      "action",
      "target"
     ],
     "db": "flights"
    },
    "avatars": {
     "cols": [
      "user_id",
      "updated_at"
     ],
     "db": "flights"
    },
    "club_requests": {
     "cols": [
      "user_id",
      "club_id",
      "created_at"
     ],
     "db": "flights"
    },
    "clubs": {
     "cols": [
      "id",
      "name",
      "short",
      "logo",
      "updated_at"
     ],
     "db": "flights"
    },
    "comp_sources": {
     "cols": [
      "source",
      "last_try",
      "last_ok",
      "first_ok",
      "count",
      "empty_runs"
     ],
     "db": "flights"
    },
    "competitions": {
     "cols": [
      "id",
      "source",
      "name",
      "start",
      "end",
      "place",
      "country",
      "country_name",
      "lat",
      "lon",
      "category",
      "kind",
      "url",
      "pilots",
      "first_seen",
      "initial",
      "seen_at"
     ],
     "db": "flights"
    },
    "ext_blocked": {
     "cols": [
      "owner",
      "id"
     ],
     "db": "flights-ext"
    },
    "ext_clubs": {
     "cols": [
      "owner",
      "id",
      "country_id",
      "name",
      "members",
      "harvest",
      "last_run",
      "updated_at"
     ],
     "db": "flights-ext"
    },
    "ext_flights": {
     "cols": [
      "id",
      "owner",
      "pilot_id",
      "date",
      "time",
      "data",
      "has_track",
      "track_saved",
      "updated_at"
     ],
     "db": "flights-ext"
    },
    "ext_pilot_clubs": {
     "cols": [
      "owner",
      "pilot_id",
      "club_id",
      "seen"
     ],
     "db": "flights-ext"
    },
    "ext_pilot_sites": {
     "cols": [
      "owner",
      "pilot_id",
      "start_id",
      "country_id",
      "name",
      "n",
      "starts",
      "sec",
      "last"
     ],
     "db": "flights-ext"
    },
    "ext_pilots": {
     "cols": [
      "id",
      "owner",
      "source",
      "ext_id",
      "name",
      "club",
      "hidden",
      "linked_user",
      "first_seen",
      "updated_at"
     ],
     "db": "flights-ext"
    },
    "ext_start_scans": {
     "cols": [
      "owner",
      "start_id",
      "date",
      "scanned_at"
     ],
     "db": "flights-ext"
    },
    "ext_sync": {
     "cols": [
      "owner",
      "club_id",
      "country_id",
      "self_id",
      "club_name",
      "last_run",
      "updated_at"
     ],
     "db": "flights-ext"
    },
    "ext_track_stats": {
     "cols": [
      "owner",
      "id",
      "v",
      "data",
      "at"
     ],
     "db": "flights-ext"
    },
    "fl_nocoord": {
     "cols": [
      "start_id",
      "country_id",
      "name",
      "checked_at"
     ],
     "db": "flights"
    },
    "fl_sites": {
     "cols": [
      "key",
      "start_id",
      "country_id",
      "name",
      "lat",
      "lon",
      "ele",
      "descr",
      "updated_at"
     ],
     "db": "flights"
    },
    "fl_suggestions": {
     "cols": [
      "key",
      "kind",
      "updated_by",
      "start_id",
      "country_id",
      "data",
      "updated_at"
     ],
     "db": "flights"
    },
    "flights": {
     "cols": [
      "id",
      "owner",
      "date",
      "visibility",
      "data",
      "updated_at"
     ],
     "db": "flights"
    },
    "konto_token_calls": {
     "cols": [
      "id",
      "day",
      "calls"
     ],
     "db": "flights"
    },
    "kv": {
     "cols": [
      "user_id",
      "key",
      "value"
     ],
     "db": "flights"
    },
    "links": {
     "cols": [
      "user_id",
      "provider",
      "token",
      "refresh",
      "expires_at",
      "scope",
      "remote_name",
      "created_at"
     ],
     "db": "flights"
    },
    "metrics_api": {
     "cols": [
      "day",
      "area",
      "n",
      "errors",
      "slow",
      "ms",
      "max_ms",
      "last_error"
     ],
     "db": "flights"
    },
    "metrics_daily": {
     "cols": [
      "day",
      "data",
      "at"
     ],
     "db": "flights"
    },
    "migrations": {
     "cols": [
      "id",
      "at",
      "ms"
     ],
     "db": "flights"
    },
    "oauth_states": {
     "cols": [
      "state",
      "user_id",
      "verifier",
      "redirect_uri",
      "expires_at"
     ],
     "db": "flights"
    },
    "place_starts": {
     "cols": [
      "start_id",
      "place_id",
      "label",
      "cat",
      "updated_at"
     ],
     "db": "flights"
    },
    "places": {
     "cols": [
      "id",
      "name",
      "club",
      "aliases",
      "lat",
      "lon",
      "country",
      "region",
      "county",
      "municipality",
      "locality",
      "geo_at",
      "geo_try",
      "updated_at",
      "updated_by"
     ],
     "db": "flights"
    },
    "raw_scrub": {
     "cols": [
      "owner",
      "uid"
     ],
     "db": "flights"
    },
    "raw_scrub_pos": {
     "cols": [
      "owner",
      "after",
      "gen"
     ],
     "db": "flights"
    },
    "sessions": {
     "cols": [
      "token_hash",
      "user_id",
      "expires_at"
     ],
     "db": "flights"
    },
    "site_texts": {
     "cols": [
      "site",
      "url",
      "data",
      "ok_at",
      "tried_at",
      "errors",
      "error"
     ],
     "db": "flights"
    },
    "user_emails": {
     "cols": [
      "email_hash",
      "user_id",
      "created_at"
     ],
     "db": "flights"
    },
    "users": {
     "cols": [
      "id",
      "name",
      "full_name",
      "club",
      "provider",
      "created_at"
     ],
     "db": "flights"
    },
    "wx_days": {
     "cols": [
      "cell",
      "date",
      "data",
      "at"
     ],
     "db": "flights"
    },
    "wx_fc": {
     "cols": [
      "cell",
      "date",
      "lead",
      "data",
      "at"
     ],
     "db": "flights"
    },
    "wx_need": {
     "cols": [
      "cell",
      "date",
      "prio",
      "tries"
     ],
     "db": "flights"
    }
   }
  },
  {
   "name": "wx",
   "repo": "wx",
   "dir": ".",
   "domains": [],
   "assets": true,
   "crons": [
    "* * * * *"
   ],
   "d1": [
    {
     "binding": "WX_DB",
     "name": "wx"
    }
   ],
   "r2": [
    {
     "binding": "RAW",
     "name": "wx-raw"
    },
    {
     "binding": "BACKUP",
     "name": "wx-backup"
    }
   ],
   "kv": [],
   "services": [
    {
     "binding": "ACCOUNT",
     "service": "hofstadnet-account",
     "entrypoint": "AccountApi"
    },
    {
     "binding": "FLIGHTS",
     "service": "flights",
     "entrypoint": "FlightsAccess"
    },
    {
     "binding": "FC",
     "service": "wx-fc",
     "entrypoint": "FcApi"
    },
    {
     "binding": "STATUS",
     "service": "hofstadnet-status",
     "entrypoint": "StatusIngest"
    },
    {
     "binding": "AIRSPACE",
     "service": "hofstadnet-airspace",
     "entrypoint": "AirspaceApi"
    }
   ],
   "email": true,
   "ratelimits": [
    "API_LIMIT",
    "IP_LIMIT"
   ],
   "http": [],
   "entrypoints": [
    "WxApi"
   ],
   "tables": {
    "app_kv": {
     "cols": [
      "k",
      "v"
     ],
     "db": "wx"
    },
    "areas": {
     "cols": [
      "id",
      "name",
      "lat",
      "lon",
      "km",
      "enabled",
      "last_at",
      "last_error"
     ],
     "db": "wx"
    },
    "auth_keys": {
     "cols": [
      "name",
      "host",
      "mode",
      "param",
      "param2",
      "extra"
     ],
     "db": "wx"
    },
    "backfill": {
     "cols": [
      "station",
      "start",
      "stop",
      "next",
      "done",
      "tries"
     ],
     "db": "wx"
    },
    "cameras": {
     "cols": [
      "id",
      "station",
      "place",
      "name",
      "mode",
      "page_url",
      "image_url",
      "credit",
      "credit_url",
      "refresh_s",
      "enabled",
      "sort"
     ],
     "db": "wx"
    },
    "feeds": {
     "cols": [
      "id",
      "station",
      "format",
      "url",
      "enabled",
      "min_s",
      "max_s",
      "period_s",
      "next_at",
      "last_obs",
      "misses",
      "fails",
      "etag",
      "last_modified",
      "last_at",
      "last_status",
      "keep_raw"
     ],
     "db": "wx"
    },
    "konto_token_calls": {
     "cols": [
      "id",
      "day",
      "calls"
     ],
     "db": "wx"
    },
    "metrics_api": {
     "cols": [
      "day",
      "area",
      "n",
      "errors",
      "slow",
      "ms",
      "max_ms",
      "last_error"
     ],
     "db": "wx"
    },
    "metrics_daily": {
     "cols": [
      "day",
      "data",
      "at"
     ],
     "db": "wx"
    },
    "metrics_feed": {
     "cols": [
      "day",
      "format",
      "n",
      "new",
      "same",
      "errors",
      "rows"
     ],
     "db": "wx"
    },
    "metrics_fresh": {
     "cols": [
      "day",
      "format",
      "samples",
      "total",
      "fresh"
     ],
     "db": "wx"
    },
    "model_days": {
     "cols": [
      "cell",
      "date",
      "data",
      "at"
     ],
     "db": "wx"
    },
    "model_need": {
     "cols": [
      "cell",
      "date",
      "prio",
      "tries",
      "at"
     ],
     "db": "wx"
    },
    "obs": {
     "cols": [
      "station",
      "time",
      "wind_ms",
      "gust_ms",
      "dir_deg",
      "temp_c",
      "dewpoint_c",
      "rh_pct",
      "pressure_hpa",
      "cloudbase_m",
      "flags"
     ],
     "db": "wx"
    },
    "obs_hour": {
     "cols": [
      "station",
      "hour",
      "wind_ms",
      "gust_ms",
      "wind_min_ms",
      "dir_deg",
      "temp_c",
      "dewpoint_c",
      "rh_pct",
      "pressure_hpa",
      "precip_mm",
      "snow_cm",
      "radiation_wm2",
      "n",
      "flags",
      "src"
     ],
     "db": "wx"
    },
    "places": {
     "cols": [
      "id",
      "cc",
      "name",
      "lat",
      "lon",
      "pop"
     ],
     "db": "wx"
    },
    "sources": {
     "cols": [
      "id",
      "label",
      "tag",
      "grp",
      "grp_label",
      "local",
      "credit",
      "credit_url",
      "config",
      "sort"
     ],
     "db": "wx"
    },
    "stations": {
     "cols": [
      "id",
      "name",
      "lat",
      "lon",
      "masl",
      "tz",
      "credit",
      "kind"
     ],
     "db": "wx"
    },
    "vision_obs": {
     "cols": [
      "camera",
      "at",
      "reason",
      "model",
      "data",
      "tokens",
      "checked"
     ],
     "db": "wx"
    },
    "vision_usage": {
     "cols": [
      "month",
      "reserved",
      "done",
      "failed",
      "tokens"
     ],
     "db": "wx"
    }
   }
  },
  {
   "name": "wx-fc",
   "repo": "wx",
   "dir": "fc",
   "domains": [],
   "assets": false,
   "crons": [
    "23 * * * *",
    "*/10 * * * *"
   ],
   "d1": [
    {
     "binding": "FC_DB",
     "name": "wx-fc"
    }
   ],
   "r2": [
    {
     "binding": "GRID",
     "name": "wx-raw"
    }
   ],
   "kv": [],
   "services": [
    {
     "binding": "WX",
     "service": "wx",
     "entrypoint": "WxApi"
    }
   ],
   "email": false,
   "ratelimits": [],
   "http": [],
   "entrypoints": [
    "FcApi"
   ],
   "tables": {
    "fc_ahead": {
     "cols": [
      "point",
      "at",
      "data"
     ],
     "db": "wx-fc"
    },
    "fc_day": {
     "cols": [
      "point",
      "model",
      "date",
      "lead_d",
      "data",
      "at",
      "verified"
     ],
     "db": "wx-fc"
    },
    "fc_klaff_days": {
     "cols": [
      "site",
      "date",
      "pilots",
      "km",
      "top_m"
     ],
     "db": "wx-fc"
    },
    "fc_klaff_log": {
     "cols": [
      "site",
      "date",
      "lead",
      "score",
      "at"
     ],
     "db": "wx-fc"
    },
    "fc_klaff_sites": {
     "cols": [
      "id",
      "name",
      "lat",
      "lon",
      "takeoff_m",
      "j",
      "i",
      "z0",
      "active",
      "updated_at"
     ],
     "db": "wx-fc"
    },
    "fc_klaff_wx": {
     "cols": [
      "site",
      "date",
      "lead",
      "run",
      "data",
      "at"
     ],
     "db": "wx-fc"
    },
    "fc_kv": {
     "cols": [
      "k",
      "v"
     ],
     "db": "wx-fc"
    },
    "fc_points": {
     "cols": [
      "id",
      "lat",
      "lon",
      "elevation_m",
      "kind",
      "active",
      "done_to",
      "back_to",
      "fails",
      "added_at"
     ],
     "db": "wx-fc"
    },
    "fc_sounding": {
     "cols": [
      "point",
      "model",
      "kind",
      "at",
      "data"
     ],
     "db": "wx-fc"
    },
    "fc_thermal": {
     "cols": [
      "point",
      "model",
      "valid",
      "lead_d",
      "at",
      "top_m",
      "base_m",
      "ceiling_m",
      "cu",
      "wstar_ms",
      "lapse_c_km",
      "bl_m",
      "wind_ms",
      "dir_deg",
      "cape_jkg",
      "temp_c",
      "dewpoint_c",
      "checked",
      "obs_base_m",
      "obs_lapse"
     ],
     "db": "wx-fc"
    },
    "fc_verify": {
     "cols": [
      "point",
      "model",
      "lead_d",
      "var",
      "month",
      "n",
      "se",
      "sae",
      "sse",
      "hit"
     ],
     "db": "wx-fc"
    }
   }
  },
  {
   "name": "hofstadnet-status",
   "repo": "status",
   "dir": "worker",
   "domains": [],
   "assets": true,
   "crons": [
    "*/5 * * * *"
   ],
   "d1": [
    {
     "binding": "STATUS_DB",
     "name": "hofstadnet-status"
    }
   ],
   "r2": [],
   "kv": [],
   "services": [
    {
     "binding": "ACCOUNT",
     "service": "hofstadnet-account",
     "entrypoint": "AccountApi"
    }
   ],
   "email": true,
   "ratelimits": [
    "API_LIMIT",
    "IP_LIMIT"
   ],
   "http": [],
   "entrypoints": [
    "StatusIngest"
   ],
   "tables": {
    "app_kv": {
     "cols": [
      "key",
      "value",
      "at"
     ],
     "db": "hofstadnet-status"
    },
    "expiry": {
     "cols": [
      "id",
      "name",
      "used_by",
      "renew",
      "expires",
      "notify_days",
      "note",
      "updated",
      "notified"
     ],
     "db": "hofstadnet-status"
    },
    "konto_token_calls": {
     "cols": [
      "id",
      "day",
      "calls"
     ],
     "db": "hofstadnet-status"
    },
    "probe_day": {
     "cols": [
      "slug",
      "t",
      "n",
      "ok",
      "ms_sum",
      "ms_n"
     ],
     "db": "hofstadnet-status"
    },
    "probe_hour": {
     "cols": [
      "slug",
      "t",
      "n",
      "ok",
      "ms_sum",
      "ms_n"
     ],
     "db": "hofstadnet-status"
    },
    "report_log": {
     "cols": [
      "service",
      "received",
      "state"
     ],
     "db": "hofstadnet-status"
    },
    "reports": {
     "cols": [
      "service",
      "received",
      "state",
      "body"
     ],
     "db": "hofstadnet-status"
    }
   }
  },
  {
   "name": "hofstadnet-account",
   "repo": "account",
   "dir": ".",
   "domains": [],
   "assets": true,
   "crons": [
    "17 * * * *"
   ],
   "d1": [
    {
     "binding": "ACCOUNT_DB",
     "name": "hofstadnet-account"
    }
   ],
   "r2": [
    {
     "binding": "BACKUP",
     "name": "account-backup"
    }
   ],
   "kv": [],
   "services": [
    {
     "binding": "STATUS",
     "service": "hofstadnet-status",
     "entrypoint": "StatusIngest"
    }
   ],
   "email": false,
   "ratelimits": [],
   "http": [],
   "entrypoints": [
    "AccountApi"
   ],
   "tables": {
    "app_kv": {
     "cols": [
      "k",
      "v"
     ],
     "db": "hofstadnet-account"
    },
    "grants": {
     "cols": [
      "person_id",
      "rkey",
      "allow",
      "created_at"
     ],
     "db": "hofstadnet-account"
    },
    "levels": {
     "cols": [
      "id",
      "name",
      "sort",
      "rights"
     ],
     "db": "hofstadnet-account"
    },
    "log": {
     "cols": [
      "at",
      "actor",
      "action",
      "target",
      "detail"
     ],
     "db": "hofstadnet-account"
    },
    "people": {
     "cols": [
      "id",
      "email_hash",
      "hint",
      "name",
      "level",
      "sites",
      "created_at",
      "last_seen",
      "origin"
     ],
     "db": "hofstadnet-account"
    },
    "prefs": {
     "cols": [
      "person_id",
      "site",
      "k",
      "v",
      "updated_at"
     ],
     "db": "hofstadnet-account"
    },
    "tokens": {
     "cols": [
      "id",
      "hash",
      "person_id",
      "name",
      "sites",
      "write",
      "created_at",
      "expires_at",
      "last_used",
      "origin"
     ],
     "db": "hofstadnet-account"
    }
   }
  },
  {
   "name": "hofstadnet-airspace",
   "repo": "airspace",
   "dir": ".",
   "domains": [],
   "assets": false,
   "crons": [
    "40 * * * *",
    "*/5 * * * *"
   ],
   "d1": [
    {
     "binding": "AIRSPACE_DB",
     "name": "hofstadnet-airspace"
    }
   ],
   "r2": [],
   "kv": [],
   "services": [
    {
     "binding": "STATUS",
     "service": "hofstadnet-status",
     "entrypoint": "StatusIngest"
    }
   ],
   "email": false,
   "ratelimits": [],
   "http": [],
   "entrypoints": [
    "AirspaceApi"
   ],
   "tables": {
    "app_kv": {
     "cols": [
      "k",
      "v",
      "at"
     ],
     "db": "hofstadnet-airspace"
    },
    "notams": {
     "cols": [
      "gen",
      "id",
      "fir",
      "loc",
      "starts",
      "ends",
      "x0",
      "y0",
      "x1",
      "y1",
      "data"
     ],
     "db": "hofstadnet-airspace"
    },
    "zones": {
     "cols": [
      "country",
      "gen",
      "id",
      "x0",
      "y0",
      "x1",
      "y1",
      "lo",
      "data"
     ],
     "db": "hofstadnet-airspace"
    }
   }
  },
  {
   "name": "hofstadnet-token-rotator",
   "repo": "token-rotator",
   "dir": ".",
   "domains": [],
   "assets": false,
   "crons": [
    "17 3 * * *"
   ],
   "d1": [],
   "r2": [],
   "kv": [
    {
     "binding": "STATE"
    }
   ],
   "services": [],
   "email": false,
   "ratelimits": [],
   "http": [
    {
     "var": "STATUS_URL",
     "to": "status.hofstad.net/ingest/rotation"
    }
   ],
   "entrypoints": [],
   "tables": {}
  }
 ],
 "workflows": [
  {
   "repo": "operations",
   "file": "audit.yml",
   "name": "Revisjon",
   "crons": [
    "53 6 * * 1"
   ]
  },
  {
   "repo": "operations",
   "file": "certificate-check.yml",
   "name": "Sertifikatsjekk",
   "crons": [
    "23 5 * * *"
   ]
  },
  {
   "repo": "operations",
   "file": "code-scanning.yml",
   "name": "Kodeskanning",
   "crons": [
    "17 4 * * 1"
   ]
  },
  {
   "repo": "operations",
   "file": "crosscheck.yml",
   "name": "Samspill",
   "crons": [
    "41 * * * *"
   ]
  },
  {
   "repo": "operations",
   "file": "offsite.yml",
   "name": "Kopi utenfor Cloudflare",
   "crons": [
    "17 4 * * *"
   ]
  },
  {
   "repo": "operations",
   "file": "scorecard.yml",
   "name": "Scorecard",
   "crons": [
    "23 4 * * 1"
   ]
  }
 ],
 "offsite": [
  {
   "name": "flights",
   "bucket": "flights-backup"
  },
  {
   "name": "wx",
   "bucket": "wx-backup"
  },
  {
   "name": "account",
   "bucket": "account-backup"
  }
 ]
};
