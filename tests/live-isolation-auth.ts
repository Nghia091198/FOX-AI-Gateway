import { existsSync,mkdirSync,realpathSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { openStore } from '../src/db/index.js';
import { Core } from '../src/core.js';
import type { Config } from '../src/config.js';

const arg=process.argv[2];if(!arg)throw new Error('usage: npm run test:live-isolation -- /tmp/fox-gateway-live-XXXXXX/project');
const workspace=realpathSync(arg);if(!workspace.startsWith('/tmp/fox-gateway-live-')||!existsSync(join(workspace,'.git')))throw new Error('dedicated Git workspace required');
const root=dirname(workspace),workerHomeRoot=join(root,'isolated-homes');
mkdirSync(workerHomeRoot,{mode:0o700,recursive:true});for(const engine of ['kiro','codex'])mkdirSync(join(workerHomeRoot,engine),{mode:0o700,recursive:true});
const config:Config={token:'isolation-test-token'.repeat(2),root,dbPath:join(root,`isolation-${Date.now()}.sqlite`),port:0,
  binaries:{kiro:realpathSync('/home/nghia/.local/bin/kiro-cli'),codex:realpathSync('/home/nghia/.local/bin/codex')},codexModelsToken:undefined,rawEventKey:undefined,
  isolation:{binary:realpathSync('/usr/bin/bwrap'),workerHomeRoot}};
const store=openStore(config.dbPath),core=new Core(store,config),project=core.registerProject({slug:'isolated',name:'Isolated',path:workspace});
const wait=async(id:string)=>{for(let i=0;i<100;i++){const t=core.task(id);if(t&&['completed','failed','interrupted','timed_out','cancelled'].includes(t.state))return t;await new Promise(r=>setTimeout(r,250));}throw new Error('isolated task wait timeout');};
core.start();
try {for(const engine of ['kiro','codex'] as const){const task=core.enqueue({projectId:project.id,engine,prompt:'Reply OK. Do not use tools.',permissionMode:'read-only',timeoutMs:20000});const result=await wait(task.id);
  process.stdout.write(JSON.stringify({engine,state:result.state,sessionMapped:!!result.session_id,stopReason:result.stop_reason,eventTypes:core.events.list(task.id).map(row=>JSON.parse(row.payload_json).type)})+'\n');
}}finally{await core.stop();store.sqlite.close();}
