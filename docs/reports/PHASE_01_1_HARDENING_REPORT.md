# Phase 1.1 — Security & Runtime Hardening report

Date: 2026-12-13. Branch: `feature/phase-01-gateway-core`. Status: **Phase 1.1 review checkpoint; production and remote write remain blocked**.

## 1. Implementation summary

Added a Bubblewrap filesystem policy builder, durable execution ownership shared by Gateway tasks and explicitly registered tmux sessions, PID/start-time fencing for scheduler recovery, operator-only recovery commands, SQLite online backup/restore, Codex model discovery and explicit Responses verification interfaces, bounded SSE subscribers, and tests/drills. Write remains rejected by API validation, task service and DB CHECK. No Telegram Bot, Dashboard, public listener, deployment, merge or infrastructure change was made. The future Telegram control surface must work within Telegram Free limits; no paid service was introduced.

Modified `README.md`, `.env.example`, `package.json`, `src/{api,config,core,main}.ts`, `src/{adapters,db,events,terminals}/...`, and Phase 1 test fixtures. Added `src/isolation/bubblewrap.ts`, `src/terminals/index.ts`, `src/models/codex.ts`, `src/db/backup.ts`, `src/ops/{backup,recovery,recover-cli,verify-codex-model}.ts`, Drizzle migrations `0002_execution_ownership.sql` and `0003_scheduler_identity.sql`, and `tests/{hardening,isolation,models}.test.ts`, `tests/{runtime-drill,live-cancel,live-isolation-auth}.ts` plus a scheduler process fixture. No commit was created.

## 2. Architecture changes

`execution_owner` is a single durable row with `kind=task|terminal`, owner ID and generation. The task claim transaction checks it and atomically claims both task state and ownership. A terminal registration transaction requires an explicitly identified tmux session, no active task and a free owner row. A registered terminal holds the slot; queued tasks wait. Terminal release or verified interruption clears ownership. Unregistered/manual CLI processes do not participate and cannot be guaranteed to honor the lock.

`scheduler_lock` now records the owning Gateway PID and Linux `/proc` start time in addition to heartbeat and generation. A second process is refused. After a crash, running tasks are interrupted only if their recorded process group is gone; otherwise startup blocks. Operator recovery validates both Gateway inactivity and worker identity before signaling. A task with unverified identity remains blocked. FIFO ties at the same millisecond now use SQLite insertion `rowid`, discovered by the crash drill.

`TerminalRegistry` exposes internal list/inspect/capture/reconcile/release and guarded literal-input/interrupt methods through a `TmuxPort`. Exact `$N` tmux IDs and creation time prevent session-name ambiguity or ID reuse. Capture is capped and redacted. Input defaults off and has no REST route; no existing tmux session was registered, captured or controlled during this work.

`backupStore()` uses SQLite's online backup API, verifies `integrity_check`, then atomically renames a private temporary file. Restore verifies source and destination, refuses overwrite, copies into a separate private directory, and checks integrity again. `npm run backup` and `npm run recover` are operator commands, not API endpoints.

## 3. Isolation mechanism decision and rationale

Environment check: Bubblewrap 0.9.0 and unprivileged user namespaces work without sudo. The Docker CLI exists, but `docker info` returned permission denied for this user; no Docker group, socket, privileged container or daemon setting was changed. Bubblewrap is lighter for this host and permits an explicit mount graph without mounting the host home or Docker socket.

The policy builds argv with `shell:false`. It binds `/usr` read-only, selected workspace read-only or writable, a **dedicated private per-engine HOME**, minimal certificates/DNS files and temporary `/proc`, `/dev`, `/tmp`. Host HOME, sibling workspace, Gateway DB, SSH/9Router paths and unrelated CLI state are absent. User, PID, IPC and UTS namespaces are separated. Known project-level `.codex`, `.kiro`, `.mcp.json`, `.mcp`, `.claude` configuration and non-sample Git hooks cause fail-closed rejection. Project root, worker homes and DB paths must be separate.

Synthetic isolation test passed: selected file readable; sibling synthetic secret, path traversal, symlink escape, host-path probes and synthetic Gateway token inaccessible; read-only mount rejected writes; workspace-write mount allowed a file in the selected project and rejected write through an escaping symlink. Both installed engine binaries returned `--version` from an isolated empty HOME. With an isolated network namespace, local provider access returned curl code `000`; sharing host network reached local `/v1/models` (HTTP `200`). Thus local provider access currently needs host networking, which does **not** provide egress confinement.

Live Gateway attempts with Bubblewrap and empty private worker homes were **not successful**: Kiro `failed` without a session mapping; Codex `failed` after creating a native session. This does not prove authenticated engine operation or engine-driven cross-project/host-secret denial. Dedicated minimal credentials/config and an approved egress design are required. The workspace-write policy builder exists for testing, but write remains unreachable from task creation and is **not accepted**.

## 4. Security and reliability test results

