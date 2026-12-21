# Data policy

This page describes the imported server's monitoring, storage and optional
service destinations, together with the CLI policy section below.
The following sections state each implemented policy and its limits.
This is not yet a local-only installation guarantee.

| Destination | What is sent or collected | When | Enable or disable |
| --- | --- | --- | --- |
| Prometheus scrape client (inbound request) | Server HTTP, socket, RPC and database counters and timings | Off by default: no collectors, label parsing, metrics queries/updater, monitoring hooks, summary timers or metrics listener | Set exact `BELLOX_METRICS=1` before server startup to enable. Unset it and restart to disable. `METRICS_ENABLED` does not enable collection. The bundled server requests a loopback listener; standalone callers can choose its host. |
| Configured Redis | Socket event stream; optional stream-lag query | No Redis connection without `REDIS_URL`. Lag polling additionally requires metrics opt-in. | Choose `REDIS_URL` for shared event transport. Remove it to use local event transport; unset `BELLOX_METRICS` to stop lag queries while keeping configured transport. |
| Local PGlite, or configured PostgreSQL | Application records and database queries | Library import does not initialize storage. Bundled startup selects PGlite before loading storage unless a provider is explicitly set. | Keep the default local storage, or set `DB_PROVIDER=postgres` with its connection configuration to select PostgreSQL. |
| Local disk, or configured S3/MinIO | File/image bytes and bucket availability probe | No MinIO client or bucket probe without `S3_HOST` | Set the S3 host, bucket and access settings deliberately. Remove `S3_HOST` to use local disk. |
| GitHub OAuth/API and the profile's avatar host | Authorization code exchange, account profile and avatar download | Explicit account connection with configured GitHub credentials; importing the connection owner sends nothing. The GitHub app/webhook SDK is initialized only with complete configuration. | Configure and request GitHub connection. Leave its settings unset to disable the optional service. |
| Selected GitHub completion page (browser redirect) | Success/error status and username on success | After the requested OAuth callback | Set `PUBLIC_URL`, otherwise completion uses `http://127.0.0.1:` plus `PORT` (default 3005). A programmatic custom port must also set the URL or `PORT`. There is no built-in hosted completion destination. |
| RevenueCat | Account ID and deployment key for entitlement lookup | Only the requested voice entitlement path, with both key and explicitly selected project | Set `REVENUECAT_API_KEY` and `REVENUECAT_PROJECT_ID`; unset either to prevent requests. No project is selected by default. |
| ElevenLabs | Requested voice agent, derived user ID and usage window | Explicit voice request with its configured key; no startup request | Choose the voice feature and configure `ELEVENLABS_API_KEY`; unset the key to disable. |
| OpenAI transcription and key validation | Requested audio/model/language, or a supplied key to `/v1/models` | Explicit authenticated transcription or key-save/test action | Configure and request the feature. No first-run or startup request is made by these owners. |

Functional API health routes remain available with metrics disabled. Metrics
are distinct from session usage reports and push notifications; disabling
metrics does not disable those separate paths.

Disabling an optional service prevents new requests; it does not erase
historical records. The table describes these server owners, not the traffic
of a separately selected agent harness or dependency installer.

## Endpoint defaults

These defaults select the API and web endpoints. Optional outbound services
have their own controls; selecting loopback does not disable those services.

| Destination | What is sent | When | How to select it |
| --- | --- | --- | --- |
| Sync server endpoint, by default `http://127.0.0.1:3005`: a HappyHerd server you run, since BellOx ships and starts none | Authentication, session/machine metadata and state, encrypted messages and attachments, heartbeats and control requests | Only HappyHerd runtime commands use it; the default native path sends nothing here. Default CLI and control-client endpoint; the push client uses the selected endpoint too | CLI precedence: `HAPPYHERD_SERVER_URL`, then `serverUrl` in BellOx `settings.json`, then loopback. Control client accepts `HAPPYHERD_SERVER_URL` or legacy `HAPPY_SERVER_URL`, then loopback. Selecting a remote server deliberately sends the same traffic there. |
| Selected web authentication endpoint | Requested browser authentication | Without a separate choice, follows the selected API server | CLI precedence: `HAPPYHERD_WEBAPP_URL`, then `webappUrl` in BellOx `settings.json`, then the selected server. Legacy `HAPPY_*_URL` names remain readable when their current names are unset. |

