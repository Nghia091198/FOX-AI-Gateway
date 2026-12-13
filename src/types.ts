export type Engine = 'kiro' | 'codex';
export interface TaskRow {
  id: string; project_id: string; session_id: string | null; engine: Engine; model: string | null;
  permission_mode: string; prompt: string; state: string; timeout_ms: number; idempotency_key: string | null;
  created_at: string; started_at: string | null; finished_at: string | null; exit_code: number | null;
  stop_reason: string | null; error_code: string | null; worker_id: string | null;
  cancel_requested_at: string | null; version: number;
}
export interface ProjectRow { id:string; slug:string; name:string; canonical_path:string; enabled:number; created_at:string; updated_at:string; }
export interface SessionRow { id:string; project_id:string; engine:Engine; native_id:string; engine_version:string|null; model:string|null; status:string; created_at:string; updated_at:string; }
