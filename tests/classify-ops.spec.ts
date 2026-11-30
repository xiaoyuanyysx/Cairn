/**
 * 分类管理 · 点文档上的词条直接归档
 *
 * 这里只测「点一下要变成什么」的纯逻辑：界面点选、批量追加都按这个口径算，
 * 免得单分类 / 多分类两种方案在 UI 上各写一套判断。
 */
import { describe, expect, it } from 'vitest';
import { toggleCategoryIds } from '@/utils/services/classify/assignment';

describe('toggleCategoryIds', () => {
  it('多分类：没归过就追加', () => {
    expect(toggleCategoryIds([], 'a', true)).toEqual(['a']);
    expect(toggleCategoryIds(['a'], 'b', true)).toEqual(['a', 'b']);
  });

  it('多分类：再点一次同一个词条就取消', () => {
    expect(toggleCategoryIds(['a', 'b'], 'a', true)).toEqual(['b']);
  });

  it('取消最后一个词条 = 回到未分类', () => {
    expect(toggleCategoryIds(['a'], 'a', true)).toEqual([]);
    expect(toggleCategoryIds(['a'], 'a', false)).toEqual([]);
  });

  it('单分类：点第二个词条会顶掉原来那个', () => {
    expect(toggleCategoryIds(['a'], 'b', false)).toEqual(['b']);
  });

  it('空 id（未分配的占位）不会被带进归档', () => {
    expect(toggleCategoryIds(['', 'a'], 'b', true)).toEqual(['a', 'b']);
  });
});
