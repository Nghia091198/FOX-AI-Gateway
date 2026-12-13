import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.js';
export type Store = ReturnType<typeof openStore>;
export function openStore(path: string) {
  const sqlite = new Database(path);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  const db=drizzle(sqlite,{schema});
  migrate(db,{migrationsFolder:fileURLToPath(new URL('../../drizzle',import.meta.url))});
  return {sqlite,db};
}
