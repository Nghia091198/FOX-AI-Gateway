# Phase 1 — Gateway Core implementation report

Date: 2026-12-13. Branch: `feature/phase-01-gateway-core`. Status: **ready for Phase 1 review, not accepted or deployed**.

## 1. Implementation summary

Implemented a local Node 24/TypeScript Gateway with Fastify REST/SSE, Drizzle migrations on SQLite WAL, project and session registry, durable queue with one global active task, process-group supervision, Kiro ACP and Codex JSONL adapters, event normalization, optional encrypted raw event storage, Pino logging, bearer authentication, cancellation and restart reconciliation. Remote write is **disabled at request validation and DB CHECK** because filesystem/process isolation has not been proven. No Telegram, Dashboard, Hybrid, public listener, commit, merge or deployment was added.

## 2. Architecture and modules

`src/config.ts` validates environment and canonical binary/root paths; `src/security.ts` checks bearer tokens in constant time, validates real paths and redacts normalized data. `src/db` contains schema and Drizzle migration runner; `drizzle/` contains versioned SQL and journal. `src/core.ts` owns registry, exact session mapping, queue claim, scheduler lock, recovery and task state changes. `src/adapters` builds explicit argv and parses vendor JSONL. `src/runner` handles bounded UTF-8 framing, detached process groups, timeout/cancel escalation and descendant checks. `src/events` stores per-task sequence envelopes and usage snapshots; raw vendor JSON is stored only when a 32-byte key is configured, encrypted with AES-256-GCM. `src/api.ts` provides authenticated REST and SSE; `src/main.ts` binds loopback only.

SQLite uses WAL, foreign keys, busy timeout and transactions. A fixed scheduler row provides ownership fencing; a claim transaction checks that no task is running/cancelling before moving one queued task to running. CLI execution happens outside transactions. Restart keeps queued tasks, marks prior running tasks interrupted only when the recorded worker/process group is verified gone, and blocks the queue when ownership is uncertain. Terminal tasks are not automatically replayed. Usage returns the last snapshot per unit/metric; cached Codex tokens remain a subset of input tokens, and Kiro credits stay separate.

## 3. Files created and modified

Modified: `README.md`. Created: `.env.example`, `.gitignore`, `package.json`, `package-lock.json`, `tsconfig.json`, `drizzle/0000_core.sql`, `drizzle/0001_encrypted_raw.sql`, `drizzle/meta/_journal.json`, `src/{config,security,types,core,api,main}.ts`, `src/db/{index,schema}.ts`, `src/adapters/index.ts`, `src/events/index.ts`, `src/runner/{framer,supervisor}.ts`, `tests/core.test.ts`, `tests/fixtures/{mock-engine,tree}.cjs`, `tests/live-smoke.ts`, and this report. No existing infrastructure file was changed.

## 4. Test commands and actual results

| Command / check | Actual result |
|---|---|
| `npm install` | Dependencies installed. Initial audit found one high Drizzle advisory. |
| `npm install drizzle-orm@^0.45.4` | Upgraded to patched release; npm reported 0 vulnerabilities. |
| `npm run typecheck` | Pass, 0 TypeScript errors. |
| `npm run build` | Pass, `dist/` generated. |
| `npm test` outside tool sandbox | **21/21 tests passed**, 1 file. Covers canonical path and symlink rejection, disabled project, session mismatch, argv safety, idempotency, concurrency one, queued durability, stale/uncertain restart, queued/running cancel, timeout, process child/grandchild cleanup, parser framing, missing terminal, malformed JSON, stderr, nonzero exit, oversized output, tool failure then success, usage/session deduplication, encrypted raw storage, auth, model discovery and SSE replay (251 events across 500-row paging). |
| `npm audit --omit=dev` | `found 0 vulnerabilities`. |

The first `npm test` inside the tool sandbox could not spawn child processes (`EPERM`) and reported 5/6 passing. Re-running outside the sandbox was required to test supervisor behavior. Intermediate implementation tests exposed and led to fixes for event capture, SSE backpressure, and a test timing assumption; the final result above is after those fixes. Mock CLI fixtures are the default automated test path. No production project was used.

## 5. Live Kiro and Codex integration results

Dedicated test directory: `/tmp/fox-gateway-live-kt5kMj`; nested Git workspace: `/tmp/fox-gateway-live-kt5kMj/project`. Kiro 3.10.2 and Codex 0.164.0 were run with read-only permissions and exact argv from `docs/ENGINE_ADAPTER_SPEC.md`. Raw CLI output stayed in `/tmp` and was summarized without printing credentials or native session IDs.

| Check | Kiro | Codex |
|---|---|---|
| Direct CLI new | Exit 0; 7 ACP events, `runFinished: success`, expected sentinel | Exit 0; 4 JSONL events, `turn.completed`, expected sentinel |
| Direct CLI resume by exact native ID | Exit 0, success; recalled previous sentinel | Exit 0, completed; recalled previous sentinel |
| Adapter parse of real output | Run start, session, deltas, credits, final and completion recognized | Session, start, final, token usage and completion recognized |
| Gateway `npm run test:live -- /tmp/fox-gateway-live-kt5kMj/project` | New completed; resume completed; session mapped; reference correct | New completed; resume completed; session mapped; reference correct |
| Model list | `kiro-cli chat --list-models --format json`: exit 0, 23 models; actual fields `model_id`/`model_name` supported. Gateway `GET /models?engine=kiro` via `app.inject`: HTTP 200, 23 models, `stale:false`. | Local `/v1/models` code path requires `CODEX_MODELS_TOKEN`; not run live because no separate model-discovery credential was supplied to Gateway. Default model worked in live smoke. |

