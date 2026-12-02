/**
 * Task Orchestrator & Action Approval Lifecycle Tests
 * Verifies:
 * 1. Conversational fast-bypass (no extra overhead for pure Q&A)
 * 2. Tier 0/1 read-only MCP tool execution + SSE tool_step/token/done emission
 * 3. Tier 2 approval-gate pause + SQLite pending action creation + SSE approval_request
 * 4. Action denial path via decideAction controller
 */

import assert from 'node:assert';
import crypto from 'node:crypto';
import { getDatabase } from './src/db/database.js';
import { llmCoordinator } from './src/services/llmCoordinator.js';
import { mcpClientManager } from './src/mcp/mcpClientManager.js';
import { taskOrchestrator } from './src/agents/taskOrchestrator.js';
import { decideAction } from './src/controllers/actionController.js';
import { permissionGate } from './src/middleware/permissionGate.js';
import { ttsService } from './src/services/voice/ttsService.js';
import { StreamingTTSCoordinator } from './src/services/voice/streamingTtsCoordinator.js';
import {
  listGmailMessages,
  getGmailMessage,
  sendGmailMessage
} from '../mcp-server/src/tools/integrations/googleGmailTool.js';
import { getLeetCodeProfile } from '../mcp-server/src/tools/integrations/leetcodeTool.js';
import { resolveTargetUsername } from '../mcp-server/src/toolHelpers.js';
import { integrationService } from './src/services/integrationService.js';
import { webSearchService } from './src/services/webSearchService.js';
import { streamChat } from './src/controllers/chatController.js';

let passed = 0;
let total = 0;

async function test(name, fn) {
  total++;
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
}

function createMockSseRes() {
  const events = [];
  let ended = false;
  return {
    writableEnded: false,
    destroyed: false,
    headersSent: false,
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    flushHeaders() {},
    on() {},
    removeListener() {},
    status() { return this; },
    json() { return this; },
    write(chunk) {
      const text = String(chunk);
      const evMatch = text.match(/event:\s*([^\n]+)/);
      const dataMatch = text.match(/data:\s*([^\n]+)/);
      if (evMatch && dataMatch) {
        events.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1]) });
      }
    },
    end() {
      ended = true;
      this.writableEnded = true;
    },
    getEvents() { return events; },
    isEnded() { return ended; }
  };
}

function sendSSE(res, event, data) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

console.log('\n======================================================');
console.log('RUAN AI TASK ORCHESTRATOR & APPROVAL LIFECYCLE TESTS');
console.log('======================================================\n');

const db = getDatabase();
const testUserId = crypto.randomUUID();
const now = Date.now();
db.prepare('INSERT INTO users (id, google_sub, email, name, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)')
  .run(testUserId, `sub_${testUserId}`, 'orch@example.com', 'Orch User', now, now);

const origChatCompletion = llmCoordinator.chatCompletion.bind(llmCoordinator);

