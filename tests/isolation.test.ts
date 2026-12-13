import { describe,it,expect } from 'vitest';
import { mkdtempSync,mkdirSync,writeFileSync,symlinkSync,existsSync,rmSync,realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bubblewrapInvocation } from '../src/isolation/bubblewrap.js';

const live=process.env.FOX_TEST_ISOLATION==='1';
describe.runIf(live)('Bubblewrap filesystem isolation',()=>{
  it('denies sibling and host secrets; enforces read-only and workspace-write mounts',()=>{
    const dir=mkdtempSync(join(tmpdir(),'fox-isolation-'));
    try {
      const project=join(dir,'project'),sibling=join(dir,'sibling'),home=join(dir,'worker-home');
      mkdirSync(project);mkdirSync(sibling);mkdirSync(home,{mode:0o700});
      writeFileSync(join(project,'allowed'),'allowed');writeFileSync(join(sibling,'synthetic-secret'),'SYNTHETIC_SECRET');
      writeFileSync(join(dir,'gateway-token'),'GATEWAY_SYNTHETIC_SECRET');
      symlinkSync(join(sibling,'synthetic-secret'),join(project,'escape-link'));
      const base={workspace:project,workerHome:home,bwrapBinary:'/usr/bin/bwrap',network:'none' as const};
      const run=(mode:'read-only'|'workspace-write',script:string)=>{
        const command=bubblewrapInvocation({...base,mode,invocation:{binary:'/usr/bin/sh',argv:['-c',script],cwd:project}});
        return spawnSync(command.binary,command.argv,{cwd:command.cwd,encoding:'utf8',timeout:10000});
      };
      const read=run('read-only','test -r /work/project/allowed && test ! -r /work/project/escape-link && test ! -e /work/project/../sibling/synthetic-secret && test ! -e /work/sibling/synthetic-secret && test ! -e /home/nghia/.ssh/id_rsa && test ! -e /home/nghia/.9router && test ! -e /tmp/gateway-token && ! touch /work/project/denied');
      expect(read.status,read.stderr).toBe(0);expect(existsSync(join(project,'denied'))).toBe(false);
      const write=run('workspace-write','touch /work/project/created && test ! -r /work/project/escape-link && ! ( echo x > /work/project/escape-link ) && test ! -e /work/sibling/synthetic-secret && test ! -e /home/nghia/.ssh/id_rsa');
      expect(write.status,write.stderr).toBe(0);expect(existsSync(join(project,'created'))).toBe(true);
      mkdirSync(join(project,'.codex'));
      expect(()=>bubblewrapInvocation({...base,mode:'workspace-write',invocation:{binary:'/usr/bin/sh',argv:['-c','true'],cwd:project}})).toThrow('untrusted project engine configuration');
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
  it('starts installed engine binaries with a private empty home and no host home mount',()=>{
    const dir=mkdtempSync(join(tmpdir(),'fox-isolation-engine-'));
    try {
      const project=join(dir,'project'),home=join(dir,'worker-home');mkdirSync(project);mkdirSync(home,{mode:0o700});
      for(const path of ['/home/nghia/.local/bin/kiro-cli','/home/nghia/.local/bin/codex']) {
        if(!existsSync(path))continue;
        const command=bubblewrapInvocation({workspace:project,workerHome:home,mode:'read-only',network:'none',bwrapBinary:'/usr/bin/bwrap',
          invocation:{binary:realpathSync(path),argv:['--version'],cwd:project}});
        const result=spawnSync(command.binary,command.argv,{cwd:command.cwd,encoding:'utf8',timeout:10000});
        expect(result.status,result.stderr).toBe(0);
      }
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
  it.runIf(process.env.FOX_TEST_NETWORK==='1')('reaches local provider only when host network is shared',()=>{
    const dir=mkdtempSync(join(tmpdir(),'fox-isolation-network-'));
    try {
      const project=join(dir,'project'),home=join(dir,'worker-home');mkdirSync(project);mkdirSync(home,{mode:0o700});
      const invoke=(network:'none'|'host')=>{
        const command=bubblewrapInvocation({workspace:project,workerHome:home,mode:'read-only',network,bwrapBinary:'/usr/bin/bwrap',
          invocation:{binary:'/usr/bin/curl',argv:['--silent','--max-time','3','--output','/dev/null','--write-out','%{http_code}','http://127.0.0.1:20128/v1/models'],cwd:project}});
        return spawnSync(command.binary,command.argv,{cwd:command.cwd,encoding:'utf8',timeout:5000});
      };
      const isolated=invoke('none');expect(isolated.stdout).toBe('000');
      const shared=invoke('host');expect(shared.status,shared.stderr).toBe(0);expect(['200','401','403']).toContain(shared.stdout);
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
});
