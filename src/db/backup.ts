import { copyFileSync, constants, existsSync, chmodSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname,isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';

function privateTarget(path:string){
  if(!isAbsolute(path))throw new Error('backup path must be absolute');
  if((statSync(dirname(path)).mode&0o077)!==0)throw new Error('backup directory must be private');
  if(existsSync(path))throw new Error('backup target already exists');
}
function verify(path:string){
  const db=new Database(path,{readonly:true,fileMustExist:true});
  try {const result=db.pragma('integrity_check',{simple:true});if(result!=='ok')throw new Error('SQLite integrity check failed');}
  finally {db.close();}
}
export async function backupStore(store:{sqlite:Database.Database},destination:string){
  privateTarget(destination);
  const temp=`${destination}.partial-${randomUUID()}`;
  try {
    await store.sqlite.backup(temp);
    chmodSync(temp,0o600);verify(temp);renameSync(temp,destination);
  } catch(error) {if(existsSync(temp))rmSync(temp);throw error;}
  return destination;
}
export function restoreBackup(source:string,destination:string){
  if(!isAbsolute(source)||!isAbsolute(destination))throw new Error('backup paths must be absolute');
  privateTarget(destination);verify(source);
  const temp=`${destination}.partial-${randomUUID()}`;
  try {copyFileSync(source,temp,constants.COPYFILE_EXCL);chmodSync(temp,0o600);verify(temp);renameSync(temp,destination);}
  catch(error){if(existsSync(temp))rmSync(temp);throw error;}
  return destination;
}
