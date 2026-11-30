/**
 * L1 · assignments repo
 * I2：`locked=true` 的分配只能由 assign.unlock / 手动覆盖流程改写。
 */
import type { Assignment } from '@/utils/shared/types';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

const byScheme = (schemeId: string) => IDBKeyRange.bound([schemeId, ''], [schemeId, '\uffff']);

export async function get(schemeId: string, convId: string): Promise<Assignment | null> {
  return readTx(['assignments'], async (ctx) => {
    const a = await reqAsPromise<Assignment | undefined>(
      ctx.store('assignments').index('bySchemeConv').get([schemeId, convId]),
    );
    return a ?? null;
  });
}

export async function listByScheme(
  schemeId: string,
  filter: { locked?: boolean; categoryId?: string } = {},
): Promise<Assignment[]> {
  return readTx(['assignments'], async (ctx) => {
    const items = await reqAsPromise<Assignment[]>(
      ctx.store('assignments').index('bySchemeConv').getAll(byScheme(schemeId)),
    );
    return items.filter((a) => {
      if (filter.locked !== undefined && a.locked !== filter.locked) return false;
      if (filter.categoryId !== undefined) {
        const hit =
          filter.categoryId === ''
            ? a.categoryIds.length === 0
            : a.categoryIds.includes(filter.categoryId);
        if (!hit) return false;
      }
      return true;
    });
  });
}

export async function putMany(items: Assignment[]): Promise<void> {
  if (!items.length) return;
  await writeTx(['assignments'], async (ctx) => {
    const store = ctx.store('assignments');
    for (const a of items) store.put(a);
  });
}

export async function remove(schemeId: string, convId: string): Promise<void> {
  await writeTx(['assignments'], async (ctx) => {
    await reqAsPromise(ctx.store('assignments').delete(`${schemeId}:${convId}`));
  });
}

export async function deleteByCategory(schemeId: string, categoryId: string): Promise<number> {
  return writeTx(['assignments'], async (ctx) => {
    const store = ctx.store('assignments');
    const items = await reqAsPromise<Assignment[]>(
      store.index('bySchemeConv').getAll(byScheme(schemeId)),
    );
    let n = 0;
    for (const a of items) {
      if (!a.categoryIds.includes(categoryId)) continue;
      const rest = a.categoryIds.filter((id) => id !== categoryId);
      if (rest.length === 0) store.delete(a.id);
      else store.put({ ...a, categoryIds: rest });
      n++;
    }
    return n;
  });
}

export async function deleteByConv(convIds: string[]): Promise<number> {
  if (!convIds.length) return 0;
  return writeTx(['assignments'], async (ctx) => {
    const store = ctx.store('assignments');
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

export async function deleteByScheme(schemeId: string): Promise<number> {
  return writeTx(['assignments'], async (ctx) => {
    const store = ctx.store('assignments');
    const keys = await reqAsPromise<IDBValidKey[]>(
      store.index('bySchemeConv').getAllKeys(byScheme(schemeId)),
    );
    for (const k of keys) store.delete(k);
    return keys.length;
  });
}

export async function countByCategory(schemeId: string, categoryId: string): Promise<number> {
  const items = await listByScheme(schemeId, { categoryId });
  return items.length;
}
