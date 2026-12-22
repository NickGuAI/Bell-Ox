# Resource guard

OxBell checks CPU and memory immediately before it starts any native agent
process, and refuses when either is above its limit. Nothing that is already
running is killed or paused.

```text
before each launch ──► read settings.json ──► fresh sample ──► policy
                                                         ├─ within limits ──► launch
                                                         └─ above a limit ──► RESOURCE_LIMIT_EXCEEDED, nothing starts
```

| Guarded launch | Where |
| --- | --- |
| A new OldBlue or PM session, and each resumed turn: Hub comments, `oxbell pm send`, a worker's result delivered to its PM | `src/native/sessions.ts` |
| Registering a session with Codex's desktop history | `src/native/sessions.ts` |
| A worker start through every route (`codex`, `claude`, `happyherd`, `ssh`) | `src/native/happyherdWorker.ts` |
| The remote run on the other machine of an `ssh` worker | `src/native/remoteAgent.ts` |

## Limits and configuration

| Metric | Default maximum | Calculation |
| --- | --- | --- |
| CPU busy | 85% | Existing sampler's `cpu.busyPercent` |
| Memory used | 90% | `memory.usedBytes / memory.totalBytes * 100`, using available-memory accounting below |

A new start is refused if either available measurement is **greater than** its
limit. Equality is allowed. These defaults leave headroom for the host; they
are admission thresholds, not a reservation for the next worker's peak usage.
Decisions compare unrounded values; text displays two decimal places.

Set `resourceGuard` in `$OXBELL_HOME_DIR/settings.json`, or
`~/.oxbell/settings.json` with the default home. Preserve the file's other
settings. OxBell reads these limits before each launch; omitted keys keep their
defaults. Both must be finite numbers greater than zero and at most 100, and no
other key may sit under `resourceGuard`. The file must be a regular file owned
by you, not writable by group or others, and at most 256 KiB. An invalid file or
limit stops the launch with `resource-config`; nothing starts.

```json
{
  "resourceGuard": { "maxCpuBusyPercent": 80, "maxMemoryUsedPercent": 85 }
}
```

There is no override flag. Lower the load, raise the limits in `settings.json`, or retry later.

## One reading

Each launch takes a fresh reading from `sampleNativeResources()` in
`packages/oxbell/src/native/resourceSampler.ts`; the pure policy in
`src/resourceGuard/` performs no sampling. Native launches run on Linux and
macOS; elsewhere they stop with `unsupported-platform`. The policy itself also
knows Windows readings.

The sampler measures CPU busy from CPU-time deltas over 250 ms. Load average is
not an admission metric. Missing load or swap readings do not disable valid CPU
or memory checks, even when the reading says `partial`.

Linux memory uses `/proc/meminfo` available memory when readable, with Node's
total/free memory as the fallback.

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
zero. A launch with an unavailable metric prints the policy's warning. OxBell
takes the fresh reading; the pure policy does not check wall-clock freshness
itself.

## What the caller gets

A refusal is the native error `RESOURCE_LIMIT_EXCEEDED`, marked retryable,
carrying the policy's message with the measured CPU and memory against their
limits. A command prints the message and exits 1; with `--json` it prints one
object with `error` and `code`. A Hub check pass that cannot start a turn keeps
the request, posts no failure notice, records the refusal in its result and
tries again on a later pass. A worker task keeps its reservation, so the same
start can be retried with the same IDs.

## Limits of protection

There are no reservations for peak CPU or RAM, and an agent may grow after
launch. This is admission control for OxBell's own launches, not a system-wide
process quota.

## Verification

`resourceGuard/index.test.mjs` covers the pure policy: defaults and
configuration, equality and each limit on Linux, macOS and Windows readings, and
failed, partial or invalid readings. `native/resource.test.ts` covers the
settings read before each launch, refused symlinked settings, and available Mac
memory from `vm_stat` output: free, inactive and speculative pages, file-backed
pages not added again, and duplicate or malformed output left unavailable. These
checks take no real sample and start no provider; see row j in [CI.md](CI.md).
