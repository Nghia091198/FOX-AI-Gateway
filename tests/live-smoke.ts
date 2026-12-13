import { existsSync,realpathSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { openStore } from '../src/db/index.js';
import { Core } from '../src/core.js';
import type { Config } from '../src/config.js';
import type { Engine } from '../src/types.js';

const arg=process.argv[2];
if(!arg)throw new Error('usage: npm run test:live -- /tmp/fox-gateway-live-XXXXXX/project');
const workspace=realpathSync(arg);
if(!workspace.startsWith('/tmp/fox-gateway-live-') || !existsSync(join(workspace,'.git')))throw new Error('live smoke requires dedicated Git workspace under /tmp/fox-gateway-live-*');
const root=dirname(workspace);
const config:Config={token:'test-token-only-'.repeat(3),root,dbPath:join(root,'gateway-live.sqlite'),port:0,
  binaries:{kiro:realpathSync(process.env.KIRO_BINARY??'/home/nghia/.local/bin/kiro-cli'),codex:realpathSync(process.env.CODEX_BINARY??'/home/nghia/.local/bin/codex')},
  codexModelsToken:undefined,rawEventKey:undefined};
const store=openStore(config.dbPath),core=new Core(store,config);
const project=core.registerProject({slug:'live-test',name:'Live test',path:workspace});
core.start();
async function wait(id:string){for(let i=0;i<160;i++){const t=core.task(id);if(t&&['completed','failed','timed_out','interrupted','cancelled'].includes(t.state))return t;await new Promise(r=>setTimeout(r,500));}throw new Error('live task wait timeout');}
async function run(engine:Engine,sessionId:string|undefined,prompt:string){const t=core.enqueue({projectId:project.id,engine,sessionId,prompt,permissionMode:'read-only',timeoutMs:45000});return wait(t.id);}
try {
  for(const engine of ['kiro','codex'] as const) {
    const marker=engine==='kiro'?'FOX_GATEWAY_KIRO_REF':'FOX_GATEWAY_CODEX_REF';
    const first=await run(engine,undefined,`Reply with exactly ${marker} and do not use tools.`);
    const sessionId=core.task(first.id)?.session_id??undefined;
    const second=sessionId?await run(engine,sessionId,'What exact token did you answer in the previous turn? Reply with only that token.'):undefined;
    const completed=second?core.events.list(second.id).some(row=>{const e=JSON.parse(row.payload_json);return e.type==='message.completed'&&String(e.data.text).includes(marker);}):false;
    process.stdout.write(JSON.stringify({engine,newState:first.state,resumeState:second?.state??null,sessionMapped:!!sessionId,referenceCorrect:completed})+'\n');
    if(first.state!=='completed'||second?.state!=='completed'||!sessionId||!completed)throw new Error(`${engine} live smoke failed`);
  }
} finally {await core.stop();store.sqlite.close();}
