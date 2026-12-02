const BASE_URL = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) || '/api';

/**
 * Calls the backend decoupled health check endpoint (GET /api/health).
 * Records response payload and measures network latency in milliseconds.
 * 
 * @param {AbortSignal} [signal] Optional AbortSignal for request cancellation and cleanup
 * @returns {Promise<{
 *   success: boolean,
 *   status?: number,
 *   data?: Object,
 *   latencyMs: number,
 *   error?: string,
 *   aborted?: boolean
 * }>}
 */
export async function checkHealth(signal) {
  const start = performance.now();
  try {
    const response = await fetch(`${BASE_URL}/health`, {
      method: 'GET',
      headers: {
        'Accept': 'application/json'
      },
      credentials: 'include',
      signal
    });

    const latencyMs = Math.round(performance.now() - start);

    if (!response.ok) {
      const errorData = await response.json().catch(() => null);
      return {
        success: false,
        status: response.status,
        error: errorData?.error?.message || `HTTP ${response.status}: Failed to reach health service`,
        latencyMs
      };
    }

    const data = await response.json();
    return {
      success: true,
      status: response.status,
      data,
      latencyMs
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    
    // Distinguish intentional aborts from real network failures
    if (err.name === 'AbortError') {
      return {
        success: false,
        aborted: true,
        latencyMs
      };
    }

    return {
      success: false,
      aborted: false,
      error: err.message || 'Network connection failed. Is the Express server running on port 5000?',
      latencyMs
    };
  }
}

/**
 * Initiates a streaming chat completion through the Express backend (POST /api/chat/stream).
 * Robust, zero-dependency W3C-compliant SSE streaming parser handling CRLF, multiple data lines,
 * cross-chunk event boundaries, safe completion lifecycle, and resource release.
 * 
 * @param {Object} options
 * @param {Array<{role: 'system'|'user'|'assistant', content: string}>} options.messages - Message history
 * @param {number} [options.temperature] - Optional sampling temperature (0.0 to 2.0)
 * @param {number} [options.maxTokens] - Optional maximum tokens limit
 * @param {string} [options.requestId] - Optional request ID tracking
 * @param {AbortSignal} [options.signal] - Optional AbortSignal to cancel from client
 * @param {(status: 'thinking'|'generating', message: string, data: Object) => void} [options.onStatus] - Callback for status updates
 * @param {boolean} [options.voice] - Whether to enable streaming voice synthesis
 * @param {Object} [options.voiceOptions] - Voice configuration options (voice, speed, lang)
 * @param {(chunk: { requestId: string, chunkIndex: number, text: string, audio: string, mimeType: string, isLast: boolean, metrics: Object }) => void} [options.onAudioChunk] - Callback for streaming audio chunk
 * @param {(data: { requestId: string, totalChunks: number, metrics: Object }) => void} [options.onAudioDone] - Callback when audio generation finishes
 * @param {(err: { requestId: string, chunkIndex: number, error: string, fatal: boolean }) => void} [options.onAudioError] - Callback on audio chunk error
 * @param {(token: string, data: Object) => void} [options.onToken] - Callback for each streamed user-facing content token
 * @param {(data: { requestId: string, model: string, finish_reason: string, totalTokens: number }) => void} [options.onTextDone] - Callback when text tokens finish
 * @param {(data: { requestId: string, model: string, finish_reason: string, totalTokens: number }) => void} [options.onDone] - Callback when generation is complete
 * @param {(error: { message: string, code: string, details?: any }) => void} [options.onError] - Callback on structured error
 * @returns {Promise<{ requestId: string, aborted: boolean, error?: Object }>}
 */
export async function streamChat({
  messages,
  attachments,
  conversationId,
  temperature,
  maxTokens,
  requestId,
  voice,
  voiceOptions,
  provider,
  model,
  imageProvider,
  webSearch = false,
  signal,
  onStatus,
  onToolStep,
  onWebSources,
  onApprovalRequest,
  onToken,
  onTextDone,
  onDone,
  onError,
  onAudioChunk,
  onAudioDone,
  onAudioError
}) {
  const genRequestId = requestId || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `req_${Date.now()}`);

  // Guaranteed single-invocation lifecycle guards
  let hasDoneText = false;
  let hasTerminated = false;

  const safeOnToken = (token, data) => {
    if (hasTerminated || signal?.aborted) return;
    if (onToken) onToken(token, data);
  };

  const safeOnTextDone = (data) => {
    if (hasTerminated || signal?.aborted) return;
    if (onTextDone) onTextDone(data);
  };

  const safeOnStatus = (status, msg, data) => {
    if (hasTerminated || signal?.aborted) return;
    if (onStatus) onStatus(status, msg, data);
  };

  const safeOnToolStep = (step) => {
    if (hasTerminated || signal?.aborted) return;
    if (onToolStep) onToolStep(step);
  };

  const safeOnWebSources = (data) => {
    if (hasTerminated || signal?.aborted) return;
    if (onWebSources) onWebSources(data);
  };

  const safeOnApprovalRequest = (reqData) => {
    if (hasTerminated || signal?.aborted) return;
    if (onApprovalRequest) onApprovalRequest(reqData);
  };

  const safeOnDone = (data) => {
    if (hasDoneText || hasTerminated || signal?.aborted) return;
    hasDoneText = true;
    if (onDone) onDone(data);
  };

  const safeOnError = (err) => {
    if (hasTerminated || signal?.aborted) return;
    hasTerminated = true;
    if (onError) onError(err);
  };

  const safeOnAudioChunk = (chunk) => {
    if (hasTerminated || signal?.aborted) return;
    if (onAudioChunk) onAudioChunk(chunk);
  };

  const safeOnAudioDone = (data) => {
    if (hasTerminated || signal?.aborted) return;
    if (onAudioDone) onAudioDone(data);
  };

  const safeOnAudioError = (err) => {
    if (hasTerminated || signal?.aborted) return;
    if (onAudioError) onAudioError(err);
  };

  try {
    const response = await fetch(`${BASE_URL}/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream'
      },
      credentials: 'include',
      body: JSON.stringify({
        messages,
        attachments,
        conversationId,
        temperature,
        max_tokens: maxTokens,
        requestId: genRequestId,
        voice: voice === true,
        voiceOptions,
        provider,
        model,
        imageProvider,
        webSearch: Boolean(webSearch),
        clientContext: {
          timezone: typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC',
          localIso: new Date().toISOString()
        }
      }),
      signal
    });

    if (!response.ok) {
      const errorJson = await response.json().catch(() => null);
      const err = {
        message: errorJson?.error?.message || `HTTP ${response.status}: Failed to initiate chat stream`,
        code: errorJson?.error?.code || 'STREAM_INIT_FAILED',
        details: errorJson?.error?.details || null
      };
      safeOnError(err);
      return { requestId: genRequestId, aborted: false, error: err };
    }

    if (!response.body) {
      const err = {
        message: 'Readable stream is not supported in this client environment',
        code: 'STREAM_UNSUPPORTED',
        details: null
      };
      safeOnError(err);
      return { requestId: genRequestId, aborted: false, error: err };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');

    let buffer = '';
    let currentEvent = 'message';
    let dataLines = [];

    // Helper to dispatch an assembled SSE message
    const dispatchMessage = (event, rawData) => {
      if (hasTerminated || signal?.aborted) return;

      if (event === 'error') {
        let errData;
        try {
          errData = JSON.parse(rawData);
        } catch {
          errData = { message: rawData || 'Upstream stream error', code: 'STREAM_ERROR' };
        }
        safeOnError({
          message: errData.message || 'Stream error occurred',
          code: errData.code || 'STREAM_ERROR',
          details: errData.details || null
        });
        return;
      }

      if (rawData === '[DONE]') {
        safeOnDone({
          requestId: genRequestId,
          finish_reason: 'stop'
        });
        return;
      }

      try {
        const json = JSON.parse(rawData);

        if (event === 'audio') {
          safeOnAudioChunk(json);
        } else if (event === 'audio_done') {
          safeOnAudioDone(json);
        } else if (event === 'audio_error') {
          safeOnAudioError(json);
        } else if (event === 'tool_step') {
          safeOnToolStep(json);
        } else if (event === 'web_sources') {
          safeOnWebSources(json);
        } else if (event === 'approval_request') {
          safeOnApprovalRequest(json);
        } else if (event === 'status' || json.status !== undefined) {
          safeOnStatus(json.status, json.message || 'Thinking...', json);
        } else if (event === 'token' || json.token !== undefined) {
          safeOnToken(json.token, json);
        } else if (event === 'text_done') {
          safeOnTextDone(json);
        } else if (event === 'done' || json.finish_reason !== undefined) {
          safeOnDone(json);
        } else if (event === 'error' || json.error) {
          safeOnError({
            message: json.error?.message || json.message || 'Error received from backend stream',
            code: json.error?.code || json.code || 'STREAM_ERROR',
            details: json.error?.details || null
          });
        }
      } catch {
        // Non-JSON SSE data payload; handle gracefully based on event type
        if (event === 'token') {
          safeOnToken(rawData, { token: rawData });
        } else if (event === 'status') {
          safeOnStatus('status', rawData, { message: rawData });
        }
      }
    };

    // Parser loop handling chunk splits, CRLF and LF, and reader lock release
    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) break;
        if (signal?.aborted) {
          return { requestId: genRequestId, aborted: true };
        }

        // Decode value and normalize CRLF (\r\n) or lone \r to standard \n
        const chunkText = decoder.decode(value, { stream: true });
        buffer += chunkText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        const lines = buffer.split('\n');
        // Retain the trailing incomplete segment in buffer
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine;

          // Empty line indicates event boundary in SSE protocol
          if (line === '') {
            if (dataLines.length > 0) {
              const fullData = dataLines.join('\n');
              dispatchMessage(currentEvent, fullData);
              dataLines = [];
            }
            currentEvent = 'message';
            continue;
          }

          // Ignore comments (lines starting with ':')
          if (line.startsWith(':')) {
            continue;
          }

          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
            continue;
          }

          if (line.startsWith('data:')) {
            // Strip leading space after colon if present
            const val = line.slice(5).replace(/^\s/, '');
            dataLines.push(val);
            continue;
          }
        }
      }

      // Flush remaining data in buffer after stream reaches EOF
      if (buffer.trim()) {
        const remainingLines = buffer.split('\n');
        for (const rawLine of remainingLines) {
          if (rawLine.startsWith('event:')) {
            currentEvent = rawLine.slice(6).trim();
          } else if (rawLine.startsWith('data:')) {
            dataLines.push(rawLine.slice(5).replace(/^\s/, ''));
          }
        }
      }

      if (dataLines.length > 0) {
        dispatchMessage(currentEvent, dataLines.join('\n'));
      }
    } finally {
      hasTerminated = true;
      try {
        reader.releaseLock();
      } catch {
        // Reader already closed or released
      }
    }

    return { requestId: genRequestId, aborted: false };
  } catch (err) {
    if (err.name === 'AbortError' || signal?.aborted) {
      return { requestId: genRequestId, aborted: true };
    }
    const errorObj = {
      message: err.message || 'An unexpected error occurred during streaming',
      code: 'NETWORK_STREAM_ERROR'
    };
    safeOnError(errorObj);
    return { requestId: genRequestId, aborted: false, error: errorObj };
  }
}

/**
 * Dispatches an explicit abort request to POST /api/chat/abort to cancel an in-flight session on the server.
 * 
 * @param {string} requestId - The unique ID of the generation session to abort
 * @returns {Promise<{ success: boolean, message: string, aborted: boolean }>}
 */
export async function abortChat(requestId) {
  if (!requestId || typeof requestId !== 'string') {
    return { success: false, message: 'Invalid requestId', aborted: false };
  }

  try {
    const response = await fetch(`${BASE_URL}/chat/abort`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      credentials: 'include',
      body: JSON.stringify({ requestId })
    });

    return await response.json();
  } catch (err) {
    return {
      success: false,
      message: err.message || 'Failed to dispatch abort request',
      aborted: false
    };
  }
}

/**
 * Direct Image Generation API
 */
export async function generateImageDirect({ prompt, provider, model, width, height }) {
  const response = await fetch(`${BASE_URL}/image/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ prompt, provider, model, width, height })
  });
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error?.message || `Image generation failed (HTTP ${response.status})`);
  }
  return await response.json();
}

