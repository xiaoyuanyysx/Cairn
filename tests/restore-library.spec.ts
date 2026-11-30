/**
 * 「换电脑后打开旧文件夹，库是空的」整条链路的回归。
 *
 * 用户现场：新电脑上绑定了原来存 .md 的目录，库页面只报
 * 「127 个文件在库里找不到对应会话」，重新登录站点也没用 ——
 * 因为 IndexedDB 是空的，文件才是唯一真相。
 * 这里用假磁盘跑一遍 export.sync，确认文件会被**恢复成会话**而不是被当成孤儿。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FsChannel, FsEntry } from '@/utils/fs/types';
import type { Conversation, Message } from '@/utils/shared/types';
import { renderMarkdown } from '@/utils/export/markdown';
import { resetContextForTests } from '@/utils/db/tx';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as stateRepo from '@/utils/db/repos/exportState';

/** 假磁盘：list/read/exists 都从这张表里取（vi.mock 的工厂是提升的，只能挂全局） */
const disk = { files: new Map<string, string>() };

function installDisk(): FsChannel {
  /** 每次 list 都按当前文件表现算：测试是先装磁盘、后写文件的 */
  const entriesOf = (dir: string): FsEntry[] => {
    const out = new Map<string, FsEntry>();
    for (const path of disk.files.keys()) {
      if (!path.startsWith(dir ? `${dir}/` : '')) continue;
      const rest = dir ? path.slice(dir.length + 1) : path;
      const slash = rest.indexOf('/');
      if (slash < 0) out.set(rest, { name: rest, kind: 'file' });
      else {
        const name = rest.slice(0, slash);
        out.set(name, { name, kind: 'directory' });
      }
    }
    return [...out.values()];
  };
  return {
    kind: 'fsa',
    canVerify: true,
    isAvailable: async () => true,
    permission: async () => 'granted',
    write: async () => ({ bytes: 0 }),
    read: async (p: string) => {
      const text = disk.files.get(p);
      if (text === undefined) throw new Error('ENOENT');
      return text;
    },
    exists: async (p: string) => disk.files.has(p),
    remove: async () => undefined,
    list: async (dir: string) => entriesOf(dir),
    displayPath: () => '/old-folder',
  } as FsChannel;
}

vi.mock('@/utils/fs', () => ({
  createFsChannel: async () => installDiskRef.current,
  assertSafeRelPath: () => undefined,
}));
vi.mock('@/utils/settings/store', () => ({
  getSettings: async () => ({
    directory: { handleKey: 'k1', displayPath: '/old-folder', channel: 'fsa' },
  }),
  patchSettings: async () => undefined,
}));
vi.mock('@/utils/export/manifest', () => ({
  ManifestBuilder: class {
    async rebuild() {
      return { total: 0, bytes: 0 };
    }
  },
  writeAccounts: async () => undefined,
}));
vi.mock('@/utils/messaging/ports', () => ({
  broadcast: async () => undefined,
  publish: () => undefined,
}));

const installDiskRef: { current: FsChannel } = { current: installDisk() };

const { syncDirectory } = await import('@/utils/services/export/exportService');

function convFixture(n: number): { conv: Conversation; messages: Message[] } {
  // 同一个测试文件里共享一个 IndexedDB：remoteId 必须每个用例各不相同，
  // 否则「第二次同步不重复导入」会被上一条用例的残留记录判成「已经导过了」
  const id = `restore-${n}`;
  const conv: Conversation = {
    id,
    site: 'chatgpt',
    accountId: 'chatgpt:import:x',
    remoteId: `remote-${n}`,
    title: `历史会话 ${n}`,
    url: `https://chatgpt.com/c/remote-${n}`,
    lastMessageAt: '2026-11-18T09:00:00.000Z',
    messageCount: 2,
    charCount: 0,
    contentHash: `h${n}`,
    sourceDeleted: false,
    partial: false,
    adapterVersion: 3,
    capturedAt: '2026-11-18T09:05:00.000Z',
    updatedAt: '2026-11-18T09:05:00.000Z',
  };
  const messages: Message[] = [
    {
      id: `${id}:0`,
      convId: id,
      order: 0,
      role: 'user',
      content: `第 ${n} 个会话的提问内容，够长才不会被当成噪声。`,
      createdAt: '2026-11-18T08:58:00.000Z',
      charCount: 24,
    },
    {
      id: `${id}:1`,
      convId: id,
      order: 1,
      role: 'assistant',
      content: `第 ${n} 个会话的回答内容，也足够长，用来验证正文还原。`,
      createdAt: '2026-11-18T09:00:00.000Z',
      charCount: 26,
    },
  ];
  return { conv, messages };
}

describe('磁盘恢复：换电脑后绑定旧目录', () => {
  beforeEach(() => {
    resetContextForTests(true);
    disk.files.clear();
    installDiskRef.current = installDisk();
  });

  it('库里没有的 .md 会被重建回库，而不是只报「找不到对应会话」', async () => {
    for (let n = 1; n <= 3; n++) {
      const { conv, messages } = convFixture(n);
      const text = renderMarkdown({
        conv,
        messages,
        attachments: [],
        categories: [],
        accountName: '我的 ChatGPT',
        exportedAt: '2026-11-18T09:05:00.000Z',
      });
      disk.files.set(`chatgpt/2026-11/历史会话 ${n}.md`, text);
    }
    // 用户自己的笔记：不能当成会话
    disk.files.set('chatgpt/随手记.md', '# 随手记\n\n不是插件导出的内容。\n');

    const res = await syncDirectory({ assumeGranted: true });
    expect(res.scanned).toBe(4);
    expect(res.imported).toBe(3);
    expect(res.orphaned).toBe(1);
    expect(res.importFailed).toBe(0);

    const page = await convRepo.list({ limit: 20 });
    expect(page.items).toHaveLength(3);
    expect(page.items.map((c) => c.title).sort()).toEqual(['历史会话 1', '历史会话 2', '历史会话 3']);
    // 恢复出来的会话要显示「已落盘」，否则用户会以为还得重新导一次
    expect(page.items.every((c) => c.exported)).toBe(true);

    const first = page.items[0]!;
    const msgs = await msgRepo.listByConv(first.id);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    const state = await stateRepo.getExportState(first.id);
    expect(state?.filePath).toContain('.md');
  });

  it('同一个目录再同步一次不会重复导入', async () => {
    const { conv, messages } = convFixture(11);
    disk.files.set(
      'chatgpt/2026-11/历史会话 11.md',
      renderMarkdown({ conv, messages, attachments: [], categories: [], accountName: 'a' }),
    );

    const before = (await convRepo.list({ limit: 100 })).items.length;
    const first = await syncDirectory({ assumeGranted: true });
    expect(first.imported).toBe(1);

    const second = await syncDirectory({ assumeGranted: true });
    expect(second.imported).toBe(0);
    expect(second.orphaned).toBe(0);
    expect((await convRepo.list({ limit: 100 })).items).toHaveLength(before + 1);
  });
});
