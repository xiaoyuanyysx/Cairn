/**
 * L1 · 模型价格表（元 / 百万 token）
 * 价格可配：ProviderConfig.models[].pricing 优先，缺省走这里。
 */
import type { ModelRef } from '@/utils/shared/types';

export const DEFAULT_PRICING: Record<string, { in: number; out: number }> = {
  'deepseek-chat': { in: 2, out: 8 },
  'deepseek-reasoner': { in: 4, out: 16 },
  'gpt-4o': { in: 18, out: 72 },
  'gpt-4o-mini': { in: 1, out: 4 },
  'gpt-5': { in: 20, out: 80 },
  'claude-sonnet': { in: 21, out: 105 },
  'claude-opus': { in: 110, out: 550 },
  'claude-haiku': { in: 6, out: 30 },
  'gemini-2.0-flash': { in: 0.7, out: 3 },
  'gemini-2.5': { in: 2, out: 12 },
  'qwen-plus': { in: 0.8, out: 2 },
  'glm-4-flash': { in: 0, out: 0 },
  'kimi-k2': { in: 4, out: 16 },
  // 本地模型无成本
  default: { in: 0, out: 0 },
};

/** 未知模型按 default 计算，避免成本显示成 NaN */
export function priceOf(modelId: string, models?: ModelRef[]): { in: number; out: number } {
  const custom = models?.find((m) => m.id === modelId)?.pricing;
  if (custom) return custom;
  const key = Object.keys(DEFAULT_PRICING).find((k) => modelId.includes(k));
  return key ? (DEFAULT_PRICING[key] ?? DEFAULT_PRICING.default)! : DEFAULT_PRICING.default!;
}

export function costOf(
  modelId: string,
  usage: { in: number; out: number },
  models?: ModelRef[],
): number {
  const p = priceOf(modelId, models);
  const cost = (usage.in / 1_000_000) * p.in + (usage.out / 1_000_000) * p.out;
  return Math.round(cost * 10_000) / 10_000;
}
