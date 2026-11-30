/**
 * L1 · derivedCache repo（词云 / AI 结果缓存）
 */
import type { DerivedCacheEntry } from '@/utils/shared/types';
import { isoNow } from '@/utils/shared/util';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export async function get<T>(key: string): Promise<DerivedCacheEntry<T> | null> {
  return readTx(['derivedCache'], async (ctx) => {
    const r = await reqAsPromise<DerivedCacheEntry<T> | undefined>(ctx.store('derivedCache').get(key));
    return r ?? null;
  });
}

export async function getFresh<T>(key: string, version: number, ttlMs: number): Promise<T | null> {
  const hit = await get<T>(key);
  if (!hit) return null;
  if (hit.version !== version) return null;
  if (Date.now() - new Date(hit.builtAt).getTime() > ttlMs) return null;
  return hit.value;
}

export async function put<T>(key: string, kind: string, value: T, version = 1): Promise<void> {
  await writeTx(['derivedCache'], async (ctx) => {
    const entry: DerivedCacheEntry<T> = { key, kind, value, builtAt: isoNow(), version };
    await reqAsPromise(ctx.store('derivedCache').put(entry));
  });
}

export async function remove(key: string): Promise<void> {
  await writeTx(['derivedCache'], async (ctx) => {
    await reqAsPromise(ctx.store('derivedCache').delete(key));
  });
}

export async function listByKind(kind: string): Promise<DerivedCacheEntry[]> {
  return readTx(['derivedCache'], (ctx) =>
    reqAsPromise<DerivedCacheEntry[]>(ctx.store('derivedCache').index('byKind').getAll(IDBKeyRange.only(kind))),
  );
}

export async function removeByKind(kind: string): Promise<number> {
  return writeTx(['derivedCache'], async (ctx) => {
    const store = ctx.store('derivedCache');
    const keys = await reqAsPromise<IDBValidKey[]>(
      store.index('byKind').getAllKeys(IDBKeyRange.only(kind)),
    );
    for (const k of keys) store.delete(k);
    return keys.length;
  });
}

export async function clearAll(): Promise<void> {
  await writeTx(['derivedCache'], async (ctx) => {
    await reqAsPromise(ctx.store('derivedCache').clear());
  });
}

/** 粗略估算缓存体积（诊断用） */
export async function approxBytes(): Promise<number> {
  const rows = await readTx(['derivedCache'], (ctx) =>
    reqAsPromise<DerivedCacheEntry[]>(ctx.store('derivedCache').getAll()),
  );
  return rows.reduce((n, r) => n + JSON.stringify(r.value ?? '').length * 2, 0);
}
