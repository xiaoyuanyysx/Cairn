/**
 * L1 · actionItems repo（AI 待办，不自动外发）
 */
import type { ActionItem, Page, PageQuery } from '@/utils/shared/types';
import { clamp } from '@/utils/shared/util';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export async function listByConv(convId: string): Promise<ActionItem[]> {
  return readTx(['actionItems'], async (ctx) =>
    reqAsPromise<ActionItem[]>(ctx.store('actionItems').index('byConv').getAll(IDBKeyRange.only(convId))),
  );
}

export async function putMany(items: ActionItem[]): Promise<void> {
  if (!items.length) return;
  await writeTx(['actionItems'], async (ctx) => {
    const store = ctx.store('actionItems');
    for (const it of items) store.put(it);
  });
}

export async function updateStatus(id: string, status: ActionItem['status']): Promise<ActionItem> {
  return writeTx(['actionItems'], async (ctx) => {
    const store = ctx.store('actionItems');
    const prev = await reqAsPromise<ActionItem | undefined>(store.get(id));
    if (!prev) throw new Error(`actionItem not found: ${id}`);
    const next = { ...prev, status };
    store.put(next);
    return next;
  });
}

export async function list(
  q: PageQuery<{ status?: ActionItem['status'] }> = {},
): Promise<Page<ActionItem>> {
  const limit = clamp(q.limit ?? 50, 1, 200);
  const all = await readTx(['actionItems'], (ctx) =>
    reqAsPromise<ActionItem[]>(ctx.store('actionItems').getAll()),
  );
  let rows = all.sort((a, b) => b.extractedAt.localeCompare(a.extractedAt));
  if (q.filter?.status) rows = rows.filter((a) => a.status === q.filter!.status);
  return { items: rows.slice(0, limit), nextCursor: null, total: rows.length };
}

export async function countByStatus(status: ActionItem['status']): Promise<number> {
  return readTx(['actionItems'], (ctx) =>
    reqAsPromise<number>(ctx.store('actionItems').index('byStatusExtracted').count(IDBKeyRange.bound([status, ''], [status, '\uffff']))),
  );
}

export async function deleteByConv(convIds: string[]): Promise<number> {
  if (!convIds.length) return 0;
  return writeTx(['actionItems'], async (ctx) => {
    const store = ctx.store('actionItems');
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
