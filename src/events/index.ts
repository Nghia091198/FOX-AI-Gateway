import type { Store } from '../db/index.js';
import type { ParsedEvent } from '../adapters/index.js';
import type { TaskRow } from '../types.js';
import { safeData } from '../security.js';
import { randomBytes,createCipheriv } from 'node:crypto';

export class EventStore {
  private listeners = new Map<string, Set<(seq:number)=>void>>();
  constructor(private store:Store,private rawKey?:string,private secrets:string[]=[]){
    if(rawKey)this.store.sqlite.prepare("DELETE FROM raw_events WHERE created_at < ?").run(new Date(Date.now()-30*86400000).toISOString());
  }
  appendRaw(taskId:string,raw:unknown) {
    if(!this.rawKey)return;
    const plain=Buffer.from(JSON.stringify(raw));
    if(plain.length>65536)return;
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(this.rawKey,'hex'),iv);
    const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
    this.store.sqlite.prepare('INSERT INTO raw_events(task_id,ciphertext,iv,tag,created_at) VALUES(?,?,?,?,?)').run(taskId,ciphertext,iv,cipher.getAuthTag(),new Date().toISOString());
  }
  append(task:TaskRow, event:ParsedEvent) {
    const at = new Date().toISOString();
    const seq = this.store.sqlite.transaction(() => {
      const n = (this.store.sqlite.prepare('SELECT COALESCE(MAX(seq),0)+1 n FROM events WHERE task_id=?').get(task.id) as {n:number}).n;
      const envelope = { version:1, taskId:task.id, projectId:task.project_id, engine:task.engine, sessionId:task.session_id, seq:n, timestamp:at, type:event.type, data:safeData(event.data,this.secrets) };
      this.store.sqlite.prepare('INSERT INTO events(task_id,seq,type,payload_json,created_at) VALUES(?,?,?,?,?)').run(task.id,n,event.type,JSON.stringify(envelope),at);
      if (event.usage) for (const [metric,value] of Object.entries(event.usage.metrics)) this.store.sqlite.prepare('INSERT OR IGNORE INTO usage(task_id,unit,metric,value,source_event_seq) VALUES(?,?,?,?,?)').run(task.id,event.usage.unit,metric,value,n);
      return n;
    })();
    for (const cb of this.listeners.get(task.id) ?? []) cb(seq);
    return seq;
  }
  list(taskId:string,after=0) { return this.store.sqlite.prepare('SELECT seq,payload_json FROM events WHERE task_id=? AND seq>? ORDER BY seq LIMIT 500').all(taskId,after) as {seq:number;payload_json:string}[]; }
  subscribe(taskId:string, cb:(seq:number)=>void) {
    let set=this.listeners.get(taskId);
    const global=[...this.listeners.values()].reduce((n,s)=>n+s.size,0);
    if((set?.size??0)>=32||global>=128)throw new Error('subscriber_limit');
    if (!set) {set=new Set();this.listeners.set(taskId,set);}
    set.add(cb); return () => {set?.delete(cb); if (!set?.size) this.listeners.delete(taskId);};
  }
}
