import { describe,it,expect,afterEach } from 'vitest';
import { mkdtempSync,mkdirSync,rmSync,existsSync,writeFileSync,symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { openStore } from '../src/db/index.js';
import { backupStore,restoreBackup } from '../src/db/backup.js';
import { Core } from '../src/core.js';
import type { Config } from '../src/config.js';
import { loadConfig } from '../src/config.js';
import type { TmuxPort,TmuxState } from '../src/terminals/index.js';
import { bubblewrapInvocation } from '../src/isolation/bubblewrap.js';
import { createApi } from '../src/api.js';
import { confirmStopped,terminateVerified } from '../src/ops/recovery.js';

const dirs:string[]=[],cores:Core[]=[];
class FakeTmux implements TmuxPort {
  state:TmuxState|null={id:'$12',created:'100',attached:false,name:'test'};
  typed:string[]=[];interrupts=0;
  async inspect(id:string){return id===this.state?.id?this.state:null;}
  async capture(){return 'token=syntheticsecret123456789\n';}
  async typeLiteral(_id:string,text:string){this.typed.push(text);}
  async interrupt(){this.interrupts++;}
}
function setup(){
  const dir=mkdtempSync(join(tmpdir(),'fox-hardening-'));dirs.push(dir);
  const root=join(dir,'root'),workspace=join(root,'project');mkdirSync(root);mkdirSync(workspace);
  const mock=resolve('tests/fixtures/mock-engine.cjs');
  const config:Config={token:'q'.repeat(40),root,dbPath:join(dir,'db.sqlite'),port:0,binaries:{kiro:mock,codex:mock},codexModelsToken:undefined,rawEventKey:undefined,isolation:null};
  const store=openStore(config.dbPath),tmux=new FakeTmux(),core=new Core(store,config,tmux);cores.push(core);
  const project=core.registerProject({slug:'project',name:'Project',path:workspace});
  return {dir,root,workspace,store,core,tmux,project};
}
afterEach(async()=>{for(const core of cores.splice(0)){await core.stop();core.store.sqlite.close();}for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const wait=async(fn:()=>boolean)=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,30));}throw new Error('timeout');};
describe('Phase 1.1 hardening',()=>{
  it('gives a registered terminal exclusive ownership and resumes queue after verified release',async()=>{
    const {core,tmux,project}=setup();
    await core.terminals.register('$12',project.id);
    const task=core.enqueue({projectId:project.id,engine:'codex',prompt:'ok',permissionMode:'read-only',timeoutMs:3000});
    core.start();await new Promise(r=>setTimeout(r,300));
    expect(core.task(task.id)?.state).toBe('queued');expect(core.terminals.ownership()).toMatchObject({kind:'terminal',owner_id:'$12'});
    expect(core.terminals.registered().map(x=>x.id)).toEqual(['$12']);
    expect((await core.terminals.inspect('$12'))?.present).toBe(true);
    expect((await core.terminals.capture('$12'))).not.toContain('syntheticsecret123456789');
    await expect(core.terminals.typeLiteral('$12','echo dangerous')).rejects.toThrow('not authorized');
    expect(tmux.typed).toHaveLength(0);
    core.terminals.release('$12');await wait(()=>core.task(task.id)?.state==='completed');
    expect(core.terminals.ownership().kind).toBe(null);
  });
  it('reconciles missing or replaced tmux identity without killing it',async()=>{
    const {core,tmux,project}=setup();await core.terminals.register('$12',project.id);
    tmux.state={id:'$12',created:'200',attached:true,name:'reused'};
    expect((await core.terminals.inspect('$12'))?.present).toBe(false);
    expect((await core.terminals.reconcile('$12'))?.state).toBe('interrupted');
    expect(core.terminals.ownership().kind).toBe(null);expect(tmux.interrupts).toBe(0);
  });
  it('rejects terminal input injection and only types literal text after internal permission',async()=>{
    const {core,tmux,project,store}=setup();await core.terminals.register('$12',project.id);
    store.sqlite.prepare('UPDATE terminal_sessions SET allow_input=1 WHERE id=?').run('$12');
    await expect(core.terminals.typeLiteral('$12','echo ok\nrm -rf anything')).rejects.toThrow('unsafe terminal input');
    await expect(core.terminals.typeLiteral('$12','hello')).resolves.toBeUndefined();
    await core.terminals.interrupt('$12');
    expect(tmux.typed).toEqual(['hello']);expect(tmux.interrupts).toBe(1);
  });
  it('creates a consistent online backup and restores into a different private directory',async()=>{
    const {core,store,dir,project}=setup();
    const backupDir=join(dir,'backups'),restoreDir=join(dir,'restored');mkdirSync(backupDir,{mode:0o700});mkdirSync(restoreDir,{mode:0o700});
    const backup=join(backupDir,'snapshot.sqlite'),restored=join(restoreDir,'gateway.sqlite');
    core.enqueue({projectId:project.id,engine:'codex',prompt:'before',permissionMode:'read-only',timeoutMs:1000});
    await backupStore(store,backup);
    core.enqueue({projectId:project.id,engine:'codex',prompt:'after',permissionMode:'read-only',timeoutMs:1000});
    restoreBackup(backup,restored);expect(existsSync(restored)).toBe(true);
    const copy=openStore(restored);
    try {expect((copy.sqlite.prepare('SELECT count(*) n FROM tasks').get() as {n:number}).n).toBe(1);expect(copy.sqlite.pragma('integrity_check',{simple:true})).toBe('ok');}
    finally {copy.sqlite.close();}
    expect(()=>restoreBackup(backup,restored)).toThrow('already exists');
  });
  it('builds distinct filesystem policies while rejecting untrusted project configuration',()=>{
    const {dir,workspace}=setup();const home=join(dir,'worker-home');mkdirSync(home,{mode:0o700});
    const base={invocation:{binary:'/usr/bin/sh',argv:['-c','true'],cwd:workspace},workspace,workerHome:home,network:'none' as const,bwrapBinary:'/usr/bin/bwrap'};
    const read=bubblewrapInvocation({...base,mode:'read-only'}).argv;
    const write=bubblewrapInvocation({...base,mode:'workspace-write'}).argv;
    expect(read.slice(read.indexOf(workspace)-1,read.indexOf(workspace)+2)[0]).toBe('--ro-bind');
    expect(write.slice(write.indexOf(workspace)-1,write.indexOf(workspace)+2)[0]).toBe('--bind');
    expect(read).not.toContain('/home/nghia');
    mkdirSync(join(workspace,'.codex'));
    expect(()=>bubblewrapInvocation({...base,mode:'workspace-write'})).toThrow('untrusted project engine configuration');
    rmSync(join(workspace,'.codex'),{recursive:true});
    writeFileSync(join(workspace,'.mcp.json'),'{}');
    expect(()=>bubblewrapInvocation({...base,mode:'workspace-write'})).toThrow('untrusted project engine configuration');
    rmSync(join(workspace,'.mcp.json'));
    symlinkSync('/home/worker/.codex',join(workspace,'.codex'));
    expect(()=>bubblewrapInvocation({...base,mode:'workspace-write'})).toThrow('untrusted project engine configuration');
    rmSync(join(workspace,'.codex'));
    mkdirSync(join(workspace,'.git','hooks'),{recursive:true});writeFileSync(join(workspace,'.git','hooks','pre-commit'),'#!/bin/sh\n');
    expect(()=>bubblewrapInvocation({...base,mode:'workspace-write'})).toThrow('untrusted project hook');
  });
  it('keeps database and worker credentials outside registered project roots',()=>{
    const {dir,root,workspace}=setup();const mock=resolve('tests/fixtures/mock-engine.cjs');
    const env={GATEWAY_TOKEN:'x'.repeat(40),GATEWAY_PROJECT_ROOT:root,GATEWAY_DB:join(workspace,'gateway.sqlite'),KIRO_BINARY:mock,CODEX_BINARY:mock};
    expect(()=>loadConfig(env)).toThrow('database may not be inside project root');
    const home=join(root,'worker-homes');mkdirSync(home,{mode:0o700});
    expect(()=>loadConfig({...env,GATEWAY_DB:join(dir,'gateway.sqlite'),GATEWAY_BWRAP_BINARY:'/usr/bin/bwrap',GATEWAY_WORKER_HOME_ROOT:home})).toThrow('worker homes and project root must be separate');
  });
  it('bounds SSE subscriber count',()=>{
    const {core,project}=setup();const task=core.enqueue({projectId:project.id,engine:'codex',prompt:'x',permissionMode:'read-only',timeoutMs:1000});
    const releases=Array.from({length:32},()=>core.events.subscribe(task.id,()=>{}));
    expect(()=>core.events.subscribe(task.id,()=>{})).toThrow('subscriber_limit');
    const other=Array.from({length:4},(_,i)=>core.enqueue({projectId:project.id,engine:'codex',prompt:`x${i}`,permissionMode:'read-only',timeoutMs:1000}).id);
    for(const id of other.slice(0,3))for(let i=0;i<32;i++)releases.push(core.events.subscribe(id,()=>{}));
    expect(()=>core.events.subscribe(other[3]!,()=>{})).toThrow('subscriber_limit');
    releases.forEach(fn=>fn());
  });
  it('denies explicit Codex model until Responses compatibility is verified',()=>{
    const {core,project,store}=setup();
    store.sqlite.prepare('INSERT INTO models VALUES(?,?,?,?,?)').run('codex','candidate','candidate',JSON.stringify({responsesVerified:false}),new Date().toISOString());
    const input={projectId:project.id,engine:'codex' as const,model:'candidate',prompt:'hello',permissionMode:'read-only' as const,timeoutMs:1000};
    expect(()=>core.enqueue(input)).toThrow('model_unverified');
    store.sqlite.prepare("UPDATE models SET metadata_json=? WHERE engine='codex' AND model_id='candidate'").run(JSON.stringify({responsesVerified:true}));
    expect(core.enqueue(input).state).toBe('queued');
  });
  it('refuses operator signals without matching worker identity',async()=>{
    const {core,project,store}=setup();
    const task=core.enqueue({projectId:project.id,engine:'codex',prompt:'x',permissionMode:'read-only',timeoutMs:1000});
    store.sqlite.prepare("UPDATE tasks SET state='running',worker_id=? WHERE id=?").run(`${process.pid}:wrong-start`,task.id);
    await expect(terminateVerified(store.sqlite,task.id)).rejects.toThrow('identity unverified');
    store.sqlite.prepare('UPDATE tasks SET worker_id=NULL WHERE id=?').run(task.id);
    expect(()=>confirmStopped(store.sqlite,task.id)).toThrow('cleanup unverified');
  });
  it('reconnects SSE from the last persisted sequence without gaps',async()=>{
    const {core,project}=setup();const task=core.enqueue({projectId:project.id,engine:'codex',prompt:'x',permissionMode:'read-only',timeoutMs:1000});
    for(let i=1;i<=3;i++)core.events.append(task,{type:'message.delta',data:{text:String(i)}});
    const app=createApi(core),address=await app.listen({host:'127.0.0.1',port:0});
    const read=async(after:number,last:number)=>{
      const abort=new AbortController();
      const response=await fetch(`${address}/tasks/${task.id}/events`,{headers:{authorization:`Bearer ${core.config.token}`,'Last-Event-ID':String(after)},signal:abort.signal});
      const reader=response.body!.getReader();let body='';
      while(!body.includes(`id: ${last}\n`)){const chunk=await reader.read();if(chunk.done)break;body+=new TextDecoder().decode(chunk.value);}
      abort.abort();return [...body.matchAll(/^id: (\d+)$/gm)].map(x=>Number(x[1]));
    };
    try {
      expect(await read(0,3)).toEqual([1,2,3]);
      for(let i=4;i<=6;i++)core.events.append(task,{type:'message.delta',data:{text:String(i)}});
      expect(await read(3,6)).toEqual([4,5,6]);
    } finally {await app.close();}
  });
});
