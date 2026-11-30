/**
 * L1 · attachments repo（只存元数据，不下载文件）
 */
import type { Attachment } from '@/utils/shared/types';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export async function listByConv(convId: string): Promise<Attachment[]> {
  return readTx(['attachments'], async (ctx) => {
    const idx = ctx.store('attachments').index('byConv');
    return reqAsPromise<Attachment[]>(idx.getAll(IDBKeyRange.only(convId)));
  });
}

export async function listByMessage(messageId: string): Promise<Attachment[]> {
  return readTx(['attachments'], async (ctx) => {
    const idx = ctx.store('attachments').index('byMessage');
    return reqAsPromise<Attachment[]>(idx.getAll(IDBKeyRange.only(messageId)));
  });
}

export async function replaceAll(convId: string, items: Attachment[]): Promise<void> {
  await writeTx(['attachments'], async (ctx) => {
    const store = ctx.store('attachments');
    const idx = store.index('byConv');
    const keys = await reqAsPromise<IDBValidKey[]>(idx.getAllKeys(IDBKeyRange.only(convId)));
    for (const k of keys) store.delete(k);
    for (const a of items) store.put(a);
  });
}

export async function deleteByConv(convIds: string[]): Promise<number> {
  if (!convIds.length) return 0;
  return writeTx(['attachments'], async (ctx) => {
    const store = ctx.store('attachments');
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

export async function countAll(): Promise<number> {
  return readTx(['attachments'], (ctx) => reqAsPromise<number>(ctx.store('attachments').count()));
}