/**
 * Direct Image Editing (img2img) API
 */
export async function editImageDirect({ image, prompt, provider, model, strength }) {
  const response = await fetch(`${BASE_URL}/image/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ image, prompt, provider, model, strength })
  });
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error?.message || `Image editing failed (HTTP ${response.status})`);
  }
  return await response.json();
}

/**
 * Approves or denies a pending MCP tool action.
 */
/**
 * Submits an approval/denial decision for a pending action.
 * When `onStep` is provided (or `stream: true`), streams granular real-time
 * execution steps over SSE while remaining backwards-compatible with JSON responses.
 */
export async function decideAction({
  actionId,
  decision,
  scope = 'once',
  voice = false,
  voiceOptions = {},
  onStep,
  onApprovalRequest,
  onAudioError,
  signal
}) {
  const wantsStream = typeof onStep === 'function';
  const response = await fetch(`${BASE_URL}/actions/${encodeURIComponent(actionId)}/decide`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': wantsStream ? 'text/event-stream, application/json' : 'application/json'
    },
    credentials: 'include',
    signal,
    body: JSON.stringify({
      decision,
      scope,
      voice,
      voiceOptions,
      stream: wantsStream
    })
  });

  const contentType = response.headers.get('content-type') || '';
  if (wantsStream && contentType.includes('text/event-stream')) {
    if (!response.body) {
      throw new Error('Action stream returned an empty response body');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finalPayload = null;
    let streamError = null;

    const processEventBlock = (block) => {
      if (!block.trim()) return;
      let eventType = 'message';
      const dataLines = [];
      for (const rawLine of block.split(/\r?\n/)) {
        if (rawLine.startsWith('event:')) {
          eventType = rawLine.slice(6).trim();
        } else if (rawLine.startsWith('data:')) {
          dataLines.push(rawLine.slice(5).trim());
        }
      }
      if (dataLines.length === 0) return;
      let parsed = null;
      try {
        parsed = JSON.parse(dataLines.join('\n'));
      } catch {
        return;
      }

      if (eventType === 'tool_step') {
        onStep?.(parsed);
      } else if (eventType === 'approval_request') {
        onApprovalRequest?.(parsed);
      } else if (eventType === 'audio_error') {
        onAudioError?.(parsed);
      } else if (eventType === 'done') {
        finalPayload = parsed;
      } else if (eventType === 'error') {
        streamError = new Error(parsed?.error || 'Action execution failed');
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() || '';
      for (const part of parts) {
        processEventBlock(part);
      }
    }
    if (buffer.trim()) {
      processEventBlock(buffer);
    }

    if (streamError) {
      throw streamError;
    }
    if (!finalPayload) {
      throw new Error('Action execution stream ended without a completion result');
    }
    return finalPayload;
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `Failed to process action decision (HTTP ${response.status})`);
  }
  return data;
}

export async function getActionHistory(limit = 30) {
  const response = await fetch(`${BASE_URL}/actions/history?limit=${encodeURIComponent(limit)}`, {
    method: 'GET',
    headers: { 'Accept': 'application/json' },
    credentials: 'include'
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `Failed to load audit log (HTTP ${response.status})`);
  }
  return data;
}

export async function getActionCapabilities() {
  const response = await fetch(`${BASE_URL}/actions/capabilities`, {
    method: 'GET',
    headers: { 'Accept': 'application/json' },
    credentials: 'include'
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `Failed to load capabilities (HTTP ${response.status})`);
  }
  return data;
}

export async function getIntegrations() {
  const response = await fetch(`${BASE_URL}/integrations`, {
    method: 'GET',
    headers: { 'Accept': 'application/json' },
    credentials: 'include'
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `Failed to load integrations (HTTP ${response.status})`);
  }
  return data;
}

export async function getGoogleConnectUrl() {
  const response = await fetch(`${BASE_URL}/integrations/google/connect`, {
    method: 'GET',
    headers: { 'Accept': 'application/json' },
    credentials: 'include'
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `Failed to initialize Google connection (HTTP ${response.status})`);
  }
  return data;
}

export async function exchangeGoogleCode(code) {
  const response = await fetch(`${BASE_URL}/integrations/google/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ code })
  });
  const rawText = await response.text().catch(() => '');
  let data = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = {};
    }
  }
  if (!response.ok) {
    const msg =
      data?.error?.message ||
      (response.status >= 500 && !rawText
        ? `Backend proxy returned HTTP ${response.status} — ensure Ruan server is running on port 5000 and check its terminal logs.`
        : rawText.slice(0, 200) || `Failed to exchange Google authorization code (HTTP ${response.status})`);
    throw new Error(msg);
  }
  return data;
}

