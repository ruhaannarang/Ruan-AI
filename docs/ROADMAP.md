# Development Roadmap — Ruan AI

This document outlines the six planned phases for developing **Ruan AI**. Each phase builds incrementally on previous stable milestones.

> **Current Project Status (as of 2026-11-13 — v0.1.0-alpha.6):**
> **Phase 1.7 Streaming Text-to-Speech Complete.** React + Vite frontend, Node.js + Express backend (ES Modules), LM Studio streaming (`POST /api/chat/stream`) with **Gemma 4 E2B IT QAT**, Python local voice service (`voice-service/`) hosting **faster-whisper** (STT) and **Kokoro 82M** (TTS), real-time sentence-level buffering (`SentenceBuffer`), bounded backend streaming TTS coordinator (`StreamingTTSCoordinator`), SSE audio chunk transport, gapless Web Audio API playback (`AudioQueuePlayer`), instant cancellation by request ID, and empirical Time to First Playback (TTFP) instrumentation (~540ms, >8x latency reduction) are fully operational.

---

## Roadmap Overview

```text
Phase 1: Core Foundation + Voice Assistant (Phase 1.7 Complete)
  ├── [x] Client (React + Vite), Server (Express), Decoupled Health Check
  ├── [x] LM Studio Streaming (Gemma 4), Push-to-Talk, Cancellation
  ├── [x] faster-whisper STT, Kokoro 82M TTS, Hinglish Support, Voice Controls
  └── [x] Phase 1.7: Low-Latency Streaming TTS (Overlapping LLM + Kokoro)
      ▼
Phase 2: Persistent Memory (Upcoming)
  └── SQLite persistence, Session history, Long-term memory retrieval
      ▼
Phase 3: Agentic Intelligence and LangGraph
  └── LangGraph.js, Structured tool calling, Multi-step reasoning loops
      ▼
Phase 4: Computer Interaction
  └── Safe file searching, Document reading, App launcher, Permission gates
      ▼
Phase 5: Desktop Application & Background Voice Access
  └── Electron shell, System tray, Global shortcuts, Background voice trigger
      ▼
Phase 6: Advanced Voice and Autonomous Capabilities
  └── Wake-word ("Hey Ruan"), Hands-free dialogue, Personas, Complex workflows
```

---

## Phase 1: Core Foundation + Basic Voice Assistant

**Objective:** Build a rock-solid, responsive local AI experience supporting unified text-based streaming chat and basic local voice interaction (speech-to-text input, spoken text-to-speech output, push-to-talk, playback interruption, and mode toggling) sharing a single conversation pipeline.

### Core Features to Deliver
1. **Text-Based Conversations:** Natural-language chat threads rendered in a clean React interface.
2. **Streaming Text Responses:** Low-latency token-by-token streaming from LM Studio via Express Server-Sent Events (SSE).
3. **Voice Input via Microphone:** Web Audio API / `MediaRecorder` capture strictly via Push-to-Talk. No ambient listening or stored raw audio.
4. **Push-to-Talk Functionality:** Hold-to-speak button and keyboard shortcut ensuring voice recording is strictly user-initiated.
5. **Local Speech-to-Text (STT):** Local speech recognition via candidate engine (`faster-whisper` or `whisper.cpp`) benchmarked on target hardware.
6. **Local LLM Generation:** Prompt routed to locally loaded model in LM Studio (`http://localhost:1234/v1`) with configurable context and parameters.
7. **Local Text-to-Speech (TTS):** Streaming sentence-chunked neural speech synthesis via candidate engine (`Piper` or `Kokoro`) benchmarked on target hardware.
8. **Spoken AI Responses:** Audio player automatically plays synthesized speech chunks in sequential order when in Voice Mode.
9. **Stop / Interrupt Playback:** Ability to immediately silence voice playback, flush the local queue, and abort backend generation via `/api/chat/abort`.
10. **Mode Switching:** Seamless toggle between **Voice Mode** (spoken audio + text) and **Text-Only Mode** (silent text streaming) within the same conversation thread.

