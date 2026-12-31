import { z } from 'zod';
import { getNginxConfig, saveNginxConfig, saveFileContent } from '../bt-client.js';
import { assertWritablePath } from './security.js';

export const manageNginxConfigSchema = z.object({
  action: z.enum(['get','save']).describe('get: 读取；save: 保存完整配置'),
  site_name: z.string().regex(/^[A-Za-z0-9.-]+$/,'Invalid site name'),
  content: z.string().optional(),
});
export const saveFileSchema = z.object({ path: z.string(), content: z.string() });
export type ManageNginxConfigInput = z.infer<typeof manageNginxConfigSchema>;
export type SaveFileInput = z.infer<typeof saveFileSchema>;

export async function handleManageNginxConfig(input: ManageNginxConfigInput): Promise<string> {
  if (input.action === 'get') {
    const content = await getNginxConfig(input.site_name);
    return [`## ${input.site_name} Nginx 配置`, '```nginx', content, '```'].join('\n');
  }
  if (!input.content) throw new Error('save requires content');
  const result = await saveNginxConfig(input.site_name, input.content);
  return JSON.stringify(result, null, 2);
}
export async function handleSaveFile(input: SaveFileInput): Promise<string> {
  const target = await assertWritablePath(input.path);
  const result = await saveFileContent(target, input.content);
  return JSON.stringify(result, null, 2);
}
