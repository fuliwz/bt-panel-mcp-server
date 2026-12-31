import crypto from 'node:crypto';
import express, { type RequestHandler } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer } from './server.js';

export interface McpHttpAuthHandlers {
  protectedResourceMetadataPath: string;
  protectedResourceMetadataHandler: RequestHandler;
  bearerAuth: RequestHandler;
}

export interface McpHttpAppOptions {
  resourcePath: string;
  mode: 'readonly' | 'full';
  auth: McpHttpAuthHandlers;
  maxSessions?: number;
}

export function createMcpHttpApp({ resourcePath, mode, auth, maxSessions = 100 }: McpHttpAppOptions) {
  if (!/^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(resourcePath) || resourcePath === '/') {
    throw new Error('MCP resource path must be a non-root path containing safe path segments');
  }

  if (!Number.isSafeInteger(maxSessions) || maxSessions < 1 || maxSessions > 10_000) {
    throw new Error('MCP maxSessions must be an integer between 1 and 10000');
  }

  const app = express();
  app.disable('x-powered-by');
  app.get(auth.protectedResourceMetadataPath, auth.protectedResourceMetadataHandler);

  const sessions = new Map<string, StreamableHTTPServerTransport>();

  app.all(resourcePath, auth.bearerAuth, express.json({ limit: '2mb', strict: true, inflate: false }), async (req, res) => {
    try {
      const sessionIdHeader = req.headers['mcp-session-id'];
      if (Array.isArray(sessionIdHeader)) {
        res.status(400).json({ error: 'invalid_session_id' });
        return;
      }
      const sessionId = typeof sessionIdHeader === 'string' ? sessionIdHeader : undefined;
      let transport = sessionId ? sessions.get(sessionId) : undefined;

      if (sessionId && !transport) {
        res.status(404).json({ error: 'session_not_found' });
        return;
      }
      if (!sessionId && req.method !== 'POST') {
        res.status(400).json({ error: 'mcp_session_id_required' });
        return;
      }

      if (!sessionId && req.body?.method !== 'initialize') {
        res.status(400).json({ error: 'initialize_required' });
        return;
      }

      if (!transport && sessions.size >= maxSessions) {
        res.setHeader('Retry-After', '30');
        res.status(503).json({ error: 'session_limit_reached' });
        return;
      }

      if (!transport) {
        const newId = crypto.randomUUID();
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => newId,
        });
        const server = createMcpServer(mode);
        await server.connect(transport);
        sessions.set(newId, transport);
        transport.onclose = () => sessions.delete(newId);
      }

      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      process.stderr.write(`MCP request failed: ${error instanceof Error ? error.stack : String(error)}\n`);
      if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
    }
  });

  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const candidate = error as { status?: unknown; message?: unknown };
    const status = typeof candidate?.status === 'number' && [400, 413, 415].includes(candidate.status)
      ? candidate.status
      : 400;
    process.stderr.write(`Rejected malformed MCP HTTP body: ${typeof candidate?.message === 'string' ? candidate.message : 'unknown parser error'}\n`);
    if (!res.headersSent) res.status(status).json({ error: 'invalid_request_body' });
  });

  async function closeSessions(): Promise<void> {
    const active = [...sessions.values()];
    await Promise.all(active.map(async transport => {
      try { await transport.close(); } catch { /* best-effort session cleanup */ }
    }));
    sessions.clear();
  }

  return { app, sessions, closeSessions };
}
