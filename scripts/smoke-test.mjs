import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { BT_OFFICIAL_API_OPERATIONS } from '../dist/api-catalog.generated.js';
import { callBtApi } from '../dist/bt-client.js';
import { assertOperationAllowedForPanelVersion, getConfiguredCompatibilityAllowlist } from '../dist/tools/compatibility.js';

const ACTION_ROUTES = new Set([
  '/acme', '/crontab', '/data', '/database', '/deployment', '/files', '/ftp', '/password',
  '/push', '/site', '/ssh_security', '/ssl', '/system', '/task', '/warning', '/xterm',
]);

function assertCatalog() {
  assert.equal(BT_OFFICIAL_API_OPERATIONS.length, 369);
  assert.equal(new Set(BT_OFFICIAL_API_OPERATIONS.map((operation) => operation.id)).size, 369);
  for (const operation of BT_OFFICIAL_API_OPERATIONS) {
    assert.match(operation.path, /^\//);
    assert.ok(!operation.path.includes('<'));
    assert.ok(['GET', 'POST'].includes(operation.method));
    if (ACTION_ROUTES.has(operation.path)) assert.match(operation.action ?? '', /^[A-Za-z_][A-Za-z0-9_]*$/);
  }

  const requiredOperations = [
    'files/MvFile',
    'files/CreateDir',
    'files/DeleteFile',
    'push/get_push_logs',
    'task/get_task_find',
    'xterm/set_completion_tool_status',
    'xterm/set_terminal_theme',
    'xterm/set_ai_shell_status',
    'xterm/set_ai_shell_analyze',
  ];
  for (const operationId of requiredOperations) {
    assert.ok(BT_OFFICIAL_API_OPERATIONS.some((operation) => operation.id === operationId));
  }
}

function startMockPanel(version = '11.7.0') {
  const requests = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      requests.push({ method: request.method, url: request.url, body });
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(request.url.startsWith('/system?') ? { version } : { ok: true }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, port: server.address().port }));
  });
}

function textResult(result) {
  const content = result.content?.find((item) => item.type === 'text');
  assert.ok(content && content.type === 'text');
  return content.text;
}

async function connectClient(mode, panelUrl, extraEnv = {}) {
  const client = new Client({ name: 'bt-panel-mcp-smoke-test', version: '1.0.0' }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/index.js'],
    env: { ...process.env, BT_PANEL_URL: panelUrl, BT_API_KEY: 'test-api-key', BT_MODE: mode, BT_CONFIRM_TOKEN: 'test-confirmation-token-1234567890', ...extraEnv },
  });
  await client.connect(transport);
  return client;
}

