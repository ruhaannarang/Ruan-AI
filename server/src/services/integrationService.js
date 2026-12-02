import crypto from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { config } from '../config/index.js';
import { getDatabase } from '../db/database.js';
import { encryptSecretJson, decryptSecretJson } from '../utils/cryptoUtil.js';

export const INTEGRATION_PROVIDERS = {
  GOOGLE_WORKSPACE: 'google_workspace',
  NOTION: 'notion',
  GITHUB: 'github',
  LEETCODE: 'leetcode'
};

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/userinfo.email'
];

// Ephemeral in-memory CSRF state store for OAuth2 authorization redirects
const pendingOAuthStates = new Map();

class IntegrationService {
  _getGoogleWorkspaceOAuthClient(redirectUri = null) {
    if (!config.auth.googleClientId || !config.auth.googleClientSecret) {
      const err = new Error(
        'Google OAuth credentials (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) must be configured in server/.env to connect Gmail, Google Calendar, and Google Tasks.'
      );
      err.code = 'GOOGLE_OAUTH_NOT_CONFIGURED';
      err.statusCode = 503;
      throw err;
    }

    return new OAuth2Client(
      config.auth.googleClientId,
      config.auth.googleClientSecret,
      redirectUri || config.integrations.googleWorkspaceCallbackUrl
    );
  }

