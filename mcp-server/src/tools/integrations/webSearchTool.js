import net from 'node:net';
import { emitToolStep } from '../../toolHelpers.js';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function isPrivateOrBlockedHost(hostname = '') {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(n => Number(n));
    if (parts.length !== 4 || parts.some(n => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (ipVersion === 6) {
    if (
      host === '::' ||
      host === '::1' ||
      host.startsWith('fe80:') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('::ffff:127.') ||
      host.startsWith('::ffff:10.') ||
      host.startsWith('::ffff:192.168.') ||
      host.startsWith('::ffff:169.254.')
    ) {
      return true;
    }
    return false;
  }

  return false;
}

/**
 * Validates that a URL targets a public http/https destination (blocks SSRF into localhost/LAN/metadata).
 */
export function isSafePublicUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (isPrivateOrBlockedHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function stripTagsToText(html = '') {
  return decodeHtmlEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
      .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
      .replace(/<header[\s\S]*?<\/header>/gi, ' ')
      .replace(/<(br|p|div|li|h[1-6]|tr)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractDomain(rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function resolveDuckDuckGoHref(href = '') {
  const clean = decodeHtmlEntities(href.trim());
  if (!clean) return '';
  if (clean.startsWith('//')) {
    try {
      const u = new URL(`https:${clean}`);
      const uddg = u.searchParams.get('uddg');
      if (uddg) return decodeURIComponent(uddg);
    } catch {
      return '';
    }
  }
  if (clean.startsWith('/l/?')) {
    try {
      const u = new URL(`https://duckduckgo.com${clean}`);
      const uddg = u.searchParams.get('uddg');
      if (uddg) return decodeURIComponent(uddg);
    } catch {
      return '';
    }
  }
  return clean;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function searchTavily(query, maxResults) {
  const apiKey = (process.env.TAVILY_API_KEY || '').trim();
  if (!apiKey) return null;

  await emitToolStep('Sending POST request to Tavily Search API...');
  const res = await fetchWithTimeout(
    'https://api.tavily.com/search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: 'basic',
        include_answer: true,
        max_results: maxResults
      })
    },
    7000
  );
  await emitToolStep(`Received response from Tavily API (HTTP ${res.status}).`);
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data) return null;

  const results = (data.results || [])
    .filter(r => isSafePublicUrl(r.url))
    .slice(0, maxResults)
    .map(r => ({
      title: String(r.title || extractDomain(r.url) || 'Web Result').trim(),
      url: r.url,
      domain: extractDomain(r.url),
      snippet: String(r.content || '').trim().slice(0, 500),
      excerpt: String(r.content || '').trim().slice(0, 1200),
      sourceType: 'tavily'
    }));

  return {
    provider: 'tavily',
    instantAnswer: data.answer ? String(data.answer).trim() : null,
    results
  };
}

async function searchSerper(query, maxResults) {
  const apiKey = (process.env.SERPER_API_KEY || '').trim();
  if (!apiKey) return null;

  await emitToolStep('Sending POST request to Serper Google Search API...');
  const res = await fetchWithTimeout(
    'https://google.serper.dev/search',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': apiKey
      },
      body: JSON.stringify({ q: query, num: maxResults })
    },
    7000
  );
  await emitToolStep(`Received response from Serper API (HTTP ${res.status}).`);
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data) return null;

  const results = (data.organic || [])
    .filter(r => isSafePublicUrl(r.link))
    .slice(0, maxResults)
    .map(r => ({
      title: String(r.title || extractDomain(r.link) || 'Web Result').trim(),
      url: r.link,
      domain: extractDomain(r.link),
      snippet: String(r.snippet || '').trim().slice(0, 500),
      excerpt: '',
      sourceType: 'serper'
    }));

  const answer = data.answerBox?.answer || data.answerBox?.snippet || data.knowledgeGraph?.description || null;
  return {
    provider: 'serper',
    instantAnswer: answer ? String(answer).trim() : null,
    results
  };
}

