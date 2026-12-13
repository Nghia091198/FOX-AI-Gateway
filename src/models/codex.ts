import type Database from 'better-sqlite3';

const modelPattern=/^[A-Za-z0-9._:/-]{1,100}$/;
async function boundedJson(response:Response,max=65536){
  const reader=response.body?.getReader();if(!reader)throw new Error('empty provider response');
  const chunks:Uint8Array[]=[];let size=0;
  while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>max){await reader.cancel();throw new Error('provider response too large');}chunks.push(part.value);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
export async function discoverCodexModels(token:string,url='http://127.0.0.1:20128/v1/models'){
  if(!token)throw new Error('separate model credential required');
  const response=await fetch(url,{headers:{authorization:`Bearer ${token}`},signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error(`model discovery HTTP ${response.status}`);
  const body=await boundedJson(response,1024*1024);
  if(!body||typeof body!=='object'||!('data' in body)||!Array.isArray(body.data))throw new Error('invalid model response');
  return body.data.filter((x):x is {id:string}=>!!x&&typeof x==='object'&&typeof x.id==='string'&&modelPattern.test(x.id)).map(x=>x.id);
}
export async function verifyCodexResponsesModel(db:Database.Database,token:string,modelId:string,url='http://127.0.0.1:20128/v1/responses'){
  if(!token||!modelPattern.test(modelId))throw new Error('invalid verification request');
  const row=db.prepare("SELECT metadata_json FROM models WHERE engine='codex' AND model_id=?").get(modelId) as {metadata_json:string}|undefined;
  if(!row)throw new Error('model not discovered');
  const response=await fetch(url,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},
    body:JSON.stringify({model:modelId,input:'Reply with OK.',max_output_tokens:16,stream:false}),signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw new Error(`Responses verification HTTP ${response.status}`);
  const body=await boundedJson(response);
  if(!body||typeof body!=='object'||!('object' in body)||body.object!=='response'||!('output' in body)||!Array.isArray(body.output))throw new Error('invalid Responses result');
  const metadata={...JSON.parse(row.metadata_json),responsesVerified:true,verifiedAt:new Date().toISOString()};
  db.prepare("UPDATE models SET metadata_json=? WHERE engine='codex' AND model_id=?").run(JSON.stringify(metadata),modelId);
  return true;
}
