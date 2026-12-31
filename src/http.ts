import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer } from './server.js';
import { createRemoteAuth } from './remote-auth.js';
import { createServer } from 'node:http';
import { URL } from 'node:url';

const host = process.env.MCP_HOST || '127.0.0.1';
const port = Number(process.env.MCP_PORT || '8100');
const issuer = process.env.OAUTH_ISSUER;
const resource = process.env.MCP_PUBLIC_URL;
const mode = (process.env.BT_MODE || 'readonly').toLowerCase();
if (!issuer || !resource) throw new Error('OAUTH_ISSUER and MCP_PUBLIC_URL are required');
if (!['readonly', 'full'].includes(mode)) throw new Error('BT_MODE must be readonly or full');

const auth = await createRemoteAuth({ issuer, resource, mode });
const mcp = createMcpServer(mode);

const httpServer = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource/mcp') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(auth.protectedResourceMetadata));
      return;
    }
    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }
    const checked = await auth.authenticate(req.headers.authorization);
    if (!checked.ok) {
      res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': checked.wwwAuthenticate, 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
    res.on('close', () => void transport.close());
  } catch (error) {
    process.stderr.write(`HTTP MCP error: ${error instanceof Error ? error.stack : String(error)}\n`);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal_error' }));
    }
  }
});
httpServer.listen(port, host, () => process.stderr.write(`BT Panel MCP listening on ${host}:${port}/mcp mode=${mode}\n`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => httpServer.close(() => process.exit(0)));
