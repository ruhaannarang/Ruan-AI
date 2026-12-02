<p align="center">
  <img src="docs/assets/ruan-ai-logo.png" alt="Ruan AI — Your AI. Your Machine. Your Rules." width="540" />
</p>

<p align="center">
  <strong>Your AI. Your Machine. Your Rules.</strong><br />
  <em>A private, local-first personal AI operating companion with voice, ReAct agent orchestration, and guarded MCP computer &amp; cloud automation.</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Architecture-Local--First-10B981?style=flat-square" alt="Local First" />
  <img src="https://img.shields.io/badge/MCP%20Tools-56%20Registered-8B5CF6?style=flat-square" alt="56 MCP Tools" />
  <img src="https://img.shields.io/badge/Agent-ReAct%20%2B%20Permission%20Gate-6366F1?style=flat-square" alt="ReAct Orchestrator" />
  <img src="https://img.shields.io/badge/Voice-Kokoro%20%2B%20faster--whisper-EC4899?style=flat-square" alt="Voice" />
  <img src="https://img.shields.io/badge/Styling-Vanilla%20CSS-06B6D4?style=flat-square" alt="Vanilla CSS" />
  <img src="https://img.shields.io/badge/License-MIT-0EA5E9?style=flat-square" alt="License" />
</p>

---

## Overview

Ruan AI is a local-first personal AI companion built as a modular ES-Module JavaScript monorepo (`client/`, `server/`, `mcp-server/`, `voice-service/`, and planned `desktop/`). It combines:

* **Dual LLM Runtime (`LM Studio` + optional `NVIDIA NIM`):** Stream tokens locally from LM Studio (`http://localhost:1234/v1`) or optionally switch per-chat to NVIDIA NIM cloud models (including vision routing for image attachments and `/api/image` generation).
* **Unified Multimodal Voice & Non-Blocking Fallback:** Push-to-Talk microphone capture (`faster-whisper` STT with English/Hindi/Hinglish detection) and streaming sentence-chunked synthesis (`Kokoro 82M` TTS) share the same chat stream — and if the local voice microservice is offline or errors, responses continue smoothly in text with a clear non-blocking fallback notice.
* **ReAct Agent Orchestrator & 56-Tool MCP Server:** An explicit **Reason → Act → Observe** loop (`taskOrchestrator.js`) connected over `stdio` (`@modelcontextprotocol/sdk`) to `mcp-server/`, streaming live `notifications/progress` sub-steps (script generation, API requests, observations) directly into the chat UI.
* **Live Web Search + Combined LLM Synthesis:** Toggle **Search web** in the composer (or ask naturally) to search live web sources via MCP (`web_search`, `web_read_page` with SSRF blocking, zero-config DuckDuckGo + Bing RSS + Wikipedia fallback or optional `TAVILY_API_KEY` / `SERPER_API_KEY`, and immediate anti-bot bailout), synthesize the evidence with the LLM's reasoning, and render clickable sanitized source chips below replies. Explicit personal/local gating ensures public `"who is ..."` or toggled web-search queries are not hijacked into connected personal accounts.
* **Tiered Security & Encrypted Integration Vault:** Destructive or external write actions pause behind a SQLite-backed **Tier 0–3 Permission Gate** (`action_requests`, `action_audit_log`, `tool_permissions`), while OAuth tokens and API keys are stored AES-256-GCM encrypted in SQLite and injected only via an ephemeral `127.0.0.1` loopback token broker.

---

## Implemented Capabilities vs. Planned Roadmap

| Area | Status | Details |
|---|---|---|
| **Chat, Streaming, Markdown & Auth Gate** | Implemented | React SPA (`/` landing page, `/app` workspace), Vanilla CSS dark UI, safe Markdown + syntax-highlighted `CodeBlock`, Google Identity Services sign-in + SQLite session cookies (`ruan_auth.db`) |
| **Voice I/O (STT & Streaming TTS)** | Implemented | `voice-service/` FastAPI server (`faster-whisper` + `Kokoro 82M`), Push-to-Talk, instant playback interruption, graceful non-blocking text fallback |
| **Local Windows Computer MCP Tools** | Implemented | Windows Known Folder path guard (including OneDrive redirection & sensitive-path blocklist), safe file copy/move/rename/Recycle-Bin trash, Start Menu + `Get-StartApps` app launcher, standard-user WinRT/WMI/CoreAudio Wi-Fi/Bluetooth/volume/brightness/theme/media controls |
| **Connected Cloud MCP Integrations** | Implemented | **Google Workspace** (Gmail, Google Calendar, Google Tasks via GIS popup OAuth), **Notion** notes/databases, **GitHub** profile/repos/commits/issues, **LeetCode** profile/submissions/topic stats/daily challenge, **Live Web Search** (`web_search`, `web_read_page`) |
| **ReAct Orchestration & Approval Gates** | Implemented | Multi-step ReAct loop with malformed-JSON self-repair, duplicate-call loop guard, live `tool_step` SSE streaming on Turn 1 & Turn 2, and post-approval multi-step plan continuation |
| **SQLite Chat History & Long-Term Memory** | Planned (Phase 2) | Currently conversation threads persist in browser `localStorage`; SQLite conversation/memory sync is planned |
| **Electron Desktop Wrapper** | Planned (Phase 5) | Native window shell, tray icon, global hotkeys (`desktop/` scaffolded) |
| **Hands-Free Wake-Word Mode** | Planned (Phase 6) | Always-on wake word (`"Hey Ruan"`) is not active; Phase 1+ uses explicit Push-to-Talk only |

