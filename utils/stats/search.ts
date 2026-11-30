/**
 * L2 · 检索索引（倒排：term → convId[]）
 * 入库时对「标题 + 首轮提问 + 每条消息前 200 字」建词条；不引入 embedding。
 */
import type { SearchTerm } from '@/utils/shared/types';
import { tokenize } from './keywords';

const MAX_TERMS_PER_CONV = 120;
const SNIPPET_CHARS = 200;

export interface IndexInput {
  convId: string;
  title: string;
  firstQuery?: string;
  contents?: string[];
}

/** 生成待写入 searchTerms 的词条（标题权重更高） */
export function buildTerms(input: IndexInput): { term: string; weight: number }[] {
  const weights = new Map<string, number>();
  const add = (tokens: string[], weight: number) => {
    for (const t of tokens) {
      if (t.length > 20) continue;
      weights.set(t, Math.max(weights.get(t) ?? 0, weight));
    }
  };

  add(tokenize(input.title), 3);
  if (input.firstQuery) add(tokenize(input.firstQuery), 2);
  for (const c of input.contents ?? []) {
    add(tokenize(c.slice(0, SNIPPET_CHARS)), 1);
    if (weights.size > MAX_TERMS_PER_CONV * 2) break;
  }

  return [...weights.entries()]
    .map(([term, weight]) => ({ term, weight }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_TERMS_PER_CONV);
}

export function toSearchTerms(input: IndexInput): SearchTerm[] {
  return buildTerms(input).map((t) => ({ term: t.term, convId: input.convId, weight: t.weight }));
}

/** 查询分词（供 conv.list keyword 与 RAG 检索共用） */
export function queryTerms(query: string): string[] {
  return tokenize(query).slice(0, 10);
}

/** 从正文抽片段（RAG 引用展示） */
export function snippetOf(text: string, terms: string[], maxLen = 120): string {
  if (!text) return '';
  const flat = text.replace(/\s+/g, ' ').trim();
  const lower = flat.toLowerCase();
  let at = -1;
  for (const t of terms) {
    at = lower.indexOf(t.toLowerCase());
    if (at >= 0) break;
  }
  if (at < 0) return flat.slice(0, maxLen);
  const start = Math.max(0, at - 30);
  return `${start > 0 ? '…' : ''}${flat.slice(start, start + maxLen)}${start + maxLen < flat.length ? '…' : ''}`;
}

export interface SearchBackend {
  search(query: string, limit: number): Promise<{ convId: string; score: number }[]>;
}