export async function connectIntegration(provider, payload) {
  const response = await fetch(`${BASE_URL}/integrations/${encodeURIComponent(provider)}/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload || {})
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `Failed to connect ${provider} (HTTP ${response.status})`);
  }
  return data;
}

export async function disconnectIntegration(provider) {
  const response = await fetch(`${BASE_URL}/integrations/${encodeURIComponent(provider)}`, {
    method: 'DELETE',
    headers: { 'Accept': 'application/json' },
    credentials: 'include'
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `Failed to disconnect ${provider} (HTTP ${response.status})`);
  }
  return data;
}

/**
 * Formats a raw model identifier (e.g. 'gemma-4-e2b-it-qat') into a readable display title.
 * @param {string} [modelId]
 * @returns {string}
 */
export function formatModelDisplayName(modelId) {
  if (!modelId || typeof modelId !== 'string') return 'Gemma 4 E2B IT QAT';
  if (modelId === 'gemma-4-e2b-it-qat') return 'Gemma 4 E2B IT QAT';
  if (modelId === 'ling-3.0-tiny') return 'Ling 3.0 Tiny';
  if (modelId.includes('nemotron-3.5-bolt')) return 'Nemotron 3.5 Bolt (NIM)';
  if (modelId.includes('laguna')) return 'Laguna XS (NIM)';
  if (modelId.includes('minimax')) return 'MiniMax M3.1 Flash (NIM)';
  if (modelId.includes('llama-3.1-70b')) return 'Llama 3.1 70B (NIM)';
  if (modelId.includes('llama-3.1-8b')) return 'Llama 3.1 8B (NIM)';
  if (modelId.includes('llama-3.3-70b')) return 'Llama 3.3 70B (NIM)';
  if (modelId.includes('mistral-large')) return 'Mistral Large (NIM)';
  if (modelId.includes('qwen2.5-vl-7b')) return 'Qwen 2.5 VL 7B';
  return modelId.split(/[-_/]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}
