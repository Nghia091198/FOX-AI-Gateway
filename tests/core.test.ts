import { describe,it,expect,afterEach } from 'vitest';
import { mkdtempSync,mkdirSync,symlinkSync,chmodSync,existsSync,rmSync,readFileSync } from 'node:fs';
import { createDecipheriv } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { openStore } from '../src/db/index.js';
import { Core } from '../src/core.js';
import { createApi } from '../src/api.js';
import type { Config } from '../src/config.js';
import { codex,kiro } from '../src/adapters/index.js';
import { JsonlFramer } from '../src/runner/framer.js';
import { Supervisor, workerAlive } from '../src/runner/supervisor.js';
import { EventStore } from '../src/events/index.js';
import { safeData } from '../src/security.js';

const mock=resolve('tests/fixtures/mock-engine.cjs');chmodSync(mock,0o755);
const tree=resolve('tests/fixtures/tree.cjs');chmodSync(tree,0o755);
const dirs:string[]=[];const cores:Core[]=[];
function setup(){
  const dir=mkdtempSync(join(tmpdir(),'fox-gateway-test-'));dirs.push(dir);
  const root=join(dir,'root');mkdirSync(root);const workspace=join(root,'project');mkdirSync(workspace);
  const config:Config={token:'x'.repeat(40),root,dbPath:join(dir,'db.sqlite'),port:23100,binaries:{kiro:mock,codex:mock},codexModelsToken:undefined,rawEventKey:undefined};
  const store=openStore(config.dbPath);const core=new Core(store,config);cores.push(core);
  return {dir,root,workspace,config,store,core};
}
afterEach(async()=>{const all=cores.splice(0);for(const c of all)await c.stop();for(const s of new Set(all.map(c=>c.store)))s.sqlite.close();for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const wait=async(fn:()=>boolean)=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,30));}throw new Error('timed out');};
describe('gateway core',()=>{
  it('rejects path escape, disabled project, and mismatched session',()=>{
    const {core,root,workspace,dir,store}=setup();
    const outside=join(dir,'outside');mkdirSync(outside);symlinkSync(outside,join(root,'escape'));
    expect(()=>core.registerProject({slug:'bad',name:'bad',path:join(root,'escape')})).toThrow();
    const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const p2=join(root,'two');mkdirSync(p2);const other=core.registerProject({slug:'two',name:'two',path:p2});
    store.sqlite.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?)').run('s',other.id,'codex','native',null,null,'active',new Date().toISOString(),new Date().toISOString());
    expect(()=>core.enqueue({projectId:p.id,engine:'codex',sessionId:'s',prompt:'x',permissionMode:'read-only',timeoutMs:1000})).toThrow('session_mismatch');
    store.sqlite.prepare('UPDATE projects SET enabled=0 WHERE id=?').run(p.id);
    expect(()=>core.enqueue({projectId:p.id,engine:'codex',prompt:'x',permissionMode:'read-only',timeoutMs:1000})).toThrow();
  });
  it('runs one task at a time, preserves queued tasks and idempotency',async()=>{
    const {core,workspace,config,store}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const a=core.enqueue({projectId:p.id,engine:'codex',prompt:'slow',permissionMode:'read-only',timeoutMs:3000,idempotencyKey:'k'});
    expect(core.enqueue({projectId:p.id,engine:'codex',prompt:'slow',permissionMode:'read-only',timeoutMs:3000,idempotencyKey:'k'}).id).toBe(a.id);
    const b=core.enqueue({projectId:p.id,engine:'codex',prompt:'ok',permissionMode:'read-only',timeoutMs:3000});
    expect(b.state).toBe('queued');core.start();
    await wait(()=>core.task(a.id)?.state==='completed' && core.task(b.id)?.state==='completed').catch(e=>{throw new Error(`${e.message}: ${JSON.stringify(core.tasks())} ${JSON.stringify(core.events.list(a.id))}`);});
    expect(existsSync(join(workspace,'overlap'))).toBe(false);
    expect(core.sessions(p.id)).toHaveLength(2);
    expect(store.sqlite.prepare('SELECT count(*) n FROM usage').get()).toEqual({n:6});
    expect(core.events.list(a.id).map(x=>JSON.parse(x.payload_json).type)).toContain('run.completed');
    expect(config.binaries.codex).toBe(mock);
  });
  it('cancels queued tasks and rejects write',()=>{
    const {core,workspace}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const t=core.enqueue({projectId:p.id,engine:'codex',prompt:'x',permissionMode:'read-only',timeoutMs:1000});
    expect(core.cancel(t.id)?.state).toBe('cancelled');
    expect(()=>core.enqueue({projectId:p.id,engine:'codex',prompt:'x',permissionMode:'workspace-write' as 'read-only',timeoutMs:1000})).toThrow('write_isolation_not_verified');
  });
  it('requires auth and keeps health minimal',async()=>{
    const {core}=setup();const api=createApi(core);
    expect((await api.inject('/health')).json()).toEqual({status:'ok'});
    expect((await api.inject('/projects')).statusCode).toBe(401);
    expect((await api.inject({url:'/projects',headers:{authorization:'Bearer wrong'}})).statusCode).toBe(401);
    expect((await api.inject({url:'/projects',headers:{authorization:`Bearer ${core.config.token}`}})).statusCode).toBe(200);
    await api.close();
  });
  it('frames split UTF8, malformed JSON, and output limits',()=>{
    const values:unknown[]=[],issues:string[]=[];const f=new JsonlFramer(v=>values.push(v),x=>issues.push(x),100,1000);
    const bytes=Buffer.from('{"t":"đ"}\nnot-json\n');f.push(bytes.subarray(0,8));f.push(bytes.subarray(8));f.end();
    expect(values).toEqual([{t:'đ'}]);expect(issues).toEqual(['malformed_json']);
  });
  it('builds observed argv without shell interpolation and parses completion',()=>{
    const prompt='hello $(touch /tmp/never)';
    expect(codex.build({prompt,cwd:'/tmp',model:null,nativeSessionId:'exact'},'/bin/codex').argv).toEqual(['exec','--sandbox','read-only','resume','--json','exact',prompt]);
    expect(kiro.build({prompt,cwd:'/tmp',model:null,nativeSessionId:null},'/bin/kiro').argv).toContain('--trust-tools=');
    expect(codex.parse({type:'turn.completed',usage:{input_tokens:5,cached_input_tokens:2}}).map(x=>x.type)).toEqual(['usage.updated','run.completed']);
    expect(kiro.parse({type:'runFinished',data:{status:'success',finalText:'done'}}).map(x=>x.type)).toEqual(['message.completed','run.completed']);
  });
  it('reads fixture stdout in supervisor',async()=>{
    const {workspace}=setup();const seen:unknown[]=[];const issues:string[]=[];
    const result=await new Supervisor().run('x',{binary:mock,argv:['exec','--json','--sandbox','read-only','ok'],cwd:workspace},2000,x=>{seen.push(x);return {terminal:(x as any).type==='turn.completed',success:true};},x=>issues.push(x),()=>{});
    expect({seen,issues,result}).toMatchObject({issues:[],result:{terminal:true,success:true}});
  });
  it('cancels a running process group including grandchild',async()=>{
    const {workspace}=setup();const runner=new Supervisor();let worker:string|null=null;
    const run=runner.run('tree',{binary:tree,argv:[],cwd:workspace},5000,()=>({}),()=>{},id=>{worker=id;});
    await wait(()=>existsSync(join(workspace,'grandchild.pid')));
    const childPid=Number(readFileSync(join(workspace,'child.pid'),'utf8'));
    const grandchildPid=Number(readFileSync(join(workspace,'grandchild.pid'),'utf8'));
    runner.cancel('tree');const result=await run;
    expect(result.reason).toBe('cancel');expect(workerAlive(worker)).toBe(false);
    expect(()=>process.kill(childPid,0)).toThrow();expect(()=>process.kill(grandchildPid,0)).toThrow();
  });
  it('distinguishes timeout from cancellation',async()=>{
    const {core,workspace}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const t=core.enqueue({projectId:p.id,engine:'codex',prompt:'slow',permissionMode:'read-only',timeoutMs:100});
    core.start();await wait(()=>core.task(t.id)?.state==='timed_out');
    expect(core.task(t.id)?.stop_reason).toBe('timeout');
  });
  it('preserves queued work through database reopen',async()=>{
    const {core,workspace,config}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const queued=core.enqueue({projectId:p.id,engine:'codex',prompt:'ok',permissionMode:'read-only',timeoutMs:3000});
    await core.stop();core.store.sqlite.close();cores.splice(cores.indexOf(core),1);
    const store=openStore(config.dbPath),second=new Core(store,config);cores.push(second);second.start();
    await wait(()=>second.task(queued.id)?.state==='completed');
  });
  it('interrupts a stale running task without replay',()=>{
    const {core,workspace,store}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const t=core.enqueue({projectId:p.id,engine:'codex',prompt:'x',permissionMode:'read-only',timeoutMs:1000});
    store.sqlite.prepare("UPDATE tasks SET state='running',worker_id='99999999:1' WHERE id=?").run(t.id);
    core.start();expect(core.task(t.id)?.state).toBe('interrupted');
  });
  it('cancels a running task and retains partial events',async()=>{
    const {core,workspace}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const t=core.enqueue({projectId:p.id,engine:'codex',prompt:'slow',permissionMode:'read-only',timeoutMs:3000});
    core.start();await wait(()=>core.task(t.id)?.worker_id!==null && core.events.list(t.id).length>0);
    core.cancel(t.id);await wait(()=>core.task(t.id)?.state==='cancelled');
    expect(core.events.list(t.id).map(x=>JSON.parse(x.payload_json).type)).toContain('run.cancelled');
    expect(existsSync(join(workspace,'active'))).toBe(true);
  });
  it('keeps raw vendor events encrypted when explicitly enabled',()=>{
    const {core,workspace,store,config}=setup();config.rawEventKey='ab'.repeat(32);
    const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const t=core.enqueue({projectId:p.id,engine:'codex',prompt:'x',permissionMode:'read-only',timeoutMs:1000});
    const events=new EventStore(store,config.rawEventKey);
    events.appendRaw(t.id,{type:'vendor',token:'SECRET123'});
    const row=store.sqlite.prepare('SELECT * FROM raw_events').get() as {ciphertext:Buffer;iv:Buffer;tag:Buffer};
    expect(row.ciphertext.toString('utf8')).not.toContain('SECRET123');
    const decrypt=createDecipheriv('aes-256-gcm',Buffer.from(config.rawEventKey,'hex'),row.iv);decrypt.setAuthTag(row.tag);
    expect(JSON.parse(Buffer.concat([decrypt.update(row.ciphertext),decrypt.final()]).toString())).toEqual({type:'vendor',token:'SECRET123'});
  });
  it('replays SSE events after Last-Event-ID without gaps',async()=>{
    const {core,workspace}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const t=core.enqueue({projectId:p.id,engine:'codex',prompt:'x',permissionMode:'read-only',timeoutMs:1000});
    for(let i=0;i<501;i++)core.events.append(t,{type:'message.delta',data:{text:String(i)}});
    const app=createApi(core);const address=await app.listen({host:'127.0.0.1',port:0});
    const abort=new AbortController();const response=await fetch(`${address}/tasks/${t.id}/events`,{headers:{authorization:`Bearer ${core.config.token}`,'Last-Event-ID':'250'},signal:abort.signal});
    let body='';const reader=response.body!.getReader();
    while(!body.includes('id: 501\n')) {const x=await reader.read();if(x.done)break;body+=new TextDecoder().decode(x.value);}
    abort.abort();await app.close();
    const ids=[...body.matchAll(/^id: (\d+)$/gm)].map(x=>Number(x[1]));
    expect(ids).toEqual(Array.from({length:251},(_,i)=>i+251));
  });
  it('discovers Kiro model envelopes and rejects unknown model IDs',async()=>{
    const {core,workspace}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const app=createApi(core);const response=await app.inject({url:'/models?engine=kiro',headers:{authorization:`Bearer ${core.config.token}`}});
    expect(response.json()).toMatchObject({stale:false,models:[{model_id:'mock-model'}]});
    expect(()=>core.enqueue({projectId:p.id,engine:'kiro',model:'unknown',prompt:'x',permissionMode:'read-only',timeoutMs:1000})).toThrow('model_not_discovered');
    await app.close();
  });
  it('deduplicates Kiro session and usage snapshots',async()=>{
    const {core,workspace,store}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const t=core.enqueue({projectId:p.id,engine:'kiro',prompt:'hello',permissionMode:'read-only',timeoutMs:3000});
    core.start();await wait(()=>core.task(t.id)?.state==='completed');
    const types=core.events.list(t.id).map(x=>JSON.parse(x.payload_json).type);
    expect(types.filter(x=>x==='session.identified')).toHaveLength(1);
    expect(types.filter(x=>x==='usage.updated')).toHaveLength(1);
    expect(core.usage(t.id)).toEqual([{unit:'credits',metric:'credits',value:0.1}]);
    expect(store.sqlite.prepare('SELECT count(*) n FROM raw_events').get()).toEqual({n:0});
  });
  it('keeps a successful turn after one tool failure and marks missing terminal interrupted',async()=>{
    const {core,workspace}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const a=core.enqueue({projectId:p.id,engine:'codex',prompt:'tool-failure',permissionMode:'read-only',timeoutMs:3000});
    const b=core.enqueue({projectId:p.id,engine:'codex',prompt:'no-terminal',permissionMode:'read-only',timeoutMs:3000});
    core.start();await wait(()=>core.task(a.id)?.state==='completed'&&core.task(b.id)?.state==='interrupted');
    expect(core.events.list(a.id).map(x=>JSON.parse(x.payload_json).type)).toContain('tool.failed');
    expect(core.events.list(a.id).map(x=>JSON.parse(x.payload_json).type)).toContain('tool.completed');
  });
  it('refuses a second active scheduler and blocks uncertain restart ownership',()=>{
    const {core,workspace,config,store}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    core.start();const duplicate=new Core(store,config);cores.push(duplicate);
    expect(()=>duplicate.start()).toThrow('another gateway instance is active');
    const queued=core.enqueue({projectId:p.id,engine:'codex',prompt:'ok',permissionMode:'read-only',timeoutMs:3000});
    expect(queued.state).toBe('queued');
  });
  it('holds the queue if a restarted worker cannot be proved gone',()=>{
    const {core,workspace,store}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const active=core.enqueue({projectId:p.id,engine:'codex',prompt:'x',permissionMode:'read-only',timeoutMs:1000});
    const queued=core.enqueue({projectId:p.id,engine:'codex',prompt:'ok',permissionMode:'read-only',timeoutMs:1000});
    store.sqlite.prepare("UPDATE tasks SET state='running',worker_id=NULL WHERE id=?").run(active.id);
    core.start();expect(core.status().status).toBe('blocked');expect(core.task(queued.id)?.state).toBe('queued');
  });
  it('removes configured and common secrets from normalized payloads',()=>{
    const secret='opaque-private-value';
    expect(safeData({text:`hello ${secret} Bearer abcdefghij`,token:'hidden'},[secret])).toEqual({text:'hello [REDACTED] [REDACTED]'});
  });
  it('handles malformed JSON, stderr, nonzero exit and oversized output',async()=>{
    const {core,workspace}=setup();const p=core.registerProject({slug:'one',name:'one',path:workspace});
    const ids=['malformed','stderr','nonzero','oversize'].map(prompt=>core.enqueue({projectId:p.id,engine:'codex',prompt,permissionMode:'read-only',timeoutMs:3000}).id);
    core.start();await wait(()=>ids.every(id=>['completed','failed','timed_out'].includes(core.task(id)?.state??'')));
    expect(ids.map(id=>core.task(id)?.state)).toEqual(['completed','completed','failed','failed']);
    expect(core.events.list(ids[0]!).map(x=>JSON.parse(x.payload_json).data.code)).toContain('malformed_json');
    expect(core.events.list(ids[1]!).map(x=>JSON.parse(x.payload_json).data.code)).toContain('stderr');
    expect(core.task(ids[3]!)?.stop_reason).toBe('output_limit');
  });
});
