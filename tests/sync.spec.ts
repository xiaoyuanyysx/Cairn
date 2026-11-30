import { describe, expect, it } from 'vitest';
import { parseFrontMatter, remoteKey, walkMarkdownFiles } from '@/utils/export/sync';
import type { FsChannel, FsEntry } from '@/utils/fs/types';

describe('parseFrontMatter', () => {
  it('解析出 site / remote_id / title', () => {
    const text = [
      '---',
      'site: deepseek',
      'site_name: DeepSeek',
      'remote_id: a1b2c3',
      'title: 关于扩展打包的讨论',
      'last_message_at: 2025-11-20',
      '---',
      '',
      '# 标题',
    ].join('\n');
    expect(parseFrontMatter(text)).toEqual({
      site: 'deepseek',
      remoteId: 'a1b2c3',
      title: '关于扩展打包的讨论',
    });
  });

  it('带引号的值会去掉引号并还原转义', () => {
    const text = ['---', 'site: "qwen"', 'remote_id: "id:1"', 'title: "含 \\"引号\\" 的标题"', '---'].join(
      '\n',
    );
    expect(parseFrontMatter(text)).toEqual({
      site: 'qwen',
      remoteId: 'id:1',
      title: '含 "引号" 的标题',
    });
  });

  it('不是 front matter / 缺字段时返回空对象或部分字段', () => {
    expect(parseFrontMatter('# 普通笔记\n')).toEqual({});
    expect(parseFrontMatter('---\ntitle: x\n---')).toEqual({ title: 'x' });
    expect(parseFrontMatter('---\nsite: a\n没有结束符')).toEqual({});
  });
});

describe('remoteKey', () => {
  it('用站点 + remoteId 做跨账号唯一键', () => {
    expect(remoteKey('deepseek', 'abc')).toBe('deepseek:abc');
  });
});

/** 内存版 FsChannel：只实现 list，其余给空实现 */
function fakeFs(tree: Record<string, FsEntry[]>): FsChannel {
  return {
    kind: 'fsa',
    canVerify: true,
    isAvailable: async () => true,
    permission: async () => 'granted',
    write: async () => ({ bytes: 0 }),
    read: async () => '',
    exists: async () => false,
    remove: async () => undefined,
    list: async (dir: string) => tree[dir] ?? [],
    displayPath: () => '/fake',
  };
}

describe('walkMarkdownFiles', () => {
  it('递归收集 .md，跳过 _index 与点目录', async () => {
    const fs = fakeFs({
      '': [
        { name: 'DeepSeek', kind: 'directory' },
        { name: '_index', kind: 'directory' },
        { name: '.git', kind: 'directory' },
        { name: 'README.txt', kind: 'file' },
      ],
      DeepSeek: [
        { name: 'a.md', kind: 'file' },
        { name: '2025', kind: 'directory' },
        { name: 'image.png', kind: 'file' },
      ],
      'DeepSeek/2025': [{ name: 'b.MD', kind: 'file' }],
      _index: [{ name: 'manifest.json', kind: 'file' }],
      '.git': [{ name: 'notes.md', kind: 'file' }],
    });

    const files = await walkMarkdownFiles(fs);
    expect(files.sort()).toEqual(['DeepSeek/2025/b.MD', 'DeepSeek/a.md']);
  });

  it('maxFiles 截断，目录读失败不影响其它分支', async () => {
    const fs = fakeFs({
      '': [
        { name: 'A', kind: 'directory' },
        { name: 'B', kind: 'directory' },
      ],
      A: [
        { name: '1.md', kind: 'file' },
        { name: '2.md', kind: 'file' },
      ],
      // B 不在 tree 里 → list 返回 []
    });
    const files = await walkMarkdownFiles(fs, { maxFiles: 1 });
    expect(files).toEqual(['A/1.md']);
    await expect(walkMarkdownFiles(fs)).resolves.toHaveLength(2);
  });
});
