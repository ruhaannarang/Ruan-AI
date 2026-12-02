<p align="center">
  <img src="../docs/assets/ruan-ai-logo.png" alt="Ruan AI Logo" width="420" />
</p>

# Ruan AI — Server (`server/`)

Backend API gateway, authentication/session layer, encrypted integration vault, ReAct agent orchestrator, and MCP host for **Ruan AI**, built with Node.js, Express, ES Modules, and SQLite (`better-sqlite3`).

---

## Core Responsibilities & Implemented Routes

* **Health & Diagnostics (`routes/healthRoutes.js`):**
  * `GET /api/health` — Decoupled readiness status across Express, LM Studio, NVIDIA NIM, local voice STT/TTS, image generation, and the 56-tool MCP server. Never fails `500` simply because an optional AI dependency is offline.
* **Conversation Streaming & Cancellation (`routes/chatRoutes.js`, `chatController.js`):**
  * `POST /api/chat/stream` — Auth-gated (`requireAuth`) unified chat stream. Supports text, image/PDF attachments (`documentParserService.js`), optional live web search + combined synthesis (`webSearch: true` -> `webSearchService.js` -> MCP `web_search` using zero-config DuckDuckGo/Bing RSS/Wikipedia or optional `TAVILY_API_KEY` / `SERPER_API_KEY`, bypassing ReAct unless explicit local/personal tool intent is detected), LM Studio or NVIDIA NIM routing (`llmCoordinator.js`), ReAct MCP tool orchestration (`taskOrchestrator.js`), and concurrent streaming TTS (`StreamingTTSCoordinator`) with immediate non-blocking fallback to text if TTS fails.
  * `POST /api/chat/abort` — Aborts active LLM generation and cancels pending TTS synthesis.
* **Authentication (`routes/authRoutes.js`, `authController.js`, `authService.js`):**
  * `GET /api/auth/config` — Public Google Client ID & readiness config.
  * `POST /api/auth/google` — Verifies Google Identity Services ID tokens, upserts user in SQLite, and sets HttpOnly session cookie.
  * `GET /api/auth/me` / `POST /api/auth/logout` — Active session profile & invalidation.
  * `GET /api/auth/google/callback` — Fallback OAuth callback alias mounted alongside `/api/integrations/google/callback`.
* **Action Confirmations & Audit (`routes/actionRoutes.js`, `actionController.js`, `permissionGate.js`):**
  * `POST /api/actions/:actionId/decide` — Claims single-use TTL-bound Tier 2/3 action approvals (`approve` / `deny`, `once` / `session`), re-validates safety rules, streams real-time MCP progress sub-steps (`stream: true` SSE mode or standard JSON), records `action_audit_log`, automatically resumes multi-step ReAct plans when `continueAfterApproval` is set, and falls back to text cleanly if Voice Mode TTS fails.
  * `GET /api/actions/history` — Recent user action audit log entries.
  * `GET /api/actions/capabilities` — Registered MCP tool catalog and resolved safe Windows user folders.
* **Connected Integrations Vault (`routes/integrationRoutes.js`, `integrationController.js`, `integrationService.js`):**
  * `GET /api/integrations` — Public connection status and non-secret `accountLabel` summaries for Google Workspace (Gmail, Calendar & Tasks), Notion, GitHub, and LeetCode, plus public GIS client config/scopes.
  * `POST /api/integrations/google/exchange` — Exchanges Google Identity Services popup authorization codes (`postmessage` flow) into AES-256-GCM encrypted SQLite tokens.
  * `GET /api/integrations/google/connect` & `GET /api/integrations/google/callback` — Classic server OAuth redirect fallback.
  * `POST /api/integrations/:provider/connect` & `DELETE /api/integrations/:provider` — Connects/disconnects Notion, GitHub, or LeetCode tokens/handles.
* **Voice & Image Gateways (`routes/voiceRoutes.js`, `routes/imageRoutes.js`):**
  * `/api/voice/transcribe`, `/api/voice/synthesize`, `/api/voice/health`, `/api/voice/voices` — Bridges to Python `voice-service/` (`127.0.0.1:8008`).
  * `POST /api/image/generate`, `POST /api/image/edit`, `GET /api/image/status` — Image generation, editing, and provider status (`imageGenerationService.js`).

---

## Security & Privacy Architecture

