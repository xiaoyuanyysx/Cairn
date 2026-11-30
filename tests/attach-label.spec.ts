/**
 * 附件/资料的标注
 *
 * 线上表现：用户发了一张截图或一份文档，导出的正文里只有一行「[图片]」，
 * 附件区写着「图片1」——看不出那是什么、什么格式，回看时等于没有。
 *
 * 规则：能拿到真名就带出名字 + 扩展名；拿不到就写「（资料）」提示这里有一份东西，
 * 不假装知道文件名。
 */
import { describe, expect, it } from 'vitest';
import { domToText } from '@/utils/adapters/dom';
import { resolveAttachmentName } from '@/utils/adapters/naming';
import { fileCardOf, fileCardPlaceholder } from '@/utils/adapters/cards';
import { renderMarkdown } from '@/utils/export/markdown';
import type { Attachment, Conversation, Message } from '@/utils/shared/types';

const imgText = (html: string): string => {
  const host = document.createElement('div');
  host.innerHTML = `<div class="md">${html}</div>`;
  return domToText(host.querySelector('.md'));
};

describe('附件命名', () => {
  it('URL 上有 filename 参数时取真名，并保留扩展名（Kimi/豆包这种 CDN）', () => {
    const { name, guessed } = resolveAttachmentName({
      src: 'https://www.kimi.com/f?filename=%E5%B1%8F%E5%B9%95%E6%88%AA%E5%9B%BE%2B2026-08-25%2B163549.png&sig=abc',
      mime: 'image/png',
    });
    expect(guessed).toBe(false);
    expect(name).toBe('屏幕截图 2026-08-25 163549.png');
  });

  it('alt 是「image」这类通用词时不算名字，退到 URL / 占位', () => {
    const { name, guessed } = resolveAttachmentName({
      alt: 'image',
      src: 'https://cdn.test/gen/abc.jpeg~tplv-cthumb_dwm3.png',
      mime: 'image/png',
    });
    // `~tplv` 是 CDN 的派生参数，真名只到 abc.jpeg
    expect(name).toBe('abc.jpeg');
    expect(guessed).toBe(false);
  });

  it('纯哈希路径拿不到名字 → 占位 + 按 mime 补扩展名', () => {
    const { name, guessed } = resolveAttachmentName({
      src: 'https://cdn.test/obj/9f8e7d6c5b4a3928170611223344',
      mime: 'image/png',
    });
    expect(guessed).toBe(true);
    expect(name).toBe('资料.png');
  });
});

describe('正文里的图片', () => {
  it('有名字就写成 `![名字.扩展名](url)`，不再是一行「[图片]」', () => {
    const text = imgText(
      '<img src="https://files.test/u/shot.png?filename=界面截图.png" alt="">',
    );
    expect(text).toContain('![界面截图.png](https://files.test/u/shot.png?filename=界面截图.png)');
  });

  it('拿不到名字（哈希 URL）时也标注成「资料」，不留空白', () => {
    const text = imgText('<img src="https://files.test/u/9f8e7d6c5b4a39281706">');
    expect(text).toContain('![资料.png](');
  });

  it('blob:/data: 这类导出后必然失效的图，写成「（资料）」而不是坏链接', () => {
    expect(imgText('<img src="blob:https://x.test/123">')).toContain('（资料）');
    expect(imgText('<img src="blob:https://x.test/123" alt="上传的图">')).toContain(
      '（资料：上传的图.png）',
    );
    expect(imgText('<img src="blob:https://x.test/123">')).not.toContain('blob:');
  });
});

describe('文件卡片', () => {
  it('名字 + 扩展名 + 大小都带出来', () => {
    document.body.innerHTML = `
      <div data-card-type="office_card">
        <div class="file-card-info-name">项目分享</div>
        <div class="file-ext">DOCX</div>
        <div class="file-size">2.01 MB</div>
      </div>`;
    const card = document.querySelector('[data-card-type]')!;
    const info = fileCardOf(card)!;
    expect(fileCardPlaceholder(info)).toBe('[资料] 项目分享.docx（2.0 MB）');
  });
});

describe('导出 md 的附件块', () => {
  const conv: Conversation = {
    id: 'c1',
    site: 'yuanbao',
    accountId: 'yuanbao:u1',
    remoteId: 'r1',
    title: '资料标注',
    url: 'https://yuanbao.tencent.com/chat/r1',
    lastMessageAt: '2026-11-24T10:00:00+08:00',
    messageCount: 2,
    charCount: 10,
    contentHash: 'x',
    sourceDeleted: false,
    partial: false,
    adapterVersion: 2,
    capturedAt: '2026-11-24T10:05:00+08:00',
    updatedAt: '2026-11-24T10:05:00+08:00',
  };
  const messages: Message[] = [
    { id: 'c1:0', convId: 'c1', order: 0, role: 'user', content: '', charCount: 0 },
    { id: 'c1:1', convId: 'c1', order: 1, role: 'assistant', content: '好的。', charCount: 3 },
  ];

  it('老记录里没扩展名的附件，导出时按 mime 补上，格式显示成 DOCX 而不是 MIME 长串', () => {
    const attachments: Attachment[] = [
      {
        id: 'a1',
        convId: 'c1',
        messageId: 'c1:0',
        name: '项目分享',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: 2_100_000,
        sourceUrl: 'https://files.test/p/1',
      },
    ];
    const md = renderMarkdown({
      conv,
      messages,
      attachments,
      categories: [],
      exportedAt: '2026-11-24T10:05:00+08:00',
    });
    expect(md).toContain('项目分享.docx');
    expect(md).toContain('DOCX · 2.0 MB');
    expect(md).not.toContain('（空）');
  });
});
