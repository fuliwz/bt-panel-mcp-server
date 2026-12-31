import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpHttpApp } from '../dist/http-app.js';

const passAuth = (_req, _res, next) => next();
const auth = {
  protectedResourceMetadataPath: '/.well-known/oauth-protected-resource/test',
  protectedResourceMetadataHandler: (_req, res) => res.json({ resource: 'https://example.test/mcp' }),
  bearerAuth: passAuth,
};

async function main() {
  assert.throws(() => createMcpHttpApp({
    resourcePath: '/',
    mode: 'readonly',
    auth,
  }), /non-root path/);

  const { app, sessions, closeSessions } = createMcpHttpApp({
    resourcePath: '/bt-panel-mcp',
    mode: 'readonly',
    auth,
  });
  const server = createServer(app);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const endpoint = `${baseUrl}/bt-panel-mcp`;

  try {
    const metadata = await fetch(`${baseUrl}${auth.protectedResourceMetadataPath}`);
    assert.equal(metadata.status, 200);
    assert.equal((await metadata.json()).resource, 'https://example.test/mcp');

    const getWithoutSession = await fetch(endpoint, { method: 'GET' });
    assert.equal(getWithoutSession.status, 400);

    const unknownSession = await fetch(endpoint, {
      method: 'GET',
      headers: { 'mcp-session-id': 'not-a-real-session' },
    });
    assert.equal(unknownSession.status, 404);

    const client = new Client(
      { name: 'bt-panel-http-smoke-test', version: '1.0.0' },
      { capabilities: {} },
    );
    const transport = new StreamableHTTPClientTransport(new URL(endpoint));
    await client.connect(transport);
    try {
      const listed = await client.listTools();
      assert.equal(listed.tools.length, 12);
      assert.ok(listed.tools.some(tool => tool.name === 'get_panel_compatibility'));
      assert.equal(sessions.size, 1, 'one initialized MCP session should be registered');
    } finally {
      await client.close();
    }
  } finally {
    await closeSessions();
    assert.equal(sessions.size, 0);
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

await main();
process.stdout.write('HTTP transport smoke tests passed.\n');