| Command/check | Actual result |
|---|---|
| `npm run typecheck` | Pass, 0 errors. |
| `npm run build` | Pass. |
| `npm test` outside tool sandbox | **32 passed, 3 skipped**, 4 files. The three skips are opt-in Bubblewrap/network tests. |
| `FOX_TEST_ISOLATION=1 FOX_TEST_NETWORK=1 npm test -- tests/isolation.test.ts` outside tool sandbox | **3 passed**: synthetic read/write/secret denial, both engine binaries start, network namespace comparison. |
| `npm run test:runtime` | Pass: separate-process scheduler contender rejected; actual Gateway fixture SIGKILL left worker alive; restart blocked queue; verified operator recovery interrupted old task; queued task completed afterward. |
| `npm run test:live-cancel -- /tmp/fox-gateway-live-kt5kMj/project` | Pass for both engines; see section 5. |
| `npm run backup -- backup ...`, then `npm run backup -- restore ...` | Both printed `verified`; source and restored snapshot had 4 tasks; restored SQLite `integrity_check=ok`. |
| `npm audit --omit=dev` | `found 0 vulnerabilities`. |

The first Bubblewrap run inside the tool sandbox failed with `NETLINK_ROUTE` permission denied; the same test outside it passed. The network test initially expected an unauthenticated `401/403`, but this local model-list endpoint returned `200`; the assertion was corrected to test reachability. The first live Codex descendant check counted transient zombies as running; after waiting for exit or zombie state, the repeat passed. The crash drill exposed same-millisecond queue ordering by UUID; the FIFO tie-breaker was changed to insertion order and the repeat passed. None of these failed iterations is reported as a PASS.

Tests cover sibling read/write denial, synthetic secret access denial, symlink/path traversal, known untrusted hook/MCP config rejection, no literal terminal input by default, terminal ownership/reuse, process identity refusal, backup/restore, explicit Codex model verification with a mock local endpoint, secret redaction, SSE reconnect without gaps, and 32 subscribers per task/128 global limits. Unknown vendor events remain bounded; raw storage remains off unless encryption is configured.

## 5. Live integration results

Both engines were cancelled from real read-only Gateway tasks in a disposable Git workspace under `/tmp`; no production project or write permission was used.

| Engine | Result | Native session/partial output | Cleanup evidence |
|---|---|---|---|
| Kiro 3.10.2 | `cancelled` | Session mapped; 3 persisted partial events; usage unknown | Process group gone; 1 observed descendant gone |
| Codex 0.164.0 | `cancelled` | Session mapped; 3 persisted partial events; usage unknown | Process group gone; 6 observed descendants gone |

Unknown usage stayed unknown rather than zero. The same tests do not prove upstream billing cancellation. The separate `test:live-isolation` diagnostic launched both engines in Bubblewrap with empty private homes: Kiro failed before session mapping; Codex failed after session mapping. Its command exited normally because it reports diagnostics, not a successful isolation acceptance. No live workspace-write task was run.

Codex model discovery/Responses verification is implemented as two distinct steps: GET `/v1/models` with a separately supplied `CODEX_MODELS_TOKEN` caches discovered IDs; an explicit minimal POST `/v1/responses` marks one model verified. The mock local endpoint test passed and explicit model selection rejects unverified IDs. `CODEX_MODELS_TOKEN` was **not present** in the environment, so live credentialed model discovery and Responses verification are **blocked**. No key was extracted from 9Router files/database. Direct unauthenticated reachability of the local model-list endpoint is not considered verified model compatibility.

## 6. Execution coordination and terminal foundation

Automated tests verified a registered terminal owns the one global slot, leaves a queued Gateway task queued, and allows it after release. A replaced tmux ID/creation time is marked interrupted and ownership is released without sending a signal. Terminal output is capped/redacted; text with control characters/newline is rejected; authorized internal input is literal only and does not append Enter. A real `tmux list-sessions` read showed one existing session; it was **not registered, captured or modified**. Live terminal ownership with that user session was intentionally not tested. Unmanaged terminal processes remain outside Gateway coordination.

## 7. Crash recovery and backup/restore

 The runtime drill used independent Node processes and a disposable SQLite DB. A second scheduler process exited unsuccessfully while the first owned the lease. After SIGKILL of the first Gateway process, its detached mock worker remained alive; a restart observed the worker and held the queued task. The restarted Gateway was stopped cleanly. `terminateVerified()` matched the worker PID/start time, sent TERM with KILL escalation available, verified the group gone, marked its task `interrupted`, released ownership and wrote an audit row. A further restart completed the queued task; no replay of the interrupted task occurred. The original drill revealed and fixed FIFO ordering when timestamps tied.

Backup/restore was tested both as a unit/integration test with uncheckpointed WAL changes and through the compiled operator CLI on disposable data. Restore went to a different private directory, refused overwrite and passed integrity check. The actual Home Server was **not rebooted**.

## 8. Commands or changes requiring operator approval

