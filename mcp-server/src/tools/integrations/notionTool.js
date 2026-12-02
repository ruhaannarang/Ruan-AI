import { emitToolStep } from '../../toolHelpers.js';

const NOTION_BASE = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';

async function notionFetch(token, path, { method = 'GET', body } = {}) {
  await emitToolStep(`Sending ${method} request to Notion API (${path})...`);
  const res = await fetch(`${NOTION_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Notion-Version': NOTION_VERSION,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  await emitToolStep(`Received response from Notion API (HTTP ${res.status}).`);

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.message || `Notion API returned HTTP ${res.status}`;
    const err = new Error(msg);
    err.code = 'NOTION_API_ERROR';
    throw err;
  }
  return data;
}

function extractPlainText(richTextArr) {
  if (!Array.isArray(richTextArr)) return '';
  return richTextArr.map(r => r?.plain_text || '').join('');
}

function extractPageTitle(item) {
  if (item?.object === 'database') {
    return extractPlainText(item.title) || '(Untitled Database)';
  }
  const props = item?.properties || {};
  for (const prop of Object.values(props)) {
    if (prop?.type === 'title') {
      return extractPlainText(prop.title) || '(Untitled Page)';
    }
  }
  return '(Untitled)';
}

function formatPropertyValue(prop) {
  if (!prop) return null;
  switch (prop.type) {
    case 'title':
      return extractPlainText(prop.title);
    case 'rich_text':
      return extractPlainText(prop.rich_text);
    case 'number':
      return prop.number;
    case 'checkbox':
      return prop.checkbox;
    case 'select':
      return prop.select?.name || null;
    case 'status':
      return prop.status?.name || null;
    case 'multi_select':
      return (prop.multi_select || []).map(s => s.name);
    case 'date':
      return prop.date ? (prop.date.end ? `${prop.date.start} → ${prop.date.end}` : prop.date.start) : null;
    case 'url':
      return prop.url;
    case 'email':
      return prop.email;
    default:
      return null;
  }
}

function blockToMarkdown(block) {
  const t = block?.type;
  const val = t ? block[t] : null;
  if (!val) return '';

  const text = extractPlainText(val.rich_text || val.text);
  switch (t) {
    case 'heading_1':
      return `# ${text}`;
    case 'heading_2':
      return `## ${text}`;
    case 'heading_3':
      return `### ${text}`;
    case 'bulleted_list_item':
      return `- ${text}`;
    case 'numbered_list_item':
      return `1. ${text}`;
    case 'to_do':
      return `- [${val.checked ? 'x' : ' '}] ${text}`;
    case 'quote':
      return `> ${text}`;
    case 'callout':
      return `> ${text}`;
    case 'code':
      return `\`\`\`${val.language || ''}\n${text}\n\`\`\``;
    case 'divider':
      return '---';
    case 'paragraph':
      return text;
    default:
      return text;
  }
}

function markdownToNotionBlocks(content = '') {
  const lines = String(content).split(/\r?\n/);
  const blocks = [];

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;

    if (line.startsWith('### ')) {
      blocks.push({ object: 'block', type: 'heading_3', heading_3: { rich_text: [{ type: 'text', text: { content: line.slice(4).slice(0, 1900) } }] } });
    } else if (line.startsWith('## ')) {
      blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: [{ type: 'text', text: { content: line.slice(3).slice(0, 1900) } }] } });
    } else if (line.startsWith('# ')) {
      blocks.push({ object: 'block', type: 'heading_1', heading_1: { rich_text: [{ type: 'text', text: { content: line.slice(2).slice(0, 1900) } }] } });
    } else if (/^- \[(x|X| )\]\s+/.test(line)) {
      const checked = line[3].toLowerCase() === 'x';
      blocks.push({
        object: 'block',
        type: 'to_do',
        to_do: { checked, rich_text: [{ type: 'text', text: { content: line.slice(6).slice(0, 1900) } }] }
      });
    } else if (/^[-*]\s+/.test(line)) {
      blocks.push({
        object: 'block',
        type: 'bulleted_list_item',
        bulleted_list_item: { rich_text: [{ type: 'text', text: { content: line.replace(/^[-*]\s+/, '').slice(0, 1900) } }] }
      });
    } else {
      blocks.push({
        object: 'block',
        type: 'paragraph',
        paragraph: { rich_text: [{ type: 'text', text: { content: line.slice(0, 1900) } }] }
      });
    }

    if (blocks.length >= 50) break;
  }

  return blocks;
}

