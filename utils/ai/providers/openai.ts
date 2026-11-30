/**
 * L1 · OpenAI 兼容端点（覆盖 DeepSeek / 千问 / 智谱 / Kimi / MiniMax / OpenAI / Grok / 文心 / 星火）
 */
import { KeeperError } from '@/utils/shared/errors';
import { postJson, withRetry } from '../http';
import type { ChatRequest, ChatResponse, Provider, ProviderCallContext } from '../types';

interface OpenAiBody {
  model: string;
  messages: { role: string; content: string }[];
  temperature: number;
  max_tokens: number;
  stream: false;
  response_format?: { type: 'json_object' };
}

interface OpenAiResp {
  choices?: { message?: { content?: string }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function trimSlash(s: string): string {
  return s.replace(/\/+$/, '');
}

export const openaiProvider: Provider = {
  kind: 'openai',

  async chat(req: ChatRequest, ctx: ProviderCallContext): Promise<ChatResponse> {
    const url = `${trimSlash(ctx.baseUrl)}/chat/completions`;
    const jsonMode = req.json && ctx.jsonMode !== false;

    const messages = [...req.messages];
    if (req.json && !jsonMode) {
      const sys = messages.find((m) => m.role === 'system');
      const guard = '只输出合法 JSON，不要 markdown 代码块，不要任何解释。';
      if (sys) sys.content = `${sys.content}\n${guard}`;
      else messages.unshift({ role: 'system', content: guard });
    }

    const body: OpenAiBody = {
      model: req.model,
      messages,
      temperature: req.temperature ?? 0.2,
      max_tokens: req.maxTokens ?? 2048,
      stream: false,
      ...(jsonMode ? { response_format: { type: 'json_object' as const } } : {}),
    };

    const started = Date.now();
    const res = await withRetry(() =>
      postJson(url, {
        headers: ctx.apiKey ? { Authorization: `Bearer ${ctx.apiKey}` } : {},
        body,
        timeoutMs: ctx.timeoutMs,
        signal: ctx.signal,
      }),
    );

    const data = res.json as OpenAiResp | null;
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') {
      throw new KeeperError('E_AI_BAD_JSON', 'AI 返回结构异常', data);
    }
    const finish = data?.choices?.[0]?.finish_reason;
    if (finish === 'content_filter') {
      throw new KeeperError('E_AI_CONTENT_FILTER', 'AI 拒绝了该内容');
    }

    return {
      text,
      model: req.model,
      usage: {
        in: data?.usage?.prompt_tokens ?? 0,
        out: data?.usage?.completion_tokens ?? 0,
      },
      latencyMs: Date.now() - started,
      finishReason:
        finish === 'stop' || finish === 'length' ? finish : finish ? 'unknown' : 'stop',
    };
  },
};
