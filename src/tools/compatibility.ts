import { z } from 'zod';
import { callBtApi } from '../bt-client.js';

export const getPanelCompatibilitySchema = z.object({ refresh: z.boolean().default(false) });
export type GetPanelCompatibilityInput = z.infer<typeof getPanelCompatibilitySchema>;

export interface PanelVersionInfo {
  version: string | null;
  major: number | null;
  minor: number | null;
  patch: number | null;
  detected: boolean;
  profile: 'below-catalog-baseline' | 'catalog-baseline-or-newer' | 'unknown';
}

let cachedVersion: PanelVersionInfo | undefined;
let cachedAt = 0;
let pendingDetection: Promise<PanelVersionInfo> | undefined;
const CACHE_TTL_MS = 60_000;

function parseVersion(value: unknown): PanelVersionInfo {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return { version: null, major: null, minor: null, patch: null, detected: false, profile: 'unknown' };
  }
  const version = String(value).trim();
  const match = version.match(/^v?(\d+)\.(\d+)(?:\.(\d+))?/i);
  if (!match) {
    return { version, major: null, minor: null, patch: null, detected: false, profile: 'unknown' };
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3] || 0);
  const meetsBaseline = major > 11 || (major === 11 && minor >= 7);
  return {
    version,
    major,
    minor,
    patch,
    detected: true,
    profile: meetsBaseline ? 'catalog-baseline-or-newer' : 'below-catalog-baseline',
  };
}

function extractVersion(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return undefined;
  const value = payload as Record<string, unknown>;
  if (value.version !== undefined) return value.version;
  if (value.data && typeof value.data === 'object') {
    const data = value.data as Record<string, unknown>;
    if (data.version !== undefined) return data.version;
  }
  if (value.panel && typeof value.panel === 'object') {
    const panel = value.panel as Record<string, unknown>;
    if (panel.version !== undefined) return panel.version;
  }
  return undefined;
}

export async function detectPanelVersion(refresh = false): Promise<PanelVersionInfo> {
  if (!refresh && cachedVersion && Date.now() - cachedAt < CACHE_TTL_MS) return cachedVersion;
  if (!refresh && pendingDetection) return pendingDetection;

  pendingDetection = (async () => {
    const response = await callBtApi('POST', '/system?action=GetSystemTotal');
    const detected = parseVersion(extractVersion(response));
    cachedVersion = detected;
    cachedAt = Date.now();
    return detected;
  })();

  try {
    return await pendingDetection;
  } finally {
    pendingDetection = undefined;
  }
}

function versionKey(version: PanelVersionInfo): string | undefined {
  if (!version.detected || version.major === null || version.minor === null) return undefined;
  return `${version.major}.${version.minor}.${version.patch ?? 0}`;
}

export function getConfiguredCompatibilityAllowlist(panelVersion?: string): string[] {
  const raw = process.env.BT_COMPAT_API_ALLOWLIST || '{}';
  let configured: unknown;
  try {
    configured = JSON.parse(raw);
  } catch {
    throw new Error('BT_COMPAT_API_ALLOWLIST 必须是按精确面板版本映射 operation ID 数组的 JSON 对象');
  }
  if (!configured || typeof configured !== 'object' || Array.isArray(configured)) {
    throw new Error('BT_COMPAT_API_ALLOWLIST 必须是 JSON 对象，例如 {"7.7.0":["site/AddSite"]}');
  }
  const list = (configured as Record<string, unknown>)[panelVersion || ''];
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.some(item => typeof item !== 'string' || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(item))) {
    throw new Error(`BT_COMPAT_API_ALLOWLIST 中 ${panelVersion} 的值必须是精确 operation ID 字符串数组`);
  }
  if (new Set(list).size !== list.length) {
    throw new Error(`BT_COMPAT_API_ALLOWLIST 中 ${panelVersion} 不允许重复 operation ID`);
  }
  return list as string[];
}

export function assertOperationAllowedForPanelVersion(
  operationId: string,
  version: PanelVersionInfo,
  allowlist?: string[],
): void {
  if (!version.detected) {
    if (process.env.BT_COMPAT_ALLOW_UNKNOWN_VERSION === 'true') return;
    throw new Error(
      '无法识别宝塔面板版本，已阻止通用官方 API 调用。请先检查 GetSystemTotal 返回值；只有确认目标面板兼容后，才可显式设置 BT_COMPAT_ALLOW_UNKNOWN_VERSION=true。',
    );
  }

  // The embedded catalog is based on the v11.7.0 documentation/source snapshot.
  // Older versions require an explicit, administrator-maintained operation allowlist.
  // The version probe itself is a successful read-only call and must remain available.
  if (operationId === 'system/GetSystemTotal') return;
  const belowBaseline = version.major !== null && (version.major < 11 || (version.major === 11 && (version.minor ?? 0) < 7));
  const effectiveAllowlist = allowlist ?? getConfiguredCompatibilityAllowlist(versionKey(version));
  if (belowBaseline && !effectiveAllowlist.includes(operationId)) {
    throw new Error(
      `当前宝塔面板版本为 ${version.version}，低于 API 目录基线 v11.7.0。操作 ${operationId} 未加入 BT_COMPAT_API_ALLOWLIST，已阻止调用。请先在同版本测试环境验证该操作和参数，再将精确 operation ID 加入 allowlist。`,
    );
  }
}

export async function handleGetPanelCompatibility(input: GetPanelCompatibilityInput): Promise<string> {
  const version = await detectPanelVersion(input.refresh);
  const allowlist = getConfiguredCompatibilityAllowlist(version.version ?? undefined);
  return JSON.stringify({
    panel: version,
    api_catalog: {
      baseline: '11.7.0',
      operations: 369,
      source_revision: '1f8efe62fa9757d71a7259b063bd63e3775e2e3c',
    },
    policy: version.detected
      ? version.profile === 'below-catalog-baseline'
        ? 'below_catalog_baseline_allowlist_required'
        : 'catalog_baseline_or_newer'
      : 'version_unknown_blocked',
    legacy_allowlist: allowlist,
    notes: [
      'API 目录定义来自宝塔 v11.7.0 文档/源码快照，不代表所有目标面板均支持全部操作。',
      '低于 v11.7.0 目录基线的面板只允许执行显式加入 BT_COMPAT_API_ALLOWLIST 的官方 API operation ID。',
      '高层网站、日志、文件工具使用独立封装接口，仍需在目标面板版本实际验证。',
      '此检测不会执行写入探测，也不会因某个 API 返回失败就自动推断该接口不存在。',
    ],
  }, null, 2);
}
