import crypto from 'node:crypto';
import { config } from '../config/index.js';
import { getDatabase } from '../db/database.js';
import { mcpClientManager } from '../mcp/mcpClientManager.js';

export const TIER_LABELS = {
  0: 'Tier 0 · Read-Only',
  1: 'Tier 1 · Safe Inspection',
  2: 'Tier 2 · Approval Required',
  3: 'Tier 3 · Strict Confirmation'
};

/**
 * Ruan AI — Permission Gate & Action Audit Middleware/Service
 * Enforces Tier 0-3 execution policies, single-use TTL-bound action approvals,
 * and immutable SQLite audit logging.
 */
class PermissionGate {
  /**
   * Classifies a tool invocation and resolves real target previews (e.g., file collision checks,
   * app index verification) BEFORE requesting user approval.
   */
  async evaluateAndBuildPreview({ toolName, args = {}, userId }) {
    const toolDef = await mcpClientManager.getToolDefinition(toolName);
    if (!toolDef) {
      const err = new Error(`Unknown MCP tool '${toolName}'`);
      err.code = 'UNKNOWN_TOOL';
      err.statusCode = 400;
      throw err;
    }

    const meta = toolDef._meta || {};
    let tier = typeof meta.tier === 'number' ? meta.tier : 2;
    const category = meta.category || 'general';
    const provider = meta.provider || 'local';
    let requiresApproval = meta.requiresApproval !== undefined ? Boolean(meta.requiresApproval) : tier >= 2;
    let resolvedTargets = { ...args };
    let warning = null;
    let details = [];

    // Pre-flight inspection for file copy/move: resolve real paths + detect overwrite collisions
    if (toolName === 'copy_file' || toolName === 'move_file') {
      const preview = await mcpClientManager.callTool({
        name: 'preview_transfer_paths',
        args: { source: args.source, destination: args.destination },
        userId
      });
      resolvedTargets = {
        ...args,
        source: preview.sourcePath,
        destination: preview.destinationPath,
        destinationExists: preview.destinationExists
      };
      details = [
        { label: 'Source', value: preview.sourcePath },
        { label: 'Destination', value: preview.destinationPath }
      ];
      if (preview.destinationExists) {
        tier = 3;
        requiresApproval = true;
        resolvedTargets.overwrite = true;
        warning = 'Destination already exists and will be overwritten if approved.';
      }
    } else if (toolName === 'rename_file') {
      details = [
        { label: 'Path', value: args.path },
        { label: 'New Name', value: args.newName }
      ];
    } else if (toolName === 'trash_file') {
      tier = 3;
      requiresApproval = true;
      const info = await mcpClientManager.callTool({
        name: 'get_file_info',
        args: { path: args.path },
        userId
      });
      resolvedTargets = { path: info.path, type: info.type };
      details = [
        { label: 'Target', value: info.path },
        { label: 'Recovery', value: 'Windows Recycle Bin (Recoverable)' }
      ];
      warning = 'This item will be moved to the Windows Recycle Bin.';
    } else if (toolName === 'launch_app') {
      const match = await mcpClientManager.callTool({
        name: 'resolve_app',
        args: { appName: args.appName },
        userId
      });
      if (!match?.bestMatch) {
        const err = new Error(`No installed Windows application matched '${args.appName}'.`);
        err.code = 'APP_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }
      resolvedTargets = { appName: match.bestMatch.name, kind: match.bestMatch.kind };
      details = [
        { label: 'Application', value: match.bestMatch.name },
        { label: 'Type', value: match.bestMatch.kind.toUpperCase() }
      ];
    } else if (toolName === 'set_wifi' || toolName === 'set_bluetooth') {
      const label = toolName === 'set_wifi' ? 'Wi-Fi Radio' : 'Bluetooth Radio';
      details = [
        { label: 'Target', value: label },
        { label: 'Action', value: String(args.action || 'toggle').toUpperCase() }
      ];
    } else if (toolName === 'calendar_create_event' || toolName === 'calendar_update_event') {
      details = [
        { label: 'Event', value: args.summary || '(Untitled)' },
        { label: 'Start', value: args.start || '—' },
        { label: 'End', value: args.end || '—' }
      ];
      if (args.location) details.push({ label: 'Location', value: args.location });
    } else if (toolName === 'tasks_create_task') {
      details = [
        { label: 'Task', value: args.title || '(Untitled)' },
        ...(args.due ? [{ label: 'Due', value: args.due }] : [])
      ];
    } else if (toolName === 'gmail_send_message' || toolName === 'gmail_create_draft') {
      details = [
        { label: 'To', value: args.to || '—' },
        ...(args.cc ? [{ label: 'Cc', value: args.cc }] : []),
        { label: 'Subject', value: args.subject || '(No Subject)' },
        ...(args.body ? [{ label: 'Body Preview', value: String(args.body).slice(0, 180) }] : [])
      ];
      if (toolName === 'gmail_send_message') {
        warning = 'This will immediately send an email from your Gmail account and cannot be undone.';
      }
    } else if (toolName === 'gmail_modify_labels') {
      details = [
        { label: 'Message ID', value: args.messageId || '—' },
        ...(Array.isArray(args.addLabelIds) && args.addLabelIds.length > 0
          ? [{ label: 'Add Labels', value: args.addLabelIds.join(', ') }]
          : []),
        ...(Array.isArray(args.removeLabelIds) && args.removeLabelIds.length > 0
          ? [{ label: 'Remove Labels', value: args.removeLabelIds.join(', ') }]
          : [])
      ];
    } else if (toolName === 'gmail_trash_message') {
      details = [
        { label: 'Message ID', value: args.messageId || '—' },
        { label: 'Destination', value: 'Gmail Trash (Recoverable for 30 days)' }
      ];
      warning = 'This email will be moved to your Gmail Trash.';
    } else if (toolName === 'notion_create_page' || toolName === 'notion_append_blocks') {
      details = [
        { label: 'Target', value: args.title || args.pageId || 'Notion Workspace' },
        ...(args.content ? [{ label: 'Content Preview', value: String(args.content).slice(0, 140) }] : [])
      ];
    } else {
      details = Object.entries(args || {})
        .slice(0, 5)
        .map(([k, v]) => ({
          label: k,
          value: typeof v === 'string' ? v.slice(0, 160) : JSON.stringify(v)
        }));
    }

    if (tier === 3 && !warning) {
      warning = 'Strict confirmation required before executing this high-impact action.';
    }

    const summary = this._buildSummary(toolDef.title || toolName, toolName, resolvedTargets);

    return {
      toolName,
      title: toolDef.title || toolName,
      tier,
      tierLabel: TIER_LABELS[tier] || TIER_LABELS[2],
      category,
      provider,
      requiresApproval,
      summary,
      details,
      warning,
      args: resolvedTargets
    };
  }

  _buildSummary(title, toolName, args) {
    if (toolName === 'copy_file') return `Copy ${args.source} → ${args.destination}`;
    if (toolName === 'move_file') return `Move ${args.source} → ${args.destination}`;
    if (toolName === 'rename_file') return `Rename ${args.path} → ${args.newName}`;
    if (toolName === 'create_directory') return `Create folder ${args.path}`;
    if (toolName === 'trash_file') return `Move ${args.path} to Recycle Bin`;
    if (toolName === 'launch_app') return `Open ${args.appName}`;
    if (toolName === 'open_url') return `Open URL ${args.url}`;
    if (toolName === 'set_wifi') return `Turn Wi-Fi ${args.action || 'toggle'}`;
    if (toolName === 'set_bluetooth') return `Turn Bluetooth ${args.action || 'toggle'}`;
    if (toolName === 'set_volume') return `Set volume (${args.action}${args.level !== undefined ? ` ${args.level}%` : ''})`;
    if (toolName === 'set_brightness') return `Set brightness (${args.action}${args.level !== undefined ? ` ${args.level}%` : ''})`;
    if (toolName === 'set_theme') return `Switch Windows theme to ${args.mode}`;
    if (toolName === 'system_power') return `${args.action === 'lock' ? 'Lock workstation' : 'Put PC to sleep'}`;
    if (toolName === 'calendar_create_event') return `Create Google Calendar event "${args.summary}"`;
    if (toolName === 'tasks_create_task') return `Create Google Task "${args.title}"`;
    if (toolName === 'gmail_create_draft') return `Create Gmail draft to ${args.to}: "${args.subject}"`;
    if (toolName === 'gmail_send_message') return `Send Gmail email to ${args.to}: "${args.subject}"`;
    if (toolName === 'gmail_modify_labels') return `Update Gmail labels on message ${args.messageId}`;
    if (toolName === 'gmail_trash_message') return `Move Gmail message ${args.messageId} to Trash`;
    if (toolName === 'notion_create_page') return `Create Notion page "${args.title}"`;
    if (toolName === 'github_create_issue') return `Create GitHub issue in ${args.owner}/${args.repo}`;
    return title;
  }

  /**
   * Checks whether a user has an active session-level approval for a specific Tier 2 scope.
   * Never bypasses Tier 3 destructive actions.
   */
  hasSessionApproval(userId, category, tier) {
    if (!userId || tier >= 3) return false;
    const db = getDatabase();
    const now = Date.now();
    const row = db
      .prepare('SELECT decision, expires_at FROM tool_permissions WHERE user_id = ? AND scope_key = ?')
      .get(userId, `session:${category}`);
    if (!row) return false;
    if (row.expires_at && row.expires_at <= now) return false;
    return row.decision === 'allow';
  }

  grantSessionApproval(userId, category, ttlMs = 4 * 60 * 60 * 1000) {
    if (!userId || !category) return;
    const db = getDatabase();
    const now = Date.now();
    const expiresAt = now + ttlMs;
    const scopeKey = `session:${category}`;
    const existing = db
      .prepare('SELECT id FROM tool_permissions WHERE user_id = ? AND scope_key = ?')
      .get(userId, scopeKey);

    if (existing) {
      db.prepare('UPDATE tool_permissions SET decision = ?, created_at = ?, expires_at = ? WHERE id = ?')
        .run('allow', now, expiresAt, existing.id);
    } else {
      db.prepare('INSERT INTO tool_permissions (id, user_id, scope_key, decision, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), userId, scopeKey, 'allow', now, expiresAt);
    }
  }

  /**
   * Creates a single-use, TTL-bound pending approval request in SQLite.
   */
  createPendingAction({
    userId,
    conversationId = null,
    requestId = null,
    evaluation,
    pendingPlan = null
  }) {
    const db = getDatabase();
    const id = crypto.randomUUID();
    const now = Date.now();
    const expiresAt = now + (config.mcp.approvalTtlMs || 300000);

    db.prepare(`
      INSERT INTO action_requests (
        id, user_id, conversation_id, request_id, tool_name, server_name,
        tier, summary, args_json, resolved_targets_json, pending_plan_json,
        status, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, 'ruan-local', ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(
      id,
      userId,
      conversationId,
      requestId,
      evaluation.toolName,
      evaluation.tier,
      evaluation.summary,
      JSON.stringify(evaluation.args),
      JSON.stringify({
        title: evaluation.title,
        tierLabel: evaluation.tierLabel,
        category: evaluation.category,
        provider: evaluation.provider,
        details: evaluation.details,
        warning: evaluation.warning
      }),
      pendingPlan ? JSON.stringify(pendingPlan) : null,
      now,
      expiresAt
    );

    return {
      actionId: id,
      toolName: evaluation.toolName,
      title: evaluation.title,
      tier: evaluation.tier,
      tierLabel: evaluation.tierLabel,
      category: evaluation.category,
      provider: evaluation.provider,
      summary: evaluation.summary,
      details: evaluation.details,
      warning: evaluation.warning,
      status: 'pending',
      createdAt: now,
      expiresAt
    };
  }

  getActionRequestForUser(actionId, userId) {
    const db = getDatabase();
    const row = db
      .prepare('SELECT * FROM action_requests WHERE id = ? AND user_id = ?')
      .get(actionId, userId);

    if (!row) return null;

    if (row.status === 'pending' && row.expires_at <= Date.now()) {
      db.prepare("UPDATE action_requests SET status = 'expired', decided_at = ? WHERE id = ?")
        .run(Date.now(), row.id);
      row.status = 'expired';
    }

    return row;
  }

  /**
   * Atomically claims a pending action so double-clicks cannot execute it twice.
   */
  claimPendingAction(actionId, userId, targetStatus) {
    const db = getDatabase();
    const now = Date.now();
    const res = db
      .prepare("UPDATE action_requests SET status = ?, decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending' AND expires_at > ?")
      .run(targetStatus, now, actionId, userId, now);
    return res.changes === 1;
  }

  finalizeActionStatus(actionId, status) {
    const db = getDatabase();
    db.prepare('UPDATE action_requests SET status = ? WHERE id = ?').run(status, actionId);
  }

  recordAuditLog({ actionRequestId = null, userId, toolName, tier, args, result = null, status, errorMessage = null, durationMs = 0 }) {
    const db = getDatabase();
    db.prepare(`
      INSERT INTO action_audit_log (
        id, action_request_id, user_id, tool_name, tier,
        args_json, result_json, status, error_message, duration_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      actionRequestId,
      userId,
      toolName,
      tier,
      JSON.stringify(args || {}),
      result ? JSON.stringify(result).slice(0, 4000) : null,
      status,
      errorMessage,
      durationMs,
      Date.now()
    );
  }

  getAuditHistory(userId, limit = 30) {
    const db = getDatabase();
    const rows = db
      .prepare(`
        SELECT id, action_request_id, tool_name, tier, args_json, status, error_message, duration_ms, created_at
        FROM action_audit_log
        WHERE user_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `)
      .all(userId, Math.max(1, Math.min(Number(limit) || 30, 100)));

    return rows.map(r => ({
      id: r.id,
      actionRequestId: r.action_request_id,
      toolName: r.tool_name,
      tier: r.tier,
      args: JSON.parse(r.args_json || '{}'),
      status: r.status,
      error: r.error_message,
      durationMs: r.duration_ms,
      createdAt: r.created_at
    }));
  }
}

export const permissionGate = new PermissionGate();

