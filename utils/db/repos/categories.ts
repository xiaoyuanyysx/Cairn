/**
 * L1 · categories repo（词条；「未分配」不入表，见 INTERFACES §2.3）
 */
import { KeeperError } from '@/utils/shared/errors';
import type { Category } from '@/utils/shared/types';
import { uuid } from '@/utils/shared/util';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

const byScheme = (schemeId: string) => IDBKeyRange.bound([schemeId, -Infinity], [schemeId, Infinity]);

export async function listByScheme(schemeId: string): Promise<Category[]> {
  return readTx(['categories'], async (ctx) => {
    const idx = ctx.store('categories').index('bySchemeOrder');
    return reqAsPromise<Category[]>(idx.getAll(byScheme(schemeId)));
  });
}

export async function get(id: string): Promise<Category | null> {
  return readTx(['categories'], async (ctx) => {
    const c = await reqAsPromise<Category | undefined>(ctx.store('categories').get(id));
    return c ?? null;
  });
}

export async function put(category: Category): Promise<void> {
  await writeTx(['categories'], async (ctx) => {
    await reqAsPromise(ctx.store('categories').put(category));
  });
}

export async function create(input: {
  schemeId: string;
  name: string;
  note?: string;
  color?: string;
}): Promise<Category> {
  return writeTx(['categories'], async (ctx) => {
    const store = ctx.store('categories');
    const existing = await reqAsPromise<Category[]>(
      store.index('bySchemeOrder').getAll(byScheme(input.schemeId)),
    );
    const name = input.name.trim();
    if (!name) throw new KeeperError('E_INVALID_ARG', '词条名称不能为空');
    if (existing.some((c) => c.name === name)) {
      throw new KeeperError('E_DUPLICATE_KEY', '该方案下已有同名词条');
    }
    const cat: Category = {
      id: uuid(),
      schemeId: input.schemeId,
      name,
      note: input.note,
      color: input.color ?? '#5B8FF9',
      order: existing.length,
    };
    store.put(cat);
    return cat;
  });
}

export async function update(
  id: string,
  patch: Partial<Pick<Category, 'name' | 'note' | 'color'>>,
): Promise<Category> {
  return writeTx(['categories'], async (ctx) => {
    const store = ctx.store('categories');
    const prev = await reqAsPromise<Category | undefined>(store.get(id));
    if (!prev) throw new KeeperError('E_NOT_FOUND', '词条不存在');
    const next: Category = { ...prev, ...patch };
    if (patch.name !== undefined) {
      const siblings = await reqAsPromise<Category[]>(
        store.index('bySchemeOrder').getAll(byScheme(prev.schemeId)),
      );
      if (siblings.some((c) => c.id !== id && c.name === patch.name)) {
        throw new KeeperError('E_DUPLICATE_KEY', '该方案下已有同名词条');
      }
    }
    store.put(next);
    return next;
  });
}

export async function reorder(schemeId: string, orderedIds: string[]): Promise<Category[]> {
  return writeTx(['categories'], async (ctx) => {
    const store = ctx.store('categories');
    const items = await reqAsPromise<Category[]>(
      store.index('bySchemeOrder').getAll(byScheme(schemeId)),
    );
    const map = new Map(items.map((c) => [c.id, c]));
    const next: Category[] = [];
    orderedIds.forEach((id, i) => {
      const c = map.get(id);
      if (c) {
        const updated = { ...c, order: i };
        store.put(updated);
        next.push(updated);
        map.delete(id);
      }
    });
    // 未出现在 orderedIds 的补在后面，避免丢词条
    let i = next.length;
    for (const rest of map.values()) {
      const updated = { ...rest, order: i++ };
      store.put(updated);
      next.push(updated);
    }
    return next;
  });
}

export async function remove(id: string): Promise<void> {
  await writeTx(['categories'], async (ctx) => {
    await reqAsPromise(ctx.store('categories').delete(id));
  });
}

export async function deleteByScheme(schemeId: string): Promise<number> {
  return writeTx(['categories'], async (ctx) => {
    const store = ctx.store('categories');
    const keys = await reqAsPromise<IDBValidKey[]>(
      store.index('bySchemeName').getAllKeys(byScheme(schemeId)),
    );
    for (const k of keys) store.delete(k);
    return keys.length;
  });
}

export async function countByScheme(schemeId: string): Promise<number> {
  return readTx(['categories'], (ctx) =>
    reqAsPromise<number>(ctx.store('categories').index('bySchemeName').count(byScheme(schemeId))),
  );
}
