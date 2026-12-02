import crypto from 'node:crypto';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { config } from '../config/index.js';
import { integrationService } from '../services/integrationService.js';

/**
 * Ruan AI — MCP Client & Local Token Broker Manager
 * Manages the lifecycle of the local MCP server child process over stdio,
 * caches discovered tool definitions + risk metadata, and operates a localhost-only
 * internal token broker so encrypted OAuth tokens are never exposed to the LLM.
 */
class McpClientManager {
  constructor() {
    this._client = null;
    this._transport = null;
    this._connectPromise = null;
    this._tools = [];
    this._toolMap = new Map();
    this._brokerServer = null;
    this._brokerUrl = null;
    this._brokerSecret = crypto.randomBytes(32).toString('hex');
    this._lastError = null;
  }

  /**
   * Starts the ephemeral loopback-only token broker bound strictly to 127.0.0.1.
   */
  async _ensureBroker() {
    if (this._brokerServer && this._brokerUrl) {
      return this._brokerUrl;
    }

    await new Promise((resolve, reject) => {
      const server = http.createServer(async (req, res) => {
        if (req.method !== 'POST' || req.url !== '/internal/token') {
          res.writeHead(404);
          res.end();
          return;
        }

        const secret = req.headers['x-ruan-mcp-secret'];
        if (!secret || secret !== this._brokerSecret) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ connected: false, error: { message: 'Forbidden', code: 'FORBIDDEN' } }));
          return;
        }

        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 16384) req.destroy();
        });

        req.on('end', async () => {
          try {
            const { userId, provider } = JSON.parse(body || '{}');
            const result = await integrationService.getCredentialsForExecution(userId, provider);
            res.writeHead(result.connected ? 200 : 404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(result));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                connected: false,
                error: { message: err.message, code: err.code || 'TOKEN_BROKER_ERROR' }
              })
            );
          }
        });
      });

      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        this._brokerServer = server;
        this._brokerUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    return this._brokerUrl;
  }

  /**
   * Ensures the MCP client is connected to the local MCP server and tools are cached.
   */
  async ensureConnected() {
    if (!config.mcp.enabled) {
      const err = new Error('MCP subsystem is disabled via MCP_ENABLED=false');
      err.code = 'MCP_DISABLED';
      throw err;
    }

    if (this._client && this._tools.length > 0) {
      return this._client;
    }

    if (this._connectPromise) {
      return await this._connectPromise;
    }

    this._connectPromise = (async () => {
      try {
        const brokerUrl = await this._ensureBroker();

        const client = new Client(
          { name: 'ruan-ai-express-host', version: config.version },
          { capabilities: {} }
        );

        const transport = new StdioClientTransport({
          command: process.execPath,
          args: [config.mcp.serverEntry],
          stderr: 'pipe',
          env: {
            ...process.env,
            RUAN_MCP_BROKER_URL: brokerUrl,
            RUAN_MCP_BROKER_SECRET: this._brokerSecret,
            MCP_ALLOWED_ROOTS: config.mcp.allowedRoots || ''
          }
        });

        if (transport.stderr) {
          transport.stderr.on('data', (chunk) => {
            const text = chunk.toString('utf8').trim();
            if (text) console.log(`[MCP-Server] ${text}`);
          });
        }

        transport.onclose = () => {
          console.warn('[MCP-Client] MCP server stdio transport closed');
          this._client = null;
          this._transport = null;
          this._tools = [];
          this._toolMap.clear();
        };

        transport.onerror = (err) => {
          this._lastError = err.message;
          console.error('[MCP-Client] Transport error:', err.message);
        };

        await client.connect(transport);
        const listRes = await client.listTools();
        const tools = Array.isArray(listRes?.tools) ? listRes.tools : [];

        this._client = client;
        this._transport = transport;
        this._tools = tools;
        this._toolMap = new Map(tools.map(t => [t.name, t]));
        this._lastError = null;

        console.log(`[MCP-Client] Connected to Ruan MCP Server (${tools.length} tools registered)`);
        return client;
      } catch (err) {
        this._lastError = err.message;
        this._client = null;
        this._transport = null;
        throw err;
      } finally {
        this._connectPromise = null;
      }
    })();

    return await this._connectPromise;
  }

  /**
   * Lists all registered MCP tools (with schemas and _meta risk metadata).
   */
  async listTools() {
    await this.ensureConnected();
    return this._tools;
  }

  /**
   * Retrieves metadata for a single tool by name.
   */
  async getToolDefinition(name) {
    await this.ensureConnected();
    return this._toolMap.get(name) || null;
  }

  /**
   * Executes an MCP tool call with user context passed safely via _meta (never in LLM arguments).
   */
  async callTool({ name, args = {}, userId = null, signal, timeoutMs, onProgress = null }) {
    const client = await this.ensureConnected();
    const timeout = timeoutMs || config.mcp.executionTimeoutMs || 25000;
    const progressToken =
      typeof onProgress === 'function'
        ? `ruan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
        : undefined;

    const meta = {};
    if (userId) meta.ruanUserId = userId;
    if (progressToken) meta.progressToken = progressToken;

    const result = await client.callTool(
      {
        name,
        arguments: args,
        ...(Object.keys(meta).length > 0 ? { _meta: meta } : {})
      },
      undefined,
      {
        signal,
        timeout,
        onprogress:
          typeof onProgress === 'function'
            ? (progress) => {
                try {
                  onProgress({
                    toolName: name,
                    progress: progress?.progress,
                    total: progress?.total,
                    message: progress?.message || ''
                  });
                } catch {
                  // Never let a progress listener abort tool completion
                }
              }
            : undefined
      }
    );

    const textBlock = result?.content?.find(c => c.type === 'text')?.text || '';
    let parsed = null;
    try {
      parsed = JSON.parse(textBlock);
    } catch {
      parsed = { ok: !result?.isError, data: textBlock };
    }

    if (result?.isError || parsed?.ok === false) {
      const errMsg = parsed?.error?.message || textBlock || `Tool '${name}' failed`;
      const err = new Error(errMsg);
      err.code = parsed?.error?.code || 'MCP_TOOL_ERROR';
      throw err;
    }

    return parsed?.data !== undefined ? parsed.data : parsed;
  }

  /**
   * Decoupled health check for /api/health. Never throws.
   */
  async checkHealth() {
    if (!config.mcp.enabled) {
      return {
        status: 'disabled',
        enabled: false,
        toolCount: 0,
        categories: [],
        error: null
      };
    }

    try {
      const tools = await this.listTools();
      const categories = Array.from(
        new Set(tools.map(t => t._meta?.category).filter(Boolean))
      );
      return {
        status: 'ready',
        enabled: true,
        toolCount: tools.length,
        categories,
        error: null
      };
    } catch (err) {
      return {
        status: 'error',
        enabled: true,
        toolCount: 0,
        categories: [],
        error: err.message || this._lastError || 'Failed to connect to local MCP server'
      };
    }
  }

  async close() {
    try {
      if (this._client) await this._client.close();
    } catch {}
    try {
      if (this._brokerServer) this._brokerServer.close();
    } catch {}
    this._client = null;
    this._transport = null;
    this._brokerServer = null;
    this._brokerUrl = null;
  }
}

export const mcpClientManager = new McpClientManager();

