/**
 * L1 · askLog repo（插件内 AI 提问记录）
 *
 * 只支持「按时间倒序取最近 N 条 / 删单条 / 清空 / 裁剪」这几种用法：
 * 这张表是回看用的流水，不做分页游标（一次问答一条，几百条量级足够）。
 */
import type { AskRecord } from '@/utils/shared/types';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export async function put(record: AskRecord): Promise<void> {
  await writeTx(['askLog'], async (ctx) => {
    await reqAsPromise(ctx.store('askLog').put(record));
  });
}

export async function get(id: string): Promise<AskRecord | null> {
  return readTx(['askLog'], async (ctx) => {
    const row = await reqAsPromise<AskRecord | undefined>(ctx.store('askLog').get(id));
    return row ?? null;
  });
}

/** 最近的问答记录（createdAt 倒序） */
export async function recent(limit = 20): Promise<AskRecord[]> {
  return readTx(['askLog'], async (ctx) => {
    const all = await reqAsPromise<AskRecord[]>(ctx.store('askLog').getAll());
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, Math.max(1, limit));
  });
}

export async function count(): Promise<number> {
  return readTx(['askLog'], (ctx) => reqAsPromise<number>(ctx.store('askLog').count()));
}

export async function remove(id: string): Promise<boolean> {
  return writeTx(['askLog'], async (ctx) => {
    const store = ctx.store('askLog');
    const exists = await reqAsPromise<AskRecord | undefined>(store.get(id));
    if (!exists) return false;
    store.delete(id);
    return true;
  });
}

/**
 * 删会话时同步清掉指向它的提问记录。
 *
 * 没有 byConv 索引（不为它再升一次库版本）：这张表上限 500 条，
 * 全量扫一遍是微秒级，比多一个索引更省事。
 */
export async function removeByConv(convIds: string[]): Promise<number> {
  if (!convIds.length) return 0;
  const wanted = new Set(convIds);
  return writeTx(['askLog'], async (ctx) => {
    const store = ctx.store('askLog');
    const all = await reqAsPromise<AskRecord[]>(store.getAll());
    let n = 0;
    for (const r of all) {
      if (!wanted.has(r.convId)) continue;
      store.delete(r.id);
      n += 1;
    }
    return n;
  });
}

export async function clear(): Promise<number> {
  return writeTx(['askLog'], async (ctx) => {
    const store = ctx.store('askLog');
    const n = await reqAsPromise<number>(store.count());
    await reqAsPromise(store.clear());
    return n;
  });
}

/** 只保留最近 keep 条（默认 500：问答是流水，不设上限会无限长） */
export async function prune(keep = 500): Promise<number> {
  return writeTx(['askLog'], async (ctx) => {
    const store = ctx.store('askLog');
    const all = await reqAsPromise<AskRecord[]>(store.getAll());
    if (all.length <= keep) return 0;
    const sorted = all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const drop = sorted.slice(keep);
    for (const r of drop) store.delete(r.id);
    return drop.length;
  });
}
