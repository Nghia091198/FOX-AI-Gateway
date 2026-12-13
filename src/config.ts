import { z } from 'zod';
import { realpathSync, statSync,existsSync } from 'node:fs';
import { isAbsolute,sep,dirname,basename,join } from 'node:path';

const envSchema = z.object({
  GATEWAY_TOKEN: z.string().min(32), GATEWAY_PROJECT_ROOT: z.string(), GATEWAY_DB: z.string(),
  GATEWAY_PORT: z.coerce.number().int().min(1).max(65535).default(23100),
  KIRO_BINARY: z.string(), CODEX_BINARY: z.string(),
  CODEX_MODELS_TOKEN: z.string().optional(), GATEWAY_RAW_EVENT_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  GATEWAY_BWRAP_BINARY:z.string().optional(),GATEWAY_WORKER_HOME_ROOT:z.string().optional()
});
export type Config = ReturnType<typeof loadConfig>;
export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = envSchema.parse(env);
  for (const path of [e.GATEWAY_PROJECT_ROOT, e.GATEWAY_DB, e.KIRO_BINARY, e.CODEX_BINARY]) {
    if (!isAbsolute(path)) throw new Error('all configured paths must be absolute');
  }
  const root = realpathSync(e.GATEWAY_PROJECT_ROOT);
  if (!statSync(root).isDirectory()) throw new Error('project root must be directory');
  const dbCandidate=join(realpathSync(dirname(e.GATEWAY_DB)),basename(e.GATEWAY_DB));
  const dbPath=existsSync(dbCandidate)?realpathSync(dbCandidate):dbCandidate;
  if(dbPath===root||dbPath.startsWith(`${root}${sep}`))throw new Error('database may not be inside project root');
  if(Boolean(e.GATEWAY_BWRAP_BINARY)!==Boolean(e.GATEWAY_WORKER_HOME_ROOT))throw new Error('Bubblewrap binary and worker home root must be configured together');
  const isolation=e.GATEWAY_BWRAP_BINARY&&e.GATEWAY_WORKER_HOME_ROOT ? {binary:realpathSync(e.GATEWAY_BWRAP_BINARY),workerHomeRoot:realpathSync(e.GATEWAY_WORKER_HOME_ROOT)}:null;
  if(isolation && (!isAbsolute(e.GATEWAY_BWRAP_BINARY!)||!isAbsolute(e.GATEWAY_WORKER_HOME_ROOT!)||(statSync(isolation.workerHomeRoot).mode&0o077)!==0))throw new Error('worker home root must be absolute and private');
  if(isolation){const hostHome=realpathSync(env.HOME??process.env.HOME??'/');if(isolation.workerHomeRoot===hostHome||hostHome.startsWith(`${isolation.workerHomeRoot}/`))throw new Error('worker home root may not contain host home');}
  if(isolation && (isolation.workerHomeRoot===root||isolation.workerHomeRoot.startsWith(`${root}${sep}`)||root.startsWith(`${isolation.workerHomeRoot}${sep}`)))throw new Error('worker homes and project root must be separate');
  if(isolation && (dbPath===isolation.workerHomeRoot||dbPath.startsWith(`${isolation.workerHomeRoot}${sep}`)))throw new Error('database may not be inside worker homes');
  return { token: e.GATEWAY_TOKEN, root, dbPath, port: e.GATEWAY_PORT,
    codexModelsToken:e.CODEX_MODELS_TOKEN, rawEventKey:e.GATEWAY_RAW_EVENT_KEY,isolation,
    binaries: { kiro: realpathSync(e.KIRO_BINARY), codex: realpathSync(e.CODEX_BINARY) } };
}
