/**
 * 插件内提问归档：一次问答要落两处
 *
 * - askLog：AI 沉淀页的「提问记录」；
 * - conversations（site=local）：进对话库，可分类 / 导出 / 被检索。
 *
 * 这里锁住三个容易退化的点：
 *  1. 会话与消息真的写进去了（不是只写了 askLog）；
 *  2. 同一 jobId 重复归档不会把日统计翻倍；
 *  3. 引用会跟回答一起进正文，导出成 md 后仍看得到依据。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { markBackgroundContext } from '@/utils/db/tx';
import { openDb } from '@/utils/db/open';
import { archiveAsk } from '@/utils/services/ai/askArchive';
import * as askLogRepo from '@/utils/db/repos/askLog';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as accRepo from '@/utils/db/repos/accounts';
import * as statRepo from '@/utils/db/repos/dailyStats';
import * as searchRepo from '@/utils/db/repos/searchTerms';

beforeAll(async () => {
  markBackgroundContext();
  await openDb();
});

const input = (jobId: string) => ({
  jobId,
  query: '扩展打包方案最终结论是什么？',
  answer: '结论是改用 WXT 的 zip 输出，并保留 sourcemap。',
  citations: [
    { convId: 'conv-1', title: '扩展打包方案', site: 'deepseek' as const, snippet: 'WXT zip…' },
  ],
  intentVerdict: 'doc_task' as const,
  model: 'deepseek-chat',
  tokensIn: 1200,
  tokensOut: 300,
  costEst: 0.0031,
  retrieved: 1,
  retrieveSource: 'index' as const,
});

describe('archiveAsk', () => {
  it('同时写提问记录与本地会话', async () => {
    const { askId, convId } = await archiveAsk(input('job-a'));
    expect(askId).toBe('job-a');
    expect(convId).toBe('local:job-a');

    const rec = await askLogRepo.get('job-a');
    expect(rec?.query).toBe(input('job-a').query);
    expect(rec?.convId).toBe(convId);
    expect(rec?.retrieved).toBe(1);

    const conv = await convRepo.get(convId);
    expect(conv?.site).toBe('local');
    expect(conv?.title).toBe('扩展打包方案最终结论是什么？');
    expect(conv?.messageCount).toBe(2);

    const msgs = await msgRepo.listByConv(convId);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[0]?.content).toBe(input('job-a').query);
    // 引用跟着回答进正文：导出后仍能看到依据
    expect(msgs[1]?.content).toContain('参考来源');
    expect(msgs[1]?.content).toContain('扩展打包方案');
  });

  it('建了本地账号，列表里能显示归属', async () => {
    await archiveAsk(input('job-b'));
    const acc = await accRepo.get('local:self');
    expect(acc?.site).toBe('local');
    expect(acc?.isLoggedIn).toBe(true);
    expect(acc?.displayName).toBe('本地问答');
  });

  it('问答内容进倒排索引，能被下一次提问召回', async () => {
    await archiveAsk(input('job-c'));
    const ids = await searchRepo.query('打包');
    expect(ids).toContain('local:job-c');
  });

  it('同一 job 重复归档不会把日统计翻倍', async () => {
    await archiveAsk(input('job-d'));
    const date = new Date().toISOString().slice(0, 10);
    const before = await statRepo.get(date, 'local');
    await archiveAsk(input('job-d'));
    const after = await statRepo.get(date, 'local');
    expect(after?.convCount).toBe(before?.convCount);
    expect(after?.msgCount).toBe(before?.msgCount);
  });

  it('标题过长会截断，避免导出文件名失控', async () => {
    const { convId } = await archiveAsk({
      ...input('job-e'),
      query: '这是一个非常长的问题'.repeat(10),
    });
    const conv = await convRepo.get(convId);
    expect(conv!.title.length).toBeLessThanOrEqual(41);
    expect(conv!.title.endsWith('…')).toBe(true);
  });

  it('删除与清空只动提问记录，对话库里的文档保留', async () => {
    await archiveAsk(input('job-f'));
    expect(await askLogRepo.remove('job-f')).toBe(true);
    expect(await askLogRepo.get('job-f')).toBeNull();
    expect(await convRepo.get('local:job-f')).not.toBeNull();

    const removed = await askLogRepo.clear();
    expect(removed).toBeGreaterThan(0);
    expect(await askLogRepo.count()).toBe(0);
  });

  it('倒序返回最近的记录', async () => {
    const items = await askLogRepo.recent(5);
    expect(items.length).toBeLessThanOrEqual(5);
    if (items.length >= 2) {
      expect(items[0]!.createdAt >= items[1]!.createdAt).toBe(true);
    }
  });

  it('文档被删时，指向它的提问记录一并清掉', async () => {
    const { convId } = await archiveAsk(input('job-g'));
    await askLogRepo.removeByConv([convId]);
    expect(await askLogRepo.get('job-g')).toBeNull();
  });
});
