import { describe, expect, it } from 'vitest';
import type { Attachment, Conversation, Message } from '@/utils/shared/types';
import {
  balanceFences,
  escapeSeparatorLines,
  renderMarkdown,
  yamlScalar,
} from '@/utils/export/markdown';

const conv: Conversation = {
  id: 'c1',
  site: 'deepseek',
  accountId: 'acc1',
  remoteId: 'r123456',
  title: '扩展打包方案',
  url: 'https://chat.deepseek.com/a/chat/s/r123456',
  model: 'deepseek-chat',
  lastMessageAt: '2025-11-20T10:30:00+08:00',
  messageCount: 2,
  charCount: 42,
  contentHash: 'h',
  sourceDeleted: false,
  partial: false,
  adapterVersion: 1,
  capturedAt: '2025-11-20T10:31:00+08:00',
  updatedAt: '2025-11-20T10:31:00+08:00',
};

const messages: Message[] = [
  { id: 'c1:0', convId: 'c1', order: 0, role: 'user', content: '怎么打包扩展？', createdAt: '2025-11-20T10:20:00+08:00', charCount: 8 },
  {
    id: 'c1:1',
    convId: 'c1',
    order: 1,
    role: 'assistant',
    content: '用 wxt build 即可。',
    thinking: '先确认构建工具',
    createdAt: '2025-11-20T10:21:00+08:00',
    charCount: 12,
  },
];

const attachments: Attachment[] = [
  { id: 'a1', convId: 'c1', messageId: 'c1:0', name: 'package.json', mime: 'application/json' },
];

describe('escapeSeparatorLines', () => {
  it('把纯 --- 行转义，避免破坏结构', () => {
    expect(escapeSeparatorLines('a\n---\nb')).toBe('a\n\\-\\-\\-\nb');
    expect(escapeSeparatorLines('a\n  ---  \nb')).toBe('a\n\\-\\-\\-\nb');
    expect(escapeSeparatorLines('a\n----\nb')).toBe('a\n----\nb');
  });
});

describe('balanceFences', () => {
  it('奇数个围栏时补齐', () => {
    expect(balanceFences('```js\ncode')).toBe('```js\ncode\n```');
    expect(balanceFences('```js\ncode\n```')).toBe('```js\ncode\n```');
  });
});

describe('yamlScalar', () => {
  it('含冒号或特殊起始字符时加引号', () => {
    expect(yamlScalar('普通标题')).toBe('普通标题');
    expect(yamlScalar('a: b')).toBe('"a: b"');
    expect(yamlScalar('- 列表')).toBe('"- 列表"');
  });

  it('换行压成空格', () => {
    expect(yamlScalar('a\nb')).toBe('a b');
  });
});

describe('renderMarkdown', () => {
  const md = renderMarkdown({
    conv,
    messages,
    attachments,
    categories: [{ id: 'cat1', name: '技术', color: '#4f46e5' }],
    accountName: '张三',
    exportedAt: '2025-11-20T11:00:00+08:00',
  });

  it('输出 YAML front matter', () => {
    expect(md.startsWith('---\n')).toBe(true);
    expect(md).toContain('site: deepseek');
    expect(md).toContain('site_name:');
    expect(md).toContain('remote_id: r123456');
    expect(md).toContain('title: 扩展打包方案');
    expect(md).toContain('message_count: 2');
    expect(md).toContain('exported_at: 2025-11-20T11:00:00+08:00');
  });

  it('一级标题是会话标题，并带摘要行', () => {
    expect(md).toContain('# 扩展打包方案');
    expect(md).toContain('**平台**：DeepSeek');
    expect(md).toContain('**账号**：张三');
    expect(md).toContain('技术');
  });

  it('问答按 Q1 分节，双方标签清晰', () => {
    expect(md).toMatch(/### Q1 · \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(md).toContain('**我**');
    expect(md).toContain('**DeepSeek V3**');
  });

  it('思考过程放进 details，默认折叠', () => {
    expect(md).toContain('<details>');
    expect(md).toContain('<summary>思考过程（点击展开）</summary>');
    expect(md).toContain('先确认构建工具');
  });

  it('附件在所属消息下可见', () => {
    expect(md).toContain('package.json');
  });

  it('正文里的 --- 不会变成新的分隔线', () => {
    const risky = renderMarkdown({
      conv,
      messages: [{ ...messages[0]!, content: '上面\n---\n下面' }],
      attachments: [],
      categories: [],
      exportedAt: '2025-11-20T11:00:00+08:00',
    });
    expect(risky).toContain('\\-\\-\\-');
  });

  it('没有消息时给出解释而不是空文件', () => {
    const empty = renderMarkdown({ conv, messages: [], attachments: [], categories: [] });
    expect(empty).toContain('未解析到消息');
  });
});
