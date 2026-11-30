import { describe, expect, it } from 'vitest';
import type { RawConversation } from '@/utils/adapters/types';
import { computeContentHash, normalizeConversation } from '@/utils/adapters/normalize';

function raw(patch: Partial<RawConversation> = {}): RawConversation {
  return {
    remoteId: 'r-abc123',
    remoteIdSource: 'url',
    title: '  打包方案的讨论  ',
    url: 'https://chat.deepseek.com/a/chat/s/r-abc123',
    model: 'deepseek-chat',
    lastMessageAt: '2025-11-20T10:00:00+08:00',
    turns: [
      { role: 'user', content: '怎么打包扩展？', createdAt: '2025-11-20T09:58:00+08:00' },
      {
        role: 'assistant',
        content: '用 wxt build。',
        thinking: '先看构建脚本',
        createdAt: '2025-11-20T10:00:00+08:00',
      },
    ],
    ...patch,
  };
}

const base = {
  site: 'deepseek' as const,
  accountId: 'acc1',
  adapterVersion: 2,
  partial: false,
  capturedAt: '2025-11-20T10:05:00+08:00',
};

/**
 * 导出的 Markdown 文件名带的是 `lastMessageAt`，所以这个字段必须是「最后一条消息的时间」。
 * 很多站点（DeepSeek 就是）消息区不渲染时间戳，解析层也拿不到 —— 以前直接退成
 * 「采集时间」，于是每次批量导出，文件名里的日期都是导出那一天。
 */
describe('normalizeConversation · 最后对话时间', () => {
  const noTime = (patch: Partial<RawConversation> = {}) =>
    raw({
      lastMessageAt: undefined,
      turns: [
        { role: 'user', content: '问题' },
        { role: 'assistant', content: '回答' },
      ],
      ...patch,
    });

  it('消息没有时间戳时沿用旧记录的日期（重抓不会把文件名改成今天）', async () => {
    const out = await normalizeConversation({
      raw: noTime(),
      ...base,
      existing: {
        id: 'c1',
        site: 'deepseek',
        accountId: 'acc1',
        remoteId: 'r-abc123',
        title: '打包方案的讨论',
        url: 'https://chat.deepseek.com/a/chat/s/r-abc123',
        lastMessageAt: '2025-10-01',
        messageCount: 2,
        charCount: 10,
        contentHash: 'h',
        sourceDeleted: false,
        partial: false,
        adapterVersion: 2,
        capturedAt: '2025-10-02T08:00:00+08:00',
        updatedAt: '2025-10-02T08:00:00+08:00',
      },
    });
    expect(out.conv.lastMessageAt).toBe('2025-10-01');
  });

  it('解析层给了侧边栏日期就用它', async () => {
    const out = await normalizeConversation({ raw: noTime({ lastMessageAt: '2025-11-20' }), ...base });
    expect(out.conv.lastMessageAt).toBe('2025-11-20');
  });

  it('都没有才退回采集时间', async () => {
    const out = await normalizeConversation({ raw: noTime(), ...base });
    expect(out.conv.lastMessageAt).toBe(base.capturedAt);
  });

  it('侧边栏只给到日期、旧记录同一天有更精确的时分时不降级', async () => {
    const out = await normalizeConversation({
      raw: noTime({ lastMessageAt: '2025-11-20' }),
      ...base,
      existing: {
        id: 'c1',
        site: 'deepseek',
        accountId: 'acc1',
        remoteId: 'r-abc123',
        title: '打包方案的讨论',
        url: 'https://chat.deepseek.com/a/chat/s/r-abc123',
        lastMessageAt: '2025-11-20T10:00:00+08:00',
        messageCount: 2,
        charCount: 10,
        contentHash: 'h',
        sourceDeleted: false,
        partial: false,
        adapterVersion: 2,
        capturedAt: '2025-11-20T10:05:00+08:00',
        updatedAt: '2025-11-20T10:05:00+08:00',
      },
    });
    expect(out.conv.lastMessageAt).toBe('2025-11-20T10:00:00+08:00');
  });
});

