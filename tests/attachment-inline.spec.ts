/**
 * 附件显示位置回归
 *
 * 线上表现：用户只发了一张图，导出的 md 里那一轮是
 *   **我**
 *   （空）
 * 附件清单要么没有，要么只有一行文件名，读的人根本不知道原来有图。
 *
 * 规则（所有站点共用）：
 *  - 采集时 img 在正文里留 markdown 图片，不再整棵跳过；
 *  - 附件块跟着「所属的那条消息」走，不挪到对面；
 *  - 正文为空但确实有附件时，不写「（空）」（避免「空白」误导）。
 */
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '@/utils/export/markdown';
import { domToText } from '@/utils/adapters/dom';
import { ADAPTERS } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';
import type { Attachment, Conversation, Message } from '@/utils/shared/types';

const conv: Conversation = {
  id: 'c1',
  site: 'deepseek',
  accountId: 'deepseek:u1',
  remoteId: 'r1',
  title: '图片附件测试',
  url: 'https://chat.deepseek.com/a/chat/s/r1',
  lastMessageAt: '2025-11-20T14:05:00+08:00',
  messageCount: 2,
  charCount: 20,
  contentHash: 'x',
  sourceDeleted: false,
  partial: false,
  adapterVersion: 3,
  capturedAt: '2025-11-20T22:10:03+08:00',
  updatedAt: '2025-11-20T22:10:03+08:00',
};

const messages: Message[] = [
  { id: 'c1:0', convId: 'c1', order: 0, role: 'user', content: '', charCount: 0 },
  { id: 'c1:1', convId: 'c1', order: 1, role: 'assistant', content: '这是一张架构图。', charCount: 7 },
];

const render = (attachments: Attachment[]): string =>
  renderMarkdown({ conv, messages, attachments, categories: [], exportedAt: '2025-11-20T22:10:03+08:00' });

describe('附件 · 显示在所属消息里', () => {
  it('用户只发了一张图（正文为空）时，图片直接渲染在「我」下面，不再写「（空）」', () => {
    const md = render([
      {
        id: 'a1',
        convId: 'c1',
        messageId: 'c1:0',
        name: '架构图.png',
        mime: 'image/png',
        size: 131_072,
        sourceUrl: 'https://files.deepseek.com/arch.png',
      },
    ]);

    expect(md).toContain('![架构图.png](https://files.deepseek.com/arch.png)');
    expect(md).toContain('PNG');
    expect(md).toContain('128 KB');
    // 「我」和它的附件之间不能插一个误导性的「（空）」
    const userBlock = md.slice(md.indexOf('**我**'), md.indexOf('**DeepSeek'));
    expect(userBlock).not.toContain('（空）');
  });

  it('附件跟着所属消息走：用户侧的图不会跑到助手消息后面', () => {
    const md = render([
      { id: 'a1', convId: 'c1', messageId: 'c1:0', name: '提问截图.png', mime: 'image/png', sourceUrl: 'https://x.test/q.png' },
      { id: 'a2', convId: 'c1', messageId: 'c1:1', name: '结果.csv', mime: 'text/csv', sourceUrl: 'https://x.test/r.csv' },
    ]);

    const userAt = md.indexOf('**我**');
    const assistantAt = md.indexOf('**DeepSeek');
    expect(md.indexOf('提问截图.png')).toBeGreaterThan(userAt);
    expect(md.indexOf('提问截图.png')).toBeLessThan(assistantAt);
    expect(md.indexOf('结果.csv')).toBeGreaterThan(assistantAt);
    // 有 URL 的普通文件给成可点链接
    expect(md).toContain('[结果.csv](https://x.test/r.csv)');
  });

  it('正文里已经内联过同一张图时，附件块不重复渲染第二遍', () => {
    const withImage: Message[] = [
      { ...messages[0]!, content: '看这张：\n\n![shot.png](https://x.test/shot.png)' },
      messages[1]!,
    ];
    const md = renderMarkdown({
      conv,
      messages: withImage,
      attachments: [
        {
          id: 'a1',
          convId: 'c1',
          messageId: 'c1:0',
          name: 'shot.png',
          mime: 'image/png',
          sourceUrl: 'https://x.test/shot.png',
        },
      ],
      categories: [],
      exportedAt: '2025-11-20T22:10:03+08:00',
    });

    expect(md.split('![shot.png](https://x.test/shot.png)').length - 1).toBe(1);
  });

  it('没有链接的附件仍然给出文件名和大小，不会静默消失', () => {
    const md = render([
      { id: 'a1', convId: 'c1', messageId: 'c1:1', name: '需求.docx', mime: 'application/msword', size: 2048 },
    ]);
    expect(md).toContain('`需求.docx`');
    expect(md).toContain('2.0 KB');
  });
});

