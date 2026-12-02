import React from 'react';
import './TaskExecutionSteps.css';

export default function TaskExecutionSteps({ steps = [] }) {
  if (!Array.isArray(steps) || steps.length === 0) return null;

  return (
    <div className="task-steps-list" role="region" aria-label="Task execution steps">
      {steps.map((step, idx) => {
        const status = step.status || 'completed';
        const isPlanner = step.toolName === 'planner';
        const subSteps = Array.isArray(step.subSteps) ? step.subSteps : [];
        return (
          <div
            key={step.stepId || `${step.toolName}-${idx}`}
            className={`task-step-pill ${status} ${isPlanner ? 'is-reasoning' : ''} ${step.isSubStep ? 'is-substep' : ''}`}
          >
            <div className="task-step-row">
              <span className="task-step-indicator" aria-hidden="true">
                {status === 'running' && <span className="task-step-spinner" />}
                {status === 'completed' && (isPlanner ? '◈' : '✓')}
                {status === 'awaiting_approval' && '⏳'}
                {(status === 'error' || status === 'denied') && '✕'}
              </span>
              <span className="task-step-title">{step.title || step.toolName}</span>
              {step.message && <span className="task-step-msg">{step.message}</span>}
              {typeof step.durationMs === 'number' && status === 'completed' && (
                <span className="task-step-time font-mono">{step.durationMs}ms</span>
              )}
            </div>
            {subSteps.length > 0 && (
              <ul className="task-substeps-list">
                {subSteps.map((sub, subIdx) => (
                  <li
                    key={sub.stepId || `${idx}-sub-${subIdx}`}
                    className={`task-substep-item ${sub.status || 'completed'}`}
                  >
                    <span className="task-substep-dot" aria-hidden="true">
                      {sub.status === 'error' ? '✕' : '•'}
                    </span>
                    <span className="task-substep-msg">{sub.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