describe('normalizeConversation', () => {
  it('消息 id 为 convId:order，顺序稳定', async () => {
    const out = await normalizeConversation({ raw: raw(), ...base });
    expect(out.messages.map((m) => m.id)).toEqual([`${out.conv.id}:0`, `${out.conv.id}:1`]);
    expect(out.messages.map((m) => m.order)).toEqual([0, 1]);
  });

  it('标题被规范化（去空白）', async () => {
    const out = await normalizeConversation({ raw: raw(), ...base });
    expect(out.conv.title).toBe('打包方案的讨论');
  });

  it('统计字段与消息一致', async () => {
    const out = await normalizeConversation({ raw: raw(), ...base });
    expect(out.conv.messageCount).toBe(2);
    expect(out.conv.charCount).toBeGreaterThan(0);
    expect(out.conv.charCount).toBe(out.messages.reduce((a, m) => a + m.charCount, 0));
  });

  it('lastMessageAt 取最后一条带时间的消息', async () => {
    const out = await normalizeConversation({ raw: raw(), ...base });
    expect(out.conv.lastMessageAt).toBe('2025-11-20T10:00:00+08:00');
  });

  it('复采时保留已有 id，且 DOM 拿不到 createdAt 时沿用旧值', async () => {
    const first = await normalizeConversation({
      raw: raw({ createdAt: '2025-11-19T08:00:00+08:00' }),
      ...base,
    });
    const second = await normalizeConversation({
      raw: raw({ title: '改了标题' }),
      ...base,
      existing: first.conv,
    });
    expect(second.conv.id).toBe(first.conv.id);
    expect(second.conv.createdAt).toBe('2025-11-19T08:00:00+08:00');
    expect(second.conv.capturedAt).toBe(first.conv.capturedAt);
    expect(second.conv.title).toBe('改了标题');
  });

  it('复采后条数变少但内容对得上（去重/修 bug 后条目变少）不标「原站已删」', async () => {
    const first = await normalizeConversation({ raw: raw(), ...base });
    const second = await normalizeConversation({
      raw: raw({ turns: [{ role: 'assistant', content: '用 wxt build。' }] }),
      ...base,
      existing: first.conv,
      previous: first.messages,
    });
    expect(second.conv.messageCount).toBeLessThan(first.conv.messageCount);
    expect(second.conv.sourceDeleted).toBe(false);
  });

  it('复采后条数与内容都对不上时，仍标「原站已删」', async () => {
    const first = await normalizeConversation({ raw: raw(), ...base });
    const second = await normalizeConversation({
      raw: raw({ turns: [{ role: 'user', content: '完全不同的一句提问' }] }),
      ...base,
      existing: first.conv,
      previous: first.messages,
    });
    expect(second.conv.sourceDeleted).toBe(true);
  });

  it('旧记录本身是 partial（上次没采全）时，条数变少不算删除', async () => {
    const first = await normalizeConversation({ raw: raw(), ...base });
    const second = await normalizeConversation({
      raw: raw({ turns: [{ role: 'user', content: '只有一句' }] }),
      ...base,
      existing: { ...first.conv, partial: true },
    });
    expect(second.conv.sourceDeleted).toBe(false);
  });

  it('partial 取 readiness 与 raw 的或', async () => {
    const a = await normalizeConversation({ raw: raw({ partial: false }), ...base, partial: true });
    expect(a.conv.partial).toBe(true);
    const b = await normalizeConversation({ raw: raw({ partial: true }), ...base, partial: false });
    expect(b.conv.partial).toBe(true);
  });

  it('附件绑定到所属消息', async () => {
    const out = await normalizeConversation({
      raw: raw({
        turns: [
          {
            role: 'user',
            content: '看这个文件',
            attachments: [{ name: 'a.txt', mime: 'text/plain' }],
          },
        ],
      }),
      ...base,
    });
    expect(out.attachments).toHaveLength(1);
    expect(out.attachments[0]!.messageId).toBe(out.messages[0]!.id);
  });

  it('空标题回落到默认值', async () => {
    const out = await normalizeConversation({ raw: raw({ title: '   ' }), ...base });
    expect(out.conv.title).toBe('未命名会话');
  });
});

describe('computeContentHash', () => {
  const msgs = [
    { role: 'user' as const, content: '你好' },
    { role: 'assistant' as const, content: '你好呀', thinking: '思考' },
  ];

  it('同样输入得到同样 hash', async () => {
    const a = await computeContentHash('标题', 'deepseek-chat', msgs);
    const b = await computeContentHash('标题', 'deepseek-chat', msgs);
    expect(a).toBe(b);
    expect(a).toHaveLength(64);
  });

  it('正文变化则 hash 变化', async () => {
    const a = await computeContentHash('标题', 'deepseek-chat', msgs);
    const b = await computeContentHash('标题', 'deepseek-chat', [msgs[0]!, { ...msgs[1]!, content: '改了' }]);
    expect(a).not.toBe(b);
  });

  it('标题或模型变化也会改变 hash', async () => {
    const a = await computeContentHash('标题', 'deepseek-chat', msgs);
    expect(await computeContentHash('标题2', 'deepseek-chat', msgs)).not.toBe(a);
    expect(await computeContentHash('标题', 'gpt-4o', msgs)).not.toBe(a);
  });

  it('thinking 参与 hash（复采时思考可能变化）', async () => {
    const a = await computeContentHash('t', 'm', msgs);
    const b = await computeContentHash('t', 'm', [msgs[0]!, { ...msgs[1]!, thinking: '另一个思考' }]);
    expect(a).not.toBe(b);
  });
});
