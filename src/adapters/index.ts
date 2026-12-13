import type { Engine } from '../types.js';

export interface Invocation { binary: string; argv: string[]; cwd: string; }
export interface ParsedEvent { type: string; data: Record<string, unknown>; nativeSessionId?: string; terminal?: boolean; success?: boolean; usage?: { unit: string; metrics: Record<string, number> }; }
export interface Adapter {
  engine: Engine;
  build(task: { prompt: string; model: string | null; nativeSessionId: string | null; cwd: string; permissionMode?:'read-only'|'workspace-write' }, binary: string): Invocation;
  parse(raw: unknown): ParsedEvent[];
  discoverModels(binary: string): { argv: string[] };
}
const obj = (x: unknown): Record<string, any> => x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, any> : {};
const str = (x: unknown) => typeof x === 'string' ? x : '';
export const kiro: Adapter = {
  engine: 'kiro',
  build(t,binary) { return { binary, cwd: t.cwd, argv: ['chat','--agent-engine','v2','--output-format','stream-json',t.permissionMode==='workspace-write'?'--trust-tools=fs_read,fs_write':'--trust-tools=',...(t.nativeSessionId ? ['--resume-id',t.nativeSessionId] : []),...(t.model ? ['--model',t.model] : []),t.prompt] }; },
  discoverModels() { return { argv: ['chat','--list-models','--format','json'] }; },
  parse(raw) {
    const e = obj(raw); const data = obj(e.data); const update = obj(data.update); const meta = e.type==='metadata' ? data : obj(data.metadata ?? e.metadata);
    const out: ParsedEvent[] = [];
    if (e.type === 'runStarted') out.push({ type:'run.started', data:{} });
    const sid = str(meta.sessionId || data.sessionId);
    if (sid) out.push({ type:'session.identified', data:{ nativeId:sid }, nativeSessionId:sid });
    if (e.type === 'sessionUpdate') {
      const chunk = obj(update.content); const call = obj(update.toolCall ?? update.tool_call);
      if (update.sessionUpdate === 'agent_message_chunk' || update.type === 'agent_message_chunk') {
        if (typeof chunk.text === 'string') out.push({ type:'message.delta', data:{ text:chunk.text } });
      }
      if (update.sessionUpdate === 'tool_call' || update.type === 'tool_call') out.push({ type:'tool.started', data:{ id: str(call.toolCallId || update.toolCallId), title:str(call.title || update.title) } });
      if (update.sessionUpdate === 'tool_call_update' || update.type === 'tool_call_update') out.push({ type: update.status === 'failed' ? 'tool.failed' : 'tool.completed', data:{ id:str(update.toolCallId), status:str(update.status) } });
    }
    const meter = meta.meteringUsage;
    if (Array.isArray(meter)) {
      const total = meter.reduce((n,x) => n + (Number(obj(x).credits ?? obj(x).credit ?? obj(x).value) || 0),0);
      if (total > 0) out.push({ type:'usage.updated', data:{ credits:total }, usage:{ unit:'credits', metrics:{ credits:total } } });
    }
    if (e.type === 'runFinished') {
      if (typeof data.finalText === 'string') out.push({ type:'message.completed', data:{ text:data.finalText } });
      const success = data.status === 'success' || e.status === 'success';
      out.push({ type:success ? 'run.completed' : 'run.failed', data:{ status:str(data.status || e.status) }, terminal:true, success });
    }
    return out;
  }
};
export const codex: Adapter = {
  engine:'codex',
  build(t,binary) { const sandbox=t.permissionMode==='workspace-write'?'workspace-write':'read-only';return { binary, cwd:t.cwd, argv: t.nativeSessionId ? ['exec','--sandbox',sandbox,'resume','--json',t.nativeSessionId,t.prompt] : ['exec','--json','--sandbox',sandbox,...(t.model ? ['--model',t.model] : []),t.prompt] }; },
  discoverModels() { return { argv:[] }; },
  parse(raw) {
    const e=obj(raw); const item=obj(e.item); const out:ParsedEvent[]=[];
    if (e.type==='turn.started') out.push({ type:'run.started',data:{} });
    if (e.type==='thread.started' && typeof e.thread_id==='string') out.push({ type:'session.identified',data:{ nativeId:e.thread_id },nativeSessionId:e.thread_id });
    if (e.type==='item.started' && item.type==='command_execution') out.push({ type:'tool.started',data:{ id:str(item.id),command:str(item.command) } });
    if (e.type==='item.completed') {
      if (item.type==='agent_message') out.push({ type:'message.completed',data:{ text:str(item.text) } });
      if (item.type==='command_execution') out.push({ type:item.exit_code === 0 ? 'tool.completed':'tool.failed',data:{ id:str(item.id),exitCode:item.exit_code ?? null,status:str(item.status) } });
    }
    if (e.type==='turn.completed') {
      const u=obj(e.usage); const metrics:Record<string,number>={};
      for (const k of ['input_tokens','cached_input_tokens','output_tokens']) if (typeof u[k]==='number') metrics[k]=u[k];
      if (Object.keys(metrics).length) out.push({ type:'usage.updated',data:metrics,usage:{ unit:'tokens',metrics } });
      out.push({ type:'run.completed',data:{},terminal:true,success:true });
    }
    if (e.type==='turn.failed') out.push({ type:'run.failed',data:{ message:str(obj(e.error).message) },terminal:true,success:false });
    return out;
  }
};
export const adapters = { kiro, codex };