BellOx settings live under `BELLOX_HOME_DIR` or the user's `.bellox` folder;
existing HappyHerd homes are not read. Endpoint defaults do not by themselves
disable optional third-party destinations or change an agent harness's own
provider requests. A full fresh-home local session recording test still awaits
integration with terminal enrollment and all outbound policies.

## Attachment destinations

This slice restricts attachment transfers. It does not establish an offline guarantee for the CLI.

Attachment negotiation still contacts the configured server: upload requests include the attachment name and encrypted size; download requests include its reference. The resulting encrypted blob upload or download is allowed only at that server’s exact origin unless `BELLOX_ATTACHMENT_ORIGINS` explicitly lists additional comma-separated HTTP(S) origins, for example `https://storage.example,http://127.0.0.1:9000`. The default list is empty. Scheme and port must match; paths, queries, fragments and URL user information are not allowed in the list.

An unselected destination fails before its blob transfer with `External attachment storage is disabled. Explicitly select its origin with BELLOX_ATTACHMENT_ORIGINS.` The message omits signed URLs. Only the configured server’s exact origin receives its bearer token. Upload/download negotiation and blob transfers do not follow redirects. Offline injected-response tests cover both upload methods, downloads, lookalikes and selected origins; live storage interoperability remains unverified.

## Push notifications

This slice disables push notifications by default in the BellOx CLI and server.
Only the exact value `BELLOX_PUSH_NOTIFICATIONS=1` enables new push calls;
unset, empty, `0`, `false` and other values leave them disabled.

| Destination | Data | When sent | Control |
| --- | --- | --- | --- |
| CLI client's server URL, `/v1/sessions/:sessionId/push-event` | Authenticated session event, title, body and notification data including session identifiers | An enabled CLI/daemon sends a session notification | `BELLOX_PUSH_NOTIFICATIONS=1` in CLI/daemon; server also requires opt-in before forwarding |
| CLI client's server URL, `/v1/push-tokens` | Authenticated request to retrieve registered device tokens | Enabled all-device delivery, including fallback when a session identifier is missing | `BELLOX_PUSH_NOTIFICATIONS=1` in CLI/daemon |
| Expo Push Service, `https://exp.host/--/api/v2/push/send` | Device push tokens, title, body, session data and delivery options | Enabled server dispatch, or enabled direct CLI delivery through the Expo SDK | `BELLOX_PUSH_NOTIFICATIONS=1` in the sending process |

For normal session-event delivery, opt in in both CLI/daemon and server
environments. The direct CLI fallback requires the CLI's opt-in and does not
consult the server's forwarding policy. Restart a process after changing its
shell environment. Disabling new calls does not cancel a delivery already in
progress or delete registered device tokens.

While disabled, the CLI returns before token lookup, notification construction
or sending, and does not construct an Expo client. Server dispatch returns
`{ result: 'suppressed', reason: 'push-disabled' }` before presence or device
token queries, even if old tokens exist. The HTTP route still authenticates
and authorizes the session. Calling the low-level server sender directly
returns an error ticket with `Push notifications disabled` for each message
without contacting Expo. Normal session messages remain unaffected.

The push client uses the server selected by its caller. This opt-in controls
notification delivery separately from endpoint selection. Enabling push
deliberately allows the third-party Expo service to receive notification contents.

Tests use recording HTTP and Expo fakes, including explicit chosen-server and
Expo destination checks. They cover push delivery, not the complete outbound
inventory. The full fresh-home first-run/session/message network recording
is still pending.

## Usage reports

This slice disables dedicated provider usage reporting by default in the BellOx
CLI and server. Only the exact value `BELLOX_USAGE_REPORTING=1` enables it;
unset, empty, `0`, `false` and other values leave it disabled. Set it in both
the CLI/daemon and server environments to retain reports.

