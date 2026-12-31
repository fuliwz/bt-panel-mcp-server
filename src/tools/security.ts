import path from 'node:path';
import fs from 'node:fs/promises';

const SENSITIVE = [
  '/.ssh/', '/.gnupg/', '/.aws/', '/etc/shadow', '/etc/gshadow', '/etc/sudoers',
  '/etc/ssl/private/', '/etc/letsencrypt/live/', '/root/', '/var/lib/baota-panel-mcp/',
  '/etc/baota-panel-mcp/', '/www/server/panel/data/', 'id_rsa', 'id_ed25519',
];
const READ_ROOTS = ['/www/wwwroot', '/www/wwwlogs', '/www/server/panel/vhost'];
const WRITE_ROOTS = ['/www/wwwroot'];

function normalize(value:string):string {
  if(!path.isAbsolute(value)||value.includes('\0')) throw new Error('Path must be absolute');
  const resolved=path.resolve(value);
  const lower=resolved.toLowerCase();
  if(SENSITIVE.some(part=>lower.includes(part.toLowerCase()))||/(^|\/)\.env($|\.)/.test(lower)||/(^|\/)\.git(\/|$)/.test(lower)) {
    throw new Error('Sensitive system or secret paths are blocked');
  }
  return resolved;
}
function within(target:string,root:string):boolean {
  const base=path.resolve(root);
  return target===base||target.startsWith(base+path.sep);
}
async function realExisting(value:string):Promise<string> {
  try { return await fs.realpath(value); }
  catch { throw new Error('Target path does not exist or cannot be resolved'); }
}
export async function assertReadablePath(value:string):Promise<string> {
  const requested=normalize(value);
  if(!READ_ROOTS.some(root=>within(requested,root))) throw new Error('read_file is restricted to website roots, web logs and vhost configurations');
  const real=await realExisting(requested);
  if(!READ_ROOTS.some(root=>within(real,root))) throw new Error('Symlink target escapes allowed read directories');
  normalize(real);
  return real;
}
export async function assertWritablePath(value:string):Promise<string> {
  const requested=normalize(value);
  if(!WRITE_ROOTS.some(root=>within(requested,root))) throw new Error('save_file is restricted to /www/wwwroot/');
  const parent=await realExisting(path.dirname(requested));
  if(!WRITE_ROOTS.some(root=>within(parent,root))) throw new Error('Write parent resolves outside allowed website directories');
  normalize(parent);
  try {
    const stat=await fs.lstat(requested);
    if(stat.isSymbolicLink()) throw new Error('Writing through symbolic links is blocked');
    if(stat.isDirectory()) throw new Error('Target is a directory');
  } catch(error) {
    if(error instanceof Error && error.message.includes('symbolic links')) throw error;
    if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
  }
  return path.join(parent,path.basename(requested));
}
