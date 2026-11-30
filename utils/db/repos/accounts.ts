/**
 * L1 · accounts repo
 */
import type { Account, SiteKey } from '@/utils/shared/types';
import { isoNow } from '@/utils/shared/util';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export async function get(id: string): Promise<Account | null> {
  return readTx(['accounts'], async (ctx) => {
    const a = await reqAsPromise<Account | undefined>(ctx.store('accounts').get(id));
    return a ?? null;
  });
}

export async function listBySite(site: SiteKey): Promise<Account[]> {
  return readTx(['accounts'], async (ctx) => {
    const items = await reqAsPromise<Account[]>(
      ctx.store('accounts').index('bySite').getAll(IDBKeyRange.only(site)),
    );
    return items.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  });
}

export async function listAll(): Promise<Account[]> {
  return readTx(['accounts'], (ctx) => reqAsPromise<Account[]>(ctx.store('accounts').getAll()));
}

export async function put(account: Account): Promise<void> {
  await writeTx(['accounts'], async (ctx) => {
    await reqAsPromise(ctx.store('accounts').put(account));
  });
}

/** 探测到账号时调用：已存在则只更新 lastSeenAt / displayName */
export async function upsertDetected(
  account: Omit<Account, 'detectedAt' | 'lastSeenAt'> & { detectedAt?: string },
): Promise<Account> {
  return writeTx(['accounts'], async (ctx) => {
    const store = ctx.store('accounts');
    const prev = await reqAsPromise<Account | undefined>(store.get(account.id));
    const now = isoNow();
    const next: Account = {
      ...account,
      detectedAt: prev?.detectedAt ?? account.detectedAt ?? now,
      lastSeenAt: now,
    };
    store.put(next);
    return next;
  });
}

/**
 * 刷新站点下所有账号的登录态。
 * 探测到「明确的登录按钮」时用来清掉过期的「已登录」，避免登出后还挂着账号名。
 */
export async function setLoggedIn(site: SiteKey, value: boolean): Promise<number> {
  return writeTx(['accounts'], async (ctx) => {
    const store = ctx.store('accounts');
    const rows = await reqAsPromise<Account[]>(
      store.index('bySite').getAll(IDBKeyRange.only(site)),
    );
    let n = 0;
    for (const a of rows) {
      if (a.isLoggedIn === value) continue;
      store.put({ ...a, isLoggedIn: value });
      n += 1;
    }
    return n;
  });
}

export async function removeMany(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  return writeTx(['accounts'], async (ctx) => {
    const store = ctx.store('accounts');
    for (const id of ids) store.delete(id);
    return ids.length;
  });
}

export async function removeBySite(site: SiteKey): Promise<number> {
  return writeTx(['accounts'], async (ctx) => {
    const store = ctx.store('accounts');
    const keys = await reqAsPromise<IDBValidKey[]>(
      store.index('bySite').getAllKeys(IDBKeyRange.only(site)),
    );
    for (const k of keys) store.delete(k);
    return keys.length;
  });
}
