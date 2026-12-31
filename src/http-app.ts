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
}

export function createMcpHttpApp({ resourcePath, mode, auth }: McpHttpAppOptions) {
  if (!/^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(resourcePath) || resourcePath === '/') {
    throw new Error('MCP resource path must be a non-root path containing safe path segments');
  }

  const app = express();
  app.use(express.json({ limit: '2mb', strict: true, inflate: false }));
  app.get(auth.protectedResourceMetadataPath, auth.protectedResourceMetadataHandler);

  const sessions = new Map<string, StreamableHTTPServerTransport>();

  app.all(resourcePath, auth.bearerAuth, async (req, res) => {
    try {
      const sessionIdHeader = req.headers['mcp-session-id'];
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
      process.stderr.write(`MCP request failed: ${error instanceof Error ? error.stack : String(error)}\\n`);
      if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
    }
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
