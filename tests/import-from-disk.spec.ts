/**
 * 换电脑后「文件在、库是空的」场景。
 *
 * IndexedDB 跟着浏览器配置走，换台机器就没了；磁盘上的 .md 是唯一真相。
 * 以前同步只会报「N 个文件在库里找不到对应会话」，等于告诉用户文件用不了。
 * 这里验证：front matter 读得全、正文能还原成消息、重建后能进库并显示已落盘。
 */
import { describe, expect, it } from 'vitest';
import { parseConversationBody, parseFrontMatterFull } from '@/utils/export/sync';
import { renderMarkdown } from '@/utils/export/markdown';
import { importConversationFromText } from '@/utils/services/export/exportService';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as stateRepo from '@/utils/db/repos/exportState';
import type { Conversation, Message } from '@/utils/shared/types';
import { resetContextForTests } from '@/utils/db/tx';

// 重建会话要写库：正式环境里只有后台（BG）能做，测试里显式声明同样的身份
resetContextForTests(true);

const CONV: Conversation = {
  id: 'conv-import-1',
  site: 'deepseek',
  accountId: 'deepseek:default',
  remoteId: 'a1b2c3d4',
  title: '关于扩展打包的讨论',
  url: 'https://chat.deepseek.com/a/chat/s/a1b2c3d4',
  model: 'deepseek-reasoner',
  createdAt: '2026-11-20T10:00:00.000Z',
  lastMessageAt: '2026-11-20T10:12:00.000Z',
  messageCount: 4,
  charCount: 0,
  contentHash: 'hash-x',
  sourceDeleted: false,
  partial: false,
  adapterVersion: 3,
  capturedAt: '2026-11-20T10:13:00.000Z',
  updatedAt: '2026-11-20T10:13:00.000Z',
};

const MESSAGES: Message[] = [
  {
    id: 'conv-import-1:0',
    convId: 'conv-import-1',
    order: 0,
    role: 'user',
    content: '扩展打包之后，manifest 里的 host_permissions 还要不要留？',
    createdAt: '2026-11-20T10:05:00.000Z',
    charCount: 34,
  },
  {
    id: 'conv-import-1:1',
    convId: 'conv-import-1',
    order: 1,
    role: 'assistant',
    content: '要留。打包只影响代码，权限声明还是按站点表生成。\n\n```bash\nwxt zip\n```',
    createdAt: '2026-11-20T10:06:00.000Z',
    charCount: 60,
  },
  {
    id: 'conv-import-1:2',
    convId: 'conv-import-1',
    order: 2,
    role: 'user',
    content: '那这段分隔线会不会破坏结构？\n\n---\n\n就这样。',
    createdAt: '2026-11-20T10:10:00.000Z',
    charCount: 26,
  },
  {
    id: 'conv-import-1:3',
    convId: 'conv-import-1',
    order: 3,
    role: 'assistant',
    content: '不会，写文件时 `---` 会被转义成 `\\-\\-\\-`，读回来再还原。',
    createdAt: '2026-11-20T10:12:00.000Z',
    charCount: 40,
  },
];

function render(): string {
  return renderMarkdown({
    conv: CONV,
    messages: MESSAGES,
    attachments: [],
    categories: [],
    accountName: '我的 DeepSeek',
    exportedAt: '2026-11-20T10:13:00.000Z',
  });
}

describe('从 Markdown 文件还原会话', () => {
  it('front matter 里除 site/remote_id 之外的字段也读得出来', () => {
    const fm = parseFrontMatterFull(render());
    expect(fm.site).toBe('deepseek');
    expect(fm.remoteId).toBe('a1b2c3d4');
    expect(fm.title).toBe('关于扩展打包的讨论');
    expect(fm.account).toBe('我的 DeepSeek');
    expect(fm.model).toBe('deepseek-reasoner');
    expect(fm.url).toBe('https://chat.deepseek.com/a/chat/s/a1b2c3d4');
    expect(fm.adapterVersion).toBe(3);
    expect(fm.lastMessageAt).toBe('2026-11-20');
  });

  it('正文按「我 / 助手」还原成 4 条消息，顺序与角色都对', () => {
    const turns = parseConversationBody(render());
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(turns[0]!.content).toContain('host_permissions');
    expect(turns[1]!.content).toContain('wxt zip');
    // 正文里的 `---` 写出去被转义，读回来必须还原成原文
    expect(turns[2]!.content).toContain('---');
    expect(turns[3]!.content).toContain('`\\-\\-\\-`');
    expect(turns[0]!.createdAt).toBeTruthy();
  });

  it('没有问答结构的旧文件（页面快照）也能保底还原成一条', () => {
    const text = [
      '---',
      'site: wenxin',
      'remote_id: 123',
      'title: 快照会话',
      'snapshot: true',
      '---',
      '',
      '# 快照会话',
      '',
      '> ⚠️ **页面文本快照**：这次没有解析出结构化对话。',
      '',
      '---',
      '',
      '整页正文第一段',
      '',
      '整页正文第二段',
    ].join('\n');
    const turns = parseConversationBody(text);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.role).toBe('assistant');
    expect(turns[0]!.content).toContain('整页正文第二段');
    expect(turns[0]!.content).not.toContain('页面文本快照');
  });

  it('重建后会话、消息、落盘记录一起进库（下次采集/落盘能接上）', async () => {
    const text = render();
    const res = await importConversationFromText({
      text,
      filePath: 'deepseek/2026-11/关于扩展打包的讨论.md',
      channel: 'fsa',
    });
    expect(res.conv).toBeTruthy();
    const conv = res.conv!;

    const saved = await convRepo.get(conv.id);
    expect(saved?.site).toBe('deepseek');
    expect(saved?.title).toBe('关于扩展打包的讨论');
    expect(saved?.remoteId).toBe('a1b2c3d4');
    expect(saved?.messageCount).toBe(4);

    const messages = await msgRepo.listByConv(conv.id);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);

    const state = await stateRepo.getExportState(conv.id);
    expect(state?.filePath).toBe('deepseek/2026-11/关于扩展打包的讨论.md');
    // 文件内容就是当前内容：hash 记上，补落盘时不会白重写
    expect(state?.exportedHash).toBe(conv.contentHash);
  });

  it('不是本插件导出的文件不碰（避免把用户笔记当成会话）', async () => {
    const res = await importConversationFromText({
      text: '# 我的笔记\n\n随手记的内容。',
      filePath: 'notes.md',
      channel: 'fsa',
    });
    expect(res.conv).toBeNull();
    expect(res.reason).toBeTruthy();
  });

  it('站点不在支持列表里时拒绝重建', async () => {
    const res = await importConversationFromText({
      text: '---\nsite: some-other-site\nremote_id: x1\ntitle: t\n---\n\n### Q1\n\n**我**\n\n问一句\n',
      filePath: 'x.md',
      channel: 'fsa',
    });
    expect(res.conv).toBeNull();
  });
});
