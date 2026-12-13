#!/usr/bin/env node
const fs=require('node:fs');
const path=require('node:path');
const args=process.argv.slice(2);
if(args.includes('--list-models')) {process.stdout.write(JSON.stringify({models:[{model_id:'mock-model',model_name:'Mock model'}]}));process.exit(0);}
if(args.includes('--agent-engine')) {
  const emit=x=>process.stdout.write(JSON.stringify(x)+'\n');
  emit({type:'runStarted',data:{engine:'v2'}});
  emit({type:'metadata',data:{sessionId:'mock-kiro-session'}});
  emit({type:'sessionUpdate',data:{sessionId:'mock-kiro-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'hello'}}}});
  emit({type:'metadata',data:{sessionId:'mock-kiro-session',meteringUsage:[{value:0.1,unit:'credits'}]}});
  emit({type:'metadata',data:{sessionId:'mock-kiro-session',meteringUsage:[{value:0.1,unit:'credits'}]}});
  emit({type:'runFinished',data:{sessionId:'mock-kiro-session',status:'success',finalText:'hello'}});
  process.exit(0);
}
const prompt=args.at(-1);
const active=path.join(process.cwd(),'active');
const overlap=path.join(process.cwd(),'overlap');
if(fs.existsSync(active))fs.writeFileSync(overlap,'yes');
fs.writeFileSync(active,String(process.pid));
if(prompt==='oversize') {process.stdout.write('X'.repeat(9*1024*1024));setInterval(()=>{},1000);return;}
process.stdout.write(JSON.stringify({type:'thread.started',thread_id:'mock-'+process.pid})+'\n');
process.stdout.write(JSON.stringify({type:'turn.started'})+'\n');
setTimeout(()=>{
  if(prompt==='no-terminal')process.exit(0);
  if(prompt==='malformed')process.stdout.write('{bad json}\n');
  if(prompt==='stderr')process.stderr.write('fixture diagnostic\n');
  if(prompt==='tool-failure') {
    process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'command_execution',id:'bad',status:'completed',exit_code:127}})+'\n');
    process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'command_execution',id:'good',status:'completed',exit_code:0}})+'\n');
  }
  process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'ok'}})+'\n');
  process.stdout.write(JSON.stringify({type:'turn.completed',usage:{input_tokens:3,cached_input_tokens:1,output_tokens:2}})+'\n');
  fs.unlinkSync(active);process.exit(prompt==='nonzero'?3:0);
},prompt==='crash-slow'?60000:prompt==='slow'?600:80);
