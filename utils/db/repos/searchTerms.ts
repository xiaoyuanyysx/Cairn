/**
 * L1 · searchTerms repo（倒排索引，供关键词跳转与 RAG 召回）
 */
import type { SearchTerm } from '@/utils/shared/types';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export async function indexConv(convId: string, terms: { term: string; weight: number }[]): Promise<void> {
  await writeTx(['searchTerms'], async (ctx) => {
    const store = ctx.store('searchTerms');
    // 先删旧词条，避免更新会话后残留
    const oldKeys = await reqAsPromise<IDBValidKey[]>(
      store.index('byConv').getAllKeys(IDBKeyRange.only(convId)),
    );
    for (const k of oldKeys) store.delete(k);
    for (const t of terms) {
      const term = t.term.toLowerCase();
      if (!term || term.length > 40) continue;
      store.put({ term, convId, weight: t.weight } satisfies SearchTerm);
    }
  });
}

export async function deleteByConv(convIds: string[]): Promise<number> {
  if (!convIds.length) return 0;
  return writeTx(['searchTerms'], async (ctx) => {
    const store = ctx.store('searchTerms');
    const idx = store.index('byConv');
    let n = 0;
    for (const convId of convIds) {
      const keys = await reqAsPromise<IDBValidKey[]>(idx.getAllKeys(IDBKeyRange.only(convId)));
      for (const k of keys) store.delete(k);
      n += keys.length;
    }
    return n;
  });
}

export async function query(term: string, limit = 200): Promise<string[]> {
  const t = term.toLowerCase().trim();
  if (!t) return [];
  return readTx(['searchTerms'], async (ctx) => {
    const index = ctx.store('searchTerms').index('byTerm');
    let keys = await reqAsPromise<IDBValidKey[]>(index.getAllKeys(IDBKeyRange.only(t)));

    // 索引里的 term 可能更长（索引「部署方案」，查询「部署」）：
    // 精确匹配不到就退化为前缀匹配。反过来「查询词更长」由调用方分词解决。
    if (!keys.length) {
      keys = await reqAsPromise<IDBValidKey[]>(
        index.getAllKeys(IDBKeyRange.bound(t, `${t}\uffff`)),
      );
    }
    return keys.slice(0, limit).map((k) => String(Array.isArray(k) ? k[1] : k));
  });
}

export async function countAll(): Promise<number> {
  return readTx(['searchTerms'], (ctx) => reqAsPromise<number>(ctx.store('searchTerms').count()));
}

export async function clearAll(): Promise<void> {
  await writeTx(['searchTerms'], async (ctx) => {
    await reqAsPromise(ctx.store('searchTerms').clear());
  });
}
