/**
 * L1 · schemes repo（分类方案）
 */
import type { Scheme } from '@/utils/shared/types';
import { isoNow, uuid } from '@/utils/shared/util';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export async function list(): Promise<Scheme[]> {
  return readTx(['schemes'], async (ctx) => {
    const items = await reqAsPromise<Scheme[]>(ctx.store('schemes').getAll());
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  });
}

export async function get(id: string): Promise<Scheme | null> {
  return readTx(['schemes'], async (ctx) => {
    const s = await reqAsPromise<Scheme | undefined>(ctx.store('schemes').get(id));
    return s ?? null;
  });
}

export async function active(): Promise<Scheme | null> {
  return readTx(['schemes'], async (ctx) => {
    const items = await reqAsPromise<Scheme[]>(ctx.store('schemes').getAll());
    return items.find((s) => s.isActive) ?? items[0] ?? null;
  });
}

export async function put(scheme: Scheme): Promise<void> {
  await writeTx(['schemes'], async (ctx) => {
    await reqAsPromise(ctx.store('schemes').put(scheme));
  });
}

export async function create(input: {
  name: string;
  allowMulti?: boolean;
  promptVersion?: number;
  isActive?: boolean;
}): Promise<Scheme> {
  return writeTx(['schemes'], async (ctx) => {
    const store = ctx.store('schemes');
    const all = await reqAsPromise<Scheme[]>(store.getAll());
    const scheme: Scheme = {
      id: uuid(),
      name: input.name.trim() || '分类一',
      isActive: input.isActive ?? all.length === 0,
      allowMulti: input.allowMulti ?? false,
      promptVersion: input.promptVersion ?? 1,
      createdAt: isoNow(),
    };
    if (scheme.isActive) {
      for (const s of all) if (s.isActive) store.put({ ...s, isActive: false });
    }
    store.put(scheme);
    return scheme;
  });
}

export async function setActive(id: string): Promise<void> {
  await writeTx(['schemes'], async (ctx) => {
    const store = ctx.store('schemes');
    const all = await reqAsPromise<Scheme[]>(store.getAll());
    for (const s of all) store.put({ ...s, isActive: s.id === id });
  });
}

export async function remove(id: string): Promise<void> {
  await writeTx(['schemes'], async (ctx) => {
    await reqAsPromise(ctx.store('schemes').delete(id));
  });
}

/** 首启默认方案「分类一」 */
export async function ensureDefault(): Promise<Scheme> {
  const exists = await active();
  if (exists) return exists;
  return create({ name: '分类一', allowMulti: false });
}
