/**
 * L1 · Ollama 本地模型（/api/chat，无鉴权）
 * 也是意图 Level 1 与「完全离线」场景的唯一通道。
 */
import { KeeperError } from '@/utils/shared/errors';
import { postJson, withRetry } from '../http';
import type { ChatRequest, ChatResponse, Provider, ProviderCallContext } from '../types';

interface OllamaResp {
  message?: { content?: string };
  prompt_eval_count?: number;
  eval_count?: number;
  done_reason?: string;
}

export const ollamaProvider: Provider = {
  kind: 'ollama',

  async chat(req: ChatRequest, ctx: ProviderCallContext): Promise<ChatResponse> {
    const url = `${ctx.baseUrl.replace(/\/+$/, '')}/api/chat`;
    const started = Date.now();

    const res = await withRetry(() =>
      postJson(url, {
        headers: {},
        body: {
          model: req.model,
          messages: req.messages,
          stream: false,
          ...(req.json ? { format: 'json' } : {}),
          options: {
            temperature: req.temperature ?? 0.2,
            num_predict: req.maxTokens ?? 2048,
          },
        },
        // 本地模型首次加载可能较慢
        timeoutMs: Math.max(ctx.timeoutMs, 60_000),
        signal: ctx.signal,
      }),
    );

    const data = res.json as OllamaResp | null;
    const text = data?.message?.content;
    if (typeof text !== 'string') throw new KeeperError('E_AI_BAD_JSON', '本地模型返回结构异常', data);

    return {
      text,
      model: req.model,
      usage: { in: data?.prompt_eval_count ?? 0, out: data?.eval_count ?? 0 },
      latencyMs: Date.now() - started,
      finishReason: 'stop',
    };
  },
};
