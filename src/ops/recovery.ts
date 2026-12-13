import Database from 'better-sqlite3';
import { processStart,workerAlive } from '../runner/supervisor.js';

interface Row {id:string;state:string;worker_id:string|null;}
function row(db:Database.Database,id:string){return db.prepare('SELECT id,state,worker_id FROM tasks WHERE id=?').get(id) as Row|undefined;}
function staleGateway(db:Database.Database){
  const lock=db.prepare('SELECT owner,heartbeat_at,owner_pid,owner_start FROM scheduler_lock WHERE id=1').get() as {owner:string|null;heartbeat_at:string|null;owner_pid:number|null;owner_start:string|null};
  if(lock.owner&&(!lock.owner_pid||!lock.owner_start||processStart(lock.owner_pid)===lock.owner_start))throw new Error('gateway process identity still active or unverified');
  if(lock.owner&&lock.heartbeat_at&&Date.now()-Date.parse(lock.heartbeat_at)<10000)throw new Error('gateway heartbeat is active; stop Gateway before recovery');
}
export function inspectRecovery(db:Database.Database,id:string){
  const task=row(db,id);if(!task)throw new Error('task missing');
  const [pidText,start]=task.worker_id?.split(':')??[];const pid=Number(pidText);
  return {taskId:id,state:task.state,workerRecorded:!!task.worker_id,leaderMatches:Number.isSafeInteger(pid)&&pid>0&&!!start&&processStart(pid)===start,groupAlive:workerAlive(task.worker_id)};
}
function finalize(db:Database.Database,id:string){
  db.transaction(()=>{
    const task=row(db,id);
    if(!task||!['running','cancelling'].includes(task.state))throw new Error('task is not active');
    if(workerAlive(task.worker_id)!==false)throw new Error('worker cleanup unverified');
    db.prepare("UPDATE tasks SET state='interrupted',finished_at=?,stop_reason='operator_recovery',version=version+1 WHERE id=? AND state IN ('running','cancelling')").run(new Date().toISOString(),id);
    db.prepare("UPDATE execution_owner SET kind=NULL,owner_id=NULL,acquired_at=NULL,generation=generation+1 WHERE id=1 AND kind='task' AND owner_id=?").run(id);
    db.prepare('INSERT INTO audit(actor,action,target_id,outcome,created_at) VALUES(?,?,?,?,?)').run('operator','recovery.confirm-stopped',id,'ok',new Date().toISOString());
  })();
}
export function confirmStopped(db:Database.Database,id:string){staleGateway(db);finalize(db,id);}
export async function terminateVerified(db:Database.Database,id:string){
  staleGateway(db);
  const task=row(db,id);if(!task||!['running','cancelling'].includes(task.state))throw new Error('task is not active');
  const [pidText,start]=task.worker_id?.split(':')??[];const pid=Number(pidText);
  if(!Number.isSafeInteger(pid)||pid<=0||!start||processStart(pid)!==start)throw new Error('worker identity unverified; refusing signal');
  const signal=(name:NodeJS.Signals)=>{try{process.kill(-pid,name);}catch{/* already gone */}};
  signal('SIGTERM');
  const grace=Date.now()+1500;
  while(workerAlive(task.worker_id)!==false&&Date.now()<grace)await new Promise(r=>setTimeout(r,50));
  if(workerAlive(task.worker_id)!==false)signal('SIGKILL');
  const deadline=Date.now()+3000;
  while(workerAlive(task.worker_id)!==false&&Date.now()<deadline)await new Promise(r=>setTimeout(r,50));
  if(workerAlive(task.worker_id)!==false)throw new Error('worker cleanup unverified');
  finalize(db,id);
}
