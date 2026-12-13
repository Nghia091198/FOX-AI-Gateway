import { realpathSync,statSync,lstatSync,readdirSync } from 'node:fs';
import { isAbsolute,join,dirname } from 'node:path';
import type { Invocation } from '../adapters/index.js';

export type WorkspaceMode='read-only'|'workspace-write';
export type NetworkMode='none'|'host';
export interface IsolationRequest { invocation:Invocation; workspace:string; workerHome:string; workerHomeRoot?:string; mode:WorkspaceMode; network:NetworkMode; bwrapBinary:string; }
const hasEntry=(path:string)=>{try{lstatSync(path);return true;}catch{return false;}};

/** Builds argv only. The caller must keep the write gate closed until engine and egress proof passes. */
export function bubblewrapInvocation(request:IsolationRequest): Invocation {
  const {invocation,mode,network}=request;
  if(!isAbsolute(request.bwrapBinary)||!isAbsolute(invocation.binary))throw new Error('isolation binaries must be absolute');
  const workspace=realpathSync(request.workspace),home=realpathSync(request.workerHome);
  if(lstatSync(request.workerHome).isSymbolicLink())throw new Error('worker home symlink denied');
  if(request.workerHomeRoot&&dirname(home)!==realpathSync(request.workerHomeRoot))throw new Error('worker home outside dedicated root');
  if(workspace!==realpathSync(invocation.cwd))throw new Error('invocation cwd mismatch');
  if(workspace===home || home.startsWith(`${workspace}/`) || workspace.startsWith(`${home}/`))throw new Error('worker home and workspace must be separate');
  if(!statSync(workspace).isDirectory()||!statSync(home).isDirectory())throw new Error('invalid isolation directory');
  if((statSync(home).mode&0o077)!==0)throw new Error('worker home must be private');
  for(const name of ['.codex','.kiro','.mcp.json','.mcp','.claude'])if(hasEntry(join(workspace,name)))throw new Error('untrusted project engine configuration');
  const hooks=join(workspace,'.git','hooks');
  if(hasEntry(hooks)){
    if(lstatSync(hooks).isSymbolicLink())throw new Error('untrusted project hook');
    for(const name of readdirSync(hooks))if(!name.endsWith('.sample'))throw new Error('untrusted project hook');
  }
  const binary=realpathSync(invocation.binary);
  const argv=[
    '--unshare-user','--unshare-pid','--unshare-ipc','--unshare-uts','--die-with-parent','--clearenv',
    ...(network==='none'?['--unshare-net']:[]),
    '--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
    '--proc','/proc','--dev','/dev','--tmpfs','/tmp',
    '--dir','/etc','--dir','/etc/ssl','--ro-bind-try','/etc/ssl/certs','/etc/ssl/certs',
    '--ro-bind-try','/etc/resolv.conf','/etc/resolv.conf','--ro-bind-try','/etc/hosts','/etc/hosts',
    '--dir','/home','--dir','/work','--dir','/engine',
    '--bind',home,'/home/worker',mode==='read-only'?'--ro-bind':'--bind',workspace,'/work/project',
    '--ro-bind',binary,'/engine/cli',
    '--setenv','HOME','/home/worker','--setenv','PATH','/usr/bin:/bin:/engine','--setenv','LANG','C.UTF-8',
    '--chdir','/work/project','--','/engine/cli',...invocation.argv
  ];
  return {binary:realpathSync(request.bwrapBinary),argv,cwd:workspace};
}