### Milestone Checklist
* [x] Initialize `client/` using Vite + React with modern Vanilla CSS design system (dark mode, glassmorphism tokens, audio indicators).
* [x] Initialize `server/` using Node.js + Express with ES Modules.
* [x] Implement decoupled health check endpoint (`/api/health`) separating Express server uptime from the readiness of LM Studio, STT, and TTS dependencies.
* [x] Provide graceful connection error handling and user-friendly diagnostic banners.
* [x] Build LM Studio connector service (`/v1/chat/completions` OpenAI-compatible client with dynamic context length support).
* [x] Implement Server-Sent Events (SSE) streaming endpoint (`/api/chat/stream`).
* [x] Implement generation cancellation endpoint (`/api/chat/abort`).
* [x] Suppress internal model reasoning tokens (`delta.reasoning_content`) and display clean Thinking indicators.
* [x] Build dedicated desktop-style conversation interface (`/app`) with multi-turn history, welcome screen, and message composer.
* [x] Implement safe React-based Markdown rendering and syntax-highlighted code blocks with copy buttons.
* [x] Implement in-memory conversation search, conversation switching, and robust `localStorage` persistence.
* [x] Implement Google Authentication & User Profile Management (Google Identity Services, server-side ID token verification with `google-auth-library`, persistent SQLite session storage in `ruan_auth.db`, and polished account dropdown).
* [x] Build frontend Push-to-Talk recording service (`useVoice`).
* [x] Implement transient STT transcription endpoint (`/api/voice/transcribe`) evaluating `faster-whisper`.
* [x] Implement neural TTS adapter (`ttsService.js`) evaluating `Kokoro 82M` with language-aware Hinglish preparation.
* [x] Build frontend audio playback manager with instant interrupt/stop controls (`useVoice`).
* [x] Build UI toggle between Text-Only Mode and Voice Mode on the shared conversation thread.
* [x] **Phase 1.6.1 Voice Quality Stabilization & Hinglish Benchmarking:**
  * [x] Comprehensive root-cause audit of synthetic loopback bias and language detection boundaries.
  * [x] Comparative benchmark suite between `faster-whisper-small` and `faster-whisper-base` across 4 categories (English, Hindi, Romanized Hinglish, Technical Hinglish).
  * [x] Interactive browser-based microphone benchmark harness with side-by-side WER, latency, RTF, and technical term retention.
  * [x] Review & Edit before send workflow in message composer to eliminate unintentional garbled submissions.
  * [x] Refined bilingual Hinglish initial prompt conditioning and technical vocabulary boosting via `hotwords`.
  * [x] Language-aware Kokoro TTS routing to prevent espeak-ng phonetic distortion on Romanized text.
  * [x] Standalone CLI benchmark harness (`voice-service/benchmark_hinglish.py`).
* [x] **Phase 1.7 Low-Latency Streaming Text-to-Speech:**
  * [x] Regex-based sentence boundary segmenter (`SentenceBuffer`) with abbreviation whitelist (`Dr.`, `e.g.`, `vs.`), decimal protection (`3.14`), code/identifier guards (`index.js`), Devanagari danda support (`।`, `॥`), and phrase-level backpressure flushing (>180 chars).
  * [x] Bounded sequential TTS coordinator (`StreamingTTSCoordinator`) on backend with overlapping LLM generation and Kokoro synthesis.
  * [x] Server-Sent Events (SSE) `event: audio` transporting base64 WAV chunks and performance metrics directly in the chat stream.
  * [x] Web Audio API ordered playback queue (`AudioQueuePlayer`) providing sample-accurate, gapless transitions between sentences.
  * [x] Lifecycle & cancellation safety tied to unique `requestId` (aborts in-flight LLM and TTS tasks on Stop button, Escape, new message, or chat switch).
  * [x] Empirical Time to First Audible Playback (TTFP) instrumentation exposed in UI banners and diagnostics.
  * [x] Non-fatal TTS error isolation: text streaming is never blocked if audio synthesis fails.

**Delivery Criteria:** A user can type or hold push-to-talk to speak a prompt in English, Hindi, or Hinglish, review and edit the transcribed text before submitting, benchmark speech models side-by-side, hear the streamed response spoken aloud locally via TTS sentence chunks starting in ~540ms (overlapping token generation), interrupt playback at will, or toggle into silent text-only mode—all within a shared conversation history.

---

## Phase 2: Persistent Memory

**Objective:** Introduce persistent storage and a multi-tiered memory architecture so conversations, transcripts, and learned user facts survive application restarts.

* [ ] Integrate SQLite into the backend (`better-sqlite3` or official driver).
* [ ] Design database schema (`conversations`, `messages`, `memories`, `settings`).
* [ ] Implement conversation management API (`/api/conversations`).
* [ ] Build conversation sidebar in the React frontend with session switching.
* [ ] Implement working context window manager to truncate or summarize message history when approaching model token limits.
* [ ] Implement basic long-term memory extraction (identifying user facts and storing them for relevant retrieval).