describe('采集 · 正文里的图片不再吞掉', () => {
  it('img 转成 markdown 图片，装饰图（头像/图标）忽略', () => {
    const host = document.createElement('div');
    host.innerHTML = `
      <div class="md">
        <p>看这张图</p>
        <img src="https://files.x.test/a.png" alt="架构图">
        <img src="https://x.test/avatar/u1.png" class="avatar" alt="用户头像">
      </div>`;
    const text = domToText(host.querySelector('.md'));
    expect(text).toContain('![架构图.png](https://files.x.test/a.png)');
    expect(text).not.toContain('avatar/u1.png');
  });

  it('blob: 这类导出后必然失效的图片只留文字占位，不写坏链接', () => {
    const host = document.createElement('div');
    host.innerHTML = '<div class="md"><img src="blob:https://x.test/123" alt="上传的图"></div>';
    const text = domToText(host.querySelector('.md'));
    expect(text).toContain('（资料：上传的图.png）');
    expect(text).not.toContain('blob:');
  });

  it('站点 CDN 上的图片（https，无 blob/alt 也能认）会进附件，不再因为「没 alt」被丢掉', async () => {
    document.body.innerHTML = `
      <div class="ds-virtual-list-visible-items">
        <div data-virtual-list-item-key="1">
          <div class="ds-message">
            <div class="cc804671"><img src="https://files.deepseek.com/u/abc.webp"></div>
            <div class="ds-collapsible-text"><div><span>这是什么</span></div></div>
          </div>
        </div>
      </div>`;
    const ctx: AdapterContext = {
      doc: document,
      url: new URL('https://chat.deepseek.com/a/chat/s/69aec8f1-df89-4527-83f7-343e0cd09b2f'),
      signal: new AbortController().signal,
      log: () => undefined,
      sleep: async () => undefined,
      waitFor: async (p) => p(),
    };
    const raw = (await ADAPTERS.deepseek.parseConversation(ctx))!;
    const user = raw.turns[0]!;
    expect(user.attachments?.map((a) => a.sourceUrl)).toContain('https://files.deepseek.com/u/abc.webp');
  });

  it('千问：只发图不发字的一轮也要产出提问，图片进附件（以前整条消息直接消失）', async () => {
    document.body.innerHTML = `
      <main>
        <div class="chat-round" data-chat="chat-1-question">
          <div data-chat-question-wrap>
            <img src="https://qianwen.test/u/shot.png" alt="界面截图">
          </div>
          <div class="qk-markdown"><p>收到了，这是一张界面截图。</p></div>
        </div>
      </main>`;
    const ctx: AdapterContext = {
      doc: document,
      url: new URL('https://www.qianwen.com/chat/abc123'),
      signal: new AbortController().signal,
      log: () => undefined,
      sleep: async () => undefined,
      waitFor: async (p) => p(),
    };
    const raw = (await ADAPTERS.qianwen.parseConversation(ctx))!;
    const user = raw.turns[0]!;
    expect(user.role).toBe('user');
    expect(user.attachments?.map((a) => a.name)).toContain('界面截图.png');
    expect(user.content).toContain('![界面截图.png](https://qianwen.test/u/shot.png)');
  });
});