* **Strict Local Binding:** Express binds to `127.0.0.1` (`config.host`) by default.
* **Encrypted Vault & Ephemeral Token Broker:** Secrets (`user_integrations`) are encrypted at rest with AES-256-GCM (`utils/cryptoUtil.js`). `mcpClientManager.js` exposes an ephemeral `127.0.0.1`-only HTTP broker authenticated by a per-spawn random `X-Ruan-Mcp-Secret`, passing only an opaque `ruanUserId` in MCP `_meta` — decrypted OAuth tokens and API keys never enter LLM tool arguments or prompts.
* **Tiered Permission Gate (`permissionGate.js`):**
  * **Tier 0 / Tier 1:** Safe read-only tools execute automatically with live sub-step traces.
  * **Tier 2:** Reversible state changes (e.g., copying non-conflicting files, Wi-Fi/Bluetooth toggle, calendar events, tasks, Gmail drafts/labels) require approval (`Allow once` or 4-hour `Allow for session`).
  * **Tier 3:** High-impact or external actions (overwriting files, Recycle Bin trash, sending emails via `gmail_send_message`, trashing emails, deleting calendar/task items) require explicit one-time confirmation every time.

---

## Current Directory Structure

```text
server/
├── src/
│   ├── agents/
│   │   └── taskOrchestrator.js       # ReAct Reason->Act->Observe engine & post-approval resume
│   ├── config/
│   │   └── index.js                  # Env configuration & defaults
│   ├── controllers/
│   │   ├── actionController.js       # Action approve/deny, SSE step streaming, audit & capabilities
│   │   ├── authController.js
│   │   ├── chatController.js         # SSE streaming, orchestrator hook, TTS coordinator
│   │   ├── healthController.js
│   │   ├── imageController.js
│   │   ├── integrationController.js  # Integrations list, GIS code exchange, OAuth fallback
│   │   └── voiceController.js
│   ├── db/
│   │   └── database.js               # SQLite WAL setup (users, sessions, integrations, actions, audit)
│   ├── mcp/
│   │   └── mcpClientManager.js       # StdioClientTransport host, progress forwarding & loopback broker
│   ├── middleware/
│   │   ├── authMiddleware.js
│   │   ├── errorHandler.js
│   │   └── permissionGate.js         # Tier 0-3 policies, pre-flight previews, SQLite action/audit logs
│   ├── routes/
│   │   ├── actionRoutes.js
│   │   ├── authRoutes.js
│   │   ├── chatRoutes.js
│   │   ├── healthRoutes.js
│   │   ├── imageRoutes.js
│   │   ├── integrationRoutes.js
│   │   └── voiceRoutes.js
│   ├── services/
│   │   ├── voice/                    # sentenceBuffer, streamingTtsCoordinator, sttService, ttsService, voiceService
│   │   ├── authService.js
│   │   ├── documentParserService.js
│   │   ├── imageGenerationService.js
│   │   ├── integrationService.js     # Google OAuth, Notion/GitHub/LeetCode verification, connected summaries
│   │   ├── llmCoordinator.js
│   │   ├── lmStudioService.js
│   │   ├── nvidiaNimService.js
│   │   └── webSearchService.js       # Query formulation, MCP web_search & combined synthesis prompt
│   ├── utils/
│   │   └── cryptoUtil.js             # AES-256-GCM encryption/decryption
│   └── app.js
├── data/                             # Local SQLite database (`ruan_auth.db`, gitignored)
├── test_*.js                         # Security, MCP stdio, ReAct orchestrator, auth & TTS tests
├── .env.example
└── package.json
```

---

## Optional Live Web Search Configuration (`server/.env`)

* Built-in zero-config web search works with no API keys (`DuckDuckGo HTML/Instant`, `Bing RSS`, `Wikipedia API`) when `WEB_SEARCH_ENABLED=true`.
* For higher rate limits and richer search snippets, set **one** optional free-tier key in `server/.env` and restart the server (since `mcpClientManager.js` passes `process.env` to `mcp-server/` on spawn):
  * `TAVILY_API_KEY` (checked first — free key at https://app.tavily.com/home)
  * `SERPER_API_KEY` (fallback if `TAVILY_API_KEY` is blank — free key at https://serper.dev)

---

## Scripts & Tests

```powershell
npm --prefix server run dev      # Watch mode on 127.0.0.1:5000
npm --prefix server start        # Standard server start

node server/test_permission_gate.js
node server/test_mcp_server.js
node server/test_task_orchestrator.js
node server/test_auth_gate.js    # Set $env:PORT='5055' if port 5000 is already running
node server/test_sentence_buffer.js
```