| Destination | Data | When sent | Control |
| --- | --- | --- | --- |
| Configured session server, Socket.IO `usage-report` | Session and event identifiers, provider/model, occurrence time, token counts, cost and availability/limitation fields | Only after CLI opt-in; pending local reports may replay when reporting is enabled again | `BELLOX_USAGE_REPORTING=1` in the CLI/daemon |
| Server usage storage and connected-client relay | Validated usage report and update | Only after server opt-in | `BELLOX_USAGE_REPORTING=1` in the server |

The CLI captures the choice when a session client is constructed; the server
captures it when its socket handler is registered. Restart the relevant
processes and reconnect sessions after changing their environment.

With reporting disabled, the CLI does not construct or restore its usage
outbox, enqueue new reports, update usage cursors, replay reports on reconnect,
or run usage synchronization during flush. Existing backlog files and agent
state are preserved. Normal session messages and generic encrypted state
updates continue; native provider usage fields in messages and historical
usage fields in stored state are not scrubbed from those updates.

The legacy `onDurable` callback still runs when a report is intentionally
discarded, so provider adapters can advance local counters and deduplication
state. In disabled mode it acknowledges discard, not a disk write;
`mutateAgentState` is not invoked. With reporting enabled, the callback follows
the local outbox write.

A disabled server acknowledges `{ success: true, discarded: true }` without
inspecting, validating, locking, logging, storing or relaying the report. An
older opted-in client may remove its outbox record after that acknowledgment;
the server has not retained the report. Both ends must opt in for retention.

The usage tests use fake transports and storage. Agent-harness traffic,
dependency installers and the complete outbound inventory
remain separate work. The full fresh-home first-run/session/message network
recording is pending.

## Explicit actions

This section covers explicit actions and their outbound destinations. Bare `bellox setup` runs native onboarding: it installs Google's Workspace CLI if needed, signs in or reuses that sign-in, creates or reuses the Drive folder and Hub, prepares OldBlue and schedules Hub checks. `--credentials FILE` supplies Google's OAuth client. `--independent` prepares native sessions without Google or a Hub. See [Onboarding](ONBOARDING.md).

Explicit integration NAME or `--all` selects checks and may install tools through Homebrew/npm and contact Google, GitHub or TickTick. Google Workspace checks and sign-in use the shared gwscli adapter; on this integration route, `--credentials FILE` requires `google-workspace` or `--all`. Tracker/place flags alone change account settings without selecting integrations. `bellox connect claude|codex|gemini --upload-to-server` authorizes provider login and sends OAuth tokens to the displayed configured server; without the flag it refuses before reading credentials or starting login. `--acct` remains the named local-account path and cannot be combined with upload. Explicit OAuth contacts `claude.ai` / `console.anthropic.com`, `auth.openai.com`, or `accounts.google.com` / `oauth2.googleapis.com`; callbacks listen on loopback. Gemini also saves local provider credentials. Logs stay local unless `BELLOX_REMOTE_LOGGING=1`; that exact opt-in sends plaintext logs to the configured server’s `/logs-combined-from-cli-and-mobile-for-simple-ai-debugging` endpoint. Legacy logging switches do not opt in. Archive commands always suppress remote diagnostic logging and its stdout banner, including when that opt-in is set.

The MCP title bridge lazily sends requested titles to its explicit `--url` or `HAPPYHERD_HTTP_MCP_URL` target; generated agent bridges use loopback. Voice construction, RPC registration and status do not install or fetch. Explicit voice installation invokes npm (`ffmpeg-static@5.2.0`, `sherpa-onnx-node@1.13.8`), pip (`mlx-audio==0.5.8`), Hugging Face (`mlx-community/Qwen3-ASR-0.6B-8bit`), and GitHub sherpa-onnx release model downloads; registries and redirected asset hosts may vary. Explicit transcription may also check/download Hugging Face model data, so it has no offline guarantee. Runtime voice behavior is unchanged. Synthetic offline fakes cover these boundaries; live providers, downloads and whole-CLI fresh-home network behavior remain unverified.
