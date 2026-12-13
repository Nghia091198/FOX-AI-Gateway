import Database from 'better-sqlite3';
import { inspectRecovery,confirmStopped,terminateVerified } from './recovery.js';

const [action,id]=process.argv.slice(2);
if(!process.env.GATEWAY_DB||!id||!['inspect','confirm-stopped','terminate-verified'].includes(action??''))throw new Error('usage: GATEWAY_DB=... npm run recover -- inspect|confirm-stopped|terminate-verified TASK_ID');
const db=new Database(process.env.GATEWAY_DB,{fileMustExist:true});
try {
  if(action==='inspect')process.stdout.write(JSON.stringify(inspectRecovery(db,id))+'\n');
  if(action==='confirm-stopped'){confirmStopped(db,id);process.stdout.write('interrupted task reconciled\n');}
  if(action==='terminate-verified'){await terminateVerified(db,id);process.stdout.write('verified worker terminated and task reconciled\n');}
} finally {db.close();}
