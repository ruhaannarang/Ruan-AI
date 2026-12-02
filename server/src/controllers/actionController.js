import { mcpClientManager } from '../mcp/mcpClientManager.js';
import { permissionGate } from '../middleware/permissionGate.js';
import { ttsService } from '../services/voice/ttsService.js';
import { taskOrchestrator } from '../agents/taskOrchestrator.js';

function writeActionSSE(res, event, data) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Formats a concise, natural confirmation message after an approved tool runs.
 */
function formatExecutionMessage(toolName, args, result) {
  if (toolName === 'copy_file') {
    return `Yes boss, copied to ${result?.destination || args.destination}.`;
  }
  if (toolName === 'move_file') {
    return `Yes boss, moved to ${result?.destination || args.destination}.`;
  }
  if (toolName === 'rename_file') {
    return `Yes boss, renamed to ${result?.newPath || args.newName}.`;
  }
  if (toolName === 'create_directory') {
    return result?.alreadyExists
      ? `Yes boss, that folder already exists at ${result.path}.`
      : `Yes boss, created folder at ${result?.path || args.path}.`;
  }
  if (toolName === 'trash_file') {
    return `Yes boss, moved ${result?.trashedPath || args.path} to the Recycle Bin.`;
  }
  if (toolName === 'launch_app') {
    return `Yes boss, opened ${result?.appName || args.appName}.`;
  }
  if (toolName === 'open_url') {
    return `Yes boss, opened ${result?.url || args.url} in your browser.`;
  }
  if (toolName === 'set_wifi' || toolName === 'set_bluetooth') {
    const label = toolName === 'set_wifi' ? 'Wi-Fi' : 'Bluetooth';
    if (result?.success) {
      return `Yes boss, ${label} is now ${result.newState}.`;
    }
    return `${result?.error || `Could not toggle ${label} directly.`} ${result?.hint || ''}`.trim();
  }
  if (toolName === 'set_volume') {
    return `Yes boss, volume is now at ${result?.volumePercent}%${result?.muted ? ' (muted)' : ''}.`;
  }
  if (toolName === 'set_brightness') {
    return result?.success
      ? `Yes boss, screen brightness set to ${result.brightnessPercent}%.`
      : result?.error || 'Could not adjust display brightness.';
  }
  if (toolName === 'set_theme') {
    return `Yes boss, switched Windows theme to ${result?.theme || args.mode} mode.`;
  }
  if (toolName === 'control_media') {
    return `Yes boss, sent media ${args.action} command.`;
  }
  if (toolName === 'open_windows_settings') {
    return `Yes boss, opened Windows ${args.page || ''} settings.`;
  }
  if (toolName === 'system_power') {
    return `Yes boss, executing ${args.action}.`;
  }
  if (toolName === 'calendar_create_event') {
    return `Yes boss, created Google Calendar event "${result?.summary || args.summary}".`;
  }
  if (toolName === 'calendar_update_event') {
    return `Yes boss, updated Google Calendar event "${result?.summary || args.summary}".`;
  }
  if (toolName === 'calendar_delete_event') {
    return `Yes boss, deleted the Google Calendar event.`;
  }
  if (toolName === 'tasks_create_task') {
    return `Yes boss, added "${result?.title || args.title}" to Google Tasks.`;
  }
  if (toolName === 'tasks_complete_task') {
    return `Yes boss, marked task "${result?.title || 'task'}" as completed.`;
  }
  if (toolName === 'gmail_create_draft') {
    return `Yes boss, saved your Gmail draft to ${result?.to || args.to} ("${result?.subject || args.subject}").`;
  }
  if (toolName === 'gmail_send_message') {
    return `Yes boss, sent your email to ${result?.to || args.to} ("${result?.subject || args.subject}").`;
  }
  if (toolName === 'gmail_modify_labels') {
    return `Yes boss, updated Gmail labels on the selected email.`;
  }
  if (toolName === 'gmail_trash_message') {
    return `Yes boss, moved that email to Gmail Trash.`;
  }
  if (toolName === 'notion_create_page') {
    return `Yes boss, created Notion page "${result?.title || args.title}".`;
  }
  if (toolName === 'notion_append_blocks') {
    return `Yes boss, added your notes to the Notion page.`;
  }
  if (toolName === 'github_create_issue') {
    return `Yes boss, created GitHub issue #${result?.number || ''} in ${args.owner}/${args.repo}.`;
  }
  return `Yes boss, action completed.`;
}

/**
 * POST /api/actions/:actionId/decide
 * Approves or denies a pending Tier 2 / Tier 3 tool action.
 */
