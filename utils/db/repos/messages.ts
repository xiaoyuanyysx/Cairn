/**
 * L1 · messages repo
 * 主键 `convId:order`；替换时先按 convId 索引删除再批量 put（FR-C4 整体覆盖）。
 */
import type { Message } from '@/utils/shared/types';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

const ALL_ORDERS = (convId: string) =>
  IDBKeyRange.bound([convId, -Infinity], [convId, Infinity]);

export async function listByConv(convId: string): Promise<Message[]> {
  return readTx(['messages'], async (ctx) => {
    const idx = ctx.store('messages').index('byConvOrder');
    return reqAsPromise<Message[]>(idx.getAll(ALL_ORDERS(convId)));
  });
}

export async function listByConvIds(convIds: string[]): Promise<Map<string, Message[]>> {
  const out = new Map<string, Message[]>();
  if (!convIds.length) return out;
  return readTx(['messages'], async (ctx) => {
    const idx = ctx.store('messages').index('byConvOrder');
    for (const id of convIds) {
      out.set(id, await reqAsPromise<Message[]>(idx.getAll(ALL_ORDERS(id))));
    }
    return out;
  });
}

export async function replaceAll(convId: string, messages: Message[]): Promise<void> {
  await writeTx(['messages'], async (ctx) => {
    const store = ctx.store('messages');
    const idx = store.index('byConv');
    const oldKeys = await reqAsPromise<IDBValidKey[]>(idx.getAllKeys(IDBKeyRange.only(convId)));
    for (const k of oldKeys) store.delete(k);
    for (const m of messages) store.put(m);
  });
}

export async function countByConv(convId: string): Promise<number> {
  return readTx(['messages'], (ctx) =>
    reqAsPromise<number>(ctx.store('messages').index('byConv').count(IDBKeyRange.only(convId))),
  );
}

export async function countAll(): Promise<number> {
  return readTx(['messages'], (ctx) => reqAsPromise<number>(ctx.store('messages').count()));
}

export async function deleteByConv(convIds: string[]): Promise<number> {
  if (!convIds.length) return 0;
  return writeTx(['messages'], async (ctx) => {
    const store = ctx.store('messages');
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

/** 首轮提问（分类 prompt 用） */
export async function firstUserMessage(convId: string): Promise<Message | null> {
  return readTx(['messages'], async (ctx) => {
    const idx = ctx.store('messages').index('byConvOrder');
    const all = await reqAsPromise<Message[]>(idx.getAll(ALL_ORDERS(convId)));
    return all.find((m) => m.role === 'user') ?? all[0] ?? null;
  });
}
