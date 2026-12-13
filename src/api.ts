import Fastify from 'fastify';
import { z, ZodError } from 'zod';
import { authorized } from './security.js';
import type { Core } from './core.js';
import { adapters } from './adapters/index.js';
import type { Engine } from './types.js';
import { spawn } from 'node:child_process';
import { bubblewrapInvocation } from './isolation/bubblewrap.js';
import { join } from 'node:path';
import type { Invocation } from './adapters/index.js';
import { discoverCodexModels } from './models/codex.js';

const id=z.uuid();
const engine=z.enum(['kiro','codex']);
const projectBody=z.object({ slug:z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/), name:z.string().min(1).max(100), path:z.string().min(1) }).strict();
const taskBody=z.object({ projectId:id, engine, model:z.string().regex(/^[A-Za-z0-9._:/-]{1,100}$/).optional(), sessionId:id.optional(), prompt:z.string().min(1).max(100000), permissionMode:z.literal('read-only'), timeoutMs:z.number().int().min(1000).max(3600000).default(120000), idempotencyKey:z.string().min(1).max(128).optional() }).strict();
const params=z.object({id});
const knownErrors=new Set(['workspace must be absolute','workspace outside configured root','write_isolation_not_verified','project_missing_or_disabled','session_mismatch','model_not_discovered','model_unverified','resume_model_override_unverified']);
function errorCode(e:unknown) {if(e instanceof ZodError)return 'invalid_request';return e instanceof Error&&knownErrors.has(e.message)?e.message:'invalid_request';}
async function discoverKiro(invocation:Invocation) {
  return new Promise<unknown>((resolve,reject)=>{
    const child=spawn(invocation.binary,invocation.argv,{cwd:invocation.cwd,shell:false,detached:true,stdio:['ignore','pipe','pipe'],env:{HOME:process.env.HOME,PATH:process.env.PATH} as NodeJS.ProcessEnv});
    let output=''; let bytes=0;
    const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch{/* exited */}};
    const timeout=setTimeout(kill,10000);
    child.stdout?.on('data',(buf:Buffer)=>{bytes+=buf.length;if(bytes>1024*1024)kill();else output+=buf.toString('utf8');});
    child.once('error',reject);
    child.once('close',code=>{clearTimeout(timeout);if(code!==0)reject(new Error('model_discovery_failed'));else {try{resolve(JSON.parse(output));}catch{reject(new Error('model_discovery_invalid_json'));}}});
  });
}
function modelEntries(raw:unknown): Record<string,unknown>[] {
  if(Array.isArray(raw))return raw.flatMap(modelEntries);
  if(!raw||typeof raw!=='object')return [];
  const x=raw as Record<string,unknown>;
  if(typeof x.id==='string'||typeof x.modelId==='string'||typeof x.model_id==='string')return [x];
  return [...modelEntries(x.models),...modelEntries(x.data)];
}
export function createApi(core:Core) {
  const app=Fastify({logger:{redact:['req.headers.authorization','req.body.prompt'],level:'info'},bodyLimit:131072,requestTimeout:30000});
  const rates=new Map<string,{count:number;reset:number}>();
  app.addHook('onRequest',async(req,reply)=>{
    if(req.url==='/health')return;
    const key=req.ip,at=Date.now(),bucket=rates.get(key);
    if(!bucket||bucket.reset<at)rates.set(key,{count:1,reset:at+60000});
    else if(++bucket.count>120){reply.code(429).send({error:'rate_limited'});return;}
    if(!authorized(req.headers.authorization,core.config.token)) {reply.code(401).send({error:'unauthorized'});return;}
  });
  app.get('/health',async(_req,reply)=>{const status=core.status();if(status.status==='blocked')reply.code(503);return {status:status.status};});
  app.get('/projects',async()=>core.projects());
  app.post('/projects',async(req,reply)=>{try{return reply.code(201).send(core.registerProject(projectBody.parse(req.body)));}catch(e){return reply.code(400).send({error:errorCode(e)});}});
  app.get('/projects/:id/sessions',async(req,reply)=>{const p=params.safeParse(req.params);if(!p.success)return reply.code(400).send({error:'invalid_id'});if(!core.project(p.data.id))return reply.code(404).send({error:'not_found'});return core.sessions(p.data.id);});
  app.get('/models',async(req,reply)=>{
    const q=z.object({engine}).safeParse(req.query);if(!q.success)return reply.code(400).send({error:'invalid_engine'});
    const eng=q.data.engine as Engine;
    let refreshed=false;
    if(eng==='kiro') {
      try {
        const base={binary:core.config.binaries.kiro,argv:adapters.kiro.discoverModels(core.config.binaries.kiro).argv,cwd:core.config.root};
        const invocation=core.config.isolation?bubblewrapInvocation({invocation:base,workspace:core.config.root,workerHome:join(core.config.isolation.workerHomeRoot,'kiro'),workerHomeRoot:core.config.isolation.workerHomeRoot,mode:'read-only',network:'host',bwrapBinary:core.config.isolation.binary}):base;
        const raw=await discoverKiro(invocation);
        const arr=modelEntries(raw);
        const at=new Date().toISOString();
        for(const entry of arr) {const x=entry as Record<string,unknown>;const modelId=String(x.id??x.modelId??x.model_id??'');if(modelId)core.store.sqlite.prepare('INSERT OR REPLACE INTO models(engine,model_id,display_name,metadata_json,fetched_at) VALUES(?,?,?,?,?)').run(eng,modelId,String(x.name??x.model_name??modelId),JSON.stringify({}),at);}
        refreshed=arr.length>0;
      } catch {/* stale cache visible */}
    } else if(core.config.codexModelsToken) {
      try {
        const modelIds=await discoverCodexModels(core.config.codexModelsToken);const at=new Date().toISOString();
        for(const modelId of modelIds)core.store.sqlite.prepare("INSERT INTO models(engine,model_id,display_name,metadata_json,fetched_at) VALUES('codex',?,?,?,?) ON CONFLICT(engine,model_id) DO UPDATE SET display_name=excluded.display_name,fetched_at=excluded.fetched_at").run(modelId,modelId,JSON.stringify({responsesVerified:false}),at);
        refreshed=true;
      } catch {/* stale cache visible */}
    }
    const rows=(core.store.sqlite.prepare('SELECT * FROM models WHERE engine=? ORDER BY model_id').all(eng) as {metadata_json:string}[]).map(row=>({...row,responsesVerified:eng==='codex'?JSON.parse(row.metadata_json).responsesVerified===true:null}));
    return {models:rows,stale:!refreshed};
  });
  app.post('/tasks',async(req,reply)=>{try{return reply.code(201).send(core.enqueue(taskBody.parse(req.body)));}catch(e){return reply.code(400).send({error:errorCode(e)});}});
  app.get('/tasks',async()=>core.tasks());
  app.get('/tasks/:id',async(req,reply)=>{const p=params.safeParse(req.params);if(!p.success)return reply.code(400).send({error:'invalid_id'});const task=core.task(p.data.id);if(!task)return reply.code(404).send({error:'not_found'});const usage=core.usage(task.id);return {...task,usage:usage.length?usage:null};});
  app.post('/tasks/:id/cancel',async(req,reply)=>{const p=params.safeParse(req.params);if(!p.success)return reply.code(400).send({error:'invalid_id'});return core.cancel(p.data.id)??reply.code(404).send({error:'not_found'});});
  app.get('/tasks/:id/events',async(req,reply)=>{
    const p=params.safeParse(req.params);if(!p.success)return reply.code(400).send({error:'invalid_id'});
    if(!core.task(p.data.id))return reply.code(404).send({error:'not_found'});
    const last=Number(req.headers['last-event-id']??0);if(!Number.isSafeInteger(last)||last<0)return reply.code(400).send({error:'invalid_last_event_id'});
    const waitDrain=()=>new Promise<void>(resolve=>{
      const done=()=>{reply.raw.off('drain',done);reply.raw.off('close',done);resolve();};
      reply.raw.once('drain',done);reply.raw.once('close',done);
    });
    let unsubscribe:()=>void;
    try {unsubscribe=core.events.subscribe(p.data.id,()=>{void flush();});}
    catch {return reply.code(429).send({error:'subscriber_limit'});}
    reply.hijack();reply.raw.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive','x-accel-buffering':'no'});
    let cursor=last;let closed=false;let flushing=false;
    const flush=async()=>{
      if(closed||flushing)return;flushing=true;
      try {while(!closed){const batch=core.events.list(p.data.id,cursor);for(const row of batch){
        if(closed)break;
        const writable=reply.raw.write(`id: ${row.seq}\nevent: message\ndata: ${row.payload_json}\n\n`);cursor=row.seq;
        if(!writable&&!reply.raw.destroyed)await waitDrain();
      }if(batch.length<500)break;}}
      catch {closed=true;} finally {flushing=false;if(!closed&&core.events.list(p.data.id,cursor).length)queueMicrotask(()=>void flush());}
    };
    void flush();
    const heartbeat=setInterval(()=>{if(!closed&&!reply.raw.writableNeedDrain)reply.raw.write(': ping\n\n');},15000);
    reply.raw.on('close',()=>{closed=true;clearInterval(heartbeat);unsubscribe();});
  });
  return app;
}
