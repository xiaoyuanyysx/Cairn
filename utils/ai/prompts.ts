/**
 * L1 · 提示词契约（INTERFACES §7.4）
 * 三处 prompt 都必须有版本号，且版本号进入 AI 缓存 key。
 */
import type { Category, Conversation } from '@/utils/shared/types';
import { LIMITS } from '@/utils/shared/constants';
import { truncateGrapheme } from '@/utils/shared/util';

export const PROMPT_VERSION = {
  CLASSIFY: 2,
  SUMMARY: 1,
  ACTION_ITEMS: 1,
  ASK: 1,
  SUGGEST: 1,
} as const;

export const CLASSIFY_SYSTEM = `你是文档分类器。只能从给定词表中选择，不得创造新分类。
词条后面的「判定说明」是用户给定的边界：按它判断，不要只按名字猜。
输出严格 JSON，无 markdown、无解释。`;

export const SUMMARY_MAP_SYSTEM = `你是对话摘要器。把给定片段压缩为要点，输出严格 JSON：
{"summary":"…","keywords":["…"]}`;

export const SUMMARY_REDUCE_SYSTEM = `你是摘要合并器。把多段摘要合并为一段不超过 200 字的总体摘要，并给出 5 个关键词。
输出严格 JSON：{"summary":"…","keywords":["…","…"]}`;

export const ACTION_ITEMS_SYSTEM = `你是待办提取器。只提取明确的可执行事项，忽略寒暄与背景描述。
dueHint 只抄原文中的时间线索（如"下周三"），不要推断具体日期。
输出严格 JSON：{"items":[{"text":"…","dueHint":"…"}]}`;

export const ASK_SYSTEM = `你是本地知识库助手。只能依据给出的会话片段回答，不得编造。
若片段不足以回答，明确说明"资料中没有相关内容"。
回答末尾用 [1] [2] 标注引用的片段序号。`;

export const SUGGEST_SYSTEM = `你是分类方案设计助手。根据用户会话样本，给出 5–8 个互斥的分类词条。
输出严格 JSON：{"categories":[{"name":"…","note":"…"}]}`;

/* ──────────────────────────── 分类 ──────────────────────────── */

export interface ClassifyItem {
  convId: string;
  title: string;
  query?: string;
}

export function buildClassifyPrompt(
  categories: Category[],
  items: ClassifyItem[],
): { system: string; user: string; maxTokens: number } {
  // 词条的「详情」是用户手写的边界说明（收什么 / 不收什么），比名字更能约束模型
  const vocab = categories
    .map((c) => {
      const desc = c.note ? truncateGrapheme(c.note, LIMITS.CLASSIFY_NOTE_MAX, '') : '';
      return desc ? `- ${c.name} — 判定说明：${desc}` : `- ${c.name}`;
    })
    .join('\n');

  const rows = items
    .map((it, i) => {
      const title = truncateGrapheme(it.title, LIMITS.CLASSIFY_TITLE_MAX);
      const q = it.query ? ` 提问=${truncateGrapheme(it.query.replace(/\s+/g, ' '), LIMITS.CLASSIFY_QUERY_MAX)}` : '';
      return `${i + 1}. id=${it.convId} 标题=${title}${q}`;
    })
    .join('\n');

  const user = `【词表】
${vocab}

【待分类会话】
${rows}

【输出格式】
{"results":[{"convId":"c1","categories":["工作"],"confidence":0.86}]}
confidence 为 0–1；categories 必须来自词表；不确定时给空数组。`;

  return {
    system: CLASSIFY_SYSTEM,
    user,
    maxTokens: Math.min(1200, items.length * 60 + 120),
  };
}

export interface ClassifyResultItem {
  convId: string;
  categoryNames: string[];
  confidence: number;
}

