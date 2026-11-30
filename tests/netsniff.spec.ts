import { beforeEach, describe, expect, it } from 'vitest';
import {
  __resetSniffState,
  applySniff,
  extractSniff,
  normalizeKey,
  sniffedMessageTime,
  sniffedSessions,
  sniffedTimeFor,
  timeMsOf,
} from '@/utils/adapters/netsniff';

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
/** 2026-11-28 12:00:00 UTC */
const TS = Math.floor(Date.UTC(2026, 10, 28, 12, 0, 0) / 1000);

describe('netsniff · 时间写法', () => {
  it('秒 / 毫秒 / 字符串都能认', () => {
    expect(timeMsOf(TS, NOW)).toBe(TS * 1000);
    expect(timeMsOf(TS * 1000, NOW)).toBe(TS * 1000);
    expect(timeMsOf(String(TS), NOW)).toBe(TS * 1000);
    expect(timeMsOf('2026-11-28T12:00:00+08:00', NOW)).toBe(Date.parse('2026-11-28T12:00:00+08:00'));
    expect(timeMsOf('2026-11-28 12:00:00', NOW)).toBe(Date.parse('2026-11-28T12:00:00'));
  });

  it('不合理的值直接丢掉（id / 未来时间 / 2015 年前）', () => {
    expect(timeMsOf(7, NOW)).toBeUndefined();
    expect(timeMsOf(0, NOW)).toBeUndefined();
    expect(timeMsOf('abc', NOW)).toBeUndefined();
    expect(timeMsOf('2010-01-01T00:00:00Z', NOW)).toBeUndefined();
    expect(timeMsOf(Date.UTC(2027, 0, 1), NOW)).toBeUndefined();
  });
});

describe('netsniff · 从接口响应里抽时间', () => {
  it('消息列表取最晚一条', () => {
    const out = extractSniff(
      {
        data: {
          biz_data: {
            chat_messages: [
              { role: 'user', content: '问题', inserted_at: TS },
              { role: 'assistant', content: '回答', inserted_at: TS + 3600 },
            ],
          },
        },
      },
      NOW,
    );
    expect(out.messageMax).toBe((TS + 3600) * 1000);
  });

  it('只有 role 或只有 content 的对象不算消息', () => {
    const out = extractSniff(
      {
        a: { role: 'user', inserted_at: TS },
        b: { content: '片段', inserted_at: TS + 100 },
      },
      NOW,
    );
    expect(out.messageMax).toBeUndefined();
  });

  it('会话列表项按 id 收进来（标题 + updated_at）', () => {
    const out = extractSniff(
      {
        data: {
          biz_data: {
            chat_sessions: [
              { id: 'sess-1', title: '周报整理', updated_at: TS },
              { id: 'sess-2', title: 'React 学习', updated_at: TS + 7200 },
            ],
          },
        },
      },
      NOW,
    );
    expect(out.sessions.map((s) => s.id)).toEqual(['sess-1', 'sess-2']);
    expect(out.sessions[1]!.at).toBe((TS + 7200) * 1000);
  });

  it('没有标题的配置对象不会被当成会话', () => {
    const out = extractSniff({ config: { id: 'x1', updated_at: TS } }, NOW);
    expect(out.sessions).toEqual([]);
  });
});

describe('netsniff · 当前页暂存', () => {
  beforeEach(() => __resetSniffState());

  it('按 remoteId 取值，其次按标题', () => {
    applySniff('https://chat.deepseek.com/a/chat/s/1', {
      sessions: [
        { id: 'sess-1', title: '周报 整理', at: TS * 1000 },
        { id: 'sess-2', title: 'React 学习', at: (TS + 60) * 1000 },
      ],
    });
    const href = 'https://chat.deepseek.com/a/chat/s/1';
    expect(sniffedTimeFor(href, { remoteId: 'sess-1' })).toBe(new Date(TS * 1000).toISOString());
    expect(sniffedTimeFor(href, { title: '周报整理' })).toBe(new Date(TS * 1000).toISOString());
    expect(sniffedTimeFor(href, { remoteId: 'nope' })).toBeUndefined();
  });

  it('换了地址就作废：不拿上一条会话的时间命名这一条', () => {
    applySniff('https://a/chat/1', { messageMax: TS * 1000 });
    expect(sniffedMessageTime('https://a/chat/1')).toBeDefined();
    expect(sniffedMessageTime('https://a/chat/2')).toBeUndefined();
    expect(sniffedSessions('https://a/chat/2')).toEqual([]);
  });

  it('同一份列表出现两次时取更新的那条', () => {
    const href = 'https://a/chat/1';
    applySniff(href, { sessions: [{ id: 'sess-1', title: 'A', at: TS * 1000 }] });
    applySniff(href, { sessions: [{ id: 'sess-1', title: 'A', at: (TS + 300) * 1000 }] });
    expect(sniffedSessions(href)[0]!.at).toBe(new Date((TS + 300) * 1000).toISOString());
  });

  it('同名会话有多条时按标题不猜', () => {
    const href = 'https://a/chat/1';
    applySniff(href, {
      sessions: [
        { id: 'sess-1', title: '同名', at: TS * 1000 },
        { id: 'sess-2', title: '同名', at: (TS + 60) * 1000 },
      ],
    });
    expect(sniffedTimeFor(href, { title: '同名' })).toBeUndefined();
    expect(sniffedTimeFor(href, { remoteId: 'sess-2' })).toBe(new Date((TS + 60) * 1000).toISOString());
  });

  it('标题归一会去掉省略号与空白', () => {
    expect(normalizeKey(' 周报 整理…')).toBe('周报整理');
  });
});
