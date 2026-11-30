import { describe, expect, it } from 'vitest';
import type { Conversation } from '@/utils/shared/types';
import { SITE_TABLE } from '@/utils/shared/constants';
import {
  ACCOUNTS_FILE,
  MANIFEST_FILE,
  buildFileName,
  convRelPath,
  siteFolderName,
  withConflictSuffix,
} from '@/utils/export/naming';

function conv(patch: Partial<Conversation> = {}): Conversation {
  return {
    id: 'c1',
    site: 'deepseek',
    accountId: 'acc1',
    remoteId: 'abcdef123456',
    title: '关于扩展打包的讨论',
    url: 'https://chat.deepseek.com/a/chat/s/abcdef123456',
    lastMessageAt: '2025-11-20T10:30:00+08:00',
    messageCount: 4,
    charCount: 1234,
    contentHash: 'h',
    sourceDeleted: false,
    partial: false,
    adapterVersion: 1,
    capturedAt: '2025-11-20T10:31:00+08:00',
    updatedAt: '2025-11-20T10:31:00+08:00',
    ...patch,
  };
}

describe('buildFileName', () => {
  it('格式为 标题_最后对话日期_时间.md', () => {
    expect(buildFileName(conv())).toBe('关于扩展打包的讨论_2025-11-20_10-30.md');
  });

  it('标题里的路径分隔符被净化，不会出现子目录', () => {
    const name = buildFileName(conv({ title: 'a/b\\c:d' }));
    expect(name).not.toContain('/');
    expect(name).not.toContain('\\');
    expect(name.endsWith('_2025-11-20_10-30.md')).toBe(true);
  });

  it('标题超长时截断', () => {
    const name = buildFileName(conv({ title: '一'.repeat(80) }));
    const core = name.replace('_2025-11-20_10-30.md', '');
    expect(Array.from(core).length).toBeLessThanOrEqual(40);
  });

  it('同一标题不同时间不会撞名', () => {
    const a = buildFileName(conv());
    const b = buildFileName(conv({ lastMessageAt: '2025-11-21T09:05:00+08:00' }));
    expect(a).not.toBe(b);
    expect(b).toBe('关于扩展打包的讨论_2025-11-21_09-05.md');
  });

  it('只知道日期时文件名只带日期（不凭空编造 00:00）', () => {
    expect(buildFileName(conv({ lastMessageAt: '2025-11-20' }))).toBe('关于扩展打包的讨论_2025-11-20.md');
  });

  it('没有 lastMessageAt 时回落到 capturedAt', () => {
    const c = conv({ lastMessageAt: '' as unknown as string, capturedAt: '2025-01-02T00:00:00+08:00' });
    expect(buildFileName(c)).toBe('关于扩展打包的讨论_2025-01-02_00-00.md');
  });
});

describe('路径', () => {
  it('站点目录取固定中文名', () => {
    expect(siteFolderName('deepseek')).toBe(SITE_TABLE.deepseek.folder);
    expect(convRelPath(conv())).toBe(`${SITE_TABLE.deepseek.folder}/${buildFileName(conv())}`);
  });

  it('冲突后缀只在第 2 次起追加', () => {
    const p = 'DeepSeek/x.md';
    expect(withConflictSuffix(p, 1)).toBe(p);
    expect(withConflictSuffix(p, 2)).toBe('DeepSeek/x-2.md');
  });

  it('索引文件放在 _index 下', () => {
    expect(MANIFEST_FILE.startsWith('_index/')).toBe(true);
    expect(ACCOUNTS_FILE.startsWith('_index/')).toBe(true);
  });
});