/** 严格解析：剥离 ```json 包裹；只保留词表内词条（I10） */
export function parseClassifyResult(text: string, allowedNames: string[]): ClassifyResultItem[] {
  const json = extractJson(text);
  if (!json || typeof json !== 'object') return [];
  const results = (json as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const allowed = new Set(allowedNames);

  const out: ClassifyResultItem[] = [];
  for (const r of results) {
    const item = r as { convId?: unknown; categories?: unknown; confidence?: unknown };
    if (typeof item.convId !== 'string') continue;
    const names = Array.isArray(item.categories)
      ? item.categories.filter((n): n is string => typeof n === 'string' && allowed.has(n))
      : [];
    const confidence = typeof item.confidence === 'number' ? Math.min(1, Math.max(0, item.confidence)) : 0;
    out.push({ convId: item.convId, categoryNames: names, confidence });
  }
  return out;
}

/* ──────────────────────────── 摘要 ──────────────────────────── */

export interface SummaryResult {
  summary: string;
  keywords: string[];
}

export function buildSummaryMapPrompt(chunk: string, title: string): { system: string; user: string } {
  return {
    system: SUMMARY_MAP_SYSTEM,
    user: `会话标题：${title}\n\n片段：\n${chunk.slice(0, 6000)}`,
  };
}

export function buildSummaryReducePrompt(parts: SummaryResult[], title: string): { system: string; user: string } {
  return {
    system: SUMMARY_REDUCE_SYSTEM,
    user: `会话标题：${title}\n\n各段摘要：\n${parts.map((p, i) => `${i + 1}. ${p.summary}`).join('\n')}`,
  };
}

export function parseSummary(text: string): SummaryResult | null {
  const json = extractJson(text);
  if (!json || typeof json !== 'object') return null;
  const o = json as { summary?: unknown; keywords?: unknown };
  if (typeof o.summary !== 'string') return null;
  return {
    summary: o.summary.slice(0, 600),
    keywords: Array.isArray(o.keywords)
      ? o.keywords.filter((k): k is string => typeof k === 'string').slice(0, 8)
      : [],
  };
}

/* ──────────────────────────── 待办 ──────────────────────────── */

export interface ActionItemResult {
  text: string;
  dueHint?: string;
}

export function buildActionItemsPrompt(conv: Conversation, transcript: string): { system: string; user: string } {
  return {
    system: ACTION_ITEMS_SYSTEM,
    user: `会话标题：${conv.title}\n\n对话内容：\n${transcript.slice(0, 8000)}`,
  };
}

export function parseActionItems(text: string): ActionItemResult[] {
  const json = extractJson(text);
  if (!json || typeof json !== 'object') return [];
  const items = (json as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  return items
    .map((raw) => {
      const it = raw as { text?: unknown; dueHint?: unknown };
      if (typeof it.text !== 'string' || !it.text.trim()) return null;
      return {
        text: it.text.trim().slice(0, 200),
        ...(typeof it.dueHint === 'string' && it.dueHint.trim() ? { dueHint: it.dueHint.trim().slice(0, 40) } : {}),
      };
    })
    .filter((x): x is ActionItemResult => x !== null)
    .slice(0, 12);
}

/* ──────────────────────────── 问答（RAG） ──────────────────────────── */

export function buildAskPrompt(
  query: string,
  contexts: { title: string; text: string }[],
): { system: string; user: string } {
  const blocks = contexts
    .map((c, i) => `[${i + 1}] 会话：${c.title}\n${c.text.slice(0, 1500)}`)
    .join('\n\n---\n\n');
  return {
    system: ASK_SYSTEM,
    user: `问题：${query}\n\n参考片段：\n${blocks || '（无）'}`,
  };
}

export function buildSuggestPrompt(samples: { title: string; query?: string }[]): { system: string; user: string } {
  return {
    system: SUGGEST_SYSTEM,
    user: samples
      .map((s, i) => `${i + 1}. ${s.title}${s.query ? ` — ${s.query.slice(0, 120)}` : ''}`)
      .join('\n'),
  };
}

export function parseSuggestCategories(text: string): { name: string; note?: string }[] {
  const json = extractJson(text);
  if (!json || typeof json !== 'object') return [];
  const cats = (json as { categories?: unknown }).categories;
  if (!Array.isArray(cats)) return [];
  return cats
    .map((raw) => {
      const c = raw as { name?: unknown; note?: unknown };
      if (typeof c.name !== 'string' || !c.name.trim()) return null;
      return {
        name: c.name.trim().slice(0, 20),
        ...(typeof c.note === 'string' && c.note.trim() ? { note: c.note.trim().slice(0, 200) } : {}),
      };
    })
    .filter((x): x is { name: string; note?: string } => x !== null)
    .slice(0, 10);
}

/* ──────────────────────────── 工具 ──────────────────────────── */

/** 剥离 ```json 包裹并解析；失败返回 null（由调用方降温度重试） */
export function extractJson(text: string): unknown {
  if (!text) return null;
  let s = text.trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = (fence[1] ?? '').trim();
  try {
    return JSON.parse(s);
  } catch {
    // 尝试截取第一个 { 到最后一个 }
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(s.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}
