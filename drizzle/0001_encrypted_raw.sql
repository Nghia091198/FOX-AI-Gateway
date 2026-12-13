CREATE TABLE raw_events(id INTEGER PRIMARY KEY AUTOINCREMENT,task_id TEXT NOT NULL REFERENCES tasks(id),ciphertext BLOB NOT NULL,iv BLOB NOT NULL,tag BLOB NOT NULL,created_at TEXT NOT NULL);
--> statement-breakpoint
CREATE INDEX raw_events_task ON raw_events(task_id,id);
