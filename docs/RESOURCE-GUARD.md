# Resource guard

The daemon refuses a new session when CPU or memory exceeds its configured
limit. In `packages/bellox/src/daemon/run.ts`, the nested `spawnSession()` inside
`startDaemon()` is wrapped by `guardSessionStarts()` from `daemon/resourceGuard.ts`.
Local and remote creation, new side chats and scheduled provider launches use
this owner. Running sessions
and the separate existing-session resume path are unchanged; nothing is killed
or paused by this guard.

## Limits and configuration

| Metric | Default maximum | Calculation |
| --- | --- | --- |
| CPU busy | 85% | Existing sampler's `cpu.busyPercent` |
| Memory used (all three platforms) | 90% | `memory.usedBytes / memory.totalBytes * 100`, using available-memory accounting below |

A new start is refused if either available measurement is **greater than** its
limit. Equality is allowed. These defaults leave headroom for the host; they
are admission thresholds, not a reservation for the next worker's peak usage.
Decisions compare unrounded values; text displays two decimal places.

Set `resourceGuard` in `$BELLOX_HOME_DIR/settings.json`, or
`~/.bellox/settings.json` with the default home. Preserve the file's other
settings. The daemon reads these limits for each admission; omitted keys keep
their defaults. Both must be finite numbers greater than zero and at most 100.
Invalid limit values return a configuration error before launch.

```json
{
  "resourceGuard": { "maxCpuBusyPercent": 80, "maxMemoryUsedPercent": 85 }
}
```

The user can bypass threshold refusal for one request with the exact flag:

```text
bellox session create --local --path ABSOLUTE_PATH --provider codex --override-resource-guard --json
```

The override also works with remote `session create`. It is not saved, does not
skip sampling or repair invalid limits, and must not be automatically added by
an agent retry. Programmatic creation uses `overrideResourceGuard: true`.

## One reading, all three platforms

Admission uses a fresh receipt from the existing `sampleHostResourceUsage()` in
`daemon/hostResourceUsage.ts`. The pure policy itself performs no sampling.
`bellox machine list` uses this same sampler through `machine-capacity`:
text shows CPU, load and used/total memory; `--json` includes each machine's
`capacity` and sample timestamp. Status is a separate observation, not a cached
admission receipt. Offline or unanswered machines can have `capacity: null`.

The sampler measures CPU busy from CPU-time deltas over 250 ms on Linux,
macOS and Windows. Load average is not an admission metric on any platform.
In particular, Windows uses **CPU busy percentage**, not its unavailable load
average (which the sampler returns as null). Missing load or swap readings do
not disable valid CPU or memory checks, even when the receipt says `partial`.

Linux memory uses `/proc/meminfo` available memory when readable, with the
existing Node total/free memory fallback. Windows uses the sampler's Node
total/free memory figures.

macOS runs `/usr/bin/vm_stat` once, with a one-second timeout and 64-KiB output
limit. Available bytes are the reported page size multiplied by the sum of
`Pages free`, `Pages inactive` and `Pages speculative`; used bytes are total
minus available. Apple's command subtracts speculative pages from displayed
free, so adding them restores the kernel free count used by psutil's
available-memory estimate. File-backed and purgeable counts are not added again.
See [Apple's implementation](https://github.com/apple-oss-distributions/system_cmds/blob/main/vm_stat/vm_stat.c)
and [psutil's calculation](https://github.com/giampaolo/psutil/blob/release-7.2.2/psutil/_psosx.py#L81-L95).

This is a cache-aware estimate, not Activity Monitor's memory-pressure metric
or a prediction of future allocation. Failed, malformed or inconsistent
`vm_stat` output leaves used/available memory unavailable; it never falls back
to the free-only calculation that could refuse an idle Mac. macOS swap remains
unavailable. Valid macOS memory readings now enforce the same limit.

## Missing or failed readings

A null receipt, null metric, nonfinite value, invalid percentage, zero memory
total, or inconsistent memory counts marks that metric unavailable. A missing
metric **fails open with a warning** so a broken sensor cannot block all work
indefinitely. Available overloaded metrics still refuse admission. The receipt's
aggregate status is retained for diagnosis, not used to skip valid values.
There is no hidden fallback sampler and unavailable values are never treated as
zero. The daemon obtains the fresh reading; the pure policy does not check
wall-clock freshness itself.

## What the caller gets

The serializable `ResourceGuardDecision` is discriminated by `allowed`.
Refusal has the typed `ResourceGuardRefusal` shape:

```json
{
  "allowed": false,
  "platform": "linux",
  "memoryCheck": "enforced",
  "code": "RESOURCE_LIMIT_EXCEEDED",
  "retryable": true,
  "sampledAt": "2026-01-01T00:00:00.000Z",
  "readingStatus": "ok",
  "observed": { "cpuBusyPercent": 95, "memoryUsedPercent": 40 },
  "limits": { "maxCpuBusyPercent": 85, "maxMemoryUsedPercent": 90 },
  "violations": [{ "metric": "cpuBusyPercent", "observedPercent": 95, "limitPercent": 85 }],
  "unavailableMetrics": [],
  "message": "Session start refused: CPU above limit; CPU busy 95.00% (limit 85.00%); memory used 40.00% (limit 90.00%). Wait and retry, or use another machine."
}
```

The policy's allowed results have a `reason` of `within-limits`, `reading-unavailable`, or
`override`, plus the same observations, limits, violations, timestamp and text.
The local daemon returns HTTP 429 with the refusal under `resourceGuard`.
The control-agent client preserves it as `ResourceGuardError`, with `code`,
`retryable` and the full `resourceGuard` receipt. Side-chat failure receipts
also retain the structured refusal.

`bellox session create` prints the message as one line and exits 1 on refusal.
With `--json`, it prints one object containing `schemaVersion: 1`,
`type: "session-refused"`, `success: false` and all the refusal fields above.
Agents can inspect `code`, measurements and limits, then wait or select another
machine. `retryable` means no launch was admitted; it does not promise that an
immediate retry will find capacity.

## Concurrent starts and limits of protection

`guardSessionStarts()` serializes admission through completion of each launch
attempt. The next queued request takes its own sample only afterward. Refusal
happens before the owner's context preparation, directory creation or provider
launch. Admitted workers can still run concurrently.

There are no reservations for peak CPU or RAM, and a worker may grow after
launch. This is admission control for daemon-managed starts, not a system-wide
process quota. Existing sessions and resumes remain outside this new check.

## Verification

`resourceGuard/index.test.mjs` covers pure-policy boundaries and unavailable
metrics. `daemon/resourceGuard.test.ts` and the adapter suites cover serialized
admissions, configuration, explicit override, local HTTP and CLI output, and
typed wire/control-agent errors.
`daemon/hostResourceUsage.test.ts` uses fake commands for macOS parsing, cached
idle memory, genuine overload and failures. Its separate `CI=true` case uses
the existing sampler's real host memory with injected idle CPU. These checks
start no provider; see row j in [CI.md](CI.md).
