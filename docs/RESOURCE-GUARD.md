# Resource guard

The first step supplies a pure admission policy in
`packages/bellox/src/resourceGuard/`. It does not start, stop or pause processes.
Daemon enforcement, command-line flags and persisted configuration are the
second step, after the daemon import reaches `main`. **This module alone does
not yet protect session starts.**

## Limits and configuration

| Metric | Default maximum | Calculation |
| --- | --- | --- |
| CPU busy | 85% | Existing sampler's `cpu.busyPercent` |
| Memory used | 90% | `memory.usedBytes / memory.totalBytes * 100` |

A new start is refused if either available measurement is **greater than** its
limit. Equality is allowed. These defaults leave headroom for the host; they
are admission thresholds, not a reservation for the next worker's peak usage.
Decisions compare unrounded values; text displays two decimal places.

The module accepts a partial configuration override. Omitted keys keep their
defaults. Both limits must be finite numbers greater than zero and at most 100;
invalid configuration throws `RangeError` rather than silently disabling a check.
There is no environment-variable or configuration-file reader in this module.

```ts
const decision = decideResourceGuard(reading, {
  limits: { maxCpuBusyPercent: 80, maxMemoryUsedPercent: 85 },
});
```

`resolveResourceGuardLimits()` exposes validation/default resolution to the
configuration owner. Passing `{ override: true }` explicitly permits this one
start, while retaining the measured values and all violations in the result.
An override is not persisted and must not be automatically added by an agent
retry. The planned CLI flag is `--override-resource-guard`; it is **not wired in
step 1**. Step 2 must map saved `resourceGuard` limits into the module and
document the imported configuration owner's exact file/command.

## One reading, all three platforms

Pass a fresh receipt from the existing `sampleHostResourceUsage()` in
`daemon/hostResourceUsage.ts`. The module accepts a structural subset of that
receipt; it never imports an OS API, samples the host, starts a timer, or reads
a file. Full receipts can be passed directly without conversion.

The pinned sampler measures CPU busy from CPU-time deltas over 250 ms on Linux,
macOS and Windows. Load average is not an admission metric on any platform.
In particular, Windows uses **CPU busy percentage**, not its unavailable load
average (which the sampler returns as null). Missing load or swap readings do
not disable valid CPU or memory checks, even when the receipt says `partial`.

Linux memory uses `/proc/meminfo` available memory when readable, with the
existing Node total/free memory fallback. macOS and Windows use the sampler's
Node total/free memory figures. This is the existing usage measure, not a new
OS memory-pressure detector; cache/reclaimable-memory accounting can differ
across platforms.

## Missing or failed readings

A null receipt, null metric, nonfinite value, invalid percentage, zero memory
total, or inconsistent memory counts marks that metric unavailable. A missing
metric **fails open with a warning** so a broken sensor cannot block all work
indefinitely. Available overloaded metrics still refuse admission. The receipt's
aggregate status is retained for diagnosis, not used to skip valid values.
There is no hidden fallback sampler and unavailable values are never treated as
zero. The daemon integration must obtain a fresh reading per admission; this
pure module does not check wall-clock freshness or coordinate concurrent calls.

## What the caller gets

The serializable `ResourceGuardDecision` is discriminated by `allowed`.
Refusal has the typed `ResourceGuardRefusal` shape:

```json
{
  "allowed": false,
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

Allowed results have a `reason` of `within-limits`, `reading-unavailable`, or
`override`, plus the same observations, limits, violations, timestamp and text.
Agents should inspect `allowed` and `code`; human output uses `message` as one
line. `retryable` means no launch was admitted, not that an immediate retry will
find capacity. Wait before retrying or select another machine.

## Daemon integration seam (step 2)

In pinned HappyHerd source `dc23a567f14af0d3bca765f29104b3738ba6f206`,
`server/packages/happyherd-cli/src/daemon/run.ts` owns `spawnSession(options)`
inside `startDaemon()`. New local/remote sessions, side chats and scheduled
provider sessions converge there. Check before context/directory/provider side
effects. Keep existing-session resume and running-session lifecycle unchanged.
The lower process-spawn helper misses tmux and also handles resumes.

Step 2 must preserve the typed refusal through local HTTP, remote RPC, side-chat
and CLI JSON adapters (several currently flatten errors into strings), exit
nonzero on refusal, and carry the explicit override through their schemas.
Keep the same reading in the existing machine-capacity/status output. Exercise
concurrent starts at the admission owner: independent parallel samples can
otherwise all observe the host before any worker starts. Even serialized fresh
samples cannot predict future worker peaks; this guard is not a resource quota.

## Offline verification

On the current package skeleton, run `npm ci`, then `npm test`,
`npm run typecheck`, and `npm run lint` from the repository root. The adjacent
`index.test.mjs` uses the skeleton's Node test runner against compiled code,
with test concurrency one. All readings are injected synthetic fixtures;
tests never sample the host or start a provider. Coverage includes defaults,
config validation/overrides, thresholds, each refusal, explicit bypass,
Windows null-load receipts, partial/failed readings, invalid values, and JSON
serialization of the actionable refusal. Runtime import may adopt Vitest;
keep these cases when moving to that runner.
