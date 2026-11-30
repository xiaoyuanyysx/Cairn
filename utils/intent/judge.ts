/**
 * L2 · Level 1 意图判定（本地小模型二分类）
 * prompt 固定，输出只解析 A / B；失败返回 null 由调用方保守处理。
 */
import type { IntentResult } from '@/utils/shared/api-types';
import { evaluateRules, mergeLevel1, needsLevel1 } from './rules';

export const INTENT_PROMPT_VERSION = 1;

export const INTENT_SYSTEM = `你是路由器。判断用户这句话是在操作"他自己的本地文档"，还是在问通用知识。
只输出 A 或 B。
A = 关于用户的文档/会话（整理、分类、汇总、查找、统计）
B = 通用知识提问`;

export type Level1Classifier = (query: string) => Promise<string | null>;

function parseVerdict(text: string | null): 'doc_task' | 'generic_qa' | null {
  if (!text) return null;
  const t = text.trim().toUpperCase();
  const hasA = /\bA\b|^A/.test(t);
  const hasB = /\bB\b|^B/.test(t);
  if (hasA && !hasB) return 'doc_task';
  if (hasB) return 'generic_qa';
  return null;
}

export interface JudgeOptions {
  enabled: boolean;
  level1: boolean;
  allowList: string[];
  /** 本地模型调用；未配置时传 null */
  classify?: Level1Classifier | null;
}

export async function judgeIntent(query: string, opts: JudgeOptions): Promise<IntentResult> {
  const base = evaluateRules(query, { enabled: opts.enabled, allowList: opts.allowList });
  if (!needsLevel1(base, opts.level1) || !opts.classify) return base;

  let raw: string | null = null;
  try {
    raw = await opts.classify(query);
  } catch {
    raw = null;
  }
  return mergeLevel1(base, parseVerdict(raw));
}
