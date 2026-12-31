import { authplaneMcpAuth } from '@authplane/mcp';
import { createMcpHttpApp } from './http-app.js';

const host = process.env.MCP_HOST || '127.0.0.1';
const port = Number(process.env.MCP_PORT || '8100');
const issuerEnv = process.env.AUTHPLANE_ISSUER;
const resourceEnv = process.env.AUTHPLANE_RESOURCE;
if (!issuerEnv || !resourceEnv) {
  throw new Error('AUTHPLANE_ISSUER and AUTHPLANE_RESOURCE are required');
}

const issuer = new URL(issuerEnv).origin;
const resourceUrl = new URL(resourceEnv);
if (resourceUrl.search || resourceUrl.hash || resourceUrl.username || resourceUrl.password) {
  throw new Error('AUTHPLANE_RESOURCE must be an absolute URL without query, fragment, or credentials');
}
const resource = resourceUrl.toString().replace(/\/$/, '');
const resourcePath = resourceUrl.pathname.replace(/\/$/, '') || '/';
if (resourcePath === '/' || !/^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(resourcePath)) {
  throw new Error('AUTHPLANE_RESOURCE must use a non-root URL path containing safe path segments');
}

const mode = process.env.BT_MODE || 'readonly';
if (!['readonly', 'full'].includes(mode)) throw new Error('BT_MODE must be readonly or full');

async function createAuthWithRetry() {
  let last: unknown;
  for (let attempt = 1; attempt <= 30; attempt++) {
    try {
      return await authplaneMcpAuth({
        issuer,
        resource,
        scopes: mode === 'full' ? ['tools/manage', 'tools/readonly'] : ['tools/readonly'],
      });
    } catch (error) {
      last = error;
      process.stderr.write(`AuthPlane discovery attempt ${attempt}/30 failed: ${error instanceof Error ? error.message : String(error)}\n`);
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  throw new Error(`AuthPlane discovery failed after 30 attempts: ${String(last)}`);
}

const auth = await createAuthWithRetry();
const { app, closeSessions } = createMcpHttpApp({
  resourcePath,
  mode: mode as 'readonly' | 'full',
  auth,
});

const httpServer = app.listen(port, host, () => {
  process.stderr.write(`Baota MCP listening on http://${host}:${port}${resourcePath} mode=${mode}\n`);
});

async function shutdown(): Promise<void> {
  await closeSessions();
  await new Promise<void>(resolve => httpServer.close(() => resolve()));
  process.exit(0);
}

process.once('SIGTERM', () => { void shutdown(); });
process.once('SIGINT', () => { void shutdown(); });
