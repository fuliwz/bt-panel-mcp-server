import { z } from 'zod';
import { readFile, tailLines } from '../bt-client.js';
import { assertReadablePath } from './security.js';

export const readFileSchema = z.object({
  path: z.string().describe('网站根目录、网站日志或虚拟主机配置的绝对路径'),
  last_lines: z.number().int().min(1).max(2000).optional().describe('只读取最后 N 行'),
});
export type ReadFileInput = z.infer<typeof readFileSchema>;
export async function handleReadFile(input: ReadFileInput): Promise<string> {
  const target = await assertReadablePath(input.path);
  let content = await readFile(target);
  if (input.last_lines !== undefined) content = tailLines(content, input.last_lines);
  if (!content.trim()) return `文件内容为空: ${target}`;
  return [`## 文件内容`, `路径: ${target}`, '', '```', content, '```'].join('\n');
}