export async function decideAction(req, res, next) {
  try {
    const { actionId } = req.params;
    const { decision, scope = 'once', voice = false, voiceOptions = {}, stream = false } = req.body || {};

    if (!['approve', 'deny'].includes(decision)) {
      return res.status(400).json({
        error: {
          message: "Decision must be 'approve' or 'deny'.",
          code: 'INVALID_DECISION',
          details: null
        }
      });
    }

    const row = permissionGate.getActionRequestForUser(actionId, req.user.id);
    if (!row) {
      return res.status(404).json({
        error: {
          message: 'Action request not found for your account.',
          code: 'ACTION_NOT_FOUND',
          details: null
        }
      });
    }

    if (row.status === 'expired') {
      return res.status(409).json({
        error: {
          message: 'This approval request has expired. Please ask again.',
          code: 'ACTION_EXPIRED',
          details: null
        }
      });
    }

    if (row.status !== 'pending') {
      return res.status(409).json({
        error: {
          message: `This action has already been ${row.status}.`,
          code: 'ACTION_ALREADY_DECIDED',
          details: { status: row.status }
        }
      });
    }

    const args = JSON.parse(row.args_json || '{}');
    const resolvedMeta = JSON.parse(row.resolved_targets_json || '{}');
    let pendingPlan = null;
    try {
      pendingPlan = row.pending_plan_json ? JSON.parse(row.pending_plan_json) : null;
    } catch {
      pendingPlan = null;
    }

    if (decision === 'deny') {
      const claimed = permissionGate.claimPendingAction(actionId, req.user.id, 'denied');
      if (!claimed) {
        return res.status(409).json({
          error: { message: 'Action could not be claimed.', code: 'ACTION_CONFLICT', details: null }
        });
      }

      permissionGate.recordAuditLog({
        actionRequestId: actionId,
        userId: req.user.id,
        toolName: row.tool_name,
        tier: row.tier,
        args,
        status: 'denied',
        durationMs: 0
      });

      return res.status(200).json({
        success: true,
        actionId,
        status: 'denied',
        message: 'Understood, cancelled that action. Nothing was changed.'
      });
    }

    // Claim atomically before execution to prevent duplicate execution
    const claimed = permissionGate.claimPendingAction(actionId, req.user.id, 'executing');
    if (!claimed) {
      return res.status(409).json({
        error: { message: 'Action is no longer pending.', code: 'ACTION_CONFLICT', details: null }
      });
    }

    if (scope === 'session' && row.tier < 3 && resolvedMeta.category) {
      permissionGate.grantSessionApproval(req.user.id, resolvedMeta.category);
    }

    const wantsStream = Boolean(stream);
    const execStepId = `exec_${actionId}`;
    const emitStep = (payload) => {
      if (wantsStream) {
        writeActionSSE(res, 'tool_step', payload);
      }
    };

    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
      }

      emitStep({
        stepId: execStepId,
        actionId,
        toolName: row.tool_name,
        title: resolvedMeta.title || row.tool_name,
        status: 'running',
        message: resolvedMeta.summary || `Executing ${row.tool_name}...`
      });
      emitStep({
        stepId: `${execStepId}_perm`,
        parentStepId: execStepId,
        isSubStep: true,
        toolName: row.tool_name,
        status: 'completed',
        message: `Re-validating Tier ${row.tier} security policy & arguments...`
      });
    }

    const started = Date.now();
    try {
      // Re-validate preview/security constraints immediately prior to execution
      const evaluation = await permissionGate.evaluateAndBuildPreview({
        toolName: row.tool_name,
        args,
        userId: req.user.id
      });

      const result = await mcpClientManager.callTool({
        name: row.tool_name,
        args: evaluation.args,
        userId: req.user.id,
        onProgress: (prog) => {
          if (!prog?.message) return;
          emitStep({
            stepId: `${execStepId}_sub_${prog.progress || Date.now()}`,
            parentStepId: execStepId,
            isSubStep: true,
            toolName: row.tool_name,
            status: 'completed',
            message: prog.message
          });
        }
      });

      const durationMs = Date.now() - started;
      const finalStatus = result?.success === false ? 'failed' : 'executed';
      permissionGate.finalizeActionStatus(actionId, finalStatus);

      permissionGate.recordAuditLog({
        actionRequestId: actionId,
        userId: req.user.id,
        toolName: row.tool_name,
        tier: row.tier,
        args: evaluation.args,
        result,
        status: finalStatus,
        errorMessage: result?.success === false ? result.error : null,
        durationMs
      });

      emitStep({
        stepId: `${execStepId}_audit`,
        parentStepId: execStepId,
        isSubStep: true,
        toolName: row.tool_name,
        status: 'completed',
        message: `Recorded outcome (${finalStatus}) in security audit log.`
      });

      const message = formatExecutionMessage(row.tool_name, evaluation.args, result);

      emitStep({
        stepId: execStepId,
        actionId,
        toolName: row.tool_name,
        title: resolvedMeta.title || row.tool_name,
        status: finalStatus === 'executed' ? 'completed' : 'error',
        message,
        durationMs
      });

      // Multi-step ReAct continuation when the original user request had remaining steps
      let continuationText = null;
      let nextApprovalRequest = null;
      if (finalStatus === 'executed' && pendingPlan?.continueAfterApproval) {
        try {
          const continuation = await taskOrchestrator.resumeAfterApproval({
            userId: req.user.id,
            conversationId: row.conversation_id,
            requestId: row.request_id,
            approvedToolName: row.tool_name,
            approvedResult: result,
            approvedStatus: finalStatus,
            pendingPlan,
            emitStep
          });
          if (continuation) {
            continuationText = continuation.continuationText || null;
            nextApprovalRequest = continuation.nextApprovalRequest || null;
            if (nextApprovalRequest && wantsStream) {
              writeActionSSE(res, 'approval_request', nextApprovalRequest);
            }
          }
        } catch (resumeErr) {
          console.warn('[ActionController] ReAct continuation failed (non-fatal):', resumeErr.message);
        }
      }

      const spokenText = continuationText || message;

      // Optional Voice Mode spoken confirmation (falls back gracefully to text)
      let audioBase64 = null;
      let audioMimeType = null;
      let ttsUnavailable = false;
      let ttsNotice = null;
      let ttsError = null;

      if (voice === true && spokenText) {
        emitStep({
          stepId: `${execStepId}_tts`,
          parentStepId: execStepId,
          isSubStep: true,
          toolName: row.tool_name,
          status: 'running',
          message: 'Synthesizing voice confirmation audio...'
        });
        try {
          const ttsRes = await ttsService.synthesizeSpeech({
            text: spokenText,
            voice: voiceOptions?.voice,
            speed: voiceOptions?.speed || 1.0,
            lang: voiceOptions?.lang || 'auto'
          });
          if (ttsRes?.buffer) {
            audioBase64 = ttsRes.buffer.toString('base64');
            audioMimeType = ttsRes.contentType || 'audio/wav';
          }
          emitStep({
            stepId: `${execStepId}_tts`,
            parentStepId: execStepId,
            isSubStep: true,
            toolName: row.tool_name,
            status: 'completed',
            message: 'Voice confirmation audio ready.'
          });
        } catch (ttsErr) {
          ttsUnavailable = true;
          ttsError = ttsErr.message;
          ttsNotice = 'Text-to-speech is not available right now — sharing confirmation in text.';
          console.warn('[ActionController] Optional TTS failed (falling back to text):', ttsErr.message);

          emitStep({
            stepId: `${execStepId}_tts`,
            parentStepId: execStepId,
            isSubStep: true,
            toolName: row.tool_name,
            status: 'completed',
            message: ttsNotice
          });
          if (wantsStream) {
            writeActionSSE(res, 'audio_error', {
              error: ttsError,
              userMessage: ttsNotice,
              fatal: true
            });
          }
        }
      }

      const responsePayload = {
        success: result?.success !== false,
        actionId,
        status: finalStatus,
        toolName: row.tool_name,
        result,
        message,
        continuationText,
        nextApprovalRequest,
        audioBase64,
        audioMimeType,
        ttsUnavailable,
        ttsNotice,
        ttsError,
        durationMs
      };

      if (wantsStream) {
        writeActionSSE(res, 'done', responsePayload);
        return res.end();
      }
      return res.status(200).json(responsePayload);
    } catch (execErr) {
      const durationMs = Date.now() - started;
      permissionGate.finalizeActionStatus(actionId, 'failed');

      permissionGate.recordAuditLog({
        actionRequestId: actionId,
        userId: req.user.id,
        toolName: row.tool_name,
        tier: row.tier,
        args,
        status: 'failed',
        errorMessage: execErr.message,
        durationMs
      });

      emitStep({
        stepId: execStepId,
        actionId,
        toolName: row.tool_name,
        title: resolvedMeta.title || row.tool_name,
        status: 'error',
        message: execErr.message || 'Action execution failed',
        durationMs
      });

      if (wantsStream) {
        writeActionSSE(res, 'error', {
          error: execErr.message || 'Action execution failed',
          code: execErr.code || 'ACTION_EXECUTION_FAILED'
        });
        return res.end();
      }

      return res.status(execErr.statusCode || 500).json({
        error: {
          message: execErr.message || 'Action execution failed',
          code: execErr.code || 'ACTION_EXECUTION_FAILED',
          details: null
        }
      });
    }
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/actions/history
 * Returns recent tool execution audit entries for the authenticated user.
 */
export function getActionHistory(req, res, next) {
  try {
    const limit = parseInt(req.query?.limit || '30', 10);
    const history = permissionGate.getAuditHistory(req.user.id, limit);
    return res.status(200).json({ history });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/actions/capabilities
 * Returns MCP tools, resolved user folders, and allowed scopes for diagnostics/UI.
 */
export async function getActionCapabilities(req, res, next) {
  try {
    const tools = await mcpClientManager.listTools();
    let folders = { aliases: {}, roots: [] };
    try {
      folders = await mcpClientManager.callTool({
        name: 'get_allowed_folders',
        args: {},
        userId: req.user.id
      });
    } catch {}

    return res.status(200).json({
      toolCount: tools.length,
      tools: tools.map(t => ({
        name: t.name,
        title: t.title,
        description: t.description,
        tier: t._meta?.tier ?? 2,
        category: t._meta?.category || 'general',
        provider: t._meta?.provider || 'local',
        requiresApproval: Boolean(t._meta?.requiresApproval)
      })),
      allowedFolders: folders
    });
  } catch (err) {
    next(err);
  }
}