  /**
   * Generates a Google OAuth2 authorization URL with incremental Calendar + Tasks scopes.
   */
  createGoogleConnectUrl(userId, loginHint = '') {
    const client = this._getGoogleWorkspaceOAuthClient();
    const state = crypto.randomBytes(24).toString('hex');

    // Clean stale states older than 10 minutes
    const now = Date.now();
    for (const [key, val] of pendingOAuthStates.entries()) {
      if (now - val.createdAt > 10 * 60 * 1000) {
        pendingOAuthStates.delete(key);
      }
    }

    pendingOAuthStates.set(state, { userId, createdAt: now });

    const authUrl = client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: true,
      scope: GOOGLE_WORKSPACE_SCOPES,
      state,
      login_hint: loginHint || undefined
    });

    return { authUrl, state };
  }

  /**
   * Completes the Google OAuth2 callback, verifies state, exchanges code for tokens,
   * and stores encrypted credentials in SQLite.
   */
  async completeGoogleCallback({ code, state }) {
    const stateRecord = pendingOAuthStates.get(state);
    if (!stateRecord) {
      const err = new Error('Invalid or expired Google OAuth state token. Please try connecting again.');
      err.code = 'INVALID_OAUTH_STATE';
      err.statusCode = 400;
      throw err;
    }
    pendingOAuthStates.delete(state);

    if (Date.now() - stateRecord.createdAt > 10 * 60 * 1000) {
      const err = new Error('Google OAuth authorization window expired. Please try again.');
      err.code = 'OAUTH_STATE_EXPIRED';
      err.statusCode = 400;
      throw err;
    }

    const tokens = await this._exchangeTokenWithGoogle({
      code,
      redirectUri: config.integrations.googleWorkspaceCallbackUrl
    });
    return await this._persistGoogleTokens(stateRecord.userId, tokens);
  }

  /**
   * Exchanges a Google Identity Services popup authorization code (`postmessage` flow)
   * without requiring a separate server callback URL in Google Cloud Console.
   */
  async exchangeGoogleAuthCode({ userId, code, redirectUri = 'postmessage' }) {
    if (!code || typeof code !== 'string') {
      const err = new Error('Authorization code is required.');
      err.code = 'MISSING_AUTH_CODE';
      err.statusCode = 400;
      throw err;
    }

    const tokens = await this._exchangeTokenWithGoogle({
      code: code.trim(),
      redirectUri
    });
    return await this._persistGoogleTokens(userId, tokens);
  }

  async _exchangeTokenWithGoogle({ code, redirectUri }) {
    if (!config.auth.googleClientId || !config.auth.googleClientSecret) {
      const err = new Error(
        'Google OAuth credentials (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) must be configured in server/.env.'
      );
      err.code = 'GOOGLE_OAUTH_NOT_CONFIGURED';
      err.statusCode = 503;
      throw err;
    }

    const params = new URLSearchParams({
      code,
      client_id: config.auth.googleClientId.trim(),
      client_secret: config.auth.googleClientSecret.trim(),
      redirect_uri: redirectUri,
      grant_type: 'authorization_code'
    });

    let tokenRes;
    try {
      tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString()
      });
    } catch (netErr) {
      const err = new Error(`Could not reach Google OAuth token server: ${netErr.message}`);
      err.code = 'GOOGLE_TOKEN_NETWORK_ERROR';
      err.statusCode = 502;
      throw err;
    }

    const data = await tokenRes.json().catch(() => null);
    if (!tokenRes.ok || !data) {
      const desc = data?.error_description || data?.error || `HTTP ${tokenRes.status}`;
      console.error('[IntegrationService] Google OAuth token exchange failed:', {
        status: tokenRes.status,
        redirectUri,
        googleError: data?.error || null,
        errorDescription: data?.error_description || null
      });
      const err = new Error(`Google OAuth error: ${desc}`);
      err.code = data?.error ? `GOOGLE_${String(data.error).toUpperCase()}` : 'GOOGLE_TOKEN_EXCHANGE_FAILED';
      err.statusCode = tokenRes.status >= 500 ? 502 : 400;
      throw err;
    }

    return {
      access_token: data.access_token || '',
      refresh_token: data.refresh_token || null,
      scope: data.scope || '',
      expiry_date: data.expires_in ? Date.now() + Number(data.expires_in) * 1000 : Date.now() + 3500 * 1000
    };
  }

  async _refreshAccessTokenWithGoogle(refreshToken) {
    if (!config.auth.googleClientId || !config.auth.googleClientSecret) {
      throw new Error('Google OAuth credentials are not configured.');
    }
    const params = new URLSearchParams({
      refresh_token: refreshToken,
      client_id: config.auth.googleClientId.trim(),
      client_secret: config.auth.googleClientSecret.trim(),
      grant_type: 'refresh_token'
    });
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString()
    });
    const data = await tokenRes.json().catch(() => null);
    if (!tokenRes.ok || !data?.access_token) {
      const desc = data?.error_description || data?.error || `HTTP ${tokenRes.status}`;
      const err = new Error(`Google token refresh failed (${desc}). Please reconnect Google Workspace.`);
      err.code = 'GOOGLE_TOKEN_REFRESH_FAILED';
      err.statusCode = 401;
      throw err;
    }
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || refreshToken,
      expiryDate: data.expires_in ? Date.now() + Number(data.expires_in) * 1000 : Date.now() + 3500 * 1000
    };
  }

  async _persistGoogleTokens(userId, tokens) {
    // Fetch existing record to preserve refresh_token if Google omitted it on re-consent
    const existing = this.getRawIntegrationRecord(userId, INTEGRATION_PROVIDERS.GOOGLE_WORKSPACE);
    let prevRefreshToken = null;
    if (existing) {
      try {
        const prevCreds = decryptSecretJson(existing.encrypted_credentials);
        prevRefreshToken = prevCreds?.refreshToken || null;
      } catch {}
    }

    const refreshToken = tokens.refresh_token || prevRefreshToken;
    const accessToken = tokens.access_token || '';
    const expiresAt = tokens.expiry_date || (Date.now() + 3500 * 1000);

    if (!accessToken && !refreshToken) {
      throw new Error('Google OAuth did not return usable access or refresh tokens.');
    }

    // Fetch connected Google account email for display
    let accountEmail = 'Google Workspace Account';
    try {
      const infoRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (infoRes.ok) {
        const info = await infoRes.json();
        if (info?.email) accountEmail = info.email;
      }
    } catch {}

    const scopes = tokens.scope ? tokens.scope.split(' ').filter(Boolean) : GOOGLE_WORKSPACE_SCOPES;

    this.saveIntegration(userId, {
      provider: INTEGRATION_PROVIDERS.GOOGLE_WORKSPACE,
      accountLabel: accountEmail,
      scopes,
      credentials: {
        accessToken,
        refreshToken,
        expiryDate: expiresAt
      },
      metadata: {
        hasRefreshToken: Boolean(refreshToken),
        calendarEnabled: scopes.some(s => s.includes('calendar')),
        tasksEnabled: scopes.some(s => s.includes('tasks')),
        gmailEnabled: scopes.some(s => s.includes('gmail'))
      },
      expiresAt
    });

    return {
      userId,
      accountLabel: accountEmail,
      scopes
    };
  }

  /**
   * Validates and stores a Notion Internal Integration Token.
   */
  async connectNotion(userId, { token }) {
    if (!token || typeof token !== 'string' || !token.trim()) {
      const err = new Error('A Notion integration token is required.');
      err.code = 'INVALID_NOTION_TOKEN';
      err.statusCode = 400;
      throw err;
    }

    const cleanToken = token.trim();
    const res = await fetch('https://api.notion.com/v1/users/me', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Notion-Version': '2022-06-28'
      }
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      const err = new Error(errBody?.message || `Notion rejected the token (HTTP ${res.status}).`);
      err.code = 'NOTION_AUTH_FAILED';
      err.statusCode = 400;
      throw err;
    }

    const botInfo = await res.json();
    const workspaceName = botInfo?.bot?.workspace_name || botInfo?.name || 'Notion Workspace';

    this.saveIntegration(userId, {
      provider: INTEGRATION_PROVIDERS.NOTION,
      accountLabel: workspaceName,
      scopes: ['pages:read', 'pages:write', 'databases:read'],
      credentials: { token: cleanToken },
      metadata: {
        botId: botInfo?.id || null,
        botName: botInfo?.name || null,
        workspaceName
      }
    });

    return { provider: INTEGRATION_PROVIDERS.NOTION, accountLabel: workspaceName };
  }

  /**
   * Validates and stores GitHub credentials (Personal Access Token and/or public username).
   */
  async connectGitHub(userId, { token, username }) {
    const cleanToken = typeof token === 'string' ? token.trim() : '';
    const cleanUsername = typeof username === 'string' ? username.trim().replace(/^@/, '') : '';

    if (!cleanToken && !cleanUsername) {
      const err = new Error('Provide either a GitHub Personal Access Token or a GitHub username.');
      err.code = 'GITHUB_INPUT_REQUIRED';
      err.statusCode = 400;
      throw err;
    }

    let resolvedLogin = cleanUsername;
    let profileData = null;

    if (cleanToken) {
      const res = await fetch('https://api.github.com/user', {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${cleanToken}`,
          'User-Agent': 'Ruan-AI-MCP'
        }
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const err = new Error(body?.message || `GitHub rejected the token (HTTP ${res.status}).`);
        err.code = 'GITHUB_AUTH_FAILED';
        err.statusCode = 400;
        throw err;
      }
      profileData = await res.json();
      resolvedLogin = profileData.login;
    } else {
      const res = await fetch(`https://api.github.com/users/${encodeURIComponent(cleanUsername)}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Ruan-AI-MCP'
        }
      });
      if (!res.ok) {
        const err = new Error(`GitHub user '${cleanUsername}' could not be found (HTTP ${res.status}).`);
        err.code = 'GITHUB_USER_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }
      profileData = await res.json();
      resolvedLogin = profileData.login;
    }

    this.saveIntegration(userId, {
      provider: INTEGRATION_PROVIDERS.GITHUB,
      accountLabel: `@${resolvedLogin}`,
      scopes: cleanToken ? ['repo:read', 'issues:write'] : ['public:read'],
      credentials: {
        token: cleanToken || null,
        username: resolvedLogin
      },
      metadata: {
        username: resolvedLogin,
        hasToken: Boolean(cleanToken),
        publicRepos: profileData?.public_repos ?? null
      }
    });

    return { provider: INTEGRATION_PROVIDERS.GITHUB, accountLabel: `@${resolvedLogin}` };
  }

  /**
   * Validates and stores a user's LeetCode username.
   */
  async connectLeetCode(userId, { username }) {
    const cleanUsername = typeof username === 'string' ? username.trim().replace(/^@/, '') : '';
    if (!cleanUsername) {
      const err = new Error('A LeetCode username is required.');
      err.code = 'LEETCODE_USERNAME_REQUIRED';
      err.statusCode = 400;
      throw err;
    }

    const query = `
      query getUserProfile($username: String!) {
        matchedUser(username: $username) {
          username
          profile { ranking realName }
        }
      }
    `;

    const res = await fetch('https://leetcode.com/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Referer: 'https://leetcode.com'
      },
      body: JSON.stringify({ query, variables: { username: cleanUsername } })
    });

    if (!res.ok) {
      const err = new Error(`LeetCode profile verification returned HTTP ${res.status}.`);
      err.code = 'LEETCODE_VERIFY_FAILED';
      err.statusCode = 502;
      throw err;
    }

    const json = await res.json();
    const matched = json?.data?.matchedUser;
    if (!matched) {
      const err = new Error(`LeetCode user '${cleanUsername}' was not found.`);
      err.code = 'LEETCODE_USER_NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }

    this.saveIntegration(userId, {
      provider: INTEGRATION_PROVIDERS.LEETCODE,
      accountLabel: matched.username,
      scopes: ['profile:read', 'submissions:read'],
      credentials: { username: matched.username },
      metadata: {
        ranking: matched.profile?.ranking || null,
        realName: matched.profile?.realName || null
      }
    });

    return { provider: INTEGRATION_PROVIDERS.LEETCODE, accountLabel: matched.username };
  }

  /**
   * Persists encrypted credentials for a user and provider in SQLite.
   */
  saveIntegration(userId, { provider, accountLabel, scopes = [], credentials, metadata = {}, expiresAt = null }) {
    const db = getDatabase();
    const now = Date.now();
    const encrypted = encryptSecretJson(credentials);
    const scopesJson = JSON.stringify(scopes);
    const metaJson = JSON.stringify(metadata);

    const existing = db
      .prepare('SELECT id FROM user_integrations WHERE user_id = ? AND provider = ?')
      .get(userId, provider);

    if (existing) {
      db.prepare(`
        UPDATE user_integrations
        SET status = 'connected',
            account_label = ?,
            scopes_json = ?,
            encrypted_credentials = ?,
            metadata_json = ?,
            expires_at = ?,
            updated_at = ?
        WHERE id = ?
      `).run(accountLabel, scopesJson, encrypted, metaJson, expiresAt, now, existing.id);
      return existing.id;
    }

    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO user_integrations (
        id, user_id, provider, status, account_label, scopes_json,
        encrypted_credentials, metadata_json, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'connected', ?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, provider, accountLabel, scopesJson, encrypted, metaJson, expiresAt, now, now);

    return id;
  }

  getRawIntegrationRecord(userId, provider) {
    const db = getDatabase();
    return db
      .prepare('SELECT * FROM user_integrations WHERE user_id = ? AND provider = ?')
      .get(userId, provider);
  }

  /**
   * Returns decrypted credentials for server-side MCP execution,
   * automatically refreshing Google OAuth access tokens when near expiry.
   */
  async getCredentialsForExecution(userId, provider) {
    const record = userId ? this.getRawIntegrationRecord(userId, provider) : null;

    if (record && record.status === 'connected') {
      const creds = decryptSecretJson(record.encrypted_credentials);

      if (provider === INTEGRATION_PROVIDERS.GOOGLE_WORKSPACE) {
        const now = Date.now();
        const needsRefresh = !creds.accessToken || (creds.expiryDate && creds.expiryDate - now < 120000);
        if (needsRefresh && creds.refreshToken) {
          const updated = await this._refreshAccessTokenWithGoogle(creds.refreshToken);
          this.saveIntegration(userId, {
            provider,
            accountLabel: record.account_label,
            scopes: JSON.parse(record.scopes_json || '[]'),
            credentials: updated,
            metadata: JSON.parse(record.metadata_json || '{}'),
            expiresAt: updated.expiryDate
          });
          return { connected: true, credentials: updated };
        }
      }

      return { connected: true, credentials: creds };
    }

    // Optional .env single-user fallback
    if (provider === INTEGRATION_PROVIDERS.NOTION && config.integrations.notionToken) {
      return { connected: true, credentials: { token: config.integrations.notionToken } };
    }
    if (provider === INTEGRATION_PROVIDERS.GITHUB && (config.integrations.githubToken || config.integrations.githubUsername)) {
      return {
        connected: true,
        credentials: {
          token: config.integrations.githubToken || null,
          username: config.integrations.githubUsername || ''
        }
      };
    }
    if (provider === INTEGRATION_PROVIDERS.LEETCODE && config.integrations.leetcodeUsername) {
      return {
        connected: true,
        credentials: { username: config.integrations.leetcodeUsername }
      };
    }

    return { connected: false, credentials: null };
  }

  /**
   * Lists safe public connection summaries (never exposing encrypted secrets) for UI display.
   */
  listUserIntegrations(userId) {
    const db = getDatabase();
    const rows = userId
      ? db.prepare('SELECT provider, status, account_label, scopes_json, metadata_json, expires_at, updated_at FROM user_integrations WHERE user_id = ?').all(userId)
      : [];

    const byProvider = new Map(rows.map(r => [r.provider, r]));

    const format = (provider) => {
      const row = byProvider.get(provider);
      if (row) {
        return {
          provider,
          connected: row.status === 'connected',
          source: 'user_vault',
          accountLabel: row.account_label,
          scopes: JSON.parse(row.scopes_json || '[]'),
          metadata: JSON.parse(row.metadata_json || '{}'),
          updatedAt: row.updated_at
        };
      }

      // Check .env fallback availability
      if (provider === INTEGRATION_PROVIDERS.NOTION && config.integrations.notionToken) {
        return { provider, connected: true, source: 'env', accountLabel: 'Env Notion Token', scopes: ['pages:read', 'pages:write'], metadata: {} };
      }
      if (provider === INTEGRATION_PROVIDERS.GITHUB && (config.integrations.githubToken || config.integrations.githubUsername)) {
        return {
          provider,
          connected: true,
          source: 'env',
          accountLabel: config.integrations.githubUsername ? `@${config.integrations.githubUsername}` : 'Env GitHub Token',
          scopes: config.integrations.githubToken ? ['repo:read', 'issues:write'] : ['public:read'],
          metadata: { hasToken: Boolean(config.integrations.githubToken) }
        };
      }
      if (provider === INTEGRATION_PROVIDERS.LEETCODE && config.integrations.leetcodeUsername) {
        return {
          provider,
          connected: true,
          source: 'env',
          accountLabel: config.integrations.leetcodeUsername,
          scopes: ['profile:read', 'submissions:read'],
          metadata: {}
        };
      }

      return {
        provider,
        connected: false,
        source: null,
        accountLabel: null,
        scopes: [],
        metadata: {}
      };
    };

    return {
      google_workspace: format(INTEGRATION_PROVIDERS.GOOGLE_WORKSPACE),
      notion: format(INTEGRATION_PROVIDERS.NOTION),
      github: format(INTEGRATION_PROVIDERS.GITHUB),
      leetcode: format(INTEGRATION_PROVIDERS.LEETCODE)
    };
  }

  /**
   * Formats a safe read-only summary of connected accounts (no tokens or secrets)
   * for LLM planner/chat system context.
   */
  formatConnectedSummary(userId) {
    const status = this.listUserIntegrations(userId);
    const labels = {
      google_workspace: 'Google Workspace (Gmail, Calendar & Tasks)',
      notion: 'Notion',
      github: 'GitHub',
      leetcode: 'LeetCode'
    };

    return Object.entries(status)
      .map(([key, info]) => {
        const name = labels[key] || key;
        if (!info.connected) {
          return `- ${name}: Not connected`;
        }
        const scopeNote =
          key === 'google_workspace' && Array.isArray(info.scopes) && info.scopes.length > 0
            ? ` (Gmail: ${info.scopes.some(s => s.includes('gmail')) ? 'enabled' : 'needs Reconnect for Gmail'})`
            : '';
        return `- ${name}: Connected as "${info.accountLabel || 'Connected Account'}"${scopeNote}`;
      })
      .join('\n');
  }

  disconnectIntegration(userId, provider) {
    const db = getDatabase();
    const res = db
      .prepare('DELETE FROM user_integrations WHERE user_id = ? AND provider = ?')
      .run(userId, provider);
    return res.changes > 0;
  }
}

export const integrationService = new IntegrationService();

