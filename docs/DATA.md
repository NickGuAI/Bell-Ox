# Data policy

This page records the server monitoring policy implemented at this commit.
The CLI data-policy changes are still pending; this is not yet a guarantee
that a full installation makes only local requests.

| Destination | What is sent or collected | When | Enable or disable |
| --- | --- | --- | --- |
| Prometheus scrape client (inbound request) | Server HTTP, socket, RPC and database counters and timings | Off by default: no collectors, label parsing, metrics queries/updater, monitoring hooks, summary timers or metrics listener | Set exact `BELLOX_METRICS=1` before server startup to enable. Unset it and restart to disable. `METRICS_ENABLED` does not enable collection. The bundled server requests a loopback listener; standalone callers can choose its host. |
| Configured Redis | Socket event stream; optional stream-lag query | No Redis connection without `REDIS_URL`. Lag polling additionally requires metrics opt-in. | Choose `REDIS_URL` for shared event transport. Remove it to use local event transport; unset `BELLOX_METRICS` to stop lag queries while keeping configured transport. |

Functional API health routes remain available with metrics disabled. Metrics
are distinct from session usage reports and push notifications; this change
does not disable those separate paths. It does not erase historical records.
