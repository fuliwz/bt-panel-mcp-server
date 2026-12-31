import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { listSitesSchema, handleListSites } from './tools/list-sites.js';
import { getNginxLogsSchema, handleGetNginxLogs } from './tools/get-nginx-logs.js';
import { getAppLogsSchema, handleGetAppLogs } from './tools/get-app-logs.js';
import { getPanelLogsSchema, handleGetPanelLogs } from './tools/get-panel-logs.js';
import { getSystemStatusSchema, handleGetSystemStatus } from './tools/get-system-status.js';
import { readFileSchema, handleReadFile } from './tools/read-file.js';
import { manageSitesSchema, handleManageSites } from './tools/manage-sites.js';
import { manageDomainsSchema, handleManageDomains } from './tools/manage-domains.js';
import { manageBackupsSchema, handleManageBackups } from './tools/manage-backups.js';
import { manageNginxConfigSchema, saveFileSchema, handleManageNginxConfig, handleSaveFile } from './tools/manage-nginx-config.js';
import { callOfficialApiSchema, getOfficialApiOperationSchema, handleCallOfficialApi, handleGetOfficialApiOperation, handleSearchOfficialApi, searchOfficialApiSchema } from './tools/official-api.js';
import { assertOperationAllowedForPanelVersion, detectPanelVersion, getPanelCompatibilitySchema, handleGetPanelCompatibility } from './tools/compatibility.js';

const confirmationSchema = z.object({ confirmation: z.string().min(24) });
async function assertLegacyCompatibility(operationIds: string[]): Promise<void> {
  const version = await detectPanelVersion();
  for (const operationId of operationIds) assertOperationAllowedForPanelVersion(operationId, version);
}

function assertConfirmation(args: unknown): void {
  const parsed = confirmationSchema.safeParse(args);
  const expected = process.env.BT_CONFIRM_TOKEN || '';
  if (expected.length < 24 || !parsed.success || parsed.data.confirmation !== expected) {
    throw new Error('该操作会修改服务器配置或数据。请先取得服务器管理员明确授权，并提供 root 凭据文件中的 BT_CONFIRM_TOKEN。');
  }
}