---

## Architecture Overview

```text
client/ (React + Vite + Vanilla CSS, :5173)
  │  HTTP / SSE (credentials: include)
  ▼
server/ (Node.js + Express, 127.0.0.1:5000)
  ├── /api/auth/*          Google Identity Services verification + SQLite sessions
  ├── /api/chat/*          LM Studio / NVIDIA NIM streaming + ReAct TaskOrchestrator
  ├── /api/actions/*       Tier 0-3 PermissionGate approvals, streaming execution, audit log
  ├── /api/integrations/*  AES-256-GCM vault + Google GIS OAuth exchange + loopback token broker
  ├── /api/voice/*         Proxies to Python voice-service (127.0.0.1:8008) with text fallback
  └── mcpClientManager ──(stdio @modelcontextprotocol/sdk)──▶ mcp-server/ (56 MCP tools)
                                                                 ├── tools/local/* (Files, Apps, WinRT/WMI)
                                                                 └── tools/integrations/* (Web Search, Gmail, Calendar, Tasks, Notion, GitHub, LeetCode)
```

---

## Repository Layout

```text
Ruan-AI/
├── client/         # React + Vite SPA, Vanilla CSS UI, voice capture/playback, Connections & Approval cards
├── server/         # Express API gateway, SQLite vault/audit DB, ReAct orchestrator, MCP host
├── mcp-server/     # Standalone ESM MCP stdio server exposing 56 local & cloud integration tools
├── voice-service/  # Local Python FastAPI STT (faster-whisper) & TTS (Kokoro 82M) service
├── desktop/        # Electron desktop shell placeholder (Phase 5)
└── docs/           # Architecture specs, roadmap, tech stack, ADRs, and security rules
```

---

## Quick Start (Local Development)

### Prerequisites
* **Node.js** `v20+` or `v22+` (ESM across all JS packages)
* **LM Studio** running its local server on `http://localhost:1234/v1` (and/or an `NVIDIA_NIM_API_KEY` in `server/.env`)
* **Python 3.10+** (optional — needed only if running `voice-service/` for local STT/TTS; text responses and all MCP tools still work when offline)

### 1. Install Dependencies

```powershell
npm --prefix server install
npm --prefix mcp-server install
npm --prefix client install
```

### 2. Configure `server/.env`

Copy `server/.env.example` to `server/.env` and configure:
* `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` (from Google Cloud Console)
  * Under **Authorized JavaScript origins**, include `http://localhost:5173` (used by both Google Sign-In and the Connections popup code flow).
  * If connecting Google Workspace (Gmail, Calendar, Tasks): enable the **Gmail API**, **Google Calendar API**, and **Google Tasks API** in Google Cloud Console, and add your Google account under **Test users** while the OAuth consent screen publishing status is **Testing**.
* Optional LLM / integrations keys (`NVIDIA_NIM_API_KEY`, `INTEGRATION_ENCRYPTION_KEY`, `NOTION_TOKEN`, `GITHUB_TOKEN`, `LEETCODE_USERNAME`).
* Optional **Live Web Search** settings (`WEB_SEARCH_ENABLED=true`, `WEB_SEARCH_TIMEOUT_MS=12000`): works out of the box with zero API keys (DuckDuckGo, Bing RSS, Wikipedia API), or add a free key from [Tavily](https://app.tavily.com/home) (`TAVILY_API_KEY`) or [Serper](https://serper.dev) (`SERPER_API_KEY`) for higher rate limits and richer excerpts. *(Restart `server` after updating `.env` so `mcpClientManager` reloads `mcp-server/` with the new environment variables.)*

### 3. Run the Apps

```powershell
# Terminal 1 — Backend API & MCP Host (127.0.0.1:5000)
npm --prefix server run dev

# Terminal 2 — Frontend React UI (localhost:5173)
npm --prefix client run dev
```

*(Optional)* Start `voice-service/` on `127.0.0.1:8008` for local STT/TTS; when offline, Ruan AI continues sharing responses in text with a non-blocking status banner.

---

## Running Verification Tests

```powershell
node server/test_permission_gate.js
node server/test_mcp_server.js
node server/test_task_orchestrator.js
node server/test_auth_gate.js
node server/test_sentence_buffer.js
npm --prefix client run build
node client/test_audit.js
```

---

## Documentation Links

* [Architecture Guide](docs/ARCHITECTURE.md) — Subsystems, voice pipeline, and MCP execution flow.
* [Roadmap](docs/ROADMAP.md) — Phased roadmap and status.
* [Technology Stack](docs/TECH_STACK.md) — Stack choices and hardware considerations.
* [Project Structure](docs/PROJECT_STRUCTURE.md) — Directory layout and package boundaries.
* [Development Guide](docs/DEVELOPMENT.md) — Local development notes.
* [Security & Safety](docs/SECURITY.md) — Path guards, credential isolation, and confirmation tiers.
* [AI Coding Guidelines](AGENTS.md) — Rules and constraints for AI coding assistants.
* [Changelog](CHANGELOG.md) — Version history and milestone notes.
