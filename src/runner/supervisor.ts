import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import type { Invocation } from '../adapters/index.js';
import { JsonlFramer } from './framer.js';

export function processStart(pid:number): string | null {
  try { const s=readFileSync(`/proc/${pid}/stat`,'utf8'); return s.slice(s.lastIndexOf(')')+2).split(' ')[19] ?? null; } catch {return null;}
}
export function workerAlive(workerId:string | null): boolean | null {
  if (!workerId) return null;
  const [pidText,start]=workerId.split(':'); const pid=Number(pidText);
  if (!Number.isSafeInteger(pid) || pid<=0 || !start) return null;
  const current=processStart(pid); if(current===start)return true;
  return groupMembers(pid)>0;
}
function groupMembers(pgid:number) {
  try {return readdirSync('/proc').filter(x=>/^\d+$/.test(x)).filter(x=>{
    try {const stat=readFileSync(`/proc/${x}/stat`,'utf8');const s=stat.slice(stat.lastIndexOf(')')+2).split(' ');return Number(s[2])===pgid && s[0]!=='Z';}catch{return false;}
  }).length;} catch {return 1;}
}
export interface RunResult { exitCode:number|null; signal:NodeJS.Signals|null; reason:'exit'|'cancel'|'timeout'|'output_limit'|'spawn_error'; terminal:boolean; success:boolean; workerId:string|null; cleanupVerified:boolean; }
export class Supervisor {
  private active = new Map<string,{ child:ChildProcess; stop:(reason:'cancel'|'timeout'|'output_limit')=>void }>();
  activeIds() {return [...this.active.keys()];}
  cancel(id:string) { this.active.get(id)?.stop('cancel'); }
  async run(id:string, invocation:Invocation, timeoutMs:number, onEvent:(raw:unknown)=>{terminal?:boolean;success?:boolean}, onIssue:(issue:string)=>void, onStart:(workerId:string)=>void): Promise<RunResult> {
    let child:ChildProcess;
    const env:NodeJS.ProcessEnv={};
    for(const key of ['HOME','USER','PATH','LANG','LC_ALL','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) if(process.env[key])env[key]=process.env[key];
    try { child=spawn(invocation.binary,invocation.argv,{ cwd:invocation.cwd, shell:false, detached:true, stdio:['ignore','pipe','pipe'], env }); }
    catch { return { exitCode:null,signal:null,reason:'spawn_error',terminal:false,success:false,workerId:null,cleanupVerified:false }; }
    let reason:RunResult['reason']='exit'; let terminal=false; let success=false;
    let killTimer:NodeJS.Timeout|undefined;
    const signalGroup=(signal:NodeJS.Signals) => { if (child.pid) {try {process.kill(-child.pid,signal);} catch {/* already exited */}} };
    const stop=(why:'cancel'|'timeout'|'output_limit') => {
      if (reason!=='exit') return;
      reason=why; signalGroup('SIGTERM');
      killTimer=setTimeout(() => signalGroup('SIGKILL'),1500);
    };
    const framer=new JsonlFramer(raw => { try {const p=onEvent(raw); if(p.terminal){terminal=true;success=!!p.success;}} catch {onIssue('event_processing_error');stop('output_limit');} },onIssue);
    child.stdout?.on('data',(c:Buffer)=> {try {framer.push(c);} catch {stop('output_limit');}});
    let stderrBytes=0;
    child.stderr?.on('data',(c:Buffer)=> {stderrBytes+=c.length; if(stderrBytes<65536) onIssue('stderr'); else stop('output_limit');});
    const workerId=child.pid ? `${child.pid}:${processStart(child.pid) ?? ''}` : null;
    this.active.set(id,{child,stop});
    if (workerId) onStart(workerId);
    const timeout=setTimeout(()=>stop('timeout'),timeoutMs);
    const exit=await new Promise<{code:number|null;signal:NodeJS.Signals|null}>(resolve => {
      child.once('error',()=> {reason='spawn_error'; resolve({code:null,signal:null});});
      child.once('close',(code,signal)=>resolve({code,signal}));
    });
    clearTimeout(timeout); if(killTimer) clearTimeout(killTimer);
    try {framer.end();} catch {onIssue('malformed_json');}
    signalGroup('SIGKILL');
    let cleanupVerified=false;
    if(child.pid) {
      const deadline=Date.now()+2000;
      while(groupMembers(child.pid)>0 && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,50));
      cleanupVerified=groupMembers(child.pid)===0;
      if(!cleanupVerified) reason='output_limit';
    }
    this.active.delete(id);
    return {exitCode:exit.code,signal:exit.signal,reason,terminal,success,workerId,cleanupVerified};
  }
}
