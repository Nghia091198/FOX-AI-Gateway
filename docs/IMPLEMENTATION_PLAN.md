# Implementation plan
Phase 1A scaffold, config schema, migrations, project/session registry, event fixtures and adapter pure parsers. 1B persistent queue, supervisor, cancellation, restart reconciliation, auth REST/SSE, model discovery. 1C mock E2E, controlled read-only CLI smoke, security gate report. Write isolation prototype/test if feasible; otherwise disable write and document blocker. No Telegram/UI/hybrid in Phase 1.
Phase 2 Telegram private bot after Phase 1 acceptance; read-only until isolation accepted.
Phase 3 Dashboard private, auth and SSE replay. Phase 4 hybrid workflow with checkpoints. Phase 5 backup/recovery, observability, reboot/restore drill, operational review; security gates already mandatory earlier.
For each phase: implement tests first for invariants, run typecheck/build/test, report exact results, document API and run instructions, stop for user approval. Do not claim tests executed if not run.
