import Database from 'better-sqlite3';
import { verifyCodexResponsesModel } from '../models/codex.js';

const modelId=process.argv[2];
if(!modelId||!process.env.CODEX_MODELS_TOKEN||!process.env.GATEWAY_DB)throw new Error('usage: CODEX_MODELS_TOKEN=... GATEWAY_DB=... npm run verify:codex-model -- MODEL_ID');
const db=new Database(process.env.GATEWAY_DB,{fileMustExist:true});
try {await verifyCodexResponsesModel(db,process.env.CODEX_MODELS_TOKEN,modelId);process.stdout.write(`Responses verified: ${modelId}\n`);}
finally {db.close();}
