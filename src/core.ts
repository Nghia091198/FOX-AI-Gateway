import { randomUUID } from 'node:crypto';
import type { Store } from './db/index.js';
import type { Config } from './config.js';
import type { Engine, TaskRow, ProjectRow, SessionRow } from './types.js';
import { canonicalWorkspace } from './security.js';
import { adapters } from './adapters/index.js';
import { EventStore } from './events/index.js';
import { Supervisor, workerAlive,processStart } from './runner/supervisor.js';
import { TerminalRegistry,TmuxCli,type TmuxPort } from './terminals/index.js';
import { bubblewrapInvocation } from './isolation/bubblewrap.js';
import { join } from 'node:path';

const now=()=>new Date().toISOString();
export class Core {
  readonly events:EventStore;
  readonly supervisor=new Supervisor();
  readonly terminals:TerminalRegistry;
  private timer:NodeJS.Timeout|null=null;
  private owner=randomUUID();
  private busy=false;
  private blocked=false;
  private stopping=false;
  constructor(readonly store:Store, readonly config:Config,tmux:TmuxPort=new TmuxCli()) {
    this.events=new EventStore(store,config.rawEventKey,[config.token,config.codexModelsToken??'']);
    this.terminals=new TerminalRegistry(store,tmux,[config.token,config.codexModelsToken??'']);
  }
  status() {return {status:this.blocked?'blocked':'ok',running:this.busy?1:0};}
  private getTask(id:string) {return this.store.sqlite.prepare('SELECT * FROM tasks WHERE id=?').get(id) as TaskRow|undefined;}
  project(id:string) {return this.store.sqlite.prepare('SELECT * FROM projects WHERE id=?').get(id) as ProjectRow|undefined;}
  projects() {return this.store.sqlite.prepare('SELECT * FROM projects ORDER BY slug').all() as ProjectRow[];}
  registerProject(input:{slug:string;name:string;path:string}) {
    const path=canonicalWorkspace(input.path,this.config.root); const id=randomUUID(), at=now();
    this.store.sqlite.prepare('INSERT INTO projects VALUES(?,?,?,?,?,?,?)').run(id,input.slug,input.name,path,1,at,at);
    this.audit('project.register',id,'ok'); return this.project(id)!;
  }
  sessions(projectId:string) {return this.store.sqlite.prepare('SELECT * FROM sessions WHERE project_id=? ORDER BY updated_at DESC').all(projectId) as SessionRow[];}
  tasks() {return this.store.sqlite.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT 100').all() as TaskRow[];}
  task(id:string) {return this.getTask(id);}
  usage(id:string) {
    return this.store.sqlite.prepare(`SELECT u.unit,u.metric,u.value FROM usage u WHERE u.task_id=? AND u.source_event_seq=(SELECT MAX(v.source_event_seq) FROM usage v WHERE v.task_id=u.task_id AND v.unit=u.unit AND v.metric=u.metric) ORDER BY u.unit,u.metric`).all(id) as {unit:string;metric:string;value:number}[];
  }
  enqueue(input:{projectId:string;engine:Engine;model?:string|undefined;sessionId?:string|undefined;prompt:string;timeoutMs:number;idempotencyKey?:string|undefined;permissionMode:'read-only'}) {
    if (input.permissionMode!=='read-only') throw new Error('write_isolation_not_verified');
    return this.store.sqlite.transaction(() => {
      if (input.idempotencyKey) {const old=this.store.sqlite.prepare('SELECT * FROM tasks WHERE idempotency_key=?').get(input.idempotencyKey) as TaskRow|undefined; if(old)return old;}
      const p=this.project(input.projectId); if(!p?.enabled) throw new Error('project_missing_or_disabled');
      canonicalWorkspace(p.canonical_path,this.config.root);
      if(input.sessionId && input.model)throw new Error('resume_model_override_unverified');
      if(input.model) {
        const found=this.store.sqlite.prepare('SELECT metadata_json FROM models WHERE engine=? AND model_id=?').get(input.engine,input.model) as {metadata_json:string}|undefined;
        if(!found)throw new Error('model_not_discovered');
        if(input.engine==='codex'&&JSON.parse(found.metadata_json).responsesVerified!==true)throw new Error('model_unverified');
      }
      if(input.sessionId) {
        const s=this.store.sqlite.prepare('SELECT * FROM sessions WHERE id=?').get(input.sessionId) as SessionRow|undefined;
        if(!s || s.project_id!==p.id || s.engine!==input.engine) throw new Error('session_mismatch');
      }
      const id=randomUUID(), at=now();
      this.store.sqlite.prepare(`INSERT INTO tasks(id,project_id,session_id,engine,model,permission_mode,prompt,state,timeout_ms,idempotency_key,created_at,version) VALUES(?,?,?,?,?,? ,?,'queued',?,?,?,0)`).run(id,p.id,input.sessionId??null,input.engine,input.model??null,'read-only',input.prompt,input.timeoutMs,input.idempotencyKey??null,at);
      this.audit('task.enqueue',id,'ok'); return this.getTask(id)!;
    })();
  }
  cancel(id:string) {
    const t=this.getTask(id); if(!t) return undefined;
    const at=now();
    if(t.state==='queued') {this.store.sqlite.prepare("UPDATE tasks SET state='cancelled',finished_at=?,cancel_requested_at=?,version=version+1 WHERE id=? AND state='queued'").run(at,at,id);this.events.append(t,{type:'run.cancelled',data:{}});}
    else if(t.state==='running') {this.store.sqlite.prepare("UPDATE tasks SET state='cancelling',cancel_requested_at=?,version=version+1 WHERE id=? AND state='running'").run(at,id);this.supervisor.cancel(id);}
    this.audit('task.cancel',id,'ok'); return this.getTask(id)!;
  }
  private audit(action:string,target:string,outcome:string) {this.store.sqlite.prepare('INSERT INTO audit(actor,action,target_id,outcome,created_at) VALUES(?,?,?,?,?)').run('api',action,target,outcome,now());}
  start() {
    this.stopping=false;
    this.store.sqlite.transaction(()=>{
      const lock=this.store.sqlite.prepare('SELECT * FROM scheduler_lock WHERE id=1').get() as {owner:string|null;heartbeat_at:string|null;owner_pid:number|null;owner_start:string|null};
      if(lock.owner && lock.heartbeat_at && Date.now()-Date.parse(lock.heartbeat_at)<10000) throw new Error('another gateway instance is active');
      if(lock.owner && (!lock.owner_pid||!lock.owner_start||processStart(lock.owner_pid)===lock.owner_start))throw new Error('previous gateway ownership unverified');
      const start=processStart(process.pid);if(!start)throw new Error('gateway process identity unavailable');
      this.store.sqlite.prepare('UPDATE scheduler_lock SET owner=?,heartbeat_at=?,owner_pid=?,owner_start=?,generation=generation+1 WHERE id=1').run(this.owner,now(),process.pid,start);
    })();
    const stale=this.store.sqlite.prepare("SELECT * FROM tasks WHERE state IN ('running','cancelling')").all() as TaskRow[];
    for(const task of stale) {
      const alive=workerAlive(task.worker_id);
      if(alive!==false) {this.blocked=true;continue;}
      this.store.sqlite.prepare("UPDATE tasks SET state='interrupted',finished_at=?,stop_reason='gateway_restart',version=version+1 WHERE id=?").run(now(),task.id);
      this.events.append(task,{type:'run.interrupted',data:{reason:'gateway_restart'}});
    }
    const execution=this.terminals.ownership();
    if(execution.kind==='task') {
      const prior=execution.owner_id?this.getTask(execution.owner_id):undefined;
      if(prior && !['running','cancelling'].includes(prior.state) && workerAlive(prior.worker_id)===false)this.releaseTaskOwnership(prior.id);
      else this.blocked=true;
    }
    this.timer=setInterval(()=>{const result=this.store.sqlite.prepare('UPDATE scheduler_lock SET heartbeat_at=? WHERE id=1 AND owner=?').run(now(),this.owner);if(result.changes!==1){this.blocked=true;return;}void this.tick();},250);
    void this.tick();
  }
  async stop() {
    this.stopping=true;
    if(this.timer)clearInterval(this.timer);this.timer=null;
    for(const id of this.supervisor.activeIds())this.cancel(id);
    const deadline=Date.now()+5000;
    while(this.busy && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
    if(this.busy)throw new Error('worker cleanup unverified');
    this.store.sqlite.prepare('UPDATE scheduler_lock SET owner=NULL,heartbeat_at=NULL,owner_pid=NULL,owner_start=NULL WHERE id=1 AND owner=?').run(this.owner);
  }
  private async tick() {
    if(this.busy||this.blocked||this.stopping)return;
    this.busy=true;
    let claimed:TaskRow|undefined;
    try {
      const task=this.store.sqlite.transaction(() => {
        const lock=this.store.sqlite.prepare('SELECT owner FROM scheduler_lock WHERE id=1').get() as {owner:string};
        if(lock.owner!==this.owner)throw new Error('scheduler ownership lost');
        if(this.terminals.ownership().kind)return undefined;
        const active=this.store.sqlite.prepare("SELECT count(*) n FROM tasks WHERE state IN ('running','cancelling')").get() as {n:number};
        if(active.n||this.stopping)return undefined;
        const next=this.store.sqlite.prepare("SELECT * FROM tasks WHERE state='queued' ORDER BY created_at,rowid LIMIT 1").get() as TaskRow|undefined;
        if(!next)return undefined;
        this.store.sqlite.prepare("UPDATE tasks SET state='running',started_at=?,version=version+1 WHERE id=? AND state='queued'").run(now(),next.id);
        this.store.sqlite.prepare("UPDATE execution_owner SET kind='task',owner_id=?,acquired_at=?,generation=generation+1 WHERE id=1 AND kind IS NULL").run(next.id,now());
        return this.getTask(next.id);
      })();
      claimed=task;
      if(task)await this.execute(task);
    } catch {
      if(claimed && this.getTask(claimed.id)?.worker_id===null) {
        this.store.sqlite.prepare("UPDATE tasks SET state='failed',finished_at=?,error_code='pre_spawn_failure',version=version+1 WHERE id=? AND state='running'").run(now(),claimed.id);
        this.releaseTaskOwnership(claimed.id);
      }
      this.blocked=true;
    }
    finally {this.busy=false;}
  }
  private async execute(task:TaskRow) {
    const p=this.project(task.project_id); if(!p) throw new Error('project missing');
    const cwd=canonicalWorkspace(p.canonical_path,this.config.root);
    const s=task.session_id ? this.store.sqlite.prepare('SELECT * FROM sessions WHERE id=?').get(task.session_id) as SessionRow|undefined : undefined;
    if(task.session_id && (!s || s.project_id!==p.id || s.engine!==task.engine)) throw new Error('session mismatch at execution');
    const adapter=adapters[task.engine];
    const rawInvocation=adapter.build({cwd,prompt:task.prompt,model:task.model,nativeSessionId:s?.native_id??null},this.config.binaries[task.engine]);
    const inv=this.config.isolation ? bubblewrapInvocation({invocation:rawInvocation,workspace:cwd,workerHome:join(this.config.isolation.workerHomeRoot,task.engine),workerHomeRoot:this.config.isolation.workerHomeRoot,mode:'read-only',network:'host',bwrapBinary:this.config.isolation.binary}):rawInvocation;
    let identified:string|null=null;let lastUsage:string|null=null;
    const result=await this.supervisor.run(task.id,inv,task.timeout_ms,raw=>{
      this.events.appendRaw(task.id,raw);
      const parsed=adapter.parse(raw);let terminal=false,success=false;
      if(!parsed.length)this.events.append(this.getTask(task.id)!,{type:'vendor.unknown',data:{vendorType: typeof raw==='object'&&raw!==null&&'type' in raw ? String(raw.type).slice(0,100):'unknown'}});
      for(const ev of parsed) {
        if(ev.nativeSessionId) {
          if(identified===ev.nativeSessionId)continue;
          identified=ev.nativeSessionId;this.bindSession(task,ev.nativeSessionId);
        }
        if(ev.usage) {const signature=JSON.stringify(ev.usage);if(signature===lastUsage)continue;lastUsage=signature;}
        this.events.append(this.getTask(task.id)!,ev);
        if(ev.terminal){terminal=true;success=!!ev.success;}
      }
      return {terminal,success};
    },issue=>this.events.append(task,{type:'parser.warning',data:{code:issue}}),workerId=>{
      this.store.sqlite.prepare('UPDATE tasks SET worker_id=? WHERE id=?').run(workerId,task.id);
      if(this.stopping||this.getTask(task.id)?.state==='cancelling')this.supervisor.cancel(task.id);
    });
    if(!result.cleanupVerified){
      this.blocked=true;
      this.store.sqlite.prepare("UPDATE tasks SET state='cancelling',stop_reason='cleanup_unverified',error_code='cleanup_unverified',version=version+1 WHERE id=? AND state IN ('running','cancelling')").run(task.id);
      return;
    }
    const current=this.getTask(task.id)!;
    const state=result.reason==='cancel' || current.state==='cancelling' ? 'cancelled' : result.reason==='timeout' ? 'timed_out' : result.reason==='exit' && result.exitCode===0 && result.terminal && result.success ? 'completed' : result.reason==='exit' && result.exitCode===0 && !result.terminal ? 'interrupted' : 'failed';
    this.store.sqlite.prepare("UPDATE tasks SET state=?,finished_at=?,exit_code=?,stop_reason=?,error_code=?,version=version+1 WHERE id=? AND state IN ('running','cancelling')").run(state,now(),result.exitCode,result.reason,state==='failed'?'engine_failure':null,task.id);
    this.releaseTaskOwnership(task.id);
    if(state!=='completed' && state!=='failed') this.events.append(current,{type:`run.${state}`,data:{reason:result.reason}});
    if(identified && state==='cancelled') this.store.sqlite.prepare("UPDATE sessions SET status='incomplete',updated_at=? WHERE engine=? AND native_id=?").run(now(),task.engine,identified);
  }
  private releaseTaskOwnership(taskId:string){
    this.store.sqlite.prepare("UPDATE execution_owner SET kind=NULL,owner_id=NULL,acquired_at=NULL,generation=generation+1 WHERE id=1 AND kind='task' AND owner_id=?").run(taskId);
  }
  private bindSession(task:TaskRow,nativeId:string) {
    const existing=this.store.sqlite.prepare('SELECT * FROM sessions WHERE engine=? AND native_id=?').get(task.engine,nativeId) as SessionRow|undefined;
    if(existing && existing.project_id!==task.project_id) throw new Error('native session belongs to another project');
    if(task.session_id && existing?.id!==task.session_id) throw new Error('unexpected session ID');
    if(!existing) {
      const id=randomUUID(),at=now();
      this.store.sqlite.prepare('INSERT INTO sessions(id,project_id,engine,native_id,engine_version,model,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,task.project_id,task.engine,nativeId,null,task.model,'active',at,at);
      this.store.sqlite.prepare('UPDATE tasks SET session_id=? WHERE id=? AND session_id IS NULL').run(id,task.id);
    }
  }
}
