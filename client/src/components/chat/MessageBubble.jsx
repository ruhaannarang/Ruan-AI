import React, { useState } from 'react';
import MarkdownRenderer, { sanitizeLinkUrl } from './MarkdownRenderer';
import TaskExecutionSteps from './TaskExecutionSteps';
import ActionApprovalCard from './ActionApprovalCard';
import './MessageBubble.css';

export default function MessageBubble({
  message,
  conversationId,
  voiceState,
  onActionDecision,
  onToast
}) {
  const isUser = message.role === 'user';
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!message.content) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(message.content);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = message.content;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      onToast && onToast('Copied to clipboard.');
    } catch {
      onToast && onToast('Failed to copy. Select and copy manually.');
    }
  };

  const handleSpeak = () => {
    if (voiceState?.speakMessage) {
      voiceState.speakMessage(message.id, message.content);
      onToast && onToast('Reading reply aloud…');
    } else {
      onToast && onToast('Voice playback unavailable.');
    }
  };

  if (isUser) {
    const hasAttachments = Array.isArray(message.attachments) && message.attachments.length > 0;
    return (
      <div className="msg user">
        <div className="bubble">
          {hasAttachments && (
            <div className="msg-attachments-container">
              {message.attachments.map((att, idx) => {
                const isImage = att.type?.startsWith('image/') || (att.name && /\.(png|jpe?g|webp|gif|bmp)$/i.test(att.name));
                return isImage ? (
                  <div key={idx} className="msg-attachment-item image">
                    <img
                      src={att.previewUrl || att.data}
                      alt={att.name || 'Attached image'}
                      className="msg-attachment-img"
                    />
                    <span className="msg-attachment-filename">{att.name}</span>
                  </div>
                ) : (
                  <div key={idx} className="msg-attachment-item document">
                    <span className="msg-doc-icon">📄</span>
                    <div className="msg-doc-info">
                      <span className="msg-doc-name">{att.name}</span>
                      {att.size && (
                        <span className="msg-doc-size">
                          {(att.size / 1024).toFixed(0)} KB
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {message.content && <div className="msg-text-content">{message.content}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="msg ai">
      <div className="mk" aria-hidden="true">
        <svg viewBox="0 0 112 119"><use href="#mark" /></svg>
      </div>

      <div className="body">
        {/* Live MCP Task Steps */}
        {Array.isArray(message.toolSteps) && message.toolSteps.length > 0 && (
          <TaskExecutionSteps steps={message.toolSteps} />
        )}

        {/* Thinking Indicator */}
        {message.isThinking && !message.content && (
          <div className="think" role="status" aria-label="Thinking">
            <i></i>
            <i></i>
            <i></i>
          </div>
        )}

        {/* Content with rich markdown */}
        {message.content && (
          <MarkdownRenderer content={message.content} />
        )}

        {/* Web Search Sources */}
        {Array.isArray(message.sources) && message.sources.length > 0 && (() => {
          const safeSources = message.sources
            .map((src) => {
              const safeUrl = sanitizeLinkUrl(src?.url || '');
              if (!safeUrl) return null;
              let domain = '';
              try {
                domain = new URL(safeUrl).hostname.replace(/^www\./, '');
              } catch {
                domain = '';
              }
              return {
                url: safeUrl,
                title: typeof src?.title === 'string' && src.title.trim() ? src.title.trim() : (domain || safeUrl),
                domain
              };
            })
            .filter(Boolean);
          if (safeSources.length === 0) return null;
          return (
            <div className="msg-sources" aria-label="Web search sources">
              <span className="msg-sources-label">Sources</span>
              <div className="msg-sources-list">
                {safeSources.map((src, idx) => (
                  <a
                    key={`${src.url}-${idx}`}
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="msg-source-chip"
                    title={`${src.title} (${src.url})`}
                  >
                    <span className="msg-source-domain">{src.domain || 'web'}</span>
                    <span className="msg-source-title">{src.title}</span>
                  </a>
                ))}
              </div>
            </div>
          );
        })()}

        {/* Inline Permission Approval Card */}
        {message.actionRequest && (
          <ActionApprovalCard
            actionRequest={message.actionRequest}
            conversationId={conversationId}
            messageId={message.id}
            onActionDecision={onActionDecision}
            onToast={onToast}
          />
        )}

        {/* Streaming Blink Cursor */}
        {message.isStreaming && <span className="cur" aria-hidden="true" />}

        {/* Error message */}
        {message.error && (
          <div className="msg-error" role="alert">
            {message.error}
          </div>
        )}

        {/* Action buttons (Copy, Read aloud) */}
        {!message.isStreaming && message.content && (
          <div className="acts">
            <button type="button" onClick={handleCopy} aria-label="Copy response">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="9" width="11" height="11" rx="2.5" />
                <path d="M5 15V6a2 2 0 0 1 2-2h8" />
              </svg>
              {copied ? 'Copied' : 'Copy'}
            </button>

            <button type="button" onClick={handleSpeak} aria-label="Read reply aloud">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M11 5 6 9H3v6h3l5 4V5z" />
                <path d="M15.5 8.5a5 5 0 0 1 0 7" />
              </svg>
              Read aloud
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
