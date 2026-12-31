import { z } from 'zod';
import {
  BT_OFFICIAL_API_CATALOG_VERSION,
  BT_OFFICIAL_API_OPERATION_BY_ID,
  BT_OFFICIAL_API_OPERATIONS,
  type BtApiOperation,
} from '../api-catalog.generated.js';
import { callBtApi } from '../bt-client.js';
import { assertOperationAllowedForPanelVersion, detectPanelVersion } from './compatibility.js';

const paramsSchema = z.record(z.string(), z.unknown());
export const searchOfficialApiSchema = z.object({
  query: z.string().trim().optional(),
  module: z.string().trim().optional(),
  include_parameters: z.boolean().default(false),
  limit: z.number().int().min(1).max(100).default(30),
});
export const getOfficialApiOperationSchema = z.object({ operation: z.string().min(1) });
export const callOfficialApiSchema = z.object({
  operation: z.string().min(1),
  params: paramsSchema.default({}),
  confirmation: z.string().optional().describe('所有 POST 请求及高风险操作必须提供；须等于服务器环境变量 BT_CONFIRM_TOKEN'),
});
export type SearchOfficialApiInput = z.infer<typeof searchOfficialApiSchema>;
export type GetOfficialApiOperationInput = z.infer<typeof getOfficialApiOperationSchema>;
export type CallOfficialApiInput = z.infer<typeof callOfficialApiSchema>;

function getOperation(id: string): BtApiOperation {
  const op = BT_OFFICIAL_API_OPERATION_BY_ID.get(id);
  if (!op) throw new Error(`Unknown official BT API operation: ${id}`);
  return op;
}
function highRisk(op: BtApiOperation): boolean {
  // Baota uses POST for both reads and writes. Do not infer safety from action names:
  // any POST may mutate server state unless the protocol explicitly classifies it as GET.
  if (op.method === 'POST') return true;
  return /delete|remove|drop|clear|purge|uninstall|restart|stop|upgrade|save|write|chmod|chown|kill|modify|set|update|edit|reset|rebuild|restore|import|revoke|disable/i.test(
    `${op.id} ${op.title} ${op.description}`,
  );
}
export async function handleSearchOfficialApi(input: SearchOfficialApiInput): Promise<string> {
  const q = input.query?.toLowerCase() ?? '';
  const ops = BT_OFFICIAL_API_OPERATIONS.filter(op =>
    (!input.module || op.id.split('/')[0]?.toLowerCase() === input.module.toLowerCase()) &&
    (!q || [op.id, op.title, op.description, op.path, op.action ?? ''].join(' ').toLowerCase().includes(q)),
  );
  return JSON.stringify({
    catalog_version: BT_OFFICIAL_API_CATALOG_VERSION,
    total_operations: BT_OFFICIAL_API_OPERATIONS.length,
    matching_operations: ops.length,
    operations: ops.slice(0, input.limit).map(op => ({
      operation: op.id, title: op.title, description: op.description, method: op.method,
      path: op.path, action: op.action,
      required_params: op.parameters.filter(p => p.required).map(p => p.name),
      ...(input.include_parameters ? { parameters: op.parameters } : {}),
      requires_confirmation: highRisk(op),
    })),
  }, null, 2);
}
export async function handleGetOfficialApiOperation(input: GetOfficialApiOperationInput): Promise<string> {
  const op = getOperation(input.operation);
  return JSON.stringify({
    catalog_version: BT_OFFICIAL_API_CATALOG_VERSION,
    operation: op.id, title: op.title, description: op.description,
    method: op.method, path: op.path, action: op.action,
    parameters: op.parameters, requires_confirmation: highRisk(op),
  }, null, 2);
}
export async function handleCallOfficialApi(input: CallOfficialApiInput): Promise<string> {
  const op = getOperation(input.operation);
  const reserved = ['action', 'request_time', 'request_token', '__confirm'];
  if (reserved.some(key => Object.hasOwn(input.params, key))) {
    throw new Error('Reserved API signature/action parameters cannot be supplied in params');
  }
  const missing = op.parameters.filter(p => p.required && input.params[p.name] === undefined).map(p => p.name);
  if (missing.length) throw new Error(`Missing required parameters: ${missing.join(', ')}`);
  const panelVersion = await detectPanelVersion();
  assertOperationAllowedForPanelVersion(op.id, panelVersion);
  if (highRisk(op)) {
    const expected = process.env.BT_CONFIRM_TOKEN ?? '';
    if (expected.length < 24 || input.confirmation !== expected) {
      throw new Error('POST or high-risk API operation blocked. Require explicit approval and matching BT_CONFIRM_TOKEN confirmation.');
    }
  }
  const result = await callBtApi(op.method, op.path, { ...input.params, ...(op.action ? { action: op.action } : {}) });
  return JSON.stringify({ operation: op.id, method: op.method, path: op.path, result }, null, 2);
}
