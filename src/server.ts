import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, Tool } from '@modelcontextprotocol/sdk/types.js';
import { zodToJsonSchema } from 'zod-to-json-schema';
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

export function createMcpServer(mode = (process.env.BT_MODE || 'readonly').toLowerCase()) {
  const full = mode === 'full';
  const ro: Tool[] = [
    { name:'list_sites', description:'列出宝塔网站。', inputSchema:zodToJsonSchema(listSitesSchema) as Tool['inputSchema'] },
    { name:'get_nginx_logs', description:'读取网站 Nginx 访问/错误日志。', inputSchema:zodToJsonSchema(getNginxLogsSchema) as Tool['inputSchema'] },
    { name:'get_app_logs', description:'读取应用运行日志。', inputSchema:zodToJsonSchema(getAppLogsSchema) as Tool['inputSchema'] },
    { name:'get_panel_logs', description:'读取宝塔面板操作日志。', inputSchema:zodToJsonSchema(getPanelLogsSchema) as Tool['inputSchema'] },
    { name:'get_system_status', description:'查询 CPU、内存、磁盘、网络及系统负载。', inputSchema:zodToJsonSchema(getSystemStatusSchema) as Tool['inputSchema'] },
    { name:'read_file', description:'读取受限目录中的文件；敏感路径会拒绝。', inputSchema:zodToJsonSchema(readFileSchema) as Tool['inputSchema'] },
    { name:'get_nginx_config', description:'读取站点 Nginx 配置。', inputSchema:zodToJsonSchema(manageNginxConfigSchema) as Tool['inputSchema'] },
    { name:'list_domains', description:'查询网站域名。', inputSchema:zodToJsonSchema(manageDomainsSchema) as Tool['inputSchema'] },
    { name:'list_backups', description:'查询网站备份。', inputSchema:zodToJsonSchema(manageBackupsSchema) as Tool['inputSchema'] },
    { name:'search_bt_api', description:'搜索内置宝塔官方 API 操作目录。', inputSchema:zodToJsonSchema(searchOfficialApiSchema) as Tool['inputSchema'] },
    { name:'get_bt_api_operation', description:'获取一个官方 API 操作的参数定义。', inputSchema:zodToJsonSchema(getOfficialApiOperationSchema) as Tool['inputSchema'] },
  ];
  const fw: Tool[] = [
    { name:'manage_sites', description:'管理网站生命周期；删除操作需要专用确认码。', inputSchema:zodToJsonSchema(manageSitesSchema) as Tool['inputSchema'] },
    { name:'manage_domains', description:'管理网站域名。', inputSchema:zodToJsonSchema(manageDomainsSchema) as Tool['inputSchema'] },
    { name:'manage_backups', description:'管理网站备份。', inputSchema:zodToJsonSchema(manageBackupsSchema) as Tool['inputSchema'] },
    { name:'save_nginx_config', description:'保存网站 Nginx 配置。', inputSchema:zodToJsonSchema(manageNginxConfigSchema) as Tool['inputSchema'] },
    { name:'save_file', description:'仅允许写入网站目录的文件。', inputSchema:zodToJsonSchema(saveFileSchema) as Tool['inputSchema'] },
    { name:'call_bt_api', description:'调用内置官方 API 目录；高风险操作需专用确认码。', inputSchema:zodToJsonSchema(callOfficialApiSchema) as Tool['inputSchema'] },
  ];
  const tools = full ? [...ro, ...fw] : ro;
  const server = new Server({ name:'bt-panel-mcp-server', version:'0.3.0' }, { capabilities:{ tools:{} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { name, arguments: args } = params;
    try {
      let result: string;
      switch (name) {
        case 'list_sites': result = await handleListSites(listSitesSchema.parse(args)); break;
        case 'get_nginx_logs': result = await handleGetNginxLogs(getNginxLogsSchema.parse(args)); break;
        case 'get_app_logs': result = await handleGetAppLogs(getAppLogsSchema.parse(args)); break;
        case 'get_panel_logs': result = await handleGetPanelLogs(getPanelLogsSchema.parse(args)); break;
        case 'get_system_status': result = await handleGetSystemStatus(getSystemStatusSchema.parse(args)); break;
        case 'read_file': result = await handleReadFile(readFileSchema.parse(args)); break;
        case 'get_nginx_config': result = await handleManageNginxConfig(manageNginxConfigSchema.parse({ ...args, action:'get' })); break;
        case 'list_domains': result = await handleManageDomains(manageDomainsSchema.parse({ ...args, action:'list' })); break;
        case 'list_backups': result = await handleManageBackups(manageBackupsSchema.parse({ ...args, action:'list' })); break;
        case 'search_bt_api': result = await handleSearchOfficialApi(searchOfficialApiSchema.parse(args)); break;
        case 'get_bt_api_operation': result = await handleGetOfficialApiOperation(getOfficialApiOperationSchema.parse(args)); break;
        case 'manage_sites': if (!full) throw new Error('BT_MODE=full required'); result = await handleManageSites(manageSitesSchema.parse(args)); break;
        case 'manage_domains': if (!full) throw new Error('BT_MODE=full required'); result = await handleManageDomains(manageDomainsSchema.parse(args)); break;
        case 'manage_backups': if (!full) throw new Error('BT_MODE=full required'); result = await handleManageBackups(manageBackupsSchema.parse(args)); break;
        case 'save_nginx_config': if (!full) throw new Error('BT_MODE=full required'); result = await handleManageNginxConfig(manageNginxConfigSchema.parse(args)); break;
        case 'save_file': if (!full) throw new Error('BT_MODE=full required'); result = await handleSaveFile(saveFileSchema.parse(args)); break;
        case 'call_bt_api': if (!full) throw new Error('BT_MODE=full required'); result = await handleCallOfficialApi(callOfficialApiSchema.parse(args)); break;
        default: throw new Error(`Unknown tool: ${name}`);
      }
      return { content:[{ type:'text', text:result }] };
    } catch (error) {
      return { content:[{ type:'text', text:error instanceof Error ? error.message : String(error) }], isError:true };
    }
  });
  return server;
}
