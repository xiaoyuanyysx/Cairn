/**
 * L1 · Gemini 原生 generateContent
 */
import { KeeperError } from '@/utils/shared/errors';
import { postJson, withRetry } from '../http';
import type { ChatRequest, ChatResponse, Provider, ProviderCallContext } from '../types';

interface GeminiResp {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    finishReason?: string;
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

export const geminiProvider: Provider = {
  kind: 'gemini',

  async chat(req: ChatRequest, ctx: ProviderCallContext): Promise<ChatResponse> {
    const base = ctx.baseUrl.replace(/\/+$/, '');
    const url = `${base}/v1beta/models/${encodeURIComponent(req.model)}:generateContent?key=${encodeURIComponent(ctx.apiKey ?? '')}`;

    const system = req.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const contents = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));

    const started = Date.now();
    const res = await withRetry(() =>
      postJson(url, {
        headers: {},
        body: {
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          contents,
          generationConfig: {
            temperature: req.temperature ?? 0.2,
            maxOutputTokens: req.maxTokens ?? 2048,
            ...(req.json ? { responseMimeType: 'application/json' } : {}),
          },
        },
        timeoutMs: ctx.timeoutMs,
        signal: ctx.signal,
      }),
    );

    const data = res.json as GeminiResp | null;
    const parts = data?.candidates?.[0]?.content?.parts ?? [];
    const text = parts.map((p) => p.text ?? '').join('');
    if (!text) throw new KeeperError('E_AI_BAD_JSON', 'AI 返回结构异常', data);

    const finish = data?.candidates?.[0]?.finishReason;
    if (finish === 'SAFETY' || finish === 'RECITATION') {
      throw new KeeperError('E_AI_CONTENT_FILTER', 'AI 拒绝了该内容');
    }

    return {
      text,
      model: req.model,
      usage: {
        in: data?.usageMetadata?.promptTokenCount ?? 0,
        out: data?.usageMetadata?.candidatesTokenCount ?? 0,
      },
      latencyMs: Date.now() - started,
      finishReason: finish === 'MAX_TOKENS' ? 'length' : 'stop',
    };
  },
};
