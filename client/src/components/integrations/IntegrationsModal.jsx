import React, { useState, useEffect, useCallback } from 'react';
import {
  getIntegrations,
  getGoogleConnectUrl,
  exchangeGoogleCode,
  connectIntegration,
  disconnectIntegration,
  getActionCapabilities
} from '../../services/api';
import './IntegrationsModal.css';

function ensureGisOAuthReady() {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.google?.accounts?.oauth2?.initCodeClient) return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.getElementById('google-identity-services-sdk');
    if (existing) {
      let checks = 0;
      const timer = setInterval(() => {
        checks += 1;
        if (window.google?.accounts?.oauth2?.initCodeClient) {
          clearInterval(timer);
          resolve(true);
        } else if (checks >= 25) {
          clearInterval(timer);
          resolve(false);
        }
      }, 120);
      return;
    }

    const script = document.createElement('script');
    script.id = 'google-identity-services-sdk';
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(Boolean(window.google?.accounts?.oauth2?.initCodeClient));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

export default function IntegrationsModal({ isOpen, onClose, onToast }) {
  const [loading, setLoading] = useState(false);
  const [integrations, setIntegrations] = useState({});
  const [googleOAuthConfigured, setGoogleOAuthConfigured] = useState(false);
  const [googleClientId, setGoogleClientId] = useState(null);
  const [googleWorkspaceScopes, setGoogleWorkspaceScopes] = useState([]);
  const [capabilities, setCapabilities] = useState(null);
  const [busyProvider, setBusyProvider] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  // Input states
  const [notionToken, setNotionToken] = useState('');
  const [githubUsername, setGithubUsername] = useState('');
  const [githubToken, setGithubToken] = useState('');
  const [leetcodeUsername, setLeetcodeUsername] = useState('');

  const loadState = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [intRes, capRes] = await Promise.all([
        getIntegrations(),
        getActionCapabilities().catch(() => null)
      ]);
      setIntegrations(intRes.integrations || {});
      setGoogleOAuthConfigured(Boolean(intRes.googleOAuthConfigured));
      setGoogleClientId(intRes.googleClientId || null);
      setGoogleWorkspaceScopes(Array.isArray(intRes.googleWorkspaceScopes) ? intRes.googleWorkspaceScopes : []);
      if (capRes) setCapabilities(capRes);
    } catch (err) {
      setErrorMsg(err.message || 'Failed to load integration settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      loadState();
    }
  }, [isOpen, loadState]);

  // Listen for popup Google OAuth completion
  useEffect(() => {
    if (!isOpen) return;
    const handleMessage = (event) => {
      if (event?.data?.type === 'RUAN_GOOGLE_WORKSPACE_AUTH') {
        setBusyProvider(null);
        if (event.data.success) {
          onToast && onToast('Google Workspace (Gmail, Calendar & Tasks) connected.');
          loadState();
        } else {
          setErrorMsg(event.data.message || 'Google Workspace connection failed.');
        }
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [isOpen, loadState, onToast]);

  if (!isOpen) return null;

  const handleGoogleConnect = async () => {
    setBusyProvider('google_workspace');
    setErrorMsg(null);
    try {
      // Primary: Google Identity Services popup code client (uses Authorized JavaScript origin,
      // eliminating Error 400 redirect_uri_mismatch on localhost dev environments)
      const gisReady = googleClientId ? await ensureGisOAuthReady() : false;
      if (gisReady && window.google?.accounts?.oauth2?.initCodeClient && googleWorkspaceScopes.length > 0) {
        const codeClient = window.google.accounts.oauth2.initCodeClient({
          client_id: googleClientId,
          scope: googleWorkspaceScopes.join(' '),
          ux_mode: 'popup',
          include_granted_scopes: true,
          callback: async (tokenResp) => {
            if (tokenResp?.error || !tokenResp?.code) {
              setBusyProvider(null);
              if (tokenResp?.error !== 'access_denied') {
                setErrorMsg(
                  tokenResp?.error_description || tokenResp?.error || 'Google authorization was cancelled.'
                );
              }
              return;
            }
            try {
              const res = await exchangeGoogleCode(tokenResp.code);
              if (res.integrations) setIntegrations(res.integrations);
              onToast && onToast('Google Workspace (Gmail, Calendar & Tasks) connected.');
            } catch (err) {
              setErrorMsg(err.message || 'Failed to exchange Google authorization code.');
            } finally {
              setBusyProvider(null);
            }
          },
          error_callback: (err) => {
            setBusyProvider(null);
            if (err?.type === 'popup_failed_to_open') {
              setErrorMsg('Popup was blocked by your browser. Please allow popups for localhost.');
            } else if (err?.type !== 'popup_closed') {
              setErrorMsg(err?.message || 'Google authorization popup could not complete.');
            }
          }
        });
        codeClient.requestCode();
        return;
      }

      // Fallback: Classic server OAuth2 redirect flow
      const { authUrl } = await getGoogleConnectUrl();
      const width = 520;
      const height = 640;
      const left = window.screenX + Math.max(0, (window.outerWidth - width) / 2);
      const top = window.screenY + Math.max(0, (window.outerHeight - height) / 2);
      const popup = window.open(
        authUrl,
        'ruan_google_workspace_oauth',
        `width=${width},height=${height},left=${left},top=${top},popup=yes`
      );
      if (!popup) {
        setBusyProvider(null);
        setErrorMsg('Popup was blocked by your browser. Please allow popups for localhost.');
      }
    } catch (err) {
      setBusyProvider(null);
      setErrorMsg(err.message);
    }
  };

  const handleConnect = async (provider, payload, clearInputs) => {
    setBusyProvider(provider);
    setErrorMsg(null);
    try {
      const res = await connectIntegration(provider, payload);
      if (res.integrations) setIntegrations(res.integrations);
      clearInputs && clearInputs();
      onToast && onToast(`Connected ${provider}.`);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusyProvider(null);
    }
  };

  const handleDisconnect = async (provider) => {
    setBusyProvider(provider);
    setErrorMsg(null);
    try {
      const res = await disconnectIntegration(provider);
      if (res.integrations) setIntegrations(res.integrations);
      onToast && onToast(`Disconnected ${provider}.`);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusyProvider(null);
    }
  };

  const gw = integrations.google_workspace || {};
  const hasGmailScope = Boolean(
    gw.connected && Array.isArray(gw.scopes) && gw.scopes.some(s => s.includes('gmail'))
  );
  const notion = integrations.notion || {};
  const github = integrations.github || {};
  const leetcode = integrations.leetcode || {};

  return (
    <div
      className="int-modal-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="int-modal-title"
    >
      <div className="int-modal-box" onClick={(e) => e.stopPropagation()}>
        <header className="int-modal-header">
          <div>
            <span className="int-badge font-mono">MCP INTEGRATIONS &amp; LOCAL TOOLS</span>
            <h3 id="int-modal-title" className="int-title">Connected Services</h3>
          </div>
          <button
            type="button"
            className="int-close-btn"
            onClick={onClose}
            aria-label="Close connections modal"
          >
            ✕
          </button>
        </header>

        <div className="int-modal-body">
          <p className="int-subtitle">
            Credentials are stored AES-256-GCM encrypted in your local SQLite vault and are never sent to the LLM prompt.
          </p>

          {errorMsg && (
            <div className="int-error-banner" role="alert">
              <span>⚠</span>
              <span>{errorMsg}</span>
            </div>
          )}

          {loading && !capabilities ? (
            <div className="int-loading font-mono">Loading connections...</div>
          ) : (
            <div className="int-grid">
              {/* Google Workspace (Gmail, Calendar & Tasks) */}
              <div className={`int-card ${gw.connected ? 'connected' : ''}`}>
                <div className="int-card-head">
                  <div>
                    <h4>Google Workspace</h4>
                    <span className="int-meta font-mono">
                      {gw.connected ? `Connected · ${gw.accountLabel}` : 'Not connected'}
                    </span>
                  </div>
                  <span className={`int-pill font-mono ${gw.connected ? 'on' : ''}`}>
                    {gw.connected ? '● ACTIVE' : '○ OFF'}
                  </span>
                </div>
                <p className="int-desc">
                  Read and send Gmail emails, check upcoming Calendar schedules, create events, and manage Google Tasks.
                </p>
                <div className="int-actions">
                  {gw.connected ? (
                    <>
                      {!hasGmailScope && googleOAuthConfigured && (
                        <button
                          type="button"
                          className="int-btn primary"
                          disabled={busyProvider === 'google_workspace'}
                          onClick={handleGoogleConnect}
                        >
                          {busyProvider === 'google_workspace' ? 'Waiting for Google...' : 'Grant Gmail Access'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="int-btn danger"
                        disabled={busyProvider === 'google_workspace'}
                        onClick={() => handleDisconnect('google_workspace')}
                      >
                        Disconnect
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="int-btn primary"
                      disabled={!googleOAuthConfigured || busyProvider === 'google_workspace'}
                      onClick={handleGoogleConnect}
                    >
                      {busyProvider === 'google_workspace' ? 'Waiting for Google...' : 'Connect Google Workspace'}
                    </button>
                  )}
                </div>
                {gw.connected && !hasGmailScope && (
                  <span className="int-hint font-mono">
                    Calendar &amp; Tasks active. Click Grant Gmail Access to enable Gmail tools.
                  </span>
                )}
                {!googleOAuthConfigured && !gw.connected && (
                  <span className="int-hint font-mono">
                    Requires GOOGLE_CLIENT_ID &amp; GOOGLE_CLIENT_SECRET in server/.env.
                  </span>
                )}
              </div>

              {/* Notion */}
              <div className={`int-card ${notion.connected ? 'connected' : ''}`}>
                <div className="int-card-head">
                  <div>
                    <h4>Notion Notes</h4>
                    <span className="int-meta font-mono">
                      {notion.connected ? `Connected · ${notion.accountLabel}` : 'Not connected'}
                    </span>
                  </div>
                  <span className={`int-pill font-mono ${notion.connected ? 'on' : ''}`}>
                    {notion.connected ? '● ACTIVE' : '○ OFF'}
                  </span>
                </div>
                <p className="int-desc">
                  Search pages &amp; databases, read notes, create new pages, and append blocks to shared pages.
                </p>
                {notion.connected ? (
                  <div className="int-actions">
                    {notion.source === 'user_vault' ? (
                      <button
                        type="button"
                        className="int-btn danger"
                        disabled={busyProvider === 'notion'}
                        onClick={() => handleDisconnect('notion')}
                      >
                        Disconnect
                      </button>
                    ) : (
                      <span className="int-hint font-mono">Configured via server/.env</span>
                    )}
                  </div>
                ) : (
                  <form
                    className="int-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleConnect('notion', { token: notionToken }, () => setNotionToken(''));
                    }}
                  >
                    <input
                      type="password"
                      className="int-input"
                      placeholder="Notion Internal Integration Token (ntn_... / secret_...)"
                      value={notionToken}
                      onChange={(e) => setNotionToken(e.target.value)}
                      required
                    />
                    <button
                      type="submit"
                      className="int-btn primary"
                      disabled={busyProvider === 'notion' || !notionToken.trim()}
                    >
                      {busyProvider === 'notion' ? 'Verifying...' : 'Save Token'}
                    </button>
                  </form>
                )}
              </div>

              {/* GitHub */}
              <div className={`int-card ${github.connected ? 'connected' : ''}`}>
                <div className="int-card-head">
                  <div>
                    <h4>GitHub Profile</h4>
                    <span className="int-meta font-mono">
                      {github.connected ? `Connected · ${github.accountLabel}` : 'Not connected'}
                    </span>
                  </div>
                  <span className={`int-pill font-mono ${github.connected ? 'on' : ''}`}>
                    {github.connected ? '● ACTIVE' : '○ OFF'}
                  </span>
                </div>
                <p className="int-desc">
                  Query repositories, recent commits/activity, open issues &amp; PRs, or create issues (with PAT).
                </p>
                {github.connected ? (
                  <div className="int-actions">
                    {github.source === 'user_vault' ? (
                      <button
                        type="button"
                        className="int-btn danger"
                        disabled={busyProvider === 'github'}
                        onClick={() => handleDisconnect('github')}
                      >
                        Disconnect
                      </button>
                    ) : (
                      <span className="int-hint font-mono">Configured via server/.env</span>
                    )}
                  </div>
                ) : (
                  <form
                    className="int-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleConnect(
                        'github',
                        { username: githubUsername, token: githubToken },
                        () => {
                          setGithubUsername('');
                          setGithubToken('');
                        }
                      );
                    }}
                  >
                    <input
                      type="text"
                      className="int-input"
                      placeholder="GitHub username (e.g. ruhaannarang)"
                      value={githubUsername}
                      onChange={(e) => setGithubUsername(e.target.value)}
                    />
                    <input
                      type="password"
                      className="int-input"
                      placeholder="Optional Personal Access Token (for private repos/issues)"
                      value={githubToken}
                      onChange={(e) => setGithubToken(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="int-btn primary"
                      disabled={busyProvider === 'github' || (!githubUsername.trim() && !githubToken.trim())}
                    >
                      {busyProvider === 'github' ? 'Verifying...' : 'Connect GitHub'}
                    </button>
                  </form>
                )}
              </div>

              {/* LeetCode */}
              <div className={`int-card ${leetcode.connected ? 'connected' : ''}`}>
                <div className="int-card-head">
                  <div>
                    <h4>LeetCode Profile</h4>
                    <span className="int-meta font-mono">
                      {leetcode.connected ? `Connected · ${leetcode.accountLabel}` : 'Not connected'}
                    </span>
                  </div>
                  <span className={`int-pill font-mono ${leetcode.connected ? 'on' : ''}`}>
                    {leetcode.connected ? '● ACTIVE' : '○ OFF'}
                  </span>
                </div>
                <p className="int-desc">
                  Check Easy/Medium/Hard solved stats, topic breakdowns, recent submissions, and the Daily Challenge.
                </p>
                {leetcode.connected ? (
                  <div className="int-actions">
                    {leetcode.source === 'user_vault' ? (
                      <button
                        type="button"
                        className="int-btn danger"
                        disabled={busyProvider === 'leetcode'}
                        onClick={() => handleDisconnect('leetcode')}
                      >
                        Disconnect
                      </button>
                    ) : (
                      <span className="int-hint font-mono">Configured via server/.env</span>
                    )}
                  </div>
                ) : (
                  <form
                    className="int-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleConnect('leetcode', { username: leetcodeUsername }, () => setLeetcodeUsername(''));
                    }}
                  >
                    <input
                      type="text"
                      className="int-input"
                      placeholder="LeetCode username"
                      value={leetcodeUsername}
                      onChange={(e) => setLeetcodeUsername(e.target.value)}
                      required
                    />
                    <button
                      type="submit"
                      className="int-btn primary"
                      disabled={busyProvider === 'leetcode' || !leetcodeUsername.trim()}
                    >
                      {busyProvider === 'leetcode' ? 'Verifying...' : 'Connect LeetCode'}
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}

          {/* Local Windows Tools Info */}
          {capabilities && (
            <div className="int-local-box">
              <div className="int-local-head font-mono">
                <span>LOCAL WINDOWS MCP SERVER · {capabilities.toolCount} TOOLS REGISTERED</span>
              </div>
              <div className="int-folders-list">
                {Object.entries(capabilities.allowedFolders?.aliases || {}).map(([alias, dirPath]) => (
                  <div key={alias} className="int-folder-chip">
                    <b className="font-mono">{alias}</b>
                    <span>{dirPath}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
