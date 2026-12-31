#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './server.js';

const server = createMcpServer();

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`BT Panel MCP Server running (mode: ${(process.env.BT_MODE || 'readonly').toLowerCase()})\\n`);
}

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

main().catch((error: unknown) => {
  process.stderr.write(`Fatal error: ${error instanceof Error ? error.stack : String(error)}\\n`);
  process.exit(1);
});
