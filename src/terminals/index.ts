import { spawn } from 'node:child_process';
import type { Store } from '../db/index.js';
import { redact } from '../security.js';

export interface TmuxState { id:string; created:string; attached:boolean; name:string; }
export interface TmuxPort {
  inspect(id:string):Promise<TmuxState|null>;
  capture(id:string):Promise<string>;
  typeLiteral(id:string,text:string):Promise<void>;
  interrupt(id:string):Promise<void>;
}
export interface TerminalRow { id:string;project_id:string;tmux_created:string;state:'active'|'interrupted'|'released';allow_input:number;registered_at:string;updated_at:string; }
export function validTmuxId(id:string){return /^\$[0-9]{1,10}$/.test(id);}
async function tmux(argv:string[],limit=8192):Promise<{code:number;output:string;stderr:string}> {
  return new Promise((resolve,reject)=>{
    const child=spawn('/usr/bin/tmux',argv,{shell:false,stdio:['ignore','pipe','pipe'],env:{HOME:process.env.HOME,PATH:'/usr/bin:/bin'} as NodeJS.ProcessEnv});
    let output='',stderr='',bytes=0;
    const timeout=setTimeout(()=>child.kill('SIGKILL'),3000);
    child.stdout?.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>limit)child.kill('SIGKILL');else output+=chunk.toString('utf8');});
    child.stderr?.on('data',(chunk:Buffer)=>{stderr+=chunk.toString('utf8').slice(0,256);});
    child.once('error',reject);
    child.once('close',code=>{clearTimeout(timeout);resolve({code:code??1,output,stderr});});
  });
}
export class TmuxCli implements TmuxPort {
  async inspect(id:string) {
    if(!validTmuxId(id))throw new Error('invalid tmux ID');
    const result=await tmux(['display-message','-p','-t',id,'#{session_id}\t#{session_created}\t#{session_attached}\t#{session_name}'],512);
    if(result.code!==0) {
      if(/can't find session|no server running|no sessions/i.test(result.stderr))return null;
      throw new Error('tmux inspection failed');
    }
    const [observed,created,attached,name]=result.output.trimEnd().split('\t');
    if(observed!==id||!created||!/^\d+$/.test(created))throw new Error('tmux identity mismatch');
    return {id,created,attached:attached==='1',name:(name??'').slice(0,100)};
  }
  async capture(id:string) {
    if(!validTmuxId(id))throw new Error('invalid tmux ID');
    const result=await tmux(['capture-pane','-p','-t',id,'-S','-100'],8192);
    if(result.code!==0)throw new Error('tmux capture failed');
    return result.output;
  }
  async typeLiteral(id:string,text:string) {
    if(!validTmuxId(id)||text.length<1||text.length>4096||/[^\x20-\x7e]/.test(text))throw new Error('unsafe terminal input');
    const result=await tmux(['send-keys','-l','-t',id,'--',text],0);
    if(result.code!==0)throw new Error('tmux input failed');
  }
  async interrupt(id:string) {
    if(!validTmuxId(id))throw new Error('invalid tmux ID');
    const result=await tmux(['send-keys','-t',id,'C-c'],0);
    if(result.code!==0)throw new Error('tmux interrupt failed');
  }
}
export class TerminalRegistry {
  constructor(private store:Store,private tmux:TmuxPort,private secrets:string[]=[]){ }
  private audit(action:string,id:string){this.store.sqlite.prepare('INSERT INTO audit(actor,action,target_id,outcome,created_at) VALUES(?,?,?,?,?)').run('operator',action,id,'ok',new Date().toISOString());}
  private row(id:string){return this.store.sqlite.prepare('SELECT * FROM terminal_sessions WHERE id=?').get(id) as TerminalRow|undefined;}
  registered(){return this.store.sqlite.prepare('SELECT * FROM terminal_sessions ORDER BY registered_at').all() as TerminalRow[];}
  ownership(){return this.store.sqlite.prepare('SELECT kind,owner_id,generation FROM execution_owner WHERE id=1').get() as {kind:'task'|'terminal'|null;owner_id:string|null;generation:number};}
  async register(id:string,projectId:string){
    if(!validTmuxId(id))throw new Error('invalid tmux ID');
    const state=await this.tmux.inspect(id);if(!state)throw new Error('tmux session missing');
    const at=new Date().toISOString();
    return this.store.sqlite.transaction(()=>{
      const project=this.store.sqlite.prepare('SELECT enabled FROM projects WHERE id=?').get(projectId) as {enabled:number}|undefined;
      if(!project?.enabled)throw new Error('project missing or disabled');
      if(this.ownership().kind)throw new Error('execution owned');
      const active=this.store.sqlite.prepare("SELECT count(*) n FROM tasks WHERE state IN ('running','cancelling')").get() as {n:number};
      if(active.n)throw new Error('task active');
      this.store.sqlite.prepare('INSERT INTO terminal_sessions(id,project_id,tmux_created,state,allow_input,registered_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id,tmux_created=excluded.tmux_created,state=excluded.state,allow_input=0,updated_at=excluded.updated_at').run(id,projectId,state.created,'active',0,at,at);
      this.store.sqlite.prepare("UPDATE execution_owner SET kind='terminal',owner_id=?,acquired_at=?,generation=generation+1 WHERE id=1 AND kind IS NULL").run(id,at);
      this.audit('terminal.register',id);
      return this.row(id)!;
    })();
  }
  async inspect(id:string) {
    const row=this.row(id);if(!row)return undefined;
    const state=await this.tmux.inspect(id);
    return {...row,present:state?.created===row.tmux_created,attached:state?.attached??false,name:state?redact(state.name,this.secrets):null};
  }
  async capture(id:string) {
    const row=this.row(id);if(row?.state!=='active')throw new Error('terminal not registered active');
    const state=await this.tmux.inspect(id);if(state?.created!==row.tmux_created)throw new Error('tmux identity changed');
    return redact((await this.tmux.capture(id)).slice(-8192),this.secrets);
  }
  async reconcile(id:string) {
    const row=this.row(id);if(row?.state!=='active')return row;
    const state=await this.tmux.inspect(id);
    if(state?.created===row.tmux_created)return row;
    this.store.sqlite.transaction(()=>{
      this.store.sqlite.prepare("UPDATE terminal_sessions SET state='interrupted',updated_at=? WHERE id=? AND state='active'").run(new Date().toISOString(),id);
      this.store.sqlite.prepare("UPDATE execution_owner SET kind=NULL,owner_id=NULL,acquired_at=NULL,generation=generation+1 WHERE id=1 AND kind='terminal' AND owner_id=?").run(id);
      this.audit('terminal.interrupted',id);
    })();
    return this.row(id);
  }
  async reconcileAll(){for(const row of this.registered())if(row.state==='active')await this.reconcile(row.id);}
  release(id:string){
    const row=this.row(id);if(!row)return undefined;
    this.store.sqlite.transaction(()=>{
      this.store.sqlite.prepare("UPDATE terminal_sessions SET state='released',updated_at=? WHERE id=?").run(new Date().toISOString(),id);
      this.store.sqlite.prepare("UPDATE execution_owner SET kind=NULL,owner_id=NULL,acquired_at=NULL,generation=generation+1 WHERE id=1 AND kind='terminal' AND owner_id=?").run(id);
      this.audit('terminal.release',id);
    })();return this.row(id);
  }
  private async interactive(id:string){
    const row=this.row(id);if(row?.state!=='active'||!row.allow_input)throw new Error('terminal input not authorized');
    const state=await this.tmux.inspect(id);if(state?.created!==row.tmux_created)throw new Error('tmux identity changed');
  }
  async typeLiteral(id:string,text:string){await this.interactive(id);if(text.length<1||text.length>4096||/[^\x20-\x7e]/.test(text))throw new Error('unsafe terminal input');await this.tmux.typeLiteral(id,text);}
  async interrupt(id:string){await this.interactive(id);await this.tmux.interrupt(id);}
}