**Delivery Criteria:** Conversations persist across server restarts, and past sessions can be browsed and resumed seamlessly from the sidebar.

---

## Phase 3: Agentic Intelligence and LangGraph

**Objective:** Elevate Ruan from a conversational assistant into an agentic system capable of reasoning, planning, and calling tools.

* [ ] Integrate LangGraph.js into the Express backend.
* [ ] Define the agent state graph (Reasoning Node, Decision Edge, Tool Node).
* [ ] Implement structured function/tool calling protocol compatible with local LLMs (e.g. Qwen 2.5 7B).
* [ ] Build human-in-the-loop interruption mechanism for tool execution.
* [ ] Add frontend UI for visualizing agent thinking steps and active tool execution status.

**Delivery Criteria:** Ruan can evaluate a user request, select an available tool, pause for user consent if needed, execute the tool, and incorporate the tool output into its response.

---

## Phase 4: Computer Interaction

**Objective:** Enable safe, controlled interactions between Ruan and the local computer environment.

> *Note: Full autonomous desktop control remains a future feature. Phase 4 introduces safe, bounded system tools protected by permission gates.*

* [ ] Build safe local file search tool (scoped strictly to approved user directories).
* [ ] Build document reading tool (extracting text from `.txt`, `.md`, `.pdf`, `.json`).
* [ ] Build application launcher tool (opening whitelisted local Windows applications).
* [ ] Implement strict permission confirmation middleware (prompting user in UI modal before running privileged operations).
* [ ] Implement audit logging for all tool executions.

**Delivery Criteria:** The user can ask Ruan to locate a file in their Documents folder or launch an application, and Ruan executes the action only after explicit confirmation.

---

## Phase 5: Desktop Application & Background Voice Access

**Objective:** Package Ruan into a native Windows desktop companion with system tray presence, quick-access hotkeys, and background voice access.

* [ ] Initialize Electron shell in `desktop/`.
* [ ] Configure secure IPC bridge (`contextIsolation: true`, `nodeIntegration: false`).
* [ ] Implement Windows system tray integration (minimize to tray, restore, quit).
* [ ] Register global keyboard shortcuts (e.g., `Ctrl + Shift + Space`) to summon Ruan from anywhere.
* [ ] Implement global push-to-talk hotkey to trigger voice interaction even when window is minimized.
* [ ] Integrate native Windows desktop notifications for background task updates.
* [ ] Set up development scripts to concurrently launch client, server, and Electron.

**Delivery Criteria:** Ruan runs as a native Windows desktop app residing in the system tray, summoned instantly via a global hotkey or voice trigger.

---

## Phase 6: Advanced Voice and Autonomous Capabilities

**Objective:** Expand Ruan's companion capabilities with wake-word detection, continuous dialogue, and complex autonomous workflows.

* [ ] Wake-word engine integration (e.g., openWakeWord running locally for "Hey Ruan").
* [ ] Hands-free continuous voice conversation (Voice Activity Detection / VAD).
* [ ] Customizable assistant personalities, tones, and system prompt configurations.
* [ ] Scheduled autonomous tasks and recurring background check-ins.
* [ ] Extensible plugin and tool marketplace architecture.

---

## Milestone Tracking

| Phase | Title | Target Scope | Status |
|---|---|---|---|
| **Phase 0** | Repository & Architecture Specs | Initial documentation, directory layout, ADR setup | **Completed** |
| **Phase 1** | Core Foundation + Streaming Voice | React, Vite, Express, LM Studio/NIM, faster-whisper STT, Kokoro TTS | **Completed** |
| **Phase 2** | Persistent Memory | Full SQLite conversation/memory retrieval & context window summarization | Planned |
| **Phase 3 & 4** | MCP Server, Agentic Tasks & Computer Interaction | `mcp-server/`, `taskOrchestrator.js`, Tier 0–3 `permissionGate`, Windows files/apps/radios, Google Calendar/Tasks, Notion, GitHub, LeetCode | **In Progress (Core & MCP Implemented)** |
| **Phase 5** | Desktop App & Background Voice | Electron shell, System tray, Global hotkey, Background voice | Planned |
| **Phase 6** | Advanced Voice & Autonomy | Wake-word ("Hey Ruan"), Hands-free VAD, Personas, Complex workflows | Planned |
