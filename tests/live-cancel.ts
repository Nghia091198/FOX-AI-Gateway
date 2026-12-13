import { existsSync,realpathSync,readFileSync,readdirSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { openStore } from '../src/db/index.js';
import { Core } from '../src/core.js';
import { workerAlive } from '../src/runner/supervisor.js';
import type { Config } from '../src/config.js';
import type { Engine } from '../src/types.js';

const arg=process.argv[2];
if(!arg)throw new Error('usage: npm run test:live-cancel -- /tmp/fox-gateway-live-XXXXXX/project');
const workspace=realpathSync(arg);
if(!workspace.startsWith('/tmp/fox-gateway-live-')||!existsSync(join(workspace,'.git')))throw new Error('dedicated Git workspace under /tmp/fox-gateway-live-* required');
const root=dirname(workspace);
const config:Config={token:'cancel-only-token'.repeat(3),root,dbPath:join(root,`cancel-${Date.now()}.sqlite`),port:0,
  binaries:{kiro:realpathSync(process.env.KIRO_BINARY??'/home/nghia/.local/bin/kiro-cli'),codex:realpathSync(process.env.CODEX_BINARY??'/home/nghia/.local/bin/codex')},
  codexModelsToken:undefined,rawEventKey:undefined,isolation:null};
const store=openStore(config.dbPath),core=new Core(store,config);
const project=core.registerProject({slug:'cancel-test',name:'Cancel test',path:workspace});
const wait=async(fn:()=>boolean,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){if(fn())return;await new Promise(r=>setTimeout(r,25));}throw new Error('live cancel wait timeout');};
function descendants(pid:number){
  const rows=new Map<number,{parent:number;start:string}>();
  for(const entry of readdirSync('/proc'))if(/^\d+$/.test(entry))try{
    const stat=readFileSync(`/proc/${entry}/stat`,'utf8');const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
    rows.set(Number(entry),{parent:Number(fields[1]),start:fields[19]??''});
  }catch{/* exited */}
  const found=new Map<number,string>(),front=[pid];
  while(front.length){const current=front.pop()!;for(const [id,row] of rows)if(row.parent===current){found.set(id,row.start);front.push(id);}}
  return found;
}
function goneOrZombie(pid:number,start:string){
  try {const stat=readFileSync(`/proc/${pid}/stat`,'utf8');const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');return fields[19]!==start||fields[0]==='Z';}
  catch{return true;}
}
core.start();
try {
  for(const engine of ['kiro','codex'] as const satisfies readonly Engine[]) {
    const task=core.enqueue({projectId:project.id,engine,prompt:'Write a detailed explanation of the first 1000 positive integers, one by one. Do not use tools.',permissionMode:'read-only',timeoutMs:60000});
    await wait(()=>!!core.task(task.id)?.worker_id&&!!core.task(task.id)?.session_id||core.task(task.id)?.state==='completed');
    const current=core.task(task.id)!;
    if(current.state==='completed')throw new Error(`${engine} completed before cancellation could be tested`);
    const worker=current.worker_id!;const pid=Number(worker.split(':')[0]);const children=descendants(pid);
    core.cancel(task.id);await wait(()=>core.task(task.id)?.state==='cancelled');
    await wait(()=>[...children].every(([id,start])=>goneOrZombie(id,start)),3000);
    const cleaned=[...children].every(([id,start])=>goneOrZombie(id,start));
    const events=core.events.list(task.id).map(row=>JSON.parse(row.payload_json).type as string);
    const result={engine,state:core.task(task.id)?.state,sessionMapped:!!core.task(task.id)?.session_id,partialEvents:events.length,usageKnown:core.usage(task.id).length>0,workerGone:workerAlive(worker)===false,descendantsObserved:children.size,descendantsGone:cleaned};
    process.stdout.write(JSON.stringify(result)+'\n');
    if(result.state!=='cancelled'||!result.sessionMapped||!result.workerGone||!result.descendantsGone||result.partialEvents<2)throw new Error(`${engine} live cancellation failed`);
  }
} finally {await core.stop();store.sqlite.close();}