- Provision separate minimal Kiro and Codex auth/config into private worker homes. No existing CLI credential or 9Router database/config was copied or inspected for this purpose. The operator must decide the credential source and rotation procedure.
- Approve an egress design that lets isolated workers reach required local provider/auth endpoints while denying arbitrary external destinations. A network namespace with no connectivity fails provider access; shared host networking works but leaves outbound egress uncontrolled. Any firewall/proxy/network change is outside this branch and was not made.
- Approve an actual Home Server reboot drill if desired. Only a disposable Gateway process crash was performed.
- Approve a later write-gate change only after authenticated Kiro and Codex isolation tests prove sibling/host-secret denial and actual workspace-write behavior. Docker group/root/privileged container changes are not proposed.

## 9. Remaining blockers and limitations

1. **Production/remote write blocked:** no authenticated engine-driven isolation proof; separate worker credentials and controlled egress absent. DB/API/task service still reject write.
2. The optional Bubblewrap read-only runtime is not a substitute for the missing auth/egress proof. Without configuration, Phase 1 read-only runtime still runs under the current user; do not expose it remotely.
3. Actual host-secret denial was proven at the mount-policy level with synthetic probes, not by authenticated model tool calls. Project runtime scripts can still execute inside the chosen workspace and may use shared host networking; known config/hook checks are not a complete audit of all tool/plugin behavior.
4. Codex live model discovery and Responses verification are blocked by the absent separate credential. Discovered aliases are not considered verified.
5. If a worker ID is absent or ownership cannot be verified, operator recovery refuses to signal or clear it automatically. Manual forensic review remains necessary; no unsafe force option was added.
6. Terminal ownership is implemented internally only. No Telegram or REST terminal-control flow exists; unmanaged processes cannot honor the lock. No existing tmux session was taken over.
7. No actual Home Server reboot, production restore or production deployment drill was performed. No down migration is provided; take a consistent backup before applying migrations to an existing DB.
8. Host network sharing allows provider access but does not restrict egress. Credential exposure would matter even with filesystem isolation.

## 10. Updated acceptance checklist

| Criterion | Result |
|---|---|
| Bubblewrap available without root; Docker evaluated | PASS for Bubblewrap; Docker daemon permission denied, no change made |
| Synthetic sibling read/write, symlink, path traversal and host-path denial | PASS in unprivileged Bubblewrap test |
| Authenticated Kiro/Codex host-secret and sibling denial | **BLOCKED**: private worker auth/config absent; live isolated runs failed |
| Required provider network and restricted egress together | **BLOCKED**: host network reaches provider, isolated network cannot; egress policy absent |
| Workspace-write isolated engine acceptance | **BLOCKED**; policy builder tested, write gate stays shut |
| Global task concurrency and registered terminal ownership | PASS in DB-backed tests; real tmux session not registered |
| Stale/replaced terminal identity handling; no takeover | PASS with mocked tmux port |
| Live engine cancellation and descendant cleanup | PASS in disposable workspace for both engines |
| Separate-process contention, crash/restart, no auto replay | PASS in disposable process drill |
| Safe operator recovery for verified worker | PASS; unknown worker identity remains fail closed |
| SQLite online backup/restore into separate directory | PASS (test and operator CLI) |
| Codex model discovery and Responses separation | PASS in mocked endpoint test; **live blocked** without credential |
| SSE reconnect and bounded subscribers | PASS in automated tests |
| Production or remote-write gate | **NOT ACCEPTED** |

## 11. Manual verification and rollback

1. Run `npm ci`, `npm run typecheck`, `npm run build`, `npm test`, then the opt-in isolation/runtime commands in `README.md`. Spawn/namespace tests need a local environment that permits user namespaces and child processes; the tool sandbox blocks them.
2. Use only a fresh private test Git repo under `/tmp/fox-gateway-live-*/project` for `npm run test:live-cancel -- PATH` or `npm run test:live-isolation -- PATH`. Inspect summaries only; no production write.
3. For backup, create a private backup/restore directory, run `GATEWAY_DB=... npm run backup -- backup DEST`, then `npm run backup -- restore SOURCE NEW_DEST`. Verify row counts and `PRAGMA integrity_check` on the restored DB. Never overwrite the running DB with a copied WAL file.
4. For recovery, stop the Gateway process. Use `GATEWAY_DB=... npm run recover -- inspect TASK_UUID`; `terminate-verified` is an explicit operator action and refuses mismatched PID/start time or an active Gateway. If identity is unknown, leave the queue blocked and investigate outside the Gateway.
5. Rollback this review build by stopping only the new Gateway process and restoring a previously verified SQLite snapshot if schema compatibility requires it. No system service, 9Router, SSH tunnel, Nginx, Tailscale, firewall or production project was changed.

**Checkpoint:** await Phase 1.1 review. Do not merge, deploy, enable remote write, or begin Telegram/Web implementation from this report alone.