Initial direct Kiro command inside the tool sandbox returned a login error; the same command outside it succeeded. Initial direct Codex command failed because the disposable directory was not a Git repo; after `git init` in that directory, new and resume succeeded. No live write or cross-project filesystem isolation test was run.

## 6. Acceptance criteria checklist

| Criterion | Result |
|---|---|
| Canonical registered workspace, outside-root/symlink/disabled rejection | PASS (automated) |
| Exact project+engine session binding; no latest fallback | PASS (automated and live new/resume) |
| Prompt remains argv data, `shell:false`, no trust-all/bypass | PASS (automated/code review) |
| Queue concurrency one, duplicate idempotency, queued DB reopen | PASS (automated) |
| Atomic claim / second active scheduler refusal | PASS for single-process lock and transaction test; separate-process contention stress not run |
| Running restart no replay and uncertain worker blocks queue | PASS with injected DB fixture; abrupt real Gateway crash drill not run |
| Queued/running cancel, timeout distinct, child/grandchild cleanup | PASS with mock fixtures; live engine cancel cleanup not run |
| Missing terminal, malformed JSON, stderr/nonzero/oversize handling | PASS (automated fixtures) |
| Tool failure followed by overall success | PASS (Codex fixture); Kiro actual tool failure was not observed |
| Kiro/Codex normalization, no duplicate session/usage, unknown usage null | PASS for observed read-only live streams and mock fixtures; Kiro write/tool event shapes remain partially simulated |
| SSE replay no gap/duplicate | PASS for 251 replayed events after sequence 250; long-lived reconnect stress not run |
| Auth, loopback, secret redaction, write gate | PASS for automated auth/redaction and code-level loopback/write controls; adversarial secret-leak test of live model output not complete |
| Live new/resume both engines, exact reference, model listing | PASS for both task flows and Kiro model list; Codex model-list credential path not exercised |

## 7. Security review

Gateway binds `127.0.0.1` only, requires a distinct 32+ character bearer token except minimal health, compares hashes in constant time, has body size and simple per-IP rate limits, and does not enable CORS. DB parent must be private; startup sets umask `077`, DB is chmod `0600`. CLI binary paths and workspaces are canonicalized; invocation uses absolute binaries, argv arrays and `shell:false`. Environment passed to task processes is limited to CLI runtime variables and excludes Gateway/model-list/raw keys. Prompt, token and auth header are redacted from normalized events/log configuration; vendor raw events are off by default and encrypted at rest only when explicitly enabled. Raw events have no API and retention is pruned on startup. Child and grandchild fixture cleanup was tested. No write permission can be requested through API or stored in tasks.

**Security gaps:** read-only CLI processes still run as the current user with access to that user's readable files and CLI state; `cwd` and tool trust do not provide cross-project read isolation. Untrusted CLI configuration, hooks and MCP behavior are not fully constrained. Generic redaction cannot prove that arbitrary secrets never appear in model-generated text. A real isolation worker, sibling-project/host-secret denial tests and live engine cancel tests are required before remote exposure or write. The optional raw key has no rotation procedure. A Gateway crash/reboot/backup-restore drill is still outstanding. Do not treat this build as production-ready.

## 8. Known limitations and blockers

- **Write blocker:** no verified filesystem/process isolation for either engine. The affected mode remains disabled and fails closed.
- Codex model discovery requires an explicitly provided local provider token; model aliases are cached as `responsesVerified:false` until separate compatibility smoke testing. No token was read from existing 9Router files.
- Recovery proof uses Linux `/proc` process-group inspection. If worker identity is absent or ambiguous, queue remains blocked; operator recovery tooling has not been implemented.
- Drizzle migrations have no down migration or tested backup restore. SQLite consistent backup must be taken before future schema upgrades.
- Raw event retention runs on startup, not continuously. Raw storage is disabled unless a private encryption key is configured.
- SSE subscriber handling has backpressure and replay paging, but disconnect/reconnect soak testing remains.
- The Gateway does not manage CLI processes launched manually outside it; global concurrency one applies only to Gateway tasks.

## 9. Manual verification and rollback

1. Use Node 24 and `npm ci`; verify `npm run typecheck`, `npm run build`, `npm test`. The process-tree test needs an environment that permits spawning fixture children.
2. Create a new private directory and Git repo under `/tmp/fox-gateway-live-*/project`. Run `npm run test:live -- /tmp/fox-gateway-live-XXXXXX/project` only when explicitly opting into live CLI calls. Verify four completed tasks and two correct references. Do not use production workspaces.
3. To inspect REST locally, set all required environment variables from `.env.example`, choose a private DB directory, confirm the intended port is free, start with `npm run start`, query `/health`, register only a dedicated test workspace, then enqueue a read-only task with a unique idempotency key. Repeat the same request and confirm the task ID stays the same; use `Last-Event-ID` to verify replay. Cancel a mock task via `POST /tasks/:id/cancel` and check terminal state.
4. For rollback of this review build, stop only the Gateway process. No system service or deployment was installed. Preserve the test DB for analysis; if restoring an older schema later, use a stopped/online SQLite backup including WAL state rather than copying only the live main DB file. Existing 9Router, tunnels, Nginx, Tailscale and other projects were untouched.

**Checkpoint:** request user review of this Phase 1 report. Do not start Phase 2, merge or deploy based on this report alone.
