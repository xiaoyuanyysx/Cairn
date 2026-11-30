/**
 * L3 · 分类方案与词条（INTERFACES §3.3.5 语义细则）
 */
import { KeeperError } from '@/utils/shared/errors';
import type { Category, Scheme } from '@/utils/shared/types';
import { isoNow } from '@/utils/shared/util';
import * as schemeRepo from '@/utils/db/repos/schemes';
import * as catRepo from '@/utils/db/repos/categories';
import * as assignRepo from '@/utils/db/repos/assignments';
import * as convRepo from '@/utils/db/repos/conversations';
import { broadcast } from '@/utils/messaging/ports';
import { patchSettings } from '@/utils/settings/store';

export async function listSchemes(): Promise<{ items: Scheme[]; activeId: string }> {
  const items = await schemeRepo.list();
  if (!items.length) {
    const created = await schemeRepo.ensureDefault();
    await patchSettings({ classify: { activeSchemeId: created.id } });
    return { items: [created], activeId: created.id };
  }
  const activeId = items.find((s) => s.isActive)?.id ?? items[0]!.id;
  return { items, activeId };
}

export async function createScheme(p: {
  name: string;
  fromSchemeId?: string;
  copyAssignments?: boolean;
}): Promise<Scheme> {
  const scheme = await schemeRepo.create({ name: p.name });

  if (p.fromSchemeId) {
    const cats = await catRepo.listByScheme(p.fromSchemeId);
    const map = new Map<string, string>();
    for (const c of cats) {
      const created = await catRepo.create({
        schemeId: scheme.id,
        name: c.name,
        note: c.note,
        color: c.color,
      });
      map.set(c.id, created.id);
    }
    // 只复制词表时，分配结果不带过来（PRD FR-K1）
    if (p.copyAssignments) {
      const assigns = await assignRepo.listByScheme(p.fromSchemeId);
      const next = assigns
        .map((a) => {
          const ids = a.categoryIds.map((id) => map.get(id)).filter((x): x is string => Boolean(x));
          if (!ids.length) return null;
          return {
            id: `${scheme.id}:${a.convId}`,
            schemeId: scheme.id,
            convId: a.convId,
            categoryIds: ids,
            source: a.source,
            locked: a.locked,
            ...(a.confidence !== undefined ? { confidence: a.confidence } : {}),
            assignedAt: isoNow(),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      await assignRepo.putMany(next);
    }
  }

  await broadcast('evt.db.changed', { stores: ['schemes', 'categories'] });
  return scheme;
}

export async function updateScheme(p: { id: string; name?: string; allowMulti?: boolean }): Promise<Scheme> {
  const prev = await schemeRepo.get(p.id);
  if (!prev) throw new KeeperError('E_NOT_FOUND', '方案不存在');
  const next: Scheme = {
    ...prev,
    ...(p.name !== undefined ? { name: p.name.trim() || prev.name } : {}),
    ...(p.allowMulti !== undefined ? { allowMulti: p.allowMulti } : {}),
  };
  await schemeRepo.put(next);
  await broadcast('evt.db.changed', { stores: ['schemes'] });
  return next;
}

export async function activateScheme(id: string): Promise<{ activeId: string }> {
  const scheme = await schemeRepo.get(id);
  if (!scheme) throw new KeeperError('E_NOT_FOUND', '方案不存在');
  await schemeRepo.setActive(id);
  await patchSettings({ classify: { activeSchemeId: id } });
  await broadcast('evt.db.changed', { stores: ['schemes'] });
  return { activeId: id };
}

/** 级联删 categories + assignments，不删会话 */
export async function deleteScheme(p: { id: string; confirm: true }): Promise<{ deleted: true }> {
  if (p.confirm !== true) throw new KeeperError('E_INVALID_ARG', '需要显式确认');
  const all = await schemeRepo.list();
  if (all.length <= 1) throw new KeeperError('E_INVALID_ARG', '至少保留一套分类方案');
  await assignRepo.deleteByScheme(p.id);
  await catRepo.deleteByScheme(p.id);
  await schemeRepo.remove(p.id);
  if (all.find((s) => s.id === p.id)?.isActive) {
    const rest = all.filter((s) => s.id !== p.id);
    if (rest[0]) await schemeRepo.setActive(rest[0].id);
  }
  await broadcast('evt.db.changed', { stores: ['schemes', 'categories', 'assignments'] });
  return { deleted: true };
}

/* ──────────────────────────── 词条 ──────────────────────────── */

export async function listCategories(schemeId: string): Promise<{ items: Category[] }> {
  return { items: await catRepo.listByScheme(schemeId) };
}

export async function createCategory(p: {
  schemeId: string;
  name: string;
  note?: string;
  color?: string;
}): Promise<Category> {
  const cat = await catRepo.create(p);
  await broadcast('evt.db.changed', { stores: ['categories'] });
  return cat;
}

export async function updateCategory(p: {
  id: string;
  name?: string;
  note?: string;
  color?: string;
}): Promise<Category> {
  const { id, ...patch } = p;
  const cat = await catRepo.update(id, patch);
  await broadcast('evt.db.changed', { stores: ['categories'] });
  return cat;
}

export async function reorderCategories(p: { schemeId: string; orderedIds: string[] }): Promise<{ items: Category[] }> {
  const items = await catRepo.reorder(p.schemeId, p.orderedIds);
  await broadcast('evt.db.changed', { stores: ['categories'] });
  return { items };
}

/** 影响面：先算后删（UI 二次确认后调用 delete） */
export async function categoryImpact(id: string): Promise<{ affected: number; samples: { convId: string; title: string }[] }> {
  const cat = await catRepo.get(id);
  if (!cat) throw new KeeperError('E_NOT_FOUND', '词条不存在');
  const assigns = await assignRepo.listByScheme(cat.schemeId, { categoryId: id });
  const convs = await convRepo.listByIds(assigns.slice(0, 5).map((a) => a.convId));
  return {
    affected: assigns.length,
    samples: convs.map((c) => ({ convId: c.id, title: c.title })),
  };
}

export async function deleteCategory(id: string): Promise<{ affected: number }> {
  const cat = await catRepo.get(id);
  if (!cat) return { affected: 0 };
  const affected = await assignRepo.deleteByCategory(cat.schemeId, id);
  await catRepo.remove(id);
  await broadcast('evt.db.changed', { stores: ['categories', 'assignments'] });
  return { affected };
}