async function searchDuckDuckGoHtml(query, maxResults) {
  await emitToolStep('Sending GET request to DuckDuckGo web search...');
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  let res;
  try {
    res = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9'
        },
        redirect: 'follow'
      },
      5500
    );
  } catch (err) {
    return { provider: 'duckduckgo', results: [], blocked: false, error: err.message };
  }

  // Stop immediately on rate limits / anti-bot gates (never bypass CAPTCHAs)
  if (res.status === 202 || res.status === 403 || res.status === 429) {
    await emitToolStep(`DuckDuckGo returned HTTP ${res.status} rate/challenge gate — skipping.`);
    return { provider: 'duckduckgo', results: [], blocked: true };
  }

  const html = await res.text().catch(() => '');
  if (!res.ok || !html) {
    return { provider: 'duckduckgo', results: [], blocked: false };
  }

  if (/anomaly\.js|g-recaptcha|cf-turnstile|Are you a robot|bots use DuckDuckGo/i.test(html)) {
    await emitToolStep('DuckDuckGo anti-bot challenge detected — using open API sources instead.');
    return { provider: 'duckduckgo', results: [], blocked: true };
  }

  const results = [];
  const rawChunks = html.split(/<div[^>]+class="[^"]*\bresult__body\b[^"]*"[^>]*>/i).slice(1);

  for (const rawBlock of rawChunks) {
    if (results.length >= maxResults) break;
    const block = rawBlock.slice(0, 4500);
    const linkMatch = block.match(/<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;

    const resolvedUrl = resolveDuckDuckGoHref(linkMatch[1]);
    if (!isSafePublicUrl(resolvedUrl)) continue;

    const title = stripTagsToText(linkMatch[2]);
    const snippetMatch = block.match(/<(?:a|div)[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i);
    const snippet = snippetMatch ? stripTagsToText(snippetMatch[1]) : '';

    if (title) {
      results.push({
        title: title.slice(0, 180),
        url: resolvedUrl,
        domain: extractDomain(resolvedUrl),
        snippet: snippet.slice(0, 500),
        excerpt: '',
        sourceType: 'duckduckgo'
      });
    }
  }

  // Fallback anchor regex if DuckDuckGo simplified markup (e.g., Lite/mobile markup)
  if (results.length === 0) {
    let match;
    const anchorRegex = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    while ((match = anchorRegex.exec(html)) !== null && results.length < maxResults) {
      const resolvedUrl = resolveDuckDuckGoHref(match[1]);
      if (!isSafePublicUrl(resolvedUrl)) continue;
      const title = stripTagsToText(match[2]);
      if (title) {
        results.push({
          title: title.slice(0, 180),
          url: resolvedUrl,
          domain: extractDomain(resolvedUrl),
          snippet: '',
          excerpt: '',
          sourceType: 'duckduckgo'
        });
      }
    }
  }

  await emitToolStep(`Received ${results.length} result(s) from DuckDuckGo.`);
  return { provider: 'duckduckgo', results, blocked: false };
}

function unwrapXmlTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  if (!m) return '';
  return m[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1').trim();
}

async function searchBingRss(query, maxResults) {
  try {
    await emitToolStep('Querying Bing Web Search RSS feed...');
    const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss&count=${maxResults}`;
    const res = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'application/rss+xml, application/xml, text/xml'
        },
        redirect: 'follow'
      },
      5000
    );

    if (res.status === 403 || res.status === 429) {
      return { provider: 'bing', results: [], blocked: true };
    }
    if (!res.ok) return { provider: 'bing', results: [], blocked: false };

    const xml = await res.text().catch(() => '');
    if (!xml || /g-recaptcha|cf-turnstile|anomaly/i.test(xml) || !/<item\b/i.test(xml)) {
      return { provider: 'bing', results: [], blocked: false };
    }

    const results = [];
    const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
    let match;
    while ((match = itemRegex.exec(xml)) !== null && results.length < maxResults) {
      const itemXml = match[1];
      const title = decodeHtmlEntities(unwrapXmlTag(itemXml, 'title'));
      const rawLink = decodeHtmlEntities(unwrapXmlTag(itemXml, 'link'));
      const snippet = stripTagsToText(unwrapXmlTag(itemXml, 'description'));
      if (!rawLink || !isSafePublicUrl(rawLink)) continue;

      results.push({
        title: (title || extractDomain(rawLink) || 'Web Result').slice(0, 180),
        url: rawLink,
        domain: extractDomain(rawLink),
        snippet: snippet.slice(0, 500),
        excerpt: '',
        sourceType: 'bing'
      });
    }

    await emitToolStep(`Received ${results.length} result(s) from Bing Web Search.`);
    return { provider: 'bing', results, blocked: false };
  } catch {
    return { provider: 'bing', results: [], blocked: false };
  }
}

async function searchDuckDuckGoInstant(query) {
  try {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': DEFAULT_USER_AGENT } }, 3500);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data) return null;

    const results = [];
    if (data.AbstractText && data.AbstractURL && isSafePublicUrl(data.AbstractURL)) {
      results.push({
        title: data.Heading || extractDomain(data.AbstractURL),
        url: data.AbstractURL,
        domain: extractDomain(data.AbstractURL),
        snippet: String(data.AbstractText).slice(0, 500),
        excerpt: String(data.AbstractText).slice(0, 1200),
        sourceType: 'instant_answer'
      });
    }
    return {
      instantAnswer: data.Answer || data.AbstractText || null,
      results
    };
  } catch {
    return null;
  }
}

async function searchWikipedia(query, limit = 3) {
  try {
    const wikiQuery =
      String(query || '')
        .replace(/^(?:who|what|where|when)\s+(?:is|are|was|were)\s+/i, '')
        .trim() || String(query || '').trim();
    await emitToolStep('Querying Wikipedia Search API for verified references...');
    const searchUrl =
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(wikiQuery)}` +
      `&srlimit=${limit}&utf8=1&format=json`;
    const res = await fetchWithTimeout(
      searchUrl,
      { headers: { 'User-Agent': 'Ruan-AI-MCP/0.1 (local-assistant)' } },
      4500
    );
    if (!res.ok) return [];
    const json = await res.json().catch(() => null);
    const items = Array.isArray(json?.query?.search) ? json.query.search : [];
    if (items.length === 0) return [];

    // Fetch clean plain-text intro extracts for top hits
    const pageIds = items.map(i => i.pageid).filter(Boolean).join('|');
    let extractMap = {};
    if (pageIds) {
      const extUrl =
        `https://en.wikipedia.org/w/api.php?action=query&prop=extracts|info&inprop=url` +
        `&exintro=1&explaintext=1&exchars=1200&pageids=${encodeURIComponent(pageIds)}&format=json`;
      const extRes = await fetchWithTimeout(
        extUrl,
        { headers: { 'User-Agent': 'Ruan-AI-MCP/0.1 (local-assistant)' } },
        4000
      ).catch(() => null);
      if (extRes?.ok) {
        const extData = await extRes.json().catch(() => null);
        extractMap = extData?.query?.pages || {};
      }
    }

    return items.map(item => {
      const page = extractMap[String(item.pageid)] || {};
      const pageUrl =
        page.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(String(item.title).replace(/ /g, '_'))}`;
      const snippet = stripTagsToText(item.snippet || '');
      const excerpt = page.extract ? String(page.extract).trim() : snippet;
      return {
        title: String(item.title),
        url: pageUrl,
        domain: 'en.wikipedia.org',
        snippet: snippet.slice(0, 400),
        excerpt: excerpt.slice(0, 1400),
        sourceType: 'wikipedia'
      };
    });
  } catch {
    return [];
  }
}

export async function readSafeWebPage({ url, maxChars = 2500 } = {}) {
  if (!isSafePublicUrl(url)) {
    throw new Error('Blocked unsafe or local/private URL. Only public http/https pages are allowed.');
  }

  await emitToolStep(`Reading source page (${extractDomain(url)})...`);
  const res = await fetchWithTimeout(
    url.trim(),
    {
      method: 'GET',
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,text/plain,application/xhtml+xml'
      },
      redirect: 'follow'
    },
    4500
  );

  // Guard against SSRF via HTTP redirect to private network
  if (res.url && !isSafePublicUrl(res.url)) {
    throw new Error('Blocked unsafe redirect target.');
  }

  if (!res.ok) {
    throw new Error(`Web page returned HTTP ${res.status}`);
  }

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/') && !contentType.includes('xhtml')) {
    throw new Error(`Unsupported content-type '${contentType}' for page reading.`);
  }

  const rawText = (await res.text()).slice(0, 220000);
  const titleMatch = rawText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTagsToText(titleMatch[1]).slice(0, 180) : extractDomain(res.url || url);
  const cleaned = contentType.includes('html') ? stripTagsToText(rawText) : rawText.trim();
  const cap = Math.max(300, Math.min(Number(maxChars) || 2500, 6000));

  return {
    url: res.url || url,
    domain: extractDomain(res.url || url),
    title,
    content: cleaned.length > cap ? `${cleaned.slice(0, cap)}... [truncated]` : cleaned
  };
}

export async function searchWeb({ query, maxResults = 5, readPages = true } = {}) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    throw new Error('Search query is required.');
  }

  const cap = Math.max(1, Math.min(Number(maxResults) || 5, 8));
  const providersUsed = [];
  let instantAnswer = null;
  let blockedNotice = null;
  const collected = [];

  // 1. Optional configured commercial AI search APIs (Tavily / Serper)
  const tavily = await searchTavily(cleanQuery, cap).catch(() => null);
  if (tavily && tavily.results.length > 0) {
    providersUsed.push('tavily');
    if (tavily.instantAnswer) instantAnswer = tavily.instantAnswer;
    collected.push(...tavily.results);
  } else {
    const serper = await searchSerper(cleanQuery, cap).catch(() => null);
    if (serper && serper.results.length > 0) {
      providersUsed.push('serper');
      if (serper.instantAnswer) instantAnswer = serper.instantAnswer;
      collected.push(...serper.results);
    }
  }

  // 2. Built-in zero-config search (DuckDuckGo + Bing RSS + Instant Answer + Wikipedia JSON API)
  if (collected.length === 0) {
    const [ddgRes, bingRes, instantRes, wikiRes] = await Promise.all([
      searchDuckDuckGoHtml(cleanQuery, cap),
      searchBingRss(cleanQuery, cap),
      searchDuckDuckGoInstant(cleanQuery),
      searchWikipedia(cleanQuery, 3)
    ]);

    if (ddgRes.blocked && bingRes.results.length === 0) {
      blockedNotice = 'DuckDuckGo rate-limited this request; used open reference sources instead.';
    }
    if (ddgRes.results.length > 0) {
      providersUsed.push('duckduckgo');
      collected.push(...ddgRes.results);
    }
    if (bingRes.results.length > 0) {
      providersUsed.push('bing');
      collected.push(...bingRes.results);
    }
    if (instantRes?.instantAnswer && !instantAnswer) {
      instantAnswer = instantRes.instantAnswer;
    }
    if (instantRes?.results?.length > 0) {
      providersUsed.push('duckduckgo_instant');
      collected.push(...instantRes.results);
    }
    if (wikiRes.length > 0) {
      providersUsed.push('wikipedia');
      collected.push(...wikiRes);
    }
  }

  // Deduplicate by normalized URL
  const seen = new Set();
  const uniqueResults = [];
  for (const item of collected) {
    if (!item?.url || !isSafePublicUrl(item.url)) continue;
    const norm = item.url.replace(/\/+$/, '').split('#')[0];
    if (seen.has(norm)) continue;
    seen.add(norm);
    uniqueResults.push(item);
    if (uniqueResults.length >= cap) break;
  }

  // Read top 2 external web pages (that don't already have deep excerpts) for richer LLM synthesis
  if (readPages && uniqueResults.length > 0) {
    const targets = uniqueResults.filter(r => !r.excerpt && r.sourceType !== 'wikipedia').slice(0, 2);
    if (targets.length > 0) {
      await emitToolStep(`Reading top ${targets.length} source page(s) for deeper context...`);
      await Promise.all(
        targets.map(async (item) => {
          try {
            const page = await readSafeWebPage({ url: item.url, maxChars: 1600 });
            if (page?.content) {
              item.excerpt = page.content;
            }
          } catch {
            // Non-fatal if a specific website blocks scrapers or times out
          }
        })
      );
    }
  }

  return {
    query: cleanQuery,
    providersUsed,
    blockedNotice,
    instantAnswer,
    count: uniqueResults.length,
    results: uniqueResults
  };
}

