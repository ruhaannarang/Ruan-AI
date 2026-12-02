/**
 * End-to-End MCP Client <-> MCP Server (stdio) Integration Tests
 * Verifies real @modelcontextprotocol/sdk stdio transport, tool registration,
 * metadata tiers, app discovery, system status, and decoupled health reporting.
 */

import assert from 'node:assert';
import { mcpClientManager } from './src/mcp/mcpClientManager.js';
import { isSafePublicUrl, searchWeb } from '../mcp-server/src/tools/integrations/webSearchTool.js';

let passed = 0;
let total = 0;

async function test(name, fn) {
  total++;
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
}

console.log('\n======================================================');
console.log('RUAN AI MCP SERVER & CLIENT STDIO INTEGRATION TESTS');
console.log('======================================================\n');

try {
  await test('Spawns Ruan MCP Server over stdio and lists local + integration tools', async () => {
    const tools = await mcpClientManager.listTools();
    const names = new Set(tools.map(t => t.name));

    const expectedTools = [
      'get_allowed_folders',
      'list_directory',
      'search_files',
      'copy_file',
      'move_file',
      'rename_file',
      'trash_file',
      'list_installed_apps',
      'launch_app',
      'get_system_status',
      'set_wifi',
      'set_bluetooth',
      'calendar_list_events',
      'calendar_create_event',
      'tasks_list_tasks',
      'tasks_create_task',
      'gmail_list_messages',
      'gmail_get_message',
      'gmail_list_labels',
      'gmail_create_draft',
      'gmail_send_message',
      'gmail_modify_labels',
      'gmail_trash_message',
      'notion_search',
      'notion_create_page',
      'github_get_profile',
      'github_list_repos',
      'leetcode_get_profile',
      'leetcode_get_daily_challenge',
      'web_search',
      'web_read_page'
    ];

    for (const reqTool of expectedTools) {
      assert.ok(names.has(reqTool), `Missing expected MCP tool '${reqTool}'`);
    }

    const copyTool = tools.find(t => t.name === 'copy_file');
    assert.strictEqual(copyTool._meta?.tier, 2);
    assert.strictEqual(copyTool._meta?.requiresApproval, true);

    const trashTool = tools.find(t => t.name === 'trash_file');
    assert.strictEqual(trashTool._meta?.tier, 3);

    const gmailReadTool = tools.find(t => t.name === 'gmail_list_messages');
    assert.strictEqual(gmailReadTool._meta?.tier, 1);
    assert.strictEqual(gmailReadTool._meta?.provider, 'google_workspace');
    assert.strictEqual(gmailReadTool._meta?.requiresApproval, false);

    const gmailDraftTool = tools.find(t => t.name === 'gmail_create_draft');
    assert.strictEqual(gmailDraftTool._meta?.tier, 2);

    const gmailSendTool = tools.find(t => t.name === 'gmail_send_message');
    assert.strictEqual(gmailSendTool._meta?.tier, 3);
    assert.strictEqual(gmailSendTool._meta?.requiresApproval, true);

    const webSearchTool = tools.find(t => t.name === 'web_search');
    assert.strictEqual(webSearchTool._meta?.tier, 1);
    assert.strictEqual(webSearchTool._meta?.category, 'web');
    assert.strictEqual(webSearchTool._meta?.requiresApproval, false);
  });

  await test('Calls get_allowed_folders via MCP stdio', async () => {
    const folders = await mcpClientManager.callTool({ name: 'get_allowed_folders', args: {} });
    assert.ok(Array.isArray(folders.roots) && folders.roots.length > 0);
  });

  await test('Calls list_installed_apps via MCP stdio and finds Calculator', async () => {
    const apps = await mcpClientManager.callTool({
      name: 'list_installed_apps',
      args: { query: 'Calculator', limit: 10 }
    });
    assert.ok(apps.matchedCount >= 1);
    assert.ok(apps.apps.some(a => a.name.toLowerCase().includes('calculator')));
  });

  await test('Calls get_system_status via MCP stdio and streams granular onProgress steps', async () => {
    const progressMessages = [];
    const status = await mcpClientManager.callTool({
      name: 'get_system_status',
      args: {},
      onProgress: (p) => progressMessages.push(p.message)
    });
    assert.strictEqual(status.platform, process.platform);
    assert.ok(status.memory && status.memory.totalGb > 0);
    if (process.platform === 'win32') {
      assert.ok(progressMessages.length >= 2, `Expected >=2 progress steps, got ${progressMessages.length}`);
      assert.ok(progressMessages.some(m => /PowerShell/i.test(m)), 'Expected PowerShell script step');
    }
  });

  await test('Reports healthy MCP status in checkHealth()', async () => {
    const health = await mcpClientManager.checkHealth();
    assert.strictEqual(health.status, 'ready');
    assert.ok(health.toolCount >= 56);
    assert.ok(health.categories.includes('files'));
    assert.ok(health.categories.includes('calendar'));
    assert.ok(health.categories.includes('gmail'));
    assert.ok(health.categories.includes('notion'));
    assert.ok(health.categories.includes('github'));
    assert.ok(health.categories.includes('leetcode'));
    assert.ok(health.categories.includes('web'));
  });

  await test('isSafePublicUrl blocks SSRF targets and allows public https URLs', async () => {
    assert.strictEqual(isSafePublicUrl('https://en.wikipedia.org/wiki/Node.js'), true);
    assert.strictEqual(isSafePublicUrl('http://127.0.0.1:5000/api/health'), false);
    assert.strictEqual(isSafePublicUrl('http://localhost:1234/v1'), false);
    assert.strictEqual(isSafePublicUrl('http://169.254.169.254/latest/meta-data/'), false);
    assert.strictEqual(isSafePublicUrl('http://192.168.1.10/admin'), false);
    assert.strictEqual(isSafePublicUrl('http://user:pass@example.com'), false);
    assert.strictEqual(isSafePublicUrl('file:///C:/Windows/System32'), false);
  });

  await test('searchWeb combines mocked web + Wikipedia excerpts and halts cleanly on anti-bot gate', async () => {
    const origFetch = globalThis.fetch;
    try {
      // Case 1: DuckDuckGo + Wikipedia + public page read, filtering out unsafe loopback redirect
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('html.duckduckgo.com')) {
          return new Response(
            '<div class="result__body"><a class="result__a" href="https://docs.example.org/release">Example Release 2.0</a><div class="result__snippet">Release snippet</div></div>' +
              '<div class="result__body"><a class="result__a" href="http://127.0.0.1/internal">LocalLeak</a><div class="result__snippet">Should filter</div></div>',
            { status: 200, headers: { 'content-type': 'text/html' } }
          );
        }
        if (u.includes('api.duckduckgo.com')) {
          return new Response(JSON.stringify({ AbstractText: '', Heading: '' }), { status: 200 });
        }
        if (u.includes('en.wikipedia.org/w/api.php') && u.includes('list=search')) {
          return new Response(
            JSON.stringify({
              query: {
                search: [
                  { pageid: 101, title: 'Example Framework', snippet: 'Background summary snippet.' }
                ]
              }
            }),
            { status: 200 }
          );
        }
        if (u.includes('en.wikipedia.org/w/api.php') && u.includes('prop=extracts')) {
          return new Response(
            JSON.stringify({
              query: {
                pages: {
                  101: {
                    pageid: 101,
                    title: 'Example Framework',
                    fullurl: 'https://en.wikipedia.org/wiki/Example_Framework',
                    extract: 'Wikipedia background summary for synthesis.'
                  }
                }
              }
            }),
            { status: 200 }
          );
        }
        if (u === 'https://docs.example.org/release') {
          return new Response(
            '<html><head><title>Release 2.0</title></head><body><article>Official Release 2.0 introduces faster streaming synthesis.</article></body></html>',
            { status: 200, headers: { 'content-type': 'text/html' } }
          );
        }
        return new Response('Not found', { status: 404 });
      };

      const combined = await searchWeb({ query: 'Example Release 2.0', maxResults: 5, readPages: true });
      assert.ok(combined.providersUsed.includes('duckduckgo'));
      assert.ok(combined.providersUsed.includes('wikipedia'));
      assert.ok(!combined.results.some(r => r.url.includes('127.0.0.1')));
      const docsResult = combined.results.find(r => r.url === 'https://docs.example.org/release');
      assert.ok(docsResult, 'Expected public release doc result');
      assert.ok(docsResult.excerpt.includes('faster streaming synthesis'), 'Expected extracted page excerpt');

      // Case 2: DuckDuckGo returns anti-bot challenge -> stop immediately, preserve Wikipedia fallback
      let ddgCalls = 0;
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('html.duckduckgo.com')) {
          ddgCalls++;
          return new Response('<html><script src="/anomaly.js"></script></html>', { status: 202 });
        }
        if (u.includes('api.duckduckgo.com')) {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        if (u.includes('en.wikipedia.org/w/api.php') && u.includes('list=search')) {
          return new Response(
            JSON.stringify({
              query: { search: [{ pageid: 7, title: 'Open Article', snippet: 'Open snippet' }] }
            }),
            { status: 200 }
          );
        }
        if (u.includes('en.wikipedia.org/w/api.php') && u.includes('prop=extracts')) {
          return new Response(
            JSON.stringify({
              query: {
                pages: {
                  7: {
                    pageid: 7,
                    title: 'Open Article',
                    fullurl: 'https://en.wikipedia.org/wiki/Open_Article',
                    extract: 'Open encyclopedia fact.'
                  }
                }
              }
            }),
            { status: 200 }
          );
        }
        return new Response('', { status: 404 });
      };

      const fallback = await searchWeb({ query: 'Open Article', maxResults: 4, readPages: false });
      assert.strictEqual(ddgCalls, 1, 'Must never retry/bypass anti-bot challenge');
      assert.ok(fallback.blockedNotice, 'Should report blockedNotice cleanly');
      assert.ok(fallback.results.some(r => r.sourceType === 'wikipedia'));

      // Case 3: DuckDuckGo nested divs don't drop snippets, and Bing RSS supplements when DDG blocks
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('html.duckduckgo.com')) {
          return new Response(
            '<div class="result__body"><h2 class="result__title"><a class="result__a" href="https://example.org/profile">Ruhaan Profile</a></h2><div class="result__extras"><div class="result__extras__url">example.org</div></div><a class="result__snippet" href="#">Full nested bio snippet.</a></div>',
            { status: 200 }
          );
        }
        if (u.includes('bing.com/search') && u.includes('format=rss')) {
          return new Response(
            '<?xml version="1.0" encoding="utf-8"?><rss><channel><item><title>Ruhaan Narang Blog</title><link>https://ruhaan.example.com/about</link><description>Software developer portfolio.</description></item></channel></rss>',
            { status: 200 }
          );
        }
        if (u.includes('api.duckduckgo.com')) return new Response(JSON.stringify({}), { status: 200 });
        if (u.includes('en.wikipedia.org')) return new Response(JSON.stringify({ query: { search: [] } }), { status: 200 });
        return new Response('', { status: 404 });
      };

      const multiEngine = await searchWeb({ query: 'who is Ruhaan Narang', maxResults: 5, readPages: false });
      const ddgNested = multiEngine.results.find(r => r.sourceType === 'duckduckgo');
      assert.ok(ddgNested && ddgNested.snippet.includes('Full nested bio snippet'), 'Expected nested DuckDuckGo snippet');
      assert.ok(multiEngine.providersUsed.includes('bing'));
      assert.ok(multiEngine.results.some(r => r.url === 'https://ruhaan.example.com/about'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });
} finally {
  await mcpClientManager.close();
}

console.log(`\nRESULTS: ${passed} / ${total} tests passed\n`);
if (passed !== total) process.exit(1);

