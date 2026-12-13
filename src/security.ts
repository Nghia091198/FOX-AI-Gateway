import { timingSafeEqual, createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { relative, isAbsolute, sep } from 'node:path';

export function authorized(supplied: string | undefined, expected: string) {
  if (!supplied?.startsWith('Bearer ')) return false;
  const a = createHash('sha256').update(supplied.slice(7)).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}
export function canonicalWorkspace(path: string, root: string) {
  if (!isAbsolute(path)) throw new Error('workspace must be absolute');
  const canonical = realpathSync(path);
  const rel = relative(root, canonical);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !statSync(canonical).isDirectory()) throw new Error('workspace outside configured root');
  return canonical;
}
const secretPattern = /(bearer\s+[A-Za-z0-9._~+/-]+|(?:sk|ghp|gho|github_pat|xox[baprs])-?[A-Za-z0-9_-]{12,}|(?:api[_-]?key|token|password|secret)\s*[=:]\s*[^\s,}"']+)/gi;
export function redact(value: string,secrets:string[]=[]){
  let result=value;
  for(const secret of secrets)if(secret)result=result.split(secret).join('[REDACTED]');
  return result.replace(secretPattern,'[REDACTED]').slice(0,8192);
}
export function safeData(value: unknown,secrets:string[]=[]): unknown {
  if (typeof value === 'string') return redact(value,secrets);
  if (Array.isArray(value)) return value.slice(0, 100).map(x=>safeData(x,secrets));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k]) => !/(authorization|token|password|secret|env|prompt|raw)/i.test(k)).slice(0, 100).map(([k,v]) => [k,safeData(v,secrets)]));
  return value;
}
