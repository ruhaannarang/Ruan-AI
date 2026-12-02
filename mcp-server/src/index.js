import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerLocalTools } from './registerLocalTools.js';
import { registerIntegrationTools } from './registerIntegrationTools.js';

/**
 * Ruan AI MCP Server
 * Communicates over stdio using JSON-RPC (stdout is strictly protocol traffic; logs go to stderr).
 */
export function createRuanMcpServer() {
  const server = new McpServer(
    {
      name: 'ruan-ai-mcp-server',
      version: '0.1.0'
    },
    {
      instructions:
        'Ruan AI MCP server providing local Windows computer interaction (files, apps, system controls) and personal productivity/developer integrations.'
    }
  );

  registerLocalTools(server);
  registerIntegrationTools(server);

  return server;
}

async function main() {
  const server = createRuanMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[Ruan-MCP-Server] Connected via stdio transport');
}

// Only start stdio loop when launched as main process
const isMainModule = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMainModule) {
  main().catch((err) => {
    console.error('[Ruan-MCP-Server] Fatal startup error:', err);
    process.exit(1);
  });
}
