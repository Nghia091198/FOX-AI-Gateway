import { sqliteTable, text, integer, real, primaryKey, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(), slug: text('slug').notNull().unique(), name: text('name').notNull(),
  canonicalPath: text('canonical_path').notNull().unique(), enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull()
});
export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(), projectId: text('project_id').notNull().references(() => projects.id),
  engine: text('engine').notNull(), nativeId: text('native_id').notNull(), engineVersion: text('engine_version'),
  model: text('model'), status: text('status').notNull(), createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull()
}, t => [uniqueIndex('sessions_engine_native').on(t.engine, t.nativeId)]);
export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(), projectId: text('project_id').notNull().references(() => projects.id),
  sessionId: text('session_id').references(() => sessions.id), engine: text('engine').notNull(), model: text('model'),
  permissionMode: text('permission_mode').notNull(), prompt: text('prompt').notNull(), state: text('state').notNull(),
  timeoutMs: integer('timeout_ms').notNull(), idempotencyKey: text('idempotency_key').unique(),
  createdAt: text('created_at').notNull(), startedAt: text('started_at'), finishedAt: text('finished_at'),
  exitCode: integer('exit_code'), stopReason: text('stop_reason'), errorCode: text('error_code'),
  workerId: text('worker_id'), cancelRequestedAt: text('cancel_requested_at'), version: integer('version').notNull()
}, t => [index('tasks_state_created').on(t.state, t.createdAt)]);
export const events = sqliteTable('events', {
  id: integer('id').primaryKey({ autoIncrement: true }), taskId: text('task_id').notNull().references(() => tasks.id),
  seq: integer('seq').notNull(), type: text('type').notNull(), payloadJson: text('payload_json').notNull(), createdAt: text('created_at').notNull()
}, t => [uniqueIndex('events_task_seq').on(t.taskId, t.seq)]);
export const usage = sqliteTable('usage', {
  taskId: text('task_id').notNull().references(() => tasks.id), unit: text('unit').notNull(), metric: text('metric').notNull(),
  value: real('value').notNull(), sourceEventSeq: integer('source_event_seq').notNull()
}, t => [primaryKey({ columns: [t.taskId, t.unit, t.metric, t.sourceEventSeq] })]);
export const models = sqliteTable('models', {
  engine: text('engine').notNull(), modelId: text('model_id').notNull(), displayName: text('display_name').notNull(),
  metadataJson: text('metadata_json').notNull(), fetchedAt: text('fetched_at').notNull()
}, t => [primaryKey({ columns: [t.engine, t.modelId] })]);
export const schedulerLock = sqliteTable('scheduler_lock', {
  id: integer('id').primaryKey(), owner: text('owner'), heartbeatAt: text('heartbeat_at'), generation: integer('generation').notNull(),
  ownerPid:integer('owner_pid'),ownerStart:text('owner_start')
});
export const audit = sqliteTable('audit', {
  id: integer('id').primaryKey({ autoIncrement: true }), actor: text('actor').notNull(), action: text('action').notNull(),
  targetId: text('target_id'), outcome: text('outcome').notNull(), createdAt: text('created_at').notNull()
});
export const executionOwner=sqliteTable('execution_owner',{
  id:integer('id').primaryKey(),kind:text('kind'),ownerId:text('owner_id'),acquiredAt:text('acquired_at'),generation:integer('generation').notNull()
});
export const terminalSessions=sqliteTable('terminal_sessions',{
  id:text('id').primaryKey(),projectId:text('project_id').notNull().references(()=>projects.id),tmuxCreated:text('tmux_created').notNull(),
  state:text('state').notNull(),allowInput:integer('allow_input',{mode:'boolean'}).notNull(),registeredAt:text('registered_at').notNull(),updatedAt:text('updated_at').notNull()
});
