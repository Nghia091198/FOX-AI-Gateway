ALTER TABLE scheduler_lock ADD COLUMN owner_pid INTEGER;
--> statement-breakpoint
ALTER TABLE scheduler_lock ADD COLUMN owner_start TEXT;
