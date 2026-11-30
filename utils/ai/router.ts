/**
 * L1 · Provider 路由 + 成本记账（INTERFACES §6.2）
 *
 * - tier → cheapModelId / defaultModelId
 * - 超时取 settings.ai.timeoutMs
 * - 无论成功失败都回调 onUsage，由服务层写 aiJobs
 * - 预算超限在发请求之前抛 E_AI_BUDGET_EXCEEDED
 */
import { KeeperError } from '@/utils/shared/errors';
import type { ProviderConfig, Settings } from '@/utils/shared/types';
import { BudgetGuard } from './budget';
import { costOf } from './pricing';
import type { AiClient, ChatRequest, ChatResponse, Provider } from './types';
import { openaiProvider } from './providers/openai';
import { anthropicProvider } from './providers/anthropic';
import { geminiProvider } from './providers/gemini';
import { ollamaProvider } from './providers/ollama';

const PROVIDERS: Record<ProviderConfig['kind'], Provider> = {
  openai: openaiProvider,
  anthropic: anthropicProvider,
  gemini: geminiProvider,
  ollama: ollamaProvider,
};

export interface AiUsageEvent {
  providerId: string;
  model: string;
  usage: { in: number; out: number };
  costEst: number;
  latencyMs: number;
  ok: boolean;
  error?: Error;
}

export interface AiRouterOptions {
  getSettings: () => Promise<Settings>;
  getApiKey: (providerId: string) => Promise<string | null>;
  onUsage?: (e: AiUsageEvent) => void | Promise<void>;
}

function parseRef(ref: string): { providerId: string; modelId: string } | null {
  const [providerId, ...rest] = ref.split('/');
  const modelId = rest.join('/');
  return providerId && modelId ? { providerId, modelId } : null;
}

export class AiRouter implements AiClient {
  constructor(private readonly opts: AiRouterOptions) {}

  private budgetFor(s: Settings): BudgetGuard {
    return new BudgetGuard({ daily: s.ai.budgetDaily, monthly: s.ai.budgetMonthly });
  }

  private pick(s: Settings, req: ChatRequest, tier?: 'default' | 'cheap'): { provider: ProviderConfig; modelId: string } {
    const refStr = tier === 'cheap' && s.ai.cheapModelId ? s.ai.cheapModelId : s.ai.defaultModelId;
    const ref = refStr ? parseRef(refStr) : null;

    if (ref) {
      const provider = s.ai.providers.find((p) => p.id === ref.providerId);
      if (provider) {
        return { provider, modelId: tier === 'cheap' ? ref.modelId : req.model || ref.modelId };
      }
    }

    const byModel = s.ai.providers.find((p) => p.models.some((m) => m.id === req.model));
    if (byModel) return { provider: byModel, modelId: req.model };

    const first = s.ai.providers[0];
    if (!first) throw new KeeperError('E_AI_NOT_CONFIGURED', '尚未配置 AI 服务');
    return { provider: first, modelId: req.model || first.models[0]?.id || '' };
  }

  async chat(req: ChatRequest, opts: { tier?: 'default' | 'cheap'; signal?: AbortSignal } = {}): Promise<ChatResponse> {
    const settings = await this.opts.getSettings();
    if (!settings.ai.providers.length) {
      throw new KeeperError('E_AI_NOT_CONFIGURED', '尚未配置 AI 服务');
    }

    const { provider, modelId } = this.pick(settings, req, opts.tier);
    if (!modelId) throw new KeeperError('E_AI_NOT_CONFIGURED', '未选择模型');

    const budget = this.budgetFor(settings);
    await budget.check();

    const apiKey = (await this.opts.getApiKey(provider.id)) ?? undefined;
    if (provider.kind !== 'ollama' && !apiKey) {
      throw new KeeperError('E_AI_AUTH', `请先填写 ${provider.label} 的 API Key`);
    }

    const impl = PROVIDERS[provider.kind];
    const started = Date.now();

    try {
      const res = await impl.chat(
        { ...req, model: modelId },
        {
          apiKey,
          baseUrl: provider.baseUrl,
          timeoutMs: settings.ai.timeoutMs,
          signal: opts.signal,
          jsonMode: true,
        },
      );

      const costEst = costOf(modelId, res.usage, provider.models);
      await budget.add(costEst);
      await this.opts.onUsage?.({
        providerId: provider.id,
        model: modelId,
        usage: res.usage,
        costEst,
        latencyMs: res.latencyMs,
        ok: true,
      });
      return res;
    } catch (e) {
      await this.opts.onUsage?.({
        providerId: provider.id,
        model: modelId,
        usage: { in: 0, out: 0 },
        costEst: 0,
        latencyMs: Date.now() - started,
        ok: false,
        error: e instanceof Error ? e : new Error(String(e)),
      });
      throw e;
    }
  }

  /** 连通性测试（设置页「测试连接」） */
  async test(providerId: string, modelId: string): Promise<{ ok: boolean; latencyMs: number; model: string; error?: Error }> {
    const settings = await this.opts.getSettings();
    const provider = settings.ai.providers.find((p) => p.id === providerId);
    if (!provider) throw new KeeperError('E_NOT_FOUND', 'Provider 不存在');

    const impl = PROVIDERS[provider.kind];
    const apiKey = (await this.opts.getApiKey(provider.id)) ?? undefined;
    const started = Date.now();
    try {
      const res = await impl.chat(
        {
          model: modelId,
          messages: [{ role: 'user', content: 'ping' }],
          maxTokens: 16,
          temperature: 0,
        },
        { apiKey, baseUrl: provider.baseUrl, timeoutMs: settings.ai.timeoutMs, jsonMode: false },
      );
      return { ok: true, latencyMs: res.latencyMs, model: res.model };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - started, model: modelId, error: e instanceof Error ? e : new Error(String(e)) };
    }
  }
}

/** 意图 Level 1 用：优先本地 ollama，其次廉价模型 */
export function makeLevel1Classifier(settings: Settings, router: AiRouter) {
  const local = settings.ai.providers.find((p) => p.kind === 'ollama');
  if (!settings.intent.level1 || !local) return null;
  const model = local.models[0]?.id;
  if (!model) return null;

  return async (query: string): Promise<string | null> => {
    try {
      const res = await router.chat(
        {
          model,
          messages: [
            { role: 'system', content: '你是路由器。判断用户这句话是在操作"他自己的本地文档"，还是在问通用知识。只输出 A 或 B。A = 关于用户的文档/会话（整理、分类、汇总、查找、统计）；B = 通用知识提问。' },
            { role: 'user', content: query },
          ],
          temperature: 0,
          maxTokens: 8,
        },
        { tier: 'cheap' },
      );
      return res.text;
    } catch {
      return null;
    }
  };
}
