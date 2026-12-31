import path from 'node:path';
const SENSITIVE = [
  '/.ssh/', '/.gnupg/', '/.aws/', '/etc/shadow', '/etc/gshadow',
  '/etc/sudoers', '/etc/ssl/private/', '/etc/letsencrypt/live/',
  '/root/', '/var/lib/baota-panel-mcp/', '/etc/baota-panel-mcp/',
  '/www/server/panel/data/', 'id_rsa', 'id_ed25519',
];
const READ_ROOTS = ['/www/wwwroot/', '/www/wwwlogs/', '/www/server/panel/vhost/'];
const WRITE_ROOTS = ['/www/wwwroot/'];
function normalize(value: string): string {
  if (!path.isAbsolute(value) || value.includes('\0')) throw new Error('Path must be absolute');
  return path.resolve(value);
}
function within(target: string, root: string): boolean {
  const resolvedRoot = path.resolve(root);
  return target === resolvedRoot || target.startsWith(resolvedRoot + path.sep);
}
function rejectSecret(target: string): void {
  const lower = target.toLowerCase();
  if (SENSITIVE.some(part => lower.includes(part.toLowerCase())) || /(^|\/)\.env($|\.)/.test(lower) || /(^|\/)\.git(\/|$)/.test(lower)) {
    throw new Error('Sensitive system or secret paths are blocked');
  }
}
export function assertReadablePath(value: string): string {
  const target = normalize(value);
  rejectSecret(target);
  if (!READ_ROOTS.some(root => within(target, root))) throw new Error('read_file is restricted to website roots, web logs and vhost configurations');
  return target;
}
export function assertWritablePath(value: string): string {
  const target = normalize(value);
  rejectSecret(target);
  if (!WRITE_ROOTS.some(root => within(target, root))) throw new Error('save_file is restricted to /www/wwwroot/');
  return target;
}
