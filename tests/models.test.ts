import { describe,it,expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/db/index.js';
import { discoverCodexModels,verifyCodexResponsesModel } from '../src/models/codex.js';

describe('Codex model discovery and Responses verification',()=>{
  it('keeps discovered aliases unverified until a successful Responses smoke',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'fox-model-test-'));
    const requests:string[]=[];
    const server=createServer((req,res)=>{
      requests.push(`${req.method} ${req.url} ${req.headers.authorization==='Bearer separate-test-key'}`);
      res.setHeader('content-type','application/json');
      if(req.url==='/v1/models')res.end(JSON.stringify({data:[{id:'model-good'},{id:'bad option --x'}]}));
      else if(req.url==='/v1/responses'){res.end(JSON.stringify({object:'response',output:[]}));}
      else {res.statusCode=404;res.end('{}');}
    });
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    try {
      const address=server.address();if(!address||typeof address==='string')throw new Error('test server address missing');
      const base=`http://127.0.0.1:${address.port}`;
      const models=await discoverCodexModels('separate-test-key',`${base}/v1/models`);
      expect(models).toEqual(['model-good']);
      const store=openStore(join(dir,'models.sqlite'));
      try {
        store.sqlite.prepare('INSERT INTO models VALUES(?,?,?,?,?)').run('codex','model-good','model-good',JSON.stringify({responsesVerified:false}),new Date().toISOString());
        expect(await verifyCodexResponsesModel(store.sqlite,'separate-test-key','model-good',`${base}/v1/responses`)).toBe(true);
        const row=store.sqlite.prepare("SELECT metadata_json FROM models WHERE model_id='model-good'").get() as {metadata_json:string};
        expect(JSON.parse(row.metadata_json).responsesVerified).toBe(true);
        expect(requests).toEqual(['GET /v1/models true','POST /v1/responses true']);
      } finally {store.sqlite.close();}
    } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(dir,{recursive:true,force:true});}
  });
});
