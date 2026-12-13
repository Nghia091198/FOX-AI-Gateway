import { spawn,type ChildProcess } from 'node:child_process';
import { mkdtempSync,mkdirSync,existsSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { openStore } from '../src/db/index.js';
import { Core } from '../src/core.js';
import { workerAlive } from '../src/runner/supervisor.js';
import { terminateVerified } from '../src/ops/recovery.js';
import type { Config } from '../src/config.js';

const dir=mkdtempSync(join(tmpdir(),'fox-crash-drill-'));
const root=join(dir,'root'),workspace=join(root,'project'),dbPath=join(dir,'gateway.sqlite'),mock=resolve('tests/fixtures/mock-engine.cjs');
mkdirSync(root);mkdirSync(workspace);
const config:Config={token:'drill-only-token'.repeat(3),root,dbPath,port:0,binaries:{kiro:mock,codex:mock},codexModelsToken:undefined,rawEventKey:undefined,isolation:null};
const store=openStore(dbPath),prep=new Core(store,config);
const project=prep.registerProject({slug:'drill',name:'Drill',path:workspace});
const first=prep.enqueue({projectId:project.id,engine:'codex',prompt:'crash-slow',permissionMode:'read-only',timeoutMs:90000});
const queued=prep.enqueue({projectId:project.id,engine:'codex',prompt:'ok',permissionMode:'read-only',timeoutMs:5000});
const children:ChildProcess[]=[];
const wait=async(fn:()=>boolean,ms=10000)=>{const until=Date.now()+ms;while(Date.now()<until){if(fn())return;await new Promise(r=>setTimeout(r,50));}throw new Error('drill timeout');};
function start(){
  const child=spawn(process.execPath,['--import','tsx','tests/fixtures/scheduler-process.ts'],{
    cwd:resolve('.'),shell:false,stdio:['ignore','pipe','pipe'],
    env:{HOME:process.env.HOME,PATH:process.env.PATH,FOX_DRILL_ROOT:root,FOX_DRILL_DB:dbPath,FOX_DRILL_MOCK:mock} as NodeJS.ProcessEnv
  });children.push(child);
  let output='',stderr='';child.stdout?.on('data',(x:Buffer)=>output+=x.toString());child.stderr?.on('data',(x:Buffer)=>stderr+=x.toString().slice(0,500));
  return {child,ready:async()=>{await wait(()=>output.includes('READY')||child.exitCode!==null||child.signalCode!==null);return output.trim();},exit:async()=>{await wait(()=>child.exitCode!==null||child.signalCode!==null);return {code:child.exitCode,signal:child.signalCode,stderr};}};
}
try {
  const one=start();if(!(await one.ready()).includes('READY ok'))throw new Error('first scheduler did not start');
  await wait(()=>prep.task(first.id)?.state==='running'&&!!prep.task(first.id)?.worker_id);
  const rival=start();const contested=await rival.exit();if(contested.code===0)throw new Error('second scheduler incorrectly started');
  const worker=prep.task(first.id)!.worker_id;
  one.child.kill('SIGKILL');await one.exit();
  if(workerAlive(worker)!==true)throw new Error('expected orphan worker after Gateway crash');
  await new Promise(r=>setTimeout(r,10500));
  const restart=start();if(!(await restart.ready()).includes('READY blocked'))throw new Error('restart did not block on live worker');
  if(prep.task(queued.id)?.state!=='queued')throw new Error(`queued task changed while orphan existed: ${prep.task(queued.id)?.state}, first=${prep.task(first.id)?.state}, workerAlive=${workerAlive(worker)}`);
  restart.child.kill('SIGTERM');const stopped=await restart.exit();if(stopped.code!==0)throw new Error('restarted scheduler did not stop cleanly');
  await terminateVerified(store.sqlite,first.id);
  if(prep.task(first.id)?.state!=='interrupted'||workerAlive(worker)!==false)throw new Error('operator recovery failed');
  const final=start();if(!(await final.ready()).includes('READY ok'))throw new Error('final scheduler did not start');
  await wait(()=>prep.task(queued.id)?.state==='completed');
  final.child.kill('SIGTERM');await final.exit();
  process.stdout.write(JSON.stringify({contentionRejected:contested.code!==0,crashWorkerRetained:true,restartBlocked:true,operatorRecovery:true,queuedCompleted:true})+'\n');
} finally {
  for(const child of children)if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  const worker=prep.task(first.id)?.worker_id;
  if(workerAlive(worker)===true&&worker){const pid=Number(worker.split(':')[0]);try{process.kill(-pid,'SIGKILL');}catch{/* fixture cleanup */}}
  store.sqlite.close();if(existsSync(dir))rmSync(dir,{recursive:true,force:true});
}
