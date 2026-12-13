CREATE TABLE projects(id TEXT PRIMARY KEY,slug TEXT NOT NULL UNIQUE,name TEXT NOT NULL,canonical_path TEXT NOT NULL UNIQUE,enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE sessions(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),engine TEXT NOT NULL CHECK(engine IN ('kiro','codex')),native_id TEXT NOT NULL,engine_version TEXT,model TEXT,status TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(engine,native_id));
--> statement-breakpoint
CREATE TABLE tasks(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),session_id TEXT REFERENCES sessions(id),engine TEXT NOT NULL CHECK(engine IN ('kiro','codex')),model TEXT,permission_mode TEXT NOT NULL CHECK(permission_mode='read-only'),prompt TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('queued','running','cancelling','completed','failed','timed_out','interrupted','cancelled')),timeout_ms INTEGER NOT NULL,idempotency_key TEXT UNIQUE,created_at TEXT NOT NULL,started_at TEXT,finished_at TEXT,exit_code INTEGER,stop_reason TEXT,error_code TEXT,worker_id TEXT,cancel_requested_at TEXT,version INTEGER NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE INDEX tasks_state_created ON tasks(state,created_at);
--> statement-breakpoint
CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT,task_id TEXT NOT NULL REFERENCES tasks(id),seq INTEGER NOT NULL,type TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(task_id,seq));
--> statement-breakpoint
CREATE INDEX events_task_seq ON events(task_id,seq);
--> statement-breakpoint
CREATE TABLE usage(task_id TEXT NOT NULL REFERENCES tasks(id),unit TEXT NOT NULL,metric TEXT NOT NULL,value REAL NOT NULL,source_event_seq INTEGER NOT NULL,PRIMARY KEY(task_id,unit,metric,source_event_seq));
--> statement-breakpoint
CREATE TABLE models(engine TEXT NOT NULL,model_id TEXT NOT NULL,display_name TEXT NOT NULL,metadata_json TEXT NOT NULL,fetched_at TEXT NOT NULL,PRIMARY KEY(engine,model_id));
--> statement-breakpoint
CREATE TABLE scheduler_lock(id INTEGER PRIMARY KEY CHECK(id=1),owner TEXT,heartbeat_at TEXT,generation INTEGER NOT NULL);
--> statement-breakpoint
INSERT INTO scheduler_lock(id,owner,heartbeat_at,generation) VALUES(1,NULL,NULL,0);
--> statement-breakpoint
CREATE TABLE audit(id INTEGER PRIMARY KEY AUTOINCREMENT,actor TEXT NOT NULL,action TEXT NOT NULL,target_id TEXT,outcome TEXT NOT NULL,created_at TEXT NOT NULL);