export async function searchNotion(token, { query = '', filterType, limit = 15 } = {}) {
  const body = {
    page_size: Math.max(1, Math.min(Number(limit) || 15, 50))
  };
  if (query && query.trim()) body.query = query.trim();
  if (filterType === 'page' || filterType === 'database') {
    body.filter = { value: filterType, property: 'object' };
  }

  const data = await notionFetch(token, '/search', { method: 'POST', body });
  const results = (data.results || []).map(item => ({
    id: item.id,
    object: item.object,
    title: extractPageTitle(item),
    url: item.url || null,
    lastEditedTime: item.last_edited_time || null
  }));

  return { count: results.length, results };
}

export async function getNotionPage(token, { pageId } = {}) {
  if (!pageId) throw new Error('pageId is required');
  const [page, blocksData] = await Promise.all([
    notionFetch(token, `/pages/${encodeURIComponent(pageId)}`),
    notionFetch(token, `/blocks/${encodeURIComponent(pageId)}/children?page_size=60`)
  ]);

  const markdown = (blocksData.results || [])
    .map(blockToMarkdown)
    .filter(Boolean)
    .join('\n');

  return {
    id: page.id,
    title: extractPageTitle(page),
    url: page.url || null,
    lastEditedTime: page.last_edited_time,
    content: markdown.slice(0, 8000)
  };
}

export async function queryNotionDatabase(token, { databaseId, limit = 25 } = {}) {
  if (!databaseId) throw new Error('databaseId is required');
  const data = await notionFetch(token, `/databases/${encodeURIComponent(databaseId)}/query`, {
    method: 'POST',
    body: { page_size: Math.max(1, Math.min(Number(limit) || 25, 50)) }
  });

  const rows = (data.results || []).map(row => {
    const propsOut = {};
    for (const [k, v] of Object.entries(row.properties || {})) {
      const formatted = formatPropertyValue(v);
      if (formatted !== null && formatted !== '') {
        propsOut[k] = formatted;
      }
    }
    return {
      id: row.id,
      url: row.url || null,
      properties: propsOut
    };
  });

  return { databaseId, count: rows.length, rows };
}

export async function createNotionPage(token, {
  parentId,
  parentType = 'page',
  title,
  content = ''
} = {}) {
  if (!title || !String(title).trim()) {
    throw new Error('Notion page title is required.');
  }

  let resolvedParentId = parentId;
  let resolvedParentType = parentType;

  if (!resolvedParentId) {
    const found = await searchNotion(token, { filterType: 'page', limit: 1 });
    if (!found.results.length) {
      throw new Error(
        'No parent Notion page is shared with your integration. Share at least one page with your Ruan Notion integration first.'
      );
    }
    resolvedParentId = found.results[0].id;
    resolvedParentType = 'page';
  }

  const parentObj =
    resolvedParentType === 'database'
      ? { database_id: resolvedParentId }
      : { page_id: resolvedParentId };

  const titleKey = resolvedParentType === 'database' ? 'Name' : 'title';
  const children = content ? markdownToNotionBlocks(content) : [];

  const created = await notionFetch(token, '/pages', {
    method: 'POST',
    body: {
      parent: parentObj,
      properties: {
        [titleKey]: {
          title: [{ type: 'text', text: { content: String(title).trim() } }]
        }
      },
      ...(children.length > 0 ? { children } : {})
    }
  });

  return {
    id: created.id,
    title: String(title).trim(),
    url: created.url || null
  };
}

export async function appendNotionBlocks(token, { pageId, content } = {}) {
  if (!pageId || !content) {
    throw new Error('pageId and content are required.');
  }

  const children = markdownToNotionBlocks(content);
  if (children.length === 0) {
    throw new Error('No valid content lines provided to append.');
  }

  await notionFetch(token, `/blocks/${encodeURIComponent(pageId)}/children`, {
    method: 'PATCH',
    body: { children }
  });

  return { appended: true, pageId, blockCount: children.length };
}

