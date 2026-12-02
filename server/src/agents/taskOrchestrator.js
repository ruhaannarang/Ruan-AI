import crypto from 'node:crypto';
import { config } from '../config/index.js';
import { llmCoordinator } from '../services/llmCoordinator.js';
import { mcpClientManager } from '../mcp/mcpClientManager.js';
import { integrationService } from '../services/integrationService.js';
import { permissionGate } from '../middleware/permissionGate.js';

const MAX_REACT_STEPS = 8;
const MAX_PARSE_RETRIES = 2;
const MAX_SCRATCHPAD_CHARS = 16000;

const TOOL_INTENT_REGEX = /\b(file|files|folder|folders|directory|directories|desktop|downloads|documents|pictures|music|videos|copy|move|rename|delete|remove|trash|search|find|open|launch|start|run|app|application|browser|chrome|edge|vscode|code|spotify|notepad|calculator|calc|paint|explorer|terminal|settings|url|website|wifi|wi-fi|bluetooth|volume|mute|unmute|brightness|dark\s*mode|light\s*mode|theme|battery|ram|memory|system\s*status|lock|sleep|play|pause|next\s*track|previous\s*track|calendar|event|events|meeting|meetings|schedule|agenda|appointment|saturday|sunday|monday|tuesday|wednesday|thursday|friday|tomorrow|today|weekend|anything\s+to\s+do|task|tasks|todo|to-do|reminder|gmail|email|emails|mail|mails|inbox|unread|draft|drafts|reply|subject|notion|note|notes|page|pages|database|github|repo|repos|repository|repositories|commit|commits|pull\s*request|issue|issues|leetcode|daily\s*challenge|submission|submissions|solved|dsa|connect|connected|connection|connections|account|accounts|username|profile|linked|web\s*search|search\s+(on\s+)?(the\s+)?web|search\s+online|look\s*up|google\s+(this|for|it|that)|latest\s+news|current\s+(price|version|release|weather|score))\b/i;

const EXPLICIT_LOCAL_OR_PERSONAL_REGEX = /\b(file|files|folder|folders|directory|directories|desktop|downloads|documents|pictures|music|videos|copy|move|rename|delete|remove|trash|app|application|launch|chrome|edge|vscode|spotify|notepad|calculator|calc|paint|explorer|terminal|settings|wifi|wi-fi|bluetooth|volume|mute|unmute|brightness|dark\s*mode|light\s*mode|theme|battery|ram|memory|system\s*status|lock|sleep|play|pause|next\s*track|previous\s*track|calendar|event|events|meeting|meetings|schedule|agenda|appointment|tomorrow|weekend|anything\s+to\s+do|task|tasks|todo|to-do|reminder|gmail|email|emails|mail|mails|inbox|unread|draft|drafts|reply|subject|notion|note|notes|database|github|repo|repos|repository|repositories|commit|commits|pull\s*request|issue|issues|leetcode|daily\s*challenge|submission|submissions|solved|dsa|connect|connected|connection|connections|connected\s+accounts?|my\s+(username|profile|account|repos|emails|inbox|calendar|tasks|files)|what\s+is\s+my)\b/i;

const GENERAL_QUESTION_PREFIX_REGEX = /^(?:who|what|where|when|why|how)\s+(?:is|are|was|were|did|does|do)\b/i;

export function hasExplicitLocalOrPersonalToolIntent(promptText = '') {
  if (!promptText || typeof promptText !== 'string') return false;
  return EXPLICIT_LOCAL_OR_PERSONAL_REGEX.test(promptText);
}

const MULTI_STEP_HINT_REGEX = /\b(and\s+then|then|after\s+that|next|also|finally|and\s+(check|list|read|create|send|copy|move|open|search|find|summarize|add|save|reply|draft|turn))\b/i;

const PLACEHOLDER_USER_REGEX = /^(me|self|my|mine|user|username|my_username|your_username|connected|connected_user|connected_account|default|current|current_user|owner|account|unknown|none|null|undefined|n\/a|na|placeholder|example|user123|test|<.*>|\{.*\}|\[.*\])$/i;

