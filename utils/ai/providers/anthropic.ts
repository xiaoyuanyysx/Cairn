/**
 * L1 · Anthropic 原生 messages
 */
import { KeeperError } from '@/utils/shared/errors';
import { postJson, withRetry } from '../http';
import type { ChatRequest, ChatResponse, Provider, ProviderCallContext } from '../types';

interface AnthropicResp {
  content?: { type: string; text?: string }[];
  usage?: { input_tokens?: number; output_tokens?: number };
  stop_reason?: string;
}

const API_VERSION = '2023-06-01';

export const anthropicProvider: Provider = {
  kind: 'anthropic',

  async chat(req: ChatRequest, ctx: ProviderCallContext): Promise<ChatResponse> {
    const url = `${ctx.baseUrl.replace(/\/+$/, '')}/v1/messages`;
    const system = req.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const messages = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role, content: m.content }));

    if (req.json) {
      messages.push({ role: 'assistant', content: '（只输出 JSON）' });
    }

    const started = Date.now();
    const res = await withRetry(() =>
      postJson(url, {
        headers: {
          'x-api-key': ctx.apiKey ?? '',
          'anthropic-version': API_VERSION,
        },
        body: {
          model: req.model,
          max_tokens: req.maxTokens ?? 2048,
          ...(system ? { system } : {}),
          messages,
          temperature: req.temperature ?? 0.2,
        },
        timeoutMs: ctx.timeoutMs,
        signal: ctx.signal,
      }),
    );

    const data = res.json as AnthropicResp | null;
    const text = data?.content?.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
    if (!text) throw new KeeperError('E_AI_BAD_JSON', 'AI 返回结构异常', data);

    if (data?.stop_reason === 'refusal') {
      throw new KeeperError('E_AI_CONTENT_FILTER', 'AI 拒绝了该内容');
    }

    return {
      text,
      model: req.model,
      usage: { in: data?.usage?.input_tokens ?? 0, out: data?.usage?.output_tokens ?? 0 },
      latencyMs: Date.now() - started,
      finishReason: data?.stop_reason === 'max_tokens' ? 'length' : 'stop',
    };
  },
};
