import { emitToolStep } from '../../toolHelpers.js';

const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1';

function decodeBase64Url(encoded = '') {
  if (!encoded || typeof encoded !== 'string') return '';
  let b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4;
  if (pad) {
    b64 += '='.repeat(4 - pad);
  }
  return Buffer.from(b64, 'base64').toString('utf8');
}

function encodeBase64Url(input = '') {
  return Buffer.from(String(input), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function sanitizeHeaderValue(value = '') {
  return String(value).replace(/[\r\n]+/g, ' ').trim();
}

function encodeMimeHeader(value = '') {
  const clean = sanitizeHeaderValue(value);
  if (/[^\x20-\x7E]/.test(clean)) {
    return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
  }
  return clean;
}

function stripHtml(html = '') {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function headersMap(headers = []) {
  const map = {};
  for (const h of headers) {
    if (h?.name) {
      map[String(h.name).toLowerCase()] = h.value || '';
    }
  }
  return map;
}

function extractMessageContent(payload, maxBodyLength = 6000) {
  let plainText = '';
  let htmlText = '';
  const attachments = [];

  const walk = (part) => {
    if (!part) return;
    if (part.filename && part.filename.length > 0) {
      attachments.push({
        filename: part.filename,
        mimeType: part.mimeType || 'application/octet-stream',
        size: part.body?.size ?? 0,
        attachmentId: part.body?.attachmentId || null
      });
    }

    const mime = String(part.mimeType || '').toLowerCase();
    if (part.body?.data) {
      const decoded = decodeBase64Url(part.body.data);
      if (mime === 'text/plain' && !plainText) {
        plainText = decoded;
      } else if (mime === 'text/html' && !htmlText) {
        htmlText = decoded;
      }
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) {
        walk(child);
      }
    }
  };

  walk(payload);

  const chosen = plainText ? plainText.trim() : stripHtml(htmlText);
  const cap = Math.max(200, Math.min(Number(maxBodyLength) || 6000, 15000));
  const truncated = chosen.length > cap;
  return {
    body: truncated ? `${chosen.slice(0, cap)}... [truncated]` : chosen,
    truncated,
    attachments
  };
}

function buildRawMimeMessage({ to, cc, bcc, subject, body, inReplyTo }) {
  const cleanTo = sanitizeHeaderValue(to);
  if (!cleanTo) {
    throw new Error('Recipient email address (to) is required.');
  }
  const cleanSubject = encodeMimeHeader(subject || '(No Subject)');

  const lines = [
    `To: ${cleanTo}`,
    ...(cc ? [`Cc: ${sanitizeHeaderValue(cc)}`] : []),
    ...(bcc ? [`Bcc: ${sanitizeHeaderValue(bcc)}`] : []),
    `Subject: ${cleanSubject}`,
    ...(inReplyTo ? [`In-Reply-To: ${sanitizeHeaderValue(inReplyTo)}`, `References: ${sanitizeHeaderValue(inReplyTo)}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(String(body || ''), 'utf8').toString('base64')
  ];

  return encodeBase64Url(lines.join('\r\n'));
}

async function gmailFetch(accessToken, path, { method = 'GET', body, query } = {}) {
  const url = new URL(`${GMAIL_BASE}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (Array.isArray(v)) {
        for (const item of v) {
          if (item !== undefined && item !== null && item !== '') {
            url.searchParams.append(k, String(item));
          }
        }
      } else if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  await emitToolStep(`Sending ${method} request to Gmail API (${path})...`);
  const res = await fetch(url.toString(), {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  await emitToolStep(`Received response from Gmail API (HTTP ${res.status}).`);

  if (res.status === 204) {
    return { deleted: true };
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const rawMsg = data?.error?.message || `Gmail API returned HTTP ${res.status}`;
    if (
      res.status === 403 &&
      /insufficient.*scope|insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(rawMsg)
    ) {
      const err = new Error(
        'Gmail permissions have not been granted yet. Open Connections in Ruan AI and click "Reconnect for Gmail" on Google Workspace to authorize Gmail access.'
      );
      err.code = 'GMAIL_SCOPE_REQUIRED';
      throw err;
    }
    const err = new Error(rawMsg);
    err.code = 'GMAIL_API_ERROR';
    throw err;
  }

  return data;
}

export async function listGmailMessages(accessToken, {
  query,
  labelIds,
  maxResults = 10,
  includeSpamTrash = false
} = {}) {
  const cap = Math.max(1, Math.min(Number(maxResults) || 10, 25));
  const resolvedLabels =
    Array.isArray(labelIds) && labelIds.length > 0
      ? labelIds
      : !query
        ? ['INBOX']
        : undefined;

  const listData = await gmailFetch(accessToken, '/users/me/messages', {
    query: {
      q: query ? String(query).trim() : undefined,
      labelIds: resolvedLabels,
      maxResults: cap,
      includeSpamTrash: includeSpamTrash ? 'true' : 'false'
    }
  });

  const refs = Array.isArray(listData?.messages) ? listData.messages : [];
  if (refs.length === 0) {
    return {
      query: query || null,
      labelIds: resolvedLabels || [],
      count: 0,
      messages: []
    };
  }

  await emitToolStep(`Fetching subject & sender metadata for ${refs.length} Gmail message(s)...`);

  const messages = [];
  const chunkSize = 5;
  for (let i = 0; i < refs.length; i += chunkSize) {
    const slice = refs.slice(i, i + chunkSize);
    const details = await Promise.all(
      slice.map(ref =>
        gmailFetch(accessToken, `/users/me/messages/${encodeURIComponent(ref.id)}`, {
          query: {
            format: 'metadata',
            metadataHeaders: ['Subject', 'From', 'To', 'Date']
          }
        })
      )
    );

    for (const msg of details) {
      const h = headersMap(msg.payload?.headers);
      const labels = Array.isArray(msg.labelIds) ? msg.labelIds : [];
      messages.push({
        id: msg.id,
        threadId: msg.threadId,
        subject: h.subject || '(No Subject)',
        from: h.from || '',
        to: h.to || '',
        date: h.date || '',
        snippet: msg.snippet || '',
        labelIds: labels,
        isUnread: labels.includes('UNREAD')
      });
    }
  }

  return {
    query: query || null,
    labelIds: resolvedLabels || [],
    count: messages.length,
    resultSizeEstimate: listData.resultSizeEstimate ?? messages.length,
    messages
  };
}

export async function getGmailMessage(accessToken, { messageId, maxBodyLength = 6000 } = {}) {
  if (!messageId || typeof messageId !== 'string') {
    throw new Error('messageId is required.');
  }

  const msg = await gmailFetch(
    accessToken,
    `/users/me/messages/${encodeURIComponent(messageId.trim())}`,
    { query: { format: 'full' } }
  );

  const h = headersMap(msg.payload?.headers);
  const labels = Array.isArray(msg.labelIds) ? msg.labelIds : [];
  const extracted = extractMessageContent(msg.payload, maxBodyLength);

  return {
    id: msg.id,
    threadId: msg.threadId,
    messageIdHeader: h['message-id'] || null,
    subject: h.subject || '(No Subject)',
    from: h.from || '',
    to: h.to || '',
    cc: h.cc || null,
    date: h.date || '',
    snippet: msg.snippet || '',
    body: extracted.body,
    truncated: extracted.truncated,
    attachments: extracted.attachments,
    labelIds: labels,
    isUnread: labels.includes('UNREAD')
  };
}

export async function listGmailLabels(accessToken) {
  const data = await gmailFetch(accessToken, '/users/me/labels');
  const labels = (data?.labels || []).map(lbl => ({
    id: lbl.id,
    name: lbl.name,
    type: lbl.type || 'user',
    messagesUnread: lbl.messagesUnread ?? null,
    messagesTotal: lbl.messagesTotal ?? null
  }));
  return {
    count: labels.length,
    labels
  };
}

export async function createGmailDraft(accessToken, { to, subject, body, cc, bcc, threadId } = {}) {
  await emitToolStep('Encoding RFC 2822 MIME draft message...');
  const raw = buildRawMimeMessage({ to, cc, bcc, subject, body });
  const draft = await gmailFetch(accessToken, '/users/me/drafts', {
    method: 'POST',
    body: {
      message: {
        raw,
        ...(threadId ? { threadId } : {})
      }
    }
  });

  return {
    created: true,
    draftId: draft.id,
    messageId: draft.message?.id || null,
    threadId: draft.message?.threadId || threadId || null,
    to: sanitizeHeaderValue(to),
    subject: sanitizeHeaderValue(subject)
  };
}

export async function sendGmailMessage(accessToken, { to, subject, body, cc, bcc, threadId, inReplyTo } = {}) {
  await emitToolStep('Encoding RFC 2822 MIME message payload...');
  const raw = buildRawMimeMessage({ to, cc, bcc, subject, body, inReplyTo });
  const sent = await gmailFetch(accessToken, '/users/me/messages/send', {
    method: 'POST',
    body: {
      raw,
      ...(threadId ? { threadId } : {})
    }
  });

  return {
    sent: true,
    id: sent.id,
    threadId: sent.threadId,
    labelIds: sent.labelIds || [],
    to: sanitizeHeaderValue(to),
    subject: sanitizeHeaderValue(subject)
  };
}

export async function modifyGmailLabels(accessToken, {
  messageId,
  addLabelIds = [],
  removeLabelIds = []
} = {}) {
  if (!messageId || typeof messageId !== 'string') {
    throw new Error('messageId is required.');
  }
  const add = Array.isArray(addLabelIds) ? addLabelIds.filter(Boolean) : [];
  const remove = Array.isArray(removeLabelIds) ? removeLabelIds.filter(Boolean) : [];
  if (add.length === 0 && remove.length === 0) {
    throw new Error('Provide at least one label in addLabelIds or removeLabelIds.');
  }

  const updated = await gmailFetch(
    accessToken,
    `/users/me/messages/${encodeURIComponent(messageId.trim())}/modify`,
    {
      method: 'POST',
      body: {
        addLabelIds: add,
        removeLabelIds: remove
      }
    }
  );

  return {
    modified: true,
    id: updated.id,
    threadId: updated.threadId,
    labelIds: updated.labelIds || []
  };
}

export async function trashGmailMessage(accessToken, { messageId } = {}) {
  if (!messageId || typeof messageId !== 'string') {
    throw new Error('messageId is required.');
  }

  const trashed = await gmailFetch(
    accessToken,
    `/users/me/messages/${encodeURIComponent(messageId.trim())}/trash`,
    { method: 'POST' }
  );

  return {
    trashed: true,
    id: trashed.id,
    threadId: trashed.threadId,
    labelIds: trashed.labelIds || []
  };
}