async function main() {
  assertCatalog();
  const legacyVersion = { version: '7.7.0', major: 7, minor: 7, patch: 0, detected: true, profile: 'below-catalog-baseline' };
  assert.throws(() => assertOperationAllowedForPanelVersion('site/AddSite', legacyVersion, []), /未加入 BT_COMPAT_API_ALLOWLIST/);
  assert.doesNotThrow(() => assertOperationAllowedForPanelVersion('site/AddSite', legacyVersion, ['site/AddSite']));
  const previousAllowlist = process.env.BT_COMPAT_API_ALLOWLIST;
  process.env.BT_COMPAT_API_ALLOWLIST = JSON.stringify({ '7.7.0':['site/AddSite'], '7.8.0':['data/getData'] });
  assert.deepEqual(getConfiguredCompatibilityAllowlist('7.7.0'), ['site/AddSite']);
  assert.deepEqual(getConfiguredCompatibilityAllowlist('7.7.1'), []);
  if (previousAllowlist === undefined) delete process.env.BT_COMPAT_API_ALLOWLIST;
  else process.env.BT_COMPAT_API_ALLOWLIST = previousAllowlist;
  const belowBaselineVersion = { version: '11.6.0', major: 11, minor: 6, patch: 0, detected: true, profile: 'below-catalog-baseline' };
  assert.throws(() => assertOperationAllowedForPanelVersion('files/MvFile', belowBaselineVersion, []), /未加入 BT_COMPAT_API_ALLOWLIST/);
  const baselineVersion = { version: '11.7.0', major: 11, minor: 7, patch: 0, detected: true, profile: 'catalog-baseline-or-newer' };
  assert.doesNotThrow(() => assertOperationAllowedForPanelVersion('files/MvFile', baselineVersion, []));
  const mock = await startMockPanel();
  const panelUrl = `http://127.0.0.1:${mock.port}/security-entry`;

  try {
    process.env.BT_PANEL_URL = panelUrl;
    process.env.BT_API_KEY = 'test-api-key';
    await callBtApi('POST', '/site', { action: 'AddSite', payload: ['a', 'b'] });
    await callBtApi('GET', '/btdocker/container/get_list', { page: 1 });

    const fullClient = await connectClient('full', panelUrl);
    try {
      const toolList = await fullClient.listTools();
      assert.equal(toolList.tools.length, 18);
      assert.ok(toolList.tools.some((tool) => tool.name === 'call_bt_api'));

      for (const action of ['site/AddSite', 'site/SiteStart']) {
        const risk = JSON.parse(textResult(await fullClient.callTool({
          name: 'search_bt_api',
          arguments: { query: action, include_parameters: true },
        })));
        const operation = risk.operations.find((item) => item.operation === action);
        assert.ok(operation, `missing catalog action ${action}`);
        assert.equal(operation.requires_confirmation, true, `${action} must require server confirmation`);
      }

      const compatibility = JSON.parse(textResult(await fullClient.callTool({
        name: 'get_panel_compatibility',
        arguments: { refresh: true },
      })));
      assert.equal(compatibility.panel.version, '11.7.0');
      assert.equal(compatibility.policy, 'catalog_baseline_or_newer');

      const definition = JSON.parse(textResult(await fullClient.callTool({
        name: 'get_bt_api_operation',
        arguments: { operation: 'files/MvFile' },
      })));
      assert.equal(definition.action, 'MvFile');
      assert.ok(definition.parameters.some((parameter) => parameter.name === 'sfile' && parameter.required));
      assert.ok(definition.parameters.some((parameter) => parameter.name === 'dfile' && parameter.required));

      const invocation = JSON.parse(textResult(await fullClient.callTool({
        name: 'call_bt_api',
        arguments: { operation: 'files/MvFile', params: { sfile: '/source', dfile: '/target' }, confirmation: 'test-confirmation-token-1234567890' },
      })));
      assert.equal(invocation.operation, 'files/MvFile');
      assert.deepEqual(invocation.result, { ok: true });
    } finally {
      await fullClient.close();
    }

    const readonlyClient = await connectClient('readonly', panelUrl);
    try {
      const toolList = await readonlyClient.listTools();
      assert.equal(toolList.tools.length, 12);
      assert.ok(toolList.tools.some((tool) => tool.name === 'search_bt_api'));
      assert.ok(!toolList.tools.some((tool) => tool.name === 'call_bt_api'));
    } finally {
      await readonlyClient.close();
    }

    assert.equal(mock.requests.length, 4);
    assert.equal(mock.requests[0].method, 'POST');
    assert.match(mock.requests[0].body, /request_time=/);
    assert.match(mock.requests[0].body, /request_token=/);
    assert.match(mock.requests[0].body, /payload=%5B%22a%22%2C%22b%22%5D/);
    assert.equal(mock.requests[1].method, 'GET');
    assert.match(mock.requests[1].url, /page=1/);
    assert.match(mock.requests[1].url, /request_token=/);
    assert.equal(mock.requests[2].method, 'POST');
    assert.match(mock.requests[2].url, /action=GetSystemTotal/);
    assert.equal(mock.requests[3].method, 'POST');
    assert.match(mock.requests[3].body, /action=MvFile/);
    assert.match(mock.requests[3].body, /sfile=%2Fsource/);
    assert.match(mock.requests[3].body, /dfile=%2Ftarget/);
  } finally {
    await new Promise((resolve) => mock.server.close(resolve));
  }

  const legacyMock = await startMockPanel('7.7.0');
  const legacyUrl = `http://127.0.0.1:${legacyMock.port}/security-entry`;
  try {
    const blockedClient = await connectClient('readonly', legacyUrl, {
      BT_COMPAT_API_ALLOWLIST: '{}',
    });
    try {
      const compatibility = JSON.parse(textResult(await blockedClient.callTool({
        name: 'get_panel_compatibility',
        arguments: { refresh: true },
      })));
      assert.equal(compatibility.panel.version, '7.7.0');
      assert.equal(compatibility.policy, 'below_catalog_baseline_allowlist_required');

      const blocked = await blockedClient.callTool({ name: 'list_sites', arguments: {} });
      assert.equal(blocked.isError, true);
      assert.ok(textResult(blocked).includes('data/getData'));
      assert.equal(legacyMock.requests.length, 1, 'legacy operation must be blocked before the API request');
    } finally {
      await blockedClient.close();
    }

    const allowedClient = await connectClient('readonly', legacyUrl, {
      BT_COMPAT_API_ALLOWLIST: JSON.stringify({ '7.7.0': ['data/getData'] }),
    });
    try {
      const allowed = await allowedClient.callTool({ name: 'list_sites', arguments: {} });
      assert.equal(allowed.isError, undefined);
      assert.match(textResult(allowed), /未找到任何网站/);
    } finally {
      await allowedClient.close();
    }
    assert.equal(legacyMock.requests.length, 3, 'exact-version allowlist should permit one version probe and one API call per process');
  } finally {
    await new Promise((resolve) => legacyMock.server.close(resolve));
  }
}

await main();
process.stdout.write('Smoke tests passed.\n');
