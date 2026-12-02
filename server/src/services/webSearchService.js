import { mcpClientManager } from '../mcp/mcpClientManager.js';
import { llmCoordinator } from './llmCoordinator.js';
import { config } from '../config/index.js';

const SEARCH_FILLER_REGEX =
  /^(?:please\s+)?(?:can you\s+|could you\s+)?(?:search(?:\s+(?:on|the)\s+web|\s+online)?(?:\s+for)?|look\s*up(?:\s+online)?|find\s+online|google)\s+/i;

const PRONOUN_OR_AMBIGUOUS_REGEX = /\b(it|its|he|him|his|she|her|hers|they|their|them|that|those|this|these|compare them|which one is better)\b/i;

class WebSearchService {
  /**
   * Produces a focused standalone web search query from the user's message and recent turns.
   */
  async formulateQuery(promptText, messages = [], { provider, model, signal } = {}) {
    const cleaned = String(promptText || '')
      .replace(SEARCH_FILLER_REGEX, '')
      .replace(/[?!.]+$/, '')
      .trim();

    if (!cleaned) return String(promptText || '').trim();

    const nonSystem = messages.filter(m => m.role === 'user' || m.role === 'assistant');
    const wordCount = cleaned.split(/\s+/).filter(Boolean).length;
    const needsContextualRewrite =
      nonSystem.length > 2 &&
      (wordCount <= 2 || PRONOUN_OR_AMBIGUOUS_REGEX.test(cleaned));

    if (!needsContextualRewrite) {
      return cleaned;
    }

    try {
      const recent = nonSystem
        .slice(-4)
        .map(m => `${m.role}: ${typeof m.content === 'string' ? m.content.slice(0, 300) : ''}`)
        .join('\n');

      const completion = await llmCoordinator.chatCompletion({
        messages: [
          {
            role: 'system',
            content:
              'Rewrite the user latest request into one concise standalone web search query (under 14 words). Output ONLY the search query text, no quotes or explanation.'
          },
          {
            role: 'user',
            content: `Recent context:\n${recent}\n\nLatest request: ${promptText}`
          }
        ],
        model,
        provider,
        temperature: 0,
        maxTokens: 40,
        signal
      });

      const rewritten = completion?.choices?.[0]?.message?.content?.trim().replace(/^["']|["']$/g, '');
      if (rewritten && rewritten.length >= 3 && rewritten.length <= 140) {
        return rewritten;
      }
    } catch {
      // Fall back safely to direct cleaned query
    }

    return cleaned;
  }

  /**
   * Formats retrieved web results alongside strict synthesis instructions
   * so the LLM combines its reasoning with fresh web facts seamlessly.
   */
  buildCombinedSynthesisContext(searchData) {
    const nowDate = new Date().toISOString().split('T')[0];
    const results = Array.isArray(searchData?.results) ? searchData.results : [];

    if (results.length === 0 && !searchData?.instantAnswer) {
      return {
        sources: [],
        instructionBlock: [
          `[WEB SEARCH ATTEMPTED ON ${nowDate}]`,
          `Query: "${searchData?.query || ''}"`,
          searchData?.blockedNotice
            ? `Notice: ${searchData.blockedNotice} No external pages were retrieved.`
            : 'Notice: No web search results could be retrieved (search may be offline or blocked).',
          'Answer thoughtfully using your own knowledge, and clearly mention that live web results were unavailable so you are answering from model knowledge.'
        ].join('\n')
      };
    }

    const formattedSources = results.map((r, idx) => {
      const text = r.excerpt || r.snippet || '';
      return `[${idx + 1}] ${r.title} (${r.url})\n${text}`;
    });

    const parts = [
      `[LIVE WEB SEARCH CONTEXT · ${nowDate}]`,
      `Search Query: "${searchData.query}"`
    ];

    if (searchData.instantAnswer) {
      parts.push(`Quick Fact / Instant Answer: ${searchData.instantAnswer}`);
    }

    parts.push('Retrieved Web Sources:\n' + formattedSources.join('\n\n'));
    parts.push(
      [
        'Combined Synthesis Instructions:',
        '- Combine your own reasoning, analysis, and domain expertise WITH the live web search sources above to provide a single, clear, well-structured, best-possible answer.',
        '- Prefer verified current versions, dates, prices, and facts from the live sources over older training knowledge.',
        '- Add value beyond repeating snippets: synthesize key takeaways, compare tradeoffs if relevant, and cite sources naturally with markdown links like [Source Title](url).',
        '- Only cite URLs listed above; never fabricate URLs or unverified facts.'
      ].join('\n')
    );

    return {
      sources: results.map(r => ({
        title: r.title,
        url: r.url,
        domain: r.domain,
        sourceType: r.sourceType
      })),
      instructionBlock: parts.join('\n\n')
    };
  }

  /**
   * Executes live web search through MCP (`web_search`) with granular SSE steps,
   * returning formatted LLM synthesis context and clickable source metadata.
   */
  async searchAndBuildContext({
    promptText,
    messages = [],
    provider,
    model,
    userId = null,
    emitStep = () => {},
    signal
  }) {
    if (!config.webSearch?.enabled) {
      return { sources: [], instructionBlock: null };
    }

    const stepId = `web_search_${Date.now()}`;
    emitStep({
      stepId: `${stepId}_query`,
      toolName: 'web_search',
      title: 'Web Search · Query',
      status: 'running',
      message: 'Formulating search query from your request...'
    });

    const query = await this.formulateQuery(promptText, messages, { provider, model, signal });

    emitStep({
      stepId: `${stepId}_query`,
      toolName: 'web_search',
      title: 'Web Search · Query',
      status: 'completed',
      message: `Search query: "${query}"`
    });

    emitStep({
      stepId,
      toolName: 'web_search',
      title: 'Web Search',
      status: 'running',
      message: `Searching live web sources for "${query}"...`
    });

    const started = Date.now();
    try {
      const searchData = await mcpClientManager.callTool({
        name: 'web_search',
        args: { query, maxResults: 5, readPages: true },
        userId,
        signal,
        timeoutMs: config.webSearch.timeoutMs || 12000,
        onProgress: (prog) => {
          if (!prog?.message) return;
          emitStep({
            stepId: `${stepId}_sub_${prog.progress || Date.now()}`,
            parentStepId: stepId,
            isSubStep: true,
            toolName: 'web_search',
            status: 'completed',
            message: prog.message
          });
        }
      });

      const durationMs = Date.now() - started;
      const { sources, instructionBlock } = this.buildCombinedSynthesisContext(searchData);

      emitStep({
        stepId: `${stepId}_synth`,
        parentStepId: stepId,
        isSubStep: true,
        toolName: 'web_search',
        status: 'completed',
        message:
          sources.length > 0
            ? `Collected ${sources.length} source(s) — combining web evidence with LLM reasoning...`
            : 'No external web results returned — falling back to LLM knowledge.'
      });

      emitStep({
        stepId,
        toolName: 'web_search',
        title: 'Web Search',
        status: 'completed',
        message:
          sources.length > 0
            ? `Found ${sources.length} web source(s) for "${query}"`
            : 'Web search returned no sources (answered from model knowledge)',
        durationMs
      });

      return { query, sources, instructionBlock };
    } catch (err) {
      const durationMs = Date.now() - started;
      console.warn('[WebSearchService] Web search failed gracefully:', err.message);
      emitStep({
        stepId,
        toolName: 'web_search',
        title: 'Web Search',
        status: 'error',
        message: `Web search unavailable (${err.message}) — answering from LLM knowledge.`,
        durationMs
      });

      return {
        query,
        sources: [],
        instructionBlock:
          `[WEB SEARCH UNAVAILABLE]\nWeb search could not be completed (${err.message}). Answer cleanly from your own knowledge and note that live web search was unavailable.`
      };
    }
  }
}

export const webSearchService = new WebSearchService();

