import React, { useState, useEffect } from 'react';
import './ActionApprovalCard.css';

export default function ActionApprovalCard({
  actionRequest,
  conversationId,
  messageId,
  onActionDecision,
  onToast
}) {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!actionRequest || actionRequest.status !== 'pending' || !actionRequest.expiresAt) {
      return undefined;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [actionRequest]);

  if (!actionRequest) return null;

  const isExpired =
    actionRequest.status === 'expired' ||
    (actionRequest.status === 'pending' && actionRequest.expiresAt && now >= actionRequest.expiresAt);

  const effectiveStatus = isExpired && actionRequest.status === 'pending' ? 'expired' : actionRequest.status;
  const isPending = effectiveStatus === 'pending';
  const isExecuting = effectiveStatus === 'executing';
  const isTier3 = actionRequest.tier >= 3;

  const remainingSec = actionRequest.expiresAt
    ? Math.max(0, Math.ceil((actionRequest.expiresAt - now) / 1000))
    : null;

  const handleDecision = async (decision, scope = 'once') => {
    if (!onActionDecision || !isPending) return;
    try {
      const res = await onActionDecision(
        conversationId,
        messageId,
        actionRequest.actionId,
        decision,
        scope
      );
      if (res?.message && onToast) {
        onToast(decision === 'approve' ? 'Action executed.' : 'Action cancelled.');
      }
    } catch (err) {
      onToast && onToast(err.message || 'Action failed.');
    }
  };

  return (
    <div
      className={`action-approval-card ${effectiveStatus} ${isTier3 ? 'tier3' : 'tier2'}`}
      role="region"
      aria-label={`Action confirmation: ${actionRequest.title || actionRequest.toolName}`}
    >
      <div className="aac-header">
        <span className={`aac-tier-badge font-mono ${isTier3 ? 'danger' : 'violet'}`}>
          <i></i>
          {actionRequest.tierLabel || (isTier3 ? 'Tier 3 · Strict Confirmation' : 'Tier 2 · Approval Required')}
        </span>

        <span className="aac-meta-right font-mono">
          {actionRequest.provider && actionRequest.provider !== 'local'
            ? actionRequest.provider.replace('_', ' ')
            : actionRequest.category || 'local'}
          {isPending && remainingSec !== null ? ` · ${remainingSec}s` : ''}
        </span>
      </div>

      <div className="aac-title">{actionRequest.summary || actionRequest.title}</div>

      {Array.isArray(actionRequest.details) && actionRequest.details.length > 0 && (
        <div className="aac-details">
          {actionRequest.details.map((item, idx) => (
            <div key={idx} className="aac-detail-row">
              <span className="aac-detail-label font-mono">{item.label}</span>
              <code className="aac-detail-value font-mono">{item.value}</code>
            </div>
          ))}
        </div>
      )}

      {actionRequest.warning && isPending && (
        <div className="aac-warning" role="alert">
          <span>⚠️</span>
          <span>{actionRequest.warning}</span>
        </div>
      )}

      {isPending && (
        <div className="aac-actions">
          <button
            type="button"
            className={`aac-btn primary ${isTier3 ? 'danger-btn' : ''}`}
            onClick={() => handleDecision('approve', 'once')}
          >
            {isTier3 ? 'Confirm & Execute' : 'Allow once'}
          </button>

          {!isTier3 && (
            <button
              type="button"
              className="aac-btn secondary"
              title={`Allow ${actionRequest.category || 'this'} actions for this session`}
              onClick={() => handleDecision('approve', 'session')}
            >
              Allow for session
            </button>
          )}

          <button
            type="button"
            className="aac-btn ghost"
            onClick={() => handleDecision('deny', 'once')}
          >
            Deny
          </button>
        </div>
      )}

      {isExecuting && (
        <div className="aac-status-line font-mono executing">
          <span className="aac-spinner" />
          <span>Executing action securely...</span>
        </div>
      )}

      {effectiveStatus === 'executed' && (
        <div className="aac-status-line font-mono executed">
          <span>✓ Executed</span>
          {actionRequest.resultMessage && <span className="aac-res-msg">{actionRequest.resultMessage}</span>}
        </div>
      )}

      {effectiveStatus === 'denied' && (
        <div className="aac-status-line font-mono denied">
          <span>✕ Cancelled by user — nothing was changed.</span>
        </div>
      )}

      {effectiveStatus === 'expired' && (
        <div className="aac-status-line font-mono expired">
          <span>⏱ Approval expired — send your request again if still needed.</span>
        </div>
      )}

      {effectiveStatus === 'failed' && (
        <div className="aac-status-line font-mono failed" role="alert">
          <span>✕ Failed: {actionRequest.error || actionRequest.resultMessage || 'Execution failed'}</span>
        </div>
      )}
    </div>
  );
}
