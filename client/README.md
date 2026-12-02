<p align="center">
  <img src="../docs/assets/ruan-ai-logo.png" alt="Ruan AI Logo" width="420" />
</p>

# Ruan AI — Client (`client/`)

React + Vite frontend for **Ruan AI**, styled exclusively with **Vanilla CSS** (no Tailwind CSS or third-party UI component libraries).

---

## Responsibilities & Features

* **Unified Chat & Streaming UI:** Streams tokens from `/api/chat/stream`, renders safe Markdown (`MarkdownRenderer.jsx`) with syntax-highlighted code blocks (`CodeBlock.jsx`) + copy controls, provides a persisted **Search web** composer toggle (`#webSearch`) that combines live web search with LLM synthesis and displays clickable URL-sanitized `Sources` chips in `MessageBubble.jsx`, supports image/document attachments, model/provider switching (`LM Studio` / `NVIDIA NIM`), and image generation controls.
* **ReAct Steps & Tiered Action Approval Cards:**
  * `TaskExecutionSteps.jsx` renders live `ReAct` reasoning steps (`◈`), tool runs, nested MCP `notifications/progress` sub-steps (scripts, API requests, observations), and timing metadata.
  * `ActionApprovalCard.jsx` renders interactive **Allow once**, **Allow for session** (Tier 2 only), and **Cancel** confirmation cards with countdown timers and post-execution confirmation/continuation updates.
* **Connected Services Modal (`IntegrationsModal.jsx`):**
  * Manage encrypted connections for **Google Workspace** (Gmail, Calendar & Tasks via Google Identity Services popup OAuth — plus incremental **Grant Gmail Access** reconnect), **Notion Notes**, **GitHub**, and **LeetCode**.
  * Displays registered MCP tool count and resolved Windows Known Folders.
* **Push-to-Talk Voice I/O & Non-Blocking Fallbacks (`useVoice.js`, `ChatLayout.jsx`):**
  * Records Push-to-Talk audio (`MediaRecorder`), streams/queues Kokoro TTS audio chunks, supports instant interruption, and surfaces a clear dismissible fallback banner whenever STT or TTS is unavailable so text chat never gets blocked.
* **Auth Gate & Diagnostics:** `AuthGate.jsx` handles Google Sign-In and session restoration; `DiagnosticsModal.jsx` surfaces decoupled health telemetry across LLM runtimes, voice engines, image gen, and the MCP server.

---

## Strict Boundaries

* **Express-Only Backend Communication:** Never communicates directly with LM Studio, NVIDIA NIM, SQLite, MCP stdio processes, or Python voice binaries; all requests go through `/api/*` via `services/api.js`, `services/authApi.js`, and `services/voiceApi.js`.
* **Vanilla CSS Only:** Scoped stylesheets and CSS custom properties only (`src/styles/` + component `.css` files).

---

## Current Directory Structure

```text
client/
├── src/
│   ├── components/
│   │   ├── auth/              # AuthGate, AuthGate.css
│   │   ├── chat/              # ChatLayout, Sidebar, MessageList, MessageBubble, MessageComposer,
│   │   │                      # MarkdownRenderer, CodeBlock, TaskExecutionSteps, ActionApprovalCard
│   │   ├── integrations/      # IntegrationsModal, IntegrationsModal.css
│   │   └── *.jsx / *.css      # Hero, Navbar, Architecture, Capabilities, DiagnosticsModal, LogoMark, etc.
│   ├── context/               # AuthContext.jsx (Google Identity Services & session state)
│   ├── hooks/                 # useChat.js, useVoice.js
│   ├── pages/                 # LandingPage.jsx, ChatPage.jsx
│   ├── services/              # api.js, authApi.js, voiceApi.js, sound.js
│   ├── styles/                # Global Vanilla CSS design system
│   ├── App.jsx
│   └── main.jsx
├── test_audit.js              # URL security, routing, localStorage recovery & SSE parser tests (31 checks)
├── vite.config.js             # Proxies /api -> http://127.0.0.1:5000
└── package.json
```

---

## Scripts & Verification

```powershell
npm --prefix client run dev      # Start Vite dev server on http://localhost:5173
npm --prefix client run build    # Production build verification
node client/test_audit.js        # Run client security & SSE parser audit suite
```
