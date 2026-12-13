import Database from 'better-sqlite3';
import { backupStore,restoreBackup } from '../db/backup.js';

const [action,a,b]=process.argv.slice(2);
if(action==='backup'&&a&&process.env.GATEWAY_DB){
  const sqlite=new Database(process.env.GATEWAY_DB,{readonly:true,fileMustExist:true});
  const store={sqlite};
  try {await backupStore(store,a);process.stdout.write('backup verified\n');}
  finally {sqlite.close();}
} else if(action==='restore'&&a&&b){
  restoreBackup(a,b);process.stdout.write('restore verified\n');
} else throw new Error('usage: backup DEST (with GATEWAY_DB) | restore SOURCE DEST');
