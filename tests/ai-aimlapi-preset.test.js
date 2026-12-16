import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const backgroundJs = readFileSync(resolve(repo, 'background.js'), 'utf8');

function sseResponse(text) {
  const body = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
  const bytes = new TextEncoder().encode(body);
  let sent = false;
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true, value: undefined };
          sent = true;
          return { done: false, value: bytes };
        },
      }),
    },
  };
}

function loadBackground() {
  const calls = [];
  const context = {
    chrome: {
      runtime: { onMessage: { addListener() {} } },
      storage: { sync: { get: async () => ({}) }, local: { get: async () => ({}) } },
    },
    fetch: async (url, options = {}) => {
      calls.push({ url, headers: { ...(options.headers || {}) } });
      if (String(url).endsWith('/models')) return { ok: true, status: 200, json: async () => ({ data: [] }) };
      return sseResponse('第一条评论\n第二条评论');
    },
    URL,
    AbortController,
    TextDecoder,
    setTimeout,
    clearTimeout,
    console,
  };
  vm.createContext(context);
  vm.runInContext(backgroundJs, context);
  return { context, calls };
}

describe('AI/ML API OpenAI-compatible preset', () => {
  it('fills the AI/ML API base URL and model when only the platform is stored', () => {
    const { context } = loadBackground();
    const config = context.normalizeConfig({ aiProvider: 'openai-compatible', aiOpenAIPlatform: 'aimlapi' }, { xvmAiApiKey: 'test-key' });
    expect(config.platform).toBe('aimlapi');
    expect(config.baseUrl).toBe('https://api.aimlapi.com/v1');
    expect(config.model).toBe('openai/gpt-4o-mini');
  });

  it('adds AI/ML API as an opt-in preset and keeps X Grok / OpenAI as defaults', () => {
    const { context } = loadBackground();
    expect(context.getPlatformPreset('aimlapi').label).toBe('AI/ML API');
    const fresh = context.normalizeConfig({}, {});
    expect(fresh.provider).toBe('x-grok');
    expect(fresh.platform).toBe('openai');
    expect(fresh.baseUrl).toBe('https://api.openai.com/v1');
    const openrouter = context.normalizeConfig({ aiProvider: 'openai-compatible', aiOpenAIPlatform: 'openrouter' }, {});
    expect(openrouter.baseUrl).toBe('https://openrouter.ai/api/v1');
  });

  it('allows only the exact https://api.aimlapi.com/v1 base URL', () => {
    const { context } = loadBackground();
    expect(context.assertAllowedOpenAIBaseUrl('https://api.aimlapi.com/v1/')).toBe('https://api.aimlapi.com/v1');
    for (const bad of [
      'http://api.aimlapi.com/v1',
      'https://api.aimlapi.com.evil.example/v1',
      'https://api.aimlapi.com/v1evil',
      'https://evil.example/api.aimlapi.com/v1',
      'https://aimlapi.com/v1',
      'https://api.aimlapi.com@evil.example/v1',
    ]) {
      expect(() => context.assertAllowedOpenAIBaseUrl(bad), bad).toThrow();
    }
  });

  it('sends the API key as Bearer only to api.aimlapi.com, without OpenRouter headers', async () => {
    const { context, calls } = loadBackground();
    const config = context.normalizeConfig({ aiProvider: 'openai-compatible', aiOpenAIPlatform: 'aimlapi', aiReplyCount: 2 }, { xvmAiApiKey: 'test-key' });
    const comments = await context.generateWithOpenAICompatible(config, { tweetText: 'hello', promptTemplate: '[推文内容]' });
    expect(Array.from(comments)).toEqual(['第一条评论', '第二条评论']);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).host).toBe('api.aimlapi.com');
    expect(calls[0].url).toBe('https://api.aimlapi.com/v1/chat/completions');
    expect(calls[0].headers.authorization).toBe('Bearer test-key');
    expect(calls[0].headers['x-title']).toBeUndefined();

    await context.testOpenAICompatible(config);
    expect(calls[1].url).toBe('https://api.aimlapi.com/v1/models');
  });

  it('never sends the key when the stored AI/ML API base URL points to another host', async () => {
    const { context, calls } = loadBackground();
    const good = context.normalizeConfig({ aiProvider: 'openai-compatible', aiOpenAIPlatform: 'aimlapi' }, { xvmAiApiKey: 'test-key' });
    await context.testOpenAICompatible(good);
    expect(calls.map((c) => new URL(c.url).host)).toEqual(['api.aimlapi.com']);
    calls.length = 0;
    const config = context.normalizeConfig(
      { aiProvider: 'openai-compatible', aiOpenAIPlatform: 'aimlapi', aiBaseUrl: 'https://api.aimlapi.com.evil.example/v1' },
      { xvmAiApiKey: 'test-key' },
    );
    await expect(context.generateWithOpenAICompatible(config, { tweetText: 'hello' })).rejects.toThrow();
    await expect(context.testOpenAICompatible(config)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});
