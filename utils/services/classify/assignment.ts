/**
 * L3 · 手动分配（I2：唯一写入口，locked=true）
 */
import { KeeperError } from '@/utils/shared/errors';
import type { Assignment } from '@/utils/shared/types';
import { isoNow } from '@/utils/shared/util';
import * as assignRepo from '@/utils/db/repos/assignments';
import * as schemeRepo from '@/utils/db/repos/schemes';
import { broadcast } from '@/utils/messaging/ports';

/**
 * 点一下词条要变成什么（分类管理里「直接点文档上的词条」用）。
 *
 * - 已经在词条下 → 取消（再点一次就回到未分配）
 * - 多分类方案 → 追加
 * - 单分类方案 → 顶掉其它，只留这一个
 */
export function toggleCategoryIds(current: string[], categoryId: string, allowMulti: boolean): string[] {
  const ids = new Set(current.filter(Boolean));
  if (ids.has(categoryId)) {
    ids.delete(categoryId);
    return [...ids];
  }
  if (!allowMulti) return [categoryId];
  ids.add(categoryId);
  return [...ids];
}

export async function setAssignment(p: {
  schemeId: string;
  convIds: string[];
  categoryIds: string[];
  mode: 'replace' | 'add' | 'remove';
}): Promise<{ updated: number; locked: number }> {
  const scheme = await schemeRepo.get(p.schemeId);
  if (!scheme) throw new KeeperError('E_NOT_FOUND', '方案不存在');
  if (!p.convIds.length) throw new KeeperError('E_INVALID_ARG', '没有选中会话');

  if (!scheme.allowMulti && p.mode === 'add' && p.categoryIds.length > 1) {
    throw new KeeperError('E_INVALID_ARG', '当前方案为单分类，只能选择一个词条');
  }

  const now = isoNow();
  const next: Assignment[] = [];

  for (const convId of p.convIds) {
    const prev = await assignRepo.get(p.schemeId, convId);
    let ids: string[];

    if (p.mode === 'replace') {
      ids = [...new Set(p.categoryIds)];
    } else if (p.mode === 'add') {
      ids = [...new Set([...(prev?.categoryIds ?? []), ...p.categoryIds])];
      if (!scheme.allowMulti) ids = ids.slice(-1);
    } else {
      const remove = new Set(p.categoryIds);
      ids = (prev?.categoryIds ?? []).filter((id) => !remove.has(id));
    }

    next.push({
      id: `${p.schemeId}:${convId}`,
      schemeId: p.schemeId,
      convId,
      categoryIds: ids,
      source: 'manual',
      locked: true,
      assignedAt: now,
    });
  }

  await assignRepo.putMany(next);
  await broadcast('evt.db.changed', { stores: ['assignments'] });
  return { updated: next.length, locked: next.filter((a) => a.locked).length };
}

export async function unlockAssignment(p: { schemeId: string; convIds: string[] }): Promise<{ updated: number }> {
  const items = [];
  for (const convId of p.convIds) {
    const prev = await assignRepo.get(p.schemeId, convId);
    if (!prev) continue;
    items.push({ ...prev, locked: false });
  }
  await assignRepo.putMany(items);
  await broadcast('evt.db.changed', { stores: ['assignments'] });
  return { updated: items.length };
}

/** 把某词条下的会话整体迁移到另一组词条（合并词条用） */
export async function bulkApply(p: {
  schemeId: string;
  fromCategoryId: string;
  toCategoryIds: string[];
}): Promise<{ updated: number }> {
  const scheme = await schemeRepo.get(p.schemeId);
  if (!scheme) throw new KeeperError('E_NOT_FOUND', '方案不存在');
  if (p.fromCategoryId === '') throw new KeeperError('E_INVALID_ARG', '不能从「未分配」批量迁移');

  const affected = await assignRepo.listByScheme(p.schemeId, { categoryId: p.fromCategoryId });
  const now = isoNow();
  const next: Assignment[] = affected.map((a) => {
    const rest = a.categoryIds.filter((id) => id !== p.fromCategoryId);
    const merged = [...new Set([...rest, ...p.toCategoryIds])];
    return {
      ...a,
      categoryIds: scheme.allowMulti ? merged : merged.slice(0, 1),
      source: 'manual',
      locked: true,
      assignedAt: now,
    };
  });
  await assignRepo.putMany(next);
  await broadcast('evt.db.changed', { stores: ['assignments'] });
  return { updated: next.length };
}
