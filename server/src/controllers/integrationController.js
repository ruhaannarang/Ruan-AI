import { config } from '../config/index.js';
import {
  integrationService,
  INTEGRATION_PROVIDERS,
  GOOGLE_WORKSPACE_SCOPES
} from '../services/integrationService.js';

/**
 * GET /api/integrations
 * Returns public connection status for Google Workspace, Notion, GitHub, and LeetCode.
 */
export function listIntegrations(req, res, next) {
  try {
    const integrations = integrationService.listUserIntegrations(req.user.id);
    const hasGoogleOAuth = Boolean(config.auth.googleClientId && config.auth.googleClientSecret);
    return res.status(200).json({
      integrations,
      googleOAuthConfigured: hasGoogleOAuth,
      googleClientId: hasGoogleOAuth ? config.auth.googleClientId : null,
      googleWorkspaceScopes: GOOGLE_WORKSPACE_SCOPES,
      googleWorkspaceCallbackUrl: config.integrations.googleWorkspaceCallbackUrl
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/integrations/google/connect
 * Returns Google OAuth2 authorization URL for incremental Gmail, Calendar, and Tasks consent.
 */
export function startGoogleConnect(req, res, next) {
  try {
    const { authUrl } = integrationService.createGoogleConnectUrl(req.user.id, req.user.email);
    if (req.query?.redirect === '1') {
      return res.redirect(authUrl);
    }
    return res.status(200).json({ authUrl });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/integrations/google/callback
 * Handles Google OAuth2 redirect, exchanges code for encrypted tokens, and notifies opener popup.
 */
export async function handleGoogleCallback(req, res) {
  const { code, state, error } = req.query || {};
  const clientOrigin = config.clientUrl || 'http://localhost:5173';

  const sendPopupHtml = (ok, message) => {
    const payload = JSON.stringify({
      type: 'RUAN_GOOGLE_WORKSPACE_AUTH',
      success: ok,
      message
    });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(ok ? 200 : 400).send(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Ruan AI — Google Connection</title>
<style>body{background:#090B12;color:#F4F4F5;font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;text-align:center}.card{padding:28px;border:1px solid rgba(244,244,245,.16);border-radius:16px;background:#111524;max-width:420px}h2{margin:0 0 10px;font-size:1.25rem}p{color:#9296A5;font-size:.95rem;margin:0}</style>
</head>
<body>
  <div class="card">
    <h2>${ok ? 'Google Workspace Connected' : 'Connection Failed'}</h2>
    <p>${String(message).replace(/[<>&"]/g, '')}</p>
  </div>
  <script>
    try {
      if (window.opener) {
        window.opener.postMessage(${payload}, ${JSON.stringify(clientOrigin)});
      }
    } catch (e) {}
    setTimeout(function(){ window.close(); }, ${ok ? 900 : 2500});
  </script>
</body>
</html>`);
  };

  if (error) {
    return sendPopupHtml(false, `Google authorization cancelled or denied (${error}).`);
  }

  if (!code || !state) {
    return sendPopupHtml(false, 'Missing authorization code or state parameter.');
  }

  try {
    const result = await integrationService.completeGoogleCallback({
      code: String(code),
      state: String(state)
    });
    return sendPopupHtml(true, `Connected as ${result.accountLabel}. You can close this window.`);
  } catch (err) {
    return sendPopupHtml(false, err.message || 'Failed to finalize Google Workspace connection.');
  }
}

/**
 * POST /api/integrations/google/exchange
 * Exchanges a Google Identity Services authorization code (`postmessage` popup flow)
 * into encrypted access/refresh tokens in SQLite.
 */
export async function exchangeGoogleCode(req, res, next) {
  try {
    const { code } = req.body || {};
    const result = await integrationService.exchangeGoogleAuthCode({
      userId: req.user.id,
      code,
      redirectUri: 'postmessage'
    });
    return res.status(200).json({
      success: true,
      accountLabel: result.accountLabel,
      scopes: result.scopes,
      integrations: integrationService.listUserIntegrations(req.user.id)
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/integrations/:provider/connect
 * Validates and saves credentials for Notion, GitHub, or LeetCode.
 */
export async function connectProvider(req, res, next) {
  try {
    const provider = String(req.params.provider || '').trim().toLowerCase();
    const body = req.body || {};

    let result;
    if (provider === INTEGRATION_PROVIDERS.NOTION) {
      result = await integrationService.connectNotion(req.user.id, { token: body.token });
    } else if (provider === INTEGRATION_PROVIDERS.GITHUB) {
      result = await integrationService.connectGitHub(req.user.id, {
        token: body.token,
        username: body.username
      });
    } else if (provider === INTEGRATION_PROVIDERS.LEETCODE) {
      result = await integrationService.connectLeetCode(req.user.id, { username: body.username });
    } else {
      return res.status(400).json({
        error: {
          message: `Unsupported integration provider '${provider}'.`,
          code: 'UNSUPPORTED_PROVIDER',
          details: null
        }
      });
    }

    return res.status(200).json({
      success: true,
      integration: result,
      integrations: integrationService.listUserIntegrations(req.user.id)
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/integrations/:provider
 * Removes stored encrypted credentials for a provider.
 */
export function disconnectProvider(req, res, next) {
  try {
    const provider = String(req.params.provider || '').trim().toLowerCase();
    const allowed = new Set(Object.values(INTEGRATION_PROVIDERS));
    if (!allowed.has(provider)) {
      return res.status(400).json({
        error: { message: `Invalid provider '${provider}'`, code: 'INVALID_PROVIDER', details: null }
      });
    }

    integrationService.disconnectIntegration(req.user.id, provider);
    return res.status(200).json({
      success: true,
      integrations: integrationService.listUserIntegrations(req.user.id)
    });
  } catch (err) {
    next(err);
  }
}