export function createMcpServer(mode = (process.env.BT_MODE || 'readonly').toLowerCase()) {
  const full = mode === 'full';
  const readonlyTools: Tool[] = [
    { name:'list_sites', description:'列出宝塔网站。', inputSchema:z.toJSONSchema(listSitesSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'get_nginx_logs', description:'读取网站 Nginx 访问/错误日志。', inputSchema:z.toJSONSchema(getNginxLogsSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'get_app_logs', description:'读取应用运行日志。', inputSchema:z.toJSONSchema(getAppLogsSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'get_panel_logs', description:'读取宝塔面板操作日志。', inputSchema:z.toJSONSchema(getPanelLogsSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'get_system_status', description:'查询 CPU、内存、磁盘、网络及系统负载。', inputSchema:z.toJSONSchema(getSystemStatusSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'read_file', description:'只读取网站根目录、网站日志及虚拟主机配置；拒绝敏感路径。', inputSchema:z.toJSONSchema(readFileSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'get_nginx_config', description:'读取站点 Nginx 配置。', inputSchema:z.toJSONSchema(manageNginxConfigSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'list_domains', description:'查询网站域名。', inputSchema:z.toJSONSchema(manageDomainsSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'list_backups', description:'查询网站备份。', inputSchema:z.toJSONSchema(manageBackupsSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'search_bt_api', description:'搜索内置宝塔官方 API 操作目录。', inputSchema:z.toJSONSchema(searchOfficialApiSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'get_bt_api_operation', description:'获取一个官方 API 操作的参数定义。', inputSchema:z.toJSONSchema(getOfficialApiOperationSchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'get_panel_compatibility', description:'检测宝塔面板版本，并显示官方 API 目录兼容策略。', inputSchema:z.toJSONSchema(getPanelCompatibilitySchema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
  ];
  const confirmation = z.string().min(24).describe('服务器 root 凭据文件中的 BT_CONFIRM_TOKEN；仅限写入/变更操作');
  const optionalConfirmation = confirmation.optional();
  const fullTools: Tool[] = [
    { name:'manage_sites', description:'管理网站生命周期。创建、启停、删除和修改需要 confirmation。', inputSchema:z.toJSONSchema(manageSitesSchema.extend({confirmation: optionalConfirmation}), { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'manage_domains', description:'管理网站域名；新增或删除需 confirmation。', inputSchema:z.toJSONSchema(manageDomainsSchema.extend({confirmation: optionalConfirmation}), { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'manage_backups', description:'创建或删除网站备份需 confirmation。', inputSchema:z.toJSONSchema(manageBackupsSchema.extend({confirmation: optionalConfirmation}), { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'save_nginx_config', description:'保存网站 Nginx 配置前必须提供 confirmation。', inputSchema:z.toJSONSchema(manageNginxConfigSchema.extend({confirmation}), { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'save_file', description:'只允许写入 /www/wwwroot 下文件，且必须提供 confirmation。', inputSchema:z.toJSONSchema(saveFileSchema.extend({confirmation}), { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
    { name:'call_bt_api', description:'调用官方 API 目录；高风险操作需要 confirmation。', inputSchema:z.toJSONSchema(callOfficialApiSchema.extend({confirmation: optionalConfirmation}), { target: 'draft-7', io: 'input' }) as Tool['inputSchema'] },
  ];
  const tools = full ? [...readonlyTools, ...fullTools] : readonlyTools;
  const server = new Server({ name:'bt-panel-mcp-server', version:'0.3.0' }, { capabilities:{ tools:{} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { name, arguments: args } = params;
    try {
      let result: string;
      switch (name) {
        case 'list_sites': await assertLegacyCompatibility(['data/getData']); result = await handleListSites(listSitesSchema.parse(args)); break;
        case 'get_nginx_logs': { const parsed = getNginxLogsSchema.parse(args); await assertLegacyCompatibility(parsed.log_path ? ['files/GetFileBody'] : ['files/GetFileBody','files/GetDir']); result = await handleGetNginxLogs(parsed); break; }
        case 'get_app_logs': { const parsed = getAppLogsSchema.parse(args); await assertLegacyCompatibility(parsed.log_path ? ['files/GetFileBody'] : ['data/getData','files/GetFileBody','files/GetDir']); result = await handleGetAppLogs(parsed); break; }
        case 'get_panel_logs': await assertLegacyCompatibility(['data/getData']); result = await handleGetPanelLogs(getPanelLogsSchema.parse(args)); break;
        case 'get_system_status': await assertLegacyCompatibility(['system/GetSystemTotal','system/GetNetWork','system/GetDiskInfo']); result = await handleGetSystemStatus(getSystemStatusSchema.parse(args)); break;
        case 'read_file': await assertLegacyCompatibility(['files/GetFileBody']); result = await handleReadFile(readFileSchema.parse(args)); break;
        case 'get_nginx_config': await assertLegacyCompatibility(['files/GetFileBody']); result = await handleManageNginxConfig(manageNginxConfigSchema.parse({ ...args, action:'get' })); break;
        case 'list_domains': await assertLegacyCompatibility(['data/getData']); result = await handleManageDomains(manageDomainsSchema.parse({ ...args, action:'list' })); break;
        case 'list_backups': await assertLegacyCompatibility(['data/getData']); result = await handleManageBackups(manageBackupsSchema.parse({ ...args, action:'list' })); break;
        case 'search_bt_api': result = await handleSearchOfficialApi(searchOfficialApiSchema.parse(args)); break;
        case 'get_bt_api_operation': result = await handleGetOfficialApiOperation(getOfficialApiOperationSchema.parse(args)); break;
        case 'get_panel_compatibility': result = await handleGetPanelCompatibility(getPanelCompatibilitySchema.parse(args)); break;
        case 'manage_sites': {
          if (!full) throw new Error('BT_MODE=full required');
          const parsed = manageSitesSchema.parse(args);
          const siteOperation: Record<string, string> = { create:'site/AddSite', delete:'site/DeleteSite', start:'site/SiteStart', stop:'site/SiteStop', set_note:'site/site_rname', set_expiry:'site/SetEdate', get_php_versions:'site/GetPHPVersion', get_site_info:'site/GetDirUserINI' };
          await assertLegacyCompatibility(parsed.action === 'create' ? [siteOperation[parsed.action]] : ['data/getData', siteOperation[parsed.action]]);
          if (['create','delete','start','stop','set_note','set_expiry'].includes(parsed.action)) assertConfirmation(args);
          result = await handleManageSites(parsed); break;
        }
        case 'manage_domains': {
          if (!full) throw new Error('BT_MODE=full required');
          const parsed = manageDomainsSchema.parse(args);
          const domainOperation = parsed.action === 'add' ? 'site/AddDomain' : parsed.action === 'delete' ? 'site/DelDomain' : 'data/getData';
          await assertLegacyCompatibility(['data/getData', domainOperation]);
          if (parsed.action !== 'list') assertConfirmation(args);
          result = await handleManageDomains(parsed); break;
        }
        case 'manage_backups': {
          if (!full) throw new Error('BT_MODE=full required');
          const parsed = manageBackupsSchema.parse(args);
          const backupOperation = parsed.action === 'create' ? 'site/ToBackup' : parsed.action === 'delete' ? 'site/DelBackup' : 'data/getData';
          await assertLegacyCompatibility(['data/getData', backupOperation]);
          if (parsed.action !== 'list') assertConfirmation(args);
          result = await handleManageBackups(parsed); break;
        }
        case 'save_nginx_config': {
          if (!full) throw new Error('BT_MODE=full required');
          const parsed = manageNginxConfigSchema.parse(args);
          await assertLegacyCompatibility(['files/SaveFileBody']);
          assertConfirmation(args);
          result = await handleManageNginxConfig(parsed); break;
        }
        case 'save_file': {
          if (!full) throw new Error('BT_MODE=full required');
          const parsed = saveFileSchema.parse(args);
          await assertLegacyCompatibility(['files/SaveFileBody']);
          assertConfirmation(args);
          result = await handleSaveFile(parsed); break;
        }
        case 'call_bt_api': {
          if (!full) throw new Error('BT_MODE=full required');
          result = await handleCallOfficialApi(callOfficialApiSchema.parse(args)); break;
        }
        default: throw new Error(`Unknown tool: ${name}`);
      }
      return { content:[{ type:'text', text:result }] };
    } catch (error) {
      return { content:[{ type:'text', text:error instanceof Error ? error.message : String(error) }], isError:true };
    }
  });
  return server;
}
