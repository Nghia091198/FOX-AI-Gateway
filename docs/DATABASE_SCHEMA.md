# SQLite logical schema
UUID text PK, UTC ISO timestamps, foreign keys and CHECK constraints; migration via Drizzle. Tables:
- projects(id, slug UNIQUE, name, canonical_path UNIQUE, enabled, created_at, updated_at)
- sessions(id, project_id FK, engine, native_id, engine_version, model, status, created_at, updated_at, UNIQUE(engine,native_id)); enforce matching project+engine at task creation.
- tasks(id, project_id FK, session_id nullable FK, engine, model, permission_mode, prompt, state, timeout_ms, idempotency_key UNIQUE, created_at, started_at, finished_at, exit_code, stop_reason, error_code, worker_id, cancel_requested_at, version). Index(state,created_at); immutable project/engine/session after claim except binding newly returned session. Atomic compare-and-set state transitions.
- events(id integer autoincrement, task_id FK, seq, type, payload_json, created_at, UNIQUE(task_id,seq)); redact before insert; index task_id,seq.
- usage(task_id FK, unit, metric, value, source_event_seq, UNIQUE(task_id,unit,metric,source_event_seq)); aggregate final snapshots once; do not sum cumulative reports. Kiro credits separate from Codex tokens, cached tokens subset not additive.
- models(engine, model_id, display_name, metadata_json, fetched_at, PRIMARY KEY(engine,model_id)); stale cache visibly marked.
- scheduler_lock(id fixed 1, owner, heartbeat_at, generation); transactional claim, ownership fencing and reconciliation.
- audit(id, actor, action, target_id, outcome, created_at) no secret/prompt payload.
State machine queued→running→completed/failed/timed_out/interrupted; queued→cancelled; running→cancelling→cancelled (or completed if already finished, atomic winner). Cancellation intent persisted. Do not auto replay running tasks after restart. Queued tasks remain durable. Terminal states immutable. Retention proposal 30 days raw events (opt-in redacted), 90 days normalized logs, user-managed sessions; don't delete active task data.
