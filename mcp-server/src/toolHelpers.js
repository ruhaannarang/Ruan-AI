/**
 * Formats a successful tool payload for MCP protocol response.
 * Returns structured JSON text so both LLM orchestrator and UI clients can parse cleanly.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const toolProgressContext = new AsyncLocalStorage();
const PROGRESS_WRAPPED = Symbol('ruanToolProgressWrapped');

/**
 * Wraps server.registerTool idempotently so every MCP tool handler executes inside
 * an AsyncLocalStorage context holding the active RequestHandlerExtra.
 */
export function enableToolProgressContext(server) {
  if (!server || server[PROGRESS_WRAPPED] || typeof server.registerTool !== 'function') {
    return;
  }
  const origRegisterTool = server.registerTool.bind(server);
  server.registerTool = (name, config, handler) => {
    return origRegisterTool(name, config, async (...callbackArgs) => {
      const extra =
        (config?.inputSchema ? callbackArgs[1] : callbackArgs[0]) ||
        callbackArgs[callbackArgs.length - 1];
      return toolProgressContext.run({ toolName: name, extra, step: 0 }, () =>
        handler(...callbackArgs)
      );
    });
  };
  server[PROGRESS_WRAPPED] = true;
}

/**
 * Emits a real-time MCP notifications/progress update to the host if the client
 * supplied _meta.progressToken. Safe no-op outside a progress-enabled call.
 */
export async function emitToolStep(message, total = null) {
  const ctx = toolProgressContext.getStore();
  const extra = ctx?.extra;
  const progressToken = extra?._meta?.progressToken;
  if (!progressToken || typeof extra?.sendNotification !== 'function') {
    return;
  }

  ctx.step += 1;
  try {
    const params = {
      progressToken,
      progress: ctx.step,
      message: String(message || '').trim()
    };
    if (typeof total === 'number') {
      params.total = total;
    }
    await extra.sendNotification({
      method: 'notifications/progress',
      params
    });
  } catch {
    // Never let progress notification transport failure break tool execution
  }
}

const PLACEHOLDER_USERNAMES = new Set([
  'me', 'self', 'my', 'mine', 'user', 'username', 'my_username', 'your_username',
  'connected', 'connected_user', 'connected_account', 'default', 'current',
  'current_user', 'owner', 'account', 'unknown', 'none', 'null', 'undefined',
  'n/a', 'na', 'placeholder', 'example', 'user123', 'test'
]);

/**
 * Returns true if an LLM-supplied username/owner is missing or is a generic placeholder
 * rather than an actual real handle.
 */
export function isPlaceholderUsername(value) {
  if (!value || typeof value !== 'string') return true;
  const raw = value.trim();
  if (!raw) return true;
  if (/^[<{[].*[>}\]]$/.test(raw)) return true;
  const normalized = raw.replace(/^[<"'`@]+|[>"'`]+$/g, '').trim().toLowerCase();
  if (!normalized || PLACEHOLDER_USERNAMES.has(normalized)) return true;
  if (/^(your|my|the|current|connected|default|this)[ _-]*(user(name)?|account|profile|handle|login)$/i.test(normalized)) {
    return true;
  }
  return false;
}

/**
 * Resolves a real username/owner, falling back to the connected account credential
 * whenever the input is blank or looks like an LLM placeholder.
 */
export function resolveTargetUsername(provided, fallback) {
  if (!isPlaceholderUsername(provided)) {
    return String(provided).trim().replace(/^@/, '');
  }
  return String(fallback || '').trim().replace(/^@/, '');
}

export function okToolResult(data) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ ok: true, data })
      }
    ]
  };
}

/**
 * Formats a tool error result cleanly without crashing the MCP server process.
 */
export function errToolResult(err, fallbackCode = 'TOOL_EXECUTION_ERROR') {
  const message = err?.message || String(err || 'Unknown tool error');
  const code = err?.code || fallbackCode;
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ok: false,
          error: { message, code }
        })
      }
    ]
  };
}

/**
 * Resolves per-user credentials for an external integration via Ruan's internal loopback token broker
 * (authenticated via per-spawn MCP_BROKER_SECRET and opaque userId in MCP _meta, never via LLM arguments),
 * falling back to standalone environment variables when run outside Ruan Express host.
 *
 * @param {Object} extra - MCP request handler extra context
 * @param {'google_workspace' | 'notion' | 'github' | 'leetcode'} provider
 * @returns {Promise<Object>}
 */
export async function resolveIntegrationCredentials(extra, provider) {
  await emitToolStep(`Resolving encrypted ${provider} credentials from local vault...`);
  const userId = extra?._meta?.ruanUserId;
  const brokerUrl = process.env.RUAN_MCP_BROKER_URL;
  const brokerSecret = process.env.RUAN_MCP_BROKER_SECRET;

  if (userId && brokerUrl && brokerSecret) {
    const response = await fetch(`${brokerUrl}/internal/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ruan-Mcp-Secret': brokerSecret
      },
      body: JSON.stringify({ userId, provider }),
      signal: extra?.signal
    });

    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.connected) {
      const err = new Error(
        data?.error?.message ||
          `${provider} is not connected for your account. Open Connections in Ruan AI to connect it first.`
      );
      err.code = data?.error?.code || 'INTEGRATION_NOT_CONNECTED';
      throw err;
    }

    return data.credentials || {};
  }

  // Standalone stdio mode fallback (.env)
  if (provider === 'google_workspace') {
    const token = process.env.GOOGLE_ACCESS_TOKEN;
    if (!token) {
      const err = new Error('Google Calendar/Tasks is not connected. Connect Google Workspace in Ruan AI Connections.');
      err.code = 'INTEGRATION_NOT_CONNECTED';
      throw err;
    }
    return { accessToken: token };
  }

  if (provider === 'notion') {
    const token = process.env.NOTION_TOKEN;
    if (!token) {
      const err = new Error('Notion is not connected. Add your Notion Integration Token in Ruan AI Connections.');
      err.code = 'INTEGRATION_NOT_CONNECTED';
      throw err;
    }
    return { token };
  }

  if (provider === 'github') {
    const token = process.env.GITHUB_TOKEN || '';
    const username = process.env.GITHUB_USERNAME || '';
    if (!token && !username) {
      const err = new Error('GitHub is not connected. Connect your GitHub username or PAT in Ruan AI Connections.');
      err.code = 'INTEGRATION_NOT_CONNECTED';
      throw err;
    }
    return { token, username };
  }

  if (provider === 'leetcode') {
    const username = process.env.LEETCODE_USERNAME || '';
    if (!username) {
      const err = new Error('LeetCode profile is not connected. Save your LeetCode username in Ruan AI Connections.');
      err.code = 'INTEGRATION_NOT_CONNECTED';
      throw err;
    }
    return { username };
  }

  throw new Error(`Unknown integration provider '${provider}'`);
}

