# Codex task — Phase 1 only
Read ../AGENTS.md and all relevant docs (from repo root docs/*). Implement Gateway Core as a new modular TypeScript repo. Do not implement Telegram, UI or hybrid. Use existing CLI/config only for opt-in test, do not alter infra or credentials.
## Deliverables
1. Scaffold npm project, lockfile, scripts dev/build/start/typecheck/test, strict tsconfig, env example, README run commands. Fastify, Drizzle SQLite, Zod, Pino, Vitest; choose compatible SQLite driver and document rationale.
2. Migrations and registry, session mapping, model discovery cache; persistent global concurrency-one queue and lifecycle with restart reconciliation.
3. CLI adapter interface, observed Kiro/Codex JSONL fixture parsers, bounded incremental framing, sanitized event normalization, usage. Process supervisor with cancel/timeout/process-tree tests. Mock engine for offline tests. Live write disabled by default, fail closed absent verified isolation.
4. Authenticated loopback REST endpoints GET /health (minimal), GET/POST /projects, GET /projects/:id/sessions, GET /models?engine=..., POST /tasks (idempotency key, project, engine, optional model/session, prompt, permission), GET /tasks, GET /tasks/:id, POST /tasks/:id/cancel, GET /tasks/:id/events (SSE replay). Validate all inputs; no arbitrary command/path. Document response/error codes. Health must not expose secrets or project data.
5. Tests per docs/ACCEPTANCE_CRITERIA.md, report exact results and remaining gaps. Include sample curl with placeholders only. Stop after Phase 1; no public deploy, no production repo edits. If live smoke cannot run, mark not run. No sudo, no auto commit/push.
## Completion report
Architecture and file tree, commands run, pass/fail counts, actual mock/live distinction, security gate status, known gaps, next phase recommendation. If any safety invariant cannot be implemented, disable affected functionality and explain. Do not mark Phase 1 accepted on your own.
