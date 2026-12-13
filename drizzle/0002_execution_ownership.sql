CREATE TABLE execution_owner(id INTEGER PRIMARY KEY CHECK(id=1),kind TEXT CHECK(kind IN ('task','terminal')),owner_id TEXT,acquired_at TEXT,generation INTEGER NOT NULL DEFAULT 0,CHECK((kind IS NULL AND owner_id IS NULL) OR (kind IS NOT NULL AND owner_id IS NOT NULL)));
--> statement-breakpoint
INSERT INTO execution_owner(id,kind,owner_id,acquired_at,generation) VALUES(1,NULL,NULL,NULL,0);
--> statement-breakpoint
CREATE TABLE terminal_sessions(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),tmux_created TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('active','interrupted','released')),allow_input INTEGER NOT NULL CHECK(allow_input IN (0,1)),registered_at TEXT NOT NULL,updated_at TEXT NOT NULL);