function isPlaceholderArg(value) {
  if (!value || typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  const stripped = trimmed.replace(/^[<"'`@]+|[>"'`]+$/g, '').trim();
  if (!stripped || PLACEHOLDER_USER_REGEX.test(trimmed) || PLACEHOLDER_USER_REGEX.test(stripped)) {
    return true;
  }
  return /^(your|my|the|current|connected|default|this)[ _-]*(user(name)?|account|profile|handle|login)$/i.test(stripped);
}

function mightRequireTools(promptText = '', messages = []) {
  if (!promptText || typeof promptText !== 'string') return false;
  if (TOOL_INTENT_REGEX.test(promptText)) return true;

  // Treat a short reply as a follow-up ONLY when the preceding assistant turn asked
  // a question/clarification AND the new prompt isn't a standalone general/biographical question.
  const recentAssistant = [...messages].reverse().find(m => m.role === 'assistant');
  if (recentAssistant && typeof recentAssistant.content === 'string') {
    const askedFollowUp =
      /\?\s*$|clarify|which one|please\s+(?:provide|share|specify|confirm)|would you like me to|could you share|connect your/i.test(
        recentAssistant.content
      );
    const trimmed = promptText.trim();
    if (askedFollowUp && trimmed.length < 140 && !GENERAL_QUESTION_PREFIX_REGEX.test(trimmed)) {
      return true;
    }
  }
  return false;
}

function extractJsonObject(raw = '') {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function formatCompactToolCatalog(tools, connectedStatus) {
  const lines = [];
  for (const tool of tools) {
    if (tool.name === 'preview_transfer_paths' || tool.name === 'resolve_app') {
      continue;
    }
    const provider = tool._meta?.provider;
    const props = tool.inputSchema?.properties || {};
    const required = new Set(tool.inputSchema?.required || []);
    const params = Object.entries(props)
      .map(([k, v]) => `${k}${required.has(k) ? '*' : '?'}:${v.type || 'string'}`)
      .join(', ');

    let tag = '';
    if (provider) {
      const info = connectedStatus[provider];
      if (info?.connected) {
        const label = info.accountLabel ? ` account="${info.accountLabel}"` : '';
        tag = ` [requires:${provider}:connected${label}]`;
      } else {
        tag = ` [requires:${provider}:NOT_CONNECTED]`;
      }
    }
    lines.push(`- ${tool.name}(${params})${tag}: ${tool.description}`);
  }
  return lines.join('\n');
}

function getRequiredIntegrationForTool(toolDef) {
  const provider = toolDef?._meta?.provider;
  if (!provider || provider === 'local') return null;
  return provider;
}

function formatIntegrationConnectHint(provider) {
  const names = {
    google_workspace: 'Google Workspace (Gmail, Calendar & Tasks)',
    notion: 'Notion',
    github: 'GitHub',
    leetcode: 'LeetCode'
  };
  const label = names[provider] || provider;
  return `Yes boss, ${label} is not connected yet. Open **Connections** in the left sidebar to connect your ${label} account first, then ask me again.`;
}

function buildCanonicalSignature(toolName, args = {}) {
  const sorted = Object.keys(args || {})
    .sort()
    .reduce((acc, k) => {
      acc[k] = args[k];
      return acc;
    }, {});
  return `${toolName}:${JSON.stringify(sorted)}`;
}

function summarizeObservation(toolName, result) {
  if (!result || typeof result !== 'object') {
    return `Observed response from ${toolName}.`;
  }
  if (typeof result.count === 'number') {
    return `Observed ${result.count} item(s) returned by ${toolName}.`;
  }
  if (result.solved?.all !== undefined) {
    return `Observed LeetCode profile "${result.username || ''}" (${result.solved.all} solved).`;
  }
  if (result.login) {
    return `Observed GitHub profile @${result.login} (${result.publicRepos ?? 0} public repos).`;
  }
  if (result.sent || result.created) {
    return `Observed ${toolName} succeeded (${result.id || result.draftId || 'confirmed'}).`;
  }
  if (result.changed !== undefined && result.kind) {
    return `Observed ${result.kind} radio state: ${result.state || 'updated'}.`;
  }
  return `Observed structured output from ${toolName}.`;
}

function trimScratchpad(messages = []) {
  const serialized = JSON.stringify(messages);
  if (serialized.length <= MAX_SCRATCHPAD_CHARS) return messages;
  return messages.slice(-10);
}

function buildReActSystemPrompt({ localDateString, timezone, nowIso, connectedSummary, toolCatalogText }) {
  return [
    'You are Ruan AI\'s ReAct (Reason + Act) Task & MCP Orchestrator.',
    `Current local date/time: ${localDateString} (Timezone: ${timezone}, ISO now: ${nowIso}).`,
    '',
    'Connected User Accounts (verified server-side; use EXACT handles or OMIT username/owner to auto-use the connected account):',
    connectedSummary,
    '',
    'Available MCP tools (* = required, ? = optional):',
    toolCatalogText,
    '',
    'How to operate (ReAct loop):',
    'At each turn, first write a concise "thought" analyzing: (1) the user goal, (2) observations gathered so far, and (3) what single next action brings you closer to completing the ENTIRE request.',
    'Then pick an action:',
    '- "call_tool": Execute one MCP tool next, observe its output, and continue reasoning until every part of the request is fulfilled.',
    '- "final": Use ONLY after you have all observations needed to answer cleanly (or when only factual Connected User Accounts info is needed).',
    '- "clarify": Ask the user for missing information or tell them to connect an unlinked NOT_CONNECTED service.',
    '- "chat": Return strictly {"thought":"Pure conversational question","action":"chat"} ONLY for pure general knowledge/coding Q&A or casual chat unrelated to files, PC controls, calendar, tasks, Gmail, Notion, GitHub, LeetCode, or connected accounts.',
    '',
    'Strict Rules:',
    '1. NEVER output {"action":"chat"} if the user explicitly mentions their connected accounts, usernames, emails, calendar, tasks, Notion, GitHub, LeetCode, files, apps, or PC hardware/settings.',
    '2. ONLY use Connected User Accounts tools (github_get_profile, leetcode_get_profile, gmail_*, calendar_*, tasks_*, notion_*) when the user EXPLICITLY asks about their personal account, connected handle ("what is my github/leetcode/email?"), or explicit personal service actions. NEVER check personal GitHub/LeetCode profiles for general biographical or "who is <Name>" / web queries even if the name resembles a connected account label.',
    '3. For LeetCode/GitHub queries about the user\'s OWN ("my") account, OMIT username/owner (pass {}) OR use the exact Connected User Accounts handle. NEVER pass placeholders like "me", "user", "your_username", or "<username>".',
    '4. When inspecting local files without an exact path, call search_files or list_directory BEFORE copy_file/move_file/rename_file/trash_file.',
    '5. For schedule questions ("anything this Saturday?"), check BOTH calendar_list_events AND tasks_list_tasks before answering.',
    '6. For email tasks, use gmail_list_messages first and gmail_get_message for full content; never fabricate recipient emails or IDs.',
    '7. For ANY live/public web lookup ("who is <Name>", "search on web", "search the web", latest versions/news, external URLs), ALWAYS call web_search (and/or web_read_page) FIRST, then synthesize your reasoning WITH those web results, citing verified URLs concisely.',
    '8. If the user request has multiple parts (e.g., X and then Y) and this tool call is NOT the last step, set "continueAfterApproval": true.',
    '9. Keep answers concise, natural, without emojis, starting with "Yes boss" for completed actions (not explanations/web research).',
    '',
    'Output strictly ONE valid JSON object (no markdown commentary outside JSON):',
    'For call_tool: {"thought":"<brief 1-2 sentence reasoning>","action":"call_tool","tool":"<name>","arguments":{...},"reason":"<short 3-6 word action label>","continueAfterApproval":false}',
    'For final/clarify: {"thought":"<why task is complete>","action":"final","message":"<natural answer>"}'
  ].join('\n');
}

function streamTextResponse({ res, sendSSE, requestId, model, provider, text, ttsCoordinator, abortSignal }) {
  const chunkSize = 14;
  for (let i = 0; i < text.length; i += chunkSize) {
    if (abortSignal?.aborted) break;
    const token = text.slice(i, i + chunkSize);
    sendSSE(res, 'token', { token, requestId });
    if (ttsCoordinator) {
      ttsCoordinator.feedToken(token);
    }
  }
  sendSSE(res, 'text_done', {
    requestId,
    model,
    provider,
    finish_reason: 'stop',
    totalTokens: Math.ceil(text.length / 4)
  });
}

class TaskOrchestrator {
  /**
   * Shared Reason -> Act -> Observe loop used by both initial Turn 1 orchestration
   * and Turn 2 post-approval continuation.
   */
  async _executeReActLoop({
    plannerMessages,
    userId,
    conversationId,
    requestId,
    promptText,
    activeModel,
    activeProvider,
    timezone,
    connectedStatus,
    abortController,
    emitStep,
    onToolStepFinish = null,
    executedSteps = [],
    initialSignatures = [],
    startRound = 0,
    allowChatBypass = true,
    onApprovalNeeded,
    onFinalResponse
  }) {
    const attemptedSignatures = new Set(initialSignatures);
    let parseFailures = 0;
    let loopGuardHits = 0;

    for (let step = startRound; step < MAX_REACT_STEPS; step++) {
      if (abortController?.signal?.aborted) {
        return { outcome: 'aborted' };
      }

      let completion;
      try {
        completion = await llmCoordinator.chatCompletion({
          messages: plannerMessages,
          model: activeModel,
          provider: activeProvider,
          temperature: 0.1,
          maxTokens: 750,
          signal: abortController?.signal
        });
      } catch (err) {
        if (allowChatBypass && step === 0) {
          return { outcome: 'fallback_to_chat' };
        }
        throw err;
      }

      const rawContent = completion?.choices?.[0]?.message?.content || '';
      const decision = extractJsonObject(rawContent);

      if (!decision || !decision.action) {
        if (allowChatBypass && step === 0 && executedSteps.length === 0) {
          return { outcome: 'fallback_to_chat' };
        }
        parseFailures += 1;
        if (parseFailures <= MAX_PARSE_RETRIES) {
          plannerMessages.push({ role: 'assistant', content: rawContent });
          plannerMessages.push({
            role: 'user',
            content:
              'OBSERVATION [FORMAT_ERROR]: Your reply was not valid JSON. Output strictly ONE JSON object matching {"thought":"...","action":"call_tool|final|clarify",...}.'
          });
          continue;
        }
        const fallbackMsg = rawContent.trim() || 'Yes boss, I finished the requested steps.';
        return await onFinalResponse({ message: fallbackMsg, decision: { action: 'final' }, step });
      }

      parseFailures = 0;

      if (decision.action === 'chat' && allowChatBypass && step === 0 && executedSteps.length === 0) {
        return { outcome: 'fallback_to_chat' };
      }

      const thoughtText = String(decision.thought || decision.reason || '').trim();

      if (decision.action === 'clarify' || decision.action === 'final' || decision.action === 'chat') {
        if (executedSteps.length > 0 || step > startRound) {
          emitStep({
            stepId: `react_synth_${step}`,
            toolName: 'planner',
            title: `ReAct Step ${step + 1} · Conclusion`,
            status: 'completed',
            message: thoughtText || 'Synthesizing observations into final response...',
            thought: thoughtText || null
          });
        }
        const msgText = decision.message || 'Done.';
        return await onFinalResponse({ message: msgText, decision, step });
      }

      if (decision.action === 'call_tool') {
        const toolName = String(decision.tool || '').trim();
        const toolArgs = decision.arguments && typeof decision.arguments === 'object' ? { ...decision.arguments } : {};
        const stepId = crypto.randomUUID();
        const toolDef = await mcpClientManager.getToolDefinition(toolName);

        emitStep({
          stepId: `react_thought_${step}_${stepId.slice(0, 6)}`,
          toolName: 'planner',
          title: `ReAct Step ${step + 1} · Reasoning`,
          status: 'completed',
          message: thoughtText || `Decided to run ${toolName}`,
          thought: thoughtText || null
        });

        if (!toolDef) {
          plannerMessages.push({ role: 'assistant', content: JSON.stringify(decision) });
          plannerMessages.push({
            role: 'user',
            content: `OBSERVATION [ERROR]: Tool '${toolName}' does not exist. Choose a valid MCP tool from the list or output "final".`
          });
          continue;
        }

        const requiredIntegration = getRequiredIntegrationForTool(toolDef);
        if (requiredIntegration === 'leetcode' || requiredIntegration === 'github') {
          if ('username' in toolArgs && isPlaceholderArg(toolArgs.username)) {
            delete toolArgs.username;
          }
          if ('owner' in toolArgs && isPlaceholderArg(toolArgs.owner)) {
            delete toolArgs.owner;
          }
        }

        const hasPublicTargetOverride =
          (requiredIntegration === 'github' && (!isPlaceholderArg(toolArgs.username) || !isPlaceholderArg(toolArgs.owner)) && toolName !== 'github_create_issue') ||
          (requiredIntegration === 'leetcode' && !isPlaceholderArg(toolArgs.username));

        if (requiredIntegration && !hasPublicTargetOverride && !connectedStatus[requiredIntegration]?.connected) {
          const connectMsg = formatIntegrationConnectHint(requiredIntegration);
          return await onFinalResponse({ message: connectMsg, decision: { action: 'clarify' }, step });
        }

        const callSig = buildCanonicalSignature(toolName, toolArgs);
        if (attemptedSignatures.has(callSig)) {
          loopGuardHits += 1;
          emitStep({
            stepId: `react_guard_${step}`,
            toolName: 'planner',
            title: 'Loop Guard',
            status: 'completed',
            message: `Skipped duplicate ${toolName} call — re-evaluating observations.`
          });
          if (loopGuardHits >= 2) {
            break;
          }
          plannerMessages.push({ role: 'assistant', content: JSON.stringify(decision) });
          plannerMessages.push({
            role: 'user',
            content: `OBSERVATION [LOOP_GUARD]: You already executed '${toolName}' with these exact arguments. Do NOT repeat identical calls; pick a different tool/argument or output {"thought":"...","action":"final","message":"..."}.`
          });
          continue;
        }
        loopGuardHits = 0;

        let evaluation;
        try {
          evaluation = await permissionGate.evaluateAndBuildPreview({
            toolName,
            args: toolArgs,
            userId
          });
        } catch (evalErr) {
          emitStep({
            stepId,
            toolName,
            title: toolDef.title || toolName,
            status: 'error',
            message: evalErr.message
          });
          attemptedSignatures.add(callSig);
          plannerMessages.push({ role: 'assistant', content: JSON.stringify(decision) });
          plannerMessages.push({
            role: 'user',
            content: `OBSERVATION [PREFLIGHT_ERROR for ${toolName}]: ${evalErr.message}. Reason about the error and either recover with another tool (e.g. search_files) or inform the user.`
          });
          continue;
        }

        const sessionBypass =
          evaluation.tier === 2 && permissionGate.hasSessionApproval(userId, evaluation.category, evaluation.tier);

        if (evaluation.requiresApproval && !sessionBypass) {
          const continueAfterApproval =
            Boolean(decision.continueAfterApproval) ||
            MULTI_STEP_HINT_REGEX.test(promptText || '') ||
            /next|then|after/i.test(thoughtText);

          plannerMessages.push({ role: 'assistant', content: JSON.stringify(decision) });

          const pendingPlan = {
            originalPrompt: promptText,
            provider: activeProvider,
            model: activeModel,
            timezone,
            continueAfterApproval,
            executedSteps,
            attemptedSignatures: Array.from(attemptedSignatures),
            nextStepIndex: step + 1,
            pendingSignature: callSig,
            scratchpadMessages: trimScratchpad(plannerMessages.slice(1))
          };

          return await onApprovalNeeded({
            step,
            stepId,
            evaluation,
            pendingPlan
          });
        }

        // Tier 0 / Tier 1 / Approved Session Tier 2: Act + Observe
        emitStep({
          stepId,
          toolName: evaluation.toolName,
          title: evaluation.title,
          status: 'running',
          message: decision.reason || evaluation.summary
        });

        const started = Date.now();
        try {
          const toolResult = await mcpClientManager.callTool({
            name: evaluation.toolName,
            args: evaluation.args,
            userId,
            signal: abortController?.signal,
            onProgress: (prog) => {
              if (!prog?.message) return;
              emitStep({
                stepId: `${stepId}_sub_${prog.progress || Date.now()}`,
                parentStepId: stepId,
                isSubStep: true,
                toolName: evaluation.toolName,
                title: evaluation.title,
                status: 'completed',
                message: prog.message
              });
            }
          });

          const durationMs = Date.now() - started;
          attemptedSignatures.add(callSig);
          permissionGate.recordAuditLog({
            userId,
            toolName: evaluation.toolName,
            tier: evaluation.tier,
            args: evaluation.args,
            result: toolResult,
            status: 'executed',
            durationMs
          });

          const obsSummary = summarizeObservation(evaluation.toolName, toolResult);
          emitStep({
            stepId: `${stepId}_obs`,
            parentStepId: stepId,
            isSubStep: true,
            toolName: evaluation.toolName,
            status: 'completed',
            message: obsSummary
          });

          emitStep({
            stepId,
            toolName: evaluation.toolName,
            title: evaluation.title,
            status: 'completed',
            message: evaluation.summary,
            durationMs
          });

          executedSteps.push({
            toolName: evaluation.toolName,
            summary: evaluation.summary,
            status: 'executed'
          });
          onToolStepFinish?.({ toolName: evaluation.toolName, result: toolResult });

          plannerMessages.push({ role: 'assistant', content: JSON.stringify(decision) });
          plannerMessages.push({
            role: 'user',
            content: `OBSERVATION [${evaluation.toolName} | OK | ${durationMs}ms]:\n${JSON.stringify(toolResult).slice(0, 8000)}\nReason on this observation: call another tool if the user request has remaining steps, or output {"thought":"...","action":"final","message":"..."}.`
          });
        } catch (execErr) {
          const durationMs = Date.now() - started;
          attemptedSignatures.add(callSig);
          permissionGate.recordAuditLog({
            userId,
            toolName: evaluation.toolName,
            tier: evaluation.tier,
            args: evaluation.args,
            status: 'failed',
            errorMessage: execErr.message,
            durationMs
          });

          emitStep({
            stepId: `${stepId}_obs`,
            parentStepId: stepId,
            isSubStep: true,
            toolName: evaluation.toolName,
            status: 'error',
            message: `Error observation: ${execErr.message}`
          });

          emitStep({
            stepId,
            toolName: evaluation.toolName,
            title: evaluation.title,
            status: 'error',
            message: execErr.message
          });

          executedSteps.push({
            toolName: evaluation.toolName,
            summary: `Failed: ${execErr.message}`,
            status: 'failed'
          });

          plannerMessages.push({ role: 'assistant', content: JSON.stringify(decision) });
          plannerMessages.push({
            role: 'user',
            content: `OBSERVATION [${evaluation.toolName} | ERROR]: ${execErr.message}. Reason about why it failed: try a corrective step/tool if possible, or explain honestly via "final".`
          });
        }
      } else {
        // Unknown action type -> self-repair nudge
        plannerMessages.push({ role: 'assistant', content: rawContent });
        plannerMessages.push({
          role: 'user',
          content: `OBSERVATION [ERROR]: Unknown action '${decision.action}'. Use "call_tool", "final", "clarify", or "chat".`
        });
      }
    }

    // Reached step limit: synthesize a graceful summary of all collected observations
    if (executedSteps.length > 0) {
      try {
        plannerMessages.push({
          role: 'user',
          content:
            'Maximum ReAct step budget reached. Synthesize all observations gathered above into a clear, helpful "final" answer: {"thought":"Synthesizing completed steps","action":"final","message":"..."}.'
        });
        const synth = await llmCoordinator.chatCompletion({
          messages: plannerMessages,
          model: activeModel,
          provider: activeProvider,
          temperature: 0.1,
          maxTokens: 600,
          signal: abortController?.signal
        });
        const parsed = extractJsonObject(synth?.choices?.[0]?.message?.content || '');
        if (parsed?.message) {
          return await onFinalResponse({ message: parsed.message, decision: parsed, step: MAX_REACT_STEPS });
        }
      } catch {
        // Fall through to deterministic summary
      }
    }

    const fallbackSummary =
      executedSteps.length > 0
        ? `Yes boss, I completed ${executedSteps.length} step(s): ${executedSteps.map(s => s.summary).join('; ')}.`
        : 'Yes boss, I completed the available checks, though the task reached the maximum ReAct reasoning depth.';
    return await onFinalResponse({ message: fallbackSummary, decision: { action: 'final' }, step: MAX_REACT_STEPS });
  }

  /**
   * Attempts to handle a chat turn via the ReAct MCP Task Orchestrator.
   * Returns { handled: false } for pure conversational Q&A (leaving standard chat streaming in charge).
   */
  async processTurn({
    res,
    sendSSE,
    requestId,
    userId,
    conversationId = null,
    messages,
    promptText,
    provider,
    model,
    webSearch = false,
    clientContext = {},
    ttsCoordinator,
    abortController,
    onSseStarted
  }) {
    if (!config.mcp.enabled) {
      return { handled: false };
    }

    // When Web Search mode is active and the user is not explicitly requesting a
    // local PC control or personal connected-service action, let webSearchService + LLM stream handle it directly.
    if (webSearch && !hasExplicitLocalOrPersonalToolIntent(promptText)) {
      return { handled: false };
    }

    if (!mightRequireTools(promptText, messages)) {
      return { handled: false };
    }

    let tools;
    try {
      tools = await mcpClientManager.listTools();
    } catch (mcpErr) {
      console.warn('[TaskOrchestrator] MCP unavailable, falling back to chat:', mcpErr.message);
      return { handled: false };
    }

    if (!tools || tools.length === 0) {
      return { handled: false };
    }

    const connectedStatus = integrationService.listUserIntegrations(userId);
    const connectedSummary = integrationService.formatConnectedSummary(userId);
    const activeProvider = llmCoordinator.resolveProvider(provider);
    const activeModel =
      model || (activeProvider === 'nvidia_nim' ? config.nvidiaNim.model : config.lmStudio.model);

    const timezone = clientContext?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const nowDate = new Date();
    const localDateString = nowDate.toLocaleString('en-US', {
      timeZone: timezone,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });

    const toolCatalogText = formatCompactToolCatalog(tools, connectedStatus);
    const plannerSystemPrompt = buildReActSystemPrompt({
      localDateString,
      timezone,
      nowIso: nowDate.toISOString(),
      connectedSummary,
      toolCatalogText
    }) + (webSearch ? '\n\nNote: Web Search mode is active. If no local/cloud integration tool is needed and only web lookup/Q&A is asked, output {"thought":"Pure web Q&A","action":"chat"} so the fast streaming web search pipeline handles it cleanly.' : '');

    const recentContext = messages
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .slice(-8)
      .map(m => ({
        role: m.role,
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
      }));

    const plannerMessages = [{ role: 'system', content: plannerSystemPrompt }, ...recentContext];

    let sseInitialized = false;
    const ensureSseStarted = () => {
      if (sseInitialized) return;
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      sseInitialized = true;
      onSseStarted && onSseStarted();

      sendSSE(res, 'init', {
        requestId,
        model: activeModel,
        provider: activeProvider,
        timestamp: new Date().toISOString()
      });
    };

    const emitStep = (payload) => {
      ensureSseStarted();
      sendSSE(res, 'tool_step', { requestId, ...payload });
    };

    const loopResult = await this._executeReActLoop({
      plannerMessages,
      userId,
      conversationId,
      requestId,
      promptText,
      activeModel,
      activeProvider,
      timezone,
      connectedStatus,
      abortController,
      emitStep,
      onToolStepFinish: ({ toolName, result }) => {
        if (toolName === 'web_search' && Array.isArray(result?.results) && result.results.length > 0) {
          ensureSseStarted();
          sendSSE(res, 'web_sources', {
            requestId,
            query: result.query || promptText,
            sources: result.results.map(r => ({
              title: r.title,
              url: r.url,
              domain: r.domain,
              sourceType: r.sourceType
            }))
          });
        }
      },
      allowChatBypass: true,
      onApprovalNeeded: async ({ step, stepId, evaluation, pendingPlan }) => {
        ensureSseStarted();
        const pendingAction = permissionGate.createPendingAction({
          userId,
          conversationId,
          requestId,
          evaluation,
          pendingPlan
        });

        sendSSE(res, 'tool_step', {
          requestId,
          stepId: `prep_${step}_${evaluation.toolName}`,
          toolName: evaluation.toolName,
          title: 'Preparation & Security Check',
          status: 'completed',
          message: `Validated Tier ${evaluation.tier} permissions and action preview for ${evaluation.toolName}.`
        });

        sendSSE(res, 'tool_step', {
          requestId,
          stepId,
          actionId: pendingAction.actionId,
          toolName: evaluation.toolName,
          title: evaluation.title,
          status: 'awaiting_approval',
          message: `Awaiting confirmation: ${evaluation.summary}`
        });

        sendSSE(res, 'approval_request', {
          requestId,
          ...pendingAction
        });

        const confirmPrompt = evaluation.warning
          ? `Yes boss, please review and approve: ${evaluation.summary}. Note: ${evaluation.warning}`
          : `Yes boss, please confirm if you want me to ${evaluation.summary.charAt(0).toLowerCase() + evaluation.summary.slice(1)}.`;

        streamTextResponse({
          res,
          sendSSE,
          requestId,
          model: activeModel,
          provider: activeProvider,
          text: confirmPrompt,
          ttsCoordinator,
          abortSignal: abortController.signal
        });

        if (ttsCoordinator) await ttsCoordinator.finish().catch(() => {});
        sendSSE(res, 'done', { requestId, model: activeModel, provider: activeProvider, finish_reason: 'stop' });
        return { outcome: 'handled' };
      },
      onFinalResponse: async ({ message }) => {
        ensureSseStarted();
        streamTextResponse({
          res,
          sendSSE,
          requestId,
          model: activeModel,
          provider: activeProvider,
          text: message,
          ttsCoordinator,
          abortSignal: abortController.signal
        });
        if (ttsCoordinator) await ttsCoordinator.finish().catch(() => {});
        sendSSE(res, 'done', { requestId, model: activeModel, provider: activeProvider, finish_reason: 'stop' });
        return { outcome: 'handled' };
      }
    });

    if (loopResult?.outcome === 'fallback_to_chat') {
      return { handled: false };
    }
    if (loopResult?.outcome === 'aborted') {
      return { handled: sseInitialized };
    }
    return { handled: true };
  }

  /**
   * Resumes a saved multi-step ReAct plan immediately after an approved Tier 2/3 action executes.
   * Returns { continuationText, nextApprovalRequest }.
   */
  async resumeAfterApproval({
    userId,
    conversationId = null,
    requestId,
    approvedToolName,
    approvedResult,
    approvedStatus = 'executed',
    pendingPlan,
    emitStep = () => {},
    abortSignal = null
  }) {
    if (!config.mcp.enabled || !pendingPlan?.continueAfterApproval) {
      return null;
    }

    let tools;
    try {
      tools = await mcpClientManager.listTools();
    } catch {
      return null;
    }

    const connectedStatus = integrationService.listUserIntegrations(userId);
    const connectedSummary = integrationService.formatConnectedSummary(userId);
    const activeProvider = pendingPlan.provider || llmCoordinator.resolveProvider();
    const activeModel =
      pendingPlan.model || (activeProvider === 'nvidia_nim' ? config.nvidiaNim.model : config.lmStudio.model);
    const timezone = pendingPlan.timezone || 'UTC';
    const nowDate = new Date();
    const localDateString = nowDate.toLocaleString('en-US', {
      timeZone: timezone,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });

    const systemPrompt = buildReActSystemPrompt({
      localDateString,
      timezone,
      nowIso: nowDate.toISOString(),
      connectedSummary,
      toolCatalogText: formatCompactToolCatalog(tools, connectedStatus)
    });

    const priorScratchpad = Array.isArray(pendingPlan.scratchpadMessages)
      ? [...pendingPlan.scratchpadMessages]
      : [{ role: 'user', content: pendingPlan.originalPrompt || '' }];

    const approvedObs =
      approvedStatus === 'executed'
        ? `OBSERVATION [${approvedToolName} | APPROVED & EXECUTED]:\n${JSON.stringify(approvedResult).slice(0, 6000)}\nNow reason on what remains in the user's request: call the next needed tool OR output {"thought":"...","action":"final","message":"..."}.`
        : `OBSERVATION [${approvedToolName} | FAILED]: The approved action did not complete cleanly. Inform the user or try an alternative.`;

    const plannerMessages = [
      { role: 'system', content: systemPrompt },
      ...priorScratchpad,
      { role: 'user', content: approvedObs }
    ];

    const signatures = [
      ...(Array.isArray(pendingPlan.attemptedSignatures) ? pendingPlan.attemptedSignatures : []),
      ...(pendingPlan.pendingSignature ? [pendingPlan.pendingSignature] : [])
    ];

    const executedSteps = [
      ...(Array.isArray(pendingPlan.executedSteps) ? pendingPlan.executedSteps : []),
      { toolName: approvedToolName, summary: `Executed ${approvedToolName}`, status: approvedStatus }
    ];

    emitStep({
      stepId: `react_resume_${requestId || Date.now()}`,
      toolName: 'planner',
      title: 'ReAct · Resuming Plan',
      status: 'completed',
      message: 'User approved step — evaluating remaining goal steps...'
    });

    const result = await this._executeReActLoop({
      plannerMessages,
      userId,
      conversationId,
      requestId,
      promptText: pendingPlan.originalPrompt || '',
      activeModel,
      activeProvider,
      timezone,
      connectedStatus,
      abortController: abortSignal ? { signal: abortSignal } : new AbortController(),
      emitStep,
      executedSteps,
      initialSignatures: signatures,
      startRound: Number(pendingPlan.nextStepIndex) || 1,
      allowChatBypass: false,
      onApprovalNeeded: async ({ step, stepId, evaluation, pendingPlan: nextPlan }) => {
        const nextAction = permissionGate.createPendingAction({
          userId,
          conversationId,
          requestId,
          evaluation,
          pendingPlan: nextPlan
        });

        emitStep({
          stepId: `prep_${step}_${evaluation.toolName}`,
          toolName: evaluation.toolName,
          title: 'Preparation & Security Check',
          status: 'completed',
          message: `Validated Tier ${evaluation.tier} permissions for follow-up action ${evaluation.toolName}.`
        });

        emitStep({
          stepId,
          actionId: nextAction.actionId,
          toolName: evaluation.toolName,
          title: evaluation.title,
          status: 'awaiting_approval',
          message: `Awaiting confirmation: ${evaluation.summary}`
        });

        const confirmPrompt = evaluation.warning
          ? `Yes boss, next step requires approval: ${evaluation.summary}. Note: ${evaluation.warning}`
          : `Yes boss, next step requires confirmation: ${evaluation.summary}.`;

        return {
          outcome: 'approval',
          continuationText: confirmPrompt,
          nextApprovalRequest: nextAction
        };
      },
      onFinalResponse: async ({ message }) => {
        return {
          outcome: 'final',
          continuationText: message,
          nextApprovalRequest: null
        };
      }
    });

    return result
      ? {
          continuationText: result.continuationText || null,
          nextApprovalRequest: result.nextApprovalRequest || null
        }
      : null;
  }
}

export const taskOrchestrator = new TaskOrchestrator();