try {
  await mcpClientManager.ensureConnected();

  await test('Fast-bypasses pure conversational prompts without invoking planner', async () => {
    let llmCalled = false;
    llmCoordinator.chatCompletion = async () => {
      llmCalled = true;
      return { choices: [{ message: { content: '{"action":"chat"}' } }] };
    };

    const res = createMockSseRes();
    const out = await taskOrchestrator.processTurn({
      res,
      sendSSE,
      requestId: 'req_chat_1',
      userId: testUserId,
      messages: [{ role: 'user', content: 'Explain the difference between a mutex and a semaphore.' }],
      promptText: 'Explain the difference between a mutex and a semaphore.',
      abortController: new AbortController()
    });

    assert.strictEqual(out.handled, false);
    assert.strictEqual(llmCalled, false);
    assert.strictEqual(res.getEvents().length, 0);
  });

  await test('Executes Tier 0/1 read-only MCP tool automatically and streams final answer', async () => {
    let callNum = 0;
    llmCoordinator.chatCompletion = async () => {
      callNum++;
      if (callNum === 1) {
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                action: 'call_tool',
                tool: 'get_system_status',
                arguments: {},
                reason: 'Reading system status'
              })
            }
          }]
        };
      }
      return {
        choices: [{
          message: {
            content: JSON.stringify({
              action: 'final',
              message: 'Your system is running smoothly.'
            })
          }
        }]
      };
    };

    const res = createMockSseRes();
    const out = await taskOrchestrator.processTurn({
      res,
      sendSSE,
      requestId: 'req_tier0_1',
      userId: testUserId,
      messages: [{ role: 'user', content: 'Check my battery and system status.' }],
      promptText: 'Check my battery and system status.',
      abortController: new AbortController()
    });

    assert.strictEqual(out.handled, true);
    const events = res.getEvents();
    assert.ok(events.some(e => e.event === 'tool_step' && e.data.toolName === 'planner'));
    assert.ok(events.some(e => e.event === 'tool_step' && e.data.status === 'running'));
    assert.ok(events.some(e => e.event === 'tool_step' && e.data.status === 'completed'));
    if (process.platform === 'win32') {
      assert.ok(
        events.some(e => e.event === 'tool_step' && e.data.isSubStep && /PowerShell/i.test(e.data.message)),
        'Expected granular PowerShell progress sub-steps during Tier 1 execution'
      );
    }
    assert.ok(events.some(e => e.event === 'done'));
    const fullText = events.filter(e => e.event === 'token').map(e => e.data.token).join('');
    assert.strictEqual(fullText, 'Your system is running smoothly.');
  });

  let createdActionId = null;

  await test('Pauses on Tier 2 action (set_bluetooth), persists pending request, and emits approval_request', async () => {
    llmCoordinator.chatCompletion = async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            action: 'call_tool',
            tool: 'set_bluetooth',
            arguments: { action: 'off' },
            reason: 'Preparing Bluetooth toggle'
          })
        }
      }]
    });

    const res = createMockSseRes();
    const out = await taskOrchestrator.processTurn({
      res,
      sendSSE,
      requestId: 'req_tier2_1',
      userId: testUserId,
      messages: [{ role: 'user', content: 'Turn off bluetooth.' }],
      promptText: 'Turn off bluetooth.',
      abortController: new AbortController()
    });

    assert.strictEqual(out.handled, true);
    const events = res.getEvents();
    const approvalEv = events.find(e => e.event === 'approval_request');
    assert.ok(approvalEv, 'Should emit approval_request event');
    assert.strictEqual(approvalEv.data.toolName, 'set_bluetooth');
    assert.strictEqual(approvalEv.data.tier, 2);
    assert.strictEqual(approvalEv.data.status, 'pending');
    createdActionId = approvalEv.data.actionId;

    const fullText = events.filter(e => e.event === 'token').map(e => e.data.token).join('');
    assert.ok(fullText.toLowerCase().includes('yes boss'));
  });

  await test('Denies pending action cleanly via decideAction controller', async () => {
    assert.ok(createdActionId);
    let statusCode = null;
    let body = null;
    const mockRes = {
      status(code) { statusCode = code; return this; },
      json(payload) { body = payload; return this; }
    };

    await decideAction(
      {
        params: { actionId: createdActionId },
        body: { decision: 'deny' },
        user: { id: testUserId }
      },
      mockRes,
      (err) => { throw err; }
    );

    assert.strictEqual(statusCode, 200);
    assert.strictEqual(body.status, 'denied');

    const auditRow = db
      .prepare('SELECT status FROM action_audit_log WHERE action_request_id = ?')
      .get(createdActionId);
    assert.strictEqual(auditRow?.status, 'denied');
  });

  await test('Streaming decideAction emits live sub-steps and falls back cleanly when TTS is offline', async () => {
    const evaluation = await permissionGate.evaluateAndBuildPreview({
      toolName: 'set_bluetooth',
      args: { action: 'off' },
      userId: testUserId
    });
    const pending = permissionGate.createPendingAction({
      userId: testUserId,
      conversationId: 'conv_stream_test',
      requestId: 'req_stream_test',
      evaluation
    });

    const origCallTool = mcpClientManager.callTool.bind(mcpClientManager);
    const origSynthesize = ttsService.synthesizeSpeech.bind(ttsService);

    mcpClientManager.callTool = async ({ onProgress }) => {
      onProgress?.({ progress: 1, message: 'Preparing standard-user PowerShell script (WinRT bluetooth radio (off))...' });
      onProgress?.({ progress: 2, message: 'Executing PowerShell script on Windows host...' });
      onProgress?.({ progress: 3, message: 'Completed Windows PowerShell execution.' });
      return { kind: 'bluetooth', state: 'off', changed: true };
    };
    ttsService.synthesizeSpeech = async () => {
      const err = new Error('Local voice service is unavailable');
      err.code = 'VOICE_SERVICE_OFFLINE';
      err.statusCode = 503;
      throw err;
    };

    try {
      const sseRes = createMockSseRes();
      await decideAction(
        {
          params: { actionId: pending.actionId },
          body: { decision: 'approve', stream: true, voice: true },
          user: { id: testUserId }
        },
        sseRes,
        (err) => { throw err; }
      );

      const events = sseRes.getEvents();
      const subSteps = events.filter(e => e.event === 'tool_step' && e.data.isSubStep);
      assert.ok(subSteps.some(e => /security policy/i.test(e.data.message)));
      assert.ok(subSteps.some(e => /WinRT bluetooth radio/i.test(e.data.message)));
      assert.ok(subSteps.some(e => /audit log/i.test(e.data.message)));

      const audioErr = events.find(e => e.event === 'audio_error');
      assert.ok(audioErr, 'Should emit audio_error event when TTS is offline');
      assert.strictEqual(audioErr.data.fatal, true);
      assert.ok(/text/i.test(audioErr.data.userMessage));

      const doneEv = events.find(e => e.event === 'done');
      assert.ok(doneEv, 'Should finish with done event despite offline TTS');
      assert.strictEqual(doneEv.data.status, 'executed');
      assert.strictEqual(doneEv.data.ttsUnavailable, true);
      assert.ok(doneEv.data.message.length > 0);
      assert.ok(sseRes.isEnded());
    } finally {
      mcpClientManager.callTool = origCallTool;
      ttsService.synthesizeSpeech = origSynthesize;
    }
  });

  await test('StreamingTTSCoordinator fails fast on offline voice service without restricting text', async () => {
    const origSynthesize = ttsService.synthesizeSpeech.bind(ttsService);
    let synthCalls = 0;
    ttsService.synthesizeSpeech = async () => {
      synthCalls++;
      const err = new Error('Local voice service is unavailable');
      err.code = 'VOICE_SERVICE_OFFLINE';
      err.statusCode = 503;
      throw err;
    };

    try {
      const res = createMockSseRes();
      const coordinator = new StreamingTTSCoordinator({
        res,
        sendSSE,
        requestId: 'req_tts_fallback_test',
        voiceOptions: {}
      });

      coordinator.feedToken('First sentence here. Second sentence here. Third sentence here.');
      await coordinator.finish();

      assert.strictEqual(synthCalls, 1, 'Should short-circuit after first service-offline error');
      const events = res.getEvents();
      const errEv = events.find(e => e.event === 'audio_error');
      assert.ok(errEv, 'Should emit audio_error');
      assert.strictEqual(errEv.data.fatal, true);
      assert.ok(/Text-to-speech/i.test(errEv.data.userMessage));
      assert.ok(events.some(e => e.event === 'audio_done'));
    } finally {
      ttsService.synthesizeSpeech = origSynthesize;
    }
  });

  await test('Requires strict Tier 3 confirmation and preview details for gmail_send_message', async () => {
    const gmailEval = await permissionGate.evaluateAndBuildPreview({
      toolName: 'gmail_send_message',
      args: {
        to: 'teammate@example.com',
        subject: 'Sprint Update',
        body: 'Everything is ready for tonight.'
      },
      userId: testUserId
    });

    assert.strictEqual(gmailEval.tier, 3);
    assert.strictEqual(gmailEval.requiresApproval, true);
    assert.strictEqual(gmailEval.provider, 'google_workspace');
    assert.ok(/teammate@example\.com/i.test(gmailEval.summary));
    assert.ok(gmailEval.warning && /cannot be undone/i.test(gmailEval.warning));
    assert.ok(gmailEval.details.some(d => d.label === 'To' && d.value === 'teammate@example.com'));
    assert.ok(gmailEval.details.some(d => d.label === 'Subject' && d.value === 'Sprint Update'));
  });

  await test('Google Gmail tool handles MIME decode, header-injection neutralization, and 403 scope error', async () => {
    const origFetch = globalThis.fetch;
    let capturedSendBody = null;

    globalThis.fetch = async (url, init = {}) => {
      const sUrl = String(url);
      if (sUrl.includes('missing-scope-check')) {
        return {
          ok: false,
          status: 403,
          json: async () => ({ error: { message: 'Request had insufficient authentication scopes.' } })
        };
      }
      if (sUrl.includes('/users/me/messages/send')) {
        capturedSendBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'sent_123', threadId: 'thr_123', labelIds: ['SENT'] })
        };
      }
      if (sUrl.includes('/users/me/messages/msg_1')) {
        const rawText = Buffer.from('Hello from Gmail body!', 'utf8')
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/g, '');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'msg_1',
            threadId: 'thr_1',
            labelIds: ['INBOX', 'UNREAD'],
            snippet: 'Hello from Gmail...',
            payload: {
              headers: [
                { name: 'Subject', value: 'Weekly Sync' },
                { name: 'From', value: 'alice@example.com' },
                { name: 'To', value: 'me@example.com' },
                { name: 'Date', value: 'Wed, 2 Dec 2026 10:00:00 +0000' }
              ],
              parts: [{ mimeType: 'text/plain', body: { data: rawText } }]
            }
          })
        };
      }
      if (sUrl.includes('/users/me/messages?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            messages: [{ id: 'msg_1', threadId: 'thr_1' }],
            resultSizeEstimate: 1
          })
        };
      }
      return {
        ok: false,
        status: 403,
        json: async () => ({ error: { message: 'Request had insufficient authentication scopes.' } })
      };
    };

    try {
      const listRes = await listGmailMessages('fake_tok', { maxResults: 5 });
      assert.strictEqual(listRes.count, 1);
      assert.strictEqual(listRes.messages[0].subject, 'Weekly Sync');
      assert.strictEqual(listRes.messages[0].isUnread, true);

      const fullMsg = await getGmailMessage('fake_tok', { messageId: 'msg_1' });
      assert.strictEqual(fullMsg.body, 'Hello from Gmail body!');

      const sent = await sendGmailMessage('fake_tok', {
        to: 'bob@example.com\r\nBcc: evil@attacker.test',
        subject: 'Hello\r\nInjected-Header: 1',
        body: 'Safe body content'
      });
      assert.strictEqual(sent.sent, true);
      const decodedMime = Buffer.from(
        capturedSendBody.raw.replace(/-/g, '+').replace(/_/g, '/'),
        'base64'
      ).toString('utf8');
      assert.ok(!/\nInjected-Header:/i.test(decodedMime), 'CRLF header injection must be stripped');

      await assert.rejects(
        () => listGmailMessages('fake_tok', { query: 'missing-scope-check' }),
        (err) => err.code === 'GMAIL_SCOPE_REQUIRED'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await test('Sanitizes LLM placeholder usernames and injects connected LeetCode account into planner', async () => {
    assert.strictEqual(resolveTargetUsername('your_username', 'real_lc_user'), 'real_lc_user');
    assert.strictEqual(resolveTargetUsername('<username>', 'real_lc_user'), 'real_lc_user');
    assert.strictEqual(resolveTargetUsername('me', 'real_lc_user'), 'real_lc_user');
    assert.strictEqual(resolveTargetUsername('neal_wu', 'real_lc_user'), 'neal_wu');

    const origFetch = globalThis.fetch;
    let queriedUser = null;
    globalThis.fetch = async (url, init = {}) => {
      const payload = JSON.parse(init.body || '{}');
      queriedUser = payload?.variables?.username || null;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            allQuestionsCount: [{ difficulty: 'All', count: 3000 }],
            matchedUser: {
              username: queriedUser,
              profile: { realName: 'Test Dev', ranking: 1234, reputation: 10 },
              submitStatsGlobal: { acSubmissionNum: [{ difficulty: 'All', count: 42, submissions: 50 }] },
              userCalendar: { streak: 5, totalActiveDays: 20 },
              badges: []
            }
          }
        })
      };
    };

    try {
      const prof = await getLeetCodeProfile({ username: 'real_lc_user' }, { username: 'your_username' });
      assert.strictEqual(queriedUser, 'real_lc_user');
      assert.strictEqual(prof.solved.all, 42);
    } finally {
      globalThis.fetch = origFetch;
    }

    // Verify taskOrchestrator includes connected accountLabel in planner system prompt and strips placeholders
    integrationService.saveIntegration(testUserId, {
      provider: 'leetcode',
      accountLabel: 'ruhaann_lc_verified',
      scopes: ['profile:read'],
      credentials: { username: 'ruhaann_lc_verified' }
    });

    const origCallTool = mcpClientManager.callTool.bind(mcpClientManager);
    let plannerSystemPromptSent = '';
    let calledArgs = null;
    let round = 0;

    llmCoordinator.chatCompletion = async ({ messages: msgs }) => {
      round++;
      if (round === 1) {
        plannerSystemPromptSent = msgs[0]?.content || '';
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                action: 'call_tool',
                tool: 'leetcode_get_profile',
                arguments: { username: 'your_username' },
                reason: 'Fetch LeetCode user profile'
              })
            }
          }]
        };
      }
      return {
        choices: [{
          message: {
            content: JSON.stringify({
              action: 'final',
              message: 'Your LeetCode handle is ruhaann_lc_verified and you solved 42 problems.'
            })
          }
        }]
      };
    };

    mcpClientManager.callTool = async ({ args }) => {
      calledArgs = args;
      return { username: 'ruhaann_lc_verified', solved: { all: 42 } };
    };

    try {
      const res = createMockSseRes();
      const out = await taskOrchestrator.processTurn({
        res,
        sendSSE,
        requestId: 'req_lc_username_test',
        userId: testUserId,
        messages: [{ role: 'user', content: 'what is my leetcode username and progress?' }],
        promptText: 'what is my leetcode username and progress?',
        abortController: new AbortController()
      });

      assert.strictEqual(out.handled, true);
      assert.ok(plannerSystemPromptSent.includes('ruhaann_lc_verified'));
      assert.strictEqual('username' in calledArgs, false, 'Placeholder username must be stripped before MCP call');
    } finally {
      mcpClientManager.callTool = origCallTool;
      integrationService.disconnectIntegration(testUserId, 'leetcode');
    }
  });

  await test('ReAct loop self-repairs malformed JSON, blocks duplicate tool calls, and chains multi-step observations', async () => {
    const origCallTool = mcpClientManager.callTool.bind(mcpClientManager);
    const toolExecutions = [];
    let turn = 0;

    llmCoordinator.chatCompletion = async ({ messages: msgs }) => {
      turn++;
      if (turn === 1) {
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                thought: 'Step 1: Check Windows system & radio status first.',
                action: 'call_tool',
                tool: 'get_system_status',
                arguments: {}
              })
            }
          }]
        };
      }
      if (turn === 2) {
        // Malformed output to test self-repair retry
        return { choices: [{ message: { content: 'Wait let me check again without JSON' } }] };
      }
      if (turn === 3) {
        // Duplicate exact call to verify Loop Guard blocks redundant execution
        assert.ok(msgs.some(m => /FORMAT_ERROR/i.test(m.content || '')));
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                thought: 'Trying get_system_status again.',
                action: 'call_tool',
                tool: 'get_system_status',
                arguments: {}
              })
            }
          }]
        };
      }
      if (turn === 4) {
        // After Loop Guard observation, choose a different read-only tool
        assert.ok(msgs.some(m => /LOOP_GUARD/i.test(m.content || '')));
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                thought: 'Now check allowed folders so I have both observations.',
                action: 'call_tool',
                tool: 'get_allowed_folders',
                arguments: {}
              })
            }
          }]
        };
      }
      return {
        choices: [{
          message: {
            content: JSON.stringify({
              thought: 'Both observations gathered cleanly.',
              action: 'final',
              message: 'Yes boss, checked your system status and allowed folders.'
            })
          }
        }]
      };
    };

    mcpClientManager.callTool = async ({ name }) => {
      toolExecutions.push(name);
      if (name === 'get_system_status') return { platform: 'win32', memory: { totalGb: 16 } };
      return { roots: ['C:\\Users\\Ruhaann\\Downloads'], aliases: {} };
    };

    try {
      const res = createMockSseRes();
      const out = await taskOrchestrator.processTurn({
        res,
        sendSSE,
        requestId: 'req_react_loop_test',
        userId: testUserId,
        messages: [{ role: 'user', content: 'check my system status and allowed folders' }],
        promptText: 'check my system status and allowed folders',
        abortController: new AbortController()
      });

      assert.strictEqual(out.handled, true);
      assert.deepStrictEqual(toolExecutions, ['get_system_status', 'get_allowed_folders']);
      const events = res.getEvents();
      assert.ok(events.some(e => e.event === 'tool_step' && /Reasoning/i.test(e.data.title || '')));
      assert.ok(events.some(e => e.event === 'tool_step' && e.data.title === 'Loop Guard'));
      assert.ok(events.some(e => e.event === 'tool_step' && /Observed/i.test(e.data.message || '')));
      const finalText = events.filter(e => e.event === 'token').map(e => e.data.token).join('');
      assert.strictEqual(finalText, 'Yes boss, checked your system status and allowed folders.');
    } finally {
      mcpClientManager.callTool = origCallTool;
    }
  });

  await test('ReAct resumes remaining steps automatically after user approves a multi-step Tier 2 action', async () => {
    const origCallTool = mcpClientManager.callTool.bind(mcpClientManager);
    const executedTools = [];
    let llmCall = 0;

    llmCoordinator.chatCompletion = async ({ messages: msgs }) => {
      llmCall++;
      if (llmCall === 1) {
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                thought: 'First turn on Bluetooth (Tier 2), then check system status.',
                action: 'call_tool',
                tool: 'set_bluetooth',
                arguments: { action: 'on' },
                continueAfterApproval: true
              })
            }
          }]
        };
      }
      if (llmCall === 2) {
        assert.ok(msgs.some(m => /APPROVED & EXECUTED/i.test(m.content || '')));
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                thought: 'Bluetooth is on. Now run get_system_status to verify hardware.',
                action: 'call_tool',
                tool: 'get_system_status',
                arguments: {}
              })
            }
          }]
        };
      }
      return {
        choices: [{
          message: {
            content: JSON.stringify({
              thought: 'Both steps done.',
              action: 'final',
              message: 'Yes boss, Bluetooth is now ON and system status is healthy.'
            })
          }
        }]
      };
    };

    mcpClientManager.callTool = async ({ name }) => {
      executedTools.push(name);
      if (name === 'set_bluetooth') return { kind: 'bluetooth', state: 'on', changed: true };
      return { platform: 'win32', memory: { totalGb: 16 } };
    };

    try {
      // Turn 1 pauses for Tier 2 approval with pendingPlan saved
      const turn1Res = createMockSseRes();
      await taskOrchestrator.processTurn({
        res: turn1Res,
        sendSSE,
        requestId: 'req_react_resume_1',
        userId: testUserId,
        messages: [{ role: 'user', content: 'Turn on bluetooth and check system status' }],
        promptText: 'Turn on bluetooth and check system status',
        abortController: new AbortController()
      });

      const approvalEv = turn1Res.getEvents().find(e => e.event === 'approval_request');
      assert.ok(approvalEv?.data?.actionId);

      // Turn 2 user approves via streaming decideAction -> resumes automatically
      const turn2Res = createMockSseRes();
      await decideAction(
        {
          params: { actionId: approvalEv.data.actionId },
          body: { decision: 'approve', stream: true },
          user: { id: testUserId }
        },
        turn2Res,
        (err) => { throw err; }
      );

      assert.deepStrictEqual(executedTools, ['set_bluetooth', 'get_system_status']);
      const doneEv = turn2Res.getEvents().find(e => e.event === 'done');
      assert.ok(doneEv, 'Should emit done');
      assert.strictEqual(
        doneEv.data.continuationText,
        'Yes boss, Bluetooth is now ON and system status is healthy.'
      );
      assert.ok(
        turn2Res.getEvents().some(e => e.event === 'tool_step' && /Resuming Plan/i.test(e.data.title || ''))
      );
    } finally {
      mcpClientManager.callTool = origCallTool;
    }
  });

  await test('webSearchService builds combined synthesis context and emits step updates', async () => {
    const origCallTool = mcpClientManager.callTool.bind(mcpClientManager);
    const steps = [];

    mcpClientManager.callTool = async ({ name, args, onProgress }) => {
      assert.strictEqual(name, 'web_search');
      assert.strictEqual(args.query, 'latest Node.js 22 LTS features');
      if (onProgress) onProgress({ message: 'Reading top 1 source page(s)...', progress: 2 });
      return {
        query: args.query,
        instantAnswer: 'Node.js 22 enters LTS in October.',
        results: [
          {
            title: 'Node.js 22 Release Blog',
            url: 'https://nodejs.org/en/blog/announcements/v22-release-announce',
            domain: 'nodejs.org',
            snippet: 'Native require(esm) and WebSocket client.',
            excerpt: 'Node.js 22 brings require(esm) support and a browser-compatible WebSocket client.',
            sourceType: 'duckduckgo'
          }
        ]
      };
    };

    try {
      const ctx = await webSearchService.searchAndBuildContext({
        promptText: 'search online for latest Node.js 22 LTS features',
        messages: [{ role: 'user', content: 'search online for latest Node.js 22 LTS features' }],
        emitStep: (s) => steps.push(s)
      });

      assert.strictEqual(ctx.sources.length, 1);
      assert.strictEqual(ctx.sources[0].domain, 'nodejs.org');
      assert.ok(ctx.instructionBlock.includes('Combined Synthesis Instructions'));
      assert.ok(ctx.instructionBlock.includes('nodejs.org'));
      assert.ok(steps.some(s => s.toolName === 'web_search' && s.status === 'completed'));
    } finally {
      mcpClientManager.callTool = origCallTool;
    }
  });

  await test('chatController streamChat with webSearch: true emits web_sources and injects live web context into LLM', async () => {
    const origCallTool = mcpClientManager.callTool.bind(mcpClientManager);
    const origStreamChat = llmCoordinator.streamChatCompletion.bind(llmCoordinator);
    let capturedSystemPrompt = '';

    mcpClientManager.callTool = async ({ name, args }) => {
      assert.strictEqual(name, 'web_search');
      return {
        query: args.query,
        instantAnswer: null,
        results: [
          {
            title: 'MDN Fetch Standard',
            url: 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API',
            domain: 'developer.mozilla.org',
            snippet: 'Fetch provides a modern interface for HTTP requests.',
            excerpt: 'Fetch supports AbortController cancellation and readable byte streams.',
            sourceType: 'duckduckgo'
          }
        ]
      };
    };

    llmCoordinator.streamChatCompletion = async ({ messages }) => {
      capturedSystemPrompt = messages.find(m => m.role === 'system')?.content || '';
      const ssePayload =
        'data: ' +
        JSON.stringify({
          choices: [{ delta: { content: 'Combined AI + MDN answer.' }, finish_reason: null }]
        }) +
        '\n\n' +
        'data: [DONE]\n\n';
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(ssePayload));
          controller.close();
        }
      });
      return { stream, model: 'test-lm-model', provider: 'lmstudio' };
    };

    try {
      const mockRes = createMockSseRes();
      await streamChat(
        {
          user: { id: testUserId },
          body: {
            messages: [{ role: 'user', content: 'Explain how Fetch AbortController works' }],
            webSearch: true,
            voice: false,
            requestId: 'req_chat_web_1'
          }
        },
        mockRes,
        (err) => { throw err; }
      );

      const events = mockRes.getEvents();
      const webSourcesEv = events.find(e => e.event === 'web_sources');
      assert.ok(webSourcesEv, 'Expected web_sources SSE event');
      assert.strictEqual(webSourcesEv.data.sources.length, 1);
      assert.strictEqual(webSourcesEv.data.sources[0].domain, 'developer.mozilla.org');
      assert.ok(capturedSystemPrompt.includes('[LIVE WEB SEARCH CONTEXT'), 'Expected injected search context');
      assert.ok(capturedSystemPrompt.includes('Combined Synthesis Instructions'));
      assert.ok(events.some(e => e.event === 'token' && /Combined AI \+ MDN answer/.test(e.data.token)));
      assert.ok(events.some(e => e.event === 'done'));
    } finally {
      mcpClientManager.callTool = origCallTool;
      llmCoordinator.streamChatCompletion = origStreamChat;
    }
  });

  await test('taskOrchestrator ReAct calls web_search automatically for natural web prompts and emits web_sources', async () => {
    const origCallTool = mcpClientManager.callTool.bind(mcpClientManager);
    let llmCallCount = 0;

    llmCoordinator.chatCompletion = async () => {
      llmCallCount++;
      if (llmCallCount === 1) {
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                thought: 'Need latest Vite release details from live web.',
                action: 'call_tool',
                tool: 'web_search',
                arguments: { query: 'Vite 6 release features' },
                reason: 'Search latest Vite 6 notes'
              })
            }
          }]
        };
      }
      return {
        choices: [{
          message: {
            content: JSON.stringify({
              thought: 'Have both web evidence and architecture knowledge.',
              action: 'final',
              message: 'Vite 6 introduces the Environment API for flexible multi-runtime builds.'
            })
          }
        }]
      };
    };

    mcpClientManager.callTool = async ({ name }) => {
      assert.strictEqual(name, 'web_search');
      return {
        query: 'Vite 6 release features',
        results: [
          {
            title: 'Vite 6.0 Announcement',
            url: 'https://vite.dev/blog/announcing-vite6',
            domain: 'vite.dev',
            snippet: 'Environment API support.',
            excerpt: 'Vite 6 introduces the Environment API.',
            sourceType: 'duckduckgo'
          }
        ]
      };
    };

    try {
      const res = createMockSseRes();
      const result = await taskOrchestrator.processTurn({
        res,
        sendSSE,
        requestId: 'req_react_web_1',
        userId: testUserId,
        messages: [{ role: 'user', content: 'Search the web for Vite 6 release features' }],
        promptText: 'Search the web for Vite 6 release features',
        abortController: new AbortController()
      });

      assert.strictEqual(result.handled, true);
      const events = res.getEvents();
      const webEv = events.find(e => e.event === 'web_sources');
      assert.ok(webEv, 'Expected web_sources SSE event from ReAct web_search');
      assert.strictEqual(webEv.data.sources[0].url, 'https://vite.dev/blog/announcing-vite6');
      const fullReply = events
        .filter(e => e.event === 'token')
        .map(e => e.data.token)
        .join('');
      assert.ok(/Environment API/.test(fullReply), `Expected full reply to contain Environment API, got: ${fullReply}`);
    } finally {
      mcpClientManager.callTool = origCallTool;
    }
  });

  await test('"who is Ruhaan Narang" with webSearch: true searches web instead of hijacking to GitHub connected profile', async () => {
    const origCallTool = mcpClientManager.callTool.bind(mcpClientManager);
    const origStreamChat = llmCoordinator.streamChatCompletion.bind(llmCoordinator);
    const calledTools = [];
    let searchedQuery = '';

    mcpClientManager.callTool = async ({ name, args }) => {
      calledTools.push(name);
      if (name === 'web_search') {
        searchedQuery = args.query;
        return {
          query: args.query,
          results: [
            {
              title: 'Ruhaan Narang - Portfolio',
              url: 'https://example.org/ruhaan-narang',
              domain: 'example.org',
              snippet: 'Software engineer and builder.',
              excerpt: 'Ruhaan Narang is a developer building AI and systems tools.',
              sourceType: 'duckduckgo'
            }
          ]
        };
      }
      throw new Error(`Unexpected tool called: ${name}`);
    };

    llmCoordinator.streamChatCompletion = async ({ messages }) => {
      const sys = messages.find(m => m.role === 'system')?.content || '';
      assert.ok(sys.includes('[LIVE WEB SEARCH CONTEXT'), 'Expected live web search context');
      const ssePayload =
        'data: ' +
        JSON.stringify({ choices: [{ delta: { content: 'From web results and AI analysis...' }, finish_reason: null }] }) +
        '\n\ndata: [DONE]\n\n';
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(ssePayload));
          controller.close();
        }
      });
      return { stream, model: 'test-lm-model', provider: 'lmstudio' };
    };

    try {
      const mockRes = createMockSseRes();
      await streamChat(
        {
          user: { id: testUserId },
          body: {
            messages: [
              { role: 'user', content: 'what is my github?' },
              { role: 'assistant', content: 'Your connected GitHub account is @ruhaannarang.' },
              { role: 'user', content: 'who is Ruhaan Narang' }
            ],
            webSearch: true,
            voice: false,
            requestId: 'req_who_is_web_1'
          }
        },
        mockRes,
        (err) => { throw err; }
      );

      assert.deepStrictEqual(calledTools, ['web_search']);
      assert.strictEqual(searchedQuery, 'who is Ruhaan Narang');
      const events = mockRes.getEvents();
      const webEv = events.find(e => e.event === 'web_sources');
      assert.ok(webEv && webEv.data.sources[0].url === 'https://example.org/ruhaan-narang');
    } finally {
      mcpClientManager.callTool = origCallTool;
      llmCoordinator.streamChatCompletion = origStreamChat;
    }
  });

  await test('"who is Ruhaan Narang" after prior GitHub chat reply does not hijack into github_get_profile when webSearch is false', async () => {
    const res = createMockSseRes();
    const result = await taskOrchestrator.processTurn({
      res,
      sendSSE,
      requestId: 'req_who_is_no_hijack',
      userId: testUserId,
      messages: [
        { role: 'user', content: 'what is my github?' },
        { role: 'assistant', content: 'Your connected GitHub account is @ruhaannarang with 44 public repos.' },
        { role: 'user', content: 'who is Ruhaan Narang' }
      ],
      promptText: 'who is Ruhaan Narang',
      webSearch: false,
      abortController: new AbortController()
    });

    assert.strictEqual(result.handled, false);
  });
} finally {
  llmCoordinator.chatCompletion = origChatCompletion;
  db.prepare('DELETE FROM users WHERE id = ?').run(testUserId);
  await mcpClientManager.close();
}

console.log(`\nRESULTS: ${passed} / ${total} tests passed\n`);
if (passed !== total) process.exit(1);

