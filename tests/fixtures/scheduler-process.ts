import { openStore } from '../../src/db/index.js';
import { Core } from '../../src/core.js';
import type { Config } from '../../src/config.js';

const root=process.env.FOX_DRILL_ROOT,dbPath=process.env.FOX_DRILL_DB,mock=process.env.FOX_DRILL_MOCK;
if(!root||!dbPath||!mock)throw new Error('missing drill configuration');
const config:Config={token:'drill-only-token'.repeat(3),root,dbPath,port:0,binaries:{kiro:mock,codex:mock},codexModelsToken:undefined,rawEventKey:undefined,isolation:null};
const store=openStore(dbPath),core=new Core(store,config);
core.start();process.stdout.write(`READY ${core.status().status}\n`);
process.once('SIGTERM',()=>{void (async()=>{await core.stop();store.sqlite.close();process.exit(0);})().catch(()=>process.exit(2));});
